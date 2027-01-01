//! 気づいて、反応を選ぶ（決定 098）：曲・まわりの音・通話などに、ネムが「気づくか → 気になるか → どうするか」を決める。
//!
//! 画面・時計・OS には触らない。あったこと（`Seen`）と、そのときのネムとまわり（`Place`）を受け取り、一覧（`ROWS`）から 1 つ選ぶだけ。
//! 無視も、選んだことの 1 つ。理由は、決まった一覧（`Why`）から 1 つ付ける。AI は使わず、AI にも渡さない。
//! 気分・眠さは、意思（`core.rs`）と同じものを読む。ここでは変えない。いつ聞くか・体での見せ方は `app/src/heed.ts`。
//!
//! 「外側の決まり」（打っている・通話中・となりで作業中・使う人の気持ちが重い・止められた）は、`allowed` で先に外す。気分がどうでも越えない。

use std::collections::{BTreeMap, VecDeque};

use chrono::{Duration, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::core::{next, Need, Scene, NEEDS};
use super::mood::{Feeling, Tone};

#[path = "lessons.rs"]
pub mod lessons;
use lessons::Lessons;

/// 何があったか
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum What {
    Music,
    /// 動画などの話し声。中のことばは扱わない
    Talk,
    /// そのほかの音
    Other,
    /// 使う人が通話している
    Call,
    /// 頭をなでられている
    Pat,
    /// クリックされた（呼びかけなので、何もしないことはない）
    Click,
    /// 体を回された
    Spin,
    /// つかんで運ばれ、置かれた
    Carry,
    /// ウィンドウ・ページが新しく開いた。題名は受け取らない
    Window,
    /// 任せた作業の「！」が出た（知らせなので、何もしないことはない）
    Task,
    /// しばらく離れていた使う人が、戻ってきた
    Back,
    /// 長く打っていたのが、ひと区切りついた
    Typed,
    /// 区切りの時刻になった（`hour_lines`）
    Hour,
    /// 聞こえた声が、ネム宛てではないが気になった（`hear/entry.rs`、決定 100）。中のことばは受け取らない。反応は黙ったものだけ
    Voice,
    /// ルーティンの時間が来て、話しかけずに身ぶりだけにした（`hear/entry/time.rs`、決定 101）。声も吹き出しも出さない
    Routine,
}

impl What {
    /// 全部（`#[derive]` では作れないので、足したらここにも足す。`every_kind_is_listed` が見る）
    const ALL: &[What] = &[What::Music, What::Talk, What::Other, What::Call, What::Pat, What::Click, What::Spin, What::Carry, What::Window, What::Task, What::Back, What::Typed, What::Hour, What::Voice, What::Routine];

    fn name(self) -> &'static str {
        match self {
            What::Music => "曲",
            What::Talk => "話し声の音",
            What::Other => "物音",
            What::Call => "通話",
            What::Pat => "なでられたこと",
            What::Click => "クリック",
            What::Spin => "回されたこと",
            What::Carry => "運ばれたこと",
            What::Window => "開いたウィンドウ",
            What::Task => "作業の知らせ",
            What::Back => "戻ってきたこと",
            What::Typed => "打ち終えたこと",
            What::Hour => "時刻",
            What::Voice => "聞こえた声",
            What::Routine => "話しかける時間",
        }
    }

    /// 使う人に触られたこと。必ず気づき、続くと、前とちがう反応になる
    fn touch(self) -> bool {
        matches!(self, What::Pat | What::Click | What::Spin | What::Carry)
    }

    /// 呼びかけ・知らせ。いつでも、目は向ける
    fn calls(self) -> bool {
        matches!(self, What::Click | What::Task)
    }

    /// 慣れが半分に戻るまで（分）
    fn habit_half(self) -> f64 {
        if self.touch() { TOUCH_HALF } else { HABIT_HALF }
    }

    /// 気づきやすさと、もともとの好み（0〜1）
    fn usual(self) -> (f64, f64) {
        match self {
            What::Music => (0.9, 0.62),
            What::Talk => (0.6, 0.4),
            What::Other => (0.35, 0.3),
            What::Call => (0.9, 0.3),
            What::Pat => (1.0, 0.65),
            What::Click => (1.0, 0.45),
            What::Spin | What::Carry => (1.0, 0.35),
            What::Window => (1.0, 0.45),
            What::Task => (1.0, 0.5),
            What::Back => (1.0, 0.55),
            What::Typed => (0.8, 0.35),
            What::Hour => (0.7, 0.35),
            What::Voice => (0.6, 0.4),
            What::Routine => (1.0, 0.5),
        }
    }
}

