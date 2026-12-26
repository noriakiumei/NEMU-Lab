//! ネムの記憶：昔の 50 話（`episodes.rs`）と毎日の出来事が、きっかけで 1 つずつ浮かび、意思を少し傾ける（決定 071 の段階 2）。
//!
//! - 浮かびやすさは 1 つの点数で決める（ACT-R の活性。ln Σ 日数^-0.5 ＋ きっかけの強さ ＋ ゆらぎ）。
//!   思い出すほど残り、使わなければ、はじめ速く・あとはゆっくり薄れる
//! - 浮かんだものは、しばらく浮かびにくくする。同じ話ばかりしないため
//! - 傾けるのは、もとからある したさ の何割か。足りなさがなければ、思い出しても、つぶやくだけで動かない
//! - 使う人のことばは残さない。会話で出たことばは、その場で探すのに使うだけ

use std::collections::{BTreeMap, VecDeque};

use chrono::{Datelike, Duration, NaiveDateTime, Timelike, Weekday};
use serde::{Deserialize, Serialize};

use super::core::{next, Scene};
use super::episodes::{self, Episode, Kept, EPISODES};
use crate::life::calendar::Weather;

/// 浮かぶきっかけ
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cue {
    /// 少し前に、この意思が出た
    Did(&'static str),
    /// `from` 時から `to` 時の前まで
    Hours(u32, u32),
    Afternoon,
    Evening,
    Night,
    Months(&'static [u32]),
    Day(u32, u32),
    Friday,
    Sunday,
    Rain,
    Snow,
    /// 使う人がとなりで作業している・いない
    Beside,
    Alone,
    /// 少し前にかまわれた・声をかけたのに返事がない
    Cared,
    Unanswered,
    /// していたことが途中で止まった
    CutShort,
    Sleepy,
    Hungry,
    WantsGacha,
}

/// いまの様子（きっかけと見くらべる）
#[derive(Debug, Clone)]
pub struct Moment {
    pub now: NaiveDateTime,
    pub did: Option<String>,
    pub cut_short: bool,
    pub cared: bool,
    pub unanswered: bool,
    pub scene: Scene,
    pub weather: Weather,
    pub sleepy: bool,
    pub hungry: bool,
    pub wants_gacha: bool,
}

impl Moment {
    fn has(&self, cue: &Cue) -> bool {
        let hour = self.now.hour();
        match *cue {
            Cue::Did(kind) => self.did.as_deref() == Some(kind),
            Cue::Hours(from, to) => (from..to).contains(&hour),
            Cue::Afternoon => (13..17).contains(&hour),
            Cue::Evening => (17..21).contains(&hour),
            Cue::Night => !(4..21).contains(&hour),
            Cue::Months(all) => all.contains(&self.now.month()),
            Cue::Day(month, day) => (self.now.month(), self.now.day()) == (month, day),
            Cue::Friday => self.now.weekday() == Weekday::Fri,
            Cue::Sunday => self.now.weekday() == Weekday::Sun,
            Cue::Rain => self.weather == Weather::Rain,
            Cue::Snow => self.weather == Weather::Snow,
            Cue::Beside => self.scene == Scene::Beside,
            Cue::Alone => self.scene == Scene::Alone,
            Cue::Cared => self.cared,
            Cue::Unanswered => self.unanswered,
            Cue::CutShort => self.cut_short,
            Cue::Sleepy => self.sleepy,
            Cue::Hungry => self.hungry,
            Cue::WantsGacha => self.wants_gacha,
        }
    }

    /// いま当てはまる組のうち、いちばん強いもの。どれも当てはまらなければ None
    fn pull(&self, cues: &[&[Cue]]) -> Option<f64> {
        cues.iter().filter(|group| group.iter().all(|c| self.has(c))).map(|group| group.iter().map(strength).sum::<f64>().min(CUE_MAX)).max_by(f64::total_cmp)
    }
}

/// きっかけ 1 つの強さ：多くの話と同じきっかけほど弱い（ACT-R の S − ln fan）
fn strength(cue: &Cue) -> f64 {
    let fan = EPISODES.iter().filter(|e| e.cues.iter().any(|group| group.contains(cue))).count().max(1);
    (2.0 - (fan as f64).ln()).max(0.0)
}

const CUE_MAX: f64 = 2.5;
/// 次の記憶が浮かぶまでに、最低これだけあける（分）
const GAP: i64 = 40;
/// 浮かんだ記憶が、意思を傾けている長さ（分）。だんだん弱くなる
const STAYS: i64 = 30;
/// 点数がこれより上のものだけ浮かぶ（昔の話・毎日の出来事。出来事は、きっかけなしだと 30 日で半分が浮かばなくなる）
const PAST_BAR: f64 = -0.6;
const DAY_BAR: f64 = -1.7;
/// これより下がった出来事は、忘れる（きっかけがあっても届かない）
const DAY_LOST: f64 = -3.0;
const NOISE: f64 = 0.25;
/// 選ぶときの散らばり。小さいほど、いちばん強い記憶だけになる
const SPREAD: f64 = 0.6;
/// 浮かんだばかりの記憶の、浮かびにくさと、それが戻るまでの目安（日）
/// 同じ記憶は、これだけたつまで浮かばない（時間）
const AGAIN: i64 = 20;
/// 浮かんでも、つぶやかずに思うだけのことがある割合
const KEPT_IN: f64 = 0.4;
const JUST_HAD: f64 = 2.5;
const JUST_HAD_FOR: f64 = 4.0;
/// したばかりのことは、思い出すまでもない（時間）
const TOO_NEW: i64 = 2;
/// 覚えておく出来事・浮かんだ記録・1 つの記憶を思い出した時刻の数
const DAYS_KEEP: usize = 200;
const LOG_KEEP: usize = 20;
const USES_KEEP: usize = 8;

/// 毎日の出来事の話題。箱庭の日記の文から、ことばで見分ける
struct Topic {
    id: &'static str,
    /// 「昨日の〇〇を思い出したから」の〇〇
    name: &'static str,
    words: &'static [&'static str],
    /// いやだったと分かることば。なければ、よかったことにする
    bad: &'static [&'static str],
    kind: &'static str,
    good_tilt: f64,
    bad_tilt: f64,
    /// 「{いつ}」は「昨日の」などになる
    good_lines: &'static [&'static str],
    bad_lines: &'static [&'static str],
}

