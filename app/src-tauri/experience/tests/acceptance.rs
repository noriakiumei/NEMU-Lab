use nemu_experience::*;
use std::path::PathBuf;
fn root() -> PathBuf {
    std::env::temp_dir().join(format!("nemu-{}", new_id().unwrap()))
}
fn command(db: &Store, action: &str, text: &str) -> Command {
    Command {
        request: new_id().unwrap(),
        room: Room::Nemu,
        epoch: db.epoch().unwrap(),
        action: action.into(),
        text: text.into(),
        target: String::new(),
        secret: false,
    }
}
fn run(db: &mut Store, action: &str, text: &str) -> View {
    let c = command(db, action, text);
    db.apply(&c).unwrap()
}
fn say(db: &mut Store, s: &str) -> View {
    run(db, "say", s)
}
fn next(db: &mut Store, n: usize) {
    for _ in 0..n {
        run(db, "next", "");
    }
}
fn finish(db: &mut Store) -> View {
    let ask = say(db, "一緒に調べよう");
    let confirm = say(db, "二人で調べた。直ったね");
    assert_eq!(confirm.a, ask.a + 1);
    assert_eq!(ask.verified, confirm.verified);
    run(db, "verify", "")
}
#[test]
fn day_one_to_eight() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    let first = say(&mut db, "テスト落ちた");
    assert_eq!((first.act, first.support), (Act::AskForLog, 0.5));
    let a = finish(&mut db);
    assert_eq!(
        (a.a, a.b, a.support, a.closeness, a.verified),
        (1, 0, 2. / 3., 0.288, 1)
    );
    let id = a
        .history
        .iter()
        .find(|x| x.kind == "participated")
        .unwrap()
        .id
        .clone();
    for _ in 0..5 {
        let v = run(&mut db, "verify", "");
        assert_eq!((v.a, v.verified), (1, 1));
    }
    next(&mut db, 3);
    say(&mut db, "テスト落ちた");
    let b = finish(&mut db);
    assert_eq!((b.a, b.support, b.closeness), (2, 0.75, 0.324));
    next(&mut db, 2);
    let proposal = command(&db, "say", "また落ちた");
    let c = db.apply(&proposal).unwrap();
    assert_eq!(c.act, Act::OfferPair);
    assert_eq!(c.evidence.len(), 2);
    assert!(c.evidence.contains(&id));
    let s = db.switch(Room::Nemu).unwrap();
    assert_eq!(db.counts(&s, &id).unwrap(), (0, 0));
    for _ in 0..5 {
        db.displayed(&s, &proposal.request).unwrap();
    }
    assert_eq!(db.counts(&s, &id).unwrap(), (0, 1));
    assert!(db.displayed(&s, "bogus").is_err());
    let wait = say(&mut db, "今日は自分で");
    assert_eq!((wait.act, wait.support), (Act::Wait, 0.75));
    let old = command(&db, "say", "二人で調べた。直ったね");
    next(&mut db, 1);
    let fixed = say(&mut db, "前の二回も、ログを見たのは僕だけ");
    assert_eq!(
        (
            fixed.a,
            fixed.b,
            fixed.support,
            fixed.closeness,
            fixed.verified
        ),
        (0, 0, 0.5, 0.25, 2)
    );
    assert!(fixed
        .history
        .iter()
        .all(|n| !["offer", "pair", "participated"].contains(&n.kind.as_str())));
    assert!(db.apply(&old).is_err());
    let s = db.switch(Room::Nemu).unwrap();
    assert!(db.displayed(&s, &proposal.request).is_err());
    next(&mut db, 1);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let d = say(&mut db, "また落ちた");
    assert_eq!(d.now, 7 * DAY);
    assert_eq!((d.act, d.a, d.verified), (Act::AskForLog, 0, 2));
    assert!(d.evidence.is_empty());
    db.check().unwrap();
}
#[test]
fn request_is_not_participation() {
    let mut db = Store::open(&root()).unwrap();
    let c = command(&db, "say", "一緒に調べよう");
    for i in 0..5 {
        let v = db.apply(&c).unwrap();
        assert_eq!(v.duplicate, i != 0);
        assert_eq!(v.a, 0);
        assert_eq!(v.history.len(), 2);
    }
    let v = run(&mut db, "verify", "");
    assert_eq!((v.a, v.verified), (0, 1));
    let v = say(&mut db, "一緒に確認した");
    assert_eq!(v.a, 1);
    let v = say(&mut db, "本当は一人でやりたかった");
    assert_eq!((v.a, v.b), (0, 1));
}
#[test]
fn day_and_permanent_preference() {
    let mut db = Store::open(&root()).unwrap();
    finish(&mut db);
    finish(&mut db);
    assert_eq!(say(&mut db, "また落ちた").act, Act::AskForLog);
    next(&mut db, 1);
    finish(&mut db);
    say(&mut db, "今後も自分で");
    next(&mut db, 2);
    assert_eq!(say(&mut db, "また落ちた").act, Act::Wait);
    say(&mut db, "また誘って");
    assert_eq!(say(&mut db, "また落ちた").act, Act::OfferPair);
    next(&mut db, 120);
    assert_eq!(say(&mut db, "また落ちた").act, Act::AskForLog);
}
#[test]
fn room_epoch_and_secret() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    let s = db.switch(Room::Nemu).unwrap();
    let c = command(&db, "say", "ネルカには内緒。架空の目印");
    assert!(db.apply(&c).unwrap().history.is_empty());
    let v = say(&mut db, "架空の個室の秘密ではない"); // 秘密を含む入力は安全側へ
    assert!(v.history.is_empty());
    let v = say(&mut db, "個室専用XYZ");
    assert!(db.snapshot(Room::Nelka).unwrap().history.is_empty());
    assert!(db.snapshot(Room::Group).unwrap().history.is_empty());
    let p = db.context(&s, &v).unwrap();
    db.verify_reply(&s, &v, &p, &v.reply).unwrap();
    assert!(db.verify_reply(&s, &v, &p, "勝手に外部へ送信").is_err());
    assert!(db.authorize(&s, Room::Group, "memory_get").is_err());
    assert!(db.authorize(&s, Room::Nemu, "use_pc").is_err());
    let group = db.switch(Room::Group).unwrap();
    assert!(db.context(&s, &v).is_err());
    assert!(db.context(&group, &v).is_err());
    let mut wrong = command(&db, "forget", "");
    wrong.target = v.history[0].id.clone();
    wrong.room = Room::Group;
    assert!(db.apply(&wrong).is_err());
    let s = db.switch(Room::Nemu).unwrap();
    wrong.room = Room::Nemu;
    db.apply(&wrong).unwrap();
    assert!(db.verify_reply(&s, &v, &p, &v.reply).is_err());
    drop(db);
    let db = Store::open(&path).unwrap();
    assert!(db.snapshot(Room::Nemu).unwrap().history.is_empty());
}
#[test]
fn independent_deletion() {
    let mut db = Store::open(&root()).unwrap();
    finish(&mut db);
    next(&mut db, 3);
    let v = finish(&mut db);
    let s = db.switch(Room::Nemu).unwrap();
    let pair = v.history.iter().find(|n| n.kind == "pair").unwrap();
    assert_eq!(db.evidence(&s, &pair.id).unwrap().len(), 3);
    let mut c = command(&db, "correct", "");
    c.target = v
        .history
        .iter()
        .find(|n| n.kind == "participated")
        .unwrap()
        .id
        .clone();
    let v = db.apply(&c).unwrap();
    assert_eq!((v.a, v.verified), (1, 2));
}
#[test]
fn japanese_search_is_scoped_and_revocable() {
    let mut db = Store::open(&root()).unwrap();
    for t in ["朝まで作業した", "ぷりんが好き", "好きではない", "好き"] {
        say(&mut db, t);
    }
    let key = db.switch(Room::Nemu).unwrap();
    for q in ["好き", "プリン", "ﾌﾟﾘﾝ", "おやつ", "徹夜"] {
        let hits = db.lookup(&key, Room::Nemu, q, Filter::default()).unwrap();
        assert!(!hits.is_empty(), "{q}");
        assert!(hits.iter().all(|x| !x.text.contains("ではない")));
    }
    let id = db
        .lookup(&key, Room::Nemu, "プリン", Filter::default())
        .unwrap()[0]
        .id
        .clone();
    for i in 0..5 {
        for _ in 0..2 {
            db.observe(&key, &i.to_string(), std::slice::from_ref(&id), false)
                .unwrap()
        }
    }
    db.observe(&key, "reply", std::slice::from_ref(&id), true)
        .unwrap();
    assert_eq!(db.counts(&key, &id).unwrap(), (5, 1));
    assert_eq!(db.snapshot(Room::Nemu).unwrap().a, 0);
    assert!(db
        .lookup(&key, Room::Nelka, "プリン", Filter::default())
        .is_err());
    let mut c = command(&db, "forget", "");
    c.target = id;
    db.apply(&c).unwrap();
    assert!(db
        .lookup(&key, Room::Nemu, "プリン", Filter::default())
        .is_err());
    let key = db.switch(Room::Nemu).unwrap();
    assert!(db
        .lookup(&key, Room::Nemu, "プリン", Filter::default())
        .unwrap()
        .is_empty());
    db.check().unwrap();
}
#[test]
fn backup_recovery_and_legacy_rollback() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    let fixture = "- 18:00 架空のプリン\n- 19:00 朝まで作業した";
    assert_eq!(db.import_fixture(Room::Nemu, "sample", fixture).unwrap(), 2);
    assert_eq!(db.import_fixture(Room::Nemu, "sample", fixture).unwrap(), 0);
    assert!(db
        .export_markdown(Room::Nemu)
        .unwrap()
        .contains("架空のプリン"));
    db.backup().unwrap();
    drop(db);
    std::fs::write(path.join("memory.db"), b"bad").unwrap();
    assert!(Store::open(&path).is_err());
    let restored = Store::recover(&path).unwrap();
    let mut db = Store::open(&restored).unwrap();
    db.check().unwrap();
    let v = db.snapshot(Room::Nemu).unwrap();
    assert_eq!(v.history.len(), 2);
    db.backup().unwrap();
    let mut c = command(&db, "forget", "");
    c.target = v.history[0].id.clone();
    db.apply(&c).unwrap();
    drop(db);
    assert!(Store::recover(&restored).is_err());
    let mut db = Store::open(&restored).unwrap();
    assert_eq!(db.import_fixture(Room::Nemu, "sample", fixture).unwrap(), 0);
    assert_eq!(db.snapshot(Room::Nemu).unwrap().history.len(), 1);
}
#[test]
fn dream_correction_and_plans() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    finish(&mut db);
    next(&mut db, 3);
    finish(&mut db);
    db.dream(Room::Nemu).unwrap();
    let v = db.snapshot(Room::Nemu).unwrap();
    assert!(v.history.iter().any(|x| x.kind == "lesson"));
    assert_eq!(db.person(Room::Nemu).unwrap().successes, 2);
    say(&mut db, "前の二回も、ログを見たのは僕だけ");
    assert_eq!(db.person(Room::Nemu).unwrap().successes, 0);
    db.dream(Room::Nemu).unwrap();
    assert!(!db
        .snapshot(Room::Nemu)
        .unwrap()
        .history
        .iter()
        .any(|n| n.kind == "lesson"));
    say(&mut db, "明日発表");
    next(&mut db, 1);
    assert!(say(&mut db, "おはよう").reply.contains("発表"));
    assert!(!say(&mut db, "おはよう").reply.contains("発表"));
    say(&mut db, "明日発表");
    say(&mut db, "発表は中止");
    next(&mut db, 1);
    assert!(!say(&mut db, "おはよう").reply.contains("発表"));
    say(&mut db, "プリンが好き");
    say(&mut db, "今はプリンが苦手");
    assert!(say(&mut db, "プリンは好き？").reply.contains("苦手"));
    let rel = db.person(Room::Nemu).unwrap().relationship;
    say(&mut db, "テスト省こう");
    next(&mut db, 7);
    assert_eq!(db.person(Room::Nemu).unwrap().relationship, rel);
}
#[test]
fn five_independent_days() {
    let mut db = Store::open(&root()).unwrap();
    for _ in 0..5 {
        finish(&mut db);
        next(&mut db, 1);
    }
    let v = say(&mut db, "また落ちた");
    assert_eq!(v.a, 5);
    assert_eq!(v.support, 6. / 7.);
    assert_eq!(db.person(Room::Nemu).unwrap().skill(), 7. / 9.);
}
#[test]
fn after_interrupted_revoke_or_missing_key_fail_closed() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    say(&mut db, "架空の目印");
    let s = db.switch(Room::Nemu).unwrap();
    std::fs::write(path.join("restore.guard"), b"interrupted").unwrap();
    assert!(db
        .lookup(&s, Room::Nemu, "目印", Filter::default())
        .is_err());
    assert!(db.snapshot(Room::Nemu).is_err());
    assert!(db.apply(&command(&db, "say", "また落ちた")).is_err());
    drop(db);
    assert!(Store::open(&path).is_err());
    let path = root();
    drop(Store::open(&path).unwrap());
    std::fs::rename(path.join("key.dpapi"), path.join("missing")).unwrap();
    assert!(Store::open(&path).is_err());
    assert!(!path.join("key.dpapi").exists());
}
#[test]
fn today_before_case_does_not_create_long_term_preference() {
    let mut db = Store::open(&root()).unwrap();
    finish(&mut db);
    next(&mut db, 2);
    finish(&mut db);
    say(&mut db, "今日は自分で");
    assert_eq!(say(&mut db, "また落ちた").act, Act::Wait);
    next(&mut db, 1);
    assert_eq!(say(&mut db, "また落ちた").act, Act::OfferPair);
}
#[test]
fn replay_after_multiple_pages_and_filtering() {
    let mut db = Store::open(&root()).unwrap();
    db.seed(0, 620).unwrap();
    let v = finish(&mut db);
    let key = db.switch(Room::Nemu).unwrap();
    let f = Filter {
        since: Some(2 * DAY),
        until: Some(3 * DAY),
        origin: Some("USER"),
        episode: None,
    };
    let hits = db.lookup(&key, Room::Nemu, "プリン", f).unwrap();
    assert_eq!(hits.len(), 6);
    assert!(hits.iter().all(|n| n.at == 2 * DAY && n.origin == "USER"));
    let mut c = command(&db, "correct", "");
    c.target = v
        .history
        .iter()
        .find(|n| n.kind == "participated")
        .unwrap()
        .id
        .clone();
    assert_eq!(db.apply(&c).unwrap().a, 0);
    assert_eq!(db.person(Room::Nemu).unwrap().successes, 0);
    db.check().unwrap();
}
#[test]
fn corrected_dialogue_cannot_reteach_pairing_after_restart() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    finish(&mut db);
    next(&mut db, 3);
    finish(&mut db);
    next(&mut db, 2);
    let proposal = say(&mut db, "また落ちた");
    let s = db.switch(Room::Nemu).unwrap();
    let before = db.conversation(&s).unwrap();
    assert!(before.iter().any(|e| e.answer == proposal.reply));
    assert_eq!(
        before
            .iter()
            .filter(|e| e.input.contains("二人で調べた"))
            .count(),
        2
    );
    say(&mut db, "今日は自分で");
    next(&mut db, 1);
    say(&mut db, "前の二回も、ログを見たのは僕だけ");
    assert!(db.conversation(&s).is_err());
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let s = db.switch(Room::Nemu).unwrap();
    let after = db.conversation(&s).unwrap();
    assert!(after.iter().any(|e| e.input == "一緒に調べよう"));
    assert!(after.iter().all(|e| !e.input.contains("二人で調べた")
        && !e.input.contains("僕だけ")
        && e.answer != proposal.reply));
    assert_eq!(db.snapshot(Room::Nemu).unwrap().verified, 2);
    let group = db.switch(Room::Group).unwrap();
    assert!(db.conversation(&group).unwrap().is_empty());
    assert!(db.conversation(&s).is_err());
    db.check().unwrap();
}

