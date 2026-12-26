//! 見て覚えた踊りの「関節の点」（決定 062 の追記）：動画を見たときに読み取った、人の関節の場所だけを、踊りごとに残す。
//! 画像も音も入っていない。使う人が PC を使っていないあいだに、画面側（`app/src/dance/notes.ts`）が、ここから踊りを解き直す。
//! 置き場所は、踊りのフォルダの中の `notes\<踊りの id>.json`。踊りを忘れたら、点も消す。外へは送らない。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;

use super::{practice, valid, Dance};

/// 1 本の動画の点の大きさの上限（バイト。60 秒・1 秒に 18 枚で 2 MB ほど）と、1 つの踊りに残す動画の数
const MAX_TAKE: usize = 6 * 1024 * 1024;
const MAX_TAKES: usize = 8;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Notes {
    version: u32,
    /// この点から、いまの踊りを作った解き方の版（`notes.ts` の SOLVER）
    solver: u32,
    /// 動画ごとの点。中身は画面側が決める
    takes: Vec<Value>,
}

/// 点の頭だけ（版と、動画の数）。解き直すものを探すときは、中身を組み立てない
#[derive(Deserialize)]
struct Head {
    version: u32,
    solver: u32,
    takes: Vec<serde::de::IgnoredAny>,
}

/// この版より古い点が 1 つもないと分かっている版（0 は、まだ調べていない）。点を書いたら 0 に戻す。
/// 使っていないあいだ、毎分すべての点のファイルを読み直さないため
static CLEAN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

fn dir() -> PathBuf {
    super::folder().join("notes")
}

fn path(dir: &Path, id: &str) -> PathBuf {
    dir.join(format!("{id}.json"))
}

fn read(dir: &Path, id: &str) -> Option<Notes> {
    let path = path(dir, id);
    if !valid(id) || !std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() as usize <= MAX_TAKE * MAX_TAKES) {
        return None;
    }
    let notes: Notes = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    (notes.version == 1 && !notes.takes.is_empty() && notes.takes.len() <= MAX_TAKES).then_some(notes)
}

/// 点の版と、動画の数だけを読む
fn head(dir: &Path, id: &str) -> Option<(u32, usize)> {
    let path = path(dir, id);
    if !valid(id) || !std::fs::metadata(&path).is_ok_and(|m| m.is_file() && m.len() as usize <= MAX_TAKE * MAX_TAKES) {
        return None;
    }
    let head: Head = serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()?;
    (head.version == 1 && !head.takes.is_empty() && head.takes.len() <= MAX_TAKES).then_some((head.solver, head.takes.len()))
}

/// 踊りに書いてある「何本見たか」（なければ 1）
fn seen(dance: &Dance) -> usize {
    dance.rest.get("seen").and_then(Value::as_u64).map_or(1, |n| n as usize)
}

fn write(dir: &Path, id: &str, notes: &Notes) -> Result<(), String> {
    let text = serde_json::to_string(notes).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    crate::folder::write_atomic(&path(dir, id), text.as_bytes()).map_err(|e| e.to_string())
}

/// 踊り `id` の点を消す（踊りを忘れた・点が使えなくなった）
pub(super) fn forget(id: &str) {
    if valid(id) {
        let _ = std::fs::remove_file(path(&dir(), id));
    }
}

/// 見終えた動画の点を残す。merged（前に覚えた踊りに混ぜた）なら、前の点に足す。前の点がなければ、残さない
/// （1 本めの点がないと、解き直せない）。混ぜていなければ、新しく置く
fn keep_in(dir: &Path, id: &str, take: Value, solver: u32, merged: bool) -> Result<(), String> {
    if !valid(id) || serde_json::to_string(&take).map_err(|e| e.to_string())?.len() > MAX_TAKE {
        return Err("点を残せない".into());
    }
    let notes = if merged {
        let Some(mut notes) = read(dir, id).filter(|n| n.takes.len() < MAX_TAKES) else { return Ok(()) };
        notes.takes.push(take);
        // 混ぜた踊りは、いまの解き方で作ったものと、前の版で作ったものが混ざる。古いほうの版のままにして、解き直しに回す
        notes.solver = notes.solver.min(solver);
        notes
    } else {
        Notes { version: 1, solver, takes: vec![take] }
    };
    write(dir, id, &notes)
}

