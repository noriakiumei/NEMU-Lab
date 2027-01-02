//! 声の会話 1 往復ごとに、返事までの時間がどこで過ぎたかを、この PC の中に残す（決定 088）。
//! 段階（待つ・文字にする・考える・声にする）は、時計の上で重ならない。足すと、話し終えてから返事が鳴るまでになる。
//! 先に進めておいた用意（決定 071）は待つあいだに重なるので、かかった仕事の時間（`stt`・`brain`・`making`）は別に残す。
//! ファイルに残すのは数と印だけ。ことばは、印を付けるときに見分けるために、アプリを閉じるまでメモリーに置く。
//! どちらも外へ送らず、ログにも書かない

use super::feel::{Feel, Ways4};
use super::who::{append, lock, read_rows, remove, rewrite_rows};
use super::home;
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter};

/// 返事の文ができてから、声が鳴るのを待つ長さ。過ぎたら、鳴らなかったものとして残す
const SOUND_WAIT: Duration = Duration::from_secs(30);
/// 前の返事などを、これより長く待ってから送ったものは、返事までの合計に数えない（秒）
const HELD: f32 = 0.5;
/// メモリーに置くことばの数
const WORDS: usize = 200;

/// 並べて動かした仕事の、始めた時刻と終えた時刻
pub type Span = (Instant, Instant);

/// 仕事をして、かかった時刻と一緒に返す
pub fn timed<T>(work: impl FnOnce() -> T) -> (T, Span) {
    let began = Instant::now();
    let done = work();
    (done, (began, Instant::now()))
}

/// 話し終わりと決まってから、文字を先へ送るまでに何をしていたか（NEMU-Lab #373）。時刻と数だけで、中身は持たない
#[derive(Debug, Clone, Copy, Default)]
pub struct Spent {
    /// 黙ったところで先に始めた用意を使った
    pub early: bool,
    /// 先の用意を待ったが使えなかった秒（失敗した・待ちきれなかった）
    pub lost: f32,
    /// 文字起こし
    pub stt: Option<Span>,
    /// 声が本人かの判定と、そのうち点数を計算していた時間（ミリ秒）。残りは順番待ちと準備
    pub score: Option<Span>,
    pub score_ms: Option<u64>,
    /// 声の調子の判定
    pub tone: Option<Span>,
    /// 文字・点数・調子がそろった時刻
    pub got: Option<Instant>,
    /// 声のまま渡してよいかの確かめ（長い声は、前の部分の点数も出す）にかかった秒
    pub check: f32,
}

/// 記録に残す、仕事 1 つ分の秒
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
struct Job {
    /// その仕事にかかった
    took: f32,
    /// 話し終わりと決まってから、終わるまで（先に済んでいれば 0）
    after: f32,
    /// かかった時間のうち、順番待ちと準備（本人かの判定だけ）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    queued: Option<f32>,
}

/// 文字を先へ送るまで（`text`）の内訳
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Steps {
    early: bool,
    /// 使えなかった先の用意を待った
    #[serde(default, skip_serializing_if = "Option::is_none")]
    lost: Option<f32>,
    /// 話し終わりと決まってから、文字・点数・調子がそろうまで
    got: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    stt: Option<Job>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    score: Option<Job>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    tone: Option<Job>,
    check: f32,
}

impl Spent {
    /// `closed` は、話し終わりと決まった時刻。声で聞いたものでなければ None
    fn steps(&self, closed: Instant) -> Option<Steps> {
        let job = |span: Option<Span>| span.map(|(began, done)| Job { took: seconds(began, done), after: seconds(closed, done), queued: None });
        let score = job(self.score).map(|job| Job { queued: self.score_ms.map(|ms| ((job.took - ms as f32 / 1000.0).max(0.0) * 1000.0).round() / 1000.0), ..job });
        let round = |value: f32| (value * 1000.0).round() / 1000.0;
        let lost = Some(round(self.lost)).filter(|lost| *lost > 0.0);
        Some(Steps { early: self.early, lost, got: seconds(closed, self.got?), stt: job(self.stt), score, tone: job(self.tone), check: round(self.check) })
    }
}

/// 声を文字にし終えるまでの時刻
#[derive(Debug, Clone, Copy)]
pub struct Said {
    /// 声がとぎれた時刻。キーで話したときは、離したところが話し終わりなので None
    pub ended: Option<Instant>,
    /// 話し終わりと決まった（キーを離した）時刻
    pub closed: Instant,
    /// ことばが決まった時刻
    texted: Instant,
    /// 使った文字起こしにかかった時間（秒）
    stt: Option<f32>,
    /// はっきり分かった、声の調子（決定 091）
    pub feel: Option<Feel>,
    /// そのうち、頭脳に文字で伝えるもの（決定 096）
    pub told: Option<Feel>,
    /// ふだんと違う声の、違うところ（試し。渡すかは「見せるもの」で決める）
    pub ways: Option<Ways4>,
    /// 前の返事を待ってから送るとき、聞いた時点で何をしていたか
    pub waited: Option<Why>,
    /// そのとき、まとめて送ったことばの数
    pub queued: u32,
    /// ことばが決まるまでに何をしていたか
    pub spent: Spent,
}

/// ことばを取っておいた理由：聞いた時点で、前の返事が何をしていたか
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    /// 考えていた（まだ文字が出ていない）
    Think,
    /// 声を作っていた（まだ鳴っていない）
    Voice,
    /// 読み上げていた
    Read,
    /// 返事の途中で、道具を使っていた
    Tool,
}

