//! ふだんいる画面（設定の「ふだんいる画面」）。決めた理由は `docs/decisions/050-usual-screen.md`。
//!
//! 「別の画面」にすると、ふだんはメインでないモニターにいて、作業を頼まれたとき（`perform.rs` が体を使うとき）だけ
//! メインのモニターへ来る。終わったら、体（フロントエンド）が話し終わるのを待って、`stage_go_home` で戻る。
//! 別のモニターがなければ、メインにいる。あとからつないだら、そちらへ移る（`stage::watch_monitors`）。
//! iPad なども、Windows の拡張ディスプレイとしてつながっていれば、ここでは同じモニターとして扱う

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::messages::{send_to_body, BodyCommand};
use crate::stage;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Usual {
    /// メインの画面（前と同じ）
    #[default]
    Main,
    /// 別の画面。頼まれたときだけメインへ来る
    Away,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    usual: Usual,
}

static USUAL: Mutex<Option<Usual>> = Mutex::new(None);
/// 頼まれた作業を演じているあいだ
static WORKING: AtomicBool = AtomicBool::new(false);
/// 作業のあいだに「メインの画面」へ替えた（作業が終わったらメインへ来る）
static MAIN_LATER: AtomicBool = AtomicBool::new(false);

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("screen-settings.json"))
}

fn usual(app: &AppHandle) -> Usual {
    let mut slot = USUAL.lock().unwrap_or_else(|e| e.into_inner());
    *slot.get_or_insert_with(|| {
        file(app)
            .and_then(|f| std::fs::read_to_string(f).ok())
            .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
            .unwrap_or_default()
            .usual
    })
}

/// ふだんは別の画面にいる設定か
pub fn away(app: &AppHandle) -> bool {
    usual(app) == Usual::Away
}

/// 作業を演じはじめる：別の画面にいる設定なら、メインの画面へ来る
pub fn begin_work(app: &AppHandle) {
    WORKING.store(true, Ordering::SeqCst);
    tell_home(app, false);
    if away(app) {
        come_to_main(app);
    }
}

/// 作業を演じ終わった：別の画面にいる設定なら、戻ってよいと体に知らせる
pub fn end_work(app: &AppHandle) {
    WORKING.store(false, Ordering::SeqCst);
    if MAIN_LATER.swap(false, Ordering::SeqCst) && !away(app) {
        come_to_main(app);
    }
    ask_home(app);
}

/// 別の画面へ戻ってよい（true）・戻る頼みを取り消す（false）と、体に知らせる
fn tell_home(app: &AppHandle, go: bool) {
    if let Some(body) = app.get_webview_window("main") {
        let _ = body.emit_to(body.label(), "stage-go-home", go);
    }
}

fn come_to_main(app: &AppHandle) {
    let Some(body) = app.get_webview_window("main") else { return };
    if stage::go_to_primary(&body) {
        send_to_body(app, BodyCommand::Effect { kind: "puff".into() });
    }
}

/// 別の画面へ戻ってよいと、体に知らせる。いつ戻るか（話し終わってから）は体が決めて、`stage_go_home` を呼ぶ
pub fn ask_home(app: &AppHandle) {
    // 家にいるなら、次に出てくるときに別の画面へ出す（`settle`）
    if crate::place::out().is_some() && app.get_webview_window("main").is_some_and(|body| may_go_home(app, &body)) {
        tell_home(app, true);
    }
}

fn may_go_home(app: &AppHandle, body: &WebviewWindow) -> bool {
    away(app) && !WORKING.load(Ordering::SeqCst) && stage::can_go_to_other(body)
}

/// いま別の画面へ戻れるか（体が、消える前に確かめる）
#[tauri::command]
pub fn stage_may_go_home(app: AppHandle, window: WebviewWindow) -> bool {
    may_go_home(&app, &window)
}

/// 隠れていた体を出す前に、ふだんいる画面へ移しておく。移したら true
pub fn settle(app: &AppHandle, body: &WebviewWindow) -> bool {
    away(app) && !WORKING.load(Ordering::SeqCst) && stage::go_to_other(body)
}

/// 別の画面へ戻る（体が、話し終わったあとに呼ぶ）。移ったら true
#[tauri::command]
pub fn stage_go_home(app: AppHandle, window: WebviewWindow) -> bool {
    if !settle(&app, &window) {
        return false;
    }
    // 移しているあいだに次の作業が始まっていたら、メインへ来なおす
    if WORKING.load(Ordering::SeqCst) {
        come_to_main(&app);
        return false;
    }
    true
}

/// 設定の画面に見せるもの
#[derive(Serialize)]
pub struct ScreenMode {
    usual: Usual,
    /// メインのほかに、つながっている画面があるか
    other: bool,
}

#[tauri::command]
pub fn screen_mode(app: AppHandle) -> ScreenMode {
    let other = app.get_webview_window("main").is_some_and(|w| stage::has_other(&w));
    ScreenMode { usual: usual(&app), other }
}

/// ふだんいる画面を替えて残す。残せたら、すぐその画面へ移る
#[tauri::command]
pub fn set_screen_mode(app: AppHandle, usual: Usual) -> Result<(), String> {
    let path = file(&app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(&Settings { usual }).map_err(|e| e.to_string())?;
    crate::improvements::write(&path, &text).map_err(|e| e.to_string())?;
    let before = USUAL.lock().unwrap_or_else(|e| e.into_inner()).replace(usual);
    match usual {
        Usual::Away => ask_home(&app),
        Usual::Main if before == Some(Usual::Away) => {
            tell_home(&app, false);
            // 作業の途中で移すと、押す場所と体がずれるので、終わってから
            if WORKING.load(Ordering::SeqCst) {
                MAIN_LATER.store(true, Ordering::SeqCst);
            } else {
                come_to_main(&app);
            }
        }
        Usual::Main => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_on_the_main_screen_until_chosen() {
        assert_eq!(serde_json::from_str::<Settings>("{}").unwrap().usual, Usual::Main);
        assert_eq!(serde_json::from_str::<Settings>(r#"{"usual":"away"}"#).unwrap().usual, Usual::Away);
        assert_eq!(serde_json::to_string(&Settings { usual: Usual::Away }).unwrap(), r#"{"usual":"away"}"#);
    }
}
