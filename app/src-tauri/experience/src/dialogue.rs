//! 同一プロファイルの会話を表示するための投影。学習源にはしない。
use crate::{number, Result, SessionKey, Store};
use serde::Serialize;

#[derive(Serialize)]
pub struct Exchange {
    pub at: i64,
    pub input: String,
    pub answer: String,
}

impl Store {
    pub(super) fn remember_exchange(
        &self,
        room: &str,
        token: &str,
        at: i64,
        input: &str,
        answer: &str,
    ) -> Result<()> {
        // 撤回に結び付く発生源がない返答や、本人の訂正文を再保存しない。
        let allowed = self.db.one(
            "SELECT EXISTS(SELECT 1 FROM item WHERE room=? AND source=? AND kind!='correction')",
            &[&room, &token],
        )?;
        if allowed != "1" || answer.starts_with("発表、今日") {
            return Ok(());
        }
        let payload = serde_json::to_string(&(input, answer)).map_err(|_| "chat encode")?;
        let sealed = self
            .keys
            .seal(&format!("chat/{room}/{token}/{at}"), &payload)?;
        self.db.exec(
            "INSERT INTO dialogue(room,token,at,body) VALUES(?,?,?,?)",
            &[&room, &token, &at, &sealed],
        )?;
        // 既存のチャット同様に、直近100発言（50往復）まで。
        self.db.exec(
            "DELETE FROM dialogue WHERE room=? AND seq <=
             (SELECT seq FROM dialogue WHERE room=? ORDER BY seq DESC LIMIT 1 OFFSET 50)",
            &[&room, &room],
        )
    }
    pub(super) fn reword(&self, room: &str, token: &str, answer: &str) -> Result<()> {
        let rows = self.db.query(
            "SELECT at,body FROM dialogue WHERE room=? AND token=?",
            &[&room, &token],
        )?;
        if let Some(row) = rows.first() {
            let aad = format!("chat/{room}/{token}/{}", row[0]);
            let payload = self.keys.open(&aad, &row[1])?;
            let (input, _): (String, String) =
                serde_json::from_str(&payload).map_err(|_| "chat decode")?;
            let next = serde_json::to_string(&(input, answer)).map_err(|_| "chat encode")?;
            let sealed = self.keys.seal(&aad, &next)?;
            self.db.exec(
                "UPDATE dialogue SET body=? WHERE room=? AND token=?",
                &[&sealed, &room, &token],
            )?;
        }
        Ok(())
    }
    pub fn conversation(&self, key: &SessionKey) -> Result<Vec<Exchange>> {
        self.authorize(key, key.room, "memory_get")?;
        let room = key.room.name();
        let rows = self.db.query(
            "SELECT token,at,body FROM dialogue WHERE room=? ORDER BY seq DESC LIMIT 50",
            &[&room],
        )?;
        rows.into_iter()
            .rev()
            .map(|row| {
                let at = number(&row[1])?;
                let payload = self
                    .keys
                    .open(&format!("chat/{room}/{}/{at}", row[0]), &row[2])?;
                let (input, answer) = serde_json::from_str(&payload).map_err(|_| "chat decode")?;
                Ok(Exchange { at, input, answer })
            })
            .collect()
    }
}
