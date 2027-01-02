//! NEMU. が話しているあいだの割り込みを見分ける（決定 080）。
//! NEMU. 自身の声はマイクの音から消してある（echo.rs）が、少し残る。残りを使う人の声と取り違えないように、
//! 違うことばが聞こえたら NEMU. の声を一瞬だけ休め、それでも声が続いていれば、使う人が話しているとみる。
//! 位置と長さは、マイクの音の初めから数えたサンプル

use super::pause::Span;
use std::collections::VecDeque;

/// 聞こえたことばを、NEMU. のことばと比べる長さ（秒）
const WORDS: f32 = 2.2;
/// 使う人の話しはじめを、気づいたところからこれだけ戻す（秒）
const BACK: f32 = 2.7;
/// 鳴りはじめたとき、使う人の話がここまで続いていれば、すぐ黙る（秒）。話しはじめは 0.3 秒ほど前に取ってあり、声がしなくなったと分かるのも
/// 0.3 秒遅れるので、声がしていたのは 1 秒ほど。声がしていた最後のところで見る（黙ってから 0.9 秒は、まだ話の途中とみているため）
const SURE: f32 = 1.5;
/// 声とみなしてから、はじめに比べるまでと、比べ直す間隔（秒）
const FIRST: f32 = 1.0;
const EVERY: f32 = 0.7;
/// 声を休めてから見る範囲（秒）。はじめは、休むまでの遅れと、部屋の響き
const REST: (f32, f32) = (0.45, 0.95);
/// 休めた範囲のこれだけに声があれば、使う人が話している（音の大きさも続いていれば。声の判定だけでは、部屋の雑音を声の続きと見る）
const GOES_ON: f32 = 0.6;
/// 取り違えだったとき、次に比べるまで（秒）。何度も休めて、つっかえたように聞こえないように
const AGAIN: f32 = 2.0;
/// NEMU. の声が鳴り終わったあと、響きを捨てるあいだ（hear.rs の ECHO_TAIL と同じ。秒）と、その最後の、声が続いているかを見るところ
const ECHO: f32 = 0.8;
const TAIL: f32 = 0.5;
/// 鳴る前から話していた短いことばを、鳴りはじめたあと、ここまで残す（秒）。長くすると、NEMU. の声の消し残りが混ざる
const KEPT: f32 = 2.5;
/// 話しかけかどうかをことばで確かめるとき（`Now::wary`）は、長めに残し、比べるのも話しはじめから（秒）。NEMU. を呼んだ名前は、はじめにあることが多い
const KEPT_WARY: f32 = 6.0;

/// 声を休めてから、響きがおさまるまでの長さ（サンプル数）
#[cfg_attr(not(windows), allow(dead_code))]
pub fn settled(rate: usize) -> usize {
    (REST.0 * rate as f32) as usize
}

