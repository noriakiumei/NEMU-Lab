//! 声の高さと抑揚を測る（決定 089）。大きさと速さは who.rs。
//! 数値は、PC の中の記録と、NEMU. の表情と話し方（feel.rs）に使う。答えるか・割り込むかの判断には使わない。感情の名前は決めない

/// 声の高さとして探す範囲（Hz）。低い男の人の声から、高い笑い声まで
const LOW: f32 = 70.0;
const HIGH: f32 = 500.0;
/// 1 こまで比べる長さと、こまの間隔（秒）
const FRAME: f32 = 0.032;
const STEP: f32 = 0.02;
/// 声の大きいところ（上から 5% の大きさ）の、この割合（-30 dB）より小さいこまは、息や部屋の音とみて使わない
const QUIET: f32 = 0.001;
/// くり返しの形のずれが、これより小さいこまだけを、高さのある声とみる
const ROUGH: f32 = 0.2;
/// 真ん中の高さから、これより離れたこまは、1 オクターブの取り違えとみて使わない（半音）
const ASTRAY: f32 = 10.0;
/// 高さのあるこまが、これより少なければ決めない（0.3 秒）
const LEAST: usize = 15;

/// 声の高さ
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Pitch {
    /// 真ん中の高さ（Hz）
    pub middle: f32,
    /// 抑揚：低いほうの 1 割と高いほうの 1 割を除いた、高さの幅（半音）
    pub swing: f32,
}

/// b から見た a の高さ（半音）
pub fn semitones(a: f32, b: f32) -> f32 {
    12.0 * (a / b).log2()
}

/// 高さのある声が短ければ None
pub fn pitch(sound: &[f32], rate: usize) -> Option<Pitch> {
    let size = (FRAME * rate as f32) as usize;
    let lags = (rate as f32 / HIGH) as usize..(rate as f32 / LOW) as usize + 1;
    let frames: Vec<&[f32]> = sound.windows(size + lags.end + 1).step_by((STEP * rate as f32) as usize).collect();
    let powers: Vec<f32> = frames.iter().map(|frame| frame.iter().map(|x| x * x).sum()).collect();
    let mut sorted = powers.clone();
    sorted.sort_by(f32::total_cmp);
    let floor = sorted.get(sorted.len() * 95 / 100)? * QUIET;
    let mut heights: Vec<f32> = frames.iter().zip(&powers).filter(|(_, power)| **power > floor).filter_map(|(frame, _)| period(frame, size, &lags)).map(|period| rate as f32 / period).collect();
    heights.sort_by(f32::total_cmp);
    let middle = *heights.get(heights.len() / 2)?;
    heights.retain(|height| semitones(*height, middle).abs() < ASTRAY);
    let at = |share: usize| heights[(heights.len() * share / 100).min(heights.len() - 1)];
    (heights.len() >= LEAST).then(|| Pitch { middle: at(50), swing: semitones(at(90), at(10)) })
}

/// 同じ形がくり返す間隔（サンプル数）。YIN（de Cheveigné と Kawahara、2002）の、ずれの平均で割る方法。くり返していなければ None
fn period(frame: &[f32], size: usize, lags: &std::ops::Range<usize>) -> Option<f32> {
    let mut sum = 0.0;
    let gaps: Vec<f32> = (0..=lags.end)
        .map(|lag| {
            let gap: f32 = frame[..size].iter().zip(&frame[lag..]).map(|(a, b)| (a - b) * (a - b)).sum();
            sum += gap;
            if sum > 0.0 { gap * lag as f32 / sum } else { 1.0 }
        })
        .collect();
    // はじめに十分小さくなった谷。いちばん深い谷を選ぶと、2 周分を 1 周と取り違える
    let mut lag = lags.clone().find(|lag| gaps[*lag] < ROUGH)?;
    while lag < lags.end && gaps[lag + 1] < gaps[lag] {
        lag += 1;
    }
    if lag == lags.end {
        return None;
    }
    let (before, here, after) = (gaps[lag - 1], gaps[lag], gaps[lag + 1]);
    let bend = before - 2.0 * here + after;
    Some(lag as f32 + if bend > 0.0 { ((before - after) / bend / 2.0).clamp(-0.5, 0.5) } else { 0.0 })
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: usize = 16_000;

    /// 倍音のある、声のかわりの音。高さは、時刻（秒）から決める
    fn voice(seconds: f32, height: impl Fn(f32) -> f32) -> Vec<f32> {
        let mut turn = 0.0f32;
        (0..(seconds * RATE as f32) as usize)
            .map(|i| {
                turn = (turn + height(i as f32 / RATE as f32) / RATE as f32).fract();
                (1..=8).map(|n| (turn * n as f32 * std::f32::consts::TAU).sin() / n as f32).sum::<f32>() * 0.1
            })
            .collect()
    }

    fn noise(seconds: f32, size: f32) -> Vec<f32> {
        let mut state = 7u32;
        (0..(seconds * RATE as f32) as usize)
            .map(|_| {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                (state as f32 / u32::MAX as f32 - 0.5) * size
            })
            .collect()
    }

    #[test]
    fn a_steady_voice_has_its_height_and_no_swing() {
        for height in [80.0, 120.0, 220.0, 400.0] {
            let found = pitch(&voice(1.0, |_| height), RATE).unwrap();
            assert!(semitones(found.middle, height).abs() < 0.2 && found.swing < 0.2, "{height}: {found:?}");
        }
    }

    #[test]
    fn a_voice_that_goes_up_and_down_has_more_swing() {
        // 上下に 4 半音ずつ
        let found = pitch(&voice(3.0, |at| 150.0 * 2f32.powf((at * 6.0).sin() * 4.0 / 12.0)), RATE).unwrap();
        assert!(semitones(found.middle, 150.0).abs() < 1.0, "{found:?}");
        assert!((6.0..8.5).contains(&found.swing), "{found:?}");
    }

    #[test]
    fn loudness_does_not_change_the_height() {
        let sound = voice(1.0, |_| 180.0);
        let small: Vec<f32> = sound.iter().map(|x| x * 0.01).collect();
        let (a, b) = (pitch(&sound, RATE).unwrap(), pitch(&small, RATE).unwrap());
        assert!(semitones(a.middle, b.middle).abs() < 0.05);
    }

    #[test]
    fn quiet_noise_around_a_voice_is_not_counted() {
        let mut sound = noise(2.0, 0.004);
        sound.extend(voice(1.0, |_| 200.0));
        assert!(semitones(pitch(&sound, RATE).unwrap().middle, 200.0).abs() < 0.2);
    }

    #[test]
    fn without_a_voice_nothing_is_decided() {
        assert_eq!(pitch(&[], RATE), None);
        assert_eq!(pitch(&vec![0.0; RATE], RATE), None);
        assert_eq!(pitch(&noise(2.0, 0.2), RATE), None);
        assert_eq!(pitch(&voice(0.2, |_| 200.0), RATE), None, "短すぎる");
    }
}
