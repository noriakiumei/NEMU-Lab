//! 自分から踊りを覚える（用語辞書の「踊りを覚える」、決定 055）：使う人が PC を使っていないあいだに、
//!
//! 1. よく聞く曲にまだ踊りがなければ、テンポの合う踊りを選んで、その曲で踊ることにする
//!    （選ぶのは、アプリに入れてある練習用の踊り `stock-dances.json` と、もう覚えた踊り）
//! 2. `ドキュメント\NEMU\dances\practice\` に置かれた動画・BVH・VMD を、1 つずつ覚える（読むのは画面側。`app/src/dance/`）
//!
//! どのくらい覚えるかは、設定の「自分から覚える」の 5 段階（はじめは「しない」）。インターネットにはつながない。
//! 前に選んだ曲・覚えたファイルは、同じことをくり返さないように、名前ではなく短い数（指紋）だけを残す。

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use super::{folder, put, Dance, Song};

/// 最後の入力からこれだけたったら、使っていないとみなす
const AWAY: Duration = Duration::from_secs(5 * 60);
/// 見る間隔と、1 つ覚えてから次に取りかかるまで
const LOOK: Duration = Duration::from_secs(5);
const REST: Duration = Duration::from_secs(60);
/// 1 つのファイルにかけてよい時間
const FILE_LIMIT: Duration = Duration::from_secs(15 * 60);
/// 読むファイルの大きさの上限（バイト）
const FILE_BYTES: u64 = 300 * 1024 * 1024;
/// 度合いごとの、覚え始める再生回数と、1 日に踊りを付ける曲の数
const PLAYS: [u32; 5] = [u32::MAX, 8, 5, 3, 2];
const PER_DAY: [u32; 5] = [0, 1, 2, 4, 8];
/// テンポがこれより離れた踊りは選ばない（log2。0.25 は約 19%）
const FAR: f64 = 0.25;
/// 残しておく指紋の数
const KEEP: usize = 2000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct State {
    level: usize,
    /// 曲に踊りを付けた日と、その日の数
    day: String,
    count: u32,
    /// 使う人が踊りを外した曲（また付けない）と、もう読んだファイルの指紋
    songs: Vec<String>,
    files: Vec<String>,
    /// 最後にしたこと（設定に出す）
    last: String,
    /// 見て覚える（`watch.rs`）。はじめはしない
    watch: bool,
    /// 流れている曲を、音で聞き分けて、覚えた踊りの曲に足すのをやめる（はじめは、足す）
    deaf: bool,
}

/// 画面側で読んでいる最中のファイル
struct Job {
    name: String,
    print: String,
    since: Instant,
    /// やめるよう頼んだ
    stopping: bool,
    /// 時間がかかりすぎたので、もう読まない（使う人が戻った・スリープしたのでやめたときは、次にまた読む）
    slow: bool,
}

/// 読んでいる最中のファイルを、次の見回りでどうするか
#[derive(Debug, PartialEq)]
enum Next {
    Wait,
    Stop { slow: bool },
    GiveUp { slow: bool },
}

/// `spent` は、読み始めて（やめるよう頼んだあとは、頼んで）からの時間。`slept` は、PC がスリープしていた
fn next(stopping: bool, slow: bool, spent: Duration, away: bool, slept: bool) -> Next {
    match stopping {
        false if !away || slept => Next::Stop { slow: false },
        false if spent > FILE_LIMIT => Next::Stop { slow: true },
        true if spent > REST && !slept => Next::GiveUp { slow },
        _ => Next::Wait,
    }
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
static JOB: Mutex<Option<Job>> = Mutex::new(None);
/// 使う人が、いま PC を使っていないか（`start` の見回りが書く）
static AWAY_NOW: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// 残すのに失敗したファイル。アプリを起動し直すまで、もう読まない（同じ失敗をくり返さない）
static FAILED: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn with<T>(app: &AppHandle, work: impl FnOnce(&mut State) -> T) -> T {
    let path = app.path().app_data_dir().ok().map(|d| d.join("dance-practice.json"));
    let mut slot = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = slot.get_or_insert_with(|| {
        path.as_ref().and_then(|p| std::fs::read_to_string(p).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    });
    let before = state.clone();
    let out = work(state);
    for list in [&mut state.songs, &mut state.files] {
        let extra = list.len().saturating_sub(KEEP);
        list.drain(..extra);
    }
    if *state != before {
        let saved = path.ok_or_else(|| "フォルダが見つからない".to_string()).and_then(|p| {
            if let Some(dir) = p.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            let text = serde_json::to_vec(state).map_err(|e| e.to_string())?;
            crate::folder::write_atomic(&p, &text).map_err(|e| e.to_string())
        });
        if let Err(e) = saved {
            eprintln!("踊りの練習の設定を残せなかった: {e}");
        }
    }
    out
}

fn job() -> std::sync::MutexGuard<'static, Option<Job>> {
    JOB.lock().unwrap_or_else(|e| e.into_inner())
}

fn failed() -> std::sync::MutexGuard<'static, Vec<String>> {
    FAILED.lock().unwrap_or_else(|e| e.into_inner())
}

