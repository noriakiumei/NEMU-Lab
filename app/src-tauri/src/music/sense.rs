//! 出ている音が、音楽か（話し声・効果音ではないか）を、波形から聞き分ける（決定 066）。
//!
//! 音楽では、同じ高さの音がしばらく続く。話し声は、高さが動き続け、言葉の切れめで途切れる。そこで、直近 4 秒について、次を見る。
//! - 続く高さ：周りより強い高さが、同じところにどれだけ続いているか。話し声の後ろの音楽も見つけやすい
//!   （Seyerlehner ほか, 2007, Automatic Music Detection in Television Productions の考え方）
//! - 大きさのゆれ：話し声は、言葉の切れめごとに途切れる
//! - 高い音の割合：息の音・雑音は高い音が多い
//! - 拍のはっきりさ（`beat.rs`）と、低い音の割合：ドラムだけの所や、ラップの後ろのビート
//!
//! 音の大きさによらない。波形は直近の 0.1 秒ほどだけを持ち、計算したら捨てる。

use std::collections::VecDeque;

use super::beat::Beat;
use super::onset::fft;

/// 1 回に見る長さ（サンプル数）。48 kHz で約 0.085 秒・12 Hz きざみ
const SIZE: usize = 4096;
/// 1 秒に見る回数と、ならして見る長さ（コマの数。4 秒）
const FPS: f64 = 25.0;
const SPAN: usize = 100;
/// 高さが続いているかを見る範囲（Hz）
const RANGE: (f64, f64) = (90.0, 5000.0);
/// 周りとは、前後これだけの箱（Hz）。それより何倍（対数）強ければ、はっきりした高さとみなすか
const AROUND: f64 = 120.0;
const STANDS_OUT: f64 = 0.9;
/// 直近のいちばん強い高さより、これだけ（対数）小さい高さは数えない（録音に入った電気の雑音は、小さいままずっと続く）
const FAINT: f64 = 4.0;
/// いちばん強い高さを、1 コマでどれだけ忘れるか（対数）
const FADE: f64 = 0.02;
/// これより小さいコマ（音の大きさ）は、無音とみなす
const SILENT: f64 = 1e-4;

/// 手がかり
#[derive(Debug, Clone, Copy)]
struct Cues {
    /// 続いている高さ：長く続いた 5 つの、続いた割合の平均
    held: f64,
    /// 続いている高さの数（10 で 1）
    wide: f64,
    /// 鳴っている高さのうち、4 秒ずっと変わらないものの割合
    stuck: f64,
    /// 大きさのゆれ（対数の標準偏差）
    sway: f64,
    /// 高い音・低い音の割合
    bright: f64,
    low: f64,
}

struct Frame {
    /// 高さごとに、周りより強いか
    out: Vec<bool>,
    level: f64,
    low: f64,
    bright: f64,
}

struct Sense {
    rate: f64,
    ring: Vec<f64>,
    at: usize,
    wait: f64,
    window: Vec<f64>,
    frames: VecDeque<Frame>,
    /// 高さごとの、`frames` の中で強かった数
    count: Vec<u16>,
    /// 直近のいちばん強い高さ（対数）
    top: f64,
}

