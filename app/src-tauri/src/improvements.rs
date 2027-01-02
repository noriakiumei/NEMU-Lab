//! 改善の切り替え。設定の「デバッグ」でオンにした改善の id を、フロントエンドから受け取って覚えておく。
//! 一覧と残す場所はフロントエンド（`app/src/improvements.json`・`improvements.ts`）。NEMU. のウィンドウが、起動したときと
//! 切り替えたときに渡す。ウィンドウができる前に読むもの（箱庭・ルーティンなど）でも使えるように、写しをアプリのデータの
//! フォルダの `improvements.json` に残し、起動したときに読む。全部オフなら、写しは置かない。

use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::de::DeserializeOwned;
use tauri::Manager;

/// 記憶を探すとき、ひらがなとカタカナ・全角と半角を区別しない
pub const MEMORY_FUZZY: &str = "memory-fuzzy";
/// 後で分かったことで、前の出来事の見方を足す（`memory/rethink.rs`。決定 105）
pub const MEMORY_RETHINK: &str = "memory-rethink";
/// 使う人のことばから、関係のある日記の行が 1 つ浮かぶ（`memory/assoc.rs`。決定 105）
pub const MEMORY_ASSOC: &str = "memory-assoc";
/// 大きな出来事があると、似た前の出来事も忘れにくくする（`will/past.rs`。決定 105）
pub const MEMORY_SPILL: &str = "memory-spill";
/// 設定のファイルを、書き終えてから置きかえる
pub const SAFE_SAVE: &str = "safe-save";

/// 家のウィンドウを、前に閉じた大きさと場所で開く（`home_window.rs`）
pub const WINDOW_PLACE: &str = "window-place";

/// 夜は、通知の音を鳴らさない
pub const NIGHT_TOAST: &str = "night-toast";

/// 読めなくなった記録を、初期の状態で上書きする前に、写しを残す
pub const RESCUE: &str = "rescue";

/// チャットの記録を一時的に読めなかったときに、「全部消した」と取り違えない
pub const KEEP_HISTORY: &str = "keep-history";

/// 送れないファイルがあっても、残りの同期を続ける（`sync/engine.rs`）
pub const SYNC_SKIP: &str = "sync-skip";

/// 使う人が話している途中で、短い声の相づちを打つ（`hear/nod.rs`）
pub const VOICE_NOD: &str = "voice-nod";

/// 相づちを打つところを、MaAI の予測で決める（`hear/maai.rs`）
pub const MAAI_NOD: &str = "maai-nod";

/// 相づちを打つ間隔を縮め、MaAI のしきい値を下げる（`hear/nod.rs`）
pub const NOD_MORE: &str = "nod-more";

/// 相づち・あいさつ・お礼などの短い声かけに、AI に送らず返す（`hear/local.rs`）
pub const LOCAL_REPLY: &str = "local-reply";

/// 次の反応を予測して、返事を早く始める（`hear/predict.rs`。決定 103）
pub const GUESS_REPLY: &str = "guess-reply";

/// 顔の向きで、NEMU. に話しているかを見分ける（`hear/facing.rs`。決定 111）。いまは記録だけ
pub const FACE_ADDRESS: &str = "face-address";

/// ネムが推測を残し、指摘されたら似た推測の自信も下げる（`talk/guess.rs`）
pub const GUESS_LOOK_BACK: &str = "guess-look-back";

static ON: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// その改善がオンか
pub fn on(id: &str) -> bool {
    ON.lock().unwrap_or_else(|e| e.into_inner()).iter().any(|x| x == id)
}

/// 画面と同じ一覧
const LIST: &str = include_str!("../../src/improvements.json");

/// 頭脳に教える、機能の一覧とオン・オフ（道具 `my_features`）。`query` に合うものは、中身も書く
pub fn describe(query: &str, on: impl Fn(&str) -> bool) -> String {
    let list: serde_json::Value = serde_json::from_str(LIST).unwrap_or_default();
    let items: Vec<[&str; 4]> = list["items"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|x| ["id", "label", "now", "look"].map(|k| x[k].as_str().unwrap_or_default()))
        .collect();
    let state = |id: &str| if on(id) { "オン" } else { "オフ" };
    let hits: Vec<String> = items
        .iter()
        .filter(|[_, label, now, look]| !query.is_empty() && [label, now, look].iter().any(|t| t.contains(query)))
        .map(|[id, label, now, look]| format!("- {label}：いまは{}\n  オフのとき：{now}\n  オンにするには設定の「デバッグ」。{look}", state(id)))
        .collect();
    let body = if hits.is_empty() {
        items.iter().map(|[id, label, ..]| format!("- {label}：{}", state(id))).collect::<Vec<_>>().join("\n")
    } else {
        hits.join("\n")
    };
    format!("設定の「デバッグ」で切り替えられる機能（くわしくは、名前の中のことばを query に入れて調べる）。ここにない機能もあるので、載っていないだけで「できない」と言わない。\n{body}")
}

/// オンの改善を、丸ごと入れ替える
#[tauri::command]
pub fn improvements_set(app: tauri::AppHandle, ids: Vec<String>) {
    if let Some(copy) = copy_file(&app) {
        if let Err(e) = keep_copy(&copy, &ids) {
            eprintln!("改善の切り替えの写しを残せなかった: {e}");
        }
    }
    *ON.lock().unwrap_or_else(|e| e.into_inner()) = ids;
    if !on(WINDOW_PLACE) {
        crate::home_window::forget(&app);
    }
}

