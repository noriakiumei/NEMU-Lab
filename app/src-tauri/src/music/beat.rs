//! 音の大きさの移り変わりから、曲のテンポ（BPM）と、いま拍のどのあたりかを推定する。
//!
//! 入れるのは、スピーカーに出ている音のいちばん大きいところ（ピーク、0〜1）を、だいたい 10〜16 ミリ秒ごとに測った値だけ。
//! 波形そのものは見ないので、キックやスネアのように、音が急に大きくなるところ（アタック）を拍の手がかりにする。
//!
//! 1. 測った値を 20 ミリ秒ずつの箱に入れ、箱ごとに「前の箱よりどれだけ大きくなったか」（アタックの強さ）を出す
//! 2. 直近 8 秒のアタックの強さを、ずらして重ねる（自己相関）。拍の間隔だけずらしたときに、いちばんよく重なる
//! 3. 拍の間隔が分かったら、その間隔でくしの歯を当て、アタックがいちばんそろうずらし方から、最後の拍がいつだったかを出す
//! 4. 推定は毎回少しぶれるので、拍の時刻は少しずつ寄せる（いきなり飛ばない）。テンポが変わったと見なすのは、しばらく同じ答えが続いたときだけ

use std::collections::VecDeque;

/// 1 秒あたりの箱の数
pub const RATE: f64 = 50.0;
const BIN: f64 = 1.0 / RATE;
/// テンポを見る長さ（箱の数）。8 秒
const WINDOW: usize = 400;
/// テンポを出し始めるのに要る長さ（箱の数）。4 秒
const WARMUP: usize = 200;
/// 探すテンポの範囲
const MIN_BPM: f64 = 60.0;
const MAX_BPM: f64 = 180.0;
/// どのテンポらしいか、の目安（ポップスに多いあたり）と、そこからどれだけ外れてもよいか（オクターブ）。
/// 倍・半分のテンポは、どちらも同じくらいよく重なるので、この目安で選ぶ
const CENTER_BPM: f64 = 115.0;
const SPREAD: f64 = 1.0;
/// 倍の間隔でも重なるかを、どれだけ足すか。裏拍のハイハットより、表の拍を選びやすくする
const HARM: f64 = 0.25;
/// 同じテンポとみなす差（割合）
const SAME_TEMPO: f64 = 0.05;
/// 別のテンポの答えが、この秒数続いたら切り替える
const SWITCH_AFTER: f64 = 2.0;
/// 拍の時刻を、測った拍へ寄せる割合（1 回あたり）
const PHASE_GAIN: f64 = 0.25;
/// 大きさの、すぐ追う平均と、ゆっくり追う平均の時間（秒）
const LOUD_TIME: f64 = 0.4;
const AVERAGE_TIME: f64 = 12.0;

/// いまの推定
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Beat {
    pub bpm: f64,
    /// いまが拍のどこか（0 で拍ちょうど、0.5 で拍と拍のまん中）
    pub phase: f64,
    /// どれくらいはっきり拍があるか（0〜1。0.2 を超えると、だいたい合っている）
    pub confidence: f64,
}

#[derive(Default)]
pub struct BeatTracker {
    /// 最初に測った時刻（箱 0 の始まり）
    start: Option<f64>,
    /// いま値を入れている箱の番号と、その箱のいちばん大きい値
    bin: u64,
    bin_peak: f64,
    /// 前の箱の大きさ（対数）
    last_energy: f64,
    /// 箱ごとのアタックの強さ。最後が `bin - 1` 番の箱
    onset: VecDeque<f64>,
    loud: f64,
    average: f64,
    /// 使っている拍の間隔（秒）と、拍の時刻のひとつ
    period: Option<f64>,
    anchor: f64,
    /// 別のテンポの答えと、それが出始めた時刻
    candidate: Option<(f64, f64)>,
    confidence: f64,
}

