//! ショートカットキー（#430）：どのアプリを使っている途中でも、Ctrl+Alt+N でチャットのウィンドウを開き、すぐ打てるようにする。
//! チャットのウィンドウがいちばん前にあるときに押すと最小化する（Windows が、前に使っていたアプリを前に戻す。× と違ってアプリは終わらない）。
//! ほかのアプリのうしろにあるときや、最小化しているときは、前に出す。
//!
//! キーは Ctrl+Alt+N（N は NEMU. の N）。Ctrl+Shift+N は Chrome・Edge のシークレットウィンドウ、エクスプローラーの新しいフォルダ、
//! Alt+Space は Windows のウィンドウのメニュー、Win+N は Windows 11 の通知センターで使われているので避けた。
//! ほかのアプリがもう同じキーを登録していると、登録できない（そのときは NEMU. がひとこと言う）。

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

/// チャットを開くキー
pub const KEY: &str = "Ctrl+Alt+N";

pub(crate) fn shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN)
}

/// プラグインを入れる。押したときは `toggle_chat`
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, pressed, event| {
            if *pressed == shortcut() && event.state() == ShortcutState::Pressed {
                toggle_chat(app);
            } else if crate::hear::is_key(pressed) {
                // 押しているあいだ話を聞く（#569）
                crate::hear::on_key(app, event.state());
            }
        })
        .build()
}

/// キーを登録する。ほかのアプリが使っていて登録できなければ、NEMU. がそう言う
pub fn register(app: &AppHandle) {
    // 声で話しかけるキー（#569、#624）は、設定で替えられるので hear.rs が登録する
    crate::hear::register_key(app);
    if let Err(e) = app.global_shortcut().register(shortcut()) {
        eprintln!("ショートカットキー {KEY} を登録できなかった: {e}");
        crate::messages::show_state(app, crate::messages::AgentState::Trouble, Some(&format!("{KEY} はほかのアプリが使っていて、チャットを開くキーにできなかった")));
    }
}

/// チャットのウィンドウがいちばん前にあれば最小化し、なければ開いて（開いていれば前に出して）チャットの入力欄に打てるようにする
fn toggle_chat(app: &AppHandle) {
    if crate::tray::is_quitting() {
        return;
    }
    if let Some(window) = app.get_webview_window("settings") {
        let front = window.is_focused().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
        if front && crate::settings::minimize_settings(app) {
            return;
        }
    }
    open_chat(app);
}

/// チャットのウィンドウを開いて（開いていれば前に出して）、チャットの入力欄に打てるようにする。
/// Copilot キー（話しかけるキー）を短く押したときも使う（`hear.rs`）
pub fn open_chat(app: &AppHandle) {
    if crate::tray::is_quitting() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::settings::open_settings(app.clone()).await {
            eprintln!("チャットのウィンドウを開けなかった: {e}");
            return;
        }
        // 設定の画面やせまいときの家を見ていても、チャットの入力欄に切り替える（開いたばかりなら、読み込んだときに入力欄へ行く）
        let _ = app.emit_to("settings", "show-chat", ());
    });
}
