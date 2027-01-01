//! 兄のネルカと、日ごとに変わる出来事（#349）。
//!
//! - ネルカ：その日の予定（平日は学校、休日はたまに外出、夕方にごはん、夜に寝る）で動く。外であったことを持ち帰り、
//!   ネムの部屋に来たときに話す。来たときは、ネムのしていることに合わせて掛け合う。ネルカのごはんの日は、ネムは Uber を我慢する
//! - 休みの日は、半分くらいネムを外へ連れ出す（寝ていたら起こす。断られたら一人で行く）。行き先は天気で選ぶ（#363）
//! - ネルカの 1 日（起きた・昼休み・勉強・家事・休みの日・寝る前の振り返り）と、隣の部屋から聞こえたネムの様子は、
//!   ネルカの日記にだけ書く（#363）
//! - 続きもの：数日かけて進む話（`STORIES`）。1 日 1 回、起きたときに始まることがある
//! - カレンダー：行事・祝日・学校の長期休みの日は、起きたときにその日のことを書く（`calendar.rs`）
//! - 頭脳が書いた出来事：`mod.rs` が 1 日 1 回、頭脳に書かせて `long.generated` に入れる。ここでは、ときどき 1 つずつ使う
//!
//! 文はネムから見た文にする（ネムの日記に書く）。ネルカが絡む出来事は、同じ出来事をネルカから見た文（`catalog::nelka_self`）も
//! ネルカの日記に書き、事実を共有の出来事ログに書く（#358）。

use chrono::{Duration, NaiveDate, NaiveDateTime, NaiveTime, Timelike};
use serde::{Deserialize, Serialize};

use super::calendar::{self, Weather};
use super::catalog as c;
use super::sim::{Act, Happening, State};

/// ネルカがいるところ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Where {
    Asleep,
    Home,
    School,
    /// 外出（`Slot::why` が、友だち・買い物・近所）
    Out,
}

/// 予定の 1 区切り：`from` から次の区切りまで、`at` にいる
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Slot {
    pub from: NaiveDateTime,
    pub at: Where,
    /// 外出の中身（friends・shopping・town）
    #[serde(default)]
    pub why: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Nelka {
    /// いまいるところ（予定から決まる）
    pub at: Option<Where>,
    /// 今日の予定
    pub plan: Vec<Slot>,
    pub plan_day: Option<NaiveDate>,
    /// ごはんを作る時刻（作らない日は None）
    pub cook_at: Option<NaiveDateTime>,
    pub cooked_day: Option<NaiveDate>,
    /// 外から持ち帰って、まだネムに話していないこと
    pub tales: Vec<String>,
    pub visits: u32,
    pub next_visit: Option<NaiveDateTime>,
    /// 風邪で休む最後の日
    pub sick_until: Option<NaiveDate>,
    /// 休みの日に、ネムを連れ出す時刻（#363）
    #[serde(default)]
    pub outing: Option<NaiveDateTime>,
    /// 連れ出す行き先（`catalog::OUTINGS` の名前）
    #[serde(default)]
    pub place: String,
    /// 出先の出来事を書く時刻
    #[serde(default)]
    pub outing_mid: Option<NaiveDateTime>,
    /// 今日、ネルカの日記に書くこと（時刻と中身）
    #[serde(default)]
    pub beats: Vec<(NaiveDateTime, Beat)>,
}

/// ネルカの 1 日のうち、日記に書くこと（#363）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Beat {
    /// 学校の昼休み
    Lunch,
    /// 帰ってからの勉強
    Study,
    /// 家事
    Chores,
    /// 休みの日の家での過ごし方
    Holiday,
}

/// 続きもの（数日かけて進む話）の、いま進んでいるところ
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Story {
    pub id: String,
    pub step: usize,
    /// 次の段が起きる日（この日以降、起きているときに）
    pub next: NaiveDate,
    /// 話の中で同じゲーム・同じお題を使う
    pub game: String,
    pub fight: String,
}

