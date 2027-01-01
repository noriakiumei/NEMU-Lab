//! PC から出ている音（YouTube など）が、スピーカーからマイクに入ったぶんを消す。通話アプリのエコー消しと同じ方法（WebRTC の AEC3）。
//! PC から出ている音は Windows から直接読めるので、それを手本にして、マイクの音から引く。どちらの音も、外へ送らない・ファイルに残さない。
//! 2 つの強さで消す。強く消したもので「使う人が話しているか」を決め、弱く消したもの（声がくずれない）を文字にする。
//! 数値は、人の読み上げの録音に、部屋の響きを付けた話し声・歌を重ねて比べて決めた（docs/decisions/078-hear-over-speakers.md）

use crate::music::fft;
use sonora::{config::EchoCanceller, AudioProcessing, Config, StreamConfig};
use sonora_aec3::config::EchoCanceller3Config;
use std::collections::VecDeque;

/// ここで扱う音の速さ
pub const RATE: u32 = 16_000;
/// 1 回に渡す長さ（10 ミリ秒。AEC3 の決まり）
pub const FRAME: usize = 160;
/// マイクの音を、これだけ待ってから使う（サンプル数。80 ミリ秒）。同じ時刻に PC から出た音が、先に届いているように
const LAG: i64 = 1_280;
/// 数えた位置と時計が、これより離れたら合わせ直す（サンプル数。50 ミリ秒）
const SLIP: i64 = 800;
/// 覚えておく長さ（サンプル数。30 秒）。文字にしているあいだは取り出せないので、長めに持つ
const KEEP: usize = 30 * RATE as usize;
/// PC の音がこれより小さければ、鳴っていないとみる（二乗平均）
const AUDIBLE: f32 = 1e-7;
/// 強く消したあとに、いちばん残ったところ（0.5 秒）でも、マイクの音のこの割合（-18 dB）に届かなければ、PC の音だけだったとみる。
/// 全体の平均で見ると、長く続く動画の途中で少しだけ話した声を捨ててしまう
const LEFT: f32 = 0.016;
const PEAK: usize = 50;
/// 強く消しても、マイクの音のこの割合（-1 dB）が残るなら、PC の音はマイクに入っていない（ヘッドホンなど）
const NO_ECHO: f32 = 0.8;
/// NEMU. の声に使う人の声が重なっているかもしれないとみる、残りの割合（-9 dB）
const OVER: f32 = 0.126;
/// 音の大きさが続いているとみる割合（-7 dB。模擬では、使う人が話していれば -5 dB より上、消し残りだけなら -9 dB より下だった）
const STEADY: f32 = 0.2;
/// PC の音がマイクに入っているかを、ひとつづきで比べる長さ（サンプル数。約 1 秒）と、それを重ねる数
const MATCH: usize = 1 << 14;
const MATCHES: usize = 4;
/// 比べる計算の長さ。`MATCH` に、遅れとして探す範囲を足しても収まる
const SPAN: usize = MATCH * 2;
/// スピーカーの音がマイクに届くまでの遅れとして探す範囲（サンプル数。-0.1〜0.6 秒。Bluetooth のスピーカーは 0.3 秒ほど遅れる）
const EARLY: usize = 1_600;
const LATE: usize = 9_600;
/// マイクとスピーカーの時計のずれとして探す範囲（約 1 秒ごとのサンプル数。±240 ppm）
const DRIFT: i64 = 4;
/// 同じ音が、ひとつの遅れでどれだけそろうか。関係のない音どうしのゆらぎの、この倍を超えたら、マイクに入っているとみる
const MATCHED: f32 = 6.0;
/// 強く消したら、マイクの音がこの割合（-5 dB）より減ったなら、マイクに入っていた。
/// 高さの変わらない音（電子音など）は、どの遅れでもそろうので、上の比べ方では分からない
const HUSHED: f32 = 0.3;
/// 残った割合で決めてよい声の長さ（サンプル数。3 秒）。短い声は、ヘッドホンで聞いていても、強く消すと一緒に減る
const TELLING: usize = RATE as usize * 3;
/// sonora が受け取る、消し方のゆるめの上限
const EASIEST: f32 = 100.0;

fn power(samples: &[f32]) -> f32 {
    samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32
}

/// 時刻（秒）の付いた音を、つながった 1 本にする。位置は、時計の 0 秒から数えたサンプル数
#[derive(Default)]
pub struct Line {
    samples: VecDeque<f32>,
    /// samples のはじめの位置
    start: i64,
}

impl Line {
    fn end(&self) -> i64 {
        self.start + self.samples.len() as i64
    }

