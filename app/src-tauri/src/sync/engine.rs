//! 同期の 1 回分：サーバーで変わったファイルを取り込み（pull）、こっちで変わったファイルを送る（push）。
//! HTTP（`client.rs`）とアプリ（`mod.rs`）から切り離してあり、テストは手元の偽のサーバーで回す。
//!
//! - 同期するのは `kind` が返すファイルだけ（記憶・日記・出来事ログ・箱庭の状態・写真・ルーティン）。
//!   作業フォルダ・ダウンロード・記録（`work`・`downloads`・`logs`）や、Dreaming の数え（`memory/.dreams`）は端末ごと
//! - サーバーの中身の hash を、端末ごとに「前にそろえた hash」（`State::files`）として覚えておく。
//!   こっちのファイルの hash がそれと同じなら、こっちは変えていない（向こうの中身で上書きしてよい）
//! - 両方で変えていたら：Markdown は行ごとに混ぜる（`merge.rs`）。箱庭の状態は箱庭を進める端末のものを残す。
//!   写真とルーティンは向こうのものにする
//! - 送るときは「前にそろえた hash」を付ける。ほかの端末が先に書いていたら 409 が返るので、もう一回取り込んでから送り直す

use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 取り込み・送り直しをくり返す回数の上限（ほかの端末と同時に書きつづけても止まるように）
const ROUNDS: usize = 3;
/// これより多く、しかも覚えているファイルの半分より多く消えていたら、消したことをサーバーに送らない
/// （ドキュメントのフォルダが替わった・OneDrive がまだ落としていない、で全部消えるのを防ぐ）
const MASS_DELETE: usize = 20;
/// サーバーが受け取る 1 ファイルの大きさの上限（server/src/index.ts の MAX_FILE と同じ）
const MAX_FILE: u64 = 25 * 1024 * 1024;

/// 同期するファイルの種類（混ぜ方が違う）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// 記憶・日記・出来事ログ（Markdown）。行ごとに混ぜる
    Text,
    /// 箱庭の状態。進める端末（main）だけが送る
    LifeState,
    /// 写真。同じ名前なら同じ写真
    Photo,
    /// 設定（ルーティン）。両方で変えたら向こうのもの
    Setting,
}

/// 同期するパス（/ 区切り、ドキュメント\NEMU からの相対。設定は `settings/`）の種類。同期しないものは None
pub fn kind(path: &str) -> Option<Kind> {
    let parts: Vec<&str> = path.split('/').collect();
    if parts.iter().any(|p| p.is_empty() || p.starts_with('.')) {
        return None;
    }
    let md = |name: &str| name.ends_with(".md");
    let memory = |rest: &[&str]| match rest {
        ["MEMORY.md"] | ["DREAMS.md"] => true,
        ["memory", name] => md(name),
        _ => false,
    };
    match parts.as_slice() {
        rest if memory(rest) => Some(Kind::Text),
        ["nelka", rest @ ..] if memory(rest) => Some(Kind::Text),
        ["life", "log", name] if md(name) => Some(Kind::Text),
        ["life", "state.json"] => Some(Kind::LifeState),
        ["photos", name] if is_image(name) => Some(Kind::Photo),
        ["settings", "routines.json"] => Some(Kind::Setting),
        // チャットの記録。1 行が 1 つの発言なので、両方で話しても行を足し合わせれば混ざる
        ["chat", _] if crate::chat::history::room_of(path).is_some() => Some(Kind::Text),
        _ => None,
    }
}

fn is_image(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".webp", ".gif"].iter().any(|ext| lower.ends_with(ext))
}

/// 同期するファイルが、この PC のどこにあるか
#[derive(Debug, Clone)]
pub struct Layout {
    /// ドキュメント\NEMU
    pub root: PathBuf,
    /// アプリのデータのフォルダ（ルーティンの一覧）
    pub app_data: PathBuf,
}

