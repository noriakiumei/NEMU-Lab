//! Windows ローカル開発版。プロファイル単位の排他と復元境界を DB の外に置く。
use super::{keys, number, Db, Keys, Result, Store};
use std::{
    cell::Cell,
    fs,
    io::Write,
    os::windows::fs::OpenOptionsExt,
    path::Path,
    time::{Duration, Instant},
};

const PERIOD: Duration = Duration::from_secs(6 * 3600);
const CHANGE_LIMIT: i64 = 64;
const RETRY: Duration = Duration::from_secs(300);
/// 検査中に撤回か別のバックアップがあり、コピーが古くなった。取り直せばよい
pub const SUPERSEDED: &str = "superseded backup";

pub(super) struct Lease {
    _lock: fs::File,
    pub name: String,
    pub restoring: bool,
    last: Cell<Option<SnapshotStamp>>,
    failed: Cell<Option<(Instant, i64)>>,
    pending: Cell<bool>,
}

pub(super) fn publish(root: &Path, file: &str, data: &str) -> Result<()> {
    let temp = root.join(format!("meta-{}.tmp", keys::id()?));
    let mut out = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temp)
        .map_err(|_| "metadata create")?;
    out.write_all(data.as_bytes())
        .and_then(|_| out.sync_all())
        .map_err(|_| "metadata sync")?;
    drop(out);
    fs::rename(temp, root.join(file)).map_err(|_| "metadata publish".into())
}
fn read(root: &Path, file: &str) -> Result<String> {
    let p = root.join(file);
    if fs::metadata(&p).map_err(|_| "missing metadata")?.len() > 65536 {
        return Err("metadata length".into());
    }
    fs::read_to_string(p).map_err(|_| "metadata read".into())
}
fn snapshot_info(root: &Path, keys: &Keys) -> Result<(u8, i64, String)> {
    let data = keys.open("snapshot/v1", &read(root, "snapshot.ref")?)?;
    let info: (u8, i64, String) = serde_json::from_str(&data).map_err(|_| "snapshot metadata")?;
    if info.0 > 1 {
        return Err("snapshot slot".into());
    }
    Ok(info)
}

type SnapshotStamp = (Instant, i64, i64, i64);
/// 正本から切り離した一時コピー。タスクが古くなった場合も公開前に破棄する。
pub struct BackupJob {
    path: std::path::PathBuf,
    root: std::path::PathBuf,
    name: String,
    last: Option<SnapshotStamp>,
    epoch: i64,
    changes: i64,
    revision: Option<i64>,
}
impl Drop for BackupJob {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_file(&self.path) {
            if e.kind() != std::io::ErrorKind::NotFound {
                eprintln!("memory: staging file retained")
            }
        }
    }
}
pub struct CheckedBackup {
    job: BackupJob,
    mac: Result<String>,
}
impl BackupJob {
    pub fn verify(self) -> CheckedBackup {
        let mac = self.authenticate();
        CheckedBackup { job: self, mac }
    }
    fn authenticate(&self) -> Result<String> {
        let db = Db::open(&self.path)?;
        if !self.root.join("key.dpapi").is_file() {
            return Err("missing key".into());
        }
        let keys = Keys::load(&self.root)?;
        // コピーそのものを1回検査。検査中、現用側のSQLiteやロックは使用しない。
        let candidate = Store {
            db,
            keys,
            root: self.root.clone(),
            db_name: self.name.clone(),
            session: String::new(),
            selective: true,
            managed: None,
            trace: std::cell::RefCell::new(None),
        };
        if candidate.epoch()? != self.epoch
            || candidate
                .db
                .one("SELECT value FROM meta WHERE key='profile'", &[])?
                != candidate.keys.mac("nemu-memory-profile-v1")
        {
            return Err("snapshot identity".into());
        }
        if self.revision.is_some() {
            candidate.validate_payloads()?;
        } else if candidate.db.one("PRAGMA integrity_check", &[])? != "ok"
            || !candidate
                .db
                .query("PRAGMA foreign_key_check", &[])?
                .is_empty()
        {
            return Err("invalid snapshot".into());
        }
        drop(candidate.db);
        candidate.keys.file_mac(&self.path)
    }
}