/// 選べる反応。いまある動きで見せられるものだけ
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum React {
    /// 何もしない
    Ignore,
    /// 目だけ、一瞬向ける
    Eyes,
    /// 知らんぷりして、あとでちらっと見る
    Later,
    /// 気づいたけれど、今回は乗らない
    Pass,
    Glance,
    /// 動きを止めて、耳をすます
    Listen,
    /// 声を出さずに、うなずく（聞こえた声にだけ）
    Nod,
    /// 首をかしげる
    Tilt,
    /// 小さく乗る・いつものように乗る（曲だけ）
    Faint,
    Groove,
    /// 短くつぶやく（`LINES` から）
    Say,
    Startle,
    Smile,
    /// うるさそうにする
    Annoyed,
    /// 少し離れる
    Away,
    /// うとうとする
    Nap,
    /// 黙って、そばにいる
    Near,
    /// 触られたとき・ウィンドウ・知らせ：前からある、いつもの反応
    Usual,
    /// 触られたとき：されるままで、何も言わない
    Mute,
    /// 触られたとき：もういい、と言う（`ENOUGH` から）
    Enough,
}

impl React {
    pub fn name(self) -> &'static str {
        match self {
            React::Ignore => "気にしなかった",
            React::Eyes => "目だけ向けた",
            React::Later => "あとでちらっと見た",
            React::Pass => "乗らなかった",
            React::Glance => "ちらっと見た",
            React::Listen => "耳をすました",
            React::Nod => "うなずいた",
            React::Tilt => "首をかしげた",
            React::Faint => "小さく乗った",
            React::Groove => "乗った",
            React::Say => "つぶやいた",
            React::Startle => "びくっとした",
            React::Smile => "少し笑った",
            React::Annoyed => "うるさそうにした",
            React::Away => "少し離れた",
            React::Nap => "うとうとした",
            React::Near => "黙ってそばにいた",
            React::Usual => "いつもどおりにした",
            React::Mute => "何も言わなかった",
            React::Enough => "もういい、と言った",
        }
    }

    /// 流す（無視と聞き流し）
    pub fn passes(self) -> bool {
        matches!(self, React::Ignore | React::Eyes | React::Later | React::Pass | React::Mute)
    }

    /// 曲を気にした（耳をすます・乗る・つぶやく・少し笑う）。曲名を頭脳に渡してよい
    pub fn cares_for_song(self) -> bool {
        self == React::Listen || self.rides()
    }

    /// 曲に乗る
    fn rides(self) -> bool {
        matches!(self, React::Faint | React::Groove | React::Say | React::Smile)
    }

    /// 目と顔だけで見せるもの。となりで作業中は、これと、曲に乗ることだけ（決定 049）
    fn face_only(self) -> bool {
        self.passes() || matches!(self, React::Glance | React::Smile | React::Annoyed | React::Near)
    }

    /// 待機の動きか歩きで見せるもの
    fn moves(self) -> bool {
        matches!(self, React::Listen | React::Tilt | React::Startle | React::Away | React::Nap)
    }

    /// 続けてしないための、（何回まで, 何分のあいだに）
    fn at_most(self) -> Option<(usize, i64)> {
        match self {
            React::Listen | React::Tilt => Some((3, 60)),
            React::Nod => Some((2, 10)),
            React::Enough => Some((3, 30)),
            React::Startle => Some((1, 10)),
            React::Annoyed | React::Away | React::Nap => Some((1, 60)),
            _ => None,
        }
    }
}

/// 選んだ理由
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    Missed,
    Absorbed,
    Sleepy,
    Quiet,
    Told,
    Surprised,
    Tired,
    Moody,
    Liked,
    Curious,
    NotMine,
    Called,
    Enough,
    News,
    Back,
}

impl Why {
    pub fn name(self) -> &'static str {
        match self {
            Why::Missed => "気づかなかったから",
            Why::Absorbed => "ほかのことをしていたから",
            Why::Sleepy => "眠かったから",
            Why::Quiet => "じゃましたくなかったから",
            Why::Told => "さっき、止められたから",
            Why::Surprised => "急だったから",
            Why::Tired => "もう慣れたから",
            Why::Moody => "そういう気分じゃなかったから",
            Why::Liked => "いい感じだったから",
            Why::Curious => "ちょっと気になったから",
            Why::NotMine => "そんなに気にならなかったから",
            Why::Called => "かまってもらったから",
            Why::Enough => "何度も続いたから",
            Why::News => "知らせがあったから",
            Why::Back => "戻ってきたから",
        }
    }
}

/// あったこと 1 つ（`app/src/heed.ts` が渡す）
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub what: What,
    /// 急に始まった・急に大きくなった
    pub sudden: bool,
    /// 静かな曲か、はずむ曲か。分からなければ None
    pub calm: Option<bool>,
    /// 同じことが続いているあいだの、いまの反応。始まったところなら None
    pub now: Option<React>,
}

