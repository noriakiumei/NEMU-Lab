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
use std::time::{Duration, Instant};

use rmcp::schemars;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::core::Urge;
use crate::chat::Room;
use crate::messages::{send_to_body, BodyCommand};
use crate::place::Who;

/// 体の答えを待つ長さ
const ANSWER_IN: Duration = Duration::from_secs(3);
/// 前に渡した体の様子を覚えておく会話の数
const TOLD_LIMIT: usize = 64;
/// 踊っているあいだ、通話が始まっていないか・使う人の気持ちが重くないかを見直す間隔
const WATCH_EVERY: Duration = Duration::from_secs(3);
/// 曲が替わらなくても、やめた・断ったことを忘れるまで（`dance-choice.ts` の `HUSH_STOP` と同じ）
const HUSH: Duration = Duration::from_secs(120 * 60);

/// 口ずさんでからこれだけのあいだの「もう一回」は、歌の頼みとみる
const AGAIN_FOR: Duration = Duration::from_secs(5 * 60);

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
    /// 短い鼻歌を口ずさむ（歌詞はない。決まった曲は歌えない）
    Hum,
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
    Hum,
    HumOff,
    NoHumVoice,
    HumMusic,
    HumEnough,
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
            Self::Hum => "口ずさむことにした。返事を言い終えたら、短い鼻歌を口ずさむ",
            Self::HumOff => "できなかった。口ずさむのは、使う人が設定でオフにしている",
            Self::NoHumVoice => "できなかった。声を出さない設定か、鼻歌のない声が選ばれている（NEMU._voice_2 か 3 なら口ずさめる）",
            Self::HumMusic => "できなかった。曲が流れているので、重ねて口ずさまない",
            Self::HumEnough => "しなかった。今日は、自分からはもう 3 回口ずさんだ。頼まれたらできる",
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
    Hum,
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
            Self::Hum => ["短い鼻歌を口ずさんでいる", "短い鼻歌を口ずさんでいた"],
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
    /// 何回めに聞く曲か（曲が替わったかを見る）
    round: Option<u32>,
    song_dance: bool,
    dances: u32,
    can_hum: bool,
    choice: Option<Choice>,
    /// 踊る・口ずさむと決めて、返事を言い終えるのを待っている
    pending: bool,
}

impl Body {
    /// 会話で決めた踊りを、待っているか、踊っている
    fn dancing_by_choice(&self) -> bool {
        self.pending || self.choice == Some(Choice::Dance) || matches!(self.doing, Doing::DanceAlone | Doing::Hum)
    }
}

/// やめた・断ったこと。同じ曲のあいだは、使う人が改めて頼むまで、頭脳が決めても踊らない
#[derive(Debug, Clone, Copy)]
struct Hushed {
    what: What,
    round: Option<u32>,
    at: Instant,
}

/// いま話しかけられていること
#[derive(Clone)]
struct Turn {
    room: Room,
    /// 使う人が話したことば（ほかの PC の話の続き・写真の印などは入れない）
    said: String,
}

/// 会話ごとに、前に渡したこと。これが変わったときだけ、また渡す（あくびや歩き出しのたびには渡さない）
#[derive(Debug, Clone, PartialEq)]
struct Told {
    music: bool,
    song_dance: bool,
    can_hum: bool,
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
    hushed: Option<Hushed>,
    turn: Option<Turn>,
    /// 踊っているあいだの見張りが動いているか
    watching: bool,
    /// 最後に口ずさんでいた時刻
    hummed: Option<Instant>,
}

static STATE: Mutex<State> = Mutex::new(State { body: None, waiting: None, told: None, chosen: false, hushed: None, turn: None, watching: false, hummed: None });
static NEXT: AtomicU32 = AtomicU32::new(1);

fn with<T>(work: impl FnOnce(&mut State) -> T) -> T {
    work(&mut STATE.lock().unwrap_or_else(|e| e.into_inner()))
}

fn out() -> bool {
    crate::place::out() == Some(Who::Nemu)
}

