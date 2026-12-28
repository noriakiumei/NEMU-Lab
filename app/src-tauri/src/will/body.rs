//! ネムが、自分の体のいまの様子を知り、会話の中で「踊る・曲に乗る・やめる・踊らない」を自分で決める（決定 093）。
//!
//! - 体の様子は、変わるたびに体（`app/src/dance-choice.ts`）が `body_now` で知らせる。頭脳には、返事を作る前に `for_chat` が渡す
//! - 頭脳は、道具 `dance` で何をするかだけを決める（`choose`）。いつ始めるか・拍合わせ・曲の終わりは体に任せ、できるか・できない理由だけを聞いて返す
//! - 外側の決まり（通話中・使う人の気持ちが重い・使う人の「やめて」）は、頭脳が何と決めても越えない。「やめて」は、頭脳を待たずに体へ伝える（`heard`）
//! - ここから AI には何も頼まない。曲名も扱わない（曲名は `music::for_chat` が渡している）

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Duration;

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::core::Urge;
use crate::messages::{send_to_body, BodyCommand};
use crate::place::Who;

/// 体の答えを待つ長さ
const ANSWER_IN: Duration = Duration::from_secs(3);
/// 前に渡した体の様子を覚えておく会話の数
const TOLD_LIMIT: usize = 64;

/// ネムが決めること（`dance-choice.ts` の `DanceWhat`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
pub enum What {
    /// 踊る。流れている曲の踊りを覚えていれば、曲の終わりまで踊る。覚えていない曲なら、曲に乗るだけにする。曲がなければ、覚えている踊りを少し踊る
    Dance,
    /// 踊らずに、流れている曲に乗って体を揺らす
    Groove,
    /// 踊り・曲に乗るのをやめて、止まる。流れている曲が終わるまで、また始めない
    Stop,
    /// 踊るのを断る。曲に乗るのは続ける
    Decline,
}

/// 体の答え（`dance-choice.ts` の `DanceAnswer`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Answer {
    DanceSong,
    DanceAlone,
    GrooveInstead,
    Groove,
    Stopped,
    Declined,
    NoMusic,
    NoDance,
    Held,
}

impl Answer {
    /// 頭脳に返すことば
    fn words(self) -> &'static str {
        match self {
            Self::DanceSong => "踊ることにした。返事を言い終えたら、流れている曲の、覚えている踊りを始める。曲が終わるまで踊る",
            Self::DanceAlone => "踊ることにした。いまは曲が流れていないので、返事を言い終えたら、覚えている踊りを少しだけ踊る",
            Self::GrooveInstead => "この曲の踊りは覚えていないので、踊れない。代わりに、曲に乗って体を揺らすことにした",
            Self::Groove => "踊らずに、曲に乗って体を揺らすことにした",
            Self::Stopped => "やめて止まった。この曲では、もう始めない",
            Self::Declined => "踊らないことにした。この曲では踊らない",
            Self::NoMusic => "できなかった。いまは、乗れる曲が流れていない",
            Self::NoDance => "できなかった。覚えている踊りがない",
            Self::Held => "できなかった。いまは、使う人につかまれている",
        }
    }

    fn dances(self) -> bool {
        matches!(self, Self::DanceSong | Self::DanceAlone)
    }
}

/// 体が何をしているか（`dance-choice.ts` の `Doing`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Doing {
    Dance,
    DanceAlone,
    Groove,
    Walk,
    Nap,
    Phone,
    Sit,
    Stand,
    Held,
}

impl Doing {
    /// していること（いま・話しかけられるまで）
    fn words(self) -> [&'static str; 2] {
        match self {
            Self::Dance => ["流れている曲に合わせて踊っている", "流れている曲に合わせて踊っていた"],
            Self::DanceAlone => ["曲なしで踊っている", "曲なしで踊っていた"],
            Self::Groove => ["流れている曲に乗って、体を揺らしている", "流れている曲に乗って、体を揺らしていた"],
            Self::Walk => ["歩いている", "歩いていた"],
            Self::Nap => ["うとうとしている", "うとうとしていた"],
            Self::Phone => ["スマホを見ている", "スマホを見ていた"],
            Self::Sit => ["座っている", "座っていた"],
            Self::Stand => ["立っている", "立っていた"],
            Self::Held => ["使う人につかまれている", "使う人につかまれていた"],
        }
    }

