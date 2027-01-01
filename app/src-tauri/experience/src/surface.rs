//! アプリ本体（チャットと設定画面）に見せる読み出し口。権限と部屋の境界は session / search と同じものを使う。
use crate::{Filter, Note, Result, Room, SessionKey, Store};
use serde::Serialize;

/// 一覧の 1 件。`past` は、新しい発言で置き換わった（いまは使わない）好み
#[derive(Debug, Clone, Serialize)]
pub struct Listed {
    #[serde(flatten)]
    pub note: Note,
    pub past: bool,
}

const COLUMNS: &str = "item.id,episode,kind,origin,at,body,pinned,quiet";

impl Store {
    /// `terms` のどれかに合う、本人の発言のうちいま有効なもの（覚えてと言われたこと・好み）。点数の順
    pub fn relevant(&self, key: &SessionKey, terms: &[String], limit: usize) -> Result<Vec<Note>> {
        self.authorize(key, key.room, "memory_search")?;
        let mut out: Vec<Note> = Vec::new();
        for term in terms {
            let hits = match self.ranked(key.room.name(), term, Filter::default(), true) {
                // 探すのに時間がかかりすぎたら、その言葉はあきらめる（返事を待たせない）
                Err(e) if e == "timeout" => break,
                other => other?,
            };
            for n in hits {
                if out.len() < limit && out.iter().all(|x| x.id != n.id) {
                    out.push(n);
                }
            }
        }
        Ok(out)
    }

    /// 会話のはじめに渡す、固定した記憶といまの好み（新しい順）
    pub fn standing(&self, key: &SessionKey, limit: usize) -> Result<Vec<Note>> {
        self.authorize(key, key.room, "memory_get")?;
        let room = key.room.name();
        self.db
            .query(
                &format!(
                    "SELECT {COLUMNS} FROM item WHERE room=? AND origin='USER'
                     AND ((kind='note' AND pinned=1) OR kind IN ('pref_like','pref_dislike'))
                     AND NOT EXISTS(SELECT 1 FROM closed_preference c WHERE c.id=item.id)
                     ORDER BY at DESC,rid DESC LIMIT ?"
                ),
                &[&room, &limit],
            )?
            .iter()
            .map(|row| self.decode(room, row))
            .collect()
    }

    /// 設定画面の一覧（新しい順）。箱庭の観測は、日記と箱庭の画面にあるので出さない
    pub fn listing(&self, room: Room, limit: usize) -> Result<Vec<Listed>> {
        self.check_guard()?;
        if room == Room::World {
            return Err("private state".into());
        }
        let room = room.name();
        self.db
            .query(
                &format!(
                    "SELECT {COLUMNS},EXISTS(SELECT 1 FROM closed_preference c WHERE c.id=item.id)
                     FROM item WHERE room=? AND origin<>'SIM' ORDER BY at DESC,rid DESC LIMIT ?"
                ),
                &[&room, &limit],
            )?
            .iter()
            .map(|row| {
                Ok(Listed {
                    note: self.decode(room, row)?,
                    past: row[8] == "1",
                })
            })
            .collect()
    }
}