struct StoryDef {
    id: &'static str,
    /// ネルカが家にいるときだけ進む
    nelka: bool,
    /// ネルカの学校がある日だけ始まる
    school: bool,
    /// （前の段からの日数, 文）。最初の段の日数は使わない
    steps: &'static [(i64, &'static [&'static str])],
}

const STORIES: &[StoryDef] = &[
    StoryDef {
        id: "app_update",
        nelka: false,
        school: false,
        steps: &[
            (0, &["{app}の大型アップデートを思いついた。今度こそ神アプデ"]),
            (1, &["{app}のアプデ、半分できた。残りの半分が本番"]),
            (1, &["{app}の大型アップデートを出した。通知が鳴りやまない"]),
            (
                1,
                &[
                    "アプデした{app}、レビューが荒れてる。「前の方がよかった」。知ってた",
                    "アプデした{app}、レビューで褒められてる。泣いた",
                ],
            ),
            (2, &["{app}のアプデ騒ぎが落ち着いた。しばらく寝かせる"]),
        ],
    },
    StoryDef {
        id: "gacha_event",
        nelka: false,
        school: false,
        steps: &[
            (0, &["{game}で新イベントが始まった。限定キャラが性癖に刺さる"]),
            (1, &["{game}のイベント周回。スタミナが溶ける"]),
            (2, &["{game}のイベント最終日。天井まで回すか 3 時間悩んだ"]),
            (0, &["{game}の限定、結局天井。後悔はしてない（してる）", "{game}の限定、悩んでたら単発で来た。悩んだ時間を返して"]),
        ],
    },
    StoryDef {
        id: "rival",
        nelka: false,
        school: false,
        steps: &[
            (0, &["X でいつもの宿敵と「{fight}」で再戦。決着つかず"]),
            (2, &["宿敵が引用で煽ってきた。寝ないで返した"]),
            (2, &["宿敵と DM で話したら、案外いいやつだった。でもレスバはやめない"]),
        ],
    },
    StoryDef {
        id: "nelka_test",
        nelka: true,
        school: true,
        steps: &[
            (0, &["ネルカがテスト期間に入った。リビングでずっと勉強してる"]),
            (1, &["ネルカに「テスト中だから静かにしろ」って言われた。ガチャの音を消した"]),
            (2, &["ネルカのテストが終わった。ぐったりしてる"]),
            (2, &["ネルカ、テストで学年 {rank} 位だったらしい。お祝いにプリンをおごってくれた。おごられる側おかしくない？"]),
        ],
    },
    StoryDef {
        id: "nelka_festival",
        nelka: true,
        school: true,
        steps: &[
            (0, &["ネルカの学校で文化祭の準備が始まった。帰りが遅い"]),
            (2, &["ネルカに文化祭に来いって言われた。外に出る気はない"]),
            (2, &["文化祭の日。ネルカがクラスの出し物のたこ焼きを持って帰ってきてくれた"]),
            (1, &["文化祭の片づけでネルカがぐったり。今日はネムが Uber でネルカの分も頼んだ"]),
        ],
    },
    StoryDef {
        id: "nelka_cold",
        nelka: true,
        school: false,
        steps: &[
            (0, &["ネルカが風邪をひいた。めずらしく弱ってる"]),
            (1, &["ネムがはじめてネルカの分の Uber を頼んだ。おかゆ。えらい"]),
            (1, &["ネルカの風邪が治った。「ありがとな」って言われた。照れた"]),
        ],
    },
    StoryDef {
        id: "room_cleanup",
        nelka: true,
        school: false,
        steps: &[
            (0, &["ネルカが「この部屋を片づける」と宣言した"]),
            (1, &["ネルカがネムの部屋の段ボールを半分片づけた。なくしたイヤホンと、未開封のフィギュアが出てきた"]),
            (3, &["片づけた部屋が、もう元に戻りつつある。ネルカがため息をついてた"]),
        ],
    },
    StoryDef {
        id: "go_outside",
        nelka: true,
        school: false,
        steps: &[
            (0, &["ネルカに誘われて、こんどコンビニまで一緒に行く約束をしてしまった"]),
            (3, &["約束の日。ネルカとコンビニまで行った。往復 10 分で HP がゼロ"]),
        ],
    },
];

/// 持ち帰った話の、ネムの見方とネルカの見方の区切り（`Nelka::tales`）
const TALE_SEP: char = '\u{1f}';

/// 同時に進める続きものの数
const STORIES_MAX: usize = 2;
/// 終わった続きものを、もう一度始めないあいだ（終わった順に、この数まで覚えておく）
const STORIES_REST: usize = 4;
/// 1 日にネルカが部屋に来る回数の上限
const VISITS_MAX: u32 = 3;
/// ネムと一緒に出かけたときの外出の中身（`Slot::why`）
const WITH_NEMU: &str = "with_nemu";

fn at(date: NaiveDate, minutes: i64) -> NaiveDateTime {
    date.and_time(NaiveTime::MIN) + Duration::minutes(minutes)
}

impl State {
    /// ネルカがいるところ（フロントエンドに渡す）
    pub fn nelka_label(&self) -> &'static str {
        match self.nelka.at {
            Some(Where::Asleep) => "寝てる",
            Some(Where::Home) => "家にいる",
            Some(Where::School) => "学校",
            Some(Where::Out) => "出かけてる",
            None => "家にいる",
        }
    }

