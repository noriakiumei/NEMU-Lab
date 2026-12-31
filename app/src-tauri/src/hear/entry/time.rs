//! 時間の出来事（決定 101）：ルーティンの時間が来たら、AI を呼ぶ前に、この PC の中の決まりだけで決める。
//! 答えは声と同じ `Answer`。`Talk`（話しかける。AI を呼ぶ）・`Notice`（身ぶりだけ）・`Ignore`（何もしない）・
//! `Later`（あとで）。`Talk` のほかでは、AI を呼ばない

use super::Answer;

/// 眠そう、とみる境目（`will/heed.rs` の「眠かったから」と同じくらい）
pub const SLEEPY: f64 = 0.75;

/// どんなルーティンか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Due {
    /// はじめからある形のままの雑談（おはよう・しばらく話していない）。話しかけないこともある
    Chat,
    /// 使う人が足した・直したもの、用件のあるもの。黙って飛ばさない。
    /// `on_time` は、時刻どおりでないと意味がないもの（待たせるときも「！」だけは出す）
    Promised { on_time: bool },
}

/// そのときの様子
#[derive(Debug, Clone, Copy, Default)]
pub struct Moment {
    /// 0〜7 時
    pub night: bool,
    /// 10 分以上、マウスもキーボードもさわっていない
    pub away: bool,
    pub call: bool,
    pub typing: bool,
    /// 会話が落ち着いていない（話したばかり・返事のない雑談がたまっている・まだ言っていないひとことがある）
    pub talking: bool,
    /// 使う人の気持ちが重そう
    pub heavy: bool,
    /// ネムの眠さ（0〜1）
    pub sleepy: f64,
    /// ネムの機嫌が、沈んでいるか、とがっている
    pub moody: bool,
    /// いまは考えられない（ほかのひとことを作っている・AI が作業中・読んでいない「！」がたまっている）
    pub full: bool,
}

/// そう決めたわけ
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TimeWhy {
    Fine,
    Night,
    Away,
    Call,
    Typing,
    Talking,
    Full,
    Heavy,
    Sleepy,
    Moody,
}

impl TimeWhy {
    pub fn name(self) -> &'static str {
        match self {
            TimeWhy::Fine => "話せそうだから",
            TimeWhy::Night => "夜だから",
            TimeWhy::Away => "席を外しているから",
            TimeWhy::Call => "通話中だから",
            TimeWhy::Typing => "打っているところだから",
            TimeWhy::Talking => "話がまだ落ち着いていないから",
            TimeWhy::Full => "ほかのことで手がいっぱいだから",
            TimeWhy::Heavy => "つらそうだから",
            TimeWhy::Sleepy => "眠いから",
            TimeWhy::Moody => "そういう気分じゃないから",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timed {
    pub answer: Answer,
    pub why: TimeWhy,
    /// AI を呼ばずに、「！」だけは先に出す（通話中・打っている・離席中の、時刻どおりのもの）
    pub mark: bool,
}

/// ルーティンの時間が来た。どうするか
pub fn judge_time(due: Due, at: &Moment) -> Timed {
    let timed = |answer, why| Timed { answer, why, mark: false };
    // 使う人がいない・ほかのことをしているあいだは、だれも呼ばない
    let busy = [(at.call, TimeWhy::Call), (at.typing, TimeWhy::Typing), (at.away, TimeWhy::Away)].into_iter().find(|x| x.0).map(|x| x.1);
    let wait = busy.or(at.full.then_some(TimeWhy::Full)).or(at.talking.then_some(TimeWhy::Talking));
    match due {
        Due::Promised { on_time } => match wait {
            Some(why) => Timed { answer: Answer::Later, why, mark: on_time && busy.is_some() },
            None => timed(Answer::Talk, TimeWhy::Fine),
        },
        Due::Chat if at.night => timed(Answer::Ignore, TimeWhy::Night),
        Due::Chat => match wait {
            Some(why) => timed(Answer::Later, why),
            None if at.heavy => timed(Answer::Notice, TimeWhy::Heavy),
            None if at.sleepy >= SLEEPY => timed(Answer::Notice, TimeWhy::Sleepy),
            None if at.moody => timed(Answer::Notice, TimeWhy::Moody),
            None => timed(Answer::Talk, TimeWhy::Fine),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calls_the_brain_only_when_nothing_is_in_the_way() {
        let free = Moment::default();
        let promised = Due::Promised { on_time: false };
        for due in [Due::Chat, promised] {
            assert_eq!(judge_time(due, &free).answer, Answer::Talk);
            for at in [Moment { call: true, ..free }, Moment { typing: true, ..free }, Moment { away: true, ..free }, Moment { full: true, ..free }, Moment { talking: true, ..free }] {
                assert_eq!(judge_time(due, &at).answer, Answer::Later, "{due:?} {at:?}");
            }
        }
    }

    #[test]
    fn only_small_talk_may_be_skipped() {
        let free = Moment::default();
        for at in [Moment { heavy: true, ..free }, Moment { sleepy: 0.8, ..free }, Moment { moody: true, ..free }] {
            assert_eq!(judge_time(Due::Chat, &at).answer, Answer::Notice);
            assert_eq!(judge_time(Due::Promised { on_time: false }, &at).answer, Answer::Talk);
        }
        let night = Moment { night: true, ..free };
        assert_eq!(judge_time(Due::Chat, &night).answer, Answer::Ignore);
        assert_eq!(judge_time(Due::Promised { on_time: false }, &night).answer, Answer::Talk);
    }

    #[test]
    fn marks_what_cannot_be_late() {
        for at in [Moment { call: true, ..Moment::default() }, Moment { typing: true, ..Moment::default() }, Moment { away: true, ..Moment::default() }] {
            assert!(judge_time(Due::Promised { on_time: true }, &at).mark);
            assert!(!judge_time(Due::Promised { on_time: false }, &at).mark);
        }
        assert!(!judge_time(Due::Promised { on_time: true }, &Moment { talking: true, ..Moment::default() }).mark);
    }
}