impl Sense {
    fn new(rate: f64) -> Self {
        let window = (0..SIZE).map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / SIZE as f64).cos()).collect();
        let bin = rate / SIZE as f64;
        let bins = ((RANGE.1 / bin) as usize).min(SIZE / 2 - 1) - (RANGE.0 / bin) as usize;
        Self { rate, ring: vec![0.0; SIZE], at: 0, wait: SIZE as f64, window, frames: VecDeque::new(), count: vec![0; bins], top: f64::MIN }
    }

    /// 1 サンプル（左右を混ぜたもの）を入れる。1 コマ見たら true
    fn sample(&mut self, sample: f64) -> bool {
        self.ring[self.at] = if sample.is_finite() { sample } else { 0.0 };
        self.at = (self.at + 1) % SIZE;
        self.wait -= 1.0;
        if self.wait > 0.0 {
            return false;
        }
        self.wait += self.rate / FPS;
        self.frame();
        true
    }

    fn frame(&mut self) {
        let mut re: Vec<f64> = (0..SIZE).map(|i| self.ring[(self.at + i) % SIZE] * self.window[i]).collect();
        let level = (re.iter().map(|v| v * v).sum::<f64>() / SIZE as f64).sqrt();
        let mut im = vec![0.0; SIZE];
        fft(&mut re, &mut im);
        let bin = self.rate / SIZE as f64;
        let index = |hz: f64| ((hz / bin) as usize).clamp(1, SIZE / 2 - 1);
        let power: Vec<f64> = (0..=index(8000.0)).map(|k| re[k] * re[k] + im[k] * im[k]).collect();
        let around = index(AROUND);
        let from = (RANGE.0 / bin) as usize;
        let log: Vec<f64> = power.iter().map(|p| 0.5 * (p + 1e-9).ln()).collect();
        self.top = log[from..].iter().copied().fold(self.top - FADE, f64::max);
        // 前後の平均を、足し算の積み重ねから出す
        let mut sums = vec![0.0];
        for v in &log {
            sums.push(sums[sums.len() - 1] + v);
        }
        let out: Vec<bool> = (0..self.count.len())
            .map(|i| {
                let k = from + i;
                let (a, b) = (k.saturating_sub(around).max(1), (k + around + 1).min(log.len()));
                level > SILENT && log[k] > self.top - FAINT && log[k] > (sums[b] - sums[a]) / (b - a) as f64 + STANDS_OUT
            })
            .collect();
        let total = power[index(30.0)..].iter().sum::<f64>().max(1e-12);
        let part = |a: f64, b: f64| power[index(a)..index(b)].iter().sum::<f64>() / total;
        let frame = Frame { out, level, low: part(30.0, 100.0), bright: part(3000.0, 8000.0) };
        for (c, o) in self.count.iter_mut().zip(&frame.out) {
            *c += u16::from(*o);
        }
        self.frames.push_back(frame);
        if self.frames.len() > SPAN {
            if let Some(old) = self.frames.pop_front() {
                for (c, o) in self.count.iter_mut().zip(&old.out) {
                    *c -= u16::from(*o);
                }
            }
        }
    }

    /// 手がかり。まだ 4 秒聞いていない・ほとんど無音なら None
    fn cues(&self) -> Option<Cues> {
        let n = self.frames.len();
        if n < SPAN {
            return None;
        }
        let mean = self.frames.iter().map(|f| f.level).sum::<f64>() / n as f64;
        if mean < SILENT {
            return None;
        }
        let loud: Vec<&Frame> = self.frames.iter().filter(|f| f.level > SILENT).collect();
        // 続いている高さ：割合の山のうち、高いもの 5 つの平均と、半分より長く続く高さの割合
        let share: Vec<f64> = self.count.iter().map(|c| f64::from(*c) / n as f64).collect();
        let mut peaks: Vec<f64> = (1..share.len() - 1)
            .filter(|&k| share[k] >= share[k - 1] && share[k] > share[k + 1])
            .map(|k| {
                // 山の高さは、両側の谷から測る
                let down = |step: isize| {
                    let (mut i, mut low) = (k as isize, share[k]);
                    while let Some(v) = share.get((i + step) as usize).filter(|v| **v <= low) {
                        low = *v;
                        i += step;
                    }
                    low
                };
                share[k] - down(-1).max(down(1)).min(share[k])
            })
            .collect();
        peaks.sort_by(|a, b| b.total_cmp(a));
        let held = peaks.iter().take(5).sum::<f64>() / 5.0;
        let wide = peaks.iter().filter(|p| **p > 0.3).count() as f64 / 10.0;
        let many = |least: f64| share.iter().filter(|s| **s > least).count() as f64;
        let stuck = many(0.95) / many(0.2).max(1.0);
        let logs: Vec<f64> = loud.iter().map(|f| f.level.ln()).collect();
        let middle = logs.iter().sum::<f64>() / logs.len() as f64;
        let sway = (logs.iter().map(|l| (l - middle).powi(2)).sum::<f64>() / logs.len() as f64).sqrt();
        let low = loud.iter().map(|f| f.low).sum::<f64>() / loud.len() as f64;
        let bright = loud.iter().map(|f| f.bright).sum::<f64>() / loud.len() as f64;
        Some(Cues { held, wide, stuck, sway, bright, low })
    }
}

