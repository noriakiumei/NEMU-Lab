//! アプリのショートカットと、音楽・動画のファイルを名前で探す

/// アプリの名前 `candidate` が、探している名前 `want`（小文字）にどれだけ近いか。
/// 0：同じ、1：で始まる、2：をふくむ。合わなければ None（アンインストールの案内なども選ばない）
fn name_rank(candidate: &str, want: &str) -> Option<u8> {
    let candidate = candidate.to_lowercase();
    if candidate.contains("uninstall") || candidate.contains("アンインストール") {
        return None;
    }
    if candidate == want {
        Some(0)
    } else if candidate.starts_with(want) {
        Some(1)
    } else if candidate.contains(want) {
        Some(2)
    } else {
        None
    }
}

/// `names` のうち、`name` にいちばん近いものの番号（`find_shortcut` と同じ決め方）
#[cfg_attr(not(windows), allow(dead_code))]
pub fn best_name(names: &[String], name: &str) -> Option<usize> {
    let want = name.trim().to_lowercase();
    if want.is_empty() {
        return None;
    }
    names
        .iter()
        .enumerate()
        .filter_map(|(i, n)| name_rank(n, &want).map(|rank| (rank, n.chars().count(), i)))
        .min()
        .map(|(_, _, i)| i)
}

#[cfg_attr(not(windows), allow(dead_code))]
/// スタートメニューとデスクトップのショートカット（.lnk）から、`name` のアプリを探す。
/// 名前がいちばん近いもの（同じ名前 → 名前で始まる → 名前をふくむ、の順。同じなら短いほう）を返す
pub fn find_shortcut(dirs: &[std::path::PathBuf], name: &str) -> Option<std::path::PathBuf> {
    let want = name.trim().to_lowercase();
    if want.is_empty() {
        return None;
    }
    let mut found: Vec<(u8, usize, std::path::PathBuf)> = Vec::new();
    let mut stack: Vec<std::path::PathBuf> = dirs.to_vec();
    let mut seen = 0;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            seen += 1;
            if seen > 20_000 {
                break;
            }
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
                continue;
            }
            let stem = path.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
            if let Some(rank) = name_rank(&stem, &want) {
                found.push((rank, stem.chars().count(), path));
            }
        }
    }
    found.into_iter().min_by_key(|(rank, len, _)| (*rank, *len)).map(|(_, _, path)| path)
}

#[cfg_attr(not(windows), allow(dead_code))]
/// ショートカットを探すフォルダ（スタートメニューとデスクトップ）
pub fn shortcut_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    for (var, sub) in [
        ("ProgramData", r"Microsoft\Windows\Start Menu\Programs"),
        ("APPDATA", r"Microsoft\Windows\Start Menu\Programs"),
        ("USERPROFILE", "Desktop"),
        ("PUBLIC", "Desktop"),
    ] {
        if let Some(base) = std::env::var_os(var) {
            dirs.push(std::path::PathBuf::from(base).join(sub));
        }
    }
    dirs
}

/// 音楽・動画のファイルの拡張子（`open_files` でフォルダを渡されたとき、中のこれだけを渡す）
const MEDIA_EXTENSIONS: [&str; 16] = [
    "mp3", "flac", "m4a", "aac", "wav", "ogg", "opus", "wma", "alac", "ape", "aiff", "mp4", "m4v", "mkv", "webm", "mov",
];

fn extension(path: &std::path::Path) -> String {
    path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default()
}

/// `roots` の下から、名前（root からの道のり）に `query` の言葉がぜんぶ入っているファイル・フォルダを探す（大文字小文字は区別しない）。
/// 浅いもの・フォルダを先に、`limit` 個まで。隠しフォルダ（. で始まる）には入らない。数えすぎないよう、見るのは 5 万個まで
pub fn find_files(roots: &[std::path::PathBuf], query: &str, limit: usize) -> Vec<std::path::PathBuf> {
    let words: Vec<String> = query.split_whitespace().map(str::to_lowercase).collect();
    if words.is_empty() {
        return Vec::new();
    }
    let mut found: Vec<(usize, bool, std::path::PathBuf)> = Vec::new();
    let mut seen = 0usize;
    for root in roots {
        let mut queue = std::collections::VecDeque::from([(root.clone(), 0usize)]);
        while let Some((dir, depth)) = queue.pop_front() {
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for entry in entries.flatten() {
                seen += 1;
                if seen > 50_000 {
                    break;
                }
                let path = entry.path();
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') {
                    continue;
                }
                let is_dir = entry.file_type().is_ok_and(|t| t.is_dir());
                let relative = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().to_lowercase();
                // 言葉がぜんぶ入っていて、最後の言葉はこのものの名前に入っている（親のフォルダだけに合うものは、親を返す）
                let last = words.last().map(String::as_str).unwrap_or("");
                if words.iter().all(|w| relative.contains(w.as_str())) && name.to_lowercase().contains(last) {
                    found.push((depth, !is_dir, path.clone()));
                }
                if is_dir && depth < 8 {
                    queue.push_back((path, depth + 1));
                }
            }
        }
    }
    found.sort_by(|a, b| (a.0, a.1, &a.2).cmp(&(b.0, b.1, &b.2)));
    found.into_iter().take(limit).map(|(_, _, p)| p).collect()
}

