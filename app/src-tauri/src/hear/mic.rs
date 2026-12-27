//! 待ち受けのマイクが止まっていないかを見る。Windows は、既定のマイクが替わると、開いているマイクを止める。
//! 替わったとき・抜けたとき・音が届かなくなったときに開き直し、つながらなければ使う人に知らせる。時刻は秒

/// 音がこれだけ届かなければ、止まったとみる（静かな部屋でも、マイクは小さい音を届け続ける）
const QUIET: f64 = 3.0;
/// 開けなかったときに、もう一度開くまで。開けたときは、音が届くまで `QUIET` 待つ
const EVERY: f64 = 2.0;
/// これだけ開き直しても音が届かなければ、使う人に知らせる
const TRIES: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Act {
    /// 開き直す
    Reopen,
    /// つながらないと知らせる
    Lost,
    /// 知らせたあとで、また音が届いた
    Back,
}

pub struct Watch {
    /// 最後に音が届いた時刻
    heard: f64,
    /// 最後に開き直した時刻と、音が届かないまま開き直した回数
    tried: Option<f64>,
    tries: u32,
    lost: bool,
}

impl Watch {
    pub fn new(now: f64) -> Self {
        Self { heard: now, tried: None, tries: 0, lost: false }
    }

    /// `sound` は前に見てから音が届いたか、`stopped` は開いているマイクが止まったと分かっているか
    pub fn step(&mut self, now: f64, sound: bool, stopped: bool) -> Option<Act> {
        if sound && !stopped {
            self.heard = now;
            self.tries = 0;
            return std::mem::take(&mut self.lost).then_some(Act::Back);
        }
        if !stopped && now - self.heard < QUIET || self.tried.is_some_and(|at| now - at < if stopped { EVERY } else { QUIET }) {
            return None;
        }
        if self.tries >= TRIES && !self.lost {
            self.lost = true;
            return Some(Act::Lost);
        }
        self.tried = Some(now);
        self.tries += 1;
        Some(Act::Reopen)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Act::*;

    #[test]
    fn a_changed_microphone_is_opened_again_without_a_word() {
        let mut watch = Watch::new(0.0);
        assert_eq!(watch.step(1.0, true, false), None);
        assert_eq!(watch.step(1.1, true, true), Some(Reopen), "止まる前の音が残っていても");
        assert_eq!(watch.step(1.2, false, false), None, "開いてから音が届くまで待つ");
        assert_eq!(watch.step(1.5, true, false), None);
    }

    #[test]
    fn a_missing_microphone_is_told_once_and_waited_for() {
        let mut watch = Watch::new(0.0);
        let acts: Vec<_> = (1..=100).filter_map(|i| watch.step(f64::from(i) / 10.0, false, true)).collect();
        assert_eq!(acts, [Reopen, Reopen, Lost, Reopen, Reopen, Reopen]);
        assert_eq!(watch.step(10.1, true, false), Some(Back));
        assert_eq!(watch.step(10.2, true, false), None);
    }

    #[test]
    fn a_microphone_that_goes_silent_without_an_error_is_noticed() {
        let mut watch = Watch::new(0.0);
        assert_eq!(watch.step(2.9, false, false), None);
        assert_eq!(watch.step(3.0, false, false), Some(Reopen));
        assert_eq!(watch.step(5.9, false, false), None, "音が届きはじめるまで、時間のかかるマイクもある");
        assert_eq!(watch.step(6.0, false, false), Some(Reopen));
        assert_eq!(watch.step(9.0, false, false), Some(Lost));
    }
}
