//! 出ている音そのものから、曲の雰囲気を読むための特徴を出す。
//!
//! 音の大きさによらないものだけを使う（聞く音量やアプリの音量で答えが変わらないように）。
//! - 音色：低い音・高い音の割合、音の明るさ（重心）、ざらつき（雑音らしさ）
//! - 和音：長調らしいか・短調らしいか、響きがはっきりしているか
//! - リズム：1 秒に何回鳴り始めるか、鳴り始めの強さ、低い音の鳴り始めの割合
//! - 強弱：大きさのゆれ（詰めた曲ほど小さい）
//!
//! 波形は、直近の 0.2 秒ほどだけを持ち、計算したら捨てる。

use super::about::{Feel, Sound};
use super::beat::RATE;
use super::onset::{fft, Attack};

/// 1 回に見る長さ（サンプル数）。48 kHz で約 0.17 秒・6 Hz きざみ。低い和音の、隣の音と分けられる長さ
const SIZE: usize = 8192;
/// 1 秒に見る回数
const FPS: f64 = 5.0;
/// 和音を見る高さ（Hz）
const CHORD: (f64, f64) = (110.0, 1800.0);
/// 帯の境目（Hz）
const LOW: f64 = 160.0;
const HIGH: f64 = 4000.0;
const TOP: f64 = 14_000.0;
/// これより小さいコマ（音の大きさ）は、無音とみなして数えない
const SILENT: f64 = 1e-4;
/// 鳴り始めとみなす強さ（ならした強さの何倍か）と、いちばん短い間隔（1/100 秒の数）
const HIT: f64 = 2.0;
const HIT_LEAST: f64 = 0.8;
const HIT_GAP: usize = 7;

/// 長調・短調で、主音から見たそれぞれの音の出やすさ（Temperley, 2001, The Cognition of Basic Musical Structures）
const MAJOR: [f64; 12] = [5.0, 2.0, 3.5, 2.0, 4.5, 4.0, 2.0, 4.5, 2.0, 3.5, 1.5, 4.0];
const MINOR: [f64; 12] = [5.0, 2.0, 3.5, 4.5, 2.0, 4.0, 2.0, 4.5, 3.5, 2.0, 1.5, 4.0];

/// 特徴の数と名前（下の `Traits` の並び）
pub const TRAITS: usize = 10;
pub type Traits = [f64; TRAITS];

/// 少しずつ忘れる平均
#[derive(Clone, Copy, Default)]
struct Mean {
    sum: f64,
    weight: f64,
}

impl Mean {
    fn add(&mut self, value: f64, keep: f64) {
        self.sum = self.sum * keep + value;
        self.weight = self.weight * keep + 1.0;
    }

    fn get(&self) -> f64 {
        if self.weight > 0.0 { self.sum / self.weight } else { 0.0 }
    }
}

/// 音の特徴を、`span` 秒ほどの長さでならして持つ
pub struct Ear {
    rate: f64,
    ring: Vec<f64>,
    at: usize,
    wait: f64,
    window: Vec<f64>,
    /// コマごとの平均を、1 コマ・1/100 秒でどれだけ残すか
    keep: f64,
    keep_hit: f64,
    low: Mean,
    high: Mean,
    bright: Mean,
    rough: Mean,
    loud: Mean,
    loud_square: Mean,
    chroma: [f64; 12],
    clear: Mean,
    /// 鳴り始め
    usual: f64,
    last: [f64; 2],
    since: usize,
    hits: Mean,
    strength: Mean,
    kick: Mean,
    /// 数えたコマの数
    frames: usize,
}