    /// at 秒から始まる音を足す。鳴っていないあいだは何も届かないので、あいたところは無音で埋める
    pub fn push(&mut self, at: f64, sound: &[f32]) {
        let at = (at * f64::from(RATE)) as i64;
        let mut sound = sound;
        let gap = at - self.end();
        if self.samples.is_empty() || gap > KEEP as i64 {
            self.samples.clear();
            self.start = at;
        } else if gap > SLIP {
            self.samples.extend(std::iter::repeat_n(0.0, gap as usize));
        } else if gap < -SLIP {
            sound = &sound[(-gap as usize).min(sound.len())..];
        }
        self.samples.extend(sound);
        let old = self.samples.len().saturating_sub(KEEP);
        self.samples.drain(..old);
        self.start += old as i64;
    }

    /// from からの 1 こま。ないところは無音
    fn frame(&self, from: i64) -> [f32; FRAME] {
        std::array::from_fn(|i| usize::try_from(from + i as i64 - self.start).ok().and_then(|at| self.samples.get(at)).copied().unwrap_or(0.0))
    }
}

/// エコーを消した 1 こま
pub struct Cleaned {
    /// 強く消したもの。話しているかを見る
    pub found: [f32; FRAME],
    /// 弱く消したもの。文字にする
    pub voice: [f32; FRAME],
    /// マイクの音そのまま
    pub mic: [f32; FRAME],
    /// PC から出ていた音
    pub played: [f32; FRAME],
}

impl Cleaned {
    /// PC から音が出ていたか
    pub fn playing(&self) -> bool {
        power(&self.played) > AUDIBLE
    }
}

pub struct Cleaner {
    strong: AudioProcessing,
    gentle: AudioProcessing,
    mic: Line,
    /// 次に使う位置
    next: Option<i64>,
}

/// ease は、消すのをどれだけゆるめるか（1 が通話用の強さ）。上限までゆるめると、ほとんど、覚えた響きを引くだけになる
fn canceller(ease: f32) -> AudioProcessing {
    let mut tuning = EchoCanceller3Config::default();
    for part in [&mut tuning.suppressor.normal_tuning, &mut tuning.suppressor.nearend_tuning] {
        for mask in [&mut part.mask_lf, &mut part.mask_hf] {
            mask.enr_transparent = (mask.enr_transparent * ease).min(EASIEST);
            mask.enr_suppress = (mask.enr_suppress * ease).min(EASIEST);
            mask.emr_transparent = (mask.emr_transparent * ease).min(EASIEST);
        }
    }
    let stream = StreamConfig::new(RATE, 1);
    let config = Config { echo_canceller: Some(EchoCanceller::default()), ..Default::default() };
    AudioProcessing::builder().echo_canceller3_config(tuning).config(config).capture_config(stream).render_config(stream).build()
}

impl Cleaner {
    pub fn new() -> Self {
        Self { strong: canceller(2.0), gentle: canceller(f32::INFINITY), mic: Line::default(), next: None }
    }

    /// マイクの音を足す。end は、最後のサンプルの時刻（秒）
    pub fn push(&mut self, end: f64, sound: &[f32]) {
        self.mic.push(end - sound.len() as f64 / f64::from(RATE), sound);
    }

    /// now（秒）までに使えるようになった音を、エコーを消して each に渡す
    pub fn run(&mut self, now: f64, played: &Line, mut each: impl FnMut(Cleaned)) {
        let ready = self.mic.end().min((now * f64::from(RATE)) as i64 - LAG);
        // 長く取り出せずに、前のほうが捨てられていたら、残っているところから
        let mut next = self.next.map_or(self.mic.start, |next| next.max(self.mic.start));
        while next + FRAME as i64 <= ready {
            let mic = self.mic.frame(next);
            each(self.clean(mic, played.frame(next)));
            next += FRAME as i64;
        }
        self.next = Some(next);
    }

    /// 1 こまのエコーを消す
    pub fn clean(&mut self, mic: [f32; FRAME], played: [f32; FRAME]) -> Cleaned {
        let mut out = Cleaned { found: mic, voice: mic, mic, played };
        for (canceller, to) in [(&mut self.strong, &mut out.found), (&mut self.gentle, &mut out.voice)] {
            let mut unused = [0.0; FRAME];
            // 失敗するのは、長さや速さが違うときだけ。そのときは、マイクの音をそのまま使う
            if canceller.process_render_f32(&[&played], &mut [&mut unused]).is_err() || canceller.process_capture_f32(&[&mic], &mut [&mut to[..]]).is_err() {
                *to = mic;
            }
        }
        out
    }
}

