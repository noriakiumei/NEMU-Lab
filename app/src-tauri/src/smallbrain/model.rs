//! 小さな脳に残すものの形。ファイルには日本語の名前で書く。

use serde::{Deserialize, Serialize};

/// 記憶につく点（人・物・場所・気持ち・意味）。思い出すときの手がかりも同じ形
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Tags {
    #[serde(rename = "人")]
    pub people: Vec<String>,
    #[serde(rename = "物")]
    pub things: Vec<String>,
    #[serde(rename = "場所")]
    pub place: String,
    #[serde(rename = "気持ち")]
    pub feelings: Vec<String>,
    #[serde(rename = "意味")]
    pub meanings: Vec<String>,
}

/// 点の種類と、その点につながる線の理由
pub const KINDS: [(&str, &str); 5] = [("人", "その人がいた"), ("物", "その物があった"), ("場所", "その場所だった"), ("気持ち", "その気持ちだった"), ("意味", "その意味があった")];

impl Tags {
    /// (種類の番号, 名前)。空の名前は点にしない
    pub fn points(&self) -> impl Iterator<Item = (usize, &str)> {
        let place = std::slice::from_ref(&self.place);
        [&self.people[..], &self.things[..], place, &self.feelings[..], &self.meanings[..]]
            .into_iter()
            .enumerate()
            .flat_map(|(kind, names)| names.iter().filter(|n| !n.is_empty()).map(move |n| (kind, n.as_str())))
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub enum Source {
    #[default]
    #[serde(rename = "見た")]
    Seen,
    #[serde(rename = "聞いた")]
    Heard,
}

/// 出来事の中身の印。しまうときに付け、夜の答えでは変えない
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub enum Content {
    /// ほめた・いやがったという反応だけ（事実も理由も望みもない）
    #[serde(rename = "評判")]
    Praise,
    /// 事実・理由・望みがある
    #[serde(rename = "知らせ")]
    News,
}

/// 出来事
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    #[serde(rename = "日")]
    pub day: u32,
    #[serde(rename = "文")]
    pub text: String,
    #[serde(rename = "大事", default)]
    pub important: bool,
    #[serde(rename = "知り方", default)]
    pub source: Source,
    #[serde(rename = "中身", default, skip_serializing_if = "Option::is_none")]
    pub content: Option<Content>,
    #[serde(flatten)]
    pub tags: Tags,
}

/// 判例（迷って選んだこと）
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Case {
    pub id: String,
    #[serde(rename = "日")]
    pub day: u32,
    #[serde(rename = "場面")]
    pub scene: String,
    #[serde(rename = "迷い")]
    pub options: [String; 2],
    #[serde(rename = "選んだほう")]
    pub chosen: String,
    #[serde(rename = "理由")]
    pub reason: String,
    #[serde(rename = "当てはまるとき")]
    pub when: String,
    #[serde(rename = "もとの出来事")]
    pub sources: Vec<String>,
    #[serde(flatten)]
    pub tags: Tags,
}

/// 夜のふり返りで直す中身
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Fix {
    #[serde(rename = "判例")]
    pub case: String,
    #[serde(rename = "根拠")]
    pub evidence: Vec<String>,
    #[serde(rename = "次に選ぶほう")]
    pub chosen: String,
    #[serde(rename = "理由")]
    pub reason: String,
    #[serde(rename = "当てはまるとき")]
    pub when: String,
}

/// 起きたことの記録の 1 つ。これがもとで、点と線はここから作り直せる
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "何")]
pub enum Op {
    #[serde(rename = "出来事")]
    Event(Event),
    #[serde(rename = "判例")]
    Case(Case),
    #[serde(rename = "直し")]
    Fix {
        #[serde(rename = "日")]
        day: u32,
        #[serde(flatten)]
        fix: Fix,
    },
    /// 判例は変えずに、根拠だけを足す
    #[serde(rename = "根拠")]
    Evidence {
        #[serde(rename = "日")]
        day: u32,
        #[serde(rename = "判例")]
        case: String,
        #[serde(rename = "根拠")]
        evidence: Vec<String>,
    },
    /// 思い出して使った
    #[serde(rename = "使った")]
    Used {
        #[serde(rename = "日")]
        day: u32,
        #[serde(rename = "番号")]
        ids: Vec<String>,
    },
    /// 「忘れて」で消した番号（中身は残さない）
    #[serde(rename = "忘れた")]
    Forgot {
        #[serde(rename = "番号")]
        ids: Vec<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    #[serde(rename = "順")]
    pub seq: u64,
    #[serde(flatten)]
    pub op: Op,
}