    fn to_music(self) -> bool {
        matches!(self, Self::Dance | Self::DanceAlone | Self::Groove)
    }
}

/// いまの曲で、もう決めたこと（`groove.ts` の `SongChoice`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Choice {
    Dance,
    Groove,
    Still,
}

/// 体の様子（`dance-choice.ts` の `BodyNow`）
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Body {
    doing: Doing,
    /// 話を聞くために止まっている（`doing` は、止まる前にしていたこと）
    paused: bool,
    music: bool,
    song_dance: bool,
    dances: u32,
    choice: Option<Choice>,
}

/// 会話ごとに、前に渡したこと。これが変わったときだけ、また渡す（あくびや歩き出しのたびには渡さない）
#[derive(Debug, Clone, PartialEq)]
struct Told {
    music: bool,
    song_dance: bool,
    choice: Option<Choice>,
    to_music: Option<Doing>,
    urge: Urge,
    out: bool,
}

#[derive(Default)]
struct State {
    body: Option<Body>,
    /// 体の答えを待っている問い（番号, 返す先）
    waiting: Option<(u32, Sender<Answer>)>,
    told: Option<HashMap<u64, Told>>,
    /// 会話で踊ると決めた。体が踊り始めたら、踊ったこととして意思に入れる
    chosen: bool,
}

static STATE: Mutex<State> = Mutex::new(State { body: None, waiting: None, told: None, chosen: false });
static NEXT: AtomicU32 = AtomicU32::new(1);

fn with<T>(work: impl FnOnce(&mut State) -> T) -> T {
    work(&mut STATE.lock().unwrap_or_else(|e| e.into_inner()))
}

fn out() -> bool {
    crate::place::out() == Some(Who::Nemu)
}

/// 体の様子が変わった
#[tauri::command]
pub fn body_now(body: Body) {
    let began = with(|s| {
        let dancing = !body.paused && matches!(body.doing, Doing::Dance | Doing::DanceAlone);
        s.body = Some(body);
        dancing && std::mem::take(&mut s.chosen)
    });
    // 鍵を 2 つ同時に持たない
    if began {
        super::danced();
    }
}

/// 体の答え
#[tauri::command]
pub fn body_chose(id: u32, answer: Answer) {
    with(|s| {
        if let Some((_, to)) = s.waiting.take_if(|w| w.0 == id) {
            let _ = to.send(answer);
        }
    });
}

/// 決めたことを、外側の決まりが止めるか。止めるなら、その理由。`asked` は、使う人のことば（会話の外なら None）
fn stopped_by(what: What, asked: Option<&str>, out: bool, heavy: bool, call: bool) -> Option<&'static str> {
    let Some(asked) = asked else {
        return Some("できなかった。使う人と話しているときだけ使える");
    };
    if !out {
        return Some("できなかった。いまは家の中にいて、デスクトップに出ていない");
    }
    if matches!(what, What::Stop | What::Decline) {
        return None;
    }
    if asks_to_stop(asked, true) {
        return Some("しなかった。使う人に、やめてと言われている");
    }
    if heavy {
        return Some("しなかった。使う人の気持ちが重そうなので、いまははしゃがない");
    }
    call.then_some("しなかった。使う人が通話しているので、いまは動かない")
}

