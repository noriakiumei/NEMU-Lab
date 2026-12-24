//! 記憶のファイル（OpenClaw の Memory と同じ形。ドキュメント\NEMU の下に置き、使う人が開いて直せる）
//! - `MEMORY.md`：長期記憶。使う人の好み・決めたこと・ずっと覚えておくことの要約。会話のはじめに毎回渡す
//! - `memory/YYYY-MM-DD.md`：日記（短期記憶）。その日あったことの生のメモ。今日と昨日の分を、会話の最初のひとことに渡す。
//!   会話が終わったときのやりとりは `memory/YYYY-MM-DD-HHMM.md` に残す（OpenClaw の session-memory と同じ）
//! - `DREAMS.md`：Dreaming（`dreaming.rs`）が何をしたかを、使う人が読むための記録
//! - `life/YYYY-MM-DD.md`：箱庭で起きた事実の、ネムとネルカで共有のログ（#358）。ファイルはドキュメント\NEMU\life\log に
//!   1 か所だけ置き、どちらのキャラの記憶からも同じ名前で読める
//!
//! ここに書くのはファイルの読み書きだけ。いつ読み書きするかは `mod.rs`

use std::path::{Path, PathBuf};

use chrono::{NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

/// 長期記憶のファイル
pub const LONG: &str = "MEMORY.md";
/// Dreaming の記録
pub const DREAMS: &str = "DREAMS.md";
/// 日記のフォルダ
pub const DAILY_DIR: &str = "memory";
/// 共有の出来事ログを、記憶のファイルとして読むときの名前（`life/2026-12-09.md`）
pub const SHARED_DIR: &str = "life";
/// Dreaming が昇格させた行の目印（`<!-- nemu-memory-promotion:<key> -->`）
pub const PROMOTION_MARKER: &str = "nemu-memory-promotion:";

/// `memory/` の中の日記のファイル名なら、その日付（`2026-12-08.md`・`2026-12-08-2315.md`）
pub fn daily_date(name: &str) -> Option<NaiveDate> {
    let stem = name.strip_suffix(".md")?;
    let day = stem.get(..10)?;
    let rest = &stem[10..];
    if !(rest.is_empty() || rest.starts_with('-')) {
        return None;
    }
    NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()
}

/// 日記のパス（`memory/2026-12-08.md` の形）なら true。Dreaming が昇格させるのは日記の行だけ
pub fn is_daily_path(rel: &str) -> bool {
    rel.strip_prefix("memory/").is_some_and(|name| !name.contains('/') && daily_date(name).is_some())
}

/// 記憶のファイルの置き場所（ネムはドキュメント\NEMU、ネルカはドキュメント\NEMU\nelka）
#[derive(Debug, Clone)]
pub struct Store {
    root: PathBuf,
    /// 共有の出来事ログのフォルダ（なければ読まない）
    shared: Option<PathBuf>,
}

impl Store {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into(), shared: None }
    }

    /// 共有の出来事ログも読む
    pub fn with_shared(mut self, dir: impl Into<PathBuf>) -> Self {
        self.shared = Some(dir.into());
        self
    }

    #[cfg(test)]
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// AI や設定画面から渡された相対パスを、記憶のファイルの場所にする。
    /// 記憶のファイル（`MEMORY.md`・`DREAMS.md`・`memory/*.md`）のほかは None（`..` や別のフォルダは読ませない）
    pub fn resolve(&self, rel: &str) -> Option<PathBuf> {
        let rel = rel.trim().replace('\\', "/");
        let rel = rel.trim_start_matches("./");
        if rel == LONG || rel == DREAMS {
            return Some(self.root.join(rel));
        }
        if let Some(name) = rel.strip_prefix("life/") {
            let shared = self.shared.as_ref()?;
            return (!name.contains('/') && daily_date(name).is_some()).then(|| shared.join(name));
        }
        let name = rel.strip_prefix("memory/")?;
        if name.is_empty() || name.contains('/') || name.starts_with('.') || !name.ends_with(".md") {
            return None;
        }
        Some(self.root.join(DAILY_DIR).join(name))
    }

    pub fn long_path(&self) -> PathBuf {
        self.root.join(LONG)
    }

    pub fn dreams_path(&self) -> PathBuf {
        self.root.join(DREAMS)
    }

    fn dream_state_path(&self, name: &str) -> PathBuf {
        self.root.join(DAILY_DIR).join(".dreams").join(name)
    }

    /// Dreaming の記録を読む。ファイルがないか読めないときは、その記録の初期値を使う。
    pub(super) fn load_dream_state<T: serde::de::DeserializeOwned + Default>(&self, name: &str) -> T {
        let path = self.dream_state_path(name);
        read(&path).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
    }

    pub(super) fn save_dream_state<T: Serialize>(&self, name: &str, state: &T) -> Result<(), String> {
        let path = self.dream_state_path(name);
        let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
        write(&path, &text)
    }

    /// ファイルを読む。なければ空
    pub fn read_rel(&self, rel: &str) -> Result<String, String> {
        let path = self.resolve(rel).ok_or_else(|| format!("{rel} は記憶のファイルではない"))?;
        read(&path)
    }

    /// 日記のファイル（新しい日から。同じ日の中は名前の順）。`(日付, "memory/<名前>")`
    pub fn daily_files(&self) -> Vec<(NaiveDate, String)> {
        let Ok(entries) = std::fs::read_dir(self.root.join(DAILY_DIR)) else {
            return Vec::new();
        };
        let mut files: Vec<(NaiveDate, String)> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                daily_date(&name).map(|d| (d, format!("{DAILY_DIR}/{name}")))
            })
            .collect();
        files.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        files
    }

    /// 共有の出来事ログのファイル（新しい日から）。`"life/<名前>"`
    pub fn shared_files(&self) -> Vec<String> {
        let Some(Ok(entries)) = self.shared.as_ref().map(std::fs::read_dir) else {
            return Vec::new();
        };
        let mut files: Vec<(NaiveDate, String)> = entries
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                daily_date(&name).map(|d| (d, format!("{SHARED_DIR}/{name}")))
            })
            .collect();
        files.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        files.into_iter().map(|(_, rel)| rel).collect()
    }

    /// 記憶のファイル全部（`MEMORY.md` と日記と共有の出来事ログ）。検索するもの
    pub fn searchable(&self) -> Vec<String> {
        let mut all = Vec::new();
        if self.long_path().exists() {
            all.push(LONG.to_string());
        }
        all.extend(self.daily_files().into_iter().map(|(_, rel)| rel));
        all.extend(self.shared_files());
        all
    }

    /// 共有の出来事ログに1行足す（`- 21:00 ネムとネルカでカレーを食べた`）。足したファイルの相対パスを返す
    pub fn append_shared(&self, now: NaiveDateTime, text: &str) -> Result<String, String> {
        let day = now.date();
        let rel = format!("{SHARED_DIR}/{}.md", day.format("%Y-%m-%d"));
        let path = self.resolve(&rel).ok_or("共有の出来事ログの場所がない")?;
        let mut body = read(&path)?;
        if body.trim().is_empty() {
            body = format!("# {} 箱庭の出来事（ネムとネルカで共有）\n\n", day.format("%Y-%m-%d"));
        }
        push_line(&mut body, &format!("- {} {}", now.format("%H:%M"), one_line(text)));
        write(&path, &body)?;
        Ok(rel)
    }

    /// 今日の日記に1行足す（`- 23:15 プリンを買った`）。足したファイルの相対パスを返す
    pub fn append_daily(&self, now: NaiveDateTime, text: &str) -> Result<String, String> {
        let day = now.date();
        let rel = format!("{DAILY_DIR}/{}.md", day.format("%Y-%m-%d"));
        let path = self.root.join(&rel);
        let mut body = read(&path)?;
        if body.trim().is_empty() {
            body = format!("# {}\n\n", day.format("%Y-%m-%d"));
        }
        push_line(&mut body, &format!("- {} {}", now.format("%H:%M"), one_line(text)));
        write(&path, &body)?;
        Ok(rel)
    }

    /// 長期記憶に1行足す
    pub fn append_long(&self, text: &str) -> Result<(), String> {
        let path = self.long_path();
        let mut body = read(&path)?;
        if body.trim().is_empty() {
            body = LONG_HEADER.to_string();
        }
        push_line(&mut body, &format!("- {}", one_line(text)));
        write(&path, &body)
    }

    /// 長期記憶の終わりに、まとまり（Dreaming の昇格など）を足す
    pub fn append_long_block(&self, block: &str) -> Result<(), String> {
        let path = self.long_path();
        let mut body = read(&path)?;
        if body.trim().is_empty() {
            body = LONG_HEADER.to_string();
        }
        if !body.ends_with('\n') {
            body.push('\n');
        }
        body.push_str(block);
        write(&path, &body)
    }

    /// `rel` のファイルの `old` を `new` にする（`new` が空なら消す）。`old` はちょうど 1 か所だけにあること
    pub fn edit(&self, rel: &str, old: &str, new: &str) -> Result<(), String> {
        let path = self.resolve(rel).ok_or_else(|| format!("{rel} は記憶のファイルではない"))?;
        let body = read(&path)?;
        if old.is_empty() {
            return Err("old_text が空っぽ".into());
        }
        match body.matches(old).count() {
            0 => return Err(format!("{rel} に old_text が見つからない")),
            1 => {}
            n => return Err(format!("{rel} に old_text が {n} か所ある。前後も入れて 1 か所にして")),
        }
        let mut next = body.replacen(old, new, 1);
        if new.is_empty() {
            // 行ごと消したときに、空の行を残さない
            next = next.replace("\n\n\n", "\n\n");
        }
        write(&path, &next)
    }

    /// `query` をふくむ行を、記憶のファイル全部（長期・日記・DREAMS.md・共有の出来事ログ）から消す。消した行（印や時刻を取ったもの）を返す
    pub fn forget(&self, query: &str) -> Result<Vec<String>, String> {
        self.forget_if(query, |_| true)
    }

    /// `query` をふくみ、`only` に当てはまる行だけを消す（もう一方のキャラの日記の「聞いた」行など）
    pub fn forget_if(&self, query: &str, only: impl Fn(&str) -> bool) -> Result<Vec<String>, String> {
        let mut files = vec![LONG.to_string(), DREAMS.to_string()];
        files.extend(self.daily_files().into_iter().map(|(_, rel)| rel));
        files.extend(self.shared_files());
        let mut gone = Vec::new();
        for rel in files {
            let Some(path) = self.resolve(&rel) else { continue };
            let body = read(&path)?;
            if !body.contains(query) {
                continue;
            }
            let mut kept = Vec::new();
            let lines: Vec<&str> = body.lines().collect();
            for (i, line) in lines.iter().enumerate() {
                if line.contains(query) && only(line) {
                    gone.push(display_text(line));
                    // 昇格の目印だけが残らないように、すぐ上の目印も消す
                    if kept.last().is_some_and(|l: &&str| l.contains(PROMOTION_MARKER)) && i > 0 {
                        kept.pop();
                    }
                    continue;
                }
                kept.push(*line);
            }
            let mut next = kept.join("\n");
            if body.ends_with('\n') {
                next.push('\n');
            }
            write(&path, &next)?;
        }
        Ok(gone)
    }

    /// 1 行だけ消す（設定画面の「忘れる」）。もうなければ false
    pub fn forget_line(&self, rel: &str, line: &str) -> Result<bool, String> {
        let path = self.resolve(rel).ok_or_else(|| format!("{rel} は記憶のファイルではない"))?;
        let body = read(&path)?;
        let lines: Vec<&str> = body.lines().collect();
        let Some(i) = lines.iter().position(|l| *l == line) else { return Ok(false) };
        let mut kept: Vec<&str> = Vec::new();
        for (j, l) in lines.iter().enumerate() {
            if j == i {
                continue;
            }
            if j + 1 == i && l.contains(PROMOTION_MARKER) {
                continue;
            }
            kept.push(l);
        }
        let mut next = kept.join("\n");
        if body.ends_with('\n') {
            next.push('\n');
        }
        write(&path, &next)?;
        Ok(true)
    }

    /// 設定画面に見せる記憶：長期記憶と日記の「- 」で始まる行
    pub fn notes(&self) -> Vec<Note> {
        let mut notes = Vec::new();
        let long = read(&self.long_path()).unwrap_or_default();
        let long_at = modified(&self.long_path());
        for line in long.lines().filter(|l| is_note_line(l)) {
            notes.push(Note {
                layer: "long".into(),
                text: display_text(line),
                at: long_at,
                path: LONG.into(),
                line: line.to_string(),
            });
        }
        for (day, rel) in self.daily_files() {
            let Some(path) = self.resolve(&rel) else { continue };
            for line in read(&path).unwrap_or_default().lines().filter(|l| is_note_line(l)) {
                notes.push(Note {
                    layer: "daily".into(),
                    text: display_text(line),
                    at: line_time(day, line),
                    path: rel.clone(),
                    line: line.to_string(),
                });
            }
        }
        notes
    }

    /// 記憶のファイルを全部消す（設定画面の「チャットの記録を消す」）
    pub fn clear(&self) -> Result<(), String> {
        for path in [self.long_path(), self.dreams_path()] {
            match std::fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(format!("記憶を消せなかった: {e}")),
                _ => {}
            }
        }
        match std::fs::remove_dir_all(self.root.join(DAILY_DIR)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("記憶を消せなかった: {e}")),
            _ => Ok(()),
        }
    }

    /// 前の形（`memory.json` の user・recent）から引っ越す。user は長期記憶へ、recent は覚えた日の日記へ。
    /// 引っ越したら `memory.json` を `memory-old.json` に名前を変えて残す（消さない）。引っ越したら true
    pub fn migrate_json(&self, file: &Path) -> Result<bool, String> {
        let Ok(text) = std::fs::read_to_string(file) else { return Ok(false) };
        #[derive(Deserialize)]
        struct Old {
            #[serde(default)]
            user: Vec<OldNote>,
            #[serde(default)]
            recent: Vec<OldNote>,
        }
        #[derive(Deserialize)]
        struct OldNote {
            text: String,
            #[serde(default)]
            at: u64,
        }
        let old: Old = serde_json::from_str(&text).map_err(|e| format!("前の記憶（memory.json）が読めない: {e}"))?;
        for note in &old.user {
            self.append_long(&note.text)?;
        }
        for note in &old.recent {
            let at = chrono::DateTime::from_timestamp(note.at as i64, 0)
                .map(|t| t.with_timezone(&chrono::Local).naive_local())
                .unwrap_or_else(|| chrono::Local::now().naive_local());
            self.append_daily(at, &note.text)?;
        }
        let kept = file.with_file_name("memory-old.json");
        std::fs::rename(file, &kept).map_err(|e| format!("前の記憶の名前を変えられなかった: {e}"))?;
        Ok(true)
    }
}

