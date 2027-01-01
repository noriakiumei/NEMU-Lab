//! チャットの記録（画面に出すやりとり）を、部屋ごとにドキュメント\NEMU\chat\<部屋>.jsonl に残す。
//! 1 行が 1 つの発言（`app/src/chat.ts` の Turn に id を足したもの）。ファイルにしたのは、クラウドの同期（`crate::sync`）で
//! ほかの PC とそろえるため。行ごとなので、2 台で同時に話しても、同期は行を足し合わせるだけで混ざる。
//!
//! 画面は記録を丸ごと送ってくる（`chat_history_save`）。そのあいだに同期でファイルが変わっていることがあるので、
//! 画面が前に受け取った記録（BASE）・画面の記録・いまのファイルの 3 つを発言の id でくらべて混ぜる。
//! 消したもの（忘れたこと・記録を消す）も、id がなくなったことで伝わる。

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};

use super::Room;

/// 残しておく発言の数（画面の KEEP と同じ）
pub const KEEP: usize = 100;
/// ほかの PC で話した続きを頭脳に渡すときの発言の数
const CONTEXT_TURNS: usize = 10;

/// 画面が最後に受け取った記録（部屋ごと）。3 つでくらべるときの元
static BASE: Mutex<Vec<(Room, Vec<Value>)>> = Mutex::new(Vec::new());
/// 同期でほかの PC の発言が届いた部屋。次にその部屋で話すとき、最近のやりとりを頭脳に渡す
static FROM_ELSEWHERE: Mutex<Vec<Room>> = Mutex::new(Vec::new());

const ROOMS: [Room; 3] = [Room::Nemu, Room::Nelka, Room::Group];

pub fn name(room: Room) -> &'static str {
    match room {
        Room::Nemu => "nemu",
        Room::Nelka => "nelka",
        Room::Group => "group",
    }
}

/// 同期のパス（chat/<部屋>.jsonl）から部屋を引く
pub fn room_of(path: &str) -> Option<Room> {
    let file = path.strip_prefix("chat/")?.strip_suffix(".jsonl")?;
    ROOMS.into_iter().find(|r| name(*r) == file)
}

fn file(root: &Path, room: Room) -> PathBuf {
    root.join("chat").join(format!("{}.jsonl", name(room)))
}