impl Ear {
    pub fn new(sample_rate: f64, span: f64) -> Self {
        let window = (0..SIZE).map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / SIZE as f64).cos()).collect();
        Self {
            rate: sample_rate,
            ring: vec![0.0; SIZE],
            at: 0,
            wait: SIZE as f64,
            window,
            keep: (-1.0 / (span * FPS)).exp(),
            keep_hit: (-1.0 / (span * RATE)).exp(),
            low: Mean::default(),
            high: Mean::default(),
            bright: Mean::default(),
            rough: Mean::default(),
            loud: Mean::default(),
            loud_square: Mean::default(),
            chroma: [0.0; 12],
            clear: Mean::default(),
            usual: 0.0,
            last: [0.0; 2],
            since: 0,
            hits: Mean::default(),
            strength: Mean::default(),
            kick: Mean::default(),
            frames: 0,
        }
    }

    /// 聞いた長さ（秒）。無音は数えない
    pub fn seconds(&self) -> f64 {
        self.frames as f64 / FPS
    }

    /// 1 サンプル（左右を混ぜたもの）を入れる
    pub fn sample(&mut self, sample: f64) {
        self.ring[self.at] = if sample.is_finite() { sample } else { 0.0 };
        self.at = (self.at + 1) % SIZE;
        self.wait -= 1.0;
        if self.wait <= 0.0 {
            self.wait += self.rate / FPS;
            self.frame();
        }
    }

    /// 1/100 秒ごとの、鳴り始めの強さ（`onset.rs`）を入れる
    pub fn attack(&mut self, attack: Attack) {
        self.usual += (attack.all - self.usual) / RATE;
        self.since += 1;
        // 前後より強いところを、1 回の鳴り始めと数える
        let peak = self.last[1] > self.last[0] && self.last[1] >= attack.all && self.last[1] > (self.usual * HIT).max(HIT_LEAST) && self.since >= HIT_GAP;
        if peak {
            self.since = 0;
        }
        self.hits.add(if peak { RATE } else { 0.0 }, self.keep_hit);
        self.strength.add(attack.all, self.keep_hit);
        self.kick.add(attack.low, self.keep_hit);
        self.last = [self.last[1], attack.all];
    }

    fn frame(&mut self) {
        let mut re: Vec<f64> = (0..SIZE).map(|i| self.ring[(self.at + i) % SIZE] * self.window[i]).collect();
        let level = (re.iter().map(|v| v * v).sum::<f64>() / SIZE as f64).sqrt();
        if level < SILENT {
            return;
        }
        let mut im = vec![0.0; SIZE];
        fft(&mut re, &mut im);
        let bin = self.rate / SIZE as f64;
        let index = |hz: f64| ((hz / bin) as usize).clamp(1, SIZE / 2);
        let power: Vec<f64> = (0..=index(TOP)).map(|k| re[k] * re[k] + im[k] * im[k]).collect();
        let total: f64 = power[index(30.0)..].iter().sum::<f64>().max(1e-12);
        let part = |from: f64, to: f64| power[index(from)..index(to)].iter().sum::<f64>() / total;
        self.low.add(part(30.0, LOW), self.keep);
        self.high.add((part(HIGH, TOP) + 1e-4).ln(), self.keep);
        // 明るさ：大きさ（パワーの平方根）で重みを付けた、高さ（対数）の平均
        let (mut sum, mut weight) = (0.0, 0.0);
        for (k, p) in power.iter().enumerate().skip(index(60.0)) {
            // 対数の高さで均等に見る（高い音のほうが、箱の数が多いので）
            let w = p.sqrt() / k as f64;
            sum += w * (k as f64 * bin).log2();
            weight += w;
        }
        self.bright.add(sum / weight.max(1e-12), self.keep);
        // ざらつき：真ん中の高さで、強さの相乗平均と相加平均の比（音の高さがはっきりしていれば小さい）
        let middle = &power[index(300.0)..index(5000.0)];
        let n = middle.len() as f64;
        let mean = middle.iter().sum::<f64>() / n + 1e-12;
        self.rough.add(middle.iter().map(|p| (p / mean + 1e-9).ln()).sum::<f64>() / n, self.keep);
        let loud = level.ln();
        self.loud.add(loud, self.keep);
        self.loud_square.add(loud * loud, self.keep);
        self.chord(&power, bin);
        self.frames += 1;
    }

    /// 12 の音の強さを足す。周りより強い高さだけを見る
    fn chord(&mut self, power: &[f64], bin: f64) {
        let mut now = [0.0; 12];
        for k in (CHORD.0 / bin) as usize..(CHORD.1 / bin) as usize {
            let (a, b, c) = (power[k - 1].sqrt(), power[k].sqrt(), power[k + 1].sqrt());
            if b <= a || b < c {
                continue;
            }
            // 山の頂点の高さ（隣との比から、箱より細かく出す）
            let off = 0.5 * (a - c) / (a - 2.0 * b + c).min(-1e-12);
            let note = 12.0 * ((k as f64 + off) * bin / 440.0).log2();
            now[(note.round() as i64).rem_euclid(12) as usize] += b;
        }
        let sum: f64 = now.iter().sum();
        if sum <= 0.0 {
            return;
        }
        for (kept, v) in self.chroma.iter_mut().zip(now) {
            *kept = *kept * self.keep + v / sum;
        }
        // 強い 3 つの音に、どれだけ集まっているか
        now.sort_by(|a, b| b.total_cmp(a));
        self.clear.add(now[..3].iter().sum::<f64>() / sum, self.keep);
    }

    /// 長調らしさ（プラス）・短調らしさ（マイナス）。いちばん合う長調と短調の、合い方の差
    fn major(&self) -> f64 {
        let best = |shape: &[f64; 12]| (0..12).map(|root| correlation(&self.chroma, shape, root)).fold(-1.0, f64::max);
        best(&MAJOR) - best(&MINOR)
    }

    /// 特徴：低い音・高い音・明るさ・ざらつき・強弱・長調らしさ・響きのはっきりさ・1 秒の鳴り始め・鳴り始めの強さ・キックの割合
    pub fn traits(&self) -> Traits {
        let loud = self.loud.get();
        [
            self.low.get(),
            self.high.get(),
            self.bright.get(),
            self.rough.get(),
            (self.loud_square.get() - loud * loud).max(0.0).sqrt(),
            self.major(),
            self.clear.get(),
            self.hits.get(),
            self.strength.get(),
            (self.kick.get() / loud.exp().max(1e-9)).max(1e-6).ln(),
        ]
    }
}

