//! 聞こえた声が、話・笑い声・歌のどれらしいかを見分ける（NEMU-Lab #304。決定 090）。音の種類を見分ける小さなモデル（CED-tiny）を、この PC の中で動かす。
//! 点数は、聞き分けの記録（who.rs）と、NEMU. の表情と話し方（feel.rs）に使う。答えるかには使わない。音声は残さない

use super::{
    engine,
    who::{lock, why},
};
use crate::download;
use serde::{Deserialize, Serialize};
use std::{
    ops::RangeInclusive,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicU32, Ordering},
        Mutex,
    },
};
use tauri::AppHandle;

#[cfg(windows)]
pub mod tagger;
#[cfg(windows)]
pub use engine::Tagger;

/// 取るファイル 1 つ：名前・大きさ・SHA-256
struct File(&'static str, u64, &'static str);

/// 取る場所。中身が変わらないように、版（コミット）まで書く
const FROM: &str = "https://huggingface.co/k2-fsa/sherpa-onnx-ced-tiny-audio-tagging-2024-04-19/resolve/efe3a5cfad74e56598d855d055006903adc00e38";
/// 音の種類を見分けるモデル（CED-tiny。画面に作者を出す）
const MODEL: File = File("model.int8.onnx", 6_133_417, "73aa22e783115f6a4ae169b36089907e07d0fd44795595eddea9c1bfc74cc945");
/// 音の種類の番号と名前の表
const LABELS: File = File("class_labels_indices.csv", 14_675, "cdd1049833c4b86127c2773ac0d14a2754b6a6d0d1798002ed5c66e699708429");

/// 音の速さ
const RATE: usize = 16_000;

/// 「笑い」「歌」「話」とみる、AudioSet の音の種類の番号（`LABELS_FILE` の 1 列め）
const LAUGHS: RangeInclusive<i32> = 16..=21;
const SONGS: RangeInclusive<i32> = 27..=37;
const SPEECH: RangeInclusive<i32> = 0..=6;
#[cfg(windows)]
const MUSIC: RangeInclusive<i32> = 137..=137;
/// ざわめき・人ごみ・遊ぶ子どもたち
#[cfg(windows)]
const CROWD: RangeInclusive<i32> = 68..=71;

/// 境（仮の値。調査の録音で選んだもの。決定 090）
const LAUGH: f32 = 0.2;
/// 聞き取ったセリフが笑い声の形なら、ここまで下げる。セリフだけでは決めない（せきも「アハ」と書かれるため）
const LAUGH_WITH_WORDS: f32 = 0.03;
const SONG: f32 = 0.1;

/// 大きさをそろえる先（二乗平均の平方根）
const LEVEL: f32 = 0.08;
/// これより短いと、見分けない（秒）
const SHORTEST: f32 = 0.2;

/// 話・笑い・歌の、それらしさ（0〜1）
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Kinds {
    talk: f32,
    laugh: f32,
    song: f32,
    /// 聞き取ったセリフが、笑い声の形だったか。セリフを残さない設定でも、これだけは残す
    pub words: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Talk,
    Laugh,
    Song,
}

