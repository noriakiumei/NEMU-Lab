//! 使う人が曲を聞いているかを見て、聞いていればテンポと拍の位置をフロントエンドに送る（#204）。
//! フロントエンド（`app/src/actor/groove.ts`）は、これに合わせて NEMU. の体を揺らす。
//!
//! 曲を聞いているかは、2 つを合わせて決める。
//! - Windows の再生コントロール（SMTC）：Spotify・ブラウザの YouTube など、音量のパネルに出るアプリが「再生中」か。曲が替わったかも分かる
//! - スピーカーに出ている音の大きさ（WASAPI の音量メーター）：本当に音が出ているか。テンポと拍は、この大きさの移り変わりから推定する（`beat.rs`）
//!
//! SMTC に出ないアプリでも、拍のはっきりした音がしばらく続いたら、曲とみなす。
//! 曲名・アーティスト名は、曲が替わったかを見るためだけに使い、フロントエンドには送らない。
//! Windows 以外では何もしない。

mod beat;
#[cfg(windows)]
mod windows;

use beat::{Beat, BeatTracker};

/// 音の大きさを測る間隔
#[cfg(windows)]
const SAMPLE: std::time::Duration = std::time::Duration::from_millis(10);
/// フロントエンドに送る間隔（秒）
const SEND_EVERY: f64 = 0.1;
/// これより大きければ、音が出ている（音量メーターの値。0〜1）
const AUDIBLE: f64 = 0.004;
/// 最後に音が出てから、この秒数は鳴っているとみなす
const HOLD: f64 = 0.3;
/// 曲を聞いているあいだに、音がこれより長く（秒）止まってからまた鳴ったら、次の曲の鳴り始めとみなす
const GAP: f64 = 1.5;
/// 再生中のままでも、音がこれより長く（秒）しなければ、聞いていないとみなす
const SILENT_STOP: f64 = 4.0;
/// SMTC に出ないアプリ：拍のはっきりした音が、これより長く（秒）続いたら曲とみなす
const SOUND_ONLY_AFTER: f64 = 8.0;
const SOUND_ONLY_CONFIDENCE: f64 = 0.25;
/// 曲が始まってからこの秒数は、SMTC の曲名が変わっても次の曲とみなさない（曲名は、鳴り始めより少し遅れて届くことがある）
const TRACK_SETTLE: f64 = 3.0;

/// フロントエンドに送るもの（`app/src/backend.ts` の `Music` と同じ形）
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MusicPayload {
    /// 曲を聞いているか
    pub playing: bool,
    /// 曲の番号。曲が鳴り始めるたびに 1 増える（フロントエンドは、変わったら鳴り始めの動きをする）
    pub song: u32,
    /// テンポ。まだ分からなければ 0
    pub bpm: f64,
    /// 送ったときに、拍のどこか（0 で拍ちょうど）
    pub phase: f64,
    /// 拍がどれくらいはっきりしているか（0〜1）
    pub confidence: f64,
    /// いまの大きさが、ここ十数秒の平均の何倍か（サビで 1 を超える）
    pub energy: f64,
}

/// SMTC から読んだこと
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Media {
    /// 再生中のアプリがあるか
    pub playing: bool,
    /// 再生中の曲を見分ける文字列（アプリ・曲名・アーティスト）
    pub track: String,
}

/// 測った値から、曲を聞いているか・曲の鳴り始めを決める（OS には触らないので、テストできる）
#[derive(Default)]
pub struct Listener {
    tracker: BeatTracker,
    media: Media,
    playing: bool,
    song: u32,
    song_at: f64,
    track: String,
    /// 最後に音が出ていた時刻
    heard: Option<f64>,
    quiet_since: Option<f64>,
    steady_since: Option<f64>,
    next_send: f64,
}

impl Listener {
    pub fn set_media(&mut self, media: Media) {
        self.media = media;
    }

