//! ネムの推測と、指摘されたときの振り返り（設定の「デバッグ」でオンにしたときだけ。はじめはオフ）。
//!
//! - ネムが返事の中で確かめずに決めつけたことを、返事の最後の行 `［推測=…］` に書かせる（AI の呼び出しは増やさない）
//! - 指摘がないあいだは「未確認」のまま。同じ推測を重ねると自信が少し育つが、上限がある
//! - はっきり指摘されたら、直前の返事の 1 件を「外れた」にする。似たもの（同じ相手・種類・根拠の未確認）は、
//!   夜明け前の 4 時を過ぎてから、自信を 1 段下げる。振り返って口にするのは、指摘 1 回につき多くて 1 回
//! - 外れた推測をもとにしていた推測は、その場で「確かめ直し」にする。言い切らず、同じ場面が来たら軽く聞く
//! - 「今日はね」のように場面が限られる指摘では、似ているだけのものは下げない
//! - 元の記録は消さず、どの指摘で下げたかを足す。「あれは合ってた」で戻る
//! - 相手の反応の予測の記録とは別。記録はこの PC の中だけ（暗号化して `guesses.bin`）

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use chrono::{Duration, Local, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

use super::words;

/// 返事の最後の行の始まり（行の頭にあるものだけ）
const OPENS: [&str; 2] = ["［推測=", "[推測="];
/// 起動してから書き方を渡したか。渡していなければ、返事には手を付けない（オフのときは、何も変わらない）
static TAUGHT: AtomicBool = AtomicBool::new(false);
/// 自信（%）：はじめの値（低・中・高）、重ねて育つ分と上限、下げる 1 段と下限
const START: [u8; 3] = [35, 50, 65];
const GROW: u8 = 5;
const CAP: u8 = 80;
const STEP: u8 = 20;
const FLOOR: u8 = 20;
/// 自信がここまで育った未確認は、頭脳に「たぶんそう思っている」と渡す
const SURE: u8 = 70;
/// 1 回の指摘で下げる件数
const SIMILAR: usize = 5;
/// 同じ推測とみなす、中身の近さ
const SAME: f64 = 0.6;
/// 指摘・肯定を「直前の返事へのもの」とみなす長さ（分）
const ANSWERS: i64 = 30;
/// 振り返りを口にしてよい長さ（日）と、「合ってた」で戻せる長さ（日）
const MENTION_DAYS: i64 = 2;
const RESTORE_DAYS: i64 = 3;
/// 「もと」に書かれた中身が、この近さなら、その推測をもとにしたとみなす
const SOURCE: f64 = 0.5;
/// 残す件数（越えたら、下げても外れてもいない古いものから消す）
const KEEP: usize = 500;
const CHARS: usize = 60;

/// 使う人との会話の前に渡す、書き方
pub const GUIDE: &str = "（NEMU. のアプリから。使う人のことばではない）この返事で、相手の気持ち・ノリや言い方の受け取り方・事実を、確かめずに推測して決めつけたときだけ、返事のいちばん最後の行に 1 行足す。決めつけていなければ何も足さない。この行は画面にも声にも出ないので、本文で触れない。\n［推測=短い中身｜根拠=声・言い方・時間・前の話・返事の間・様子・その他 のどれか｜種類=気持ち・言い方・事実 のどれか｜相手=使う人、またはその人の呼び名｜自信=高・中・低｜場面=何の話をしているどんな時か｜もと=この推測のもとにした前の推測の中身（なければ書かない）］\n内緒の話、使う人が自分で言ったこと、「覚えて」と頼まれたことは書かない。\n\n";

const BASES: [&str; 7] = ["声", "言い方", "時間", "前の話", "返事の間", "様子", "その他"];
const KINDS: [&str; 3] = ["気持ち", "言い方", "事実"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    /// 未確認
    Open,
    /// 合っていた
    Right,
    /// 外れた
    Wrong,
    /// 確かめ直し（もとにした推測が外れた）
    Recheck,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Lowered {
    /// どの指摘で下げたか
    by: u64,
    from: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Guess {
    pub id: u64,
    pub what: String,
    basis: String,
    kind: String,
    who: String,
    pub confidence: u8,
    pub state: State,
    at: NaiveDateTime,
    lowered: Vec<Lowered>,
    /// どの場面の話か
    #[serde(default)]
    scene: String,
    /// もとにした推測
    #[serde(default)]
    source: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Pointout {
    id: u64,
    target: u64,
    /// 指摘される前の、その 1 件の状態と自信
    was: (State, u8),
    at: NaiveDateTime,
    /// 似たものを探したか
    searched: bool,
    /// 振り返って口にする 1 件、頭脳に渡して返事が出たとき、返事で本当に聞いたか
    mention: Option<u64>,
    said: Option<NaiveDateTime>,
    #[serde(default)]
    asked: bool,
    restored: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Counts {
    /// 指摘が来た回数・下げた件数・戻した件数
    pointed: u32,
    lowered: u32,
    restored: u32,
    /// 「確かめ直し」にした件数と、下げた・確かめ直しにしたうち、後で合っていたと分かった件数
    rechecked: u32,
    proved: u32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct Book {
    next: u64,
    guesses: Vec<Guess>,
    pointouts: Vec<Pointout>,
    /// 直前の返事で決めつけたものと、そのとき
    last: Vec<u64>,
    last_at: Option<NaiveDateTime>,
    counts: Counts,
    /// 頭脳に振り返りを渡している指摘（返事が出たら、言ったことにする）
    #[serde(skip)]
    offering: Option<u64>,
    /// 直前の返事が、まだ会話の記録（`talk::said`）に届いていない
    #[serde(skip)]
    unsaid: bool,
    /// この番の返事を作っているあいだに忘れたことば（その返事の推測を残さない）
    #[serde(skip)]
    forgotten: Vec<String>,
}

// ---- 返事の最後の行を外す ----

/// 返事の本文と、そのうしろの推測の行。`partial`（届いている途中・止めた返事）なら、書きかけの始まりも本文に出さない
pub fn split(text: &str, partial: bool) -> (&str, &str) {
    let line_head = |at: usize| text[..at].trim_end_matches([' ', '　']).ends_with('\n') || text[..at].trim().is_empty();
    if let Some(at) = OPENS.iter().flat_map(|o| text.match_indices(o).map(|(at, _)| at)).filter(|&at| line_head(at)).min() {
        return (&text[..at], &text[at..]);
    }
    if partial {
        for (at, _) in text.char_indices().rev().take(4) {
            if !text[..at].trim().is_empty() && line_head(at) && OPENS.iter().any(|o| o.starts_with(&text[at..])) {
                return (&text[..at], "");
            }
        }
    }
    (text, "")
}

/// 返事から外すところ。書き方を渡していなければ、外さない
pub fn strip(text: &str, partial: bool) -> (&str, &str) {
    if TAUGHT.load(Ordering::Relaxed) {
        split(text, partial)
    } else {
        (text, "")
    }
}

struct Written {
    what: String,
    basis: String,
    kind: String,
    who: String,
    sure: u8,
    scene: String,
    source: Option<String>,
}

fn parse(tail: &str) -> Vec<Written> {
    tail.split(['［', '['])
        .filter_map(|part| {
            let part = part.split(['］', ']']).next()?;
            let field = |name: &str| {
                part.split(['｜', '|'])
                    .find_map(|f| f.trim().strip_prefix(name)?.trim_start().strip_prefix(['=', '＝']))
                    .map(|v| v.trim().chars().take(CHARS).collect::<String>())
                    .filter(|v| !v.is_empty())
            };
            let one_of = |value: Option<String>, list: &[&str], other: &str| value.filter(|v| list.contains(&v.as_str())).unwrap_or_else(|| other.to_string());
            Some(Written {
                what: field("推測")?,
                basis: one_of(field("根拠"), &BASES, "その他"),
                // 種類が読めなければ、似たものとしてまとめないように、事実にする
                kind: one_of(field("種類"), &KINDS, "事実"),
                who: field("相手").unwrap_or_else(|| "使う人".into()),
                sure: match field("自信").as_deref() {
                    Some("高") => START[2],
                    Some("低") => START[0],
                    _ => START[1],
                },
                scene: field("場面").unwrap_or_default(),
                source: field("もと").filter(|v| v != "なし"),
            })
        })
        .take(3)
        .collect()
}

// ---- ことばの見分け ----

fn starts(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.starts_with(w))
}

fn has(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.contains(w))
}

/// 前置きを外した、ことばの頭
fn head(text: &str) -> &str {
    let mut t = text.trim();
    loop {
        let rest = ["いや", "いやいや", "ううん", "うーん", "えっ", "え", "もう", "いいえ"]
            .iter()
            .find_map(|f| t.strip_prefix(f))
            .map(|r| r.trim_start_matches(['、', '。', '！', '!', ' ', '　']))
            .filter(|r| !r.is_empty());
        match rest {
            Some(rest) => t = rest,
            None => return t,
        }
    }
}

/// 笑いながら・迷いながらの言い方
fn soft(text: &str) -> bool {
    has(text, &["笑", "ｗ", "www", "あはは", "ふふ", "はは", "かも", "かな", "たぶん", "多分", "？", "?", "気がする", "気もする", "微妙", "どうだろ"]) || text.trim_end().ends_with('w')
}

/// はっきりした指摘か。迷ったら、指摘にしない
fn points_out(text: &str) -> bool {
    // 人から聞いた話の中の「違う」は、指摘ではない
    if soft(text) || has(text, &["違う話", "違う曲", "違う日", "違いない", "間違いない", "って言", "って怒", "と言", "言われ"]) {
        return false;
    }
    let t = head(text);
    // 「違う学校に行く」のような、あとにことばが続くものは入れない
    let alone = ["違う", "ちがう", "違います", "ちがいます"].iter().filter_map(|w| t.strip_prefix(w)).any(|rest| {
        rest.is_empty() || starts(rest, &["よ", "って", "ね", "わ", "し", "、", "。", "！", "!", " ", "　", "から", "ん"])
    });
    alone
        || starts(t, &["そうじゃな", "そういうんじゃな", "そんなことな", "そんなことありません", "そんなわけな", "勘違い", "全然違", "ぜんぜん違", "ぜんぜんちが", "違くて"])
        || has(t, &["それ違う", "それは違", "それちがう", "それはちが", "それ変だ", "それ、違", "勘違いしてる", "勘違いだよ"])
}

/// 文の終わりの記号と「よ」「ね」を外したもの
fn bare(text: &str) -> &str {
    text.trim().trim_end_matches(['。', '！', '!', '、', 'よ', 'ね', '〜', 'ー'])
}

/// その場に限った指摘か
fn only_now(text: &str) -> bool {
    has(text, &["今日は", "今は", "今回は", "このときは", "この時は", "さっきは"])
}

/// 当たりだと言っただけのことば（「そうそう、それでね」は話の切り出し）
fn confirms(text: &str) -> bool {
    !soft(text) && ["そうそう", "当たり", "大当たり", "正解", "その通り", "そのとおり", "合ってる"].contains(&bare(text))
}

/// 「あれは合ってた」（短い形だけ。「さっきのテスト合ってた」は別の話）
fn takes_back(text: &str) -> bool {
    if soft(text) {
        return false;
    }
    let t = bare(head(text));
    let what = ["あれは", "あれ", "それは", "それ", "さっきのは", "さっきの", "この前のは", "この前の", "こないだのは", "こないだの", "やっぱり", "やっぱ", ""];
    let right = ["合ってた", "あってた", "当たってた"];
    what.iter().any(|w| t.strip_prefix(w).is_some_and(|rest| right.contains(&rest)))
}

/// 打ち消しや好き嫌いがそろっていなければ、反対の意味かもしれないので、まとめない
fn same_side(a: &str, b: &str) -> bool {
    ["ない", "なそう", "なさ", "嫌", "苦手", "じゃな"].iter().all(|w| a.contains(w) == b.contains(w))
}

// ---- 記録 ----

/// 夜明け前の 4 時で区切った日（決定 077 の整理と同じ）
fn night(at: NaiveDateTime) -> NaiveDate {
    (at - Duration::hours(4)).date()
}

impl Book {
    fn find(&mut self, id: u64) -> Option<&mut Guess> {
        self.guesses.iter_mut().find(|g| g.id == id)
    }

    /// 外れた推測 `id` をもとにしていた未確認を、たどって「確かめ直し」にする
    fn recheck(&mut self, id: u64, by: u64) {
        let mut from = vec![id];
        while let Some(source) = from.pop() {
            for g in self.guesses.iter_mut().filter(|g| g.state == State::Open && g.source == Some(source)) {
                g.state = State::Recheck;
                g.lowered.push(Lowered { by, from: g.confidence });
                self.counts.rechecked += 1;
                from.push(g.id);
            }
        }
    }

    /// 夜をまたいだ指摘について、似たものを探して自信を 1 段下げる
    fn settle(&mut self, now: NaiveDateTime) {
        for i in 0..self.pointouts.len() {
            let p = &self.pointouts[i];
            if p.searched || p.restored || night(p.at) >= night(now) {
                continue;
            }
            let (id, target, at) = (p.id, p.target, p.at);
            self.pointouts[i].searched = true;
            let Some(wrong) = self.guesses.iter().find(|g| g.id == target).cloned() else { continue };
            let mut alike: Vec<usize> = (0..self.guesses.len())
                .filter(|&j| {
                    let g = &self.guesses[j];
                    g.id != target && g.state == State::Open && g.at <= at && g.who == wrong.who && g.kind == wrong.kind && g.basis == wrong.basis
                })
                .collect();
            alike.sort_by_key(|&j| std::cmp::Reverse((self.guesses[j].confidence, self.guesses[j].at)));
            alike.truncate(SIMILAR);
            for &j in &alike {
                let g = &mut self.guesses[j];
                g.lowered.push(Lowered { by: id, from: g.confidence });
                g.confidence = g.confidence.saturating_sub(STEP).max(FLOOR);
            }
            self.counts.lowered += alike.len() as u32;
            self.pointouts[i].mention = alike.first().map(|&j| self.guesses[j].id);
        }
    }

    /// 直前の返事で決めつけたもののうち、ことばにいちばん近いもの（同じなら、あとのもの）
    fn answered(&self, text: &str, now: NaiveDateTime) -> Option<u64> {
        self.last_at.filter(|&at| now - at < Duration::minutes(ANSWERS))?;
        self.guesses
            .iter()
            .filter(|g| self.last.contains(&g.id) && matches!(g.state, State::Open | State::Recheck))
            .max_by(|a, b| words::likeness(text, &a.what).total_cmp(&words::likeness(text, &b.what)).then(a.id.cmp(&b.id)))
            .map(|g| g.id)
    }

    /// 使う人が話した。`laughing` は、笑いながらの声
    fn heard(&mut self, text: &str, laughing: bool, now: NaiveDateTime) {
        self.settle(now);
        if laughing {
            return;
        }
        if takes_back(text) && self.restore_latest(now) {
            return;
        }
        if points_out(text) {
            let Some(target) = self.answered(text, now) else { return };
            self.next += 1;
            let id = self.next;
            let Some(g) = self.find(target) else { return };
            let was = (g.state, g.confidence);
            g.state = State::Wrong;
            g.lowered.push(Lowered { by: id, from: g.confidence });
            g.confidence = g.confidence.saturating_sub(STEP).max(FLOOR);
            self.recheck(target, id);
            self.pointouts.push(Pointout { id, target, was, at: now, searched: only_now(text), mention: None, said: None, asked: false, restored: false });
            self.counts.pointed += 1;
            self.last.clear();
        } else if confirms(text) {
            if let Some(target) = self.answered(text, now) {
                // 下げた・確かめ直しにしたものなら、戻す
                if self.find(target).is_some_and(|g| !g.lowered.is_empty()) {
                    self.right(target);
                } else if let Some(g) = self.find(target) {
                    g.state = State::Right;
                }
                self.last.clear();
            }
        }
    }

    /// 「あれは合ってた」：振り返って口にした直後ならその 1 件、そうでなければ、いちばん新しい指摘を丸ごと戻す
    fn restore_latest(&mut self, now: NaiveDateTime) -> bool {
        let fresh = |p: &&Pointout| !p.restored && (now - p.at < Duration::days(RESTORE_DAYS) || p.said.is_some_and(|at| now - at < Duration::minutes(ANSWERS)));
        let mentioned = self
            .pointouts
            .iter()
            .rev()
            .filter(fresh)
            .find(|p| p.asked && p.said.is_some_and(|at| now - at < Duration::minutes(ANSWERS)))
            .and_then(|p| p.mention);
        if let Some(id) = mentioned {
            if self.right(id) {
                return true;
            }
        }
        let Some(target) = self.pointouts.iter().rev().find(fresh).map(|p| p.target) else { return false };
        self.right(target)
    }

    /// `id` は合っていた。指摘された 1 件なら、その指摘で下げたものも全部戻す
    fn right(&mut self, id: u64) -> bool {
        let own = self.pointouts.iter().rposition(|p| !p.restored && p.target == id);
        if let Some(i) = own {
            self.pointouts[i].restored = true;
            let (by, was) = (self.pointouts[i].id, self.pointouts[i].was);
            for g in &mut self.guesses {
                let Some(at) = g.lowered.iter().position(|l| l.by == by) else { continue };
                let from = g.lowered.remove(at).from;
                // ほかの指摘で下げた分は残す
                match g.lowered.iter().map(|l| l.from).max() {
                    Some(other) if g.state != State::Recheck => {
                        let steps = STEP.saturating_mul(g.lowered.len() as u8);
                        g.confidence = other.max(from).saturating_sub(steps).max(FLOOR);
                    }
                    _ => g.confidence = g.confidence.max(from),
                }
                if g.state == State::Recheck && g.lowered.is_empty() {
                    g.state = State::Open;
                }
                if g.id == id {
                    (g.state, g.confidence) = was;
                }
                self.counts.restored += 1;
            }
        }
        let Some(g) = self.guesses.iter_mut().find(|g| g.id == id) else { return false };
        if let Some(from) = g.lowered.iter().map(|l| l.from).max() {
            g.confidence = g.confidence.max(from);
            g.lowered.clear();
            self.counts.restored += 1;
            self.counts.proved += 1;
        } else if own.is_some() {
            self.counts.proved += 1;
        } else if g.state == State::Right {
            return false;
        }
        g.state = State::Right;
        true
    }

    /// ネムの返事が出た（黙った・止めたなら `body` は空）。`tail` は推測の行。`hidden` に当たる推測は残さない
    fn replied(&mut self, body: &str, tail: &str, hidden: impl Fn(&str) -> bool, now: NaiveDateTime) {
        self.settle(now);
        if let Some(id) = self.offering.take().filter(|_| !body.is_empty()) {
            if let Some(p) = self.pointouts.iter_mut().find(|p| p.id == id) {
                p.said = Some(now);
                p.asked = body.contains("違っ");
            }
        }
        self.last.clear();
        self.last_at = Some(now);
        self.unsaid = !body.is_empty();
        let forgotten = std::mem::take(&mut self.forgotten);
        let secret = |w: &Written| {
            [&w.what, &w.scene, &w.who].into_iter().any(|t| words::secret(t) || hidden(t)) || forgotten.iter().any(|f| [&w.what, &w.scene, &w.who].into_iter().any(|t| t.contains(f.as_str())))
        };
        for w in parse(tail).into_iter().filter(|w| !secret(w)) {
            // 外れた・合っていたものにはまとめない（もう一度言えば、また指摘できる）
            let same = self.guesses.iter_mut().find(|g| {
                matches!(g.state, State::Open | State::Recheck) && g.who == w.who && g.kind == w.kind && g.basis == w.basis && words::likeness(&g.what, &w.what) >= SAME && same_side(&g.what, &w.what)
            });
            let id = match same {
                Some(g) => {
                    if g.state == State::Open {
                        g.confidence = g.confidence.saturating_add(GROW).min(CAP);
                    }
                    g.id
                }
                None => {
                    self.next += 1;
                    let Written { what, basis, kind, who, sure, scene, source } = w;
                    let source = source.and_then(|text| {
                        self.guesses
                            .iter()
                            .map(|g| (words::likeness(&g.what, &text), g.id))
                            .filter(|(near, _)| *near >= SOURCE)
                            .max_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)))
                            .map(|(_, id)| id)
                    });
                    self.guesses.push(Guess { id: self.next, what, basis, kind, who, confidence: sure, state: State::Open, at: now, lowered: Vec::new(), scene, source });
                    self.next
                }
            };
            self.last.push(id);
        }
        while self.guesses.len() > KEEP {
            let Some(old) = self.guesses.iter().position(|g| g.state == State::Open && g.lowered.is_empty()) else { break };
            self.guesses.remove(old);
        }
    }

    /// ネムが何か言った。返事として受け取ったものでなければ（ルーティンや知らせ）、次の「違う」はその推測へのものではない
    fn said(&mut self) {
        if !std::mem::take(&mut self.unsaid) {
            self.last.clear();
        }
    }

    /// 「〜は忘れて」。文で渡されたときは、その中の話題のことばでも消す
    fn forget(&mut self, gone: &[String]) {
        let mut all: Vec<String> = Vec::new();
        for text in gone.iter().filter(|t| !t.trim().is_empty()) {
            all.push(text.trim().to_string());
            all.extend(words::keys(text));
        }
        self.remove(|g| all.iter().any(|w| [&g.what, &g.who, &g.scene].into_iter().any(|t| t.contains(w.as_str()))));
        self.forgotten.extend(all);
    }

    /// 返事の前に頭脳に渡す文。`heavy`（使う人の気持ちが重そう）なら、渡さない
    fn cue(&mut self, heavy: bool, now: NaiveDateTime) -> String {
        self.settle(now);
        self.offering = None;
        if heavy {
            return String::new();
        }
        let mut out = String::new();
        let sure: Vec<&str> = self.guesses.iter().rev().filter(|g| g.state == State::Open && g.confidence >= SURE).take(3).map(|g| g.what.as_str()).collect();
        if !sure.is_empty() {
            out.push_str(&format!("- たぶんそうだと思っていること（確かめてはいない）：{}\n", sure.join("／")));
        }
        let again: Vec<String> = self
            .guesses
            .iter()
            .rev()
            .filter(|g| g.state == State::Recheck)
            .take(3)
            .map(|g| if g.scene.is_empty() { g.what.clone() } else { format!("{}（場面：{}）", g.what, g.scene) })
            .collect();
        if !again.is_empty() {
            out.push_str(&format!("- 確かめ直し（もう言い切らない。同じ場面になったら軽く聞き、聞いたらその推測を最後の行にも書く）：{}\n", again.join("／")));
        }
        let pending = self.pointouts.iter().find(|p| !p.restored && p.said.is_none() && p.mention.is_some() && now - p.at < Duration::days(MENTION_DAYS));
        if let Some((id, what)) = pending.and_then(|p| Some((p.id, self.guesses.iter().find(|g| Some(g.id) == p.mention)?.what.clone()))) {
            self.offering = Some(id);
            out.push_str(&format!("- 前に指摘されてから、「{what}」も違ったかもしれないと思っている。話の流れが合うなら、一度だけ軽く「もしかして、この前のあれも違った？」と中身にふれて聞いてよい。合わなければ言わない。謝り続けない。\n"));
        }
        if out.is_empty() {
            out
        } else {
            format!("（ネムの推測の記録。使う人のことばではない）\n{out}（ここまで）\n\n")
        }
    }

    /// 消す。指摘の記録も、対象がなくなれば消す
    fn remove(&mut self, gone: impl Fn(&Guess) -> bool) {
        self.guesses.retain(|g| !gone(g));
        let left: Vec<u64> = self.guesses.iter().map(|g| g.id).collect();
        self.pointouts.retain(|p| left.contains(&p.target));
        for p in &mut self.pointouts {
            p.mention = p.mention.filter(|id| left.contains(id));
        }
        self.last.retain(|id| left.contains(id));
        for g in &mut self.guesses {
            g.source = g.source.filter(|id| left.contains(id));
        }
    }
}

// ---- アプリから呼ぶ ----

static BOOK: Mutex<Option<(Book, Option<PathBuf>)>> = Mutex::new(None);

fn with<T>(work: impl FnOnce(&mut Book) -> T) -> T {
    let mut held = BOOK.lock().unwrap_or_else(|e| e.into_inner());
    let (book, file) = held.get_or_insert_with(Default::default);
    let before = serde_json::to_vec(&*book).ok();
    let out = work(book);
    let after = serde_json::to_vec(&*book).ok();
    if let (Some(path), Some(bytes)) = (file, after.filter(|a| Some(a) != before.as_ref())) {
        let saved = super::seal(&bytes).and_then(|b| crate::folder::write_atomic(path, &b).map_err(|e| e.to_string()));
        if let Err(e) = saved {
            eprintln!("ネムの推測の記録を残せなかった: {e}");
        }
    }
    out
}

fn now() -> NaiveDateTime {
    Local::now().naive_local()
}

/// オンのときだけ、ネムの個チャで働く
pub fn on() -> bool {
    crate::improvements::on(crate::improvements::GUESS_LOOK_BACK)
}

/// 起動したときに呼ぶ
pub fn init(app: &tauri::AppHandle) {
    use tauri::Manager;
    if !cfg!(windows) {
        return;
    }
    let Ok(dir) = app.path().app_local_data_dir() else { return };
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("guesses.bin");
    let book = std::fs::read(&path).ok().and_then(|bytes| {
        super::unseal(&bytes)
            .and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string()))
            .map_err(|e| eprintln!("ネムの推測の記録を読めなかった: {e}"))
            .ok()
    });
    // 読めない記録は、上書きしないように残す
    if book.is_none() && path.exists() {
        let _ = std::fs::rename(&path, path.with_extension("broken"));
    }
    *BOOK.lock().unwrap_or_else(|e| e.into_inner()) = Some((book.unwrap_or_default(), Some(path)));
}