/// 設定画面に見せる記憶 1 行
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// "long"（長期記憶 MEMORY.md）か "daily"（日記）
    pub layer: String,
    /// 見せる文（「- 」・時刻・昇格の点数を取ったもの）
    pub text: String,
    /// 覚えた時刻（UNIX 秒）。長期記憶はファイルを最後に直した時刻
    pub at: u64,
    /// ファイル（`MEMORY.md`・`memory/2026-12-08.md`）
    pub path: String,
    /// ファイルの中の行そのまま（消すときに使う）
    pub line: String,
}

const LONG_HEADER: &str = "# NEMU. の長期記憶\n\n使う人の好み・決めたこと・ずっと覚えておくことの要約。NEMU. が会話のはじめに毎回読む。手で直してもよい。\n\n";

fn is_note_line(line: &str) -> bool {
    let t = line.trim_start();
    (t.starts_with("- ") || t.starts_with("* ")) && t.len() > 2
}

/// 「- 23:15 プリンを買った [score=…]」→「プリンを買った」
pub fn display_text(line: &str) -> String {
    let mut t = line.trim().trim_start_matches(['-', '*']).trim().to_string();
    let b = t.as_bytes();
    if b.len() >= 5 && b[2] == b':' && [0, 1, 3, 4].iter().all(|&i| b[i].is_ascii_digit()) {
        t = t[5..].trim().to_string();
    }
    if let Some(i) = t.rfind(" [score=") {
        if t.ends_with(']') {
            t.truncate(i);
        }
    }
    t
}

