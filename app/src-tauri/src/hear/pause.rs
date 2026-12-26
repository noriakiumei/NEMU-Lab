//! 待ち受けで、話し終わりと決まる前の「少し黙った」を見つける（決定 070）。返事の用意を先に始めるのに使う

/// これだけ黙ったら、返事の用意を先に始める（秒）。声と文字を出すのは、話し終わり（2 秒）と決まってから
pub const PAUSE: f32 = 0.9;
/// 間をはさんだ声をつなぐときの、無音の長さの上限（秒）
const LONGEST_GAP: usize = 3;

/// 先の用意が聞いた声の終わりと、話の終わりのずれは、これより小さければ同じとみる（秒の逆数。0.2 秒）
const SAME_END: usize = 5;
/// これより短い残りは、声とみない（秒の逆数。0.25 秒）
const SHORTEST: usize = 4;

/// いまのひとつづきの話のうち、ここまでに聞いた声
#[derive(Default)]
pub struct Said {
    samples: Vec<f32>,
    /// 最後の声が終わった位置（マイクの音の初めから数えたサンプル）
    end: usize,
    /// 黙っている（先の用意が、ここまでの声の全部を聞いている）
    quiet: bool,
    /// ここまでの声は、もう前の話として渡した（長い話は、話の途中でも区切られる）
    done: usize,
}

impl Said {
    /// 声の一区切り（`start` は位置）が終わった。返すのは、話しはじめからここまでの声。もう渡した声だけなら None
    pub fn paused(&mut self, start: usize, samples: &[f32], rate: usize) -> Option<&[f32]> {
        let past = self.done.saturating_sub(start).min(samples.len());
        let (start, samples) = (start + past, &samples[past..]);
        if past > 0 && samples.len() < rate / SHORTEST {
            return None;
        }
        if !self.samples.is_empty() {
            let gap = start.saturating_sub(self.end).min(LONGEST_GAP * rate);
            self.samples.resize(self.samples.len() + gap, 0.0);
        }
        self.samples.extend_from_slice(samples);
        self.end = start + samples.len();
        self.quiet = true;
        Some(&self.samples)
    }

    /// 黙っていたのに、また話しはじめたか（先の用意を捨てる）
    pub fn resumed(&mut self, talking: bool) -> bool {
        talking && std::mem::take(&mut self.quiet)
    }

    /// 黙っているか（先の用意があるか）
    pub fn quiet(&self) -> bool {
        self.quiet
    }

    /// この話は `end` の位置で終わった。先の用意が、話の終わりまで聞いていたか（そのまま使えるか）を返す
    pub fn finish(&mut self, end: usize, rate: usize) -> bool {
        let last = std::mem::replace(self, Said { done: end, ..Default::default() });
        last.quiet && end.abs_diff(last.end) <= rate / SAME_END
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_keeps_everything_said_so_far() {
        let mut said = Said::default();
        assert_eq!(said.paused(100, &[1.0; 4], 10).unwrap(), [1.0; 4]);
        assert!(said.resumed(true), "話が続いたら、先の用意を捨てる");
        assert!(!said.resumed(true), "捨てるのは 1 回");
        // 2 つ目の間では、1 つ目の声と、あいだの無音もつなげて渡す
        assert_eq!(said.paused(106, &[0.5; 2], 10).unwrap(), [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.5, 0.5]);
        assert!(!said.resumed(false));
        assert!(said.finish(108, 10), "黙ったまま話し終わった");
        // 次の話に、前の話を持ち越さない
        assert_eq!(said.paused(900, &[0.2; 1], 10).unwrap(), [0.2]);
    }

    #[test]
    fn talking_again_until_the_end_leaves_nothing_to_use() {
        let mut said = Said::default();
        said.paused(0, &[1.0; 4], 10);
        said.resumed(true);
        assert!(!said.finish(20, 10));
        assert!(!Said::default().finish(20, 10));
        // 声とみなされないほど短いことばを、間のあとに足していた
        said.paused(30, &[1.0; 10], 10);
        assert!(said.quiet() && !said.finish(50, 10));
    }

    /// 長い話が途中で区切られても、もう渡した声を次に混ぜない
    #[test]
    fn a_long_talk_cut_in_the_middle_is_not_heard_twice() {
        let mut said = Said::default();
        said.paused(0, &[1.0; 100], 10);
        said.resumed(true);
        assert!(!said.finish(200, 10));
        // 先の用意の側の区切りは、渡した声（〜200）をふくんで届く
        let samples: Vec<f32> = (110..230).map(|x| x as f32).collect();
        assert_eq!(said.paused(110, &samples, 10).unwrap(), &samples[90..]);
        assert!(said.finish(230, 10));
        // 区切られたところで話が終わっていれば、何も残らない
        assert!(said.paused(150, &[1.0; 81], 10).is_none());
        assert!(!said.quiet());
        assert_eq!(said.paused(400, &[0.5; 5], 10).unwrap(), [0.5; 5]);
    }
}