/// 発言の id。画面が付けていなければ、だれが・いつ・何を言ったかから作る（どの PC でも同じ id になる）
fn id_of(turn: &Value) -> String {
    if let Some(id) = turn.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    let key = format!(
        "{}|{}|{}|{}",
        turn.get("from").and_then(Value::as_str).unwrap_or(""),
        turn.get("at").and_then(Value::as_f64).unwrap_or(0.0),
        turn.get("text").and_then(Value::as_str).unwrap_or(""),
        turn.get("photo").and_then(Value::as_str).unwrap_or(""),
    );
    let digest = Sha256::digest(key.as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// 発言に id を付けたもの。発言でないもの（オブジェクトでないもの）は捨てる。
/// 時刻のない発言（前のアプリの記録）には、1 つ前の発言の時刻を付ける（時刻の順に並べたときに、場所が変わらないように）
fn with_ids(turns: Vec<Value>) -> Vec<Value> {
    let mut last_at = 0.0;
    turns
        .into_iter()
        .filter(Value::is_object)
        .map(|mut turn| {
            match turn.get("at").and_then(Value::as_f64) {
                Some(at) => last_at = at,
                None => turn["at"] = serde_json::json!(last_at),
            }
            let id = id_of(&turn);
            turn["id"] = Value::String(id);
            turn
        })
        .collect()
}

/// 同じ id は後ろのものを残し、時刻の順に並べて、新しい KEEP 件にする
fn tidy(turns: Vec<Value>) -> Vec<Value> {
    let mut last = HashMap::new();
    for (i, turn) in turns.iter().enumerate() {
        last.insert(id_of(turn), i);
    }
    let mut kept: Vec<(usize, Value)> = turns.into_iter().enumerate().filter(|(i, t)| last.get(&id_of(t)) == Some(i)).collect();
    let at = |t: &Value| t.get("at").and_then(Value::as_f64).unwrap_or(0.0);
    kept.sort_by(|(i, a), (j, b)| at(a).total_cmp(&at(b)).then(i.cmp(j)));
    let skip = kept.len().saturating_sub(KEEP);
    kept.into_iter().skip(skip).map(|(_, t)| t).collect()
}

/// 画面の記録 `ours` と、ファイルの記録 `theirs` を、画面が前に受け取った `base` をもとに混ぜる。
/// 両方で変わった発言は画面のもの。片方で消して、もう片方で変えていない発言は消す
fn merge(base: &[Value], ours: Vec<Value>, theirs: Vec<Value>) -> Vec<Value> {
    let base: HashMap<String, &Value> = base.iter().map(|t| (id_of(t), t)).collect();
    let ours_ids: HashSet<String> = ours.iter().map(id_of).collect();
    let theirs_map: HashMap<String, &Value> = theirs.iter().map(|t| (id_of(t), t)).collect();
    let mut merged = Vec::new();
    for turn in &ours {
        let id = id_of(turn);
        match (base.get(&id), theirs_map.get(&id)) {
            // 向こうで変わって、こちらは変えていない
            (Some(b), Some(t)) if *b == turn => merged.push((*t).clone()),
            // 向こうで消して、こちらは変えていない
            (Some(b), None) if *b == turn => {}
            _ => merged.push(turn.clone()),
        }
    }
    for turn in theirs.iter() {
        let id = id_of(turn);
        if ours_ids.contains(&id) {
            continue;
        }
        match base.get(&id) {
            // こちらで消して、向こうは変えていない
            Some(b) if *b == turn => {}
            _ => merged.push(turn.clone()),
        }
    }
    tidy(merged)
}

/// 記録を読む。`strict` なら、ファイルがあるのに読めないとき（ほかのアプリが開いているなど）はエラーにする。
/// 空として扱うと、残すときに「全部消した」と取り違えて、前の発言が消える
fn read(root: &Path, room: Room, strict: bool) -> Result<Vec<Value>, String> {
    let text = match std::fs::read_to_string(file(root, room)) {
        Ok(text) => text,
        Err(e) if strict && e.kind() != std::io::ErrorKind::NotFound => return Err(format!("チャットの記録を読めなかった: {e}")),
        Err(_) => return Ok(Vec::new()),
    };
    let turns = text.lines().filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok()).collect();
    Ok(tidy(with_ids(turns)))
}

fn strict() -> bool {
    crate::improvements::on(crate::improvements::KEEP_HISTORY)
}

fn write(root: &Path, room: Room, turns: &[Value]) -> Result<(), String> {
    let path = file(root, room);
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut text = String::new();
    for turn in turns {
        text.push_str(&serde_json::to_string(turn).map_err(|e| e.to_string())?);
        text.push('\n');
    }
    crate::folder::write_atomic(&path, text.as_bytes()).map_err(|e| e.to_string())
}

fn set_base(room: Room, turns: &[Value]) {
    let mut base = BASE.lock().unwrap_or_else(|e| e.into_inner());
    base.retain(|(r, _)| *r != room);
    base.push((room, turns.to_vec()));
}

fn base_of(room: Room) -> Option<Vec<Value>> {
    let base = BASE.lock().unwrap_or_else(|e| e.into_inner());
    base.iter().find(|(r, _)| *r == room).map(|(_, t)| t.clone())
}

/// 画面の記録を、いまのファイルと混ぜて残し、混ぜた記録を返す
fn save_in(root: &Path, room: Room, turns: Vec<Value>, strict: bool) -> Result<(Vec<Value>, bool), String> {
    let _lock = crate::memory::file_lock();
    let theirs = read(root, room, strict)?;
    // はじめて受け取るとき（前のアプリの記録を移すときなど）は、どちらも消さずに足し合わせる
    let base = base_of(room).unwrap_or_default();
    let merged = merge(&base, with_ids(turns), theirs.clone());
    let changed = merged != theirs;
    if changed {
        write(root, room, &merged)?;
    }
    set_base(room, &merged);
    Ok((merged, changed))
}

/// 部屋 `room` の記録を読む
#[tauri::command]
pub async fn chat_history_load(room: Room) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = crate::folder::root();
        let _lock = crate::memory::file_lock();
        let turns = read(&root, room, strict())?;
        set_base(room, &turns);
        Ok(turns)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 画面の記録を残す。同期で届いた発言と混ぜた記録を返す（画面はこれに置き換える）
#[tauri::command]
pub async fn chat_history_save(room: Room, turns: Vec<Value>) -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (merged, changed) = save_in(&crate::folder::root(), room, turns, strict())?;
        if changed {
            crate::sync::soon();
        }
        Ok(merged)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 同期でファイルが変わった（ほかの PC の発言が届いた）。画面に読み直してもらい、次に話すときに頭脳へ続きを渡す
pub fn synced(app: &AppHandle, paths: &[String]) {
    let rooms: Vec<Room> = paths.iter().filter_map(|p| room_of(p)).collect();
    if rooms.is_empty() {
        return;
    }
    {
        let mut marked = FROM_ELSEWHERE.lock().unwrap_or_else(|e| e.into_inner());
        for room in &rooms {
            if !marked.contains(room) {
                marked.push(*room);
            }
        }
    }
    let names: Vec<&str> = rooms.iter().map(|r| name(*r)).collect();
    let _ = app.emit_to("settings", "chat-history", names);
}

/// ほかの PC で話した続きが、まだ頭脳に渡っていないか
pub fn waits(room: Room) -> bool {
    FROM_ELSEWHERE.lock().unwrap_or_else(|e| e.into_inner()).contains(&room)
}

/// ほかの PC で話した続きがあれば、頭脳に渡す前置き（最近のやりとり）。一度渡したら消す
pub fn context_from_elsewhere(room: Room) -> Option<String> {
    {
        let mut marked = FROM_ELSEWHERE.lock().unwrap_or_else(|e| e.into_inner());
        let found = marked.iter().position(|r| *r == room)?;
        marked.remove(found);
    }
    let turns = {
        let _lock = crate::memory::file_lock();
        read(&crate::folder::root(), room, false).unwrap_or_default()
    };
    context_text(&turns)
}

fn context_text(turns: &[Value]) -> Option<String> {
    let lines: Vec<String> = turns
        .iter()
        .filter(|t| !t.get("failed").and_then(Value::as_bool).unwrap_or(false))
        .filter_map(|t| {
            let who = match t.get("from").and_then(Value::as_str)? {
                "user" => "使う人",
                "nemu" => "ネム",
                "nelka" => "ネルカ",
                _ => return None,
            };
            let text = super::outline(t.get("text").and_then(Value::as_str).unwrap_or(""));
            let files: Vec<&str> = t["files"].as_array().into_iter().flatten().filter_map(|f| f["name"].as_str()).collect();
            let text = match text.trim() {
                "" if t.get("photo").is_some() => "（写真）".to_string(),
                "" if !files.is_empty() => format!("（ファイル：{}）", files.join("、")),
                text => text.to_string(),
            };
            (!text.is_empty()).then(|| format!("{who}：{text}"))
        })
        .collect();
    if lines.is_empty() {
        return None;
    }
    let recent = &lines[lines.len().saturating_sub(CONTEXT_TURNS)..];
    Some(format!(
        "（ここまでのやりとりの一部は、使う人のほかの PC で話したもの。最近のやりとり：\n{}\n）",
        recent.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn turn(id: &str, from: &str, text: &str, at: u64) -> Value {
        json!({ "id": id, "from": from, "text": text, "at": at })
    }

    fn ids(turns: &[Value]) -> Vec<String> {
        turns.iter().map(id_of).collect()
    }

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-history-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn both_sides_add_and_both_are_kept_in_time_order() {
        let base = vec![turn("a", "user", "おはよ", 1)];
        let ours = vec![base[0].clone(), turn("b", "nemu", "おはよ～", 3)];
        let theirs = vec![base[0].clone(), turn("c", "user", "ノートから", 2)];
        assert_eq!(ids(&merge(&base, ours, theirs)), ["a", "c", "b"]);
    }

    #[test]
    fn a_deletion_on_either_side_sticks() {
        let base = vec![turn("a", "user", "ひみつ", 1), turn("b", "nemu", "ふーん", 2)];
        // こちらで忘れた
        let ours = vec![base[1].clone()];
        assert_eq!(ids(&merge(&base, ours, base.clone())), ["b"]);
        // 向こうで記録を消した
        assert!(merge(&base, base.clone(), Vec::new()).is_empty());
    }

    #[test]
    fn a_reaction_added_elsewhere_comes_through() {
        let base = vec![turn("a", "user", "見て", 1)];
        let mut reacted = base[0].clone();
        reacted["reactions"] = json!([{ "from": "nemu", "emoji": "👍" }]);
        let merged = merge(&base, base.clone(), vec![reacted.clone()]);
        assert_eq!(merged, vec![reacted]);
    }

    #[test]
    fn turns_without_an_id_get_the_same_id_everywhere() {
        let a = json!({ "from": "user", "text": "やあ", "at": 5 });
        assert_eq!(id_of(&a), id_of(&a.clone()));
        let merged = merge(&[], with_ids(vec![a.clone()]), with_ids(vec![a]));
        assert_eq!(merged.len(), 1);
    }

    #[test]
    fn the_file_keeps_only_the_newest_turns_and_unions_on_first_save() {
        let root = temp_root("keep");
        let old: Vec<Value> = (0..KEEP as u64).map(|i| turn(&format!("o{i}"), "user", "x", i)).collect();
        write(&root, Room::Group, &old).unwrap();
        // 前のアプリ（localStorage）の記録を、はじめて残す
        let (merged, changed) = save_in(&root, Room::Group, vec![turn("new", "nemu", "y", 1000)], false).unwrap();
        assert!(changed);
        assert_eq!(merged.len(), KEEP);
        assert_eq!(id_of(merged.last().unwrap()), "new");
        assert_eq!(read(&root, Room::Group, false).unwrap(), merged);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn duplicate_lines_from_a_merge_collapse_to_the_last_one() {
        let root = temp_root("dup");
        let path = file(&root, Room::Nemu);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut reacted = turn("a", "user", "見て", 1);
        reacted["reactions"] = json!([{ "from": "nemu", "emoji": "👍" }]);
        let text = format!("{}\n{}\nこわれた行\n", turn("a", "user", "見て", 1), reacted);
        std::fs::write(&path, text).unwrap();
        assert_eq!(read(&root, Room::Nemu, false).unwrap(), vec![reacted]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn old_turns_without_a_time_stay_where_they_were() {
        let turns = with_ids(vec![json!({ "from": "user", "text": "a", "at": 5 }), json!({ "from": "nemu", "text": "b" }), json!({ "from": "user", "text": "c", "at": 9 })]);
        let tidied = tidy(turns);
        let texts: Vec<&str> = tidied.iter().map(|t| t["text"].as_str().unwrap()).collect();
        assert_eq!(texts, ["a", "b", "c"]);
    }

    #[test]
    fn context_lists_the_recent_lines() {
        let turns: Vec<Value> = (0..12).map(|i| turn(&format!("t{i}"), if i % 2 == 0 { "user" } else { "nemu" }, &format!("{i}"), i)).collect();
        let text = context_text(&turns).unwrap();
        assert!(text.contains("使う人：2") && text.contains("ネム：11"));
        assert!(!text.contains("使う人：0\n"));
        let file = json!({ "from": "user", "text": "", "at": 1, "files": [{ "name": "課題.docx", "path": "x" }] });
        assert!(context_text(&[file]).unwrap().contains("使う人：（ファイル：課題.docx）"));
        assert_eq!(room_of("chat/group.jsonl"), Some(Room::Group));
        assert_eq!(room_of("chat/other.jsonl"), None);
    }

    #[test]
    fn an_unreadable_record_is_not_taken_as_cleared() {
        let root = std::env::temp_dir().join(format!("nemu-history-unreadable-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        // 読もうとするとエラーになるもの（同じ名前のフォルダ）を置く
        std::fs::create_dir_all(file(&root, Room::Nelka)).unwrap();
        assert!(read(&root, Room::Nelka, true).is_err());
        assert_eq!(read(&root, Room::Nelka, false).unwrap(), Vec::<Value>::new());
        assert!(save_in(&root, Room::Nelka, vec![turn("a", "user", "x", 1)], true).is_err());
        // ファイルがないのは、エラーではない
        assert_eq!(read(&root, Room::Nemu, true).unwrap(), Vec::<Value>::new());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
