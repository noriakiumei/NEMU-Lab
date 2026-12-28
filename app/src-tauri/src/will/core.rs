//! 意思の核：欲求（足りなさ）から、「〇〇しようかな」「〇〇したい」「〇〇やろう」を 1 つ出す。
//!
//! 画面・時計・ファイルには触らない。まわりの様子（`Around`）を受け取って状態（`Mind`）を進めるだけなので、
//! 同じ種（乱数）と同じ様子なら、いつも同じ結果になる。元にした研究と、使わなかった説は決定 073。
//!
//! 1. 足りなさ：箱庭の欲求（眠気・空腹など）と、デスクトップにいるあいだに増える欲求（体・つながりなど）。すると軽くなり、また戻る
//! 2. したさ：それをしたら、全体の足りなさがどれだけ減るか。大きい足りなさほど、ほかを抑えて効く（`strain`）
//! 3. 高まり：したさに押されて、候補が並んで少しずつ高まる。もれるので、弱いしたさでは、いつまでも届かない
//! 4. 意思：しきい値に届いた 1 つだけが、意思になる。理由を一緒に残す
//!
//! 体で見せるのは、ここまで来たものだけ。そのあいだにも、いちばんしたいことを 1 分ごとに 1 つ思う（`ponder`）。
//! 思っただけのことは、足りなさも高まりも変えない。どちらも記録に残る（`log.rs`）。
//!
//! 記憶（`past.rs`）と人柄（`ways.rs`）は、2 のしたさを何割か増やすか減らす。足りなさがなければ、思い出しても、つぶやくだけで動かない。
//! 気分（`mood.rs`）は、あったことで揺れ、したさ・めんどうさ・言い方・口数に効く。

use std::collections::{BTreeMap, VecDeque};

use chrono::{Duration, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::grow::Grow;
use super::hidden::{self, Habits};
use super::kinds::{Act, Kind, Pose, KINDS, REMEMBER};
use super::mood::{Feeling, Happening, Mood, Tone};
use super::past::{hunch, Moment, Past};
use super::ways::{self, When};
use crate::life::calendar::Weather;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Need {
    Sleep,
    Hunger,
    Thrill,
    Gacha,
    Approval,
    Make,
    Body,
    Company,
    Curiosity,
    Quiet,
}

struct NeedInfo {
    need: Need,
    id: &'static str,
    name: &'static str,
    /// 意思の理由として言う言葉
    why: &'static str,
    /// 満たしたあと、足りなさが戻るまでの目安（分）
    back: f64,
}

pub const NEEDS: usize = 10;
const NEED: [NeedInfo; NEEDS] = [
    NeedInfo { need: Need::Sleep, id: "sleep", name: "眠い", why: "眠かったから", back: 60.0 },
    NeedInfo { need: Need::Hunger, id: "hunger", name: "おなかがすいた", why: "おなかがすいたから", back: 90.0 },
    NeedInfo { need: Need::Thrill, id: "thrill", name: "刺激がほしい", why: "刺激がほしかったから", back: 45.0 },
    NeedInfo { need: Need::Gacha, id: "gacha", name: "ガチャを回したい", why: "ガチャのことを考えていたから", back: 90.0 },
    NeedInfo { need: Need::Approval, id: "approval", name: "認められたい", why: "だれかに認められたかったから", back: 90.0 },
    NeedInfo { need: Need::Make, id: "make", name: "なにか作りたい", why: "なにか作りたかったから", back: 90.0 },
    NeedInfo { need: Need::Body, id: "body", name: "体を動かしたい", why: "体が固まってきたから", back: 25.0 },
    NeedInfo { need: Need::Company, id: "company", name: "だれかといたい", why: "だれかと話したかったから", back: 120.0 },
    NeedInfo { need: Need::Curiosity, id: "curiosity", name: "なにか見たい", why: "まわりが気になったから", back: 30.0 },
    NeedInfo { need: Need::Quiet, id: "quiet", name: "静かにしたい", why: "少し静かにしたかったから", back: 20.0 },
];

/// 1 秒に候補が高まる勢い。したさ `THRESHOLD / (PUSH * LEAK)` より弱いと、しきい値に届かない
const PUSH: f64 = 0.4;
/// 高まりがもれて 1/e になるまで（秒）
const LEAK: f64 = 90.0;
const THRESHOLD: f64 = 1.0;
/// 高まりのゆらぎ。小さくして、理由のない意思を出さない
const NOISE: f64 = 0.012;
/// 考えないでいた時間のうち、高まりに入れる上限（秒）。体がふさがっていたあいだに、たまりすぎないように
const STEP_MAX: f64 = 30.0;
/// 言い方：もとの欲求の足りなさがこれ以上なら「〇〇やろう」・「〇〇したい」。下なら「〇〇しようかな」
const STRONG: f64 = 0.68;
const USUAL: f64 = 0.5;
/// 浮かんだ記憶をつぶやきたくなる分
const COMES_UP: f64 = 0.05;
/// 記憶を理由にした意思の、理由のおわり
const REMINDED: &str = "を思い出したから";
/// 記憶が傾ける分の上限
const TILT_MAX: f64 = 0.35;
/// これだけ傾いていたら、記憶を意思の理由にする
const BECAUSE: f64 = 0.1;
/// 記憶のきっかけになるのは、これより新しい意思（分）
const JUST_DID: i64 = 15;
/// 途中で止まったことの続きをしたくなる分と、それが続く時間
const RESUME: f64 = 0.12;
const RESUME_FOR: i64 = 120;
/// 「やめて」のあと、これだけ（秒）のあいだに止まったことは、使う人に止められたとみる
const HUSHED_FOR: i64 = 10;
/// チャットに「やめて」と打つと、打ち始めたところで先に止まる。送られるまで、これだけ（秒）待つ
const CUT_WAIT: i64 = 30;
/// 止まってすぐは、続きをしようとしない（分）
const RESUME_AFTER: i64 = 3;
/// したことに飽きて、またしたくなるまでの目安（分）
const BORED_FOR: f64 = 45.0;
/// 踊りの飽きがこれ以上なら、踊ったばかり（踊り終えてから 30 分ほど）
const JUST_DANCED: f64 = 0.5;
/// 動きのないことは、つぶやいただけなので、少ししか軽くならない
const ONLY_SAID: f64 = 0.35;
/// 声をかけるのは 1 日にこれだけ。返事がなければ、間を倍にし、2 回続いたらその日はやめる
const CALLS_A_DAY: u32 = 3;
const CALL_GAP: i64 = 60;
const CALL_GIVE_UP: u32 = 2;
/// 終わりの知らせを待つ長さ（分）
const LOST_AFTER: i64 = 5;
/// 声をかけたあと、これだけたっても手が空かなければ、返事がなかったことにする（分）
const ANSWER_IN: i64 = 10;
/// 返事がなかったこと・久しぶりに会ったこと・勝ち負けが、人柄の決まりに効いている長さ（分）
const UNANSWERED_FOR: i64 = 60;
const BACK_FOR: i64 = 30;
const NEWS_FOR: i64 = 180;
/// これだけ間があけば「久しぶり」（時間）
const LONG_TIME: i64 = 40;
/// かまわれた分がこれ以上なら、かまわれすぎ
const CROWDED: f64 = 0.8;
/// だれかといたい気持ちがこれ以上なら、となりにいる人のそばにいたくなる
const NEAR: f64 = 0.4;
/// したことの楽しさ：足りなさの何割か。言った理由を自分でも信じて、増える分
const JOY: f64 = 0.6;
const BELIEVED: f64 = 0.05;
/// チャットだけで、かまわれた分がたまる上限
const TALKED: f64 = 0.6;
/// 気分のときの言い方を使う割合
const IN_TONE: f64 = 0.7;
/// 残しておく意思の数
const KEEP: usize = 40;
/// 思うことと思うことのあいだ（秒）と、同じことをまた思うまでの目安（分）
const PONDER_GAP: i64 = 60;
const PONDERED_FOR: f64 = 15.0;

/// 使う人が何をしているか（`actor/scene.ts` の `Scene`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scene {
    Together,
    Beside,
    Alone,
}

