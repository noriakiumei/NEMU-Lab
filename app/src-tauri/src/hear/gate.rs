//! 待ち受けで聞いたことばに、NEMU. が答えるかを決める（決定 083）。頭脳に渡す前に、この PC の中だけで決める。
//! - 登録した声と違う声（ほかの人・動画・ゲーム）には答えない
//! - 使う人の声でも、NEMU. に話しかけていなければ（友達との通話・ひとりごと）答えない
//!
//! 境の数値は仮のもの。実機の記録（who.rs）を見て、設定の画面から変えられるようにしておく

use super::words::{ends_any, is_question, starts_any};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// 設定の画面で変えられるもの（`keep_words` と `feel_on` は who.rs、`send_voice` は chat/sound.rs、`fill_on` は chat/mod.rs が使う）
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Limits {
    /// 登録した声だけに答える
    pub voice_on: bool,
    /// 名前を呼んだだけのとき、短い声ですぐ返事する（決定 108）
    pub hail_on: bool,
    /// 話しかけられたときだけ答える
    pub words_on: bool,
    /// 登録した声とみる点数（who.rs のコサイン類似度）
    pub voice: f32,
    /// 話しかけられたとみる点数（`points` の合計）
    pub words: f32,
    /// 聞き取ったセリフを、記録に残す
    pub keep_words: bool,
    /// 流したことば・返事をしなかったことばも、記録に残す（評価用。はじめはオフ）
    pub keep_dropped: bool,
    /// 本人の声の調子に、表情と話し方を合わせる（決定 091）
    pub feel_on: bool,
    /// 本人の声を、声のまま頭脳（Antigravity）に渡す（決定 092）。声が Google に送られるので、はじめはオフ
    pub send_voice: bool,
    /// 聞き取れない所を、話の流れと似た音から補って返すように頭脳に頼む（chat/mod.rs の `voice_hint`）
    pub fill_on: bool,
}