/// 使う人が話した。`hush` は内緒の見分け
pub fn heard(text: &str, laughing: bool, hush: super::Hush) {
    if !on() {
        return;
    }
    with(|b| {
        // 「今の内緒ね」：直前の返事の推測は残さない
        if hush.back {
            let last = std::mem::take(&mut b.last);
            b.remove(|g| last.contains(&g.id));
        }
        b.heard(text, laughing, now());
    });
}

/// ネムとの個チャの返事が出た（黙った・止めたなら `body` は空）。`keep` が false（内緒の話など）なら、推測は残さない
pub fn replied(body: &str, tail: &str, keep: bool, hidden: impl Fn(&str) -> bool) {
    if on() {
        with(|b| b.replied(body, if keep { tail } else { "" }, hidden, now()));
    }
}

/// ネムの部屋で、ネムが何か言った（`talk::said`）
pub fn said() {
    if on() {
        with(Book::said);
    }
}

/// 返事の前に頭脳に渡す文（書き方と、記録から渡すこと）。オフなら空
pub fn for_chat(heavy: bool) -> String {
    if !on() {
        return String::new();
    }
    TAUGHT.store(true, Ordering::Relaxed);
    format!("{}{GUIDE}", with(|b| b.cue(heavy, now())))
}

/// 「〜は忘れて」
pub fn forget(gone: &[String]) {
    with(|b| b.forget(gone));
}

