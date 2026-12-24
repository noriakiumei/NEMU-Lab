pub fn sample(i: usize) -> String {
    let choices = [
        "ネムと一緒にテストを直した",
        "ネムの好きな開発",
        "プリンが好き",
        "ログを確認した",
        "ネムは朝まで作業した",
        "発表の練習をした",
        "ネムの好きなゲーム",
        "静かな夜の箱庭",
    ];
    let j = (i * 7919 + 17) % choices.len();
    format!("{} 作業記録 {:04}", choices[j], i % 1000)
}
pub const QUERIES: [&str; 5] = ["プリン", "好き", "ネム", "ログ", "発表"];
use crate::{Result, Store, DAY};
impl Store {
    /// 開発用の決定的な日記。重複入力で増えないようにデータ範囲をチェックする。
    pub fn seed(&mut self, start: usize, until: usize) -> Result<()> {
        if until > 1_000_000 || until < start {
            return Err("seed range".into());
        }
        for offset in (start..until).step_by(1000) {
            self.db.tx(|| {
                for i in offset..(offset + 1000).min(until) {
                    let id = format!("fixture-{i}");
                    self.add(
                        "nemu",
                        &id,
                        &id,
                        "note",
                        "USER",
                        &sample(i),
                        (i / 100) as i64 * DAY,
                    )?;
                }
                self.set(
                    "clock",
                    (((offset + 1000).min(until) - 1) / 100) as i64 * DAY,
                )
            })?;
        }
        self.db.exec("PRAGMA wal_checkpoint(TRUNCATE)", &[])
    }
}
impl Store {
    /// 品質試験だけが所有するデータセット。中断時はコミット済みの末尾から継続する。
    pub fn quality_base(&mut self, total: usize) -> Result<()> {
        let n: usize = self
            .db
            .one(
                "SELECT count(*) FROM item WHERE source GLOB 'fixture-[0-9]*'",
                &[],
            )?
            .parse()
            .map_err(|_| "count")?;
        if n>total || self.db.one(
            "SELECT EXISTS(SELECT 1 FROM item WHERE room!='nemu' OR kind!='note' OR origin!='USER'
             OR (source NOT GLOB 'fixture-[0-9]*' AND source NOT GLOB 'qa-[0-9]*'))",&[])?!="0" {
            return Err("not a synthetic quality profile".into());
        }
        if n < total {
            self.seed(n, total)?;
        }
        Ok(())
    }

    pub fn quality_day(&mut self, day: i64, lines: &[&str]) -> Result<Vec<String>> {
        let at = day * DAY;
        self.db.tx(|| {
            let mut ids = vec![];
            for (j, text) in lines.iter().enumerate() {
                let token = format!("qa-{day}-{j}");
                let id = if let Some(id) = self.in_case("nemu", &token, "note")? {
                    id
                } else {
                    self.add("nemu", &token, &token, "note", "USER", text, at)?
                };
                ids.push(id);
            }
            self.set("clock", at.max(self.time()?))?;
            Ok(ids)
        })
    }
}
