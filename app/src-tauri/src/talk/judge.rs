//! 自分から話しかけることばの「候補」と、言うかどうかの判断。
//! 候補を作っただけでは、言ったことにしない。作る前・できたとき・見せる直前の 3 回、いまの会話に照らして決める。

use chrono::{Duration, NaiveDateTime, NaiveTime, Timelike};
use serde::{Deserialize, Serialize};

use super::words::{self, Aspect};
use super::{Ask, Talk};
use crate::chat::Room;

/// 期限を過ぎて捨てたときの理由
pub(super) const EXPIRED: &str = "期限を過ぎた";
/// 会話のあと、自分から雑談を始めるまで待つ長さ（分）のはじめの値
pub const GAP_MINUTES: i64 = 5;
/// 候補を持っておく長さ（言わないうちに過ぎたら捨てる）
const KEEP_HOURS: i64 = 3;
/// これより似ていたら、同じことを言っているとみなす
const SAME_LINE: f64 = 0.6;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Verdict {
    /// 言う
    Deliver,
    /// いまは言わず、持っておく
    Defer,
    /// 捨てる（もう合わない）
    Discard,
    /// 言うほどのことではない
    Silent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Decision {
    pub verdict: Verdict,
    pub reason: &'static str,
}

impl Decision {
    fn new(verdict: Verdict, reason: &'static str) -> Decision {
        Decision { verdict, reason }
    }
}

/// 何のために言うか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Purpose {
    Ask,
    Share,
    Care,
    Greet,
}

/// 自分から話しかけることばの候補（本文は `tasks::Notice` の `text`）。読んでいない「！」と一緒に `tasks.json` に残す
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Candidate {
    pub id: String,
    /// 言う部屋（いつも、言う子との個チャ）
    pub room: Room,
    pub made: NaiveDateTime,
    pub expires: NaiveDateTime,
    pub purpose: Purpose,
    /// 何についてか
    pub keys: Vec<String>,
    /// 聞いていること
    pub asks: Vec<Ask>,
    /// もとにした、短期記憶の「聞いたこと」の番号
    pub evidence: Vec<u64>,
    /// 作り始めたときの、会話の更新番号
    pub rev: u64,
    /// 0（低い）〜1（高い）
    pub priority: f64,
    /// 会話のあとに待つ長さ（分）
    pub gap: i64,
    /// どのルーティンが作ったか
    pub from: String,
    /// 行動意図の種類（`ActionIntent` の `kind`）。したことではなく、したい気持ち
    pub intent: String,
    /// デスクトップ通知には出した（使う人は読んだかもしれない）
    #[serde(default)]
    pub shown: bool,
}

/// 頭脳がひとことに添える、構造にした情報（同じ 1 回の呼び出しの中で書いてもらう）
#[derive(Debug, Default, PartialEq)]
pub struct Meta {
    pub topic: Option<String>,
    pub about: Option<String>,
    pub purpose: Option<String>,
    pub need: Option<String>,
}

/// ひとことの本文と、添えた情報を分ける。情報がなければ、本文だけ
pub fn split_meta(line: &str) -> (String, Meta) {
    let line = line.trim();
    let Some(start) = ["［話題", "[話題"].iter().filter_map(|m| line.rfind(m)).max() else {
        return (line.to_string(), Meta::default());
    };
    let rest = &line[start..];
    let end = rest.find(['］', ']']).unwrap_or(rest.len());
    let mut meta = Meta::default();
    for part in rest[..end].trim_start_matches(['［', '[']).split(['｜', '|']) {
        let Some((name, value)) = part.split_once(['=', '＝', '：', ':']) else { continue };
        let value = value.trim();
        let value = (!value.is_empty() && !["なし", "ない", "-"].contains(&value)).then(|| value.to_string());
        match name.trim() {
            "話題" => meta.topic = value,
            "知りたいこと" => meta.about = value,
            "目的" => meta.purpose = value,
            "必要度" => meta.need = value,
            _ => {}
        }
    }
    let after = rest[end..].trim_start_matches(['］', ']']).trim();
    (format!("{}\n{after}", line[..start].trim()).trim().to_string(), meta)
}

/// 頭脳が「いまは話しかけない」と答えたか
pub fn is_silent(line: &str) -> bool {
    let t = line.trim().trim_matches(['`', '。', '.', '「', '」']);
    t.is_empty() || ["SILENT", "NONE", "PASS"].iter().any(|w| t.eq_ignore_ascii_case(w))
}

/// いつまでなら、言ってもおかしくないか
fn expires(line: &str, now: NaiveDateTime) -> NaiveDateTime {
    let mut until = now + Duration::hours(KEEP_HOURS);
    if words::bound_to_now(line) {
        until = now + Duration::minutes(30);
    }
    if words::bound_to_today(line) {
        until = until.min((now.date() + Duration::days(1)).and_time(NaiveTime::MIN));
    }
    if line.contains("おはよ") {
        let noon = now.date().and_time(NaiveTime::MIN) + Duration::hours(12);
        until = until.min(if now.hour() < 11 { noon } else { now + Duration::hours(1) });
    }
    until
}

/// 候補のもと：どの部屋の、どのルーティンが、いつの会話を見て作ったか
pub struct Origin<'a> {
    pub id: String,
    pub room: Room,
    pub from: &'a str,
    /// 頭脳に頼む前の、会話の更新番号
    pub rev: u64,
    pub gap: i64,
}