/// 日記の行の時刻（「- 23:15 …」）。なければその日の 0 時
fn line_time(day: NaiveDate, line: &str) -> u64 {
    let t = line.trim().trim_start_matches(['-', '*']).trim();
    let time = t.get(..5).and_then(|hm| chrono::NaiveTime::parse_from_str(hm, "%H:%M").ok()).unwrap_or_default();
    day.and_time(time)
        .and_local_timezone(chrono::Local)
        .single()
        .map(|t| t.timestamp().max(0) as u64)
        .unwrap_or(0)
}

fn modified(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 改行をまとめて 1 行にする（日記は 1 行 1 つ）
pub fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn push_line(body: &mut String, line: &str) {
    if !body.is_empty() && !body.ends_with('\n') {
        body.push('\n');
    }
    body.push_str(line);
    body.push('\n');
}

/// ファイルを読む。なければ空
pub fn read(path: &Path) -> Result<String, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => Ok(text),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(format!("{} を読めなかった: {e}", path.display())),
    }
}

/// ファイルに書く。途中で落ちても前の中身が壊れないよう、一時ファイルに書いてから置きかえる
pub fn write(path: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("記憶のフォルダを作れなかった: {e}"))?;
    }
    crate::folder::write_atomic(path, text.as_bytes()).map_err(|e| format!("記憶を書けなかった: {e}"))
}

