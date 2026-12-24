use super::*;
use crate::{Act, Command, Room, View};
struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("nemu-longterm-{}", keys::id().unwrap()));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
    fn open(&self) -> Store {
        Store::open_durable(&self.0, false).unwrap()
    }
    fn restore(&self) -> Result<Store> {
        Store::open_durable(&self.0, true)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn send(store: &mut Store, action: &str, text: &str, target: &str) -> View {
    let c = Command {
        room: Room::Nemu,
        request: keys::id().unwrap(),
        epoch: store.epoch().unwrap(),
        action: action.into(),
        text: text.into(),
        target: target.into(),
        secret: false,
    };
    store.apply(&c).unwrap()
}
#[test]
fn locked_recover_corruption_and_reopen() {
    let r = Fixture::new();
    let mut db = r.open();
    assert!(Store::open_durable(&r.0, false).is_err());
    assert!(Store::open_v2(&r.0).is_err());
    send(&mut db, "say", "紅茶もプリンも好き", "");
    assert!(db.auto_backup(false).unwrap());
    assert!(!db.auto_backup(false).unwrap());
    drop(db);
    fs::write(r.0.join("memory.db"), b"synthetic broken sqlite header").unwrap();
    assert!(Store::open_durable(&r.0, false).is_err());
    let mut db = r.restore().unwrap();
    let id = send(&mut db, "say", "プリンは好き？", "").evidence[0].clone();
    send(&mut db, "correct_pref", "", &id);
    drop(db);
    assert!(r.restore().is_err());
    let mut db = r.open();
    assert_eq!(send(&mut db, "say", "プリンは好き？", "").act, Act::Clarify);
    assert_eq!(send(&mut db, "say", "紅茶は好き？", "").evidence.len(), 1);
    db.auto_backup(true).unwrap();
    drop(db);
    let mut restored = r.restore().unwrap();
    assert_eq!(
        send(&mut restored, "say", "プリンは好き？", "").act,
        Act::Clarify
    );
    assert_eq!(
        send(&mut restored, "say", "紅茶は好き？", "")
            .evidence
            .len(),
        1
    );
    assert_eq!(
        fs::read(r.0.join("memory.db")).unwrap(),
        b"synthetic broken sqlite header"
    );
}
#[test]
fn pending_deletion_on_both_sides_of_commit() {
    for commit in [false, true] {
        let r = Fixture::new();
        let mut db = r.open();
        send(&mut db, "say", "プリンが好き", "");
        let id = send(&mut db, "say", "プリンは好き？", "").evidence[0].clone();
        db.backup().unwrap();
        let status = db.db.tx(|| {
            db.erase("nemu", &id)?;
            db.project("nemu")?;
            if commit {
                Ok(())
            } else {
                Err("power loss".into())
            }
        });
        assert_eq!(status.is_ok(), commit);
        assert!(db.snapshot(Room::Nemu).is_err());
        drop(db);
        assert!(r.restore().is_err());
        let mut db = r.open();
        assert_eq!(db.epoch().unwrap(), 2);
        assert_eq!(send(&mut db, "say", "プリンは好き？", "").act, Act::Clarify);
        db.check().unwrap();
    }
}
#[test]
fn supersession_tamper_and_lost_key_fail_closed() {
    let r = Fixture::new();
    let mut db = r.open();
    send(&mut db, "say", "プリンが好き", "");
    db.backup().unwrap();
    send(&mut db, "say", "プリンが苦手", "");
    assert_eq!(db.epoch().unwrap(), 2);
    drop(db);
    assert!(r.restore().is_err());
    let mut db = r.open();
    db.backup().unwrap();
    let slot = snapshot_info(&r.0, &db.keys).unwrap().0;
    drop(db);
    fs::write(r.0.join(format!("backup-{slot}.db")), b"damaged").unwrap();
    assert!(r.restore().is_err());
    r.open().check().unwrap();
    fs::rename(r.0.join("key.dpapi"), r.0.join("held")).unwrap();
    assert!(Store::open_durable(&r.0, false).is_err());
    assert!(r.restore().is_err());
    assert!(!r.0.join("key.dpapi").exists());
}
#[test]
fn schema_upgrade_snapshots_before_writing() {
    let r = Fixture::new();
    let mut db = r.open();
    send(&mut db, "say", "プリンが好き", "");
    db.db.exec("DROP TABLE preference_head", &[]).unwrap();
    db.db.exec("PRAGMA user_version=5", &[]).unwrap();
    drop(db);
    let db = r.open();
    db.check().unwrap();
    let slot = snapshot_info(&r.0, &db.keys).unwrap().0;
    drop(db);
    let src = Db::open(&r.0.join(format!("backup-{slot}.db"))).unwrap();
    assert_eq!(src.one("PRAGMA user_version", &[]).unwrap(), "5");
    drop(src);
    let mut db = r.restore().unwrap();
    assert_eq!(send(&mut db, "say", "プリンは好き？", "").evidence.len(), 1);
}

#[test]
fn bounded_adapter_is_not_authority() {
    use crate::JsonSelector;
    let r = Fixture::new();
    let mut db = r.open();
    send(&mut db, "say", "紅茶が好き", "");
    let c = Command {
        request: keys::id().unwrap(),
        room: Room::Nemu,
        epoch: db.epoch().unwrap(),
        action: "say".into(),
        text: "テスト落ちた".into(),
        target: String::new(),
        secret: false,
    };
    let turn = db.begin_turn(&c).unwrap();
    let malformed = JsonSelector(|data: &[u8]| {
        let text = std::str::from_utf8(data).unwrap();
        assert!(text.contains("trust") && !text.contains("紅茶") && !text.contains("テスト落ちた"));
        Ok(vec![b'X'; 513])
    });
    let answer = turn.render(&malformed);
    assert!(answer.is_err());
    let (view, _, fallback) = db.finish_turn(turn, answer).unwrap();
    assert!(fallback);
    assert_eq!(view.act, Act::AskForLog);
    assert_eq!(view.a, 0);
}

#[test]
fn aging_pinned_and_absence() {
    let r = Fixture::new();
    let mut db = r.open();
    db.tick(0, 0).unwrap();
    let id = send(&mut db, "say", "覚えて：架空の水槽", "").history[0]
        .id
        .clone();
    db.seed(0, 10).unwrap();
    send(&mut db, "say", "約束を守った", "");
    let before = db.person(Room::Nemu).unwrap().relationship;
    for day in [31, 62, 1825] {
        db.tick(day * crate::DAY, 0).unwrap();
        db.dream(Room::Nemu).unwrap();
    }
    db.auto_backup(true).unwrap();
    drop(db);
    let db = r.open();
    let p = db.person(Room::Nemu).unwrap();
    assert_eq!(p.relationship, before);
    assert_eq!(p.mood.emotions, [0.; 8]);
    let info = db.storage(Room::Nemu).unwrap();
    assert_eq!(info.archived, 10);
    assert!(db
        .snapshot(Room::Nemu)
        .unwrap()
        .history
        .iter()
        .any(|n| n.id == id && n.pinned && !n.archived));
}

#[test]
#[ignore = "explicit offline soak; synthetic data only"]
fn long_run_profiles() {
    use crate::{process_sample, Filter, Personality, DAY};
    let fixture = Fixture::new();
    let start = Instant::now();
    let baseline = process_sample().unwrap();
    let mut a = Personality::default();
    let mut b = a.clone();
    let mut last = 0;
    for days in [30, 365, 1095, 1825] {
        let mut db = fixture.open();
        db.seed(last * 100, days * 100).unwrap();
        for day in last..days {
            let at = day as i64 * DAY;
            for (p, positive) in [(&mut a, day % 5 != 0), (&mut b, day % 5 == 0)] {
                for k in if positive {
                    ["promise", "choose_dev", "success", "repro_ok"]
                } else {
                    ["broken_promise", "other", "failure", "repro_fail"]
                } {
                    p.event(k, at);
                }
                assert!(p.relationship.iter().all(|v| *v > 0. && *v < 1.));
                assert!((0.45..=0.75).contains(&p.value));
                assert!(p.mood.emotions.iter().all(|x| (0.0..=1.0).contains(x)));
            }
        }
        let at = db.time().unwrap();
        assert_eq!(at, (days as i64 - 1) * DAY);
        assert!(
            a.skill() > b.skill()
                && a.interest(at) > b.interest(at)
                && a.relationship[0] > b.relationship[0]
        );
        assert!(a.value < 0.75 && b.value > 0.45 && a.value > b.value);
        let mut reversed = a.clone();
        reversed.event("broken_promise", at + DAY);
        assert!(reversed.relationship[0] < a.relationship[0]);
        assert_eq!(
            db.db.one("SELECT count(*) FROM item", &[]).unwrap(),
            (days * 100).to_string()
        );
        db.dream(Room::Nemu).unwrap();
        let session = db.switch(Room::Nemu).unwrap();
        let mut durations = vec![];
        let mut hits = 0;
        for query in ["プリン", "ログ", "発表", "好き"]
            .into_iter()
            .cycle()
            .take(40)
        {
            let now = Instant::now();
            let found = db
                .lookup(&session, Room::Nemu, query, Filter::default())
                .unwrap();
            durations.push(now.elapsed().as_micros());
            assert!(found
                .iter()
                .all(|n| n.origin == "USER" && n.text.contains(query)));
            assert_eq!(found.len(), 6);
            hits += found.len();
        }
        durations.sort_unstable();
        let now = Instant::now();
        let job = db.stage_due_backup().unwrap().unwrap();
        let stage_ms = now.elapsed().as_millis();
        let checked = job.verify();
        let publish = Instant::now();
        db.publish_verified(checked).unwrap();
        // 会話を待たせるのは、コピー（stage）と公開（publish）だけ。検査はロックの外
        let publish_ms = publish.elapsed().as_millis();
        let backup_ms = now.elapsed().as_millis();
        let stats = db.storage(Room::Nemu).unwrap();
        let proc = process_sample().unwrap();
        println!("V2METRIC days={} count={} hits={} p95_us={} db={} wal={} backups={} stage_ms={} publish_ms={} backup_ms={} cpu_ms={} rss={} private={} elapsed_ms={} trust_a={} trust_b={} skill_a={} skill_b={} value_a={} value_b={}",days,days*100,hits,durations[37],stats.db,stats.wal,stats.backup,stage_ms,publish_ms,backup_ms,proc.cpu_ms.saturating_sub(baseline.cpu_ms),proc.working_set,proc.private_bytes,start.elapsed().as_millis(),a.relationship[0],b.relationship[0],a.skill(),b.skill(),a.value,b.value);
        last = days;
    }
    let restored = fixture.restore().unwrap();
    assert_eq!(
        restored.db.one("SELECT count(*) FROM item", &[]).unwrap(),
        "182500"
    );
}
#[test]
fn stale_worker_cannot_publish_after_revocation_or_manual_copy() {
    let r = Fixture::new();
    let mut db = r.open();
    send(&mut db, "say", "プリンが好き", "");
    let id = send(&mut db, "say", "プリンは好き？", "").evidence[0].clone();
    let old = db.stage_due_backup().unwrap().unwrap();
    send(&mut db, "forget", "", &id);
    assert!(db.publish_verified(old.verify()).is_err());
    let delayed = db.stage_due_backup().unwrap().unwrap();
    send(&mut db, "say", "紅茶が好き", "");
    db.backup().unwrap();
    assert!(db.publish_verified(delayed.verify()).is_err());
    drop(db);
    let mut copy = r.restore().unwrap();
    assert_eq!(
        send(&mut copy, "say", "プリンは好き？", "").act,
        Act::Clarify
    );
    assert_eq!(send(&mut copy, "say", "紅茶は好き？", "").evidence.len(), 1);
}
#[test]
fn weekly_preference_retains_room_for_counterexamples() {
    use crate::{Personality, DAY};
    let mut p = Personality::default();
    for d in 0..1825 {
        p.event("repro_ok", d * DAY);
    }
    assert!(p.value > 0.65 && p.value < 0.75);
    for d in 1825..2000 {
        p.event("repro_fail", d * DAY);
    }
    assert!(p.value < 0.6 && p.value > 0.45);
}
