//! クラウドの同期（こうのすけ 12/11「クラウド基盤に切り替えるボタンをつくって、サーバーを立てた人だけ繋げる」）。
//! ふだんの NEMU. はこの PC だけで動く。設定の「クラウドにつなぐ」でサーバー（server/、Cloudflare Workers）の URL と
//! 招待コードを入れた端末だけが、記憶・日記・箱庭・写真・ルーティンを、同じ人のほかの PC とそろえる。
//!
//! - サーバーへの出し入れは `engine.rs`（何をどう混ぜるか）と `client.rs`（HTTP）
//! - つないでいるあいだ、`EVERY` ごとと、つないだとき・起動したとき・「今すぐ同期」で 1 回ずつ同期する
//! - 箱庭を進めるのは 1 台だけ（main）。ほかの PC は、main が書いた箱庭の状態を読んで見せるだけ（`runs_life`）。
//!   はじめてつないだ PC で、まだ main がいなければ、その PC が main になる。Dreaming（夜に日記を長期記憶へ）も main だけ
//! - つなぐ設定（URL・トークン）と進み具合は、アプリのデータのフォルダの `sync/`（ドキュメント\NEMU は OneDrive に
//!   上がることがあるので、そこには置かない）

mod client;
mod engine;
mod merge;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::Duration;

use chrono::Local;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use client::Client;
use engine::{Layout, Options, State};

/// つないでいるあいだに同期する間隔
const EVERY: Duration = Duration::from_secs(60);

/// つなぐ設定（`sync/config.json`）
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Config {
    url: String,
    token: String,
    user_id: String,
    user_name: String,
    device_id: String,
    device_name: String,
    /// 箱庭を進める端末（サーバーから同期のたびに読み直す）
    #[serde(default)]
    main_device: Option<String>,
}

/// 設定画面に見せる同期の様子
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub connected: bool,
    pub url: String,
    pub user_name: String,
    pub device_name: String,
    /// この PC が箱庭を進めているか
    pub is_main: bool,
    /// 箱庭を進めている端末の名前
    pub main_name: Option<String>,
    /// 同じ人の端末（この PC も入る）
    pub devices: Vec<client::DeviceInfo>,
    pub syncing: bool,
    /// 最後に同期できた時刻（この PC の時計、"12/11 14:05"）
    pub last_ok: Option<String>,
    pub last_error: Option<String>,
    pub last_report: Option<engine::Report>,
}

static CONFIG: Mutex<Option<Config>> = Mutex::new(None);
static STATUS: Mutex<Option<Status>> = Mutex::new(None);
/// 同期を 2 つ同時に回さない
static RUNNING: Mutex<()> = Mutex::new(());
/// 「今すぐ同期」で、待っている同期のスレッドを起こす
static WAKE: (Mutex<bool>, Condvar) = (Mutex::new(false), Condvar::new());
static STARTED: AtomicBool = AtomicBool::new(false);

fn dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?.join("sync");
    std::fs::create_dir_all(&dir).map_err(|e| format!("同期のフォルダを作れなかった: {e}"))?;
    Ok(dir)
}

fn layout(app: &AppHandle) -> Result<Layout, String> {
    Ok(Layout { root: crate::folder::root(), app_data: app.path().app_data_dir().map_err(|e| e.to_string())? })
}

fn config() -> Option<Config> {
    CONFIG.lock().ok()?.clone()
}

fn save_config(app: &AppHandle, config: Option<&Config>) -> Result<(), String> {
    let path = dir(app)?.join("config.json");
    match config {
        Some(config) => {
            let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
            crate::folder::write_atomic(&path, text.as_bytes()).map_err(|e| format!("つなぐ設定を残せなかった: {e}"))?;
        }
        None => {
            let _ = std::fs::remove_file(&path);
        }
    }
    *CONFIG.lock().unwrap_or_else(|e| e.into_inner()) = config.cloned();
    Ok(())
}

