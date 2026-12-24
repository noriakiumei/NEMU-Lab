//! NEMU. を 1 つだけ動かす。もう 1 つ起動したら、新しいほうはウィンドウを出さずに終わり、動いているほうの家のウィンドウを前に出す。
//! 2 つ動くと、デスクトップにネムが 2 人出て、記憶のファイル・ショートカットキー・声を取り合う。
//!
//! 見分けるのは identifier（`tauri.conf.json`）。exe の置き場所や版がちがっても、同じ identifier なら 1 つになる。
//! identifier を変えて隔離したもの（docs/setup.md「隔離して試す」）は、ふだんの NEMU. と一緒に動かせる。
//!
//! 終わるとちゅう（お別れのセリフのあいだ、長くて 5 秒）に起動されたら、終わったあとに、その exe を起動し直す（起動したのに何も出ない、をなくす）。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::AppHandle;

/// 起動の準備（`lib.rs` の setup）が終わったか。それまでは、これから自分でウィンドウを開くので何もしない
static READY: AtomicBool = AtomicBool::new(false);
/// 終わるとちゅうに起動された exe。終わったあとに起動する
static NEXT: Mutex<Option<PathBuf>> = Mutex::new(None);

/// プラグインを入れる。2 つ目がほかの準備を始める前に終わるように、いちばん先に入れる
pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_single_instance::init(|app, args, cwd| {
        if crate::tray::is_quitting() {
            *NEXT.lock().unwrap_or_else(|e| e.into_inner()) = exe_path(&args, &cwd);
        } else if READY.load(Ordering::Relaxed) {
            crate::shortcut::open_chat(app);
        }
    })
}

/// 起動の準備が終わった
pub fn ready() {
    READY.store(true, Ordering::Relaxed);
}

/// アプリが終わるとき：終わるとちゅうに起動されていたら、その exe を起動する
pub fn exited(app: &AppHandle) {
    let next = NEXT.lock().unwrap_or_else(|e| e.into_inner()).take();
    let Some(exe) = next.filter(|exe| exe.is_file()) else {
        return;
    };
    // 先に「動いている」の印を外す（外す前に起動すると、また 2 つ目として終わってしまう）
    tauri_plugin_single_instance::destroy(app);
    if let Err(e) = std::process::Command::new(&exe).spawn() {
        eprintln!("NEMU. を起動し直せなかった: {e}");
    }
}

/// 2 つ目の引数の先頭（exe の場所）。相対パスなら、2 つ目が起動されたフォルダから数える
fn exe_path(args: &[String], cwd: &str) -> Option<PathBuf> {
    let exe = args.first().filter(|exe| !exe.is_empty())?;
    Some(Path::new(cwd).join(exe))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_second_launch_is_found_from_its_own_folder() {
        let cwd = if cfg!(windows) { "C:\\apps" } else { "/apps" };
        let full = Path::new(cwd).join("trial").join("nemu.exe");
        let args = |exe: &str| vec![exe.to_string(), "--flag".to_string()];
        assert_eq!(exe_path(&args(full.to_str().unwrap()), "elsewhere"), Some(full));
        assert_eq!(exe_path(&args("nemu.exe"), cwd), Some(Path::new(cwd).join("nemu.exe")));
        assert_eq!(exe_path(&args(""), cwd), None);
        assert_eq!(exe_path(&[], cwd), None);
    }

    /// あとに入れると、2 つ目がショートカットキーなどを取り合ってから終わる
    #[test]
    fn the_plugin_comes_first() {
        let lib = include_str!("lib.rs");
        let first = lib.split(".plugin(").nth(1).expect("プラグインがない");
        assert!(first.starts_with("single::plugin()"));
    }
}