/// 踊りの一覧を持ったまま書く（そのあいだに踊りを消されて、点だけが残らないように）。踊りがもうなければ、書かない
pub(super) fn keep(id: &str, take: Value, solver: u32, merged: bool) {
    super::with(|dances| {
        if !dances.iter().any(|d| d.id == id) {
            return;
        }
        if let Err(e) = keep_in(&dir(), id, take, solver, merged) {
            eprintln!("見て覚えた踊りの点を残せなかった: {e}");
        }
        CLEAN.store(0, std::sync::atomic::Ordering::Relaxed);
    });
}

/// 解き直す踊り：点があり、いまより前の版の解き方で作ったもの。`dances` は、いまある踊りの id と「何本見たか」。
/// 点の動画の数が「何本見たか」と違う踊りは、解き直さない（点が足りないまま解くと、混ぜた動画のぶんが消える）
fn next_in(dir: &Path, dances: &[(String, usize)], solver: u32) -> Option<String> {
    dances.iter().find(|(id, seen)| head(dir, id).is_some_and(|(solved, takes)| solved < solver && takes == *seen)).map(|(id, _)| id.clone())
}

/// 解き直した踊りの、動きにかかわる所だけを、いまの踊りに写す。曲・名前・音の特徴は、いまのまま
/// （解き直しているあいだに、使う人が曲を足した・外したかもしれない）
fn replace(kept: &mut Dance, solved: Dance) {
    for key in ["frames", "faces", "shoulder", "seen"] {
        match solved.rest.get(key) {
            Some(value) => kept.rest.insert(key.to_string(), value.clone()),
            None => kept.rest.remove(key),
        };
    }
}

/// 使う人が PC を使っていないあいだに、解き直す踊りを 1 つ渡す（踊りと、その点）。なければ None。
/// 動画を見て覚えている最中は、渡さない
#[tauri::command(async)]
pub fn dance_notes_next(solver: u32) -> Option<(Dance, Value)> {
    if !practice::away() || super::watch::busy() {
        return None;
    }
    use std::sync::atomic::Ordering::Relaxed;
    if CLEAN.load(Relaxed) == solver {
        return None;
    }
    let watched: Vec<(String, usize)> = super::with(|dances| dances.iter().filter(|d| d.id.starts_with("watch-")).map(|d| (d.id.clone(), seen(d))).collect());
    let Some(id) = next_in(&dir(), &watched, solver) else {
        CLEAN.store(solver, Relaxed);
        return None;
    };
    let dance = super::with(|dances| dances.iter().find(|d| d.id == id).cloned())?;
    Some((dance, serde_json::to_value(read(&dir(), &id)?).ok()?))
}

