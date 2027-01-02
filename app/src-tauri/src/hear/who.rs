//! 聞こえた声が、登録した声とどれだけ似ているかを点数にして、この PC の中に記録する（NEMU-Lab #285。決定 082）。
//! 点数を使って答えるかを決めるのは gate.rs（決定 083）。声の調子（決定 089）と、話・笑い・歌の見立て（決定 090）は、記録して、NEMU. の表情と話し方を決める（feel.rs、決定 091）。答えるかには使わない。
//! 音声は残さない。聞き取ったセリフは、評価のために残す（決定 084。友達のことばも入る。設定でオフにできる）。
//! セリフ・声の特徴・点数は、外へ送らない。ログにも書かない

use super::over::{self, Act};
use super::gate::{Limits, Verdict, Why};
use super::pause::Span;
use super::feel::{self, Feel};
use super::kind::{self, Kind, Kinds};
use super::tone::{self, Pitch};
use super::{call, engine, gate, home};
use crate::download::{self, Trouble};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc::{sync_channel, SyncSender},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
pub mod voiceprint;

/// 声を見分けるモデル（WeSpeaker の ResNet34-LM。VoxCeleb で学習。CC BY 4.0 なので、画面に作者を出す）
const MODEL: &str = "wespeaker_en_voxceleb_resnet34_LM.onnx";
/// 配布元のつづり（recongition）のまま
const MODEL_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx";
const MODEL_SIZE: u64 = 26_530_589;
const MODEL_HASH: &str = "ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b";

/// 音の速さ（echo.rs の RATE）
const RATE: usize = 16_000;
/// 登録で話す長さの上限
const LONGEST: Duration = Duration::from_secs(30);
/// 登録に要る、声のあるところの長さ（秒）
const ENOUGH: usize = 8;
/// 登録した声は、この長さ（秒）ずつ特徴を出して平均する
const PIECE: usize = 5;
/// 点数は、話の終わりのほうの、この長さ（秒）で出す。短くすると、終わりに別の声が重なっただけで点数が下がる。
/// 長くすると、返事が遅れ、通話中に PC を使いすぎる
const SCORED: usize = 6;
/// 記録がこの大きさ（バイト）を超えたら、古いほうの半分を捨てる
const LOG_LIMIT: u64 = 2_000_000;
/// 選んだ印を、このあいだだけ付ける（選んだまま忘れて、違う印の記録をためない。NEMU-Lab #285）
const LABELED: Duration = Duration::from_secs(10 * 60);

/// 登録した声
#[derive(Serialize, Deserialize)]
struct Profile {
    /// 登録した日時。登録し直す前の点数とは比べられないので、記録にも書く
    at: String,
    model: String,
    voice: Vec<f32>,
}

static PROFILE: Mutex<Option<Arc<Profile>>> = Mutex::new(None);

pub(super) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    home(app).map(|home| home.join("who")).ok_or("アプリのデータのフォルダがない".into())
}

fn profile_file(dir: &Path) -> PathBuf {
    dir.join("voice.json")
}

fn log_file(dir: &Path) -> PathBuf {
    dir.join("log.jsonl")
}

fn read_profile(dir: &Path) -> Option<Profile> {
    let profile: Profile = serde_json::from_slice(&std::fs::read(profile_file(dir)).ok()?).ok()?;
    (profile.model == MODEL && !profile.voice.is_empty()).then_some(profile)
}

/// 起動したとき：登録した声を読む
pub fn setup(app: &AppHandle) {
    // 前に、記録を書き直す途中で落ちていたら、その写しを消す
    if let Ok(dir) = folder(app) {
        let _ = std::fs::remove_file(download::part_of(&log_file(&dir)));
    }
    let saved = folder(app).ok().and_then(|dir| std::fs::read(limits_file(&dir)).ok()).and_then(|text| serde_json::from_slice::<Limits>(&text).ok());
    *lock(&LIMITS) = saved.map(Limits::kept);
    *lock(&PROFILE) = folder(app).ok().and_then(|dir| read_profile(&dir)).map(Arc::new);
}

/// 声を登録してあるか。なければ、記録のための音を取り分けない
pub fn watching() -> bool {
    lock(&PROFILE).is_some()
}

/// 答えるかを決める境。None なら、はじめの値
static LIMITS: Mutex<Option<Limits>> = Mutex::new(None);

fn limits_file(dir: &Path) -> PathBuf {
    dir.join("gate.json")
}

/// 声のまま頭脳に渡すことを選んでいるか（決定 092）
#[cfg_attr(not(windows), allow(dead_code))]
pub fn sends() -> bool {
    limits().send_voice
}

/// 答えるかを決める境。声を登録していなければ、声では見分けない
pub fn limits() -> Limits {
    let limits = lock(&LIMITS).unwrap_or_default();
    Limits { voice_on: limits.voice_on && watching(), ..limits }
}

/// 使う人が話している途中でも、確かめてから黙るか（over.rs の `Now::wary`）
#[cfg_attr(not(windows), allow(dead_code))]
pub fn wary() -> bool {
    let limits = limits();
    // 通話が始まったのに早く気づくように、いつも見る
    let call = call::on();
    limits.voice_on || limits.words_on && call
}

/// 点数を出す音
#[derive(Clone)]
pub struct Clip {
    /// 終わりの `SCORED` 秒より前の声。`SCORED` 秒ずつ（はじめは、次と重なる）。声のまま渡す前に、全部が本人の声かを見る
    earlier: Box<[Vec<f32>]>,
    /// 終わりの `SCORED` 秒。PC の音を弱く消したもの（文字にするのと同じ）
    pub voice: Vec<f32>,
    /// 声の全体の長さ（秒）
    pub seconds: f32,
    /// PC の音がマイクに入っていたか
    pub pc: bool,
    /// PC の音が、小さくても混ざっていないと確かめた（`echo::Tape::clean`）。声のまま渡すときと、札を付けるとき（決定 097）に使う
    pub clean: bool,
    /// NEMU. の読み上げに重なって聞こえた声か
    pub reading: bool,
    /// 声の調子を測ったもの（`measure`）。測っていなければ None
    pub measured: Option<Measured>,
}

