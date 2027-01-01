//! 直近の発言に必要な話し方だけを作る。会話や目標本文は保持しない。
use crate::{Behavior, BodySignals, IntentKind, Personality};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Tone {
    Listen,
    Gentle,
    Celebrate,
    Curious,
    Focus,
    Encourage,
    Quiet,
    Neutral,
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct Voice {
    pub tone: Tone,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub need: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub goal: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approach: Option<&'static str>,
    pub interest: &'static str,
}
impl Voice {
    pub fn from_scene(p: &Personality, body: BodySignals, interest: f64, b: &Behavior) -> Self {
        let intent = b.intent.as_ref().map(|i| i.kind);
        let need = if body.asleep || body.sleepy >= 78. {
            Some("眠い")
        } else if body.hunger >= 80. {
            Some("空腹")
        } else if body.dev >= 70. {
            Some("開発したい")
        } else {
            None
        };
        let goal = match intent {
            Some(IntentKind::Encourage) => Some("発表の支えになる"),
            Some(IntentKind::Collaborate) => Some("相手の希望を先に聞く"),
            _ => None,
        };
        let approach = if p.value >= 0.64 {
            Some("小さく再現して確かめる")
        } else if p.value <= 0.56 {
            Some("別の手がかりも探す")
        } else {
            None
        };
        let tone = if intent == Some(IntentKind::Encourage) {
            Tone::Encourage
        } else if body.asleep
            || body.sleepy >= 78.
            || body.hunger >= 80.
            || p.relationship[0] < 0.35
            || !p.safe_to_initiate()
        {
            Tone::Quiet
        } else if matches!(p.mood.label(), "不安" | "悲しみ" | "怒り") {
            Tone::Gentle
        } else if matches!(p.mood.label(), "喜び" | "達成感") {
            Tone::Celebrate
        } else if interest >= 0.7 && body.dev >= 70. {
            Tone::Curious
        } else if p.skill() >= 0.7 && approach.is_some() {
            Tone::Focus
        } else if intent == Some(IntentKind::Listen) && p.relationship[1] >= 0.35 {
            Tone::Listen
        } else {
            Tone::Neutral
        };
        Self {
            tone,
            need,
            goal,
            approach,
            interest: if interest >= 0.7 {
                "開発に夢中"
            } else if interest < 0.35 {
                "寄り道したい"
            } else {
                "自然体"
            },
        }
    }
}
impl Tone {
    /// モデル停止時も同じ意図を保つ。過去の事実や行動の完了を断定しない。
    pub fn line(self, short: bool) -> &'static str {
        use Tone::*;
        match (self, short) {
            (Encourage, false) => "発表の出だし、少しだけ考えてみる？",
            (Encourage, true) => "出だしだけ考えてみる？",
            (Listen, false) => "もうちょっと話す？",
            (Listen, true) => "もう少し聞こうか？",
            (Gentle, false) => "急がずに、話せるとこからにする？",
            (Gentle, true) => "ゆっくり話す？",
            (Celebrate, false) => "ん、ちょっといい気分、何から話す？",
            (Celebrate, true) => "何から話す？",
            (Curious, false) => "今、何か試したい気分？",
            (Curious, true) => "何か試してみる？",
            (Focus, false) => "小さく分けて考えてみる？",
            (Focus, true) => "どこから試してみる？",
            (Quiet, false) => "今は短めに話す？",
            (Quiet, true) => "少しだけ話す？",
            (Neutral, false) => "今はどんな気分？",
            (Neutral, true) => "何から話す？",
        }
    }
}
