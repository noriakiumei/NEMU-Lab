//! 小さい声を、聞き取りやすい大きさにそろえる。大声でなくても話しかけられるようにするため。
//! 声の区切りを見つける前（待ち受け）と、文字にする前（キーを押して話すときも）の 2 か所で使う。
//! 数値は、合成した声を小さくして比べて決めた（docs/decisions/033-voice-input.md の 2026-12-24 の追記と、078-hear-over-speakers.md）

/// 音を大きくするのは、この倍まで
const MOST: f32 = 30.0;

/// 大きさ（二乗平均の平方根）
fn loudness(samples: &[f32]) -> f32 {
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len().max(1) as f32).sqrt()
}

/// 待ち受けで届きつづける音の大きさを、少しずつそろえる
pub struct Follow {
    /// 直近の、ひとかたまりごとの大きさ
    recent: std::collections::VecDeque<f32>,
    /// いまの声の大きさ。すぐ上がり、ゆっくり下がる（言葉の途中の間で倍率を変えない）
    level: f32,
    gain: f32,
}

impl Follow {
    /// 声をこの大きさに寄せる
    const VOICE: f32 = 0.08;
    /// まわりの雑音は、これより大きくしない
    const ROOM: f32 = 0.008;
    /// まわりの雑音を測るのに覚えておくかたまりの数（512 サンプル・16 kHz で約 3 秒）
    const MEMORY: usize = 94;

    pub fn new() -> Self {
        Self { recent: std::collections::VecDeque::with_capacity(Self::MEMORY), level: 0.0, gain: 1.0 }
    }

    /// 512 サンプルずつ渡す。倍率は、かたまりの中でなめらかに変える
    pub fn apply(&mut self, chunk: &mut [f32]) {
        let now = loudness(chunk);
        if self.recent.len() == Self::MEMORY {
            self.recent.pop_front();
        }
        self.recent.push_back(now);
        // 静かなほうから 2 割のところを、まわりの雑音の大きさとみる
        let mut sorted: Vec<f32> = self.recent.iter().copied().collect();
        sorted.sort_by(f32::total_cmp);
        let room = sorted[sorted.len() / 5].max(1e-6);
        self.level = now.max(self.level * 0.985);
        let want = (Self::VOICE / self.level.max(1e-6)).min(Self::ROOM / room).clamp(1.0, MOST);
        let from = self.gain;
        // 大きな音にはすぐ合わせ、静かになったらゆっくり上げる
        self.gain = if want < from { want } else { from + (want - from) * 0.2 };
        let step = (self.gain - from) / chunk.len().max(1) as f32;
        for (i, sample) in chunk.iter_mut().enumerate() {
            *sample = (*sample * (from + step * (i + 1) as f32)).clamp(-1.0, 1.0);
        }
    }
}

/// 文字にする前の、ひとつの話の全体にかける倍率。
/// いちばん大きい音ではなく声の大きさで決める（キーを離す音のような短く大きい音があると、小さい声が小さいままになっていた）
pub fn whole(samples: &[f32], rate: u32) -> f32 {
    /// 声の大きいところを、この大きさにそろえる
    const VOICE: f32 = 0.12;
    let frame = (rate as usize / 100).max(1);
    let mut levels: Vec<f32> = samples.chunks(frame).map(loudness).collect();
    if levels.is_empty() {
        return 1.0;
    }
    levels.sort_by(f32::total_cmp);
    let voice = levels[(levels.len() * 95 / 100).min(levels.len() - 1)];
    (VOICE / voice.max(1e-6)).clamp(1.0, MOST)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 大きさ size の、声のかわりの波
    fn wave(size: f32, chunks: usize) -> Vec<f32> {
        (0..chunks * 512).map(|i| (i as f32 * 0.1).sin() * size * std::f32::consts::SQRT_2).collect()
    }

    fn follow(follow: &mut Follow, sound: &mut [f32]) -> f32 {
        sound.chunks_mut(512).for_each(|chunk| follow.apply(chunk));
        loudness(&sound[sound.len() - 512..])
    }

    #[test]
    fn a_quiet_voice_after_silence_becomes_loud_enough() {
        let mut ears = Follow::new();
        follow(&mut ears, &mut wave(0.0001, 94));
        let heard = follow(&mut ears, &mut wave(0.003, 15));
        assert!(heard > 0.05, "{heard}");
    }

    #[test]
    fn a_normal_voice_is_left_alone() {
        let mut ears = Follow::new();
        follow(&mut ears, &mut wave(0.0003, 94));
        let heard = follow(&mut ears, &mut wave(0.1, 15));
        assert!((heard - 0.1).abs() < 0.005, "{heard}");
    }

    #[test]
    fn room_noise_is_not_raised_to_a_voice() {
        for room in [0.0001, 0.001, 0.003] {
            let heard = follow(&mut Follow::new(), &mut wave(room, 200));
            assert!(heard <= Follow::ROOM * 1.05, "{room} -> {heard}");
        }
    }

    #[test]
    fn one_loud_click_does_not_keep_a_quiet_voice_quiet() {
        let mut said = wave(0.003, 60);
        let quiet = whole(&said, 16_000);
        said[20_000..20_100].fill(0.9);
        assert!((quiet - MOST).abs() < 1e-3);
        assert!((whole(&said, 16_000) - quiet).abs() < 1e-3);
    }

    #[test]
    fn whole_never_lowers_and_accepts_nothing() {
        assert_eq!(whole(&wave(0.5, 10), 16_000), 1.0);
        assert_eq!(whole(&[], 16_000), 1.0);
        assert_eq!(whole(&[0.0; 512], 16_000), MOST);
    }
}