/// 文字にするのと並べて測る、声の調子の数
#[derive(Debug, Clone, Copy)]
pub struct Measured {
    kinds: Option<Kinds>,
    pitch: Option<Pitch>,
    /// 本人の、ふだんの値
    ways: Ways,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Clip {
    /// `sound` は、間を除いてつないだ声
    pub fn new(mut sound: Vec<f32>, pc: bool, reading: bool) -> Self {
        let seconds = sound.len() as f32 / RATE as f32;
        let scored = SCORED * RATE;
        let before = sound.len().saturating_sub(scored);
        let earlier = (0..before).step_by(scored).map(|back| before.saturating_sub(back + scored)).map(|from| sound[from..from + scored].to_vec()).collect();
        sound.drain(..before);
        Self { earlier, voice: sound, seconds, pc, clean: false, reading, measured: None }
    }
}

/// 出した点数
#[derive(Debug, Clone, Copy)]
pub struct Score {
    /// 短すぎて出せなければ None
    pub value: Option<f32>,
    /// 計算にかかった時間（順番待ちは含まない）
    pub(super) ms: u64,
}

/// from から to までの、間（gaps）を除いたところ
#[cfg_attr(not(windows), allow(dead_code))]
pub fn without(from: usize, to: usize, gaps: &[Span]) -> Vec<Span> {
    let mut at = from;
    let mut spans = Vec::new();
    for &(start, end) in gaps {
        spans.push((at, start.min(to)));
        at = at.max(end);
    }
    spans.push((at, to));
    spans.retain(|(from, to)| from < to);
    spans
}

/// 読み上げに重なった声の、点数を出すところ（位置は、マイクの音の初めから数えたサンプル）
#[derive(Debug, PartialEq)]
pub struct Judged {
    pub before: Span,
    /// 「待って」などで、声を休めずに止めたら None
    pub after: Option<Span>,
    pub stopped: bool,
}

/// 割り込みの見分け（over.rs）が決めたことから、点数を出すところを拾う
#[derive(Default)]
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Cuts {
    /// 最後に比べたことばの始まり
    asked: Option<usize>,
    /// 声を休めているときの、そのことばの始まりと、休めた位置
    rest: Option<Span>,
    /// いまの話は、NEMU. の読み上げに割り込んだものか
    pub cut_in: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Cuts {
    /// `own` は、NEMU. の声が鳴っているか
    pub fn step(&mut self, act: Option<Act>, now: usize, own: bool, rate: usize) -> Option<Judged> {
        let stopped = matches!(act, Some(Act::Taken(_)));
        let judged = match act {
            Some(Act::GoOn | Act::Taken(_) | Act::Forget) => match self.rest.take() {
                Some(before) => Some(Judged { before, after: Some((before.1 + over::settled(rate), now)), stopped }),
                None => self.asked.filter(|_| stopped && own).map(|from| Judged { before: (from, now), after: None, stopped }),
            },
            _ => None,
        };
        match act {
            Some(Act::Ask(from)) => self.asked = Some(from),
            Some(Act::Rest) => self.rest = self.asked.map(|from| (from, now)),
            Some(Act::Taken(_)) => self.cut_in = true,
            _ => {}
        }
        if !own {
            self.asked = None;
        }
        judged
    }
}

/// どこの声か
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Part {
    /// 話の区切りごと
    Talk,
    /// 読み上げに重なって、NEMU. の声を休める前
    Before,
    /// 休めたあと
    After,
}

/// そのとき NEMU. がどうしたか
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Did {
    /// チャットに送った
    Sent,
    /// ことばがなく、捨てた
    Dropped,
    /// NEMU. への話しかけではないとみて、流した
    Ignored,
    /// 読み上げを止めた
    Stopped,
    /// 読み上げを続けた
    WentOn,
    /// AI に送らず、この PC の中で返した（決定 099）
    Local,
}

/// 試すあいだ、使う人が選ぶ「いま話しているのは」
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Label {
    /// 本人が、NEMU. に話しかけた
    Me,
    /// 本人が、NEMU. のほかに話した（通話の相手・ひとりごと）
    Aside,
    /// 通話の相手
    Friend,
    /// PC のゲーム・動画
    Game,
    Tv,
    /// スマホなど、別の機器で流した動画
    Phone,
    Other,
    None,
}

/// 使う人が付ける、声の調子の印（決定 089）
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mood {
    /// ふだんどおり
    Usual,
    Lively,
    Tired,
    Irritated,
    /// 笑い声だけ
    LaughOnly,
    /// 笑いながら話す
    LaughTalk,
    Singing,
    /// 笑い方を分ける前の印。新しくは付けない
    Laughing,
}

impl Mood {
    /// この印の声なら、話・笑い・歌のどれとみるのが合っているか
    fn kind(self) -> Kind {
        match self {
            Mood::LaughOnly | Mood::LaughTalk | Mood::Laughing => Kind::Laugh,
            Mood::Singing => Kind::Song,
            Mood::Usual | Mood::Lively | Mood::Tired | Mood::Irritated => Kind::Talk,
        }
    }
}

/// 選んだ印と、選んだ時刻。閉じたら印なしに戻す
static LABEL: Mutex<Option<(Label, Instant)>> = Mutex::new(None);

/// これからの記録に付ける印と、それが終わるまでの長さ
fn labeled(chosen: Option<(Label, Instant)>, now: Instant) -> (Label, Option<Duration>) {
    let left = chosen.and_then(|(label, since)| Some((label, LABELED.checked_sub(now.duration_since(since)).filter(|left| !left.is_zero())?)));
    left.map_or((Label::None, None), |(label, left)| (label, Some(left)))
}

/// 記録 1 つ
#[derive(Clone, Serialize, Deserialize)]
struct Row {
    at: String,
    /// どの登録と比べたか（`Profile::at`）
    registered: String,
    part: Part,
    label: Label,
    /// 声が混ざっていたとき、`label` のほかに入っていた声
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    also: Vec<Label>,
    /// 点数（コサイン類似度。-1〜1）。短すぎて出せなければ None
    voice: Option<f32>,
    /// マイクの音そのままの点数。1 段目だけ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mic: Option<f32>,
    seconds: f32,
    pc: bool,
    reading: bool,
    did: Did,
    /// 点数 1 つを出すのにかかった時間（ミリ秒）
    ms: u64,
    /// 答えた・流したわけ。決めていなければ（割り込みの前後・1 段目の記録）None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    why: Option<Why>,
    /// ことばの点数（gate.rs）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    points: Option<f32>,
    /// 声の大きさ（dB）と、話す速さ（1 秒の字数）。NEMU. に話すときだけ変わるかを見る。まだ使っていない
    #[serde(default, skip_serializing_if = "Option::is_none")]
    loud: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pace: Option<f32>,
    /// 声の高さ（Hz）と、抑揚（高さの幅。半音）。別の人の声と分かったもの・高さを決められないもの・前の版の記録は None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pitch: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    swing: Option<f32>,
    /// 話・笑い・歌の点数（kind.rs）。モデルを用意していない・短すぎる・話の区切りでない・前の版の記録は None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kinds: Option<Kinds>,
    /// 使う人が付けた、声の調子の印
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mood: Option<Mood>,
    /// 調子が途中で変わったとき、`mood` のほかに付けた印
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    mood_also: Vec<Mood>,
    /// 表情と話し方に使った調子（決定 091）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    felt: Option<Feel>,
    /// 通話していたか
    #[serde(default)]
    call: bool,
    /// 聞き取ったセリフ。ことばがなければ空。残さない設定のとき・文字にできなかったとき・前の版の記録は None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    said: Option<String>,
    /// 少し遅くした音を、もう 1 回文字にしたもの。`said` との食い違いが聞き違いの目印になるかを調べる（頭脳には渡さない）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    again: Option<String>,
    /// 使う人が入れた、正しい文
    #[serde(default, skip_serializing_if = "Option::is_none")]
    meant: Option<String>,
}

/// 印から見て、NEMU. の動きが合っていたか
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Check {
    Right,
    /// 話しかけたのに、答えなかった
    Missed,
    /// 話しかけていないのに、答えた
    Wrong,
}

impl Row {
    fn labels(&self) -> Vec<Label> {
        std::iter::once(self.label).chain(self.also.iter().copied()).collect()
    }

    /// 印を付ける。2 つ以上なら、声が混ざっている。同じ混ざり方は、選んだ順によらず同じにする
    fn mark(&mut self, mut labels: Vec<Label>) {
        labels.retain(|label| *label != Label::None);
        labels.sort_unstable();
        labels.dedup();
        let mut labels = labels.into_iter();
        self.label = labels.next().unwrap_or(Label::None);
        self.also = labels.collect();
    }

    /// 話・笑い・歌の、どれとみたか
    fn kind(&self) -> Option<Kind> {
        self.kinds.map(|kinds| kinds.kind())
    }

    fn moods(&self) -> Vec<Mood> {
        self.mood.iter().chain(&self.mood_also).copied().collect()
    }

    /// 調子の印を付ける。2 つ以上なら、途中で変わっている。選んだ順によらず同じにする
    fn feel(&mut self, mut moods: Vec<Mood>) {
        moods.sort_unstable();
        moods.dedup();
        let mut moods = moods.into_iter();
        self.mood = moods.next();
        self.mood_also = moods.collect();
    }

    /// 答えるかを決めていない記録（割り込みの前後・1 段目）と、印のない記録は None。混ざっていても、NEMU. に話しかけていれば答えるのが正しい
    fn check(&self) -> Option<Check> {
        self.why.filter(|_| self.part == Part::Talk && self.label != Label::None)?;
        Some(match (self.labels().contains(&Label::Me), matches!(self.did, Did::Sent | Did::Local)) {
            (true, false) => Check::Missed,
            (false, true) => Check::Wrong,
            _ => Check::Right,
        })
    }

    /// 声の調子を比べてよい、本人の声だけの記録か。印があれば印で、なければ声の点数（`limit` 以上）で決める
    fn own(&self, limit: f32) -> bool {
        self.part == Part::Talk
            && match self.label {
                Label::None => self.voice.is_some_and(|voice| voice >= limit),
                _ => self.labels().iter().all(|label| matches!(label, Label::Me | Label::Aside)),
            }
    }

    /// 見立てを数えるときの、だれの声か
    fn whose(&self, limit: f32) -> Whose {
        let mine = |label: &Label| matches!(label, Label::Me | Label::Aside);
        match self.label {
            _ if self.own(limit) => Whose::Mine,
            Label::None => Whose::Unsure,
            _ if self.labels().iter().any(mine) => Whose::Unsure,
            _ => Whose::Others,
        }
    }

    /// 声の調子の 4 つの数：大きさ・高さ・抑揚・速さ。ことばを聞き取れなかった記録の速さは、0 ではなく、なし
    fn tone(&self) -> Tone {
        [self.loud, self.pitch, self.swing, self.pace.filter(|pace| *pace > 0.0)]
    }

    /// 聞き取りの誤りの字数と、正しい文の字数。セリフを残していないか、正しい文がなければ None
    fn slips(&self) -> Option<(usize, usize)> {
        let (said, meant) = (self.said.as_deref()?, self.meant.as_deref()?);
        let slips = |letters: fn(&str) -> Vec<char>| {
            let (said, meant) = (letters(said), letters(meant));
            (!meant.is_empty()).then(|| (distance(&said, &meant), meant.len()))
        };
        // 笑いの印と見分けにくいことば（「wキー」と「Wキー」）を誤りにしないように、除かないほうが合っていれば、そちらを使う
        let without = slips(spoken_letters)?;
        Some(slips(letters).filter(|with| with.0 < without.0).unwrap_or(without))
    }

    /// 2 回の文字起こしが食い違ったか。句読点などの違いは数えない
    fn differs(&self) -> Option<bool> {
        Some(spoken_letters(self.said.as_deref()?) != spoken_letters(self.again.as_deref()?))
    }
}

/// 食い違いが聞き違いの目印になるかを見る：正しい文のある記録を、2 回の文字起こしが食い違ったもの・同じだったものに分けた、
/// それぞれの [数, 誤りのあった数]
fn againsts(rows: &[Row]) -> [[usize; 2]; 2] {
    let mut sum = [[0; 2]; 2];
    for (differs, (slips, _)) in rows.iter().filter_map(|row| row.differs().zip(row.slips())) {
        let side = &mut sum[usize::from(!differs)];
        side[0] += 1;
        side[1] += usize::from(slips > 0);
    }
    sum
}

/// 大きさ（dB）・高さ（Hz）・抑揚（半音）・速さ（1 秒の字数）
type Tone = [Option<f32>; 4];
/// `Tone` の中の、高さの場所
const PITCH: usize = 1;

/// ふだんの値を出す、最近の記録の数と、これだけなければ出さない数
const RECENT: usize = 50;
const ENOUGH_ROWS: usize = 10;

/// ふだんの値に使う記録か。ふだんと違う印を付けたものと、印がなくて、笑いか歌とみたものは使わない
fn everyday(row: &Row, limit: f32) -> bool {
    let moods = row.moods();
    let plain = if moods.is_empty() { row.kind().is_none_or(|kind| kind == Kind::Talk) } else { moods.iter().all(|mood| *mood == Mood::Usual) };
    row.own(limit) && row.pitch.is_some() && plain
}

/// 最近の記録から出した、ふだんの値（真ん中の値）。どの記録・どの印も、この 1 つと比べる。`rows` は古い順。数ごとに、足りなければ None
fn usual(rows: &[Row], limit: f32) -> Tone {
    usual_spreads(rows, limit).map(|spread| Some(spread?.1))
}

/// `usual` の、真ん中の半分の範囲も
fn usual_spreads(rows: &[Row], limit: f32) -> [Option<Spread>; 4] {
    let recent: Vec<Tone> = rows.iter().rev().filter(|row| everyday(row, limit)).take(RECENT).map(Row::tone).collect();
    std::array::from_fn(|i| Some(middle(recent.iter().map(|tone| tone[i]))).filter(|(count, _)| *count >= ENOUGH_ROWS).and_then(|(_, middle)| middle))
}

/// 数のある記録の件数と、真ん中の半分：下から 4 分の 1・真ん中・上から 4 分の 1 の値。5 件からは、いちばん端の 1 件に引っぱられない
fn middle(numbers: impl Iterator<Item = Option<f32>>) -> (usize, Option<Spread>) {
    let mut numbers: Vec<f32> = numbers.flatten().collect();
    numbers.sort_by(f32::total_cmp);
    let at = |share: f32| {
        let place = (numbers.len() - 1) as f32 * share;
        let (low, high) = (numbers[place.floor() as usize], numbers[place.ceil() as usize]);
        low + (high - low) * place.fract()
    };
    (numbers.len(), (!numbers.is_empty()).then(|| Spread(at(0.25), at(0.5), at(0.75))))
}

/// 記録 1 つの、声の調子と、ふだんとの差（大きさは dB、高さと抑揚は半音、速さは 1 秒の字数）
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
struct Heard {
    tone: Tone,
    apart: Tone,
}

/// 本人の声と分からなければ None
fn heard(row: &Row, usual: &Tone, limit: f32) -> Option<Heard> {
    let tone = Some(row).filter(|row| row.own(limit))?.tone();
    let apart = std::array::from_fn(|i| tone[i].zip(usual[i]).map(|(now, usual)| if i == PITCH { tone::semitones(now, usual) } else { now - usual }));
    Some(Heard { tone, apart })
}

/// 調子の印ごとのまとめ。数は 1 件の全体のものなので、印が 2 つ以上の記録は、組み合わせごとに分ける
#[derive(Debug, PartialEq, Serialize)]
struct MoodGroup {
    moods: Vec<Mood>,
    count: usize,
    /// 4 つの数ごとの、ふだんとの差を出せた件数
    counts: [usize; 4],
    tone: [Option<Spread>; 4],
    apart: [Option<Spread>; 4],
}

fn moods(rows: &[Row], usual: &Tone, limit: f32) -> Vec<MoodGroup> {
    let mut by: std::collections::BTreeMap<Vec<Mood>, Vec<Heard>> = Default::default();
    for row in rows.iter().filter(|row| row.mood.is_some()) {
        if let Some(heard) = heard(row, usual, limit) {
            by.entry(row.moods()).or_default().push(heard);
        }
    }
    let group = |(moods, all): (Vec<Mood>, Vec<Heard>)| {
        let apart: [_; 4] = std::array::from_fn(|i| middle(all.iter().map(|heard| heard.apart[i])));
        MoodGroup {
            moods,
            count: all.len(),
            counts: std::array::from_fn(|i| apart[i].0),
            tone: std::array::from_fn(|i| middle(all.iter().map(|heard| heard.tone[i])).1),
            apart: apart.map(|(_, middle)| middle),
        }
    };
    // 印が 1 つのものを先に出す
    let (alone, several): (Vec<_>, Vec<_>) = by.into_iter().partition(|(moods, _)| moods.len() < 2);
    alone.into_iter().chain(several).map(group).collect()
}

/// 見立てが合っていたかを数えるときの、だれの声か
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
enum Whose {
    /// 本人の声だけ
    Mine,
    /// ほかの人・ゲーム・動画などの声だけ
    Others,
    /// だれの声か分からない・本人とほかの声が混ざっている
    Unsure,
}

/// 調子の印と、話・笑い・歌の見立てを比べたまとめ。だれの声か・印の種類（話・笑い・歌）ごとに分ける
#[derive(Debug, PartialEq, Serialize)]
struct KindGroup {
    whose: Whose,
    /// 印から見た正解。2 つ以上なら、どれかと合っていればよい
    marked: Vec<Kind>,
    /// 話・笑い・歌とみた件数
    seen: [usize; 3],
    agreed: usize,
}

fn kind_groups(rows: &[Row], limit: f32) -> Vec<KindGroup> {
    const ALL: [Kind; 3] = [Kind::Talk, Kind::Laugh, Kind::Song];
    let mut by: std::collections::BTreeMap<(Whose, Vec<Kind>), Vec<Kind>> = Default::default();
    for row in rows.iter().filter(|row| row.mood.is_some()) {
        if let Some(kind) = row.kind() {
            let marks = row.moods();
            let marked = ALL.into_iter().filter(|kind| marks.iter().any(|mood| mood.kind() == *kind)).collect();
            by.entry((row.whose(limit), marked)).or_default().push(kind);
        }
    }
    let group = |((whose, marked), kinds): ((Whose, Vec<Kind>), Vec<Kind>)| KindGroup {
        whose,
        seen: ALL.map(|kind| kinds.iter().filter(|seen| **seen == kind).count()),
        agreed: kinds.iter().filter(|kind| marked.contains(kind)).count(),
        marked,
    };
    by.into_iter().map(group).collect()
}

fn half(c: char) -> char {
    if ('！'..='～').contains(&c) { char::from_u32(c as u32 - 0xFEE0).unwrap_or(c) } else { c }
}

/// 笑いの印を除いた、比べる字
fn spoken_letters(text: &str) -> Vec<char> {
    letters(&without_laughs(&text.chars().map(half).collect::<Vec<_>>()))
}

/// 比べる字だけにする（句読点・空白・全角と半角・大文字と小文字の違いは、誤りに数えない）
fn letters(text: &str) -> Vec<char> {
    text.chars().map(half).filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// 使う人が正しい文に書き足した、笑いの印を除く：「w」「www」「（笑）」「（笑ってる）」、文の終わりの「笑」。
/// 英単語の中の w・大文字 1 つの W（「Wキー」）・「www.」・「笑って」「爆笑」のことばは残す。`text` は半角にそろえたもの
fn without_laughs(text: &[char]) -> String {
    /// かっこの中が、これだけなら笑いの印とみる
    const ASIDES: [&str; 13] = ["笑", "笑笑", "笑い", "笑う", "笑って", "笑ってる", "笑っている", "笑い声", "爆笑", "大笑い", "苦笑", "苦笑い", "失笑"];
    /// 「笑」の前にあれば、ひとつのことば（爆笑・苦笑など）
    const JOINED: &str = "爆苦微失談冷嘲大一哄朗";
    let is = |at: Option<usize>, test: fn(char) -> bool| at.and_then(|at| text.get(at)).is_some_and(|c| test(*c));
    let word = |c: char| c.is_ascii_alphanumeric();
    let (mut left, mut at) = (String::new(), 0);
    while at < text.len() {
        let run = |same: fn(char) -> bool| text[at..].iter().take_while(|c| same(**c)).count();
        let (before, w, laughs) = (at.checked_sub(1), run(|c| matches!(c, 'w' | 'W')), run(|c| c == '笑'));
        let after = at + w.max(laughs);
        let (length, laugh) = if w > 0 {
            let dot = usize::from(is(Some(after), |c| c == '.'));
            // 英数字のすぐあとの 1 つは、「now」と見分けられないので残す
            let inside = is(Some(after + dot), word) || w == 1 && is(before, word);
            (w, !inside && text[at..after] != ['W'])
        } else if laughs > 0 {
            let ends = !is(Some(after), |c| c.is_alphanumeric() && !matches!(c, 'w' | 'W'));
            (laughs, ends && !is(before, |c| JOINED.contains(c)))
        } else {
            let aside = ASIDES.iter().find(|aside| text[at] == '(' && text[at + 1..].iter().copied().take(aside.chars().count() + 1).eq(aside.chars().chain([')'])));
            (aside.map_or(1, |aside| aside.chars().count() + 2), aside.is_some())
        };
        if !laugh {
            left.extend(&text[at..at + length]);
        }
        at += length;
    }
    left
}

/// 足りない・余分な・違う字の数（編集距離）
fn distance(a: &[char], b: &[char]) -> usize {
    let mut last: Vec<usize> = (0..=b.len()).collect();
    for (i, x) in a.iter().enumerate() {
        let mut now = vec![i + 1];
        for (j, y) in b.iter().enumerate() {
            now.push((last[j] + usize::from(x != y)).min(last[j + 1] + 1).min(now[j] + 1));
        }
        last = now;
    }
    last[b.len()]
}

/// 決めたことと、そのことばの字数
#[derive(Clone, Copy)]
pub struct Judgement {
    pub verdict: Verdict,
    pub letters: usize,
}

impl Judgement {
    /// ことばを聞き取れなかったので、答えない
    pub const NO_WORDS: Self = Self { verdict: Verdict { pass: false, why: Why::NoWords, points: None }, letters: 0 };
}

/// 記録に残すセリフ
/// 流したことば・返事をしなかったことばは、評価用の設定をオンにしたときだけ残す（決定 100）
fn kept_words(said: Option<&str>, limits: &Limits, did: Did) -> Option<String> {
    let dropped = matches!(did, Did::Ignored | Did::Stopped | Did::WentOn);
    said.filter(|_| limits.keep_words && (!dropped || limits.keep_dropped)).map(|said| said.trim().to_string())
}

/// セリフを消した回数。頼まれてから書くまでのあいだに消されたら、そのセリフは書かない
static ERASED: AtomicU64 = AtomicU64::new(0);

fn loudness(sound: &[f32]) -> Option<f32> {
    let power = sound.iter().map(|x| x * x).sum::<f32>() / sound.len().max(1) as f32;
    (power > 0.0).then(|| 10.0 * power.log10())
}

struct Job {
    app: AppHandle,
    clip: Clip,
    score: Option<Score>,
    judged: Option<Judgement>,
    call: bool,
    part: Part,
    did: Did,
    label: Label,
    at: String,
    said: Option<String>,
    /// 聞き取ったセリフが、笑い声の形か
    laughs: bool,
    /// 表情と話し方に使った調子
    felt: Option<Feel>,
    erased: u64,
    /// もう 1 回文字にする音（1 秒の数と）。しないときは None
    sound: Option<(Vec<f32>, u32)>,
}

/// 声の調子を測る。ふだんの値も、返事を待たせないように、文字にするのと並べてここで出す
pub fn measure(app: &AppHandle, clip: &Clip) -> Option<Measured> {
    let limits = limits();
    if !watching() || !worth_feeling(&limits, clip) {
        return None;
    }
    let dir = folder(app).ok();
    let kinds = dir.as_ref().and_then(|dir| kind::hear(app, dir, &clip.voice));
    let profile = lock(&PROFILE).clone();
    let ways = dir.zip(profile).map_or([None; 4], |(dir, profile)| ways_of(&current(rows(&dir), Some(&profile.at)), limits.voice));
    Some(Measured { kinds, pitch: tone::pitch(&clip.voice, RATE), ways })
}

/// 調子を使ってよい声か。PC の音が混ざった声と、読み上げに重なった声は、だれの調子か分からない
fn worth_feeling(limits: &Limits, clip: &Clip) -> bool {
    limits.feel_on && !clip.pc && !clip.reading
}

/// 声のまま頭脳に渡してよいか（決定 092）：登録した本人の声とみたもので、PC の音にも読み上げにも重なっていない。
/// PC の音を読めなかったときも、混ざっているか分からないので渡さない。
/// 点数は終わりの `SCORED` 秒だけで出しているので、長い声は、その前も全部見る（先に話したほかの人の声を送らない）
pub fn may_send(app: &AppHandle, clip: Option<&Clip>, score: Option<Score>) -> bool {
    let limits = limits();
    sendable(&limits, clip, score.and_then(|score| score.value))
        && clip.is_some_and(|clip| clip.earlier.iter().all(|sound| self::score(app, sound).and_then(|score| score.value).is_some_and(|score| score >= limits.voice)))
}

/// 点数を出した終わりの `SCORED` 秒より前の声の、点数。その前がなければ空
pub fn scores_before(app: &AppHandle, clip: &Clip) -> Vec<Option<f32>> {
    clip.earlier.iter().map(|sound| score(app, sound).and_then(|score| score.value)).collect()
}

fn sendable(limits: &Limits, clip: Option<&Clip>, score: Option<f32>) -> bool {
    limits.send_voice && clip.is_some_and(|clip| clip.clean && !clip.reading) && score.is_some_and(|score| score >= limits.voice)
}

/// 登録した本人の声と分かったときだけの、はっきりした調子（決定 091）。`said` は聞き取ったことば
pub fn feel(clip: Option<&Clip>, score: Option<Score>, said: &str) -> Option<Feel> {
    felt(&limits(), clip?, score?.value, said)
}

/// 文字で伝える、ふだんと違う声（弾んでいる・静かのときだけ）。本人の声の 6 秒までに限る
pub fn differs(clip: Option<&Clip>, feel: Option<Feel>, said: &str) -> Option<feel::Ways4> {
    let clip = clip.filter(|clip| clip.earlier.is_empty())?;
    let Measured { pitch, ways, .. } = clip.measured?;
    let tone = [loudness(&clip.voice), pitch.map(|pitch| pitch.middle), pitch.map(|pitch| pitch.swing), Some(pace(said.chars().count(), clip.seconds)).filter(|pace| *pace > 0.0)];
    // `feel` があるのは、本人の声とみたときだけ
    feel::differs(feel, apart(&tone, &ways))
}

/// はっきり笑ったか・歌ったか。だれの声かは見ない
pub fn laughs_or_sings(clip: Option<&Clip>) -> (bool, bool) {
    let feel = clip.and_then(|clip| clip.measured?.kinds).as_ref().and_then(feel::laughs_or_sings);
    (feel == Some(Feel::Laughing), feel == Some(Feel::Singing))
}

fn felt(limits: &Limits, clip: &Clip, score: Option<f32>, said: &str) -> Option<Feel> {
    let Measured { kinds, pitch, ways } = clip.measured?;
    if !worth_feeling(limits, clip) || score? < limits.voice {
        return None;
    }
    let tone = [loudness(&clip.voice), pitch.map(|pitch| pitch.middle), pitch.map(|pitch| pitch.swing), Some(pace(said.chars().count(), clip.seconds)).filter(|pace| *pace > 0.0)];
    feel::of(kinds, apart(&tone, &ways), clip.seconds)
}

/// 頭脳に文字で伝えられる調子（決定 096）。伝えてよいかは、渡すときに `see::may` で決める。本人の声かと調子は、終わりの `SCORED` 秒だけで見ているので、それより長い声では伝えない
pub fn told(clip: Option<&Clip>, feel: Option<Feel>) -> Option<Feel> {
    let clip = clip?;
    feel.filter(|feel| clip.earlier.is_empty() && feel.told().is_some())
}

/// 話す速さ（1 秒の字数）
fn pace(letters: usize, seconds: f32) -> f32 {
    letters as f32 / seconds.max(0.1)
}

/// ふだんの値と、その散らばり（`Tone` の順。高さの散らばりは半音）
type Ways = [Option<(f32, f32)>; 4];

/// 散らばりの下限（大きさ dB・高さ 半音・抑揚 半音・速さ 字/秒）。いつも同じ調子で話す人の、わずかな違いを大きくみない
const LEAST_WAYS: [f32; 4] = [3.0, 1.0, 1.0, 1.0];

fn ways_of(rows: &[Row], limit: f32) -> Ways {
    let spreads = usual_spreads(rows, limit);
    std::array::from_fn(|i| {
        let Spread(low, middle, high) = spreads[i].as_ref()?;
        let width = if i == PITCH { tone::semitones(*high, *low) } else { high - low };
        // 真ん中の半分の幅から、標準偏差の見当を出す
        Some((*middle, (width / 1.35).max(LEAST_WAYS[i])))
    })
}

/// ふだんから、散らばりの何倍離れているか
fn apart(tone: &Tone, ways: &Ways) -> feel::Apart {
    let [loud, pitch, swing, pace] = std::array::from_fn(|i| tone[i].zip(ways[i]).map(|(now, (middle, width))| (if i == PITCH { tone::semitones(now, middle) } else { now - middle }) / width));
    feel::Apart { pitch, swing, loud, pace }
}

/// 点数を出すスレッドへ。声を消すと閉じる
static QUEUE: Mutex<Option<SyncSender<Job>>> = Mutex::new(None);

/// 記録するように頼む。待たない。追いつかないときは、記録しない。`score` がなければ、点数もここで出す
pub fn note(app: &AppHandle, clip: Option<Clip>, part: Part, did: Did, score: Option<Score>, judged: Option<Judgement>, said: Option<&str>) {
    note_felt(app, clip, part, did, score, judged, said, None);
}

/// `note` と同じ。`felt` は、表情と話し方に使った調子
#[allow(clippy::too_many_arguments)]
pub fn note_felt(app: &AppHandle, clip: Option<Clip>, part: Part, did: Did, score: Option<Score>, judged: Option<Judgement>, said: Option<&str>, felt: Option<Feel>) {
    let Some(clip) = clip.filter(|_| watching()) else { return };
    let job = job(app, clip, part, did, score, judged, said, felt);
    send(job);
}

/// 返事が決まってから書く記録。時刻・通話・印は、聞いたときのもの。`true` なら返事をした、`false` なら流したのと同じ扱い（決定 100）
/// `sound` は、`said` を文字にした声（1 秒の数と）。もう 1 回文字にして比べる
pub fn held(app: &AppHandle, clip: Option<Clip>, score: Option<Score>, judged: Option<Judgement>, said: String, felt: Option<Feel>, sound: (&[f32], u32)) -> impl FnOnce(bool) + Send + 'static {
    let mut held = clip.filter(|_| watching()).map(|clip| job(app, clip, Part::Talk, Did::Sent, score, judged, Some(&said), felt));
    if let Some(held) = held.as_mut().filter(|held| held.said.is_some() && short_enough(sound.0.len(), sound.1)) {
        held.sound = Some((sound.0.to_vec(), sound.1));
    }
    move |addressed| {
        let Some(mut held) = held else { return };
        if !addressed {
            held.did = Did::Ignored;
            held.said = kept_words(Some(&said), &limits(), Did::Ignored);
            held.felt = None;
            held.sound = None;
        }
        send(held);
    }
}

#[allow(clippy::too_many_arguments)]
fn job(app: &AppHandle, clip: Clip, part: Part, did: Did, score: Option<Score>, judged: Option<Judgement>, said: Option<&str>, felt: Option<Feel>) -> Job {
    Job { app: app.clone(), clip, score, judged, call: call::on(), part, did, label: labeled(*lock(&LABEL), Instant::now()).0, at: now(), said: kept_words(said, &limits(), did), laughs: said.is_some_and(kind::laughs), felt, erased: ERASED.load(Ordering::SeqCst), sound: None }
}

/// もう 1 回文字にするのは、この長さ（秒）までの声だけ
const AGAIN_UP_TO: usize = 10;

fn short_enough(samples: usize, rate: u32) -> bool {
    samples > 0 && samples <= rate as usize * AGAIN_UP_TO
}

fn send(job: Job) {
    let queue = lock(&QUEUE)
        .get_or_insert_with(|| {
            let (queue, jobs) = sync_channel::<Job>(8);
            std::thread::spawn(move || {
                for job in jobs {
                    // 書けなくても、聞き取りは続ける
                    if let Err(e) = record(job) {
                        eprintln!("声の点数を記録できなかった: {e}");
                    }
                }
            });
            queue
        })
        .clone();
    if queue.try_send(job).is_err() {
        eprintln!("声の点数が追いつかないので、1 つ飛ばした");
    }
}

/// 声の高さを測るか。先に選んだ印があれば印で、なければ声の点数で決める。
/// 別の人の声と分かったものは、測らない。はっきりしない声は、あとで本人の印が付くことがあるので測る
fn worth_measuring(label: Label, limits: &Limits, score: Option<Option<f32>>, seconds: f32) -> bool {
    match label {
        Label::Me | Label::Aside => true,
        Label::None => gate::voice(&Limits { voice_on: true, ..*limits }, score, seconds) != gate::Voice::Other,
        _ => false,
    }
}

fn record(job: Job) -> Result<(), String> {
    let score = job.score.or_else(|| score(&job.app, &job.clip.voice));
    let measured = job.part == Part::Talk && worth_measuring(job.label, &limits(), score.map(|score| score.value), job.clip.seconds);
    // 話しているあいだに測ってあれば、測り直さない
    let before = job.clip.measured;
    let pitch = measured.then(|| before.map_or_else(|| tone::pitch(&job.clip.voice, RATE), |before| before.pitch)).flatten();
    let dir = folder(&job.app)?;
    // 歌うと声の点数が下がり、別の人と見られやすいので、だれの声でも見分ける
    let mut kinds = (job.part == Part::Talk).then(|| before.map_or_else(|| kind::hear(&job.app, &dir, &job.clip.voice), |before| before.kinds)).flatten();
    if let Some(kinds) = kinds.as_mut() {
        kinds.words = job.laughs;
    }
    // この記録のスレッドで行うので、返事は待たせない。次の声を聞いている途中なら、その文字起こしとぶつかるので、やめる
    let again = job.sound.as_ref().filter(|_| !super::talking()).and_then(|(samples, rate)| super::engine::again(&job.app, samples, *rate));
    // 重い計算のあとに見る（そのあいだに登録を消されたら、書かない）
    let Some(profile) = lock(&PROFILE).clone() else { return Ok(()) };
    let turn = lock(&LOG);
    let row = Row {
        at: job.at,
        registered: profile.at.clone(),
        part: job.part,
        label: job.label,
        also: Vec::new(),
        voice: score.and_then(|score| score.value),
        mic: None,
        seconds: job.clip.seconds,
        pc: job.clip.pc,
        reading: job.clip.reading,
        did: job.did,
        ms: score.map_or(0, |score| score.ms),
        why: job.judged.map(|judged| judged.verdict.why),
        points: job.judged.and_then(|judged| judged.verdict.points),
        loud: loudness(&job.clip.voice),
        pace: job.judged.map(|judged| pace(judged.letters, job.clip.seconds)),
        pitch: pitch.map(|pitch| pitch.middle),
        swing: pitch.map(|pitch| pitch.swing),
        kinds,
        mood: None,
        mood_also: Vec::new(),
        felt: job.felt,
        call: job.call,
        said: job.said.filter(|_| ERASED.load(Ordering::SeqCst) == job.erased),
        again: again.filter(|_| ERASED.load(Ordering::SeqCst) == job.erased),
        meant: None,
    };
    append(&log_file(&dir), &row).map_err(|e| e.to_string())?;
    drop(turn);
    changed(&job.app);
    Ok(())
}

/// 読み込んだモデル。読み込めなかったら、登録し直すまで試さない（話すたびに 27 MB を確かめ直さない）
enum Loaded {
    NotYet,
    Failed,
    Ready(engine::Matcher),
}

static MATCHER: Mutex<Loaded> = Mutex::new(Loaded::NotYet);

/// 登録した声との点数。登録していない・モデルを読み込めないなら None
pub fn score(app: &AppHandle, sound: &[f32]) -> Option<Score> {
    score_while(app, sound, || true)
}

/// `score` と同じ。前の計算を待つあいだに要らなくなっていたら、計算しない（次の点数を待たせない）
pub fn score_while(app: &AppHandle, sound: &[f32], wanted: impl Fn() -> bool) -> Option<Score> {
    let profile = lock(&PROFILE).clone()?;
    let mut matcher = lock(&MATCHER);
    if !wanted() {
        return None;
    }
    if matches!(*matcher, Loaded::NotYet) {
        *matcher = folder(app).and_then(|dir| open(app, &dir)).map_or_else(
            |e| {
                eprintln!("声を見分けられない: {e}");
                Loaded::Failed
            },
            Loaded::Ready,
        );
    }
    let Loaded::Ready(matcher) = &*matcher else { return None };
    let since = Instant::now();
    let value = matcher.of(sound).and_then(|voice| cosine(&profile.voice, &voice));
    Some(Score { value, ms: since.elapsed().as_millis() as u64 })
}

/// 中身を確かめてから、モデルを読み込む
fn open(app: &AppHandle, dir: &Path) -> Result<engine::Matcher, String> {
    let model = dir.join(MODEL);
    match download::sha256(&model, &AtomicBool::new(false)) {
        Ok(hash) if hash == MODEL_HASH => engine::Matcher::open(app, &model),
        Ok(_) => {
            // 次に登録するときに、取り直せるように
            let _ = std::fs::remove_file(&model);
            Err("声を見分けるモデルの中身が合わない".into())
        }
        Err(e) => Err(why(e)),
    }
}

pub(super) fn why(trouble: Trouble) -> String {
    match trouble {
        Trouble::Failed(why) => why,
        Trouble::Stopped => "やめた".into(),
    }
}

fn now() -> String {
    chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false)
}

fn cosine(a: &[f32], b: &[f32]) -> Option<f32> {
    let size = |v: &[f32]| v.iter().map(|x| x * x).sum::<f32>().sqrt();
    let both = size(a) * size(b);
    let score = a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>() / both;
    (a.len() == b.len() && score.is_finite()).then_some(score)
}

/// 長さをそろえてから平均する（大きさの違う特徴が、強く効かないように）
fn average(voices: &[Vec<f32>]) -> Vec<f32> {
    let mut sum = vec![0.0; voices.first().map_or(0, Vec::len)];
    for voice in voices {
        let size = voice.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
        sum.iter_mut().zip(voice).for_each(|(sum, x)| *sum += x / size / voices.len() as f32);
    }
    sum
}

/// 登録の声を分ける。はんぱな終わりは、短すぎれば使わない
fn pieces(voice: &[f32]) -> impl Iterator<Item = &[f32]> {
    voice.chunks(PIECE * RATE).filter(|piece| piece.len() * 2 >= PIECE * RATE)
}

/// 書き終えてから置きかえる（途中で落ちても、前のものが残る）
fn save(path: &Path, text: &str) -> std::io::Result<()> {
    let part = download::part_of(path);
    let saved = std::fs::write(&part, text).and_then(|_| download::move_to(&part, path).map_err(|e| std::io::Error::other(why(e))));
    if saved.is_err() {
        // セリフの写しを残さない
        let _ = std::fs::remove_file(&part);
    }
    saved
}

/// 記録のファイルに、1 行足す。同じファイルを、ほかから触らないようにしてから呼ぶ
pub(crate) fn append(path: &Path, row: &impl Serialize) -> std::io::Result<()> {
    std::fs::create_dir_all(path.parent().unwrap_or(path))?;
    if std::fs::metadata(path).is_ok_and(|file| file.len() > LOG_LIMIT) {
        let text = std::fs::read_to_string(path)?;
        let lines: Vec<&str> = text.lines().collect();
        save(path, &(lines[lines.len() / 2..].join("\n") + "\n"))?;
    }
    // 前に行の途中で落ちていたら、その行にはつなげない
    let mut file = std::fs::File::options().read(true).append(true).create(true).open(path)?;
    let mut last = *b"\n";
    if file.seek(SeekFrom::End(-1)).is_ok() {
        file.read_exact(&mut last)?;
    }
    let start = if last == *b"\n" { "" } else { "\n" };
    file.write_all(format!("{start}{}\n", serde_json::to_string(row)?).as_bytes())
}

/// 記録のファイルを、1 か所ずつ触る
static LOG: Mutex<()> = Mutex::new(());

fn rows(dir: &Path) -> Vec<Row> {
    let _turn = lock(&LOG);
    read_rows(&log_file(dir))
}

/// 記録のファイルを読む
pub(super) fn read_rows<T: DeserializeOwned>(path: &Path) -> Vec<T> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    // 途中で落ちて切れた行は、とばす
    text.lines().filter_map(|line| serde_json::from_str(line).ok()).collect()
}

