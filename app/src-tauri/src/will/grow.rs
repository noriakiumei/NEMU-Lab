//! ネムの成長（決定 077）：楽しかったことが少しずつ好きになり、毎晩の整理で「このごろの自分」になる。
//!
//! - 日中は、したことの楽しさをためるだけ。好みが動くのは、1 日に 1 回の整理（夜明け前の 4 時を過ぎて、はじめて考えたとき）だけ
//! - 好みは、ふだんの楽しさとの差で育つ。どれも同じくらい楽しければ、何も変わらない
//! - 何日も続いた好みと習慣だけに、ネムは自分で気づく（`Chapter`）。気づくと、理由として言えるようになる
//! - 使う人の時間や返事の多さは数えない。声をかけることは、好みの対象にしない（かまわれるほど、せがむようにしないため）
//! - 欲求と、ふだんの気分（生まれつきの分）は変えない

use std::collections::BTreeMap;

use chrono::{Duration, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

use super::hidden::Habits;
use super::kinds;

/// 1 晩で、好みがその日の楽しさに近づく割合と、動く上限
const NIGHT: f64 = 0.06;
const NIGHT_MAX: f64 = 0.03;
/// ふだんの楽しさとの差を、好みの大きさ（-1〜1）にする倍率
const SCALE: f64 = 1.5;
/// 「ふだんの楽しさ」が 1 回で変わる割合
const USUAL: f64 = 0.03;
/// 触れない日が続くと、好みが半分に薄れる晩の数
const FADES: f64 = 120.0;
/// 好みが、したさを変える分（最大）
const PULL: f64 = 0.25;
/// 好き・気が向かないと気づく強さと、薄れたとみなす強さ
const NOTICED: f64 = 0.3;
const GONE: f64 = 0.15;
/// 気づくまでに続く晩の数（好み・習慣）
const LIKED_FOR: u32 = 7;
const HABIT_FOR: u32 = 14;
/// 新しく気づくのは、これだけあけて 1 つずつ（日）
const GAP: i64 = 5;
const KEEP: usize = 40;
/// したあと、これだけのあいだに撫でられたら、それがうれしかったことになる（分）
const WELCOMED_IN: i64 = 5;
/// 好みの対象にしないこと。体の手入れ・姿勢と、使う人に声をかけること
const PLAIN: &[&str] = &["stretch", "neck", "breathe", "stand", "sit", kinds::REMEMBER, "call"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum What {
    Liked,
    Cooled,
    Habit,
}

/// ネムが自分について気づいたこと 1 つ
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Chapter {
    pub at: NaiveDateTime,
    /// もうちがうと思ったとき
    pub until: Option<NaiveDateTime>,
    what: What,
    kind: String,
    /// 習慣の場面（`hidden.rs` の `cues`）
    #[serde(default)]
    cue: String,
}

impl Chapter {
    fn is(&self, what: What, kind: &str, cue: &str) -> bool {
        self.until.is_none() && self.what == what && self.kind == kind && self.cue == cue
    }

    /// 「踊るのが、好きになってきた」
    pub fn text(&self) -> Option<String> {
        let name = kinds::find(&self.kind)?.name;
        Some(match (self.what, self.until.is_some()) {
            (What::Liked, false) => format!("{name}のが、好きになってきた"),
            (What::Liked, true) => format!("前は、{name}のが好きだった"),
            (What::Cooled, false) => format!("{name}のは、あまり気が向かなくなった"),
            (What::Cooled, true) => format!("前は、{name}のに気が向かなかった"),
            (What::Habit, now) => {
                let when = super::hidden::when(&self.cue)?;
                if now { format!("前は、{when}、いつも{name}ことが多かった") } else { format!("{when}、つい{name}") }
            }
        })
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Grow {
    /// 好み（意思の種類 → -1〜1）
    likes: BTreeMap<String, f64>,
    /// ふだんの楽しさ
    usual: Option<f64>,
    /// 今日の楽しさ（意思の種類 → 合計, 回数）
    today: BTreeMap<String, (f64, u32)>,
    /// 最後に整理した日
    night: Option<NaiveDate>,
    /// 続いている晩の数
    held: BTreeMap<String, u32>,
    /// 最後にし終えたこと（撫でられたら、うれしかったことにする）
    last: Option<(NaiveDateTime, String)>,
    /// 気づいたこと（古い順）
    story: Vec<Chapter>,
}

fn grows(kind: &str) -> bool {
    !PLAIN.contains(&kind) && kinds::find(kind).is_some()
}

impl Grow {
    /// `kind` をして、`joy`（-1〜1）だけ楽しかった。`did` は、いま自分でし終えたことか
    pub fn felt(&mut self, kind: &str, joy: f64, did: bool, now: NaiveDateTime) {
        if did {
            self.last = Some((now, kind.into()));
        }
        if !grows(kind) {
            return;
        }
        let joy = joy.clamp(-1.0, 1.0);
        let usual = self.usual.get_or_insert(joy);
        *usual += USUAL * (joy - *usual);
        let day = self.today.entry(kind.into()).or_default();
        *day = (day.0 + joy, day.1 + 1);
    }

    /// 撫でられた・かまわれた。すぐ前にしたことが、うれしかったことになる（1 回につき 1 度だけ）
    pub fn welcomed(&mut self, much: f64, now: NaiveDateTime) {
        let Some((at, kind)) = self.last.take() else { return };
        if now - at <= Duration::minutes(WELCOMED_IN) {
            if let Some(day) = self.today.get_mut(&kind) {
                day.0 += 0.6 * much;
            }
        }
    }

    /// 日が変わっていたら、前の日を整理する。PC を何日も使わなくても、1 晩ぶんだけ
    pub fn sleep_on(&mut self, habits: &Habits, now: NaiveDateTime) {
        let night = (now - Duration::hours(4)).date();
        let Some(before) = self.night.replace(night) else { return };
        // 時計が戻ったときは、整理しない
        if night <= before {
            return;
        }
        let today = std::mem::take(&mut self.today);
        let usual = self.usual.unwrap_or(0.0);
        let fade = 0.5f64.powf(1.0 / FADES);
        self.likes.iter_mut().filter(|(kind, _)| !today.contains_key(*kind)).for_each(|(_, x)| *x *= fade);
        for (kind, (joy, n)) in today {
            let like = self.likes.entry(kind).or_default();
            let goal = (SCALE * (joy / f64::from(n) - usual)).clamp(-1.0, 1.0);
            *like += (NIGHT * (goal - *like)).clamp(-NIGHT_MAX, NIGHT_MAX);
        }
        self.notice(habits, now);
    }

    /// 続いている好みと習慣に気づく。薄れたものは、前のことにする
    fn notice(&mut self, habits: &Habits, now: NaiveDateTime) {
        for c in self.story.iter_mut().filter(|c| c.until.is_none()) {
            let like = self.likes.get(&c.kind).copied().unwrap_or(0.0);
            let over = match c.what {
                What::Liked => like < GONE,
                What::Cooled => like > -GONE,
                What::Habit => habits.strength(&c.cue, &c.kind) <= 0.0,
            };
            if over {
                c.until = Some(now);
            }
        }
        let liked = self.likes.iter().filter(|(_, x)| x.abs() >= NOTICED).map(|(kind, x)| (if *x > 0.0 { What::Liked } else { What::Cooled }, kind.clone(), String::new(), LIKED_FOR));
        let usual = habits.strong().into_iter().map(|(cue, kind)| (What::Habit, kind, cue, HABIT_FOR));
        let mut held = BTreeMap::new();
        let mut new = None;
        for (what, kind, cue, need) in liked.chain(usual) {
            let key = format!("{what:?}/{kind}/{cue}");
            let nights = self.held.get(&key).copied().unwrap_or(0) + 1;
            held.insert(key, nights);
            // 同じことの習慣は、1 つだけ気づく（場面だけ変えて並ばないように）
            let known = self.story.iter().any(|c| c.until.is_none() && c.what == what && c.kind == kind);
            if nights >= need && new.is_none() && !known {
                new = Some(Chapter { at: now, until: None, what, kind, cue });
            }
        }
        self.held = held;
        if self.story.last().is_some_and(|c| now - c.at < Duration::days(GAP)) {
            return;
        }
        self.story.extend(new);
        if self.story.len() > KEEP {
            let oldest = self.story.iter().position(|c| c.until.is_some()).unwrap_or(0);
            self.story.remove(oldest);
        }
    }

    /// 好みが、`kind` のしたさを何割変えるか
    pub fn pull(&self, kind: &str) -> f64 {
        PULL * self.likes.get(kind).copied().unwrap_or(0.0)
    }

    /// `kind` が好き・気が向かないことに、自分で気づいているか
    pub fn knows_taste(&self, kind: &str) -> bool {
        self.story.iter().any(|c| c.is(What::Liked, kind, "") || c.is(What::Cooled, kind, ""))
    }

    pub fn knows_liking(&self, kind: &str) -> bool {
        self.story.iter().any(|c| c.is(What::Liked, kind, ""))
    }

    pub fn knows_habit(&self, cue: &str, kind: &str) -> bool {
        self.story.iter().any(|c| c.is(What::Habit, kind, cue))
    }

    /// 気づいたこと（新しい順。いつから, ことば）。`all` でなければ、いまも続いているものだけ
    pub fn story(&self, all: bool) -> Vec<(NaiveDateTime, String)> {
        self.story.iter().rev().filter(|c| all || c.until.is_none()).filter_map(|c| Some((c.at, c.text()?))).collect()
    }

    /// ファイル「このごろのネム.md」の中身
    pub fn page(&self) -> String {
        let mut out = String::from("# このごろのネム\n\nこのファイルは自動で書き直される。毎晩の整理で、ネムが自分について気づいたこと。\n\n");
        if self.story.is_empty() {
            out += "まだ何も気づいていない。何週間か続いたことだけが、ここに並ぶ。\n";
        }
        for (at, text) in self.story(true) {
            out += &format!("- {}：{text}\n", at.format("%Y-%m-%d"));
        }
        let mut likes: Vec<_> = self.likes.iter().filter_map(|(kind, x)| Some((kinds::find(kind)?.name, *x))).filter(|(_, x)| x.abs() >= 0.05).collect();
        likes.sort_by(|a, b| b.1.total_cmp(&a.1));
        if !likes.is_empty() {
            out += "\n## いまの好み（ネムがまだ気づいていないものも）\n\n| こと | 好み（-1〜1） |\n|---|---|\n";
            for (name, x) in likes {
                out += &format!("| {name} | {x:+.2} |\n");
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn day(n: i64) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, 26).unwrap().and_hms_opt(20, 0, 0).unwrap() + Duration::days(n)
    }

    /// `nights` 日、踊りとショートを 1 回ずつ。踊ったあとに撫でられる
    fn petted(grow: &mut Grow, from: i64, nights: i64, petted: bool) {
        for n in from..from + nights {
            grow.sleep_on(&Habits::default(), day(n));
            grow.felt("shorts", 0.3, true, day(n));
            grow.felt("dance", 0.3, true, day(n) + Duration::minutes(20));
            if petted {
                grow.welcomed(1.0, day(n) + Duration::minutes(22));
            }
        }
    }

    #[test]
    fn what_was_fun_for_weeks_becomes_a_liking_she_can_name() {
        let mut grow = Grow::default();
        petted(&mut grow, 0, 7, true);
        assert!(grow.pull("dance") > 0.0 && grow.story(false).is_empty());
        petted(&mut grow, 7, 30, true);
        assert!(grow.knows_liking("dance") && !grow.knows_taste("shorts"));
        assert_eq!(grow.story(false)[0].1, "踊るのが、好きになってきた");
        assert!(grow.pull("dance") <= PULL);
        // なくなれば、ふだんに戻って、前のことになる
        petted(&mut grow, 37, 60, false);
        assert!(!grow.knows_taste("dance"));
        assert_eq!(grow.story(true)[0].1, "前は、踊るのが好きだった");
    }

    #[test]
    fn one_wonderful_day_or_the_same_fun_every_time_changes_little() {
        let mut grow = Grow::default();
        petted(&mut grow, 0, 40, false);
        assert!(grow.pull("dance").abs() < 0.01);
        for _ in 0..50 {
            grow.felt("dance", 1.0, true, day(40));
        }
        grow.sleep_on(&Habits::default(), day(41));
        assert!(grow.pull("dance") <= PULL * NIGHT_MAX + 0.01);
    }

    #[test]
    fn calling_the_user_never_becomes_a_liking() {
        let mut grow = Grow::default();
        for n in 0..60 {
            grow.sleep_on(&Habits::default(), day(n));
            grow.felt("shorts", 0.1, true, day(n));
            grow.felt("call", 1.0, true, day(n));
            grow.welcomed(1.0, day(n));
        }
        assert_eq!(grow.pull("call"), 0.0);
    }

    #[test]
    fn every_noticed_thing_can_be_told_as_a_sentence() {
        for what in [What::Liked, What::Cooled, What::Habit] {
            for until in [None, Some(day(9))] {
                let c = Chapter { at: day(0), until, what, kind: "shorts".into(), cue: "20".into() };
                assert!(c.text().is_some_and(|t| t.contains("ショートを見る") && t.starts_with("前は") == until.is_some()), "{c:?}");
            }
        }
    }
}
