//! 待ち受けで、少し黙ったところ（返事の用意を先に始める。決定 071）と、話し終わり（決定 079）を見分ける。
//! 話し終わりまで待つ長さは、そこまでのことばの終わり方で変える：言い終えた形なら短く、まだ続く形なら長く

use super::words::Ending;

/// これだけ黙ったら、そこまでを文字にして、返事の用意を先に始める（秒）
pub const PAUSE: f32 = 0.9;
/// ことばの終わり方がまだ分からない・どちらともいえないときに、話し終わりとみるまで（秒）
pub const WAIT: f32 = 2.0;
/// 言い終えた形のとき（秒）
const DONE: f32 = 1.2;
/// まだ続く形のとき（秒）
const OPEN: f32 = 3.5;
/// ひとつの話がこれより長くなったら、次に黙ったところで区切る（秒）
const LONGEST: usize = 20;
/// 短い音だけが続くとき（物音かもしれない）は、はっきりした声からここまでで話し終わりとみる（秒）
const MOST: f32 = OPEN + 1.0;
/// 声とみなすまでに過ぎた分（秒の 10 倍。0.3 秒と、その前のゆとり）。話しはじめの位置を、ここまで戻す
const STARTED: usize = 6;

/// 黙ってから話し終わりとみるまでの長さ（秒）
pub fn wait(ending: Ending) -> f32 {
    match ending {
        Ending::Done => DONE,
        Ending::Open => OPEN,
        Ending::Either => WAIT,
    }
}

/// 音の中の場所（マイクの音の初めから数えたサンプル。始めと終わり）
pub type Span = (usize, usize);

/// 前に見てから、いまの位置までに分かったこと。PC の音の消し残りは、はじめから除いて渡す
#[derive(Default)]
pub struct Found {
    /// 話しているところか
    pub voiced: bool,
    /// 0.9 秒の黙りで区切れた声
    pub pieces: Vec<Span>,
    /// いま、短くても声らしい音がしているか。話の再開は `voiced` より早く分かる
    pub near: bool,
    /// 短いことばもふくむ、細かい区切り
    pub short: Vec<Span>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Event {
    /// 話しはじめた
    Began,
    /// 0.3 秒ほど黙った（まだ話の途中かもしれない）。言い終えた形なら、ここまでのことばで用意を始める。中身は、ことばの終わりの位置
    Lull(usize),
    /// 少し黙った。ここまでのことばで、用意を始める（前の用意は捨てる）
    Paused,
    /// 黙っていたが、また話しはじめた。用意を捨てる
    Resumed,
    /// 話し終わった
    Over,
    /// 声だと思ったが、ことばはなかった
    Nothing,
}

/// いまのひとつづきの話。間をはさんでも、1 つにつなぐ（切れ端ごとに文字にすると、聞き間違いが増える）
#[derive(Default)]
pub struct Talk {
    talking: bool,
    /// 話しはじめ
    began: usize,
    /// ここまでに聞いたことばの範囲。まだなければ None
    said: Option<Span>,
    /// ことばのあいだの間
    gaps: Vec<Span>,
    /// はっきりした声（`pieces`）の終わり
    clear: usize,
    /// 黙っている（用意が、ここまでのことばの全部を聞いている）
    quiet: bool,
    /// 黙っている長さを、ここから数える
    since: usize,
    /// これより前は、使う人の声ではない（`start_at`）
    floor: usize,
    /// `Lull` を出して、そのあと声がしていない
    lulled: bool,
}

impl Talk {
    /// 話しはじめの位置
    pub fn began(&self) -> usize {
        self.began
    }

    /// 黙っているか（用意があるか）
    pub fn quiet(&self) -> bool {
        self.quiet
    }

    /// `Lull` で用意を始めうる。このあと声がしたら `Resumed` を出す。呼ばなければ、`Lull` のほかは何も変わらない
    pub fn lulled(&mut self) {
        self.lulled = true;
    }

