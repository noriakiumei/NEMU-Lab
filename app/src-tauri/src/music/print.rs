//! サビの音の特徴（決定 058）：踊りを覚えた動画のサビの音と、いま流れている曲を照らし合わせて、サビのどこかを秒で出す。
//!
//! - 音を 1 秒に 20 回、低い音から高い音まで 16 の帯の強さ（対数）にする。波形は、計算したら捨てる
//! - 踊りと一緒に置くのは、この帯の強さの並びだけ（1 秒に 320 個の小さい数）。音には戻せない
//! - 流れている曲の直近の数秒を、置いてある並びのどこかと比べる。音量・音質の違いは、帯ごと・コマごとの平均を引いて消す
//!
//! OS には触らないので、テストできる。

use super::onset::fft;

/// 中で使う音の細かさ（Hz）。動画の音は、画面側がこの細かさで読む（`dance/video.ts` の `readSound`）
pub const RATE: f64 = 16_000.0;
/// 1 秒あたりのコマ数
pub const FPS: f64 = 20.0;
/// 帯の数
pub const BANDS: usize = 16;
/// 置いておける並びの長さ（コマ。6 分と少し。1 曲まるごとの踊りでは、曲の終わりまで聞き分け続ける）
const MAX_FRAMES: usize = 362 * FPS as usize;
const HOP: usize = 800;
const SIZE: usize = 1024;
/// 帯のいちばん低い所と高い所（Hz）。低い音は 1 コマの音が短くて分けられず、高い音は細かさを落とすときに変わるので、使わない
const LOW: f64 = 150.0;
const HIGH: f64 = 5000.0;
/// コマの強さが、いちばん大きかったコマよりこれだけ（対数）小さければ、無音とみなす
const QUIET: f32 = 9.0;
/// 帯の強さの下限（全体の強さとの比）
const FLOOR: f64 = 1e-4;
/// 置いておく値の細かさ（対数の強さを、この幅で丸める）
const STEP: f32 = 0.1;

/// 比べる長さ（秒）。短いと、同じ節回しのくり返しを取り違える。長いと、踊り出しが遅れる
const WINDOW: f64 = 3.0;
/// 合ったとみなす近さ（−1〜1）と、2 番めに近い所との差
const NEAR: f32 = 0.6;
const CLEAR: f32 = 0.12;
/// 並びの中の 2 か所を、同じ音（くり返し）とみなす近さ
const REPEAT: f32 = 0.8;
/// 合ったあと、この近さを下回ったまま、この秒数がたてば、外れたとみなす（曲を飛ばした・止めた）
const LOST: f32 = 0.4;
const LOST_AFTER: f64 = 1.5;
/// 合ったあとに確かめる長さ（秒）。短くして、曲が替わったことに早く気づく
const CHECK: f64 = 1.0;
/// 置いてある並びの終わりから、この秒数は、合ったままにする（踊りの終わりを、画面側が決められるように）
const AFTER_END: f64 = 2.0;

/// 1 コマ：帯ごとの対数の強さから、そのコマの平均を引いたもの（音量によらない）
pub type Frame = [f32; BANDS];

/// 入ってくる音を、中の細かさ（`RATE`）にそろえる
pub struct Resample {
    /// 入ってくる音 1 個が、中の細かさでいくつぶんか
    step: f64,
    /// 細かさを落とす前にかける、高い音を落とす重み（中の細かさで入ってくる音には、かけない）
    taps: Vec<f64>,
    /// 直近の入ってきた音（輪）
    input: Vec<f64>,
    input_at: usize,
    /// 次に取り出す場所（入ってきた音の何個前か。0〜1）
    phase: f64,
    before: f64,
}

impl Resample {
    pub fn new(sample_rate: f64) -> Self {
        let step = RATE / sample_rate;
        // 細かさを落とすときに折り返す高い音を、先に落とす（6.5 kHz から上）
        let taps = if step < 0.999 {
            let n = ((3.3 * sample_rate / 3000.0).ceil() as usize) | 1;
            let cut = 6500.0 / sample_rate;
            let mid = (n / 2) as f64;
            let raw: Vec<f64> = (0..n)
                .map(|i| {
                    let x = i as f64 - mid;
                    let sinc = if x == 0.0 { 2.0 * cut } else { (std::f64::consts::TAU * cut * x).sin() / (std::f64::consts::PI * x) };
                    sinc * (0.54 - 0.46 * (std::f64::consts::TAU * i as f64 / (n - 1) as f64).cos())
                })
                .collect();
            let sum: f64 = raw.iter().sum();
            raw.into_iter().map(|v| v / sum).collect()
        } else {
            vec![1.0]
        };
        Self { step, input: vec![0.0; taps.len()], taps, input_at: 0, phase: 0.0, before: 0.0 }
    }

    /// 1 サンプル（左右を混ぜたもの）を入れる。中の細かさの音ができるたびに、渡す
    pub fn push(&mut self, sample: f64, mut out: impl FnMut(f64)) {
        let sample = if sample.is_finite() { sample } else { 0.0 };
        if self.taps.len() == 1 {
            return out(sample);
        }
        let n = self.taps.len();
        self.input[self.input_at] = sample;
        self.input_at = (self.input_at + 1) % n;
        let now: f64 = (0..n).map(|i| self.input[(self.input_at + i) % n] * self.taps[i]).sum();
        // 前の音といまの音のあいだから、中の細かさで取り出す
        self.phase += self.step;
        while self.phase >= 1.0 {
            self.phase -= 1.0;
            let back = self.phase / self.step;
            out(now + (self.before - now) * back);
        }
        self.before = now;
    }
}

/// 音を、帯の強さのコマにする
pub struct Printer {
    resample: Resample,
    /// 細かさを落とした音（輪）
    ring: Vec<f64>,
    at: usize,
    wait: usize,
    window: Vec<f64>,
    bands: Vec<(usize, usize)>,
    /// いちばん大きかったコマの強さ（無音を見分けるのに使う）
    loudest: f32,
}

impl Printer {
    pub fn new(sample_rate: f64) -> Self {
        let bin = RATE / SIZE as f64;
        let edge = |k: usize| LOW * (HIGH / LOW).powf(k as f64 / BANDS as f64);
        let bands = (0..BANDS)
            .map(|k| {
                let lo = (edge(k) / bin).round() as usize;
                (lo, ((edge(k + 1) / bin).round() as usize).max(lo + 1))
            })
            .collect();
        let window = (0..SIZE).map(|i| 0.5 - 0.5 * (std::f64::consts::TAU * i as f64 / SIZE as f64).cos()).collect();
        Self { resample: Resample::new(sample_rate), ring: vec![0.0; SIZE], at: 0, wait: HOP, window, bands, loudest: f32::MIN }
    }