/// 指紋（FNV-1a）。元の名前には戻せない短い数
fn print(parts: &[&str]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in parts.iter().flat_map(|p| p.bytes().chain([0])) {
        h = (h ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3);
    }
    format!("{h:016x}")
}

/// 使う人が、PC を使っていないか（最後の入力から 5 分）。見て覚えた踊りを解き直してよいかを決める（`notes.rs`）
pub(super) fn away() -> bool {
    AWAY_NOW.load(std::sync::atomic::Ordering::Relaxed)
}

/// 「見て覚える」をするか
pub(super) fn watching(app: &AppHandle) -> bool {
    with(app, |s| s.watch)
}

pub(super) fn set_watching(app: &AppHandle, on: bool) {
    with(app, |s| s.watch = on);
}

/// 流れている曲を、音で聞き分けて、覚えた踊りの曲に足すか
pub(super) fn hearing(app: &AppHandle) -> bool {
    with(app, |s| !s.deaf)
}

pub(super) fn set_hearing(app: &AppHandle, on: bool) {
    with(app, |s| s.deaf = !on);
}

/// この曲は、使う人が踊りを外したか
pub(super) fn is_declined(app: &AppHandle, title: &str, artist: &str) -> bool {
    let mark = print(&[title, artist]);
    with(app, |s| s.songs.contains(&mark))
}

/// 最後にしたことを残す（設定に出す。曲名は入れない）
pub(super) fn note(app: &AppHandle, what: &str) {
    with(app, |s| s.last = format!("{} {what}", chrono::Local::now().format("%m/%d %H:%M")));
}

/// 使う人が踊りを外した曲を覚えておく（曲名は残さない）
pub fn declined(app: &AppHandle, songs: &[Song]) {
    if !songs.is_empty() {
        with(app, |s| {
            for song in songs {
                let mark = print(&[&song.title, &song.artist]);
                if !s.songs.contains(&mark) {
                    s.songs.push(mark);
                }
            }
        });
    }
}

/// 聞いた曲
pub struct Played {
    pub title: String,
    pub artist: String,
    pub plays: u32,
    pub bpm: f64,
}

/// 次に踊りを付ける曲：決めた回数より多く聞いて、まだ踊りのない曲のうち、いちばん聞いたもの
fn next_song<'a>(played: &'a [Played], dances: &[Dance], state: &State) -> Option<&'a Played> {
    let needed = PLAYS[state.level.min(4)];
    played
        .iter()
        .filter(|s| s.plays >= needed && s.bpm >= 30.0)
        .filter(|s| !dances.iter().any(|d| d.songs.iter().any(|x| x.title == s.title && x.artist == s.artist)))
        .filter(|s| !state.songs.contains(&print(&[&s.title, &s.artist])))
        .max_by_key(|s| s.plays)
}

fn bpm_of(dance: &Dance) -> f64 {
    dance.rest.get("bpm").and_then(serde_json::Value::as_f64).unwrap_or(0.0)
}

/// テンポの合う踊りを選ぶ。半分・倍の速さで踊ってもよい（`dance.ts` の `danceRate` と同じ）。もう多くの曲で踊っているものは後回し
fn choose(stock: &[Dance], learned: &[Dance], bpm: f64) -> Option<Dance> {
    let off = |d: &Dance| {
        let own = bpm_of(d);
        [(1.0, 0.0), (0.5, 0.1), (2.0, 0.1)].iter().map(|(rate, more)| (bpm * rate / own).log2().abs() + more).fold(f64::INFINITY, f64::min)
    };
    let near = |d: &Dance| [1.0, 0.5, 2.0].iter().any(|rate| (bpm * rate / bpm_of(d)).log2().abs() <= FAR);
    // テンポがはっきり読めなかったもの（と、前の版で「どの曲でも」をオフにしたもの）は、使う人が曲を選ぶまで使わない
    let usable = |d: &&Dance| !d.songs.is_empty() || (d.rest.get("unsure") != Some(&true.into()) && d.rest.get("any") != Some(&false.into()));
    // 音の特徴のある踊り（動画から覚えた、その曲の振り付け）は、ほかの曲には付けない。その曲のサビの振り付けを、違う曲でフルで踊ることになる
    let general = |d: &&Dance| d.rest.get("sound").is_none();
    learned
        .iter()
        .filter(usable)
        .filter(general)
        .chain(stock.iter().filter(|s| !learned.iter().any(|l| l.id == s.id)))
        .filter(|d| bpm_of(d) > 0.0 && near(d))
        .min_by(|a, b| {
            let score = |d: &Dance| off(d) + 0.05 * d.songs.len() as f64;
            score(a).total_cmp(&score(b))
        })
        .cloned()
}

