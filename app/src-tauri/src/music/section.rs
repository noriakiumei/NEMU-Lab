//! 曲の区切り（A メロ・サビなど）を見分ける手がかりと、曲の中の手拍子を、左右に分かれた波形から出す（決定 067）。
//!
//! - 左右の広がり：サビでは、左右に振った伴奏・コーラスが増える。大きさをそろえて詰めた曲では、全体の大きさは
//!   A メロとサビでほとんど変わらないので、左右で違う成分だけの大きさも見る。フロントエンドが、その曲のここまでと比べる（`actor/song-level.ts`）
//! - 低音・明るさ：ベースやキックが抜けた所、高い音の少ない所は、静かに聞こえる
//! - 手拍子：手拍子・スネアは、2 拍に 1 回、中くらいから高い音がいっせいに鳴る。2 拍で折りたたんで、強いほうの拍を選ぶ
//!
//! 波形は持たず、1/100 秒ごとの大きさだけを数秒分持つ。

use std::collections::VecDeque;

use super::beat::Beat;

/// 1 秒に見る回数
const FPS: f64 = 100.0;
/// 広がり・低音・明るさをならす長さ・これだけ聞くまでは答えない長さ（秒）
const SMOOTH: f64 = 0.3;
const WARMUP: f64 = 3.0;
/// 左右で違う成分が、同じ成分のこの割合より小さければ、左右に分かれていない音とみなす
const MONO: f64 = 0.03;
const SILENT: f64 = 1e-5;
/// 低音とみなす高さ（Hz）と、明るさを見る帯の境目（Hz。はじめの 3 つの帯が暗い音、あとの 2 つが明るい音）
const LOW: (f64, f64) = (40.0, 110.0);
const TONES: [f64; 6] = [100.0, 450.0, 1000.0, 2450.0, 5500.0, 14_000.0];
/// 手拍子を探す音の高さ（Hz）と、折りたたむ長さ（1/100 秒の数）
const BAND: (f64, f64) = (1500.0, 7000.0);
const SPAN: usize = 800;
/// 拍の前後これだけ（拍）を、その拍の音とみなす
const EARLY: f64 = 0.1;
const LATE: f64 = 0.2;
/// 強いほうの拍が、もう片方・拍と拍のあいだより、何倍強ければ手拍子とみなすか
const STRONGER: f64 = 1.25;
const STANDS_OUT: f64 = 1.15;
/// 拍がこれよりはっきりしていなければ、答えない
const SURE: f64 = 0.25;

/// 通す高さを絞る（1 次を 2 つずつ）
#[derive(Default, Clone, Copy)]
struct Band([f64; 3]);

impl Band {
    fn pass(&mut self, x: f64, low: f64, high: f64) -> f64 {
        self.0[0] += (x - self.0[0]) * high;
        self.0[1] += (self.0[0] - self.0[1]) * low;
        let y = self.0[0] - self.0[1];
        self.0[2] += (y - self.0[2]) * low;
        y - self.0[2]
    }
}

#[derive(Default)]
pub struct Section {
    rate: f64,
    gains: [f64; 4],
    tone_gains: [f64; 6],
    bands: [Band; 2],
    low: Band,
    /// 明るさを見る帯の境目ごとの、それより低い音（1 次を 2 つ）
    tones: [[f64; 2]; 6],
    /// 左右に分かれている音か（1/100 秒ごとに決める）
    apart: bool,
    wait: f64,
    n: f64,
    /// いまの 1/100 秒の、違う成分・同じ成分・手拍子の高さ・低音・明るさを見る帯の、二乗の和
    sums: [f64; 9],
    /// 手拍子の高さのほかを、ならしたもの
    side: f64,
    mid: f64,
    bass: f64,
    tone: [f64; 5],
    heard: f64,
    before: [f64; 3],
    /// 手拍子の高さの、強くなった量。新しいものが後ろ
    rises: VecDeque<f64>,
}

