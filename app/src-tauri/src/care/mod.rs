//! PC の手入れ（設定の「PC の手入れ」）：使っていないバックグラウンドプロセスを閉じる・ストレージの使用配分を見せる・Rust のビルドを片づける。
//!
//! 3 つとも設定のスイッチで別々にオン・オフする（はじめはオフ）。オフのあいだは、画面からも AI からも動かない。
//! スイッチと前回の片づけの結果は、アプリのデータのフォルダの `care-settings.json` に残す。
//!
//! - 閉じるもの・消すものは、使う人が画面で選ぶ。AI に頼んだときも、フルアクセスモードかどうかに関係なく、閉じる前に名前を出して聞く
//!   （使っていないかどうかは推測なので）
//! - 自動で消すのは、ビルドの片づけをオンにしたときの、決めた日数より長く使っていないビルドだけ

mod builds;
pub(crate) mod process;
mod storage;

pub use storage::drives;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::messages::AgentState;

/// 起動してから最初の片づけまで（起動の重なりを避ける）と、そのあとの間隔
const FIRST_CLEAN: Duration = Duration::from_secs(5 * 60);
const CLEAN_EVERY: Duration = Duration::from_secs(24 * 60 * 60);
/// 使用配分に名前を出す、いちばん小さいフォルダ
const SMALL: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    processes: bool,
    storage: bool,
    builds: bool,
    /// 自動で消すのは、最後に使ってからこの日数が過ぎたビルド
    keep_days: u64,
    last_clean: Option<Cleaned>,
}

impl Default for Settings {
    fn default() -> Self {
        Self { processes: false, storage: false, builds: false, keep_days: 3, last_clean: None }
    }
}

/// 自動の片づけの結果
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cleaned {
    /// 1970 年からの秒
    at: i64,
    count: usize,
    bytes: u64,
}

static SETTINGS: Mutex<Option<Settings>> = Mutex::new(None);
/// 使用配分を数えている最中か・止めるか・数えたファイルの数
static SCANNING: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
static FILES: AtomicU64 = AtomicU64::new(0);

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("care-settings.json"))
}

fn settings(app: &AppHandle) -> Settings {
    let mut slot = SETTINGS.lock().unwrap_or_else(|e| e.into_inner());
    slot.get_or_insert_with(|| {
        file(app).and_then(|f| std::fs::read_to_string(f).ok()).and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
    })
    .clone()
}

/// 設定を変えてファイルに残す。残せなければ変えない
fn change(app: &AppHandle, edit: impl FnOnce(&mut Settings)) -> Result<Settings, String> {
    let mut next = settings(app);
    let mut slot = SETTINGS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(now) = slot.as_ref() {
        next = now.clone();
    }
    edit(&mut next);
    let path = file(app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(&next).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    *slot = Some(next.clone());
    Ok(next)
}

fn need(on: bool, what: &str) -> Result<(), String> {
    if on {
        return Ok(());
    }
    Err(format!("設定の「PC の手入れ」で「{what}」がオフになっている"))
}

const PROCESSES: &str = "使っていないバックグラウンドプロセスを閉じる";
const STORAGE: &str = "ストレージの使用配分表";
const BUILDS: &str = "ビルドの片づけ";

async fn work<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job).await.map_err(|e| e.to_string())?
}

// ---- 設定画面から呼ぶコマンド ----

#[tauri::command]
pub fn care_settings(app: AppHandle) -> Settings {
    settings(&app)
}

/// スイッチを 1 つ変える
#[tauri::command]
pub fn care_switch(app: AppHandle, part: String, on: bool) -> Result<Settings, String> {
    if part == "storage" && !on {
        STOP.store(true, Ordering::Relaxed);
    }
    if !["processes", "storage", "builds"].contains(&part.as_str()) {
        return Err(format!("知らないスイッチ：{part}"));
    }
    change(&app, |s| match part.as_str() {
        "processes" => s.processes = on,
        "storage" => s.storage = on,
        _ => s.builds = on,
    })
}

#[tauri::command]
pub fn care_keep_days(app: AppHandle, days: u64) -> Result<Settings, String> {
    change(&app, |s| s.keep_days = days.clamp(1, 90))
}

#[tauri::command]
pub async fn care_processes(app: AppHandle) -> Result<Vec<process::Idle>, String> {
    need(settings(&app).processes, PROCESSES)?;
    work(move || idle(&app)).await
}

