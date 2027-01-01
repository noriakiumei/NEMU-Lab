//! 作業中の画面（#187）：AI に任せているあいだ、NEMU. が操作している画面を小さなウィンドウに出す。
//! 専用の Chrome は DevTools Protocol で撮った画面を 1 秒ほどごとに流し、最後に押した場所に印を出す。
//! ほかのアプリを操作しているときは、アプリの名前とタイトルだけを出す。
//! 「代わりにやる」を押すと、AI を止めて、その Chrome を前に出す（使う人が続きを自分でやる）。
//! ウィンドウは使う人の作業のじゃまをしないよう、フォーカスを取らずに画面の右下に出す。
//! 出すのは裏で操作しているあいだだけ（裏操作モード）。NEMU. が全身で動いて本物のマウスで押すときは、
//! 押す場所に重ならないよう閉じる（そのときは NEMU. の動きで何をしているかが見える）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::cdp::{Cdp, LAST_PRESS};

/// 作業中の画面のウィンドウの名前
const LABEL: &str = "preview";
/// 画面を流す間隔
const EVERY: Duration = Duration::from_millis(900);
/// 撮った画面を小さくする割合
const SCALE: f64 = 0.4;

/// いま操作しているウィンドウ（タイトル、アプリの名前、専用の Chrome か）
static TARGET: Mutex<Option<(String, String, bool)>> = Mutex::new(None);
/// 「代わりにやる」が押された
static TAKEOVER: AtomicBool = AtomicBool::new(false);
/// ウィンドウを出すか（裏で操作しているあいだ）
static SHOWN: AtomicBool = AtomicBool::new(false);
/// あとから開いた専用の Chrome への、流す用の接続（流すスレッドが受け取る）
static INCOMING: Mutex<Option<Cdp>> = Mutex::new(None);

/// 作業中の画面を出しているあいだ持つ。手放すと、流すのをやめてウィンドウを閉じる
pub struct Preview {
    stop: Arc<AtomicBool>,
}

impl Drop for Preview {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        SHOWN.store(false, Ordering::Relaxed);
    }
}

/// 作業中の画面を出しはじめる。`cdp` は専用の Chrome への、流す用の接続（なければ名前だけ出す。あとから `use_cdp` で渡せる）
pub fn start(app: &AppHandle, cdp: Option<Cdp>) -> Preview {
    TAKEOVER.store(false, Ordering::Relaxed);
    if let Ok(mut target) = TARGET.lock() {
        *target = None;
    }
    if let Ok(mut last) = LAST_PRESS.lock() {
        *last = None;
    }
    let stop = Arc::new(AtomicBool::new(false));
    let app = app.clone();
    let stopped = stop.clone();
    std::thread::spawn(move || {
        let mut cdp = cdp;
        loop {
            if stopped.load(Ordering::Relaxed) {
                break;
            }
            if let Some(incoming) = INCOMING.lock().ok().and_then(|mut i| i.take()) {
                cdp = Some(incoming);
            }
            let window = app.get_webview_window(LABEL);
            if !SHOWN.load(Ordering::Relaxed) {
                if let Some(window) = window {
                    let _ = window.close();
                }
                std::thread::sleep(EVERY);
                continue;
            }
            if window.is_none() {
                if let Err(e) = open(&app) {
                    eprintln!("作業中の画面を出せなかった: {e}");
                }
            }
            std::thread::sleep(EVERY);
            let target = TARGET.lock().ok().and_then(|t| t.clone());
            let Some((title, app_name, chrome)) = target else { continue };
            if TAKEOVER.load(Ordering::Relaxed) {
                if let (true, Some(cdp)) = (chrome, cdp.as_mut()) {
                    let _ = cdp.bring_to_front(&title);
                }
                break;
            }
            let image = match (chrome, cdp.as_mut()) {
                (true, Some(cdp)) => cdp.screenshot(&title, SCALE).ok(),
                _ => None,
            };
            let press = chrome.then(|| LAST_PRESS.lock().ok().and_then(|p| *p)).flatten();
            let _ = app.emit_to(
                LABEL,
                "preview-frame",
                json!({ "image": image, "title": title, "app": app_name, "press": press }),
            );
        }
        if let Some(window) = app.get_webview_window(LABEL) {
            let _ = window.close();
        }
    });
    Preview { stop }
}

/// いま操作しているウィンドウを知らせる（画面を読んだあとに呼ぶ）
pub fn set_target(title: &str, app: &str, chrome: bool) {
    if let Ok(mut target) = TARGET.lock() {
        *target = Some((title.to_string(), app.to_string(), chrome));
    }
}

/// 専用の Chrome をあとから開いたときに、流す用の接続を渡す
pub fn use_cdp(cdp: Cdp) {
    if let Ok(mut incoming) = INCOMING.lock() {
        *incoming = Some(cdp);
    }
}

/// 作業中の画面を出すか（裏で操作しているあいだだけ出す）
pub fn show(on: bool) {
    SHOWN.store(on, Ordering::Relaxed);
}

/// 「代わりにやる」が押されたか
pub fn taken_over() -> bool {
    TAKEOVER.load(Ordering::Relaxed)
}

/// 「代わりにやる」：AI を止めて、使う人に引き渡す
#[tauri::command]
pub fn ai_takeover() {
    TAKEOVER.store(true, Ordering::Relaxed);
    crate::ai::stop();
}

/// 作業中の画面のウィンドウを、フォーカスを取らずに画面の右下に出す
fn open(app: &AppHandle) -> Result<(), String> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    let (width, height) = (360.0, 250.0);
    let mut builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("preview.html".into()))
        .title("NEMU. の作業")
        .inner_size(width, height)
        .resizable(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false);
    if let Ok(Some(monitor)) = app.primary_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size().to_logical::<f64>(scale);
        let origin = monitor.position().to_logical::<f64>(scale);
        // タスクバーの上に出るよう、下は少しあける
        builder = builder.position(origin.x + size.width - width - 24.0, origin.y + size.height - height - 96.0);
    }
    builder.build().map(|_| ()).map_err(|e| e.to_string())
}