/// そのときの、ネムとまわり
#[derive(Debug, Clone)]
pub struct Place {
    pub now: NaiveDateTime,
    /// いまの足りなさ（`core.rs` の `NEED`）。どれだけ楽しいかに使う
    pub lacks: [f64; NEEDS],
    /// 前の結果を使い、いまの結果も覚えるか（設定）
    pub learn: bool,
    /// 眠さ（0〜1）
    pub sleepy: f64,
    pub feeling: Feeling,
    pub scene: Scene,
    /// 使う人の気持ちが重そうか
    pub heavy: bool,
    pub typing: bool,
    pub call: bool,
    /// ほかのこと（スマホ・散歩など）をしている・眠っている
    pub busy: bool,
    pub asleep: bool,
    /// 待機の動きを始めてよいか・歩いてよいか
    pub free: bool,
    pub walk: bool,
    /// つぶやいてよいか（意思のつぶやきと同じ間隔を守る）
    pub may_say: bool,
}

/// 選んだ反応
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    /// 覚えた結果の番号（見せられなかったら、これで知らせる）
    pub id: Option<u64>,
    pub react: React,
    pub why: Why,
    /// つぶやくなら、そのことば
    pub words: Option<&'static str>,
    /// まだ続いていたら、これだけたってから、また選ぶ（秒）
    pub again: f64,
}

/// 最近の反応 1 つ（設定に見せる。ファイルには残さない）
#[derive(Debug, Clone)]
struct Did {
    at: NaiveDateTime,
    /// 最後に、同じ反応を選び直した（続いている）とき
    until: NaiveDateTime,
    /// 覚えた結果の番号（`lessons.rs`）
    lesson: Option<u64>,
    what: What,
    react: React,
    why: Why,
}

/// 反応 1 つの、選ばれやすさ
struct Row {
    what: What,
    react: React,
    /// ふだんの選ばれやすさ
    usual: f64,
    /// 気になるほど・眠いほど・元気なほど、どれだけ選ばれやすくなるか
    like: f64,
    sleepy: f64,
    stir: f64,
    /// 何度も続くほど、どれだけ選ばれやすくなるか
    worn: f64,
}

const fn row(what: What, react: React, usual: f64, like: f64, sleepy: f64, stir: f64) -> Row {
    Row { what, react, usual, like, sleepy, stir, worn: 0.0 }
}

impl Row {
    const fn worn(self, worn: f64) -> Row {
        Row { worn, ..self }
    }
}

