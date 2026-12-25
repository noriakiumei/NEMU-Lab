//! 見て覚える（決定 062）：使う人がブラウザーなどで踊りの動画を再生しているあいだ、そのウィンドウの画像と、PC から出ている音から、
//! 映っている人の踊りを覚える。動画サイトには何も頼まない（自動で開かない・取ってこない）。使う人が見ているものを、横で見るだけ。
//!
//! - 見るのは、いま流れている曲（再生コントロールの曲名）が題名に入っているウィンドウだけ。ほかのウィンドウは撮らない
//! - 画像は 1 枚ずつ画面側（`app/src/dance/watch.ts`）へ渡し、関節の場所を読んだら捨てる。音も、拍とサビの音の特徴を読んだら捨てる。
//!   どちらもファイルには置かない。残すのは、踊り（関節の動き）と、サビの音の特徴だけ
//! - 設定の「見て覚える」が入っているときだけ動く。はじめは切ってある
//!
//! いつ始めていつやめるかは、ここ（Rust）が決める。画面側は、始めてよいかを数秒ごとに聞く。

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use tauri::AppHandle;

use super::{practice, Dance, Song};
use crate::music::print::{Resample, RATE};

/// 1 回に見る、いちばん長い時間（秒）。`dance/video.ts` の MAX_VIDEO_SECONDS と合わせる
const MAX_SECONDS: f64 = 60.0;
/// 取っておく音の長さ（秒）
const TAPE_SECONDS: f64 = 70.0;
/// 画面側へ渡す画像の、長いほうの辺（ピクセル）
const SIDE: u32 = 960;
/// 曲名がこれより短ければ、ウィンドウを探さない（関係のないウィンドウの題名にも入ってしまう）
const MIN_NAME: usize = 3;
/// 音がこの秒数より長く届かなかったら、そのぶんを無音で埋める（何も鳴っていないあいだ、PC の音は届かない）
const GAP: f64 = 0.1;
/// 見始めてから、長さの上限とこの秒数がたっても終わりの知らせがなければ、画面側が止まったとみなす
const STALE: f64 = 180.0;
/// 覚えられなかった曲を、アプリを閉じるまで試し直さない数の上限
const MAX_TRIED: usize = 500;

/// PC から出ている音の、直近の分（`RATE` の細かさ）。いちばん新しい音が、`at` に鳴った
struct Tape {
    rate: f64,
    resample: Resample,
    samples: VecDeque<f32>,
    at: Instant,
}

impl Tape {
    fn new(rate: f64, at: Instant) -> Self {
        Self { rate, resample: Resample::new(rate), samples: VecDeque::new(), at }
    }

    /// `now` までに届いた音を足す
    fn hear(&mut self, samples: &[f64], now: Instant) {
        if samples.is_empty() {
            return;
        }
        // 届かなかったあいだは、無音だった
        let quiet = now.duration_since(self.at).as_secs_f64() - samples.len() as f64 / self.rate;
        if quiet > GAP {
            let room = (TAPE_SECONDS * RATE) as usize;
            self.samples.extend(std::iter::repeat_n(0.0, ((quiet * RATE) as usize).min(room)));
        }
        for &sample in samples {
            self.resample.push(sample, |s| self.samples.push_back(s as f32));
        }
        let extra = self.samples.len().saturating_sub((TAPE_SECONDS * RATE) as usize);
        self.samples.drain(..extra);
        self.at = now;
    }

    /// `from` 秒前から `to` 秒前まで（`now` から数えて）の音
    fn cut(&self, from: f64, to: f64, now: Instant) -> Vec<f32> {
        let late = now.duration_since(self.at).as_secs_f64();
        let back = |seconds: f64| self.samples.len().saturating_sub((((seconds - late).max(0.0)) * RATE).round() as usize);
        let (first, last) = (back(from), back(to));
        self.samples.range(first..last.max(first)).copied().collect()
    }
}

