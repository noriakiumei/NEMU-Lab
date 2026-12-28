//! 音の種類ごとの点数を出す。sherpa-onnx を使うところだけを、ここに置く

use sherpa_onnx::{AudioTagging, AudioTaggingConfig, AudioTaggingModelConfig, LinearResampler};
use std::path::Path;

/// 音の速さ
const RATE: i32 = 16_000;
/// AudioSet の音の種類の数。どれも受け取る
const ALL: i32 = 527;

pub struct Tagger(AudioTagging);

impl Tagger {
    /// `model` と `labels` は、中身を確かめたもの（形の違うファイルを渡すと、sherpa-onnx がアプリごと終わらせることがある）
    pub fn open(model: &Path, labels: &Path) -> Result<Self, String> {
        let path = |path: &Path| Some(path.to_string_lossy().into_owned());
        // 待ち受けと NEMU. の体を描く分を残すので、1 本だけ
        let config = AudioTaggingConfig { model: AudioTaggingModelConfig { ced: path(model), num_threads: 1, ..Default::default() }, labels: path(labels), top_k: ALL };
        AudioTagging::create(&config).map(Self).ok_or_else(|| "音の種類を見分けるモデルを読み込めなかった".into())
    }

    /// 音の種類の番号と、点数（0〜1）
    pub fn of(&self, sound: &[f32]) -> Vec<(i32, f32)> {
        let stream = self.0.create_stream();
        stream.accept_waveform(RATE, sound);
        self.0.compute(&stream, ALL).into_iter().map(|event| (event.index, event.prob)).collect()
    }

    /// `of` と同じ。音の速さが違えば、そろえてから聞く（そろえずに渡すと、sherpa-onnx が毎回ログを出す）
    pub fn at(&self, rate: i32, sound: &[f32]) -> Vec<(i32, f32)> {
        if rate == RATE {
            return self.of(sound);
        }
        LinearResampler::create(rate, RATE).map_or_else(Vec::new, |pace| self.of(&pace.resample(sound, true)))
    }
}
