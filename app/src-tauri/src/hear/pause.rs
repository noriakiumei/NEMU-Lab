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

/// 黙ってから話し終わりとみるまでの長さ（秒）
pub fn wait(ending: Ending) -> f32 {
    match ending {
        Ending::Done => DONE,
        Ending::Open => OPEN,
        Ending::Either => WAIT,
    }
}

/// いまのひとつづきの話のうち、ここまでに聞いた声。間をはさんでも、1 つにつなぐ（切れ端ごとに文字にすると、聞き間違いが増える）
#[derive(Default)]
pub struct Said {
    samples: Vec<f32>,
    /// 最後の声が終わった位置（マイクの音の初めから数えたサンプル）
    end: usize,
    /// 黙っている（先の用意が、ここまでの声の全部を聞いている）
    quiet: bool,
}

impl Said {
    /// 声の一区切り（`start` は位置）が終わった。返すのは、話しはじめからここまでの声
    pub fn paused(&mut self, start: usize, samples: &[f32]) -> &[f32] {
        if !self.samples.is_empty() {
            self.samples.resize(self.samples.len() + start.saturating_sub(self.end), 0.0);
        }
        self.samples.extend_from_slice(samples);
        self.end = start + samples.len();
        self.quiet = true;
        &self.samples
    }

    /// 黙っていたのに、また話しはじめたか（先の用意を捨てる）
    pub fn resumed(&mut self, talking: bool) -> bool {
        talking && std::mem::take(&mut self.quiet)
    }

    /// また話しはじめたと思ったが、声ではなかった。前のことばがあれば、黙っているところに戻す
    pub fn nothing_more(&mut self) -> bool {
        !self.samples.is_empty() && !std::mem::replace(&mut self.quiet, true)
    }

    /// 黙っているか（先の用意があるか）
    pub fn quiet(&self) -> bool {
        self.quiet
    }

    /// いまの位置 `now` まで黙っていて、話し終わったとみるか。`wait` は待つ長さ（秒）
    pub fn over(&self, now: usize, wait: f32, rate: usize) -> bool {
        self.quiet && (self.samples.len() >= LONGEST * rate || now.saturating_sub(self.end) as f32 >= wait * rate as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_keeps_everything_said_so_far() {
        let mut said = Said::default();
        assert_eq!(said.paused(100, &[1.0; 4]), [1.0; 4]);
        assert!(said.resumed(true), "話が続いたら、先の用意を捨てる");
        assert!(!said.resumed(true), "捨てるのは 1 回");
        // 2 つ目の間では、1 つ目の声と、あいだの無音もつなげて渡す
        assert_eq!(said.paused(106, &[0.5; 2]), [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.5, 0.5]);
        assert!(!said.resumed(false));
        assert!(said.quiet());
    }

    #[test]
    fn the_talk_is_over_after_the_wait_and_not_while_talking() {
        let mut said = Said::default();
        assert!(!said.over(1000, 1.2, 10), "何も聞いていない");
        said.paused(0, &[1.0; 10]);
        assert!(!said.over(21, wait(Ending::Done), 10));
        assert!(said.over(22, wait(Ending::Done), 10), "言い終えた形は 1.2 秒");
        assert!(!said.over(22, wait(Ending::Either), 10));
        assert!(said.over(30, wait(Ending::Either), 10), "どちらともいえなければ 2 秒");
        assert!(!said.over(44, wait(Ending::Open), 10));
        assert!(said.over(45, wait(Ending::Open), 10), "まだ続く形は 3.5 秒");
        said.resumed(true);
        assert!(!said.over(1000, 1.2, 10), "話しているあいだは終わらない");
    }

    #[test]
    fn a_noise_after_the_words_does_not_lose_them() {
        let mut said = Said::default();
        assert!(!said.nothing_more(), "ことばがなければ、戻すものもない");
        said.paused(0, &[1.0; 10]);
        assert!(!said.nothing_more(), "黙ったまま");
        said.resumed(true);
        assert!(said.nothing_more());
        assert!(said.over(30, 2.0, 10));
    }

    #[test]
    fn a_long_talk_is_cut_at_the_next_pause() {
        let mut said = Said::default();
        said.paused(0, &[1.0; 10 * LONGEST]);
        assert!(said.over(10 * LONGEST, wait(Ending::Open), 10));
    }
}