    /// 1 分ごと：ネルカの予定を進め、帰ってきた・寝る・ごはん・部屋に来る、を起こす
    pub(super) fn nelka_tick(&mut self, out: &mut Vec<Happening>) {
        let today = self.clock.date();
        if self.nelka.plan_day != Some(today) {
            self.make_plan(today);
        }
        let slot = self.nelka.plan.iter().rev().find(|s| s.from <= self.clock).cloned();
        let now_at = slot.as_ref().map_or(Where::Asleep, |s| s.at);
        let before = self.nelka.at;
        if before != Some(now_at) {
            self.nelka.at = Some(now_at);
            match (before, now_at) {
                (Some(Where::Asleep), Where::Home) => self.nelka_morning(out),
                (Some(Where::School), Where::Home) => self.bring_tale(out, "school"),
                (Some(Where::Out), Where::Home) => {
                    let why =
                        self.nelka.plan.iter().rev().find(|s| s.at == Where::Out && s.from < self.clock).map(|s| s.why.clone());
                    // ネムと一緒に出かけたときは、話すことはない（帰ってきたことは `outing_back` で書く）
                    if why.as_deref() != Some(WITH_NEMU) {
                        self.bring_tale(out, why.as_deref().unwrap_or("town"));
                    }
                }
                (Some(Where::Home), Where::Asleep) => {
                    if self.act != Act::Sleep && self.chance(0.5) {
                        self.say_both(out, c::NELKA_GOODNIGHT, "ネルカがネムにおやすみを言って寝た");
                    }
                    self.nelka_night(out);
                }
                _ => {}
            }
        }
        // 出先の出来事
        if self.act == Act::Outing && self.nelka.outing_mid.is_some_and(|t| self.clock >= t) {
            self.nelka.outing_mid = None;
            self.outing_there(out);
        }
        // ネルカの 1 日（昼休み・勉強・家事・休みの日）
        while let Some(i) = self.nelka.beats.iter().position(|(t, _)| *t <= self.clock) {
            let (_, beat) = self.nelka.beats.remove(i);
            self.beat(out, beat);
        }
        let home = self.nelka.at == Some(Where::Home);
        // 休みの日に、ネムを連れ出す
        if home && self.nelka.outing.is_some_and(|t| self.clock >= t) {
            self.outing_start(out);
            return;
        }
        // ごはん
        if home && self.nelka.cooked_day != Some(today) && self.nelka.cook_at.is_some_and(|t| self.clock >= t) {
            self.nelka.cooked_day = Some(today);
            let dish = self.pick(c::DISHES);
            if self.act == Act::Sleep {
                // 寝ていたら、起きてから食べる（ネルカの日記と共有のログには、作ったことだけ書く）
                self.stash = Some(format!("ネルカが作ってくれた{dish}"));
                out.push(Happening {
                    nelka: Some(format!("{dish}を作った。ネムは寝てたので、ラップして置いておいた")),
                    fact: Some(format!("ネルカが{dish}を作った。ネムは寝ていた")),
                    ..Happening::new(self.clock, format!("ネルカが{dish}を作った（ネムは寝てた）"), false)
                });
            } else {
                let (list, fact) = if self.order.is_some() {
                    (c::NELKA_COOK_TWICE, "ネルカが{dish}を作った。ネムは Uber も頼んでいて、両方食べた")
                } else {
                    (c::NELKA_COOK, "ネルカが{dish}を作って、ネムと食べた")
                };
                let t = self.fresh(list);
                let view = c::nelka_self(list, t).unwrap_or("");
                self.push_both(out, &t.replace("{dish}", dish), &view.replace("{dish}", dish), &fact.replace("{dish}", dish));
                self.needs.hunger = 0.0;
                self.start(Act::Eat, 0);
            }
            return;
        }
        // 部屋に来る
        let can_visit = home
            && self.act != Act::Sleep
            && self.nelka.visits < VISITS_MAX
            && self.nelka.next_visit.is_none_or(|t| self.clock >= t);
        if can_visit && self.chance(if self.nelka.tales.is_empty() { 0.006 } else { 0.03 }) {
            self.visit(out);
        }
    }

