//! 音の鳴り始め（アタック）の並びから、曲のテンポ（BPM）と、いま拍のどのあたりかを推定する。
//!
//! 曲を聞いているあいだは、出ている音の波形から出したアタックの強さ（`onset.rs`）を使う（`attack`）。
//! 波形を読めないときは、音量メーターの大きさ（ピーク、0〜1）が急に上がるところを、代わりに使う（`push`）。
//!
//! 1. アタックの強さを、1 秒に 100 個の箱に並べる
//! 2. 直近 10 秒のアタックの強さを、ずらして重ねる（自己相関）。拍の間隔だけでなく、2 拍・4 拍・半拍ずらしたときにもよく重なるものを選ぶ。
//!    1 拍だけで見ると、キックが細かく入る曲で、3 分の 2 や 4 分の 3 のテンポと間違えやすい
//! 3. 拍の間隔が分かったら、その間隔でくしの歯を当て、アタックがいちばんそろうずらし方から、最後の拍がいつだったかを出す
//! 4. 推定は毎回少しぶれるので、拍の時刻は少しずつ寄せる（いきなり飛ばない）。テンポが変わったと見なすのは、しばらく同じ答えが続いたときだけ

use std::collections::VecDeque;

use super::onset::Attack;

/// 1 秒あたりの箱の数
pub const RATE: f64 = 100.0;
const BIN: f64 = 1.0 / RATE;
/// テンポを見る長さ（箱の数）。10 秒
const WINDOW: usize = 1000;
/// テンポを出し始めるのに要る長さ（箱の数）。4 秒
const WARMUP: usize = 400;
/// 探すテンポの範囲
const MIN_BPM: f64 = 60.0;
const MAX_BPM: f64 = 180.0;
/// どのテンポらしいか、の目安と、そこからどれだけ外れてもよいか（オクターブ）。倍・半分のテンポは、どちらもよく重なるので、この目安で選ぶ
const CENTER_BPM: f64 = 125.0;
const SPREAD: f64 = 1.0;
/// 前に聞いたときのテンポが分かっているときに、そこからどれだけ外れてもよいか（オクターブ）。倍・半分は選びにくくなる
const HINT_SPREAD: f64 = 0.45;
/// 拍の間隔の何倍ずらしたところを、どれだけ足すか（作った曲 50 個×音の詰め方 3 通りで比べて決めた。決定 050）
const COMB: [(f64, f64); 4] = [(0.5, 0.7), (1.0, 1.0), (2.0, 1.0), (4.0, 1.0)];
/// 半分の間隔のほうを拍とみなす、速さの上限と、重なり方の割合
const FAST_BPM: f64 = 165.0;
const SAME_AS_BEAT: f64 = 0.92;
/// ずらしたあとに重なる箱が、これより少なければ、そのずらし方は見ない
const OVERLAP: usize = 150;
/// アタックの時刻が、並べた箱からこれより離れたら（秒）、音がとぎれたとみなして、そのあいだを 0 で埋める
const BREAK: f64 = 0.06;
/// 同じテンポとみなす差（割合）
const SAME_TEMPO: f64 = 0.05;
/// 別のテンポの答えが、この秒数続いたら切り替える。倍・半分・3 分の 2 などは、同じ曲の数え間違いのことが多いので、長めに待つ
const SWITCH_AFTER: f64 = 2.0;
const SWITCH_RELATED: f64 = 5.0;
const RELATED: [f64; 6] = [2.0, 0.5, 1.5, 2.0 / 3.0, 4.0 / 3.0, 0.75];
/// 拍の時刻を、測った拍へ寄せる割合（1 回あたり）
const PHASE_GAIN: f64 = 0.25;
/// 波形から出したアタックが、本当の鳴り始めより遅れて見える長さ（秒）。作った曲で測った
const ATTACK_DELAY: f64 = 0.0;
/// 拍の時刻が、測った拍からこれ（拍の間隔との比）より離れたまま FAR_FOR 秒たったら、合わせ直す
const FAR: f64 = 0.3;
const FAR_FOR: f64 = 1.0;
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

/// 測れる範囲に入るよう、倍・半分にする
pub fn fit(bpm: f64) -> f64 {
    if bpm > MAX_BPM {
        bpm / 2.0
    } else if bpm < MIN_BPM {
        bpm * 2.0
    } else {
        bpm
    }
}