impl Said {
    /// いま、ことばが決まった
    pub fn now(ended: Option<Instant>, closed: Instant) -> Self {
        Self { ended, closed, texted: Instant::now(), stt: lock(&NOW).ahead.stt, feel: None, told: None, ways: None, waited: None, queued: 0, spent: Spent::default() }
    }

    pub fn after(self, spent: Spent) -> Self {
        Self { spent, ..self }
    }

    pub fn feeling(self, feel: Option<Feel>, told: Option<Feel>) -> Self {
        Self { feel, told, ..self }
    }

    pub fn differing(self, ways: Option<Ways4>) -> Self {
        Self { ways, ..self }
    }
}

/// 話を聞いているあいだに、先に進めたこと
#[derive(Debug, Clone, Copy, Default)]
struct Ahead {
    stt: Option<f32>,
    /// 頭脳に先に頼んだ時刻と、その返事の最初の文字が届いた時刻
    asked: Option<Instant>,
    came: Option<Instant>,
    /// 捨てた用意の数と、最後に捨てた時刻
    drops: u32,
    dropped: Option<Instant>,
    /// 頭脳を起動した
    cold: bool,
}

/// 先に考え始めた返事を、どうしたか
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Early {
    /// 続きを使った
    Used,
    /// 言い終えたところの用意を捨てて、頼み直した
    Dropped,
    /// 言い終えたところでは、先に考え始めなかった（話の途中で捨てたものは `drops` にだけ数える）
    None,
}

/// 返事がどう終わったか
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum End {
    Said,
    /// 言うことがなく、黙った（決定 086）
    Silent,
    Stopped,
    Failed,
}

/// 会話と食い違った返事の、原因の候補。使う人が選ぶ
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Cause {
    /// 聞き間違い
    Misheard,
    /// ほかの人の声
    Voices,
    /// 渡した情報
    Notes,
    /// 頭脳そのもの
    Brain,
    Unknown,
}

/// 進んでいる 1 往復
struct Turn {
    at: String,
    said: Said,
    sent: Instant,
    /// 頭脳に渡しはじめた時刻。先に考え始めた返事を使ったら、その時刻
    asked: Option<Instant>,
    came: Option<Instant>,
    /// 画面か声に出せる、最初の文字
    first: Option<Instant>,
    early: Early,
    drops: u32,
    cold: bool,
    /// 反応の予測を添えていれば Some。当たって出だしから話したら true
    guess: Option<bool>,
    with: String,
    /// 声のワーカーに渡した、返事の番号
    speech: Option<u64>,
    sounded: Option<Instant>,
    making: Option<f32>,
    end: Option<End>,
    /// この返事の途中で、道具を使った
    tooled: bool,
    /// 言い足されて、やめた
    taken_back: bool,
    /// 頭脳が返事を返し終えた。このあとは、やめない
    settled: bool,
    /// 直前の返事をやめて、合わせて答え直している
    again: bool,
    /// 待たせた返事の字数
    behind: Option<usize>,
    heard: String,
    reply: String,
    /// 始めたときの `FORGOTTEN` と `CLEARED`
    born: [u64; 2],
}

struct Now {
    ahead: Ahead,
    turn: Option<Turn>,
    /// いちばん新しく終わった、声の返事の字数
    letters: usize,
    /// 次の 1 往復は、やめた返事の答え直し
    again: bool,
}

static NOW: Mutex<Now> = Mutex::new(Now { ahead: Ahead { stt: None, asked: None, came: None, drops: 0, dropped: None, cold: false }, turn: None, letters: 0, again: false });

/// 残す 1 往復（秒）。会話の中身は入れない
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Row {
    at: String,
    /// 話し終わりを待つ。キーで話したときは None
    wait: Option<f32>,
    /// 文字にする（待つあいだに済んでいれば、ほぼ 0）
    text: f32,
    /// 前の返事が終わるのを待つ
    held: f32,
    /// 考える（最初の文字まで）
    think: Option<f32>,
    /// 声にする（最初の文字から、音が出るまで）
    voice: Option<f32>,
    /// 重なりを引かない、仕事の時間：文字起こし・頭脳の最初の文字まで・はじめの文を受け取ってから鳴るまで
    stt: Option<f32>,
    brain: Option<f32>,
    making: Option<f32>,
    early: Early,
    /// この話のあいだに捨てた用意の数
    drops: u32,
    /// 頭脳の起動がふくまれる
    cold: bool,
    /// 反応の予測を添えたか（決定 103）。当たって出だしから話したら true
    #[serde(default, skip_serializing_if = "Option::is_none")]
    guess: Option<bool>,
    /// 頭脳・モデル・エフォート
    with: String,
    /// 聞いたことばと返事の字数
    letters: [usize; 2],
    /// 前の返事を待ったときの、理由・待たせた返事の字数・まとめて送ったことばの数
    #[serde(default, skip_serializing_if = "Option::is_none")]
    why: Option<Why>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    behind: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    queued: Option<u32>,
    /// 声が鳴る前に言い足されて、この返事をやめた
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    taken_back: bool,
    /// 文字にする（`text`）の内訳。待ち受けで聞いたものだけ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    steps: Option<Steps>,
    end: End,
    /// 会話と食い違った返事の印
    #[serde(default, skip_serializing_if = "Option::is_none")]
    off: Option<Cause>,
}