    /// 1 サンプル（左右を混ぜたもの）を入れる。1/20 秒分たまるたびに、コマを返す。無音のコマは None を入れて返す
    pub fn push(&mut self, sample: f64, mut found: impl FnMut(Option<Frame>)) {
        // 中の細かさより粗い音（8 kHz など）でも、1 個から出るのは数個まで
        let mut got = [0.0; 8];
        let mut count = 0;
        self.resample.push(sample, |s| {
            if count < got.len() {
                got[count] = s;
                count += 1;
            }
        });
        for &s in &got[..count] {
            self.take(s, &mut found);
        }
    }

    fn take(&mut self, sample: f64, found: &mut impl FnMut(Option<Frame>)) {
        self.ring[self.at] = sample;
        self.at = (self.at + 1) % SIZE;
        self.wait -= 1;
        if self.wait > 0 {
            return;
        }
        self.wait = HOP;
        let mut re: Vec<f64> = (0..SIZE).map(|i| self.ring[(self.at + i) % SIZE] * self.window[i]).collect();
        let mut im = vec![0.0; SIZE];
        fft(&mut re, &mut im);
        let mut power = [0.0f64; BANDS];
        for (b, &(lo, hi)) in self.bands.iter().enumerate() {
            power[b] = (lo..hi).map(|k| re[k] * re[k] + im[k] * im[k]).sum::<f64>() / (hi - lo) as f64;
        }
        let all: f64 = power.iter().sum();
        let loud = (all + 1e-12).ln() as f32;
        self.loudest = self.loudest.max(loud);
        if loud < self.loudest - QUIET {
            return found(None);
        }
        // 何も鳴っていない帯は、全体の 1 万分の 1 の強さとみなす（小さい雑音の違いを、大きく見ない）
        let mut frame = [0.0f32; BANDS];
        for (v, p) in frame.iter_mut().zip(power) {
            *v = (p + all * FLOOR).ln() as f32;
        }
        let mean = frame.iter().sum::<f32>() / BANDS as f32;
        for v in &mut frame {
            *v -= mean;
        }
        found(Some(frame));
    }
}

/// 踊りと一緒に置く、サビの音の特徴（`dance/dance.ts` の `DanceSound` と同じ形）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Sound {
    pub version: u32,
    /// 並びのはじめから、踊りのはじめの拍までの秒数
    pub start: f64,
    /// コマごとの、帯の強さ（0.1 きざみの整数。コマの平均を引いてある）。無音のコマは空
    pub frames: Vec<Vec<i8>>,
}

impl Sound {
    /// 音（`RATE` の細かさ。−1〜1）から作る。start は、音のはじめから、踊りのはじめの拍までの秒数
    pub fn of(samples: &[f32], start: f64) -> Self {
        let mut printer = Printer::new(RATE);
        let mut frames = Vec::new();
        for &s in samples {
            printer.push(f64::from(s), |frame| frames.push(frame.map_or_else(Vec::new, |f| f.iter().map(|v| (v / STEP).round().clamp(-127.0, 127.0) as i8).collect())));
        }
        Self { version: 1, start, frames }
    }

    /// 読んだものが使えるか（形が合っていて、比べられる長さがある）
    pub fn valid(&self) -> bool {
        self.version == 1 && self.start.is_finite() && self.frames.len() >= (WINDOW * FPS) as usize && self.frames.len() <= MAX_FRAMES && self.frames.iter().all(|f| f.is_empty() || f.len() == BANDS)
    }

    fn frame(&self, i: usize) -> Option<Frame> {
        let f = self.frames.get(i).filter(|f| f.len() == BANDS)?;
        let mut out = [0.0; BANDS];
        for (o, v) in out.iter_mut().zip(f) {
            *o = f32::from(*v) * STEP;
        }
        Some(out)
    }
}

/// 2 つの音の特徴を同じ曲の同じ所とみなすのに、合ったあと、確かに近いままでいる長さ（秒）
const SAME: f64 = 3.0;

/// 2 つの音の特徴が、同じ曲の同じ所を含んでいれば、時刻のずれ（秒）を返す：
/// `fresh` の踊りのはじめの拍から数えた時刻に足すと、`kept` の踊りのはじめの拍から数えた時刻になる。
/// 別の曲・重なりが短い（6 秒ほどより短い）なら None
pub fn shift(fresh: &Sound, kept: &Sound) -> Option<f64> {
    let mut matcher = Matcher::new(kept);
    let mut found = None;
    for i in 0..fresh.frames.len() {
        match (matcher.push(fresh.frame(i)), found) {
            (Some(at), None) => found = Some(at - ((i + 1) as f64 / FPS - fresh.start)),
            (None, _) => found = None,
            _ => {}
        }
        if found.is_some() && matcher.held() >= SAME {
            return found;
        }
    }
    None
}

/// 流れている音のコマを、置いてある並びと比べる
pub struct Matcher {
    print: Vec<Option<Frame>>,
    start: f64,
    /// 探すときの前計算：無音のコマを 0 にした並びと、帯ごとの和・2 乗の和・無音のコマの数（どれも、はじめからの積み上げ）
    filled: Vec<Frame>,
    sums: Vec<[f64; BANDS]>,
    squares: Vec<f64>,
    holes: Vec<u32>,
    /// 直近の、流れている音のコマ
    live: std::collections::VecDeque<Option<Frame>>,
    /// 合った所：そのときのコマの番号（流れている音）と、並びのどこか（コマ。小数つき）
    lock: Option<(u64, f64)>,
    frames: u64,
    /// 合ったあと、近さが下回りはじめたコマの番号
    lost_since: Option<u64>,
    /// 合ったあと、比べて確かに近かったコマの数（無音で比べられなかったコマは数えない）
    good: u32,
    /// 前のコマで、いちばん近かった所（合ったとみなす前）
    guess: Option<usize>,
}

impl Matcher {
    pub fn new(sound: &Sound) -> Self {
        let print: Vec<Option<Frame>> = (0..sound.frames.len()).map(|i| sound.frame(i)).collect();
        let (mut sums, mut squares, mut holes) = (vec![[0.0f64; BANDS]], vec![0.0f64], vec![0u32]);
        for frame in &print {
            let (mut sum, mut square) = (sums[sums.len() - 1], squares[squares.len() - 1]);
            for (k, v) in frame.iter().flatten().enumerate() {
                sum[k] += f64::from(*v);
                square += f64::from(*v) * f64::from(*v);
            }
            sums.push(sum);
            squares.push(square);
            holes.push(holes[holes.len() - 1] + u32::from(frame.is_none()));
        }
        let filled = print.iter().map(|frame| frame.unwrap_or([0.0; BANDS])).collect();
        Self { print, start: sound.start, filled, sums, squares, holes, live: std::collections::VecDeque::new(), lock: None, frames: 0, lost_since: None, good: 0, guess: None }
    }

    /// 聞き直す（波形が途切れた）
    pub fn reset(&mut self) {
        self.live.clear();
        (self.lock, self.lost_since, self.guess) = (None, None, None);
    }

    /// 流れている音のコマを 1 つ入れる。合っていれば、踊りのはじめの拍から何秒たったところかを返す（始まる前は負）
    pub fn push(&mut self, frame: Option<Frame>) -> Option<f64> {
        self.listen(frame, true)
    }