static TAPING: AtomicBool = AtomicBool::new(false);
static TAPE: Mutex<Option<Tape>> = Mutex::new(None);

/// 音を取っておく最中か（曲を聞く係 `music/mod.rs` が、音を渡すかどうかを決める）
pub fn taping() -> bool {
    TAPING.load(Ordering::Relaxed)
}

/// 曲を聞く係から、届いた音（左右を混ぜたもの）を受け取る
pub fn hear(rate: f64, samples: &[f64]) {
    let now = Instant::now();
    let mut tape = TAPE.lock().unwrap_or_else(|e| e.into_inner());
    if !taping() {
        *tape = None;
        return;
    }
    if tape.as_ref().is_none_or(|t| t.rate != rate) {
        *tape = Some(Tape::new(rate, now));
    }
    if let Some(tape) = tape.as_mut() {
        tape.hear(samples, now);
    }
}

/// いま流れている曲（鳴り始めの番号・曲名・アーティスト）
static NOW: Mutex<Option<(u32, String, String)>> = Mutex::new(None);

/// 曲を聞く係から、いま流れている曲を受け取る（止まったら None）
pub fn playing(song: Option<(u32, &str, &str)>) {
    let next = song.map(|(n, title, artist)| (n, title.to_string(), artist.to_string()));
    let mut now = NOW.lock().unwrap_or_else(|e| e.into_inner());
    if *now != next {
        *now = next;
    }
}

/// 見ている最中の曲とウィンドウ
struct Session {
    song: (u32, String, String),
    hwnd: isize,
    since: Instant,
}

static SESSION: Mutex<Option<Session>> = Mutex::new(None);
/// 見たけれど覚えられなかった曲の指紋（アプリを閉じるまで。同じ動画を、流れるたびに読み直さない）
static TRIED: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

fn session() -> std::sync::MutexGuard<'static, Option<Session>> {
    SESSION.lock().unwrap_or_else(|e| e.into_inner())
}

fn close(session: &mut Option<Session>) -> Option<Session> {
    TAPING.store(false, Ordering::Relaxed);
    session.take()
}

/// この曲を見始めてよいか（OS には触らない）。`has_dance` は、もう踊りがある。`tried` は、前に見て覚えられなかった
fn wanted(title: &str, has_dance: bool, declined: bool, tried: bool, room: bool) -> bool {
    title.chars().count() >= MIN_NAME && !has_dance && !declined && !tried && room
}

#[cfg(windows)]
fn window_of(title: &str) -> Option<isize> {
    crate::screen::song_window::titled(title)
}

#[cfg(not(windows))]
fn window_of(_title: &str) -> Option<isize> {
    None
}

#[cfg(windows)]
fn shot(hwnd: isize, title: &str) -> Result<Vec<u8>, String> {
    if !crate::screen::song_window::still_titled(hwnd, title) {
        return Err("動画のウィンドウが見えなくなった".into());
    }
    crate::screen::song_window::shot(hwnd, SIDE)
}

#[cfg(not(windows))]
fn shot(_hwnd: isize, _title: &str) -> Result<Vec<u8>, String> {
    Err("この OS では見られない".into())
}

// ---- 画面から呼ぶコマンド ----

/// 「見て覚える」が入っているか
#[tauri::command(async)]
pub fn dance_watching(app: AppHandle) -> bool {
    practice::watching(&app)
}

/// 「見て覚える」を入れる・切る。切ったら、見ている最中でもやめる
#[tauri::command(async)]
pub fn dance_watching_set(app: AppHandle, on: bool) {
    practice::set_watching(&app, on);
    if !on {
        close(&mut session());
    }
}