/// 起動したときに、ほかの記録より先に呼ぶ：前に渡された改善を読む
pub fn init(app: &tauri::AppHandle) {
    if let Some(ids) = copy_file(app).and_then(|path| read_copy(&path)) {
        *ON.lock().unwrap_or_else(|e| e.into_inner()) = ids;
    }
}

fn copy_file(app: &tauri::AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join("improvements.json"))
}

fn read_copy(path: &Path) -> Option<Vec<String>> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

fn keep_copy(path: &Path, ids: &[String]) -> std::io::Result<()> {
    if ids.is_empty() {
        return match std::fs::remove_file(path) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        };
    }
    if read_copy(path).as_deref() == Some(ids) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    replace(path, &serde_json::to_string(ids)?)
}

/// 記録のファイル（JSON）を読む。ないとき・読めないときは None（呼んだ側が初期の状態にする）。
/// `RESCUE` がオンなら、ほかのアプリが開いていて読めないときは少し待って読み直し、中身が壊れていたら `.broken` の写しを残す
pub fn read_json<T: DeserializeOwned>(path: &Path) -> Option<T> {
    read_json_with(path, on(RESCUE))
}

fn read_json_with<T: DeserializeOwned>(path: &Path, rescue: bool) -> Option<T> {
    let mut tries = if rescue { 5 } else { 1 };
    let bytes = loop {
        match std::fs::read(path) {
            Ok(bytes) => break bytes,
            Err(e) if e.kind() == ErrorKind::NotFound => return None,
            Err(e) => {
                tries -= 1;
                if tries == 0 {
                    eprintln!("{} を読めなかった: {e}", path.display());
                    return None;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    };
    match serde_json::from_slice(&bytes) {
        Ok(value) => Some(value),
        Err(e) => {
            eprintln!("{} の中身を読めなかった: {e}", path.display());
            if rescue && !bytes.is_empty() {
                let mut kept = path.as_os_str().to_owned();
                kept.push(format!(".{}.broken", chrono::Local::now().format("%Y%m%d-%H%M%S")));
                if let Err(e) = std::fs::write(&kept, &bytes) {
                    eprintln!("壊れた記録の写しを残せなかった: {e}");
                }
            }
            None
        }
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

    #[test]
    fn tells_what_can_be_switched_and_how_it_is_now() {
        let found = describe("相づち", |id| id == VOICE_NOD);
        assert!(found.contains("話している途中で、短く相づちを打つ：いまはオン"), "{found}");
        assert!(found.contains("MaAI の予測で決める（試し）：いまはオフ"), "{found}");
        // 見つからないことばなら、全部の名前とオン・オフ
        let all = describe("そんな機能はない", |_| false);
        assert!(all.contains("話している途中で、短く相づちを打つ：オフ") && !all.contains("オフのとき"), "{all}");
    }

    /// Rust で使う id が、画面の一覧にもある（ないと、オンにできない）
    #[test]
    fn every_id_is_in_the_list() {
        let list: serde_json::Value = serde_json::from_str(include_str!("../../src/improvements.json")).unwrap();
        let ids: Vec<&str> = list["items"].as_array().unwrap().iter().filter_map(|x| x["id"].as_str()).collect();
        for id in [MEMORY_FUZZY, MEMORY_RETHINK, MEMORY_ASSOC, MEMORY_SPILL, SAFE_SAVE, WINDOW_PLACE, NIGHT_TOAST, VOICE_NOD, NOD_MORE, LOCAL_REPLY, GUESS_LOOK_BACK] {
            assert!(ids.contains(&id), "improvements.json に {id} がない");
            assert!(!on(id), "{id} が、はじめからオンになっている");
        }
    }

    #[test]
    fn keeps_a_copy_of_a_broken_record() {
        let dir = std::env::temp_dir().join(format!("nemu-rescue-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("state.json");
        let files = || std::fs::read_dir(&dir).unwrap().count();
        assert_eq!(read_json_with::<Vec<u8>>(&path, true), None);
        std::fs::write(&path, "[1, 2").unwrap();
        assert_eq!(read_json_with::<Vec<u8>>(&path, false), None);
        assert_eq!(files(), 1);
        assert_eq!(read_json_with::<Vec<u8>>(&path, true), None);
        assert_eq!(files(), 2);
        std::fs::write(&path, "[1, 2]").unwrap();
        assert_eq!(read_json_with::<Vec<u8>>(&path, true), Some(vec![1, 2]));
        assert_eq!(files(), 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_copy_of_the_switches_exists_only_while_something_is_on() {
        let dir = std::env::temp_dir().join(format!("nemu-switches-{}", std::process::id()));
        let path = dir.join("improvements.json");
        let ids = vec![RESCUE.to_string()];
        keep_copy(&path, &[]).unwrap();
        keep_copy(&path, &ids).unwrap();
        assert_eq!(read_copy(&path), Some(ids));
        keep_copy(&path, &[]).unwrap();
        assert_eq!(read_copy(&path), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