/// 体の様子が変わった
#[tauri::command]
pub fn body_now(app: AppHandle, body: Body) {
    let (began, watch) = with(|s| {
        let dancing = !body.paused && matches!(body.doing, Doing::Dance | Doing::DanceAlone);
        // 体が、踊るのをあきらめた（曲が替わった・返事が来なかったなど）
        s.chosen &= body.dancing_by_choice();
        if [Some(body.doing), s.body.as_ref().map(|b| b.doing)].contains(&Some(Doing::Hum)) {
            s.hummed = Some(Instant::now());
        }
        s.body = Some(body);
        // 意思で口ずさみ始めたときも、通話と気持ちを見張る
        let watch = s.body.as_ref().is_some_and(|b| b.doing == Doing::Hum) && !std::mem::replace(&mut s.watching, true);
        (dancing && std::mem::take(&mut s.chosen), watch)
    });
    if watch {
        std::thread::spawn(move || keep_watch(&app, Room::Nemu));
    }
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

/// 決めたことを、外側の決まりが止めるか。止めるなら、その理由。`asked` は、使う人のことば（会話の外なら None）。`hushed` は、いまの曲で、やめた・断ったこと。`not_alone` は、頼まれずに口ずさまないわけ
fn stopped_by(what: What, asked: Option<&str>, out: bool, heavy: bool, call: bool, hushed: Option<What>, not_alone: Option<&'static str>) -> Option<&'static str> {
    let Some(asked) = asked else {
        return Some("できなかった。使う人と話しているときだけ使える");
    };
    if !out {
        return Some("できなかった。いまは家の中にいて、デスクトップに出ていない");
    }
    if matches!(what, What::Stop | What::Decline) {
        return None;
    }
    // 「踊るのやめて、歌って」は、口ずさむ頼み
    if asks_to_stop(asked, true) && !(what == What::Hum && asks_to_sing(asked)) {
        return Some("しなかった。使う人に、やめてと言われている");
    }
    match hushed {
        Some(What::Stop) if !(if what == What::Hum { asks_to_sing(asked) } else { asks_to_move(asked) }) => return Some("しなかった。この曲では、もうやめている。使う人が改めて頼むまで、また始めない"),
        Some(What::Decline) if what == What::Dance && !asks_to_move(asked) && !["お願い", "おねがい", "頼む", "そこをなんとか"].iter().any(|w| asked.contains(w)) => {
            return Some("しなかった。この曲では、踊らないと決めた。使う人が改めて頼むまで、変えない");
        }
        _ => {}
    }
    if let Some(why) = not_alone.filter(|_| what == What::Hum && !asks_to_sing(asked)) {
        return Some(why);
    }
    if heavy {
        return Some("しなかった。使う人の気持ちが重そうなので、いまははしゃがない");
    }
    call.then_some("しなかった。使う人が通話しているので、いまは動かない")
}

/// 使う人の気持ちが重いか・通話しているか
fn uneasy(room: Room) -> (bool, bool) {
    (crate::talk::heavy_in(room), crate::hear::call::now())
}

impl State {
    /// いまの曲で、やめた・断ったこと
    fn hushed(&self) -> Option<What> {
        let round = self.body.as_ref().and_then(|b| b.round);
        self.hushed.filter(|h| h.round == round && h.at.elapsed() < HUSH).map(|h| h.what)
    }

    fn hush(&mut self, what: What) {
        self.chosen = false;
        self.hushed = Some(Hushed { what, round: self.body.as_ref().and_then(|b| b.round), at: Instant::now() });
    }
}

/// 頭脳が決めたことを、体に伝える。できること・できない理由を、頭脳に返す。体の答えを待つので、画面のスレッドから呼ばない
pub fn choose(app: &AppHandle, what: What) -> String {
    let (mut turn, hushed, hummed) = with(|s| (s.turn.clone(), s.hushed(), s.hummed.is_some_and(|at| at.elapsed() < AGAIN_FOR)));
    if let Some(turn) = turn.as_mut().filter(|t| what == What::Hum && hummed && asks_again(&t.said)) {
        turn.said += "。歌って";
    }
    let (heavy, call) = turn.as_ref().map_or((false, false), |t| uneasy(t.room));
    if let Some(why) = stopped_by(what, turn.as_ref().map(|t| t.said.as_str()), out(), heavy, call, hushed, not_alone(night(), crate::music::quiet())) {
        return why.into();
    }
    let own = what == What::Hum && !turn.as_ref().is_some_and(|t| asks_to_sing(&t.said));
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let (to, from) = channel();
    with(|s| s.waiting = Some((id, to)));
    send_to_body(app, BodyCommand::Choose { id: Some(id), what, own });
    let answer = from.recv_timeout(ANSWER_IN);
    let watch = with(|s| {
        s.waiting.take_if(|w| w.0 == id);
        match what {
            What::Stop | What::Decline => s.hush(what),
            // 口ずさんだだけでは、やめた踊りを始めてよいことにしない
            What::Hum => {}
            What::Dance | What::Groove => {
                s.chosen = answer.is_ok_and(Answer::dances);
                s.hushed = None;
            }
        }
        (s.chosen || answer == Ok(Answer::Hum)) && !std::mem::replace(&mut s.watching, true)
    });
    if let Some(turn) = turn.filter(|_| watch) {
        let app = app.clone();
        std::thread::spawn(move || keep_watch(&app, turn.room));
    }
    answer.map_or("できたか分からない。体から答えがなかった", Answer::words).into()
}

/// 会話で決めた踊りを待っている・踊っているあいだ、通話が始まったか、使う人の気持ちが重くなったら、やめる
fn keep_watch(app: &AppHandle, mut room: Room) {
    loop {
        std::thread::sleep(WATCH_EVERY);
        let on = with(|s| {
            if let Some(turn) = &s.turn {
                room = turn.room;
            }
            s.watching = s.chosen || s.body.as_ref().is_some_and(Body::dancing_by_choice);
            s.watching
        });
        if !on {
            return;
        }
        let (heavy, call) = uneasy(room);
        if heavy || call {
            with(|s| {
                s.chosen = false;
                s.watching = false;
            });
            send_to_body(app, BodyCommand::Settle { dancing: true });
            return;
        }
    }
}

/// 使う人のことばで、返事を考え始める。道具 `dance` が、だれの何に答えているかを見る
pub fn heard(room: Room, said: &str) {
    with(|s| s.turn = Some(Turn { room, said: said.into() }));
}

/// 使う人のことばが届いた。「やめて」「待って」「静かに」なら、頭脳も、前の返事が終わるのも待たずに、体を止める
pub fn halt(app: &AppHandle, said: &str) {
    let out = out();
    let quiet = asks_quiet(said);
    let halt = out && (quiet || asks_to_halt(said));
    let (moving, stop) = with(|s| {
        let moving = s.chosen || s.body.as_ref().is_some_and(|b| b.doing.to_music() || b.dancing_by_choice());
        let stop = out && (asks_to_stop(said, moving) || (moving && halt));
        if stop || (out && quiet) {
            s.hush(What::Stop);
            // 前の頼み（「踊って」など）を考えている途中なら、その返事で踊り始めない
            if let Some(turn) = &mut s.turn {
                turn.said = said.into();
            }
        }
        (moving, stop)
    });
    if stop {
        send_to_body(app, BodyCommand::Choose { id: None, what: What::Stop, own: false });
    }
    if stop || halt {
        super::told_to_stop(quiet, moving);
        send_to_body(app, BodyCommand::Hush { quiet });
    }
}

/// 話しかけられたことへの返事が終わった。`done` でなければ（止めた・失敗した）、待っている踊りを取り消す
pub fn turn_over(app: &AppHandle, done: bool) {
    with(|s| s.turn = None);
    if !done {
        send_to_body(app, BodyCommand::Settle { dancing: false });
    }
}

/// 口ずさんだあとの「もう一回」「アンコール」も、歌の頼み
fn asks_again(text: &str) -> bool {
    ["もう一回", "もういっかい", "もう1回", "もう１回", "もう一度", "アンコール", "もっと聞きたい", "もっと聞かせて"].iter().any(|w| text.contains(w)) && !text.contains("やめ")
}

/// 自分からは口ずさまない夜（22 時〜8 時）か。画面側の `hum.ts` の `humNight` と同じ
fn night() -> bool {
    !(8..22).contains(&chrono::Timelike::hour(&chrono::Local::now()))
}

/// 頼まれずに口ずさまないわけ
fn not_alone(night: bool, quiet: bool) -> Option<&'static str> {
    match (night, quiet) {
        (true, _) => Some("しなかった。夜は、自分からは口ずさまない"),
        (_, false) => Some("しなかった。この PC で何か鳴っているので、自分からは重ねて口ずさまない"),
        _ => None,
    }
}

/// 口ずさむ・歌うのを、頼んでいるか
fn asks_to_sing(text: &str) -> bool {
    const ASK: &[&str] = &["歌って", "うたって", "歌える", "歌聞かせて", "歌、聞かせて", "口ずさんで", "鼻歌聞かせて", "鼻歌を聞かせて", "鼻歌お願い", "鼻歌して", "ハミングして", "鼻歌やって", "鼻歌をやって", "歌聞きたい", "歌が聞きたい", "歌を聞きたい", "歌、聞きたい", "もう一曲"];
    // 「歌ってた」「歌ってる曲」「歌っている」「歌ってほしくない」は、頼みではない
    const NOT: &[&str] = &["た", "る", "い", "ほしくな", "欲しくな"];
    ASK.iter().any(|w| text.match_indices(w).any(|(at, _)| {
        let rest = &text[at + w.len()..];
        !NOT.iter().any(|n| rest.starts_with(n)) || rest.starts_with("いい") || rest.starts_with("いただ")
    }))
}

/// 踊り・曲に乗るのを、頼んでいるか
fn asks_to_move(text: &str) -> bool {
    const ASK: &[&str] = &["踊って", "おどって", "踊ろ", "おどろう", "踊れ", "踊る？", "踊る?", "踊ってよ", "ダンスして", "曲に乗って", "曲にのって", "曲にノって", "ノって", "揺れて", "ゆれて", "踊り見せて", "踊り見たい", "踊るの見たい", "ダンス見せて"];
    // 「踊ってた」「踊ってるの？」「踊って疲れた」は、頼みではない
    const NOT: &[&str] = &["た", "る", "い", "ない", "疲れ", "ばか"];
    ASK.iter().any(|w| text.match_indices(w).any(|(at, _)| {
        let rest = &text[at + w.len()..];
        !NOT.iter().any(|n| rest.starts_with(n)) || rest.starts_with("いい") || rest.starts_with("いただ")
    }))
}

/// 踊り・曲に乗るのを、やめてと言っているか。`moving` は、いま踊っている・乗っているか（「やめて」だけでも、そのことだと分かるか）
fn asks_to_stop(text: &str, moving: bool) -> bool {
    const ABOUT: &[&str] = &["踊るの", "踊り", "おどるの", "おどり", "ダンス", "揺れるの", "ゆれるの", "乗るの", "ノルの", "ノるの", "のるの", "動くの", "歌うの", "うたうの", "歌", "うた", "口ずさむの"];
    const BETWEEN: &[&str] = &["もう", "は", "を", "も", "ちょっと", "いったん", "一旦", "一回", "そろそろ", "、", " ", "　"];
    const STOP: &[&str] = &["やめて", "やめろ", "やめよ", "止めて", "とめて", "ストップ", "おしまいに", "終わりに", "終わって"];
    const DONT: &[&str] = &["踊らないで", "踊んないで", "おどらないで", "揺れないで", "ゆれないで", "動かないで", "歌わないで", "うたわないで", "口ずさまないで"];
    // 「やめても（いい・大丈夫）」「やめてた」「やめてから」「やめてほしくない」「やめてって言ったけど」は、やめてではない
    const NOT: &[&str] = &["もい", "もよ", "もO", "もＯ", "もお", "も大", "も構", "もかま", "た", "かな", "から", "ほしくな", "欲しくな", "いい", "いる", "いた", "って言った", "って言って"];
    // あとで「やっぱり踊って」と言い直していたら、そちらを聞く
    let really = |rest: &str| (rest.starts_with("いただ") || !NOT.iter().any(|w| rest.starts_with(w))) && !asks_to_move(rest);
    let after = |start: &str, words: &[&str]| words.iter().any(|w| start.strip_prefix(w).is_some_and(really));
    let found = ABOUT.iter().any(|about| {
        text.match_indices(about).any(|(at, _)| {
            // 「この歌とめて」は、流れている曲のこと
            if text[..at].ends_with("この") || text[..at].ends_with("その") {
                return false;
            }
            let mut rest = &text[at + about.len()..];
            while let Some(next) = BETWEEN.iter().find_map(|w| rest.strip_prefix(w)) {
                rest = next;
            }
            after(rest, STOP)
        })
    });
    let dont = DONT.iter().any(|w| text.match_indices(w).any(|(at, _)| really(&text[at + w.len()..])));
    found || dont || (moving && STOP_ALONE.contains(&whole(text)))
}

/// それだけ言われたら、「やめて」と受け取ることば
const STOP_ALONE: &[&str] = &["やめて", "もうやめて", "ちょっとやめて", "ストップ", "止まって", "とまって", "じっとして", "じっとしてて"];

/// 呼びかけと、おわりの印・「ね」「よ」を除いた、ことばの全体
fn whole(text: &str) -> &str {
    let marks = |c: char| c.is_whitespace() || "。、！!？?…〜ー".contains(c);
    let text = text.trim_matches(marks);
    let text = ["ネム", "ねむ"].iter().find_map(|name| text.strip_prefix(name)).unwrap_or(text);
    text.trim_start_matches(marks).trim_end_matches(['ね', 'よ'])
}

/// 「？」で終わる（聞いている）
fn asks(text: &str) -> bool {
    text.trim_end().ends_with(['？', '?'])
}

/// 「やめて」「待って」だけを言われたか。踊っていなくても、自分から選んだ反応（`heed.rs`）をやめる
fn asks_to_halt(text: &str) -> bool {
    const MORE: &[&str] = &["やめろ", "やめてください", "ストップして", "待って", "まって", "ちょっと待って", "ちょっとまって", "待ってください"];
    let said = whole(text);
    !asks(text) && (STOP_ALONE.contains(&said) || MORE.contains(&said))
}

/// 「静かに」と言われたか。「静かにしてた」「静かな曲」や、ほかの話の途中は入れない
fn asks_quiet(text: &str) -> bool {
    const QUIET: &[&str] = &["静かに", "静かにして", "静かにしてて", "静かにしてください", "しずかに", "しずかにして", "しずかにしてて", "しーっ", "しっ", "うるさい", "黙って", "だまって"];
    const BEFORE: &[&str] = &["もう少し", "もうちょっと", "もう", "ちょっと", "少し", "いまは", "今は", "いま", "今"];
    // 「うるさいね」「うるさいよね」は、ほかのもののこと
    if asks(text) || text.contains("うるさいね") || text.contains("よね") {
        return false;
    }
    let mut text = whole(text);
    while let Some(rest) = BEFORE.iter().find_map(|w| text.strip_prefix(w)) {
        text = rest.trim_start_matches(['、', ' ', '　']);
    }
    QUIET.contains(&text)
}

/// 会話 `conversation` で話しかける前に渡す文：体のいまの様子と、できること。前に渡したときと変わらなければ空
pub fn for_chat(conversation: u64, asked: Option<&str>) -> String {
    let out = out();
    let (urge, why) = super::dance_urge();
    with(|s| {
        // 体がまだ知らせていなければ、知らないことを言わせない
        let Some(body) = s.body.clone() else { return String::new() };
        let now = Told { music: body.music, song_dance: body.song_dance, can_hum: body.can_hum, choice: body.choice, to_music: Some(body.doing).filter(|d| d.to_music()), urge, out };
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
        let hum = if body.can_hum { "、短い鼻歌を口ずさむ（歌詞はなく、決まった曲は歌えない）" } else { "" };
        lines.push(format!("できること：流れている曲に乗って体を揺らす{count}{hum}、やめる。どれも道具 dance で、自分で決める"));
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
- 踊る・曲に乗る・やめる・断るは、あなたが自分で決めて、道具 dance を使う。使わずに「踊るね」「歌うね」「やめたよ」とは言わない。返ってきた答えのとおりに話す。
- 運動神経は悪いと思っていて、疲れるのはいや。でも「できない」と「したくない」は言い分ける。できるのに気が乗らないなら「できるけど、いまはパス」のように言う。
- 頼まれても、いつも断るのでも、いつも応じるのでもない。「踊りたさ」・気分・眠さ・曲の好みで決める。低ければ断るか、曲に乗るだけにしてよい。高ければ、ぶつぶつ言いながらでも踊る。
- 頼まれていなくても、曲の話で気が向いたら、踊る・乗ると決めてよい。たまにでいい。
- 「歌って」と頼まれたら、口ずさむ（hum）か断るかも自分で決める。口ずさめるのは、短い鼻歌だけ。知っている曲の歌詞やメロディーを、歌ったり書いたりはしない。鼻歌の音（「ふんふん♪」など）も返事の文には書かない。鳴らすのは道具だけ。
- 「やめて」と言われたら、理由を聞かずにやめる。
- 踊ると決めたときの返事は短く。言い終えてから動き出す。";

#[cfg(test)]
mod tests {
    use super::*;

    fn body(doing: Doing) -> Body {
        Body { doing, paused: false, music: true, round: Some(1), song_dance: true, dances: 3, can_hum: true, choice: None, pending: false }
    }

    #[test]
    fn stop_beats_whatever_she_decides() {
        let by = |what, asked, heavy, call| stopped_by(what, asked, true, heavy, call, None, None);
        assert_eq!(by(What::Dance, Some("踊って"), false, false), None);
        for what in [What::Dance, What::Groove] {
            assert!(by(what, Some("踊るのやめて"), false, false).unwrap().contains("やめて"));
            assert!(by(what, Some("踊って"), true, false).unwrap().contains("気持ち"));
            assert!(by(what, Some("踊って"), false, true).unwrap().contains("通話"));
            assert!(stopped_by(what, Some("踊って"), false, false, false, None, None).unwrap().contains("家の中"));
        }
        // やめる・断るのは、いつでもできる
        for what in [What::Stop, What::Decline] {
            assert_eq!(by(what, Some("やめて"), true, true), None);
        }
        // 使う人と話していないとき（ルーティンなど）は、体を動かさない
        assert!(by(What::Dance, None, false, false).is_some());
    }

    #[test]
    fn once_stopped_only_the_user_can_start_it_again() {
        let by = |what, asked, hushed| stopped_by(what, Some(asked), true, false, false, Some(hushed), None);
        for what in [What::Dance, What::Groove] {
            assert!(by(what, "この曲いいよね", What::Stop).unwrap().contains("やめている"));
            assert_eq!(by(what, "やっぱり踊って", What::Stop), None);
        }
        assert!(by(What::Dance, "この曲いいよね", What::Decline).is_some());
        assert_eq!(by(What::Dance, "お願い！", What::Decline), None);
        assert_eq!(by(What::Groove, "この曲いいよね", What::Decline), None);
        // 曲が替わったら、忘れる
        let mut s = State { body: Some(body(Doing::Dance)), ..Default::default() };
        s.hush(What::Stop);
        assert_eq!(s.hushed(), Some(What::Stop));
        s.body = Some(Body { round: Some(2), ..body(Doing::Groove) });
        assert_eq!(s.hushed(), None);
    }

    #[test]
    fn hums_at_night_only_when_asked() {
        let by = |asked, night, call| stopped_by(What::Hum, Some(asked), true, false, call, None, not_alone(night, true));
        assert_eq!(by("眠れないな", false, false), None);
        assert!(by("眠れないな", true, false).unwrap().contains("夜"));
        assert_eq!(by("なにか歌って", true, false), None);
        assert!(by("なにか歌って", false, true).unwrap().contains("通話"));
        // 動画の話し声などが鳴っているときも、頼まれたらできる
        let noisy = |asked| stopped_by(What::Hum, Some(asked), true, false, false, None, not_alone(false, false));
        assert!(noisy("眠れないな").unwrap().contains("鳴っている"));
        assert_eq!(noisy("なにか歌って"), None);
        // やめてと言われたあとは、頼まれるまで口ずさまない。踊りの頼みは、歌の頼みではない
        let hushed = |asked| stopped_by(What::Hum, Some(asked), true, false, false, Some(What::Stop), None);
        assert!(hushed("踊って").is_some() && hushed("この曲いいよね").is_some());
        assert_eq!(hushed("やっぱり歌って"), None);
        for text in ["さっき歌ってたね", "歌ってる曲なに？", "鼻歌やめて", "歌っているの？", "さっきの鼻歌、よかったよ", "鼻歌が聞こえた", "歌ってほしくない"] {
            assert!(!asks_to_sing(text), "{text}");
        }
        for text in ["歌っていいよ", "歌っていただけますか", "鼻歌うたって", "ねえ、歌って！", "鼻歌やって", "ネムの歌聞きたい", "もう一曲お願い"] {
            assert!(asks_to_sing(text), "{text}");
        }
        assert!(asks_again("今の、もう一回！") && asks_again("アンコール") && !asks_again("もう一回言うけど、やめて") && !asks_again("よかった"));
        for text in ["鼻歌やめて", "歌うのやめて", "歌わないで", "歌やめて", "口ずさまないで"] {
            assert!(asks_to_stop(text, false), "{text}");
        }
        assert!(!asks_to_stop("この歌とめて", true) && !asks_to_stop("歌って", true));
        // 踊りをやめて、代わりに歌ってほしい
        assert_eq!(by("踊るのやめて、歌って", false, false), None);
        assert!(stopped_by(What::Dance, Some("踊るのやめて、歌って"), true, false, false, None, None).is_some());
    }

    #[test]
    fn hears_asking_to_dance_but_not_talk_about_it() {
        for text in ["踊って", "ねえ踊ってよ", "曲に乗ってみて", "一緒に踊ろう", "踊っていいよ", "踊っていただけますか"] {
            assert!(asks_to_move(text), "{text}");
        }
        for text in ["さっき踊ってたね", "踊ってるの？", "いま踊っていた？", "この曲いいよね", "踊ったことある？"] {
            assert!(!asks_to_move(text), "{text}");
        }
    }

    #[test]
    fn hears_quiet_and_wait_only_when_that_is_all() {
        for text in ["静かに", "ネム、静かにして！", "ちょっと静かにしてね", "いまは、しずかにして", "うるさい", "しーっ", "もう静かにして", "静かにしてください", "うるさいよ"] {
            assert!(asks_quiet(text), "{text}");
        }
        for text in ["静かな曲かけて", "静かにしてたね", "図書館では静かにするんだよ", "あの人うるさいよね", "黙ってると思った", "うるさい？", "うるさいよね", "うるさいね", "静かにしてって言われた"] {
            assert!(!asks_quiet(text), "{text}");
        }
        for text in ["やめて", "ネム、待って。", "ちょっと待ってね", "ストップ！", "やめろ", "やめてください"] {
            assert!(asks_to_halt(text), "{text}");
        }
        for text in ["待ってた？", "待って？", "バス待ってる", "待って、それどういうこと？", "会社をやめてきた"] {
            assert!(!asks_to_halt(text), "{text}");
        }
    }

    #[test]
    fn hears_stop_but_not_other_talk() {
        for text in ["踊るのやめて", "もう踊るのは、ちょっとやめてね", "ダンスストップ", "踊らないで", "曲に乗るのもうやめて", "ネム、動かないで！", "踊るのやめてもらえる？", "踊らないでもらっていい？", "踊るのやめてもう寝て", "踊るのやめていただけますか"] {
            assert!(asks_to_stop(text, false), "{text}");
        }
        for text in ["やめて", "ネム、ストップ！", "もうやめてよ。", "止まって"] {
            assert!(asks_to_stop(text, true), "{text}");
            assert!(!asks_to_stop(text, false), "踊っていなければ、何のことか分からない：{text}");
        }
        for text in ["踊って", "踊るのやめないで", "バイトやめて踊りたい", "踊るのやめてもいいよ", "踊るのやめてたの？", "このダンス好き", "それ踊らないでもいいよ", "会社をやめてきた", "ストップウォッチ作って", "さっき踊るのやめてって言ったけど、やっぱり踊って", "踊るのやめて、じゃなくて踊って"] {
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
        let sent = r#"{"doing":"groove","paused":false,"music":true,"round":1,"songDance":true,"dances":3,"canHum":true,"choice":"still","pending":false}"#;
        assert_eq!(serde_json::from_str::<Body>(sent).unwrap(), Body { choice: Some(Choice::Still), ..body(Doing::Groove) });
        assert_eq!(serde_json::from_str::<Answer>("\"grooveInstead\"").unwrap(), Answer::GrooveInstead);
        assert_eq!(serde_json::to_string(&What::Decline).unwrap(), "\"decline\"");
    }
}
