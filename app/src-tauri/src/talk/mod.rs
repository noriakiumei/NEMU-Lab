//! 会話の短期記憶（V2.1）：いま何を話していて、自分が何を言い、何を聞き、相手が何を答えたかを、部屋ごとに覚えておく。
//!
//! チャットの頭脳（`chat/` の `AGENTS`）とルーティンの頭脳（`ROUTINE_AGENTS`）は別の会話なので、そのままでは、
//! 一方が言ったことをもう一方が知らない。ここを両方が見ることで、どちらが話しても同じ 1 人として話がつながる。
//!
//! - 書くのは、使う人が話した（`heard`）・NEMU. が言った（`said`、`commit`）・忘れた（`forget`）・記憶を直した（`revised`）ときだけ。時計で動くものはない
//! - 読むのは、ルーティンの頼み（`begin`）・チャットの前置き（`for_chat`）・自分から話しかけるかの判断（`judge.rs`）
//! - AI は呼ばない。日本語の読み取りは `words.rs`
//! - 事実・推測・まだ分からないことを分ける。事実は、使う人が自分のこととして言ったことだけ。NEMU. が言ったことからは作らない
//! - 部屋（ネム・ネルカ・グループ）ごとに別。グループで聞いたことは、個チャで聞き直さないためにだけ使う。内緒の話は文を残さない
//!
//! 起動し直しても話がつながるように、暗号化（この Windows のユーザー専用）して `talk.bin` に残す。長期記憶ではないので、古くなったら消す。
//!
//! 鍵をかける順番：`tasks` の記録 → ここ。ここの鍵をかけたまま `tasks` は呼ばない。