    /// `push` と同じ。search が false なら、まだ合っていないあいだは、コマをためるだけで探さない（探すのは重い。`Guess` が、ときどき `promising` で確かめる）
    fn listen(&mut self, frame: Option<Frame>, search: bool) -> Option<f64> {
        let window = (WINDOW * FPS) as usize;
        self.live.push_back(frame);
        if self.live.len() > window {
            self.live.pop_front();
        }
        self.frames += 1;
        if let Some((at, place)) = self.lock {
            // 合ったあと：同じ所を進んでいるかを確かめ続ける
            let now = place + (self.frames - at) as f64;
            let end = self.print.len() as f64;
            if now > end + AFTER_END * FPS {
                self.lock = None;
            } else if now <= end {
                let near = self.near(now.round() as usize, (CHECK * FPS) as usize);
                if near.is_some_and(|n| n < LOST) {
                    let since = *self.lost_since.get_or_insert(self.frames);
                    if (self.frames - since) as f64 > LOST_AFTER * FPS {
                        self.lock = None;
                    }
                } else {
                    self.lost_since = None;
                    self.good += u32::from(near.is_some());
                }
            }
            if self.lock.is_some() {
                return Some(self.seconds(now));
            }
            self.lost_since = None;
            self.live.clear();
            return None;
        }
        if self.live.len() < window || !search {
            self.guess = None;
            return None;
        }
        // まだ合っていない：並びのすべての所と比べて、いちばん近い所を探す
        let scores = self.scores(window);
        let Some(best) = self.clear_best(&scores, window) else {
            self.guess = None;
            return None;
        };
        let top = scores[best];
        // 2 コマ続けて、同じ所（1 コマ進んだ所）がいちばん近かったら、合ったとみなす。
        // 並びのはじめでは、正しい所をまだ比べられず、1 コマずれた所が先に近くなる
        let before = self.guess.replace(best);
        if best == 0 || before != Some(best - 1) {
            return None;
        }
        // コマとコマのあいだの、いちばん近い所（両どなりの近さから）
        let side = |i: Option<usize>| i.and_then(|i| scores.get(i)).copied().unwrap_or(top - 1.0);
        let (l, r) = (side(best.checked_sub(1)), side(Some(best + 1)));
        let fine = if (l - 2.0 * top + r).abs() > 1e-6 { (0.5 * (l - r) / (l - 2.0 * top + r)).clamp(-0.5, 0.5) } else { 0.0 };
        let place = (window + best) as f64 + f64::from(fine);
        self.lock = Some((self.frames, place));
        self.lost_since = None;
        self.good = 0;
        self.guess = None;
        Some(self.seconds(place))
    }

    /// まだ合っていないとき、いまの音が、並びのどこかにはっきり近いか（合ったとみなす前の、1 回ぶんの確かめ）
    fn promising(&self) -> bool {
        let window = (WINDOW * FPS) as usize;
        if self.lock.is_some() || self.live.len() < window {
            return false;
        }
        self.clear_best(&self.scores(window), window).is_some()
    }

    /// いちばん近い所。十分に近く、ほかの所よりはっきり近いときだけ返す。
    /// 並びの中に同じ音が何度か入っていると（くり返し再生される短い動画・サビが 2 回入った音）、同じくらい近い所がいくつもできる。
    /// それが、並びの中で同じ音どうしなら、迷わず、はじめの 1 つを選ぶ
    fn clear_best(&self, scores: &[f32], window: usize) -> Option<usize> {
        let (best, &top) = scores.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1))?;
        if top < NEAR {
            return None;
        }
        // 同じくらい近い所を、ひと続きごとにまとめて、それぞれの山を取る
        let mut first = best;
        let mut i = 0;
        while i < scores.len() {
            if i.abs_diff(best) <= 6 || top - scores[i] >= CLEAR {
                i += 1;
                continue;
            }
            let mut peak = i;
            while i < scores.len() && i.abs_diff(best) > 6 && top - scores[i] < CLEAR {
                if scores[i] > scores[peak] {
                    peak = i;
                }
                i += 1;
            }
            // 並びの、その所と、いちばん近い所が、同じ音でなければ、どちらか決められない
            if !self.repeats(peak + window, best + window, window) {
                return None;
            }
            first = first.min(peak);
        }
        Some(first)
    }

    /// 並びの `a` コマめで終わる `n` コマと、`b` コマめで終わる `n` コマが、同じ音か（くり返し）
    fn repeats(&self, a: usize, b: usize, n: usize) -> bool {
        if a < n || b < n || a > self.print.len() || b > self.print.len() {
            return false;
        }
        let pairs: Vec<(&Frame, &Frame)> = self.print[a - n..a].iter().zip(&self.print[b - n..b]).filter_map(|(x, y)| Some((x.as_ref()?, y.as_ref()?))).collect();
        if pairs.len() * 2 < n {
            return false;
        }
        // `near` と同じく、帯ごとの平均を引いてから比べる（引かないと、同じ曲の別の所どうしも近く出る）
        let count = pairs.len() as f32;
        let (mut mx, mut my) = ([0.0f32; BANDS], [0.0f32; BANDS]);
        for (x, y) in &pairs {
            for k in 0..BANDS {
                mx[k] += x[k] / count;
                my[k] += y[k] / count;
            }
        }
        let (mut ab, mut aa, mut bb) = (0.0f32, 0.0f32, 0.0f32);
        for (x, y) in pairs {
            for k in 0..BANDS {
                let (p, q) = (x[k] - mx[k], y[k] - my[k]);
                ab += p * q;
                aa += p * p;
                bb += q * q;
            }
        }
        aa > 1e-6 && bb > 1e-6 && ab / (aa * bb).sqrt() >= REPEAT
    }

    /// 流れている音の直近の `window` コマと、並びのすべての所との近さ（`near` と同じ値。比べられない所は −1）。
    /// 合っていないあいだ、コマごとに全部の所を比べるので、前計算を使って軽く出す（並びの側に無音のコマがある所だけ、`near` で出す）
    fn scores(&self, window: usize) -> Vec<f32> {
        let ends = window..=self.print.len();
        // 流れている音の無音のコマ。半分より多ければ、どの所とも比べられない
        let gaps: Vec<usize> = self.live.iter().enumerate().filter(|(_, frame)| frame.is_none()).map(|(i, _)| i).collect();
        let count = window - gaps.len();
        if self.live.len() != window || count * 2 < window {
            return ends.map(|_| -1.0).collect();
        }
        // 流れている音の側は、帯ごとの平均を 1 回だけ引く（引いてあれば、並びの側の平均は、掛けて足すときには消える）。無音のコマは 0
        let mut mean = [0.0f32; BANDS];
        for frame in self.live.iter().flatten() {
            for k in 0..BANDS {
                mean[k] += frame[k] / count as f32;
            }
        }
        let live: Vec<Frame> = self.live.iter().map(|frame| frame.map_or([0.0; BANDS], |frame| std::array::from_fn(|k| frame[k] - mean[k]))).collect();
        let aa: f32 = live.iter().flatten().map(|v| v * v).sum();
        ends.map(|end| {
            let from = end - window;
            if self.holes[end] != self.holes[from] {
                return self.near(end, window).unwrap_or(-1.0);
            }
            let mut ab = [0.0f32; BANDS];
            for (a, b) in live.iter().zip(&self.filled[from..end]) {
                for k in 0..BANDS {
                    ab[k] += a[k] * b[k];
                }
            }
            // 並びの側の、この長さでの和と 2 乗の和（積み上げから。流れている音が無音のコマのぶんは引く）
            let mut sum: [f64; BANDS] = std::array::from_fn(|k| self.sums[end][k] - self.sums[from][k]);
            let mut bb = self.squares[end] - self.squares[from];
            for &gap in &gaps {
                for (k, v) in self.filled[from + gap].iter().enumerate() {
                    sum[k] -= f64::from(*v);
                    bb -= f64::from(*v) * f64::from(*v);
                }
            }
            bb -= sum.iter().map(|sum| sum * sum / count as f64).sum::<f64>();
            if aa > 1e-6 && bb > 1e-6 { ab.iter().sum::<f32>() / (aa * bb as f32).sqrt() } else { -1.0 }
        })
        .collect()
    }

    /// 合ったあと、比べて確かに近かった長さ（秒）
    fn held(&self) -> f64 {
        f64::from(self.good) / FPS
    }

    /// 並びの `place` コマめ（そこで終わる音）が、踊りのはじめの拍から何秒か
    fn seconds(&self, place: f64) -> f64 {
        place / FPS - self.start
    }

    /// 流れている音の直近の `n` コマと、並びの `end` コマめで終わる同じ長さとの近さ（−1〜1）。無音が多くて比べられなければ None
    fn near(&self, end: usize, n: usize) -> Option<f32> {
        let n = n.min(self.live.len());
        if n == 0 || end < n || end > self.print.len() {
            return None;
        }
        let pairs: Vec<(&Frame, &Frame)> = self.live.iter().skip(self.live.len() - n).zip(&self.print[end - n..end]).filter_map(|(a, b)| Some((a.as_ref()?, b.as_ref()?))).collect();
        if pairs.len() * 2 < n {
            return None;
        }
        let count = pairs.len() as f32;
        // 帯ごとに、この長さでの平均を引く（音質の違いを消す）
        let (mut mean_a, mut mean_b) = ([0.0f32; BANDS], [0.0f32; BANDS]);
        for (a, b) in &pairs {
            for k in 0..BANDS {
                mean_a[k] += a[k] / count;
                mean_b[k] += b[k] / count;
            }
        }
        let (mut ab, mut aa, mut bb) = (0.0f32, 0.0f32, 0.0f32);
        for (a, b) in &pairs {
            for k in 0..BANDS {
                let (x, y) = (a[k] - mean_a[k], b[k] - mean_b[k]);
                ab += x * y;
                aa += x * x;
                bb += y * y;
            }
        }
        (aa > 1e-6 && bb > 1e-6).then(|| ab / (aa * bb).sqrt())
    }
}