impl Row {
    /// 話し終えてから、返事が鳴るまで。鳴らなかったら None
    fn total(&self) -> Option<f32> {
        Some(self.wait.unwrap_or(0.0) + self.text + self.held + self.think? + self.voice?)
    }
}

fn seconds(from: Instant, to: Instant) -> f32 {
    (to.saturating_duration_since(from).as_secs_f32() * 1000.0).round() / 1000.0
}

impl Turn {
    fn new(said: Said, heard: &str, now: Instant) -> Self {
        Self {
            at: chrono::Local::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, false),
            said,
            sent: now,
            asked: None,
            came: None,
            first: None,
            early: Early::None,
            drops: 0,
            cold: false,
            guess: None,
            with: String::new(),
            speech: None,
            sounded: None,
            making: None,
            end: None,
            tooled: false,
            taken_back: false,
            settled: false,
            again: false,
            behind: None,
            heard: heard.into(),
            reply: String::new(),
            born: [FORGOTTEN.load(Ordering::SeqCst), CLEARED.load(Ordering::SeqCst)],
        }
    }

    fn row(&self) -> Row {
        let gap = |from: Option<Instant>, to: Option<Instant>| Some(seconds(from?, to?));
        Row {
            at: self.at.clone(),
            wait: gap(self.said.ended, Some(self.said.closed)),
            text: seconds(self.said.closed, self.said.texted),
            held: seconds(self.said.texted, self.sent),
            think: gap(Some(self.sent), self.first),
            voice: gap(self.first, self.sounded),
            stt: self.said.stt,
            brain: gap(self.asked, self.came),
            making: self.making,
            early: self.early,
            drops: self.drops,
            cold: self.cold,
            guess: self.guess,
            with: self.with.clone(),
            letters: [self.heard.chars().count(), self.reply.chars().count()],
            why: self.said.waited,
            behind: self.behind,
            queued: self.said.waited.map(|_| self.said.queued),
            taken_back: self.taken_back,
            steps: self.said.spent.steps(self.said.closed),
            end: self.end.unwrap_or(End::Failed),
            off: None,
        }
    }
}

impl Now {
    /// 返事を作っている途中の 1 往復
    fn open(&mut self) -> Option<&mut Turn> {
        self.turn.as_mut().filter(|turn| turn.end.is_none())
    }

    fn listen(&mut self) {
        // 送ってから頭脳に渡すまでのあいだは、その話の用意を忘れない
        if self.open().is_none_or(|turn| turn.asked.is_some()) {
            self.ahead = Ahead::default();
        }
    }

    /// 声で話しかけられた返事を始める。前の 1 往復を返す
    fn send(&mut self, said: Said, heard: &str, now: Instant) -> Option<Turn> {
        let mut turn = Turn::new(said, heard, now);
        turn.again = std::mem::take(&mut self.again);
        turn.behind = said.waited.map(|_| self.letters);
        self.turn.replace(turn)
    }

    /// いま、前の返事は何をしているか。`answering` は、頭脳が考えているか
    fn why(&self, answering: bool) -> Why {
        match &self.turn {
            Some(turn) if turn.end.is_none() && turn.tooled => Why::Tool,
            Some(turn) if turn.end.is_none() && turn.first.is_none() => Why::Think,
            Some(turn) if turn.sounded.is_none() && (turn.end.is_none() || !answering) => Why::Voice,
            _ if answering && self.turn.as_ref().is_none_or(|turn| turn.end.is_some()) => Why::Think,
            _ => Why::Read,
        }
    }

    /// 考えている返事を、言い足しのためにやめてよければ、印を付けて true。
    /// 声がまだ鳴っていない声の返事だけ。道具を使ったあとと、答え直しの途中は、やめない
    fn take_back(&mut self) -> bool {
        let Some(turn) = self.open().filter(|turn| turn.asked.is_some() && turn.sounded.is_none() && !turn.tooled && !turn.again && !turn.taken_back && !turn.settled) else {
            return false;
        };
        turn.taken_back = true;
        self.again = true;
        true
    }

    /// 頭脳が返事を返した。もうやめられない。その前にやめていれば true
    fn settle(&mut self) -> bool {
        let Some(turn) = self.open() else { return false };
        turn.settled = true;
        turn.taken_back
    }

    fn asking(&mut self, used: bool, with: String, now: Instant) {
        let ahead = self.ahead;
        let Some(turn) = self.open().filter(|turn| turn.asked.is_none()) else { return };
        turn.early = if used { Early::Used } else if ahead.dropped >= turn.said.ended && ahead.dropped.is_some() { Early::Dropped } else { Early::None };
        turn.asked = ahead.asked.filter(|_| used).or(Some(now));
        turn.came = ahead.came.filter(|_| used);
        (turn.drops, turn.cold, turn.with) = (ahead.drops, ahead.cold, with);
        self.ahead = Ahead::default();
    }

    fn letter(&mut self, now: Instant) {
        if let Some(turn) = self.open().filter(|turn| turn.asked.is_some()) {
            turn.came.get_or_insert(now);
            turn.first.get_or_insert(now);
        }
    }

    fn sounded(&mut self, answer: u64, making: f32, now: Instant) {
        if let Some(turn) = self.turn.as_mut().filter(|turn| turn.speech == Some(answer) && turn.sounded.is_none()) {
            (turn.sounded, turn.making) = (Some(now), Some(making));
        }
    }