/// 音楽らしさ（プラスで音楽、マイナスで話し声・効果音）を出す重み。続く高さ・その数・ゆれ・高い音・拍の順。
/// 本物の音楽 64 個と話し声 64 個（30 秒ずつ）で決めた（決定 066）
const CENTER: [f64; 5] = [0.334, 0.456, 0.635, 0.067, 0.219];
const SPREAD: [f64; 5] = [0.211, 0.592, 0.325, 0.051, 0.179];
const WEIGHTS: [f64; 5] = [1.502, 1.226, -1.949, -1.087, 1.855];
const BASE: f64 = -0.473;
/// そろえた手がかりは、この範囲におさめる
const FAR: f64 = 2.5;
/// 低い音がこれより多く、拍がこれよりはっきりしていれば、そのぶん音楽らしいとみなす
const DEEP: f64 = 0.2;
const DRIVEN: f64 = 0.35;
const DRIVE: f64 = 12.0;
/// 大きさがこれよりゆれず、鳴っている高さのこれより多くが 4 秒変わらない音・ほとんどが低い音は、エンジンや機械の音とみなす
const FLAT: f64 = 0.05;
const STUCK: f64 = 0.7;
const HUM: f64 = 0.6;
/// 1 秒で動く、確かさの上限
const MOST: f64 = 3.0;

fn weigh(cues: &Cues, beat: f64) -> f64 {
    if cues.sway < FLAT && (cues.stuck > STUCK || cues.low > HUM) {
        return -MOST;
    }
    let values = [cues.held, cues.wide, cues.sway, cues.bright, beat];
    let drive = if cues.low > DEEP { DRIVE * (beat - DRIVEN).max(0.0) } else { 0.0 };
    let sum: f64 = (0..values.len()).map(|i| WEIGHTS[i] * ((values[i] - CENTER[i]) / SPREAD[i]).clamp(-FAR, FAR)).sum();
    (BASE + sum + drive).clamp(-MOST, MOST)
}

/// 確かさ（音楽らしさ × 秒の積み重ね）がこれを超えたら乗り、これを下回ったらやめる
const START: f64 = 5.0;
const STOP: f64 = -4.0;
/// 確かさの上限と下限。長く音楽だったあとは、歌だけの所やラップで、すぐにはやめない（話し声だけになっても 10 秒ほど続ける）
const SURE: f64 = 18.0;
const DOUBT: f64 = -8.0;

/// いま流れているものに、乗ってよいか
#[derive(Default)]
pub struct Gate {
    sense: Option<Sense>,
    /// 前に決めてから届いた音の長さ（秒）
    fresh: f64,
    /// 波形を読めないとき、前に決めた時刻
    blind: Option<f64>,
    sum: f64,
    music: bool,
    /// 聞いている曲の番号と、音楽だと分かったものの名前（アプリ・曲名）
    song: u32,
    known: String,
}

impl Gate {
    /// 波形の 1 サンプル（左右を混ぜたもの）を入れる
    pub fn sample(&mut self, rate: f64, sample: f64) {
        self.blind = None;
        if self.sense.as_ref().is_none_or(|s| s.rate != rate) {
            self.sense = Some(Sense::new(rate));
        }
        if self.sense.as_mut().is_some_and(|s| s.sample(sample)) {
            self.fresh += 1.0 / FPS;
        }
    }