/// 聞いた音の、直近の分。待ち受けでは、声の区切り（VAD）が数える位置で切り出す
pub struct Tape {
    /// 少なくとも、これだけは残す（サンプル数）
    keep: usize,
    voice: Vec<f32>,
    /// マイクの音そのまま（声の点数で、消したあとの音と比べる。who.rs）
    mic: Vec<f32>,
    played: Vec<f32>,
    /// こまごとの大きさ（二乗平均）：強く消したもの・マイク
    left: Vec<(f32, f32)>,
    /// 捨てた長さ
    past: usize,
    /// ここまでは、PC から出ている音を読めていないときがあった
    unread_to: usize,
}

impl Tape {
    /// 直近の keep サンプルは、いつも残す
    pub fn new(keep: usize) -> Self {
        Self { keep, voice: Vec::new(), mic: Vec::new(), played: Vec::new(), left: Vec::new(), past: 0, unread_to: 0 }
    }

    pub fn push(&mut self, cleaned: &Cleaned) {
        self.voice.extend(cleaned.voice);
        self.mic.extend(cleaned.mic);
        self.played.extend(cleaned.played);
        self.left.push((power(&cleaned.found), power(&cleaned.mic)));
        // 毎回ずらさないように、倍までためてから捨てる
        if self.voice.len() >= self.keep * 2 {
            self.voice.drain(..self.keep);
            self.mic.drain(..self.keep);
            self.played.drain(..self.keep);
            self.left.drain(..self.keep / FRAME);
            self.past += self.keep;
        }
    }

    pub fn end(&self) -> usize {
        self.past + self.voice.len()
    }

    /// PC から出ている音を、いままで読めていなかった。マイクの音は遅れて入る（`LAG`）ので、少し先までそうみる
    pub fn unread(&mut self) {
        self.unread_to = self.end() + RATE as usize;
    }

    fn range(&self, from: usize, to: usize) -> std::ops::Range<usize> {
        let to = to.saturating_sub(self.past).min(self.voice.len());
        from.saturating_sub(self.past).min(to)..to
    }

    pub fn voice(&self, from: usize, to: usize) -> &[f32] {
        &self.voice[self.range(from, to)]
    }

    pub fn mic(&self, from: usize, to: usize) -> &[f32] {
        &self.mic[self.range(from, to)]
    }

    fn frames(&self, range: &std::ops::Range<usize>) -> &[(f32, f32)] {
        &self.left[range.start / FRAME..range.end.div_ceil(FRAME)]
    }

    /// そのあいだに PC から出ていて、マイクにも入った音。鳴っていないか、入っていなければ None
    pub fn played(&self, from: usize, to: usize) -> Option<Vec<f32>> {
        let range = self.range(from, to);
        let share = self.share(&range);
        let played = &self.played[range];
        (power(played) > AUDIBLE && share < NO_ECHO).then(|| played.to_vec())
    }

    /// PC の音が混ざっていないと確かめられたか。声のまま外へ渡す前に見る（決定 092）
    pub fn clean(&self, from: usize, to: usize) -> bool {
        from >= self.unread_to && !self.leaked(from, to)
    }

    /// そのあいだに PC から音が出ていて、小さくてもマイクに入っているか。
    /// `played` は残った割合だけで決めるので、消すのに失敗したときと、声よりずっと小さく漏れたときに「入っていない」とみる。
    /// ここでは消す前のマイクの音を、PC から出ていた音とじかに比べる。声の前も見る（漏れていれば、声のないところのほうがよく分かる）
    fn leaked(&self, from: usize, to: usize) -> bool {
        let range = self.range(from, to);
        // 声の直前に鳴りやんだ音も、遅れて届く
        if power(&self.played[range.start.saturating_sub(LATE)..range.end]) <= AUDIBLE {
            return false;
        }
        range.len() >= TELLING && self.share(&range) < HUSHED || self.likeness(&range) > MATCHED
    }

    /// 強く消したあとに残った割合
    fn share(&self, range: &std::ops::Range<usize>) -> f32 {
        let (found, mic) = self.frames(range).iter().fold((0.0, 0.0), |sum, frame| (sum.0 + frame.0, sum.1 + frame.1));
        if mic > 0.0 { found / mic } else { 1.0 }
    }

    /// PC から出ていた音とマイクの音が、どれかの遅れでそろう度合い。約 4 秒ずつ比べた、いちばん高いところ（`MATCHED` を超えたら、残りは見ない）。関係がなければ 4 くらい
    fn likeness(&self, range: &std::ops::Range<usize>) -> f32 {
        let (mut end, mut most) = (range.end, 0.0f32);
        loop {
            let parts: Vec<Vec<f32>> = (0..MATCHES).map_while(|back| end.checked_sub((back + 1) * MATCH)).chain((end < MATCH).then_some(0)).map(|at| alike(&self.played, &self.mic, at)).collect();
            most = most.max(aligned(&parts));
            if most > MATCHED {
                return most;
            }
            let start = end.saturating_sub(MATCH * MATCHES);
            if start <= range.start {
                // はじめの、約 1 秒に足りずに残ったところ
                let rest = start == 0 && end > MATCH && end % MATCH > 0;
                return if rest { most.max(aligned(&[alike(&self.played, &self.mic, 0)])) } else { most };
            }
            end = start.max((MATCH * MATCHES).min(end - 1));
        }
    }