impl BeatTracker {
    /// 時刻 `t`（秒）に測ったピーク（0〜1）を入れる
    pub fn push(&mut self, t: f64, peak: f64) {
        let start = *self.start.get_or_insert(t);
        let bin = ((t - start) / BIN).max(0.0) as u64;
        if bin > self.bin {
            let held = self.bin_peak;
            self.close_bin(held);
            // 測れなかった箱（スレッドが遅れたとき）は、前の値のままにする
            for _ in self.bin + 1..bin {
                self.close_bin(held);
            }
            self.bin = bin;
            self.bin_peak = 0.0;
        }
        self.bin_peak = self.bin_peak.max(peak);
    }

    fn close_bin(&mut self, peak: f64) {
        let energy = (1.0 + 200.0 * peak).ln();
        self.onset.push_back((energy - self.last_energy).max(0.0));
        self.last_energy = energy;
        if self.onset.len() > WINDOW {
            self.onset.pop_front();
        }
        self.loud += (peak - self.loud) * (BIN / LOUD_TIME);
        self.average += (peak - self.average) * (BIN / AVERAGE_TIME);
    }

    /// いまの大きさが、ここ十数秒の平均の何倍か（サビで 1 を超え、静かなところで下がる）
    pub fn energy(&self) -> f64 {
        if self.average < 1e-4 {
            0.0
        } else {
            (self.loud / self.average).min(3.0)
        }
    }

    /// 測った値を全部捨てる（曲が止まったとき）
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// 時刻 `now`（秒）での推定。まだ十分に聞いていなければ None
    pub fn estimate(&mut self, now: f64) -> Option<Beat> {
        let start = self.start?;
        if self.onset.len() < WARMUP {
            return None;
        }
        let n = self.onset.len();
        let mean = self.onset.iter().sum::<f64>() / n as f64;
        // 拍の間隔は箱の幅でちょうど割り切れないので、アタックを前後の箱に少しにじませて、ずらして重ねたときに当たりやすくする
        let raw: Vec<f64> = self.onset.iter().map(|v| v - mean).collect();
        let o: Vec<f64> = (0..n)
            .map(|i| {
                let at = |d: isize| raw[(i as isize + d).clamp(0, n as isize - 1) as usize];
                (at(-2) + 2.0 * at(-1) + 3.0 * at(0) + 2.0 * at(1) + at(2)) / 9.0
            })
            .collect();
        let r = |lag: usize| -> f64 { (lag..n).map(|i| o[i] * o[i - lag]).sum::<f64>() / (n - lag) as f64 };
        let r0 = r(0);
        if r0 <= 1e-9 {
            return None;
        }
        let min_lag = (60.0 * RATE / MAX_BPM).floor() as usize;
        let max_lag = (60.0 * RATE / MIN_BPM).ceil() as usize;
        let corr: Vec<f64> = (0..=2 * max_lag + 2).map(|lag| if lag < n { r(lag) } else { 0.0 }).collect();
        let score = |lag: usize| -> f64 {
            let bpm = 60.0 * RATE / lag as f64;
            let prior = (-0.5 * ((bpm / CENTER_BPM).log2() / SPREAD).powi(2)).exp();
            (corr[lag] + HARM * corr[2 * lag]) * prior
        };
        let best = (min_lag..=max_lag).max_by(|&a, &b| score(a).total_cmp(&score(b)))?;
        let lag = best as f64 + parabola(score(best - 1), score(best), score(best + 1));
        let confidence = (corr[best] / r0).clamp(0.0, 1.0);
        self.confidence += (confidence - self.confidence) * 0.2;
        self.adopt(lag * BIN, now);
        let period = self.period?;

        // 拍の位置：その間隔のくしを当てて、アタックがいちばんそろうずらし方（箱の数）
        let steps = period / BIN;
        let comb = |shift: f64| -> f64 {
            let mut sum = 0.0;
            let mut weight = 1.0;
            let mut at = (n - 1) as f64 - shift;
            while at >= 0.0 {
                sum += weight * sample(&o, at);
                weight *= 0.85;
                at -= steps;
            }
            sum
        };
        let count = steps.ceil() as usize;
        let shifts: Vec<f64> = (0..count).map(|s| comb(s as f64)).collect();
        let s = (0..count).max_by(|&a, &b| shifts[a].total_cmp(&shifts[b]))?;
        let around = |i: isize| shifts[i.rem_euclid(count as isize) as usize];
        let shift = s as f64 + parabola(around(s as isize - 1), shifts[s], around(s as isize + 1));
        // 最後の箱は `bin - 1` 番。アタックは、その箱の始まりで起きたとみなす
        let measured = start + (self.bin as f64 - 1.0 - shift) * BIN;
        let error = wrap(measured - self.anchor, period);
        self.anchor += error * PHASE_GAIN;
        let phase = ((now - self.anchor) / period).rem_euclid(1.0);
        Some(Beat { bpm: 60.0 / period, phase, confidence: self.confidence })
    }