const TOPICS: &[Topic] = &[
    Topic {
        id: "gacha",
        name: "ガチャ",
        words: &["10 連", "ガチャ", "ピックアップ"],
        bad: &["爆死", "すり抜け", "溶けた", "出なかった"],
        kind: "gacha",
        good_tilt: 0.15,
        bad_tilt: 0.25,
        good_lines: &["{いつ}神引き、まだうれしい"],
        bad_lines: &["{いつ}爆死、まだ引きずってる", "次は出る。{いつ}分がある"],
    },
    Topic {
        id: "argue",
        name: "レスバ",
        words: &["レスバ", "殴り合って"],
        bad: &["間違ってる", "平行線", "負け", "消した"],
        kind: "argue",
        good_tilt: 0.25,
        bad_tilt: -0.25,
        good_lines: &["{いつ}論破、いい出来だった"],
        bad_lines: &["{いつ}レスバ、いま言い返せるのに"],
    },
    Topic {
        id: "code",
        name: "開発",
        words: &["バグ", "新機能", "すやすやタイマー"],
        bad: &["増えた", "星 1", "報告された", "落ちた"],
        kind: "code",
        good_tilt: 0.25,
        bad_tilt: 0.15,
        good_lines: &["{いつ}コード、よく書けた"],
        bad_lines: &["{いつ}バグ、まだ気になる"],
    },
    Topic {
        id: "dish",
        name: "ごはん",
        words: &["作ってくれた", "おにぎり", "肉じゃが", "おかわり"],
        bad: &[],
        kind: "eat",
        good_tilt: 0.3,
        bad_tilt: 0.0,
        good_lines: &["{いつ}ごはん、おいしかったな"],
        bad_lines: &[],
    },
    Topic {
        id: "delivery",
        name: "Uber",
        words: &["Uber で"],
        bad: &["冷めて", "高くない", "来なかった"],
        kind: "eat",
        good_tilt: 0.2,
        bad_tilt: -0.1,
        good_lines: &["{いつ}Uber、当たりだった"],
        bad_lines: &["{いつ}Uber、ちょっと高かった"],
    },
    Topic {
        id: "shorts",
        name: "ショート",
        words: &["ショート"],
        bad: &["溶けて", "覚えてない"],
        kind: "shorts",
        good_tilt: 0.15,
        bad_tilt: -0.2,
        good_lines: &["{いつ}ショート、もう 1 回見たい"],
        bad_lines: &["{いつ}ショート、何を見たんだっけ"],
    },
    // デスクトップで自分がしたこと（`Past::did`）
    Topic {
        id: "dance",
        name: "踊り",
        words: &["踊った"],
        bad: &["途中で止まった"],
        kind: "dance",
        good_tilt: 0.2,
        bad_tilt: 0.1,
        good_lines: &["{いつ}踊り、けっこうよかった"],
        bad_lines: &["{いつ}踊り、途中だったな"],
    },
];

