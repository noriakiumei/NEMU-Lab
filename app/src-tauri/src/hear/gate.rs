//! 待ち受けで聞いたことばに、NEMU. が答えるかを決める（決定 083）。頭脳に渡す前に、この PC の中だけで決める。
//! - 登録した声と違う声（ほかの人・動画・ゲーム）には答えない
//! - 使う人の声でも、NEMU. に話しかけていなければ（友達との通話・ひとりごと）答えない
//!
//! 境の数値は仮のもの。実機の記録（who.rs）を見て、設定の画面から変えられるようにしておく

use super::words::{ends_any, is_question, starts_any};
use serde::{Deserialize, Serialize};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};

/// 設定の画面で変えられるもの
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Limits {
    /// 登録した声だけに答える
    pub voice_on: bool,
    /// 話しかけられたときだけ答える
    pub words_on: bool,
    /// 登録した声とみる点数（who.rs のコサイン類似度）
    pub voice: f32,
    /// 話しかけられたとみる点数（`points` の合計）
    pub words: f32,
}

impl Default for Limits {
    fn default() -> Self {
        Self { voice_on: true, words_on: true, voice: 0.32, words: 0.5 }
    }
}

impl Limits {
    /// 画面から来た数値を、意味のある範囲に収める
    pub fn kept(self) -> Self {
        let within = |value: f32, low: f32, high: f32, first: f32| if value.is_finite() { value.clamp(low, high) } else { first };
        let first = Self::default();
        Self { voice: within(self.voice, 0.1, 0.6, first.voice), words: within(self.words, 0.3, 0.8, first.words), ..self }
    }
}

/// これより短い声は、本人でも点数が下がるので、点数が低いだけでは別の人と決めない（秒）
const SHORT: f32 = 1.5;
/// NEMU. が話し終えてから、すぐの続き・会話の続きとみる長さ（秒）
const SOON: f32 = 10.0;
const LATER: f32 = 30.0;
/// NEMU. がたずねたあと、答えとみる長さ（秒）
const ASKED: f32 = 20.0;
/// NEMU. の返事ができてから、声で読み終えるまでに待つ長さの上限。過ぎて鳴った声は、別のひとことの声とみる
const READING: Duration = Duration::from_secs(90);

/// 声の点数
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Voice {
    /// 登録していない・点数を出せなかった・見分けないことにしている
    Any,
    Mine,
    /// 短くて決められない
    Short,
    Other,
}

pub fn voice(limits: &Limits, score: Option<f32>, seconds: f32) -> Voice {
    match score {
        _ if !limits.voice_on => Voice::Any,
        Some(score) if score >= limits.voice => Voice::Mine,
        _ if seconds < SHORT => Voice::Short,
        Some(_) => Voice::Other,
        None => Voice::Any,
    }
}

/// 話しはじめたときの、まわりのようす
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Around {
    /// ほかのアプリがマイクを使っている（通話している）
    pub call: bool,
    /// NEMU. が話し終えてからの長さ（秒）。考えている・話しているあいだは 0。会話が切れていれば None
    pub since: Option<f32>,
    /// NEMU. が最後に、たずねて終わったか
    pub asked: bool,
}

/// 答えた・流したわけ（記録に残す。ことばは残さない）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Why {
    /// 見分けないことにしている
    Off,
    /// 名前を呼んだ
    Called,
    /// 会話の続き
    GoingOn,
    /// 頼み・質問・あいさつ
    Asking,
    /// 登録した声と違う
    OtherVoice,
    /// 短くて、だれの声か決められず、会話の続きでもない
    ShortVoice,
    /// 話しかけられたことばではなさそう
    NotForNemu,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Verdict {
    pub pass: bool,
    pub why: Why,
    /// ことばの点数。見ていなければ None
    pub points: Option<f32>,
}