fn stock() -> Vec<Dance> {
    serde_json::from_str(include_str!("../../../src/dance/stock-dances.json")).unwrap_or_default()
}

/// よく聞く曲 1 つに、踊りを付ける。付けたら true
fn learn_song(app: &AppHandle) -> bool {
    let today = chrono::Local::now().format("%Y-%m-%d").to_string();
    let state = with(app, |s| {
        if s.day != today {
            (s.day, s.count) = (today, 0);
        }
        s.clone()
    });
    if state.count >= PER_DAY[state.level.min(4)] {
        return false;
    }
    let played = crate::music::played();
    let found = super::with(|dances| {
        let song = next_song(&played, dances, &state)?;
        let mut dance = choose(&stock(), dances, song.bpm)?;
        dance.songs.push(Song { title: song.title.clone(), artist: song.artist.clone(), own: true, part: None, at: vec![], each: vec![] });
        let mut next = dances.clone();
        put(&mut next, dance.clone());
        if next.len() > super::MAX_DANCES {
            return None;
        }
        if let Err(e) = super::write(&folder(), &dance) {
            eprintln!("覚えた踊りを残せなかった: {e}");
            return None;
        }
        *dances = next;
        super::tell(app, dances);
        Some(dance)
    });
    let Some(dance) = found else { return false };
    let name = dance.rest.get("name").and_then(|n| n.as_str()).unwrap_or("踊り").to_string();
    with(app, |s| {
        s.count += 1;
        // 曲名は、ここには残さない（「忘れて」で消す場所を増やさない）
        s.last = format!("{} よく聞く曲で「{name}」を踊れるようになった", chrono::Local::now().format("%m/%d %H:%M"));
    });
    true
}

fn practice_folder() -> PathBuf {
    folder().join("practice")
}

fn readable(name: &str) -> bool {
    Path::new(name).extension().and_then(|e| e.to_str()).is_some_and(|e| ["bvh", "vmd", "mp4", "webm"].contains(&e.to_ascii_lowercase().as_str()))
}

/// 練習のフォルダの、まだ読んでいないファイル
fn next_file(dir: &Path, done: &[String]) -> Option<(String, String)> {
    let mut files: Vec<(String, String)> = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().into_string().ok().filter(|n| readable(n))?;
            let meta = e.metadata().ok().filter(|m| m.is_file() && m.len() <= FILE_BYTES)?;
            let changed = meta.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
            let mark = print(&[&name, &meta.len().to_string(), &changed.to_string()]);
            Some((name, mark))
        })
        .filter(|(_, mark)| !done.contains(mark))
        .collect();
    files.sort();
    files.into_iter().next()
}