impl Store {
    /// ユーザーの明示操作による復元だけを許す。破損・欠落で空DBに切り替えない。
    pub fn open_durable(root: &Path, restore: bool) -> Result<Self> {
        if !restore {
            fs::create_dir_all(root).map_err(|_| "profile directory")?;
        }
        let lock = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .share_mode(0)
            .open(root.join("owner.lock"))
            .map_err(|_| "profile busy or denied")?;
        let empty = fs::read_dir(root)
            .map_err(|_| "profile directory")?
            .all(|x| x.is_ok_and(|e| e.file_name() == "owner.lock"));
        let name = if empty && !restore {
            "memory.db".into()
        } else {
            if !root.join("key.dpapi").is_file()
                || !root.join("v2.profile").is_file()
                || !root.join("restore.guard").is_file()
            {
                return Err("incomplete profile, do not reset".into());
            }
            let keys = Keys::load(root)?;
            if restore {
                let (slot, epoch, mac) = snapshot_info(root, &keys)?;
                if read(root, "restore.guard")? != keys.mac(&format!("restore/{epoch}")) {
                    return Err("revoked backup".into());
                }
                let name = format!("recovered-{}.db", keys::id()?);
                let mut input = fs::File::open(root.join(format!("backup-{slot}.db")))
                    .map_err(|_| "backup missing")?;
                let mut output = fs::OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(root.join(&name))
                    .map_err(|_| "restore create")?;
                std::io::copy(&mut input, &mut output)
                    .and_then(|_| output.sync_all())
                    .map_err(|_| "restore copy")?;
                drop(output);
                if keys.file_mac(&root.join(&name))? != mac {
                    return Err("backup authentication".into());
                }
                name
            } else {
                let name = keys.open("active/v1", &read(root, "active.ref")?)?;
                if !root.join(&name).is_file() {
                    return Err("restore required".into());
                }
                name
            }
        };
        let lease = Lease {
            _lock: lock,
            name,
            restoring: restore,
            last: Cell::new(None),
            failed: Cell::new(None),
            pending: Cell::new(true),
        };
        let mut db = Self::open_mode(root, true, Some(lease))?;
        if restore {
            db.validate_payloads()?;
            db.check_guard()?;
        }
        if empty || restore {
            publish(root, "active.ref", &db.keys.seal("active/v1", &db.db_name)?)?;
        }
        // 復元候補の検査中だけ削除の再開を禁止。切替後は通常の書込・訂正を許す。
        if let Some(m) = db.managed.as_mut() {
            m.restoring = false;
        }
        Ok(db)
    }
    fn validate_payloads(&self) -> Result<()> {
        self.check()?;
        self.world()?;
        for room in [
            crate::Room::Nemu,
            crate::Room::Nelka,
            crate::Room::Group,
            crate::Room::World,
        ] {
            self.person(room)?;
        }
        for line in self
            .db
            .query("SELECT room,token,at,body FROM dialogue", &[])?
        {
            let raw = self.keys.open(
                &format!("chat/{}/{}/{}", line[0], line[1], line[2]),
                &line[3],
            )?;
            let _: (String, String) = serde_json::from_str(&raw).map_err(|_| "chat decode")?;
        }
        let mut cursor = 0;
        loop {
            let page=self.db.query("SELECT rid,room,id,episode,kind,origin,at,body,pinned,quiet FROM item WHERE rid>? ORDER BY rid LIMIT 128",&[&cursor])?;
            if page.is_empty() {
                break;
            }
            for row in page {
                self.decode(&row[1], &row[2..])?;
                cursor = number(&row[0])?;
            }
        }
        Ok(())
    }
    fn changes(&self) -> Result<i64> {
        number(&self.db.one("SELECT total_changes()", &[])?)
    }
    /// 終了時・失効直後・一定量の差分・一定時間の経過でのみ複製する。
    fn due(&self, closing: bool) -> Result<bool> {
        let Some(m) = &self.managed else {
            return Ok(false);
        };
        let epoch = self.epoch()?;
        if !closing
            && m.failed
                .get()
                .is_some_and(|(t, e)| e == epoch && t.elapsed() < RETRY)
        {
            return Err("backup retry delayed".into());
        }
        if let Some((then, old, count, rev)) = m.last.get() {
            if epoch == old
                && (self.changes()? == count
                    || (!closing
                        && then.elapsed() < PERIOD
                        && self.meta("revision")? - rev < CHANGE_LIMIT))
            {
                return Ok(false);
            }
        }
        Ok(true)
    }
    pub fn auto_backup(&self, closing: bool) -> Result<bool> {
        if !self.due(closing)? {
            return Ok(false);
        }
        self.write_snapshot()?;
        Ok(true)
    }
    pub fn stage_due_backup(&self) -> Result<Option<BackupJob>> {
        if !self.due(false)? {
            return Ok(None);
        }
        self.stage_snapshot().map(Some)
    }
    /// 時期に関係なくコピーを取る。重い検査（`BackupJob::verify`）は、呼ぶ側がロックの外でする。
    pub fn stage_backup(&self) -> Result<BackupJob> {
        self.stage_snapshot()
    }
    pub(super) fn write_snapshot(&self) -> Result<()> {
        let job = self.stage_snapshot()?;
        self.publish_verified(job.verify())
    }
    fn track_failure<T>(&self, result: Result<T>) -> Result<T> {
        if result.is_err() {
            if let (Some(m), Ok(epoch)) = (&self.managed, self.epoch()) {
                m.failed.set(Some((Instant::now(), epoch)))
            }
        }
        result
    }
    fn stage_snapshot(&self) -> Result<BackupJob> {
        self.track_failure((|| {
            self.check_guard()?;
            let m = self.managed.as_ref().ok_or("managed snapshot required")?;
            let name = format!("stage-{}.db", keys::id()?);
            let current = self.db.one("PRAGMA user_version", &[])? == "6";
            let job = BackupJob {
                path: self.root.join(&name),
                root: self.root.clone(),
                name,
                last: m.last.get(),
                epoch: self.epoch()?,
                changes: self.changes()?,
                revision: if current {
                    Some(self.meta("revision")?)
                } else {
                    None
                },
            };
            let copy = Db::open(&job.path)?;
            self.db.backup(&copy)?;
            if copy.one("PRAGMA journal_mode=DELETE", &[])? != "delete" {
                return Err("snapshot journal".into());
            }
            drop(copy);
            Ok(job)
        })())
    }
    pub fn publish_verified(&self, checked: CheckedBackup) -> Result<()> {
        let CheckedBackup { job, mac } = checked;
        let m = self.managed.as_ref().ok_or("managed snapshot required")?;
        if job.root != self.root {
            return Err("different profile".into());
        }
        // 検査中の撤回や新しい手動バックアップを古いコピーで上書きしない。
        if job.last != m.last.get() || job.epoch != self.epoch()? {
            return Err(SUPERSEDED.into());
        }
        self.track_failure((|| {
            self.check_guard()?;
            let mac = mac?;
            let slot = if self
                .root
                .join("snapshot.ref")
                .try_exists()
                .map_err(|_| "snapshot access")?
            {
                1 - snapshot_info(&self.root, &self.keys)?.0
            } else {
                0
            };
            let data =
                serde_json::to_string(&(slot, job.epoch, mac)).map_err(|_| "snapshot serialize")?;
            let signed = self.keys.seal("snapshot/v1", &data)?;
            fs::rename(&job.path, self.root.join(format!("backup-{slot}.db")))
                .map_err(|_| "snapshot replace")?;
            publish(&self.root, "snapshot.ref", &signed)?;
            if let Some(rev) = job.revision {
                m.last
                    .set(Some((Instant::now(), job.epoch, job.changes, rev)));
            }
            m.failed.set(None);
            Ok(())
        })())
    }