fn load_state(app: &AppHandle) -> State {
    dir(app)
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join("state.json")).ok())
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_state(app: &AppHandle, state: &State) {
    let Ok(dir) = dir(app) else { return };
    match serde_json::to_vec(state) {
        Ok(bytes) => {
            if let Err(e) = crate::folder::write_atomic(&dir.join("state.json"), &bytes) {
                eprintln!("同期の進み具合を残せなかった: {e}");
            }
        }
        Err(e) => eprintln!("同期の進み具合を残せなかった: {e}"),
    }
}

/// この PC が箱庭を進めるか。クラウドにつないでいなければ、いつも進める（ふだんの NEMU.）
pub fn runs_life() -> bool {
    match config() {
        None => true,
        Some(c) => c.main_device.as_deref() == Some(c.device_id.as_str()),
    }
}

/// 起動したときに 1 回呼ぶ（箱庭より前）：つなぐ設定を読み、つないでいれば同期のスレッドを立てる
pub fn init(app: &AppHandle) {
    let saved = dir(app)
        .ok()
        .and_then(|d| std::fs::read_to_string(d.join("config.json")).ok())
        .and_then(|t| serde_json::from_str::<Config>(&t).ok());
    let connected = saved.is_some();
    *CONFIG.lock().unwrap_or_else(|e| e.into_inner()) = saved;
    if connected {
        start(app.clone());
    }
}

/// 同期のスレッドを立てる（2 回目からは起こすだけ）
fn start(app: AppHandle) {
    if STARTED.swap(true, Ordering::SeqCst) {
        wake();
        return;
    }
    std::thread::spawn(move || loop {
        if crate::tray::is_quitting() {
            break;
        }
        if config().is_some() {
            run(&app);
        }
        let (lock, cvar) = &WAKE;
        let mut woken = lock.lock().unwrap_or_else(|e| e.into_inner());
        if !*woken {
            woken = cvar.wait_timeout(woken, EVERY).map(|(g, _)| g).unwrap_or_else(|e| e.into_inner().0);
        }
        *woken = false;
    });
}

/// ファイルが変わったので、待たずに同期する（つないでいなければ何もしない）
pub fn soon() {
    if config().is_some() {
        wake();
    }
}

fn wake() {
    let (lock, cvar) = &WAKE;
    *lock.lock().unwrap_or_else(|e| e.into_inner()) = true;
    cvar.notify_all();
}

/// 同期を 1 回する。様子を `STATUS` に残して、設定画面に知らせる
fn run(app: &AppHandle) {
    let _running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    let Some(config) = config() else { return };
    update_status(app, |s| s.syncing = true);
    let result = run_once(app, &config);
    update_status(app, |s| {
        s.syncing = false;
        match result {
            Ok(report) => {
                s.last_ok = Some(Local::now().format("%m/%d %H:%M").to_string());
                s.last_error = report.held_deletes.then(|| {
                    "NEMU. のフォルダのファイルがたくさん消えているので、消したことはサーバーに送っていない".to_string()
                });
                if s.last_error.is_none() && !report.skipped.is_empty() {
                    s.last_error = Some(format!("送れなかったファイルがある（ほかはそろえた）：{}", report.skipped.join("、")));
                }
                s.last_report = Some(report);
            }
            Err(e) => {
                eprintln!("同期できなかった: {e}");
                s.last_error = Some(e);
            }
        }
    });
}

fn run_once(app: &AppHandle, config: &Config) -> Result<engine::Report, String> {
    let client = Client::new(&config.url, &config.token);
    // 箱庭を進める端末を読み直す。まだいなければ、この PC が進める
    let me = client.me()?;
    let mut main = me.user.main_device.clone();
    if main.is_none() {
        client.set_main()?;
        main = Some(config.device_id.clone());
    }
    if main != config.main_device {
        let mut next = config.clone();
        next.main_device = main.clone();
        save_config(app, Some(&next))?;
    }
    let is_main = main.as_deref() == Some(config.device_id.as_str());
    update_status(app, |s| {
        s.is_main = is_main;
        s.main_name = me.devices.iter().find(|d| Some(&d.id) == main.as_ref()).map(|d| d.name.clone());
        s.devices = me.devices.clone();
    });

    let layout = layout(app)?;
    let mut state = load_state(app);
    let lock = || -> Box<dyn std::any::Any> { Box::new(crate::memory::file_lock()) };
    let result = engine::sync_once(&layout, &mut state, &client, Options { is_main, skip_bad: crate::improvements::on(crate::improvements::SYNC_SKIP) }, &lock);
    save_state(app, &state);
    let report = result?;
    engine::prune_bases(&layout, &state);
    if report.changed.iter().any(|p| p == "settings/routines.json") {
        crate::routine::reload(app);
    }
    crate::chat::history::synced(app, &report.changed);
    if report.pulled + report.pushed + report.merged > 0 {
        eprintln!("同期した：取り込み {}・送った {}・混ぜた {}", report.pulled, report.pushed, report.merged);
    }
    Ok(report)
}