/// 点数の散らばり：いちばん低い・真ん中・いちばん高い
#[derive(Debug, PartialEq, Serialize)]
struct Spread(f32, f32, f32);

fn spread(scores: impl Iterator<Item = Option<f32>>) -> Option<Spread> {
    let mut scores: Vec<f32> = scores.flatten().collect();
    scores.sort_by(f32::total_cmp);
    Some(Spread(*scores.first()?, scores[scores.len() / 2], *scores.last()?))
}

/// 同じ印・同じところの記録のまとめ。声が混ざった記録は、混ざり方ごとに分ける
#[derive(Serialize)]
struct Group {
    labels: Vec<Label>,
    part: Part,
    count: usize,
    voice: Option<Spread>,
    /// NEMU. が答えた・読み上げを止めた数
    reacted: usize,
    /// 印から見て、合っていた・答えなかった・よけいに答えた数
    right: usize,
    missed: usize,
    wrong: usize,
    /// 正しい文のある記録の、誤りの字数と、正しい文の字数の合計
    slips: usize,
    letters: usize,
}

fn groups(rows: &[Row]) -> Vec<Group> {
    let mut by: std::collections::BTreeMap<(Vec<Label>, Part), Vec<&Row>> = Default::default();
    for row in rows {
        by.entry((row.labels(), row.part)).or_default().push(row);
    }
    let group = |((labels, part), rows): ((Vec<Label>, Part), Vec<&Row>)| {
        let checked = |check| rows.iter().filter(|row| row.check() == Some(check)).count();
        let (slips, letters) = rows.iter().filter_map(|row| row.slips()).fold((0, 0), |sum, row| (sum.0 + row.0, sum.1 + row.1));
        Group {
            labels,
            part,
            count: rows.len(),
            voice: spread(rows.iter().map(|row| row.voice)),
            reacted: rows.iter().filter(|row| matches!(row.did, Did::Sent | Did::Stopped | Did::Local)).count(),
            right: checked(Check::Right),
            missed: checked(Check::Missed),
            wrong: checked(Check::Wrong),
            slips,
            letters,
        }
    };
    // 声が 1 つのものを先に出す
    let (alone, mixed): (Vec<_>, Vec<_>) = by.into_iter().partition(|((labels, _), _)| labels.len() < 2);
    alone.into_iter().chain(mixed).map(group).collect()
}