impl Layout {
    pub fn local(&self, path: &str) -> PathBuf {
        if path == "settings" {
            return self.app_data.clone();
        }
        let (base, rest) = match path.strip_prefix("settings/") {
            Some(rest) => (&self.app_data, rest),
            None => (&self.root, path),
        };
        rest.split('/').fold(base.clone(), |dir, part| dir.join(part))
    }

    /// この PC にある、同期するファイル（パス → ファイル）
    pub fn scan(&self) -> BTreeMap<String, PathBuf> {
        let mut found = BTreeMap::new();
        let mut add_dir = |dir: &str| {
            let full = self.local(dir);
            let Ok(entries) = std::fs::read_dir(&full) else { return };
            for entry in entries.flatten() {
                let Some(name) = entry.file_name().to_str().map(str::to_string) else { continue };
                let path = if dir.is_empty() { name } else { format!("{dir}/{name}") };
                if entry.file_type().is_ok_and(|t| t.is_file()) && kind(&path).is_some() {
                    found.insert(path, entry.path());
                }
            }
        };
        for dir in ["", "memory", "nelka", "nelka/memory", "life/log", "life", "photos", "settings", "chat"] {
            add_dir(dir);
        }
        found
    }
}

/// 端末ごとに覚えておく、同期の進み具合（アプリのデータのフォルダに残す）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct State {
    /// ここまでのサーバーの変更は取り込んだ（`/v1/changes?after=`）
    #[serde(default)]
    pub cursor: i64,
    /// 前にそろえたときの hash（パスごと）
    #[serde(default)]
    pub files: BTreeMap<String, String>,
    /// ファイルの大きさと更新時刻が同じなら、hash を計算し直さない（写真を毎回読まないため）
    #[serde(default)]
    pub seen: BTreeMap<String, Seen>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Seen {
    pub len: u64,
    pub modified: u128,
    pub hash: String,
}