/// コマが、これより長く（秒）届かなければ、合っていないとみなす（音が止まった）
const STALE: f64 = 0.5;
/// 合ったあと、比べて確かに近かった長さが、これより長い（秒）ときだけ、サビの始まりとして書き足す（すぐ外れた合い方・すぐ無音になった合い方は、取り違えかもしれない）
const HELD: f64 = 4.0;
/// そのあいだ、アプリの言う「曲の何秒目か」も同じだけ進んでいること（秒。止まっている・飛ぶ時計の時刻は、書き足さない）
const CLOCK_SLACK: f64 = 0.3;
/// 曲を聞き始めてから、これより長く（秒）1 回も合わなければ、聞き分けるのを待たない（違う録音の曲。音の大きさでサビを見分ける、これまでの動きに戻す）
const GIVE_UP: f64 = 120.0;

/// いま聞いている曲のサビを、音で聞き分ける。時刻は、呼ぶ側の時計（秒）
pub struct Ear {
    matcher: Matcher,
    /// 最後に合っていたコマ：踊りのはじめの拍からの秒数と、その時刻
    heard: Option<(f64, f64)>,
    /// いまの合い方で分かったサビの始まり（曲の何秒目か）
    found: Option<f64>,
    /// 続けて合ったので、書き足してよいサビの始まり。まだ取り出していないもの
    sure: Option<f64>,
    /// 聞き始めた時刻・最後にコマが届いた時刻・1 回でも合ったか
    since: Option<f64>,
    last: Option<f64>,
    ever: bool,
}

impl Ear {
    pub fn new(sound: &Sound) -> Self {
        Self { matcher: Matcher::new(sound), heard: None, found: None, sure: None, since: None, last: None, ever: false }
    }

    /// 時刻 `t` に届いたコマを入れる。position は、アプリが教えてくれた「曲の何秒目か」
    pub fn hear(&mut self, t: f64, frame: Option<Frame>, position: Option<f64>) {
        let was = self.heard.is_some();
        self.heard = self.matcher.push(frame).map(|at| (at, t));
        self.since.get_or_insert(t);
        self.last = Some(t);
        match (was, self.heard, position) {
            (false, Some((at, _)), Some(position)) => self.found = Some(position - at),
            (true, Some((at, _)), Some(position)) => {
                if let Some(start) = self.found.filter(|start| self.matcher.held() >= HELD && (position - at - start).abs() < CLOCK_SLACK) {
                    self.sure = Some(start);
                }
            }
            (_, Some(_), None) => {}
            (_, None, _) => self.found = None,
        }
        self.ever |= self.heard.is_some();
    }

    /// 波形が届かなくなった
    pub fn lost(&mut self) {
        self.matcher.reset();
        (self.heard, self.found) = (None, None);
    }

    /// 時刻 `t` に、踊りのはじめの拍から何秒たったところか（始まる前は負）。合っていなければ None
    pub fn now(&self, t: f64) -> Option<f64> {
        self.heard.filter(|(_, when)| t - when < STALE).map(|(at, when)| at + (t - when))
    }

    /// 合うのを待っているか：音は届いていて、いまは合っていない。待つあいだは、音の大きさでサビを見分けない（サビでない所で踊らないように）
    pub fn waiting(&self, t: f64) -> bool {
        let fresh = self.last.is_some_and(|last| t - last < STALE);
        fresh && self.now(t).is_none() && (self.ever || self.since.is_some_and(|since| t - since < GIVE_UP))
    }

    /// 見つけたサビの始まり（曲の何秒目か）を、合い終わったあとに 1 回だけ返す（踊っている途中で、踊りのファイルを書きかえないため）
    pub fn take_found(&mut self, t: f64) -> Option<f64> {
        if self.now(t).is_some() {
            return None;
        }
        self.sure.take()
    }
}