pub mod guess;
pub mod judge;
pub mod words;

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use chrono::{Datelike, Duration, Local, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

use crate::chat::early::When;
use crate::chat::Room;
use crate::memory::Owner;
use judge::{Candidate, Decision, Verdict};
use words::{Aspect, Feeling, Refusal};
pub use words::{asks_to_keep, open_keys, secret};

/// 記憶の使い方の指示に足す文（`memory::instructions`）
pub const GUIDE: &str = "
- ときどき「（いまの会話）」で始まる知らせが届く。チャットの外で話したこともふくめた、会話のいまの状態で、NEMU. のアプリが作っている。読み上げない。
- 使う人の仕事・開発・予定の話は、「箱庭」と言われない限り現実のこと。箱庭の出来事とすり替えない。
- 直前に自分が言ったことや、もう答えてもらったことを、知らないように聞き直さない。同じことを言い方だけ変えて聞かない。答えが返ってこなければ、待つ。
- 相手が悔しそう・つらそうなときは、まず受け止める。結果や順位を問いつめない。励ます・話を聞く・黙ってそばにいるなど、どうするかは自分の性格で選ぶ。
- 相手の気持ちや、言われていないこと（順位・受賞・結果など）は推測。決めつけて話さないし、記憶に事実として書かない。自分が言ったことを、使う人が言ったこととして書かない。
- 使う人が言い直したら、新しいほうが正しい。記憶に古いほうがあれば memory_edit で直す。
- 記憶に書くときは「昨日」「明日」を日付に直す。いつのことか分からなければ、日付を決めずにそう書く。";

/// 部屋ごとに覚えておく数と長さ
const LINES: usize = 20;
const LINE_CHARS: usize = 120;
const TOPICS: usize = 5;
const QUESTIONS: usize = 24;
const FACTS: usize = 12;
const REFUSALS: usize = 16;
const GONE: usize = 12;
const TRACES: usize = 60;
/// 外してほしい条件を覚えておく数と長さ（時間）
const CONDITIONS: usize = 5;
const CONDITION_KEEP: i64 = 12;
/// 頭脳に伝える、終わった話の数
const CLOSED: usize = 4;
/// 覚えておく長さ（時間）：発言・質問や事実・話したくない話題
const LINES_KEEP: i64 = 24;
const STATE_KEEP: i64 = 7 * 24;
const REFUSAL_KEEP: i64 = 60 * 24;
/// 話題が「いまの話」である長さ（分）
const CURRENT: i64 = 60;
/// 聞いたあと、次のことばを「その返事」とみなす長さ（分）
const REPLY: i64 = 30;
/// 気持ちの推測の確からしさが半分になる長さ（分）と、使うのをやめる境目
const FADE: f64 = 90.0;
const FAINT: f64 = 0.35;
/// 文の近さだけで、同じ質問とみなす境目（何を知りたいか読み取れないとき）
const SAME_ASK: f64 = 0.5;

/// どこで言ったか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Source {
    Chat,
    /// 自分から話しかけた
    Routine,
    /// 予定・見回り・任せた作業などの知らせ
    Notice,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Line {
    pub user: bool,
    /// 言った子（使う人なら None）
    who: Option<Owner>,
    pub text: String,
    pub at: NaiveDateTime,
    source: Source,
    /// 内緒の話（文は空）
    #[serde(default)]
    secret: bool,
    /// 「内緒の話なんだけど」のような前置きだけで、中身はまだ
    #[serde(default)]
    opens: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Topic {
    pub keys: Vec<String>,
    since: NaiveDateTime,
    /// 最後にこの話をしたときと、そのときの更新番号
    pub at: NaiveDateTime,
    pub rev: u64,
    #[serde(default)]
    secret: bool,
}

/// 何について、何を知りたいか
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ask {
    pub keys: Vec<String>,
    pub aspect: Aspect,
    pub text: String,
}

impl Ask {
    /// 同じことを聞いているか
    fn same(&self, other: &Ask) -> bool {
        if self.aspect == Aspect::Other || other.aspect == Aspect::Other {
            return words::likeness(&self.text, &other.text) >= SAME_ASK;
        }
        let vague = self.keys.is_empty() || other.keys.is_empty();
        self.aspect == other.aspect
            && (words::related(&self.keys, &other.keys) || (vague && (self.aspect.daily() || self.keys.len() == other.keys.len())))
    }
}

/// 質問の状態。「失効」は、聞き直さない長さが過ぎたこと（`Question::over`。聞いていないのと同じ）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Answered {
    /// まだ聞いていない（状況が動いて、また聞いてよくなったものもふくむ）
    Open,
    /// 聞いて、答えを待っている
    Waiting,
    Partly,
    Yes,
    Refused,
    /// 「まだ分からない」「あとで」
    Later,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Question {
    ask: Ask,
    state: Answered,
    /// 聞いた回数（聞く前に話してくれたことなら 0）
    times: u32,
    at: NaiveDateTime,
    #[serde(default)]
    secret: bool,
}

impl Question {
    /// もう一度聞いてよくなるまでの長さ。None なら、聞き直さない
    fn wait(&self) -> Option<Duration> {
        match self.state {
            Answered::Open => Some(Duration::zero()),
            Answered::Waiting if self.times >= 2 => Some(Duration::days(3)),
            Answered::Waiting => Some(Duration::hours(12)),
            Answered::Partly | Answered::Later => Some(Duration::hours(6)),
            Answered::Yes if self.ask.aspect == Aspect::Meal => Some(Duration::hours(4)),
            Answered::Yes | Answered::Refused => None,
        }
    }

    fn over(&self, now: NaiveDateTime) -> bool {
        // 今日やりたいこと・体調などは、次の日にはまた聞いてよい
        (self.ask.aspect.daily() && now.date() != self.at.date()) || self.wait().is_some_and(|w| now - self.at >= w)
    }

    fn reason(&self) -> &'static str {
        match self.state {
            Answered::Yes => "もう答えてもらった",
            Answered::Partly => "少し答えてもらったばかり",
            Answered::Later => "まだ分からないと言われた",
            Answered::Refused => "話したくないと言われた",
            Answered::Open | Answered::Waiting => "もう聞いて、答えを待っている",
        }
    }
}

/// 使う人が、自分のこととして言ったこと
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Fact {
    pub id: u64,
    pub keys: Vec<String>,
    aspect: Aspect,
    text: String,
    values: Vec<String>,
    /// 言ったとき
    told: NaiveDateTime,
    /// その出来事があった日（言ったことから分かるときだけ）
    day: Option<NaiveDate>,
    /// 「たぶん」「〜かも」ではなく、言い切った
    certain: bool,
    /// 言い直したので、もう使わない
    pub void: bool,
    #[serde(default)]
    secret: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Refused {
    keys: Vec<String>,
    at: NaiveDateTime,
    /// None なら、使う人が自分でその話を出すまで
    until: Option<NaiveDateTime>,
    #[serde(default)]
    secret: bool,
}

/// 使う人が、提案から外してほしいと言ったこと（「駅前以外で」「そこはもう行った」）
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Condition {
    text: String,
    at: NaiveDateTime,
}

/// 消した・直した記憶。これをもとにした候補は言わない
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Gone {
    words: Vec<String>,
    keys: Vec<String>,
    values: Vec<String>,
    pub at: NaiveDateTime,
    pub rev: u64,
}

impl Gone {
    /// `before`：消す前に作り始めたことばか。消したあとに作ったものは、消したことばがそのまま出てくるときだけ止める
    pub fn hits(&self, line: &str, keys: &[String], before: bool) -> bool {
        self.words.iter().any(|w| line.contains(w.as_str()))
            || before && (words::related(&self.keys, keys) || words::outcomes(line).iter().chain(&words::singles(line)).any(|v| self.values.contains(v)))
    }
}

/// 部屋 1 つの短期記憶
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Talk {
    /// 会話が進むたびに増える更新番号と、使う人が最後に話したときの番号
    pub rev: u64,
    pub user_rev: u64,
    /// 最後にチャットで会話した時刻（知らせや、自分から話しかけたことはふくめない）
    pub active: Option<NaiveDateTime>,
    pub lines: VecDeque<Line>,
    /// 新しい順。先頭が、いまの話題
    topics: Vec<Topic>,
    questions: Vec<Question>,
    pub facts: Vec<Fact>,
    refusals: Vec<Refused>,
    #[serde(default)]
    conditions: Vec<Condition>,
    pub gone: VecDeque<Gone>,
    /// 使う人の気持ちの推測・確からしさ・そう思ったとき
    mood: Option<(Feeling, f64, NaiveDateTime)>,
    pub alone_until: Option<NaiveDateTime>,
    next_fact: u64,
    /// NEMU. のいちばん新しい発言にあった申し出と、その発言の時刻（長い返事は、記録の文では後ろが切れる）
    #[serde(default)]
    offer: Option<(String, NaiveDateTime)>,
}

/// 文の中の質問。`fallback` は、質問の文だけでは何のことか分からないときの話題
fn asks(text: &str, fallback: &[String]) -> Vec<Ask> {
    let mut out: Vec<Ask> = Vec::new();
    for clause in words::clauses(text).iter().filter(|c| c.question) {
        let mut keys = words::keys(clause.text);
        let aspect = words::aspect(clause.text);
        // 「ちょっと気になってた」だけなら、前の質問の続き
        if keys.is_empty() && aspect == Aspect::Other && !out.is_empty() {
            continue;
        }
        if keys.is_empty() {
            keys = fallback.to_vec();
        }
        let ask = Ask { keys, aspect, text: clip(clause.text, LINE_CHARS) };
        if !out.iter().any(|a| a.same(&ask)) {
            out.push(ask);
        }
    }
    out
}

impl Talk {
    /// いまの話題（`CURRENT` 分より前の話は、もういまの話ではない）
    pub fn current(&self, now: NaiveDateTime) -> Option<&Topic> {
        self.topics.first().filter(|t| now - t.at < Duration::minutes(CURRENT))
    }

    fn current_keys(&self, now: NaiveDateTime) -> Vec<String> {
        self.current(now).map(|t| t.keys.clone()).unwrap_or_default()
    }

    /// 使う人の気持ちの推測（時間がたつほど弱くなる。薄れたら None）
    pub fn feeling(&self, now: NaiveDateTime) -> Option<(Feeling, f64)> {
        let (kind, strength, at) = self.mood?;
        let minutes = (now - at).num_seconds().max(0) as f64 / 60.0;
        let left = strength * 0.5_f64.powf(minutes / FADE);
        (left >= FAINT).then_some((kind, left))
    }

    /// 話したくないと言われた話題か
    pub fn refused(&self, keys: &[String], now: NaiveDateTime) -> bool {
        self.refusals.iter().any(|r| r.until.is_none_or(|u| now < u) && words::related(&r.keys, keys))
    }

    /// `ask` を聞かないほうがよければ、その理由
    pub fn asked(&self, ask: &Ask, now: NaiveDateTime) -> Option<&'static str> {
        // 何の結果か言わずに結果だけ話してくれたときは、しばらくはその話だとみなす
        let recent = |q: &Question| q.ask.aspect == ask.aspect && now - q.at < Duration::hours(3);
        let vague = |q: &Question| q.state == Answered::Yes && q.ask.keys.is_empty() && recent(q);
        // 「あれ、うまくいった？」のように、何のことか言わずに聞くのは、少し前に聞いたことの続きだとみなす
        let again = |q: &Question| ask.keys.is_empty() && ask.aspect != Aspect::Other && recent(q);
        self.questions.iter().find(|q| !q.over(now) && (q.ask.same(ask) || vague(q) || again(q))).map(Question::reason)
    }

    /// 使う人が話し始めた（まだ中身は受け取っていない）。作っている途中の雑談は、古い会話を見て作ったものになる
    fn arrive(&mut self, now: NaiveDateTime) {
        self.rev += 1;
        self.user_rev = self.rev;
        self.active = Some(now);
    }

    /// 使う人が話した。`hint` は、通知で見せた（まだ会話には出ていない）ひとことの話題
    fn heard(&mut self, text: &str, hint: &[String], now: NaiveDateTime) {
        self.prune(now);
        self.arrive(now);
        let Hush { secret, back } = self.hushed(text, now);
        if back {
            self.hush();
        }
        let recent = |at: NaiveDateTime| now - at < Duration::minutes(REPLY);
        let answering = self.lines.back().is_some_and(|l| !l.user && recent(l.at));
        self.push(Line { user: true, who: None, text: if secret { String::new() } else { clip(text, LINE_CHARS) }, at: now, source: Source::Chat, secret, opens: !back && words::secret(text) && words::open_keys(text).is_empty() });
        self.feel(text, now);
        self.limit(text, secret, now);
        let said = words::keys(text);

        match words::refusal(text) {
            Some(Refusal::Alone) => {
                self.alone_until = Some(now + Duration::hours(3));
                return;
            }
            Some(kind) => return self.refuse(kind, said, secret, now),
            None => {}
        }
        // 使う人が自分でその話を出したら、また話してよい
        self.refusals.retain(|r| !words::related(&r.keys, &said));
        self.questions.retain(|q| q.state != Answered::Refused || !words::related(&q.ask.keys, &said));

        // 何の話か：言ったことば → いま答えを待っている質問 → 通知で見せたひとこと → いまの話題
        let waiting = self.questions.iter().rev().find(|q| q.state == Answered::Waiting && recent(q.at)).map(|q| q.ask.keys.clone());
        let about = [said, waiting.unwrap_or_default(), hint.to_vec(), self.current_keys(now)].into_iter().find(|k| !k.is_empty()).unwrap_or_default();
        self.touch_topic(&about, secret, now);
        if words::corrects(text) {
            self.correct(text, &about, now);
        }
        self.learn(text, &about, secret, now);
        self.answer(text, &about, answering, secret, now);
    }

    /// 外してほしい条件を覚える。「条件はなしで」「条件は忘れて」なら、全部やめる
    fn limit(&mut self, text: &str, secret: bool, now: NaiveDateTime) {
        // 「忘れて」は、何を指すか分からなくても、条件を全部やめる（忘れたはずのことを添え続けない）
        if words::lifts_conditions(text) {
            self.conditions.clear();
            return;
        }
        // 内緒の話は、文を残さない
        if secret {
            return;
        }
        for said in words::conditions(text) {
            let said = clip(said, LINE_CHARS);
            self.conditions.retain(|c| c.text != said);
            self.conditions.push(Condition { text: said, at: now });
        }
        trim(&mut self.conditions, CONDITIONS);
    }

    /// 使う人のことば `text` は、内緒の話か。内緒の話のあとに、話題を替えずに続けたことばもふくむ
    fn hushed(&self, text: &str, now: NaiveDateTime) -> Hush {
        let last = self.lines.iter().rev().find(|l| l.user && l.source == Source::Chat);
        let back = words::takes_back(text, &last.map(|l| words::open_keys(&l.text)).unwrap_or_default());
        let keys = words::open_keys(text);
        let topic = self.current(now).filter(|t| t.secret);
        let goes_on = if keys.is_empty() {
            let fresh = |at: NaiveDateTime| now - at < Duration::minutes(CURRENT);
            topic.is_some()
                || last.is_some_and(|l| l.secret && fresh(l.at))
                || self.questions.iter().rev().find(|q| q.state == Answered::Waiting && now - q.at < Duration::minutes(REPLY)).is_some_and(|q| q.secret)
        } else {
            // 前置きの次のことばが、内緒の中身
            topic.is_some_and(|t| words::related(&t.keys, &keys)) || last.is_some_and(|l| l.opens && now - l.at < Duration::minutes(REPLY))
        };
        Hush { secret: words::secret(text) || goes_on, back }
    }

    /// 「今の内緒ね」：使う人のすぐ前のことばから後ろを、内緒の話にする
    fn hush(&mut self) {
        let Some(from) = self.lines.iter().rposition(|l| l.user && l.source == Source::Chat) else { return };
        let since = self.lines[from].at;
        for line in self.lines.iter_mut().skip(from) {
            line.secret = true;
            line.text.clear();
        }
        for topic in self.topics.iter_mut().filter(|t| t.at >= since) {
            topic.secret = true;
        }
        for fact in self.facts.iter_mut().filter(|f| f.told >= since) {
            fact.secret = true;
            fact.text.clear();
        }
        for question in self.questions.iter_mut().filter(|q| q.at >= since) {
            question.secret = true;
            question.ask.text.clear();
        }
        for refused in self.refusals.iter_mut().filter(|r| r.at >= since) {
            refused.secret = true;
        }
        self.conditions.retain(|c| c.at < since);
        self.offer = self.offer.take().filter(|(_, at)| *at < since);
    }

    fn feel(&mut self, text: &str, now: NaiveDateTime) {
        let Some((kind, strength)) = words::feeling(text) else { return };
        // 同じ向きの弱いしるしでは、前の強い気持ちを上書きしない
        if self.feeling(now).is_none_or(|(k, left)| k == kind || strength >= left || k.heavy() != kind.heavy()) {
            self.mood = Some((kind, strength, now));
        }
    }

    fn refuse(&mut self, kind: Refusal, said: Vec<String>, secret: bool, now: NaiveDateTime) {
        let keys = if said.is_empty() { self.current_keys(now) } else { said };
        if keys.is_empty() {
            // 何の話か分からなければ、しばらく自分からは話しかけない
            self.alone_until = Some(now + Duration::hours(1));
            return;
        }
        let until = (kind == Refusal::Later).then(|| now + Duration::hours(12));
        for q in self.questions.iter_mut().filter(|q| q.state != Answered::Yes && words::related(&q.ask.keys, &keys)) {
            q.state = if until.is_some() { Answered::Later } else { Answered::Refused };
            q.at = now;
        }
        self.refusals.retain(|r| r.keys != keys);
        self.refusals.push(Refused { keys, at: now, until, secret });
        trim(&mut self.refusals, REFUSALS);
    }

    /// 話題を先頭に出す。なければ足す
    fn touch_topic(&mut self, keys: &[String], secret: bool, now: NaiveDateTime) {
        if keys.is_empty() {
            return;
        }
        let mut topic = match self.topics.iter().position(|t| words::related(&t.keys, keys)) {
            Some(i) => self.topics.remove(i),
            None => Topic { keys: Vec::new(), since: now, at: now, rev: self.rev, secret },
        };
        for key in keys {
            if topic.keys.len() < words::KEYS && !topic.keys.contains(key) {
                topic.keys.push(key.clone());
            }
        }
        topic.at = now;
        topic.rev = self.rev;
        topic.secret |= secret;
        self.topics.insert(0, topic);
        self.topics.truncate(TOPICS);
    }

    /// 言い直し：前に聞いた同じ話を、使わないようにする
    fn correct(&mut self, text: &str, about: &[String], now: NaiveDateTime) {
        if words::outcomes(text).is_empty() {
            return;
        }
        let same = |f: &&mut Fact| !f.void && f.aspect == Aspect::Outcome && (f.keys.is_empty() || about.is_empty() || words::related(&f.keys, about));
        let Some(old) = self.facts.iter_mut().rev().find(same) else { return };
        old.void = true;
        let values = old.values.clone();
        self.lose(Vec::new(), Vec::new(), values, now);
    }

    fn lose(&mut self, words: Vec<String>, keys: Vec<String>, values: Vec<String>, now: NaiveDateTime) {
        self.gone.push_back(Gone { words, keys, values, at: now, rev: self.rev });
        trim_front(&mut self.gone, GONE);
    }

    /// 使う人が言ったことから、結果などの事実を覚える。願い・仮の話・ほかの人の話は、言い切りとして扱わない
    fn learn(&mut self, text: &str, about: &[String], secret: bool, now: NaiveDateTime) {
        for clause in words::clauses(text).iter().filter(|c| !c.question) {
            // 「優勝じゃなくて準優勝」は、後ろだけが正しい
            let from = ["じゃなくて", "ではなくて"].iter().find_map(|w| clause.text.find(w)).unwrap_or(0);
            let values = words::outcomes(&clause.text[from..]);
            if values.is_empty() {
                continue;
            }
            let certain = words::certain(clause.text);
            if certain {
                // 同じことを新しく聞いたら、前のものは使わない
                for f in self.facts.iter_mut().filter(|f| words::related(&f.keys, about)) {
                    f.void = true;
                }
            }
            self.next_fact += 1;
            self.facts.push(Fact {
                id: self.next_fact,
                keys: about.to_vec(),
                aspect: Aspect::Outcome,
                text: if secret { String::new() } else { clip(clause.text, LINE_CHARS) },
                values,
                told: now,
                day: words::day(text, now.date()),
                certain,
                void: false,
                secret,
            });
        }
        trim(&mut self.facts, FACTS);
    }

    /// 使う人のことばで、質問の状態を進める
    fn answer(&mut self, text: &str, about: &[String], answering: bool, secret: bool, now: NaiveDateTime) {
        // 聞く前に話してくれたことも、答えてもらったのと同じに数える
        for clause in words::clauses(text).iter().filter(|c| !c.question) {
            let aspect = words::aspect(clause.text);
            let state = match aspect {
                Aspect::Other => continue,
                _ if words::unsettled(clause.text) => Answered::Later,
                Aspect::Outcome if words::outcomes(clause.text).is_empty() => {
                    if !words::moved(text) {
                        continue;
                    }
                    Answered::Open
                }
                _ if !words::certain(clause.text) => continue,
                Aspect::Outcome | Aspect::Meal => Answered::Yes,
                _ => Answered::Partly,
            };
            let ask = Ask { keys: about.to_vec(), aspect, text: String::new() };
            match self.questions.iter_mut().find(|q| q.ask.same(&ask)) {
                // 「まだ」のあとに「出たよ」と言われたら、また聞いてよい。答えてもらったあとは、もう聞かない
                Some(q) if q.state != Answered::Yes || state == Answered::Yes || q.over(now) => {
                    q.state = state;
                    q.at = now;
                }
                Some(_) => {}
                None => self.questions.push(Question { ask, state, times: 0, at: now, secret }),
            }
        }
        // 聞いたすぐあとの返事
        let only_asks = words::clauses(text).iter().all(|c| c.question);
        if answering && !only_asks {
            let no_outcome = words::outcomes(text).is_empty();
            let said = words::keys(text);
            for q in self.questions.iter_mut().filter(|q| q.state == Answered::Waiting && now - q.at < Duration::minutes(REPLY)) {
                let outcome = q.ask.aspect == Aspect::Outcome;
                // 結果を聞いたのに、ほかの話が返ってきた。答えてはいないので、待つ
                if outcome && no_outcome && !said.is_empty() && !words::related(&said, &q.ask.keys) {
                    continue;
                }
                q.state = match () {
                    _ if words::unsettled(text) => Answered::Later,
                    _ if outcome && no_outcome && !words::tells_how(text) => Answered::Partly,
                    _ if outcome => Answered::Yes,
                    _ if text.trim().chars().count() <= 3 => Answered::Partly,
                    _ => Answered::Yes,
                };
                q.at = now;
            }
        }
        trim(&mut self.questions, QUESTIONS);
    }

    /// NEMU. が言った。聞いたことは質問として覚える（事実は作らない）
    fn said(&mut self, who: Owner, text: &str, source: Source, secret: bool, now: NaiveDateTime) {
        self.prune(now);
        self.rev += 1;
        // 内緒の話への返事も、内緒にする
        let after_secret = source == Source::Chat && self.lines.iter().rev().find(|l| l.user).is_some_and(|l| l.secret);
        let secret = secret || after_secret || words::secret(text);
        self.offer = words::offer(text).filter(|_| !secret).map(|o| (clip(o, LINE_CHARS), now));
        self.push(Line { user: false, who: Some(who), text: if secret { String::new() } else { clip(text, LINE_CHARS) }, at: now, source, secret, opens: false });
        if source == Source::Chat {
            self.active = Some(now);
        }
        if source == Source::Notice {
            return;
        }
        let keys = words::keys(text);
        // 自分から出した話題は、いまの話題になる。返事の中のことばでは、使う人の話題を変えない
        if source == Source::Routine || self.current(now).is_none() {
            self.touch_topic(&keys, secret, now);
        }
        let fallback = if keys.is_empty() { self.current_keys(now) } else { keys };
        for mut ask in asks(text, &fallback) {
            if secret {
                ask.text.clear();
            }
            match self.questions.iter_mut().find(|q| q.ask.same(&ask)) {
                Some(q) if matches!(q.state, Answered::Yes | Answered::Refused) && !q.over(now) => {}
                Some(q) => {
                    q.times = if q.state == Answered::Waiting { q.times + 1 } else { 1 };
                    q.state = Answered::Waiting;
                    q.at = now;
                    q.ask = ask;
                    q.secret |= secret;
                }
                None => self.questions.push(Question { ask, state: Answered::Waiting, times: 1, at: now, secret }),
            }
        }
        trim(&mut self.questions, QUESTIONS);
    }

    /// 通知で見せたが、返事がなかった質問
    fn unanswered(&mut self, c: &Candidate) {
        for ask in &c.asks {
            if !self.questions.iter().any(|q| q.ask.same(ask)) {
                self.questions.push(Question { ask: ask.clone(), state: Answered::Waiting, times: 1, at: c.made, secret: false });
            }
        }
        trim(&mut self.questions, QUESTIONS);
    }

    /// `gone`（記憶の 1 行か、忘れてと言われたことば）を忘れた
    fn forget(&mut self, gone: &[String], now: NaiveDateTime) {
        self.rev += 1;
        let gone: Vec<String> = gone.iter().map(|w| w.trim().to_string()).filter(|w| !w.is_empty()).collect();
        let keys = gone.iter().flat_map(|w| words::keys(w)).collect();
        let values = gone.iter().flat_map(|w| words::outcomes(w)).collect();
        self.lose(gone, keys, values, now);
        let Some(g) = self.gone.back().cloned() else { return };
        let hit = |text: &str, keys: &[String]| g.hits(text, keys, true);
        self.lines.retain(|l| !hit(&l.text, &words::keys(&l.text)));
        self.facts.retain(|f| !hit(&f.text, &f.keys));
        self.questions.retain(|q| !hit(&q.ask.text, &q.ask.keys));
        self.topics.retain(|t| !hit("", &t.keys));
        self.conditions.retain(|c| !hit(&c.text, &words::keys(&c.text)));
        self.offer = self.offer.take().filter(|(text, _)| !hit(text, &words::keys(text)));
    }

    /// 長期記憶の行を直した。直す前にしかないことばをもとにした候補は言わない
    fn revised(&mut self, old: &str, new: &str, now: NaiveDateTime) {
        let only = |a: Vec<String>, b: Vec<String>| a.into_iter().filter(|x| !b.contains(x)).collect::<Vec<_>>();
        let keys = only(words::keys(old), words::keys(new));
        let values = only([words::outcomes(old), words::singles(old)].concat(), [words::outcomes(new), words::singles(new)].concat());
        if keys.is_empty() && values.is_empty() {
            return;
        }
        self.rev += 1;
        self.lose(Vec::new(), keys, values, now);
    }

    fn push(&mut self, line: Line) {
        self.lines.push_back(line);
        trim_front(&mut self.lines, LINES);
    }

    /// 古くなったものを消す
    fn prune(&mut self, now: NaiveDateTime) {
        let young = |at: NaiveDateTime, hours: i64| now - at < Duration::hours(hours);
        self.lines.retain(|l| young(l.at, LINES_KEEP));
        self.topics.retain(|t| young(t.at, STATE_KEEP));
        self.questions.retain(|q| young(q.at, STATE_KEEP));
        self.facts.retain(|f| young(f.told, STATE_KEEP));
        self.gone.retain(|g| young(g.at, LINES_KEEP));
        self.conditions.retain(|c| young(c.at, CONDITION_KEEP));
        self.refusals.retain(|r| young(r.at, REFUSAL_KEEP) && r.until.is_none_or(|u| now < u));
    }

    /// 頭脳に渡す、最近のやりとり・話題・聞いたことの状態（内緒の話はのぞく）。`skip` は、後ろから数えて入れない発言の数
    fn recent(&self, me: Owner, lines: usize, skip: usize, now: NaiveDateTime) -> Vec<String> {
        let mut out = Vec::new();
        let shown: Vec<&Line> = self.lines.iter().take(self.lines.len() - skip).filter(|l| !l.secret).collect();
        if !shown.is_empty() {
            out.push("- 最近のやりとり：".to_string());
        }
        for l in &shown[shown.len().saturating_sub(lines)..] {
            let who = l.who.map_or("使う人", |o| if o == me { "あなた" } else { o.name() });
            out.push(format!("  - {} {who}「{}」", clock(l.at, now), l.text));
        }
        if let Some(t) = self.current(now).filter(|t| !t.secret) {
            out.push(format!("- いまの話題：{}", t.keys.join("・")));
        }
        for f in self.facts.iter().filter(|f| !f.void && !f.secret) {
            let day = f.day.map(|d| format!("。{}月{}日のこと", d.month(), d.day())).unwrap_or_default();
            let sure = if f.certain { "" } else { "。まだはっきりしない" };
            out.push(format!("- 使う人が言ったこと：「{}」（{}に聞いた{day}{sure}）", f.text, clock(f.told, now)));
        }
        for q in self.questions.iter().filter(|q| q.times > 0 && !q.ask.text.is_empty() && !q.over(now)) {
            let state = match q.state {
                Answered::Yes => "答えてもらった。聞き直さない",
                Answered::Partly => "少し答えてもらった",
                Answered::Later => "まだ分からないと言われた。しばらく聞かない",
                Answered::Waiting => "答えはまだ。どうなったかは知らない。言い方を変えて聞き直さない",
                Answered::Open | Answered::Refused => continue,
            };
            out.push(format!("- あなたが聞いたこと：「{}」（{state}）", q.ask.text));
        }
        out
    }

    /// 頭脳に渡す、話の状態：外してほしい条件・もう終わった話・箱庭の話か現実か。
    /// 新しい会話のはじめ（`fresh`）は、終わった話が `recent` に入るので、重ねない
    fn state(&self, fresh: bool, now: NaiveDateTime) -> Vec<String> {
        let mut out = Vec::new();
        let conditions: Vec<String> = self.conditions.iter().filter(|c| now - c.at < Duration::hours(CONDITION_KEEP)).map(|c| format!("「{}」", c.text)).collect();
        if !conditions.is_empty() {
            out.push(format!("- 使う人が外してほしいと言った条件（同じ頼みが続くあいだは守り、外したものをまた出さない）：{}", conditions.join("／")));
        }
        let last = self.lines.iter().rev().find(|l| l.user && !l.secret);
        // いま言われたばかりのことは、終わった話にしない
        let before = |at: NaiveDateTime| now - at < Duration::hours(LINES_KEEP) && last.is_none_or(|l| at < l.at);
        if !fresh {
            let results: Vec<String> = self.facts.iter().filter(|f| !f.void && !f.secret && f.certain && before(f.told)).map(|f| format!("「{}」", f.text)).collect();
            if !results.is_empty() {
                out.push(format!("- もう聞いた結果（また聞かない）：{}", results[results.len().saturating_sub(CLOSED)..].join("／")));
            }
            let answered: Vec<String> = self
                .questions
                .iter()
                .filter(|q| q.times > 0 && !q.secret && !q.ask.text.is_empty() && q.state == Answered::Yes && !q.over(now) && before(q.at))
                .map(|q| format!("「{}」", q.ask.text))
                .collect();
            if !answered.is_empty() {
                out.push(format!("- もう答えてもらった質問（聞き直さない）：{}", answered[answered.len().saturating_sub(CLOSED)..].join("／")));
            }
        }
        // 箱庭か現実かは、いちばん新しい発言が、いまの話のときだけ
        let current = self.lines.iter().rev().find(|l| l.user).filter(|l| !l.secret && now - l.at < Duration::minutes(CURRENT));
        if let Some(line) = current {
            if words::in_garden(&line.text) {
                out.push("- いまの話は、箱庭の中のこと".to_string());
            } else if ["開発", "仕事", "作業", "制作"].iter().any(|w| line.text.contains(w)) {
                out.push("- いま使う人が言った開発や仕事は、現実のこと。あなたの箱庭の出来事とは別".to_string());
            }
        }
        out
    }

    /// 直前の申し出への返事なら、聞き返さないように、何への返事かを添える。`me` は返事をする子（ほかの子の申し出には付けない）
    fn offered(&self, me: Owner) -> Option<String> {
        let mut back = self.lines.iter().rev();
        let (reply, before, (offer, at)) = (back.next()?, back.next()?, self.offer.as_ref()?);
        let mine = !before.user && before.who == Some(me) && before.at == *at;
        (reply.user && !reply.secret && mine && reply.at - *at < Duration::minutes(REPLY) && words::accepts(&reply.text))
            .then(|| format!("- いまの使う人のことばは、あなたのすぐ前の申し出「{offer}」への返事。何のことか聞き返さず、申し出たことを進める"))
    }

    /// 頭脳に渡す、気をつけること（気持ちの推測・言い直し・話したくない話題）
    fn care(&self, now: NaiveDateTime) -> Vec<String> {
        let mut out = Vec::new();
        if let Some((f, left)) = self.feeling(now) {
            let sure = if left >= 0.6 { "がありそう" } else { "が少しあるかもしれない" };
            out.push(format!("- 使う人の気持ち：{}{sure}（ことばからの推測。確かめていない）", f.label()));
        }
        for f in self.facts.iter().filter(|f| f.void && !f.secret && now - f.told < Duration::hours(LINES_KEEP)) {
            out.push(format!("- 言い直したので、もう正しくないこと：「{}」", f.text));
        }
        let no: Vec<String> = self.refusals.iter().filter(|r| r.until.is_none_or(|u| now < u)).map(|r| r.keys.join("・")).collect();
        if !no.is_empty() {
            out.push(format!("- 使う人が話したくないと言った話題（自分からは出さない）：{}", no.join("／")));
        }
        out
    }

    /// いまの会話の方針と、会話の目的（診断用）
    fn stance(&self, now: NaiveDateTime) -> (&'static str, &'static str) {
        let last = self.lines.iter().rev().find(|l| l.user).map_or("", |l| l.text.as_str());
        let any = |w: &[&str]| w.iter().any(|w| last.contains(w));
        let purpose = match () {
            _ if any(&["お願い", "してほしい", "作って", "調べて", "やって"]) => "頼みごと",
            _ if any(&["どう思う", "相談", "どうしよう", "迷って"]) => "相談",
            _ if self.feeling(now).is_some() => "気持ちを話す",
            _ => "雑談",
        };
        let stance = match self.feeling(now) {
            _ if self.alone_until.is_some_and(|u| now < u) => "そっとしておく",
            Some((f, _)) if f.heavy() => "話を聞く",
            _ => "ふつうに話す",
        };
        (stance, purpose)
    }
}

fn trim<T>(list: &mut Vec<T>, max: usize) {
    let extra = list.len().saturating_sub(max);
    list.drain(..extra);
}

fn trim_front<T>(list: &mut VecDeque<T>, max: usize) {
    while list.len() > max {
        list.pop_front();
    }
}

fn clip(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    line.chars().take(max).collect::<String>() + "…"
}

/// 「11:50」か、別の日なら「12/16 11:50」
fn clock(at: NaiveDateTime, now: NaiveDateTime) -> String {
    let form = if at.date() == now.date() { "%H:%M" } else { "%-m/%-d %H:%M" };
    at.format(form).to_string()
}

// ---- アプリの中で 1 つだけ持つもの ----

/// 判断の記録（診断用）。ことばの本文は入れない
#[derive(Debug, Clone, Serialize)]
struct Trace {
    at: NaiveDateTime,
    room: Room,
    /// どこで判断したか
    step: &'static str,
    candidate: String,
    from: String,
    verdict: Verdict,
    reason: &'static str,
    /// 候補を作り始めたとき・判断したときの、会話の更新番号
    made_rev: u64,
    rev: u64,
    expires: Option<NaiveDateTime>,
    intent: String,
}

#[derive(Default)]
struct Talks {
    rooms: [Talk; 3],
    traces: VecDeque<Trace>,
    /// 前に頭脳へ渡した文（部屋とキャラごと。会話の番号, 文）
    sent: [[(u64, String); 2]; 3],
    file: Option<PathBuf>,
}

impl Talks {
    fn room(&self, room: Room) -> &Talk {
        &self.rooms[room as usize]
    }

    fn room_mut(&mut self, room: Room) -> &mut Talk {
        &mut self.rooms[room as usize]
    }

    fn forget(&mut self, words: &[String], now: NaiveDateTime) {
        self.rooms.iter_mut().for_each(|t| t.forget(words, now));
    }

    fn judge(&mut self, c: &Candidate, line: &str, busy: bool, step: &'static str, now: NaiveDateTime) -> Decision {
        let d = judge::judge(self.room(c.room), self.room(Room::Group), c, line, busy, now);
        self.trace(Trace {
            at: now,
            room: c.room,
            step,
            candidate: c.id.clone(),
            from: c.from.clone(),
            verdict: d.verdict,
            reason: d.reason,
            made_rev: c.rev,
            rev: self.room(c.room).rev,
            expires: Some(c.expires),
            intent: c.intent.clone(),
        });
        // 通知では見せていたので、聞いたことは残す（同じことを聞き直さない）
        if d.reason == judge::EXPIRED && c.shown {
            self.room_mut(c.room).unanswered(c);
        }
        d
    }

    /// 見せる直前の判断と、言ったことの記録を、同じ鍵の中でする（あいだに会話が進まないように）
    fn commit(&mut self, c: &Candidate, line: &str, busy: bool, now: NaiveDateTime) -> Decision {
        let d = self.judge(c, line, busy, "見せる直前", now);
        if let (Verdict::Deliver, Some(who)) = (d.verdict, c.room.partner()) {
            self.room_mut(c.room).said(who, line, Source::Routine, false, now);
        }
        d
    }

    /// 候補にもならなかった（作る前に待った・頭脳が話しかけないと決めた）。話を聞きたい気持ちは残る
    fn quiet(&mut self, room: Room, from: &str, step: &'static str, reason: &'static str, now: NaiveDateTime) {
        let rev = self.room(room).rev;
        let (candidate, intent) = (String::new(), "Listen".to_string());
        self.trace(Trace { at: now, room, step, candidate, from: from.into(), verdict: Verdict::Silent, reason, made_rev: rev, rev, expires: None, intent });
    }

    fn trace(&mut self, t: Trace) {
        // 同じものを同じ理由で待っているあいだは、1 件にまとめる
        let same = |x: &Trace| (&x.candidate, &x.from, x.verdict, x.reason, x.rev, x.step) == (&t.candidate, &t.from, t.verdict, t.reason, t.rev, t.step);
        if !self.traces.iter().rev().take(4).any(same) {
            self.traces.push_back(t);
            trim_front(&mut self.traces, TRACES);
        }
    }

    /// ルーティンの頭脳に渡す、その子との個チャのいまの状態。ほかの部屋のことは入れない
    fn brief(&self, owner: Owner, now: NaiveDateTime) -> String {
        let talk = self.room(Room::with(owner));
        [talk.recent(owner, 12, 0, now), talk.care(now)].concat().join("\n")
    }

    /// 残す形。内緒の話と、判断の記録は残さない
    fn saved(&self) -> Vec<u8> {
        let mut rooms = self.rooms.clone();
        for t in &mut rooms {
            t.lines.retain(|l| !l.secret);
            t.topics.retain(|x| !x.secret);
            t.facts.retain(|f| !f.secret);
            t.questions.retain(|q| !q.secret);
            t.refusals.retain(|r| !r.secret);
        }
        serde_json::to_vec(&rooms).unwrap_or_default()
    }

    fn restore(&mut self, bytes: &[u8], now: NaiveDateTime) {
        if let Ok(rooms) = serde_json::from_slice::<[Talk; 3]>(bytes) {
            self.rooms = rooms;
            self.rooms.iter_mut().for_each(|t| t.prune(now));
        }
    }

    fn save(&self) {
        let Some(path) = &self.file else { return };
        let result = seal(&self.saved()).and_then(|b| crate::folder::write_atomic(path, &b).map_err(|e| e.to_string()));
        if let Err(e) = result {
            eprintln!("会話の短期記憶を残せなかった: {e}");
        }
    }
}

/// この Windows のユーザーだけが読める形にする。ほかの OS では残さない（起動のたびに空から始まる）
#[cfg(windows)]
use nemu_experience::{seal_local as seal, unseal_local as unseal};
#[cfg(not(windows))]
fn seal(_: &[u8]) -> Result<Vec<u8>, String> {
    Err("この OS では残さない".into())
}
#[cfg(not(windows))]
fn unseal(_: &[u8]) -> Result<Vec<u8>, String> {
    Err("この OS では残さない".into())
}

static TALKS: Mutex<Option<Talks>> = Mutex::new(None);

fn with<T>(work: impl FnOnce(&mut Talks) -> T) -> T {
    work(TALKS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Talks::default))
}