    /// 残せるところまで進んだ 1 往復（`at`）を取り出す。`late` なら、声を待たない
    fn finished(&mut self, at: &str, late: bool) -> Option<Turn> {
        self.turn.take_if(|turn| turn.at == at && turn.end.is_some() && (late || turn.sounded.is_some()))
    }
}

/// 新しい話を聞きはじめた
pub fn listen() {
    lock(&NOW).listen();
}

/// 声を文字にし終えた。`since` は、始めた時刻
pub fn transcribed(since: Instant) {
    lock(&NOW).ahead.stt = Some(seconds(since, Instant::now()));
}

/// 頭脳に、先に頼みはじめた（決定 071）
pub fn ahead() {
    let mut now = lock(&NOW);
    (now.ahead.asked, now.ahead.came) = (Some(Instant::now()), None);
}

/// 先に頼んだ返事の、最初の文字が届いた
pub fn came_ahead() {
    lock(&NOW).ahead.came.get_or_insert_with(Instant::now);
}

/// 先に頼んだ返事を捨てた
pub fn dropped() {
    let mut now = lock(&NOW);
    now.ahead.drops += 1;
    now.ahead.dropped = Some(Instant::now());
    (now.ahead.asked, now.ahead.came) = (None, None);
}

/// 頭脳を起動した
pub fn started() {
    lock(&NOW).ahead.cold = true;
}

/// 声で聞いたことばを、チャットに送った
pub fn sent(app: &AppHandle, said: Said, heard: &str) {
    let last = lock(&NOW).send(said, heard, Instant::now());
    // 前の返事は、声が鳴らないまま次の話になった
    if let Some(last) = last.filter(|last| last.end.is_some()) {
        let app = app.clone();
        std::thread::spawn(move || keep(&app, last));
    }
}

/// 返事の途中で、道具を使った
pub fn tool() {
    if let Some(turn) = lock(&NOW).open() {
        turn.tooled = true;
    }
}

pub fn why(answering: bool) -> Why {
    lock(&NOW).why(answering)
}

pub fn settle() -> bool {
    lock(&NOW).settle()
}

pub fn take_back() -> bool {
    lock(&NOW).take_back()
}

/// いまの返事は、言い足されてやめた
pub fn taken_back() -> bool {
    lock(&NOW).open().is_some_and(|turn| turn.taken_back)
}

/// 頭脳に渡す。`used` は、先に考え始めた返事の続きを使うか
pub fn asking(used: bool, with: String) {
    lock(&NOW).asking(used, with, Instant::now());
}

/// 反応の予測を添えた返事。`hit` なら、当たって出だしから話した
pub fn guessed(hit: bool) {
    if let Some(turn) = lock(&NOW).open() {
        turn.guess = Some(hit);
    }
}

/// 返事を読み上げる番号が決まった
pub fn speech(number: u64) {
    if let Some(turn) = lock(&NOW).open().filter(|turn| turn.asked.is_some()) {
        turn.speech.get_or_insert(number);
    }
}

/// 返事の文字が届いた
pub fn letter() {
    lock(&NOW).letter(Instant::now());
}

/// 返事 `answer` の声が鳴りはじめた。`making` は、その文を受け取ってからの時間（秒）
pub fn sounded(answer: u64, making: f32) {
    lock(&NOW).sounded(answer, making, Instant::now());
}

/// 返事が終わった。`aloud` なら、声が鳴るのを待ってから残す
pub fn done(app: &AppHandle, end: End, reply: &str, aloud: bool) {
    let at = {
        let mut now = lock(&NOW);
        if !reply.is_empty() {
            // 途中を流さない頭脳では、終わりが最初の文字
            now.letter(Instant::now());
        }
        let Some(turn) = now.open() else { return };
        turn.end = Some(end);
        turn.reply = reply.into();
        let at = turn.at.clone();
        now.letters = reply.chars().count();
        at
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let since = Instant::now();
        let wait = if aloud && end == End::Said { SOUND_WAIT } else { Duration::ZERO };
        loop {
            let late = since.elapsed() >= wait;
            // `NOW` を持ったまま `keep` を呼ばない（ファイルを書くあいだ、会話を待たせる）
            let turn = lock(&NOW).finished(&at, late);
            if let Some(turn) = turn {
                return keep(&app, turn);
            }
            if late {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    });
}

/// 何かを忘れさせた回数と、記録を消した回数。始めたあとに増えていたら、その 1 往復のことば・記録は残さない
static FORGOTTEN: AtomicU64 = AtomicU64::new(0);
static CLEARED: AtomicU64 = AtomicU64::new(0);

/// 記録のファイルを、1 か所ずつ触る。`NOW` を持ったまま取らない
static LOG: Mutex<()> = Mutex::new(());

/// 1 往復のことば（いつの・聞いたことば・返事）。アプリを閉じるまで
static SPOKEN: Mutex<VecDeque<(String, String, String)>> = Mutex::new(VecDeque::new());

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    home(app).map(|home| home.join("pace").join("log.jsonl")).ok_or("アプリのデータのフォルダがない".into())
}