/// 見始めてよければ、始める。始めたら true（画面側は、続けて `dance_watch_frame` を呼ぶ）
#[tauri::command(async)]
pub fn dance_watch_start(app: AppHandle) -> bool {
    if !practice::watching(&app) {
        return false;
    }
    let Some(song) = NOW.lock().unwrap_or_else(|e| e.into_inner()).clone() else { return false };
    let (title, artist) = (crate::music::plain(&song.1), crate::music::plain(&song.2));
    let tried = TRIED.lock().unwrap_or_else(|e| e.into_inner()).contains(&(title.clone(), artist.clone()));
    let has_dance = super::for_song(&song.1, &song.2).is_some();
    let room = super::with(|dances| dances.len() < super::MAX_DANCES);
    if !wanted(&song.1, has_dance, practice::is_declined(&app, &title, &artist), tried, room) {
        return false;
    }
    let Some(hwnd) = window_of(&song.1) else { return false };
    let mut session = session();
    // 画面側から終わりの知らせが来なかった古いものは、捨てて始め直す
    if session.as_ref().is_some_and(|s| s.since.elapsed().as_secs_f64() < MAX_SECONDS + STALE) {
        return false;
    }
    *session = Some(Session { song, hwnd, since: Instant::now() });
    TAPING.store(true, Ordering::Relaxed);
    true
}

/// いまの画像。はじめの 8 バイトが、見始めてからの秒数（f64、小さい桁から）。続きが JPEG。
/// 曲が替わった・止まった・ウィンドウが見えなくなった・長さの上限まで見たら Err（画面側は、そこまでで覚える）
#[tauri::command(async)]
pub fn dance_watch_frame(app: AppHandle) -> Result<tauri::ipc::Response, String> {
    let (hwnd, title, since) = {
        let session = session();
        let Some(now) = session.as_ref() else { return Err("見ていない".into()) };
        if *NOW.lock().unwrap_or_else(|e| e.into_inner()) != Some(now.song.clone()) {
            return Err("曲が替わった".into());
        }
        (now.hwnd, now.song.1.clone(), now.since)
    };
    if !practice::watching(&app) {
        return Err("見て覚えるを切った".into());
    }
    if since.elapsed().as_secs_f64() >= MAX_SECONDS {
        return Err("ここまで".into());
    }
    let at = since.elapsed().as_secs_f64();
    let jpeg = shot(hwnd, &title)?;
    // 撮るのにかかった時間のまん中を、この画像の時刻にする
    let at = (at + since.elapsed().as_secs_f64()) / 2.0;
    let mut bytes = Vec::with_capacity(8 + jpeg.len());
    bytes.extend_from_slice(&at.to_le_bytes());
    bytes.extend_from_slice(&jpeg);
    Ok(tauri::ipc::Response::new(bytes))
}

/// 見始めてから `from` 秒目〜`to` 秒目の、PC から出ていた音（16 kHz。f32 を小さい桁から並べたもの）
#[tauri::command(async)]
pub fn dance_watch_sound(from: f64, to: f64) -> Result<tauri::ipc::Response, String> {
    let since = session().as_ref().map(|s| s.since).ok_or("見ていない")?;
    if !(from.is_finite() && to.is_finite() && from >= 0.0 && to > from && to - from <= TAPE_SECONDS) {
        return Err("秒数が正しくない".into());
    }
    let now = Instant::now();
    let passed = now.duration_since(since).as_secs_f64();
    let tape = TAPE.lock().unwrap_or_else(|e| e.into_inner());
    let samples = tape.as_ref().map(|t| t.cut(passed - from, passed - to, now)).unwrap_or_default();
    Ok(tauri::ipc::Response::new(samples.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<u8>>()))
}

