//! 箱庭のシミュレーション（ネムひとり分）。時計を 1 分ずつ進め、欲求に合わせて行動を選び、行動の終わりに出来事を起こす。
//! ここは計算だけ（ファイルも時計も触らない）。同じ状態から同じだけ進めれば、いつも同じ結果になる（乱数も状態に入れている）。
//!
//! - 欲求（0〜100。大きいほど満たしたい）：ドーパミン・空腹・眠気・承認欲求・課金欲・開発欲。時間で増え、行動で減る
//! - 行動：いちばん満たしたい欲求に合う行動を、点数で選ぶ（同じ点なら乱数で揺らす）
//! - 眠気は昼夜逆転（朝 3〜9 時に寝はじめると、昼の 11 時半〜14 時半まで寝る）
//! - おなかがすくと Uber を頼み、30〜50 分で届く（遅れる・違うものが来ることもある）
//! - マンネリ対策：同じ文を続けて使わない、日をまたいで続く数（ガチャの連敗・アプリの使う人の数）、
//!   たまにしか起きないこと（1 日 1 回あるかないか。全部出るまで同じものは出ない）
//! - 兄のネルカ・続きもの・行事・頭脳が書いた出来事は `nelka.rs`（#349）

use chrono::{Duration, NaiveDateTime, NaiveTime, Timelike};
use serde::{Deserialize, Serialize};

use super::catalog as c;
use super::nelka::{Nelka, Story};

/// ネムがしていること
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Act {
    Sleep,
    Shorts,
    Gacha,
    Fight,
    Dev,
    Anime,
    Eat,
    Laze,
    /// ネルカに連れられて出かけている（休みの日、#363）
    Outing,
}

/// 欲求（0〜100。大きいほど満たしたい）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Needs {
    pub dopamine: f32,
    pub hunger: f32,
    pub sleepy: f32,
    pub approval: f32,
    pub gacha: f32,
    pub dev: f32,
}

/// 頼んで、まだ届いていない Uber
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Order {
    pub food: String,
    pub arrive: NaiveDateTime,
    /// 遅れた分（分。0 なら遅れていない）
    pub late: i64,
    pub wrong: bool,
}

/// その日（起きてから寝るまで）の記録。寝るときに日記にまとめて書く
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Day {
    pub shorts_min: i64,
    pub gacha_yen: i64,
    pub fights_won: u32,
    pub fights_lost: u32,
    pub ubers: u32,
    pub dev_min: i64,
    /// ネルカと出かけた回数（#363）
    #[serde(default)]
    pub outings: u32,
}

/// 日をまたいで続くこと（毎日同じにならないように、前の日の続きがある）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Long {
    /// ガチャの連敗
    pub gacha_losses: u32,
    /// 個人開発のアプリを使っている人の数。毎日少しずつ増える
    pub app_users: i64,
    /// アプリの人数が増えたのを最後に数えた日
    pub users_day: Option<chrono::NaiveDate>,
    /// たまにしか起きないことで、もう出たもの（全部出たら空にする）
    pub rare_seen: Vec<String>,
    /// たまにしか起きないことが最後に起きた日
    pub rare_day: Option<chrono::NaiveDate>,
    /// 行事・祝日のことを書いた日
    pub event_day: Option<chrono::NaiveDate>,
    /// 終わった続きもの（しばらく同じものを始めない）
    pub stories_done: Vec<String>,
    /// 頭脳が書いた、まだ使っていない出来事
    pub generated: Vec<String>,
    /// 頭脳に出来事を書かせた日
    pub generated_day: Option<chrono::NaiveDate>,
}

impl Default for Long {
    fn default() -> Self {
        Self {
            gacha_losses: 0,
            app_users: 48_200,
            users_day: None,
            rare_seen: Vec::new(),
            rare_day: None,
            event_day: None,
            stories_done: Vec::new(),
            generated: Vec::new(),
            generated_day: None,
        }
    }
}

/// 起きたこと
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Happening {
    pub at: NaiveDateTime,
    /// ネムから見た文
    pub text: String,
    /// ネムの日記に書く（話のタネになる）なら true
    pub diary: bool,
    /// ネルカが絡む出来事なら、ネルカから見た文（ネルカの日記に書く、#358）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nelka: Option<String>,
    /// 共有の出来事ログに書く事実。なければ、ネムの日記に書くものを「ネム：」を付けて書く
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fact: Option<String>,
}

impl Happening {
    pub fn new(at: NaiveDateTime, text: String, diary: bool) -> Self {
        Self { at, text, diary, nelka: None, fact: None }
    }

    /// 共有の出来事ログに書く文。どちらの日記にも書かないものは None
    pub fn shared(&self) -> Option<String> {
        if !self.diary && self.nelka.is_none() {
            return None;
        }
        Some(self.fact.clone().unwrap_or_else(|| format!("ネム：{}", self.text)))
    }
}

