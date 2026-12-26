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
use crate::music::print::{Resample, Sound, RATE};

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
/// 見て覚えた踊りの id のはじめと、その数の上限（話している動画などを踊りと取り違えても、ほかの踊りの置き場をふさがない）
const WATCHED: &str = "watch-";
const MAX_WATCHED: usize = 40;
/// 画面側へ返す、終わりの理由（`app/src/dance/watch.ts` と合わせる）：使う人が切った・ここまで・この 1 枚は撮れなかった
const OFF: &str = "off";
const END: &str = "end";
const SKIP: &str = "skip";
/// 覚えられなかった曲を、アプリを閉じるまで試し直さない数の上限
const MAX_TRIED: usize = 500;
/// 1 つの踊りに合わせる動画の数と、結びつける動画の名前の数の上限
const MAX_SEEN: u64 = 8;
const MAX_NAMES: usize = 8;

/// PC から出ている音の、直近の分（`RATE` の細かさ）。いちばん新しい音が、`at` に鳴った
struct Tape {
    rate: f64,
    resample: Resample,
    samples: VecDeque<f32>,
    at: Instant,
    /// 取り始めた時刻
    since: Instant,
}

impl Tape {
    fn new(rate: f64, at: Instant) -> Self {
        Self { rate, resample: Resample::new(rate), samples: VecDeque::new(), at, since: at }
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

    /// `from` 秒前から `to` 秒前まで（`now` から数えて）の音。取っておいた分より前は、無音で埋める（長さと時刻を変えない）
    fn cut(&self, from: f64, to: f64, now: Instant) -> Vec<f32> {
        let late = now.duration_since(self.at).as_secs_f64();
        // いちばん新しい音から、何個前か
        let back = |seconds: f64| ((seconds - late) * RATE).round() as i64;
        let (first, last) = (back(from), back(to).max(0));
        let have = self.samples.len() as i64;
        (last..first).rev().map(|k| if k < have { self.samples[(have - 1 - k) as usize] } else { 0.0 }).collect()
    }
}

static TAPING: AtomicBool = AtomicBool::new(false);
static TAPE: Mutex<Option<Tape>> = Mutex::new(None);

/// 音を取っておく最中か（曲を聞く係 `music/mod.rs` が、音を渡すかどうかを決める）
pub fn taping() -> bool {
    TAPING.load(Ordering::Relaxed)
}

/// 動画を見て覚えている最中か（見始めてから、読み終えて踊りを残すまで）。そのあいだは、流れている曲を、音でほかの踊りに結びつけない
/// （先に結びつくと、いま覚えている踊りが「もう踊りのある曲」として捨てられる）
pub fn busy() -> bool {
    session().is_some()
}

/// 曲を聞く係から、届いた音（左右を混ぜたもの）を受け取る
pub fn hear(rate: f64, samples: &[f64]) {
    let now = Instant::now();
    let mut tape = TAPE.lock().unwrap_or_else(|e| e.into_inner());
    // 見終えた・画面側が止まったまま長くたったら、取るのをやめて手放す
    if !taping() || tape.as_ref().is_some_and(|t| now.duration_since(t.since).as_secs_f64() > MAX_SECONDS + STALE) {
        TAPING.store(false, Ordering::Relaxed);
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

/// 見るのをやめる。取っておいた音も手放す
fn close(session: &mut Option<Session>) -> Option<Session> {
    TAPING.store(false, Ordering::Relaxed);
    *TAPE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    session.take()
}

/// この曲を見始めてよいか（OS には触らない）。`has_dance` は、もう踊りがある。`tried` は、前に見て覚えられなかった
fn wanted(title: &str, has_dance: bool, declined: bool, tried: bool, room: bool) -> bool {
    title.chars().count() >= MIN_NAME && !has_dance && !declined && !tried && room
}

/// 見て覚えた踊りを、まだ増やせるか
fn room(dances: &[Dance]) -> bool {
    dances.len() < super::MAX_DANCES && dances.iter().filter(|d| d.id.starts_with(WATCHED)).count() < MAX_WATCHED
}

/// 見ている最中に、次の画像を撮らずに終わる理由（OS には触らない）。`off` は、使う人が切った（画面側は、撮った画像をすぐ捨てる）
fn stop(on: bool, same_song: bool, seconds: f64) -> Option<&'static str> {
    if !on {
        Some(OFF)
    } else if !same_song || seconds >= MAX_SECONDS {
        Some(END)
    } else {
        None
    }
}

/// 見終えた踊りを、その曲に結びつける。画面側の言う曲は使わない。見ているあいだに踊りが付いた曲・使う人が外した曲なら None。
/// `kept` は、同じ id の、前に見て覚えた踊りの曲（同じ曲の別の動画を見て、合わせた踊り。決定 062 の追記）。その曲はそのままにして、いまの動画の名前を足す
fn bind(mut dance: Dance, title: String, artist: String, has_dance: bool, declined: bool, kept: Option<Vec<Song>>) -> Option<Dance> {
    if has_dance || declined || !dance.id.starts_with(WATCHED) {
        return None;
    }
    // 音の特徴で、見たところを聞き分けて踊る
    let song = Song { title, artist, own: true, part: Some("hype".into()), at: vec![], each: vec![] };
    dance.songs = kept.unwrap_or_default();
    if dance.songs.len() < MAX_NAMES {
        dance.songs.push(song);
    }
    Some(dance)
}

/// 前に見て覚えた踊りのうち、まだ合わせられるものの、id と音の特徴
fn heard(dances: &[Dance]) -> Vec<(String, Sound)> {
    let sound = |d: &Dance| serde_json::from_value::<Sound>(d.rest.get("sound")?.clone()).ok().filter(Sound::valid);
    dances.iter().filter(|d| d.id.starts_with(WATCHED) && seen(d) < MAX_SEEN).filter_map(|d| Some((d.id.clone(), sound(d)?))).collect()
}

/// `heard` のうち、音の特徴が `sound` と同じ曲の同じ所を含むものの id と、時刻のずれ（`print::shift`）。
/// 同じ曲に、振り付けの違う踊りがいくつかあることもあるので、全部返す
fn like(sound: &Sound, heard: &[(String, Sound)]) -> Vec<(String, f64)> {
    heard.iter().filter_map(|(id, kept)| Some((id.clone(), crate::music::print::shift(sound, kept)?))).collect()
}

/// 踊りに合わせてある動画の数
fn seen(dance: &Dance) -> u64 {
    dance.rest.get("seen").and_then(serde_json::Value::as_u64).unwrap_or(1)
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
        return Err(END.into());
    }
    crate::screen::song_window::shot(hwnd, SIDE).map_err(|_| SKIP.to_string())
}

#[cfg(not(windows))]
fn shot(_hwnd: isize, _title: &str) -> Result<Vec<u8>, String> {
    Err(END.into())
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
    // NEMU. がテンポだけで付けた踊りは、「もう踊りがある」に数えない（その曲の振り付けを見て覚えたら、置きかえる）
    let has_dance = super::for_song(&song.1, &song.2).is_some_and(|(_, song)| !song.guessed());
    let room = super::with(|dances| room(dances));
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
/// Err は、終わりの理由：`off`（使う人が切った・見ていない）、`end`（曲が替わった・止まった・ウィンドウが見えなくなった・長さの上限まで見た）、
/// `skip`（この 1 枚は撮れなかった。続けてよい）
#[tauri::command(async)]
pub fn dance_watch_frame(app: AppHandle) -> Result<tauri::ipc::Response, String> {
    let (hwnd, title, since, same_song) = {
        let session = session();
        let Some(now) = session.as_ref() else { return Err(OFF.into()) };
        let same_song = *NOW.lock().unwrap_or_else(|e| e.into_inner()) == Some(now.song.clone());
        (now.hwnd, now.song.1.clone(), now.since, same_song)
    };
    let at = since.elapsed().as_secs_f64();
    if let Some(why) = stop(practice::watching(&app), same_song, at) {
        return Err(why.into());
    }
    let jpeg = shot(hwnd, &title)?;
    // 撮るのにかかった時間のまん中を、この画像の時刻にする
    let at = (at + since.elapsed().as_secs_f64()) / 2.0;
    let mut bytes = Vec::with_capacity(8 + jpeg.len());
    bytes.extend_from_slice(&at.to_le_bytes());
    bytes.extend_from_slice(&jpeg);
    Ok(tauri::ipc::Response::new(bytes))
}

/// まだ見ている最中か（使う人が切ったら false。画面側は、人の動きを読んでいる途中でもやめる）
#[tauri::command(async)]
pub fn dance_watch_alive(app: AppHandle) -> bool {
    practice::watching(&app) && session().is_some()
}

/// 見始めてから `to` 秒目までの、PC から出ていた音（16 kHz。f32 を小さい桁から並べたもの）。撮り終えたら、すぐ呼ぶ。
/// 渡したら、取っておいた音は手放して、取るのもやめる
#[tauri::command(async)]
pub fn dance_watch_sound(to: f64) -> Result<tauri::ipc::Response, String> {
    let since = session().as_ref().map(|s| s.since).ok_or("見ていない")?;
    if !(to.is_finite() && to > 0.0 && to <= MAX_SECONDS + 1.0) {
        return Err("秒数が正しくない".into());
    }
    let now = Instant::now();
    let passed = now.duration_since(since).as_secs_f64();
    TAPING.store(false, Ordering::Relaxed);
    let tape = TAPE.lock().unwrap_or_else(|e| e.into_inner()).take();
    let samples = tape.map(|t| t.cut(passed, passed - to, now)).unwrap_or_default();
    Ok(tauri::ipc::Response::new(samples.iter().flat_map(|s| s.to_le_bytes()).collect::<Vec<u8>>()))
}

/// いま覚えた踊りの音の特徴が、前に見て覚えた踊りと同じ曲の同じ所なら、その踊りと、時刻のずれ（秒。いまの踊りの時刻に足すと、前の踊りの時刻）を返す。
/// 画面側が、2 つを合わせる（決定 062 の追記）。なければ空
#[tauri::command(async)]
pub fn dance_watch_like(sound: Sound) -> Vec<(Dance, f64)> {
    if !sound.valid() {
        return Vec::new();
    }
    // 照らし合わせは重いので、踊りの置き場を止めたままにしない。音の特徴だけ写して、外で比べる
    let heard = super::with(|dances| heard(dances));
    let found = like(&sound, &heard);
    super::with(|dances| found.into_iter().filter_map(|(id, shift)| Some((dances.iter().find(|d| d.id == id)?.clone(), shift))).collect())
}

/// 見終えた知らせ。dance があれば、見ていた曲のサビとして覚える。なければ、覚えられなかった。
/// `again` は、また見てよい（すぐ止まった・撮れなかっただけ）。そうでなければ、アプリを閉じるまで見直さない
#[tauri::command(async)]
pub fn dance_watch_done(app: AppHandle, dance: Option<Dance>, again: bool, take: Option<serde_json::Value>, solver: Option<u32>) -> Result<(), String> {
    let Some(done) = close(&mut session()) else { return Err("見ていない".into()) };
    let (title, artist) = (crate::music::plain(&done.song.1), crate::music::plain(&done.song.2));
    let Some(dance) = dance else {
        let mut tried = TRIED.lock().unwrap_or_else(|e| e.into_inner());
        if !again && tried.len() < MAX_TRIED {
            tried.push((title, artist));
        }
        return Ok(());
    };
    // 見ているあいだに、この曲に踊りが付いた・使う人が外したなら、残さない
    let has_dance = super::for_song(&done.song.1, &done.song.2).is_some_and(|(_, song)| !song.guessed());
    let declined = practice::is_declined(&app, &title, &artist);
    // 前に見て覚えた踊りと同じ id なら、同じ曲の別の動画を合わせたもの。その曲を引き継ぐ
    let kept = super::with(|dances| dances.iter().find(|d| d.id == dance.id && d.id.starts_with(WATCHED)).map(|d| d.songs.clone()));
    let merged = kept.is_some();
    let Some(dance) = bind(dance, title, artist, has_dance, declined, kept) else { return Ok(()) };
    let id = dance.id.clone();
    super::dance_save(app.clone(), dance)?;
    // 読み取った関節の点だけを残す（画像も音も入っていない）。使っていない時に、ここから解き直す
    if let Some((take, solver)) = take.zip(solver) {
        super::notes::keep(&id, take, solver, merged);
    }
    // 曲名は残さない
    practice::note(&app, if merged { "同じ曲の別の動画を見て、前に覚えた踊りを直した" } else { "再生していた動画を見て、踊りを 1 つ覚えた" });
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
        // 取っておいた分より前は、無音で埋める（長さと時刻は変えない）
        let long = tape.cut(6.0, 3.0, now);
        assert_eq!(long.len(), 48_000);
        assert!(long[..30_000].iter().all(|s| *s == 0.0) && long[40_000..].iter().any(|s| s.abs() > 0.3));
        assert!(tape.cut(1.0, 2.0, now).is_empty(), "逆向き");
        // あとから頼んでも（音が届かなくなってから 40 秒たっても）、同じ区間が同じ長さで返る
        let later = now + Duration::from_secs(40);
        let again = tape.cut(41.5, 40.5, later);
        assert_eq!(again.len(), late.len());
        assert!((crossings(&again) as i64 - 2000).abs() <= 20);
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

    fn dance(id: &str) -> Dance {
        serde_json::from_value(serde_json::json!({ "id": id, "name": "踊り", "songs": [{ "title": "画面側が言う曲", "artist": "" }] })).unwrap()
    }

    #[test]
    fn watching_ends_when_switched_off_or_the_song_changes_or_it_is_long_enough() {
        assert_eq!(stop(true, true, 10.0), None);
        assert_eq!(stop(false, true, 10.0), Some(OFF), "切ったら、すぐやめる");
        assert_eq!(stop(true, false, 10.0), Some(END), "曲が替わった");
        assert_eq!(stop(true, true, MAX_SECONDS), Some(END));
        assert_eq!(stop(false, false, MAX_SECONDS), Some(OFF), "切ったほうが先");
    }

    #[test]
    fn the_song_of_a_watched_dance_is_decided_here() {
        let bound = bind(dance("watch-a"), "見ていた曲".into(), "歌う人".into(), false, false, None).expect("残す");
        assert_eq!(bound.songs, [Song { title: "見ていた曲".into(), artist: "歌う人".into(), own: true, part: Some("hype".into()), at: vec![], each: vec![] }]);
        assert_eq!(bind(dance("watch-a"), "見ていた曲".into(), String::new(), true, false, None), None, "見ているあいだに踊りが付いた");
        assert_eq!(bind(dance("watch-a"), "見ていた曲".into(), String::new(), false, true, None), None, "使う人が外した");
        assert_eq!(bind(dance("dance-a"), "見ていた曲".into(), String::new(), false, false, None), None, "見て覚えた踊りではない");
        // 同じ曲の別の動画を合わせた踊り：前の動画の名前を残して、いまの動画の名前を足す（画面側の言う曲は使わない）
        let merged = bind(dance("watch-a"), "別の人の動画".into(), String::new(), false, false, Some(bound.songs.clone())).expect("残す");
        assert_eq!(merged.songs.iter().map(|s| s.title.as_str()).collect::<Vec<_>>(), ["見ていた曲", "別の人の動画"]);
        let full: Vec<Song> = (0..MAX_NAMES).map(|i| Song { title: format!("動画 {i}"), ..bound.songs[0].clone() }).collect();
        assert_eq!(bind(dance("watch-a"), "9 本め".into(), String::new(), false, false, Some(full)).expect("残す").songs.len(), MAX_NAMES);
    }

    #[test]
    fn a_watched_dance_with_the_same_sound_is_found_until_it_has_seen_enough() {
        // 曲ごとに違う、でたらめな音の特徴（12 秒ぶん）
        let sound = |seed: u64| -> Sound {
            let mut s = seed;
            let mut next = move || {
                s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                ((s >> 33) % 41) as i8 - 20
            };
            Sound { version: 1, start: 0.0, frames: (0..240).map(|_| (0..16).map(|_| next()).collect()).collect() }
        };
        let with = |id: &str, seed: u64, seen: u64| -> Dance { serde_json::from_value(serde_json::json!({ "id": id, "name": "踊り", "sound": sound(seed), "seen": seen })).unwrap() };
        let dances = vec![with("dance-a", 3, 1), with("watch-a", 4, 1), with("watch-b", 3, 1), with("watch-c", 3, 2), with("watch-d", 3, MAX_SEEN)];
        let heard = heard(&dances);
        assert_eq!(heard.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["watch-a", "watch-b", "watch-c"], "使う人が覚えさせた踊り（dance-）と、もう十分に見た踊りには、合わせない");
        // 同じ曲に、振り付けの違う踊りが 2 つある。どちらも返す
        let found = like(&sound(3), &heard);
        assert_eq!(found.iter().map(|(id, _)| id.as_str()).collect::<Vec<_>>(), ["watch-b", "watch-c"]);
        assert!(found.iter().all(|(_, shift)| shift.abs() < 0.06));
        assert!(like(&sound(5), &heard).is_empty(), "別の曲");
    }

    #[test]
    fn watched_dances_do_not_fill_the_shelf() {
        let mut dances: Vec<Dance> = (0..MAX_WATCHED - 1).map(|i| dance(&format!("watch-{i}"))).collect();
        dances.push(dance("dance-a"));
        assert!(room(&dances));
        dances.push(dance("watch-last"));
        assert!(!room(&dances));
    }
}