    /// PC の音を消したあとにも、マイクの音の十分な分が残っているか（使う人の声が重なっているかもしれない）
    pub fn left_over(&self, from: usize, to: usize) -> bool {
        let (found, mic) = self.frames(&self.range(from, to)).iter().fold((0.0, 0.0), |sum, frame| (sum.0 + frame.0, sum.1 + frame.1));
        found > mic * OVER
    }

    /// after の音の大きさが、before から続いているか（途中で息をつくので、大きいほうから 4 分の 1 のところで見る）
    pub fn steady(&self, before: (usize, usize), after: (usize, usize)) -> bool {
        let before = self.frames(&self.range(before.0, before.1));
        let before = before.iter().map(|frame| frame.0).sum::<f32>() / before.len().max(1) as f32;
        let mut after: Vec<f32> = self.frames(&self.range(after.0, after.1)).iter().map(|frame| frame.0).collect();
        after.sort_by(f32::total_cmp);
        after.get(after.len() * 3 / 4).is_some_and(|level| *level > before * STEADY)
    }

    /// 声とみなしたところが、PC の音の消し残りだけか
    pub fn only_played(&self, from: usize, to: usize) -> bool {
        let range = self.range(from, to);
        if power(&self.played[range.clone()]) <= AUDIBLE {
            return false;
        }
        let frames = self.frames(&range);
        let mic = frames.iter().map(|frame| frame.1).sum::<f32>() / frames.len().max(1) as f32;
        let found = frames.chunks(PEAK).filter(|part| part.len() == PEAK || frames.len() < PEAK).map(|part| part.iter().map(|frame| frame.0).sum::<f32>() / part.len() as f32).fold(0.0, f32::max);
        found < mic * LEFT
    }
}

/// at からの約 1 秒の mic に、played が、それぞれの遅れ（-EARLY〜LATE）でどれだけそろうか。関係のない音どうしのゆらぎを 1 とする。
/// 高さごとの強さをそろえてから重ねる（GCC-PHAT）ので、声よりずっと小さい音でも、遅れが 1 つにそろえば分かる
fn alike(played: &[f32], mic: &[f32], at: usize) -> Vec<f32> {
    let spectrum = |sample: &dyn Fn(usize) -> f32| {
        let (mut re, mut im): (Vec<f64>, Vec<f64>) = ((0..SPAN).map(|i| f64::from(sample(i))).collect(), vec![0.0; SPAN]);
        fft(&mut re, &mut im);
        (re, im)
    };
    let part = &mic[at..(at + MATCH).min(mic.len())];
    let (mr, mi) = spectrum(&|i| part.get(i).map_or(0.0, |s| s * (std::f32::consts::PI * (i as f32 + 0.5) / part.len() as f32).sin()));
    // PC の音は、遅れの分だけ前から
    let (pr, pi) = spectrum(&|i| (at + i).checked_sub(LATE).and_then(|i| played.get(i)).copied().unwrap_or(0.0));
    let bin = |hz: usize| hz * SPAN / RATE as usize;
    let bins = bin(150)..bin(7_000);
    // PC の音がほとんどない高さは、雑音どうしを比べることになるので使わない
    let loud = |k: usize| pr[k] * pr[k] + pi[k] * pi[k];
    let floor = bins.clone().map(loud).sum::<f64>() / bins.len() as f64 * 1e-6;
    let (mut re, mut im) = (vec![0.0; SPAN], vec![0.0; SPAN]);
    for k in bins {
        let (x, y) = (mr[k] * pr[k] + mi[k] * pi[k], mi[k] * pr[k] - mr[k] * pi[k]);
        let size = x.hypot(y);
        if loud(k) > floor && size > 0.0 {
            // 逆変換のかわりに、向きを裏返して同じ変換を使う
            (re[k], im[k]) = (x / size, -y / size);
        }
    }
    fft(&mut re, &mut im);
    // played は LATE だけ前から切り出したので、遅れ lag は lag - LATE のところに出る
    let fits: Vec<f64> = (0..EARLY + LATE).map(|i| re[(i + SPAN - EARLY - LATE) % SPAN]).collect();
    let mut sizes: Vec<f64> = fits.iter().map(|fit| fit.abs()).collect();
    // ゆらぎの大きさは、真ん中の値から出す（音の長さや、鳴りはじめのそろい方で変わるため）
    let middle = sizes.len() / 2;
    let usual = *sizes.select_nth_unstable_by(middle, f64::total_cmp).1 / 0.6745;
    fits.iter().map(|fit| if usual > 0.0 { (fit / usual) as f32 } else { 0.0 }).collect()
}