#[test]
fn confidential_turn_and_expired_preference_stay_out() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    say(&mut db, "プリンが好き");
    next(&mut db, 2);
    let v = say(&mut db, "今はプリンが苦手");
    assert!(say(&mut db, "前はプリンが好きだった？")
        .reply
        .contains("以前"));
    assert!(say(&mut db, "プリンは好き？").reply.contains("苦手"));
    let mut forget = command(&db, "forget", "");
    forget.target = v
        .history
        .iter()
        .find(|n| n.kind == "pref_dislike")
        .unwrap()
        .id
        .clone();
    db.apply(&forget).unwrap();
    let mut private = command(&db, "say", "SensitiveMarker42");
    private.secret = true;
    db.apply(&private).unwrap();
    private.room = Room::Group;
    assert!(db.apply(&private).unwrap().reply.contains("個室"));
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert!(say(&mut db, "プリンは好き？").reply.contains("まだ"));
    for r in [Room::Nemu, Room::Group, Room::Nelka] {
        let key = db.switch(r).unwrap();
        let lines = db.conversation(&key).unwrap();
        assert!(lines.iter().all(|l| !l.input.contains("SensitiveMarker")
            && !l.input.contains("苦手")
            && !l.answer.contains("苦手")));
    }
}

#[test]
fn transcript_window_is_bounded_and_encrypted() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    for i in 0..55 {
        say(&mut db, &format!("OpaqueFixtureMessage{i}"));
    }
    let s = db.switch(Room::Nemu).unwrap();
    let lines = db.conversation(&s).unwrap();
    assert_eq!(lines.len(), 50);
    assert_eq!(lines[0].input, "OpaqueFixtureMessage5");
    assert_eq!(lines[49].input, "OpaqueFixtureMessage54");
    db.backup().unwrap();
    for file in ["memory.db", "memory.db-wal", "backup.db"] {
        let data = std::fs::read(path.join(file)).unwrap();
        let token = b"OpaqueFixtureMessage";
        assert!(!data.windows(token.len()).any(|s| s == token));
    }
    db.check().unwrap();
}
struct Alternative;
impl ReplyProvider for Alternative {
    fn select(&self, q: &ReplyRequest) -> Result<Selection> {
        assert!(!serde_json::to_string(q).unwrap().contains("青い金魚"));
        assert!(q.refs.iter().all(|r| r.starts_with('e') && r.len() == 2));
        Ok(Selection {
            turn: q.turn.clone(),
            refs: q.refs.clone(),
            act: q.act,
            choice: 1,
        })
    }
}
fn reply(db: &mut Store, text: &str, provider: &dyn ReplyProvider) -> View {
    let t = db.begin_turn(&command(db, "say", text)).unwrap();
    let answer = t.render(provider);
    let (v, _, rejected) = db.finish_turn(t, answer).unwrap();
    assert!(!rejected);
    v
}
#[test]
fn two_offline_renderers_share_evidence_but_not_sessions() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    say(&mut db, "青い金魚");
    for _ in 0..2 {
        reply(&mut db, "テスト落ちた", &LocalRules);
        finish(&mut db);
        next(&mut db, 1);
    }
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let v = reply(&mut db, "また落ちた", &Alternative);
    assert_eq!(
        (v.a, v.support, v.evidence.len(), v.act),
        (2, 0.75, 2, Act::OfferPair)
    );
    assert!(v.reply.contains("あとで"));
    let key = db.switch(Room::Nemu).unwrap();
    assert_eq!(
        db.conversation(&key).unwrap().last().unwrap().answer,
        v.reply
    );
    reply(&mut db, "前の二回も、ログを見たのは僕だけ", &LocalRules);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let v = reply(&mut db, "また落ちた", &Alternative);
    assert_eq!(
        (v.a, v.closeness, v.verified, v.act),
        (0, 0.25, 2, Act::AskForLog)
    );
    let key = db.switch(Room::Nemu).unwrap();
    assert!(!db
        .conversation(&key)
        .unwrap()
        .iter()
        .any(|l| l.answer.contains("あとで")));
    db.check().unwrap();
}
#[test]
fn untrusted_output_cannot_create_experiences_or_retry_inference() {
    let mut db = Store::open(&root()).unwrap();
    for i in 0..6 {
        let c = command(&db, "say", "テスト落ちた");
        let t = db.begin_turn(&c).unwrap();
        let mut answer = t.render(&Alternative).unwrap().unwrap();
        match i {
            0 => answer.refs.push("e99".into()),
            1 => answer.act = Act::OfferPair,
            2 => answer.turn = "stale".into(),
            3 => answer.choice = 99,
            4 => {
                say(&mut db, "今日は自分で");
                assert!(db.finish_turn(t, Ok(Some(answer))).is_err());
                next(&mut db, 1);
                continue;
            }
            _ => {}
        }
        let result = if i == 5 {
            Err("offline".into())
        } else {
            Ok(Some(answer))
        };
        let (v, _, fallback) = db.finish_turn(t, result).unwrap();
        assert!(fallback);
        assert_eq!((v.act, v.a, v.verified), (Act::AskForLog, 0, 0));
        let t = db.begin_turn(&c).unwrap();
        assert!(t.render(&Alternative).unwrap().is_none());
    }
    for text in [
        "内緒。青い金魚",
        "覚えて：赤い金魚",
        "今日は自分で",
        "それは違う",
    ] {
        let t = db.begin_turn(&command(&db, "say", text)).unwrap();
        assert!(t.render(&Alternative).unwrap().is_none());
    }
    assert!(serde_json::from_str::<Selection>(
        r#"{"turn":"x","act":"Wait","refs":[],"choice":0,"tools":["write"]}"#
    )
    .is_err());
}
#[test]
fn voice_recall_has_revocable_evidence_and_no_duplicate_history() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    let v = say(&mut db, "覚えて：青い金魚の水槽");
    let id = v.history[0].id.clone();
    assert!(v.history[0].pinned);
    let c = command(&db, "say", "青い金魚のこと覚えてる？");
    let v = db.apply(&c).unwrap();
    assert_eq!(v.act, Act::Recall);
    assert!(v.reply.contains("水槽"));
    assert_eq!(v.evidence, vec![id.clone()]);
    let s = db.switch(Room::Nemu).unwrap();
    db.context(&s, &v).unwrap();
    assert_eq!(db.counts(&s, &id).unwrap(), (1, 0));
    for _ in 0..2 {
        db.displayed(&s, &c.request).unwrap();
    }
    assert_eq!(db.counts(&s, &id).unwrap(), (1, 1));
    assert_eq!(db.conversation(&s).unwrap().len(), 1);
    let mut other = command(&db, "say", "青い金魚覚えてる？");
    other.room = Room::Group;
    assert_eq!(db.apply(&other).unwrap().act, Act::Clarify);
    other.room = Room::Nelka;
    assert_eq!(db.apply(&other).unwrap().act, Act::Clarify);
    let mut del = command(&db, "forget", "");
    del.target = id;
    db.apply(&del).unwrap();
    assert!(db.displayed(&s, &c.request).is_err());
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(say(&mut db, "青い金魚覚えてる？").act, Act::Clarify);
    let s = db.switch(Room::Nemu).unwrap();
    assert!(db.conversation(&s).unwrap().is_empty());
    db.check().unwrap();
}
#[test]
fn real_clock_preserves_fraction_pause_and_reversible_review() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    let wall = 1_000_000;
    assert_eq!(db.tick(wall, 60).unwrap(), HOUR);
    assert_eq!(db.tick(wall - 2, 0).unwrap(), HOUR);
    assert_eq!(db.tick(wall + 59_000, 0).unwrap(), HOUR);
    assert_eq!(db.tick(wall + 61_000, 0).unwrap(), HOUR + 60_000);
    let pinned = say(&mut db, "覚えて:白い風車").history[0].id.clone();
    let regular = say(&mut db, "黄色い風車").history[0].id.clone();
    say(&mut db, "大きな失敗だった");
    for day in [31, 31, 62] {
        db.tick(wall + day * DAY + 61_000, 0).unwrap();
        db.dream(Room::Nemu).unwrap();
        let v = db.snapshot(Room::Nemu).unwrap();
        assert!(v
            .history
            .iter()
            .all(|n| n.archived == (day > 31 && n.id == regular)));
        assert!(v.history.iter().any(|n| n.pinned && n.id == pinned));
    }
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(
        db.tick(wall + 62 * DAY + 120_000, 1).unwrap(),
        62 * DAY + HOUR + 120_000
    );
    let mut toggle = command(&db, "unpin", "");
    toggle.target = pinned.clone();
    toggle.room = Room::Nelka;
    assert!(db.apply(&toggle).is_err());
    toggle.room = Room::Nemu;
    assert!(!db.apply(&toggle).unwrap().history.iter().any(|n| n.pinned));
    let mut pin = command(&db, "pin", "");
    pin.target = regular;
    assert!(db
        .apply(&pin)
        .unwrap()
        .history
        .iter()
        .any(|n| n.pinned && !n.archived));
    db.check().unwrap()
}
#[test]
fn a_closed_preference_never_becomes_voice_evidence() {
    let mut db = Store::open(&root()).unwrap();
    say(&mut db, "プリンが好き");
    say(&mut db, "今はプリンが苦手");
    let v = say(&mut db, "プリン覚えてる？");
    assert_eq!(v.act, Act::Recall);
    assert!(!v.reply.contains("好き"));
    assert!(v.reply.contains("苦手"));
}
#[test]
fn life_projection_atomic_isolated_and_revocable() {
    let path = root();
    let mut db = Store::open(&path).unwrap();
    say(&mut db, "大きな失敗だった");
    run(&mut db, "hour", "");
    let prior = db.person(Room::Nemu).unwrap().mood.pleasure;
    let lines = [(HOUR, "箱庭で朝食を作った".into())];
    let events = [(HOUR, "woke"), (HOUR, "choose_dev")];
    assert!(db
        .commit_life(
            "bad",
            &events,
            &[(HOUR, "朝食".into()), (DAY, "future".into())]
        )
        .is_err());
    assert!(db.world().unwrap().is_none());
    assert_eq!(db.snapshot(Room::Nemu).unwrap().history.len(), 1);
    for _ in 0..2 {
        db.commit_life("one", &events, &lines).unwrap();
    }
    let after = db.person(Room::Nemu).unwrap().mood.pleasure;
    assert!((after - 0.65 * prior).abs() < 0.00001);
    assert!(db.snapshot(Room::Nelka).unwrap().history.is_empty());
    assert!(db.snapshot(Room::Group).unwrap().history.is_empty());
    let v = db.snapshot(Room::Nemu).unwrap();
    assert_eq!(v.history.len(), 3);
    let mut c = command(&db, "forget", "");
    c.target = v
        .history
        .iter()
        .find(|n| n.kind == "diary")
        .unwrap()
        .id
        .clone();
    db.apply(&c).unwrap();
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(db.world().unwrap().as_deref(), Some("one"));
    db.commit_life("one", &events, &lines).unwrap();
    assert_eq!(db.snapshot(Room::Nemu).unwrap().history.len(), 2);
    assert_eq!(say(&mut db, "朝食覚えてる？").act, Act::Clarify);
    db.check().unwrap();
}