/// 書き足すサビの始まり：どの踊りの、どの曲の、何秒目か
#[derive(Debug, Clone, PartialEq)]
pub struct Found {
    pub id: String,
    pub title: String,
    pub artist: String,
    pub at: f64,
}

/// 曲が替わるのに合わせて、聞き分けるものを替える係（OS に触らない。`music/mod.rs` の測るスレッドが使う）
#[derive(Default)]
pub struct Chorus {
    /// いまの曲（鳴り始めの番号と名前）と踊り。同じあいだは、作り直さない。
    /// 名前も見るのは、無音をはさんで次の曲が始まると、番号が先に替わり、名前はあとから届くため（前の曲の名前で書き足さない）
    key: Option<(u32, String, String, String)>,
    /// 聞き分けるものと、その曲の名前（踊りにサビの音の特徴がなければ None）
    ear: Option<(Ear, String, String)>,
    printer: Option<Printer>,
    frames: Vec<Option<Frame>>,
}

impl Chorus {
    /// いま流れている曲（鳴り始めの番号 `song`）と、その曲で「サビだけ」踊る踊り（なければ None）に合わせる。
    /// 替わったら、sound で音の特徴を取り出して聞き分け始め、前の曲で分かったサビの始まりを返す
    pub fn tune(&mut self, song: u32, dance: Option<&str>, title: &str, artist: &str, sound: impl FnOnce(&str) -> Option<Sound>) -> Option<Found> {
        let key = dance.map(|id| (song, id.to_string(), title.to_string(), artist.to_string()));
        if key == self.key {
            return None;
        }
        let found = self.found(|ear| ear.sure.take());
        self.ear = dance.and_then(sound).map(|sound| (Ear::new(&sound), title.to_string(), artist.to_string()));
        // 前の曲の音（大きさの手がかりも）を、次の曲に持ちこさない
        (self.key, self.printer) = (key, None);
        self.frames.clear();
        found
    }

    /// 出ている音の波形を 1 つ入れる（聞き分ける曲のあいだだけ、コマにする）
    pub fn sample(&mut self, rate: f64, sample: f64) {
        if self.ear.is_none() {
            return;
        }
        let Self { printer, frames, .. } = self;
        printer.get_or_insert_with(|| Printer::new(rate)).push(sample, |frame| frames.push(frame));
    }

    /// 入れた波形のぶんを、時刻 `t` に聞いたものとして照らし合わせる
    pub fn heard(&mut self, t: f64, position: Option<f64>) {
        if let Some((ear, ..)) = self.ear.as_mut() {
            for frame in self.frames.drain(..) {
                ear.hear(t, frame, position);
            }
        }
    }

    /// 波形が届かなくなった（出力先が替わった・外れた）
    pub fn lost(&mut self) {
        self.printer = None;
        self.frames.clear();
        if let Some((ear, ..)) = self.ear.as_mut() {
            ear.lost();
        }
    }

    /// 踊りのはじめの拍から何秒たったところか。合っていなければ None
    pub fn now(&self, t: f64) -> Option<f64> {
        self.ear.as_ref().and_then(|(ear, ..)| ear.now(t))
    }

    /// 合うのを待っているか（`Ear::waiting`）
    pub fn waiting(&self, t: f64) -> bool {
        self.ear.as_ref().is_some_and(|(ear, ..)| ear.waiting(t))
    }

    /// 合い終わったあとに、分かったサビの始まりを 1 回だけ返す
    pub fn take_found(&mut self, t: f64) -> Option<Found> {
        self.found(|ear| ear.take_found(t))
    }

    fn found(&mut self, take: impl FnOnce(&mut Ear) -> Option<f64>) -> Option<Found> {
        let id = self.key.as_ref()?.1.clone();
        let (ear, title, artist) = self.ear.as_mut()?;
        take(ear).map(|at| Found { id, title: title.clone(), artist: artist.clone(), at })
    }
}

/// 曲名に踊りのない曲を聞き始めてから、これより長く（秒）どの踊りとも合わなければ、その曲では聞き分けるのをやめる
const GUESS_FOR: f64 = 300.0;
/// 合ったあと、比べて確かに近かった長さが、これより長ければ（秒）、その踊りの曲だとみなす（`HELD` より長い。違う曲に、踊りを結びつけないため）
const GUESS_HELD: f64 = 5.0;
/// 踊りごとに、この数のコマに 1 回だけ、どこかに近いかを確かめる（毎コマ探すと、踊りが 40 個で 1 コアの半分近くを使う）。
/// 近ければ、`GUESS_LOOK` コマのあいだ、毎コマ探して、合ったとみなせるかを見る
const GUESS_EVERY: u64 = 10;
const GUESS_LOOK: u64 = 2 * FPS as u64;

/// 曲名に踊りのない曲を、音だけで聞き分ける係（決定 062 の追記）。動画で見て覚えた踊りは、動画の題名に結びついている。
/// 同じ曲を別の名前で流しても（配信の曲そのもの）、踊りに置いてある音の特徴のどれかと合えば、その踊りの曲だと分かる。
/// OS に触らない。`music/mod.rs` の測るスレッドが使う
#[derive(Default)]
pub struct Guess {
    /// いまの曲（鳴り始めの番号と名前）。同じあいだは、作り直さない
    key: Option<(u32, String, String)>,
    /// 踊りの id と、その音の特徴と照らし合わせるもの、毎コマ探すのをいつまで続けるか（聞いたコマの数）
    ears: Vec<(String, Matcher, u64)>,
    printer: Option<Printer>,
    /// 聞いたコマの数。`GUESS_FOR` を過ぎたら、やめる
    heard: u64,
}

impl Guess {
    /// いま流れている、曲名に踊りのない曲に合わせる（そういう曲でなければ None）。替わったら、sounds で踊りの音の特徴を取り出して、聞き分け始める
    pub fn tune(&mut self, song: Option<(u32, &str, &str)>, sounds: impl FnOnce() -> Vec<(String, Sound)>) {
        let key = song.map(|(n, title, artist)| (n, title.to_string(), artist.to_string()));
        if key == self.key {
            return;
        }
        self.ears = if key.is_some() { sounds().iter().map(|(id, sound)| (id.clone(), Matcher::new(sound), 0)).collect() } else { Vec::new() };
        (self.key, self.printer, self.heard) = (key, None, 0);
    }

    /// 出ている音の波形を 1 つ入れる。どれかの踊りと合い続けたら、その踊りの id と、いまの曲の名前を 1 回だけ返す
    pub fn sample(&mut self, rate: f64, sample: f64) -> Option<(String, String, String)> {
        if self.ears.is_empty() {
            return None;
        }
        let Self { ears, printer, heard, .. } = self;
        let mut found = None;
        printer.get_or_insert_with(|| Printer::new(rate)).push(sample, |frame| {
            *heard += 1;
            for (i, (id, matcher, look)) in ears.iter_mut().enumerate() {
                if matcher.listen(frame, *heard < *look).is_some() {
                    if matcher.held() >= GUESS_HELD && found.is_none() {
                        found = Some(id.clone());
                    }
                } else if *heard >= *look && (*heard + i as u64).is_multiple_of(GUESS_EVERY) && matcher.promising() {
                    // 踊りごとに、確かめるコマをずらす（同じコマに重ならないように）
                    *look = *heard + GUESS_LOOK;
                }
            }
        });
        if found.is_some() || self.heard as f64 > GUESS_FOR * FPS {
            // 見つけた・見つからなかった。この曲では、もう聞き分けない
            self.ears.clear();
        }
        let (_, title, artist) = self.key.as_ref()?;
        found.map(|id| (id, title.clone(), artist.clone()))
    }