#[derive(Default)]
pub struct BeatTracker {
    /// 最初に測った時刻（音量の箱 0 の始まり）
    start: Option<f64>,
    /// いま音量を入れている箱の番号と、その箱のいちばん大きい値
    bin: u64,
    bin_peak: f64,
    /// 前の箱の大きさ（対数）
    last_energy: f64,
    /// 波形から出したアタックを使っているか。使っているあいだは、音量のほうは大きさだけに使う
    fine: bool,
    /// 箱ごとのアタックの強さと、最後の箱の時刻
    onset: VecDeque<Attack>,
    end: Option<f64>,
    loud: f64,
    average: f64,
    /// 使っている拍の間隔（秒）と、拍の時刻のひとつ
    period: Option<f64>,
    anchor: f64,
    /// 別のテンポの答えと、それが出始めた時刻
    candidate: Option<(f64, f64)>,
    /// 前に同じ曲を聞いたときのテンポ（BPM）。あれば、その近くのテンポを選びやすくする
    hint: Option<f64>,
    /// 拍の時刻が、測った拍から大きくずれ始めた時刻
    far_since: Option<f64>,
    confidence: f64,
}

impl BeatTracker {
    /// 時刻 `t`（秒）に測ったピーク（0〜1）を入れる
    pub fn push(&mut self, t: f64, peak: f64) {
        let start = *self.start.get_or_insert(t);
        let bin = ((t - start) / BIN).max(0.0) as u64;
        if bin > self.bin {
            let held = self.bin_peak;
            // 測れなかった箱（スレッドが遅れたとき）は、前の値のままにする
            for b in self.bin..bin {
                self.close_bin(start + b as f64 * BIN, held);
            }
            self.bin = bin;
            self.bin_peak = 0.0;
        }
        self.bin_peak = self.bin_peak.max(peak);
    }

    fn close_bin(&mut self, at: f64, peak: f64) {
        let energy = (1.0 + 200.0 * peak).ln();
        let rise = (energy - self.last_energy).max(0.0);
        self.last_energy = energy;
        if !self.fine {
            self.append(at, Attack { all: rise, low: rise });
        }
        self.loud += (peak - self.loud) * (BIN / LOUD_TIME);
        self.average += (peak - self.average) * (BIN / AVERAGE_TIME);
    }

    /// 波形から出した、時刻 `t`（秒）のアタックの強さを入れる（1/100 秒ごと）
    pub fn attack(&mut self, t: f64, strength: Attack) {
        if !self.fine {
            // 音量から出したものとは大きさが違うので、混ぜない
            self.fine = true;
            self.onset.clear();
            self.end = None;
        }
        self.append(t, strength);
    }

    /// 前に同じ曲を聞いたときのテンポを、手がかりにする（なければ None）
    pub fn set_hint(&mut self, bpm: Option<f64>) {
        self.hint = bpm.filter(|b| (MIN_BPM..=MAX_BPM).contains(b));
    }

    /// 波形を読めなくなったので、音量から推定する
    pub fn coarse(&mut self) {
        if self.fine {
            self.fine = false;
            self.onset.clear();
            self.end = None;
        }
    }