fn now() -> NaiveDateTime {
    Local::now().naive_local()
}

/// 起動したときに呼ぶ。前の会話の短期記憶を読む（読めなければ、空から始める）
pub fn init(app: &tauri::AppHandle) {
    use tauri::Manager;
    if !cfg!(windows) {
        return;
    }
    let Ok(dir) = app.path().app_local_data_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("talk.bin");
    with(|t| {
        if let Ok(bytes) = std::fs::read(&path) {
            match unseal(&bytes) {
                Ok(bytes) => t.restore(&bytes, now()),
                Err(e) => eprintln!("会話の短期記憶を読めなかったので、空から始める: {e}"),
            }
        }
        t.file = Some(path);
    });
}

/// 使う人が送信した（返事の番を待つ前に呼ぶ）
pub fn arrive(room: Room) {
    with(|t| t.room_mut(room).arrive(now()));
}

/// 使う人が話した。`hint` は、通知で見せた（まだ会話には出ていない）ひとことの話題
pub fn heard(room: Room, text: &str, hint: &[String]) {
    let text = if text.trim().is_empty() { "（写真を送った）" } else { text };
    with(|t| {
        t.room_mut(room).heard(text, hint, now());
        t.save();
    });
}

/// 使う人のことばについて、内緒かどうか
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Hush {
    /// この話は内緒
    pub secret: bool,
    /// すぐ前に話したことも内緒（「今の内緒ね」）
    pub back: bool,
}