    /// 測ったテンポを使うかどうか決める。近ければ少しずつ寄せ、離れていれば、しばらく続いてから切り替える
    fn adopt(&mut self, period: f64, now: f64) {
        let Some(current) = self.period else {
            self.period = Some(period);
            self.anchor = now;
            return;
        };
        if (period / current - 1.0).abs() < SAME_TEMPO {
            self.period = Some(current + (period - current) * 0.2);
            self.candidate = None;
            return;
        }
        match self.candidate {
            Some((p, since)) if (period / p - 1.0).abs() < SAME_TEMPO => {
                if now - since >= SWITCH_AFTER {
                    self.period = Some(period);
                    self.candidate = None;
                }
            }
            _ => self.candidate = Some((period, now)),
        }
    }
}

/// 3 点を通る放物線の頂点が、まん中からどれだけずれているか（-0.5〜0.5）
fn parabola(a: f64, b: f64, c: f64) -> f64 {
    let d = a - 2.0 * b + c;
    if d.abs() < 1e-12 {
        0.0
    } else {
        (0.5 * (a - c) / d).clamp(-0.5, 0.5)
    }
}

/// 箱と箱のあいだも、まっすぐつないで読む
fn sample(o: &[f64], at: f64) -> f64 {
    let i = at.floor() as usize;
    let f = at - i as f64;
    let a = o[i];
    let b = o.get(i + 1).copied().unwrap_or(a);
    a + (b - a) * f
}