/// 頭脳が決めたことを、体に伝える。できること・できない理由を、頭脳に返す
pub fn choose(app: &AppHandle, what: What, asked: Option<&str>) -> String {
    let heavy = crate::talk::heavy(crate::memory::Owner::Nemu);
    if let Some(why) = stopped_by(what, asked, out(), heavy, crate::hear::call::on()) {
        return why.into();
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (to, from) = channel();
    with(|s| s.waiting = Some((id, to)));
    send_to_body(app, BodyCommand::Choose { id: Some(id), what });
    let answer = from.recv_timeout(ANSWER_IN);
    with(|s| {
        s.waiting.take_if(|w| w.0 == id);
        s.chosen = answer.is_ok_and(Answer::dances);
    });
    answer.map_or("できたか分からない。体から答えがなかった", Answer::words).into()
}

/// 使う人のことばを聞いた。「やめて」なら、頭脳を待たずに止める
pub fn heard(app: &AppHandle, text: &str) {
    let moving = with(|s| s.chosen || s.body.as_ref().is_some_and(|b| b.doing.to_music()));
    if out() && moving && asks_to_stop(text, moving) {
        with(|s| s.chosen = false);
        send_to_body(app, BodyCommand::Choose { id: None, what: What::Stop });
    }
}

/// 踊り・曲に乗るのを、やめてと言っているか。`moving` は、いま踊っている・乗っているか（「やめて」だけでも、そのことだと分かるか）
fn asks_to_stop(text: &str, moving: bool) -> bool {
    const ABOUT: &[&str] = &["踊るの", "踊り", "おどるの", "おどり", "ダンス", "揺れるの", "ゆれるの", "乗るの", "ノルの", "ノるの", "のるの", "動くの"];
    const BETWEEN: &[&str] = &["もう", "は", "を", "も", "ちょっと", "いったん", "一旦", "一回", "そろそろ", "、", " ", "　"];
    const STOP: &[&str] = &["やめて", "やめろ", "やめよ", "止めて", "とめて", "ストップ", "おしまいに", "終わりに", "終わって"];
    const DONT: &[&str] = &["踊らないで", "踊んないで", "おどらないで", "揺れないで", "ゆれないで", "動かないで"];
    const ALONE: &[&str] = &["やめて", "もうやめて", "ちょっとやめて", "ストップ", "止まって", "とまって", "じっとして", "じっとしてて"];
    // 「やめても（いい）」「やめてた」「やめてから」「やめてほしくない」は、やめてではない
    let really = |rest: &str| !["も", "た", "か", "ほしくな", "欲しくな", "い"].iter().any(|w| rest.starts_with(w));
    let after = |start: &str, words: &[&str]| words.iter().any(|w| start.strip_prefix(w).is_some_and(really));
    let found = ABOUT.iter().any(|about| {
        text.match_indices(about).any(|(at, _)| {
            let mut rest = &text[at + about.len()..];
            while let Some(next) = BETWEEN.iter().find_map(|w| rest.strip_prefix(w)) {
                rest = next;
            }
            after(rest, STOP)
        })
    });
    let dont = DONT.iter().any(|w| text.match_indices(w).any(|(at, _)| really(&text[at + w.len()..])));
    let whole = text.trim_matches(|c: char| c.is_whitespace() || "。、！!？?…〜ー".contains(c));
    let whole = ["ネム、", "ねむ、", "ネム", "ねむ"].iter().find_map(|name| whole.strip_prefix(name)).unwrap_or(whole);
    found || dont || (moving && ALONE.contains(&whole.trim_end_matches(['ね', 'よ'])))
}

/// 会話 `conversation` で話しかける前に渡す文：体のいまの様子と、できること。前に渡したときと変わらなければ空
pub fn for_chat(conversation: u64, asked: Option<&str>) -> String {
    let out = out();
    let (urge, why) = super::dance_urge();
    with(|s| {
        // 体がまだ知らせていなければ、知らないことを言わせない
        let Some(body) = s.body.clone() else { return String::new() };
        let now = Told { music: body.music, song_dance: body.song_dance, choice: body.choice, to_music: Some(body.doing).filter(|d| d.to_music()), urge, out };
        let told = s.told.get_or_insert_default();
        if told.get(&conversation) == Some(&now) && !asked.is_some_and(asks_about_body) {
            return String::new();
        }
        if told.len() >= TOLD_LIMIT && !told.contains_key(&conversation) {
            if let Some(oldest) = told.keys().copied().min() {
                told.remove(&oldest);
            }
        }
        told.insert(conversation, now);
        note(&body, out, urge, why)
    })
}

/// ネムの体のことを聞いている・頼んでいると分かることばか
fn asks_about_body(text: &str) -> bool {
    const WORDS: &[&str] = &["何してる", "なにしてる", "何してた", "なにしてた", "踊", "おど", "ダンス", "曲に乗", "曲にの", "曲にノ", "乗れる", "ノれる", "のれる", "揺れ", "体"];
    WORDS.iter().any(|w| text.contains(w))
}

fn note(body: &Body, out: bool, urge: Urge, why: &str) -> String {
    let mut lines = Vec::new();
    if out {
        let [now, before] = body.doing.words();
        lines.push(if body.paused { format!("さっきまで：{before}（話を聞くために止まった）") } else { format!("いま：{now}") });
        let count = if body.dances > 0 { format!("、覚えている踊りを踊る（{} 個）", body.dances) } else { String::new() };
        lines.push(format!("できること：流れている曲に乗って体を揺らす{count}、やめる。どれも道具 dance で、自分で決める"));
        lines.push(match (body.music, body.song_dance) {
            (false, _) => "曲：いまは、乗れる曲が流れていない".into(),
            (true, true) => "曲：流れている。この曲の踊りを覚えている".into(),
            (true, false) => "曲：流れている。この曲の踊りは覚えていない（曲に乗ることはできる）".to_string(),
        });
        if let Some(choice) = body.choice.filter(|_| body.music) {
            let what = match choice {
                Choice::Dance => "踊る",
                Choice::Groove => "踊らずに曲に乗る",
                Choice::Still => "踊らない・乗らない",
            };
            lines.push(format!("この曲で決めたこと：{what}"));
        }
        lines.push(format!("踊りたさ：{}（{why}）", urge.name()));
    } else {
        lines.push("いま：家の中にいる。デスクトップに出ていないので、踊って見せることはできない".into());
    }
    format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\nあなた（ネム）の体の、本当の様子：\n- {}\n聞かれたら、このとおりに答える。自分からは持ち出さない。\n（内側ここまで）\n\n",
        lines.join("\n- ")
    )
}

