use std::time::Duration;
use tauri::{Emitter, Manager, WebviewWindow};

/// フロントエンドに送るマウスの位置（ウィンドウの左上からの論理ピクセル）
#[derive(Clone, serde::Serialize)]
struct CursorPayload {
    x: f64,
    y: f64,
    inside: bool,
}

/// Tauri には Electron の setIgnoreMouseEvents(true, { forward: true }) にあたる機能がない。
/// クリックを下に通している間は WebView にマウスの動きが届かないので、
/// Rust 側で約 60 回/秒 マウスの位置を見て、フロントエンドに送る。
/// フロントエンドは、その位置のピクセルが NEMU. かどうかで透過を切り替える。
fn watch_cursor(window: WebviewWindow) {
    std::thread::spawn(move || {
        let mut last: Option<(i64, i64)> = None;
        loop {
            std::thread::sleep(Duration::from_millis(16));
            let (Ok(cursor), Ok(pos), Ok(size), Ok(scale)) = (
                window.cursor_position(),
                window.inner_position(),
                window.inner_size(),
                window.scale_factor(),
            ) else {
                continue;
            };
            // ここまでは物理ピクセル。拡大率で割って、CSS と同じ論理ピクセルにする
            let lx = cursor.x - f64::from(pos.x);
            let ly = cursor.y - f64::from(pos.y);
            let key = (lx.round() as i64, ly.round() as i64);
            if last == Some(key) {
                continue;
            }
            last = Some(key);
            let inside =
                lx >= 0.0 && ly >= 0.0 && lx < f64::from(size.width) && ly < f64::from(size.height);
            let payload = CursorPayload {
                x: lx / scale,
                y: ly / scale,
                inside,
            };
            if window.emit_to(window.label(), "cursor", payload).is_err() {
                break; // ウィンドウが閉じられた
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let window = app
                .get_webview_window("main")
                .expect("tauri.conf.json に main のウィンドウがない");
            watch_cursor(window);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tauri の起動に失敗した");
}