/// 使う人が部屋 `room` で言った `text` は、内緒の話か。何も覚えない（`heard` の前に聞く）
pub fn hushed(room: Room, text: &str) -> Hush {
    with(|t| t.room(room).hushed(text, now()))
}

/// `who` が部屋 `room` で言った（本当に見せたものだけ）。`secret` は、内緒の話への返事か
pub fn said(room: Room, who: Owner, text: &str, source: Source, secret: bool) {
    if text.trim().is_empty() {
        return;
    }
    with(|t| {
        t.room_mut(room).said(who, text, source, secret, now());
        t.save();
    });
    if room == Room::Nemu {
        guess::said();
    }
}

/// 見せる直前：言ってよければ、言ったこととして記録する
pub fn commit(c: &Candidate, line: &str) -> Verdict {
    with(|t| {
        let d = t.commit(c, line, crate::chat::is_busy(), now());
        if d.verdict == Verdict::Deliver {
            t.save();
        }
        d.verdict
    })
}

pub fn judge(c: &Candidate, line: &str, step: &'static str) -> Verdict {
    with(|t| t.judge(c, line, crate::chat::is_busy(), step, now()).verdict)
}

/// いま `owner` から雑談を始めるのを待つか
pub fn hold(owner: Owner, gap: i64, from: &str) -> bool {
    with(|t| {
        let room = Room::with(owner);
        let reason = judge::hold(t.room(room), t.room(Room::Group), gap, crate::chat::is_busy(), now());
        if let Some(reason) = reason {
            t.quiet(room, from, "作る前", reason, now());
        }
        reason.is_some()
    })
}