    /// その日の予定を立てる
    fn make_plan(&mut self, date: NaiveDate) {
        let today = calendar::today(date);
        let n = &mut self.nelka;
        n.plan_day = Some(date);
        n.visits = 0;
        n.next_visit = None;
        n.plan.clear();
        n.cook_at = None;
        n.outing = None;
        n.outing_mid = None;
        n.beats.clear();
        let sick = n.sick_until.is_some_and(|d| d >= date);
        let mut beats = Vec::new();
        let mut outing = None;
        let mut plan = vec![Slot { from: at(date, 0), at: Where::Asleep, why: String::new() }];
        let mut cook = None;
        if sick {
            plan.push(Slot { from: at(date, self.range(9 * 60, 11 * 60)), at: Where::Home, why: String::new() });
            plan.push(Slot { from: at(date, 22 * 60), at: Where::Asleep, why: String::new() });
        } else {
            // 休みの日は、半分くらいネムを連れ出す。連れ出さない日は、半分くらい一人で出かける
            let with_nemu = !today.school && self.chance(0.5);
            let (wake, alone) = if today.school {
                (self.range(6 * 60 + 30, 7 * 60), None)
            } else {
                let out = (!with_nemu && self.chance(0.55)).then(|| self.pick(&["friends", "shopping", "town"]).to_string());
                (self.range(8 * 60, 10 * 60), out)
            };
            if with_nemu {
                // 雨と雪の日は、屋根の下の行き先だけ
                let wet = matches!(today.weather, Weather::Rain | Weather::Snow);
                let places: Vec<&str> = c::OUTINGS.iter().filter(|o| o.1 || !wet).map(|o| o.0).collect();
                let place = self.pick(&places).to_string();
                outing = Some((at(date, self.range(12 * 60 + 30, 15 * 60)), place));
            }
            plan.push(Slot { from: at(date, wake), at: Where::Home, why: String::new() });
            let mut back = wake;
            if today.school {
                let leave = self.range(7 * 60 + 40, 7 * 60 + 55);
                plan.push(Slot { from: at(date, leave), at: Where::School, why: String::new() });
                back = self.range(15 * 60 + 40, 17 * 60);
                // 帰りに寄り道
                if self.chance(0.3) {
                    let why = self.pick(&["friends", "shopping", "town"]).to_string();
                    plan.push(Slot { from: at(date, back), at: Where::Out, why });
                    back += self.range(60, 120);
                }
                plan.push(Slot { from: at(date, back), at: Where::Home, why: String::new() });
            } else if let Some(why) = alone {
                let leave = self.range(11 * 60, 14 * 60);
                back = leave + self.range(120, 300);
                plan.push(Slot { from: at(date, leave), at: Where::Out, why });
                plan.push(Slot { from: at(date, back), at: Where::Home, why: String::new() });
            }
            cook = Some(at(date, self.range(18 * 60 + 30, 19 * 60 + 30).max(back + 20)));
            plan.push(Slot { from: at(date, self.range(23 * 60, 23 * 60 + 55)), at: Where::Asleep, why: String::new() });
            if today.school {
                beats.push((at(date, self.range(12 * 60 + 10, 12 * 60 + 50)), Beat::Lunch));
                beats.push((at(date, back + self.range(20, 80)), Beat::Study));
                beats.push((at(date, self.range(20 * 60, 22 * 60 + 30)), Beat::Chores));
            } else {
                beats.push((at(date, self.range(10 * 60, 12 * 60)), Beat::Holiday));
                beats.push((at(date, self.range(16 * 60, 18 * 60)), Beat::Chores));
            }
        }
        let n = &mut self.nelka;
        n.plan = plan;
        n.cook_at = cook;
        n.beats = beats;
        if let Some((t, place)) = outing {
            n.outing = Some(t);
            n.place = place;
        }
    }

