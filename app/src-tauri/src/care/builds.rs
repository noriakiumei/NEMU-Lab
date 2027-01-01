//! Rust のビルド（cargo の target フォルダ。NEMU. のビルドも同じ）を探して消す（PC の手入れ）。消しても、次のビルドで作り直される。
//!
//! 消すのは、cargo が付ける印（`CACHEDIR.TAG` と `.rustc_info.json`）が両方あるフォルダだけ。名前が target なだけでは消さない。
//! ビルド中のもの（cargo の鍵がかかっている）と、中の実行ファイルが動いているものは消さない。

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::SystemTime;

use serde::Serialize;

use super::storage;

/// 見つけたビルド 1 つ
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Build {
    pub path: String,
    pub size: u64,
    /// 最後に使ってからの日数
    pub days: u64,
    /// ビルド中か、中のアプリが動いている
    pub busy: bool,
}

/// 探す深さ
const DEPTH: usize = 9;
/// 途中で止まった片づけの続きを見つけるための名前
const DOOMED: &str = ".nemu-delete";

/// cargo が作ったビルドのフォルダか
pub fn is_build(dir: &Path) -> bool {
    let real = std::fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir());
    real && dir.join(".rustc_info.json").is_file()
        && std::fs::read_to_string(dir.join("CACHEDIR.TAG"))
            .is_ok_and(|t| t.starts_with("Signature: 8a477f597d28d172789f06886806bc55") && t.contains("cargo"))
}

/// ビルドのフォルダの中の、debug・release などのフォルダ（`<ターゲット>/debug` も）
fn profiles(dir: &Path) -> Vec<PathBuf> {
    let dirs = |d: &Path| -> Vec<PathBuf> {
        std::fs::read_dir(d).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect()
    };
    let first = dirs(dir);
    let second: Vec<PathBuf> = first.iter().filter(|d| !d.join("deps").is_dir()).flat_map(|d| dirs(d)).collect();
    first.into_iter().chain(second).filter(|d| d.join("deps").is_dir()).collect()
}

/// 最後に使ってからの日数。ビルドすると中身が増えるフォルダの、いちばん新しい時刻で見る
fn days(dir: &Path) -> u64 {
    let mut seen = vec![dir.to_path_buf(), dir.join(".rustc_info.json")];
    for profile in profiles(dir) {
        seen.extend(["", "deps", "build", ".fingerprint", "incremental"].map(|n| profile.join(n)));
    }
    let newest = seen.iter().filter_map(|p| p.metadata().ok()?.modified().ok()).max();
    newest.and_then(|t| SystemTime::now().duration_since(t).ok()).map_or(0, |d| d.as_secs() / 86_400)
}

/// cargo が鍵をかけている（ビルド中）か、中の実行ファイルが動いているか。`running` は動いている実行ファイルの場所
fn busy(dir: &Path, running: &[String]) -> bool {
    let inside = format!("{}\\", plain(dir).to_lowercase().replace('/', "\\"));
    if running.iter().any(|p| p.to_lowercase().starts_with(&inside)) {
        return true;
    }
    profiles(dir).iter().flat_map(|p| std::fs::read_dir(p).into_iter().flatten().flatten()).any(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        name.starts_with(".cargo") && name.ends_with("lock")
            // 開けない・鍵をかけられないときは、使っているとみなす。かけた鍵は、閉じると外れる
            && !std::fs::OpenOptions::new().read(true).write(true).open(entry.path()).is_ok_and(|f| f.try_lock().is_ok())
    })
}