/// 頭脳が、いまは話しかけないと決めた
pub fn kept_quiet(owner: Owner, from: &str) {
    with(|t| t.quiet(Room::with(owner), from, "できたとき", "頭脳が、いまは話しかけないと決めた", now()));
}

/// 雑談を作り始めるときの、会話の更新番号と状態
pub fn begin(owner: Owner) -> (u64, String) {
    with(|t| (t.room(Room::with(owner)).rev, t.brief(owner, now())))
}

/// 頭脳のひとことを候補にする
pub fn propose(owner: Owner, from: &str, line: &str, meta: &judge::Meta, rev: u64, gap: i64) -> Candidate {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = format!("{}-{}", Local::now().timestamp_millis(), NEXT.fetch_add(1, Ordering::SeqCst));
    let room = Room::with(owner);
    with(|t| judge::candidate(t.room(room), judge::Origin { id, room, from, rev, gap }, line, meta, now()))
}

/// 忘れたことを、短期記憶からも消す。これをもとにした候補は、次の判断で捨てる
pub fn forget(words: &[String]) {
    if words.iter().all(|w| w.trim().is_empty()) {
        return;
    }
    with(|t| {
        t.forget(words, now());
        t.save();
    });
}

/// 頭脳が長期記憶の行を直した・消した
pub fn revised(owner: Owner, old: &str, new: &str) {
    with(|t| {
        for room in [Room::with(owner), Room::Group] {
            t.room_mut(room).revised(old, new, now());
        }
        t.save();
    });
}