/// 設定の「チャットの記録を消す」。ファイルと、読めずに退避したものも消す
pub fn clear() {
    let mut held = BOOK.lock().unwrap_or_else(|e| e.into_inner());
    let (book, file) = held.get_or_insert_with(Default::default);
    *book = Book::default();
    if let Some(path) = file {
        for path in [path.clone(), path.with_extension("broken")] {
            if let Err(e) = std::fs::remove_file(&path) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("ネムの推測の記録を消せなかった: {e}");
                }
            }
        }
    }
}

/// 設定の画面の一覧（新しい順）と、数
#[tauri::command]
pub fn guess_list() -> serde_json::Value {
    let on = on();
    with(|b| {
        if on {
            b.settle(now());
        }
        let items: Vec<_> = b
            .guesses
            .iter()
            .rev()
            .map(|g| {
                serde_json::json!({
                    "id": g.id, "what": g.what, "basis": g.basis, "kind": g.kind, "who": g.who, "confidence": g.confidence,
                    "state": g.state, "scene": g.scene, "lowered": !g.lowered.is_empty(), "at": g.at.format("%-m/%-d %H:%M").to_string(),
                })
            })
            .collect();
        serde_json::json!({ "on": on, "counts": b.counts, "items": items })
    })
}

#[tauri::command]
pub fn guess_right(id: u64) {
    with(|b| {
        b.right(id);
    });
}