/// 前に見てから、いまの位置までに分かったこと
pub struct Now {
    pub at: usize,
    /// NEMU. の声が鳴っている（鳴り終えたすぐあともふくむ）
    pub own: bool,
    /// 短くても声らしい音がしている
    pub near: bool,
    /// 声が続いているなら、その始まり
    pub voice: Option<usize>,
    /// 直近の 1 秒に、消したあとの音が十分に残っている
    pub loud: bool,
    /// 比べたことば（`Ask`）が、NEMU. のことばと違った・止めてと頼むことばだった
    pub answer: Option<Answer>,
    /// 話を聞いている途中なら、その話しはじめと、たしかに使う人の声か（PC の音が混ざっていない）。
    /// NEMU. の声が鳴りはじめたときにだけ見る
    pub talking: Option<(usize, bool)>,
    /// その話が、まだ続きそうな形で黙っているところ。短くても、NEMU. のほうが黙って聞き続ける（決定 111）
    pub open: bool,
    /// 使う人が話している途中でも、NEMU. に話しかけているとは限らない（友達と通話しているなど。決定 083）。比べてから黙る
    pub wary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Answer {
    Differs,
    /// 「待って」「ストップ」など。短く言い終えるので、休めて確かめずに止める
    Stop,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Act {
    /// ここから今までのことばを、NEMU. のことばと比べる
    Ask(usize),
    /// 声を休める
    Rest,
    /// 取り違えだった。声を続ける
    GoOn,
    /// 使う人が割り込んだ。NEMU. の声を止め、ここからを使う人の話とする
    Taken(usize),
    /// NEMU. の声が終わった。使う人は話していなかったので、聞いた音を忘れる
    Forget,
}

#[derive(Default)]
pub struct Over {
    /// NEMU. の声が鳴っていて、使う人が話しているかは、まだ分からない
    unsure: bool,
    own: bool,
    /// 声を休めた位置と、使う人の話しはじめ
    rested: Option<(usize, usize)>,
    /// 次に比べる位置
    next: usize,
    /// 最後に比べたことばの、話しはじめ
    from: usize,
    /// NEMU. の声が鳴る前から聞いていた話の、話しはじめ。その話が続いているあいだだけ
    before: Option<usize>,
    /// 声らしい音がしていた、最後の位置
    sounded: usize,
    /// その話が使う人の短いことばだったとき、消さずに渡す範囲（`said`）
    kept: Option<Span>,
    /// ここより前は、もう渡した。割り込んだことばを、ここより前からは始めない
    floor: usize,
    /// 声らしい音がしていたか（位置と、その答え）
    heard: VecDeque<(usize, bool)>,
}

impl Over {
    /// いま聞いている声が、NEMU. のものかもしれないか。そのあいだは、画面にもチャットにも出さない
    pub fn unsure(&self) -> bool {
        self.unsure
    }

    /// 聞いていた話が `end` で途切れた。NEMU. の声が鳴る前から話していた短いことばなら、消さずに渡す範囲を返す
    pub fn said(&mut self, end: usize) -> Option<Span> {
        let (from, to) = self.kept.take()?;
        self.before = None;
        self.handed(end);
        Some((from, to.min(end)))
    }

    /// 聞いていた話が終わった。あとの割り込みを、その話しはじめから始めない
    pub fn ended(&mut self) {
        self.before = None;
        self.kept = None;
    }

    /// `at` より前のことばは、もう渡した
    pub fn handed(&mut self, at: usize) {
        self.floor = at;
    }

    /// NEMU. の声が鳴っていて（すぐあともふくむ）、使う人の番と決まったあとか
    pub fn taken(&self) -> bool {
        self.own && !self.unsure
    }

    /// NEMU. の声が鳴っているとみているか
    pub fn own(&self) -> bool {
        self.own
    }

    /// 声を休めているか
    pub fn resting(&self) -> bool {
        self.rested.is_some()
    }

    /// from から to までのうち、声らしい音がしていた割合
    fn share(&self, from: usize, to: usize) -> f32 {
        let part: Vec<bool> = self.heard.iter().filter(|(at, _)| *at > from && *at <= to).map(|(_, near)| *near).collect();
        part.iter().filter(|near| **near).count() as f32 / part.len().max(1) as f32
    }

    /// `steady` は、2 つ目の範囲の音の大きさが、1 つ目の範囲から続いているか
    pub fn step(&mut self, now: Now, rate: usize, steady: impl Fn(Span, Span) -> bool) -> Option<Act> {
        let long = |seconds: f32| (seconds * rate as f32) as usize;
        self.heard.push_back((now.at, now.near));
        if now.near {
            self.sounded = now.at;
        }
        while self.heard.front().is_some_and(|(at, _)| at + long(REST.1) < now.at) {
            self.heard.pop_front();
        }
        let (began, ended) = (now.own && !self.own, !now.own && self.own);
        self.own = now.own;
        if began {
            *self = Self { unsure: true, own: true, next: now.at, heard: std::mem::take(&mut self.heard), sounded: self.sounded, ..Self::default() };
            // 話している途中に鳴りはじめたのなら、いまの声は使う人のもの。NEMU. のほうが黙る
            match now.talking {
                Some((from, true)) if now.open || !now.wary && self.sounded >= from + long(SURE) => {
                    self.unsure = false;
                    return Some(Act::Taken(from));
                }
                // 動画の音の消し残りか、短い物音かもしれない。確かめてから決める
                Some((from, sure)) => {
                    self.before = Some(from);
                    self.kept = (sure || now.wary).then_some((from, now.at + long(if now.wary { KEPT_WARY } else { KEPT })));
                }
                None => {}
            }
        }
        if !self.unsure {
            return None;
        }
        let back = now.at.saturating_sub(long(BACK)).max(self.floor);
        if ended {
            // 鳴り終わったあとの静かなところでも声が続いていれば、使う人が話している
            self.unsure = false;
            let quiet = (now.at.saturating_sub(long(TAIL)), now.at);
            let before = (now.at.saturating_sub(long(ECHO + 1.0)), now.at.saturating_sub(long(ECHO)));
            let goes_on = now.voice.is_some() && self.share(quiet.0, quiet.1) >= GOES_ON && steady(before, quiet);
            let from = self.rested.take().map_or(self.before.unwrap_or(back), |(_, from)| from);
            return Some(if goes_on { Act::Taken(from.max(self.floor)) } else { Act::Forget });
        }
        if now.answer == Some(Answer::Stop) {
            self.unsure = false;
            self.rested = None;
            return Some(Act::Taken(self.from.max(self.floor)));
        }
        if let Some((at, from)) = self.rested {
            if now.at < at + long(REST.1) {
                return None;
            }
            self.rested = None;
            let quiet = (at + long(REST.0), at + long(REST.1));
            if self.share(quiet.0, quiet.1) >= GOES_ON && steady((at.saturating_sub(long(1.0)), at), quiet) {
                self.unsure = false;
                return Some(Act::Taken(from.max(self.floor)));
            }
            self.next = now.at + long(AGAIN);
            return Some(Act::GoOn);
        }
        if now.answer.is_some() {
            self.rested = Some((now.at, self.from));
            return Some(Act::Rest);
        }
        let voice = now.voice?;
        if !now.loud || now.at < self.next || now.at < voice + long(FIRST) {
            return None;
        }
        self.next = now.at + long(EVERY);
        self.from = self.before.unwrap_or(back.max(voice));
        Some(Act::Ask(match self.before {
            _ if !now.wary => now.at.saturating_sub(long(WORDS)).max(voice),
            before => now.at.saturating_sub(long(KEPT_WARY)).max(before.unwrap_or(voice)).max(self.floor),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Act::*;

    const RATE: usize = 100;

    fn yes(_: Span, _: Span) -> bool {
        true
    }

    fn quiet(at: usize) -> Now {
        Now { at, own: true, near: false, voice: None, loud: false, answer: None, talking: None, open: false, wary: false }
    }
    fn voice(at: usize, from: usize) -> Now {
        Now { near: true, voice: Some(from), loud: true, ..quiet(at) }
    }
    /// 声を休めたところまで進める
    fn rested() -> Over {
        let mut over = Over::default();
        assert_eq!(over.step(quiet(0), RATE, yes), None);
        assert!(over.unsure());
        assert_eq!(over.step(voice(390, 300), RATE, yes), None, "まだ短い");
        assert_eq!(over.step(voice(400, 300), RATE, yes), Some(Ask(300)));
        assert_eq!(over.step(voice(430, 300), RATE, yes), None);
        assert_eq!(over.step(Now { answer: Some(Answer::Differs), ..voice(440, 300) }, RATE, yes), Some(Rest));
        assert!(over.resting());
        over
    }
    fn steps(over: &mut Over, range: std::ops::RangeInclusive<usize>, now: impl Fn(usize) -> Now) -> Vec<Act> {
        range.step_by(5).filter_map(|at| over.step(now(at), RATE, yes)).collect()
    }

    #[test]
    fn a_voice_that_goes_on_while_nemu_rests_takes_the_turn() {
        let mut over = rested();
        assert_eq!(steps(&mut over, 445..=540, |at| voice(at, 300)), [Taken(300)]);
        assert!(!over.unsure());
        assert_eq!(steps(&mut over, 545..=700, |at| voice(at, 300)), [], "止めるのは 1 回");
        assert_eq!(over.step(Now { own: false, ..voice(705, 300) }, RATE, yes), None, "割り込んだ声は、忘れない");
    }

    #[test]
    fn a_short_word_that_nemu_talked_over_is_kept() {
        let begin = |sure| {
            let mut over = Over::default();
            assert_eq!(over.step(Now { talking: Some((420, sure)), ..voice(500, 420) }, RATE, yes), None);
            over
        };
        let mut over = begin(true);
        assert_eq!(over.said(560), Some((420, 560)));
        assert_eq!(over.said(700), None, "渡すのは 1 回");
        // 渡したことばを、あとの割り込みに混ぜない
        assert_eq!(steps(&mut over, 700..=700, |at| voice(at, 580)), [Ask(580)]);
        over.step(Now { answer: Some(Answer::Differs), ..voice(720, 580) }, RATE, yes);
        assert_eq!(steps(&mut over, 725..=820, |at| voice(at, 580)), [Taken(580)]);
        // NEMU. の声が鳴りはじめてから長い分は、消し残りかもしれないので渡さない
        assert_eq!(begin(true).said(900), Some((420, 750)));
        // 動画の音が混ざっていたら渡さない。話が続いて割り込みと分かれば、話しはじめから聞く
        let mut over = begin(false);
        assert_eq!(over.said(560), None);
        assert_eq!(steps(&mut over, 700..=700, |at| voice(at, 580)), [Ask(580)]);
        over.step(Now { answer: Some(Answer::Differs), ..voice(720, 580) }, RATE, yes);
        assert_eq!(steps(&mut over, 725..=820, |at| voice(at, 580)), [Taken(420)]);
        // 話が終わっていれば、そこからは始めない
        let mut over = begin(false);
        over.ended();
        assert_eq!(steps(&mut over, 700..=700, |at| voice(at, 580)), [Ask(580)]);
        over.step(Now { answer: Some(Answer::Differs), ..voice(720, 580) }, RATE, yes);
        assert_eq!(steps(&mut over, 725..=820, |at| voice(at, 580)), [Taken(580)]);
    }

    #[test]
    fn nemu_goes_on_when_only_her_own_voice_was_heard() {
        let mut over = rested();
        // 休めたすぐあとは、響きがまだ残っている
        assert_eq!(steps(&mut over, 445..=535, |at| Now { near: at < 490, ..quiet(at) }), [GoOn]);
        assert!(over.unsure() && !over.resting());
        assert_eq!(steps(&mut over, 540..=730, |at| voice(at, 300)), [], "すぐには休め直さない");
        assert_eq!(steps(&mut over, 735..=735, |at| voice(at, 300)), [Ask(515)], "比べるのは、直近の 2.2 秒");
        assert_eq!(over.step(Now { own: false, ..quiet(740) }, RATE, yes), Some(Forget));
        assert!(!over.unsure());
    }

    #[test]
    fn a_room_noise_that_sounds_like_a_voice_does_not_take_the_turn() {
        let mut over = rested();
        let acts: Vec<Act> = (445..=540).step_by(5).filter_map(|at| over.step(voice(at, 300), RATE, |before, after| {
            assert_eq!((before, after), ((340, 440), (485, 535)));
            false
        })).collect();
        assert_eq!(acts, [GoOn]);
    }

    #[test]
    fn a_voice_that_goes_on_after_nemu_ended_is_kept() {
        let mut over = Over::default();
        over.step(quiet(0), RATE, yes);
        assert_eq!(steps(&mut over, 400..=480, |at| Now { loud: false, ..voice(at, 350) }), []);
        assert_eq!(over.step(Now { own: false, ..voice(485, 350) }, RATE, yes), Some(Taken(215)));
    }

    #[test]
    fn asking_to_stop_is_enough() {
        let mut over = Over::default();
        over.step(quiet(0), RATE, yes);
        assert_eq!(over.step(voice(400, 300), RATE, yes), Some(Ask(300)));
        assert_eq!(over.step(Now { answer: Some(Answer::Stop), ..quiet(420) }, RATE, yes), Some(Taken(300)));
        assert!(!over.unsure());
    }

    #[test]
    fn a_user_who_was_already_talking_keeps_the_turn() {
        let mut over = Over::default();
        assert_eq!(over.step(Now { talking: Some((20, true)), ..voice(500, 20) }, RATE, yes), Some(Taken(20)));
        assert!(!over.unsure() && over.taken());
        assert_eq!(over.step(voice(700, 20), RATE, yes), None);
        // 鳴りはじめる直前の短い音だけでは、黙らない
        // （0.3 秒の音のあと、黙ったと決まるまでの 0.9 秒のあいだに鳴りはじめたときも）
        for (began, sounded) in [(460, 500), (420, 500), (340, 430)] {
            let mut over = Over::default();
            over.step(Now { own: false, ..voice(sounded, began) }, RATE, yes);
            assert!(!matches!(over.step(Now { talking: Some((began, true)), near: sounded == 500, ..voice(500, began) }, RATE, yes), Some(Taken(_))));
            assert!(over.unsure());
        }
        // 長く話していれば、鳴りはじめがちょうど息つぎでも、NEMU. が黙る
        let mut over = Over::default();
        over.step(Now { own: false, ..voice(460, 20) }, RATE, yes);
        assert_eq!(over.step(Now { talking: Some((20, true)), near: false, ..voice(500, 20) }, RATE, yes), Some(Taken(20)));
        // 動画の音が混ざっていれば、確かめる。使う人だったら、鳴る前のことばから聞く
        let mut over = Over::default();
        assert_eq!(over.step(Now { talking: Some((20, false)), ..voice(500, 20) }, RATE, yes), Some(Ask(280)));
        over.step(Now { answer: Some(Answer::Differs), ..voice(520, 20) }, RATE, yes);
        assert_eq!(steps(&mut over, 525..=620, |at| voice(at, 20)), [Taken(20)]);
    }

    #[test]
    fn nemu_gives_way_to_a_sentence_that_is_not_finished() {
        let mut over = Over::default();
        over.step(Now { own: false, ..voice(430, 340) }, RATE, yes);
        assert_eq!(over.step(Now { talking: Some((340, true)), open: true, near: false, ..voice(500, 340) }, RATE, yes), Some(Taken(340)));
        // 声を登録していて、ふだん比べてから黙るときも
        let mut over = Over::default();
        assert_eq!(over.step(Now { talking: Some((340, true)), open: true, wary: true, ..voice(500, 340) }, RATE, yes), Some(Taken(340)));
    }

    /// 友達と話している途中に返事が鳴りはじめても、返事を止めない。NEMU. に話していたと分かれば、はじめから聞く
    #[test]
    fn nemu_keeps_talking_while_the_user_talks_to_someone_else() {
        let on_call = |at| Now { talking: Some((20, true)), wary: true, ..voice(at, 20) };
        let mut over = Over::default();
        assert_eq!(over.step(on_call(500), RATE, yes), Some(Ask(20)), "話しはじめから比べる");
        assert_eq!(steps(&mut over, 505..=640, |at| Now { wary: true, ..voice(at, 20) }), [Ask(20), Ask(40)], "黙らずに、比べ続ける");
        over.step(Now { answer: Some(Answer::Differs), wary: true, ..voice(645, 20) }, RATE, yes);
        assert_eq!(steps(&mut over, 650..=745, |at| Now { wary: true, ..voice(at, 20) }), [Taken(20)]);
        // 読み上げの途中で話しはじめたときも、呼んだ名前が、比べる範囲から外れない
        let mut over = Over::default();
        over.step(Now { wary: true, ..quiet(0) }, RATE, yes);
        assert_eq!(steps(&mut over, 305..=560, |at| Now { wary: true, ..voice(at, 300) }), [Ask(300), Ask(300), Ask(300)]);
        // PC の音が混ざっていても、言い終えたら渡す。答えるかは、ことばで決める
        let mut over = Over::default();
        over.step(Now { talking: Some((420, false)), wary: true, ..voice(500, 420) }, RATE, yes);
        assert_eq!(over.said(900), Some((420, 900)));
    }

    #[test]
    fn a_late_answer_is_not_used_for_the_next_voice() {
        let mut over = Over::default();
        assert_eq!(over.step(Now { own: false, answer: Some(Answer::Differs), ..quiet(5) }, RATE, yes), None);
        assert!(!over.unsure());
    }
}