/// 全部消す（設定画面の「チャットの記録を消す」）
pub fn clear() {
    with(|t| {
        let file = t.file.take();
        if let Some(path) = &file {
            let _ = std::fs::remove_file(path);
        }
        *t = Talks { file, ..Talks::default() };
    });
}

/// 使う人の気持ちがつらそうか（話しかけるときの表情を合わせる）
pub fn heavy(owner: Owner) -> bool {
    heavy_in(Room::with(owner))
}

/// 部屋 `room` の話で、使う人の気持ちがつらそうか
pub fn heavy_in(room: Room) -> bool {
    with(|t| t.room(room).feeling(now()).is_some_and(|(f, _)| f.heavy()))
}

/// チャットの頭脳に話しかける前に渡す文。同じ会話で前に渡したのと同じか、伝えることがなければ空。
/// 新しい会話のはじめ（`fresh`）なら、続きから話せるように最近のやりとりも渡す。`toast` は、通知で見せて、まだ会話に出ていないひとことと、その話題。
/// `when` は、どのことばについて作るか
pub fn for_chat(owner: Owner, room: Room, conversation: u64, fresh: bool, toast: Option<(&[String], &str)>, when: When) -> String {
    with(|t| {
        let now = now();
        let mut talk = std::borrow::Cow::Borrowed(t.room(room));
        if let Some(text) = when.ahead() {
            talk.to_mut().heard(text, toast.map(|(keys, _)| keys).unwrap_or_default(), now);
        }
        let mut lines = talk.care(now);
        if crate::confirm::talk_state() {
            lines.extend(talk.state(fresh, now));
            lines.extend(talk.offered(owner));
        }
        if fresh {
            // いま話しかけられたことばは、頼みの文にある
            let asked = usize::from(talk.lines.back().is_some_and(|l| l.user));
            lines.splice(0..0, talk.recent(owner, 6, asked, now));
        }
        if let Some((_, toast)) = toast {
            let toast = clip(toast, LINE_CHARS);
            lines.push(format!("- デスクトップの通知で、あなたからこう話しかけた（使う人の次のことばは、その返事かもしれない）：「{toast}」"));
        }
        let text = lines.join("\n");
        let sent = &mut t.sent[room as usize][owner as usize];
        if let Some(gone) = when.gone(&text, conversation, sent) {
            return gone;
        }
        if text.is_empty() || *sent == (conversation, text.clone()) {
            return String::new();
        }
        *sent = (conversation, text.clone());
        format!("（いまの会話。NEMU. のアプリの記録で、使う人のことばではない）\n{text}\n（ここまで）\n\n")
    })
}

