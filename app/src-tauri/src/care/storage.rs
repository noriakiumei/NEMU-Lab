//! ストレージの使用配分（PC の手入れ）：どのフォルダが何 GB 使っているかを数える。読むだけで、何も消さない。
//!
//! - 別の場所を指すだけのもの（ジャンクション・シンボリックリンク）はたどらない。クラウドにだけあるファイルは 0 とする
//! - 見られないフォルダは飛ばし、その分は「見られなかった分など」に入る。同じ中身を共有するファイルは重ねて数えるので、数字は目安

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::Serialize;

/// 1 つのフォルダ。`children` は大きいものだけ
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Folder {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub children: Vec<Folder>,
}

/// 中を見せる深さと、1 つのフォルダに並べる数
const DEPTH: usize = 7;
const SHOWN: usize = 12;
/// 手分けして数えるときに、1 つの仕事にする深さ
const SPLIT: usize = 4;
const WORKERS: usize = 3;

/// ファイルが、この PC の中で使っている大きさ
fn file_size(meta: &std::fs::Metadata) -> u64 {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_OFFLINE・RECALL_ON_OPEN・RECALL_ON_DATA_ACCESS：中身はクラウドにある
        if meta.file_attributes() & (0x1000 | 0x4_0000 | 0x40_0000) != 0 {
            return 0;
        }
    }
    meta.len()
}

/// 中のファイルの大きさの合計と、フォルダの一覧
fn list(dir: &Path, stop: &AtomicBool, files: &AtomicU64) -> (u64, Vec<PathBuf>) {
    let (mut size, mut dirs) = (0, Vec::new());
    if stop.load(Ordering::Relaxed) {
        return (0, dirs);
    }
    let Ok(entries) = std::fs::read_dir(dir) else { return (0, dirs) };
    for entry in entries.flatten() {
        if stop.load(Ordering::Relaxed) {
            break;
        }
        // ジャンクションも is_symlink になる
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            dirs.push(entry.path());
        } else if let Ok(meta) = entry.metadata() {
            size += file_size(&meta);
            files.fetch_add(1, Ordering::Relaxed);
        }
    }
    (size, dirs)
}

fn folder(path: &Path, size: u64, mut children: Vec<Folder>, small: u64) -> Folder {
    let size = size + children.iter().map(|c| c.size).sum::<u64>();
    children.retain(|c| c.size >= small);
    children.sort_by(|a, b| b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)));
    children.truncate(SHOWN);
    let shown = path.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    let name = path.file_name().map_or_else(|| shown.clone(), |n| n.to_string_lossy().into_owned());
    Folder { name, path: shown, size, children }
}

fn walk(dir: &Path, depth: usize, small: u64, stop: &AtomicBool, files: &AtomicU64) -> Folder {
    let (size, dirs) = list(dir, stop, files);
    let mut children: Vec<Folder> = dirs.iter().map(|d| walk(d, depth + 1, small, stop, files)).collect();
    if depth >= DEPTH {
        let below = children.iter().map(|c| c.size).sum::<u64>();
        children.clear();
        return folder(dir, size + below, children, small);
    }
    folder(dir, size, children, small)
}

/// `root` の下を数える。`small` より小さいフォルダは、名前を出さずに合計にだけ入れる。止めたら None
pub fn scan(root: &Path, small: u64, stop: &AtomicBool, files: &AtomicU64) -> Option<Folder> {
    // 浅いところを先に開いて仕事に分け、深いところを手分けして数える
    let mut tops: HashMap<PathBuf, (u64, Vec<PathBuf>)> = HashMap::new();
    let mut level = vec![root.to_path_buf()];
    for _ in 0..SPLIT {
        let mut next = Vec::new();
        for dir in level {
            let (size, dirs) = list(&dir, stop, files);
            next.extend(dirs.iter().cloned());
            tops.insert(dir, (size, dirs));
        }
        level = next;
    }
    let (turn, done) = (AtomicUsize::new(0), Mutex::new(HashMap::new()));
    std::thread::scope(|scope| {
        for _ in 0..WORKERS {
            scope.spawn(|| {
                while let Some(dir) = level.get(turn.fetch_add(1, Ordering::Relaxed)) {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    let found = walk(dir, SPLIT, small, stop, files);
                    done.lock().unwrap_or_else(|e| e.into_inner()).insert(dir.clone(), found);
                }
            });
        }
    });
    if stop.load(Ordering::Relaxed) {
        return None;
    }
    let mut done = done.into_inner().unwrap_or_else(|e| e.into_inner());
    fn join(dir: &Path, small: u64, tops: &HashMap<PathBuf, (u64, Vec<PathBuf>)>, done: &mut HashMap<PathBuf, Folder>) -> Folder {
        match tops.get(dir) {
            Some((size, dirs)) => folder(dir, *size, dirs.iter().map(|d| join(d, small, tops, done)).collect(), small),
            None => done.remove(dir).unwrap_or_default(),
        }
    }
    Some(join(root, small, &tops, &mut done))
}

/// フォルダの大きさ
pub fn size(dir: &Path, stop: &AtomicBool) -> u64 {
    walk(dir, DEPTH, u64::MAX, stop, &AtomicU64::new(0)).size
}

/// ドライブ 1 つ
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Drive {
    pub path: String,
    pub total: u64,
    pub free: u64,
}

/// この PC に付いているドライブ（USB メモリ・ネットワークは入れない）
#[cfg(windows)]
pub fn drives() -> Vec<Drive> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives};
    const DRIVE_FIXED: u32 = 3;
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1 << i) != 0)
        .filter_map(|i| {
            let path = format!("{}:\\", (b'A' + i) as char);
            let wide = HSTRING::from(path.as_str());
            if unsafe { GetDriveTypeW(&wide) } != DRIVE_FIXED {
                return None;
            }
            let (mut total, mut free) = (0, 0);
            unsafe { GetDiskFreeSpaceExW(&wide, None, Some(&mut total), Some(&mut free)) }.ok()?;
            Some(Drive { path, total, free })
        })
        .collect()
}

#[cfg(not(windows))]
pub fn drives() -> Vec<Drive> {
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds_up_folders_and_hides_small_ones() {
        let root = std::env::temp_dir().join(format!("nemu-care-storage-{}", std::process::id()));
        let deep = root.join("big/a/b/c/d/e/f/g/h");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::create_dir_all(root.join("small")).unwrap();
        std::fs::write(deep.join("x"), vec![0; 5000]).unwrap();
        std::fs::write(root.join("big/y"), vec![0; 1000]).unwrap();
        std::fs::write(root.join("small/z"), vec![0; 10]).unwrap();
        std::fs::write(root.join("w"), vec![0; 100]).unwrap();
        let files = AtomicU64::new(0);
        let found = scan(&root, 500, &AtomicBool::new(false), &files).unwrap();
        assert_eq!((found.size, files.load(Ordering::Relaxed)), (6110, 4));
        assert_eq!(found.children.iter().map(|c| (c.name.as_str(), c.size)).collect::<Vec<_>>(), [("big", 6000)]);
        assert_eq!(size(&root, &AtomicBool::new(false)), 6110);
        assert!(scan(&root, 500, &AtomicBool::new(true), &files).is_none());
        std::fs::remove_dir_all(&root).unwrap();
    }
}
