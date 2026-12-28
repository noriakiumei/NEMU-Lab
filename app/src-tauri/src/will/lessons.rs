//! 反応の結果を覚えて、次の選び方を少しだけ変える（決定 098）。
//!
//! 残すのは、場面の札・ネムの気分・選んだ反応と理由・どうなったか・楽しさだけ。ことば・曲名・ウィンドウの題名・人の名前は、受け取る形がないので入らない。
//! 効くのは 2 つ：
//! - 楽しかった種類のことは、少し気になりやすくなる（`pull`）。ふだんの楽しさとの差で見るので、どれも同じくらい楽しければ、何も変わらない
//! - 止められた反応は、似た場面で選びにくくなる（`wary`）。楽しくなかったことにはしない
//!
//! 流した（無視・聞き流し）ことは、よくも悪くもない。使う時間・返事の多さは数えない。

use std::collections::VecDeque;

use chrono::{Duration, NaiveDate, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::{React, What, Why};
use crate::will::core::Scene;
use crate::will::mood::Tone;

/// 覚えておく数。ファイルが 2MB を超えない（`lessons_stay_small` が見る）
pub const KEEP: usize = 8000;
/// 撫でられたら、すぐ前の反応がうれしかったことになる長さ（分）
const PETTED_IN: i64 = 5;
/// 楽しさが半分に薄れるまで（日）と、止められたことが半分に薄れるまで（日）
const JOY_HALF: f64 = 14.0;
const STOP_HALF: f64 = 30.0;
/// 似ているが同じでない場面の重み（場面がちがう・昼と夜がちがう）
const OTHER_SCENE: f64 = 0.35;
const OTHER_TIME: f64 = 0.7;
/// これだけ（重みの合計）覚えるまでは、あまり変えない
const DOUBT: f64 = 8.0;
/// 「気になるか」を変える分（最大）
const PULL: f64 = 0.1;
const SCALE: f64 = 0.6;
/// 設定に「気になりやすい」と見せる大きさ
const SEEN: f64 = 0.02;
/// 1 回止められるごとに、似た場面での選ばれやすさに掛ける分と、下限
const WARY: f64 = 0.3;
const WARY_MIN: f64 = 0.05;

/// どうなったか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum How {
    Did,
    /// 使う人に「やめて」「静かに」と言われた
    Stopped,
    /// 選んだが、体で見せられなかった
    Missed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Lesson {
    pub id: u64,
    pub at: NaiveDateTime,
    pub what: What,
    scene: Scene,
    mood: Tone,
    pub react: React,
    pub why: Why,
    pub how: How,
    /// すぐあとに、撫でてもらった
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub petted: bool,
    /// 楽しかった度合い（-1〜1）。流した・止められた・見せられなかったなら None
    #[serde(default, skip_serializing_if = "Option::is_none")]
    joy: Option<f64>,
}

impl Lesson {
    /// 楽しさ。撫でてもらった分は、ネム自身の楽しさの半分まで
    fn joy(&self) -> Option<f64> {
        let own = self.joy.filter(|_| self.how == How::Did)?;
        Some(if self.petted { own + 0.5 * own.max(0.0) } else { own })
    }
}

/// 設定に見せる 1 件
#[derive(Debug, Clone, Serialize)]
pub struct Shown {
    pub id: u64,
    at: NaiveDateTime,
    what: &'static str,
    react: &'static str,
    why: &'static str,
    /// 止められた・見せられなかった・撫でてもらった（なければ None）
    after: Option<&'static str>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Lessons {
    last_id: u64,
    #[serde(deserialize_with = "known")]
    all: VecDeque<Lesson>,
    #[serde(skip)]
    dirty: bool,
}

/// 読めないもの（ちがう版で足した反応など）は飛ばして、読める分だけを使う
fn known<'de, D: serde::Deserializer<'de>>(from: D) -> Result<VecDeque<Lesson>, D::Error> {
    Ok(Vec::<serde_json::Value>::deserialize(from)?.into_iter().filter_map(|v| serde_json::from_value(v).ok()).collect())
}

fn night(at: NaiveDateTime) -> bool {
    !(6..22).contains(&at.hour())
}

fn faded(at: NaiveDateTime, now: NaiveDateTime, half: f64) -> f64 {
    0.5f64.powf(((now - at).num_minutes().max(0) as f64) / (60.0 * 24.0 * half))
}

impl Lessons {
    /// 選んだことを覚える。`joy` は、流したことなら None
    pub fn add(&mut self, now: NaiveDateTime, (what, react, why): (What, React, Why), scene: Scene, mood: Tone, joy: Option<f64>) -> u64 {
        self.last_id += 1;
        self.all.push_back(Lesson { id: self.last_id, at: now, what, scene, mood, react, why, how: How::Did, petted: false, joy: joy.map(|j| (j.clamp(-1.0, 1.0) * 100.0).round() / 100.0) });
        while self.all.len() > KEEP {
            self.all.pop_front();
        }
        self.dirty = true;
        self.last_id
    }

    /// PC の時計が戻ったら、先の時刻を今にする
    pub fn pass(&mut self, now: NaiveDateTime) {
        for lesson in self.all.iter_mut().rev().take_while(|l| l.at > now) {
            lesson.at = now;
            self.dirty = true;
        }
    }

    /// 反応 `react` を止められた
    pub fn stopped(&mut self, react: React, since: NaiveDateTime) {
        if let Some(lesson) = self.all.iter_mut().rev().take_while(|l| l.at >= since).find(|l| l.react == react) {
            lesson.how = How::Stopped;
            self.dirty = true;
        }
    }

    /// 選んだ `id` は、体で見せられなかった
    pub fn missed(&mut self, id: u64) {
        if let Some(lesson) = self.all.iter_mut().rev().find(|l| l.id == id).filter(|l| l.how == How::Did) {
            lesson.how = How::Missed;
            self.dirty = true;
        }
    }

    /// 撫でてもらった。すぐ前に見せた反応 1 つだけ。触られたことへの返しは、数えない（撫でるほど撫でてほしがるようにしないため）
    pub fn petted(&mut self, now: NaiveDateTime) {
        let last = self.all.iter_mut().rev().take_while(|l| now - l.at <= Duration::minutes(PETTED_IN)).find(|l| !l.react.passes() && !l.what.touch());
        if let Some(lesson) = last.filter(|l| l.how == How::Did && !l.petted) {
            lesson.petted = true;
            self.dirty = true;
        }
    }

    /// いまの場面に、どれだけ似ているか
    fn like(lesson: &Lesson, scene: Scene, now: NaiveDateTime) -> f64 {
        (if lesson.scene == scene { 1.0 } else { OTHER_SCENE }) * if night(lesson.at) == night(now) { 1.0 } else { OTHER_TIME }
    }

    /// 似た場面の結果から、`what` がどれだけ気になりやすくなったか（±`PULL`）
    pub fn pull(&self, what: What, scene: Scene, now: NaiveDateTime) -> f64 {
        let (mut sum, mut weight, mut usual, mut all) = (0.0, 0.0, 0.0, 0.0);
        for lesson in &self.all {
            let Some(joy) = lesson.joy() else { continue };
            let fresh = faded(lesson.at, now, JOY_HALF);
            usual += fresh * joy;
            all += fresh;
            if lesson.what == what {
                let w = fresh * Self::like(lesson, scene, now);
                sum += w * joy;
                weight += w;
            }
        }
        if weight == 0.0 {
            return 0.0;
        }
        let better = (sum / weight - usual / all) / SCALE;
        PULL * better.clamp(-1.0, 1.0) * weight / (weight + DOUBT)
    }

    /// 似た場面で止められた分だけ、`react` を選びにくくする倍率（1 で、変えない）
    pub fn wary(&self, what: What, react: React, scene: Scene, now: NaiveDateTime) -> f64 {
        let times: f64 = self.all.iter().filter(|l| l.how == How::Stopped && l.react == react && l.what == what).map(|l| faded(l.at, now, STOP_HALF) * Self::like(l, scene, now)).sum();
        WARY.powf(times).max(WARY_MIN)
    }

    /// 新しい順
    pub fn shown(&self, count: usize) -> Vec<Shown> {
        self.all
            .iter()
            .rev()
            .take(count)
            .map(|l| Shown {
                id: l.id,
                at: l.at,
                what: l.what.name(),
                react: l.react.name(),
                why: l.why.name(),
                after: match l.how {
                    How::Stopped => Some("止められた"),
                    How::Missed => Some("見せられなかった"),
                    How::Did if l.petted => Some("かまってもらった"),
                    How::Did => None,
                },
            })
            .collect()
    }

    /// 覚えたことのある日（新しい順）
    pub fn days(&self) -> Vec<NaiveDate> {
        let mut days: Vec<NaiveDate> = self.all.iter().map(|l| l.at.date()).collect();
        days.sort_unstable();
        days.dedup();
        days.reverse();
        days
    }

    pub fn forget(&mut self, id: u64) {
        self.all.retain(|l| l.id != id);
        self.dirty = true;
    }

    /// `day` の終わりの状態に戻す（そのあとに覚えたことを忘れる）
    pub fn back_to(&mut self, day: NaiveDate) {
        self.all.retain(|l| l.at.date() <= day);
        self.dirty = true;
    }

    pub fn clear(&mut self) {
        self.all.clear();
        self.dirty = true;
    }

    /// いま、次の選び方に効いていること（何に, どう）
    pub fn leaning(&self, now: NaiveDateTime) -> Vec<(&'static str, String)> {
        let mut out = Vec::new();
        for &what in What::ALL {
            let pull = self.pull(what, Scene::Alone, now);
            if pull.abs() >= SEEN {
                out.push((what.name(), if pull > 0.0 { "少し気になりやすい" } else { "少し気になりにくい" }.into()));
            }
            let mut stopped: Vec<React> = self.all.iter().filter(|l| l.what == what && l.how == How::Stopped && faded(l.at, now, STOP_HALF) > 0.3).map(|l| l.react).collect();
            stopped.sort_unstable();
            stopped.dedup();
            out.extend(stopped.into_iter().map(|react| (what.name(), format!("「{}」は、止められたので控えめ", react.name()))));
        }
        out
    }

    /// 前に聞いてから、変わったか
    pub fn take_dirty(&mut self) -> bool {
        std::mem::take(&mut self.dirty)
    }
}