/// 画面に出す記録 1 つ
#[derive(Serialize)]
struct Shown {
    #[serde(flatten)]
    row: Row,
    check: Option<Check>,
    slips: Option<(usize, usize)>,
    /// もう 1 回の文字起こしと食い違ったか
    differs: Option<bool>,
    /// 声の調子と、ふだんとの差。本人の声と分からなければ None
    heard: Option<Heard>,
    /// 話・笑い・歌の、どれとみたか
    kind: Option<Kind>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Idle,
    /// モデルを取っている
    Fetching,
    /// 登録の声を聞いている
    Recording,
    /// 特徴を出している
    Making,
}

struct Run {
    phase: Phase,
    /// 音を取りはじめた時刻
    since: Option<Instant>,
    error: Option<String>,
}

static RUN: Mutex<Run> = Mutex::new(Run { phase: Phase::Idle, since: None, error: None });
/// 取るのをやめる・聞くのを終える
static STOP: AtomicBool = AtomicBool::new(false);
/// 聞いた声を使わずに終える
static CANCEL: AtomicBool = AtomicBool::new(false);

/// 登録の声を聞いているか。そのあいだは、キーで聞かず、NEMU. も自分からは話さない
pub fn enrolling() -> bool {
    lock(&RUN).phase == Phase::Recording
}

