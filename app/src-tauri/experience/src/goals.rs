//! 会話の目標は有効な根拠から出す。個室から箱庭へは書き戻さない。
use crate::{number, Result, Room, SessionKey, Store, DAY};
use serde::Serialize;
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub enum GoalKind {
    Presentation,
    Investigation,
    Resume,
}
#[derive(Debug, Serialize)]
pub struct Goal {
    pub kind: GoalKind,
    pub label: &'static str,
    pub priority: f64,
    pub evidence: String,
}
pub fn goal_priority(urgency: f64, interest: f64, remaining: f64, related: f64, cost: f64) -> f64 {
    let unit = |x: f64| x.clamp(0., 1.);
    unit(
        0.35 * unit(urgency)
            + 0.25 * unit(interest)
            + 0.20 * unit(remaining)
            + 0.20 * unit(related)
            - 0.30 * unit(cost),
    )
}
impl Store {
    pub fn goals(&self, s: &SessionKey) -> Result<Vec<Goal>> {
        self.authorize(s, s.room, "memory_get")?;
        let now = self.time()?;
        let room = s.room.name();
        let mut out = Vec::new();
        for row in self.db.query("SELECT p.id,p.start FROM intent p JOIN item i USING(id) WHERE i.room=? AND p.status='pending' AND p.end>? ORDER BY p.start LIMIT 3",&[&room,&now])? {
            let urgency=1.-(number(&row[1])?-now)as f64/DAY as f64;
            out.push(Goal{kind:GoalKind::Presentation,label:"発表の最初の一文を確認する",priority:goal_priority(urgency,0.5,1.,1.,0.),evidence:row[0].clone()});
        }
        let open=self.db.query("SELECT a.id,a.at FROM item a WHERE a.room=? AND a.kind='request' AND a.at>=?
            AND NOT EXISTS(SELECT 1 FROM item b WHERE b.room=a.room AND b.episode=a.episode AND b.kind IN ('resolved','passed','against','pause','solo'))
            AND NOT EXISTS(SELECT 1 FROM item b WHERE b.room=a.room AND b.kind='alone' AND NOT EXISTS(SELECT 1 FROM closed_policy cp WHERE cp.id=b.id))
            ORDER BY a.at DESC,a.rid DESC LIMIT 1",&[&room,&(now-7*DAY)])?;
        if let Some(row) = open.first() {
            let age = now - number(&row[1])?;
            out.push(Goal {
                kind: GoalKind::Investigation,
                label: "調査中のログを確認する",
                priority: goal_priority(0., 0.5, 0.5, 1. - age as f64 / (7. * DAY as f64), 0.),
                evidence: row[0].clone(),
            });
        }
        if s.room == Room::Nemu {
            if let Some(priority) = self.person(Room::World)?.resume_priority(now) {
                let id=self.db.one("SELECT id FROM item WHERE room='world' AND kind='dev_pause' ORDER BY at DESC,rid DESC LIMIT 1",&[])?;
                out.push(Goal {
                    kind: GoalKind::Resume,
                    label: "箱庭で中断した開発を再開する",
                    priority,
                    evidence: id,
                });
            }
        }
        out.sort_by(|a, b| b.priority.total_cmp(&a.priority));
        out.truncate(3);
        Ok(out)
    }
}