/// 選んだアプリを閉じる。返すのは、アプリごとの結果
#[tauri::command]
pub async fn care_close(app: AppHandle, keys: Vec<String>) -> Result<Vec<Closed>, String> {
    need(settings(&app).processes, PROCESSES)?;
    work(move || close(&app, &keys)).await
}

/// 使用配分（ドライブと、いちばん上のフォルダ）
#[derive(Debug, Serialize)]
pub struct Usage {
    drive: storage::Drive,
    folders: Vec<storage::Folder>,
}

#[tauri::command]
pub fn care_drives() -> Vec<storage::Drive> {
    storage::drives()
}

#[tauri::command]
pub async fn care_storage(app: AppHandle, drive: String) -> Result<Option<Usage>, String> {
    need(settings(&app).storage, STORAGE)?;
    let drive = storage::drives().into_iter().find(|d| d.path == drive).ok_or("そのドライブが見つからない")?;
    if SCANNING.swap(true, Ordering::SeqCst) {
        return Err("いま数えているところ".into());
    }
    STOP.store(false, Ordering::Relaxed);
    FILES.store(0, Ordering::Relaxed);
    let found = work(move || {
        // 長い場所の名前も読めるように \\?\ を付ける
        let root = PathBuf::from(format!(r"\\?\{}", drive.path));
        Ok(storage::scan(&root, SMALL, &STOP, &FILES).map(|root| Usage { drive, folders: root.children }))
    })
    .await;
    SCANNING.store(false, Ordering::SeqCst);
    found
}

/// 数えたファイルの数
#[tauri::command]
pub fn care_storage_progress() -> u64 {
    FILES.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn care_storage_stop() {
    STOP.store(true, Ordering::Relaxed);
}

#[tauri::command]
pub async fn care_builds(app: AppHandle) -> Result<Vec<builds::Build>, String> {
    need(settings(&app).builds, BUILDS)?;
    let home = home(&app)?;
    work(move || Ok(builds::find(&home, &process::running_paths()?, &AtomicBool::new(false)))).await
}

/// 選んだビルドを消す。返すのは、消せなかったものの場所と理由
#[tauri::command]
pub async fn care_builds_remove(app: AppHandle, paths: Vec<String>) -> Result<Vec<String>, String> {
    need(settings(&app).builds, BUILDS)?;
    let home = home(&app)?;
    work(move || {
        let running = process::running_paths()?;
        Ok(paths
            .iter()
            .filter_map(|path| {
                let dir = Path::new(path);
                let inside = dir.starts_with(&home) && !dir.components().any(|c| c == std::path::Component::ParentDir);
                let done = if inside { builds::remove(dir, &running) } else { Err("使う人のフォルダの外なので、消さなかった".into()) };
                done.err().map(|e| format!("{path}：{e}"))
            })
            .collect())
    })
    .await
}

fn home(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().home_dir().map_err(|e| e.to_string())
}

// ---- 使っていないプロセス ----

/// アプリ 1 つを閉じた結果
#[derive(Debug, Serialize)]
pub struct Closed {
    key: String,
    name: String,
    error: Option<String>,
}

fn idle(app: &AppHandle) -> Result<Vec<process::Idle>, String> {
    Ok(process::idle(&process::snapshot()?, std::process::id(), &process::windows_dir(), &crate::confirm::blocked_apps(app)))
}

/// 印の合うアプリを閉じる。直前にもう一度調べ、使いはじめていたら閉じない
fn close(app: &AppHandle, keys: &[String]) -> Result<Vec<Closed>, String> {
    let now = idle(app)?;
    Ok(keys
        .iter()
        .map(|key| match now.iter().find(|i| &i.key == key) {
            Some(i) => Closed { key: key.clone(), name: i.name.clone(), error: process::close(&i.members).err() },
            None => Closed { key: key.clone(), name: String::new(), error: Some("もう終わっているか、使いはじめたので、閉じなかった".into()) },
        })
        .collect())
}

/// AI の道具 `list_idle_processes`
pub fn list_for_ai(app: &AppHandle) -> Result<String, String> {
    need(settings(app).processes, PROCESSES)?;
    Ok(describe(&idle(app)?))
}

fn describe(found: &[process::Idle]) -> String {
    if found.is_empty() {
        return "使っていないバックグラウンドプロセスは見つからなかった。".into();
    }
    let lines: Vec<String> = found
        .iter()
        .map(|i| {
            let left = if i.leftover { "・起動したアプリはもう終わっている" } else { "" };
            format!("- key={} {}（{} 個、メモリ {} MB{left}）{}", i.key, i.name, i.count, i.memory / 1024 / 1024, i.path)
        })
        .collect();
    format!("ウィンドウがなく、音も CPU も使っていないアプリ。通知や同期のために常駐しているものも混ざる。\n{}", lines.join("\n"))
}

/// AI の道具 `close_processes`。フルアクセスモードでも、名前を出して使う人に聞いてから閉じる
pub fn close_for_ai(app: &AppHandle, keys: &[String], stopped: impl Fn() -> bool) -> Result<String, String> {
    need(settings(app).processes, PROCESSES)?;
    let now = idle(app)?;
    let names: Vec<&str> = now.iter().filter(|i| keys.contains(&i.key)).map(|i| i.name.as_str()).collect();
    if names.is_empty() {
        return Err("その key のアプリは、もう終わっているか、使いはじめている。list_idle_processes で調べ直して".into());
    }
    if !crate::confirm::ask(app, &format!("{} を閉じていい？", names.join("、")), AgentState::Working, stopped) {
        return Err("使う人の OK が出なかったので、閉じなかった".into());
    }
    let lines: Vec<String> = close(app, keys)?
        .into_iter()
        .map(|c| match c.error {
            None => format!("- {}：閉じた", c.name),
            Some(e) => format!("- {}：{e}", if c.name.is_empty() { &c.key } else { &c.name }),
        })
        .collect();
    Ok(lines.join("\n"))
}

// ---- ビルドの片づけ（自動） ----

/// 自動の片づけの時計を立てる
pub fn start(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_CLEAN);
        loop {
            if let Err(e) = clean(&app) {
                eprintln!("ビルドを片づけられなかった: {e}");
            }
            std::thread::sleep(CLEAN_EVERY);
        }
    });
}