/// 差を、拍の間隔の半分より小さくする（-period/2〜period/2）
fn wrap(diff: f64, period: f64) -> f64 {
    (diff + period / 2.0).rem_euclid(period) - period / 2.0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 決まった並びの乱数（テストを毎回同じにする）
    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    /// 曲のふり：拍ごとのキック、裏拍のハイハット、ずっと鳴っている音。first_beat 秒に最初の拍
    fn song(bpm: f64, first_beat: f64, t: f64, noise: &mut Lcg) -> f64 {
        let period = 60.0 / bpm;
        let since = (t - first_beat).rem_euclid(period);
        let off = (t - first_beat - period / 2.0).rem_euclid(period);
        let kick = 0.7 * (-since / 0.09).exp();
        let hat = 0.25 * (-off / 0.03).exp();
        (0.12 + kick + hat + 0.08 * noise.next()).min(1.0)
    }

    /// Windows の Sleep と同じくらいのばらつき（約 15.6 ミリ秒ごと、ときどき遅れる）で測る
    fn listen(tracker: &mut BeatTracker, from: f64, to: f64, signal: &mut dyn FnMut(f64) -> f64, jitter: &mut Lcg) -> f64 {
        let mut t = from;
        while t < to {
            tracker.push(t, signal(t));
            t += 0.0156 + if jitter.next() < 0.05 { 0.02 } else { 0.0 };
        }
        t
    }

    /// ドラムらしい曲のふり：1・3 拍目にキック、2・4 拍目にスネア、8 分のハイハット、ずっと鳴っている音
    fn drums(bpm: f64, first_beat: f64, t: f64, noise: &mut Lcg) -> f64 {
        let period = 60.0 / bpm;
        let at = |every: f64, from: f64| (t - first_beat - from).rem_euclid(every);
        let kick = 0.7 * (-at(2.0 * period, 0.0) / 0.09).exp();
        let snare = 0.55 * (-at(2.0 * period, period) / 0.07).exp();
        let hat = 0.2 * (-at(period / 2.0, 0.0) / 0.025).exp();
        (0.2 + kick + snare + hat + 0.12 * noise.next()).min(1.0)
    }

    fn check(bpm: f64) {
        check_with(bpm, song);
        check_with(bpm, drums);
    }

    fn check_with(bpm: f64, make: fn(f64, f64, f64, &mut Lcg) -> f64) {
        let mut tracker = BeatTracker::default();
        let mut noise = Lcg(7);
        let mut jitter = Lcg(11);
        let first = 0.123;
        let mut last = None;
        let mut t = 0.0;
        // 0.1 秒ごとに推定する（アプリと同じ）
        while t < 12.0 {
            t = listen(&mut tracker, t, t + 0.1, &mut |x| make(bpm, first, x, &mut noise), &mut jitter);
            last = tracker.estimate(t);
        }
        let beat = last.expect("12 秒聞いたら推定できる");
        assert!((beat.bpm / bpm - 1.0).abs() < 0.02, "{bpm} BPM を {:.1} と推定した", beat.bpm);
        let truth = ((t - first) / (60.0 / bpm)).rem_euclid(1.0);
        let diff = wrap(beat.phase - truth, 1.0).abs();
        assert!(diff < 0.08, "{bpm} BPM で拍の位置が {diff:.3} 拍ずれた");
        assert!(beat.confidence > 0.2, "{bpm} BPM で確かさが {:.2}", beat.confidence);
    }

    #[test]
    fn finds_tempo_and_beat() {
        for bpm in [72.0, 92.0, 105.0, 120.0, 128.0, 140.0, 160.0] {
            check(bpm);
        }
    }

    #[test]
    fn noise_has_no_clear_beat() {
        let mut tracker = BeatTracker::default();
        let mut noise = Lcg(3);
        let mut jitter = Lcg(5);
        let mut t = 0.0;
        let mut last = None;
        while t < 12.0 {
            t = listen(&mut tracker, t, t + 0.1, &mut |_| 0.3 + 0.3 * noise.next(), &mut jitter);
            last = tracker.estimate(t);
        }
        assert!(last.expect("推定はする").confidence < 0.12);
    }

    #[test]
    fn waits_until_enough_is_heard() {
        let mut tracker = BeatTracker::default();
        let mut noise = Lcg(1);
        let mut jitter = Lcg(2);
        let t = listen(&mut tracker, 0.0, 2.0, &mut |x| song(120.0, 0.0, x, &mut noise), &mut jitter);
        assert!(tracker.estimate(t).is_none());
    }

    #[test]
    fn follows_a_tempo_change() {
        let mut tracker = BeatTracker::default();
        let mut noise = Lcg(9);
        let mut jitter = Lcg(4);
        let mut t = 0.0;
        while t < 10.0 {
            t = listen(&mut tracker, t, t + 0.1, &mut |x| song(100.0, 0.0, x, &mut noise), &mut jitter);
            tracker.estimate(t);
        }
        let mut last = None;
        while t < 24.0 {
            t = listen(&mut tracker, t, t + 0.1, &mut |x| song(130.0, 0.05, x, &mut noise), &mut jitter);
            last = tracker.estimate(t);
        }
        let bpm = last.unwrap().bpm;
        assert!((bpm / 130.0 - 1.0).abs() < 0.02, "130 BPM に変わったのに {bpm:.1}");
    }
}