/// 箱庭の状態。ファイル（`ドキュメント\NEMU\life\state.json`）にそのまま残す
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct State {
    /// ここまで進めた（PC の時計。ローカル時刻）
    pub clock: NaiveDateTime,
    pub act: Act,
    pub since: NaiveDateTime,
    pub until: NaiveDateTime,
    /// いまの眠りが、夜（朝）の本眠りなら true（寝落ち・昼寝なら false）
    #[serde(default)]
    pub main_sleep: bool,
    pub needs: Needs,
    pub order: Option<Order>,
    /// 寝ているあいだに置き配された食べもの（起きたら食べる）
    #[serde(default)]
    pub stash: Option<String>,
    #[serde(default)]
    pub day: Day,
    /// 最近使った出来事の文（同じ文を続けて使わない）
    #[serde(default)]
    pub recent: Vec<String>,
    /// 日をまたいで続くこと
    #[serde(default)]
    pub long: Long,
    /// 兄のネルカ
    #[serde(default)]
    pub nelka: Nelka,
    /// 進んでいる続きもの
    #[serde(default)]
    pub stories: Vec<Story>,
    pub rng: u64,
}

/// フロントエンドに渡す「いま何してる」
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct View {
    pub act: Act,
    pub label: &'static str,
    /// ネルカがいるところ
    pub nelka: &'static str,
    pub since: String,
    pub until: String,
    /// Uber を待っているなら、頼んだもの
    pub waiting: Option<String>,
}

/// 同じ出来事の文を続けて使わない数（ネルカの日記の分もあるので、2 日分くらい）
const RECENT_KEEP: usize = 40;

fn minutes(m: i64) -> Duration {
    Duration::minutes(m)
}

