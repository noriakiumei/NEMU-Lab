//! 声の特徴（256 個の数）を出す。sherpa-onnx を使うところだけを、ここに置く

use crate::hear::gain::Follow;
use sherpa_onnx::{SileroVadModelConfig, SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig, VadModelConfig, VoiceActivityDetector};
use std::path::Path;

/// 音の速さ
const RATE: i32 = 16_000;
/// VAD が 1 回に見る長さ
const WINDOW: usize = 512;

pub struct Voiceprint(SpeakerEmbeddingExtractor);

impl Voiceprint {
    /// `model` は、中身を確かめたもの（形の違うファイルを渡すと、sherpa-onnx がアプリごと終わらせることがある）
    pub fn open(model: &Path) -> Result<Self, String> {
        // 待ち受けと NEMU. の体を描く分を残すので、1 本だけ
        let config = SpeakerEmbeddingExtractorConfig { model: Some(model.to_string_lossy().into_owned()), num_threads: 1, ..Default::default() };
        SpeakerEmbeddingExtractor::create(&config).map(Self).ok_or_else(|| "声を見分けるモデルを読み込めなかった".into())
    }

    /// 声の特徴。短すぎて出せなければ None
    pub fn of(&self, sound: &[f32]) -> Option<Vec<f32>> {
        let stream = self.0.create_stream()?;
        stream.accept_waveform(RATE, sound);
        stream.input_finished();
        self.0.is_ready(&stream).then(|| self.0.compute(&stream)).flatten()
    }
}

/// 声のあるところだけをつなげる
pub fn spoken(vad: &Path, sound: &[f32]) -> Result<Vec<f32>, String> {
    segments(vad, sound).map(|parts| parts.concat())
}

/// 声のあるところを、息つぎごとに分ける
pub fn segments(vad: &Path, sound: &[f32]) -> Result<Vec<Vec<f32>>, String> {
    let config = VadModelConfig {
        silero_vad: SileroVadModelConfig {
            model: Some(vad.to_string_lossy().into_owned()),
            threshold: 0.3,
            min_silence_duration: 0.3,
            min_speech_duration: 0.25,
            window_size: WINDOW as i32,
            max_speech_duration: 20.0,
        },
        sample_rate: RATE,
        num_threads: 1,
        ..Default::default()
    };
    let vad = VoiceActivityDetector::create(&config, 60.0).ok_or("声の区切りのモデルを読み込めなかった")?;
    let mut follow = Follow::new();
    let mut voice = Vec::new();
    let mut take = || {
        while let Some(segment) = vad.front() {
            // 大きさをそろえる前の音から切り出す
            let from = (segment.start().max(0) as usize).min(sound.len());
            let to = (from + segment.samples().len()).min(sound.len());
            voice.push(sound[from..to].to_vec());
            vad.pop();
        }
    };
    for &(mut window) in sound.as_chunks::<WINDOW>().0 {
        follow.apply(&mut window);
        vad.accept_waveform(&window);
        take();
    }
    vad.flush();
    take();
    Ok(voice)
}