fn keep(app: &AppHandle, turn: Turn) {
    // 書けなくても、会話は続ける
    if let Err(e) = file(app).and_then(|path| keep_in(&path, turn).map_err(|e| e.to_string())) {
        eprintln!("返事までの時間を記録できなかった: {e}");
        return;
    }
    let _ = app.emit_to("settings", "hear-pace", ());
}

fn keep_in(path: &Path, turn: Turn) -> std::io::Result<()> {
    let _turn = lock(&LOG);
    if turn.born[1] != CLEARED.load(Ordering::SeqCst) {
        return Ok(());
    }
    append(path, &turn.row())?;
    let mut spoken = lock(&SPOKEN);
    // 忘れさせるほうも、`SPOKEN` を取ってから数える
    if turn.born[0] == FORGOTTEN.load(Ordering::SeqCst) {
        // 返事をしなかったことばは、画面にも出さない（決定 100）
        let heard = if turn.end == Some(End::Silent) { String::new() } else { turn.heard };
        spoken.push_back((turn.at, heard, turn.reply));
        let extra = spoken.len().saturating_sub(WORDS);
        spoken.drain(..extra);
    }
    Ok(())
}

/// 使う人が何かを忘れさせた：ここに置いたことばは、全部忘れる
pub fn forget_words(app: &AppHandle) {
    forget();
    super::predict::forget();
    let _ = app.emit_to("settings", "hear-pace", ());
}

fn forget() {
    let mut spoken = lock(&SPOKEN);
    FORGOTTEN.fetch_add(1, Ordering::SeqCst);
    spoken.clear();
}

/// 何回分か・真ん中の値・遅いほうの値（10 回のうち 9 回は、これより早い）
#[derive(Debug, PartialEq, Serialize)]
struct Spread {
    count: usize,
    middle: f32,
    slow: f32,
}

fn spread(values: impl Iterator<Item = Option<f32>>) -> Option<Spread> {
    let mut values: Vec<f32> = values.flatten().collect();
    values.sort_by(f32::total_cmp);
    let at = |tenths: usize| values.get((values.len() * tenths).div_ceil(10).checked_sub(1)?).copied();
    Some(Spread { count: values.len(), middle: at(5)?, slow: at(9)? })
}

/// 画面に出す 1 往復
#[derive(Serialize)]
struct Shown {
    #[serde(flatten)]
    row: Row,
    total: Option<f32>,
    /// アプリを閉じるまでのことば
    heard: Option<String>,
    reply: Option<String>,
}

/// 頭脳・モデル・エフォートごとの分
#[derive(Debug, PartialEq, Serialize)]
struct Group {
    /// 前の版の記録には、ないことがある
    with: String,
    count: usize,
    /// 頼んでから、頭脳が最初の文字を返すまで
    brain: Option<Spread>,
    /// 話し終えてから、返事が鳴るまで
    total: Option<Spread>,
    /// 会話と食い違った返事の数
    off: usize,
}

#[derive(Serialize)]
pub struct State {
    count: usize,
    /// 待つ・文字にする・考える・声にする・合計
    stages: [Option<Spread>; 5],
    /// 文字起こし・頭脳・声づくり（重なりを引かない）
    work: [Option<Spread>; 3],
    /// 前の返事を待ってから送った数（合計に入れない）
    held: usize,
    early: BTreeMap<Early, usize>,
    drops: u32,
    /// 反応の予測を添えた返事の数と、そのうち当たった数
    guesses: [usize; 2],
    causes: BTreeMap<Cause, usize>,
    /// 最後に使ったのが新しいものから
    brains: Vec<Group>,
    /// 新しいものから
    recent: Vec<Shown>,
}

/// 合計。前の返事などを待ってから送ったものは、入れない
fn whole(row: &Row) -> Option<f32> {
    row.total().filter(|_| row.held < HELD)
}

fn by_brain(rows: &[Row]) -> Vec<Group> {
    let mut groups: Vec<(&str, Vec<&Row>)> = Vec::new();
    for row in rows.iter().rev() {
        match groups.iter_mut().find(|(with, _)| *with == row.with) {
            Some((_, rows)) => rows.push(row),
            None => groups.push((&row.with, vec![row])),
        }
    }
    let group = |(with, rows): (&str, Vec<&Row>)| Group {
        with: with.into(),
        count: rows.len(),
        brain: spread(rows.iter().map(|row| row.brain)),
        total: spread(rows.iter().map(|row| whole(row))),
        off: rows.iter().filter(|row| row.off.is_some()).count(),
    };
    groups.into_iter().map(group).collect()
}

fn summary(rows: &[Row], limit: usize, words: &VecDeque<(String, String, String)>) -> State {
    let count = |name: fn(&Row) -> Option<Early>| {
        let mut counts = BTreeMap::new();
        rows.iter().filter_map(name).for_each(|early| *counts.entry(early).or_default() += 1);
        counts
    };
    let mut causes = BTreeMap::new();
    rows.iter().filter_map(|row| row.off).for_each(|cause| *causes.entry(cause).or_default() += 1);
    let stage = |value: fn(&Row) -> Option<f32>| spread(rows.iter().map(value));
    let shown = |row: &Row| {
        let words = words.iter().find(|(at, ..)| *at == row.at);
        Shown { total: row.total(), heard: words.map(|w| w.1.clone()), reply: words.map(|w| w.2.clone()), row: row.clone() }
    };
    State {
        count: rows.len(),
        stages: [
            stage(|row| row.wait),
            stage(|row| Some(row.text)),
            stage(|row| row.think),
            stage(|row| row.voice),
            stage(whole),
        ],
        work: [stage(|row| row.stt), stage(|row| row.brain), stage(|row| row.making)],
        held: rows.iter().filter(|row| row.held >= HELD).count(),
        early: count(|row| Some(row.early)),
        drops: rows.iter().map(|row| row.drops).sum(),
        guesses: [rows.iter().filter(|row| row.guess.is_some()).count(), rows.iter().filter(|row| row.guess == Some(true)).count()],
        causes,
        brains: by_brain(rows),
        recent: rows.iter().rev().take(limit).map(shown).collect(),
    }
}

