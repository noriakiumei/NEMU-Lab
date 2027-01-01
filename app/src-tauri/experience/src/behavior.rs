//! 発話と同じ時計・人格投影を使う。実行も記録も行わない。
use crate::{Act, Command, Goal, Personality, Room, View};
use serde::Serialize;

#[derive(Clone, Copy, Default)]
pub struct BodySignals {
    pub hunger: f32,
    pub sleepy: f32,
    pub dev: f32,
    pub asleep: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum IntentKind {
    Rest,
    Eat,
    ResumeProject,
    Explore,
    Listen,
    Think,
    Collaborate,
    Encourage,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub enum OutputMode {
    Neither,
    Speech,
    Action,
    Both,
}
#[derive(Debug, Serialize)]
pub struct ActionIntent {
    pub version: u8,
    pub room: Room,
    pub epoch: i64,
    pub revision: i64,
    pub trigger: &'static str,
    pub kind: IntentKind,
    pub purpose: &'static str,
    pub target: &'static str,
    pub intensity: f64,
    pub priority: f64,
    pub emotion: &'static str,
    pub issued_ms: i64,
    pub expires_ms: i64,
    pub reason: &'static str,
    pub evidence: Vec<String>,
}
impl ActionIntent {
    pub fn current(&self, room: Room, epoch: i64, revision: i64, now: i64) -> bool {
        self.room == room
            && self.epoch == epoch
            && self.revision == revision
            && (self.issued_ms..self.expires_ms).contains(&now)
    }
}
#[derive(Debug, Serialize)]
pub struct Behavior {
    pub mode: OutputMode,
    pub reason: &'static str,
    pub intent: Option<ActionIntent>,
}
impl Behavior {
    pub fn silent() -> Self {
        Self {
            mode: OutputMode::Neither,
            reason: "通知・保守処理",
            intent: None,
        }
    }
}
const TTL_REPLY: i64 = 15_000;
const TTL_LIFE: i64 = 5 * 60_000;
const THRESHOLD: f64 = 0.47;

/// roomの人格は会話専用。無言時は呼出元がworldの投影を渡す。
pub fn decide_behavior(
    c: &Command,
    v: &View,
    p: &Personality,
    body: BodySignals,
    goals: &[Goal],
    revision: i64,
) -> Behavior {
    use IntentKind::*;
    let speech = c.action == "say" && !v.reply.is_empty() && !v.duplicate;
    let idle = matches!(c.action.as_str(), "clock" | "next" | "hour" | "debug_on");
    let skip = |reason: &'static str| Behavior {
        mode: if speech {
            OutputMode::Speech
        } else {
            OutputMode::Neither
        },
        reason,
        intent: None,
    };
    if c.room != Room::Nemu
        || c.room != v.room
        || c.is_private()
        || v.duplicate
        || (!idle && !speech)
    {
        return skip("対象外・非公開・表示更新");
    }
    if body.asleep {
        return skip("すでに睡眠中");
    }
    if !idle
        && matches!(
            v.act,
            Act::Wait | Act::Recorded | Act::Unchanged | Act::Silent | Act::Clarify
        )
    {
        return skip("希望・確認・記録を優先");
    }
    let unit = |n: f32| {
        if n.is_finite() {
            (n as f64 / 100.).clamp(0., 1.)
        } else {
            0.
        }
    };
    let sleepy = unit(body.sleepy);
    let hunger = unit(body.hunger);
    let dev = unit(body.dev);
    let energy = (1. - sleepy.max(hunger) * 0.70).clamp(0., 1.);
    let mood = p.mood.label();
    let affect = p.mood.emotions.iter().copied().fold(0., f64::max);
    let trust = p.relationship[0];
    let closeness = p.relationship[1];
    let caution = p.relationship[4];
    let mut best: Option<ActionIntent> = None;
    let mut consider = |kind: IntentKind,
                        purpose: &'static str,
                        target: &'static str,
                        score: f64,
                        reason: &'static str,
                        ids: &[String]| {
        if score < THRESHOLD
            || !score.is_finite()
            || best.as_ref().is_some_and(|x| x.priority >= score)
        {
            return;
        }
        best = Some(ActionIntent {
            version: 1,
            room: v.room,
            epoch: v.epoch,
            revision,
            kind,
            purpose,
            target,
            trigger: if idle { "autonomous" } else { "conversation" },
            intensity: (0.4 * energy + 0.4 * score + 0.2 * affect).clamp(0., 1.),
            priority: score.clamp(0., 1.),
            emotion: mood,
            issued_ms: v.now,
            expires_ms: v
                .now
                .saturating_add(if idle { TTL_LIFE } else { TTL_REPLY }),
            reason,
            evidence: ids.iter().take(6).cloned().collect(),
        })
    };
    if idle {
        if sleepy >= 0.78 {
            consider(Rest, "ひと休みしたい", "self", sleepy, "眠気が78%以上", &[])
        }
        if hunger >= 0.80 {
            consider(Eat, "食事を取りたい", "self", hunger, "空腹が80%以上", &[])
        }
        if let Some(x) = p.resume_priority(v.now) {
            consider(
                ResumeProject,
                "中断した開発を再開したい",
                "sandbox",
                x * energy,
                "24時間以内の中断と開発への関心",
                &[],
            )
        }
        let curiosity = 0.48 * dev + 0.26 * p.interest(v.now) + 0.26 * p.mood.emotions[7];
        consider(
            Explore,
            "興味のあることを試したい",
            "sandbox",
            curiosity * energy,
            "開発欲・興味・退屈と余力",
            &[],
        );
    } else {
        match v.act {
            Act::OfferPair if p.safe_to_initiate() => consider(
                Collaborate,
                "一緒に原因を探りたい",
                "user",
                (0.34 * v.support
                    + 0.20 * trust
                    + 0.18 * closeness
                    + 0.17 * energy
                    + 0.11 * p.skill()
                    - 0.18 * caution)
                    .clamp(0., 1.),
                "共同経験・信頼・親密度・技能と余力",
                &v.evidence,
            ),
            Act::AskForLog => consider(
                Think,
                "失敗箇所を整理したい",
                "conversation",
                0.30 + 0.20 * energy + 0.15 * p.skill() + 0.12 * p.mood.emotions[3],
                "ログの依頼・技能・不安と余力",
                &[],
            ),
            Act::Recall | Act::RecallPast => consider(
                Think,
                "根拠を確かめたい",
                "conversation",
                0.36 + 0.24 * energy,
                "本人の申告を想起",
                &v.evidence,
            ),
            Act::FollowUp => consider(
                Encourage,
                "予定を気にかけたい",
                "user",
                0.44 + 0.25 * trust,
                "本人が伝えた期限内の予定",
                &v.evidence,
            ),
            Act::Converse => {
                let score = 0.16
                    + 0.24 * trust
                    + 0.24 * closeness
                    + 0.20 * energy
                    + 0.10 * p.mood.emotions[0]
                    - 0.25 * caution;
                consider(
                    Listen,
                    "もう少し話を聞きたい",
                    "user",
                    score,
                    "信頼・親密度・喜び・警戒と余力",
                    &[],
                );
                if let Some(g) = goals.first().filter(|g| {
                    c.text.contains("発表")
                        && g.kind == crate::goals::GoalKind::Presentation
                        && g.priority > 0.8
                        && p.safe_to_initiate()
                }) {
                    consider(
                        Encourage,
                        "相談された発表を応援したい",
                        "user",
                        g.priority * energy,
                        "期限が近い目標と安心感",
                        std::slice::from_ref(&g.evidence),
                    )
                }
            }
            _ => {}
        }
    }
    let Some(intent) = best else {
        return skip("優先度が閾値未満または対象なし");
    };
    Behavior {
        mode: if speech {
            OutputMode::Both
        } else {
            OutputMode::Action
        },
        reason: intent.reason,
        intent: Some(intent),
    }
}