/// 反応の一覧。増やすときは、ここに 1 行足す
const ROWS: &[Row] = &[
    row(What::Music, React::Ignore, 0.8, -3.0, 1.0, -0.5),
    row(What::Music, React::Eyes, 0.5, -1.0, 0.0, 0.0),
    row(What::Music, React::Later, 0.4, -0.5, 0.0, 0.0),
    row(What::Music, React::Pass, 0.6, -2.5, 0.8, -0.5),
    row(What::Music, React::Listen, 0.4, 1.0, 0.0, -0.5),
    row(What::Music, React::Tilt, 0.12, 0.5, 0.0, 0.0),
    row(What::Music, React::Faint, 0.9, 1.5, 0.5, -0.5),
    row(What::Music, React::Groove, 1.7, 3.0, -2.5, 1.5),
    row(What::Music, React::Smile, 0.15, 2.5, -1.0, 0.5),
    row(What::Music, React::Say, 0.15, 2.5, -1.0, 0.0),
    row(What::Music, React::Annoyed, 0.05, -5.0, 1.5, 0.0),
    row(What::Music, React::Nap, 0.03, 0.0, 5.0, -1.0),
    row(What::Talk, React::Ignore, 2.4, -2.5, 1.0, 0.0),
    row(What::Talk, React::Eyes, 0.9, 0.0, 0.0, 0.0),
    row(What::Talk, React::Later, 0.7, 0.5, 0.0, 0.0),
    row(What::Talk, React::Glance, 0.9, 1.5, -1.0, 0.5),
    row(What::Talk, React::Listen, 0.35, 2.0, -1.0, 0.0),
    row(What::Talk, React::Tilt, 0.3, 1.5, -1.0, 0.0),
    row(What::Talk, React::Smile, 0.2, 2.5, -1.0, 0.5),
    row(What::Talk, React::Annoyed, 0.05, -5.0, 1.5, 0.0),
    row(What::Talk, React::Away, 0.06, -4.0, 0.0, 0.0),
    row(What::Other, React::Ignore, 2.4, -2.0, 1.0, -0.5),
    row(What::Other, React::Eyes, 0.9, 0.0, 0.0, 0.0),
    row(What::Other, React::Later, 0.4, 0.5, 0.0, 0.0),
    row(What::Other, React::Glance, 0.8, 1.5, -1.0, 0.5),
    row(What::Other, React::Tilt, 0.2, 1.5, -1.0, 0.0),
    row(What::Other, React::Startle, 0.0, 0.0, -1.0, 0.5),
    row(What::Other, React::Annoyed, 0.05, -5.0, 1.5, 0.0),
    // 聞こえた声（決定 100）：目を向ける・耳をすます・うなずく・何もしない、だけ。つぶやかない
    row(What::Voice, React::Ignore, 2.4, -2.5, 1.0, 0.0),
    row(What::Voice, React::Eyes, 0.9, 0.0, 0.0, 0.0),
    row(What::Voice, React::Listen, 0.35, 2.0, -1.0, 0.0),
    row(What::Voice, React::Nod, 0.4, 2.0, -1.0, 0.0),
    // 話しかける代わりの身ぶり（決定 101）。声は出さない
    row(What::Routine, React::Eyes, 0.8, 0.0, 0.0, 0.0),
    row(What::Routine, React::Glance, 1.6, 0.5, 0.0, 0.0),
    row(What::Routine, React::Smile, 0.3, 2.0, -1.0, 0.5),
    row(What::Routine, React::Tilt, 0.2, 1.0, -0.5, 0.0),
    row(What::Call, React::Near, 1.6, 0.0, 0.0, 0.0),
    row(What::Call, React::Ignore, 1.2, -1.0, 1.0, 0.0),
    row(What::Call, React::Eyes, 0.7, 0.0, 0.0, 0.0),
    row(What::Call, React::Glance, 0.4, 1.0, 0.0, 0.0),
    row(What::Call, React::Away, 0.15, -1.0, 0.0, 0.0),
    row(What::Pat, React::Usual, 2.4, 1.0, 0.0, 0.0).worn(-1.5),
    row(What::Pat, React::Mute, 0.8, -1.0, 1.0, -0.5),
    row(What::Pat, React::Annoyed, 0.05, -2.0, 0.5, 0.5).worn(6.0),
    row(What::Pat, React::Enough, 0.08, -2.0, 0.0, 0.0).worn(7.0),
    row(What::Pat, React::Away, 0.02, -2.0, -1.0, 0.0).worn(7.0),
    // 呼びかけなので、気にしない・黙っているは入れない。ちらっと見るのは、いつでも選べる
    row(What::Click, React::Usual, 2.4, 0.5, -0.5, 0.0).worn(-2.0),
    row(What::Click, React::Glance, 0.5, 0.0, 0.5, 0.0),
    row(What::Click, React::Smile, 0.4, 2.0, -1.0, 0.5).worn(-1.0),
    row(What::Click, React::Annoyed, 0.05, -2.0, 0.5, 0.0).worn(5.0),
    row(What::Click, React::Enough, 0.1, -1.0, 0.0, 0.0).worn(7.0),
    row(What::Spin, React::Ignore, 1.4, -1.0, 0.5, -0.5),
    row(What::Spin, React::Glance, 0.5, 0.0, 0.0, 0.0),
    row(What::Spin, React::Tilt, 0.5, 0.5, -0.5, 0.0),
    row(What::Spin, React::Smile, 0.4, 2.0, -1.0, 1.5).worn(-1.0),
    row(What::Spin, React::Annoyed, 0.1, -2.0, 0.5, 0.0).worn(6.0),
    row(What::Spin, React::Enough, 0.12, -1.0, 0.0, 0.0).worn(7.0),
    row(What::Spin, React::Away, 0.02, -2.0, -1.0, 0.0).worn(7.0),
    row(What::Carry, React::Ignore, 2.4, -1.0, 0.5, -0.5),
    row(What::Carry, React::Eyes, 0.8, 0.0, 0.0, 0.0),
    row(What::Carry, React::Glance, 0.7, 1.0, -0.5, 0.0),
    row(What::Carry, React::Tilt, 0.3, 1.0, -0.5, 0.0),
    row(What::Carry, React::Smile, 0.2, 2.0, -1.0, 1.0),
    row(What::Carry, React::Annoyed, 0.04, -2.0, 0.5, 0.0).worn(5.0),
    row(What::Carry, React::Enough, 0.06, -1.0, 0.0, 0.0).worn(6.0),
    row(What::Window, React::Ignore, 3.2, -1.5, 0.3, -0.3),
    row(What::Window, React::Usual, 2.0, 1.0, -0.2, 0.3),
    row(What::Window, React::Eyes, 0.5, 0.0, 0.0, 0.0),
    row(What::Window, React::Later, 0.3, 0.5, 0.0, 0.0),
    row(What::Window, React::Tilt, 0.15, 1.5, -1.0, 0.0),
    // 知らせの印そのものは、いつも出る。ここで選ぶのは、体の動きだけ。うまくいかなかった知らせのこともあるので、笑わない
    row(What::Task, React::Usual, 2.4, 0.5, -1.0, 0.5),
    row(What::Task, React::Glance, 0.6, 0.0, 1.0, 0.0),
    row(What::Back, React::Ignore, 1.1, -2.0, 1.0, 0.0),
    row(What::Back, React::Eyes, 0.6, 0.0, 0.0, 0.0),
    row(What::Back, React::Glance, 1.0, 1.0, 0.0, 0.0),
    row(What::Back, React::Smile, 0.5, 2.0, -1.0, 0.5),
    row(What::Back, React::Say, 0.9, 2.0, -1.0, 0.0),
    row(What::Typed, React::Ignore, 2.4, -1.0, 0.3, 0.0),
    row(What::Typed, React::Eyes, 0.8, 0.0, 0.0, 0.0),
    row(What::Typed, React::Glance, 0.6, 1.0, -0.5, 0.0),
    row(What::Typed, React::Near, 0.7, 0.0, 0.0, 0.0),
    row(What::Typed, React::Smile, 0.2, 2.0, -1.0, 0.5),
    row(What::Hour, React::Ignore, 1.8, -1.0, 0.5, 0.0),
    row(What::Hour, React::Tilt, 0.2, 1.0, 0.0, 0.0),
    row(What::Hour, React::Say, 0.8, 1.5, -0.5, 0.0),
];