/// 乱数（splitmix64）。状態の `rng` を進めながら使う
fn next(seed: &mut u64) -> u64 {
    *seed = seed.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *seed;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

impl State {
    /// はじめて起動したとき：`start`（その日の 0 時）から過ごしていたことにする
    pub fn new(start: NaiveDateTime, seed: u64) -> Self {
        Self {
            clock: start,
            act: Act::Shorts,
            since: start,
            until: start + minutes(20),
            main_sleep: false,
            needs: Needs { dopamine: 40.0, hunger: 30.0, sleepy: 45.0, approval: 30.0, gacha: 30.0, dev: 40.0 },
            order: None,
            stash: None,
            day: Day::default(),
            recent: Vec::new(),
            long: Long::default(),
            nelka: Nelka::default(),
            stories: Vec::new(),
            rng: seed,
        }
    }

    fn unit(&mut self) -> f32 {
        (next(&mut self.rng) >> 40) as f32 / (1u64 << 24) as f32
    }

    /// `lo` 以上 `hi` 以下
    pub(super) fn range(&mut self, lo: i64, hi: i64) -> i64 {
        lo + (next(&mut self.rng) % ((hi - lo + 1) as u64)) as i64
    }

    pub(super) fn chance(&mut self, p: f32) -> bool {
        self.unit() < p
    }

    pub(super) fn pick<'a>(&mut self, list: &[&'a str]) -> &'a str {
        let i = (next(&mut self.rng) % list.len() as u64) as usize;
        list[i]
    }

    /// 出来事の文を選ぶ。最近使った文（`RECENT_KEEP` 個）は、ほかに選べるあいだは選ばない
    pub(super) fn fresh<'a>(&mut self, list: &[&'a str]) -> &'a str {
        let unused: Vec<&'a str> = list.iter().copied().filter(|t| !self.recent.iter().any(|r| r == t)).collect();
        let pick = if unused.is_empty() { self.pick(list) } else { self.pick(&unused) };
        self.recent.push(pick.to_string());
        let over = self.recent.len().saturating_sub(RECENT_KEEP);
        self.recent.drain(..over);
        pick
    }

    pub fn view(&self) -> View {
        View {
            act: self.act,
            label: c::act_label(self.act),
            nelka: self.nelka_label(),
            since: self.since.format("%Y-%m-%dT%H:%M").to_string(),
            until: self.until.format("%Y-%m-%dT%H:%M").to_string(),
            waiting: self.order.as_ref().map(|o| o.food.clone()),
        }
    }

    /// `to` まで 1 分ずつ進める。起きたことを古い順に返す
    pub fn advance(&mut self, to: NaiveDateTime) -> Vec<Happening> {
        let mut out = Vec::new();
        while self.clock + minutes(1) <= to {
            self.clock += minutes(1);
            self.tick(&mut out);
        }
        out
    }

    pub(super) fn say(&mut self, out: &mut Vec<Happening>, template: &str, diary: bool) {
        let text = self.fill(template);
        out.push(Happening::new(self.clock, text, diary));
    }

    /// ネルカも絡む出来事：`list` から選んだ文をネムの日記に、同じ番号のネルカの見方の文（`catalog::nelka_self`）を
    /// ネルカの日記に、`fact` を共有の出来事ログに書く。`{dish}` などは、3 つとも同じ言葉で埋める
    pub(super) fn say_both(&mut self, out: &mut Vec<Happening>, list: &[&str], fact: &str) {
        let t = self.fresh(list);
        let view = c::nelka_self(list, t).unwrap_or("");
        self.push_both(out, t, view, fact);
    }

    /// ネムの見方 `ours`・ネルカの見方 `theirs`（空なら書かない）・事実 `fact` を、同じ言葉で埋めて足す
    pub(super) fn push_both(&mut self, out: &mut Vec<Happening>, ours: &str, theirs: &str, fact: &str) {
        let [text, view, fact] = self.fill_all([ours, theirs, fact]);
        out.push(Happening { at: self.clock, text, diary: true, nelka: (!view.is_empty()).then_some(view), fact: Some(fact) });
    }

    /// いくつかの文の `{game}` などを、同じ言葉で埋める
    pub(super) fn fill_all<const N: usize>(&mut self, parts: [&str; N]) -> [String; N] {
        const SEP: char = '\u{1f}';
        let joined = parts.join(&SEP.to_string());
        let filled = self.fill(&joined);
        let mut pieces = filled.split(SEP).map(str::to_string);
        std::array::from_fn(|_| pieces.next().unwrap_or_default())
    }

    /// 文の `{game}` などを埋める
    pub(super) fn fill(&mut self, template: &str) -> String {
        let mut text = template.to_string();
        if text.contains("{game}") {
            let game = self.pick(c::GAMES);
            text = text.replace("{game}", game);
        }
        if text.contains("{fight}") {
            let fight = self.pick(c::FIGHTS);
            text = text.replace("{fight}", fight);
        }
        for (key, list) in [("{trend}", c::TRENDS), ("{snack}", c::SNACKS), ("{dish}", c::DISHES)] {
            if text.contains(key) {
                let word = self.pick(list);
                text = text.replace(key, word);
            }
        }
        if text.contains("{anime}") {
            let anime = self.pick(c::ANIMES);
            text = text.replace("{anime}", anime);
        }
        let spent = (self.clock - self.since).num_minutes();
        text = text.replace("{min}", &spent.to_string());
        text.replace("{app}", c::APP)
    }

    fn tick(&mut self, out: &mut Vec<Happening>) {
        let hour = self.clock.hour();
        let asleep = self.act == Act::Sleep;
        let h = 1.0 / 60.0;
        {
            let n = &mut self.needs;
            n.dopamine += 14.0 * h;
            n.hunger += if asleep { 3.0 } else { 9.0 } * h;
            // 夜中は眠気が早くたまる（昼夜逆転なので、眠くなるのは明け方）
            n.sleepy += if asleep {
                0.0
            } else if hour < 6 {
                12.0
            } else {
                6.0
            } * h;
            n.approval += 5.0 * h;
            n.gacha += 4.0 * h;
            n.dev += 5.0 * h;
            match self.act {
                Act::Sleep => n.sleepy -= 14.0 * h,
                Act::Shorts => n.dopamine -= 70.0 * h,
                Act::Fight => {
                    n.approval -= 60.0 * h;
                    n.dopamine -= 20.0 * h;
                }
                Act::Dev => n.dev -= 40.0 * h,
                Act::Anime => n.dopamine -= 35.0 * h,
                Act::Eat => n.hunger -= 300.0 * h,
                Act::Laze => n.dopamine -= 10.0 * h,
                Act::Outing => n.dopamine -= 25.0 * h,
                Act::Gacha => {}
            }
            for v in [&mut n.dopamine, &mut n.hunger, &mut n.sleepy, &mut n.approval, &mut n.gacha, &mut n.dev] {
                *v = v.clamp(0.0, 100.0);
            }
        }
        match self.act {
            Act::Shorts => self.day.shorts_min += 1,
            Act::Dev => self.day.dev_min += 1,
            _ => {}
        }

        // Uber が届いた
        if self.order.as_ref().is_some_and(|o| self.clock >= o.arrive) {
            let order = self.order.take().expect("直前に見た");
            self.day.ubers += 1;
            let food = order.food.clone();
            if self.act == Act::Outing {
                // 出かけているあいだに届いたら、ネルカも一緒なので、帰ってから食べる
                self.stash = Some(format!("置き配の{food}"));
                return;
            }
            self.hear(out, c::HEAR_UBER);
            let template = if asleep {
                self.stash = Some(format!("置き配の{food}"));
                self.fresh(c::UBER_ASLEEP)
            } else if order.wrong {
                self.fresh(c::UBER_WRONG)
            } else if order.late > 0 {
                self.fresh(c::UBER_LATE)
            } else {
                self.fresh(c::UBER_OK)
            };
            let text = template.replace("{food}", &food).replace("{min}", &order.late.to_string());
            out.push(Happening::new(self.clock, text, true));
            if !asleep {
                self.finish(out);
                self.start(Act::Eat, 0);
            }
            return;
        }

        // ネルカ（予定・帰ってきた話・ごはん・部屋に来る）
        self.nelka_tick(out);

        // おなかがすいたら Uber を頼む（起きているときだけ。ネルカがもうすぐごはんを作るなら、よほどでなければ我慢する）
        let wait_dinner = self.dinner_soon() && self.needs.hunger <= 90.0;
        if !asleep
            && self.act != Act::Outing
            && self.order.is_none()
            && self.stash.is_none()
            && self.act != Act::Eat
            && !wait_dinner
            && self.needs.hunger > 65.0
        {
            let food = self.pick(c::FOODS).to_string();
            let late = if self.chance(0.15) { self.range(20, 40) } else { 0 };
            let wrong = self.chance(0.08);
            let wait = self.range(30, 50) + late;
            self.order = Some(Order { food: food.clone(), arrive: self.clock + minutes(wait), late, wrong });
            out.push(Happening::new(self.clock, format!("Uber で{food}を頼んだ"), false));
        }

        // 日付が変わったら、アプリの使う人の数を進める
        self.count_users(out);

        // 眠すぎると、だらだらしているうちに寝落ちする
        if !asleep && self.needs.sleepy > 90.0 && matches!(self.act, Act::Shorts | Act::Anime | Act::Laze) && self.chance(0.03) {
            let doing = c::act_doing(self.act);
            let text = self.fresh(c::DOZE).replace("{act}", doing);
            let text = self.fill(&text);
            out.push(Happening::new(self.clock, text, true));
            self.blanket(out);
            self.start_sleep(out);
            return;
        }

        if self.clock >= self.until {
            self.finish(out);
            self.choose(out);
        }
    }

    /// いまの行動を終える：行動に合わせて出来事を起こす
    fn finish(&mut self, out: &mut Vec<Happening>) {
        let spent = (self.clock - self.since).num_minutes();
        // 出来事が起きるかのさいころ（match の条件の中では self を借りられないので、先に振る）
        let roll = self.unit();
        match self.act {
            Act::Sleep => {
                if self.main_sleep {
                    let text = format!("{} 時に起きた。完全に昼夜逆転", self.clock.hour());
                    out.push(Happening::new(self.clock, text, true));
                    self.on_wake(out);
                }
            }
            Act::Shorts if spent >= 60 => {
                let t = self.fresh(c::SHORTS_LONG);
                self.say(out, t, true);
            }
            Act::Gacha => {
                self.needs.gacha = 0.0;
                let win = self.chance(0.25);
                let yen = if win { self.range(1, 3) * 3000 } else { self.range(3, 10) * 3000 };
                self.day.gacha_yen += yen;
                let streak = self.long.gacha_losses;
                self.long.gacha_losses = if win { 0 } else { streak + 1 };
                let list = match (win, streak >= 3) {
                    (true, true) => c::GACHA_COMEBACK,
                    (true, false) => c::GACHA_WIN,
                    _ => c::GACHA_LOSS,
                };
                let t = self.fresh(list);
                let t = t.replace("{yen}", &yen_text(yen)).replace("{streak}", &streak.to_string());
                self.needs.dopamine = if win { 0.0 } else { self.needs.dopamine };
                self.say(out, &t, true);
                self.hear(out, if win { c::HEAR_GACHA_WIN } else { c::HEAR_GACHA_LOSS });
            }
            Act::Fight => {
                let t = if roll < 0.45 {
                    self.day.fights_won += 1;
                    self.fresh(c::FIGHT_WIN)
                } else if roll < 0.85 {
                    self.day.fights_lost += 1;
                    self.hear(out, c::HEAR_FIGHT_LOSS);
                    self.fresh(c::FIGHT_LOSS)
                } else {
                    self.needs.approval = 0.0;
                    self.fresh(c::FIGHT_BUZZ)
                };
                let diary = self.chance(0.7);
                self.say(out, t, diary);
            }
            Act::Dev if roll < 0.5 => {
                let t = self.fresh(c::DEV);
                self.say(out, t, true);
                if spent >= 120 {
                    self.hear(out, c::HEAR_DEV);
                }
            }
            Act::Outing => self.outing_back(out),
            Act::Anime if roll < 0.3 => {
                let t = self.fresh(c::ANIME);
                self.say(out, t, true);
            }
            Act::Laze if roll < 0.25 => {
                let t = self.fresh(c::LAZE);
                self.say(out, t, true);
            }
            _ => {}
        }
    }

    /// 次の行動を選ぶ
    fn choose(&mut self, out: &mut Vec<Happening>) {
        if self.stash.is_some() {
            let food = self.stash.take().expect("直前に見た");
            out.push(Happening::new(self.clock, format!("{food}を食べる"), false));
            self.start(Act::Eat, 0);
            return;
        }
        // 続きものの次の段・頭脳が書いた出来事
        self.story_tick(out);
        // たまにしか起きないこと（その日まだ起きていなければ、行動の切り替わりごとに 4%）
        if self.long.rare_day != Some(self.clock.date()) && self.chance(0.04) {
            self.rare(out);
        }
        let hour = self.clock.hour();
        let n = self.needs.clone();
        // 眠気の重み：明け方ほど寝たい、夕方〜夜はまだ寝たくない
        let night = match hour {
            1..=2 => 0.9,
            3..=9 => 1.6,
            10..=13 => 1.0,
            14..=23 => 0.2,
            _ => 0.6,
        };
        let late_night_dev = if (4..22).contains(&hour) { 1.0 } else { 1.3 };
        let mut scores = [
            // 明け方の本眠りは眠気 55 から、それ以外（昼寝・仮眠）は 75 から
            (Act::Sleep, if n.sleepy > if (1..10).contains(&hour) { 55.0 } else { 75.0 } { n.sleepy * night } else { 0.0 }),
            (Act::Shorts, n.dopamine * 1.3),
            (Act::Gacha, if n.gacha > 50.0 { n.gacha } else { 0.0 }),
            (Act::Fight, n.approval),
            (Act::Dev, n.dev * 1.1 * late_night_dev),
            (Act::Anime, n.dopamine * 0.8),
            (Act::Laze, 25.0),
        ];
        for (act, score) in scores.iter_mut() {
            if *act == self.act {
                *score *= 0.5;
            }
            *score += self.unit() * 15.0;
        }
        let best = scores.iter().cloned().fold((Act::Laze, f32::MIN), |a, b| if b.1 > a.1 { b } else { a }).0;
        if best == Act::Sleep {
            self.start_sleep(out);
        } else {
            self.start(best, 0);
        }
    }

    /// たまにしか起きないことを 1 つ起こす。全部出るまで同じものは出さない
    fn rare(&mut self, out: &mut Vec<Happening>) {
        if self.long.rare_seen.len() >= c::RARE.len() {
            self.long.rare_seen.clear();
        }
        let unseen: Vec<&str> = c::RARE.iter().copied().filter(|t| !self.long.rare_seen.iter().any(|s| s == t)).collect();
        let t = self.pick(&unseen);
        self.long.rare_seen.push(t.to_string());
        self.long.rare_day = Some(self.clock.date());
        // 外に出たときのひとことは、その日の季節・天気と、昼か夜かで選ぶ
        let today = super::calendar::today(self.clock.date());
        let feel = self.pick(c::outside_feel(today.season, today.weather, self.clock.hour()));
        let t = t.replace("{outside}", feel);
        self.say(out, &t, true);
    }

    /// 日付が変わったら、アプリの使う人を増やす（たまに減る）。1000 人ごとのきりのいい数を超えたら日記に書く
    fn count_users(&mut self, out: &mut Vec<Happening>) {
        let today = self.clock.date();
        if self.long.users_day == Some(today) {
            return;
        }
        let first = self.long.users_day.is_none();
        self.long.users_day = Some(today);
        if first {
            return;
        }
        let before = self.long.app_users;
        let change = if self.chance(0.15) { -self.range(20, 120) } else { self.range(80, 400) };
        self.long.app_users = (before + change).max(0);
        let mark = self.long.app_users / 1000 * 1000;
        if mark > before {
            let t = self.fresh(c::APP_USERS).replace("{users}", &ja_num(mark));
            self.say(out, &t, true);
        }
    }

    pub(super) fn start(&mut self, act: Act, length: i64) {
        let length = if length > 0 {
            length
        } else {
            match act {
                Act::Shorts if self.needs.dopamine > 80.0 => self.range(60, 150),
                Act::Shorts => self.range(10, 40),
                Act::Gacha => self.range(5, 15),
                Act::Fight => self.range(20, 60),
                Act::Dev => self.range(60, 180),
                Act::Anime => self.range(40, 150),
                Act::Eat => self.range(15, 25),
                Act::Laze => self.range(10, 30),
                Act::Sleep => self.range(30, 90),
                Act::Outing => self.range(150, 270),
            }
        };
        self.act = act;
        self.since = self.clock;
        self.until = self.clock + minutes(length);
        if act != Act::Sleep {
            self.main_sleep = false;
        }
    }

    /// 寝る。明け方なら本眠り（昼まで）、それ以外は寝落ち・昼寝（30〜90 分）
    fn start_sleep(&mut self, out: &mut Vec<Happening>) {
        let hour = self.clock.hour();
        if (1..10).contains(&hour) {
            let wake_min = self.range(11 * 60 + 30, 14 * 60 + 30);
            let wake = NaiveTime::from_hms_opt((wake_min / 60) as u32, (wake_min % 60) as u32, 0).expect("0〜23 時");
            let wake = self.clock.date().and_time(wake);
            let length = (wake - self.clock).num_minutes().max(60);
            // その日のまとめを日記に書いて、次の日の記録を始める
            if let Some(summary) = summary(&self.day) {
                out.push(Happening::new(self.clock, summary, true));
            }
            self.day = Day::default();
            self.start(Act::Sleep, length);
            self.main_sleep = true;
        } else {
            self.start(Act::Sleep, 0);
        }
    }
}