/// 使っていないあいだだけ練習する
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        let mut input = crate::typing::last_input();
        let mut quiet = Instant::now();
        let mut rested = Instant::now();
        let mut looked = Instant::now();
        loop {
            std::thread::sleep(LOOK);
            // 見回りの間がとても空いたのは、PC がスリープしていたから
            let slept = looked.elapsed() > LOOK * 6;
            looked = Instant::now();
            let now = crate::typing::last_input();
            if now.is_none() || now != input || slept {
                input = now;
                quiet = Instant::now();
            }
            let away = quiet.elapsed() >= AWAY;
            AWAY_NOW.store(away, std::sync::atomic::Ordering::Relaxed);
            {
                let mut job = job();
                if let Some(now) = job.as_mut() {
                    rested = Instant::now();
                    match next(now.stopping, now.slow, now.since.elapsed(), away, slept) {
                        Next::Wait => {}
                        Next::Stop { slow } => {
                            (now.stopping, now.slow, now.since) = (true, slow, Instant::now());
                            let _ = app.emit_to("main", "dance-practice-stop", ());
                        }
                        // 画面側から返事がなくても、いつまでも待たない
                        Next::GiveUp { slow } => {
                            let mark = now.print.clone();
                            *job = None;
                            drop(job);
                            if slow {
                                with(&app, |s| s.files.push(mark));
                            }
                        }
                    }
                    continue;
                }
            }
            if !away || rested.elapsed() < REST {
                continue;
            }
            let state = with(&app, |s| s.clone());
            if state.level == 0 {
                continue;
            }
            rested = Instant::now();
            // 覚えられる数いっぱいなら、読み始めない
            let room = super::with(|dances| dances.len() < super::MAX_DANCES);
            let done = [state.files, failed().clone()].concat();
            if let Some((name, print)) = next_file(&practice_folder(), &done).filter(|_| room) {
                *job() = Some(Job { name: name.clone(), print, since: Instant::now(), stopping: false, slow: false });
                if app.emit_to("main", "dance-practice", &name).is_err() {
                    *job() = None;
                }
            } else {
                learn_song(&app);
            }
        }
    });
}

// ---- 画面から呼ぶコマンド ----

#[derive(Serialize)]
pub struct Learning {
    level: usize,
    last: String,
}

/// 「自分から覚える」の度合いと、最後にしたこと
#[tauri::command(async)]
pub fn dance_learning(app: AppHandle) -> Learning {
    with(&app, |s| Learning { level: s.level.min(4), last: s.last.clone() })
}

/// 度合いを変える（0 しない 〜 4 どんどん）
#[tauri::command(async)]
pub fn dance_learning_set(app: AppHandle, level: usize) -> Result<(), String> {
    if level > 4 {
        return Err("度合いは 0〜4".into());
    }
    with(&app, |s| s.level = level);
    if level == 0 {
        if let Some(now) = job().as_mut() {
            (now.stopping, now.since) = (true, Instant::now());
            let _ = app.emit_to("main", "dance-practice-stop", ());
        }
    }
    Ok(())
}

