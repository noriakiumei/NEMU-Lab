//! 索引だけを再生成する。正本や会話を上書きしない。処理途中の索引は検索に使わない。
use crate::{number, Result, Room, Store, DAY};
use std::{fs, io::ErrorKind};

const PAGE: usize = 128;
pub struct Storage {
    pub db: u64,
    pub wal: u64,
    pub backup: u64,
    pub pinned: i64,
    pub archived: i64,
    pub candidates: i64,
}
impl Store {
    pub fn storage(&self, room: Room) -> Result<Storage> {
        self.check_guard()?;
        if room == Room::World {
            return Err("private state".into());
        }
        let size = |name: &str| match fs::metadata(self.root.join(name)) {
            Ok(m) => Ok(m.len()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(0),
            Err(_) => Err(String::from("profile size")),
        };
        let r = room.name();
        let now = self.time()?;
        let rows = self.db.query(
            "SELECT count(*) FILTER(WHERE i.pinned=1),count(*) FILTER(WHERE i.quiet=2),
           count(*) FILTER(WHERE i.quiet=2 AND i.pinned=0 AND i.at<? AND coalesce(u.used,0)=0
             AND NOT EXISTS(SELECT 1 FROM edge WHERE src=i.id)
             AND NOT EXISTS(SELECT 1 FROM intent WHERE id=i.id))
           FROM item i LEFT JOIN usage u USING(id) WHERE i.room=? AND i.kind='note'",
            &[&(now - 365 * DAY), &r],
        )?;
        let row = rows.first().ok_or("usage report")?;
        Ok(Storage {
            db: size(&self.db_name)?,
            wal: size(&format!("{}-wal", self.db_name))?,
            backup: size("backup.db")? + size("backup-0.db")? + size("backup-1.db")?,
            pinned: number(&row[0])?,
            archived: number(&row[1])?,
            candidates: number(&row[2])?,
        })
    }
    pub(super) fn check_index_rows(&self) -> Result<()> {
        if self.db.one(
            "SELECT EXISTS(SELECT rid FROM item EXCEPT SELECT rowid FROM terms)
            OR EXISTS(SELECT rowid FROM terms EXCEPT SELECT rid FROM item)",
            &[],
        )? != "0"
        {
            return Err("index rows differ".into());
        }
        Ok(())
    }
    pub(super) fn repairing(&self) -> Result<bool> {
        Ok(self.db.one(
            "SELECT EXISTS(SELECT 1 FROM meta WHERE key='repair_cursor')",
            &[],
        )? == "1")
    }
    /// 索引は本文を認証復号してから作る。他室の本文はRustの外へ出さない。
    /// 1回最大128行。中断時は最後のコミットから再開。完了したときだけtrueを返す。
    pub fn repair_index_page(&mut self) -> Result<bool> {
        self.db.tx(||{
            self.check_guard()?;
            if !self.repairing()? {
                if self.db.one("PRAGMA integrity_check(item)",&[])?!="ok" ||
                    !self.db.query("PRAGMA foreign_key_check",&[])?.is_empty() {
                    return Err("invalid source".into());
                }
                self.db.exec("CREATE VIRTUAL TABLE terms_next USING fts5(grams,tokenize='ascii',content='',contentless_delete=1,detail=none)",&[])?;
                self.db.exec("INSERT INTO meta VALUES('repair_cursor','0')",&[])?;
            }
            let mut last=self.meta("repair_cursor")?;
            let rows=self.db.query("SELECT id,episode,kind,origin,at,body,pinned,quiet,room,rid FROM item WHERE rid>? ORDER BY rid LIMIT ?",&[&last,&PAGE])?;
            for row in &rows {
                let room=&row[8];
                let n=self.decode(room,row)?;
                last=number(&row[9])?;
                let grams=self.index_text(room,&n.text);
                self.db.exec("INSERT INTO terms_next(rowid,grams) VALUES(?,?)",&[&last,&grams])?;
            }
            if rows.len()==PAGE{
                self.set("repair_cursor",last)?;
                return Ok(false)
            }
            self.db.exec("INSERT INTO terms_next(terms_next) VALUES('integrity-check')",&[])?;
            self.db.exec("DROP TABLE IF EXISTS terms",&[])?;
            self.db.exec("ALTER TABLE terms_next RENAME TO terms",&[])?;
            self.check_index_rows()?;
            self.db.exec("DELETE FROM meta WHERE key='repair_cursor'",&[])?;
            Ok(true)
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::{new_id, Command, Filter, Room, Store};
    #[test]
    fn interrupted_rebuild_keeps_revocations_and_concurrent_inserts() {
        let dir = std::env::temp_dir().join(format!("nemu-repair-{}", new_id().unwrap()));
        let mut db = Store::open(&dir).unwrap();
        db.seed(0, 264).unwrap();
        let id = db.db.one("SELECT id FROM item WHERE rid=1", &[]).unwrap();
        db.db.exec("DELETE FROM terms WHERE rowid=2", &[]).unwrap();
        assert!(db.check().is_err());
        assert!(!db.repair_index_page().unwrap());
        drop(db);
        let mut db = Store::open(&dir).unwrap();
        let mut c = Command {
            room: Room::Nemu,
            action: "forget".into(),
            text: String::new(),
            epoch: db.epoch().unwrap(),
            request: new_id().unwrap(),
            secret: false,
            target: id.clone(),
        };
        db.apply(&c).unwrap();
        c.epoch = db.epoch().unwrap();
        c.request = new_id().unwrap();
        c.action = "say".into();
        c.text = "覚えて：若草色の万年筆".into();
        db.apply(&c).unwrap();
        assert!(!db.repair_index_page().unwrap());
        assert!(db.repair_index_page().unwrap());
        let key = db.switch(Room::Nemu).unwrap();
        let hit = db
            .lookup(&key, Room::Nemu, "万年筆", Filter::default())
            .unwrap();
        assert_eq!(hit.len(), 1);
        assert_eq!(db.storage(Room::Nemu).unwrap().pinned, 1);
        assert_eq!(db.storage(Room::Group).unwrap().pinned, 0);
        assert_eq!(
            db.db
                .one("SELECT count(*) FROM terms WHERE rowid=1", &[])
                .unwrap(),
            "0"
        );
        db.check().unwrap();
    }
    #[test]
    fn corrupted_ciphertext_never_replaces_the_last_index() {
        let mut db =
            Store::open(&std::env::temp_dir().join(format!("nemu-damaged-{}", new_id().unwrap())))
                .unwrap();
        db.seed(0, 3).unwrap();
        db.db
            .exec("UPDATE item SET body='broken' WHERE rid=2", &[])
            .unwrap();
        assert!(db.repair_index_page().is_err());
        assert!(!db.repairing().unwrap());
        assert_eq!(db.db.one("SELECT count(*) FROM terms", &[]).unwrap(), "3");
    }
}