#[tauri::command]
pub fn guess_forget(id: u64) {
    with(|b| b.remove(|g| g.id == id));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: u32, hour: u32, minute: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2027, 1, day).unwrap().and_hms_opt(hour, minute, 0).unwrap()
    }

    fn line(what: &str, basis: &str, kind: &str, who: &str) -> String {
        format!("［推測={what}｜根拠={basis}｜種類={kind}｜相手={who}｜自信=中］")
    }

    fn say(b: &mut Book, tail: &str, at: NaiveDateTime) {
        b.replied("うん", tail, |_| false, at);
    }

    fn guess<'a>(b: &'a Book, what: &str) -> &'a Guess {
        b.guesses.iter().find(|g| g.what == what).unwrap()
    }

    /// 同じ相手・種類・根拠の 2 件と、どれか 1 つがちがう 3 件。そのあとに、指摘される 1 件
    fn book() -> Book {
        let mut b = Book::default();
        for (what, basis, kind, who) in [
            ("眠たそう", "声", "気持ち", "使う人"),
            ("元気がない", "声", "気持ち", "使う人"),
            ("怒っている", "言い方", "気持ち", "使う人"),
            ("冗談がうけた", "声", "言い方", "使う人"),
            ("先生は忙しい", "声", "気持ち", "先生"),
        ] {
            say(&mut b, &line(what, basis, kind, who), at(1, 20, 0));
        }
        say(&mut b, &line("疲れていそう", "声", "気持ち", "使う人"), at(1, 21, 0));
        b
    }

    #[test]
    fn stays_open_without_a_pointout_and_grows_only_to_a_cap() {
        let mut b = Book::default();
        for i in 0..20 {
            say(&mut b, &line("疲れていそう", "声", "気持ち", "使う人"), at(1, 12, i));
            b.heard("うん、それでね", false, at(1, 12, i));
        }
        assert_eq!(b.guesses.len(), 1);
        assert_eq!((b.guesses[0].state, b.guesses[0].confidence), (State::Open, CAP));
        assert!(b.cue(false, at(1, 13, 0)).contains("疲れていそう"));
        assert_eq!(b.cue(true, at(1, 13, 0)), "");
    }

    #[test]
    fn a_clear_pointout_lowers_only_the_alike_ones_the_next_night() {
        let mut b = book();
        b.heard("ううん、違うよ", false, at(1, 21, 1));
        assert_eq!((guess(&b, "疲れていそう").state, guess(&b, "疲れていそう").confidence), (State::Wrong, 30));
        // 似たものは、夜の整理まで変わらない（3 時はまだ前の日）
        b.settle(at(2, 3, 0));
        assert_eq!(guess(&b, "眠たそう").confidence, 50);
        b.settle(at(2, 4, 30));
        for what in ["眠たそう", "元気がない"] {
            assert_eq!((guess(&b, what).state, guess(&b, what).confidence, guess(&b, what).lowered.len()), (State::Open, 30, 1), "{what}");
        }
        for what in ["怒っている", "冗談がうけた", "先生は忙しい"] {
            assert_eq!(guess(&b, what).confidence, 50, "{what}");
        }
        assert_eq!((b.counts.pointed, b.counts.lowered), (1, 2));
        b.settle(at(3, 5, 0));
        assert_eq!(guess(&b, "眠たそう").confidence, 30, "同じ指摘で 2 回は下げない");
    }

    #[test]
    fn laughing_or_unsure_words_change_nothing() {
        for (text, laughing) in [("違うよ（笑）", false), ("違うってww", false), ("違うかも", false), ("違うかな？", false), ("違う話なんだけど", false), ("違う学校に行くんだ", false), ("違うゲームやろ", false), ("先生がそれは違うって言ってた", false), ("違うよ", true), ("それでさ", false)] {
            let mut b = book();
            b.heard(text, laughing, at(1, 21, 1));
            assert_eq!(b.counts.pointed, 0, "{text}");
        }
        for text in ["違うよ", "そうじゃないって", "それ変だよ", "いや、そんなことないよ", "それは違う", "勘違いしてるよ"] {
            let mut b = book();
            b.heard(text, false, at(1, 21, 1));
            assert_eq!(b.counts.pointed, 1, "{text}");
        }
        // 直前の返事に推測がないとき・時間がたったときは、何も変えない
        let mut b = book();
        b.replied("うん", "", |_| false, at(1, 21, 1));
        b.heard("違うよ", false, at(1, 21, 2));
        let mut late = book();
        late.heard("違うよ", false, at(1, 22, 0));
        assert_eq!((b.counts.pointed, late.counts.pointed), (0, 0));
    }

    #[test]
    fn looks_back_once_and_can_take_it_back() {
        let mut b = book();
        b.heard("違うよ", false, at(1, 21, 1));
        assert!(!b.cue(false, at(1, 21, 2)).contains("この前の"), "その日は口にしない");
        assert!(b.cue(false, at(2, 9, 0)).contains("この前のあれも違った？"));
        b.replied("もしかして、この前のあれも違った？", "", |_| false, at(2, 9, 0));
        assert!(!b.cue(false, at(2, 9, 5)).contains("この前の"), "指摘 1 回につき 1 回まで");
        // 口にした直後の「合ってた」は、その 1 件だけ戻す
        let mentioned = b.pointouts[0].mention.unwrap();
        b.heard("あれは合ってたよ", false, at(2, 9, 1));
        let g = b.find(mentioned).unwrap();
        assert_eq!((g.state, g.confidence), (State::Right, 50));
        assert_eq!(guess(&b, "疲れていそう").state, State::Wrong);
        // あとで言えば、指摘ごと戻る
        b.heard("あれは合ってた", false, at(2, 12, 0));
        assert_eq!((guess(&b, "疲れていそう").state, guess(&b, "疲れていそう").confidence), (State::Right, 50));
        assert!(b.guesses.iter().all(|g| g.confidence == 50 && g.lowered.is_empty()));
    }

    fn derived(what: &str, source: &str, basis: &str) -> String {
        format!("［推測={what}｜根拠={basis}｜種類=気持ち｜相手=使う人｜自信=中｜場面=夜の電話｜もと={source}］")
    }

    #[test]
    fn a_guess_made_from_a_wrong_one_is_rechecked_at_once() {
        let mut b = Book::default();
        say(&mut b, &line("疲れていそう", "声", "気持ち", "使う人"), at(1, 20, 0));
        say(&mut b, &derived("今日は早く寝たいはず", "疲れていそう", "様子"), at(1, 20, 1));
        say(&mut b, &derived("話を短くしてほしい", "今日は早く寝たいはず", "様子"), at(1, 20, 2));
        // 文は似ていても、もとにしていない・根拠も場面もちがうもの
        say(&mut b, &line("朝は疲れていそうだった", "時間", "事実", "使う人"), at(1, 20, 3));
        say(&mut b, &line("疲れていそう", "声", "気持ち", "使う人"), at(1, 20, 4));
        b.heard("違うよ", false, at(1, 20, 5));
        for what in ["今日は早く寝たいはず", "話を短くしてほしい"] {
            assert_eq!((guess(&b, what).state, guess(&b, what).confidence), (State::Recheck, 50), "{what}");
        }
        assert!(b.cue(false, at(1, 20, 6)).contains("今日は早く寝たいはず（場面：夜の電話）"));
        b.settle(at(2, 5, 0));
        assert_eq!((guess(&b, "朝は疲れていそうだった").state, guess(&b, "朝は疲れていそうだった").confidence), (State::Open, 50));
        // 聞いてみて合っていたら戻す
        say(&mut b, &derived("今日は早く寝たいはず", "", "様子"), at(2, 20, 0));
        b.heard("そうそう", false, at(2, 20, 1));
        assert_eq!(guess(&b, "今日は早く寝たいはず").state, State::Right);
        assert_eq!((b.counts.rechecked, b.counts.proved), (2, 1));
        // 指摘を取り消すと、残りの確かめ直しも未確認に戻る
        b.heard("あれは合ってた", false, at(3, 12, 0));
        assert_eq!(guess(&b, "話を短くしてほしい").state, State::Open);
    }

    #[test]
    fn a_pointout_limited_to_now_does_not_spread() {
        let mut b = book();
        b.heard("違うよ、今日はね", false, at(1, 21, 1));
        b.settle(at(2, 5, 0));
        assert_eq!(b.counts.pointed, 1);
        assert_eq!(b.counts.lowered, 0);
        assert_eq!(guess(&b, "眠たそう").confidence, 50);
    }

    #[test]
    fn hides_the_line_from_the_reply() {
        let full = format!("おつかれ。\n{}", line("疲れていそう", "声", "気持ち", "使う人"));
        assert_eq!(split(&full, false).0, "おつかれ。\n");
        for partial in ["おつかれ。\n［", "おつかれ。\n［推", "おつかれ。\n［推測", "おつかれ。\n[推"] {
            assert_eq!(split(partial, true).0, "おつかれ。\n", "{partial}");
        }
        assert_eq!(split("［注］ここ", true).0, "［注］ここ");
        assert_eq!(split("配列は a[", false).0, "配列は a[");
        assert_eq!(split("［", true).0, "［");
    }

    #[test]
    fn forgets_and_skips_secrets() {
        let mut b = book();
        b.heard("違うよ", false, at(1, 21, 1));
        b.forget(&["疲れていそうは忘れて".to_string(), "疲れていそう".to_string()]);
        assert!(b.pointouts.is_empty() && b.guesses.len() == 5);
        say(&mut b, &line("内緒の話をしたい", "様子", "事実", "使う人"), at(1, 22, 0));
        assert_eq!(b.guesses.len(), 5);
        // 前の内緒の話題にふれた推測と、返事を作るあいだに忘れたことの推測は残さない
        b.replied("うん", &line("引っ越しが不安そう", "様子", "気持ち", "使う人"), |t| t.contains("引っ越し"), at(1, 22, 1));
        b.forget(&["猫".to_string()]);
        say(&mut b, &line("猫の話がつらそう", "様子", "気持ち", "使う人"), at(1, 22, 2));
        assert_eq!(b.guesses.len(), 5);
    }

    #[test]
    fn only_the_reply_just_before_can_be_pointed_out() {
        // 返事のあとに、ルーティンや知らせで何か言ったら、その前の推測は対象にしない
        let mut b = book();
        b.said();
        b.said();
        b.heard("違うよ", false, at(1, 21, 1));
        assert_eq!(b.counts.pointed, 0);
        // 黙った番のあとも同じ
        let mut b = book();
        b.replied("", "", |_| false, at(1, 21, 1));
        b.heard("違うよ", false, at(1, 21, 2));
        assert_eq!(b.counts.pointed, 0);
        // 話の切り出しの相づちは、当たりにしない。別の話の「合ってた」は、取り消しにしない
        let mut b = book();
        b.heard("そうそう、それでね", false, at(1, 21, 1));
        assert_eq!(guess(&b, "疲れていそう").state, State::Open);
        b.heard("違うよ", false, at(1, 21, 2));
        b.heard("さっきのテストの答え合ってた", false, at(1, 21, 3));
        assert_eq!(b.counts.restored, 0);
    }

    #[test]
    fn opposite_guesses_are_not_merged_and_one_of_two_pointouts_can_be_taken_back() {
        let mut b = Book::default();
        for what in ["コーヒーが好き", "コーヒーが嫌い", "疲れていそう", "疲れていなそう"] {
            say(&mut b, &line(what, "声", "気持ち", "使う人"), at(1, 12, 0));
        }
        assert_eq!(b.guesses.len(), 4);
        let mut b = book();
        b.heard("違うよ", false, at(1, 21, 1));
        say(&mut b, &line("退屈そう", "声", "気持ち", "使う人"), at(2, 20, 0));
        b.heard("違うよ", false, at(2, 20, 1));
        b.settle(at(3, 5, 0));
        assert_eq!(guess(&b, "眠たそう").confidence, 20);
        assert!(b.right(guess(&b, "疲れていそう").id));
        assert_eq!((guess(&b, "眠たそう").confidence, guess(&b, "眠たそう").lowered.len()), (30, 1));
    }

    #[test]
    fn leaves_the_reply_alone_unless_the_line_starts_it() {
        for text in ["書き方は［推測=中身］だよ", "配列は a[推測=1]"] {
            assert_eq!(split(text, false).0, text);
        }
        // 書き方を渡していなければ、行の頭でも外さない
        if !TAUGHT.load(Ordering::Relaxed) {
            assert_eq!(strip("うん\n［推測=x］", false).0, "うん\n［推測=x］");
        }
    }
}