/// 見終えた知らせ。dance があれば、見ていた曲のサビとして覚える。なければ、覚えられなかった
#[tauri::command(async)]
pub fn dance_watch_done(app: AppHandle, dance: Option<Dance>) -> Result<(), String> {
    let Some(done) = close(&mut session()) else { return Err("見ていない".into()) };
    let (title, artist) = (crate::music::plain(&done.song.1), crate::music::plain(&done.song.2));
    let Some(mut dance) = dance else {
        let mut tried = TRIED.lock().unwrap_or_else(|e| e.into_inner());
        if tried.len() < MAX_TRIED {
            tried.push((title, artist));
        }
        return Ok(());
    };
    // どの曲で踊るかは、ここで決める（画面側の言うままにしない）。音の特徴で、見たところを聞き分けて踊る
    dance.songs = vec![Song { title, artist, own: true, part: Some("hype".into()), at: vec![] }];
    super::dance_save(app.clone(), dance)?;
    // 曲名は残さない
    practice::note(&app, "再生していた動画を見て、踊りを 1 つ覚えた");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn tone(rate: f64, seconds: f64, hz: f64) -> Vec<f64> {
        (0..(rate * seconds) as usize).map(|n| (std::f64::consts::TAU * hz * n as f64 / rate).sin() * 0.5).collect()
    }

    #[test]
    fn the_tape_gives_back_the_sound_of_the_asked_seconds() {
        let start = Instant::now();
        let mut tape = Tape::new(48_000.0, start);
        // 1 秒ごとに届く：はじめの 2 秒は低い音、次の 2 秒は高い音
        for second in 0..4u64 {
            let hz = if second < 2 { 200.0 } else { 2000.0 };
            tape.hear(&tone(48_000.0, 1.0, hz), start + Duration::from_secs(second + 1));
        }
        let now = start + Duration::from_secs(4);
        let crossings = |samples: &[f32]| samples.windows(2).filter(|w| w[0] <= 0.0 && w[1] > 0.0).count();
        let early = tape.cut(3.5, 2.5, now);
        let late = tape.cut(1.5, 0.5, now);
        assert!((early.len() as i64 - 16_000).abs() <= 2 && (late.len() as i64 - 16_000).abs() <= 2, "{} {}", early.len(), late.len());
        assert!((crossings(&early) as i64 - 200).abs() <= 3, "低い音のところ: {}", crossings(&early));
        assert!((crossings(&late) as i64 - 2000).abs() <= 20, "高い音のところ: {}", crossings(&late));
        // 取っておいた分より前は、あるところまで
        assert!(tape.cut(100.0, 3.0, now).len() <= 16_000 + 2);
        assert!(tape.cut(1.0, 2.0, now).is_empty(), "逆向き");
    }

    #[test]
    fn a_silence_is_kept_as_long_as_it_lasted_and_old_sound_is_dropped() {
        let start = Instant::now();
        let mut tape = Tape::new(16_000.0, start);
        tape.hear(&tone(16_000.0, 1.0, 400.0), start + Duration::from_secs(1));
        // 3 秒黙ってから、また 1 秒鳴る
        tape.hear(&tone(16_000.0, 1.0, 400.0), start + Duration::from_secs(5));
        let now = start + Duration::from_secs(5);
        assert!(tape.cut(3.5, 1.5, now).iter().all(|s| *s == 0.0), "黙っていたところ");
        assert!(tape.cut(4.9, 4.1, now).iter().any(|s| s.abs() > 0.3), "はじめに鳴ったところ");
        // 長く続いても、決めた長さまでしか取っておかない
        for second in 5..90u64 {
            tape.hear(&tone(16_000.0, 1.0, 400.0), start + Duration::from_secs(second + 1));
        }
        assert_eq!(tape.samples.len(), (TAPE_SECONDS * RATE) as usize);
    }

    #[test]
    fn only_a_new_named_song_with_no_dance_is_watched() {
        assert!(wanted("あの曲 踊ってみた", false, false, false, true));
        assert!(!wanted("あの曲 踊ってみた", true, false, false, true), "もう踊りがある");
        assert!(!wanted("あの曲 踊ってみた", false, true, false, true), "使う人が外した");
        assert!(!wanted("あの曲 踊ってみた", false, false, true, true), "前に覚えられなかった");
        assert!(!wanted("あの曲 踊ってみた", false, false, false, false), "もう覚えられない");
        assert!(!wanted("曲", false, false, false, true), "短い名前では、ウィンドウを見分けられない");
    }
}