fn update_status(app: &AppHandle, change: impl FnOnce(&mut Status)) {
    let status = {
        let mut slot = STATUS.lock().unwrap_or_else(|e| e.into_inner());
        let status = slot.get_or_insert_with(Status::default);
        change(status);
        status.clone()
    };
    let _ = app.emit_to("settings", "sync", with_config(status));
}

fn with_config(mut status: Status) -> Status {
    match config() {
        Some(c) => {
            status.connected = true;
            status.url = c.url;
            status.user_name = c.user_name;
            status.device_name = c.device_name;
            status.is_main = c.main_device.as_deref() == Some(c.device_id.as_str());
        }
        None => status = Status::default(),
    }
    status
}

fn current_status() -> Status {
    with_config(STATUS.lock().ok().and_then(|s| s.clone()).unwrap_or_default())
}

// ---- 設定画面から呼ぶコマンド ----

/// いまの同期の様子
#[tauri::command]
pub fn sync_status() -> Status {
    current_status()
}

/// クラウドにつなぐ：招待コード（またはほかの端末で作ったつなぐコード）でこの PC のトークンをもらい、同期を始める
#[tauri::command]
pub async fn sync_connect(app: AppHandle, url: String, code: String, device: String) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let url = client::normalize_url(&url)?;
        let device = device.trim();
        let device = if device.is_empty() { "PC" } else { device };
        if code.trim().is_empty() {
            return Err("招待コードを入れてね".to_string());
        }
        let joined = client::join(&url, code.trim(), device)?;
        let config = Config {
            url,
            token: joined.token,
            user_id: joined.user.id,
            user_name: joined.user.name,
            device_id: joined.device.id,
            device_name: joined.device.name,
            main_device: joined.user.main_device,
        };
        // 前に別のサーバー・別の人でつないでいたときの進み具合は使わない（全部を比べ直す）
        let _ = std::fs::remove_file(dir(&app)?.join("state.json"));
        save_config(&app, Some(&config))?;
        *STATUS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        start(app.clone());
        Ok(current_status())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// クラウドから切る：この PC のトークンをサーバーで使えなくして、つなぐ設定を消す。ファイルはこの PC に残る
#[tauri::command]
pub async fn sync_disconnect(app: AppHandle) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(c) = config() {
            if let Err(e) = Client::new(&c.url, &c.token).revoke(&c.device_id) {
                eprintln!("サーバーでこの PC を切れなかった（設定は消す）: {e}");
            }
        }
        save_config(&app, None)?;
        let _ = std::fs::remove_file(dir(&app)?.join("state.json"));
        *STATUS.lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok(current_status())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 今すぐ同期する（終わるまで待って、様子を返す）
#[tauri::command]
pub async fn sync_now(app: AppHandle) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if config().is_none() {
            return Err("クラウドにつないでいない".to_string());
        }
        run(&app);
        Ok(current_status())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 同じ人のほかの端末（ノート PC・あとでスマホ）をつなぐコードを作る（7 日だけ、1 回だけ使える）
#[tauri::command]
pub async fn sync_pair() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let c = config().ok_or("クラウドにつないでいない")?;
        Ok(Client::new(&c.url, &c.token).pair()?.code)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 箱庭を進める端末を、この PC にする
#[tauri::command]
pub async fn sync_set_main(app: AppHandle) -> Result<Status, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let c = config().ok_or("クラウドにつないでいない")?;
        Client::new(&c.url, &c.token).set_main()?;
        run(&app);
        Ok(current_status())
    })
    .await
    .map_err(|e| e.to_string())?
}