/// 1 日のまとめ（たくさんの話題が入る）は、出来事として覚えない
const NOT_AN_EVENT: &str = "今日のまとめ";

/// 毎日の出来事 1 つ
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Event {
    at: NaiveDateTime,
    text: String,
    topic: String,
    bad: bool,
}

impl Event {
    fn new(at: NaiveDateTime, text: &str) -> Option<Self> {
        if text.contains(NOT_AN_EVENT) {
            return None;
        }
        let topic = TOPICS.iter().find(|t| t.words.iter().any(|w| text.contains(w)))?;
        Some(Self { at, text: text.to_string(), topic: topic.id.into(), bad: topic.bad.iter().any(|w| text.contains(w)) })
    }

    fn topic(&self) -> Option<&'static Topic> {
        TOPICS.iter().find(|t| t.id == self.topic)
    }

    fn tilt(&self, now: NaiveDateTime) -> Option<(&'static str, f64)> {
        let topic = self.topic()?;
        // 気持ちは中身と別に薄れる。いやな気持ちのほうが速い
        let (tilt, fades) = if self.bad { (topic.bad_tilt, 0.3) } else { (topic.good_tilt, 0.12) };
        Some((topic.kind, tilt * (1.0 + days(now, self.at)).powf(-fades)))
    }
}

/// どの記憶か
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Which {
    Past(u8),
    /// 出来事は、起きた時刻と話題で見分ける（`Event::which`）
    Day(NaiveDateTime),
}

/// 浮かんだ記憶
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Surfaced {
    which: Which,
    at: NaiveDateTime,
    /// つぶやいたか
    said: bool,
    /// 思うだけにするか
    kept_in: bool,
}

/// 設定に見せる、浮かんだ記憶
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Shown {
    at: NaiveDateTime,
    text: String,
    when: &'static str,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Past {
    /// 思い出した時刻（昔の話の番号 → 古い順）
    uses: BTreeMap<u8, Vec<NaiveDateTime>>,
    /// 思い出した時刻（出来事の時刻 → 古い順）
    day_uses: Vec<(NaiveDateTime, Vec<NaiveDateTime>)>,
    days: VecDeque<Event>,
    /// 箱庭の日記を、どこまで読んだか
    read: Option<NaiveDateTime>,
    /// 浮かんだ記録（古い順）
    log: VecDeque<Surfaced>,
}

fn days(now: NaiveDateTime, at: NaiveDateTime) -> f64 {
    ((now - at).num_minutes() as f64 / 1440.0).max(0.0)
}

/// 点数の、時間の分：Σ 日数^-0.5。1 日より新しいものは、1 日とみなす
fn traces(now: NaiveDateTime, uses: &[NaiveDateTime]) -> f64 {
    uses.iter().map(|t| days(now, *t).max(1.0).powf(-0.5)).sum()
}

/// 浮かんだばかりの浮かびにくさ
fn just_had(now: NaiveDateTime, uses: &[NaiveDateTime]) -> f64 {
    uses.last().map_or(0.0, |t| JUST_HAD * (-days(now, *t) / JUST_HAD_FOR).exp())
}

/// 思い出したことを足す。続けて思い出しても、1 日に 1 回だけ（同じ話が、くり返しで固まらないように）
fn used(uses: &mut Vec<NaiveDateTime>, now: NaiveDateTime) {
    if uses.last().is_some_and(|t| days(now, *t) < 1.0) {
        *uses.last_mut().expect("空ではない") = now;
        return;
    }
    uses.push(now);
    if uses.len() > USES_KEEP {
        uses.remove(0);
    }
}

fn when(now: NaiveDateTime, at: NaiveDateTime) -> &'static str {
    match (now.date() - at.date()).num_days() {
        ..=0 => "今日の",
        1 => "昨日の",
        2..=9 => "この前の",
        _ => "前の",
    }
}

fn pick<'a>(lines: &[&'a str], seed: &mut u64) -> Option<&'a str> {
    lines.get((next(seed) * lines.len() as f64) as usize).copied()
}