/// 自動で消すものを選ぶ
fn old(found: Vec<builds::Build>, keep_days: u64) -> Vec<builds::Build> {
    found.into_iter().filter(|b| !b.busy && b.days >= keep_days).collect()
}

fn clean(app: &AppHandle) -> Result<(), String> {
    let now = settings(app);
    if !now.builds {
        return Ok(());
    }
    let running = process::running_paths()?;
    let (mut count, mut bytes) = (0, 0);
    for build in old(builds::find(&home(app)?, &running, &AtomicBool::new(false)), now.keep_days) {
        // 探しているあいだにオフにされたら、そこでやめる
        if !settings(app).builds {
            break;
        }
        match builds::remove(Path::new(&build.path), &running) {
            Ok(()) => (count, bytes) = (count + 1, bytes + build.size),
            Err(e) => eprintln!("{} を片づけられなかった: {e}", build.path),
        }
    }
    let at = chrono::Utc::now().timestamp();
    change(app, |s| s.last_clean = Some(Cleaned { at, count, bytes })).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 何も選んでいない人の PC では、何もしない
    #[test]
    fn everything_starts_off() {
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(s, Settings::default());
        assert!(!s.processes && !s.storage && !s.builds && s.keep_days == 3);
        assert!(need(s.builds, BUILDS).unwrap_err().contains(BUILDS));
    }

    #[test]
    fn cleans_only_old_builds_that_are_not_in_use() {
        let b = |path: &str, days, busy| builds::Build { path: path.into(), size: 1, days, busy };
        let picked = old(vec![b("new", 2, false), b("old", 3, false), b("busy", 30, true)], 3);
        assert_eq!(picked.iter().map(|b| b.path.as_str()).collect::<Vec<_>>(), ["old"]);
    }

    #[test]
    fn tells_the_ai_the_key_and_the_name() {
        let i = process::Idle {
            key: "12-34".into(), name: "node.exe".into(), path: "C:\\node\\node.exe".into(), memory: 5 << 20, count: 2, leftover: true, members: vec![],
        };
        let text = describe(&[i]);
        assert!(text.contains("key=12-34 node.exe（2 個、メモリ 5 MB・起動したアプリはもう終わっている）"), "{text}");
    }
}