/// つぶやき。使う人への頼み・評価は入れない。戻ってきたときも、離れていた長さ・さみしかったことは言わない
fn lines(what: What, hour: u32) -> &'static [&'static str] {
    match what {
        What::Back => &["おかえり", "……あ、おかえり", "ん、おかえり"],
        What::Hour => hour_lines(hour),
        _ => &["この曲、いいじゃん", "……これ、好きかも", "あ、これいい", "いい音してる"],
    }
}

/// 区切りの時刻のつぶやき。寝る・休むようには言わない。ここにない時刻は、何も言わない（`app/src/heed.ts` の `HOURS` と同じ時刻）
fn hour_lines(hour: u32) -> &'static [&'static str] {
    match hour {
        0 => &["あ、日付変わった", "……今日が、昨日になった"],
        12 => &["お昼だ", "……もう、お昼か"],
        15 => &["おやつの時間だ", "……3 時。甘いもの、いいなあ"],
        18 => &["もう夕方か", "……外、暗くなってきたかな"],
        _ => &[],
    }
}

/// もういい、と言うことば。責めない・頼まない
fn enough(what: What) -> &'static [&'static str] {
    match what {
        What::Pat => &["……もう、じゅうぶん", "……なんか、おなかいっぱい", "ん、もう満足"],
        What::Click => &["……はいはい、いるよ", "つついても、何も出ないよ", "うん、聞こえてる聞こえてる"],
        What::Spin => &["……目、回った", "もう、回るのはいいや", "世界が、ぐるぐるしてる……"],
        _ => &["……今日は、よく運ばれるなあ", "もう、ここでいいや", "……ただいま。さっきぶり"],
    }
}

/// 1 回あるごとに増える慣れと、半分に戻るまで（分）
const HABIT: f64 = 0.22;
const HABIT_HALF: f64 = 40.0;
const TOUCH_HALF: f64 = 15.0;
/// なでられ続けているあいだ、選び直すたびに増える慣れ
const HABIT_ON: f64 = 0.12;
/// 何度も続いている、とみる慣れ
const WORN: f64 = 0.35;
/// 急なことには、びくっとする・見る
const STARTLE: f64 = 1.4;
/// 続いているあいだに選び直すとき、いまの反応を続けやすくする倍率
const KEEP_ON: f64 = 3.0;
/// 撫でられたら、すぐ前の反応がうれしかったことになる長さ（分）
const PETTED_IN: i64 = 5;
/// 止められた反応を選ばない長さ（分）。止められる前のことは、これより前なら関係がないとみる（分）
const BARRED_FOR: i64 = 60;
const JUST_NOW: i64 = 3;
/// 眠くて気づきにくくなり始める眠さ
const DROWSY: f64 = 0.5;
/// 覚えておく最近の反応の数（回数の上限を数えるのにも使う）
const KEEP: usize = 120;

/// 気づき・慣れ・止められたことの状態。アプリを閉じたら忘れる
#[derive(Debug, Clone, Default)]
pub struct Heed {
    seed: u64,
    clock: Option<NaiveDateTime>,
    /// 慣れ（0〜1）
    used_to: BTreeMap<What, f64>,
    /// 止められた反応と、それを選んでよくなるとき
    barred: BTreeMap<React, NaiveDateTime>,
    did: VecDeque<Did>,
    line: usize,
    /// 結果（ファイルに残す）
    pub lessons: Lessons,
}