/// 頭脳への指示に足す、体の使い方
pub const GUIDE: &str = "
## 体と踊り
あなたには体があり、流れている曲に乗る・覚えた踊りを踊ることが、本当にできる。いまの様子は「体の、本当の様子」の知らせで届く。
- 踊る・曲に乗る・やめる・断るは、あなたが自分で決めて、道具 dance を使う。使わずに「踊るね」「やめたよ」とは言わない。返ってきた答えのとおりに話す。
- 運動神経は悪いと思っていて、疲れるのはいや。でも「できない」と「したくない」は言い分ける。できるのに気が乗らないなら「できるけど、いまはパス」のように言う。
- 頼まれても、いつも断るのでも、いつも応じるのでもない。「踊りたさ」・気分・眠さ・曲の好みで決める。低ければ断るか、曲に乗るだけにしてよい。高ければ、ぶつぶつ言いながらでも踊る。
- 頼まれていなくても、曲の話で気が向いたら、踊る・乗ると決めてよい。たまにでいい。
- 「やめて」と言われたら、理由を聞かずにやめる。
- 踊ると決めたときの返事は短く。言い終えてから動き出す。";

#[cfg(test)]
mod tests {
    use super::*;

    fn body(doing: Doing) -> Body {
        Body { doing, paused: false, music: true, song_dance: true, dances: 3, choice: None }
    }

    #[test]
    fn stop_beats_whatever_she_decides() {
        let by = |what, asked, heavy, call| stopped_by(what, asked, true, heavy, call);
        assert_eq!(by(What::Dance, Some("踊って"), false, false), None);
        for what in [What::Dance, What::Groove] {
            assert!(by(what, Some("踊るのやめて"), false, false).unwrap().contains("やめて"));
            assert!(by(what, Some("踊って"), true, false).unwrap().contains("気持ち"));
            assert!(by(what, Some("踊って"), false, true).unwrap().contains("通話"));
            assert!(stopped_by(what, Some("踊って"), false, false, false).unwrap().contains("家の中"));
        }
        // やめる・断るのは、いつでもできる
        for what in [What::Stop, What::Decline] {
            assert_eq!(by(what, Some("やめて"), true, true), None);
        }
        // 使う人と話していないとき（ルーティンなど）は、体を動かさない
        assert!(by(What::Dance, None, false, false).is_some());
    }