/// サーバーで変わったファイル
#[derive(Debug, Clone, Deserialize)]
pub struct Change {
    pub path: String,
    #[serde(default)]
    pub hash: String,
    #[serde(default)]
    pub deleted: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Page {
    pub changes: Vec<Change>,
    pub next: i64,
    #[serde(default)]
    pub more: bool,
}

/// 書いた結果
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Put {
    /// 書けた（サーバーの新しい hash）
    Done(String),
    /// ほかの端末が先に書いていた
    Conflict,
}

/// 同期サーバー（本物は `client.rs`、テストは偽物）
pub trait Remote {
    fn changes(&self, after: i64) -> Result<Page, String>;
    fn get(&self, path: &str) -> Result<Vec<u8>, String>;
    fn put(&self, path: &str, base: &str, body: &[u8]) -> Result<Put, String>;
    fn delete(&self, path: &str, base: &str) -> Result<Put, String>;
}

/// 同期のしかた
#[derive(Debug, Clone, Copy)]
pub struct Options {
    /// この端末が箱庭を進めるか（箱庭の状態を送るのはこの端末だけ）
    pub is_main: bool,
    /// 送れないファイル（大きすぎる・読めない）を飛ばして、残りを続けるか（改善の切り替え sync-skip）
    pub skip_bad: bool,
}

/// 1 回の同期でしたこと
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Report {
    /// 取り込んだファイルの数
    pub pulled: usize,
    /// 送ったファイルの数（消したものも入る）
    pub pushed: usize,
    /// 両方で変わっていて混ぜた数
    pub merged: usize,
    /// こっちで中身が変わったパス（ルーティンを読み直すなどに使う）
    #[serde(skip)]
    pub changed: Vec<String>,
    /// 消えたファイルが多すぎて、消したことを送らなかった
    pub held_deletes: bool,
    /// 飛ばしたファイル
    pub skipped: Vec<String>,
}

/// ファイルを書く・読み比べるあいだにかける鍵（記憶のファイルを同時に書かないため）
pub type Lock<'a> = &'a dyn Fn() -> Box<dyn std::any::Any>;

pub fn sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

/// 同期を 1 回する。`state` は進めた分だけ書きかわる（失敗しても、そこまでの分は残してよい）
pub fn sync_once(layout: &Layout, state: &mut State, remote: &dyn Remote, options: Options, lock: Lock) -> Result<Report, String> {
    let mut report = Report::default();
    for _ in 0..ROUNDS {
        pull(layout, state, remote, options, lock, &mut report)?;
        if push(layout, state, remote, options, lock, &mut report)? == 0 {
            break;
        }
    }
    let alive: HashSet<&String> = state.files.keys().collect();
    state.seen.retain(|path, _| alive.contains(path) || layout.local(path).exists());
    Ok(report)
}

fn pull(layout: &Layout, state: &mut State, remote: &dyn Remote, options: Options, lock: Lock, report: &mut Report) -> Result<(), String> {
    loop {
        let page = remote.changes(state.cursor)?;
        for change in &page.changes {
            if let Some(kind) = kind(&change.path) {
                apply(layout, state, remote, options, lock, report, change, kind)?;
            }
        }
        state.cursor = state.cursor.max(page.next);
        if !page.more {
            return Ok(());
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn apply(
    layout: &Layout,
    state: &mut State,
    remote: &dyn Remote,
    options: Options,
    lock: Lock,
    report: &mut Report,
    change: &Change,
    kind: Kind,
) -> Result<(), String> {
    let path = &change.path;
    let file = layout.local(path);
    if change.deleted {
        let _guard = lock();
        let local = local_hash(state, path, &file)?;
        if local.is_some() && local != state.files.get(path).cloned() {
            // こっちで変えていたので残す（次の送るときに、新しいファイルとして送る）
        } else if local.is_some() {
            std::fs::remove_file(&file).map_err(|e| format!("{path} を消せなかった: {e}"))?;
            report.pulled += 1;
            report.changed.push(path.clone());
        }
        state.files.remove(path);
        state.seen.remove(path);
        return Ok(());
    }
    // 前にそろえたものと同じ（自分で送ったものが返ってきた）：向こうは何も変えていない。こっちの変更は送るときに見る
    if state.files.get(path) == Some(&change.hash) {
        return Ok(());
    }
    if local_hash(state, path, &file)?.as_deref() == Some(change.hash.as_str()) {
        state.files.insert(path.clone(), change.hash.clone());
        return Ok(());
    }
    // 取ってくるあいだは鍵をかけない（ネットは遅い）
    let theirs = remote.get(path)?;
    let their_hash = sha256(&theirs);
    let _guard = lock();
    let local = local_hash(state, path, &file)?;
    let base = state.files.get(path).cloned();
    if local.is_none() || local == base || local.as_deref() == Some(their_hash.as_str()) {
        write(state, path, &file, &theirs)?;
        report.pulled += 1;
        report.changed.push(path.clone());
    } else {
        match kind {
            Kind::Text => {
                let ours = std::fs::read(&file).map_err(|e| format!("{path} を読めなかった: {e}"))?;
                let base_text = base.as_deref().and_then(|h| bases_get(layout, h)).unwrap_or_default();
                let merged = super::merge::merge_text(&base_text, &String::from_utf8_lossy(&ours), &String::from_utf8_lossy(&theirs));
                write(state, path, &file, merged.as_bytes())?;
                report.merged += 1;
                report.changed.push(path.clone());
            }
            Kind::LifeState if options.is_main => {
                // 箱庭を進めているのはこっち：こっちの状態を残して、次で送る
            }
            Kind::LifeState | Kind::Photo | Kind::Setting => {
                write(state, path, &file, &theirs)?;
                report.pulled += 1;
                report.changed.push(path.clone());
            }
        }
    }
    state.files.insert(path.clone(), their_hash.clone());
    if kind == Kind::Text {
        bases_put(layout, &their_hash, &theirs);
    }
    Ok(())
}

/// こっちで変わったファイルを送る。ほかの端末が先に書いていた数を返す
fn push(layout: &Layout, state: &mut State, remote: &dyn Remote, options: Options, lock: Lock, report: &mut Report) -> Result<usize, String> {
    let mut conflicts = 0;
    report.skipped.clear();
    let found = layout.scan();
    let sends = |path: &str| kind(path).is_some_and(|k| k != Kind::LifeState || options.is_main);
    for (path, file) in &found {
        if !sends(path) {
            continue;
        }
        if options.skip_bad && std::fs::metadata(file).is_ok_and(|m| m.len() > MAX_FILE) {
            report.skipped.push(path.clone());
            continue;
        }
        let body = match changed_body(state, path, file, lock) {
            Ok(None) => continue,
            Ok(Some(body)) => body,
            Err(e) if options.skip_bad => {
                eprintln!("同期で飛ばした: {e}");
                report.skipped.push(path.clone());
                continue;
            }
            Err(e) => return Err(e),
        };
        let base = state.files.get(path).cloned().unwrap_or_default();
        match remote.put(path, &base, &body)? {
            Put::Done(hash) => {
                if kind(path) == Some(Kind::Text) {
                    bases_put(layout, &hash, &body);
                }
                state.files.insert(path.clone(), hash);
                report.pushed += 1;
            }
            Put::Conflict => conflicts += 1,
        }
    }
    let gone: Vec<String> = state.files.keys().filter(|p| !found.contains_key(*p) && sends(p)).cloned().collect();
    if gone.len() > MASS_DELETE && gone.len() * 2 > state.files.len() {
        report.held_deletes = true;
        return Ok(conflicts);
    }
    for path in gone {
        let base = state.files.get(&path).cloned().unwrap_or_default();
        match remote.delete(&path, &base)? {
            Put::Done(_) => {
                state.files.remove(&path);
                state.seen.remove(&path);
                report.pushed += 1;
            }
            Put::Conflict => conflicts += 1,
        }
    }
    Ok(conflicts)
}

/// 前にそろえたあとで変わっていれば、ファイルの中身。変わっていなければ None
fn changed_body(state: &mut State, path: &str, file: &Path, lock: Lock) -> Result<Option<Vec<u8>>, String> {
    let _guard = lock();
    let hash = local_hash(state, path, file)?;
    if hash.is_none() || hash.as_ref() == state.files.get(path) {
        return Ok(None);
    }
    std::fs::read(file).map(Some).map_err(|e| format!("{path} を読めなかった: {e}"))
}

/// こっちのファイルの hash（ないときは None）。大きさと更新時刻が前と同じなら、前に計算したものを使う
fn local_hash(state: &mut State, path: &str, file: &Path) -> Result<Option<String>, String> {
    let Ok(meta) = std::fs::metadata(file) else {
        return Ok(None);
    };
    let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_nanos()).unwrap_or(0);
    if let Some(seen) = state.seen.get(path) {
        if seen.len == meta.len() && seen.modified == modified && modified != 0 {
            return Ok(Some(seen.hash.clone()));
        }
    }
    let bytes = std::fs::read(file).map_err(|e| format!("{path} を読めなかった: {e}"))?;
    let hash = sha256(&bytes);
    state.seen.insert(path.to_string(), Seen { len: meta.len(), modified, hash: hash.clone() });
    Ok(Some(hash))
}

fn write(state: &mut State, path: &str, file: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{path} のフォルダを作れなかった: {e}"))?;
    }
    crate::folder::write_atomic(file, bytes).map_err(|e| format!("{path} を書けなかった: {e}"))?;
    state.seen.remove(path);
    local_hash(state, path, file)?;
    Ok(())
}

// ---- 前にそろえた Markdown の中身（混ぜるときの base）。hash の名前でアプリのデータのフォルダに置く ----

fn bases_dir(layout: &Layout) -> PathBuf {
    layout.app_data.join("sync").join("base")
}

fn bases_get(layout: &Layout, hash: &str) -> Option<String> {
    std::fs::read_to_string(bases_dir(layout).join(hash)).ok()
}

fn bases_put(layout: &Layout, hash: &str, body: &[u8]) {
    let dir = bases_dir(layout);
    let _ = std::fs::create_dir_all(&dir);
    let _ = std::fs::write(dir.join(hash), body);
}

/// もう使わない base を消す（覚えている hash にないもの）
pub fn prune_bases(layout: &Layout, state: &State) {
    let keep: HashSet<&str> = state.files.values().map(String::as_str).collect();
    let Ok(entries) = std::fs::read_dir(bases_dir(layout)) else { return };
    for entry in entries.flatten() {
        if entry.file_name().to_str().is_some_and(|name| !keep.contains(name)) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::cell::RefCell;

    /// 手元の偽のサーバー（server/src/index.ts と同じ決まり）
    #[derive(Default)]
    pub struct FakeServer {
        /// (seq, path, hash, deleted)
        log: RefCell<Vec<(i64, String, String, bool)>>,
        blobs: RefCell<BTreeMap<String, Vec<u8>>>,
    }

    impl FakeServer {
        fn latest(&self, path: &str) -> Option<(i64, String, bool)> {
            self.log.borrow().iter().rev().find(|e| e.1 == path).map(|e| (e.0, e.2.clone(), e.3))
        }
        fn record(&self, path: &str, base: &str, hash: String, deleted: bool) -> Put {
            let now = self.latest(path).map(|(_, h, _)| h).unwrap_or_default();
            if now != base {
                return Put::Conflict;
            }
            let seq = self.log.borrow().len() as i64 + 1;
            self.log.borrow_mut().push((seq, path.to_string(), hash.clone(), deleted));
            Put::Done(hash)
        }
        pub fn text(&self, path: &str) -> Option<String> {
            let (_, hash, deleted) = self.latest(path)?;
            (!deleted).then(|| String::from_utf8(self.blobs.borrow()[&hash].clone()).unwrap())
        }
    }

    impl Remote for FakeServer {
        fn changes(&self, after: i64) -> Result<Page, String> {
            let log = self.log.borrow();
            let changes = log
                .iter()
                .filter(|e| e.0 > after && self.latest(&e.1).map(|l| l.0) == Some(e.0))
                .map(|e| Change { path: e.1.clone(), hash: e.2.clone(), deleted: e.3 })
                .collect();
            Ok(Page { changes, next: log.len() as i64, more: false })
        }
        fn get(&self, path: &str) -> Result<Vec<u8>, String> {
            let (_, hash, _) = self.latest(path).ok_or("ない")?;
            Ok(self.blobs.borrow()[&hash].clone())
        }
        fn put(&self, path: &str, base: &str, body: &[u8]) -> Result<Put, String> {
            let hash = sha256(body);
            self.blobs.borrow_mut().insert(hash.clone(), body.to_vec());
            Ok(self.record(path, base, hash, false))
        }
        fn delete(&self, path: &str, base: &str) -> Result<Put, String> {
            Ok(self.record(path, base, String::new(), true))
        }
    }

    /// 1 台分の PC（一時フォルダ）
    struct Pc {
        layout: Layout,
        state: State,
        is_main: bool,
        _dir: TempDir,
    }

    struct TempDir(PathBuf);
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn no_lock() -> Box<dyn std::any::Any> {
        Box::new(())
    }

    impl Pc {
        fn new(name: &str) -> Pc {
            static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
            let n = N.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let dir = std::env::temp_dir().join(format!("nemu-sync-test-{}-{n}-{name}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            let layout = Layout { root: dir.join("NEMU"), app_data: dir.join("appdata") };
            Pc { layout, state: State::default(), is_main: false, _dir: TempDir(dir) }
        }
        fn write(&self, path: &str, text: &str) {
            let file = self.layout.local(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        fn read(&self, path: &str) -> Option<String> {
            std::fs::read_to_string(self.layout.local(path)).ok()
        }
        fn sync(&mut self, server: &FakeServer) -> Report {
            sync_once(&self.layout, &mut self.state, server, Options { is_main: self.is_main, skip_bad: false }, &no_lock).unwrap()
        }
    }

    #[test]
    fn only_the_listed_files_are_synced() {
        for ok in ["MEMORY.md", "DREAMS.md", "memory/2026-12-11.md", "memory/2026-12-11-0930.md", "nelka/MEMORY.md",
            "nelka/memory/2026-12-11.md", "life/log/2026-12-11.md", "life/state.json", "photos/a.JPG", "settings/routines.json",
            "chat/nemu.jsonl", "chat/group.jsonl"] {
            assert!(kind(ok).is_some(), "{ok}");
        }
        for no in ["tasks.json", "character.txt", "work/a.md", "logs/x.log", "memory/.dreams/state.json", "memory/x.json",
            "photos/work/answer.txt", "photos/a.txt", "nelka/nelka/MEMORY.md", "settings/ai-settings.json", "../MEMORY.md", ".sync/x",
            "chat/other.jsonl", "chat/nemu.json"] {
            assert!(kind(no).is_none(), "{no}");
        }
    }

    #[test]
    fn a_diary_written_on_the_desktop_reaches_the_laptop() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        desk.write("memory/2026-12-11.md", "- 10:00 起きた\n");
        desk.write("work/secret.txt", "同期しない");
        assert_eq!(desk.sync(&server).pushed, 1);
        assert_eq!(note.sync(&server).pulled, 1);
        assert_eq!(note.read("memory/2026-12-11.md").unwrap(), "- 10:00 起きた\n");
        assert!(note.read("work/secret.txt").is_none());
        // 何も変えなければ、何も送らない・取り込まない
        assert_eq!(desk.sync(&server), Report::default());
        assert_eq!(note.sync(&server), Report::default());
    }

    #[test]
    fn both_pcs_wrote_the_same_diary() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        desk.write("memory/2026-12-11.md", "# 12/11\n- 10:00 起きた\n");
        desk.sync(&server);
        note.sync(&server);
        desk.write("memory/2026-12-11.md", "# 12/11\n- 10:00 起きた\n- 11:00 デスクトップでゲーム\n");
        note.write("memory/2026-12-11.md", "# 12/11\n- 10:00 起きた\n- 12:00 ノートで昼ごはん\n");
        desk.sync(&server);
        let report = note.sync(&server);
        assert_eq!(report.merged, 1);
        desk.sync(&server);
        let want = server.text("memory/2026-12-11.md").unwrap();
        assert!(want.contains("デスクトップでゲーム") && want.contains("ノートで昼ごはん"), "{want}");
        assert_eq!(desk.read("memory/2026-12-11.md").unwrap(), want);
        assert_eq!(note.read("memory/2026-12-11.md").unwrap(), want);
    }

    #[test]
    fn chatting_on_both_pcs_keeps_every_line() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        let first = "{\"id\":\"a\",\"from\":\"user\",\"text\":\"おはよ\",\"at\":1}\n";
        desk.write("chat/nemu.jsonl", first);
        desk.sync(&server);
        note.sync(&server);
        desk.write("chat/nemu.jsonl", &format!("{first}{{\"id\":\"b\",\"from\":\"nemu\",\"text\":\"デスクトップ\",\"at\":2}}\n"));
        note.write("chat/nemu.jsonl", &format!("{first}{{\"id\":\"c\",\"from\":\"user\",\"text\":\"ノート\",\"at\":3}}\n"));
        desk.sync(&server);
        note.sync(&server);
        desk.sync(&server);
        let text = desk.read("chat/nemu.jsonl").unwrap();
        assert!(text.contains("デスクトップ") && text.contains("ノート") && text.contains("おはよ"), "{text}");
        assert_eq!(note.read("chat/nemu.jsonl").unwrap(), text);
    }

    #[test]
    fn a_second_pc_with_its_own_memory_keeps_both() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        desk.write("MEMORY.md", "# 長期記憶\n- デスクトップで覚えたこと\n");
        desk.sync(&server);
        note.write("MEMORY.md", "# 長期記憶\n- ノートで覚えたこと\n");
        note.sync(&server);
        desk.sync(&server);
        let text = desk.read("MEMORY.md").unwrap();
        assert!(text.contains("デスクトップで覚えたこと") && text.contains("ノートで覚えたこと"), "{text}");
        assert_eq!(note.read("MEMORY.md").unwrap(), text);
    }

    #[test]
    fn forgetting_on_one_pc_forgets_everywhere() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        desk.write("memory/2026-12-10.md", "- 秘密\n");
        desk.write("memory/2026-12-11.md", "- ふつう\n");
        desk.sync(&server);
        note.sync(&server);
        std::fs::remove_file(note.layout.local("memory/2026-12-10.md")).unwrap();
        assert_eq!(note.sync(&server).pushed, 1);
        assert_eq!(desk.sync(&server).pulled, 1);
        assert!(desk.read("memory/2026-12-10.md").is_none());
        assert!(desk.read("memory/2026-12-11.md").is_some());
    }

    #[test]
    fn only_the_main_pc_sends_the_life_state() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        desk.is_main = true;
        desk.write("life/state.json", "{\"clock\":1}");
        desk.sync(&server);
        note.write("life/state.json", "{\"clock\":0}");
        note.sync(&server);
        assert_eq!(note.read("life/state.json").unwrap(), "{\"clock\":1}");
        // 進めていない PC が書いても送らない
        note.write("life/state.json", "{\"clock\":99}");
        assert_eq!(note.sync(&server).pushed, 0);
        assert_eq!(server.text("life/state.json").unwrap(), "{\"clock\":1}");
        // 進めている PC の状態は、向こうと食い違っても残す
        desk.write("life/state.json", "{\"clock\":2}");
        desk.sync(&server);
        assert_eq!(server.text("life/state.json").unwrap(), "{\"clock\":2}");
        note.sync(&server);
        assert_eq!(note.read("life/state.json").unwrap(), "{\"clock\":2}");
    }

    #[test]
    fn routines_live_in_the_app_data_folder() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        let mut note = Pc::new("note");
        desk.write("settings/routines.json", "[1]");
        assert!(desk.layout.app_data.join("routines.json").exists());
        desk.sync(&server);
        let report = note.sync(&server);
        assert_eq!(report.changed, vec!["settings/routines.json".to_string()]);
        assert_eq!(std::fs::read_to_string(note.layout.app_data.join("routines.json")).unwrap(), "[1]");
    }