    /// 外であったことを持ち帰る（ネムと会ったときに話す）。ネルカの日記には、帰ってきたときに自分の見方で書く
    fn bring_tale(&mut self, out: &mut Vec<Happening>, why: &str) {
        let today = calendar::today(self.clock.date());
        let list = match (today.weather, self.chance(0.4)) {
            (Weather::Rain, true) => c::NELKA_RAIN,
            (Weather::Snow, true) => c::NELKA_SNOW,
            (Weather::Sunny, true) if today.season == "夏" => c::NELKA_HOT,
            (Weather::Sunny, true) if today.season == "春" => c::NELKA_SPRING,
            _ => match why {
                "school" => c::NELKA_SCHOOL,
                "friends" => c::NELKA_FRIENDS,
                "shopping" => c::NELKA_SHOPPING,
                _ => c::NELKA_TOWN,
            },
        };
        let t = self.fresh(list);
        let view = c::nelka_self(list, t).unwrap_or("");
        let [text, view] = self.fill_all([t, view]);
        if !view.is_empty() {
            self.nelka_note(out, view.clone());
        }
        // ネムに話すときに、ネルカの見方も共有のログに書けるように、区切りの文字でつないで持っておく
        self.nelka.tales.push(format!("{text}{TALE_SEP}{view}"));
        let over = self.nelka.tales.len().saturating_sub(3);
        self.nelka.tales.drain(..over);
    }

    /// ネルカの日記にだけ書く（共有のログには「ネルカ：」を付けて書く）
    pub(super) fn nelka_note(&mut self, out: &mut Vec<Happening>, text: String) {
        out.push(Happening {
            nelka: Some(text.clone()),
            fact: Some(format!("ネルカ：{text}")),
            ..Happening::new(self.clock, format!("ネルカ：{text}"), false)
        });
    }

    /// ネルカが家で起きていれば、ときどき隣の部屋から聞こえたネムの様子を書く
    pub(super) fn hear(&mut self, out: &mut Vec<Happening>, list: &[&str]) {
        if self.nelka.at == Some(Where::Home) && self.chance(0.35) {
            let t = self.fresh(list);
            let t = self.fill(t);
            self.nelka_note(out, t);
        }
    }

    /// ネルカが起きた
    fn nelka_morning(&mut self, out: &mut Vec<Happening>) {
        let today = calendar::today(self.clock.date());
        if self.nelka.sick_until.is_some_and(|d| d >= today.date) {
            return;
        }
        let list = if today.school { c::NELKA_MORNING_SCHOOL } else { c::NELKA_MORNING_OFF };
        let time = match self.clock.minute() {
            0 => format!("{} 時", self.clock.hour()),
            m => format!("{} 時 {m} 分", self.clock.hour()),
        };
        let t = self.fresh(list).replace("{time}", &time);
        self.nelka_note(out, t);
    }

    /// ネルカが寝る前に、今日のネムのことを思い出す。毎晩ではなく、何かあった日（いちばん目立ったことを 1 つ）と、
    /// 何もない日のたまに
    fn nelka_night(&mut self, out: &mut Vec<Happening>) {
        let d = self.day.clone();
        let list = if d.outings > 0 {
            c::NIGHT_OUTING
        } else if d.dev_min >= 120 {
            c::NIGHT_DEV
        } else if d.ubers >= 2 {
            c::NIGHT_UBER
        } else {
            c::NIGHT_QUIET
        };
        let p = if list == c::NIGHT_OUTING {
            0.8
        } else if list == c::NIGHT_QUIET {
            0.15
        } else {
            0.4
        };
        if !self.chance(p) {
            return;
        }
        let t = self.fresh(list).replace("{n}", &d.ubers.to_string());
        self.nelka_note(out, t);
    }

