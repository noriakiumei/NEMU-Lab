//! ネムの無意識（決定 076）：自分で気づいていないものが、したいことを少し傾ける。ネムが言う理由は、本当の原因とたまにずれる。
//!
//! - 気づいていないもの：くり返しでついた習慣（`Habits`）、口に出さない人柄の決まり（`ways.rs` の、`because` が空のもの）、忘れた昔の話（`past::hunch`）
//! - 言う理由は、見えているもの（欲求・思い出・場面）だけから作る。本当の原因は記録と設定に残すだけで、ネム（言葉・チャットの頭脳）には渡さない。
//!   渡すと「本当は〇〇だから」と話してしまい、無意識でなくなる
//! - 傾けるのは何割かだけ。足りなさがなければ、習慣だけでは動かない

use std::collections::BTreeMap;

use chrono::{NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::core::Need;
use super::kinds;

/// 1 回で、習慣が実際の割合に近づく分。同じ場面で毎日 5 回ほど動くと、2〜3 週間で半分つく
const LEARN: f64 = 0.01;
/// その場面ですることのうち、これより多い分が習慣になる
const USUAL_SHARE: f64 = 0.12;
const PULL: f64 = 1.5;
const MAX: f64 = 0.3;
/// 習慣と呼ぶ強さ
pub const NAMED: f64 = 0.1;
/// しないでいると、半分に薄れるまで（日）
const FADES: f64 = 30.0;
/// 気づいていないものが、したさのこれ以上を占めていたら、それが本当の原因
pub const DECIDES: f64 = 0.1;

/// 場面（時間帯・すぐ前にしたこと）ごとの、することの割合（0〜1）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Habits(BTreeMap<String, BTreeMap<String, f64>>);

const TIMES: [(&str, &str); 6] = [("0", "夜ふけは"), ("4", "明け方は"), ("8", "朝は"), ("12", "昼は"), ("16", "夕方は"), ("20", "夜は")];

fn cues(now: NaiveDateTime, before: Option<&str>) -> Vec<String> {
    let mut cues = vec![TIMES[now.hour() as usize / 4].0.to_string()];
    cues.extend(before.map(|kind| format!("after:{kind}")));
    cues
}

impl Habits {
    /// 場面 `now`・`before`（すぐ前にしたこと）で `kind` をした。ほかのことは、その場面では少し薄れる
    pub fn did(&mut self, kind: &str, before: Option<&str>, now: NaiveDateTime) {
        for cue in cues(now, before) {
            let all = self.0.entry(cue).or_default();
            all.entry(kind.into()).or_default();
            for (k, x) in all.iter_mut() {
                *x += LEARN * (f64::from(k == kind) - *x);
            }
            all.retain(|_, x| *x > 0.002);
        }
    }

    pub fn fade(&mut self, minutes: f64) {
        let left = 0.5f64.powf(minutes / (FADES * 1440.0));
        for x in self.0.values_mut().flat_map(BTreeMap::values_mut) {
            *x *= left;
        }
    }

    pub fn strength(&self, cue: &str, kind: &str) -> f64 {
        let share = self.0.get(cue).and_then(|all| all.get(kind)).copied().unwrap_or(0.0);
        (PULL * (share - USUAL_SHARE)).clamp(0.0, MAX)
    }

    /// いまの場面で、`kind` のしたさを何割増しにするか
    #[cfg(test)]
    pub fn pull(&self, kind: &str, before: Option<&str>, now: NaiveDateTime) -> f64 {
        self.strongest(kind, before, now).1
    }

    /// いまの場面のうち、`kind` の習慣がいちばん強いもの（場面, 強さ）
    pub fn strongest(&self, kind: &str, before: Option<&str>, now: NaiveDateTime) -> (String, f64) {
        cues(now, before).into_iter().map(|cue| (self.strength(&cue, kind), cue)).max_by(|a, b| a.0.total_cmp(&b.0)).map_or((String::new(), 0.0), |(x, cue)| (cue, x))
    }

    /// ついている習慣（場面, 意思の種類。強い順）
    pub fn strong(&self) -> Vec<(String, String)> {
        let mut all: Vec<_> = self.0.iter().flat_map(|(cue, kinds)| kinds.keys().map(move |kind| (self.strength(cue, kind), cue, kind))).filter(|h| h.0 >= NAMED).collect();
        all.sort_by(|a, b| b.0.total_cmp(&a.0));
        all.into_iter().map(|(_, cue, kind)| (cue.clone(), kind.clone())).collect()
    }

    /// 「こういうときは」「こうする」
    #[cfg(test)]
    pub fn named(&self) -> Vec<(String, String)> {
        self.strong().iter().filter_map(|(cue, kind)| name(cue, kind)).collect()
    }
}

/// 場面の言い方（「夜は」「「のびをする」のあとは」）
pub fn when(cue: &str) -> Option<String> {
    match cue.strip_prefix("after:") {
        Some(before) => Some(format!("「{}」のあとは", kinds::find(before)?.name)),
        None => TIMES.iter().find(|t| t.0 == cue).map(|t| t.1.to_string()),
    }
}

pub fn name(cue: &str, kind: &str) -> Option<(String, String)> {
    Some((when(cue)?, kinds::find(kind)?.name.to_string()))
}

/// 本人が認めたくない気持ちの、かわりに言う理由（キャラ設定：素直に言わない）
pub fn cover(need: Need) -> Option<&'static str> {
    match need {
        Need::Company => Some("べつに。ひまだったから"),
        Need::Approval => Some("まちがってるのが気になるから"),
        _ => None,
    }
}

/// かわりの理由を言う割合
pub const COVERS: f64 = 0.6;
/// もとの欲求がこれより弱いのに、気づいていないもので決まったときは、理由が思い当たらない
pub const NO_IDEA: f64 = 0.45;
pub const SOMEHOW: &str = "なんとなく";
/// 忘れた昔の話で決まったときの、本当の原因
pub const LOST_PAST: &str = "思い出せない昔のこと";
pub const HABIT: &str = "いつもの癖";
pub const TASTE: &str = "まだ気づいていない好み";

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Duration;

    fn at(hour: u32) -> NaiveDateTime {
        chrono::NaiveDate::from_ymd_opt(2026, 12, 26).unwrap().and_hms_opt(hour, 0, 0).unwrap()
    }

    #[test]
    fn a_habit_needs_weeks_and_belongs_to_its_situation() {
        let mut habits = Habits::default();
        let days = |habits: &mut Habits, n: i64| {
            for day in 0..n {
                for i in 0..5 {
                    // 夜は、5 回に 3 回ショートを見る
                    habits.did(["shorts", "stretch", "shorts", "walk", "shorts"][i], None, at(21) + Duration::days(day));
                }
                habits.fade(1440.0);
            }
        };
        days(&mut habits, 2);
        assert_eq!(habits.pull("shorts", None, at(21)), 0.0);
        days(&mut habits, 28);
        assert!(habits.pull("shorts", None, at(21)) > 0.2);
        assert_eq!(habits.pull("shorts", None, at(9)), 0.0);
        assert_eq!(habits.named(), [("夜は".to_string(), "ショートを見る".to_string())]);
        // しなくなれば、薄れる
        habits.fade(120.0 * 1440.0);
        assert!(habits.named().is_empty());
    }

    #[test]
    fn doing_everything_evenly_makes_no_habit() {
        let mut habits = Habits::default();
        for i in 0..3000 {
            habits.did(["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"][i % 10], None, at(21));
        }
        assert!(habits.pull("a", None, at(21)) < 0.05);
    }
}