    // 現在の希望が差し替わった場合も、差替え前のバックアップは復元不可にする。
    pub(super) fn fence_replacement(&self) -> Result<()> {
        let Some(m) = &self.managed else {
            return Ok(());
        };
        if m.pending.get() || self.db.one("SELECT changes()", &[])? == "0" {
            return Ok(());
        }
        self.check_guard()?;
        let base = self.epoch()?;
        publish(
            &self.root,
            "restore.guard",
            &format!(
                "switch:{}",
                self.keys.seal("replace/v1", &base.to_string())?
            ),
        )?;
        m.pending.set(true);
        self.set("epoch", base + 1)
    }
    // 削除意図を暗号化し、SQLiteのコミットより先に復元を禁止する。
    fn intent_list(&self, guard: &str) -> Result<(i64, Vec<(String, String)>)> {
        let data = self.keys.open(
            "erase/v1",
            guard.strip_prefix("pending:").ok_or("guard mismatch")?,
        )?;
        serde_json::from_str(&data).map_err(|_| "erase journal".into())
    }
    pub(super) fn prepare_erase(&self, room: &str, id: &str, epoch: i64) -> Result<()> {
        let guard = read(&self.root, "restore.guard")?;
        let (base, mut ids) = if guard == self.keys.mac(&format!("restore/{epoch}")) {
            (epoch, vec![])
        } else {
            self.intent_list(&guard)?
        };
        if base + ids.len() as i64 != epoch {
            return Err("stale erase".into());
        }
        ids.push((room.to_owned(), id.to_owned()));
        let data = serde_json::to_string(&(base, ids)).map_err(|_| "erase serialize")?;
        publish(
            &self.root,
            "restore.guard",
            &format!("pending:{}", self.keys.seal("erase/v1", &data)?),
        )?;
        if let Some(m) = &self.managed {
            m.pending.set(true);
        }
        Ok(())
    }
    pub(super) fn finish_erase(&self) -> Result<()> {
        let Some(m) = &self.managed else {
            return Ok(());
        };
        if !m.pending.get() {
            return Ok(());
        }
        let guard = read(&self.root, "restore.guard")?;
        if let Some(data) = guard.strip_prefix("switch:") {
            let base = number(&self.keys.open("replace/v1", data)?)?;
            let current = self.epoch()?;
            if m.restoring || (current != base && current != base + 1) {
                return Err("replacement generation".into());
            }
            self.invalidate_backup(current)?;
        } else if guard.starts_with("pending:") {
            if m.restoring {
                return Err("pending erase".into());
            }
            let (base, ids) = self.intent_list(&guard)?;
            let end = base + ids.len() as i64;
            if self.epoch()? == base {
                self.db.tx(|| {
                    for (room, id) in &ids {
                        self.erase_inner(room, id, false)?;
                        self.project(room)?;
                    }
                    self.set("revision", self.meta("revision")? + 1)
                })?;
            }
            if self.epoch()? != end {
                return Err("erase generation".into());
            }
            for (_, id) in ids {
                self.db.one("SELECT id FROM tombstone WHERE id=? AND NOT EXISTS(SELECT 1 FROM item WHERE id=?)",&[&id,&id])?;
            }
            self.invalidate_backup(end)?;
        }
        m.pending.set(false);
        Ok(())
    }
}
#[cfg(test)]
#[path = "durable_tests.rs"]
mod checks;