/// `kinds` のうち、いちばん高い点数
fn best(tags: &[(i32, f32)], kinds: RangeInclusive<i32>) -> f32 {
    tags.iter().filter(|(kind, _)| kinds.contains(kind)).map(|(_, score)| *score).fold(0.0, f32::max)
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Kinds {
    /// `tag` は、音の種類の番号と点数を出すもの。短い笑いが長い話に埋もれないように、笑いは 1 秒ずつ見て、いちばん高いものを使う
    pub fn of(sound: &[f32], words: bool, tag: impl Fn(&[f32]) -> Vec<(i32, f32)>) -> Option<Self> {
        let sound = level(trim(sound));
        if (sound.len() as f32) < SHORTEST * RATE as f32 {
            return None;
        }
        let whole = tag(&sound);
        if whole.is_empty() {
            return None;
        }
        // 終わりの 1 秒も、はんぱにせずに見る
        let last = sound.len().saturating_sub(RATE);
        let starts = (0..last).step_by(RATE / 2).chain([last]);
        let laugh = starts.map(|from| best(&tag(&sound[from..(from + RATE).min(sound.len())]), LAUGHS)).fold(0.0, f32::max);
        Some(Self { talk: best(&whole, SPEECH), laugh, song: best(&whole, SONGS), words })
    }

    /// 笑いと歌の点数
    pub fn lively(&self) -> (f32, f32) {
        (self.laugh, self.song)
    }

    pub fn kind(&self) -> Kind {
        let laughs = self.laugh > if self.words { LAUGH_WITH_WORDS } else { LAUGH };
        match (laughs, self.song > SONG) {
            (true, true) if self.song > self.laugh => Kind::Song,
            (true, _) => Kind::Laugh,
            (false, true) => Kind::Song,
            _ => Kind::Talk,
        }
    }
}

/// はじめと終わりの、静かなところを除く
fn trim(sound: &[f32]) -> &[f32] {
    const STEP: usize = RATE / 50;
    let power = |part: &[f32]| part.iter().map(|x| x * x).sum::<f32>() / part.len() as f32;
    let loudest = sound.chunks(STEP).map(power).fold(0.0, f32::max);
    // いちばん大きいところより 35 dB 小さいところまで
    let heard = |part: &[f32]| power(part) > loudest * 10f32.powf(-3.5);
    let Some(from) = sound.chunks(STEP).position(heard) else { return &[] };
    let to = sound.chunks(STEP).rposition(heard).unwrap_or(from);
    &sound[from * STEP..((to + 1) * STEP).min(sound.len())]
}

/// 大きさをそろえる
fn level(sound: &[f32]) -> Vec<f32> {
    let now = (sound.iter().map(|x| x * x).sum::<f32>() / sound.len().max(1) as f32).sqrt();
    sound.iter().map(|x| (x * LEVEL / now.max(1e-6)).clamp(-1.0, 1.0)).collect()
}

/// 聞き取ったセリフに、笑い声の形があるか：は行の同じ字が 2 つ以上続く（「ははは」「うふふ」「ハッハッハ」）・「くすくす」など・全体が「あはっ」「ぬはっ」のような短い声
pub fn laughs(said: &str) -> bool {
    // カタカナは、ひらがなにそろえる
    let kana = |c: char| if ('ァ'..='ヶ').contains(&c) { char::from_u32(c as u32 - 0x60).unwrap_or(c) } else { c };
    let sounds: Vec<char> = said.chars().map(kana).filter(|c| c.is_alphanumeric() && !matches!(c, 'っ' | 'ー' | 'ん' | 'ぁ' | 'ぃ' | 'ぅ' | 'ぇ' | 'ぉ')).collect();
    let h = |c: char| "はひふへほ".contains(c);
    let text: String = sounds.iter().collect();
    sounds.windows(2).any(|two| two[0] == two[1] && h(two[0]))
        || ["くすくす", "けらけら", "げらげら", "くくく", "ひゃひゃ", "ふぁふぁ", "がはは"].iter().any(|laugh| text.contains(laugh))
        || matches!(sounds[..], [_, breath] | [_, _, breath] if h(breath) && "あいうえおぬむんにひふへ".contains(sounds[0]))
}

/// 読み込んだモデル。読み込めなかったら、取り直すまで試さない
enum Loaded {
    NotYet,
    Failed,
    Ready(engine::Tagger),
}

static TAGGER: Mutex<Loaded> = Mutex::new(Loaded::NotYet);
/// 取っているか・取れなかった（読み込めなかった）わけ
static FETCH: Mutex<(bool, Option<String>)> = Mutex::new((false, None));
/// モデルを取った回数（取り直したら、`another` で読み込み直す）
static FETCHED: AtomicU32 = AtomicU32::new(0);
static NEVER: AtomicBool = AtomicBool::new(false);

/// 設定の画面に返す状態
#[derive(Serialize)]
pub struct State {
    ready: bool,
    size: u64,
    fetching: bool,
    error: Option<String>,
}

/// `dir` は、モデルを置くフォルダ
pub fn state(dir: &Path) -> State {
    let (fetching, error) = lock(&FETCH).clone();
    State { ready: ready(dir), size: MODEL.1 + LABELS.1, fetching, error }
}

fn ready(dir: &Path) -> bool {
    [MODEL, LABELS].iter().all(|file| dir.join(file.0).is_file())
}

/// 取りはじめてよいか。よければ、取っていることにする（同じ途中のファイルに、2 つから書かないように）。続けて `fetch` を呼ぶ
pub fn may_fetch() -> bool {
    let mut fetch = lock(&FETCH);
    let free = !fetch.0;
    if free {
        *fetch = (true, None);
    }
    free
}

/// モデルを取る。終わるまで待つ
pub fn fetch(dir: &Path) {
    let got = [LABELS, MODEL].iter().try_for_each(|File(name, _, hash)| download::fetch(&format!("{FROM}/{name}"), &dir.join(name), hash, &NEVER));
    *lock(&TAGGER) = Loaded::NotYet;
    FETCHED.fetch_add(1, Ordering::SeqCst);
    *lock(&FETCH) = (false, got.err().map(why));
}

/// 話・笑い・歌の点数。モデルを用意していない・短すぎるなら None。セリフの形（`Kinds::words`）は、文字にしてから入れる
pub fn hear(app: &AppHandle, dir: &Path, sound: &[f32]) -> Option<Kinds> {
    if !ready(dir) {
        return None;
    }
    let mut tagger = lock(&TAGGER);
    if matches!(*tagger, Loaded::NotYet) {
        *tagger = open(app, dir).map_or_else(
            |e| {
                eprintln!("音の種類を見分けられない: {e}");
                lock(&FETCH).1 = Some(e);
                Loaded::Failed
            },
            Loaded::Ready,
        );
    }
    let Loaded::Ready(tagger) = &*tagger else { return None };
    Kinds::of(sound, false, |part| tagger.of(part))
}

/// 中身を確かめる。合わないファイルは、残さない
fn check(dir: &Path, files: &[File]) -> Result<(), String> {
    for File(name, _, hash) in files {
        let path = dir.join(name);
        if download::sha256(&path, &NEVER).map_err(why)? != *hash {
            let _ = std::fs::remove_file(&path);
            return Err(format!("{name} の中身が合わない"));
        }
    }
    Ok(())
}

/// 中身を確かめてから、モデルを読み込む（形の違うファイルで、アプリごと落ちないように）
fn open(app: &AppHandle, dir: &Path) -> Result<engine::Tagger, String> {
    check(dir, &[MODEL, LABELS])?;
    engine::Tagger::open(app, &dir.join(MODEL.0), &dir.join(LABELS.0))
}

/// まわりの音を見分けるため（notice/ear.rs）の、もう 1 つの道具。`hear` のものと分けて、返事の前の見分けを待たせない。モデルを用意していなければ None、読み込めなければ Some(None)
#[cfg(windows)]
pub fn another(app: &AppHandle) -> Option<Option<engine::Tagger>> {
    let dir = super::who::folder(app).ok()?;
    ready(&dir).then(|| {
        open(app, &dir)
            .map_err(|e| {
                eprintln!("まわりの音を見分けられない: {e}");
                lock(&FETCH).1 = Some(e);
            })
            .ok()
    })
}

#[cfg(windows)]
pub fn fetched() -> u32 {
    FETCHED.load(Ordering::SeqCst)
}

/// 話し声・曲・人ごみの点数。`sound` は、1 秒に `rate` 個
#[cfg(windows)]
pub fn around(tagger: &engine::Tagger, rate: i32, sound: &[f32]) -> Option<(f32, f32, f32)> {
    let tags = tagger.at(rate, &level(sound));
    (!tags.is_empty()).then(|| (best(&tags, SPEECH), best(&tags, MUSIC), best(&tags, CROWD)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(seconds: f32, loud: f32) -> Vec<f32> {
        (0..(seconds * RATE as f32) as usize).map(|i| (i as f32 * 0.1).sin() * loud).collect()
    }

    #[test]
    fn a_short_laugh_in_a_long_talk_is_found() {
        // 2.5〜3 秒だけが笑い。全体では、話の点数に埋もれる
        let mut sound = tone(5.7, 0.1);
        sound[RATE * 5 / 2..RATE * 3].iter_mut().for_each(|x| *x *= 3.0);
        let tag = |part: &[f32]| {
            let loud = part.iter().fold(0.0f32, |most, x| most.max(x.abs()));
            let laughs = part.len() == RATE && loud > 0.15;
            vec![(0, 0.9), (1, 0.4), (16, if laughs { 0.6 } else { 0.01 }), (20, 0.02), (27, 0.03), (137, 0.99)]
        };
        assert_eq!(Kinds::of(&sound, false, tag), Some(Kinds { talk: 0.9, laugh: 0.6, song: 0.03, words: false }));
        assert_eq!(Kinds::of(&tone(0.1, 0.1), false, tag), None, "短すぎる");
        assert_eq!(Kinds::of(&[0.0; RATE], false, |_| panic!("音がない")), None);
        assert_eq!(Kinds::of(&[], false, |_| panic!("音がない")), None);
        assert_eq!(Kinds::of(&tone(1.0, 0.1), false, |_| Vec::new()), None, "見分けられなかったものを、話にしない");
    }

    #[test]
    fn quiet_ends_are_cut_and_loudness_is_the_same() {
        let sound = [vec![0.0001; RATE], tone(1.0, 0.01), vec![0.0; RATE]].concat();
        let heard = std::cell::RefCell::new(Vec::new());
        Kinds::of(&sound, false, |part| {
            heard.borrow_mut().push(part.to_vec());
            vec![(0, 0.5)]
        });
        for part in heard.borrow().iter() {
            let level = (part.iter().map(|x| x * x).sum::<f32>() / part.len() as f32).sqrt();
            assert_eq!(part.len(), RATE);
            assert!((level - LEVEL).abs() < 0.001, "{level}");
        }
    }

    #[test]
    fn a_file_with_other_contents_is_not_used() {
        let dir = std::env::temp_dir().join(format!("nemu-kind-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for file in [MODEL, LABELS] {
            std::fs::write(dir.join(file.0), "abc").unwrap();
        }
        // 「abc」の SHA-256
        let right = File(LABELS.0, 3, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert!(ready(&dir) && check(&dir, &[right]).is_ok());
        assert!(check(&dir, &[MODEL, LABELS]).unwrap_err().contains(MODEL.0));
        assert!(!ready(&dir) && !dir.join(MODEL.0).exists(), "取り直せる");
        assert!(check(&dir, &[MODEL]).is_err(), "ファイルがない");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_alone_do_not_make_a_laugh() {
        let kind = |laugh, song, words| Kinds { talk: 0.5, laugh, song, words }.kind();
        assert_eq!(kind(0.01, 0.0, true), Kind::Talk, "せきも「アハ」と書かれる");
        assert_eq!((kind(0.05, 0.0, true), kind(0.05, 0.0, false), kind(0.3, 0.0, false)), (Kind::Laugh, Kind::Talk, Kind::Laugh));
        assert_eq!((kind(0.0, 0.2, false), kind(0.3, 0.5, false), kind(0.5, 0.3, false)), (Kind::Song, Kind::Song, Kind::Laugh));
    }

    #[test]
    fn laughing_words_are_told_from_talk() {
        for said in ["ははは", "アハハ", "うふふ。", "ハッハッハ", "フフッ", "あはっ", "ヌハ", "ひーひひ", "へへ、そうなんだ", "くすくす", "それでさ、あははは"] {
            assert!(laughs(said), "{said}");
        }
        for said in ["", "うん", "母は元気", "はい", "えっ", "ほんとに", "今日は疲れた", "そうは言っても", "ふん", "はっきり言って"] {
            assert!(!laughs(said), "{said}");
        }
    }
}
