use super::{keys, Db, Keys, Result, Room, Store};
use std::{fs, path::Path};
impl Store {
    pub fn world(&self) -> Result<Option<String>> {
        self.db
            .query("SELECT body FROM world WHERE id=1", &[])?
            .first()
            .map(|r| self.keys.open("world", &r[0]))
            .transpose()
    }
    pub fn save_world(&self, world: &str) -> Result<()> {
        let sealed = self.keys.seal("world", world)?;
        self.db
            .exec("INSERT OR REPLACE INTO world VALUES(1,?)", &[&sealed])
    }
    pub fn backup(&mut self) -> Result<()> {
        self.check_guard()?;
        if self.managed.is_some() {
            return self.write_snapshot();
        }
        self.check()?;
        let dest = Db::open(&self.root.join("backup.db"))?;
        self.db.backup(&dest)?;
        if dest.one("PRAGMA integrity_check", &[])? != "ok" {
            return Err("backup check".into());
        }
        Ok(())
    }
    /// 消去前に古い復元経路を閉鎖。バックアップの有効性は失効世代を使って別途検査。
    pub(super) fn invalidate_backup(&self, epoch: i64) -> Result<()> {
        super::durable::publish(
            &self.root,
            "restore.guard",
            &self.keys.mac(&format!("restore/{epoch}")),
        )
    }
    /// 既存 DB は上書きせず、新しい実験用フォルダを返す。呼出時はアプリを終了しておく。
    pub fn recover(root: &Path) -> Result<std::path::PathBuf> {
        if root.join("owner.lock").exists() {
            return Err("managed profile".into());
        }
        let keys = Keys::load(root)?;
        if !root.join("backup.db").is_file() {
            return Err("no backup".into());
        }
        let src = Db::open(&root.join("backup.db"))?;
        let epoch = src.one("SELECT value FROM meta WHERE key='epoch'", &[])?;
        let guard =
            fs::read_to_string(root.join("restore.guard")).map_err(|_| "no recovery guard")?;
        if guard != keys.mac(&format!("restore/{epoch}"))
            || src.one("PRAGMA integrity_check", &[])? != "ok"
        {
            return Err("revoked backup".into());
        }
        let dir = root.join(format!("restored-{}", keys::id()?));
        fs::create_dir(&dir).map_err(|_| "restore dir")?;
        fs::copy(root.join("key.dpapi"), dir.join("key.dpapi")).map_err(|_| "key copy")?;
        fs::copy(root.join("restore.guard"), dir.join("restore.guard"))
            .map_err(|_| "guard copy")?;
        {
            let dst = Db::open(&dir.join("memory.db"))?;
            src.backup(&dst)?;
        }
        let db = if root.join("v2.profile").is_file() {
            fs::copy(root.join("v2.profile"), dir.join("v2.profile")).map_err(|_| "marker copy")?;
            Self::open_v2(&dir)?
        } else {
            Self::open(&dir)?
        };
        db.check()?;
        Ok(dir)
    }
    pub fn import_fixture(&mut self, room: Room, source: &str, markdown: &str) -> Result<usize> {
        if room == Room::World || source.len() > 128 || markdown.len() > 1_000_000 {
            return Err("fixture".into());
        }
        let now = self.time()?;
        self.db.tx(|| {
            let mut count = 0;
            for (i, line) in markdown.lines().enumerate() {
                if !line.trim().starts_with("- ") {
                    continue;
                }
                let text = super::files::display_text(line);
                if text.is_empty()
                    || text.len() > 2048
                    || text.contains("内緒")
                    || text.contains("秘密")
                {
                    continue;
                }
                let token = self
                    .keys
                    .mac(&format!("legacy/{}/{source}/{i}/{text}", room.name()));
                self.db
                    .exec("INSERT OR IGNORE INTO receipt VALUES(?,?)", &[&token, &now])?;
                if self.db.one("SELECT changes()", &[])? == "0" {
                    continue;
                }
                self.add(room.name(), &token, &token, "legacy", "LEGACY", &text, now)?;
                count += 1;
            }
            Ok(count)
        })
    }
    pub fn export_markdown(&self, room: Room) -> Result<String> {
        let mut out = String::new();
        for row in self.db.query(
            "SELECT id,episode,kind,origin,at,body,pinned,quiet FROM item WHERE room=? ORDER BY rid",
            &[&room.name()],
        )? {
            let n = self.decode(room.name(), &row)?;
            out.push_str(&format!(
                "- [{}] {}\n",
                n.origin,
                n.text.replace(['\n', '\r'], " ")
            ));
        }
        Ok(out)
    }
}