    /// ネルカの 1 日のうち、決めた時刻に書くこと。その場所にいなければ書かない（家事は 1 時間あとにもう一度）
    fn beat(&mut self, out: &mut Vec<Happening>, beat: Beat) {
        let at = self.nelka.at;
        let (list, place) = match beat {
            Beat::Lunch => (c::NELKA_LUNCH, Where::School),
            Beat::Study => (c::NELKA_STUDY, Where::Home),
            Beat::Chores => (c::NELKA_CHORES, Where::Home),
            Beat::Holiday => (c::NELKA_HOLIDAY, Where::Home),
        };
        if at != Some(place) {
            if beat == Beat::Chores && self.clock.hour() < 22 {
                self.nelka.beats.push((self.clock + Duration::minutes(60), beat));
            }
            return;
        }
        let t = self.fresh(list);
        let t = self.fill(t);
        self.nelka_note(out, t);
    }

    /// ネルカがネムを誘って出かける。寝ていれば起こす（起きないこともある）。断られたら一人で行く
    fn outing_start(&mut self, out: &mut Vec<Happening>) {
        if self.act == Act::Eat {
            // 食べ終わるのを待つ
            self.nelka.outing = Some(self.clock + Duration::minutes(20));
            return;
        }
        self.nelka.outing = None;
        let place = self.nelka.place.clone();
        let fill = |t: &str| t.replace("{place}", &place);
        let list = if self.act == Act::Sleep {
            self.chance(0.6).then_some(c::OUTING_WAKE)
        } else if self.chance(0.8) {
            Some(c::OUTING_INVITE)
        } else {
            Some(c::OUTING_REFUSE)
        };
        let Some(list) = list else {
            // 起こしても起きなかった
            let t = fill(self.fresh(c::OUTING_SLEPT));
            self.nelka_note(out, t);
            let back = self.clock + Duration::minutes(self.range(120, 240));
            self.go_out(back, "town");
            return;
        };
        let t = self.fresh(list);
        let view = c::nelka_self(list, t).unwrap_or("");
        if list == c::OUTING_REFUSE {
            let fact = format!("ネルカがネムを{place}に誘ったが、ネムは断った");
            self.push_both(out, &fill(t), &fill(view), &fact);
            let back = self.clock + Duration::minutes(self.range(120, 240));
            self.go_out(back, "town");
            return;
        }
        let fact = format!("ネルカがネムを{place}に連れ出した");
        self.push_both(out, &fill(t), &fill(view), &fact);
        self.start(Act::Outing, 0);
        let back = self.until;
        self.nelka.outing_mid = Some(self.clock + (back - self.clock) / 2);
        self.go_out(back, WITH_NEMU);
    }

    /// ネルカの予定を、いまから `back` まで外出に書き換える
    fn go_out(&mut self, back: NaiveDateTime, why: &str) {
        let now = self.clock;
        let n = &mut self.nelka;
        n.plan.retain(|s| s.from <= now || s.at == Where::Asleep);
        n.plan.push(Slot { from: now, at: Where::Out, why: why.to_string() });
        n.plan.push(Slot { from: back, at: Where::Home, why: String::new() });
        n.plan.sort_by_key(|s| s.from);
        n.cook_at = n.cook_at.map(|t| t.max(back + Duration::minutes(30)));
        n.at = Some(Where::Out);
    }

    /// 出先の出来事
    fn outing_there(&mut self, out: &mut Vec<Happening>) {
        let place = self.nelka.place.clone();
        let Some(&(_, _, _, list)) = c::OUTINGS.iter().find(|o| o.0 == place.as_str()) else {
            return;
        };
        let t = self.fresh(list);
        let view = c::nelka_self(list, t).unwrap_or("");
        let fact = format!("ネルカとネムの外出：{view}");
        self.push_both(out, t, view, &fact);
    }

