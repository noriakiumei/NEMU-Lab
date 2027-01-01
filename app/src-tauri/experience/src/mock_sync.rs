//! ネットワークを持たない操作同期の試験器。別プロファイル間で架空のメモだけを再生。
use super::{Result, Room, Store};
use std::collections::{BTreeMap, BTreeSet};
#[derive(Clone, Debug)]
pub struct Change {
    pub op: u64,
    pub key: u64,
    pub revision: u64,
    pub base: u64,
    pub room: Room,
    pub text: Option<String>,
    pub term: u64,
}
#[derive(Default)]
pub struct MockServer {
    entries: BTreeMap<u64, Change>,
    revoked: BTreeSet<u64>,
    seen: BTreeSet<(u64, u64)>,
    pub online: bool,
    main: u64,
    term: u64,
    sequence: u64,
    minimum: u64,
}
impl MockServer {
    pub fn elect(&mut self, device: u64) -> u64 {
        self.main = device;
        self.term += 1;
        self.term
    }
    pub fn can_advance(&self, device: u64, term: u64) -> bool {
        self.online && self.term == term && self.main == device && self.term != 0
    }
    pub fn reset_floor(&mut self) {
        self.minimum = self.sequence;
    }
    pub fn push(&mut self, device: u64, cursor: u64, c: Change) -> Result<u64> {
        if !self.online {
            return Err("offline".into());
        }
        if cursor < self.minimum {
            return Err("reseed".into());
        }
        if self.seen.contains(&(device, c.op)) {
            return Ok(self.sequence);
        }
        if c.room == Room::World && !self.can_advance(device, c.term) {
            return Err("old main".into());
        }
        if let Some(old) = self.entries.get(&c.key) {
            if old.room != c.room {
                return Err("scope".into());
            }
        }
        if let Some(text) = &c.text {
            if self.revoked.contains(&c.key) {
                return Err("revoked".into());
            }
            if text.contains("内緒") || text.contains("秘密") || text.len() > 2048 {
                return Err("private".into());
            }
            if self.entries.get(&c.key).map(|v| v.revision).unwrap_or(0) != c.base
                || c.revision != c.base + 1
            {
                return Err("conflict".into());
            }
        } else {
            self.revoked.insert(c.key);
        }
        self.seen.insert((device, c.op));
        self.entries.insert(c.key, c);
        self.sequence += 1;
        Ok(self.sequence)
    }
    pub fn pull(&self, db: &mut Store) -> Result<u64> {
        if !self.online {
            return Err("offline".into());
        }
        db.db.tx(|| {
            for revoke in [true, false] {
                for change in self.entries.values().filter(|c| c.text.is_none() == revoke) {
                    let room = change.room.name();
                    let source = format!("mock-{}", change.key);
                    let existing = db.db.query(
                        "SELECT id,episode FROM item WHERE source=? AND room=?",
                        &[&source, &room],
                    )?;
                    let version = format!("{}-{}", change.key, change.revision);
                    if let Some(old) = existing.first() {
                        if !revoke && old[1] == version {
                            continue;
                        }
                        db.erase(room, &old[0])?;
                    }
                    if let Some(text) = &change.text {
                        let kind = format!("replica-{}", change.revision);
                        db.add(room, &version, &source, &kind, "HEARD", text, db.time()?)?;
                    }
                    db.project(room)?;
                }
            }
            Ok(self.sequence)
        })
    }
}