impl Heed {
    pub fn new(seed: u64) -> Self {
        Self { seed, ..Self::default() }
    }

    /// 前に覚えた結果を使う
    pub fn with(self, lessons: Lessons) -> Self {
        Self { lessons, ..self }
    }

    fn pass(&mut self, now: NaiveDateTime) {
        let minutes = self.clock.replace(now).map_or(0.0, |t| (now - t).num_seconds() as f64 / 60.0).max(0.0);
        for (what, used) in &mut self.used_to {
            *used *= 0.5f64.powf(minutes / what.habit_half());
        }
        // PC の時計が戻ったら、先の時刻を今にする（止めたままにならないように）
        for did in &mut self.did {
            did.at = now.min(did.at);
        }
        for until in self.barred.values_mut() {
            *until = (*until).min(now + Duration::minutes(BARRED_FOR));
        }
        self.barred.retain(|_, until| *until > now);
    }

    /// 使う人に「やめて」「待って」と言われた。すぐ前の反応を、しばらく選ばない。`quiet`（「静かに」）なら、体と声で目立つものを全部。
    /// `riding` は、いま曲に乗っているか
    pub fn stopped(&mut self, quiet: bool, riding: bool, now: NaiveDateTime) {
        self.pass(now);
        // 見せた反応のうち、最後のもの（流したことは、止められていない）
        let just = |t: NaiveDateTime| now - t <= Duration::minutes(JUST_NOW);
        let shown = self.did.iter().rev().find(|d| !d.react.passes()).filter(|d| just(d.at));
        let last = shown.map(|d| d.react);
        // 乗っているのは、会話で決めた踊り・鼻歌かもしれない。曲への反応としては、いまも乗っているときだけ
        let song = self.did.iter().rev().find(|d| d.what == What::Music).filter(|d| riding && d.react.rides() && just(d.until));
        for id in [shown, song].into_iter().flatten().filter_map(|d| d.lesson) {
            self.lessons.stopped(id);
        }
        for row in ROWS {
            let react = row.react;
            let same = last == Some(react) || (riding && react.rides());
            if (same && !react.passes()) || (quiet && !react.passes() && !matches!(react, React::Near | React::Glance)) {
                self.barred.insert(react, now + Duration::minutes(BARRED_FOR));
            }
        }
    }

    /// 外側の決まり。気分がどうでも、ここは越えない
    fn allowed(&self, what: What, react: React, place: &Place) -> bool {
        // 呼びかけには、いつでも、目は向ける
        if react.passes() || (what.calls() && react == React::Glance) {
            return true;
        }
        // いつもの返しは、前からしていること。打っている・通話しているあいだは、触られたことへの答え・目を向けるだけのものだけ
        if react == React::Usual {
            return !self.barred.contains_key(&react) && (what.touch() || !place.typing) && (what == What::Window || !place.call) && !(what == What::Task && place.heavy);
        }
        // 戻ってきたばかりなら、まだ作業していない
        let beside = place.scene == Scene::Beside && what != What::Back;
        if place.typing || self.barred.contains_key(&react) {
            return false;
        }
        // 見せられない反応は、選ばない（したことにならないように）
        if (react.moves() && !place.free) || (react == React::Away && !place.walk) {
            return false;
        }
        if react == React::Say && (place.call || !place.may_say) || react == React::Enough && place.call {
            return false;
        }
        // 触られて離れるのは、いやがることになる
        if place.heavy && (what.touch() && react == React::Away || matches!(react, React::Groove | React::Say | React::Smile | React::Startle | React::Annoyed | React::Enough)) {
            return false;
        }
        if beside && !(react.face_only() || matches!(react, React::Faint | React::Groove)) {
            return false;
        }
        // 通話中は、体も大きく動かさない
        if place.call && !(react.face_only() || react == React::Faint) {
            return false;
        }
        react.at_most().is_none_or(|(most, minutes)| self.did.iter().filter(|d| d.react == react && place.now - d.at < Duration::minutes(minutes)).count() < most)
    }

    /// 気づく見込み（0〜1）
    fn noticing(&self, seen: &Seen, place: &Place, used: f64) -> f64 {
        let drowsy = (place.sleepy - DROWSY).max(0.0) / (1.0 - DROWSY);
        let first = if used < 0.05 { 0.1 } else { 0.0 };
        let p = seen.what.usual().0 + first + if seen.sudden { 0.5 } else { 0.0 } - 0.35 * drowsy - if place.busy { 0.25 } else { 0.0 } - 0.25 * used;
        (p * if place.asleep { 0.25 } else { 1.0 }).clamp(0.03, 1.0)
    }