impl Past {
    /// PC の時計が戻ったとき、先の時刻を今にする
    pub fn clamp(&mut self, now: NaiveDateTime) {
        let uses = self.uses.values_mut().chain(self.day_uses.iter_mut().map(|(_, u)| u)).flatten();
        for at in uses.chain(self.log.iter_mut().map(|s| &mut s.at)).chain(&mut self.read) {
            *at = now.min(*at);
        }
    }

    pub fn read_until(&self) -> Option<NaiveDateTime> {
        self.read
    }

    /// 箱庭の日記の新しい行を覚える
    pub fn learn(&mut self, diary: &[(NaiveDateTime, String)], now: NaiveDateTime) {
        for (at, text) in diary {
            self.read = self.read.max(Some(*at));
            self.keep(*at, text);
        }
        let mut days = std::mem::take(&mut self.days);
        days.retain(|e| self.day_base(e, now) > DAY_LOST);
        let over = days.len().saturating_sub(DAYS_KEEP);
        days.drain(..over);
        self.days = days;
        self.day_uses.retain(|(at, _)| self.days.iter().any(|e| e.at == *at));
    }

    /// デスクトップで自分がしたこと
    pub fn did(&mut self, kind: &str, stopped: bool, now: NaiveDateTime) {
        if kind == "dance" {
            self.keep(now, if stopped { "デスクトップで踊った。途中で止まった" } else { "デスクトップで踊った" });
        }
    }

    fn keep(&mut self, at: NaiveDateTime, text: &str) {
        // 同じ時刻の出来事は、はじめの 1 つだけ（時刻で見分けるため）
        if let Some(event) = Event::new(at, text).filter(|_| self.days.iter().all(|e| e.at != at)) {
            self.days.push_back(event);
        }
    }

    /// 「忘れて」と言われたことばの入った出来事を消す
    pub fn forget(&mut self, words: &[String]) {
        self.days.retain(|e| !words.iter().any(|w| e.text.contains(w.as_str())));
        self.day_uses.retain(|(at, _)| self.days.iter().any(|e| e.at == *at));
        self.log.retain(|s| match s.which {
            Which::Past(_) => true,
            Which::Day(at) => self.days.iter().any(|e| e.at == at),
        });
    }

    fn uses_of(&self, which: Which) -> &[NaiveDateTime] {
        match which {
            Which::Past(no) => self.uses.get(&no).map_or(&[], Vec::as_slice),
            Which::Day(at) => self.day_uses.iter().find(|(t, _)| *t == at).map_or(&[], |(_, u)| u.as_slice()),
        }
    }

    fn day_base(&self, event: &Event, now: NaiveDateTime) -> f64 {
        (traces(now, &[event.at]) + traces(now, self.uses_of(Which::Day(event.at)))).ln()
    }

    fn past_base(&self, episode: &Episode, now: NaiveDateTime) -> f64 {
        let start: f64 = match episode.kept {
            Kept::Clear | Kept::Mistaken => -0.9,
            Kept::Patchy => -1.4,
            Kept::Record | Kept::Lost => return f64::NEG_INFINITY,
        };
        (start.exp() + traces(now, self.uses_of(Which::Past(episode.no)))).ln()
    }

    /// きっかけに合う記憶があれば、1 つ浮かべる
    pub fn wander(&mut self, moment: &Moment, seed: &mut u64) {
        let now = moment.now;
        if self.log.back().is_some_and(|s| now - s.at < Duration::minutes(GAP)) {
            return;
        }
        let mut past = Vec::new();
        for e in EPISODES {
            let Some(pull) = moment.pull(e.cues) else { continue };
            let which = Which::Past(e.no);
            if self.fresh(which, now) {
                continue;
            }
            let score = self.past_base(e, now) + pull - just_had(now, self.uses_of(which)) + NOISE * (2.0 * next(seed) - 1.0);
            if score > PAST_BAR {
                past.push((which, score));
            }
        }
        let mut recent = Vec::new();
        for e in self.days.iter().filter(|e| now - e.at >= Duration::hours(TOO_NEW)) {
            let cued = e.topic().is_some_and(|t| moment.did.as_deref() == Some(t.kind));
            let which = Which::Day(e.at);
            if self.fresh(which, now) {
                continue;
            }
            let score = self.day_base(e, now) + if cued { 0.8 } else { 0.0 } - just_had(now, self.uses_of(which)) + NOISE * (2.0 * next(seed) - 1.0);
            if score > DAY_BAR {
                recent.push((which, score));
            }
        }
        // 昔の話と毎日の出来事は、半々で選ぶ（新しいことだけに埋まらないように）
        let from = match (past.is_empty(), recent.is_empty()) {
            (true, true) => return,
            (true, false) => recent,
            (false, true) => past,
            (false, false) => if next(seed) < 0.5 { past } else { recent },
        };
        let top = from.iter().map(|x| x.1).fold(f64::NEG_INFINITY, f64::max);
        let weights: Vec<f64> = from.iter().map(|x| ((x.1 - top) / SPREAD).exp()).collect();
        let mut roll = next(seed) * weights.iter().sum::<f64>();
        let i = weights.iter().position(|w| { roll -= w; roll <= 0.0 }).unwrap_or(0);
        self.surface(from[i].0, next(seed) < KEPT_IN, now);
    }