fn plain(path: &Path) -> String {
    path.to_string_lossy().trim_start_matches(r"\\?\").to_string()
}

/// `root` の下から、ビルドのフォルダを探す。大きさは数えない
fn find_dirs(root: &Path, depth: usize, stop: &AtomicBool, found: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(root) else { return };
    for entry in entries.flatten() {
        if stop.load(Ordering::Relaxed) {
            return;
        }
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let (path, name) = (entry.path(), entry.file_name().to_string_lossy().into_owned());
        if is_build(&path) {
            found.push(path);
        } else if depth < DEPTH && !name.starts_with('.') && name != "node_modules" && name != "AppData" {
            find_dirs(&path, depth + 1, stop, found);
        }
    }
}

/// `root` の下のビルドを、大きい順に返す
pub fn find(root: &Path, running: &[String], stop: &AtomicBool) -> Vec<Build> {
    let mut dirs = Vec::new();
    find_dirs(root, 0, stop, &mut dirs);
    let mut found: Vec<Build> = dirs
        .iter()
        .map(|d| Build { path: plain(d), size: storage::size(d, stop), days: days(d), busy: busy(d, running) })
        .collect();
    found.sort_by_key(|b| std::cmp::Reverse(b.size));
    found
}

/// ビルドを 1 つ消す。消す直前に、もう一度確かめる
pub fn remove(dir: &Path, running: &[String]) -> Result<(), String> {
    if !is_build(dir) {
        return Err("ビルドのフォルダではないので、消さなかった".into());
    }
    if busy(dir, running) {
        return Err("使っている最中なので、消さなかった".into());
    }
    // 先に名前を変える。中のファイルを誰かが開いていると、ここで失敗して、何も消えない
    let name = dir.file_name().ok_or("フォルダの名前が読めない")?.to_string_lossy();
    let doomed = if name.ends_with(DOOMED) { dir.to_path_buf() } else { dir.with_file_name(format!("{name}{DOOMED}")) };
    if doomed != dir {
        if doomed.exists() {
            return Err(format!("前の片づけの残り（{}）を先に消してね", plain(&doomed)));
        }
        std::fs::rename(dir, &doomed).map_err(|e| format!("使っている最中なので、消さなかった（{e}）"))?;
    }
    // リンクの先はたどらない（std の決まり）
    std::fs::remove_dir_all(&doomed).map_err(|e| format!("途中までしか消せなかった（{e}）"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(root: &Path, project: &str) -> PathBuf {
        let dir = root.join(project).join("target");
        std::fs::create_dir_all(dir.join("debug/deps")).unwrap();
        std::fs::write(dir.join("CACHEDIR.TAG"), "Signature: 8a477f597d28d172789f06886806bc55\n# created by cargo.\n").unwrap();
        std::fs::write(dir.join(".rustc_info.json"), "{}").unwrap();
        std::fs::write(dir.join("debug/.cargo-lock"), "").unwrap();
        std::fs::write(dir.join("debug/deps/x"), vec![0; 3000]).unwrap();
        dir
    }

    /// テストで作ったフォルダだけを探して消す
    #[test]
    fn finds_and_removes_only_real_builds() {
        let root = std::env::temp_dir().join(format!("nemu-care-builds-{}", std::process::id()));
        let (old, building, running) = (target(&root, "old"), target(&root, "deep/building"), target(&root, "running"));
        // 名前が同じだけのフォルダ
        let mine = root.join("photos/target");
        std::fs::create_dir_all(&mine).unwrap();
        std::fs::write(mine.join("photo.jpg"), "大事").unwrap();
        let lock = std::fs::File::options().write(true).open(building.join("debug/.cargo-lock")).unwrap();
        lock.lock().unwrap();
        let exes = vec![plain(&running.join("debug/app.exe")).replace('/', "\\")];

        let found = find(&root, &exes, &AtomicBool::new(false));
        assert_eq!(found.len(), 3);
        for b in &found {
            assert_eq!(b.busy, !b.path.contains("old"), "{b:?}");
            assert!(b.size >= 3000 && b.days == 0);
        }
        assert!(remove(&mine, &exes).is_err() && mine.join("photo.jpg").is_file());
        assert!(remove(&building, &exes).is_err() && building.join("debug/deps/x").is_file());
        assert!(remove(&running, &exes).is_err() && running.is_dir());
        remove(&old, &exes).unwrap();
        assert!(!old.exists() && old.parent().unwrap().is_dir());
        assert_eq!(std::fs::read_dir(old.parent().unwrap()).unwrap().count(), 0);
        drop(lock);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
