//! 家のウィンドウ（`settings.rs`）の大きさと場所を、閉じるときに残し、次に起動したときに同じところへ開く（改善の切り替え `window-place`）。
//! 家のウィンドウは、オンの改善の一覧がフロントエンドから届く前に開く。そこで、残したファイルがあるかどうかで決める。
//! オフのあいだは残さず、オフと分かったらファイルを消す

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};

use crate::stage::{title_visible, Rect};

/// 物理ピクセル。`maximized` なら、ほかはふつうの大きさに戻したときのものではないので使わない
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Saved {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
    maximized: bool,
}

/// これより小さいものは、こわれているとみなす（`settings.rs` の最小の大きさより少し小さい）
const LEAST: u32 = 200;

fn file(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("home-window.json"))
}

/// 閉じるときに残す。最小化しているあいだの場所は画面の外なので、残さない（前に残したものを使う）
pub fn remember(app: &AppHandle) {
    if !crate::improvements::on(crate::improvements::WINDOW_PLACE) {
        return;
    }
    let (Some(path), Some(window)) = (file(app), app.get_webview_window("settings")) else { return };
    if window.is_minimized().unwrap_or(true) {
        return;
    }
    let (Ok(at), Ok(size)) = (window.outer_position(), window.inner_size()) else { return };
    let saved = Saved { x: at.x, y: at.y, width: size.width, height: size.height, maximized: window.is_maximized().unwrap_or(false) };
    let result = serde_json::to_string(&saved).map_err(|e| e.to_string()).and_then(|text| crate::improvements::write(&path, &text).map_err(|e| e.to_string()));
    if let Err(e) = result {
        eprintln!("家のウィンドウの場所を残せなかった: {e}");
    }
}

/// 残したものを消す（オフにしたとき）
pub fn forget(app: &AppHandle) {
    if let Some(path) = file(app).filter(|path| path.exists()) {
        let _ = std::fs::remove_file(path);
    }
}

/// 残したものから、使ってよいものだけを読む。いまの画面にタイトルバーが入らなければ None（モニターを外したときなど）
fn read(text: &str, monitors: &[Rect]) -> Option<Saved> {
    let saved: Saved = serde_json::from_str(text).ok()?;
    let size = |n: u32| i32::try_from(n).ok().filter(|_| n >= LEAST);
    let rect = Rect { x: saved.x, y: saved.y, width: size(saved.width)?, height: size(saved.height)? };
    title_visible(rect, monitors).then_some(saved)
}

/// 作ったばかりのウィンドウを、前に閉じたところへ置く。残したものがなければ何もせずに false
pub fn restore(app: &AppHandle, window: &WebviewWindow) -> bool {
    let Some(text) = file(app).and_then(|path| std::fs::read_to_string(path).ok()) else { return false };
    let monitors: Vec<Rect> = window.available_monitors().unwrap_or_default().iter().map(crate::stage::rect_of).collect();
    let Some(saved) = read(&text, &monitors) else { return false };
    // 先に場所を移す（表示倍率のちがう画面へ移ると、大きさが変わるため）
    if window.set_position(PhysicalPosition::new(saved.x, saved.y)).is_err() {
        return false;
    }
    let sized = if saved.maximized { window.maximize() } else { window.set_size(PhysicalSize::new(saved.width, saved.height)) };
    if let Err(e) = sized {
        eprintln!("家のウィンドウの大きさを戻せなかった: {e}");
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Rect = Rect { x: 0, y: 0, width: 1920, height: 1080 };

    #[test]
    fn uses_only_places_that_can_be_grabbed() {
        let saved = Saved { x: 100, y: 50, width: 900, height: 700, maximized: false };
        let text = serde_json::to_string(&saved).unwrap();
        assert_eq!(read(&text, &[MAIN]), Some(saved));
        // 外したモニター・こわれたファイル・小さすぎるもの
        assert_eq!(read(&text.replace("\"x\":100", "\"x\":4000"), &[MAIN]), None);
        assert_eq!(read("{", &[MAIN]), None);
        assert_eq!(read(&text.replace("900", "3"), &[MAIN]), None);
        assert_eq!(read(&text.replace("900", "4000000000"), &[MAIN]), None);
    }
}