    /// 波形を読めなくなった
    pub fn lost(&mut self) {
        self.sense = None;
        self.fresh = 0.0;
    }

    /// 番号 `song`・名前 `track` のものが、音楽か。聞いていないとき（playing が false）は、次のために聞き直す
    pub fn music(&mut self, playing: bool, song: u32, track: &str, beat: Option<Beat>, t: f64) -> bool {
        if !playing {
            self.music = false;
            self.sum = 0.0;
            self.lost();
            self.blind = None;
            return false;
        }
        if song != self.song {
            self.song = song;
            // 続けて次の曲へ移ったときと、前に音楽だと分かったものをまた流したときは、すぐ乗る。違えば、数秒でやめる
            self.music |= !track.is_empty() && track == self.known;
            self.sum = if self.music { START } else { self.sum.max(0.0) };
        }
        let beat = beat.map_or(0.0, |b| b.confidence);
        if let Some(sense) = &self.sense {
            if let Some(cues) = sense.cues().filter(|_| self.fresh > 0.0) {
                self.sum += weigh(&cues, beat) * self.fresh;
            }
            self.fresh = 0.0;
        } else {
            // 波形を読めない（ほかのアプリが音を占有しているなど）ときは、拍がはっきりしているかだけで決める
            let passed = t - self.blind.replace(t).unwrap_or(t);
            self.sum += (MOST * (beat - DRIVEN) / 0.15).clamp(-MOST, MOST) * passed.clamp(0.0, 1.0);
        }
        self.sum = self.sum.clamp(DOUBT, SURE);
        if self.sum >= START {
            self.music = true;
            self.known.clear();
            self.known.push_str(track);
        } else if self.sum <= STOP {
            self.music = false;
            if self.known == track {
                self.known.clear();
            }
        }
        self.music
    }
}

#[cfg(test)]
mod tests {
    use super::super::beat::BeatTracker;
    use super::super::mood::made::{self, SAMPLE_RATE};
    use super::super::onset::Onsets;
    use super::*;

    /// 音を作って聞かせる係
    #[derive(Default)]
    struct Room {
        gate: Gate,
        beat: BeatTracker,
        onsets: Option<Onsets>,
        n: usize,
        /// 0.1 秒ごとの答え
        said: Vec<bool>,
    }

    impl Room {
        fn hear(&mut self, song: u32, track: &str, sample: f64) {
            let t = self.n as f64 / SAMPLE_RATE;
            self.gate.sample(SAMPLE_RATE, sample);
            if let Some(a) = self.onsets.get_or_insert_with(|| Onsets::new(SAMPLE_RATE)).push(sample) {
                self.beat.attack(t, a);
            }
            self.n += 1;
            if self.n.is_multiple_of(SAMPLE_RATE as usize / 10) {
                let beat = self.beat.estimate(t);
                let said = self.gate.music(true, song, track, beat, t);
                self.said.push(said);
            }
        }

        fn talk(&mut self, song: u32, track: &str, seconds: f64) {
            let mut voice = Voice::default();
            (0..(seconds * SAMPLE_RATE) as usize).for_each(|_| self.hear(song, track, voice.next()));
        }

        fn play(&mut self, song: u32, track: &str, recipe: made::Recipe, volume: f64, seconds: f64) {
            made::play(recipe, 0, volume, seconds, |s| self.hear(song, track, s));
        }
    }

    /// 話し声のまね：高さが動き続ける声が、ばらばらの長さの言葉で途切れる
    #[derive(Default)]
    struct Voice {
        seed: u32,
        left: f64,
        long: f64,
        on: bool,
        from: f64,
        to: f64,
        turn: f64,
    }

    impl Voice {
        fn dice(&mut self) -> f64 {
            self.seed = self.seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            f64::from(self.seed >> 8) / f64::from(1u32 << 24)
        }