    /// `Lull(to)` までのことばの範囲と、そのあいだの間
    pub fn so_far(&self, to: usize) -> (Span, &[Span]) {
        let start = self.said.map_or(self.began, |said| said.0);
        ((start.max(self.floor), to), &self.gaps)
    }

    /// ここより前に聞いたものは、使う人の声ではなかった（NEMU. の声の消し残り）。まだ区切れていない声も、ここから数える
    pub fn start_at(&mut self, at: usize) {
        self.floor = at;
        self.began = self.began.max(at);
        self.said = self.said.filter(|said| said.1 > at).map(|(start, end)| (start.max(at), end));
        self.gaps.retain(|gap| gap.0 >= at);
        if self.said.is_none() {
            self.quiet = false;
        }
    }

    pub fn talking(&self) -> bool {
        self.talking
    }

    /// ここまでのことばの範囲と、そのあいだの間
    pub fn said(&self) -> Option<(Span, &[Span])> {
        Some((self.said?, &self.gaps))
    }

    fn add(&mut self, (from, to): Span) {
        let from = from.max(self.floor);
        self.said = Some(match self.said {
            Some((start, end)) => {
                if from > end {
                    self.gaps.push((end, from));
                }
                (start, to.max(end))
            }
            None => (from, to),
        });
    }

