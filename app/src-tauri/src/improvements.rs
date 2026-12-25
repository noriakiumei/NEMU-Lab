//! 改善の切り替え。設定の「デバッグ」でオンにした改善の id を、フロントエンドから受け取って覚えておく。
//! 一覧と残す場所はフロントエンド（`app/src/improvements.json`・`improvements.ts`）。NEMU. のウィンドウが、起動したときと
//! 切り替えたときに渡すので、ここではファイルに残さない。受け取るまでは全部オフ（いままでどおり）。

use std::path::Path;
use std::sync::Mutex;

/// 記憶を探すとき、ひらがなとカタカナ・全角と半角を区別しない
pub const MEMORY_FUZZY: &str = "memory-fuzzy";
/// 夜と、席を外しているあいだは、自分から雑談を始めない
pub const QUIET_NIGHT: &str = "quiet-night";
/// 設定のファイルを、書き終えてから置きかえる
pub const SAFE_SAVE: &str = "safe-save";

static ON: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// その改善がオンか
pub fn on(id: &str) -> bool {
    ON.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|x| x == id)
}

/// オンの改善を、丸ごと入れ替える
#[tauri::command]
pub fn improvements_set(ids: Vec<String>) {
    *ON.lock().unwrap_or_else(|e| e.into_inner()) = ids;
}

/// 設定などのファイルを書く。`SAFE_SAVE` がオンなら、一時ファイルに書き終えてから置きかえる（途中で落ちても、前の中身が残る）
pub fn write(path: &Path, text: &str) -> std::io::Result<()> {
    if on(SAFE_SAVE) {
        crate::folder::write_atomic(path, text.as_bytes())
    } else {
        std::fs::write(path, text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Rust で使う id が、画面の一覧にもある（ないと、オンにできない）
    #[test]
    fn every_id_is_in_the_list() {
        let list: serde_json::Value = serde_json::from_str(include_str!("../../src/improvements.json")).unwrap();
        let ids: Vec<&str> = list["items"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        for id in [MEMORY_FUZZY, QUIET_NIGHT, SAFE_SAVE] {
            assert!(ids.contains(&id), "improvements.json に {id} がない");
            assert!(!on(id), "{id} が、はじめからオンになっている");
        }
    }
}