    /// 箱を 1 つ足す。まとめて届いて時刻が少しばらついても、箱は 1/100 秒ずつ進める
    fn append(&mut self, t: f64, strength: Attack) {
        let next = self.end.map_or(t, |e| e + BIN);
        if t - next > BREAK {
            for _ in 0..(((t - next) / BIN).round() as usize).min(WINDOW) {
                self.onset.push_back(Attack::default());
            }
            self.end = Some(t);
        } else {
            self.end = Some(next + (t - next) * 0.02);
        }
        self.onset.push_back(strength);
        while self.onset.len() > WINDOW {
            self.onset.pop_front();
        }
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
    /// いまの音の大きさ（対数）。出ていなければ None
    pub fn loudness(&self) -> Option<f64> {
        (self.loud > 1e-4).then(|| self.loud.ln())
    }

    pub fn reset(&mut self) {
        *self = Self { fine: self.fine, hint: self.hint, ..Self::default() };
    }

    /// 時刻 `now`（秒）での推定。まだ十分に聞いていなければ None
    pub fn estimate(&mut self, now: f64) -> Option<Beat> {
        let end = self.end?;
        if self.onset.len() < WARMUP {
            return None;
        }
        let n = self.onset.len();
        let o = soften(self.onset.iter().map(|a| a.all));
        let r = |lag: usize| -> f64 { (lag..n).map(|i| o[i] * o[i - lag]).sum::<f64>() / (n - lag) as f64 };
        let r0 = r(0);
        if r0 <= 1e-9 {
            return None;
        }
        let min_lag = (60.0 * RATE / MAX_BPM).floor() as usize;
        let max_lag = (60.0 * RATE / MIN_BPM).ceil() as usize;
        let reach = (4 * (max_lag + 1) + 1).min(n - OVERLAP);
        let corr: Vec<f64> = (0..=reach).map(|lag| r(lag) / r0).collect();
        // 4 拍分をまだ聞いていないあいだは、どのテンポも同じ条件で比べられるよう、4 拍・2 拍のずらし方を使わない
        let comb: Vec<(f64, f64)> = COMB.into_iter().filter(|(m, _)| (max_lag + 1) as f64 * m <= reach as f64).collect();
        let (center, spread) = self.hint.map_or((CENTER_BPM, SPREAD), |bpm| (bpm, HINT_SPREAD));
        let score = |lag: usize| -> f64 {
            let bpm = 60.0 * RATE / lag as f64;
            let prior = (-0.5 * ((bpm / center).log2() / spread).powi(2)).exp();
            comb.iter().map(|(m, w)| w * near(&corr, lag as f64 * m)).sum::<f64>() * prior
        };
        let scores: Vec<f64> = (min_lag - 1..=max_lag + 1).map(score).collect();
        let i = (1..scores.len() - 1).max_by(|&a, &b| scores[a].total_cmp(&scores[b]))?;
        let lag = (min_lag - 1 + i) as f64 + parabola(scores[i - 1], scores[i], scores[i + 1]);
        // 音量だけのときは、毎拍キックが鳴る速い曲を半分に数えやすい。半分の間隔でも同じくらいよく重なるなら、そちらが拍
        let half = lag / 2.0;
        let lag = if !self.fine && half >= min_lag as f64 && 60.0 * RATE / half <= FAST_BPM && near(&corr, half) > SAME_AS_BEAT * near(&corr, lag) { half } else { lag };
        // 1 拍か 2 拍ずらしたときに、どれだけよく重なるか（キックとスネアが交互の曲は、2 拍のほうがよく重なる）
        let confidence = near(&corr, lag).max(near(&corr, (2.0 * lag).min(reach as f64))).clamp(0.0, 1.0);
        self.confidence += (confidence - self.confidence) * 0.2;
        self.adopt(lag * BIN, now);
        let period = self.period?;

        // 拍の位置：その間隔のくしを当てて、アタックがいちばんそろうずらし方（箱の数）
        let steps = period / BIN;
        let low = soften(self.onset.iter().map(|a| a.low));
        let comb = |shift: f64| -> f64 {
            let mut sum = 0.0;
            let mut weight = 1.0;
            let mut at = (n - 1) as f64 - shift;
            while at >= 0.0 {
                sum += weight * sample(&low, at);
                weight *= 0.93;
                at -= steps;
            }
            sum
        };
        let count = steps.ceil() as usize;
        let shifts: Vec<f64> = (0..count).map(|s| comb(s as f64)).collect();
        let s = (0..count).max_by(|&a, &b| shifts[a].total_cmp(&shifts[b]))?;
        let around = |i: isize| shifts[i.rem_euclid(count as isize) as usize];
        let shift = s as f64 + parabola(around(s as isize - 1), shifts[s], around(s as isize + 1));
        let measured = end - shift * BIN - if self.fine { ATTACK_DELAY } else { 0.0 };
        let error = wrap(measured - self.anchor, period);
        // ちょうど半拍ずれていると、寄せる向きが毎回入れかわって、いつまでも合わない。大きくずれたままなら、測った拍に合わせ直す
        if error.abs() > period * FAR {
            let since = *self.far_since.get_or_insert(now);
            if now - since >= FAR_FOR {
                self.anchor = measured;
                self.far_since = None;
            }
        } else {
            self.far_since = None;
            self.anchor += error * PHASE_GAIN;
        }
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
                let related = self.onset.len() >= WINDOW && RELATED.iter().any(|r| (period / current / r - 1.0).abs() < SAME_TEMPO);
                if now - since >= if related { SWITCH_RELATED } else { SWITCH_AFTER } {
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

/// 平均を引いて、前後の箱に少しにじませる。拍の間隔は箱の幅でちょうど割り切れないので、ずらして重ねたときに当たりやすくする
fn soften(values: impl Iterator<Item = f64>) -> Vec<f64> {
    let raw: Vec<f64> = values.collect();
    let n = raw.len();
    let mean = raw.iter().sum::<f64>() / n as f64;
    (0..n)
        .map(|i| {
            let at = |d: isize| raw[(i as isize + d).clamp(0, n as isize - 1) as usize] - mean;
            (at(-2) + 2.0 * at(-1) + 3.0 * at(0) + 2.0 * at(1) + at(2)) / 9.0
        })
        .collect()
}

/// ずらす長さ `at` の近く（前後 1 箱）で、いちばんよく重なるところ。4 拍ずらすと、間隔の小さなずれも 4 倍になるため
fn near(corr: &[f64], at: f64) -> f64 {
    let i = at.round() as usize;
    corr[i.saturating_sub(1)..=(i + 1).min(corr.len() - 1)].iter().copied().fold(f64::MIN, f64::max)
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
