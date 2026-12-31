//! NEMU. の脳の入口（決定 100・101）。聞こえた声と、ルーティンの時間は、全部ここを通る。AI を呼ぶ前に、この PC の中の決まりと計算だけで、
//! 「ネムに話しかけた」「宛てではないが気にする」「気にしない」のどれかに分ける。
//! チャットに出して AI に送るのは「話しかけた」だけ。ほかのことばは、文字を残さない。
//! 宛てかを決めるのは `gate.rs`。ここは、その前後の、少しのあいだ覚えておくこと（まわりに人がいるか・流したばかりの本人のことば）を持つ

use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::gate::{self, Around, Limits, Verdict, Voice, Why};
use super::over;

mod time;
pub use time::{judge_time, Due, Moment, TimeWhy, Timed};

/// 答え。声は `Later` のほかの 3 つ
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
    /// ネムに話しかけた：返事を考える
    Talk,
    /// 宛てではないが気にする：チャットに出さず、AI に送らない
    Notice,
    /// 気にしない
    Ignore,
    /// 時間の出来事だけ：出したことにせず、理由がなくなってから、もう一度決める
    Later,
}

/// 聞こえた声 1 件。時間の出来事は `time.rs`（決定 101）。曲名を渡すかは `music`（決定 102）
#[derive(Debug, Clone)]
pub struct Spoken<'a> {
    pub voice: Voice,
    pub text: &'a str,
    /// 声の長さ（秒）
    pub seconds: f32,
    pub around: Around,
    /// NEMU. の声を止めた割り込みなら、そのわけ
    pub cut_in: Option<over::Answer>,
    /// すぐ前に PC の中で返したことばの、言い直し・呼び直し（決定 099）
    pub said_again: bool,
    /// 聞き終えた時刻
    pub at: Instant,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Decision {
    pub answer: Answer,
    /// わけと点数（ことばは入れない）
    pub verdict: Verdict,
    /// 名前を呼んだとき、一緒に渡す、流したばかりの本人のことば
    pub recall: Option<String>,
}

/// まわりに人がいるらしいと分かってから、名前を呼んだときだけ通す長さ
const CROWD: Duration = Duration::from_secs(60);
/// これより短い声では、まわりに別の人がいるとは決めない（秒）
const LONG: f32 = 1.5;
/// これより長いことばを流したら、ほかの人と話しているとみる（字）。「えっと」などでは決めない
pub const SHORT_WORDS: usize = 6;
/// 流した本人のことばを、次に名前を呼ぶまで置いておく長さ
const RECALL: Duration = Duration::from_secs(30);

/// 短いあいだだけ、メモリーに置くもの。ファイルにも AI にも渡さない（`missed` は、名前を呼ばれたときだけ AI に渡す）
#[derive(Debug, Default)]
pub struct Door {
    /// 最後に、まわりに人がいるらしいと分かった時刻
    crowd: Option<Instant>,
    /// 流したばかりの、本人の声のことば
    missed: Option<(Instant, String)>,
}

impl Door {
    pub const fn new() -> Self {
        Self { crowd: None, missed: None }
    }

    /// まわりに人がいるらしいか
    pub fn crowded(&self, at: Instant) -> bool {
        self.crowd.is_some_and(|since| at.saturating_duration_since(since) < CROWD)
    }

    /// 何も覚えずに決める（返事の用意を先に始めるとき）。`recall` は入れない
    pub fn look(&self, limits: &Limits, heard: &Spoken) -> Decision {
        let mut around = heard.around.clone();
        // 止めたあとは、NEMU. に話しているところ
        if heard.cut_in.is_some() {
            (around.busy, around.since) = (false, Some(0.0));
        }
        // NEMU. の問いへの答えは、問いのあとに別の人の気配がなければ、名前がなくても聞く
        let question = around.since.filter(|since| around.asked && *since <= gate::ASKED).and_then(|since| heard.at.checked_sub(Duration::from_secs_f32(since + heard.seconds)));
        around.crowd = self.crowded(heard.at) && !question.is_some_and(|question| self.crowd.is_some_and(|crowd| crowd < question));
        let mut verdict = gate::judge(limits, heard.voice, heard.text, &around);
        let mine = matches!(heard.voice, Voice::Mine | Voice::Any);
        // 話しかけとみて声を止めたのに、返事をしないことにはしない。すぐ前に PC の中で返した言い直し・呼び直しも聞く
        if !verdict.pass && mine && (heard.cut_in == Some(over::Answer::Differs) || heard.said_again && !around.call && !around.crowd) {
            verdict = Verdict { pass: true, why: Why::GoingOn, ..verdict };
        }
        let answer = match () {
            _ if verdict.pass => Answer::Talk,
            _ if heard.text.trim().is_empty() => Answer::Ignore,
            _ => Answer::Notice,
        };
        Decision { answer, verdict, recall: None }
    }

    /// 言い終えた声を決めて、覚える
    pub fn take(&mut self, limits: &Limits, heard: &Spoken) -> Decision {
        let mut decision = self.look(limits, heard);
        let talk = decision.answer == Answer::Talk;
        let text = heard.text.trim();
        if talk {
            let missed = self.missed.take();
            if decision.verdict.why == Why::Called {
                decision.recall = missed.filter(|(at, _)| heard.at.saturating_duration_since(*at) < RECALL).map(|(_, text)| text);
            }
        }
        if !text.is_empty() {
            let others = match heard.voice {
                Voice::Other => true,
                Voice::Unsure => !talk && heard.seconds >= LONG,
                Voice::Mine | Voice::Any => false,
            };
            if others || heard.around.call || decision.verdict.why == Why::NotForNemu && text.chars().count() > SHORT_WORDS {
                self.crowd = Some(heard.at);
            }
            if !talk && heard.voice == Voice::Mine {
                self.missed = Some((heard.at, text.to_string()));
            }
        }
        decision
    }
}

/// 体に「気になる声があった」と知らせるか。返事を考えている・話しているあいだは知らせない
pub fn tells_body(answer: Answer, answering: bool, speaking: bool) -> bool {
    answer == Answer::Notice && !answering && !speaking
}

static DOOR: Mutex<Door> = Mutex::new(Door::new());

pub fn door() -> std::sync::MutexGuard<'static, Door> {
    DOOR.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests;
