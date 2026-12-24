//! Windows の隔離された開発プロファイル用。外部通信と PC 操作を持たない。
mod behavior;
pub use behavior::*;
#[cfg(feature = "codex-mock")]
mod codex_protocol;
#[cfg(feature = "codex-mock")]
pub use codex_protocol::*;
mod db;
mod diagnostics;
mod dialogue;
mod preference;
pub use diagnostics::{Inspection, SearchDecision, StateValues};
mod dream;
mod goals;
mod intent;
pub use goals::{goal_priority, Goal};
mod japanese;
mod lifecycle;
pub use dialogue::Exchange;
pub use dream::importance;
mod durable;
pub use durable::{BackupJob, CheckedBackup, SUPERSEDED};
mod keys;
pub use keys::{seal_local, unseal_local};
mod maintenance;
mod metrics;
pub use metrics::{process_sample, ProcessSample};
mod upkeep;
pub use upkeep::Storage;
mod model;
mod personality;
mod provider;
pub use personality::*;
pub use provider::*;
mod search;
mod session;
mod surface;
pub use search::Filter;
pub use surface::Listed;
#[rustfmt::skip]
#[path="line.rs"]
mod files;
#[rustfmt::skip]
#[path="../../src/memory/search.rs"]
pub mod legacy;
pub use session::*;
pub mod fixture;
#[cfg(feature = "mock-sync")]
pub mod mock_sync;
use db::Db;
use keys::Keys;
pub use model::*;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub type Result<T> = std::result::Result<T, String>;
fn number(s: &str) -> Result<i64> {
    s.parse().map_err(|_| "invalid integer".into())
}
pub struct Store {
    db: Db,
    keys: Keys,
    root: PathBuf,
    db_name: String,
    managed: Option<durable::Lease>,
    session: String,
    selective: bool,
    trace: std::cell::RefCell<Option<(Room, Vec<SearchDecision>)>>,
}
pub fn new_id() -> Result<String> {
    keys::id()
}
impl Store {
    pub fn open(root: &Path) -> Result<Self> {
        Self::open_mode(root, false, None)
    }
    /// V2 は新規の開発プロファイルだけで開始する。旧DBの自動取込を禁止。
    pub fn open_v2(root: &Path) -> Result<Self> {
        Self::open_mode(root, true, None)
    }
    fn open_mode(root: &Path, selective: bool, managed: Option<durable::Lease>) -> Result<Self> {
        fs::create_dir_all(root).map_err(|_| "profile directory")?;
        if managed.is_none() && root.join("owner.lock").exists() {
            return Err("managed profile".into());
        }
        let db_name = managed
            .as_ref()
            .map_or_else(|| "memory.db".to_owned(), |m| m.name.clone());
        let fresh = !root
            .join(&db_name)
            .try_exists()
            .map_err(|_| "profile access")?;
        if !fresh && selective != root.join("v2.profile").is_file() {
            return Err("wrong profile mode".into());
        }
        if fresh && root.join("restore.guard").exists() {
            return Err("restore required".into());
        }
        let keys = Keys::load(root)?;
        if selective
            && !fresh
            && fs::read_to_string(root.join("v2.profile")).map_err(|_| "profile marker")?
                != keys.mac("selective-profile-v2")
        {
            return Err("different profile".into());
        }
        let db = Db::open(&root.join(&db_name))?;
        db.exec("PRAGMA journal_mode=WAL", &[])?;
        match db.one("PRAGMA user_version", &[])?.as_str() {
            "0" if fresh => db.tx(|| {
                for sql in include_str!("schema.sql")
                    .split(';')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    db.exec(sql, &[])?;
                }
                Ok(())
            })?,
            "1" | "2" | "3" | "4" | "5" | "6" => (),
            _ => return Err("unknown schema".into()),
        }
        let store = Self {
            db,
            db_name,
            managed,
            keys,
            root: root.to_path_buf(),
            session: String::new(),
            selective,
            trace: std::cell::RefCell::new(None),
        };
        let mac = store.keys.mac("nemu-memory-profile-v1");
        if fresh || store.managed.is_none() {
            store
                .db
                .exec("INSERT OR IGNORE INTO meta VALUES('profile',?)", &[&mac])?;
        }
        if mac
            != store
                .db
                .one("SELECT value FROM meta WHERE key='profile'", &[])?
        {
            return Err("profile mismatch".into());
        }
        if fresh {
            store.invalidate_backup(1)?;
        }
        store.finish_erase()?;
        store.check_guard()?;
        let old = store.db.one("PRAGMA user_version", &[])? != "6";
        if old && !fresh && store.managed.as_ref().is_some_and(|m| !m.restoring) {
            store.write_snapshot()?;
        }
        if old {
            store.db.tx(|| {
                for (version, script) in [
                    ("1", include_str!("schema-v2.sql")),
                    ("2", include_str!("schema-v3.sql")),
                    ("3", include_str!("schema-v4.sql")),
                    ("4", include_str!("schema-v5.sql")),
                    ("5", include_str!("schema-v6.sql")),
                ] {
                    if store.db.one("PRAGMA user_version", &[])? != version {
                        continue;
                    }
                    for sql in script.split(';').map(str::trim).filter(|s| !s.is_empty()) {
                        store.db.exec(sql, &[])?;
                    }
                }
                if store.db.one("PRAGMA user_version", &[])? != "6"
                    || !store.db.query("PRAGMA foreign_key_check", &[])?.is_empty()
                {
                    return Err("migration check".into());
                }
                Ok(())
            })?;
        }
        if selective && fresh {
            fs::write(
                root.join("v2.profile"),
                store.keys.mac("selective-profile-v2"),
            )
            .map_err(|_| "profile marker")?;
        }
        Ok(store)
    }
    // 書込み失敗後も、古い世代の読み出しや再利用を禁止する。
    fn check_guard(&self) -> Result<()> {
        let guard =
            fs::read_to_string(self.root.join("restore.guard")).map_err(|_| "missing guard")?;
        if guard != self.keys.mac(&format!("restore/{}", self.epoch()?)) {
            return Err("guard mismatch".into());
        }
        Ok(())
    }
    pub fn check(&self) -> Result<()> {
        if self.db.one("PRAGMA integrity_check", &[])? != "ok"
            || !self.db.query("PRAGMA foreign_key_check", &[])?.is_empty()
        {
            return Err("corrupt".into());
        }
        self.check_preference_heads()?;
        self.check_index_rows()?;
        self.db
            .exec("INSERT INTO terms(terms) VALUES('integrity-check')", &[])
    }
    fn meta(&self, key: &str) -> Result<i64> {
        number(&self.db.one("SELECT value FROM meta WHERE key=?", &[&key])?)
    }
    fn set(&self, key: &str, value: i64) -> Result<()> {
        self.db
            .exec("UPDATE meta SET value=? WHERE key=?", &[&value, &key])
    }
    pub fn epoch(&self) -> Result<i64> {
        self.meta("epoch")
    }
    pub fn time(&self) -> Result<i64> {
        self.meta("clock")
    }
    #[allow(clippy::too_many_arguments)]
    fn add(
        &self,
        room: &str,
        ep: &str,
        source: &str,
        kind: &str,
        origin: &str,
        text: &str,
        at: i64,
    ) -> Result<String> {
        let id = self.keys.mac(&format!("item/{room}/{source}/{kind}"));
        if self
            .db
            .one("SELECT EXISTS(SELECT 1 FROM tombstone WHERE id=?)", &[&id])?
            == "1"
        {
            return Err("revoked".into());
        }
        if matches!(kind, "alone" | "allow") {
            self.db.exec("INSERT OR IGNORE INTO closed_policy SELECT id,? FROM item WHERE room=? AND kind IN ('alone','allow')",&[&at,&room])?;
            self.fence_replacement()?;
        }
        let body = self
            .keys
            .seal(&format!("{room}/{id}/{kind}/{ep}/{origin}/{at}"), text)?;
        self.db.exec(
            "INSERT INTO item(id,room,episode,source,kind,origin,body,at) VALUES(?,?,?,?,?,?,?,?)",
            &[&id, &room, &ep, &source, &kind, &origin, &body, &at],
        )?;
        self.index(room, &id, text)?;
        Ok(id)
    }
    fn edge(&self, src: &str, dst: &str) -> Result<()> {
        self.db
            .exec("INSERT OR IGNORE INTO edge VALUES(?,?)", &[&src, &dst])
    }
    fn decode(&self, room: &str, r: &[String]) -> Result<Note> {
        let (id, ep, kind, origin, at) = (&r[0], &r[1], &r[2], &r[3], &r[4]);
        let text = self
            .keys
            .open(&format!("{room}/{id}/{kind}/{ep}/{origin}/{at}"), &r[5])?;
        Ok(Note {
            id: id.clone(),
            episode: ep.clone(),
            kind: kind.clone(),
            origin: origin.clone(),
            at: number(at)?,
            text,
            pinned: r[6] == "1",
            archived: r[7] == "2",
        })
    }
    fn facts(&self, room: &str) -> Result<Belief> {
        Belief::from_evidence(self.db.query("SELECT id,at,kind FROM item WHERE room=? AND kind IN ('pair','against') ORDER BY at,rid",&[&room])?)
    }
    pub fn snapshot(&self, r: Room) -> Result<View> {
        self.check_guard()?;
        let room = r.name();
        let b = self.facts(room)?;
        let history=self.db.query("SELECT id,episode,kind,origin,at,body,pinned,quiet FROM item WHERE room=? ORDER BY at DESC,rid DESC LIMIT 60",&[&room])?.iter().map(|row|self.decode(room,row)).collect::<Result<Vec<_>>>()?;
        Ok(View {
            epoch: self.epoch()?,
            now: self.time()?,
            room: r,
            a: b.positive.len(),
            b: b.negative,
            support: b.support(),
            closeness: b.closeness,
            verified: number(&self.db.one(
                "SELECT count(*) FROM item WHERE room=? AND kind='passed'",
                &[&room],
            )?)? as usize,
            act: Act::Silent,
            reply: String::new(),
            evidence: vec![],
            history,
            duplicate: false,
        })
    }
    fn erase(&self, room: &str, id: &str) -> Result<()> {
        self.erase_inner(room, id, true)
    }
    fn erase_inner(&self, room: &str, id: &str, prepare: bool) -> Result<()> {
        let rows=self.db.query("WITH RECURSIVE affected(id) AS (SELECT id FROM item WHERE room=? AND id=? UNION SELECT e.dst FROM edge e JOIN affected ON e.src=affected.id JOIN item i ON i.id=e.dst WHERE i.room=?) SELECT rid,item.id FROM item JOIN affected ON affected.id=item.id",&[&room,&id,&room])?;
        if rows.is_empty() {
            return Err("missing or denied".into());
        }
        let epoch = self.epoch()? + 1;
        if self.managed.is_none() {
            self.invalidate_backup(epoch)?;
        } else if prepare {
            self.prepare_erase(room, id, epoch - 1)?;
        }
        self.set("epoch", epoch)?;
        self.db.exec("DELETE FROM state WHERE room=?", &[&room])?;
        let rebuilding = self.repairing()?;
        for row in rows {
            if rebuilding {
                self.db
                    .exec("DELETE FROM terms_next WHERE rowid=?", &[&row[0]])?;
            }
            self.db.exec(
                "INSERT OR IGNORE INTO tombstone VALUES(?,?)",
                &[&row[1], &epoch],
            )?;
            self.db
                .exec("DELETE FROM terms WHERE rowid=?", &[&row[0]])?;
            self.db.exec("DELETE FROM op_digest WHERE token IN (SELECT source FROM item WHERE id=? UNION SELECT op FROM preference WHERE id=?)",&[&row[1],&row[1]])?;
            self.db.exec(
                "DELETE FROM dialogue WHERE room=? AND token=(SELECT source FROM item WHERE id=?)",
                &[&room, &row[1]],
            )?;
            self.db.exec("DELETE FROM item WHERE id=?", &[&row[1]])?;
        }
        Ok(())
    }
    fn episode(&self, r: &str) -> Result<Option<String>> {
        Ok(self.db.query("SELECT episode FROM item WHERE room=? AND kind='case' AND at>=? ORDER BY rid DESC LIMIT 1",&[&r,&(self.time()?-30*DAY)])?.first().map(|a|a[0].clone()))
    }
    fn in_case(&self, r: &str, ep: &str, kind: &str) -> Result<Option<String>> {
        Ok(self
            .db
            .query(
                "SELECT id FROM item WHERE room=? AND episode=? AND kind=? LIMIT 1",
                &[&r, &ep, &kind],
            )?
            .first()
            .map(|a| a[0].clone()))
    }
    pub fn apply(&mut self, c: &Command) -> Result<View> {
        if c.request.is_empty()
            || c.request.len() > 128
            || c.text.len() > 2048
            || c.text.contains('\0')
            || c.room == Room::World
        {
            return Err("invalid command".into());
        }
        let room = c.room.name();
        let token = self.keys.mac(&format!("request/{room}/{}", c.request));
        let (act, reply, evidence, dup) = self.db.tx(|| {
            self.check_guard()?;
            if c.epoch != self.epoch()? {
                return Err("stale".into());
            }
            let now = self.time()?;
            if c.is_private() {
                return Ok((
                    Act::Wait,
                    if c.room == Room::Group {
                        "ここには残さないよ。個室で話そう"
                    } else {
                        "ここだけ。保存しないよ"
                    }
                    .into(),
                    vec![],
                    false,
                ));
            }
            let digest = self.keys.mac(&format!(
                "op/{room}/{}/{}/{}:{}:{}",
                c.action.len(),
                c.action,
                c.target.len(),
                c.target,
                c.text
            ));
            if self.db.one(
                "SELECT EXISTS(SELECT 1 FROM receipt WHERE token=?)",
                &[&token],
            )? == "1"
            {
                if self.db.one(
                    "SELECT EXISTS(SELECT 1 FROM op_digest WHERE token=? AND digest=?)",
                    &[&token, &digest],
                )? != "1"
                {
                    return Err("operation conflict".into());
                }
                return Ok((Act::Silent, String::new(), vec![], true));
            }
            self.db
                .exec("INSERT INTO receipt VALUES(?,?)", &[&token, &now])?;
            self.db
                .exec("INSERT INTO op_digest VALUES(?,?)", &[&token, &digest])?;
            self.set("revision", self.meta("revision")? + 1)?;
            if c.action == "say"
                && matches!(
                    c.text.trim(),
                    "おはよう" | "こんにちは" | "ただいま" | "今日の予定は？"
                )
            {
                if let Some(id) = self.claim_plan(room, &token, now)? {
                    return Ok((
                        Act::FollowUp,
                        "発表、今日だよね。最初の一文だけ合わせる？".into(),
                        vec![id],
                        false,
                    ));
                }
            }
            let (a, s, ids) = self.handle(c, room, now, &token)?;
            self.project(room)?;
            if c.action == "say" {
                self.remember_exchange(room, &token, now, &c.text, &s)?;
            }
            Ok((a, s, ids, false))
        })?;
        self.finish_erase()?;
        let mut view = self.snapshot(c.room)?;
        view.act = act;
        view.reply = reply;
        view.evidence = evidence;
        view.duplicate = dup;
        Ok(view)
    }
    fn handle(
        &self,
        c: &Command,
        r: &str,
        now: i64,
        token: &str,
    ) -> Result<(Act, String, Vec<String>)> {
        let t = c.text.trim();
        let mut ids = vec![];
        let mut act = Act::Clarify;
        let episode = self.episode(r)?;
        let ep = episode.as_deref().unwrap_or(token);
        let user = |kind: &str, s: &str| self.add(r, ep, token, kind, "USER", s, now);
        let reply = match (c.action.as_str(), t) {
            ("pin" | "unpin", _) => {
                self.pin(r, &c.target, c.action == "pin", now)?;
                act = Act::Silent;
                if c.action == "pin" {
                    "この記憶は残しておくね"
                } else {
                    "固定を外したよ"
                }
            }
            ("say", "はじめまして") => "ネム。よろしく。なんて呼べばいい？",
            ("say", "やるね" | "すごい" | "ありがとう") => {
                user("praise", t)?;
                "……まあね"
            }
            ("say", "大きな失敗だった") => {
                user("failure", t)?;
                "ごめん。まず影響を確かめたい"
            }
            ("say", "勝手に進めないで") => {
                user("upset", t)?;
                user("pause", "今回は提案しない")?;
                act = Act::Wait;
                "ごめん。ここで止める"
            }
            (
                "say",
                "約束を破った"
                | "威圧された"
                | "境界を守り直した"
                | "対戦はしない"
                | "少し距離を置きたい"
                | "冗談はやめて",
            ) => {
                let kind = match t {
                    "約束を破った" => "broken_promise",
                    "威圧された" => "threat",
                    "境界を守り直した" => "repair",
                    "対戦はしない" => "no_contest",
                    "少し距離を置きたい" => "distance",
                    _ => "no_humor",
                };
                if episode.is_none() || self.in_case(r, ep, kind)?.is_none() {
                    user(kind, t)?;
                }
                act = Act::Wait;
                "わかった。ここで止めておくね"
            }
            ("say", "テスト省こう") => "そこは反対。落ちたとこだけでも、もう一回見よ",
            ("say", "明日発表" | "明日は発表") => {
                let start = (now / DAY + 1) * DAY;
                self.cancel_plans(r)?;
                let id = user("plan", t)?;
                self.db.exec(
                    "INSERT INTO intent VALUES(?,?,?,'pending')",
                    &[&id, &start, &(start + DAY)],
                )?;
                "最初の一文、もう決めた？"
            }
            ("say", "発表は中止") => {
                self.cancel_plans(r)?;
                "うぃー。予定から外したよ"
            }
            ("say", "再現から成功" | "再現から失敗" | "ログから成功" | "ログから失敗") =>
            {
                user(
                    match t {
                        "再現から成功" => "repro_ok",
                        "再現から失敗" => "repro_fail",
                        "ログから成功" => "log_ok",
                        _ => "log_fail",
                    },
                    t,
                )?;
                "次に調べる手順の参考にするね"
            }
            (
                "say",
                "冗談歓迎"
                | "根拠を示した"
                | "約束を守った"
                | "対戦しよう"
                | "境界を越えた"
                | "希望を尊重した"
                | "驚いた"
                | "規則違反"
                | "退屈",
            ) => {
                let signal = match t {
                    "冗談歓迎" => "humor",
                    "根拠を示した" => "reason",
                    "約束を守った" => "promise",
                    "対戦しよう" => "contest",
                    "境界を越えた" => "boundary",
                    "希望を尊重した" => "respect",
                    "驚いた" => "surprise",
                    "規則違反" => "violation",
                    _ => "bored",
                };
                if episode.is_none() || self.in_case(r, ep, signal)?.is_none() {
                    user(signal, t)?;
                }
                "うぃー"
            }
            ("correct_pref", _) => {
                self.db.one("SELECT p.id FROM preference p JOIN item i USING(id) WHERE i.room=? AND i.origin='USER' AND p.id=?",&[&r,&c.target])?;
                self.erase(r, &c.target)?;
                self.add(
                    r,
                    token,
                    token,
                    "correction",
                    "USER",
                    "好みの誤認を撤回",
                    now,
                )?;
                act = Act::Wait;
                "その好みの根拠を取り消したよ"
            }
            ("hour", _) => {
                self.set("clock", now + HOUR)?;
                act = Act::Silent;
                "1時間進んだ"
            }
            ("next", _) => {
                self.set("clock", now + DAY)?;
                act = Act::Silent;
                "翌日になった"
            }
            ("forget", _) => {
                self.erase(r, &c.target)?;
                act = Act::Wait;
                "選んだ記憶と、そこから作った判断を消したよ"
            }
            ("correct", _) | ("say", "前の二回も、ログを見たのは僕だけ") => {
                let rows=self.db.query("SELECT id FROM item WHERE room=? AND kind='participated' AND (?='' OR id=?) ORDER BY at DESC,rid DESC LIMIT 2",&[&r,&c.target,&c.target])?;
                let count = if c.target.is_empty() { 2 } else { 1 };
                if rows.len() != count {
                    return Ok((Act::Clarify, "どの記録か、選んでくれる？".into(), vec![]));
                }
                for row in rows {
                    self.erase(r, &row[0])?;
                }
                user("correction", "共同参加の誤りを訂正")?;
                act = Act::Wait;
                "そこ、勘違いしてた。記録を直したよ"
            }
            ("say", "今日は自分で" | "今日は一人で" | "今回は自分で" | "今はいい") =>
            {
                user("pause", "今回は提案しない")?;
                act = Act::Wait;
                "うぃー。詰まったら呼んで"
            }
            ("say", "今後も自分で" | "今後は自分で進めたい") => {
                user("alone", t)?;
                act = Act::Wait;
                "次からも、頼まれるまで待つね"
            }
            ("say", "また誘って") => {
                user("allow", t)?;
                "うぃー"
            }
            (
                "say",
                "テスト落ちた"
                | "また落ちた"
                | "またテスト落ちた"
                | "またテスト落ちた……"
                | "テストが落ちた",
            ) => {
                let new = episode.is_none()
                    || ["resolved", "passed", "against", "solo"]
                        .iter()
                        .map(|k| self.in_case(r, ep, k))
                        .collect::<Result<Vec<_>>>()?
                        .iter()
                        .any(Option::is_some);
                let current = if new { token } else { ep };
                if new {
                    self.add(r, current, token, "case", "USER", t, now)?;
                }
                let paused=self.db.one("SELECT EXISTS(SELECT 1 FROM item WHERE room=? AND ((episode=? AND kind='offer') OR (kind='pause' AND at>=?))) OR COALESCE((SELECT kind='alone' FROM item WHERE room=? AND kind IN ('alone','allow') AND NOT EXISTS(SELECT 1 FROM closed_policy WHERE id=item.id) ORDER BY rid DESC LIMIT 1),0)",&[&r,&current,&(now/DAY*DAY),&r])?=="1";
                let belief = self.facts(r)?;
                act = belief.decide(now, paused);
                match act {
                    Act::OfferPair => {
                        let offered =
                            self.add(r, current, token, "offer", "SELF", "共同調査を提案", now)?;
                        for (id, _) in belief.positive.iter().rev().take(6) {
                            self.edge(id, &offered)?;
                            ids.push(self.db.one(
        "SELECT src FROM edge JOIN item ON item.id=edge.src WHERE dst=? AND room=? AND kind='participated'",
        &[id,&r],
    )?);
                        }
                        "前みたいに、一緒にログ追う？"
                    }
                    Act::Wait => "うぃー。必要なら呼んで",
                    _ if self.person(c.room)?.habit(now) == "最小再現" => {
                        "最小の例に絞れる？　ログも見せて"
                    }
                    _ => "どこで落ちた？　最後の数行、見せて",
                }
            }
            ("say", "一緒に調べよう") => {
                if episode.is_none() || self.in_case(r, ep, "resolved")?.is_some() {
                    self.add(r, token, token, "case", "USER", "調査を開始", now)?;
                    self.add(r, token, token, "request", "USER", t, now)?;
                } else if self.in_case(r, ep, "request")?.is_none() {
                    user("request", t)?;
                }
                "うぃー。まずログ見よ"
            }
            ("say", "自分で解決" | "一人で解決した") => {
                if episode.is_none() {
                    return Ok((Act::Clarify, "どの件の話？".into(), vec![]));
                }
                if self.in_case(r, ep, "participated")?.is_some() {
                    return Ok((
                        Act::Clarify,
                        "調査は一緒で、最後は一人？　参加の記録が違うなら一覧で選んでね".into(),
                        vec![],
                    ));
                }
                if self.in_case(r, ep, "solo")?.is_none() {
                    user("solo", "本人が単独で解決")?;
                }
                if self.in_case(r, ep, "resolved")?.is_none() {
                    user("resolved", "本人が解決を報告")?;
                }
                act = Act::Wait;
                "一人で直したんだね。共同作業には数えないよ"
            }
            ("say", "まだ未解決") => {
                if episode.is_none() {
                    return Ok((Act::Clarify, "どの件の話？".into(), vec![]));
                }
                if self.in_case(r, ep, "resolved")?.is_some() {
                    return Ok((
                        Act::Clarify,
                        "前の解決報告が違う？　別件なら、もう少し聞かせて".into(),
                        vec![],
                    ));
                }
                if self.in_case(r, ep, "unresolved")?.is_none() {
                    user("unresolved", "調査中")?;
                }
                "そっか。まだ原因を絞ってるところだね"
            }
            ("say", "二人で調べた。直ったね" | "一緒に確認した" | "二人で調べた" | "直ったね") =>
            {
                if episode.is_none() {
                    return Ok((Act::Clarify, "どの件の話？".into(), vec![]));
                }
                if self.in_case(r, ep, "solo")?.is_some() {
                    return Ok((
                        Act::Clarify,
                        "一人で解決した件と同じ？　記録を確認してね".into(),
                        vec![],
                    ));
                }
                if t != "直ったね" && self.in_case(r, ep, "participated")?.is_none() {
                    user("participated", "一緒に調べた")?;
                }
                if t.contains("直った") && self.in_case(r, ep, "resolved")?.is_none() {
                    user("resolved", "本人が解決を報告")?;
                }
                self.derive(r, ep, token, now)?;
                "どこが原因だった？"
            }
            ("say", "本当は一人でやりたかった") => {
                if let Some(p) = self.in_case(r, ep, "pair")? {
                    self.erase(r, &p)?;
                }
                if self.in_case(r, ep, "against")?.is_none() {
                    user("against", t)?;
                }
                act = Act::Wait;
                "次は先に聞くね"
            }
            ("verify", _) => {
                if episode.is_none() {
                    return Ok((
                        Act::Clarify,
                        "どのテスト？　先に案件を教えてね".into(),
                        vec![],
                    ));
                }
                if self.in_case(r, ep, "passed")?.is_some() {
                    return Ok((
                        Act::Unchanged,
                        "この件の通過は記録済みだよ。変更なし".into(),
                        vec![],
                    ));
                }
                self.add(r, ep, token, "passed", "OBS", "模擬検証でテスト通過", now)?;
                self.derive(r, ep, token, now)?;
                act = Act::Recorded;
                "テスト通過、記録したよ"
            }
            ("say", _) if t.contains("忘れて") || t.contains("違う") || t.contains("僕だけ") => {
                "どの記録？　一覧から選んでね"
            }
            ("say", _)
                if t.ends_with("覚えてる？")
                    || t.ends_with("覚えてる?")
                    || t.ends_with("覚えてる") =>
            {
                let q = t
                    .trim_end_matches(['？', '?'])
                    .trim_end_matches("覚えてる")
                    .trim_end_matches(['、', '。', ' ', '　']);
                let q = q.strip_suffix("のこと").unwrap_or(q);
                return self.recall(r, token, q, now);
            }
            ("say", _) if t.starts_with("覚えて：") || t.starts_with("覚えて:") => {
                let value = t.split_once(['：', ':']).map_or("", |(_, s)| s.trim());
                if value.is_empty() {
                    return Ok((Act::Clarify, "何を覚えておこうか？".into(), vec![]));
                }
                let note = self.add(r, token, token, "note", "USER", value, now)?;
                self.pin(r, &note, true, now)?;
                "この部屋で覚えておくね"
            }
            ("say", _) if !t.is_empty() => {
                if let Some(decision) = self.preference_turn(r, token, t, now)? {
                    return Ok(decision);
                }
                if self.selective {
                    if c.room == Room::Nemu {
                        act = Act::Converse;
                    }
                    "まだ決めつけないでおく。残すなら「覚えて：」を付けてね"
                } else {
                    self.add(r, token, token, "note", "USER", t, now)?;
                    "うぃー。もう少し聞かせて"
                }
            }
            _ => return Err("unsupported".into()),
        };
        Ok((act, reply.into(), ids))
    }
    fn derive(&self, r: &str, ep: &str, token: &str, now: i64) -> Result<()> {
        if let (Some(pass), Some(joined)) = (
            self.in_case(r, ep, "passed")?,
            self.in_case(r, ep, "participated")?,
        ) {
            if self.in_case(r, ep, "success")?.is_none() {
                let skill = self.add(
                    r,
                    ep,
                    token,
                    "success",
                    "SELF",
                    "一緒に調べて模擬検証で成功",
                    now,
                )?;
                self.edge(&pass, &skill)?;
                self.edge(&joined, &skill)?;
            }
        }
        if self.in_case(r, ep, "pair")?.is_some() || self.in_case(r, ep, "against")?.is_some() {
            return Ok(());
        }
        if let (Some(request), Some(joined)) = (
            self.in_case(r, ep, "request")?,
            self.in_case(r, ep, "participated")?,
        ) {
            if let Some(outcome) = self
                .in_case(r, ep, "resolved")?
                .or(self.in_case(r, ep, "passed")?)
            {
                let id = self.add(
                    r,
                    ep,
                    token,
                    "pair",
                    "HYP",
                    "共同で調べる提案が役立つかもしれない",
                    now,
                )?;
                self.edge(&request, &id)?;
                self.edge(&joined, &id)?;
                self.edge(&outcome, &id)?;
            }
        }
        Ok(())
    }
}
