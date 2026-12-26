//! 待ち受けで、話し終わりと決まる前の「少し黙った」を見つける（決定 069）。返事の用意を先に始めるのに使う

/// これだけ黙ったら、返事の用意を先に始める（秒）。声と文字を出すのは、話し終わり（2 秒）と決まってから
pub const PAUSE: f32 = 0.9;
/// 間をはさんだ声をつなぐときの、無音の長さの上限（秒）
const LONGEST_GAP: usize = 3;

/// いまのひとつづきの話のうち、ここまでに聞いた声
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
    pub fn paused(&mut self, start: usize, samples: &[f32], rate: usize) -> &[f32] {
        if !self.samples.is_empty() {
            let gap = start.saturating_sub(self.end).min(LONGEST_GAP * rate);
            self.samples.resize(self.samples.len() + gap, 0.0);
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

    /// この話は終わった（または忘れる）。黙ったままだったか（先の用意をそのまま使えるか）を返す
    pub fn finish(&mut self) -> bool {
        std::mem::take(self).quiet
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pause_keeps_everything_said_so_far() {
        let mut said = Said::default();
        assert_eq!(said.paused(100, &[1.0; 4], 10), [1.0; 4]);
        assert!(said.resumed(true), "話が続いたら、先の用意を捨てる");
        assert!(!said.resumed(true), "捨てるのは 1 回");
        // 2 つ目の間では、1 つ目の声と、あいだの無音もつなげて渡す
        assert_eq!(said.paused(106, &[0.5; 2], 10), [1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 0.5, 0.5]);
        assert!(!said.resumed(false));
        assert!(said.finish(), "黙ったまま話し終わった");
        // 次の話に、前の話を持ち越さない
        assert_eq!(said.paused(900, &[0.2; 1], 10), [0.2]);
    }

    #[test]
    fn talking_again_until_the_end_leaves_nothing_to_use() {
        let mut said = Said::default();
        said.paused(0, &[1.0; 4], 10);
        said.resumed(true);
        assert!(!said.finish());
        assert!(!Said::default().finish());
    }
}