impl Default for Limits {
    fn default() -> Self {
        Self { voice_on: true, hail_on: true, words_on: true, voice: 0.36, words: 0.5, keep_words: true, keep_dropped: false, feel_on: true, send_voice: false, fill_on: true }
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

/// 登録した声とみる点数から、これだけ低いところまでは、本人とも別の人とも決めない。声が重なったり、部屋の響きで変わったりすると、
/// 本人の声も下がる（決定 083 の「声の点数を、人の声で測る」）
const UNSURE: f32 = 0.16;
/// これより短い声は、本人でも点数が下がるので、点数が低いだけでは別の人と決めない（秒）
const SHORT: f32 = 1.5;
/// NEMU. が話し終えてから、すぐの続き・会話の続きとみる長さ（秒）
const SOON: f32 = 10.0;
const LATER: f32 = 30.0;
/// NEMU. がたずねたあと、答えとみる長さ（秒）
pub(super) const ASKED: f32 = 20.0;
/// NEMU. の返事ができてから、声で読み終えるまでに待つ長さの上限。過ぎて鳴った声は、別のひとことの声とみる
const READING: Duration = Duration::from_secs(90);

/// 声の点数
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Voice {
    /// 登録していない・点数を出せなかった・見分けないことにしている
    Any,
    Mine,
    /// 短いか、境のあたりで決められない
    Unsure,
    Other,
}

/// `score` は、見分けるモデルを使えなければ None、使えたが短すぎて点数が出なければ Some(None)
pub fn voice(limits: &Limits, score: Option<Option<f32>>, seconds: f32) -> Voice {
    match score {
        Some(score) if limits.voice_on => match score {
            Some(score) if score >= limits.voice => Voice::Mine,
            _ if seconds < SHORT => Voice::Unsure,
            Some(score) if score >= limits.voice - UNSURE => Voice::Unsure,
            Some(_) => Voice::Other,
            None => Voice::Any,
        },
        _ => Voice::Any,
    }
}

/// 話しはじめたときの、まわりのようす
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Around {
    /// ほかのアプリがマイクを使っている（通話している）
    pub call: bool,
    /// NEMU. が話し終えてからの長さ（秒）。考えている・話しているあいだは 0。会話が切れていれば None
    pub since: Option<f32>,
    /// NEMU. が最後に、たずねて終わったか
    pub asked: bool,
    /// NEMU. が考えている・話しているあいだに話しはじめたか
    pub busy: bool,
    /// いまの会話に出たことば（NEMU. が言ったこと）。どこにも残さない
    pub about: Arc<[String]>,
    /// まわりに人がいるらしい（別の人の声・宛てでないことばがあった。`entry.rs`）。名前を呼んだときだけ通す
    pub crowd: bool,
    /// 名前を呼ばれて返事をし、聞いているところ（`hail.rs`）。本人の声なら、手がかりがなくても話しかけとみる
    pub attending: bool,
}

/// 答えた・流したわけ（記録に残す）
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
    /// だれの声か決められず、名前も呼んでいない
    #[serde(alias = "short-voice")]
    UnsureVoice,
    /// 話しかけられたことばではなさそう
    NotForNemu,
    /// ことばを聞き取れなかった
    NoWords,
    /// 通話中・まわりに人がいるのに、名前を呼んでいない
    Crowd,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Verdict {
    pub pass: bool,
    pub why: Why,
    /// ことばの点数。見ていなければ None
    pub points: Option<f32>,
}

/// ことば 1 つが NEMU. への話しかけか（`entry.rs` が呼ぶ）。名前を呼んでいなければ、手がかり（頼み・質問・あいさつ・返事のことば・同じ話）が要る。
/// 時間だけ（会話の続き）では通さない。NEMU. がたずねて 20 秒以内のことばは、答えとみる
pub fn judge(limits: &Limits, voice: Voice, text: &str, around: &Around) -> Verdict {
    if voice == Voice::Other {
        return Verdict { pass: false, why: Why::OtherVoice, points: None };
    }
    let Points { points, called, clue } = points(text, around);
    // 「見ないで」は、名前がなくても、まわりに人がいても聞く（決定 095）。止めるだけで、AI には渡さない
    if crate::see::eyes::refuses(text) {
        return Verdict { pass: true, why: if called { Why::Called } else { Why::Asking }, points: Some(points) };
    }
    // 決められない声は、ほかの人かもしれないので、名前を呼んだときだけ
    if voice == Voice::Unsure && !called {
        return Verdict { pass: false, why: Why::UnsureVoice, points: Some(points) };
    }
    if !limits.words_on {
        return Verdict { pass: true, why: Why::Off, points: None };
    }
    let going_on = around.since.is_some_and(|since| since <= LATER);
    let answering = around.asked && around.since.is_some_and(|since| since <= ASKED);
    let why = match () {
        _ if called => Why::Called,
        _ if around.attending && matches!(voice, Voice::Mine | Voice::Any) && !around.call && !around.crowd && !text.trim().is_empty() && !elsewhere(text) => Why::GoingOn,
        _ if !(clue || answering) || points < limits.words - 1e-4 => Why::NotForNemu,
        _ if around.call || around.crowd => Why::Crowd,
        _ if going_on => Why::GoingOn,
        _ => Why::Asking,
    };
    Verdict { pass: !matches!(why, Why::NotForNemu | Why::Crowd), why, points: Some(points) }
}

/// NEMU. が話しているところに割り込んでよいことばか。`voice` はモデルを動かすので、ことばが合ったときだけ呼ぶ。
/// 短い声では決めず、次に比べるまで待つ。境のあたりの声は、名前を呼んだときだけ通す
#[cfg_attr(not(windows), allow(dead_code))]
pub fn may_cut_in(limits: &Limits, voice: impl FnOnce() -> Voice, seconds: f32, text: &str, call: bool) -> bool {
    let around = Around { call, since: Some(0.0), busy: true, ..Around::default() };
    judge(limits, Voice::Any, text, &around).pass
        && match voice() {
            Voice::Mine | Voice::Any => true,
            Voice::Unsure => seconds >= SHORT && points(text, &around).called,
            Voice::Other => false,
        }
}

/// 話しかけられたことばの手がかり
struct Points {
    /// 0 が、手がかりなし
    points: f32,
    /// 名前を呼んだ
    called: bool,
    /// 時間のほかの手がかりがある（頼み・質問・あいさつ・返事のことば・同じ話）
    clue: bool,
}

fn points(text: &str, around: &Around) -> Points {
    let sentences: Vec<&str> = text.split_inclusive(['。', '？', '！']).map(str::trim).filter(|s| !s.is_empty()).collect();
    let clauses = || text.split(['。', '？', '！', '、']).map(str::trim).filter(|s| !s.is_empty());
    let names: Vec<bool> = clauses().filter_map(called).collect();
    if names.contains(&true) {
        return Points { points: 1.0, called: true, clue: true };
    }
    let bare = |s: &str| s.trim_end_matches(['。', '？', '！', '、']).to_string();
    let last = sentences.last().map(|s| bare(s)).unwrap_or_default();
    let asks = sentences.iter().any(|s| s.ends_with('？') || is_question(&bare(s)) || bare(s).ends_with("っけ")) && !ends_any(&last, &["かな", "かなあ", "だろう"]);
    // 「聞いてほしい」は、聞き手への頼みの形だけ（「聞いてくれるって言ってた」は、頼みではない）
    let listen = sentences.iter().any(|s| ends_any(&bare(s), &["聞いてほしい", "聞いてくれる", "聞いてもらえる"])) || ["聞いてほしいことがあ", "聞いてほしいんだ"].iter().any(|word| text.contains(word));
    let request = listen || sentences.iter().any(|s| is_request(&bare(s)));
    let greets = clauses().any(|s| GREETINGS.contains(&s));
    let answers = clauses().any(|s| starts_any(s, &["えっと", "えーと", "うん", "いや", "あ", "ごめん"]) && ANSWERS.iter().any(|word| s.contains(word)) || starts_any(s, &ANSWERS)) || ["もっと", "もうちょっと", "もう少し"].iter().any(|word| text.contains(word)) && request;
    let same_topic = around.about.iter().any(|word| text.contains(word.as_str()));
    let job = JOBS.iter().any(|word| text.contains(word));
    let mut points = 0.2;
    points += match around.since {
        Some(since) if around.asked && since <= ASKED => 0.5,
        Some(since) if since <= SOON => 0.35,
        Some(since) if since <= LATER => 0.25,
        _ => 0.0,
    };
    // 名前は出たが、呼んではいない（「ネムがさっき」）
    points += if names.is_empty() { 0.0 } else { 0.3 };
    points += if request || asks || greets { 0.3 } else { 0.0 };
    if job && (request || asks) {
        points += 0.2;
    }
    if answers && around.since.is_some() {
        points += 0.2;
    }
    if same_topic && around.since.is_some() {
        points += 0.2;
    }
    if clauses().next().is_some_and(is_someone) {
        points -= 0.5;
    }
    if clauses().next().is_some_and(|s| starts_any(s, &CRIES)) {
        points -= 0.3;
    }
    let clue = request || asks || greets || (answers || same_topic) && around.since.is_some();
    Points { points, called: false, clue }
}

const GREETINGS: [&str; 9] = ["おはよう", "おはよ", "ただいま", "おやすみ", "行ってきます", "いってきます", "こんにちは", "こんばんは", "お疲れさま"];
/// 前の話を受けることば
const ANSWERS: [&str; 18] = [
    "ありがとう", "ありがと", "違う", "ちがう", "そうじゃなくて", "じゃなくて", "じゃあ", "なるほど", "もっと", "もう一回", "もう1回", "もう一度", "続けて", "分かった", "わかった", "それで", "もういい", "大丈夫",
];
/// NEMU. に頼むこと
const JOBS: [&str; 17] = ["天気", "タイマー", "アラーム", "音楽", "曲", "調べ", "検索", "メモ", "リマインド", "思い出させて", "カレンダー", "ニュース", "今何時", "いま何時", "黒板", "日記", "踊"];
/// ひとりごと・ゲームの声
const CRIES: [&str; 14] = ["やば", "ヤバ", "うわ", "くそ", "クソ", "うお", "よし", "よっしゃ", "まじか", "マジか", "えぐ", "エグ", "危な", "あぶな"];

/// ことばの中で NEMU. たちを呼んでいるか
pub fn names(text: &str) -> bool {
    points(text, &Around::default()).called
}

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
    // 文字起こしは句読点を落とすので、「ネムもう一回」「ネムとめて」のように、名前のすぐあとに頼みが続くことがある
    const ORDERS: [&str; 17] = ["もう", "もっと", "もし", "とめ", "とま", "とりあえず", "とりま", "とばし", "でも", "はやく", "はじめ", "はい", "だまっ", "だいじょうぶ", "にげ", "がんば", "はなし"];
    let told = !starts_any(after, &ORDERS) && starts_any(after, &["は", "が", "の", "に", "を", "と", "も", "って", "で", "へ", "から", "まで", "より", "だ", "じゃ", "たち", "みたい"]);
    let listed = after.is_empty() && ends_any(before, &["と", "の", "は", "が", "を", "に", "も", "って"]);
    Some(!told && !listed)
}

fn is_request(sentence: &str) -> bool {
    const ASKED_FOR: [&str; 31] = [
        "教えて", "おしえて", "見せて", "みせて", "聞かせて", "止めて", "とめて", "やめて", "流して", "かけて", "調べて", "探して", "検索して", "開いて", "閉じて", "作って", "書いて", "読んで", "歌って", "踊って", "起こして", "覚えて", "思い出させて",
        "手伝って", "送って", "消して", "セットして", "まとめて", "お願い", "ちょうだい", "しといて",
    ];
    let sentence = ["よ", "ね", "くれる", "くれない", "ください", "ほしい", "もらえる", "くれ"].iter().fold(sentence, |s, end| s.strip_suffix(end).unwrap_or(s));
    ends_any(sentence, &ASKED_FOR)
}

/// ほかの人を呼んでいる・ひとりごと（呼ばれて聞いているあいだでも、手がかりがなければ受け取らない）
fn elsewhere(text: &str) -> bool {
    let first = text.split(['。', '？', '！', '、']).map(str::trim).find(|s| !s.is_empty()).unwrap_or_default();
    is_someone(first) || starts_any(first, &CRIES)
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
    about: Arc<[String]>,
}

static TALK: Mutex<Option<Talk>> = Mutex::new(None);

fn talk() -> std::sync::MutexGuard<'static, Option<Talk>> {
    TALK.lock().unwrap_or_else(|e| e.into_inner())
}