/// 登録の声を聞き終えた時刻
static ENDED: Mutex<Option<Instant>> = Mutex::new(None);
/// 聞き終えても、このあいだは待ち受けで聞かない（30 秒で終わったあとに話した続きを、チャットに送らない）
const REST: Duration = Duration::from_secs(5);

/// 待ち受けの耳を閉じておくか
#[cfg_attr(not(windows), allow(dead_code))]
pub fn closed() -> bool {
    enrolling() || lock(&ENDED).is_some_and(|ended| ended.elapsed() < REST)
}

fn changed(app: &AppHandle) {
    let _ = app.emit_to("settings", "hear-who", ());
}

/// 設定の画面に返す状態
#[derive(Serialize)]
pub struct State {
    /// モデルがあるか・大きさ・取り終えた大きさ
    ready: bool,
    size: u64,
    got: u64,
    phase: Phase,
    /// 登録の声を聞きはじめてからの長さ（秒）
    seconds: Option<f32>,
    /// 登録した日時
    registered: Option<String>,
    error: Option<String>,
    /// 答えるかを決める境と、いま通話しているとみているか
    limits: Limits,
    /// 声のまま渡すことにしているのに、渡せなかった
    send_refused: bool,
    call: bool,
    label: Label,
    /// 印なしに戻るまで（秒）
    label_left: Option<u64>,
    /// 前の登録のものも合わせて、消せる記録があるか
    kept: bool,
    groups: Vec<Group>,
    /// 2 回の文字起こしが食い違った記録・同じだった記録の [数, 聞き違いのあった数]（`againsts`）
    againsts: [[usize; 2]; 2],
    /// ふだんの声の調子と、調子の印ごとのまとめと、ふだんの値を出すのに足りない記録の数
    usual: Tone,
    moods: Vec<MoodGroup>,
    lacking: usize,
    /// 調子の印と、話・笑い・歌の見立てを比べたまとめ
    kind_groups: Vec<KindGroup>,
    /// 話・笑い・歌を見分けるモデル
    kind_model: kind::State,
    /// 新しいものから
    recent: Vec<Shown>,
    /// 消せるセリフ・正しい文があるか（前の登録のものも合わせて）
    words_kept: bool,
    /// いまの登録の記録の数（`recent` より多ければ、もっと前がある）
    total: usize,
    /// 点数 1 つにかかった時間の、真ん中（ミリ秒）
    ms: Option<u64>,
}

/// いまの登録と比べた記録だけにする。登録を消したあとは、最後の登録のもの
fn current(mut rows: Vec<Row>, registered: Option<&str>) -> Vec<Row> {
    let Some(at) = registered.map(String::from).or_else(|| rows.last().map(|row| row.registered.clone())) else { return rows };
    rows.retain(|row| row.registered == at);
    rows
}

/// いまの状態。記録は、新しいほうから limit 件。Windows でなければ None
#[tauri::command(async)]
pub fn hear_who(app: AppHandle, limit: usize) -> Option<State> {
    let dir = cfg!(windows).then(|| folder(&app).ok()).flatten()?;
    let registered = lock(&PROFILE).as_ref().map(|profile| profile.at.clone());
    let rows = rows(&dir);
    let words_kept = rows.iter().any(|row| row.said.is_some() || row.again.is_some() || row.meant.is_some());
    let rows = current(rows, registered.as_deref());
    let length = |path: &Path| std::fs::metadata(path).map_or(0, |file| file.len());
    let model = dir.join(MODEL);
    let mut times: Vec<u64> = rows.iter().map(|row| row.ms).collect();
    times.sort_unstable();
    let (label, left) = labeled(*lock(&LABEL), Instant::now());
    let mine = limits().voice;
    // `RUN` は待ち受けの耳も見るので、取る前に計算しておく
    let usual = usual(&rows, mine);
    let (moods, lacking) = (moods(&rows, &usual, mine), ENOUGH_ROWS.saturating_sub(rows.iter().filter(|row| everyday(row, mine)).count()));
    let recent = rows.iter().rev().take(limit).map(|row| Shown { check: row.check(), slips: row.slips(), differs: row.differs(), heard: heard(row, &usual, mine), kind: row.kind(), row: row.clone() }).collect();
    let againsts = againsts(&rows);
    let kind_groups = kind_groups(&rows, mine);
    let kind_model = kind::state(&dir);
    let run = lock(&RUN);
    Some(State {
        ready: model.is_file(),
        size: MODEL_SIZE,
        got: length(&model).max(length(&download::part_of(&model))).min(MODEL_SIZE),
        phase: run.phase,
        seconds: run.since.map(|since| since.elapsed().as_secs_f32()),
        registered,
        error: run.error.clone(),
        limits: lock(&LIMITS).unwrap_or_default(),
        send_refused: crate::chat::sound::refused(),
        call: call::on(),
        label,
        label_left: left.map(|left| left.as_secs()),
        kept: length(&log_file(&dir)) > 0,
        groups: groups(&rows),
        againsts,
        usual,
        moods,
        lacking,
        kind_groups,
        kind_model,
        recent,
        words_kept,
        total: rows.len(),
        ms: times.get(times.len() / 2).copied(),
    })
}

/// モデルがなければ取る。あれば、登録の声を聞きはじめる
#[tauri::command]
pub fn hear_who_start(app: AppHandle) -> Result<(), String> {
    let dir = folder(&app)?;
    let ready = dir.join(MODEL).is_file();
    if ready && engine::recording() {
        return Err("いま、キーを押して話しているところです".into());
    }
    {
        let mut run = lock(&RUN);
        if run.phase != Phase::Idle {
            return Err("いま、登録しているところです".into());
        }
        STOP.store(false, Ordering::SeqCst);
        CANCEL.store(false, Ordering::SeqCst);
        *run = Run { phase: if ready { Phase::Recording } else { Phase::Fetching }, since: None, error: None };
    }
    if ready {
        // NEMU. の声が、登録に入らないように
        crate::voice::send(&app, crate::voice::VoiceRequest::stop(crate::voice::StopBy::Enroll));
    }
    std::thread::spawn(move || {
        // 途中で落ちても、待ち受けを止めたままにしない
        let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| if ready { enroll(&app, &dir) } else { fetch(&app, &dir) }));
        let error = done.unwrap_or_else(|_| Err("登録の途中で止まった".into())).err().filter(|_| !CANCEL.load(Ordering::SeqCst));
        *lock(&RUN) = Run { phase: Phase::Idle, since: None, error };
        changed(&app);
    });
    Ok(())
}

/// 話・笑い・歌を見分けるモデルを取る
#[tauri::command]
pub fn hear_who_kinds(app: AppHandle) -> Result<(), String> {
    let dir = folder(&app)?;
    if kind::may_fetch() {
        std::thread::spawn(move || {
            kind::fetch(&dir);
            changed(&app);
        });
    }
    Ok(())
}

/// 声の区切りのモデルも、待ち受けを使ったことがなければ、まだない
fn fetch(app: &AppHandle, dir: &Path) -> Result<(), String> {
    engine::fetch_vad(app, &STOP)?;
    download::fetch(MODEL_URL, &dir.join(MODEL), MODEL_HASH, &STOP).map_err(why)
}

fn enroll(app: &AppHandle, dir: &Path) -> Result<(), String> {
    let heard = engine::record_voice(app, &STOP, LONGEST, || {
        lock(&RUN).since = Some(Instant::now());
        changed(app);
    });
    *lock(&ENDED) = Some(Instant::now());
    let heard = heard?;
    if CANCEL.load(Ordering::SeqCst) {
        return Ok(());
    }
    *lock(&RUN) = Run { phase: Phase::Making, since: None, error: None };
    changed(app);
    if heard.pc {
        return Err("PC の音がマイクに入っていました。止めてから、もう一度登録してください".into());
    }
    let matcher = open(app, dir)?;
    engine::fetch_vad(app, &STOP_NEVER)?;
    let voice = engine::spoken(app, &heard.mic)?;
    if voice.len() < ENOUGH * RATE {
        return Err(format!("声が {} 秒しか聞き取れませんでした。15 秒以上、続けて話してください", voice.len() / RATE));
    }
    let voices: Vec<Vec<f32>> = pieces(&voice).filter_map(|piece| matcher.of(piece)).collect();
    let profile = Profile { at: now(), model: MODEL.into(), voice: average(&voices) };
    if profile.voice.is_empty() || CANCEL.load(Ordering::SeqCst) {
        return Err("声の特徴を出せませんでした".into());
    }
    let mut current = lock(&PROFILE);
    let text = serde_json::to_string(&profile).map_err(|e| e.to_string())?;
    save(&profile_file(dir), &text).map_err(|e| format!("登録を保存できなかった: {e}"))?;
    *current = Some(Arc::new(profile));
    drop(current);
    *lock(&MATCHER) = Loaded::Ready(matcher);
    Ok(())
}

/// 登録の終わりには、やめる合図（`STOP`）が立っている
static STOP_NEVER: AtomicBool = AtomicBool::new(false);

/// 登録の声を聞き終える。cancel なら、使わずに捨てる（取っているモデルも、やめる）
#[tauri::command]
pub fn hear_who_finish(cancel: bool) {
    if cancel {
        CANCEL.store(true, Ordering::SeqCst);
    }
    STOP.store(true, Ordering::SeqCst);
}

pub(super) fn remove(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("消せなかった: {e}")),
        _ => Ok(()),
    }
}

/// 登録した声を消す。点数を出すのもやめる
#[tauri::command]
pub fn hear_who_forget(app: AppHandle) -> Result<(), String> {
    let mut current = lock(&PROFILE);
    remove(&profile_file(&folder(&app)?))?;
    *current = None;
    drop(current);
    *lock(&QUEUE) = None;
    *lock(&MATCHER) = Loaded::NotYet;
    Ok(())
}

/// 答えるかを決める境を変える
#[tauri::command]
pub fn hear_who_limits(app: AppHandle, limits: Limits) -> Result<(), String> {
    let dir = folder(&app)?;
    let limits = limits.kept();
    let text = serde_json::to_string(&limits).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).and_then(|_| save(&limits_file(&dir), &text)).map_err(|e| format!("保存できなかった: {e}"))?;
    // 入れ直したら、声を渡せるかをもう一度試す
    if !limits.send_voice {
        crate::chat::sound::refuse(false);
        crate::chat::sound::forget();
    }
    *lock(&LIMITS) = Some(limits);
    Ok(())
}