/// 診断：いまの話題・質問の状態・判断の記録。会話の本文は返さない。画面には出していない（開発者ツールから呼ぶ）
#[tauri::command]
pub fn talk_debug(room: Room) -> serde_json::Value {
    let pending = crate::tasks::chat_candidate(room);
    let own = crate::persona::mood(room);
    with(|t| {
        let now = now();
        let talk = t.room(room);
        let (stance, purpose) = talk.stance(now);
        let questions: Vec<_> = talk
            .questions
            .iter()
            .map(|q| serde_json::json!({ "about": q.ask.keys, "aspect": q.ask.aspect.label(), "state": q.state, "times": q.times, "at": q.at, "expired": q.over(now) }))
            .collect();
        let topics: Vec<_> = talk.topics.iter().filter(|x| !x.secret).collect();
        let traces: Vec<_> = t.traces.iter().filter(|x| x.room == room).collect();
        serde_json::json!({
            "rev": talk.rev, "lastTalk": talk.active, "topics": topics, "questions": questions, "stance": stance, "purpose": purpose,
            "userFeeling": talk.feeling(now).map(|(f, p)| (f.label(), p)), "selfFeeling": own,
            "facts": talk.facts.iter().filter(|f| !f.void).count(), "lines": talk.lines.len(), "pending": pending, "decisions": traces,
        })
    })
}

#[cfg(test)]
mod tests;