/// NEMU. が答えを待っている時刻。会話がそれても、短い返事を PC の中で済ませないように、別に覚える（決定 099）
static WAITS: Mutex<Option<Instant>> = Mutex::new(None);
/// たずねたあと、答えを待っているとみる長さ
const WAITS_FOR: Duration = Duration::from_secs(180);

/// NEMU. が何かをたずねて、まだ返事を待っていそうか
pub fn waits_answer() -> bool {
    WAITS.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|at| at.elapsed() < WAITS_FOR)
}

/// 言ったことのどこかに、答えを待つ形があるか。迷ったら、待っているとみる
pub fn wants_answer(text: &str) -> bool {
    const ASKING: [&str; 15] = ["かな", "どう", "どれ", "どっち", "何", "なに", "教え", "聞かせ", "話して", "てね", "ほしい", "やろう", "しよう", "ましょう", "いい？"];
    // 「どういたしまして」は、たずねていない
    let text = text.replace("どういたしまして", "");
    text.contains(['？', '?'])
        || ASKING.iter().any(|word| text.contains(word))
        || text.replace("（笑）", "").split(['。', '！', '!', '\n', '♪', '〜', '～']).map(|s| s.trim_end_matches(|c: char| !c.is_alphabetic())).any(|s| is_question(s) || ends_any(s, &["か"]))
}