/// 意思が出る多さ（設定）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Pace {
    Low,
    Mid,
    High,
}

impl Pace {
    /// 意思と意思のあいだ（秒）・つぶやきのあいだ（分。使う人がとなりで作業しているとき・そうでないとき）
    fn gaps(self) -> (i64, i64, i64) {
        match self {
            Pace::Low => (240, 25, 12),
            Pace::Mid => (120, 15, 6),
            Pace::High => (60, 8, 3),
        }
    }
}

/// 踊りたさ（`dance_urge`）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Urge {
    Low,
    Mid,
    High,
}

impl Urge {
    pub fn name(self) -> &'static str {
        match self {
            Self::Low => "低い",
            Self::Mid => "ふつう",
            Self::High => "高い",
        }
    }
}

/// 考えるときの、まわりの様子
#[derive(Debug, Clone)]
pub struct Around {
    pub now: NaiveDateTime,
    /// 箱庭の欲求（0〜1）。`NEED` の、はじめの 6 つと同じ順
    pub life: [f64; 6],
    /// 使う人の気持ちが重そうか
    pub heavy: bool,
    pub scene: Scene,
    pub weather: Weather,
    /// 使う人との会話から出た気分（`persona`）
    pub talk: Feeling,
    pub sitting: bool,
    /// いまのところに座れるか（足場のない宙では座らない）
    pub can_sit: bool,
    /// 自分から立ってよいか（使う人が座らせたところからは、立たない）
    pub stand_up: bool,
    /// 体が空いているか。空いていないとき（家にいる・話している・作業中など）は、思うだけ
    pub body: bool,
    /// 自分から歩いてよいか・踊りがあるか
    pub walk: bool,
    pub dance: bool,
    /// 口ずさんでよいか（設定・声・夜・曲・通話）
    pub hum: bool,
    pub pace: Pace,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Strength {
    /// 〇〇しようかな
    Maybe,
    /// 〇〇したい
    Want,
    /// 〇〇やろう
    Go,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Outcome {
    /// している途中
    Doing,
    Done,
    /// 途中で止まった
    Stopped,
    /// 始められなかった（眺めるものがないなど）
    Never,
    /// 思い直して、やめた
    Dropped,
    /// したいけれど、まだできない
    NotYet,
    /// 思っただけ（`ponder`）
    Thought,
}

/// 体での終わり方（`app/src/will.ts` の `WillEnd`）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum End {
    Done,
    Stopped,
    Never,
}

/// 出た意思 1 つ
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Will {
    pub id: u64,
    pub at: NaiveDateTime,
    pub kind: String,
    pub words: String,
    pub strength: Strength,
    pub why: String,
    pub outcome: Outcome,
    /// 前に途中で止まったことの続きか
    pub again: bool,
    /// 吹き出しに出すか（出さなければ、思っただけ）
    pub say: bool,
    /// もとになった欲求（名前）と、その足りなさ
    #[serde(default)]
    pub need: (String, f64),
    /// 本当の原因。言った理由とちがうときだけ。ネムは気づいていないので、言葉にも、チャットの頭脳にも出さない
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub cause: String,
    /// そのときの気分
    #[serde(default)]
    pub mood: String,
    /// そのとき、使う人が何をしていたか
    #[serde(default)]
    pub scene: Option<Scene>,
}

impl Will {
    /// 体での見せ方。思い直したものは、動かない
    pub fn act(&self) -> Act {
        match super::kinds::find(&self.kind) {
            Some(k) if self.outcome != Outcome::Dropped => k.act,
            _ => Act::NotYet,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Unfinished {
    kind: String,
    at: NaiveDateTime,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Calls {
    day: Option<chrono::NaiveDate>,
    count: u32,
    ignored: u32,
    last: Option<NaiveDateTime>,
    /// 最後の声かけに返事がなかったことを、もう受け止めたか
    noted: bool,
}

/// ネムの意思の状態（この PC のファイルに残す）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Mind {
    seed: u64,
    last_id: u64,
    /// 記録（`log.rs`）に書いた、最後の意思
    logged: u64,
    /// 体で見せることを、最後に考えたとき（高まりを進める時計。思うだけのときは進めない）
    considered: Option<NaiveDateTime>,
    clock: Option<NaiveDateTime>,
    /// したことで軽くなっている分（欲求の id → 0〜1。時間がたつと 0 に戻る）
    eased: BTreeMap<String, f64>,
    /// かまわれた分（多すぎると、静かにしたくなる）
    touched: f64,
    /// 候補の高まり（意思の種類 → 0〜。しきい値で意思になる）
    rising: BTreeMap<String, f64>,
    /// 飽き（意思の種類 → 0〜1）
    bored: BTreeMap<String, f64>,
    unfinished: Option<Unfinished>,
    /// 使う人に「やめて」と言われたとき
    #[serde(skip)]
    hushed: Option<NaiveDateTime>,
    /// 途中で止まったばかりの意思。使う人に止められたのかが分かるまで、楽しさ・気分に入れない
    #[serde(skip)]
    cut: Option<(&'static str, NaiveDateTime)>,
    calls: Calls,
    said: Option<NaiveDateTime>,
    /// したいのに、まだできないこと（意思の種類 → 思った回数）
    not_yet: BTreeMap<String, u32>,
    /// 最近の意思（古い順）
    pub recent: VecDeque<Will>,
    /// 最近、思っただけのこと（古い順）と、思ったばかりのこと（意思の種類 → 0〜1）
    pub thoughts: VecDeque<Will>,
    pondered: BTreeMap<String, f64>,
    /// 記憶
    pub past: Past,
    /// 気分
    mood: Mood,
    /// 最後にかまわれたとき・久しぶりに会ったとき
    seen: Option<NaiveDateTime>,
    back: Option<NaiveDateTime>,
    /// くり返しでついた習慣
    pub habits: Habits,
    /// 好みと、このごろの自分
    pub grow: Grow,
    /// 最近の勝ち負け（いつ, 勝ったか）
    news: Option<(NaiveDateTime, bool)>,
}

/// 考えるときの、気分と場面
struct Inner {
    feeling: Feeling,
    whens: Vec<When>,
    /// すぐ前にしたこと
    before: Option<String>,
}

pub(super) fn next(seed: &mut u64) -> f64 {
    *seed = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *seed;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
}

/// 全体の足りなさ。4 乗して足し、平方根をとる（Keramati & Gutkin 2014 の n=4・m=2）。大きい足りなさが、ほかを抑える
fn strain(lack: &[f64; NEEDS]) -> f64 {
    lack.iter().map(|x| x.powi(4)).sum::<f64>().sqrt()
}

fn fade(map: &mut BTreeMap<String, f64>, back: impl Fn(&str) -> f64, minutes: f64) {
    map.retain(|id, x| {
        *x *= (-minutes / back(id)).exp();
        *x > 0.005
    });
}

impl Mind {
    pub fn new(seed: u64) -> Self {
        Self { seed, ..Self::default() }
    }

    /// 時間を進める
    fn pass(&mut self, now: NaiveDateTime) {
        let seconds = self.clock.map_or(0.0, |c| (now - c).num_milliseconds() as f64 / 1000.0).max(0.0);
        self.clock = Some(now);
        if self.cut.is_some_and(|(_, at)| !(0..CUT_WAIT).contains(&(now - at).num_seconds())) {
            self.feel_cut();
        }
        // 時計が戻った（PC の時刻を直した）ときは、先の時刻を今にする。そうしないと、戻った分だけ何も思わなくなる
        for at in self.recent.iter_mut().chain(&mut self.thoughts).map(|w| &mut w.at).chain(&mut self.said).chain(&mut self.calls.last).chain(self.unfinished.as_mut().map(|u| &mut u.at)).chain(&mut self.seen).chain(&mut self.back).chain(self.news.as_mut().map(|n| &mut n.0)) {
            *at = now.min(*at);
        }
        self.past.clamp(now);
        self.mood.clamp(now);
        let minutes = seconds / 60.0;
        self.mood.pass(minutes);
        self.habits.fade(minutes);
        self.grow.sleep_on(&self.habits, now);
        fade(&mut self.eased, |id| NEED.iter().find(|n| n.id == id).map_or(30.0, |n| n.back), minutes);
        fade(&mut self.bored, |_| BORED_FOR, minutes);
        fade(&mut self.pondered, |_| PONDERED_FOR, minutes);
        self.touched *= (-minutes / 8.0).exp();
        if self.calls.day != Some(now.date()) {
            self.calls = Calls { day: Some(now.date()), last: self.calls.last, ..Calls::default() };
        }
        if self.calls.ignored > 0 && !self.calls.noted && self.calls.last.is_some_and(|t| now - t >= Duration::minutes(ANSWER_IN)) {
            self.calls.noted = true;
            // 少しだけ。使う人のせいに聞こえないように、気分の理由には出さない
            self.mood.feel(Happening { id: "unanswered", good: -0.1, stir: -0.05, why: String::new(), dated: false, at: now }, now);
        }
        // 終わりの知らせが来ないまま（アプリを閉じたなど）の意思は、止まったことにする
        for will in &mut self.recent {
            if will.outcome == Outcome::Doing && now - will.at > Duration::minutes(LOST_AFTER) {
                will.outcome = Outcome::Stopped;
            }
        }
        if self.unfinished.as_ref().is_some_and(|u| now - u.at > Duration::minutes(RESUME_FOR)) {
            self.unfinished = None;
        }
    }

    /// いまの足りなさ（0〜1）。`NEED` と同じ順
    pub fn lacks(&self, life: &[f64; 6]) -> [f64; NEEDS] {
        let mut lacks = [0.0; NEEDS];
        for (i, (lack, info)) in lacks.iter_mut().zip(&NEED).enumerate() {
            let base = match info.need {
                Need::Body => 0.7,
                Need::Company => 0.6,
                Need::Curiosity => 0.65,
                // 気分が沈むと、静かにしたくなる
                Need::Quiet => (self.touched - CROWDED).max(0.0) + (1.5 * self.mood.low()).min(0.7),
                _ => life[i],
            };
            *lack = (base - self.eased.get(info.id).copied().unwrap_or(0.0)).clamp(0.0, 1.0);
        }
        lacks
    }

    /// `now` まで進めた状態（見せるため。もとは変えない）
    pub fn at(&self, now: NaiveDateTime) -> Self {
        let mut then = self.clone();
        then.pass(now);
        then
    }

    /// いまの気分
    pub fn feeling(&self, lacks: &[f64; NEEDS], talk: Feeling, now: NaiveDateTime) -> Feeling {
        self.mood.now(now, lacks[Need::Sleep as usize], lacks[Need::Hunger as usize], talk)
    }

    /// 気分 `tone` のもとになったこと
    pub fn mood_why(&self, tone: Tone, now: NaiveDateTime) -> Option<String> {
        self.mood.why(tone, now)
    }

    /// いまの場面（人柄の決まりと見くらべる）。使う人が何をしているか分からなければ、`scene` は None
    pub fn whens(&self, tone: Tone, scene: Option<Scene>, now: NaiveDateTime) -> Vec<When> {
        let hour = now.hour();
        let lately = |at: Option<NaiveDateTime>, minutes: i64| at.is_some_and(|t| now - t <= Duration::minutes(minutes));
        let news = self.news.filter(|n| lately(Some(n.0), NEWS_FOR)).map(|n| n.1);
        [
            (When::Late, !(4..22).contains(&hour)),
            (When::Morning, (5..12).contains(&hour)),
            (When::Beside, scene == Some(Scene::Beside)),
            (When::Cared, (0.15..CROWDED).contains(&self.touched)),
            (When::Crowded, self.touched >= CROWDED),
            (When::Unanswered, self.calls.noted && self.calls.ignored > 0 && lately(self.calls.last, UNANSWERED_FOR)),
            (When::Back, lately(self.back, BACK_FOR)),
            (When::Won, news == Some(true)),
            (When::Lost, news == Some(false)),
            (When::Sore, news == Some(false)),
            (When::Mood(tone), tone != Tone::Usual),
        ]
        .into_iter()
        .filter_map(|(when, yes)| yes.then_some(when))
        .collect()
    }

    fn inner(&self, lacks: &[f64; NEEDS], around: &Around) -> Inner {
        let feeling = self.feeling(lacks, around.talk, around.now);
        let mut whens = self.whens(feeling.tone(), Some(around.scene), around.now);
        if around.scene == Scene::Beside && !around.heavy && lacks[Need::Company as usize] >= NEAR {
            whens.push(When::Near);
        }
        Inner { feeling, whens, before: self.before(around.now) }
    }

    /// 箱庭の日記の新しい行を覚える。いいこと・いやなことなら、気分も動く
    pub fn learn(&mut self, diary: &[(NaiveDateTime, String)], now: NaiveDateTime) {
        self.pass(now);
        for new in self.past.learn(diary, now) {
            let good = if new.bad { -0.4 } else { 0.4 };
            // だめだったガチャは、がっくりする。だめだったレスバは、気が立つ
            let stir = match (new.bad, new.topic) {
                (true, "gacha" | "delivery") => -0.1,
                (true, "argue") => 0.3,
                _ => 0.2,
            };
            let how = if new.bad { "だめだった" } else { "よかった" };
            let why = format!("{}が{how}から", new.name);
            self.grow.felt(new.kind, 1.5 * good, false, now);
            self.mood.feel(Happening { id: new.topic, good, stir, why, dated: true, at: new.at }, now);
            if new.contest && self.news.is_none_or(|n| n.0 <= new.at) {
                self.news = Some((new.at.min(now), !new.bad));
            }
        }
    }

    /// 記憶のきっかけと見くらべる、いまの様子
    fn moment(&self, around: &Around, lacks: &[f64; NEEDS]) -> Moment {
        let last = self.recent.iter().rev().find(|w| w.kind != REMEMBER && w.outcome != Outcome::Dropped).filter(|w| around.now - w.at <= Duration::minutes(JUST_DID));
        let strong = |need: Need| lacks[need as usize] >= 0.6;
        Moment {
            now: around.now,
            did: last.map(|w| w.kind.clone()),
            cut_short: last.is_some_and(|w| w.outcome == Outcome::Stopped),
            cared: self.touched >= 0.3,
            unanswered: self.calls.ignored > 0,
            scene: around.scene,
            weather: around.weather,
            sleepy: strong(Need::Sleep),
            hungry: strong(Need::Hunger),
            wants_gacha: strong(Need::Gacha),
        }
    }

    /// `kind` をしてよい場面か。欲求がどれだけ強くても、ここは越えない（決定 073 の「外側の決まり」）
    fn allowed(&self, kind: &Kind, around: &Around) -> bool {
        let pose = match kind.pose {
            Pose::Any => true,
            Pose::Standing => !around.sitting,
            Pose::Sitting => around.sitting,
        };
        let act = !around.body || match kind.act {
            Act::Walk => around.walk,
            Act::Dance => around.dance,
            Act::Hum => around.hum,
            Act::Stand => around.stand_up,
            Act::Call => self.may_call(around),
            Act::Sit | Act::Idle("doze" | "kneeHug") => around.sitting || around.can_sit,
            _ => true,
        };
        if kind.id == REMEMBER && (around.heavy || !self.past.has_line(around.now)) {
            return false;
        }
        pose && act && !(around.heavy && (kind.lively || kind.big))
    }

    fn may_call(&self, around: &Around) -> bool {
        let gap = CALL_GAP << self.calls.ignored.min(4);
        !around.heavy
            && around.scene == Scene::Beside
            && self.calls.count < CALLS_A_DAY
            && self.calls.ignored < CALL_GIVE_UP
            && self.may_say(around)
            && self.calls.last.is_none_or(|t| around.now - t >= Duration::minutes(gap))
    }

    /// 意思のほかで、つぶやいた（`heed.rs`）。つぶやきの間隔を一緒に数える
    pub fn spoke(&mut self, now: NaiveDateTime) {
        self.said = Some(now);
    }

    pub fn may_say(&self, around: &Around) -> bool {
        // 沈んでいるときは、口数が減る
        let low = self.feeling(&self.lacks(&around.life), around.talk, around.now).tone() == Tone::Low;
        let (_, beside, alone) = around.pace.gaps();
        let gap = if around.scene == Scene::Beside { beside } else { alone };
        let gap = if low { gap * 3 / 2 } else { gap };
        self.said.is_none_or(|t| around.now - t >= Duration::minutes(gap))
    }

    /// いま `kind` をどれだけしたいか
    fn wanting(&self, kind: &Kind, lacks: &[f64; NEEDS], around: &Around, moment: &Moment, inner: &Inner) -> f64 {
        if !self.allowed(kind, around) {
            return 0.0;
        }
        let mut after = *lacks;
        for (need, amount) in kind.eases {
            let x = &mut after[*need as usize];
            *x = (*x - amount).max(0.0);
        }
        let mut relief = strain(lacks) - strain(&after);
        let hour = around.now.hour();
        if kind.big && around.scene == Scene::Beside {
            relief *= 0.35;
        }
        if kind.big && (1..8).contains(&hour) {
            relief *= 0.6;
        }
        // まだできないことは、したさが同じなら、できることに譲る
        if kind.act == Act::NotYet {
            relief *= 0.7;
        }
        relief *= self.leaning(kind, moment, inner, true);
        if kind.id == REMEMBER {
            relief += COMES_UP;
        }
        relief *= 1.0 - 0.85 * self.bored.get(kind.id).copied().unwrap_or(0.0);
        if self.resumes(kind, around.now) {
            relief += RESUME;
        }
        // めんどうさ：眠いほど重く、元気なほど軽く感じる
        (relief - 0.08 * kind.effort * (1.0 + lacks[Need::Sleep as usize]) * (1.0 - 0.4 * inner.feeling.stir)).max(0.0)
    }

    /// 記憶・人柄・習慣が、したさを何倍にするか。`hidden` でなければ、ネムが自分で気づいている分だけ
    fn leaning(&self, kind: &Kind, moment: &Moment, inner: &Inner, hidden: bool) -> f64 {
        let past = self.past.tilt(kind.id, moment.now);
        // 自分で気づいた好みと習慣は、見えているものに入る
        let taste = if hidden || self.grow.knows_taste(kind.id) { self.grow.pull(kind.id) } else { 0.0 };
        let (cue, habit) = self.habits.strongest(kind.id, inner.before.as_deref(), moment.now);
        let habit = if hidden || self.grow.knows_habit(&cue, kind.id) { habit } else { 0.0 };
        let own = (1.0 + taste) * (1.0 + habit);
        if !hidden {
            return own * (1.0 + past.clamp(-TILT_MAX, TILT_MAX)) * (1.0 + ways::aware(kind.id, &inner.whens));
        }
        own * (1.0 + (past + hunch(kind.id, moment)).clamp(-TILT_MAX, TILT_MAX)) * (1.0 + ways::tilt(kind.id, &inner.whens))
    }

    /// 少し前に、し終えたこと
    fn before(&self, now: NaiveDateTime) -> Option<String> {
        self.recent.iter().rev().find(|w| w.outcome == Outcome::Done && w.kind != REMEMBER).filter(|w| now - w.at <= Duration::minutes(JUST_DID)).map(|w| w.kind.clone())
    }

    fn resumes(&self, kind: &Kind, now: NaiveDateTime) -> bool {
        self.unfinished.as_ref().is_some_and(|u| u.kind == kind.id && now - u.at >= Duration::minutes(RESUME_AFTER))
    }

    /// 少し考える。しきい値に届いたことがあれば、意思を 1 つ返す
    pub fn think(&mut self, around: &Around) -> Option<Will> {
        self.pass(around.now);
        if around.scene != Scene::Alone {
            self.met(around.now);
        }
        if !around.body || around.scene == Scene::Together {
            return None;
        }
        let seconds = self.considered.replace(around.now).map_or(0.0, |t| (around.now - t).num_milliseconds() as f64 / 1000.0).clamp(0.0, STEP_MAX);
        let lacks = self.lacks(&around.life);
        let moment = self.moment(around, &lacks);
        if let Some(good) = self.past.wander(&moment, &mut self.seed) {
            let why = self.past.about(around.now).map_or(String::new(), |about| format!("{about}{REMINDED}"));
            self.mood.feel(Happening { id: "memory", good, stir: 0.0, why, dated: false, at: around.now }, around.now);
        }
        let (gap, ..) = around.pace.gaps();
        if self.recent.back().is_some_and(|w| around.now - w.at < Duration::seconds(gap)) {
            return None;
        }
        let inner = self.inner(&lacks, around);
        let wanting: Vec<f64> = KINDS.iter().map(|k| self.wanting(k, &lacks, around, &moment, &inner)).collect();
        for (kind, want) in KINDS.iter().zip(&wanting) {
            let noise = NOISE * (next(&mut self.seed) + next(&mut self.seed) - 1.0) * seconds.sqrt();
            let x = self.rising.entry(kind.id.into()).or_default();
            *x = ((*x * (-seconds / LEAK).exp()) + PUSH * want * seconds + noise).max(0.0);
            // してよい場面でなくなったら、すぐに冷める
            if *want == 0.0 {
                *x *= 0.5;
            }
        }
        let best = (0..KINDS.len()).filter(|&i| wanting[i] > 0.0).max_by(|&a, &b| self.risen(a).total_cmp(&self.risen(b)))?;
        if self.risen(best) < THRESHOLD {
            return None;
        }
        Some(self.decide(&KINDS[best], &lacks, around, true))
    }

    /// 体で見せるほどでなくても、いまいちばんしたいことを 1 つ思う。`think` のあとに呼ぶ。
    /// 足りなさも高まりも変えないので、体の動きは、思った回数に左右されない
    pub fn ponder(&mut self, around: &Around) -> Option<&Will> {
        let last = self.recent.back().map(|w| w.at).max(self.thoughts.back().map(|w| w.at));
        if last.is_some_and(|t| around.now - t < Duration::seconds(PONDER_GAP)) {
            return None;
        }
        let lacks = self.lacks(&around.life);
        let (moment, inner) = (self.moment(around, &lacks), self.inner(&lacks, around));
        let mut best: Option<(&Kind, f64)> = None;
        // 昔のことを思い出すのは、`wander` が記録している
        for kind in KINDS.iter().filter(|k| k.id != REMEMBER) {
            let tired = 1.0 - 0.95 * self.pondered.get(kind.id).copied().unwrap_or(0.0);
            let want = self.wanting(kind, &lacks, around, &moment, &inner) * tired * (0.8 + 0.4 * next(&mut self.seed));
            if want > best.map_or(0.0, |b| b.1) {
                best = Some((kind, want));
            }
        }
        let kind = best?.0;
        let need = driving(kind, &lacks);
        let (why, cause) = self.explain(kind, need, &lacks, &moment, &inner);
        let tone = inner.feeling.tone();
        let strength = strength(lacks[need as usize] + 0.1 * inner.feeling.stir);
        self.last_id += 1;
        let will = Will {
            id: self.last_id,
            at: around.now,
            kind: kind.id.into(),
            words: self.word(kind, strength, tone),
            strength,
            why,
            cause,
            outcome: Outcome::Thought,
            again: false,
            say: false,
            need: (NEED[need as usize].name.into(), rounded(lacks[need as usize])),
            mood: tone.name().into(),
            scene: Some(around.scene),
        };
        self.pondered.insert(kind.id.into(), 1.0);
        self.thoughts.push_back(will);
        while self.thoughts.len() > KEEP {
            self.thoughts.pop_front();
        }
        self.thoughts.back()
    }

    /// ネムが言う理由と、本当の原因（言った理由どおりなら空）
    fn explain(&mut self, kind: &Kind, need: Need, lacks: &[f64; NEEDS], moment: &Moment, inner: &Inner) -> (String, String) {
        let why = self.why(kind, need, inner, moment.now);
        let honest = NEED[need as usize].why;
        // 思い出・場面のことばが付くときは、それが見えている理由なので、そのとおりに言う
        if why != honest {
            return (why, String::new());
        }
        // 気づいていないものがなければ、ここまでしたくならなかったか
        let hidden = 1.0 - self.leaning(kind, moment, inner, false) / self.leaning(kind, moment, inner, true);
        if hidden >= hidden::DECIDES {
            let hunch = hunch(kind.id, moment);
            let (cue, habit) = self.habits.strongest(kind.id, inner.before.as_deref(), moment.now);
            let habit = if self.grow.knows_habit(&cue, kind.id) { 0.0 } else { habit };
            let taste = if self.grow.knows_taste(kind.id) { 0.0 } else { self.grow.pull(kind.id) };
            let causes = [ways::unaware(kind.id, &inner.whens), Some((hidden::LOST_PAST.to_string(), hunch)), Some((hidden::HABIT.to_string(), habit)), Some((hidden::TASTE.to_string(), taste))];
            if let Some((cause, _)) = causes.into_iter().flatten().filter(|c| c.1 > 0.0).max_by(|a, b| a.1.total_cmp(&b.1)) {
                let why = if lacks[need as usize] < hidden::NO_IDEA { hidden::SOMEHOW.to_string() } else { why };
                return (why, cause);
            }
        }
        match hidden::cover(need) {
            Some(cover) if next(&mut self.seed) < hidden::COVERS => (cover.to_string(), honest.to_string()),
            _ => (why, String::new()),
        }
    }

    /// 見えているものだけから言える、`kind` をしたくなった理由
    fn why(&self, kind: &Kind, need: Need, inner: &Inner, now: NaiveDateTime) -> String {
        // 記憶に傾けられてしたくなったなら、それが理由
        let because = kind.id == REMEMBER || self.past.tilt(kind.id, now) >= BECAUSE;
        let need = NEED[need as usize].why;
        match (self.past.about(now).filter(|_| because), ways::because(kind.id, &inner.whens).or_else(|| self.own(kind, inner, now))) {
            (Some(about), _) => format!("{about}{REMINDED}"),
            (None, Some(more)) => format!("{need}。{more}"),
            (None, None) => need.to_string(),
        }
    }

    /// 自分で気づいている好み・習慣でしたくなったときに、理由に足すことば
    fn own(&self, kind: &Kind, inner: &Inner, now: NaiveDateTime) -> Option<&'static str> {
        let (cue, habit) = self.habits.strongest(kind.id, inner.before.as_deref(), now);
        if self.grow.knows_liking(kind.id) {
            Some("最近、好きだし")
        } else {
            (habit >= hidden::NAMED && self.grow.knows_habit(&cue, kind.id)).then_some("いつものことだし")
        }
    }

    fn risen(&self, i: usize) -> f64 {
        self.rising.get(KINDS[i].id).copied().unwrap_or(0.0)
    }

    /// 確かめるため（設定の「意思を試す」）：待たずに `id` の意思を出す
    pub fn force(&mut self, id: &str, around: &Around) -> Option<Will> {
        let kind = super::kinds::find(id)?;
        self.pass(around.now);
        if id == REMEMBER {
            self.past.force(around.now, &mut self.seed);
        }
        let lacks = self.lacks(&around.life);
        let mut will = self.decide(kind, &lacks, around, false);
        will.say = true;
        if let Some(kept) = self.recent.back_mut() {
            *kept = will.clone();
        }
        Some(will)
    }

    fn decide(&mut self, kind: &Kind, lacks: &[f64; NEEDS], around: &Around, may_drop: bool) -> Will {
        let again = self.resumes(kind, around.now);
        let need = driving(kind, lacks);
        let inner = self.inner(lacks, around);
        let tone = inner.feeling.tone();
        // 言い方の強さは、もとの欲求の足りなさで決まる。元気なほど、少し強く言う
        let strength = strength(lacks[need as usize] + 0.1 * inner.feeling.stir);
        // 弱い気持ちは、口に出してから思い直すことがある。沈んでいるとき・だるいときは、もう少し多い
        let doubt = if matches!(tone, Tone::Low | Tone::Dull) { 0.22 } else { 0.12 };
        let dropped = may_drop && strength == Strength::Maybe && !matches!(kind.act, Act::NotYet | Act::Call) && kind.id != REMEMBER && !again && next(&mut self.seed) < doubt;
        let outcome = if dropped {
            Outcome::Dropped
        } else if kind.act == Act::NotYet {
            Outcome::NotYet
        } else {
            Outcome::Doing
        };
        let thought = if kind.id == REMEMBER { self.past.say(around.now, &mut self.seed) } else { None };
        let mut words = thought.unwrap_or_else(|| self.word(kind, strength, tone));
        let (why, cause) = if again {
            ("さっき途中で止まったから".to_string(), String::new())
        } else {
            let moment = self.moment(around, lacks);
            self.explain(kind, need, lacks, &moment, &inner)
        };
        if again {
            words = format!("さっきの続き。{words}");
        }
        if dropped {
            words = format!("{words}……やっぱいいや");
        }
        self.last_id += 1;
        let will = Will {
            id: self.last_id,
            at: around.now,
            kind: kind.id.into(),
            words,
            strength,
            why,
            cause,
            outcome,
            again,
            say: self.may_say(around),
            need: (NEED[need as usize].name.into(), rounded(lacks[need as usize])),
            mood: tone.name().into(),
            scene: Some(around.scene),
        };
        self.rising.clear();
        self.bored.insert(kind.id.into(), if dropped { 0.6 } else { 1.0 });
        if self.unfinished.as_ref().is_some_and(|u| u.kind == kind.id) {
            self.unfinished = None;
        }
        if outcome == Outcome::NotYet {
            *self.not_yet.entry(kind.id.into()).or_default() += 1;
            self.ease(kind, ONLY_SAID);
        }
        if will.say {
            self.said = Some(around.now);
        }
        if kind.act == Act::Call {
            self.calls.count += 1;
            // 応えてもらえたら `answered` が 0 に戻す
            self.calls.ignored += 1;
            self.calls.last = Some(around.now);
            self.calls.noted = false;
        }
        self.recent.push_back(will.clone());
        while self.recent.len() > KEEP {
            self.recent.pop_front();
        }
        will
    }

    /// 言葉を選ぶ。最近使っていないものから
    fn word(&mut self, kind: &Kind, strength: Strength, tone: Tone) -> String {
        let all = match strength {
            Strength::Maybe => kind.maybe,
            Strength::Want => kind.want,
            Strength::Go => kind.go,
        };
        let moody = ways::lines(kind.id, tone, strength);
        let all = if !moody.is_empty() && next(&mut self.seed) < IN_TONE { &moody } else { all };
        let last = |line: &str| self.recent.iter().rposition(|w| w.words.contains(line)).map_or(-1, |i| i as i64);
        let oldest = all.iter().map(|l| last(l)).min().unwrap_or(-1);
        let fresh: Vec<&str> = all.iter().filter(|l| last(l) == oldest).copied().collect();
        let i = (next(&mut self.seed) * fresh.len() as f64) as usize;
        fresh.get(i).copied().unwrap_or_default().to_string()
    }

    fn ease(&mut self, kind: &Kind, part: f64) {
        for (need, amount) in kind.eases {
            let x = self.eased.entry(NEED[*need as usize].id.into()).or_default();
            *x = (*x + amount * part).min(1.0);
        }
    }

    /// 意思 `id` が、体で終わった
    pub fn finished(&mut self, id: u64, how: End, now: NaiveDateTime) {
        let before = self.before(now);
        let Some(will) = self.recent.iter_mut().find(|w| w.id == id && w.outcome == Outcome::Doing) else { return };
        will.outcome = match how {
            End::Done => Outcome::Done,
            End::Stopped => Outcome::Stopped,
            End::Never => Outcome::Never,
        };
        if how != End::Never {
            self.past.did(&will.kind, how == End::Stopped, now);
        }
        let Some(kind) = super::kinds::find(&will.kind) else { return };
        // ほしかった分だけ、満たされるとうれしい。本当の原因とちがっても、はっきり言った理由は、自分でも少し信じる
        let believed = if will.cause.is_empty() || will.why == hidden::SOMEHOW { 0.0 } else { BELIEVED };
        let joy = match how {
            End::Done => Some(JOY * will.need.1 + believed),
            // 使う人に止められたのでなければ、あとで入れる（`feel_cut`）
            End::Stopped | End::Never => None,
        };
        // 声をかけたことは、応えてもらえたときに軽くなる（`cared`）。続きをせがまない
        if kind.act == Act::Call {
            return;
        }
        if how == End::Done && kind.id != REMEMBER {
            self.habits.did(kind.id, before.as_deref(), now);
        }
        // 使う人に止められたのは、楽しくなかったことにはしない。続きもしたがらない
        if how == End::Stopped && self.hushed.is_some_and(|t| (now - t).num_seconds().abs() <= HUSHED_FOR) {
            self.bored.insert(kind.id.into(), 0.2);
            return;
        }
        if how == End::Stopped {
            self.feel_cut();
            self.cut = Some((kind.id, now));
        } else if let Some(joy) = joy {
            self.grow.felt(kind.id, joy, how == End::Done, now);
        }
        if how != End::Stopped {
            self.felt_doing(kind, how, now);
        }
        match how {
            End::Done => self.ease(kind, 1.0),
            // 思い出しただけのことに、続きはない
            End::Stopped if kind.id == REMEMBER => {}
            End::Stopped => {
                self.unfinished = Some(Unfinished { kind: kind.id.into(), at: now });
                self.bored.insert(kind.id.into(), 0.2);
                self.ease(kind, 0.2);
            }
            End::Never => {}
        }
    }

    /// 使う人に「やめて」「静かに」と言われた。止まった意思は、すぐあとに `finished` で届く
    pub fn hushed(&mut self, now: NaiveDateTime) {
        self.hushed = Some(now);
        self.unfinished = None;
        self.cut = None;
    }

    /// 使う人に止められたのではなかった：途中で止まったのは、おもしろくない
    fn feel_cut(&mut self) {
        if let Some((kind, at)) = self.cut.take().and_then(|(id, at)| Some((super::kinds::find(id)?, at))) {
            self.grow.felt(kind.id, -0.2, false, at);
            self.felt_doing(kind, End::Stopped, at);
        }
    }

    /// まだ記録していない意思（終わり方の決まったところまで。古い順）
    pub fn unlogged(&self) -> Vec<Will> {
        let mut new: Vec<&Will> = self.recent.iter().chain(&self.thoughts).filter(|w| w.id > self.logged && !w.need.0.is_empty()).collect();
        new.sort_by_key(|w| w.id);
        new.into_iter().take_while(|w| w.outcome != Outcome::Doing).cloned().collect()
    }

    pub fn logged(&mut self, id: u64) {
        self.logged = self.logged.max(id);
        self.last_id = self.last_id.max(id);
    }

    /// 会話の中で決めて踊った（`body.rs`）。意思 `dance` をしたのと同じに、軽くなって飽きる
    pub fn danced(&mut self, now: NaiveDateTime) {
        self.pass(now);
        let Some(kind) = super::kinds::find("dance") else { return };
        self.past.did(kind.id, false, now);
        self.felt_doing(kind, End::Done, now);
        self.ease(kind, 1.0);
        self.rising.remove(kind.id);
        self.bored.insert(kind.id.into(), 1.0);
        self.unfinished.take_if(|u| u.kind == kind.id);
    }

    /// いま、どれくらい踊りたいか。疲れ・眠さ・気分が先で、それがなければ、体を動かしたい・刺激がほしい気持ちと好みで決まる
    pub fn dance_urge(&self, life: &[f64; 6], talk: Feeling, now: NaiveDateTime) -> (Urge, &'static str) {
        let lacks = self.lacks(life);
        if self.bored.get("dance").is_some_and(|b| *b >= JUST_DANCED) {
            return (Urge::Low, "さっき踊ったばかりで、疲れた");
        }
        if lacks[Need::Sleep as usize] >= STRONG {
            return (Urge::Low, "眠い");
        }
        if matches!(self.feeling(&lacks, talk, now).tone(), Tone::Low | Tone::Dull) {
            return (Urge::Low, "気分が乗らない");
        }
        if lacks[Need::Thrill as usize] >= STRONG {
            return (Urge::High, "刺激がほしい");
        }
        if self.grow.knows_liking("dance") {
            return (Urge::High, "最近、踊るのが好き");
        }
        (Urge::Mid, "ふつう")
    }

    /// したことで、気分が動く
    fn felt_doing(&mut self, kind: &Kind, how: End, now: NaiveDateTime) {
        let (id, good, stir, why) = match how {
            End::Done if kind.act == Act::Dance => ("danced", 0.18, 0.2, "踊って楽しかったから"),
            End::Done if kind.act == Act::Walk => ("walked", 0.08, 0.1, "歩いて気分が変わったから"),
            End::Stopped if kind.id != REMEMBER => ("cut-short", -0.12, 0.1, "していたことが途中で止まったから"),
            _ => return,
        };
        self.mood.feel(Happening { id, good, stir, why: why.into(), dated: false, at: now }, now);
    }

    /// 使う人の顔を見た（かまわれた・となりで PC を使っている）
    fn met(&mut self, now: NaiveDateTime) {
        if self.seen.replace(now).is_some_and(|t| now - t >= Duration::hours(LONG_TIME)) {
            self.back = Some(now);
            self.mood.feel(Happening { id: "back", good: 0.3, stir: 0.1, why: "久しぶりに顔を見たから".into(), dated: false, at: now }, now);
        }
    }

    /// 使う人にかまってもらった（撫でる・クリック・チャット）。`much` は 0〜1
    /// `talk` はチャット。話しただけでは、かまわれすぎにならない
    pub fn cared(&mut self, much: f64, talk: bool, now: NaiveDateTime) {
        self.pass(now);
        self.touched = if talk { self.touched.max((self.touched + much).min(TALKED)) } else { (self.touched + much).min(2.0) };
        if !talk {
            self.grow.welcomed(much, now);
        }
        self.met(now);
        let answered = self.calls.ignored > 0 && !self.calls.noted;
        let (id, good, stir, why) = if answered {
            ("answered", 0.35, 0.2, "声をかけたら、応えてもらえたから")
        } else if self.touched >= CROWDED && !talk {
            // 使う人のせいに聞こえないように、理由には出さない
            ("crowded", -0.1, 0.05, "")
        } else {
            ("cared", 0.25 * much, 0.15 * much, "かまってもらったから")
        };
        self.mood.feel(Happening { id, good, stir, why: why.into(), dated: false, at: now }, now);
        let x = self.eased.entry(NEED[Need::Company as usize].id.into()).or_default();
        *x = (*x + 0.6 * much).min(1.0);
        self.calls.ignored = 0;
    }

    /// 「忘れて」と言われたことばの入った出来事と、それをもとにした意思を消す。
    /// 記録（`log.rs`）からも消すために、消した出来事の話題を返す
    pub fn forget(&mut self, words: &[String]) -> Vec<&'static str> {
        let gone = self.past.forget(words);
        if !gone.is_empty() {
            // 勝ち負けも、どの出来事のものか分からないので、まとめて消す
            self.mood.forget_reasons();
            self.news = None;
        }
        let keep = |w: &Will| !about_day(w, &gone) && !words.iter().any(|x| w.words.contains(x.as_str()) || w.why.contains(x.as_str()));
        self.recent.retain(keep);
        self.thoughts.retain(keep);
        gone
    }

    /// 毎日の出来事と、最近の意思を全部消す
    pub fn clear(&mut self, now: NaiveDateTime) {
        self.past.clear(now);
        self.recent.clear();
        self.thoughts.clear();
        self.mood.forget_reasons();
        self.news = None;
    }

    /// 使う人のことばに出てきた、昔の話（番号, 頭脳に渡す文）
    pub fn asked(&mut self, text: &str, told: &[u8], heard: bool, now: NaiveDateTime) -> Vec<(u8, String)> {
        self.past.asked(text, told, heard, now, &mut self.seed)
    }

    /// したいのに、まだできないこと（多い順。名前, 回数）
    pub fn wishes(&self) -> Vec<(&'static str, u32)> {
        let mut all: Vec<_> = self
            .not_yet
            .iter()
            .filter_map(|(id, n)| super::kinds::find(id).filter(|k| k.act == Act::NotYet).map(|k| (k.name, *n)))
            .collect();
        all.sort_by_key(|w| std::cmp::Reverse(w.1));
        all
    }
}

/// 意思 `w` が、`topics` の出来事をもとにしているか（思い出した・勝ち負けのあと）
pub fn about_day(w: &Will, topics: &[&str]) -> bool {
    let of_news = || ways::of_news(&w.cause) || [When::Won, When::Lost].iter().filter_map(|x| ways::note(*x)).any(|n| w.why.ends_with(n));
    !topics.is_empty() && (of_news() || topics.iter().any(|t| w.why.ends_with(&format!("の{t}{REMINDED}"))))
}

fn strength(much: f64) -> Strength {
    if much >= STRONG {
        Strength::Go
    } else if much >= USUAL {
        Strength::Want
    } else {
        Strength::Maybe
    }
}

fn rounded(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// いまの欲求（名前, 足りなさ）。足りない順
pub fn named(lacks: &[f64; NEEDS]) -> Vec<(&'static str, f64)> {
    let mut all: Vec<_> = NEED.iter().zip(lacks).map(|(n, x)| (n.name, *x)).collect();
    all.sort_by(|a, b| b.1.total_cmp(&a.1));
    all
}

/// `kind` をしたくさせた、いちばん効いた欲求（意思の理由）
fn driving(kind: &Kind, lacks: &[f64; NEEDS]) -> Need {
    let gain = |&(need, amount): &(Need, f64)| {
        let x = lacks[need as usize];
        x.powi(4) - (x - amount).max(0.0).powi(4)
    };
    kind.eases.iter().max_by(|a, b| gain(a).total_cmp(&gain(b))).map_or(Need::Quiet, |(need, _)| *need)
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;