#[cfg(test)]
pub(crate) fn temp_store(name: &str) -> Store {
    let dir = std::env::temp_dir().join(format!("nemu-memory-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    Store::new(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: &str, hm: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("{day} {hm}"), "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn writes_daily_notes_and_long_term_memory() {
        let store = temp_store("write");
        assert_eq!(store.append_daily(at("2026-12-08", "23:15"), "プリンを\n買った").unwrap(), "memory/2026-12-08.md");
        store.append_daily(at("2026-12-08", "23:20"), "発表の練習").unwrap();
        store.append_long("名前はこうのすけ").unwrap();
        let daily = store.read_rel("memory/2026-12-08.md").unwrap();
        assert_eq!(daily, "# 2026-12-08\n\n- 23:15 プリンを 買った\n- 23:20 発表の練習\n");
        assert!(store.read_rel("MEMORY.md").unwrap().ends_with("- 名前はこうのすけ\n"));
        let notes = store.notes();
        assert_eq!(notes.len(), 3);
        assert_eq!(notes[0].layer, "long");
        assert_eq!(notes[1].text, "プリンを 買った");
    }

    #[test]
    fn reads_only_memory_files() {
        let store = temp_store("resolve");
        assert!(store.resolve("MEMORY.md").is_some());
        assert!(store.resolve("memory/2026-12-08.md").is_some());
        assert!(store.resolve("memory\\2026-12-08.md").is_some());
        for bad in ["../secret.md", "memory/../x.md", "memory/.dreams/a.md", "work/a.md", "memory/a.txt", "/etc/passwd"] {
            assert!(store.resolve(bad).is_none(), "{bad}");
        }
        assert!(is_daily_path("memory/2026-12-08-2315.md"));
        assert!(!is_daily_path("MEMORY.md"));
        assert!(!is_daily_path("memory/notes.md"));
    }

    #[test]
    fn forgets_lines_everywhere() {
        let store = temp_store("forget");
        store.append_long("プリンが好き").unwrap();
        store.append_long("名前はこうのすけ").unwrap();
        store
            .append_long_block("\n## 昇格\n\n<!-- nemu-memory-promotion:k1 -->\n- プリンを毎日食べる [score=0.900 recalls=3 avg=0.700 source=memory/2026-12-01.md:3-3]\n")
            .unwrap();
        store.append_daily(at("2026-12-08", "10:00"), "プリンを買った").unwrap();
        store.append_daily(at("2026-12-08", "11:00"), "発表の練習").unwrap();
        let gone = store.forget("プリン").unwrap();
        assert_eq!(gone, vec!["プリンが好き", "プリンを毎日食べる", "プリンを買った"]);
        let long = store.read_rel("MEMORY.md").unwrap();
        assert!(!long.contains("プリン") && !long.contains("k1"), "{long}");
        assert!(long.contains("こうのすけ"));
        assert!(store.read_rel("memory/2026-12-08.md").unwrap().contains("発表の練習"));
    }

    #[test]
    fn edits_exactly_one_place() {
        let store = temp_store("edit");
        store.append_long("プリンが好き").unwrap();
        store.append_long("プリンが好き").unwrap();
        assert!(store.edit("MEMORY.md", "プリンが好き", "ゼリーが好き").is_err());
        store.edit("MEMORY.md", "- プリンが好き\n- プリンが好き", "- ゼリーが好き").unwrap();
        assert!(store.read_rel("MEMORY.md").unwrap().ends_with("- ゼリーが好き\n"));
        assert!(store.edit("../x.md", "a", "b").is_err());
    }

    #[test]
    fn moves_the_old_json() {
        let store = temp_store("migrate");
        let file = store.root().join("memory.json");
        let at = at("2026-12-07", "09:30").and_local_timezone(chrono::Local).unwrap().timestamp();
        std::fs::write(
            &file,
            format!(r#"{{"user":[{{"text":"プリンが好き","at":1}}],"recent":[{{"text":"発表の練習をした","at":{at}}}]}}"#),
        )
        .unwrap();
        assert!(store.migrate_json(&file).unwrap());
        assert!(!file.exists());
        assert!(store.root().join("memory-old.json").exists());
        assert!(store.read_rel("MEMORY.md").unwrap().contains("- プリンが好き"));
        assert_eq!(store.read_rel("memory/2026-12-07.md").unwrap(), "# 2026-12-07\n\n- 09:30 発表の練習をした\n");
        assert!(!store.migrate_json(&file).unwrap());
    }

    #[test]
    fn forgets_one_line_with_its_marker() {
        let store = temp_store("forget-one");
        store
            .append_long_block("<!-- nemu-memory-promotion:k1 -->\n- 雨の日は家にいる [score=0.900 recalls=3 avg=0.700 source=memory/2026-12-01.md:3-3]\n")
            .unwrap();
        let note = store.notes().into_iter().next().unwrap();
        assert_eq!(note.text, "雨の日は家にいる");
        assert!(store.forget_line(&note.path, &note.line).unwrap());
        assert!(!store.read_rel("MEMORY.md").unwrap().contains("k1"));
        assert!(!store.forget_line(&note.path, &note.line).unwrap());
    }
}