    /// 波形が届かなくなった（出力先が替わった・外れた）
    pub fn lost(&mut self) {
        self.printer = None;
        self.ears.iter_mut().for_each(|(_, matcher, _)| matcher.reset());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 決まった並びの乱数（0〜1）
    fn noise(seed: &mut u64) -> f64 {
        *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((*seed >> 33) as f64) / (1u64 << 31) as f64
    }

    /// 曲のようなもの：0.25 秒ごとに音の高さが変わる和音と、0.5 秒ごとの打つ音。seed が同じなら同じ曲
    fn song(seed: u64, seconds: f64, rate: f64) -> Vec<f64> {
        let mut s = seed;
        let notes: Vec<[f64; 3]> = (0..(seconds * 4.0) as usize + 1).map(|_| [200.0 + 1800.0 * noise(&mut s), 300.0 + 3000.0 * noise(&mut s), 150.0 + 600.0 * noise(&mut s)]).collect();
        (0..(seconds * rate) as usize)
            .map(|n| {
                let t = n as f64 / rate;
                let note = notes[(t * 4.0) as usize];
                let tone: f64 = note.iter().enumerate().map(|(k, hz)| (0.2 / (k + 1) as f64) * (std::f64::consts::TAU * hz * t).sin()).sum();
                let since = t.rem_euclid(0.5);
                tone + 0.5 * (-since * 30.0).exp() * (std::f64::consts::TAU * 180.0 * since).sin()
            })
            .collect()
    }

    fn sound_of(samples: &[f64], start: f64) -> Sound {
        Sound::of(&samples.iter().map(|v| *v as f32).collect::<Vec<_>>(), start)
    }

    /// 流れている音を入れていき、合ったとき（はじめて Some になったとき）の「入れた秒数」と「返ってきた秒数」を返す
    fn listen(matcher: &mut Matcher, samples: &[f64], rate: f64) -> Option<(f64, f64)> {
        let mut printer = Printer::new(rate);
        let mut hit = None;
        for (n, &s) in samples.iter().enumerate() {
            printer.push(s, |frame| {
                let at = matcher.push(frame);
                if hit.is_none() {
                    hit = at.map(|at| (n as f64 / rate, at));
                }
            });
        }
        hit
    }

    #[test]
    fn finds_where_in_the_chorus_the_playing_song_is() {
        // 曲の 20〜32 秒がサビ。踊りは、置いてある音の 0.5 秒めから始まる
        let whole = song(7, 40.0, RATE);
        let sound = sound_of(&whole[(19.5 * RATE) as usize..(32.0 * RATE) as usize], 0.5);
        assert!(sound.valid());
        assert!((sound.frames.len() as f64 - 12.5 * FPS).abs() <= 1.0);
        // 流れている曲は、細かさも音量も違い、ほかの音も少し混じる
        for rate in [48_000.0, 44_100.0, 96_000.0] {
            let mut seed = 99;
            let live: Vec<f64> = song(7, 40.0, rate).iter().map(|v| 0.3 * v + 0.01 * (noise(&mut seed) - 0.5)).collect();
            let (heard, at) = listen(&mut Matcher::new(&sound), &live, rate).expect("サビで合う");
            // サビに入って 3 秒ほどで合い、返ってきた秒数は、曲の時刻 − 20 秒
            assert!(heard > 20.0 && heard < 24.5, "{rate} Hz：{heard:.2} 秒めに合った");
            assert!((at - (heard - 20.0)).abs() < 0.06, "{rate} Hz：{at:.3} 秒（正しくは {:.3} 秒）", heard - 20.0);
        }
    }

    #[test]
    fn two_sounds_of_the_same_song_tell_how_far_apart_they_start() {
        // 同じ曲を、別の動画が別の所から切り取っている。音量も違い、ほかの音も混じる
        let whole = song(7, 40.0, RATE);
        let kept = sound_of(&whole[(19.5 * RATE) as usize..(32.0 * RATE) as usize], 0.5);
        let mut seed = 5;
        let other: Vec<f64> = whole.iter().map(|v| 0.4 * v + 0.01 * (noise(&mut seed) - 0.5)).collect();
        let fresh = sound_of(&other[(17.0 * RATE) as usize..(30.0 * RATE) as usize], 1.2);
        // kept の踊りは曲の 20.0 秒め、fresh の踊りは 18.2 秒めから
        let got = shift(&fresh, &kept).expect("同じ曲");
        assert!((got - (18.2 - 20.0)).abs() < 0.06, "{got:.3}");
        let back = shift(&kept, &fresh).expect("逆からも");
        assert!((back - 1.8).abs() < 0.06, "{back:.3}");
        // 別の曲・重なりが短い
        assert_eq!(shift(&sound_of(&song(8, 40.0, RATE)[(17.0 * RATE) as usize..(30.0 * RATE) as usize], 0.0), &kept), None);
        assert_eq!(shift(&sound_of(&whole[(10.0 * RATE) as usize..(23.0 * RATE) as usize], 0.0), &kept), None, "3.5 秒しか重ならない");
    }

    #[test]
    fn a_song_with_no_dance_is_told_by_its_sound_alone() {
        // 見て覚えた踊りが 2 つ。それぞれ、別の曲の 20〜32 秒め
        let (a, b) = (song(7, 40.0, RATE), song(8, 40.0, RATE));
        let sounds = || vec![("watch-a".to_string(), chorus_of(&a)), ("watch-b".to_string(), chorus_of(&b))];
        let mut guess = Guess::default();
        let play = |guess: &mut Guess, whole: &[f64], rate: f64| -> Vec<(f64, (String, String, String))> {
            whole.iter().enumerate().filter_map(|(n, &s)| guess.sample(rate, 0.5 * s).map(|found| (n as f64 / rate, found))).collect()
        };
        // 曲 b を、別の名前・別の細かさで流す。サビに入って 6 秒ほど合い続けたら、1 回だけ分かる
        guess.tune(Some((1, "配信の曲", "歌う人")), sounds);
        let found = play(&mut guess, &song(8, 40.0, 48_000.0), 48_000.0);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].1, ("watch-b".to_string(), "配信の曲".to_string(), "歌う人".to_string()));
        assert!(found[0].0 > 26.0 && found[0].0 < 31.5, "{:.1} 秒め", found[0].0);
        // 同じ曲のあいだは、もう聞き分けない。曲が替われば、また聞き分ける
        guess.tune(Some((1, "配信の曲", "歌う人")), || unreachable!("同じ曲では、作り直さない"));
        assert!(play(&mut guess, &a, RATE).is_empty());
        guess.tune(Some((2, "次の曲", "")), sounds);
        assert_eq!(play(&mut guess, &a, RATE).iter().map(|(_, found)| found.0.as_str()).collect::<Vec<_>>(), ["watch-a"]);
        // どの踊りの曲でもない・サビがすぐ切れる（4 秒）・曲名に踊りがある（None）なら、何も返さない
        guess.tune(Some((3, "知らない曲", "")), sounds);
        assert!(play(&mut guess, &song(9, 40.0, RATE), RATE).is_empty());
        guess.tune(Some((4, "切れる曲", "")), sounds);
        let cut: Vec<f64> = a[..(24.0 * RATE) as usize].iter().chain(&song(9, 16.0, RATE)).copied().collect();
        assert!(play(&mut guess, &cut, RATE).is_empty());
        guess.tune(None, || unreachable!("踊りのある曲では、取り出さない"));
        assert!(play(&mut guess, &a, RATE).is_empty());
    }

    #[test]
    fn keeps_time_after_matching_and_lets_go_at_the_end() {
        let whole = song(7, 40.0, RATE);
        let sound = sound_of(&whole[(20.0 * RATE) as usize..(32.0 * RATE) as usize], 0.0);
        let mut matcher = Matcher::new(&sound);
        let mut printer = Printer::new(RATE);
        let mut seen: Vec<(f64, Option<f64>)> = Vec::new();
        for (n, &s) in whole.iter().enumerate() {
            printer.push(s, |frame| seen.push((n as f64 / RATE, matcher.push(frame))));
        }
        // 合ってからサビの終わりまで、ずっと「曲の時刻 − 20 秒」を返す
        let held: Vec<&(f64, Option<f64>)> = seen.iter().filter(|(t, _)| *t > 25.0 && *t < 32.0).collect();
        assert!(held.iter().all(|(t, at)| at.is_some_and(|at| (at - (t - 20.0)).abs() < 0.06)), "{held:?}");
        // サビが終わって少したつと、返さなくなる
        assert!(seen.iter().filter(|(t, _)| *t > 35.0).all(|(_, at)| at.is_none()));
    }

    #[test]
    fn does_not_match_another_song_or_silence() {
        let whole = song(7, 40.0, RATE);
        let sound = sound_of(&whole[(20.0 * RATE) as usize..(32.0 * RATE) as usize], 0.0);
        assert_eq!(listen(&mut Matcher::new(&sound), &song(8, 40.0, 48_000.0), 48_000.0), None);
        assert_eq!(listen(&mut Matcher::new(&sound), &vec![0.0; 48_000 * 10], 48_000.0), None);
        // 鳴り始めてすぐ止まった音（無音のコマばかり）とも合わない
        let mut gap = song(7, 21.0, 48_000.0);
        gap.extend(vec![0.0; 48_000 * 8]);
        assert_eq!(listen(&mut Matcher::new(&sound), &gap, 48_000.0), None);
    }

    #[test]
    fn lets_go_when_the_song_is_skipped() {
        let whole = song(7, 40.0, RATE);
        let sound = sound_of(&whole[(20.0 * RATE) as usize..(32.0 * RATE) as usize], 0.0);
        let mut matcher = Matcher::new(&sound);
        // サビの途中（26 秒め）で、別の曲に替わる
        let mut live = whole[..(26.0 * RATE) as usize].to_vec();
        live.extend(song(8, 10.0, RATE));
        let mut printer = Printer::new(RATE);
        let mut seen: Vec<(f64, Option<f64>)> = Vec::new();
        for (n, &s) in live.iter().enumerate() {
            printer.push(s, |frame| seen.push((n as f64 / RATE, matcher.push(frame))));
        }
        assert!(seen.iter().any(|(t, at)| *t < 26.0 && at.is_some()));
        assert!(seen.iter().filter(|(t, _)| *t > 29.0).all(|(_, at)| at.is_none()), "替わって 3 秒たっても、合ったまま");
    }

    /// 40 秒の曲（20〜32 秒目がサビ）を、時刻 100 秒から流す。アプリの言う「曲の何秒目か」は、流れている音より 0.3 秒進んでいる
    fn play(chorus: &mut Chorus, whole: &[f64], from: f64, to: f64, mut each: impl FnMut(&mut Chorus, f64)) {
        for (n, &s) in whole.iter().enumerate().take((to * RATE) as usize).skip((from * RATE) as usize) {
            let t = 100.0 + n as f64 / RATE;
            chorus.sample(RATE, s);
            if n % 160 == 0 {
                chorus.heard(t, Some(t - 100.0 + 0.3));
            }
            if n % 1600 == 0 {
                each(chorus, t);
            }
        }
    }

    fn chorus_of(whole: &[f64]) -> Sound {
        sound_of(&whole[(20.0 * RATE) as usize..(32.0 * RATE) as usize], 0.0)
    }

    #[test]
    fn the_chorus_is_told_and_its_start_is_kept_once_it_is_over() {
        let whole = song(7, 40.0, RATE);
        let sound = chorus_of(&whole);
        let mut chorus = Chorus::default();
        assert_eq!(chorus.tune(1, Some("a"), "曲", "人", |id| (id == "a").then(|| sound.clone())), None);
        // 同じ曲・同じ踊りのあいだは、作り直さない
        assert_eq!(chorus.tune(1, Some("a"), "曲", "人", |_| panic!("作り直した")), None);
        let mut found = Vec::new();
        let mut waited = 0;
        play(&mut chorus, &whole, 0.0, 40.0, |chorus, t| {
            if let Some(now) = chorus.now(t) {
                assert!((now - (t - 120.0)).abs() < 0.06, "{now}");
                assert!(t > 123.0 && t < 134.5);
            } else if chorus.waiting(t) {
                waited += 1;
            }
            found.extend(chorus.take_found(t).map(|f| (t, f)));
        });
        // 合っていないあいだは、合うのを待っている
        assert!(waited > 200, "{waited}");
        // サビが終わってから 1 回だけ。アプリの時計で 20.3 秒目
        assert_eq!(found.len(), 1, "{found:?}");
        let (t, f) = &found[0];
        assert!(*t > 132.0 && (f.at - 20.3).abs() < 0.06, "{found:?}");
        assert_eq!((f.id.as_str(), f.title.as_str(), f.artist.as_str()), ("a", "曲", "人"));
        // 音が止まったら、合っていないことにして、待たない
        assert_eq!(chorus.now(200.0), None);
        assert!(!chorus.waiting(200.0));
    }

    #[test]
    fn a_chorus_cut_short_by_the_next_song_is_still_kept_but_a_brief_match_is_not() {
        let whole = song(7, 40.0, RATE);
        let sound = chorus_of(&whole);
        // サビの途中（29 秒目）で次の曲へ：合って 4 秒より長く続いたので、曲が替わるときに返す
        let mut chorus = Chorus::default();
        chorus.tune(1, Some("a"), "曲", "人", |_| Some(sound.clone()));
        play(&mut chorus, &whole, 0.0, 29.0, |chorus, t| assert_eq!(chorus.take_found(t), None));
        let found = chorus.tune(2, None, "", "", |_| panic!("踊らない曲")).expect("サビの始まり");
        assert!((found.at - 20.3).abs() < 0.06 && found.title == "曲", "{found:?}");
        assert_eq!(chorus.tune(3, Some("a"), "曲", "人", |_| Some(sound.clone())), None);
        // 合って 2 秒ほど（25 秒目）で次の曲へ：取り違えかもしれないので、返さない
        play(&mut chorus, &whole, 0.0, 25.0, |_, _| {});
        assert!(chorus.now(125.0).is_some());
        assert_eq!(chorus.tune(4, Some("b"), "別の曲", "人", |_| None), None);
        // 同じ番号・同じ踊りのまま、曲の名前だけがあとから替わった（無音をはさんだ次の曲）：聞き分け直す。前の名前では返さない
        chorus.tune(5, Some("a"), "前の曲", "人", |_| Some(sound.clone()));
        play(&mut chorus, &whole, 0.0, 10.0, |_, _| {});
        assert_eq!(chorus.tune(5, Some("a"), "曲", "人", |_| Some(sound.clone())), None);
        play(&mut chorus, &whole, 10.0, 29.0, |_, _| {});
        let found = chorus.tune(6, None, "", "", |_| None).expect("サビの始まり");
        assert_eq!(found.title, "曲");
        // 合って 2 秒ほどで無音になり、そのまま 4 秒：比べて近かったのは 2 秒だけなので、返さない
        let mut quiet = whole.clone();
        quiet[(25.2 * RATE) as usize..(29.5 * RATE) as usize].fill(0.0);
        chorus.tune(7, Some("a"), "曲", "人", |_| Some(sound.clone()));
        play(&mut chorus, &quiet, 0.0, 29.5, |_, _| {});
        assert!(chorus.now(129.5).is_some(), "無音のあいだも、合ったまま");
        assert_eq!(chorus.tune(8, Some("b"), "別の曲", "人", |_| None), None);
        // 音の特徴のない踊りの曲では、聞き分けない・待たない
        play(&mut chorus, &whole, 0.0, 30.0, |chorus, t| assert!(chorus.now(t).is_none() && !chorus.waiting(t)));
    }

    #[test]
    fn a_stopped_clock_or_a_song_that_never_matches_changes_nothing() {
        let whole = song(7, 40.0, RATE);
        let sound = chorus_of(&whole);
        // アプリの言う「曲の何秒目か」が止まっている：踊りは合わせるが、サビの始まりは書き足さない
        let mut chorus = Chorus::default();
        chorus.tune(1, Some("a"), "曲", "人", |_| Some(sound.clone()));
        let mut heard = 0;
        for (n, &s) in whole.iter().enumerate() {
            let t = 100.0 + n as f64 / RATE;
            chorus.sample(RATE, s);
            if n % 160 == 0 {
                chorus.heard(t, Some(5.0));
                heard += usize::from(chorus.now(t).is_some());
                assert_eq!(chorus.take_found(t), None);
            }
        }
        assert!(heard > 700, "{heard}");
        assert_eq!(chorus.tune(2, None, "", "", |_| None), None);
        // 違う曲が流れ続ける：2 分までは合うのを待ち、そのあとは待たない（音の大きさで見分ける、これまでの動きに戻る）
        let other = song(8, 130.0, RATE);
        chorus.tune(3, Some("a"), "曲", "人", |_| Some(sound.clone()));
        for (n, &s) in other.iter().enumerate() {
            let t = 300.0 + n as f64 / RATE;
            chorus.sample(RATE, s);
            if n % 1600 == 0 {
                chorus.heard(t, None);
                assert_eq!(chorus.now(t), None);
                if t > 300.2 && (t - 300.0 - GIVE_UP).abs() > 1.0 {
                    assert_eq!(chorus.waiting(t), t < 300.0 + GIVE_UP, "{t}");
                }
            }
        }
    }

    #[test]
    fn the_quick_search_gives_the_same_scores_as_the_plain_one() {
        let whole = song(7, 30.0, RATE);
        let mut sound = sound_of(&whole[(10.0 * RATE) as usize..(22.0 * RATE) as usize], 0.0);
        // 並びに無音のコマを混ぜる
        sound.frames[100].clear();
        sound.frames[101].clear();
        let mut matcher = Matcher::new(&sound);
        let window = (WINDOW * FPS) as usize;
        let mut printer = Printer::new(RATE);
        let mut live = Vec::new();
        for &s in &whole[(5.0 * RATE) as usize..(9.0 * RATE) as usize] {
            printer.push(s, |frame| live.push(frame));
        }
        for hole in [false, true] {
            matcher.live = live[live.len() - window..].iter().copied().collect();
            if hole {
                matcher.live[7] = None;
            }
            let scores = matcher.scores(window);
            assert_eq!(scores.len(), sound.frames.len() - window + 1);
            for (i, score) in scores.iter().enumerate() {
                let plain = matcher.near(window + i, window).unwrap_or(-1.0);
                assert!((score - plain).abs() < 2e-4, "{i}: {score} と {plain}");
            }
            // ほとんどの所は、並びに無音のコマがなく、前計算の道を通っている
            let quick = (0..scores.len()).filter(|&i| matcher.holes[window + i] == matcher.holes[i]).count();
            assert!(quick * 2 > scores.len() && scores.iter().filter(|score| **score > -1.0).count() > quick / 2, "{quick}");
        }
        // 流れている音の半分より多くが無音なら、どの所とも比べられない
        for frame in matcher.live.iter_mut().take(window / 2 + 1) {
            *frame = None;
        }
        assert!(matcher.scores(window).iter().enumerate().all(|(i, score)| *score == -1.0 && matcher.near(window + i, window).is_none()));
    }

    #[test]
    fn a_saved_sound_reads_back_the_same() {
        let whole = song(7, 8.0, RATE);
        let sound = sound_of(&whole, 1.25);
        let text = serde_json::to_string(&sound).unwrap();
        assert_eq!(serde_json::from_str::<Sound>(&text).unwrap(), sound);
        // 1 秒ぶんで 2 KB ほど
        assert!(text.len() < 8 * 2500, "{} バイト", text.len());
        assert!(!Sound { version: 1, start: 0.0, frames: vec![vec![0; 3]; 100] }.valid());
        assert!(!Sound { version: 1, start: 0.0, frames: vec![vec![0; BANDS]; 10] }.valid(), "短すぎる");
        assert!(Sound { version: 1, start: 0.0, frames: vec![vec![0; BANDS]; 6000] }.valid(), "1 曲まるごと");
        assert!(!Sound { version: 1, start: 0.0, frames: vec![vec![0; BANDS]; MAX_FRAMES + 1] }.valid(), "長すぎる");
    }
}