pub fn judge(limits: &Limits, voice: Voice, text: &str, around: Around) -> Verdict {
    if voice == Voice::Other {
        return Verdict { pass: false, why: Why::OtherVoice, points: None };
    }
    let (points, called) = points(text, around);
    let going_on = around.since.is_some_and(|since| since <= LATER);
    if voice == Voice::Short && !called && !going_on {
        return Verdict { pass: false, why: Why::ShortVoice, points: Some(points) };
    }
    if !limits.words_on {
        return Verdict { pass: true, why: Why::Off, points: None };
    }
    let pass = points >= limits.words - 1e-4;
    let why = match () {
        _ if !pass => Why::NotForNemu,
        _ if called => Why::Called,
        _ if going_on => Why::GoingOn,
        _ => Why::Asking,
    };
    Verdict { pass, why, points: Some(points) }
}

/// 話しかけられたとみてよいか（0 が、手がかりなし）と、名前を呼ばれたか。
/// 通話しているあいだは、会話の続きでなければ、名前を呼ばれないかぎり既定の境（0.5）に届かない
fn points(text: &str, around: Around) -> (f32, bool) {
    let sentences: Vec<&str> = text.split_inclusive(['。', '？', '！']).map(str::trim).filter(|s| !s.is_empty()).collect();
    let clauses = || text.split(['。', '？', '！', '、']).map(str::trim).filter(|s| !s.is_empty());
    let names: Vec<bool> = clauses().filter_map(called).collect();
    if names.contains(&true) {
        return (1.0, true);
    }
    let bare = |s: &str| s.trim_end_matches(['。', '？', '！', '、']).to_string();
    let last = sentences.last().map(|s| bare(s)).unwrap_or_default();
    let asks = sentences.iter().any(|s| s.ends_with('？') || is_question(&bare(s))) && !ends_any(&last, &["かな", "かなあ", "だろう"]);
    let request = sentences.iter().any(|s| is_request(&bare(s)));
    let greets = clauses().any(|s| GREETINGS.contains(&s));
    let answers = clauses().next().is_some_and(|s| starts_any(s, &ANSWERS));
    let job = JOBS.iter().any(|word| text.contains(word));
    let mut points = if around.call { 0.0 } else { 0.2 };
    points += match around.since {
        Some(since) if around.asked && since <= ASKED => 0.5,
        Some(since) if since <= SOON => 0.35,
        Some(since) if since <= LATER => if around.call { 0.15 } else { 0.25 },
        _ => 0.0,
    };
    // 名前は出たが、呼んではいない（「ネムがさっき」）
    points += if names.is_empty() { 0.0 } else { 0.3 };
    // 通話の相手への頼み・質問と、ことばだけでは分けられないので、通話中は弱く数える
    points += match (request, asks || greets) {
        (true, _) => if around.call { 0.2 } else { 0.3 },
        (_, true) => if around.call { 0.2 } else { 0.3 },
        _ => 0.0,
    };
    if job && (request || asks) {
        points += 0.2;
    }
    if answers && around.since.is_some() {
        points += 0.2;
    }
    if clauses().next().is_some_and(is_someone) {
        points -= 0.5;
    }
    if clauses().next().is_some_and(|s| starts_any(s, &CRIES)) {
        points -= 0.3;
    }
    (points, false)
}

const GREETINGS: [&str; 9] = ["おはよう", "おはよ", "ただいま", "おやすみ", "行ってきます", "いってきます", "こんにちは", "こんばんは", "お疲れさま"];
/// 前の話を受けることば
const ANSWERS: [&str; 18] = [
    "ありがとう", "ありがと", "違う", "ちがう", "そうじゃなくて", "じゃなくて", "じゃあ", "なるほど", "もっと", "もう一回", "もう1回", "もう一度", "続けて", "分かった", "わかった", "それで", "もういい", "大丈夫",
];
/// NEMU. に頼むこと
const JOBS: [&str; 16] = ["天気", "タイマー", "アラーム", "音楽", "曲", "調べ", "検索", "リマインド", "思い出させて", "カレンダー", "ニュース", "今何時", "いま何時", "黒板", "日記", "踊"];
/// ひとりごと・ゲームの声
const CRIES: [&str; 14] = ["やば", "ヤバ", "うわ", "くそ", "クソ", "うお", "よし", "よっしゃ", "まじか", "マジか", "えぐ", "エグ", "危な", "あぶな"];