/// 記録を消す。`words_only` なら、セリフと正しい文だけを消し、点数と印は残す
#[tauri::command(async)]
pub fn hear_who_clear(app: AppHandle, words_only: bool) -> Result<(), String> {
    let dir = folder(&app)?;
    let _turn = lock(&LOG);
    ERASED.fetch_add(1, Ordering::SeqCst);
    if words_only {
        return erase_words(&dir).map_err(|e| format!("消せなかった: {e}"));
    }
    remove(&download::part_of(&log_file(&dir)))?;
    remove(&log_file(&dir))
}

/// セリフと正しい文だけを消す。`LOG` を取ってから呼ぶ
fn erase_words(dir: &Path) -> std::io::Result<()> {
    // 途中で切れて読めない行にも、セリフがあるかもしれないので、残さない
    rewrite(dir, false, |row| (row.said, row.again, row.meant) = (None, None, None))
}

/// これからの記録に付ける印を選ぶ。`LABELED` たったら、印なしに戻る
#[tauri::command]
pub fn hear_who_label(label: Label) {
    *lock(&LABEL) = (label != Label::None).then(|| (label, Instant::now()));
}

/// 使う人が入れる正しい文の、長さの上限（字）
const MEANT: usize = 1000;

/// もう残した記録に、使う人が書き足す：印（返事が来てから、動画の声だったと気づいたとき）と、声の調子の印（空なら消す）と、正しい文（空なら消す）
#[tauri::command(async)]
pub fn hear_who_relabel(app: AppHandle, at: String, part: Part, labels: Option<Vec<Label>>, moods: Option<Vec<Mood>>, meant: Option<String>) -> Result<(), String> {
    let meant = meant.map(|meant| meant.trim().chars().take(MEANT).collect::<String>());
    let dir = folder(&app)?;
    let _turn = lock(&LOG);
    rewrite(&dir, true, |row| {
        if row.at == at && row.part == part {
            if let Some(labels) = &labels {
                row.mark(labels.clone());
            }
            if let Some(moods) = &moods {
                row.feel(moods.clone());
            }
            if let Some(meant) = &meant {
                row.meant = (!meant.is_empty()).then(|| meant.clone());
            }
        }
    })
    .map_err(|e| format!("記録を直せなかった: {e}"))
}

/// 記録を 1 つずつ直して、書き直す。`keep_broken` なら、読めない行をそのまま残す。`LOG` を取ってから呼ぶ
fn rewrite(dir: &Path, keep_broken: bool, change: impl FnMut(&mut Row)) -> std::io::Result<()> {
    rewrite_rows(&log_file(dir), keep_broken, change)
}

