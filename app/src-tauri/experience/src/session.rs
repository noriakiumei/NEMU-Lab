//! 権限は画面が指定した JSON ではなく所有プロセスが発行する。
use crate::{new_id, Act, Result, Room, Store, View};
use serde::Serialize;
#[derive(Clone, Debug)]
pub struct SessionKey {
    pub(crate) room: Room,
    profile: String,
    epoch: i64,
    nonce: String,
}
#[derive(Clone, Debug, Serialize)]
pub struct Packet {
    pub act: Act,
    pub evidence: Vec<String>,
    pub facts: Vec<String>,
    pub decision: String,
}
impl Store {
    pub fn switch(&mut self, r: Room) -> Result<SessionKey> {
        if r == Room::World {
            return Err("private state".into());
        }
        let nonce = new_id()?;
        self.session = nonce.clone();
        Ok(SessionKey {
            room: r,
            profile: self.keys.mac("session"),
            epoch: self.epoch()?,
            nonce,
        })
    }
    pub fn authorize(&self, s: &SessionKey, room: Room, tool: &str) -> Result<()> {
        self.check_guard()?;
        if s.room != room
            || s.epoch != self.epoch()?
            || self.session != s.nonce
            || s.profile != self.keys.mac("session")
            || !matches!(tool, "memory_get" | "memory_search" | "reply")
        {
            return Err("denied".into());
        }
        Ok(())
    }
    pub fn context(&self, s: &SessionKey, v: &View) -> Result<Packet> {
        self.authorize(s, v.room, "reply")?;
        if v.epoch != s.epoch {
            return Err("stale".into());
        }
        let mut facts = vec![];
        for id in &v.evidence {
            if v.act == Act::FollowUp {
                self.db.one("SELECT d.id FROM delivery d JOIN item i USING(id) WHERE i.room=? AND d.id=? AND d.epoch=? AND d.stage='claimed' AND d.expires>?", &[&v.room.name(),id,&v.epoch,&self.time()?])?;
                facts.push("この部屋で本人が伝えた当日限りの予定".into());
            } else if v.act == Act::RecallPast {
                self.db.one("SELECT i.id FROM item i JOIN closed_preference cp USING(id)
                 WHERE i.id=? AND i.room=? AND i.origin='USER' AND i.kind IN ('pref_past','pref_like','pref_dislike')
                 AND EXISTS(SELECT 1 FROM citation c WHERE c.id=i.id AND c.purpose='past')", &[id,&v.room.name()])?;
                facts.push("この部屋での過去の好み。現時点の好みとしては使えない".into());
            } else if v.act == Act::Recall {
                self.db.one("SELECT i.id FROM item i WHERE i.id=? AND i.room=? AND i.origin='USER' AND
                 i.kind IN ('note','pref_like','pref_dislike') AND NOT EXISTS(SELECT 1 FROM closed_preference WHERE id=i.id)", &[id,&v.room.name()])?;
                facts.push("この部屋での本人の発言。客観的事実とは限らない".into());
            } else {
                self.db.one(
                    "SELECT id FROM item WHERE id=? AND room=? AND kind='participated'",
                    &[id, &v.room.name()],
                )?;
                facts.push("本人が当時の共同調査を確認。恒久的な好みとは限らない".to_string());
            }
        }
        Ok(Packet {
            act: v.act,
            evidence: v.evidence.clone(),
            facts,
            decision: v.reply.clone(),
        })
    }
    /// 模擬の頭脳では許可済みの行為に対応する定型文だけを採用。
    pub fn verify_reply(
        &self,
        s: &SessionKey,
        v: &View,
        packet: &Packet,
        answer: &str,
    ) -> Result<()> {
        let canonical = self.context(s, v)?;
        if answer != canonical.decision
            || packet.evidence != canonical.evidence
            || packet.act != canonical.act
            || packet.facts != canonical.facts
            || packet.decision != canonical.decision
        {
            return Err("unverified reply".into());
        }
        Ok(())
    }
    /// 表示した提案の受付IDだけを受理。画面から任意の根拠は指定できない。
    pub fn displayed(&mut self, s: &SessionKey, request: &str) -> Result<()> {
        self.authorize(s, s.room, "reply")?;
        let room = s.room.name();
        let source = self.keys.mac(&format!("request/{room}/{request}"));
        if self.settle_plan(s, &source, true)? {
            return Ok(());
        }
        let rows=self.db.query(
        "SELECT p.id FROM item o JOIN edge e ON e.dst=o.id JOIN edge f ON f.dst=e.src JOIN item p ON p.id=f.src
         WHERE o.room=? AND o.kind='offer' AND o.source=? AND p.room=? AND p.kind='participated'
         UNION SELECT c.id FROM citation c JOIN item i ON c.id=i.id WHERE c.token=? AND i.room=?",
        &[&room,&source,&room,&source,&room]
    )?;
        if rows.is_empty() {
            return Err("missing decision".into());
        }
        let ids = rows.into_iter().map(|v| v[0].clone()).collect::<Vec<_>>();
        self.observe(s, request, &ids, true)
    }
    pub fn evidence(&self, s: &SessionKey, id: &str) -> Result<Vec<String>> {
        self.authorize(s, s.room, "memory_get")?;
        Ok(self.db.query("SELECT src FROM edge e JOIN item a ON a.id=e.src JOIN item b ON b.id=e.dst WHERE dst=? AND a.room=? AND b.room=? ORDER BY src",&[&id,&s.room.name(),&s.room.name()])?.into_iter().map(|row|row[0].clone()).collect())
    }
}