/// 解き直しが終わった。dance があれば、いまの踊りの動きを置きかえる。なければ、解き直せなかった（踊りは、そのまま）。
/// どちらでも、点には「この版で解いた」と書く（同じ踊りを、何度も試さない）
#[tauri::command(async)]
pub fn dance_notes_done(app: AppHandle, id: String, solver: u32, dance: Option<Dance>) -> Result<(), String> {
    if !valid(&id) {
        return Err("踊りの id が正しくない".into());
    }
    // 解き直しているあいだに、動画を見始めた（踊りと点が、これから変わる）。今回は何もしない（次にまた試す）
    if super::watch::busy() {
        return Ok(());
    }
    let replaced = super::with(|dances| {
        let Some(mut notes) = read(&dir(), &id) else { return Ok(false) };
        let Some(at) = dances.iter().position(|d| d.id == id) else { return Ok(false) };
        // 渡したあとに、動画が混ざった（点が増えた）なら、古い点で解いたものは使わない
        let fits = notes.takes.len() == seen(&dances[at]);
        let mut replaced = false;
        if let Some(solved) = dance.filter(|d| d.id == id && fits) {
            // 写しを書けてから、置きかえる（書けなかったのに、動きだけ変わったままにしない）
            let mut next = dances[at].clone();
            replace(&mut next, solved);
            super::write(&super::folder(), &next)?;
            dances[at] = next;
            super::tell(&app, dances);
            replaced = true;
        }
        if fits {
            notes.solver = solver;
            write(&dir(), &id, &notes)?;
        }
        Ok::<_, String>(replaced)
    })?;
    if replaced {
        practice::note(&app, "使っていないあいだに、見て覚えた踊りを解き直した");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-dance-notes-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn points_are_kept_per_dance_and_a_merged_video_is_added() {
        let dir = temp("keep");
        // 1 本め：新しく置く
        keep_in(&dir, "watch-a", json!({ "at": [0.0] }), 2, false).unwrap();
        assert_eq!(read(&dir, "watch-a").unwrap(), Notes { version: 1, solver: 2, takes: vec![json!({ "at": [0.0] })] });
        // 2 本め（混ぜた）：足す。前の版で作った点が混ざるので、古いほうの版にする
        keep_in(&dir, "watch-a", json!({ "at": [1.0], "shift": 0.5 }), 1, true).unwrap();
        let notes = read(&dir, "watch-a").unwrap();
        assert_eq!((notes.solver, notes.takes.len()), (1, 2));
        // 前の点のない踊りに混ぜたときは、残さない（1 本めがないと、解き直せない）
        keep_in(&dir, "watch-b", json!({ "at": [1.0] }), 2, true).unwrap();
        assert_eq!(read(&dir, "watch-b"), None);
        // 同じ踊りを見直したら（混ぜていない）、置きかえる
        keep_in(&dir, "watch-a", json!({ "at": [2.0] }), 2, false).unwrap();
        assert_eq!(read(&dir, "watch-a").unwrap().takes, vec![json!({ "at": [2.0] })]);
        // 数には上限がある。フォルダの外は指せない
        for _ in 0..MAX_TAKES + 2 {
            keep_in(&dir, "watch-a", json!({}), 2, true).unwrap();
        }
        assert_eq!(read(&dir, "watch-a").unwrap().takes.len(), MAX_TAKES);
        assert!(keep_in(&dir, "../watch-a", json!({}), 2, false).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn only_a_dance_solved_by_an_older_version_is_solved_again() {
        let dir = temp("next");
        keep_in(&dir, "watch-new", json!({}), 3, false).unwrap();
        keep_in(&dir, "watch-old", json!({}), 2, false).unwrap();
        let ids = [("watch-gone".to_string(), 1), ("watch-new".to_string(), 1), ("watch-old".to_string(), 1)];
        assert_eq!(next_in(&dir, &ids, 3).as_deref(), Some("watch-old"));
        assert_eq!(next_in(&dir, &ids, 2), None);
        // もうない踊りの点は、渡さない
        assert_eq!(next_in(&dir, &[("watch-new".to_string(), 1)], 3), None);
        // 点の動画の数が、踊りの「何本見たか」と違えば、解き直さない
        assert_eq!(next_in(&dir, &[("watch-old".to_string(), 2)], 3), None);
        assert_eq!(head(&dir, "watch-old"), Some((2, 1)));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn solving_again_changes_only_the_motion() {
        let dance = |value: Value| serde_json::from_value::<Dance>(value).unwrap();
        let mut kept = dance(json!({ "id": "watch-a", "name": "見て覚えた踊り", "songs": [{ "title": "曲", "artist": "" }], "bpm": 120, "frames": [[0]], "seen": 2, "faces": [1], "sound": { "start": 1 } }));
        replace(&mut kept, dance(json!({ "id": "watch-a", "name": "別の名前", "songs": [], "bpm": 99, "frames": [[1]], "shoulder": 0.3, "sound": { "start": 9 } })));
        assert_eq!(kept.rest.get("frames"), Some(&json!([[1]])));
        assert_eq!(kept.rest.get("shoulder"), Some(&json!(0.3)));
        // 解き直した踊りにないもの（何本見たか・表情）は、消す
        assert_eq!((kept.rest.get("seen"), kept.rest.get("faces")), (None, None));
        // 名前・曲・テンポ・音の特徴は、そのまま
        assert_eq!(kept.rest.get("name"), Some(&json!("見て覚えた踊り")));
        assert_eq!(kept.rest.get("bpm"), Some(&json!(120)));
        assert_eq!(kept.rest.get("sound"), Some(&json!({ "start": 1 })));
        assert_eq!(kept.songs.len(), 1);
    }
}