    /// さっき浮かんだばかりか
    fn fresh(&self, which: Which, now: NaiveDateTime) -> bool {
        self.uses_of(which).last().is_some_and(|t| now - *t < Duration::hours(AGAIN))
    }

    fn surface(&mut self, which: Which, kept_in: bool, now: NaiveDateTime) {
        self.recall(which, now);
        self.log.push_back(Surfaced { which, at: now, said: false, kept_in });
        while self.log.len() > LOG_KEEP {
            self.log.pop_front();
        }
    }

    /// 思い出した跡を残す
    fn recall(&mut self, which: Which, now: NaiveDateTime) {
        match which {
            Which::Past(no) => used(self.uses.entry(no).or_default(), now),
            Which::Day(at) => match self.day_uses.iter_mut().find(|(t, _)| *t == at) {
                Some((_, uses)) => used(uses, now),
                None => self.day_uses.push((at, vec![now])),
            },
        }
    }

    /// いま浮かんでいる記憶と、その強さ（1〜0）
    fn on_mind(&self, now: NaiveDateTime) -> Option<(&Surfaced, f64)> {
        let s = self.log.back()?;
        let left = 1.0 - (now - s.at).num_seconds() as f64 / (STAYS * 60) as f64;
        (left > 0.0).then_some((s, left.min(1.0)))
    }

    fn event(&self, at: NaiveDateTime) -> Option<&Event> {
        self.days.iter().find(|e| e.at == at)
    }

    /// `kind` のしたさを、浮かんでいる記憶が何割増し・引きにするか
    pub fn tilt(&self, kind: &str, now: NaiveDateTime) -> f64 {
        let Some((s, left)) = self.on_mind(now) else { return 0.0 };
        let of = |all: &[(&str, f64)]| all.iter().find(|(k, _)| *k == kind).map_or(0.0, |(_, x)| x * left);
        match s.which {
            Which::Past(no) => episodes::find(no).map_or(0.0, |e| of(e.tilt)),
            Which::Day(at) => self.event(at).and_then(|e| e.tilt(now)).map_or(0.0, |t| of(&[t])),
        }
    }

    /// つぶやける記憶が浮かんでいるか
    pub fn has_line(&self, now: NaiveDateTime) -> bool {
        self.on_mind(now).is_some_and(|(s, _)| !s.said && !s.kept_in && !self.lines(s.which).is_empty())
    }