/// `clause` に NEMU. たちの名前があれば、呼んだ（true）か、話に出しただけ（false）か
fn called(clause: &str) -> Option<bool> {
    let (at, name) = ["ネム", "ネルカ"].iter().filter_map(|name| Some((clause.find(name)?, *name))).min()?;
    let before = &clause[..at];
    let mut after = &clause[at + name.len()..];
    for title in ["ちゃん", "さん", "くん"] {
        after = after.strip_prefix(title).unwrap_or(after);
    }
    // 「スキネム」のような、別のことばの一部
    if before.ends_with(|c: char| matches!(c, 'ァ'..='ヺ' | 'ー')) || after.starts_with(|c: char| matches!(c, 'ァ'..='ヺ')) {
        return Some(false);
    }
    let told = starts_any(after, &["は", "が", "の", "に", "を", "と", "も", "って", "で", "へ", "から", "まで", "より", "だ", "です", "じゃ", "とか", "たち", "み", "ら"]);
    let listed = after.is_empty() && ends_any(before, &["と", "の", "は", "が", "を", "に", "も", "って"]);
    Some(!told && !listed)
}

fn is_request(sentence: &str) -> bool {
    const ASKED_FOR: [&str; 30] = [
        "教えて", "おしえて", "見せて", "みせて", "聞かせて", "止めて", "とめて", "やめて", "流して", "かけて", "調べて", "探して", "検索して", "開いて", "閉じて", "作って", "書いて", "読んで", "歌って", "踊って", "起こして", "覚えて", "思い出させて",
        "手伝って", "送って", "消して", "セットして", "まとめて", "お願い", "ちょうだい",
    ];
    let sentence = ["よ", "ね", "くれる", "くれない", "ください", "ほしい", "もらえる", "くれ"].iter().fold(sentence, |s, end| s.strip_suffix(end).unwrap_or(s));
    ends_any(sentence, &ASKED_FOR)
}

/// ほかの人の名前を呼んだか（「田中さん、」）
fn is_someone(clause: &str) -> bool {
    clause.chars().count() <= 8 && ends_any(clause, &["さん", "くん", "ちゃん", "先輩", "先生"])
}

/// いまの会話
struct Talk {
    /// NEMU. の返事・ひとことができた時刻
    at: Instant,
    asked: bool,
}

static TALK: Mutex<Option<Talk>> = Mutex::new(None);

fn talk() -> std::sync::MutexGuard<'static, Option<Talk>> {
    TALK.lock().unwrap_or_else(|e| e.into_inner())
}

/// NEMU. が使う人に言った。ここから、会話の続きを待つ
pub fn told(text: &str) {
    let last = text.trim().trim_end_matches(['」', '♪', '〜', '～', '…', '！', '!', '。', ' ']);
    let asked = last.ends_with(['？', '?']) || is_question(last.rsplit(['。', '！', '\n']).next().unwrap_or(last));
    *talk() = Some(Talk { at: Instant::now(), asked });
}

/// 使う人が、ほかの人と話しはじめた。会話の続きとはみない
pub fn turned_away() {
    *talk() = None;
}

/// `began` に話しはじめたときの、会話のようす。`voiced` は、NEMU. の声が最後に鳴り終えた時刻
pub fn around(began: Instant, busy: bool, voiced: Option<Instant>, call: bool) -> Around {
    let talk = talk();
    let since = match &*talk {
        _ if busy => Some(0.0),
        Some(talk) => {
            let ended = voiced.filter(|ended| *ended > talk.at && *ended - talk.at < READING).unwrap_or(talk.at);
            Some(began.saturating_duration_since(ended).as_secs_f32())
        }
        None => None,
    };
    Around { call, since: since.filter(|since| *since <= LATER), asked: !busy && talk.as_ref().is_some_and(|talk| talk.asked) }
}

#[cfg(test)]
mod tests;