    /// いまの位置 `now` まで進める。`wait` は、いまの用意で、黙ってから話し終わりとみるまでの長さ（秒）。
    /// `Over` のことばは、すぐ前の `Paused` のときと同じ
    pub fn step(&mut self, now: usize, rate: usize, found: Found, wait: f32) -> Vec<Event> {
        let mut events = Vec::new();
        let mut begin = |talk: &mut Self, at: usize| {
            if !std::mem::replace(&mut talk.talking, true) {
                talk.began = at;
                events.push(Event::Began);
            }
        };
        if found.voiced {
            begin(self, now.saturating_sub(rate * STARTED / 10));
        }
        let mut more = false;
        // 始まって終わるまでが 1 回で届くこともある（文字にしているあいだは、音を取り出せない）
        let floor = self.floor;
        for piece in found.pieces.into_iter().filter(|piece| piece.1 > floor) {
            begin(self, piece.0.max(floor));
            self.add(piece);
            self.clear = piece.1;
            more = true;
        }
        // 間のあとの短いことば（「明日の……朝」）は、はっきりした声としては届かない。それだけでは話を始めない
        if (self.quiet || more) && !found.voiced {
            for &(from, to) in &found.short {
                let end = self.said.map_or(usize::MAX, |said| said.1);
                if to > end.saturating_add(rate / 10) {
                    self.add((from.max(end), to));
                    more = true;
                }
            }
        }
        if found.voiced {
            // `Lull` のあと、また声がした（用意を捨てる）
            let resumed = found.near && std::mem::take(&mut self.lulled);
            if std::mem::take(&mut self.quiet) || resumed {
                events.push(Event::Resumed);
            }
            // 短い区切り（`short`）は 0.3 秒の黙りで届く。物音だけのこともあるので、話しはじめから短すぎるものは出さない
            let end = found.short.iter().map(|short| short.1).filter(|&to| to > self.began.max(self.floor) + rate * STARTED / 10).max();
            if let Some(end) = end.filter(|_| !found.near && self.talking) {
                events.push(Event::Lull(end));
            }
            return events;
        }
        let Some((start, end)) = self.said else {
            if std::mem::take(&mut self.talking) {
                events.push(Event::Nothing);
            }
            return events;
        };
        let paused = more || !self.quiet;
        if paused {
            // また話しはじめたと思ったが声ではなかったときは、いまから数え直す（用意をやり直すので）
            // それでも `clear` は進めない（動画の音などで何度もくり返しても、`MOST` で終わる）
            self.since = if more { end } else { now };
            self.quiet = true;
            events.push(Event::Paused);
        }
        let past = |from: usize, seconds: f32| now.saturating_sub(from) as f32 >= seconds * rate as f32;
        // 用意を始めたばかりなら、`wait` は前の用意のもの。決めるのは次から
        if !paused && (past(self.since, wait) && !found.near || past(self.clear, if found.near { MOST + 0.5 } else { MOST }) || end - start >= LONGEST * rate) {
            *self = Self::default();
            events.push(Event::Over);
        }
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Event::*;

    const RATE: usize = 10;

    fn quiet() -> Found {
        Found::default()
    }
    fn voiced() -> Found {
        Found { voiced: true, near: true, ..quiet() }
    }
    fn piece(from: usize, to: usize) -> Found {
        Found { pieces: vec![(from, to)], ..quiet() }
    }
    /// 0〜10 を話して、黙ったところ
    fn paused() -> Talk {
        let mut talk = Talk::default();
        assert_eq!(talk.step(4, RATE, voiced(), WAIT), [Began]);
        assert_eq!(talk.step(19, RATE, piece(0, 10), WAIT), [Paused]);
        talk
    }

    #[test]
    fn the_wait_follows_the_ending() {
        for (ending, at) in [(Ending::Done, 22), (Ending::Either, 30), (Ending::Open, 45)] {
            let mut talk = paused();
            assert_eq!(talk.step(at - 1, RATE, quiet(), wait(ending)), []);
            assert_eq!(talk.step(at, RATE, quiet(), wait(ending)), [Over], "{ending:?}");
            assert_eq!(talk.step(at + 90, RATE, quiet(), WAIT), [], "次の話に持ち越さない");
        }
    }

    /// 0.3 秒の黙り（決定 103）。声がまたしたら用意を捨てる。0.9 秒の黙りは、いままでどおり
    #[test]
    fn a_short_silence_is_told_before_the_pause() {
        let lull = |to: usize| Found { voiced: true, short: vec![(0, to)], ..quiet() };
        let mut talk = Talk::default();
        assert_eq!(talk.step(4, RATE, voiced(), WAIT), [Began]);
        assert_eq!(talk.step(9, RATE, lull(5), WAIT), [], "話しはじめの短い物音は数えない");
        assert_eq!(talk.step(15, RATE, lull(12), WAIT), [Lull(12)]);
        assert_eq!(talk.step(15, RATE, voiced(), WAIT), [], "用意を始めていなければ、捨てるものもない");
        talk.lulled();
        assert_eq!(talk.so_far(12).0, (0, 12));
        assert_eq!(talk.step(16, RATE, Found { voiced: true, ..quiet() }, WAIT), []);
        assert_eq!(talk.step(17, RATE, voiced(), WAIT), [Resumed]);
        assert_eq!(talk.step(18, RATE, voiced(), WAIT), [], "捨てるのは 1 回");
        assert_eq!(talk.step(25, RATE, lull(22), WAIT), [Lull(22)]);
        talk.lulled();
        assert_eq!(talk.step(33, RATE, piece(0, 22), WAIT), [Paused]);
    }

    #[test]
    fn a_pause_is_joined_with_what_comes_after() {
        let mut talk = paused();
        assert_eq!(talk.step(28, RATE, voiced(), WAIT), [Resumed]);
        assert_eq!(talk.step(60, RATE, voiced(), DONE), [], "話しているあいだは終わらない");
        assert_eq!(talk.step(79, RATE, piece(25, 70), WAIT), [Paused]);
        assert_eq!(talk.said().unwrap(), ((0, 70), &[(10, 25)][..]));
    }

    #[test]
    fn a_talk_that_starts_and_ends_at_once_is_not_lost() {
        let mut talk = Talk::default();
        assert_eq!(talk.step(50, RATE, piece(20, 30), WAIT), [Began, Paused]);
        assert_eq!(talk.began(), 20);
        assert_eq!(talk.step(51, RATE, quiet(), WAIT), [Over]);
    }

    #[test]
    fn a_short_word_after_a_pause_is_kept() {
        let mut talk = paused();
        assert_eq!(talk.step(24, RATE, Found { short: vec![(2, 10)], ..quiet() }, OPEN), [], "もう聞いた声");
        assert_eq!(talk.step(27, RATE, Found { short: vec![(22, 24)], ..quiet() }, OPEN), [Paused]);
        assert_eq!(talk.said().unwrap().0, (0, 24));
        assert_eq!(talk.step(43, RATE, quiet(), WAIT), []);
        assert_eq!(talk.step(44, RATE, quiet(), WAIT), [Over], "短いことばの終わりから数える");
        // それだけでは話を始めない。続いても、いつまでも待たない
        assert_eq!(talk.step(60, RATE, Found { short: vec![(50, 52)], ..quiet() }, WAIT), []);
        let mut talk = paused();
        for at in (24..54).step_by(5) {
            assert_eq!(talk.step(at, RATE, Found { short: vec![(at - 2, at)], ..quiet() }, WAIT), [Paused]);
        }
        assert_eq!(talk.step(55, RATE, quiet(), WAIT), [Over]);
    }

    #[test]
    fn talking_again_just_before_the_end_is_waited_for() {
        let mut talk = paused();
        assert_eq!(talk.step(22, RATE, Found { near: true, ..quiet() }, DONE), []);
        assert_eq!(talk.step(24, RATE, voiced(), DONE), [Resumed]);
    }

    #[test]
    fn a_noise_keeps_the_words_and_waits_again() {
        let mut talk = paused();
        talk.step(24, RATE, voiced(), OPEN);
        assert_eq!(talk.step(30, RATE, quiet(), WAIT), [Paused], "ことばは増えていないが、用意はやり直す");
        assert_eq!(talk.step(49, RATE, quiet(), WAIT), []);
        assert_eq!(talk.step(50, RATE, quiet(), WAIT), [Over]);
        let mut talk = Talk::default();
        talk.step(4, RATE, voiced(), WAIT);
        assert_eq!(talk.step(20, RATE, quiet(), WAIT), [Nothing]);
    }

    #[test]
    fn noises_that_go_on_do_not_keep_the_talk_open() {
        let mut talk = paused();
        let mut events = Vec::new();
        for at in (20..70).step_by(10) {
            events.extend(talk.step(at, RATE, voiced(), OPEN));
            events.extend(talk.step(at + 8, RATE, quiet(), OPEN));
            events.extend(talk.step(at + 9, RATE, quiet(), OPEN));
        }
        assert!(events.contains(&Over), "{events:?}");
    }

    #[test]
    fn what_was_heard_before_the_user_began_is_dropped() {
        let mut talk = paused();
        talk.step(28, RATE, voiced(), WAIT);
        talk.step(79, RATE, piece(25, 70), WAIT);
        talk.start_at(30);
        assert_eq!(talk.said().unwrap(), ((30, 70), &[][..]));
        assert_eq!(talk.began(), 30);
        talk.start_at(75);
        assert!(talk.said().is_none() && !talk.quiet());
        // 消し残りから続いている声が、あとで区切れたとき
        let mut talk = Talk::default();
        talk.step(4, RATE, voiced(), WAIT);
        talk.start_at(30);
        assert_eq!(talk.step(79, RATE, piece(0, 70), WAIT), [Paused]);
        assert_eq!(talk.said().unwrap().0, (30, 70));
    }

    #[test]
    fn a_long_talk_is_cut_at_the_next_pause() {
        let mut talk = Talk::default();
        assert_eq!(talk.step(210, RATE, piece(0, RATE * LONGEST), WAIT), [Began, Paused]);
        assert_eq!(talk.step(211, RATE, quiet(), OPEN), [Over]);
    }
}
