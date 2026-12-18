//! 開発版で明示的に開いている間だけ採取。本文・質問・秘密・端末パスは含めない。
use crate::{number, Act, Goal, Note, Result, Room, SessionKey, Store, View};
use serde::Serialize;

#[derive(Serialize)]
pub struct SearchDecision {
    id: String,
    origin: String,
    kind: String,
    reason: &'static str,
    score: Option<f64>,
    selected: bool,
}
#[derive(Serialize)]
pub struct Fact {
    id: String,
    kind: String,
    origin: String,
    at: i64,
    expired: bool,
    parents: Vec<String>,
}
#[derive(Serialize)]
pub struct StateValues {
    emotions: [f64; 8],
    relationship: [f64; 8],
    pleasure: f64,
    activation: f64,
    skill: f64,
    value: f64,
    interest: f64,
    habit: &'static str,
    successes: u32,
    failures: u32,
}
#[derive(Serialize)]
pub struct Inspection {
    previous: StateValues,
    current: StateValues,
    rows: i64,
    db: u64,
    wal: u64,
    backup: u64,
    goals: Vec<Goal>,
    rule: &'static str,
    adopted: Vec<String>,
    changes: Vec<Fact>,
    decisions: Vec<SearchDecision>,
    causes: Vec<Fact>,
    corrections: Vec<i64>,
    pub(crate) version: i64,
}
impl Store {
    pub fn start_inspection(&self, room: Room) -> Result<(StateValues, i64, Room)> {
        if room == Room::World {
            return Err("private".into());
        }
        let values = self.state_values(room)?;
        let cursor = number(&self.db.one(
            "SELECT coalesce(max(rid),0) FROM item WHERE room=?",
            &[&room.name()],
        )?)?;
        *self.trace.borrow_mut() = Some((room, Vec::new()));
        Ok((values, cursor, room))
    }
    pub fn cancel_inspection(&self) {
        self.trace.borrow_mut().take();
    }
    fn state_values(&self, room: Room) -> Result<StateValues> {
        let p = self.person(room)?;
        let now = self.time()?;
        let interest = if room == Room::Nemu {
            self.person(Room::World)?.interest(now)
        } else {
            p.interest(now)
        };
        Ok(StateValues {
            emotions: p.mood.emotions,
            relationship: p.relationship,
            pleasure: p.mood.pleasure,
            activation: p.mood.activation,
            skill: p.skill(),
            value: p.value,
            interest,
            habit: p.habit(now),
            successes: p.successes,
            failures: p.failures,
        })
    }
    pub(super) fn score_trace(
        &self,
        room: &str,
        n: &Note,
        reason: &'static str,
        score: Option<f64>,
    ) {
        if let Some((scope, buf)) = self.trace.borrow_mut().as_mut() {
            if scope.name() != room {
                return;
            }
            if buf.len() < 96 {
                buf.push(SearchDecision {
                    id: n.id.clone(),
                    origin: n.origin.clone(),
                    kind: n.kind.clone(),
                    reason,
                    score,
                    selected: false,
                })
            }
        }
    }
    pub(super) fn selected_trace(&self, room: &str, notes: &[Note]) {
        if let Some((scope, buf)) = self.trace.borrow_mut().as_mut() {
            if scope.name() != room {
                return;
            }
            for x in buf {
                x.selected = x.score.is_some() && notes.iter().any(|n| n.id == x.id)
            }
        }
    }
    pub fn inspect(
        &self,
        s: &SessionKey,
        v: &View,
        before: (StateValues, i64, Room),
        action: &str,
    ) -> Result<Inspection> {
        let (scope, decisions) = self
            .trace
            .borrow_mut()
            .take()
            .ok_or("inspection disabled")?;
        if scope != s.room || before.2 != scope {
            return Err("denied".into());
        }
        self.authorize(s, v.room, "memory_get")?;
        if v.epoch != self.epoch()? {
            return Err("stale".into());
        }
        let r = v.room.name();
        let storage = self.storage(v.room)?;
        let facts = |sql: &str, parameters: &[&dyn ToString]| -> Result<Vec<Fact>> {
            self.db
                .query(sql, parameters)?
                .into_iter()
                .map(|row| {
                    Ok(Fact {
                        id: row[0].clone(),
                        kind: row[1].clone(),
                        origin: row[2].clone(),
                        at: number(&row[3])?,
                        expired: row[4] == "1",
                        parents: self.evidence(s, &row[0])?,
                    })
                })
                .collect()
        };
        let changes = facts(
            "SELECT id,kind,origin,at,EXISTS(SELECT 1 FROM closed_preference c WHERE c.id=i.id)
         FROM item i WHERE room=? AND rid>? ORDER BY rid DESC LIMIT 16",
            &[&r, &before.1],
        )?;
        let causes=facts("SELECT id,kind,origin,at,0 FROM item WHERE room=? AND kind IN
         ('pair','against','success','failure','promise','broken_promise','repro_ok','repro_fail','log_ok','log_fail','praise','upset','boundary','repair','threat','bored','surprise','violation','respect','humor','contest','distance','no_contest','no_humor','reason','woke')
         ORDER BY rid DESC LIMIT 12",&[&r])?;
        let corrections = self
            .db
            .query(
                "SELECT at FROM item WHERE room=? AND kind='correction' ORDER BY rid DESC LIMIT 12",
                &[&r],
            )?
            .iter()
            .map(|row| number(&row[0]))
            .collect::<Result<Vec<_>>>()?;
        let rule = match v.act {
            Act::Recorded => "この案件で初めて模擬テスト通過を確認。共同参加の根拠とは別に記録",
            Act::Unchanged => "同じ案件の通過は記録済み。経験も技能も加算しない",
            Act::OfferPair => "別日の共同経験・支持度0.75以上・直近90日・抑制なし",
            Act::AskForLog => "共同提案の条件が不足。根拠のない共同作業を前提にしない",
            Act::RecallPast => "過去の本人申告。現在の根拠に転用しない",
            Act::Recall => "同じ部屋の本人の記録。採用IDは表示済みの回数と別",
            Act::FollowUp => "期限内の予定を確保。画面表示後に一度だけ確定",
            _ if action == "search" => "閲覧用の候補。表示順位だけでは人物の事実として採用しない",
            _ if matches!(action, "correct" | "forget" | "correct_pref")
                || changes.iter().any(|x| x.kind == "correction") =>
            {
                "対象と依存先を撤回し、残った根から再計算"
            }
            _ if changes.iter().any(|x| x.kind.starts_with("pref_")) => {
                "本人の明示申告を対象ごとに記録"
            }
            Act::Wait => "希望や行動制約を優先して提案を保留",
            _ if !changes.is_empty() => "確定した出来事を記録。該当する規則だけを更新",
            Act::Converse => "雑談。入力や生成文を新たな事実として保存しない",
            Act::Clarify => "対象や根拠が不足。新たな事実として断定しない",
            _ => "状態の表示・時刻更新",
        };
        Ok(Inspection {
            previous: before.0,
            current: self.state_values(v.room)?,
            rows: number(
                &self
                    .db
                    .one("SELECT count(*) FROM item WHERE room=?", &[&r])?,
            )?,
            db: storage.db,
            wal: storage.wal,
            backup: storage.backup,
            goals: self.goals(s)?,
            rule,
            adopted: v.evidence.clone(),
            changes,
            decisions,
            causes,
            corrections,
            version: self.meta("revision")?,
        })
    }
}