    #[test]
    fn a_folder_that_suddenly_looks_empty_does_not_wipe_the_server() {
        let server = FakeServer::default();
        let mut desk = Pc::new("desk");
        for day in 1..=30 {
            desk.write(&format!("memory/2026-11-{day:02}.md"), "- x\n");
        }
        desk.sync(&server);
        std::fs::remove_dir_all(desk.layout.local("memory")).unwrap();
        let report = desk.sync(&server);
        assert!(report.held_deletes);
        assert!(server.text("memory/2026-11-01.md").is_some());
    }

    #[test]
    fn one_bad_file_does_not_stop_the_others() {
        let server = FakeServer::default();
        let mut desk = Pc::new("bad");
        desk.write("photos/a.png", "");
        std::fs::File::options().write(true).open(desk.layout.local("photos/a.png")).unwrap().set_len(MAX_FILE + 1).unwrap();
        desk.write("photos/b.png", "b");
        desk.write("settings/routines.json", "[]");
        let options = Options { is_main: false, skip_bad: true };
        let report = sync_once(&desk.layout, &mut desk.state, &server, options, &no_lock).unwrap();
        assert_eq!(report.skipped, vec!["photos/a.png"]);
        assert_eq!(report.pushed, 2);
        // 次も送らない。消したことにもしない
        let again = sync_once(&desk.layout, &mut desk.state, &server, options, &no_lock).unwrap();
        assert_eq!((again.pushed, again.skipped.len()), (0, 1));
    }
}
