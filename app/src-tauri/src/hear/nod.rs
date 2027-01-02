//! 使う人が話している途中の息つぎを見つけ、声で相づちを打つところを決める（決定 087）。
//! 0.9 秒黙ってからのうなずき（決定 086）では、人の相づち（途切れてから中央値で 0.32 秒）に間に合わない

/// 話しはじめから、これだけたてば相づちを打つ（ミリ秒）。短い話にも打つ（本人の指示 2027-01-01）。
/// 前の余白と息つぎの黙りを含むので、声そのものは 1 秒前後から
const FIRST_MS: usize = 1500;
/// ひとつの話のなかで、相づちのあいだを、これだけあける（秒）。人は話 1 分に 6 回ほど打つので、その半分までにする
const EVERY: usize = 18;

/// MaAI の予測で打つとき（#348）：この確率から打つ
const LIKELY: f32 = 0.62;
/// MaAI の予測で打つとき：相づちのあいだを、これだけあける（秒）
const EVERY_PREDICTED: usize = 4;

/// 「相づちをもっと多くする」（`nod-more`）のときの `EVERY`・`EVERY_PREDICTED`・`LIKELY`。
/// 公開の会話の録音で、人の相づちは毎分 3.3 回。0.45・2 秒あけは毎分 8 回で、拾う割合は上がるが合う割合は少し下がる（アプリの版では測っていない）
const EVERY_MORE: usize = 6;
const EVERY_PREDICTED_MORE: usize = 2;
const LIKELY_MORE: f32 = 0.45;

/// 起動してからの、相づちの回数と打たなかった理由。話した中身は持たない
static TALLY: std::sync::Mutex<Vec<(&str, u32)>> = std::sync::Mutex::new(Vec::new());

pub fn count(what: &'static str) {
    let mut tally = TALLY.lock().unwrap_or_else(|e| e.into_inner());
    match tally.iter_mut().find(|(name, _)| *name == what) {
        Some((_, times)) => *times += 1,
        None => tally.push((what, 1)),
    }
}

pub fn tally() -> Vec<(&'static str, u32)> {
    TALLY.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// マイクの音の位置（サンプル）で数える
#[derive(Default)]
pub struct Breaths {
    voiced: bool,
    last: Option<usize>,
    /// 前に決めた相づちが、鳴らずに終わった
    missed: bool,
    /// 相づちを多くする
    pub more: bool,
}

impl Breaths {
    /// 決めた相づちが鳴らなかった（本人と分からない・間に合わないなど）。次の息つぎを 18 秒待たせない
    pub fn missed(&mut self) {
        self.missed = true;
    }

    /// いまの位置 `now` まで進める。`began` は、使う人が話しているときの話しはじめ（黙ったあと・NEMU. の声があるときは None）。
    /// `near` は、いま声らしい音がしているか（0.3 秒とぎれると false）。相づちを打つところなら true
    pub fn step(&mut self, now: usize, rate: usize, began: Option<usize>, near: bool) -> bool {
        let voiced = std::mem::replace(&mut self.voiced, near && began.is_some());
        let far = |from: usize, seconds: usize| now.saturating_sub(from) >= seconds * rate;
        // 間をあけるのは、同じ話のなかだけ。前の相づちのあとに始まった話には、すぐ打てる
        let every = if self.more { EVERY_MORE } else { EVERY };
        let breath = voiced && !near && began.is_some_and(|began| long_enough(now, rate, began) && self.last.is_none_or(|last| began > last || self.missed || far(last, every)));
        if breath {
            (self.last, self.missed) = (Some(now), false);
        }
        breath
    }

    /// 息つぎのかわりに、MaAI の相づちの確率 `p` で決める。`began` は `step` と同じ
    pub fn predicted(&mut self, now: usize, rate: usize, began: Option<usize>, p: f32) -> bool {
        self.voiced = false;
        let far = |from: usize, seconds: usize| now.saturating_sub(from) >= seconds * rate;
        let (likely, every) = if self.more { (LIKELY_MORE, EVERY_PREDICTED_MORE) } else { (LIKELY, EVERY_PREDICTED) };
        let nod = p >= likely && began.is_some_and(|began| long_enough(now, rate, began) && self.last.is_none_or(|last| began > last || far(last, every)));
        if nod {
            self.last = Some(now);
        }
        nod
    }
}

/// `began` に始まった話が、相づちを打てる長さになったか
fn long_enough(now: usize, rate: usize, began: usize) -> bool {
    now.saturating_sub(began) * 1000 >= FIRST_MS * rate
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
    fn a_short_talk_gets_a_nod_but_a_single_word_does_not() {
        assert_eq!(nods(60, |t| (t < 30).then_some(0), |t| t < 20), [20]);
        assert!(nods(60, |t| (t < 20).then_some(0), |t| t < 10).is_empty());
    }

    #[test]
    fn the_next_talk_gets_its_own_nod_without_waiting() {
        // 2 秒の話を 2 回。あいだは 3 秒
        let began = |t| match t {
            0..30 => Some(0),
            50..80 => Some(50),
            _ => None,
        };
        assert_eq!(nods(100, began, |t| t < 20 || (50..70).contains(&t)), [20, 70]);
    }

    #[test]
    fn a_long_talk_gets_a_nod_at_a_breath_and_not_at_every_one() {
        // 5 秒ごとに 0.5 秒の息つぎ
        assert_eq!(nods(600, |_| Some(0), |t| t % 50 < 45), [45, 245, 445]);
    }

    #[test]
    fn a_prediction_nods_early_in_a_talk_and_not_too_often() {
        let mut breaths = Breaths::default();
        let nods: Vec<usize> = (0..150).filter(|&t| breaths.predicted(t, 10, Some(0), if t % 10 == 0 { 0.7 } else { 0.3 })).collect();
        assert_eq!(nods, [20, 60, 100, 140]);
        assert!(!Breaths::default().predicted(100, 10, None, 0.9));
    }

    #[test]
    fn more_nods_come_closer_together() {
        let mut breaths = Breaths { more: true, ..Breaths::default() };
        assert_eq!((0..200).filter(|&t| breaths.step(t, 10, Some(0), t % 50 < 45)).collect::<Vec<_>>(), [45, 145]);
        let mut breaths = Breaths { more: true, ..Breaths::default() };
        assert_eq!((0..70).filter(|&t| breaths.predicted(t, 10, Some(0), if t % 10 == 0 { 0.55 } else { 0.3 })).collect::<Vec<_>>(), [20, 40, 60]);
    }

    #[test]
    fn a_nod_that_did_not_sound_does_not_hold_back_the_next_breath() {
        let mut breaths = Breaths::default();
        let nods: Vec<usize> = (0..200)
            .filter(|&t| {
                let nod = breaths.step(t, 10, Some(0), t % 50 < 45);
                if nod && t == 45 {
                    breaths.missed();
                }
                nod
            })
            .collect();
        assert_eq!(nods, [45, 95]);
    }

    #[test]
    fn no_nod_after_the_talk_stopped_or_while_nemu_speaks() {
        assert!(nods(100, |t| (t < 50).then_some(0), |t| t < 50).is_empty());
    }
}