/// 雰囲気を見分ける重み。特徴を CENTER・SPREAD でそろえてから、雰囲気ごとに足し合わせ、いちばん大きいものを選ぶ
const FEELS: [Feel; 5] = [Feel::Bouncy, Feel::Gentle, Feel::Sad, Feel::Intense, Feel::Cool];
const CENTER: Traits = [0.441, -6.975, 7.565, -5.257, 0.541, 0.079, 0.659, 4.630, 0.392, -2.521];
const SPREAD: Traits = [0.297, 1.741, 0.556, 2.333, 0.206, 0.193, 0.106, 1.644, 0.149, 0.509];
/// 並びは FEELS と同じ。最後の 1 つは、特徴によらない足し分
const WEIGHTS: [[f64; TRAITS + 1]; 5] = [
    [-0.166, 0.258, 0.132, 0.066, 0.029, 0.379, -0.019, 0.105, 0.387, 0.184, -0.009],
    [-0.032, -0.166, -0.152, -0.327, 0.006, 0.392, 0.307, -0.109, -0.074, -0.128, -0.063],
    [-0.049, -0.077, 0.182, -0.065, -0.021, -0.102, 0.184, -0.128, -0.349, -0.255, -0.016],
    [0.099, 0.102, 0.053, 0.217, -0.107, -0.321, -0.369, 0.168, -0.117, 0.051, 0.011],
    [0.148, -0.118, -0.215, 0.109, 0.093, -0.348, -0.102, -0.035, 0.154, 0.149, 0.077],
];
/// そろえた特徴は、この範囲におさめる（めずらしい音で、1 つの特徴だけで決まらないように）
const FAR: f64 = 2.5;

/// 特徴から、雰囲気ごとの確からしさ（足して 1）を出す
pub fn weigh(traits: &Traits) -> [f64; 5] {
    let mut score = [0.0; 5];
    for (s, w) in score.iter_mut().zip(&WEIGHTS) {
        *s = w[TRAITS] + (0..TRAITS).map(|i| w[i] * ((traits[i] - CENTER[i]) / SPREAD[i]).clamp(-FAR, FAR)).sum::<f64>();
    }
    let top = score.iter().copied().fold(f64::MIN, f64::max);
    let all = score.map(|s| (s - top).exp());
    let sum: f64 = all.iter().sum();
    all.map(|v| v / sum)
}

/// 曲全体を見る長さ（秒）
const SPAN: f64 = 30.0;
/// 答えを出し始めるのに要る長さと、残してよいほど確かになる長さ（秒）
const ENOUGH: f64 = 8.0;
const SURE: f64 = 45.0;
/// 答えを出すのに要る確からしさ。別の答えに替えるには、差がこれより大きいまま、この秒数続くこと
const LIKELY: f64 = 0.3;
const AHEAD: f64 = 0.08;
const SWITCH_AFTER: f64 = 8.0;
/// 2 番めの雰囲気の確からしさが、1 番めのこの割合より大きければ、どちらとも言えるとみなす（本物の 50 曲で決めた。決定 063）
const NEAR: f64 = 0.6;