/// ひとことを候補にする
pub fn candidate(talk: &Talk, origin: Origin, line: &str, meta: &Meta, now: NaiveDateTime) -> Candidate {
    let mut keys = words::keys(line);
    for key in meta.topic.as_deref().map(words::keys).unwrap_or_default() {
        if keys.len() < words::KEYS && !keys.contains(&key) {
            keys.push(key);
        }
    }
    let mut asks = super::asks(line, &keys);
    // 頭脳が「何を知りたいか」を書いていて、文からは読み取れなかったときに補う
    if let Some(about) = &meta.about {
        let aspect = words::aspect(about);
        for ask in asks.iter_mut().filter(|a| a.aspect == Aspect::Other) {
            ask.aspect = aspect;
        }
        if asks.is_empty() && meta.purpose.as_deref() == Some("質問") {
            asks.push(Ask { keys: keys.clone(), aspect, text: super::clip(line, super::LINE_CHARS) });
        }
    }
    let purpose = match meta.purpose.as_deref() {
        Some("気づかい") => Purpose::Care,
        Some("あいさつ") => Purpose::Greet,
        _ if !asks.is_empty() => Purpose::Ask,
        _ => Purpose::Share,
    };
    let priority = match meta.need.as_deref() {
        Some("低") => 0.1,
        Some("高") => 0.9,
        _ => 0.5,
    };
    let intent = match purpose {
        Purpose::Ask => "Listen",
        Purpose::Care => "Encourage",
        Purpose::Share | Purpose::Greet => "Explore",
    };
    let evidence = talk.facts.iter().filter(|f| !f.void && words::related(&f.keys, &keys)).map(|f| f.id).collect();
    Candidate {
        id: origin.id,
        room: origin.room,
        made: now,
        expires: expires(line, now),
        purpose,
        keys,
        asks,
        evidence,
        rev: origin.rev,
        priority,
        gap: origin.gap,
        from: origin.from.to_string(),
        intent: intent.into(),
        shown: false,
    }
}

/// いま、自分から雑談を始めるのを待つ理由。なければ None。グループで話しているあいだも待つ
pub fn hold(talk: &Talk, group: &Talk, gap: i64, busy: bool, now: NaiveDateTime) -> Option<&'static str> {
    if busy {
        return Some("返事を考えている");
    }
    if [talk, group].iter().any(|t| t.alone_until.is_some_and(|until| now < until)) {
        return Some("そっとしておいてほしいと言われた");
    }
    // つらそうなときは、ふだんより長く待つ
    let gap = if talk.feeling(now).is_some_and(|(f, _)| f.heavy()) { gap * 2 } else { gap };
    // 時計が戻ったときに、ずっと待ち続けない
    let since = talk.active.max(group.active).map(|at| (now - at).num_seconds()).filter(|s| *s >= 0);
    since.is_some_and(|s| s < gap * 60).then_some("話したばかり")
}

/// 候補を、いま言うか。`group` は同じ子がいるグループの会話（グループで答えてもらったことを、個チャで聞き直さない。中身は渡さない）
pub fn judge(talk: &Talk, group: &Talk, c: &Candidate, line: &str, busy: bool, now: NaiveDateTime) -> Decision {
    use Verdict::*;
    if now >= c.expires || now < c.made - Duration::hours(1) {
        return Decision::new(Discard, EXPIRED);
    }
    let gone = talk.gone.iter().any(|g| g.hits(line, &c.keys, c.rev < g.rev)) || group.gone.iter().any(|g| g.hits(line, &c.keys, c.made <= g.at));
    if gone || c.evidence.iter().any(|id| talk.facts.iter().all(|f| f.id != *id || f.void)) {
        return Decision::new(Discard, "もとの記憶が消えたか、直された");
    }
    if [talk, group].iter().any(|t| t.refused(&c.keys, now)) {
        return Decision::new(Discard, "話したくないと言われた話題");
    }
    // 何を聞いているか分かる質問は、下の質問の状態で決める（「結果出たよ」と言われたら、同じ形で聞いてよい）
    let known = !c.asks.is_empty() && c.asks.iter().all(|a| a.aspect != Aspect::Other);
    let same = |text: &str| {
        let keys = words::keys(text);
        let other = !keys.is_empty() && !c.keys.is_empty() && !words::related(&keys, &c.keys);
        !other && words::likeness(text, line) >= SAME_LINE
    };
    if !known && talk.lines.iter().any(|l| !l.user && now - l.at < Duration::hours(24) && same(&l.text)) {
        return Decision::new(Discard, "もう言った");
    }
    if let Some(reason) = c.asks.iter().find_map(|ask| [talk, group].iter().find_map(|t| t.asked(ask, now))) {
        return Decision::new(Discard, reason);
    }
    // 作り始めたあとに、使う人が話した
    let moved = talk.user_rev > c.rev;
    if let Some((f, _)) = talk.feeling(now) {
        if f.hurt() && c.asks.iter().any(|a| a.aspect == Aspect::Outcome) {
            return Decision::new(Discard, "つらそうなときに、結果を聞かない");
        }
        // 気持ちを知らずに作ったことばは、落ち着くまで待つ
        if f.heavy() && moved {
            return Decision::new(Defer, "使う人の気持ちが変わった");
        }
    }
    if moved && talk.current(now).is_some_and(|t| t.rev > c.rev && words::related(&t.keys, &c.keys)) {
        return Decision::new(Discard, "その話は、もう先に進んだ");
    }
    if c.priority < 0.2 {
        return Decision::new(Silent, "言うほどのことではない");
    }
    match hold(talk, group, c.gap, busy, now) {
        Some(reason) => Decision::new(Defer, reason),
        None => Decision::new(Deliver, "いまの会話と食いちがわない"),
    }
}
