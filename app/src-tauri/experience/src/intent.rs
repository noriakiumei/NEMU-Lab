//! 会話での自然なフォロー。OS通知や外部送信への入口を持たない。
use crate::{number, Result, SessionKey, Store};
const LEASE: i64 = 30_000;
impl Store {
    pub(super) fn cancel_plans(&self, room: &str) -> Result<()> {
        self.db.exec(
            "UPDATE delivery SET stage='cancelled' WHERE stage='claimed'
         AND id IN (SELECT id FROM item WHERE room=?)",
            &[&room],
        )?;
        self.db.exec(
            "UPDATE intent SET status='cancelled' WHERE status IN ('pending','claimed')
            AND id IN (SELECT id FROM item WHERE room=?)",
            &[&room],
        )
    }
    pub(super) fn expire_plans(&self, now: i64) -> Result<()> {
        self.db.exec(
            "UPDATE delivery SET stage='unknown' WHERE stage='claimed' AND expires<=?",
            &[&now],
        )?;
        self.db.exec(
            "UPDATE intent SET status='expired' WHERE end<=? AND status IN ('pending','claimed')",
            &[&now],
        )
    }
    pub(super) fn claim_plan(&self, room: &str, request: &str, now: i64) -> Result<Option<String>> {
        self.expire_plans(now)?;
        let rows = self.db.query(
            "SELECT it.id,it.end FROM intent it JOIN item i USING(id)
            WHERE i.room=? AND it.status='pending' AND it.start<=? AND it.end>?
            ORDER BY it.end,it.id LIMIT 1",
            &[&room, &now, &now],
        )?;
        let Some(row) = rows.first() else {
            return Ok(None);
        };
        let id = &row[0];
        let expires = number(&row[1])?.min(now + LEASE);
        self.db.exec(
            "UPDATE intent SET status='claimed' WHERE id=? AND status='pending'",
            &[id],
        )?;
        if self.db.one("SELECT changes()", &[])? != "1" {
            return Ok(None);
        }
        self.db.exec(
            "INSERT INTO delivery VALUES(?,?,?,?,'claimed')",
            &[&request, id, &self.epoch()?, &expires],
        )?;
        Ok(Some(id.clone()))
    }
    /// 明示的な未描画だけが再試行可能。不明なまま閉じた場合は呼ばない。
    pub fn not_rendered(&mut self, s: &SessionKey, request: &str) -> Result<()> {
        self.authorize(s, s.room, "reply")?;
        let room = s.room.name();
        let token = self.keys.mac(&format!("request/{room}/{request}"));
        if !self.settle_plan(s, &token, false)? {
            return Err("unknown claim".into());
        }
        Ok(())
    }
    pub(super) fn settle_plan(&self, s: &SessionKey, token: &str, shown: bool) -> Result<bool> {
        self.db.tx(|| {
            self.authorize(s, s.room, "reply")?;
            let rows = self.db.query(
                "SELECT d.id,d.stage,d.epoch,d.expires,it.status FROM delivery d
                JOIN intent it USING(id) JOIN item i USING(id) WHERE d.token=? AND i.room=?",
                &[&token, &s.room.name()],
            )?;
            let Some(row) = rows.first() else {
                return Ok(false);
            };
            if row[1] == "shown" && shown {
                return Ok(true);
            }
            if row[1] == "not_sent" && !shown {
                return Ok(true);
            }
            if row[1] != "claimed"
                || row[4] != "claimed"
                || number(&row[2])? != self.epoch()?
                || number(&row[3])? <= self.time()?
            {
                return Err("inactive claim".into());
            }
            let stage = if shown { "shown" } else { "not_sent" };
            self.db.exec(
                "UPDATE delivery SET stage=? WHERE token=? AND stage='claimed'",
                &[&stage, &token],
            )?;
            let status = if shown {
                "done"
            } else if self
                .db
                .one("SELECT count(*) FROM delivery WHERE id=?", &[&row[0]])?
                == "1"
            {
                "pending"
            } else {
                "stopped"
            };
            self.db.exec(
                "UPDATE intent SET status=? WHERE id=? AND status='claimed'",
                &[&status, &row[0]],
            )?;
            Ok(true)
        })
    }
    pub fn plan_status(&self, s: &SessionKey, id: &str) -> Result<String> {
        self.authorize(s, s.room, "memory_get")?;
        self.db.one(
            "SELECT it.status FROM intent it JOIN item i USING(id) WHERE it.id=? AND i.room=?",
            &[&id, &s.room.name()],
        )
    }
}