/// `alike` を重ねて、いちばんそろったところ。時計のずれで、遅れが 1 つごとに少しずつ動く分も合わせる
fn aligned(parts: &[Vec<f32>]) -> f32 {
    // 鳴っていなかったところは数えない（短く鳴った音が薄まる）。ただし、いくつもある中の 1 つだけでは、たまたまそろうことが多いので、2 つ分とする
    let loud = parts.iter().filter(|part| part.iter().any(|fit| *fit != 0.0)).count();
    let size = (loud.max(parts.len().min(2)).max(1) as f32).sqrt();
    let sum = |lag: i64, step: i64| parts.iter().enumerate().filter_map(|(i, part)| usize::try_from(lag + step * i as i64).ok().and_then(|at| part.get(at))).sum::<f32>();
    (0..(EARLY + LATE) as i64).flat_map(|lag| (-DRIFT..=DRIFT).map(move |step| (lag, step))).map(|(lag, step)| sum(lag, step).abs()).fold(0.0, f32::max) / size
}

/// PC から出ている音を読めなくなった・また読めるようになった回数の、次の数。奇数なら、読めていない
pub fn gaps(count: usize, reads: bool) -> usize {
    count + usize::from((count % 2 == 1) == reads)
}

/// 聞こえたことばが、同じあいだに PC から出ていたことばの一部とほとんど同じか。
/// PC の側は、聞こえたことばと近い長さに区切って比べる（長い文だと、関係のない短いことばの字も、どこかで順番に見つかってしまう）。
/// 6 割以上の字が順番どおりに重なれば同じとみる。8 字より短いことばは、そのままの形で出ていたときだけ
pub fn same_words(heard: &str, played: &str) -> bool {
    let letters = |text: &str| text.chars().filter(|c| c.is_alphanumeric()).collect::<Vec<_>>();
    let (heard, played) = (letters(heard), letters(played));
    if heard.is_empty() || played.is_empty() {
        return false;
    }
    if heard.len() < 8 {
        return played.windows(heard.len()).any(|part| part == heard);
    }
    let window = (heard.len() + heard.len() / 4).min(played.len());
    played.windows(window).any(|part| overlap(&heard, part) * 10 >= heard.len() * 6)
}

/// NEMU. が話しているあいだに聞こえたことばが、NEMU. のことばと違うか。`same_words` より、違うとみやすい：
/// 取り違えても、声が一瞬休むだけで済む（over.rs）。2 字までは、聞き間違いと見分けられないので数えない
pub fn other_words(heard: &str, played: &str) -> bool {
    let letters = |text: &str| text.chars().filter(|c| c.is_alphanumeric()).collect::<Vec<_>>();
    let (heard, played) = (letters(heard), letters(played));
    if heard.len() < 3 {
        return false;
    }
    let window = (heard.len() + (heard.len() / 4).max(1)).min(played.len()).max(1);
    !played.windows(window).any(|part| overlap(&heard, part) * 2 >= heard.len())
}

/// NEMU. に止めてと頼むことばか。NEMU. が同じことばを言っていれば、消し残りとみる。
/// NEMU. のことばが分からないときは、頼んだとは決めない
pub fn asks_to_stop(heard: &str, played: &str) -> bool {
    /// かなの「まって」「とめて」は、「決まって」「まとめて」にもあるので、前のことばまで見る
    const STOPS: [&str; 9] = ["待って", "ちょっとまって", "ストップ", "止まって", "止めて", "やめて", "黙って", "静かに", "しずかに"];
    const LIKE: [&str; 4] = ["まって", "とめて", "やめて", "だまって"];
    !played.is_empty() && STOPS.iter().any(|word| heard.contains(word)) && !STOPS.iter().chain(&LIKE).any(|word| played.contains(word))
}