/// 「1万8000」の形
fn ja_num(n: i64) -> String {
    let (man, rest) = (n / 10_000, n % 10_000);
    match (man, rest) {
        (0, _) => format!("{rest}"),
        (_, 0) => format!("{man}万"),
        _ => format!("{man}万{rest}"),
    }
}

/// 「1万8000円」の形
fn yen_text(yen: i64) -> String {
    format!("{}円", ja_num(yen))
}

fn hm(min: i64) -> String {
    if min >= 60 {
        format!("{} 時間 {} 分", min / 60, min % 60)
    } else {
        format!("{min} 分")
    }
}

/// その日のまとめ（寝るときに日記に書く）。何もしていなければ None
fn summary(day: &Day) -> Option<String> {
    let mut parts = Vec::new();
    if day.shorts_min > 0 {
        parts.push(format!("ショート {}", hm(day.shorts_min)));
    }
    if day.gacha_yen > 0 {
        parts.push(format!("ガチャに {}", yen_text(day.gacha_yen)));
    }
    if day.fights_won + day.fights_lost > 0 {
        parts.push(format!("レスバ {} 勝 {} 敗", day.fights_won, day.fights_lost));
    }
    if day.ubers > 0 {
        parts.push(format!("Uber {} 回", day.ubers));
    }
    if day.outings > 0 {
        parts.push(format!("ネルカと外出 {} 回", day.outings));
    }
    if day.dev_min > 0 {
        parts.push(format!("開発 {}", hm(day.dev_min)));
    }
    (!parts.is_empty()).then(|| format!("寝る。今日のまとめ：{}", parts.join("、")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(day: u32, h: u32, m: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, day).unwrap().and_hms_opt(h, m, 0).unwrap()
    }

    #[test]
    fn same_state_same_life() {
        let mut a = State::new(at(9, 0, 0), 42);
        let mut b = State::new(at(9, 0, 0), 42);
        assert_eq!(a.advance(at(11, 0, 0)), b.advance(at(11, 0, 0)));
        // 途中で区切って進めても同じ（アプリを閉じて開き直しても、同じ暮らしになる）
        let mut c = State::new(at(9, 0, 0), 42);
        let mut split = c.advance(at(9, 13, 37));
        split.extend(c.advance(at(11, 0, 0)));
        let mut d = State::new(at(9, 0, 0), 42);
        assert_eq!(split, d.advance(at(11, 0, 0)));
    }

    #[test]
    fn lives_like_nemu() {
        for seed in 1..=20 {
            let mut s = State::new(at(1, 0, 0), seed);
            let mut asleep_morning = 0;
            let mut morning = 0;
            let mut asleep_evening = 0;
            let mut evening = 0;
            let mut all = Vec::new();
            for step in 0..(7 * 24 * 60) {
                all.extend(s.advance(at(1, 0, 0) + minutes(step + 1)));
                let hour = s.clock.hour();
                if (6..11).contains(&hour) {
                    morning += 1;
                    asleep_morning += (s.act == Act::Sleep) as i32;
                }
                if (17..23).contains(&hour) {
                    evening += 1;
                    asleep_evening += (s.act == Act::Sleep) as i32;
                }
            }
            // 昼夜逆転：朝はほぼ寝ていて、夜はほぼ起きている
            assert!(asleep_morning * 10 > morning * 8, "seed {seed}: 朝に寝ている割合 {asleep_morning}/{morning}");
            assert!(asleep_evening * 10 < evening, "seed {seed}: 夜に寝ている割合 {asleep_evening}/{evening}");
            // 日記に書くのは 1 日 5〜30 行くらい（話のタネだけ。日記を埋めない）
            let diary = all.iter().filter(|h| h.diary).count() / 7;
            assert!((5..=30).contains(&diary), "seed {seed}: 日記 1 日 {diary} 行");
            // 1 日に 2 回は Uber が来て、ガチャとレスバもする
            let count = |word: &str| all.iter().filter(|h| h.diary && h.text.contains(word)).count();
            assert!(count("Uber") + count("置き配") >= 2 * 7, "seed {seed}: Uber {}", count("Uber"));
            assert!(count("ガチャ") + count("10 連") + count("天井") + count("単発") + count("ピックアップ") >= 4, "seed {seed}");
            assert!(count("X ") >= 4, "seed {seed}: レスバ {}", count("X "));
            assert!(count("今日のまとめ") >= 6, "seed {seed}: まとめ {}", count("今日のまとめ"));
            // 埋め忘れの {…} が残っていない
            assert!(all.iter().all(|h| !h.text.contains('{')), "seed {seed}: {:?}", all.iter().find(|h| h.text.contains('{')));
        }
    }

    /// `text` が、たまにしか起きないことの `rare` を埋めた文か（`{outside}` は季節で変わるので、その前だけ比べる）
    fn is_rare(rare: &str, text: &str) -> bool {
        let rare = rare.replace("{app}", c::APP);
        match rare.split_once("{outside}") {
            Some((head, _)) => text.starts_with(head),
            None => rare == text,
        }
    }

    #[test]
    fn stays_fresh() {
        let mut s = State::new(at(1, 0, 0), 7);
        let all: Vec<Happening> = s.advance(at(1, 0, 0) + Duration::days(30)).into_iter().filter(|h| h.diary).collect();
        let rares: Vec<&str> = all.iter().map(|h| h.text.as_str()).filter(|t| c::RARE.iter().any(|r| is_rare(r, t))).collect();
        // たまにしか起きないことは、30 日で何回か起きて、全部出るまで同じものは出ない
        assert!((3..=20).contains(&rares.len()), "たまに起きること {} 回", rares.len());
        let first: Vec<&str> = rares.iter().copied().take(c::RARE.len()).collect();
        let mut uniq = first.clone();
        uniq.sort();
        uniq.dedup();
        assert_eq!(uniq.len(), first.len(), "{first:?}");
        // 1 日に 2 回以上は起きない
        let mut days: Vec<_> = all.iter().filter(|h| rares.contains(&h.text.as_str())).map(|h| h.at.date()).collect();
        let n = days.len();
        days.dedup();
        assert_eq!(days.len(), n);
        // アプリの使う人の数が増えて、きりのいい数を何度か日記に書く
        assert!(s.long.app_users > Long::default().app_users);
        assert!(all.iter().filter(|h| h.text.contains("人を超えた") || h.text.contains("人に使われてる")).count() >= 2);
        // 同じ文が続かない：となりの 2 行がまったく同じことはない
        assert!(all.windows(2).all(|w| w[0].text != w[1].text || w[0].text.starts_with("寝る")));
    }

    #[test]
    fn nelka_brings_the_outside() {
        // 12/14（月）から 2 週間。平日は学校、12/24・25 は行事、12/25 から冬休み
        let start = at(14, 0, 0);
        let mut s = State::new(start, 3);
        let all: Vec<Happening> = s.advance(start + Duration::days(14)).into_iter().filter(|h| h.diary).collect();
        let has = |word: &str| all.iter().filter(|h| h.text.contains(word)).count();
        let text = |list: &[&str]| {
            all.iter().filter(|h| list.iter().any(|t| t.split('{').next().is_some_and(|head| h.text.starts_with(head)))).count()
        };
        // ネルカが出てくる出来事が毎日のようにある
        assert!(has("ネルカ") >= 14, "ネルカ {} 回", has("ネルカ"));
        // 外の出来事（学校・友だち・買い物・近所・天気）を持ち込む
        let outside = text(c::NELKA_SCHOOL)
            + text(c::NELKA_FRIENDS)
            + text(c::NELKA_SHOPPING)
            + text(c::NELKA_TOWN)
            + text(c::NELKA_RAIN)
            + text(c::NELKA_SNOW);
        assert!(outside >= 5, "外の出来事 {outside} 回");
        // ごはんを作ってくれる
        assert!(text(c::NELKA_COOK) + text(c::NELKA_COOK_TWICE) >= 3, "ごはん");
        // 行事と冬休み
        assert!(has("クリスマス") >= 1 && has("冬休み") >= 1, "行事");
        // 続きものが少なくとも 1 つ進む
        assert!(!s.long.stories_done.is_empty() || !s.stories.is_empty() && s.stories.iter().any(|st| st.step > 0), "続きもの");
        assert!(all.iter().all(|h| !h.text.contains('{')), "{:?}", all.iter().find(|h| h.text.contains('{')));
    }

    #[test]
    fn nelka_takes_nemu_out_and_writes_a_full_diary() {
        // 12/1（火）から 2 週間（土日が 4 日）を、5 通りの乱数で
        let start = at(1, 0, 0);
        let mut outings = 0;
        for seed in 1..=5 {
            let mut s = State::new(start, seed);
            let all = s.advance(start + Duration::days(14));
            // ネルカの日記は、1 日に 6 行以上（起きた・学校や休みの日・家事・ごはん・寝る前など）
            let nelka = all.iter().filter(|h| h.nelka.is_some()).count() / 14;
            let nemu = all.iter().filter(|h| h.diary).count() / 14;
            assert!(nelka >= 6, "seed {seed}: ネルカの日記 1 日 {nelka} 行（ネムは {nemu} 行）");
            // お出かけは休みの日だけ。行き先の文が 2 人の日記と共有のログに出る
            let went: Vec<&Happening> =
                all.iter().filter(|h| h.fact.as_deref().is_some_and(|f| f.ends_with("に連れ出した"))).collect();
            for h in &went {
                assert!(!super::super::calendar::today(h.at.date()).school, "seed {seed}: 学校の日に出かけた {}", h.at);
                assert!(h.diary && h.nelka.is_some(), "seed {seed}");
            }
            let back = all.iter().filter(|h| h.fact.as_deref().is_some_and(|f| f.ends_with("から帰ってきた"))).count();
            assert!(back + 1 >= went.len(), "seed {seed}: 出かけて {} 回、帰って {back} 回", went.len());
            outings += went.len();
            assert!(all.iter().all(|h| !h.text.contains('{') && !h.nelka.as_deref().unwrap_or("").contains('{')));
        }
        assert!(outings >= 5, "5 通り × 2 週間で、お出かけ {outings} 回");
    }

    #[test]
    fn lines_fit_the_season() {
        // 12 月と 8 月に 30 日ずつ。季節に合わない言葉が日記に出ない
        for (month, wrong) in [(12, ["日差しで溶け", "セミ", "暑", "桜"]), (8, ["雪", "寒すぎ", "息が白", "冬だった"])]
        {
            let start = NaiveDate::from_ymd_opt(2026, month, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
            for seed in 1..=3 {
                let mut s = State::new(start, seed);
                for h in s.advance(start + Duration::days(30)) {
                    for text in [Some(h.text.as_str()), h.nelka.as_deref()].into_iter().flatten() {
                        assert!(!wrong.iter().any(|w| text.contains(w)), "{month} 月 {}: {text}", h.at);
                    }
                }
            }
        }
        // 外に出たときのひとことは、冬の夜なら寒い
        let feel = c::outside_feel("冬", super::super::calendar::Weather::Sunny, 18);
        assert!(feel.iter().all(|t| !t.contains("日差し")));
    }

    #[test]
    fn generated_events_are_used() {
        let start = at(1, 0, 0);
        let mut s = State::new(start, 5);
        s.long.generated = vec!["ネルカが学校で拾った猫の話をしてきた".to_string(), "ガチャの夢を見た".to_string()];
        let all = s.advance(start + Duration::days(3));
        assert!(all.iter().any(|h| h.diary && h.text == "ネルカが学校で拾った猫の話をしてきた"));
    }

    #[test]
    fn summary_reads_well() {
        let day = Day { shorts_min: 192, gacha_yen: 24000, fights_won: 2, fights_lost: 1, ubers: 3, dev_min: 45, outings: 1 };
        assert_eq!(
            summary(&day).unwrap(),
            "寝る。今日のまとめ：ショート 3 時間 12 分、ガチャに 2万4000円、レスバ 2 勝 1 敗、Uber 3 回、ネルカと外出 1 回、開発 45 分"
        );
        assert_eq!(summary(&Day::default()), None);
    }
}

/// 3 日分の暮らしを表示する（日記に書く行と、行動の切り替わり）。
/// `cargo test print_three_days -- --ignored --nocapture`。言葉や点数を変えたら、これで読んで確かめる
#[cfg(test)]
mod print {
    use super::*;
    use chrono::NaiveDate;

    #[test]
    #[ignore]
    fn print_three_days() {
        let start = NaiveDate::from_ymd_opt(2026, 12, 1).unwrap().and_hms_opt(0, 0, 0).unwrap();
        let mut s = State::new(start, 12);
        let (mut act, mut since) = (s.act, s.clock);
        for step in 0..(3 * 24 * 60) {
            for h in s.advance(start + minutes(step + 1)) {
                if h.diary {
                    println!("    日記 {} {}", h.at.format("%d日 %H:%M"), h.text);
                }
                if let Some(view) = &h.nelka {
                    println!("    ネルカの日記 {} {view}", h.at.format("%d日 %H:%M"));
                }
                if let Some(fact) = h.shared() {
                    println!("    共有 {} {fact}", h.at.format("%d日 %H:%M"));
                }
            }
            if s.act != act {
                println!("{} {}（{} 分）", since.format("%d日 %H:%M"), c::act_label(act), (s.clock - since).num_minutes());
                (act, since) = (s.act, s.clock);
            }
        }
    }
}
