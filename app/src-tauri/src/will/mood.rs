//! ネムの気分：あったことで揺れて、ネムのふだんに戻る（決定 074）。
//!
//! - 気分は 2 つの数。よさ（いやな感じ〜いい感じ）と、元気（だるい〜高ぶる）。言葉（`Tone`）は、最後に付ける
//! - 揺らすのは、あったことの大きさではなく、思っていたこととの差。いつものことには慣れる。しばらくなければ、また新しくなる
//! - ふだん（夜型なので、時刻で変わる）に、元気は速く、よさはゆっくり戻る。使う人がいない時間だけでは、沈まない
//! - 会話から出た気分（`persona`。決定 040）は、ここでは覚えず、いまの分だけ重ねる

use std::collections::{BTreeMap, VecDeque};

use chrono::{NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::past::when;

/// 半分戻るまで（分）
const GOOD_HALF: f64 = 150.0;
const STIR_HALF: f64 = 60.0;
/// 思っていたことが 1 回で変わる割合と、それを忘れて半分になるまで（分）
const LEARN: f64 = 0.15;
const EXPECT_HALF: f64 = 2.0 * 1440.0;
/// 慣れても残る分
const ALWAYS: f64 = 0.2;
/// いまの気分が、次のことの受け取り方を変える分。0.3 をこえると揺れが止まらなくなるので（Eldar ほか 2016 の式）、小さくする
const COLOUR: f64 = 0.2;
/// 気分の理由として言えるのは、残りがこれ以上のもの
const REASON: f64 = 0.06;
const KEEP: usize = 12;
/// 会話から出た気分を重ねる割合
const TALK: f64 = 0.8;

/// いまの気分。よさと元気（どちらも -1〜1）
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Feeling {
    pub good: f64,
    pub stir: f64,
    /// 元気の、その時刻のふだんからのずれ（夜はいつも元気なので、高ぶっているかは、ずれで見る）
    moved: f64,
}

/// 気分の名前
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tone {
    Usual,
    /// いい感じで、元気
    Happy,
    /// いい感じで、静か
    Calm,
    /// いやな感じで、静か
    Low,
    /// いやな感じで、高ぶっている
    Prickly,
    /// よくも悪くもなく、だるい
    Dull,
}

impl Tone {
    pub fn name(self) -> &'static str {
        match self {
            Tone::Usual => "ふだんどおり",
            Tone::Happy => "機嫌がいい",
            Tone::Calm => "おだやか",
            Tone::Low => "少し沈んでいる",
            Tone::Prickly => "少し気が立っている",
            Tone::Dull => "だるい",
        }
    }
}

impl Feeling {
    #[cfg(test)]
    pub const fn of(good: f64, stir: f64) -> Self {
        Self { good, stir, moved: stir }
    }

    pub fn tone(self) -> Tone {
        let stirred = self.moved >= 0.05;
        match self.good {
            g if g >= 0.25 => if stirred { Tone::Happy } else { Tone::Calm },
            g if g <= -0.25 => if stirred { Tone::Prickly } else { Tone::Low },
            _ if self.stir <= -0.3 => Tone::Dull,
            _ => Tone::Usual,
        }
    }
}

/// 気分を動かした、あったこと 1 つ
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Felt {
    at: NaiveDateTime,
    dated: bool,
    why: String,
    good: f64,
}

/// あったことの受け取り方
pub struct Happening<'a> {
    /// 慣れを数えるための名前（同じ名前のことには、だんだん慣れる）
    pub id: &'a str,
    /// ネムにとっての、よさ・元気への効き（-1〜1）
    pub good: f64,
    pub stir: f64,
    /// 気分の理由として言うことば（「〇〇から」）
    pub why: String,
    /// 理由の前に「今日の」「昨日の」を付けるか（言うときの日付で決める）
    pub dated: bool,
    pub at: NaiveDateTime,
}

/// 気分の状態。`good`・`stir` は、ふだんからのずれ
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Mood {
    good: f64,
    stir: f64,
    /// 思っていること（あったことの名前 → よさ）
    expects: BTreeMap<String, f64>,
    /// 最近、気分を動かしたこと（古い順）
    felt: VecDeque<Felt>,
}

fn half(minutes: f64, half: f64) -> f64 {
    0.5f64.powf(minutes.max(0.0) / half)
}

/// `x` に `by` を足す。端に近いほど動きにくく、-1〜1 をこえない
fn push(x: f64, by: f64) -> f64 {
    let room = if x * by > 0.0 { 1.0 - x.abs() } else { 1.0 };
    (x + by * room).clamp(-1.0, 1.0)
}

