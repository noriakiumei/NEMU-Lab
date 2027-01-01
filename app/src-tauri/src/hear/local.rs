//! 相づち・あいさつ・お礼などの短い声かけに、AI に送らず、この PC の中だけで返す（決定 099）。
//! 話しかけられたかの見分け（gate.rs）の後ろに置く。ことばの全部が決めた形に一致し、ほかに当てはまることが 1 つもないときだけ返す。
//! 迷ったら AI に渡す。ふつうの会話の返事は、ここでは作らない

use std::sync::Mutex;
use std::time::{Duration, Instant};

/// PC の中での返し方
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    /// 声を出さずにうなずく
    Nod,
    /// 決まった短いことば（録音があれば、声のワーカーが録音を使う）
    Say(&'static str),
}

impl Reply {
    /// AI に伝えるときの言い方
    pub fn told(self) -> &'static str {
        match self {
            Reply::Nod => "（うなずいただけ）",
            Reply::Say(line) => line,
        }
    }
}

const NODS: &[&str] = &[
    "うん", "うんうん", "うんうんうん", "はい", "はいはい", "へえ", "へー", "へぇ", "ほう", "ほー", "ふーん", "ふうん", "ふんふん", "そっか", "そっかー", "そうか", "そうなんだ", "そうなのね", "そうだね", "そうだよね", "そうね",
    "そうですね", "なるほど", "なるほどね", "わかった", "分かった",
];

/// あいさつ・お礼と、返すことば
const SAYS: &[(&[&str], &str)] = &[
    (&["おはよう", "おはよ", "おはよー", "おはようございます"], "おはよう！"),
    (&["こんにちは", "こんにちわ"], "こんにちは！"),
    (&["こんばんは", "こんばんわ"], "こんばんは！"),
    (&["ただいま", "ただいまー"], "おかえり！"),
    (&["いってきます", "行ってきます"], "いってらっしゃい！"),
    (&["おやすみ", "おやすみなさい", "おやすみね"], "おやすみ〜"),
    (&["おつかれ", "おつかれさま", "お疲れ", "お疲れさま", "お疲れ様", "おつかれさまです", "お疲れ様です"], "おつかれさま！"),
    (&["ありがとう", "ありがと", "ありがとうね", "ありがとね", "ありがとー", "ありがとうございます", "サンキュー"], "どういたしまして〜"),
    (&["バイバイ", "ばいばい", "またね", "じゃあね", "またあとでね"], "またね〜"),
];

const NAMES: [&str; 6] = ["ネムちゃん", "ねむちゃん", "ネムくん", "ネムさん", "ネム", "ねむ"];

/// 名前と区切りを除いた、ことばのまとまり。たずねる形（？）は None
fn clauses(text: &str) -> Option<Vec<&str>> {
    if text.contains(['？', '?']) {
        return None;
    }
    Some(
        text.split(['。', '、', '！', '!', '，', ',', '.', ' ', '　', '\n'])
            .map(|clause| {
                let mut clause = clause.trim_matches(['〜', '～', '♪', '…']);
                for name in NAMES {
                    clause = clause.strip_prefix(name).unwrap_or(clause);
                    clause = clause.strip_suffix(name).unwrap_or(clause);
                }
                clause.trim_matches(['〜', '～', '♪', '…'])
            })
            .filter(|clause| !clause.is_empty())
            .collect(),
    )
}

/// ことばの全部が、決めた形に一致するか。あいさつ・お礼があれば、はじめのそれに返し、相づちだけならうなずく。
/// 名前だけは、呼んでいるので None
pub fn form(text: &str) -> Option<Reply> {
    let clauses = clauses(text)?;
    let mut said = None;
    for clause in &clauses {
        match SAYS.iter().find(|(words, _)| words.contains(clause)) {
            Some((_, line)) => said = said.or(Some(Reply::Say(line))),
            None if NODS.contains(clause) => {}
            None => return None,
        }
    }
    said.or((!clauses.is_empty()).then_some(Reply::Nod))
}

/// ことばのほかに、AI に渡すわけになるもの
#[derive(Debug, Clone, Copy, Default)]
pub struct Scene {
    /// NEMU. がたずねたあと・確認を待っている
    pub asked: bool,
    /// 気持ちが重いと分かっている（話の中身か、声の調子）
    pub heavy: bool,
    /// 通話している（友達に向けたことばかもしれない）
    pub call: bool,
    /// 考えている・読み上げている・送るのを待っていることばがある・声に割り込んだ
    pub busy: bool,
}

/// この PC の中で返した、直前のやりとり
#[derive(Debug, Clone)]
pub struct Last {
    at: Instant,
    said: String,
    reply: Reply,
}

/// これより前の返事は、言い直し・呼び直しとみない
const AGAIN: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    /// この PC の中で返す
    Local(Reply),
    /// すぐ前に PC の中で返したことを言い直した・呼び直した。前のことば（said）と一緒に AI に渡す
    Again { said: String, reply: Reply },
    /// いつもどおり AI に渡す
    Ai,
}

pub fn route(text: &str, scene: Scene, last: Option<&Last>, now: Instant) -> Route {
    if let Some(last) = last.filter(|last| now.saturating_duration_since(last.at) <= AGAIN) {
        if again(text, &last.said) {
            return Route::Again { said: last.said.clone(), reply: last.reply };
        }
    }
    if scene.asked || scene.heavy || scene.call || scene.busy {
        return Route::Ai;
    }
    form(text).map_or(Route::Ai, Route::Local)
}

/// 同じことの言い直し、「ねえ」の呼び直し、名前だけ、「ちゃんと答えて」
fn again(text: &str, before: &str) -> bool {
    let core = |text: &str| clauses(&text.replace(['？', '?'], "。")).unwrap_or_default().concat();
    let now = core(text);
    now.is_empty() && !text.trim().is_empty() || now == core(before) || ["ねえ", "ねぇ", "ねー"].iter().any(|call| now.starts_with(call)) || ["ちゃんと答え", "ちゃんと返事", "ちゃんとこたえ"].iter().any(|ask| now.contains(ask))
}

static LAST: Mutex<Option<Last>> = Mutex::new(None);

fn last() -> std::sync::MutexGuard<'static, Option<Last>> {
    LAST.lock().unwrap_or_else(|e| e.into_inner())
}

/// 覚えを変えずに、どうするかだけを見る（返事を先に考え始めるかを決める）
pub fn peek(text: &str, scene: Scene) -> Route {
    route(text, scene, last().as_ref(), Instant::now())
}

/// 話し終わったことばをどうするか決めて、覚える。AI に渡したら、直前のやりとりは忘れる
pub fn take(text: &str, scene: Scene) -> Route {
    let mut last = last();
    let now = Instant::now();
    let route = route(text, scene, last.as_ref(), now);
    *last = match route {
        Route::Local(reply) => Some(Last { at: now, said: text.trim().to_string(), reply }),
        _ => None,
    };
    route
}

#[cfg(test)]
mod tests;
