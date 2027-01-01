use crate::{importance, number, Act, Filter, Result, Store, DAY};
const MONTH: i64 = 30 * DAY;
const REVIEW_BATCH: usize = 32;
pub const MINUTE: i64 = 60_000;
impl Store {
    /// 壁時計から整数分だけ進める。時計が戻った場合は既に経過した区間を数えない。
    pub fn tick(&mut self, wall: i64, local_minute: i64) -> Result<i64> {
        if wall < 0 || !(0..1440).contains(&local_minute) {
            return Err("invalid clock".into());
        }
        self.db.tx(|| {
            self.check_guard()?;
            let last = self.meta("wall")?;
            let time = self.time()?;
            if last < 0 {
                self.set("wall", wall)?;
                if time == 0 && self.world()?.is_none() {
                    self.set("clock", local_minute * MINUTE)?;
                }
            } else if wall > last {
                let delta = (wall - last) / MINUTE * MINUTE;
                if delta > 0 {
                    let next = time.checked_add(delta).ok_or("clock overflow")?;
                    if next > 36525 * DAY {
                        return Err("clock out of range".into());
                    }
                    self.set("clock", next)?;
                    self.set("wall", last + delta)?;
                }
            }
            self.time()
        })
    }
    pub(super) fn pin(&self, r: &str, id: &str, pin: bool, now: i64) -> Result<()> {
        self.db.exec("UPDATE item SET pinned=?,quiet=0,review=?,weight=max(0,min(1000,weight+150*(?-pinned))) WHERE room=? AND id=? AND kind='note'",
            &[&(pin as i32),&(now+MONTH),&(pin as i32),&r,&id])?;
        if self.db.one("SELECT changes()", &[])? != "1" {
            return Err("not a note in this room".into());
        }
        Ok(())
    }
    /// 利用した日数と鮮度で再評価。2回連続で低いメモだけを休眠させる。
    /// 使った日が 0〜1 日なら約 2 か月、2 日なら最後に使ってから約 3 か月、3 日以上なら休眠しない。
    pub(super) fn review(&self, r: &str, now: i64) -> Result<()> {
        let rows = self.db.query(
            "SELECT i.rid, i.at, coalesce(u.days,0),coalesce(u.last_day,-1),i.quiet
         FROM item i LEFT JOIN usage u USING(id)
         WHERE i.room=? AND i.kind='note' AND i.pinned=0 AND i.quiet<2 AND i.review<=?
         ORDER BY i.review,i.rid LIMIT ?",
            &[&r, &now, &REVIEW_BATCH],
        )?;
        for row in rows {
            let at = number(&row[1])?;
            let last = number(&row[3])?;
            let next = (at + MONTH).max(now + MONTH);
            // 使った日数を回数にも数える。3 日以上使ったメモは 0.45 を超えて、休眠しない。
            let days = number(&row[2])? as u32;
            let m = importance(
                1 + days,
                days,
                (last >= 0).then_some(now / DAY - last),
                0.,
                0.2,
                1.,
                false,
            );
            let quiet = if m < 0.45 && now >= at + MONTH {
                number(&row[4])? + 1
            } else {
                0
            };
            self.db.exec(
                "UPDATE item SET quiet=?,review=?,weight=? WHERE rid=?",
                &[&quiet, &next, &((m * 1000.).round() as i64), &row[0]],
            )?;
        }
        Ok(())
    }
    /// 本人が明示的に尋ねた場合のみ、同じ部屋にある本人の言葉を引用する。
    pub(super) fn recall(
        &self,
        r: &str,
        token: &str,
        q: &str,
        _now: i64,
    ) -> Result<(Act, String, Vec<String>)> {
        let clarify = || {
            (
                Act::Clarify,
                "どの話か、もう少し手がかりをくれる？".into(),
                vec![],
            )
        };
        if q.chars().count() < 2 || q.len() > 256 {
            return Ok(clarify());
        }
        let hits = match self.ranked(
            r,
            q,
            Filter {
                origin: Some("USER"),
                ..Default::default()
            },
            true,
        ) {
            Err(e) if e == "timeout" => return Ok(clarify()),
            other => other?,
        };
        for n in &hits {
            self.db.exec(
                "INSERT INTO usage(id,hit) VALUES(?,1) ON CONFLICT(id) DO UPDATE SET hit=hit+1",
                &[&n.id],
            )?;
        }
        let Some(n) = hits.first() else {
            return Ok(clarify());
        };
        self.db.exec(
            "INSERT INTO citation(token,id) VALUES(?,?)",
            &[&token, &n.id],
        )?;
        let mut excerpt: String = n.text.chars().take(120).collect();
        if excerpt.len() < n.text.len() {
            excerpt.push('…')
        }
        Ok((
            Act::Recall,
            format!("この部屋で「{excerpt}」って言ってたよ。これのこと？"),
            vec![n.id.clone()],
        ))
    }
}