impl Section {
    /// 1 サンプルの、左と右（左右に分かれていなければ同じ値）を入れる
    pub fn sample(&mut self, rate: f64, left: f64, right: f64) {
        if !(left.is_finite() && right.is_finite()) {
            return;
        }
        if self.rate != rate {
            let gain = |hz: f64| 1.0 - (-std::f64::consts::TAU * hz / rate).exp();
            *self = Self { rate, gains: [BAND.0, BAND.1, LOW.0, LOW.1].map(gain), tone_gains: TONES.map(gain), wait: rate / FPS, ..Self::default() };
        }
        let [low, high, bass_low, bass_high] = self.gains;
        let (side, mid) = ((left - right) / 2.0, (left + right) / 2.0);
        self.sums[0] += side * side;
        self.sums[1] += mid * mid;
        self.sums[2] += self.bands[0].pass(left, low, high).powi(2) + self.bands[1].pass(right, low, high).powi(2);
        self.sums[3] += self.low.pass(mid, bass_low, bass_high).powi(2);
        // 左右に分かれていれば、歌の入らない、左右で違う成分で見る
        let x = if self.apart { side } else { mid };
        for (kept, gain) in self.tones.iter_mut().zip(self.tone_gains) {
            kept[0] += (x - kept[0]) * gain;
            kept[1] += (kept[0] - kept[1]) * gain;
        }
        for k in 0..self.tone.len() {
            self.sums[4 + k] += (self.tones[k + 1][1] - self.tones[k][1]).powi(2);
        }
        self.n += 1.0;
        self.wait -= 1.0;
        if self.wait <= 0.0 {
            self.wait += rate / FPS;
            self.frame();
        }
    }

    fn frame(&mut self) {
        let [side, mid, band, bass, tone @ ..] = self.sums.map(|s| s / self.n);
        (self.sums, self.n) = ([0.0; 9], 0.0);
        self.heard += 1.0 / FPS;
        // はじめのうちは、聞いた分だけの平均にする
        let k = 1.0 / (FPS * SMOOTH.min(self.heard));
        self.side += (side - self.side) * k;
        self.mid += (mid - self.mid) * k;
        self.bass += (bass - self.bass) * k;
        for (kept, now) in self.tone.iter_mut().zip(tone) {
            *kept += (now - *kept) * k;
        }
        self.apart = self.side.sqrt() > self.mid.sqrt() * MONO;
        let band = band.sqrt();
        self.rises.push_back((band - self.before.iter().copied().fold(0.0, f64::max)).max(0.0));
        self.before = [self.before[1], self.before[2], band];
        if self.rises.len() > SPAN {
            self.rises.pop_front();
        }
    }

    /// 波形を読めなくなった・曲が替わった
    pub fn lost(&mut self) {
        *self = Self::default();
    }

    /// 左右で違う成分の大きさ（対数）。左右に分かれていない音・聞き始め・無音では None
    pub fn wide(&self) -> Option<f64> {
        let (side, mid) = (self.side.sqrt(), self.mid.sqrt());
        (self.heard >= WARMUP && side > SILENT && side > mid * MONO).then(|| side.ln())
    }

    /// 低音（ベース・キック）の大きさ（対数）。聞き始め・無音では None
    pub fn low(&self) -> Option<f64> {
        self.audible().then(|| self.bass.sqrt().max(SILENT).ln())
    }

    /// 明るさ（高い音が、低い音に比べてどれだけ強いか。対数）。聞き始め・無音では None
    pub fn bright(&self) -> Option<f64> {
        let level = |bands: &[f64]| bands.iter().map(|v| v.sqrt().max(SILENT).ln()).sum::<f64>() / bands.len() as f64;
        self.audible().then(|| level(&self.tone[3..]) - level(&self.tone[..3]))
    }

    fn audible(&self) -> bool {
        self.heard >= WARMUP && self.mid.max(self.side).sqrt() > SILENT
    }