/// 順番どおりに重なる字の数
fn overlap(a: &[char], b: &[char]) -> usize {
    let mut row = vec![0usize; b.len() + 1];
    for x in a {
        let mut corner = 0;
        for (i, y) in b.iter().enumerate() {
            let above = row[i + 1];
            row[i + 1] = if x == y { corner + 1 } else { above.max(row[i]) };
            corner = above;
        }
    }
    row[b.len()]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 声のかわりの、言葉のようにとぎれる雑音。とぎれ方は seed で変わる
    fn sound(seed: u32, seconds: usize) -> Vec<f32> {
        let mut state = seed;
        let mut low = 0.0;
        (0..seconds * RATE as usize)
            .map(|i| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                low = low * 0.7 + (state as f32 / u32::MAX as f32 - 0.5) * 0.3;
                low * (i as f32 / (1_100.0 + seed as f32 * 90.0)).sin().max(0.0)
            })
            .collect()
    }

    /// スピーカーの音が 40 ミリ秒遅れて、小さくなってマイクに入る
    fn echo(played: &[f32]) -> Vec<f32> {
        (0..played.len()).map(|i| if i < 940 { 0.0 } else { played[i - 640] * 0.4 + played[i - 940] * 0.15 }).collect()
    }

    fn run(played: &[f32], mic: &[f32]) -> Tape {
        let (mut line, mut cleaner, mut tape) = (Line::default(), Cleaner::new(), Tape::new(KEEP));
        for (i, (p, m)) in played.chunks(480).zip(mic.chunks(480)).enumerate() {
            let at = 5.0 + (i * 480) as f64 / f64::from(RATE);
            // 鳴っていないあいだは、Windows は何も渡さない
            if p.iter().any(|s| *s != 0.0) {
                line.push(at, p);
            }
            cleaner.push(at + 0.03, m);
            cleaner.run(at + 0.03, &line, |cleaned| tape.push(&cleaned));
        }
        tape
    }

    const S: usize = RATE as usize;

    #[test]
    fn a_voice_that_goes_on_after_the_pc_went_quiet_is_steady() {
        let mut played = sound(1, 6);
        played[5 * S..].fill(0.0);
        let rest = (5 * S + S * 45 / 100, 5 * S + S * 95 / 100);
        let alone = run(&played, &echo(&played));
        assert!(!alone.steady((4 * S, 5 * S), rest));

        let mut both = echo(&played);
        both[4 * S..].iter_mut().zip(sound(9, 2)).for_each(|(m, v)| *m += v * 0.4);
        let tape = run(&played, &both);
        assert!(tape.left_over(4 * S, 5 * S) && tape.steady((4 * S, 5 * S), rest));
    }

    #[test]
    fn words_over_nemus_are_told_apart() {
        let played = "今日はね、朝からずっとベランダのそばで雲を見ていたよ";
        assert!(!other_words("朝からずっと待ってる", played), "半分が同じなら、消し残りの聞き間違い");
        assert!(!other_words("ベランダの", played) && !other_words("うん", played));
        assert!(other_words("ちょっと待って", played) && other_words("音楽止めて", ""));
        assert!(asks_to_stop("ちょっと待って。", played) && !asks_to_stop("待って", "ねえ、待ってよ") && !asks_to_stop("うん", played));
        assert!(!asks_to_stop("まとめて", played) && !asks_to_stop("決まって", played) && !asks_to_stop("待って", ""));
    }

    #[test]
    fn sound_from_the_pc_is_removed_and_a_voice_over_it_stays() {
        let played = sound(1, 8);
        let alone = run(&played, &echo(&played));
        assert!(alone.only_played(3 * S, 5 * S));
        assert!(power(alone.voice(3 * S, 7 * S)) < power(&echo(&played)[3 * S..7 * S]) * 0.05);

        let mut both = echo(&played);
        let voice: Vec<f32> = sound(9, 2).iter().map(|s| s * 0.4).collect();
        both[5 * S..7 * S].iter_mut().zip(&voice).for_each(|(m, v)| *m += v);
        let tape = run(&played, &both);
        assert!(!tape.only_played(5 * S, 7 * S));
        let kept = power(tape.voice(5 * S, 7 * S)) / power(&voice);
        assert!((0.5..2.0).contains(&kept), "{kept}");
        assert!(tape.played(5 * S, 7 * S).is_some());
        // 長い動画の途中の声も、捨てない
        assert!(!tape.only_played(S, 8 * S));
    }

    /// ヘッドホンのとき（PC の音は鳴っていて、マイクには入らない）と、何も鳴っていないとき
    #[test]
    fn a_voice_is_left_alone_when_nothing_leaks() {
        let voice: Vec<f32> = sound(9, 6).iter().map(|s| s * 0.1).collect();
        // ヘッドホンのとき、ここで使う雑音は人の声より小さくなりやすい（人の録音では -1 dB まで）
        for (played, least) in [(sound(1, 6), 0.25), (vec![0.0; 6 * S], 0.8)] {
            let tape = run(&played, &voice);
            assert!(!tape.only_played(3 * S, 5 * S));
            let kept = power(tape.voice(3 * S, 5 * S)) / power(&voice[3 * S..5 * S]);
            assert!((least..1.25).contains(&kept), "{kept}");
        }
    }

    /// 声よりずっと小さく漏れた音は、強く消しても割合がほとんど変わらないので、`played` では分からない
    #[test]
    fn a_quiet_leak_under_a_loud_voice_is_found() {
        let (played, mut voice) = (sound(1, 6), vec![0.0; 6 * S]);
        voice[3 * S..5 * S].copy_from_slice(&sound(9, 2));
        let mic = |leak: f32| -> Vec<f32> { echo(&played).iter().zip(&voice).map(|(echo, voice)| echo * leak + voice).collect() };
        for leak in [1.0, 0.3, 0.1] {
            assert!(run(&played, &mic(leak)).leaked(3 * S, 5 * S), "{leak}");
        }
        assert!(run(&played, &mic(0.3)).played(3 * S, 5 * S).is_none(), "残った割合では見落とす");
        // ヘッドホンで聞いている・何も鳴っていない
        assert!(!run(&played, &mic(0.0)).leaked(3 * S, 5 * S));
        assert!(!run(&vec![0.0; 6 * S], &mic(0.0)).leaked(3 * S, 5 * S));
        // 話しているあいだは、もう鳴りやんでいた
        let mut stopped = played.clone();
        stopped[2 * S..].fill(0.0);
        let mic: Vec<f32> = echo(&stopped).iter().zip(&voice).map(|(echo, voice)| echo + voice).collect();
        assert!(!run(&stopped, &mic).leaked(3 * S, 5 * S));
    }

    /// 長い声の、はじめにだけ漏れた・スピーカーが遅れて鳴る・時計がずれている
    #[test]
    fn a_leak_is_found_wherever_and_however_it_comes() {
        let voice = sound(9, 10);
        let mix = |heard: &[f32]| -> Vec<f32> { heard.iter().zip(&voice).map(|(heard, voice)| heard * 0.2 + voice).collect() };
        let mut early = sound(1, 10);
        early[3 * S..].fill(0.0);
        assert!(run(&early, &mix(&echo(&early))).leaked(S, 10 * S), "はじめだけ");
        let played = sound(1, 10);
        let late: Vec<f32> = std::iter::repeat_n(0.0, S * 3 / 10).chain(echo(&played)).take(played.len()).collect();
        assert!(run(&played, &mix(&late)).leaked(6 * S, 10 * S), "0.3 秒遅れ");
        // 長い声の途中で、短く鳴った
        let mut short = vec![0.0; 10 * S];
        short[5 * S..5 * S + S / 2].copy_from_slice(&played[5 * S..5 * S + S / 2]);
        assert!(run(&short, &mix(&echo(&short))).leaked(S, 10 * S), "0.5 秒だけ");
        // 声の直前に鳴りやんだ音が、遅れて届いた
        let mut ended = played.clone();
        ended[6 * S..].fill(0.0);
        let late: Vec<f32> = std::iter::repeat_n(0.0, S * 3 / 10).chain(echo(&ended)).take(ended.len()).collect();
        assert!(run(&ended, &mix(&late)).leaked(6 * S + S / 20, 9 * S), "鳴りやんだ直後");
        let heard = echo(&played);
        let drifted: Vec<f32> = (0..heard.len())
            .map(|i| {
                let at = i as f64 * 0.9999;
                let (from, part) = (at as usize, at.fract() as f32);
                heard[from] * (1.0 - part) + heard.get(from + 1).unwrap_or(&0.0) * part
            })
            .collect();
        assert!(run(&played, &mix(&drifted)).leaked(6 * S, 10 * S), "時計のずれ");
    }

    #[test]
    fn gaps_are_odd_while_the_speakers_cannot_be_read() {
        // はじめ・開けた・静かなので開き直した・開けない・まだ開けない・開けた・出力先が替わった・開けた
        let reads = [true, true, false, false, true, false, true];
        let counts: Vec<usize> = reads.iter().scan(1, |count, &reads| { *count = gaps(*count, reads); Some(*count) }).collect();
        assert_eq!(counts, [2, 2, 3, 3, 4, 5, 6]);
    }

    /// PC から出ている音を読めていなかったところにかかる声は、鳴っていないように見えても、確かめたことにしない
    #[test]
    fn a_voice_is_not_clean_while_the_speakers_were_unread() {
        let mut tape = Tape::new(KEEP);
        let quiet = Cleaned { found: [0.1; FRAME], voice: [0.1; FRAME], mic: [0.1; FRAME], played: [0.0; FRAME] };
        (0..S / FRAME).for_each(|_| tape.push(&quiet));
        assert!(tape.clean(0, S));
        tape.unread();
        (0..4 * S / FRAME).for_each(|_| tape.push(&quiet));
        assert!(!tape.clean(0, S) && !tape.clean(S / 2, 3 * S) && !tape.clean(S + S / 2, 3 * S), "読めるようになった直後まで");
        assert!(tape.clean(2 * S, 4 * S));
    }

    #[test]
    fn a_line_fills_silence_and_keeps_its_place() {
        let mut line = Line::default();
        line.push(1.0, &[0.5; 1_600]);
        // 時計のゆれは、つなげるだけ
        line.push(1.11, &[0.5; 1_600]);
        assert_eq!(line.end(), S as i64 + 3_200);
        // 1 秒とぎれた
        line.push(2.2, &[0.25; 1_600]);
        assert_eq!(line.end(), (2.3 * S as f64) as i64);
        assert_eq!(line.frame(2 * S as i64)[0], 0.0);
        assert_eq!(line.frame((2.25 * S as f64) as i64)[0], 0.25);
        // 長く止まっていたら、はじめから
        line.push(500.0, &[0.1; 10]);
        assert_eq!((line.start, line.samples.len()), (500 * S as i64, 10));
        assert_eq!(line.frame(0), [0.0; FRAME]);
    }

    #[test]
    fn a_tape_drops_the_old_part_without_moving_places() {
        let mut tape = Tape::new(KEEP);
        for i in 0..KEEP * 2 / FRAME + 10 {
            let at = i as f32;
            tape.push(&Cleaned { found: [at; FRAME], voice: [at; FRAME], mic: [at; FRAME], played: [0.0; FRAME] });
        }
        assert_eq!(tape.end(), KEEP * 2 + 10 * FRAME);
        let from = KEEP * 2;
        assert_eq!(tape.voice(from, from + FRAME), [(from / FRAME) as f32; FRAME]);
        assert!(tape.voice(0, FRAME).is_empty(), "もうない");
        assert!(tape.played(from, from + FRAME).is_none());
        // 鳴っていても、マイクに入っていない（強く消しても減らない）音とは比べない
        for (found, compared) in [(0.1, false), (0.05, true)] {
            let mut tape = Tape::new(KEEP);
            tape.push(&Cleaned { found: [found; FRAME], voice: [0.1; FRAME], mic: [0.1; FRAME], played: [0.3; FRAME] });
            assert_eq!(tape.played(0, FRAME).is_some(), compared);
        }
    }

    #[test]
    fn words_from_the_pc_are_told_from_the_users() {
        assert!(same_words("この距離選手を擁することで有名です。", "多くの長距離選手を擁することで有名です"));
        assert!(!same_words("ネム、これ止めて", "多くの長距離選手を擁することで有名です"));
        // 短いことばの字が、長い文のあちこちにあるだけ
        assert!(!same_words("止めて", "止まらない雨のために会場はとても混んでいて"));
        assert!(!same_words("ありがとう", "あの日はりんごが届いて友だちとうどんを食べました"));
        assert!(same_words("体験して", "ぜひ現地で体験してみてください"));
        assert!(!same_words("", "あいう"));
        assert!(!same_words("うん", ""));
    }

    /// 鼻歌の最中に話しかけた声が、落ちずに残り、重なっていると気づける（決定 094）。
    /// 長い鼻歌は、のばした音が多く、話し声より消し残る（声より 2〜5 dB 小さいところまで）。文字にできるかは実機で見る
    #[test]
    fn a_voice_over_her_hum_stays() {
        // 48 kHz を 16 kHz に
        let read = |name: &str| -> Vec<f32> {
            let bytes = std::fs::read(format!("{}/voice/{name}.wav", env!("CARGO_MANIFEST_DIR"))).unwrap();
            bytes[44..].as_chunks::<6>().0.iter().map(|b| (0..3).map(|i| f32::from(i16::from_le_bytes([b[i * 2], b[i * 2 + 1]]))).sum::<f32>() / 3.0 / 32768.0).collect()
        };
        // 使う人の代わりの声
        let voice = read("voice3")[S..3 * S].to_vec();
        for (name, at) in [("hum-4", 2), ("hum-6", 3), ("hum-6", 6), ("hum-6", 10)] {
            let (played, from, to) = (read(name), at * S, (at + 2) * S);
            let alone = run(&played, &echo(&played));
            assert!(power(alone.voice(from, to)) < power(&voice), "{name} {at}");
            let mut both = echo(&played);
            both[from..to].iter_mut().zip(&voice).for_each(|(m, v)| *m += v);
            let tape = run(&played, &both);
            assert!(!tape.only_played(from, to) && power(tape.voice(from, to)) > power(&voice) * 0.5, "{name} {at}");
            assert!(tape.left_over(from + S / 2, to - S / 2) || tape.left_over(from + S, to), "{name} {at}");
        }
        // 話しかけたことば・「やめて」は、鼻歌のことばと違うと分かる
        for hum in ["ふんふんふーん", "うーん", "ん"] {
            assert!(other_words("ねえ、明日の天気教えて", hum) && other_words("やめて", hum) && asks_to_stop("やめて", hum), "{hum}");
        }
    }
}