/// 渡すファイルにする。フォルダは、中（3 段下まで）の音楽・動画のファイルを名前の順に。なければフォルダのまま。多くても 500 個
pub fn media_files(paths: &[std::path::PathBuf]) -> Vec<std::path::PathBuf> {
    fn walk(dir: &std::path::Path, depth: usize, out: &mut Vec<std::path::PathBuf>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.flatten().map(|e| e.path()).collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                if depth < 3 {
                    walk(&path, depth + 1, out);
                }
            } else if MEDIA_EXTENSIONS.contains(&extension(&path).as_str()) {
                out.push(path);
            }
        }
    }
    let mut files = Vec::new();
    for path in paths {
        if path.is_dir() {
            let mut inside = Vec::new();
            walk(path, 0, &mut inside);
            if inside.is_empty() {
                files.push(path.clone());
            }
            files.extend(inside);
        } else {
            files.push(path.clone());
        }
    }
    files.truncate(500);
    files
}

#[cfg(test)]
mod tests {
    use super::{best_name, find_files, find_shortcut, media_files};

    #[test]
    fn picks_names() {
        let names: Vec<String> = ["電卓", "メモ帳", "MusicBee", "MusicBee のアンインストール", "Microsoft Store"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(best_name(&names, "メモ帳"), Some(1));
        assert_eq!(best_name(&names, "musicbee"), Some(2));
        assert_eq!(best_name(&names, "store"), Some(4));
        assert_eq!(best_name(&names, "spotify"), None);
    }

    #[test]
    fn finds_music() {
        let root = std::env::temp_dir().join(format!("nemu-find-{}", std::process::id()));
        let album = root.join("Macico").join("はじめてのアルバム");
        std::fs::create_dir_all(&album).unwrap();
        for name in ["02 b.flac", "01 a.mp3", "cover.jpg"] {
            std::fs::write(album.join(name), b"").unwrap();
        }
        let roots = [root.clone()];
        // アーティストのフォルダが先（浅いもの・フォルダが先）
        assert_eq!(find_files(&roots, "macico", 5)[0], root.join("Macico"));
        // 言葉が2つなら、両方が道のりに入っていて、最後の言葉が名前に入っているもの
        assert_eq!(find_files(&roots, "macico アルバム", 5), vec![album.clone()]);
        assert!(find_files(&roots, "ない名前", 5).is_empty());
        // フォルダを渡すと、中の音楽のファイルを名前の順に（画像は入れない）
        assert_eq!(media_files(&[root.join("Macico")]), vec![album.join("01 a.mp3"), album.join("02 b.flac")]);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn finds_shortcuts() {
        let dir = std::env::temp_dir().join(format!("nemu-shortcuts-{}", std::process::id()));
        let programs = dir.join("Programs").join("MusicBee");
        std::fs::create_dir_all(&programs).unwrap();
        for name in ["MusicBee.lnk", "Uninstall MusicBee.lnk", "MusicBee Help.lnk", "readme.txt"] {
            std::fs::write(programs.join(name), b"").unwrap();
        }
        std::fs::write(dir.join("メモ帳.lnk"), b"").unwrap();
        let found = |name: &str| find_shortcut(std::slice::from_ref(&dir), name).map(|p| p.file_name().unwrap().to_string_lossy().into_owned());
        assert_eq!(found("musicbee").as_deref(), Some("MusicBee.lnk"));
        assert_eq!(found("music").as_deref(), Some("MusicBee.lnk"));
        assert_eq!(found("help").as_deref(), Some("MusicBee Help.lnk"));
        assert_eq!(found("メモ帳").as_deref(), Some("メモ帳.lnk"));
        assert_eq!(found("spotify"), None);
        assert_eq!(found(" "), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