/// 流れている曲の雰囲気を、音から決める
#[derive(Default)]
pub struct Judge {
    ear: Option<Ear>,
    song: u32,
    feel: Option<Feel>,
    near: Option<Feel>,
    /// 別の答えが、いまの答えを上回りはじめた時刻
    since: Option<(Feel, f64)>,
    kept: bool,
}

impl Judge {
    pub fn sample(&mut self, rate: f64, sample: f64) {
        if self.ear.as_ref().is_none_or(|e| e.rate != rate) {
            self.ear = Some(Ear::new(rate, SPAN));
        }
        if let Some(ear) = &mut self.ear {
            ear.sample(sample);
        }
    }

    pub fn attacks(&mut self, found: &[Attack]) {
        if let Some(ear) = &mut self.ear {
            found.iter().for_each(|a| ear.attack(*a));
        }
    }

    /// 番号 `song` の曲の雰囲気。まだ分からなければ None。曲が替わったら、聞き直す
    pub fn feel(&mut self, song: u32, t: f64) -> Option<Feel> {
        if song != self.song {
            *self = Self { song, ..Self::default() };
        }
        let ear = self.ear.as_ref().filter(|e| e.seconds() >= ENOUGH)?;
        let chance = weigh(&ear.traits());
        let of = |feel: Feel| FEELS.iter().position(|f| *f == feel).map_or(0.0, |i| chance[i]);
        let best = FEELS.into_iter().max_by(|a, b| of(*a).total_cmp(&of(*b)))?;
        match self.feel {
            None => self.feel = (of(best) >= LIKELY).then_some(best),
            Some(now) if best == now || of(best) < of(now) + AHEAD => self.since = None,
            Some(_) => match self.since {
                Some((feel, at)) if feel == best => {
                    if t - at >= SWITCH_AFTER {
                        self.feel = Some(best);
                        self.since = None;
                    }
                }
                _ => self.since = Some((best, t)),
            },
        }
        self.near = self.feel.and_then(|now| {
            let second = FEELS.into_iter().filter(|f| *f != now).max_by(|a, b| of(*a).total_cmp(&of(*b)))?;
            (of(second) >= of(now) * NEAR).then_some(second)
        });
        self.feel
    }

    /// はっきり分けられないときの、もう 1 つの雰囲気
    pub fn near(&self) -> Option<Feel> {
        self.near
    }

    /// 長く聞いて確かになった答え。1 曲に 1 度だけ返す
    pub fn take_sure(&mut self) -> Option<Sound> {
        let ear = self.ear.as_ref().filter(|e| e.seconds() >= SURE && !self.kept)?;
        let feel = self.feel?;
        self.kept = true;
        Some(Sound { feel, near: self.near, traits: ear.traits().map(|v| (v * 1000.0).round() / 1000.0).to_vec() })
    }
}

fn correlation(chroma: &[f64; 12], shape: &[f64; 12], root: usize) -> f64 {
    let (mc, ms) = (chroma.iter().sum::<f64>() / 12.0, shape.iter().sum::<f64>() / 12.0);
    let (mut cs, mut cc, mut ss) = (0.0, 0.0, 0.0);
    for i in 0..12 {
        let (c, s) = (chroma[(i + root) % 12] - mc, shape[i] - ms);
        cs += c * s;
        cc += c * c;
        ss += s * s;
    }
    cs / (cc * ss).sqrt().max(1e-12)
}

#[cfg(test)]
pub(crate) mod made {
    //! 試験のための、作った曲。雰囲気ごとに、よくある作り（テンポ・和音・楽器・太鼓）をまねる
    use super::*;
    use crate::music::onset::Onsets;

    pub const SAMPLE_RATE: f64 = 48_000.0;