/// 使う人のことばが AI に渡った。待っていた答えは、もう届いた
pub fn answered() {
    *WAITS.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// NEMU. が使う人に言った。ここから、会話の続きを待つ
pub fn told(text: &str) {
    // 知らせなど、たずねていないことばで、前の問いの待ちは消さない
    if wants_answer(text) {
        *WAITS.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    }
    let last = text.trim().trim_end_matches(['」', '♪', '〜', '～', '…', '！', '!', '。', ' ']);
    let asked = last.ends_with(['？', '?']) || is_question(last.rsplit(['。', '！', '\n']).next().unwrap_or(last));
    *talk() = Some(Talk { at: Instant::now(), asked, about: subjects(text) });
}

/// 話の中身になることば：続いた漢字（2 字から）とカタカナ（3 字から）
fn subjects(text: &str) -> Arc<[String]> {
    let kind = |c: char| match c {
        '\u{4E00}'..='\u{9FFF}' | '々' => 2,
        'ァ'..='ヺ' | 'ー' => 3,
        _ => 0,
    };
    let chars: Vec<char> = text.chars().collect();
    let mut words: Vec<String> = chars.chunk_by(|a, b| kind(*a) == kind(*b)).filter(|run| kind(run[0]) > 0 && run.len() >= kind(run[0])).map(|run| run.iter().collect()).filter(|word| !COMMON.contains(&String::as_str(word))).collect();
    words.sort();
    words.dedup();
    words.into()
}

/// どの話にも出るので、同じ話の手がかりにしないことば
const COMMON: [&str; 14] = ["今日", "明日", "昨日", "時間", "自分", "本当", "大丈夫", "一緒", "最近", "今度", "一番", "全部", "少し", "ネルカ"];

/// `heard_at` に聞き終えたことばで、使う人がほかの人と話していると分かった。会話の続きとはみない。そのあとに NEMU. が言ったことは残す
pub fn turned_away(heard_at: Instant) {
    let mut talk = talk();
    if talk.as_ref().is_some_and(|talk| talk.at <= heard_at) {
        *talk = None;
    }
}

/// 話しはじめの時刻は、声の長さから数えるので、このくらいずれる
const LOOSE: Duration = Duration::from_secs(1);

/// 話している途中で、声の相づちを打ってよいか（決定 087）。`known` は、いまの話が NEMU. への話しかけと分かったか。
/// まだ文字にしていなければ、NEMU. の声が終わったすぐあとに始まった話だけに打つ（声の途中から話していたなら、友達との話かもしれない）。
/// 通話しているあいだは、友達に聞こえるので打たない
pub fn may_nod(around: &Around, known: Option<bool>) -> bool {
    !around.call && !around.crowd && known.unwrap_or_else(|| !around.busy && around.since.is_some_and(|since| since <= SOON))
}

/// `began` に話しはじめたときの、会話のようす。`busy` は、いま NEMU. が考えているか話しているか。`voiced` は、NEMU. の声が最後に鳴り終えた時刻
pub fn around(began: Instant, busy: bool, voiced: Option<Instant>, call: bool) -> Around {
    let talk = talk();
    let Some(talk) = &*talk else { return Around { call, since: busy.then_some(0.0), busy, ..Around::default() } };
    let ended = voiced.filter(|ended| *ended > talk.at && *ended - talk.at < READING).unwrap_or(talk.at);
    // 友達と話しているあいだに返事が届いた・読み終えたときは、その返事への答えではない
    let busy = busy || began + LOOSE < ended;
    let since = if busy { 0.0 } else { began.saturating_duration_since(ended).as_secs_f32() };
    if since > LATER {
        return Around { call, ..Around::default() };
    }
    Around { call, since: Some(since), asked: talk.asked && !busy, busy, about: talk.about.clone(), crowd: false, attending: false }
}

#[cfg(test)]
mod tests;
