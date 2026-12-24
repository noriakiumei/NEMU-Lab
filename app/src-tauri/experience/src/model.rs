use serde::{Deserialize, Serialize};
pub const DAY: i64 = 86_400_000;
pub const HOUR: i64 = 3_600_000;
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Room {
    Nemu,
    Nelka,
    Group,
    World,
}
impl Room {
    pub fn name(self) -> &'static str {
        match self {
            Self::Nemu => "nemu",
            Self::Nelka => "nelka",
            Self::Group => "group",
            Self::World => "world",
        }
    }
}
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum Act {
    Converse,
    AskForLog,
    OfferPair,
    Wait,
    Clarify,
    Recorded,
    Unchanged,
    Recall,
    RecallPast,
    FollowUp,
    Silent,
}
#[derive(Debug, Clone, Serialize)]
pub struct View {
    pub epoch: i64,
    pub now: i64,
    pub room: Room,
    pub a: usize,
    pub b: usize,
    pub support: f64,
    pub closeness: f64,
    pub verified: usize,
    pub act: Act,
    pub reply: String,
    pub evidence: Vec<String>,
    pub history: Vec<Note>,
    pub duplicate: bool,
}
#[derive(Debug, Clone, Serialize)]
pub struct Note {
    pub id: String,
    pub at: i64,
    pub episode: String,
    pub kind: String,
    pub origin: String,
    pub text: String,
    pub pinned: bool,
    pub archived: bool,
}
#[derive(Debug, Clone, Deserialize)]
pub struct Command {
    pub request: String,
    pub room: Room,
    pub epoch: i64,
    pub action: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub target: String,
    #[serde(default)]
    pub secret: bool,
}
pub struct Belief {
    pub positive: Vec<(String, i64)>,
    pub negative: usize,
    pub closeness: f64,
}
impl Belief {
    pub fn from_evidence(rows: Vec<Vec<String>>) -> super::Result<Self> {
        let mut positive = vec![];
        let mut negative = 0;
        let mut closeness: f64 = 0.25;
        let mut start = closeness;
        let mut day = -1;
        for row in rows {
            let at = super::number(&row[1])?;
            if day != at / DAY {
                day = at / DAY;
                start = closeness
            }
            if row[2] == "against" {
                negative += 1
            } else {
                positive.push((row[0].clone(), at));
                closeness = ((closeness + 0.05 * (1. - closeness)).min(start + 0.10) * 1000.)
                    .round()
                    / 1000.;
            }
        }
        Ok(Self {
            positive,
            negative,
            closeness,
        })
    }
    pub fn support(&self) -> f64 {
        (1 + self.positive.len()) as f64 / (2 + self.positive.len() + self.negative) as f64
    }
    pub fn decide(&self, now: i64, paused: bool) -> Act {
        if paused || self.negative >= 2 && self.support() <= 0.35 {
            return Act::Wait;
        }
        if let (Some(first), Some(last)) = (self.positive.first(), self.positive.last()) {
            if self.support() >= 0.75 && first.1 / DAY != last.1 / DAY && now - last.1 <= 90 * DAY {
                return Act::OfferPair;
            }
        }
        Act::AskForLog
    }
}
impl Command {
    pub fn is_private(&self) -> bool {
        self.secret
            || (self.action == "say"
                && [
                    "内緒",
                    "秘密",
                    "言わないで",
                    "送らないで",
                    "保存しないで",
                    "記録しないで",
                    "覚えないで",
                    "パスワード",
                    "APIキー",
                    "認証情報",
                ]
                .iter()
                .any(|word| self.text.contains(word)))
    }
}
