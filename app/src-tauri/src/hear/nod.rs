//! 使う人が話している途中の息つぎを見つけ、声で相づちを打つところを決める（決定 087）。
//! 0.9 秒黙ってからのうなずき（決定 086）では、人の相づち（途切れてから中央値で 0.32 秒）に間に合わない

/// これだけ話してから、はじめの相づちを打つ（秒）。短い質問や頼みには打たない
const FIRST: usize = 4;
/// 相づちのあいだを、これだけあける（秒）。人は話 1 分に 6 回ほど打つので、その半分までにする
const EVERY: usize = 18;

/// MaAI の予測で打つとき（#348）：この確率から打つ
const LIKELY: f32 = 0.62;
/// MaAI の予測で打つとき：相づちのあいだを、これだけあける（秒）
const EVERY_PREDICTED: usize = 4;

/// マイクの音の位置（サンプル）で数える
#[derive(Default)]
pub struct Breaths {
    voiced: bool,
    last: Option<usize>,
}

impl Breaths {
    /// いまの位置 `now` まで進める。`began` は、使う人が話しているときの話しはじめ（黙ったあと・NEMU. の声があるときは None）。
    /// `near` は、いま声らしい音がしているか（0.3 秒とぎれると false）。相づちを打つところなら true
    pub fn step(&mut self, now: usize, rate: usize, began: Option<usize>, near: bool) -> bool {
        let voiced = std::mem::replace(&mut self.voiced, near && began.is_some());
        let far = |from: usize, seconds: usize| now.saturating_sub(from) >= seconds * rate;
        let breath = voiced && !near && began.is_some_and(|began| far(began, FIRST)) && self.last.is_none_or(|last| far(last, EVERY));
        if breath {
            self.last = Some(now);
        }
        breath
    }

    /// 息つぎのかわりに、MaAI の相づちの確率 `p` で決める。`began` は `step` と同じ
    pub fn predicted(&mut self, now: usize, rate: usize, began: Option<usize>, p: f32) -> bool {
        self.voiced = false;
        let far = |from: usize, seconds: usize| now.saturating_sub(from) >= seconds * rate;
        let nod = p >= LIKELY && began.is_some_and(|began| far(began, FIRST)) && self.last.is_none_or(|last| far(last, EVERY_PREDICTED));
        if nod {
            self.last = Some(now);
        }
        nod
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 0.1 秒ずつ進める。`voice` は、声がしているところ（秒）。相づちを打った時刻（0.1 秒の数）を返す
    fn nods(length: usize, talking: impl Fn(usize) -> Option<usize>, voice: impl Fn(usize) -> bool) -> Vec<usize> {
        let mut breaths = Breaths::default();
        (0..length).filter(|&t| breaths.step(t, 10, talking(t), voice(t))).collect()
    }

    #[test]
    fn a_short_request_gets_no_nod() {
        assert!(nods(60, |t| (t < 30).then_some(0), |t| t < 25).is_empty());
    }

    #[test]
    fn a_long_talk_gets_a_nod_at_its_first_breath_and_not_at_every_one() {
        // 5 秒ごとに 0.5 秒の息つぎ
        assert_eq!(nods(600, |_| Some(0), |t| t % 50 < 45), [45, 245, 445]);
    }

    #[test]
    fn a_prediction_nods_only_in_a_long_talk_and_not_too_often() {
        let mut breaths = Breaths::default();
        let nods: Vec<usize> = (0..150).filter(|&t| breaths.predicted(t, 10, Some(0), if t % 10 == 0 { 0.7 } else { 0.3 })).collect();
        assert_eq!(nods, [40, 80, 120]);
        assert!(!Breaths::default().predicted(100, 10, None, 0.9));
    }

    #[test]
    fn no_nod_after_the_talk_stopped_or_while_nemu_speaks() {
        assert!(nods(100, |t| (t < 50).then_some(0), |t| t < 50).is_empty());
    }
}