/// ネムのふだん（時刻ごと）。朝に弱く、夜に元気（キャラ設定）
fn home(now: NaiveDateTime) -> Feeling {
    const STIR: [(f64, f64); 7] = [(0.0, 0.2), (3.0, 0.1), (6.0, -0.2), (11.0, -0.2), (16.0, 0.0), (21.0, 0.2), (24.0, 0.2)];
    let hour = f64::from(now.hour()) + f64::from(now.minute()) / 60.0;
    let stir = STIR.windows(2).find(|w| hour <= w[1].0).map_or(0.2, |w| {
        let part = (hour - w[0].0) / (w[1].0 - w[0].0);
        w[0].1 + (w[1].1 - w[0].1) * part
    });
    Feeling { good: 0.0, stir, moved: 0.0 }
}

/// 会話から出た気分（`persona` の気持ちの名前）を、ここの 2 つの数にする
pub fn from_talk(name: &str) -> Feeling {
    let (good, stir) = match name {
        "喜び" => (0.35, 0.2),
        "達成感" => (0.4, 0.3),
        "照れ" => (0.15, 0.1),
        "驚き" => (0.0, 0.25),
        "怒り" => (-0.35, 0.3),
        "不安" => (-0.35, 0.1),
        "悲しみ" => (-0.45, -0.25),
        "退屈" => (-0.1, -0.3),
        _ => (0.0, 0.0),
    };
    Feeling { good, stir, moved: stir }
}

impl Mood {
    /// 時間を進める
    pub fn pass(&mut self, minutes: f64) {
        self.good *= half(minutes, GOOD_HALF);
        self.stir *= half(minutes, STIR_HALF);
        self.expects.retain(|_, x| {
            *x *= half(minutes, EXPECT_HALF);
            x.abs() > 0.005
        });
    }

    /// PC の時計が戻ったとき、先の時刻を今にする
    pub fn clamp(&mut self, now: NaiveDateTime) {
        for felt in &mut self.felt {
            felt.at = now.min(felt.at);
        }
    }

    /// あったことを受け取る。前のこと（日記であとから知ったこと）は、薄れた分だけ
    pub fn feel(&mut self, h: Happening, now: NaiveDateTime) {
        let minutes = (now - h.at).num_seconds() as f64 / 60.0;
        let expected = self.expects.get(h.id).copied().unwrap_or(0.0);
        let felt = h.good + COLOUR * self.good * h.good.abs();
        // 思っていたこととの差。慣れても、少しは残る。慣れて、よいことがいやなことに変わりはしない
        let surprise = ALWAYS * felt + (1.0 - ALWAYS) * (felt - expected);
        let surprise = if h.good >= 0.0 { surprise.max(0.0) } else { surprise.min(0.0) };
        // 中身の大きさは、いまの気分で変わらない（気分が、思っていることまで動かし続けないように）
        self.expects.insert(h.id.into(), expected + LEARN * (h.good - expected));
        let fresh = if h.good == 0.0 { 1.0 } else { (surprise / h.good).clamp(0.0, 1.0) };
        let by = surprise * half(minutes, GOOD_HALF);
        self.good = push(self.good, by);
        self.stir = push(self.stir, h.stir * fresh * half(minutes, STIR_HALF));
        if by.abs() >= REASON && !h.why.is_empty() {
            self.felt.retain(|f| f.why != h.why);
            self.felt.push_back(Felt { at: h.at, dated: h.dated, why: h.why, good: surprise });
            while self.felt.len() > KEEP {
                self.felt.pop_front();
            }
        }
    }

    /// いまの気分。眠いほど元気がなく、おなかがすくほど、少しいやな感じになる
    pub fn now(&self, now: NaiveDateTime, sleepy: f64, hungry: f64, talk: Feeling) -> Feeling {
        let home = home(now);
        let clip = |x: f64| x.clamp(-1.0, 1.0);
        let moved = self.stir + TALK * talk.stir - 0.35 * (sleepy - 0.4).max(0.0) / 0.6;
        Feeling {
            good: clip(home.good + self.good + TALK * talk.good - 0.12 * (hungry - 0.6).max(0.0) / 0.4),
            stir: clip(home.stir + moved),
            moved,
        }
    }

    /// 気分 `tone` のもとになったこと（「〇〇から」）。思い当たらなければ None
    pub fn why(&self, tone: Tone, now: NaiveDateTime) -> Option<String> {
        let sign = match tone {
            Tone::Happy | Tone::Calm => 1.0,
            Tone::Low | Tone::Prickly => -1.0,
            Tone::Usual | Tone::Dull => return None,
        };
        let left = |f: &Felt| sign * f.good * half((now - f.at).num_seconds() as f64 / 60.0, GOOD_HALF);
        self.felt.iter().filter(|f| left(f) >= REASON).max_by(|a, b| left(a).total_cmp(&left(b))).map(|f| if f.dated { format!("{}{}", when(now, f.at), f.why) } else { f.why.clone() })
    }

    /// ふだんより、どれだけ沈んでいるか（0〜1）
    pub fn low(&self) -> f64 {
        (-self.good).max(0.0)
    }

    /// 理由を忘れる（「忘れて」と言われたとき）。気分そのものは残る
    pub fn forget_reasons(&mut self) {
        self.felt.clear();
    }
}

#[cfg(test)]
#[path = "mood_tests.rs"]
mod tests;