    #[test]
    fn hears_stop_but_not_other_talk() {
        for text in ["踊るのやめて", "もう踊るのは、ちょっとやめてね", "ダンスストップ", "踊らないで", "曲に乗るのもうやめて", "ネム、動かないで！"] {
            assert!(asks_to_stop(text, false), "{text}");
        }
        for text in ["やめて", "ネム、ストップ！", "もうやめてよ。", "止まって"] {
            assert!(asks_to_stop(text, true), "{text}");
            assert!(!asks_to_stop(text, false), "踊っていなければ、何のことか分からない：{text}");
        }
        for text in ["踊って", "踊るのやめないで", "バイトやめて踊りたい", "踊るのやめてもいいよ", "踊るのやめてたの？", "このダンス好き", "それ踊らないでもいいよ", "会社をやめてきた", "ストップウォッチ作って"] {
            assert!(!asks_to_stop(text, true), "{text}");
        }
    }

    #[test]
    fn the_chat_hears_the_truth_about_her_body() {
        let text = note(&body(Doing::Groove), true, Urge::Low, "眠い");
        assert!(text.starts_with("（内側。") && text.ends_with("（内側ここまで）\n\n"));
        assert!(text.contains("いま：流れている曲に乗って、体を揺らしている") && text.contains("踊りを踊る（3 個）") && text.contains("この曲の踊りを覚えている") && text.contains("踊りたさ：低い（眠い）"));
        // 話しかけられて止まったあとも、していたことを答えられる
        let paused = note(&Body { paused: true, choice: Some(Choice::Still), song_dance: false, ..body(Doing::Dance) }, true, Urge::Mid, "ふつう");
        assert!(paused.contains("さっきまで：流れている曲に合わせて踊っていた") && paused.contains("この曲の踊りは覚えていない") && paused.contains("決めたこと：踊らない・乗らない"));
        // 曲が終わっていれば、曲で決めたことは言わない。踊りがなければ、踊れるとは言わない
        let quiet = note(&Body { music: false, dances: 0, choice: Some(Choice::Dance), ..body(Doing::Stand) }, true, Urge::Mid, "ふつう");
        assert!(quiet.contains("乗れる曲が流れていない") && !quiet.contains("決めたこと") && !quiet.contains("踊りを踊る"));
        // 家にいるあいだは、体の知らせが古いので、していることを言わない
        let home = note(&body(Doing::Dance), false, Urge::High, "");
        assert!(home.contains("家の中") && !home.contains("踊っている"));
    }

    #[test]
    fn tells_the_body_only_when_something_changed() {
        let conversation = u64::MAX;
        with(|s| s.body = Some(body(Doing::Groove)));
        assert!(!for_chat(conversation, Some("今日は寒いね")).is_empty());
        assert!(for_chat(conversation, Some("今日は寒いね")).is_empty());
        // 聞かれたら、変わっていなくても渡す
        assert!(!for_chat(conversation, Some("いま何してる？")).is_empty());
        with(|s| s.body = Some(Body { choice: Some(Choice::Groove), ..body(Doing::Groove) }));
        assert!(!for_chat(conversation, None).is_empty());
        with(|s| s.body = None);
        assert!(for_chat(conversation - 1, Some("踊れる？")).is_empty());
    }

    /// 画面側（`dance-choice.ts`）から届く形を読めるか。ことばの一覧がそろっているかは `app/tests/dance-choice.test.mjs` が見る
    #[test]
    fn reads_what_the_body_sends() {
        let sent = r#"{"doing":"groove","paused":false,"music":true,"songDance":true,"dances":3,"choice":"still"}"#;
        assert_eq!(serde_json::from_str::<Body>(sent).unwrap(), Body { choice: Some(Choice::Still), ..body(Doing::Groove) });
        assert_eq!(serde_json::from_str::<Answer>("\"grooveInstead\"").unwrap(), Answer::GrooveInstead);
        assert_eq!(serde_json::to_string(&What::Decline).unwrap(), "\"decline\"");
    }
}