    /// どれだけ気になるか（0〜1）
    fn caring(seen: &Seen, place: &Place, used: f64) -> f64 {
        let Feeling { good, stir, .. } = place.feeling;
        // 元気なときははずむ曲、だるいときは静かな曲が合う
        let suits = seen.calm.map_or(0.0, |calm| if calm { -stir } else { stir });
        (seen.what.usual().1 + 0.3 * good + 0.25 * suits - 0.35 * used - 0.2 * (place.sleepy - DROWSY).max(0.0)).clamp(0.0, 1.0)
    }

    /// ネム自身が、どれだけ楽しいか。足りないものが満たされるほど楽しく、眠い・続きすぎなら減る。相手の反応は入れない
    fn joy(react: React, place: &Place, used: f64) -> Option<f64> {
        let lack = |need: Need| place.lacks[need as usize];
        let own = match react {
            _ if react.passes() => return None,
            React::Groove => 0.45 * lack(Need::Thrill) + 0.35 * lack(Need::Body),
            React::Faint => 0.2 * lack(Need::Thrill) + 0.2 * lack(Need::Body),
            React::Glance | React::Listen | React::Tilt | React::Nod => 0.45 * lack(Need::Curiosity),
            React::Say | React::Smile | React::Usual => 0.45 * lack(Need::Company),
            React::Near => 0.3 * lack(Need::Quiet),
            React::Nap => 0.5 * lack(Need::Sleep),
            React::Startle | React::Annoyed | React::Away | React::Enough => -0.25,
            React::Ignore | React::Eyes | React::Later | React::Pass | React::Mute => return None,
        };
        let tired = if react == React::Nap { 0.0 } else { 0.3 * (place.sleepy - DROWSY).max(0.0) };
        Some(own - tired - 0.25 * used)
    }

    /// 気づいて、選ぶ
    pub fn choose(&mut self, seen: &Seen, place: &Place) -> Answer {
        self.pass(place.now);
        let used = self.used_to.get(&seen.what).copied().unwrap_or(0.0);
        let gain = if seen.now.is_none() { HABIT } else if seen.what.touch() { HABIT_ON } else { 0.0 };
        if gain > 0.0 {
            let more = self.used_to.entry(seen.what).or_default();
            *more += gain * (1.0 - *more);
        }
        let (react, why) = self.pick(seen, place, used);
        let lines = match react {
            React::Say => lines(seen.what, place.now.hour()),
            React::Enough => enough(seen.what),
            _ => &[],
        };
        // 前と同じことばを続けない
        let words = (!lines.is_empty()).then(|| {
            self.line = (self.line + 1 + (next(&mut self.seed) * (lines.len() - 1) as f64) as usize) % lines.len();
            lines[self.line]
        });
        let mut id = None;
        // 聞こえた声は何度も届くので、流した分は覚えない・並べない（前の記録と、回数の上限の元を押し出さないように）
        if seen.what == What::Voice && react.passes() {
            return Answer { id, react, why, words, again: 70.0 };
        }
        if let Some(did) = self.did.back_mut().filter(|d| d.what == seen.what && seen.now == Some(react)) {
            did.until = place.now;
        }
        // 同じ反応が続いているだけなら、1 件のまま
        if seen.now != Some(react) || self.did.back().is_none_or(|d| d.what != seen.what) {
            if place.learn {
                id = Some(self.lessons.add(place.now, (seen.what, react, why), place.scene, place.feeling.tone(), Self::joy(react, place, used)));
            }
            self.did.push_back(Did { at: place.now, until: place.now, lesson: id, what: seen.what, react, why });
            while self.did.len() > KEEP {
                self.did.pop_front();
            }
        }
        let again = match react {
            React::Listen => 9.0,
            React::Groove | React::Say => 150.0,
            React::Faint | React::Smile => 100.0,
            _ if seen.what == What::Pat => 8.0,
            _ => 70.0,
        };
        Answer { id, react, why, words, again: again * (0.7 + 0.6 * next(&mut self.seed)) }
    }