pub(super) fn rewrite_rows<T: Serialize + DeserializeOwned>(path: &Path, keep_broken: bool, mut change: impl FnMut(&mut T)) -> std::io::Result<()> {
    let text = std::fs::read_to_string(path)?;
    let mut lines = String::with_capacity(text.len());
    for line in text.lines() {
        match serde_json::from_str::<T>(line) {
            Ok(mut row) => {
                change(&mut row);
                lines += &serde_json::to_string(&row)?;
            }
            Err(_) if !keep_broken => continue,
            Err(_) => lines += line,
        }
        lines.push('\n');
    }
    save(path, &lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-hear-who-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn row(label: Label, part: Part, voice: Option<f32>) -> Row {
        Row { at: "2026-12-27T18:00:00+09:00".into(), registered: "a".into(), part, label, also: Vec::new(), voice, mic: None, seconds: 2.0, pc: false, reading: false, did: Did::Sent, ms: 60, why: None, points: None, loud: None, pace: None, pitch: None, swing: None, kinds: None, mood: None, mood_also: Vec::new(), felt: None, call: false, said: None, again: None, meant: None }
    }

    /// 本人の声の記録
    fn spoken(loud: f32, pitch: f32) -> Row {
        Row { loud: Some(loud), pitch: Some(pitch), swing: Some(4.0), pace: Some(6.0), ..row(Label::None, Part::Talk, Some(0.6)) }
    }

    #[test]
    fn the_usual_voice_needs_enough_records() {
        let mut rows = vec![spoken(-30.0, 100.0); ENOUGH_ROWS - 1];
        rows.push(spoken(-24.0, 200.0));
        let last = |rows: &[Row]| heard(rows.last().unwrap(), &usual(&rows[..rows.len() - 1], 0.36), 0.36).unwrap();
        assert_eq!(last(&rows), Heard { tone: [Some(-24.0), Some(200.0), Some(4.0), Some(6.0)], apart: [None; 4] });
        rows.insert(0, spoken(-30.0, 100.0));
        assert_eq!(last(&rows).apart, [Some(6.0), Some(12.0), Some(0.0), Some(0.0)]);
        // 聞き取れなかった記録の速さは、0 とみない
        rows.last_mut().unwrap().pace = Some(0.0);
        assert_eq!((last(&rows).tone[3], last(&rows).apart[3]), (None, None));
        // 古い記録は、ふだんの値に残らない
        rows.extend(vec![spoken(-20.0, 200.0); RECENT + 1]);
        assert_eq!(last(&rows).apart[0], Some(0.0));
    }

    #[test]
    fn only_my_own_everyday_voice_makes_the_usual() {
        let odd = |change: fn(&mut Row)| {
            let mut row = spoken(0.0, 400.0);
            change(&mut row);
            row
        };
        let mut rows = vec![spoken(-30.0, 100.0); ENOUGH_ROWS];
        for other in [odd(|r| r.voice = Some(0.3)), odd(|r| r.voice = None), odd(|r| r.label = Label::Friend), odd(|r| r.mark(vec![Label::Me, Label::Friend])), odd(|r| r.part = Part::Before)] {
            assert_eq!(heard(&other, &[None; 4], 0.36), None);
            rows.extend(vec![other; 20]);
        }
        rows.extend(vec![odd(|r| r.mood = Some(Mood::Irritated)); 20]);
        rows.extend(vec![odd(|r| r.feel(vec![Mood::Usual, Mood::Irritated])); 20]);
        rows.push(spoken(-30.0, 100.0));
        assert_eq!(heard(rows.last().unwrap(), &usual(&rows, 0.36), 0.36).unwrap().apart, [Some(0.0); 4]);
        // 点数が低くても、本人の印があれば数を出す
        assert!(heard(&odd(|r| (r.voice, r.label) = (Some(0.2), Label::Me)), &[None; 4], 0.36).is_some());
    }

    #[test]
    fn a_voice_known_to_be_someone_else_is_not_measured() {
        let measured = |label, score, seconds| worth_measuring(label, &Limits { voice_on: false, ..Limits::default() }, score, seconds);
        assert!(measured(Label::None, Some(Some(0.6)), 3.0));
        assert!(measured(Label::None, Some(Some(0.25)), 3.0), "はっきりしない声");
        assert!(measured(Label::None, Some(Some(0.1)), 1.0), "短い声");
        assert!(!measured(Label::None, Some(Some(0.1)), 3.0));
        assert!(measured(Label::Me, Some(Some(0.1)), 3.0), "先に本人の印を選んでいる");
        assert!(!measured(Label::Friend, Some(Some(0.6)), 3.0));
    }

    #[test]
    fn numbers_are_compared_by_mood() {
        let marked = |loud, mood| Row { mood: Some(mood), ..spoken(loud, 100.0) };
        let mut rows = vec![spoken(-30.0, 100.0); ENOUGH_ROWS];
        rows.extend([marked(-20.0, Mood::Irritated), marked(-36.0, Mood::Tired), marked(-24.0, Mood::Irritated), Row { label: Label::Friend, ..marked(0.0, Mood::Tired) }]);
        let groups = |rows: &[Row]| moods(rows, &usual(rows, 0.36), 0.36);
        let found: Vec<_> = groups(&rows).into_iter().map(|mut group| (group.moods, group.count, group.tone[0].take().unwrap().1, group.apart[0].take().unwrap())).collect();
        assert_eq!(found, [(vec![Mood::Tired], 1, -36.0, Spread(-6.0, -6.0, -6.0)), (vec![Mood::Irritated], 2, -22.0, Spread(7.0, 8.0, 9.0))]);
        assert!(groups(&rows[..ENOUGH_ROWS]).is_empty());
        let text = serde_json::to_string(&rows[ENOUGH_ROWS]).unwrap();
        assert!(text.contains(r#""pitch":100.0,"swing":4.0,"mood":"irritated""#), "{text}");
        assert_eq!(serde_json::from_str::<Row>(&text).unwrap().moods(), [Mood::Irritated], "印が 1 つだけの、前の版の記録と同じ形");
    }

    /// 前は、記録ごとにその前までのふだんと比べていて、同じ大きさの 2 つの印が、違う差になった
    #[test]
    fn every_mood_is_compared_with_the_same_usual() {
        let marked = |loud, mood| Row { mood: Some(mood), ..spoken(loud, 100.0) };
        // 早いうちに付けた印と、ふだんの声が小さくなったあとに付けた印
        let mut rows = vec![marked(-20.0, Mood::Lively), marked(-20.0, Mood::Lively)];
        rows.extend(vec![spoken(-24.0, 100.0); ENOUGH_ROWS]);
        rows.push(marked(-20.0, Mood::Lively));
        rows.extend(vec![spoken(-30.0, 100.0); RECENT]);
        rows.extend([marked(-20.0, Mood::LaughOnly), Row { pace: Some(0.0), ..marked(-20.0, Mood::LaughOnly) }]);
        let usual = usual(&rows, 0.36);
        let groups = moods(&rows, &usual, 0.36);
        assert_eq!(groups.iter().map(|group| (group.count, group.counts, group.apart[0].as_ref().unwrap().1)).collect::<Vec<_>>(), [(3, [3, 3, 3, 3], 10.0), (2, [2, 2, 2, 1], 10.0)]);
        assert_eq!(heard(&rows[0], &usual, 0.36).unwrap().apart[0], Some(10.0), "1 件ごとの差も、表と同じ相手と比べる");
    }

    #[test]
    fn how_far_is_told_by_how_much_i_usually_vary() {
        // 高さが 100〜200 Hz（1 オクターブ）に散らばる人と、いつも同じ高さの人
        let varied: Vec<Row> = (0..20).map(|i| spoken(-30.0, 100.0 * 2f32.powf(i as f32 / 19.0))).collect();
        let steady = vec![spoken(-30.0, 141.0); 20];
        let high = |rows: &[Row]| apart(&[Some(-24.0), Some(178.0), None, Some(6.0)], &ways_of(rows, 0.36));
        let (one, other) = (high(&varied), high(&steady));
        assert!(one.pitch.unwrap() < 1.5 && other.pitch.unwrap() > 3.5, "{one:?} {other:?}");
        assert_eq!((one.loud, one.swing, one.pace), (Some(2.0), None, Some(0.0)), "散らばりがなくても、下限で割る");
        assert_eq!(ways_of(&steady[..ENOUGH_ROWS - 1], 0.36), [None; 4], "ふだんが分からない");
    }

    #[test]
    fn one_far_record_does_not_stretch_the_range() {
        let far = middle([-90.0, -31.0, -30.0, -29.0, -28.0].map(Some).into_iter().chain([None]));
        assert_eq!(far, (5, Some(Spread(-31.0, -30.0, -29.0))));
        assert_eq!(middle([Some(1.0), Some(2.0)].into_iter()).1, Some(Spread(1.25, 1.5, 1.75)));
        assert_eq!(middle([None].into_iter()), (0, None));
    }

    #[test]
    fn marks_from_before_laughs_were_split_are_kept() {
        let old: Mood = serde_json::from_str(r#""laughing""#).unwrap();
        assert_eq!(old, Mood::Laughing);
        assert_eq!(serde_json::to_string(&[Mood::LaughOnly, Mood::LaughTalk, Mood::Singing, Mood::Usual]).unwrap(), r#"["laugh-only","laugh-talk","singing","usual"]"#);
    }

    #[test]
    fn laughs_and_songs_stay_out_of_the_usual_and_are_counted_against_the_marks() {
        let seen = |kinds: &str, mood| Row { kinds: serde_json::from_str(kinds).unwrap(), mood, ..spoken(-10.0, 300.0) };
        let [talk, laugh, song] = [r#"{"talk":0.9,"laugh":0.0,"song":0.0,"words":false}"#, r#"{"talk":0.1,"laugh":0.6,"song":0.0,"words":true}"#, r#"{"talk":0.1,"laugh":0.0,"song":0.6,"words":false}"#];
        let everyday = |row: &Row| super::everyday(row, 0.36);
        assert!(everyday(&seen(talk, None)) && everyday(&spoken(-10.0, 300.0)));
        assert!(!everyday(&seen(laugh, None)) && !everyday(&seen(song, None)));
        assert!(everyday(&seen(laugh, Some(Mood::Usual))), "見立てより、本人の印");
        assert!(!everyday(&seen(talk, Some(Mood::Singing))));
        let mut both = seen(laugh, None);
        both.feel(vec![Mood::Tired, Mood::LaughTalk]);
        let rows = [seen(laugh, Some(Mood::LaughOnly)), seen(talk, Some(Mood::LaughOnly)), Row { mood: Some(Mood::LaughOnly), ..spoken(-10.0, 300.0) }, seen(song, Some(Mood::Singing)), both];
        let found: Vec<_> = kind_groups(&rows, 0.36).into_iter().map(|group| (group.marked, group.seen, group.agreed)).collect();
        assert_eq!(found, [(vec![Kind::Talk, Kind::Laugh], [0, 1, 0], 1), (vec![Kind::Laugh], [1, 1, 0], 1), (vec![Kind::Song], [0, 0, 1], 1)]);
        let again: Row = serde_json::from_str(&serde_json::to_string(&rows[0]).unwrap()).unwrap();
        assert_eq!((again.kind(), spoken(0.0, 1.0).kind()), (Some(Kind::Laugh), None));
    }

    /// 歌うと声の点数が下がり、別の人と見られる。だれの声でも、印を付けて見立てと比べられる
    #[test]
    fn other_voices_are_checked_apart_and_stay_out_of_my_moods() {
        let song = Row { kinds: serde_json::from_str(r#"{"talk":0.1,"laugh":0.0,"song":0.6,"words":false}"#).unwrap(), mood: Some(Mood::Singing), ..spoken(-10.0, 300.0) };
        let labeled = |labels: Vec<Label>| {
            let mut row = song.clone();
            row.mark(labels);
            row
        };
        let rows = [
            song.clone(),
            labeled(vec![Label::Aside]),
            labeled(vec![Label::Friend]),
            Row { mood: Some(Mood::LaughOnly), ..labeled(vec![Label::Game, Label::Tv]) },
            Row { voice: Some(0.1), ..song.clone() },
            Row { voice: None, ..song.clone() },
            labeled(vec![Label::Me, Label::Friend]),
        ];
        let found: Vec<_> = kind_groups(&rows, 0.36).into_iter().map(|group| (group.whose, group.marked, group.seen, group.agreed)).collect();
        assert_eq!(found, [(Whose::Mine, vec![Kind::Song], [0, 0, 2], 2), (Whose::Others, vec![Kind::Laugh], [0, 0, 1], 0), (Whose::Others, vec![Kind::Song], [0, 0, 1], 1), (Whose::Unsure, vec![Kind::Song], [0, 0, 3], 3)]);
        let mine = moods(&rows, &[Some(1.0); 4], 0.36);
        assert_eq!((mine.len(), mine[0].count), (1, 2), "調子の表は、本人の声だけ");
    }

    #[test]
    fn only_a_sure_voice_of_the_registered_person_is_felt() {
        let kinds = Some(serde_json::from_value(serde_json::json!({ "talk": 0.2, "laugh": 0.8, "song": 0.0, "words": false })).unwrap());
        let clip = Clip { earlier: Box::default(), voice: vec![0.1; 1600], seconds: 2.0, pc: false, clean: false, reading: false, measured: Some(Measured { kinds, pitch: None, ways: [None; 4] }) };
        let limits = Limits::default();
        assert_eq!(felt(&limits, &clip, Some(limits.voice), "あはは"), Some(Feel::Laughing));
        assert_eq!(felt(&limits, &clip, Some(limits.voice - 0.01), "あはは"), None, "本人とはっきりしない声");
        assert_eq!(felt(&limits, &clip, None, "あはは"), None, "点数を出せない声");
        assert_eq!(felt(&Limits { feel_on: false, ..limits }, &clip, Some(0.9), "あはは"), None, "オフ");
        for unsure in [Clip { pc: true, ..clip.clone() }, Clip { reading: true, ..clip.clone() }, Clip { measured: None, ..clip.clone() }] {
            assert_eq!(felt(&limits, &unsure, Some(0.9), "あはは"), None);
        }
    }

    /// 決定 096：声の全体を見て分かった笑い・歌だけを、頭脳に伝える
    #[test]
    fn only_clear_laughs_and_songs_are_told() {
        let clip = Clip::new(vec![0.1; RATE * 2], false, false);
        for (feel, told) in [(Feel::Laughing, true), (Feel::Singing, true), (Feel::Lively, false), (Feel::Quiet, false)] {
            assert_eq!(super::told(Some(&clip), Some(feel)).is_some(), told, "{feel:?}");
        }
        assert_eq!(super::told(Some(&clip), None), None);
        assert_eq!(super::told(Some(&Clip::new(vec![0.1; RATE * (SCORED + 1)], false, false)), Some(Feel::Singing)), None, "はじめのほうを見ていない長い声");
    }

    #[test]
    fn only_the_registered_persons_clear_voice_is_sent_and_only_when_chosen() {
        let clip = Clip { earlier: Box::default(), voice: vec![0.1; 1600], seconds: 2.0, pc: false, clean: true, reading: false, measured: None };
        assert!(!sendable(&Limits::default(), Some(&clip), Some(0.9)), "はじめはオフ");
        let on = Limits { send_voice: true, ..Limits::default() };
        assert!(sendable(&on, Some(&clip), Some(on.voice)));
        assert!(!sendable(&on, Some(&clip), Some(on.voice - 0.01)) && !sendable(&on, Some(&clip), None) && !sendable(&on, None, Some(0.9)));
        for mixed in [Clip { clean: false, ..clip.clone() }, Clip { reading: true, ..clip }] {
            assert!(!sendable(&on, Some(&mixed), Some(0.9)), "友達・動画・NEMU. の声が混ざっているかもしれない");
        }
    }

    #[test]
    fn a_mood_that_changed_midway_is_counted_apart() {
        let mut changed = spoken(-25.0, 100.0);
        changed.feel(vec![Mood::Laughing, Mood::Tired, Mood::Laughing]);
        let text = serde_json::to_string(&changed).unwrap();
        assert!(text.contains(r#""mood":"tired","mood_also":["laughing"]"#), "{text}");
        assert_eq!(serde_json::from_str::<Row>(&text).unwrap().moods(), [Mood::Tired, Mood::Laughing]);
        let alone = Row { mood: Some(Mood::Laughing), ..spoken(-20.0, 100.0) };
        let found: Vec<_> = moods(&[changed.clone(), alone], &[None; 4], 0.36).into_iter().map(|group| (group.moods, group.count)).collect();
        assert_eq!(found, [(vec![Mood::Laughing], 1), (vec![Mood::Tired, Mood::Laughing], 1)]);
        changed.feel(Vec::new());
        assert_eq!((changed.mood, changed.moods().len()), (None, 0));
    }

    #[test]
    fn laugh_marks_are_not_words() {
        let kept = |text: &str| spoken_letters(text).into_iter().collect::<String>();
        for text in ["それなw", "それなｗｗｗ", "それなWW", "wそれな", "それｗな", "それな（笑）", "それな(笑)", "それな（爆笑）ww", "それな（笑ってる）", "それな笑", "それな笑笑。", "それな、笑w", "それな（笑", "それな(ww)"] {
            assert_eq!(kept(text), "それな", "{text}");
        }
        for (text, same) in [("windowとnow", "windowとnow"), ("WiFi", "wifi"), ("Wキー", "wキー"), ("www.example", "wwwexample"), ("w3c", "w3c"), ("笑って", "笑って"), ("爆笑した", "爆笑した"), ("最高笑", "最高"), ("大丈夫笑笑", "大丈夫"), ("OKww", "ok"), ("100www", "100"), ("now", "now"), ("（笑えないけど本当）", "笑えないけど本当"), ("それな（笑 明日（土）行く", "それな明日土行く"), ("大爆笑", "大爆笑"), ("（右）です", "右です")] {
            assert_eq!(kept(text), same, "{text}");
        }
        assert_eq!(kept("ww"), "");
        let slips = |said: &str, meant: &str| Row { said: Some(said.into()), meant: Some(meant.into()), ..row(Label::Me, Part::Talk, None) }.slips();
        assert_eq!(slips("それな。", "それなww"), Some((0, 3)));
        assert_eq!(slips("それだ。", "それな（笑）"), Some((1, 3)));
        assert_eq!(slips("Wキー", "wキー"), Some((0, 3)), "大文字と小文字の違いは数えない");
        assert_eq!(slips("うん", "www"), None, "笑いだけの文とは比べない");
    }

    #[test]
    fn the_same_voice_scores_one_and_a_broken_one_scores_nothing() {
        assert!((cosine(&[1.0, 2.0], &[2.0, 4.0]).unwrap() - 1.0).abs() < 1e-6);
        assert!(cosine(&[1.0, 0.0], &[0.0, 3.0]).unwrap().abs() < 1e-6);
        assert_eq!(cosine(&[1.0], &[1.0, 2.0]), None);
        assert_eq!(cosine(&[0.0, 0.0], &[1.0, 2.0]), None);
    }

    #[test]
    fn a_registered_voice_is_the_average_of_its_pieces() {
        assert_eq!(average(&[vec![10.0, 0.0], vec![0.0, 1.0]]), [0.5, 0.5], "大きさの違いは効かない");
        assert!(average(&[]).is_empty());
        let lengths = |seconds: f32| pieces(&vec![0.0; (seconds * RATE as f32) as usize]).map(|piece| piece.len() as f32 / RATE as f32).collect::<Vec<_>>();
        assert_eq!(lengths(12.0), [5.0, 5.0]);
        assert_eq!(lengths(13.0), [5.0, 5.0, 3.0]);
    }

    /// 1 段目の記録には、わけ・通話・新しい印がない
    #[test]
    fn rows_from_the_first_stage_are_still_read() {
        let old = r#"{"at":"2026-12-27T18:00:00+09:00","registered":"a","part":"talk","label":"tv","voice":0.1,"mic":0.2,"seconds":2.0,"pc":false,"reading":false,"did":"dropped","ms":60}"#;
        let row: Row = serde_json::from_str(old).unwrap();
        assert_eq!((row.label, row.mic, row.why, row.call), (Label::Tv, Some(0.2), None, false));
        let told = Row { did: Did::Ignored, why: Some(Why::OtherVoice), points: Some(0.2), call: true, label: Label::Friend, ..row };
        let text = serde_json::to_string(&told).unwrap();
        assert!(text.contains(r#""label":"friend""#) && text.contains(r#""did":"ignored""#) && text.contains(r#""why":"other-voice","points":0.2,"call":true"#), "{text}");
        let before: Row = serde_json::from_str(&text.replace("other-voice", "short-voice")).unwrap();
        assert_eq!(before.why, Some(Why::UnsureVoice), "前の版の名前でも読める");
        assert_eq!(groups(&[told, row_of(Did::Sent), row_of(Did::Dropped)]).iter().map(|g| (g.count, g.reacted)).collect::<Vec<_>>(), [(2, 1), (1, 0)]);
    }

    fn row_of(did: Did) -> Row {
        Row { did, ..row(Label::Me, Part::Talk, None) }
    }

    #[test]
    fn only_the_end_of_a_long_talk_is_scored() {
        let clip = Clip::new((0..RATE * 8).map(|i| i as f32).collect(), false, false);
        assert_eq!((clip.seconds, clip.voice.len(), clip.voice[0]), (8.0, SCORED * RATE, (RATE * 2) as f32));
        assert_eq!((clip.earlier.len(), clip.earlier[0].len(), clip.earlier[0][0]), (1, SCORED * RATE, 0.0));
        let long = Clip::new((0..RATE * 20).map(|i| i as f32).collect(), false, false);
        assert_eq!(long.earlier.iter().map(|sound| sound[0] as usize / RATE).collect::<Vec<_>>(), [8, 2, 0], "前の声を、すき間なく見る");
        let short = Clip::new(vec![0.0; RATE], false, false);
        assert_eq!((short.voice.len(), short.earlier.len()), (RATE, 0));
    }

    #[test]
    fn gaps_are_left_out() {
        assert_eq!(without(10, 50, &[]), [(10, 50)]);
        assert_eq!(without(10, 50, &[(20, 25), (30, 40)]), [(10, 20), (25, 30), (40, 50)]);
        assert_eq!(without(10, 10, &[]), []);
    }

    #[test]
    fn the_log_is_grouped_by_label() {
        let dir = dir("log");
        for (label, part, voice) in [(Label::Me, Part::Talk, Some(0.7)), (Label::Tv, Part::Talk, Some(0.1)), (Label::Me, Part::Talk, Some(0.5)), (Label::Me, Part::After, None), (Label::Me, Part::Talk, Some(0.6))] {
            append(&log_file(&dir), &row(label, part, voice)).unwrap();
        }
        let text = std::fs::read_to_string(log_file(&dir)).unwrap();
        assert!(text.starts_with(r#"{"at":"2026-12-27T18:00:00+09:00","registered":"a","part":"talk","label":"me","voice":0.7,"#), "{text}");
        // 切れた行があっても、ほかは読める
        std::fs::write(log_file(&dir), text + "{\"at\":\"20").unwrap();
        let rows = rows(&dir);
        let groups: Vec<_> = groups(&rows).into_iter().map(|g| (g.labels[0], g.part, g.count, g.voice)).collect();
        assert_eq!(groups, [(Label::Me, Part::Talk, 3, Some(Spread(0.5, 0.6, 0.7))), (Label::Me, Part::After, 1, None), (Label::Tv, Part::Talk, 1, Some(Spread(0.1, 0.1, 0.1)))]);
        rewrite(&dir, true, |row| {
            if row.part == Part::After {
                row.mark(vec![Label::Phone]);
            }
        })
        .unwrap();
        assert!(std::fs::read_to_string(log_file(&dir)).unwrap().ends_with("{\"at\":\"20\n"), "読めない行も、消さずに残す");
        let labels: Vec<_> = super::rows(&dir).into_iter().map(|row| row.label).collect();
        assert_eq!(labels, [Label::Me, Label::Tv, Label::Me, Label::Phone, Label::Me]);
        append(&log_file(&dir), &row(Label::Other, Part::Talk, None)).unwrap();
        // 切れた行のすぐあとでも、次の記録は残る
        std::fs::write(log_file(&dir), "{\"at\":\"20").unwrap();
        append(&log_file(&dir), &row(Label::Other, Part::Talk, None)).unwrap();
        assert_eq!(super::rows(&dir).len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn answers_are_checked_against_the_labels() {
        let judged = |labels: &[Label], did| {
            let mut row = Row { did, why: Some(Why::GoingOn), ..row(Label::None, Part::Talk, None) };
            row.mark(labels.to_vec());
            row
        };
        assert_eq!(judged(&[Label::Me], Did::Sent).check(), Some(Check::Right));
        assert_eq!(judged(&[Label::Me], Did::Ignored).check(), Some(Check::Missed));
        assert_eq!(judged(&[Label::Me], Did::Local).check(), Some(Check::Right));
        assert_eq!(judged(&[Label::Aside], Did::Sent).check(), Some(Check::Wrong));
        assert_eq!(judged(&[Label::Game], Did::Ignored).check(), Some(Check::Right));
        assert_eq!(Row { why: Some(Why::NoWords), ..judged(&[Label::Me], Did::Dropped) }.check(), Some(Check::Missed));
        assert_eq!(judged(&[], Did::Sent).check(), None);
        assert_eq!(Row { why: None, ..judged(&[Label::Me], Did::Sent) }.check(), None, "答えるかを決めていなかった 1 段目の記録");
        // 混ざっていたら、分けて数える
        let mixed = judged(&[Label::Friend, Label::Me, Label::Friend], Did::Ignored);
        assert_eq!((mixed.labels(), mixed.check()), (vec![Label::Me, Label::Friend], Some(Check::Missed)));
        assert_eq!(judged(&[Label::Friend, Label::Game], Did::Ignored).check(), Some(Check::Right));
        let groups = groups(&[mixed, judged(&[Label::Me], Did::Sent), judged(&[Label::Friend], Did::Sent)]);
        assert_eq!(groups.iter().map(|g| (g.labels.len(), g.right, g.missed, g.wrong)).collect::<Vec<_>>(), [(1, 1, 0, 0), (1, 0, 0, 1), (2, 0, 1, 0)]);
    }

    #[test]
    fn heard_words_are_kept_only_when_asked_and_can_be_erased_alone() {
        let on: Limits = serde_json::from_str(r#"{"voice_on":true,"words_on":true,"voice":0.32,"words":0.5}"#).unwrap();
        assert_eq!(kept_words(Some(" ネム。 "), &on, Did::Sent).as_deref(), Some("ネム。"), "前の版の設定では、残す");
        assert_eq!(kept_words(Some(""), &on, Did::Sent).as_deref(), Some(""));
        assert_eq!(kept_words(Some("ネム。"), &Limits { keep_words: false, ..on }, Did::Sent), None);
        // 流した・返事をしなかったことばは、はじめは残さない
        for did in [Did::Ignored, Did::Stopped, Did::WentOn] {
            assert_eq!(kept_words(Some("袋はいりますか？"), &on, did), None);
            assert!(kept_words(Some("袋はいりますか？"), &Limits { keep_dropped: true, ..on }, did).is_some());
        }
        let dir = dir("words");
        let mut told = Row { said: Some("ネム。".into()), again: Some("眠いね".into()), meant: Some("眠い".into()), ..row(Label::None, Part::Talk, Some(0.5)) };
        told.mark(vec![Label::Friend, Label::Me]);
        append(&log_file(&dir), &told).unwrap();
        let read = &super::rows(&dir)[0];
        assert_eq!((read.said.as_deref(), read.meant.as_deref(), read.labels()), (Some("ネム。"), Some("眠い"), vec![Label::Me, Label::Friend]));
        let text = std::fs::read_to_string(log_file(&dir)).unwrap();
        std::fs::write(log_file(&dir), text + r#"{"at":"20","said":"切れた"#).unwrap();
        erase_words(&dir).unwrap();
        let text = std::fs::read_to_string(log_file(&dir)).unwrap();
        assert!(!text.contains("ネム") && !text.contains("眠い") && !text.contains("切れた"), "{text}");
        let left = &super::rows(&dir)[0];
        assert_eq!((left.voice, left.labels()), (Some(0.5), vec![Label::Me, Label::Friend]));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_was_heard_is_compared_with_the_right_words() {
        let slips = |said: Option<&str>, meant: Option<&str>| Row { said: said.map(String::from), meant: meant.map(String::from), ..row(Label::Me, Part::Talk, None) }.slips();
        assert_eq!(slips(Some("ネム、今何時？"), Some("ネム 今何時")), Some((0, 5)), "句読点と空白の違いは数えない");
        assert_eq!(slips(Some("ＡＢＣ見て"), Some("abc見せて")), Some((1, 6)));
        assert_eq!(slips(Some("ねむい"), Some("ネム、いい？")), Some((3, 4)));
        assert_eq!(slips(Some(""), Some("ネム")), Some((2, 2)), "何も聞き取れなかった");
        assert_eq!(slips(None, Some("ネム")), None, "残していないものは、誤りに数えない");
        assert_eq!(slips(Some("ネム"), None), None);
        assert_eq!(slips(Some("ネム"), Some("？")), None);
        assert_eq!((distance(&[], &['a']), distance(&['a'], &[])), (1, 1));
    }

    #[test]
    fn a_second_transcription_is_compared_and_counted() {
        let of = |said: &str, again: &str, meant: &str| Row { said: Some(said.into()), again: Some(again.into()), meant: Some(meant.into()), ..row(Label::Me, Part::Talk, None) };
        assert_eq!(of("ネム、今何時？", "ネム 今何時", "ネム今何時").differs(), Some(false), "句読点の違いは、食い違いにしない");
        let rows = [of("三時に行く", "四時に行く", "四時に行く"), of("眠い", "眠い", "眠い"), of("雨だ", "雨だ", "飴だ"), row(Label::Me, Part::Talk, None)];
        assert_eq!(againsts(&rows), [[1, 1], [2, 1]]);
        assert!(short_enough(160_000, 16_000) && !short_enough(160_001, 16_000) && !short_enough(0, 16_000));
    }

    #[test]
    fn an_overlap_is_scored_before_and_after_nemu_rests() {
        let rate = 100;
        let mut cuts = Cuts::default();
        assert_eq!(cuts.step(Some(Act::Ask(300)), 400, true, rate), None);
        assert_eq!(cuts.step(Some(Act::Rest), 440, true, rate), None);
        assert_eq!(cuts.step(None, 500, true, rate), None);
        assert_eq!(cuts.step(Some(Act::GoOn), 535, true, rate), Some(Judged { before: (300, 440), after: Some((485, 535)), stopped: false }));
        assert!(!cuts.cut_in);
        // 「待って」：休めずに止めた
        cuts.step(Some(Act::Ask(600)), 700, true, rate);
        assert_eq!(cuts.step(Some(Act::Taken(600)), 720, true, rate), Some(Judged { before: (600, 720), after: None, stopped: true }));
        assert!(cuts.cut_in);
        // 鳴り終わったら、前に比べたことばは使わない
        cuts.step(None, 800, false, rate);
        assert_eq!(cuts.step(Some(Act::Taken(850)), 900, true, rate), None);
        // 休めているあいだに鳴り終わった
        cuts.step(Some(Act::Ask(1000)), 1100, true, rate);
        cuts.step(Some(Act::Rest), 1120, true, rate);
        assert_eq!(cuts.step(Some(Act::Forget), 1180, false, rate), Some(Judged { before: (1000, 1120), after: Some((1165, 1180)), stopped: false }));
        // 休めていなければ、鳴り終わりは数えない
        cuts.step(Some(Act::Ask(1300)), 1400, true, rate);
        assert_eq!(cuts.step(Some(Act::Taken(1300)), 1500, false, rate), None);
    }

    #[test]
    fn a_chosen_label_is_forgotten_after_a_while() {
        let since = Instant::now();
        assert_eq!(labeled(None, since), (Label::None, None));
        assert_eq!(labeled(Some((Label::Me, since)), since + Duration::from_secs(60)), (Label::Me, Some(Duration::from_secs(540))));
        assert_eq!(labeled(Some((Label::Me, since)), since + LABELED), (Label::None, None));
        assert_eq!(labeled(Some((Label::Me, since)), since + LABELED * 2), (Label::None, None));
    }

    #[test]
    fn a_long_log_drops_its_older_half() {
        let dir = dir("limit");
        let line = serde_json::to_string(&row(Label::Me, Part::Talk, Some(0.5))).unwrap();
        let many = LOG_LIMIT as usize / line.len() + 10;
        std::fs::write(log_file(&dir), (line + "\n").repeat(many)).unwrap();
        append(&log_file(&dir), &row(Label::Tv, Part::Talk, None)).unwrap();
        let rows = rows(&dir);
        assert_eq!(rows.len(), many - many / 2 + 1);
        assert_eq!(rows.last().unwrap().label, Label::Tv);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn scores_of_another_registration_are_not_mixed() {
        let other = Row { registered: "b".into(), ..row(Label::Me, Part::Talk, None) };
        let rows = || vec![row(Label::Me, Part::Talk, None), other.clone()];
        assert_eq!(current(rows(), Some("a")).len(), 1);
        assert_eq!(current(rows(), None)[0].registered, "b");
        assert!(current(rows(), Some("new")).is_empty());
    }

    #[test]
    fn a_registration_that_cannot_be_read_is_not_used() {
        let dir = dir("profile");
        assert!(read_profile(&dir).is_none());
        let save = |model: &str| std::fs::write(profile_file(&dir), serde_json::to_string(&Profile { at: "a".into(), model: model.into(), voice: vec![1.0] }).unwrap()).unwrap();
        save(MODEL);
        assert!(read_profile(&dir).is_some());
        save("other");
        assert!(read_profile(&dir).is_none(), "ほかのモデルの特徴とは比べられない");
        std::fs::write(profile_file(&dir), "{").unwrap();
        assert!(read_profile(&dir).is_none());
        remove(&profile_file(&dir)).unwrap();
        assert!(!profile_file(&dir).exists());
        remove(&profile_file(&dir)).unwrap();
        let _ = std::fs::remove_dir_all(dir);
    }
}