    /// ネルカと出かけて、帰ってきた（`Act::Outing` の終わり）
    pub(super) fn outing_back(&mut self, out: &mut Vec<Happening>) {
        let place = self.nelka.place.clone();
        self.day.outings += 1;
        self.nelka.outing_mid = None;
        let t = self.fresh(c::OUTING_BACK);
        let view = c::nelka_self(c::OUTING_BACK, t).unwrap_or("");
        let fact = format!("ネルカとネムが{place}から帰ってきた");
        self.push_both(out, &t.replace("{place}", &place), &view.replace("{place}", &place), &fact);
        if c::OUTINGS.iter().any(|o| o.0 == place && o.2) {
            self.needs.hunger = 0.0;
        }
        self.needs.sleepy = (self.needs.sleepy + 15.0).min(100.0);
    }

    /// ネルカが部屋に来る：持ち帰った話をして、ネムのしていることに合わせて掛け合う
    fn visit(&mut self, out: &mut Vec<Happening>) {
        self.nelka.visits += 1;
        self.nelka.next_visit = Some(self.clock + Duration::minutes(90));
        if !self.nelka.tales.is_empty() {
            let tale = self.nelka.tales.remove(0);
            let (text, view) = tale.split_once(TALE_SEP).unwrap_or((tale.as_str(), ""));
            let fact = if view.is_empty() {
                format!("ネルカがネムに話した：{text}")
            } else {
                format!("ネルカがネムに外の話をした：{view}")
            };
            out.push(Happening { fact: Some(fact), ..Happening::new(self.clock, text.to_string(), true) });
        }
        if self.chance(0.6) {
            let list = match self.act {
                Act::Gacha => c::VISIT_GACHA,
                Act::Fight => c::VISIT_FIGHT,
                Act::Dev => c::VISIT_DEV,
                Act::Eat => c::VISIT_EAT,
                _ => c::VISIT_IDLE,
            };
            let fact = format!("ネルカがネムの部屋に来た（ネムは{}）", c::act_label(self.act));
            self.say_both(out, list, &fact);
            if self.act == Act::Gacha {
                // ガチャは止められる（1 回だけ許される）
                self.until = self.until.min(self.clock + Duration::minutes(3));
            }
        }
    }

    /// ネルカがもうすぐごはんを作るので、Uber を我慢する
    pub(super) fn dinner_soon(&self) -> bool {
        let soon = self.nelka.cook_at.is_some_and(|t| t > self.clock && t - self.clock <= Duration::minutes(120));
        soon && self.nelka.cooked_day != Some(self.clock.date())
    }

    /// 寝落ちしたとき、ネルカが家にいれば毛布をかけてくれる
    pub(super) fn blanket(&mut self, out: &mut Vec<Happening>) {
        if self.nelka.at == Some(Where::Home) && self.chance(0.5) {
            self.say_both(out, c::NELKA_BLANKET, "寝落ちしたネムに、ネルカが毛布をかけた");
        }
    }

    /// 本眠りから起きたとき：その日の行事・祝日・ネルカのメモ、続きものを始めるか
    pub(super) fn on_wake(&mut self, out: &mut Vec<Happening>) {
        let today = calendar::today(self.clock.date());
        if self.long.event_day != Some(today.date) {
            self.long.event_day = Some(today.date);
            if let Some(event) = today.event {
                let list = c::event_lines(event);
                if !list.is_empty() {
                    let t = self.fresh(list);
                    self.say(out, t, true);
                }
            } else if let Some(name) = today.holiday.filter(|_| self.chance(0.5)) {
                let t = self.fresh(c::HOLIDAY).replace("{holiday}", name);
                self.say(out, &t, true);
            }
            let yesterday = calendar::today(today.date - Duration::days(1));
            if let Some(name) = today.school_break.filter(|_| yesterday.school_break.is_none()) {
                let t = self.fresh(c::BREAK_START).replace("{break}", name);
                self.say(out, &t, true);
            }
        }
        if matches!(self.nelka.at, Some(Where::School | Where::Out)) && self.chance(0.35) {
            self.say_both(out, c::NELKA_NOTE, "ネルカが出かける前に、ネムに連絡を残していた");
            self.needs.hunger = (self.needs.hunger - 30.0).max(0.0);
        }
        self.maybe_start_story(&today);
    }