    /// 時刻 `t`（秒）に測った音の大きさを入れる。フロントエンドに送るときは、送るものを返す
    pub fn step(&mut self, t: f64, peak: f64) -> Option<MusicPayload> {
        self.tracker.push(t, peak);
        if peak > AUDIBLE {
            self.heard = Some(t);
        }
        if t < self.next_send {
            return None;
        }
        self.next_send = t + SEND_EVERY;
        // 拍と拍のあいだの小さい音でも止まったとみなさないよう、少しのあいだ音が出ていなかっただけなら、鳴っているとみなす
        let audible = self.heard.is_some_and(|h| t - h < HOLD);
        let mut next_song = false;
        if audible {
            if self.quiet_since.is_some_and(|q| t - q + HOLD >= GAP) {
                next_song = true;
            }
            self.quiet_since = None;
        } else {
            self.quiet_since.get_or_insert(t);
        }
        let beat = self.tracker.estimate(t);
        let steady = audible && beat.is_some_and(|b| b.confidence > SOUND_ONLY_CONFIDENCE);
        if steady {
            self.steady_since.get_or_insert(t);
        } else {
            self.steady_since = None;
        }
        let sounding = self.quiet_since.is_none_or(|q| t - q < SILENT_STOP);
        let sound_only = self.steady_since.is_some_and(|s| t - s >= SOUND_ONLY_AFTER);
        let want = sounding && (self.media.playing || sound_only);
        let was = self.playing;
        if want && !was {
            self.start_song(t);
        } else if !want && was {
            self.playing = false;
            self.tracker.reset();
            self.quiet_since = None;
            self.steady_since = None;
        } else if want {
            let track_changed = self.media.playing && self.media.track != self.track && t - self.song_at > TRACK_SETTLE;
            if next_song || track_changed {
                // 次の曲。テンポも変わるので、聞き直す
                self.tracker.reset();
                self.tracker.push(t, peak);
                self.start_song(t);
            }
        }
        if self.media.playing {
            self.track.clone_from(&self.media.track);
        }
        if !self.playing && !was {
            return None;
        }
        let beat = if self.playing { self.tracker.estimate(t).or(beat) } else { None };
        let Beat { bpm, phase, confidence } = beat.unwrap_or(Beat { bpm: 0.0, phase: 0.0, confidence: 0.0 });
        Some(MusicPayload {
            playing: self.playing,
            song: self.song,
            bpm,
            phase,
            confidence,
            energy: if self.playing { self.tracker.energy() } else { 0.0 },
        })
    }

    fn start_song(&mut self, t: f64) {
        self.playing = true;
        self.song += 1;
        self.song_at = t;
        self.track.clone_from(&self.media.track);
    }
}

/// 曲を聞いているかを見続けて、フロントエンドに "music" で送る
#[cfg(windows)]
pub fn watch(window: tauri::WebviewWindow) {
    use std::sync::{Arc, Mutex};
    use std::time::Instant;
    use tauri::Emitter;

    let media = Arc::new(Mutex::new(Media::default()));
    // SMTC は答えが遅いことがあるので、別のスレッドで 1 秒ごとに読む（音の大きさを測る間隔を乱さないため）
    {
        let media = Arc::clone(&media);
        std::thread::spawn(move || {
            let mut smtc = windows::Smtc::new();
            loop {
                let now = smtc.read();
                if let Ok(mut m) = media.lock() {
                    *m = now;
                }
                std::thread::sleep(std::time::Duration::from_secs(1));
            }
        });
    }
    std::thread::spawn(move || {
        let mut meter = windows::Meter::new();
        let mut listener = Listener::default();
        let start = Instant::now();
        loop {
            std::thread::sleep(SAMPLE);
            if let Ok(m) = media.lock() {
                if *m != listener.media {
                    listener.set_media(m.clone());
                }
            }
            let t = start.elapsed().as_secs_f64();
            if let Some(payload) = listener.step(t, meter.peak()) {
                if window.emit_to(window.label(), "music", payload).is_err() {
                    break; // ウィンドウが閉じられた
                }
            }
        }
    });
}