/// 練習のフォルダを開く（なければ作る）
#[tauri::command(async)]
pub fn dance_practice_open() -> Result<(), String> {
    let dir = practice_folder();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    std::process::Command::new("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// いま読むよう頼んだファイルの中身。ほかのファイルは渡さない
#[tauri::command(async)]
pub fn dance_practice_read(name: String) -> Result<tauri::ipc::Response, String> {
    if job().as_ref().is_none_or(|j| j.name != name) {
        return Err("頼んでいないファイル".into());
    }
    std::fs::read(practice_folder().join(name)).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
}

/// 読み終えた知らせ。dance がなければ、覚えられなかった（stopped は、とちゅうでやめた）。unsure は、テンポがはっきり読めなかった
#[tauri::command(async)]
pub fn dance_practice_done(app: AppHandle, name: String, dance: Option<Dance>, stopped: bool, unsure: bool) -> Result<(), String> {
    let Some(done) = job().take_if(|j| j.name == name) else { return Err("頼んでいないファイル".into()) };
    // ファイルの名前は曲名のことが多いので、ここには残さない
    let what = match dance {
        Some(dance) => {
            if let Err(e) = super::dance_save(app.clone(), dance) {
                failed().push(done.print);
                return Err(e);
            }
            if unsure { "練習のフォルダから 1 つ覚えた（テンポがはっきり読めなかったので、曲を選ぶと踊る）" } else { "練習のフォルダから 1 つ覚えた" }
        }
        // やめただけのものは、次に使っていないときに、もう一度読む
        None if stopped && !done.slow => return Ok(()),
        None => "練習のフォルダに、覚えられないファイルがあった",
    };
    with(&app, |s| {
        s.files.push(done.print);
        s.last = format!("{} {what}", chrono::Local::now().format("%m/%d %H:%M"));
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn played(title: &str, plays: u32, bpm: f64) -> Played {
        Played { title: title.into(), artist: String::new(), plays, bpm }
    }

    #[test]
    fn stock_dances_are_readable_and_say_where_they_came_from() {
        let all = stock();
        assert!(all.len() >= 8);
        for d in &all {
            assert!(super::super::valid(&d.id), "{}", d.id);
            assert!(bpm_of(d) > 0.0);
            assert!(d.rest["source"].as_str().unwrap().contains("CMU"));
        }
    }

    #[test]
    fn picks_the_most_played_song_that_has_no_dance() {
        let songs = [played("a", 4, 120.0), played("b", 9, 120.0), played("c", 20, 0.0), played("d", 6, 100.0)];
        let mut state = State { level: 2, ..State::default() };
        assert_eq!(next_song(&songs, &[], &state).unwrap().title, "b");
        let mut dance = stock().remove(0);
        dance.songs.push(Song { title: "b".into(), artist: String::new(), own: false, part: None, at: vec![], each: vec![] });
        assert_eq!(next_song(&songs, &[dance], &state).unwrap().title, "d");
        // 使う人が踊りを外した曲に、また付けない
        state.songs = vec![print(&["b", ""]), print(&["d", ""])];
        assert!(next_song(&songs, &[], &state).is_none());
        // 度合いが低いほど、多く聞くまで待つ。「しない」では選ばない
        assert_eq!(next_song(&songs, &[], &State { level: 4, songs: state.songs.clone(), ..State::default() }).unwrap().title, "a");
        assert!(next_song(&songs, &[], &State::default()).is_none());
    }

    #[test]
    fn sleeping_or_coming_back_only_puts_a_file_off() {
        let (short, long) = (Duration::from_secs(30), FILE_LIMIT + LOOK);
        assert_eq!(next(false, false, short, true, false), Next::Wait);
        // 使う人が戻った・スリープした：やめるだけで、次にまた読む。スリープで時間が飛んでいても同じ
        assert_eq!(next(false, false, short, false, false), Next::Stop { slow: false });
        assert_eq!(next(false, false, long, true, true), Next::Stop { slow: false });
        assert_eq!(next(true, false, short, false, false), Next::Wait);
        assert_eq!(next(true, false, long, true, true), Next::Wait);
        assert_eq!(next(true, false, REST + LOOK, true, false), Next::GiveUp { slow: false });
        // 起きたまま時間がかかりすぎた：もう読まない
        assert_eq!(next(false, false, long, true, false), Next::Stop { slow: true });
        assert_eq!(next(true, true, REST + LOOK, true, false), Next::GiveUp { slow: true });
    }

    #[test]
    fn a_dance_with_an_unclear_tempo_is_not_chosen() {
        let mut dance = stock().remove(0);
        dance.id = "dance-x".into();
        assert!(choose(&[], std::slice::from_ref(&dance), bpm_of(&dance)).is_some());
        dance.rest.insert("unsure".into(), true.into());
        assert!(choose(&[], std::slice::from_ref(&dance), bpm_of(&dance)).is_none());
    }

    #[test]
    fn chooses_a_dance_near_the_tempo() {
        let all = stock();
        for bpm in [76.0, 98.0, 129.0, 160.0] {
            let d = choose(&all, &[], bpm).unwrap();
            assert!((bpm_of(&d) / bpm).log2().abs() < 0.1, "{bpm} に {}", bpm_of(&d));
        }
        // もう何曲も踊っているものより、ほかの近い踊りを選ぶ
        let mut busy = choose(&all, &[], 99.0).unwrap();
        busy.songs = (0..6).map(|i| Song { title: i.to_string(), artist: String::new(), own: true, part: None, at: vec![], each: vec![] }).collect();
        assert_ne!(choose(&all, std::slice::from_ref(&busy), 99.0).unwrap().id, busy.id);
        // その曲の振り付けとして覚えた踊り（音の特徴がある）は、テンポがぴったりでも、ほかの曲には付けない
        let mut chorus = all[0].clone();
        chorus.id = "watch-a".into();
        chorus.rest.insert("bpm".into(), 137.0.into());
        chorus.rest.insert("sound".into(), serde_json::json!({ "version": 1 }));
        assert_ne!(choose(&all, std::slice::from_ref(&chorus), 137.0).map(|d| d.id), Some("watch-a".to_string()));
        chorus.rest.remove("sound");
        assert_eq!(choose(&all, std::slice::from_ref(&chorus), 137.0).map(|d| d.id), Some("watch-a".to_string()));
    }

    #[test]
    fn reads_only_new_dance_files_in_the_folder() {
        let dir = std::env::temp_dir().join(format!("nemu-practice-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["b.VMD", "a.bvh", "memo.txt"] {
            std::fs::write(dir.join(name), name).unwrap();
        }
        let (first, mark) = next_file(&dir, &[]).unwrap();
        assert_eq!(first, "a.bvh");
        let (second, other) = next_file(&dir, std::slice::from_ref(&mark)).unwrap();
        assert_eq!(second, "b.VMD");
        assert!(next_file(&dir, &[mark, other]).is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