    fn maybe_start_story(&mut self, today: &calendar::Today) {
        if self.stories.len() >= STORIES_MAX || !self.chance(0.35) {
            return;
        }
        let ids: Vec<&'static str> = STORIES
            .iter()
            .filter(|d| !self.stories.iter().any(|s| s.id == d.id))
            .filter(|d| !self.long.stories_done.iter().any(|done| done == d.id))
            .filter(|d| !d.school || today.school)
            .map(|d| d.id)
            .collect();
        if ids.is_empty() {
            return;
        }
        let id = self.pick(&ids);
        let game = self.pick(c::GAMES).to_string();
        let fight = self.pick(c::FIGHTS).to_string();
        self.stories.push(Story { id: id.to_string(), step: 0, next: today.date, game, fight });
    }

    /// 行動の切り替わりごと：続きものの次の段と、頭脳が書いた出来事
    pub(super) fn story_tick(&mut self, out: &mut Vec<Happening>) {
        let today = self.clock.date();
        let nelka_home = self.nelka.at == Some(Where::Home);
        let ready = self.stories.iter().position(|s| {
            let def = STORIES.iter().find(|d| d.id == s.id);
            s.next <= today && def.is_some_and(|d| !d.nelka || nelka_home)
        });
        if let Some(i) = ready {
            let story = self.stories[i].clone();
            let Some(def) = STORIES.iter().find(|d| d.id == story.id) else {
                self.stories.remove(i);
                return;
            };
            let Some((_, lines)) = def.steps.get(story.step) else {
                self.stories.remove(i);
                return;
            };
            let rank = self.range(1, 5).to_string();
            let fill = |t: &str| t.replace("{game}", &story.game).replace("{fight}", &story.fight).replace("{rank}", &rank);
            let t = fill(self.pick(lines));
            match c::nelka_story(&story.id, story.step) {
                Some(view) => self.push_both(out, &t, &fill(view), &format!("ネム：{t}")),
                None => self.say(out, &t, true),
            }
            if story.id == "nelka_cold" && story.step == 0 {
                // 風邪のあいだは学校を休んで家にいて、ごはんも作らない
                self.nelka.sick_until = Some(today + Duration::days(1));
                self.make_plan(today);
                self.nelka.at = Some(Where::Home);
                self.nelka.cook_at = None;
            }
            match def.steps.get(story.step + 1) {
                Some((gap, _)) => {
                    let s = &mut self.stories[i];
                    s.step += 1;
                    s.next = today + Duration::days(*gap);
                }
                None => {
                    self.stories.remove(i);
                    self.long.stories_done.push(story.id);
                    let over = self.long.stories_done.len().saturating_sub(STORIES_REST);
                    self.long.stories_done.drain(..over);
                }
            }
            return;
        }
        // 頭脳が書いた出来事を、ときどき 1 つ使う
        if !self.long.generated.is_empty() && self.chance(0.06) {
            let text = self.long.generated.remove(0);
            out.push(Happening::new(self.clock, text, true));
        }
    }
}

/// 頭脳の答えから、出来事の行を取り出す（「- 」で始まる行。長すぎる・`{` のある行は使わない）
pub fn parse_generated(text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter_map(|l| l.strip_prefix("- ").or_else(|| l.strip_prefix("・")).or_else(|| l.strip_prefix("* ")))
        .map(|l| l.trim().trim_start_matches("（箱庭）").trim().to_string())
        .filter(|l| (6..=90).contains(&l.chars().count()) && !l.contains(['{', '}', '\n']))
        .take(8)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_generated_lines() {
        let text = "はい、8 個です。\n- ネルカが学校で拾った猫の話をしてきた\n・ガチャの夢を見た\n- {x}\n- 短い\n2. 番号つき\n";
        assert_eq!(parse_generated(text), vec!["ネルカが学校で拾った猫の話をしてきた", "ガチャの夢を見た"]);
    }

    #[test]
    fn stories_are_well_formed() {
        for d in STORIES {
            assert!(!d.steps.is_empty(), "{}", d.id);
            assert!(d.steps.iter().all(|(gap, lines)| *gap >= 0 && !lines.is_empty()), "{}", d.id);
        }
    }
}