    fn pick(&mut self, seen: &Seen, place: &Place, used: f64) -> (React, Why) {
        // 乗っている途中で気づかなくなることはない
        let riding = seen.now.is_some_and(React::rides);
        if !riding && !seen.what.touch() && !seen.what.calls() && next(&mut self.seed) >= self.noticing(seen, place, used) {
            let why = if place.asleep || place.sleepy > 0.75 { Why::Sleepy } else if place.busy { Why::Absorbed } else { Why::Missed };
            return (React::Ignore, why);
        }
        let pull = if place.learn { self.lessons.pull(seen.what, place.scene, place.now) } else { 0.0 };
        let care = (Self::caring(seen, place, used) + pull).clamp(0.0, 1.0);
        let tone = place.feeling.tone();
        let weights: Vec<(React, f64)> = ROWS
            .iter()
            .filter(|r| r.what == seen.what && self.allowed(r.what, r.react, place) && (r.react != React::Say || !lines(r.what, place.now.hour()).is_empty()))
            .map(|r| {
                let mut w = r.usual * (r.like * (care - 0.5) + r.sleepy * (place.sleepy - 0.4) + r.stir * place.feeling.stir + r.worn * (used - WORN)).exp();
                match r.react {
                    React::Startle if seen.sudden => w = STARTLE,
                    React::Glance if seen.sudden => w *= 2.0,
                    React::Ignore if seen.sudden => w *= 0.4,
                    // 気が立っているとき・沈んでいるときは、うるさく感じやすい
                    React::Annoyed if matches!(tone, Tone::Prickly | Tone::Low) => w *= 3.0,
                    // うとうとするのは、本当に眠いときの、静かな曲だけ
                    React::Nap if place.sleepy < 0.6 || seen.calm != Some(true) => w = 0.0,
                    _ => {}
                }
                if place.learn && !r.react.passes() {
                    w *= self.lessons.wary(r.what, r.react, place.scene, place.now);
                }
                // 続いているあいだは、いまの反応を続けやすい
                if seen.now == Some(r.react) || (riding && r.react == React::Groove) || (seen.now.is_some_and(React::passes) && r.react == React::Ignore) {
                    w *= KEEP_ON;
                }
                // 耳をすましたら、次は決める
                if seen.now == Some(React::Listen) && r.react == React::Listen {
                    w = 0.0;
                }
                (r.react, w)
            })
            .collect();
        let mut at = next(&mut self.seed) * weights.iter().map(|w| w.1).sum::<f64>();
        let react = weights.iter().find(|(_, w)| { at -= w; at < 0.0 }).map_or(React::Ignore, |w| w.0);
        (react, self.why(react, seen, place, used, care))
    }

    fn why(&self, react: React, seen: &Seen, place: &Place, used: f64, care: f64) -> Why {
        if !react.passes() {
            return match react {
                React::Enough => Why::Enough,
                React::Annoyed | React::Away if seen.what.touch() && used >= WORN => Why::Enough,
                _ if seen.what == What::Task => Why::News,
                _ if seen.what == What::Back => Why::Back,
                React::Usual if seen.what.touch() => Why::Called,
                React::Glance if seen.what == What::Click => Why::Called,
                React::Say if seen.what == What::Hour => Why::Curious,
                React::Startle => Why::Surprised,
                React::Near => Why::Quiet,
                React::Nap => Why::Sleepy,
                React::Annoyed | React::Away => Why::Moody,
                React::Faint if place.scene == Scene::Beside || place.call => Why::Quiet,
                React::Faint | React::Groove | React::Smile | React::Say => Why::Liked,
                _ if seen.sudden => Why::Surprised,
                _ => Why::Curious,
            };
        }
        if place.typing || place.call {
            Why::Quiet
        } else if ROWS.iter().any(|r| r.what == seen.what && r.react != React::Near && self.barred.contains_key(&r.react)) {
            Why::Told
        } else if place.sleepy >= 0.7 {
            Why::Sleepy
        } else if used >= WORN {
            Why::Tired
        } else if care < seen.what.usual().1 - 0.05 {
            Why::Moody
        } else {
            Why::NotMine
        }
    }

    /// 最近の反応（新しい順。いつ, 何に, どうした, なぜ）
    pub fn recent(&self) -> Vec<(NaiveDateTime, &'static str, &'static str, &'static str)> {
        self.did.iter().rev().map(|d| (d.at, d.what.name(), d.react.name(), d.why.name())).collect()
    }

    /// 選んだ `id` は、体で見せられなかった
    pub fn missed(&mut self, id: u64) {
        self.lessons.missed(id);
        self.did.retain(|d| d.lesson != Some(id));
    }

    /// 撫でてもらった・クリックされた。すぐ前に見せた反応 1 つだけに付ける。触られたことへの返しは、数えない（撫でるほど撫でてほしがるようにしないため）
    pub fn petted(&mut self, now: NaiveDateTime) {
        let shown = self.did.iter().rev().find(|d| !d.react.passes() && !d.what.touch()).filter(|d| (now - d.at).abs() <= Duration::minutes(PETTED_IN));
        if let Some(id) = shown.and_then(|d| d.lesson) {
            self.lessons.petted(id);
        }
    }

    /// 最近の反応と、覚えた結果を忘れる（設定の「チャットの記録を消す」）。止められたことは、残しておく
    pub fn clear(&mut self) {
        self.did.clear();
        self.lessons.clear();
    }
}

#[cfg(test)]
#[path = "heed_tests.rs"]
mod tests;