    /// 曲の中の手拍子（2 拍に 1 回鳴る、手拍子かスネア）から何拍たったか（0〜2）。はっきりしなければ None
    pub fn claps(&self, beat: &Beat) -> Option<f64> {
        if self.rises.len() < SPAN || beat.confidence < SURE {
            return None;
        }
        // [いまの拍と同じ側, もう片方, 拍と拍のあいだ] の、1 コマあたりの強さ
        let (mut sum, mut count) = ([0.0; 3], [0.0; 3]);
        for (i, rise) in self.rises.iter().rev().enumerate() {
            let at = beat.phase - i as f64 / FPS * beat.bpm / 60.0;
            // いちばん近い拍（0 がいまの拍、マイナスが前の拍）
            let near = (at + EARLY).floor();
            let kind = if at - near < LATE { near.rem_euclid(2.0) as usize } else { 2 };
            sum[kind] += rise;
            count[kind] += 1.0;
        }
        let [same, other, between] = std::array::from_fn(|k| sum[k] / f64::max(count[k], 1.0));
        let (strong, weak) = (same.max(other), same.min(other));
        (strong > weak * STRONGER && strong > between * STANDS_OUT && strong > SILENT).then_some(beat.phase + if same > other { 0.0 } else { 1.0 })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f64 = 16_000.0;

    /// 120 BPM。0.5 秒ごとのキックと、back なら 2 拍め・4 拍めの手拍子（雑音の短い音）。width は、左右で違う伴奏の大きさ
    fn play(section: &mut Section, seconds: f64, width: f64, back: bool) {
        let mut noise = 1u32;
        for i in 0..(seconds * RATE) as usize {
            let t = i as f64 / RATE;
            noise = noise.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let hiss = f64::from(noise) / f64::from(u32::MAX) * 2.0 - 1.0;
            let kick = 0.5 * (-(t % 0.5) * 20.0).exp() * (t * 377.0).sin();
            let clap = if back && t % 1.0 >= 0.5 { 0.4 * hiss * (-(t % 0.5) * 40.0).exp() } else { 0.0 };
            let apart = width * (t * 2764.0).sin();
            section.sample(RATE, kick + clap + apart, kick + clap - apart);
        }
    }

    #[test]
    fn wide_follows_what_differs_between_left_and_right() {
        let mut section = Section::default();
        play(&mut section, 5.0, 0.05, false);
        let verse = section.wide().unwrap();
        play(&mut section, 8.0, 0.1, false);
        let chorus = section.wide().unwrap();
        assert!((chorus - verse - 2f64.ln()).abs() < 0.05, "{verse} → {chorus}");
        // 左右が同じ音では、答えない
        let mut mono = Section::default();
        play(&mut mono, 5.0, 0.0, false);
        assert_eq!(mono.wide(), None);
    }

    #[test]
    fn low_and_bright_follow_the_sound() {
        let tone = |low: f64, high: f64| {
            let mut section = Section::default();
            for i in 0..(5.0 * RATE) as usize {
                let t = i as f64 / RATE * std::f64::consts::TAU;
                let x = low * (t * 70.0).sin() + 0.1 * (t * 500.0).sin() + high * (t * 5000.0).sin();
                section.sample(RATE, x, x);
            }
            (section.low().unwrap(), section.bright().unwrap())
        };
        let (plain, bass, treble) = (tone(0.02, 0.02), tone(0.2, 0.02), tone(0.02, 0.1));
        assert!(bass.0 > plain.0 + 1.0, "{plain:?} {bass:?}");
        assert!(treble.1 > plain.1 + 0.5, "{plain:?} {treble:?}");
        assert_eq!(Section::default().low(), None);
    }

    #[test]
    fn claps_find_the_beat_that_is_clapped() {
        let mut section = Section::default();
        play(&mut section, 10.0, 0.05, true);
        // 10 秒ちょうどは拍の上で、手拍子は 1 拍前
        let beat = |phase| Beat { bpm: 120.0, phase, confidence: 0.6 };
        let since = section.claps(&beat(0.0)).unwrap();
        assert!((since - 1.0).abs() < 0.01, "{since}");
        assert_eq!(section.claps(&Beat { confidence: 0.1, ..beat(0.0) }), None);
        // 手拍子のない曲
        let mut plain = Section::default();
        play(&mut plain, 10.0, 0.05, false);
        assert_eq!(plain.claps(&beat(0.0)), None);
    }
}
