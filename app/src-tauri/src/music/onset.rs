//! 出ている音の波形から、音の鳴り始め（アタック）の強さを、1 秒に 100 回出す。
//!
//! 音量だけを見ると、音を大きく詰めた最近の曲では、ずっと最大に近くて、キックが鳴っても大きさがほとんど変わらない。
//! そこで、低い音から高い音まで 8 つの帯に分け、帯ごとに「少し前よりどれだけ強くなったか」を足す。
//! 波形は、直近の 20 ミリ秒ほどだけを持ち、計算したら捨てる。

use super::beat::RATE;

/// 1 回に見る長さ（サンプル数）。48 kHz で約 21 ミリ秒
const SIZE: usize = 1024;
/// 帯の境目（Hz）と、足すときの重み。キックの低い音と、スネア・ハイハットの高い音を重く見る。歌・和音の帯は軽く
const EDGES: [f64; 9] = [30.0, 110.0, 220.0, 450.0, 900.0, 1800.0, 3600.0, 7000.0, 14000.0];
const WEIGHTS: [f64; 8] = [1.6, 1.0, 0.6, 0.5, 0.5, 0.7, 0.9, 0.9];
/// 拍の位置を決めるときの重み。こちらは、対数にしない大きさで見る。対数だと、裏拍のベースやハイハットの小さい鳴り始めが、
/// キックと同じくらいに見えて、半拍ずれたところを拍と間違える。キックの低い音を重く見る
const LOW: [f64; 8] = [2.0, 1.0, 0.6, 0.6, 0.8, 1.0, 1.0, 0.5];
/// 何コマ前までの、いちばん強かったところと比べるか（音の揺れを、鳴り始めと数えないため）
const BACK: usize = 3;
/// これより小さい帯の強さは、無音とみなす
const FLOOR: f64 = 1e-4;

/// アタックの強さ
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Attack {
    /// 全部の帯（テンポを出すのに使う）
    pub all: f64,
    /// 大きい音・低い音を重く見たもの（拍の位置を決めるのに使う）
    pub low: f64,
}

pub struct Onsets {
    rate: f64,
    /// 直近の波形（輪にして使う）
    ring: Vec<f64>,
    at: usize,
    /// 次に計算するまでに要るサンプル数
    wait: f64,
    window: Vec<f64>,
    bands: Vec<(usize, usize)>,
    before: [[[f64; 8]; 2]; BACK],
    frames: usize,
}

impl Onsets {
    pub fn new(sample_rate: f64) -> Self {
        let bin = sample_rate / SIZE as f64;
        let index = |hz: f64| ((hz / bin).round() as usize).clamp(1, SIZE / 2);
        let bands = EDGES.windows(2).map(|e| (index(e[0]), index(e[1]).max(index(e[0]) + 1).min(SIZE / 2 + 1))).collect();
        let window = (0..SIZE).map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / SIZE as f64).cos()).collect();
        Self { rate: sample_rate, ring: vec![0.0; SIZE], at: 0, wait: sample_rate / RATE, window, bands, before: [[[0.0; 8]; 2]; BACK], frames: 0 }
    }

    /// 1 サンプル（左右を混ぜたもの）を入れる。1/100 秒分たまるたびに、アタックの強さを返す
    pub fn push(&mut self, sample: f64) -> Option<Attack> {
        self.ring[self.at] = if sample.is_finite() { sample } else { 0.0 };
        self.at = (self.at + 1) % SIZE;
        self.wait -= 1.0;
        if self.wait > 0.0 {
            return None;
        }
        self.wait += self.rate / RATE;
        Some(self.frame())
    }

    fn frame(&mut self) -> Attack {
        let mut re: Vec<f64> = (0..SIZE).map(|i| self.ring[(self.at + i) % SIZE] * self.window[i]).collect();
        let mut im = vec![0.0; SIZE];
        fft(&mut re, &mut im);
        // 帯ごとの強さ。対数（小さい音の鳴り始めも拾う）と、そのままの大きさ（大きい音ほど大きい）
        let mut now = [[0.0; 8]; 2];
        for (b, &(lo, hi)) in self.bands.iter().enumerate() {
            let power = (lo..hi).map(|k| re[k] * re[k] + im[k] * im[k]).sum::<f64>();
            now[1][b] = power.sqrt() / SIZE as f64;
            now[0][b] = (now[1][b] / FLOOR + 1.0).ln();
        }
        let mut attack = Attack::default();
        for b in 0..8 {
            let rise = |kind: usize| (now[kind][b] - self.before.iter().map(|f| f[kind][b]).fold(0.0, f64::max)).max(0.0);
            attack.all += WEIGHTS[b] * rise(0);
            attack.low += LOW[b] * rise(1);
        }
        self.before[self.frames % BACK] = now;
        self.frames += 1;
        // 聞き始めの、無音から鳴ったところは数えない
        if self.frames <= BACK { Attack::default() } else { attack }
    }
}

/// その場で計算する FFT（長さは 2 のべき乗）
pub(super) fn fft(re: &mut [f64], im: &mut [f64]) {
    let n = re.len();
    let mut j = 0;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j |= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2;
    while len <= n {
        let angle = -std::f64::consts::TAU / len as f64;
        let (ws, wc) = angle.sin_cos();
        for start in (0..n).step_by(len) {
            let (mut c, mut s) = (1.0, 0.0);
            for k in start..start + len / 2 {
                let (a, b) = (re[k + len / 2], im[k + len / 2]);
                let (x, y) = (a * c - b * s, a * s + b * c);
                re[k + len / 2] = re[k] - x;
                im[k + len / 2] = im[k] - y;
                re[k] += x;
                im[k] += y;
                (c, s) = (c * wc - s * ws, c * ws + s * wc);
            }
        }
        len <<= 1;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kick_stands_out_from_a_steady_tone() {
        let rate = 48_000.0;
        let mut onsets = Onsets::new(rate);
        let mut strengths = Vec::new();
        // 2 秒：ずっと鳴っている 440 Hz の音に、1 秒のところで 60 Hz のキックが入る
        for n in 0..(rate as usize * 2) {
            let t = n as f64 / rate;
            let tone = 0.2 * (std::f64::consts::TAU * 440.0 * t).sin();
            let since = t - 1.0;
            let kick = if since >= 0.0 { 0.8 * (-since * 18.0).exp() * (std::f64::consts::TAU * 60.0 * since).sin() } else { 0.0 };
            if let Some(a) = onsets.push(tone + kick) {
                strengths.push((t, a));
            }
        }
        // 1 秒に 100 個くらい出る
        assert!((190..=200).contains(&strengths.len()), "{}", strengths.len());
        let peak = strengths.iter().cloned().fold((0.0, Attack { all: 0.0, low: 0.0 }), |best, s| if s.1.low > best.1.low { s } else { best });
        assert!((peak.0 - 1.0).abs() < 0.05, "キックのところがいちばん強い（{:.2} 秒）", peak.0);
        // 鳴り続けているだけのところ（0.3〜0.9 秒）は、キックよりずっと弱い
        let quiet = strengths.iter().filter(|s| s.0 > 0.3 && s.0 < 0.9).map(|s| s.1.low).fold(0.0, f64::max);
        assert!(quiet < peak.1.low * 0.2, "{quiet} / {}", peak.1.low);
    }
}