/// いまの記録。新しいほうから limit 件。Windows でなければ None
#[tauri::command(async)]
pub fn hear_pace(app: AppHandle, limit: usize) -> Option<State> {
    let path = cfg!(windows).then(|| file(&app).ok()).flatten()?;
    let rows = {
        let _turn = lock(&LOG);
        read_rows(&path)
    };
    let words = lock(&SPOKEN);
    Some(summary(&rows, limit, &words))
}

/// 会話と食い違った返事の印を付ける。`cause` がなければ外す
#[tauri::command(async)]
pub fn hear_pace_mark(app: AppHandle, at: String, cause: Option<Cause>) -> Result<(), String> {
    let path = file(&app)?;
    let _turn = lock(&LOG);
    rewrite_rows(&path, true, |row: &mut Row| {
        if row.at == at {
            row.off = cause;
        }
    })
    .map_err(|e| format!("印を付けられなかった: {e}"))
}

/// 記録とことばを、すべて消す
#[tauri::command(async)]
pub fn hear_pace_clear(app: AppHandle) -> Result<(), String> {
    clear_in(&file(&app)?)
}

fn clear_in(path: &Path) -> Result<(), String> {
    let _turn = lock(&LOG);
    CLEARED.fetch_add(1, Ordering::SeqCst);
    forget();
    remove(&crate::download::part_of(path))?;
    remove(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 話し終えてから `ms` ミリ秒たった時刻
    fn at(start: Instant, ms: u64) -> Instant {
        start + Duration::from_millis(ms)
    }

    /// 話し終えて 1.2 秒で決まり、0.1 秒で文字になって、すぐ送った
    fn now(start: Instant, ahead: Ahead) -> Now {
        let said = Said { ended: Some(start), closed: at(start, 1200), texted: at(start, 1300), stt: Some(0.4), feel: None, told: None, ways: None, waited: None, queued: 0, spent: Spent::default() };
        Now { ahead, turn: Some(Turn::new(said, "おはよう", at(start, 1300))), letters: 0, again: false }
    }

    fn finish(mut now: Now, start: Instant) -> Row {
        now.letter(at(start, 3300));
        now.letter(at(start, 3400));
        now.turn.as_mut().unwrap().speech = Some(7);
        now.sounded(6, 9.0, at(start, 3500));
        now.sounded(7, 0.6, at(start, 4100));
        now.sounded(7, 0.7, at(start, 6000));
        let turn = now.turn.as_mut().unwrap();
        turn.end = Some(End::Said);
        let at = turn.at.clone();
        now.finished(&at, false).unwrap().row()
    }

    #[test]
    fn the_stages_add_up_to_the_time_until_the_voice() {
        let start = Instant::now();
        let mut now = now(start, Ahead::default());
        now.letter(at(start, 1350));
        now.asking(false, "Claude Code".into(), at(start, 1400));
        let row = finish(now, start);
        assert_eq!((row.wait, row.text, row.held, row.think, row.voice), (Some(1.2), 0.1, 0.0, Some(2.0), Some(0.8)));
        assert!((row.total().unwrap() - 4.1).abs() < 1e-4);
        assert_eq!((row.early, row.stt, row.brain, row.making), (Early::None, Some(0.4), Some(1.9), Some(0.6)));
        assert_eq!(row.letters, [4, 0]);
    }

    /// 並べた仕事は、かかった時間と、話し終わりと決まってから待たせた時間を分けて残す
    #[test]
    fn the_steps_show_what_the_words_waited_for() {
        let start = Instant::now();
        let mut now = now(start, Ahead::default());
        now.turn.as_mut().unwrap().said.spent = Spent {
            early: true,
            lost: 0.0,
            stt: Some((at(start, 900), at(start, 1100))),
            score: Some((at(start, 900), at(start, 4400))),
            score_ms: Some(500),
            tone: None,
            got: Some(at(start, 4400)),
            check: 0.25,
        };
        let steps = now.turn.unwrap().row().steps.unwrap();
        assert_eq!(steps.stt, Some(Job { took: 0.2, after: 0.0, queued: None }));
        assert_eq!(steps.score, Some(Job { took: 3.5, after: 3.2, queued: Some(3.0) }));
        assert_eq!((steps.early, steps.got, steps.tone, steps.check), (true, 3.2, None, 0.25));
    }

    /// 先に考え始めた分は、待つ時間と重なる。段階には足さず、仕事の時間にだけ入れる
    #[test]
    fn work_done_ahead_is_not_counted_twice() {
        let start = Instant::now();
        // 1 つ目の用意は、話の途中で捨てた
        let ahead = Ahead { asked: Some(at(start, 1100)), came: Some(at(start, 3000)), drops: 1, dropped: start.checked_sub(Duration::from_secs(1)), ..Ahead::default() };
        let mut used = now(start, ahead);
        used.asking(true, String::new(), at(start, 1310));
        let row = finish(used, start);
        assert_eq!((row.early, row.brain, row.think, row.drops), (Early::Used, Some(1.9), Some(2.0), 1));
        assert!((row.total().unwrap() - 4.1).abs() < 1e-4);
        let without = Ahead { asked: None, came: None, ..ahead };
        for (ahead, early) in [(Ahead { dropped: Some(at(start, 1350)), ..without }, Early::Dropped), (without, Early::None)] {
            let mut again = now(start, ahead);
            again.asking(false, String::new(), at(start, 1400));
            let row = finish(again, start);
            assert_eq!((row.early, row.brain, row.drops), (early, Some(1.9), 1));
        }
    }

    #[test]
    fn a_new_talk_forgets_the_last_one_but_not_what_is_being_sent() {
        let start = Instant::now();
        let mut now = now(start, Ahead { drops: 2, ..Ahead::default() });
        now.listen();
        assert_eq!(now.ahead.drops, 2, "まだ頭脳に渡していない");
        now.asking(false, String::new(), start);
        now.ahead.drops = 1;
        now.listen();
        assert_eq!((now.ahead.drops, now.turn.unwrap().drops), (0, 2));
    }

    #[test]
    fn an_answer_without_a_voice_is_kept_when_the_wait_is_over() {
        let start = Instant::now();
        let mut now = now(start, Ahead::default());
        let at = now.turn.as_ref().unwrap().at.clone();
        assert!(now.finished(&at, true).is_none(), "まだ返事の途中");
        now.turn.as_mut().unwrap().end = Some(End::Silent);
        assert!(now.finished(&at, false).is_none() && now.finished("ほか", true).is_none());
        let row = now.finished(&at, true).unwrap().row();
        assert_eq!((row.think, row.voice, row.total()), (None, None, None));
    }

    #[test]
    fn why_a_word_waits_follows_the_reply() {
        let start = Instant::now();
        let mut now = now(start, Ahead::default());
        assert_eq!(now.why(true), Why::Think);
        now.asking(false, String::new(), start);
        now.letter(start);
        assert_eq!(now.why(true), Why::Voice);
        now.turn.as_mut().unwrap().speech = Some(1);
        now.sounded(1, 0.1, start);
        assert_eq!(now.why(true), Why::Read);
        now.turn.as_mut().unwrap().tooled = true;
        assert_eq!(now.why(true), Why::Tool);
        now.turn.as_mut().unwrap().end = Some(End::Said);
        assert_eq!(now.why(false), Why::Read);
        // 打ったことばに答えている
        assert_eq!(now.why(true), Why::Think);
        now.turn.as_mut().unwrap().sounded = None;
        assert_eq!(now.why(false), Why::Voice);
    }

    #[test]
    fn a_reply_is_taken_back_only_before_it_sounds_and_only_once() {
        let start = Instant::now();
        let asked = || {
            let mut now = now(start, Ahead::default());
            now.asking(false, String::new(), start);
            now
        };
        assert!(!now(start, Ahead::default()).take_back(), "頭脳に渡す前");
        let mut tooled = asked();
        tooled.turn.as_mut().unwrap().tooled = true;
        assert!(!tooled.take_back());
        let mut sounded = asked();
        sounded.turn.as_mut().unwrap().speech = Some(1);
        sounded.sounded(1, 0.1, start);
        assert!(!sounded.take_back());
        let mut finished = asked();
        assert!(!finished.settle());
        assert!(!finished.take_back(), "頭脳が返し終えたあと");
        let mut now = asked();
        assert!(now.take_back() && !now.take_back());
        assert!(now.settle(), "やめた返事は、返し終えたあとも、やめたまま");
        assert!(now.turn.as_ref().unwrap().row().taken_back);
        now.letters = 12;
        let said = Said { waited: Some(Why::Think), queued: 2, ..now.turn.as_ref().unwrap().said };
        now.send(said, "あと", start);
        now.asking(false, String::new(), start);
        assert!(!now.take_back(), "答え直しは、もうやめない");
        let row = now.turn.as_ref().unwrap().row();
        assert_eq!((row.why, row.behind, row.queued, row.taken_back), (Some(Why::Think), Some(12), Some(2), false));
    }

    fn row(total: f32) -> Row {
        Row { at: total.to_string(), wait: Some(1.0), text: 0.0, held: 0.0, think: Some(total - 1.5), voice: Some(0.5), stt: None, brain: None, making: None, early: Early::None, drops: 1, cold: false, guess: None, with: String::new(), letters: [1, 2], why: None, behind: None, queued: None, taken_back: false, steps: None, end: End::Said, off: None }
    }

    #[test]
    fn the_middle_and_the_slow_value_are_real_ones() {
        assert_eq!(spread([None].into_iter()), None);
        assert_eq!(spread([Some(2.0), None].into_iter()), Some(Spread { count: 1, middle: 2.0, slow: 2.0 }));
        assert_eq!(spread((1..=10).rev().map(|n| Some(n as f32))), Some(Spread { count: 10, middle: 5.0, slow: 9.0 }));
        assert_eq!(spread((1..=11).map(|n| Some(n as f32))), Some(Spread { count: 11, middle: 6.0, slow: 10.0 }));
    }

    #[test]
    fn a_held_answer_is_left_out_of_the_total() {
        let rows = [row(3.0), Row { held: 8.0, off: Some(Cause::Notes), early: Early::Used, ..row(4.0) }, Row { off: Some(Cause::Notes), ..row(5.0) }];
        let words = VecDeque::from([("5".to_string(), "聞いた".to_string(), "返した".to_string())]);
        let state = summary(&rows, 2, &words);
        assert_eq!((state.count, state.held, state.drops), (3, 1, 3));
        assert_eq!(state.stages[4], Some(Spread { count: 2, middle: 3.0, slow: 5.0 }));
        assert_eq!(state.stages[2].as_ref().unwrap().count, 3);
        assert_eq!(state.causes, BTreeMap::from([(Cause::Notes, 2)]));
        assert_eq!(state.early, BTreeMap::from([(Early::Used, 1), (Early::None, 2)]));
        assert_eq!(state.recent.iter().map(|r| (r.row.at.as_str(), r.reply.as_deref())).collect::<Vec<_>>(), [("5", Some("返した")), ("4", None)]);
    }

    #[test]
    fn each_brain_has_its_own_numbers() {
        let with = |total: f32, with: &str| Row { with: with.into(), brain: Some(total - 2.0), ..row(total) };
        let rows = [with(9.0, "Antigravity・high"), Row { off: Some(Cause::Brain), ..with(3.0, "Claude Code・low") }, Row { held: 5.0, ..with(8.0, "Antigravity・high") }, with(4.0, "Claude Code・low")];
        let groups = by_brain(&rows);
        assert_eq!(groups.iter().map(|g| (g.with.as_str(), g.count, g.off)).collect::<Vec<_>>(), [("Claude Code・low", 2, 1), ("Antigravity・high", 2, 0)]);
        assert_eq!(groups[0].total, Some(Spread { count: 2, middle: 3.0, slow: 4.0 }));
        assert_eq!(groups[1].total, Some(Spread { count: 1, middle: 9.0, slow: 9.0 }), "待ってから送ったものは入れない");
        assert_eq!(groups[1].brain, Some(Spread { count: 2, middle: 6.0, slow: 7.0 }));
        assert_eq!(by_brain(&[]), []);
    }

    /// ファイルには、ことばを書かない。印は、あとから付けて外せる
    #[test]
    fn the_file_holds_numbers_and_marks_only() {
        let dir = std::env::temp_dir().join(format!("nemu-pace-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("log.jsonl");
        let mut turn = now(Instant::now(), Ahead::default()).turn.unwrap();
        (turn.end, turn.reply) = (Some(End::Said), "ひみつの返事".into());
        // 内訳の入った行も、書いて読み戻せる
        let closed = turn.said.closed;
        let job = Some((closed, closed + Duration::from_millis(400)));
        turn.said.spent = Spent { lost: 0.1, stt: job, score: job, score_ms: Some(100), tone: job, got: job.map(|job| job.1), ..Spent::default() };
        assert!(turn.row().steps.is_some());
        append(&path, &turn.row()).unwrap();
        append(&path, &row(4.0)).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("おはよう") && !text.contains("ひみつ"), "{text}");
        let mark = |cause| rewrite_rows(&path, true, |row: &mut Row| if row.at == "4" { row.off = cause }).unwrap();
        mark(Some(Cause::Voices));
        assert_eq!(read_rows::<Row>(&path).iter().map(|row| row.off).collect::<Vec<_>>(), [None, Some(Cause::Voices)]);
        mark(None);
        assert_eq!(read_rows::<Row>(&path), [turn.row(), row(4.0)]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    fn ended(heard: &str) -> Turn {
        let mut turn = now(Instant::now(), Ahead::default()).turn.unwrap();
        (turn.end, turn.heard) = (Some(End::Said), heard.into());
        turn
    }

    /// 書いている途中・待っているあいだに消した・忘れさせたものは、あとから戻らない。重なっても止まらない
    #[test]
    fn what_was_cleared_or_forgotten_does_not_come_back() {
        let dir = std::env::temp_dir().join(format!("nemu-pace-clear-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("log.jsonl");
        let kept = |heard: &str| lock(&SPOKEN).iter().any(|spoken| spoken.1 == heard);
        keep_in(&path, ended("のこす")).unwrap();
        assert!(kept("のこす") && read_rows::<Row>(&path).len() == 1);
        let late = ended("わすれる");
        forget();
        assert!(!kept("のこす"));
        keep_in(&path, late).unwrap();
        assert!(!kept("わすれる") && read_rows::<Row>(&path).len() == 2, "数は残る");
        let late = ended("けす");
        clear_in(&path).unwrap();
        keep_in(&path, late).unwrap();
        assert!(!kept("けす") && !path.exists());

        let (done, wait) = std::sync::mpsc::channel();
        let other = path.clone();
        let threads = [
            std::thread::spawn(move || (0..200).for_each(|_| keep_in(&path, ended("かさなる")).unwrap())),
            std::thread::spawn(move || (0..200).for_each(|_| clear_in(&other).unwrap())),
            std::thread::spawn(|| (0..2000).for_each(|_| listen())),
        ];
        std::thread::spawn(move || {
            threads.into_iter().for_each(|thread| thread.join().unwrap());
            done.send(()).unwrap();
        });
        wait.recv_timeout(Duration::from_secs(30)).expect("止まらずに終わる");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