#[cfg(not(windows))]
pub fn watch(_window: tauri::WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    /// 120 BPM のキックと、ずっと鳴っている音
    fn music(t: f64) -> f64 {
        0.15 + 0.6 * (-(t.rem_euclid(0.5)) / 0.08).exp()
    }

    fn playing_media(track: &str) -> Media {
        Media { playing: true, track: track.into() }
    }

    /// from〜to 秒のあいだ、10 ミリ秒ごとに測って、送ったものを全部返す
    fn run(l: &mut Listener, from: f64, to: f64, peak: impl Fn(f64) -> f64) -> Vec<MusicPayload> {
        let mut sent = Vec::new();
        let mut t = from;
        while t < to {
            sent.extend(l.step(t, peak(t)));
            t += 0.01;
        }
        sent
    }

    #[test]
    fn starts_when_the_player_plays_and_sound_comes_out() {
        let mut l = Listener::default();
        assert!(run(&mut l, 0.0, 2.0, |_| 0.0).is_empty(), "何も鳴っていなければ送らない");
        l.set_media(playing_media("a"));
        let sent = run(&mut l, 2.0, 10.0, music);
        assert!(sent.first().is_some_and(|p| p.playing && p.song == 1), "鳴り始めたらすぐ送る");
        let last = sent.last().unwrap();
        assert!((last.bpm - 120.0).abs() < 3.0, "テンポ {}", last.bpm);
    }

    #[test]
    fn a_paused_player_is_not_music() {
        let mut l = Listener::default();
        // 再生中でないアプリの音（通知音など、拍がはっきりしない音）は、曲とみなさない
        let sent = run(&mut l, 0.0, 6.0, |t| if t.fract() < 0.3 { 0.4 } else { 0.0 });
        assert!(sent.is_empty());
    }

    #[test]
    fn stops_when_paused_and_counts_the_next_song() {
        let mut l = Listener::default();
        l.set_media(playing_media("a"));
        run(&mut l, 0.0, 8.0, music);
        l.set_media(Media::default());
        let sent = run(&mut l, 8.0, 9.0, |_| 0.0);
        assert!(sent.iter().any(|p| !p.playing), "一時停止したら止まったと送る");
        assert!(run(&mut l, 9.0, 10.0, |_| 0.0).is_empty(), "止まったあとは送らない");
        l.set_media(playing_media("a"));
        let sent = run(&mut l, 10.0, 12.0, music);
        assert_eq!(sent.first().map(|p| p.song), Some(2), "また再生したら、次の鳴り始め");
    }

    #[test]
    fn next_track_and_silence_between_songs_start_a_new_song() {
        let mut l = Listener::default();
        l.set_media(playing_media("a"));
        run(&mut l, 0.0, 8.0, music);
        // 曲名が替わる
        l.set_media(playing_media("b"));
        let sent = run(&mut l, 8.0, 9.0, music);
        assert_eq!(sent.last().map(|p| p.song), Some(2));
        // 曲と曲のあいだの 2 秒の無音（再生中のまま）
        run(&mut l, 9.0, 13.0, music);
        let quiet = run(&mut l, 13.0, 15.0, |_| 0.0);
        assert!(quiet.iter().all(|p| p.playing), "短い無音では止めない");
        let sent = run(&mut l, 15.0, 16.0, music);
        assert_eq!(sent.last().map(|p| p.song), Some(3));
    }

    #[test]
    fn steady_beat_without_a_player_counts_as_music() {
        let mut l = Listener::default();
        let sent = run(&mut l, 0.0, 20.0, music);
        let first = sent.iter().find(|p| p.playing).expect("拍のはっきりした音が続けば曲とみなす");
        assert_eq!(first.song, 1);
    }
}
