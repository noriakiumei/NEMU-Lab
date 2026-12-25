//! 改善の切り替え。設定の「デバッグ」でオンにした改善の id を、フロントエンドから受け取って覚えておく。
//! 一覧と残す場所はフロントエンド（`app/src/improvements.json`・`improvements.ts`）。NEMU. のウィンドウが、起動したときと
//! 切り替えたときに渡すので、ここではファイルに残さない。受け取るまでは全部オフ（いままでどおり）。

use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// 記憶を探すとき、ひらがなとカタカナ・全角と半角を区別しない
pub const MEMORY_FUZZY: &str = "memory-fuzzy";
/// 夜と、席を外しているあいだは、自分から雑談を始めない
pub const QUIET_NIGHT: &str = "quiet-night";
/// 設定のファイルを、書き終えてから置きかえる
pub const SAFE_SAVE: &str = "safe-save";

/// 家のウィンドウを、前に閉じた大きさと場所で開く（`home_window.rs`）
pub const WINDOW_PLACE: &str = "window-place";

/// 夜は、通知の音を鳴らさない
pub const NIGHT_TOAST: &str = "night-toast";

static ON: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// その改善がオンか
pub fn on(id: &str) -> bool {
    ON.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|x| x == id)
}

/// オンの改善を、丸ごと入れ替える
#[tauri::command]
pub fn improvements_set(app: tauri::AppHandle, ids: Vec<String>) {
    *ON.lock().unwrap_or_else(|e| e.into_inner()) = ids;
    if !on(WINDOW_PLACE) {
        crate::home_window::forget(&app);
    }
}

/// 設定などのファイルを書く。`SAFE_SAVE` がオンなら、一時ファイルに書き終えてから置きかえる（途中で落ちても、前の中身が残る）
pub fn write(path: &Path, text: &str) -> std::io::Result<()> {
    if on(SAFE_SAVE) {
        replace(path, text)
    } else {
        std::fs::write(path, text)
    }
}

/// 一時ファイルの名前は、書くたびに変える（同期も `folder::write_atomic` で同じファイルを書くので、名前が同じだと取り合う）
fn replace(path: &Path, text: &str) -> std::io::Result<()> {
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let mut temp = path.as_os_str().to_owned();
    temp.push(format!(".{}-{}.tmp", std::process::id(), COUNT.fetch_add(1, Ordering::Relaxed)));
    let temp = std::path::PathBuf::from(temp);
    let written = std::fs::File::create(&temp).and_then(|mut file| {
        file.write_all(text.as_bytes())?;
        // 電源が落ちても、空のファイルに置きかわらないように、置きかえる前にディスクまで書く
        file.sync_all()
    });
    let result = written.and_then(|()| std::fs::rename(&temp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_the_file_and_leaves_nothing_behind() {
        let dir = std::env::temp_dir().join(format!("nemu-improvements-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("a.json");
        std::fs::write(&path, "前の長い中身").unwrap();
        replace(&path, "次").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "次");
        // 置きかえられないとき（同じ名前のフォルダ）は、失敗を返して、一時ファイルも消す
        std::fs::create_dir_all(dir.join("b.json").join("c")).unwrap();
        assert!(replace(&dir.join("b.json"), "x").is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Rust で使う id が、画面の一覧にもある（ないと、オンにできない）
    #[test]
    fn every_id_is_in_the_list() {
        let list: serde_json::Value = serde_json::from_str(include_str!("../../src/improvements.json")).unwrap();
        let ids: Vec<&str> = list["items"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        for id in [MEMORY_FUZZY, QUIET_NIGHT, SAFE_SAVE, WINDOW_PLACE, NIGHT_TOAST] {
            assert!(ids.contains(&id), "improvements.json に {id} がない");
            assert!(!on(id), "{id} が、はじめからオンになっている");
        }
    }
}