    #[derive(Clone, Copy)]
    pub struct Recipe {
        pub bpm: f64,
        /// 和音の進み方（根音の半音と、短三和音か）
        pub chords: [(i32, bool); 4],
        /// 伸ばす和音・はじく和音（8 分）・ひずんだギター・ベース・歌のような旋律の大きさ
        pub pad: f64,
        pub pluck: f64,
        pub drive: f64,
        pub bass: f64,
        pub lead: f64,
        /// キック・スネア・ハイハットの大きさと、ハイハットを 1 拍に何回打つか
        pub kick: f64,
        pub snare: f64,
        pub hat: f64,
        pub hats: f64,
    }

    /// 曲を `seconds` 秒作って、耳に聞かせる
    pub fn hear(r: Recipe, key: i32, volume: f64, seconds: f64) -> Ear {
        let mut ear = Ear::new(SAMPLE_RATE, 30.0);
        let mut onsets = Onsets::new(SAMPLE_RATE);
        play(r, key, volume, seconds, |s| {
            ear.sample(s);
            if let Some(a) = onsets.push(s) {
                ear.attack(a);
            }
        });
        ear
    }

    /// 曲を `seconds` 秒作って、1 サンプルずつ渡す
    pub fn play(r: Recipe, key: i32, volume: f64, seconds: f64, mut each: impl FnMut(f64)) {
        let beat = 60.0 / r.bpm;
        let hz = |note: i32| 440.0 * 2f64.powf(f64::from(note - 69) / 12.0);
        let tau = std::f64::consts::TAU;
        let saw = |f: f64, t: f64| 2.0 * (f * t).fract() - 1.0;
        let mut noise = 0x1234_5678_u32;
        let mut before = 0.0;
        for i in 0..(seconds * SAMPLE_RATE) as usize {
            let t = i as f64 / SAMPLE_RATE;
            let (root, minor) = r.chords[(t / (4.0 * beat)) as usize % 4];
            let root = 60 + key + root;
            let notes = [root, root + if minor { 3 } else { 4 }, root + 7];
            let since = |every: f64, from: f64| (t - from * beat).rem_euclid(every * beat);
            let mut s = 0.0;
            for n in notes {
                s += r.pad * 0.3 * ((tau * hz(n) * t).sin() + 0.3 * (tau * 2.0 * hz(n) * t).sin());
                s += r.pluck * 0.35 * (tau * hz(n + 12) * t).sin() * (-since(0.5, 0.0) / 0.12).exp();
            }
            s += r.drive * 0.8 * (4.0 * (saw(hz(root - 12), t) + saw(hz(root - 5), t))).tanh() * (0.6 + 0.4 * (-since(0.5, 0.0) / 0.1).exp());
            s += r.bass * 0.6 * (tau * hz(root - 24) * t).sin() * (-since(1.0, 0.0) / 0.35).exp();
            let step = (t / beat) as usize;
            s += r.lead * 0.5 * (tau * hz(notes[(step * 7 + step / 3) % 3] + 12) * t + 0.4 * (tau * 5.5 * t).sin()).sin();
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let hiss = f64::from(noise) / f64::from(u32::MAX) * 2.0 - 1.0;
            let k = since(1.0, 0.0);
            s += r.kick * (tau * (50.0 * k + 6.0 * (1.0 - (-k / 0.03).exp()))).sin() * (-k / 0.12).exp();
            s += r.snare * hiss * (-since(2.0, 1.0) / 0.09).exp();
            s += r.hat * 0.5 * (hiss - before) * (-since(1.0 / r.hats, 0.0) / 0.03).exp();
            before = hiss;
            // 最近の曲のように、大きいところを詰める
            each(volume * (1.2 * s).tanh());
        }
    }

    const NONE: Recipe = Recipe { bpm: 100.0, chords: BRIGHT, pad: 0.0, pluck: 0.0, drive: 0.0, bass: 0.0, lead: 0.0, kick: 0.0, snare: 0.0, hat: 0.0, hats: 2.0 };
    const BRIGHT: [(i32, bool); 4] = [(0, false), (7, false), (9, true), (5, false)];
    const DARK: [(i32, bool); 4] = [(0, true), (0, true), (-4, false), (-5, true)];