        fn next(&mut self) -> f64 {
            if self.left <= 0.0 {
                self.on = !self.on;
                self.long = if self.on { 0.12 + 0.3 * self.dice() } else { 0.04 + 0.25 * self.dice() };
                self.left = self.long;
                (self.from, self.to) = (110.0 + 110.0 * self.dice(), 90.0 + 90.0 * self.dice());
            }
            self.left -= 1.0 / SAMPLE_RATE;
            if !self.on {
                return 0.0;
            }
            let k = 1.0 - self.left / self.long;
            self.turn += (self.from + (self.to - self.from) * k) / SAMPLE_RATE;
            let voice: f64 = (1..12).map(|h| (std::f64::consts::TAU * f64::from(h) * self.turn).sin() / f64::from(h)).sum();
            0.3 * voice * (std::f64::consts::PI * k).sin()
        }
    }

    fn songs() -> Vec<(&'static str, made::Recipe)> {
        made::songs().into_iter().step_by(2).collect()
    }

    #[test]
    fn songs_count_as_music_even_when_quiet() {
        std::thread::scope(|s| {
            for (name, recipe) in songs() {
                s.spawn(move || {
                    for volume in [0.8, 0.02] {
                        let mut room = Room::default();
                        room.play(1, "曲", recipe, volume, 12.0);
                        assert!(!room.said[20], "{name}：聞いてから決める");
                        assert_eq!(room.said.last(), Some(&true), "{name}（音量 {volume}）");
                    }
                });
            }
        });
    }

    #[test]
    fn talking_and_machine_noise_are_not_music() {
        let mut room = Room::default();
        room.talk(1, "動画", 30.0);
        assert!(!room.said.contains(&true), "話し声");
        let mut room = Room::default();
        for i in 0..(12.0 * SAMPLE_RATE) as usize {
            let t = i as f64 / SAMPLE_RATE;
            room.hear(1, "動画", (1..5).map(|h| 0.2 * (std::f64::consts::TAU * 60.0 * f64::from(h) * t).sin()).sum());
        }
        assert!(!room.said.contains(&true), "機械の音");
    }

    #[test]
    fn a_short_talk_does_not_stop_a_song_but_an_ad_does() {
        let recipe = songs()[0].1;
        let mut room = Room::default();
        room.play(1, "曲", recipe, 0.5, 16.0);
        room.talk(1, "曲", 6.0);
        assert_eq!(room.said.last(), Some(&true), "歌だけ・語りの所では、続ける");
        room.talk(1, "曲", 20.0);
        assert_eq!(room.said.last(), Some(&false), "話し声が続いたら、やめる");
    }

    #[test]
    fn the_next_song_starts_at_once_and_an_ad_after_a_song_stops_soon() {
        let recipe = songs()[0].1;
        let mut room = Room::default();
        room.play(1, "曲", recipe, 0.5, 14.0);
        room.play(2, "次の曲", recipe, 0.5, 1.0);
        assert_eq!(room.said.last(), Some(&true), "続けて次の曲");
        room.talk(3, "広告", 10.0);
        assert_eq!(room.said.last(), Some(&false), "広告");
        // 止めて、前に音楽だと分かったものをまた流す
        let mut room = Room::default();
        room.play(1, "曲", recipe, 0.5, 14.0);
        assert!(!room.gate.music(false, 1, "", None, 14.0));
        assert!(room.gate.music(true, 2, "曲", None, 15.0));
        assert!(!room.gate.music(false, 2, "", None, 16.0));
        assert!(!room.gate.music(true, 3, "ほかの動画", None, 17.0));
    }

    #[test]
    fn without_the_wave_only_a_clear_beat_counts() {
        let beat = |confidence| Some(Beat { bpm: 120.0, phase: 0.0, confidence });
        let run = |confidence| {
            let mut gate = Gate::default();
            (0..100).map(|i| gate.music(true, 1, "a", beat(confidence), f64::from(i) * 0.1)).last()
        };
        assert_eq!(run(0.6), Some(true));
        assert_eq!(run(0.15), Some(false));
    }
}