    fn lines(&self, which: Which) -> &'static [&'static str] {
        match which {
            Which::Past(no) => episodes::find(no).map_or(&[], |e| e.lines),
            Which::Day(at) => self.event(at).and_then(|e| e.topic().map(|t| if e.bad { t.bad_lines } else { t.good_lines })).unwrap_or(&[]),
        }
    }

    /// 浮かんでいる記憶をつぶやくことば
    pub fn say(&mut self, now: NaiveDateTime, seed: &mut u64) -> Option<String> {
        let which = self.on_mind(now)?.0.which;
        let line = pick(self.lines(which), seed)?;
        self.log.back_mut()?.said = true;
        Some(match which {
            Which::Past(_) => line.to_string(),
            Which::Day(at) => line.replace("{いつ}", when(now, at)),
        })
    }

    /// 確かめるため：つぶやける昔の話を、待たずに 1 つ浮かべる
    pub fn force(&mut self, now: NaiveDateTime, seed: &mut u64) {
        if self.has_line(now) {
            return;
        }
        let all: Vec<_> = EPISODES.iter().filter(|e| !e.lines.is_empty()).collect();
        let i = (next(seed) * all.len() as f64) as usize;
        self.surface(Which::Past(all[i.min(all.len() - 1)].no), false, now);
    }

    /// 浮かんでいる記憶の呼び名（意思の理由「〇〇を思い出したから」）
    pub fn about(&self, now: NaiveDateTime) -> Option<String> {
        match self.on_mind(now)?.0.which {
            Which::Past(no) => episodes::find(no).map(|e| e.about.to_string()),
            Which::Day(at) => self.event(at).and_then(Event::topic).map(|t| format!("{}{}", when(now, at), t.name)),
        }
    }

    /// 浮かんだ記憶（新しい順）
    pub fn shown(&self, now: NaiveDateTime) -> Vec<Shown> {
        self.log
            .iter()
            .rev()
            .filter_map(|s| {
                let (text, when) = match s.which {
                    Which::Past(no) => (episodes::find(no)?.about.to_string(), "昔のこと"),
                    Which::Day(at) => (self.event(at)?.text.clone(), when(now, at).trim_end_matches('の')),
                };
                Some(Shown { at: s.at, text, when })
            })
            .collect()
    }

    /// 頭脳に渡す：いま浮かんでいて、つぶやいた記憶
    pub fn said_story(&self, now: NaiveDateTime) -> Option<(Option<u8>, String)> {
        let (s, _) = self.on_mind(now)?;
        if !s.said {
            return None;
        }
        match s.which {
            Which::Past(no) => episodes::find(no).map(|e| (Some(no), story(e))),
            Which::Day(at) => self.event(at).map(|e| (None, format!("{}（{}に、本当にあったこと）", e.text, when(now, at).trim_end_matches('の')))),
        }
    }

    /// 会話で出たことばから、話してよい昔の話を探す。`told` は、もう渡した話。渡した話は、思い出したことになる
    pub fn asked(&mut self, text: &str, told: &[u8], now: NaiveDateTime, seed: &mut u64) -> Vec<(u8, String)> {
        let text = text.to_lowercase();
        let new = |e: &&Episode| !told.contains(&e.no);
        let hit = |words: &[&str]| words.iter().any(|w| text.contains(&w.to_lowercase()));
        let mut found: Vec<&Episode> = EPISODES.iter().filter(new).filter(|e| hit(e.words)).collect();
        found.sort_by(|a, b| self.past_base(b, now).total_cmp(&self.past_base(a, now)));
        if found.is_empty() && hit(OLD_DAYS) {
            // 「昔どうだった？」には、残っている話から 2 つ
            let mut all: Vec<&Episode> = EPISODES.iter().filter(new).filter(|e| !e.lines.is_empty()).collect();
            while !all.is_empty() && found.len() < ASKED {
                let i = (next(seed) * all.len() as f64) as usize;
                found.push(all.swap_remove(i.min(all.len() - 1)));
            }
        }
        found.truncate(ASKED);
        for e in &found {
            if !matches!(e.kept, Kept::Record | Kept::Lost) {
                self.recall(Which::Past(e.no), now);
            }
        }
        found.into_iter().map(|e| (e.no, story(e))).collect()
    }
}

/// 一度に頭脳に渡す昔の話の数
const ASKED: usize = 2;
/// 昔のことを聞いていると分かることば
const OLD_DAYS: &[&str] = &["ネムの昔", "昔のネム", "昔の話", "昔は何", "昔なに", "昔どう", "思い出", "生い立ち", "小さいころ", "子どものころ", "子供の頃", "ネムの過去", "過去の話", "いままで何し", "今まで何し"];

fn story(e: &Episode) -> String {
    match e.kept {
        Kept::Clear => format!("覚えている：{}", e.tell),
        Kept::Patchy => format!("ところどころ覚えている：{}。ここにない細かいことは「忘れた」", e.tell),
        Kept::Mistaken => format!("覚えている（あなたは本当だと思っている）：{}", e.tell),
        Kept::Record => format!("実感はなく、記録にだけある：{}", e.tell),
        Kept::Lost => format!("覚えていない：{}。聞かれたら「知らない」。中身を作らない", e.tell),
    }
}

/// いま、忘れた昔の話が、理由も分からないまま `kind` を傾ける分
pub fn hunch(kind: &str, moment: &Moment) -> f64 {
    EPISODES
        .iter()
        .filter(|e| e.kept == Kept::Lost && moment.pull(e.cues).is_some())
        .flat_map(|e| e.tilt)
        .filter(|(k, _)| *k == kind)
        .map(|(_, x)| x)
        .sum::<f64>()
        .clamp(-0.2, 0.2)
}

#[cfg(test)]
#[path = "past_tests.rs"]
mod tests;