    /// 雰囲気の名前と、その作り方
    pub fn songs() -> Vec<(&'static str, Recipe)> {
        vec![
            ("bouncy", Recipe { bpm: 124.0, pluck: 0.9, bass: 0.6, lead: 0.4, kick: 0.7, snare: 0.4, hat: 0.3, ..NONE }),
            ("bouncy", Recipe { bpm: 110.0, pluck: 0.7, pad: 0.2, bass: 0.6, lead: 0.4, kick: 0.6, snare: 0.35, hat: 0.35, hats: 4.0, ..NONE }),
            ("gentle", Recipe { bpm: 76.0, pad: 0.5, pluck: 0.3, lead: 0.3, bass: 0.3, ..NONE }),
            ("gentle", Recipe { bpm: 90.0, pad: 0.5, pluck: 0.2, lead: 0.4, bass: 0.3, kick: 0.15, hat: 0.05, ..NONE }),
            ("sad", Recipe { bpm: 70.0, chords: DARK, pad: 0.6, lead: 0.4, bass: 0.2, ..NONE }),
            ("sad", Recipe { bpm: 82.0, chords: DARK, pad: 0.4, pluck: 0.25, lead: 0.4, bass: 0.3, kick: 0.15, ..NONE }),
            ("intense", Recipe { bpm: 172.0, chords: DARK, drive: 0.7, bass: 0.5, lead: 0.4, kick: 0.8, snare: 0.6, hat: 0.5, ..NONE }),
            ("intense", Recipe { bpm: 150.0, drive: 0.8, bass: 0.5, lead: 0.3, kick: 0.8, snare: 0.6, hat: 0.5, hats: 4.0, ..NONE }),
            ("cool", Recipe { bpm: 96.0, chords: DARK, pad: 0.2, pluck: 0.4, bass: 0.8, kick: 0.7, snare: 0.35, hat: 0.2, ..NONE }),
            ("cool", Recipe { bpm: 118.0, chords: DARK, pluck: 0.5, bass: 0.9, lead: 0.2, kick: 0.8, snare: 0.3, hat: 0.25, ..NONE }),
        ]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 作った曲を、雰囲気ごとに 1 つずつ
    fn one_each() -> Vec<(Feel, made::Recipe)> {
        let songs = made::songs();
        FEELS.into_iter().map(|feel| (feel, songs.iter().find(|(name, _)| *name == format!("{feel:?}").to_lowercase()).unwrap().1)).collect()
    }

    /// 重みは本物の曲で決めたので、作った曲では、落ち着いた側か元気な側かと、音量で変わらないことを見る
    #[test]
    fn made_songs_fall_on_the_right_side_at_any_volume() {
        std::thread::scope(|s| {
            for (feel, r) in one_each() {
                s.spawn(move || {
                    let [loud, quiet] = [0.8, 0.05].map(|volume| weigh(&made::hear(r, 0, volume, 10.0).traits()));
                    assert!(loud.iter().zip(&quiet).all(|(a, b)| (a - b).abs() < 0.15), "{feel:?}：{loud:.2?}・{quiet:.2?}");
                    let calm = loud[1] + loud[2];
                    match feel {
                        Feel::Gentle | Feel::Sad => assert!(calm > 0.5, "{feel:?}：{loud:.2?}"),
                        Feel::Intense => assert!(calm < 0.5, "{feel:?}：{loud:.2?}"),
                        // 作った音は、本物の曲より静かで丸いので、間の雰囲気は決めない
                        Feel::Bouncy | Feel::Cool => {}
                    }
                });
            }
        });
    }

    #[test]
    fn major_and_minor_are_told_apart() {
        let songs = one_each();
        let major = |i: usize| made::hear(songs[i].1, 3, 0.5, 9.0).major();
        assert!(major(1) > major(2) + 0.1, "ゆったり（長調）{:.2}・しっとり（短調）{:.2}", major(1), major(2));
    }

    #[test]
    fn silence_and_a_new_song_start_over() {
        let mut judge = Judge::default();
        for _ in 0..48_000 * 10 {
            judge.sample(48_000.0, 0.0);
        }
        assert_eq!(judge.feel(1, 10.0), None, "無音では決めない");
        assert_eq!(judge.take_sure(), None);
        judge.ear = Some(made::hear(one_each()[3].1, 0, 0.5, 10.0));
        judge.song = 1;
        assert_eq!(judge.feel(1, 20.0), Some(Feel::Intense));
        assert_eq!(judge.take_sure(), None, "短いうちは残さない");
        assert_eq!(judge.feel(2, 20.1), None, "曲が替わったら、聞き直す");
    }
}
