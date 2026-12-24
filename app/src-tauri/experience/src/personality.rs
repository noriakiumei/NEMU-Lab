//! 人格の投影。長期の計数と、一時的な感情・気分を分ける。
use crate::{number, Result, Room, Store, DAY, HOUR};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
#[derive(Default, Debug, Serialize, Deserialize, Clone)]
pub struct Mood {
    pub emotions: [f64; 8],
    pub pleasure: f64,
    pub activation: f64,
    pub at: i64,
}
const HALVES: [f64; 8] = [30., 12., 60., 40., 2., 10., 90., 25.];
fn clip(x: f64) -> f64 {
    x.clamp(-1., 1.)
}
impl Mood {
    pub fn decay(&mut self, now: i64) {
        let dt = now.saturating_sub(self.at).max(0);
        for (x, h) in self.emotions.iter_mut().zip(HALVES) {
            *x = if dt >= DAY {
                0.
            } else {
                *x * 2f64.powf(-(dt as f64) / (60_000. * h))
            };
        }
        if dt >= 7 * DAY {
            self.pleasure = 0.;
            self.activation = 0.;
        } else {
            self.pleasure *= 2f64.powf(-(dt as f64) / (18. * HOUR as f64));
            self.activation *= 2f64.powf(-(dt as f64) / (6. * HOUR as f64));
        }
        self.at = self.at.max(now);
    }
    pub fn update(
        &mut self,
        now: i64,
        [g, l, v, u, n, a, p, e, b]: [f64; 9],
        r: f64,
        solved: bool,
    ) {
        self.decay(now);
        let q = [
            0.65 * g + 0.20 * p,
            0.50 * v * (1. - 0.50 * u),
            0.55 * l,
            0.55 * u + 0.20 * l,
            0.70 * n,
            0.35 * a * l + 0.10 * p,
            0.80 * g * e,
            0.40 * b * (1. - g),
        ];
        let mut d = [0.; 8];
        for (i, x) in self.emotions.iter_mut().enumerate() {
            let inhibit = if solved && i == 3 { 0.5 * g * *x } else { 0. };
            let y = (*x + (1. - *x) * (r * q[i]).clamp(0., 1.) - inhibit).clamp(0., 1.);
            d[i] = (y - *x).max(0.);
            *x = y;
        }
        self.pleasure = clip(
            self.pleasure + 0.18 * d[0] + 0.12 * d[6] - 0.20 * d[2] - 0.12 * d[1] - 0.08 * d[3],
        );
        self.activation =
            clip(self.activation + 0.20 * d[4] + 0.12 * d[1] + 0.10 * d[6] - 0.15 * d[7]);
    }
    pub fn current(&self, hunger: f32, sleepy: f32, dev: f32) -> (f64, f64) {
        (
            clip(self.pleasure - 0.0012 * hunger as f64 - 0.0008 * sleepy as f64),
            clip(self.activation - 0.004 * sleepy as f64 + 0.001 * dev as f64),
        )
    }
    pub fn label(&self) -> &'static str {
        let labels = [
            "喜び",
            "怒り",
            "悲しみ",
            "不安",
            "驚き",
            "照れ",
            "達成感",
            "退屈",
        ];
        self.emotions
            .iter()
            .enumerate()
            .filter(|(_, x)| **x >= 0.25)
            .max_by(|a, b| a.1.total_cmp(b.1))
            .map(|(i, _)| labels[i])
            .unwrap_or("平常")
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Personality {
    pub mood: Mood,
    pub relationship: [f64; 8],
    pub successes: u32,
    pub failures: u32,
    pub value: f64,
    cursor: i64,
    last_day: i64,
    base: [f64; 8],
    days: BTreeMap<i64, u16>,
    last_week: i64,
    #[serde(default)]
    interrupted: Option<i64>,
    #[serde(default)]
    choices: u64,
    /// 直近の成功（1）と失敗（0）。新しいものが下の桁。
    #[serde(default)]
    recent: u8,
    #[serde(default)]
    recent_count: u8,
}
const INITIAL: [f64; 8] = [0.50, 0.25, 0.45, 0.45, 0.15, 0.15, 0.70, 0.20];
impl Default for Personality {
    fn default() -> Self {
        Self {
            mood: Mood::default(),
            relationship: INITIAL,
            successes: 0,
            failures: 0,
            value: 0.6,
            cursor: 0,
            last_day: -1,
            base: INITIAL,
            days: BTreeMap::new(),
            last_week: -1,
            interrupted: None,
            choices: 0,
            recent: 0,
            recent_count: 0,
        }
    }
}
impl Personality {
    pub fn skill(&self) -> f64 {
        (2. + self.successes as f64) / (4. + self.successes as f64 + self.failures as f64)
    }
    pub fn self_image(&self) -> &'static str {
        // 「最近は」と言うので、生涯の合計だけでなく、直近 8 回の半分以上が成功のときだけ。
        let recent_ok =
            self.recent_count < 4 || 2 * self.recent.count_ones() >= u32::from(self.recent_count);
        if self.successes + self.failures >= 5 && self.skill() >= 0.70 && recent_ok {
            "この手のバグ、最近は割といける"
        } else {
            "まだ決めつけないで確認する"
        }
    }
    fn outcome(&mut self, success: bool) {
        self.recent = (self.recent << 1) | u8::from(success);
        self.recent_count = (self.recent_count + 1).min(8);
    }
    fn change(&mut self, i: usize, k: f64) {
        let x = self.relationship[i];
        let dx = if k > 0. { k * (1. - x) } else { k * x };
        self.relationship[i] =
            ((x + dx).clamp(self.base[i] - 0.1, self.base[i] + 0.1) * 1000.).round() / 1000.;
    }
    fn rate(&self, now: i64, flag: u16, attempt: u16) -> (usize, f64) {
        let mut a = 0;
        let mut s = 0;
        for v in self
            .days
            .range((now / DAY - 89)..=now / DAY)
            .map(|(_, v)| *v)
        {
            if v & attempt != 0 {
                a += 1;
                if v & flag != 0 {
                    s += 1
                }
            }
        }
        (a, (s + 1) as f64 / (a + 2) as f64)
    }
    pub fn interest(&self, now: i64) -> f64 {
        let (n, i) = self.rate(now, 1, 2);
        if n < 5 {
            0.5
        } else {
            i
        }
    }
    // 箱庭での中断だけが再開候補。活動予定を終えたことは技能の成功票にならない。
    pub fn resume_priority(&self, now: i64) -> Option<f64> {
        let age = now.checked_sub(self.interrupted?)?;
        if !(0..DAY).contains(&age) {
            return None;
        }
        let elapsed = age as f64 / DAY as f64;
        Some(crate::goal_priority(
            elapsed,
            self.interest(now),
            0.5,
            1. - elapsed,
            0.,
        ))
    }
    pub fn development_bias(&self, now: i64, activation: f64) -> f32 {
        if self.choices % 5 == 4 {
            return 0.;
        }
        let (n, completion) = self.rate(now, 64, 128);
        let habit = if n >= 3 { completion } else { 0.5 };
        let goal = self
            .resume_priority(now)
            .filter(|x| *x >= 0.55)
            .unwrap_or_default();
        (5. * clip(
            0.45 * (2. * self.interest(now) - 1.) + 0.30 * (2. * habit - 1.) + 0.15 * goal
                - 0.10 * clip(activation),
        )) as f32
    }
    pub fn safe_to_initiate(&self) -> bool {
        self.relationship[3] >= 0.35 && self.relationship[4] < 0.5
    }
    pub fn habit(&self, now: i64) -> &'static str {
        let (a, h) = self.rate(now, 4, 8);
        let (b, g) = self.rate(now, 16, 32);
        if a >= 3 && b >= 3 && (h - g).abs() >= 0.15 {
            if h > g {
                "最小再現"
            } else {
                "ログ"
            }
        } else if self.value >= 0.65 {
            "最小再現"
        } else {
            "ログ"
        }
    }
    fn weekly(&mut self, day: i64) {
        let week = day / 7;
        if week <= self.last_week {
            return;
        }
        let mut weeks = BTreeSet::new();
        let mut a = 0;
        let mut b = 0;
        for (&d, &v) in self.days.range((day - 27)..=day) {
            if v & 8 != 0 {
                weeks.insert(d / 7);
                if v & 4 != 0 {
                    a += 1
                } else {
                    b += 1
                }
            }
        }
        if weeks.len() >= 2 && a + b >= 4 {
            // 同じ割合を毎週加算し続けると、どんな小さな偏りでも上下限に張り付く。
            // 実績比から目標値を作り、観測できた週だけ差の1/8を反映する。
            let balance = (a - b) as f64 / (a + b + 2) as f64;
            let target = 0.60 + 0.15 * balance;
            let update = self.value + (target - self.value) / 8.0;
            self.value = (update.clamp(0.45, 0.75) * 1000.).round() / 1000.;
            self.last_week = week;
        }
    }
    pub fn event(&mut self, kind: &str, at: i64) {
        let day = at / DAY;
        if self.last_day != day {
            self.base = self.relationship;
            self.last_day = day;
            self.days.retain(|d, _| *d >= day - 89);
        }
        let mut q = [0.; 9];
        match kind {
            "pair" => {
                self.change(1, 0.05);
                self.change(6, -0.04);
            }
            "praise" => q[6] = 1.,
            "success" => {
                q[0] = 1.;
                q[7] = 1.;
                self.successes += 1;
                self.outcome(true);
            }
            "failure" => {
                q[1] = 1.;
                q[3] = 0.6;
                q[5] = 1.;
                self.failures += 1;
                self.outcome(false);
            }
            "upset" => {
                q[1] = 0.6;
                q[5] = 1.;
            }
            "surprise" => q[4] = 1.,
            "violation" => q[2] = 1.,
            "bored" => q[8] = 1.,
            "woke" => {
                self.mood.decay(at);
                self.mood.pleasure *= 0.65;
                self.mood.activation *= 0.40;
            }
            "promise" => self.change(0, 0.04),
            "broken_promise" => self.change(0, -0.03),
            "threat" => self.change(3, -0.05),
            "repair" => self.change(4, -0.04),
            "no_contest" => self.change(5, -0.12),
            "distance" => self.change(6, 0.12),
            "no_humor" => self.change(7, -0.25),
            "reason" => self.change(2, 0.04),
            "respect" => self.change(3, 0.04),
            "boundary" => self.change(4, 0.08),
            "contest" => self.change(5, 0.05),
            "humor" => self.change(7, 0.06),
            "choose_dev" | "other" => {
                self.choices = self.choices.saturating_add(1);
                if kind == "choose_dev" {
                    self.interrupted = None;
                }
                *self.days.entry(day).or_default() |= if kind == "choose_dev" { 3 } else { 2 };
            }
            "dev_pause" => {
                self.interrupted = Some(at);
                *self.days.entry(day).or_default() |= 128;
            }
            "dev_end" => {
                self.interrupted = None;
                *self.days.entry(day).or_default() |= 192;
            }
            "repro_ok" | "repro_fail" => {
                *self.days.entry(day).or_default() |= if kind == "repro_ok" { 12 } else { 8 };
                self.weekly(day);
            }
            "log_ok" | "log_fail" => {
                *self.days.entry(day).or_default() |= if kind == "log_ok" { 48 } else { 32 }
            }
            _ => return,
        }
        self.mood.update(at, q, 1., kind == "success");
    }
}
impl Store {
    pub(super) fn project(&self, room: &str) -> Result<()> {
        let mut p = self.load_person(room)?;
        // 訂正直後の全履歴再生も、最大256行ずつ処理する。
        const PAGE: usize = 256;
        let before = p.cursor;
        loop {
            let rows = self.db.query(
                "SELECT rid,kind,at FROM item INDEXED BY by_room_id WHERE room=? AND rid>? ORDER BY rid LIMIT ?",
                &[&room, &p.cursor, &PAGE],
            )?;
            let last_page = rows.len() < PAGE;
            for row in rows {
                p.event(&row[1], number(&row[2])?);
                p.cursor = number(&row[0])?;
            }
            if last_page {
                break;
            }
        }
        if before == p.cursor {
            return Ok(());
        }
        let body = self.keys.seal(
            &format!("state/{room}"),
            &serde_json::to_string(&p).map_err(|_| "state")?,
        )?;
        self.db
            .exec("INSERT OR REPLACE INTO state VALUES(?,?)", &[&room, &body])
    }
    fn load_person(&self, r: &str) -> Result<Personality> {
        let rows = self
            .db
            .query("SELECT body FROM state WHERE room=?", &[&r])?;
        if let Some(row) = rows.first() {
            serde_json::from_str(&self.keys.open(&format!("state/{r}"), &row[0])?)
                .map_err(|_| "state".into())
        } else {
            Ok(Personality::default())
        }
    }
    pub fn person(&self, r: Room) -> Result<Personality> {
        let mut p = self.load_person(r.name())?;
        p.mood.decay(self.time()?);
        Ok(p)
    }
    pub fn simulation(&mut self, at: i64, kind: &str) -> Result<()> {
        self.db.tx(|| {
            self.record_simulation(at, kind)?;
            self.project("world")
        })
    }
    fn record_simulation(&self, at: i64, kind: &str) -> Result<()> {
        if !matches!(
            kind,
            "woke" | "choose_dev" | "other" | "bored" | "dev_pause" | "dev_end"
        ) {
            return Err("simulation".into());
        }
        let id = self.keys.mac(&format!("sim/{at}/{kind}"));
        if self.in_case("world", &id, kind)?.is_none() {
            self.add("world", &id, &id, kind, "SIM", "箱庭の行動", at)?;
        }
        Ok(())
    }
    /// 生活の観測と箱庭の進行位置を一括で保存。片方だけが書かれた日を作らない。
    pub fn commit_life(
        &mut self,
        state: &str,
        events: &[(i64, &str)],
        diary: &[(i64, String)],
    ) -> Result<()> {
        self.db.tx(|| {
            self.check_guard()?;
            let now = self.time()?;
            let mut woke = false;
            for &(at, kind) in events {
                if !(0..=now).contains(&at) {
                    return Err("future event".into());
                }
                self.record_simulation(at, kind)?;
                if kind == "woke" {
                    let id = self.keys.mac(&format!("sim/{at}/woke"));
                    if self.in_case("nemu", &id, "woke")?.is_none()
                        && self.db.one(
                            "SELECT EXISTS(SELECT 1 FROM tombstone WHERE id=?)",
                            &[&self.keys.mac(&format!("item/nemu/{id}/woke"))],
                        )? == "0"
                    {
                        self.add("nemu", &id, &id, "woke", "SIM", "箱庭で目を覚ました", at)?;
                        woke = true;
                    }
                }
            }
            for (at, line) in diary {
                if !(0..=now).contains(at) || line.len() > 2048 {
                    return Err("diary".into());
                }
                let source = self.keys.mac(&format!("diary/{at}/{line}"));
                if self.in_case("nemu", &source, "diary")?.is_some() {
                    continue;
                }
                if self.db.one(
                    "SELECT EXISTS(SELECT 1 FROM tombstone WHERE id=?)",
                    &[&self.keys.mac(&format!("item/nemu/{source}/diary"))],
                )? == "0"
                {
                    self.add("nemu", &source, &source, "diary", "SIM", line, *at)?;
                }
            }
            if woke || !diary.is_empty() {
                self.project("nemu")?;
            }
            if !events.is_empty() {
                self.project("world")?;
            }
            self.save_world(state)
        })
    }
}
