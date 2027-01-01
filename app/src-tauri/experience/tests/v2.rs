//! Windowsの隔離プロファイルでのみ動かす。入力はすべて架空。
use nemu_experience::*;
fn path() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("nemu-v2-fixture-{}", new_id().unwrap()))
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
fn say(db: &mut Store, text: &str) -> View {
    let cmd = command(db, "say", text);
    db.apply(&cmd).unwrap()
}
#[test]
fn independent_claims_replay_correction_and_restore() {
    let root = path();
    let mut db = Store::open_v2(&root).unwrap();
    let mut cmd = command(&db, "say", "紅茶もプリンも好き");
    for n in 0..5 {
        let v = db.apply(&cmd).unwrap();
        assert_eq!(v.duplicate, n > 0);
        assert_eq!(v.history.len(), 2);
        assert!(v
            .history
            .iter()
            .all(|x| x.kind == "pref_like" && x.origin == "USER"));
    }
    cmd.text = "珈琲が好き".into();
    assert_eq!(db.apply(&cmd).unwrap_err(), "operation conflict");
    let tea = say(&mut db, "紅茶は好き？").evidence;
    let pudding = say(&mut db, "ﾌﾟﾘﾝは好き？").evidence;
    assert_eq!((tea.len(), pudding.len()), (1, 1));
    assert_ne!(tea, pudding);
    db.backup().unwrap();
    let mut revoke = command(&db, "correct_pref", "");
    revoke.target = pudding[0].clone();
    revoke.room = Room::Nelka;
    assert!(db.apply(&revoke).is_err());
    revoke.room = Room::Nemu;
    db.apply(&revoke).unwrap();
    let key = db.switch(Room::Nemu).unwrap();
    let dialogue = db.conversation(&key).unwrap();
    assert!(dialogue.iter().any(|x| x.input == "紅茶が好き"));
    assert!(dialogue.iter().all(|x| !x.input.contains("プリン")));
    assert!(db
        .lookup(&key, Room::Nemu, "プリン", Filter::default())
        .unwrap()
        .is_empty());
    drop(db);
    assert!(Store::recover(&root).is_err());
    assert!(Store::open(&root).is_err());
    let mut db = Store::open_v2(&root).unwrap();
    assert_eq!(say(&mut db, "プリンは好き？").act, Act::Clarify);
    assert_eq!(say(&mut db, "紅茶は好き？").evidence, tea);
    db.check().unwrap();
    db.backup().unwrap();
    drop(db);
    let mut copy = Store::open_v2(&Store::recover(&root).unwrap()).unwrap();
    assert_eq!(say(&mut copy, "紅茶は好き？").evidence, tea);
    assert_eq!(say(&mut copy, "プリンは好き？").act, Act::Clarify);
}
#[test]
fn only_current_claim_can_answer_current_question() {
    let mut db = Store::open_v2(&path()).unwrap();
    say(&mut db, "私は杏仁豆腐が好きです");
    let old = say(&mut db, "杏仁豆腐は好き？");
    assert_eq!(old.act, Act::Recall);
    say(&mut db, "今は杏仁豆腐が苦手");
    let past = say(&mut db, "以前は杏仁豆腐が好きだった？");
    let current = say(&mut db, "杏仁豆腐は好き？");
    assert_eq!(past.act, Act::RecallPast);
    assert_eq!(old.evidence, past.evidence);
    assert_ne!(past.evidence, current.evidence);
    assert!(current.reply.contains("苦手"));
    let key = db.switch(Room::Nemu).unwrap();
    db.context(&key, &past).unwrap();
    db.context(&key, &current).unwrap();
    assert!(db.context(&key, &old).is_err());
    let mut forget = command(&db, "forget", "");
    forget.target = current.evidence[0].clone();
    db.apply(&forget).unwrap();
    assert_eq!(say(&mut db, "杏仁豆腐は好き？").act, Act::Clarify);
    assert_eq!(
        say(&mut db, "前は杏仁豆腐が好きだった？").evidence,
        old.evidence
    );
}
#[test]
fn abstention_secrets_and_explicit_pin() {
    let root = path();
    let mut db = Store::open_v2(&root).unwrap();
    for s in [
        "内緒。紅茶が好き",
        "秘密。覚えて：鍵",
        "保存しないで。プリンが好き",
        "「プリンが好き」",
        "もし紅茶が好きなら",
        "ネムはプリンが好き",
        "プリンが好きかも",
        "プリンが好きではない",
        "自由な会話",
    ] {
        assert!(say(&mut db, s).history.is_empty());
    }
    let mut secret = command(&db, "say", "覚えて：紅茶");
    secret.secret = true;
    assert!(db.apply(&secret).unwrap().history.is_empty());
    let key = db.switch(Room::Nemu).unwrap();
    assert!(db.conversation(&key).unwrap().is_empty());
    assert!(say(&mut db, "覚えて：架空の水槽").history[0].pinned);
    drop(db);
    let db = Store::open_v2(&root).unwrap();
    assert_eq!(db.snapshot(Room::Nemu).unwrap().history.len(), 1);
}
#[test]
fn diagnostics_are_bounded_redacted_and_scoped() {
    let mut db = Store::open_v2(&path()).unwrap();
    let pre = db.start_inspection(Room::Nemu).unwrap();
    let v = say(&mut db, "紅茶もプリンも好き");
    let key = db.switch(Room::Nemu).unwrap();
    let report = serde_json::to_value(db.inspect(&key, &v, pre, "say").unwrap()).unwrap();
    assert_eq!(report["changes"].as_array().unwrap().len(), 2);
    assert!(!report.to_string().contains("紅茶"));
    let pre = db.start_inspection(Room::Nemu).unwrap();
    let hits = db
        .lookup(&key, Room::Nemu, "おやつ", Filter::default())
        .unwrap();
    assert_eq!(hits.len(), 1);
    let report = serde_json::to_value(db.inspect(&key, &v, pre, "search").unwrap()).unwrap();
    assert!(report["decisions"]
        .as_array()
        .unwrap()
        .iter()
        .any(|x| x["selected"] == true && x["id"].as_str() == Some(hits[0].id.as_str())));
    assert_eq!(report["adopted"].as_array().unwrap().len(), 0);
    let pre = db.start_inspection(Room::Nemu).unwrap();
    let other = db.switch(Room::Nelka).unwrap();
    let view = db.snapshot(Room::Nelka).unwrap();
    assert!(db.inspect(&other, &view, pre, "view").is_err());
    let mut query = command(&db, "say", "紅茶は好き？");
    for r in [Room::Group, Room::Nelka] {
        query.room = r;
        assert_eq!(db.apply(&query).unwrap().act, Act::Clarify);
    }
}

#[test]
fn verification_result_is_independent_of_the_conversation_decision() {
    let mut db = Store::open_v2(&path()).unwrap();
    let apply = |db: &mut Store, action: &str| {
        let cmd = command(db, action, "");
        db.apply(&cmd).unwrap()
    };
    let pending = apply(&mut db, "verify");
    assert_eq!((pending.act, pending.verified), (Act::Clarify, 0));
    for day in 1..=3 {
        let v = say(&mut db, "テスト落ちた");
        if day == 3 {
            assert_eq!(v.act, Act::OfferPair);
        }
        say(&mut db, "一緒に調べよう");
        say(&mut db, "二人で調べた。直ったね");
        if day < 3 {
            apply(&mut db, "next");
        }
    }
    let pass = apply(&mut db, "verify");
    let retry = apply(&mut db, "verify");
    assert_eq!((pass.act, retry.act), (Act::Recorded, Act::Unchanged));
    assert_eq!(
        (retry.support, retry.closeness, retry.verified),
        (0.8, 0.358, 1)
    );
    assert_eq!(pass.history.len(), retry.history.len());
    assert_eq!(db.person(Room::Nemu).unwrap().successes, 1);
    say(&mut db, "今日は自分で");
    assert_eq!(say(&mut db, "また落ちた").act, Act::Wait);
    apply(&mut db, "next");
    let offer = say(&mut db, "また落ちた");
    assert_eq!((offer.act, offer.evidence.len()), (Act::OfferPair, 3));
    let mut fix = command(&db, "correct", "");
    fix.target = offer.evidence[0].clone();
    let after = db.apply(&fix).unwrap();
    assert_eq!(
        (after.support, after.closeness, after.verified),
        (0.75, 0.324, 1)
    );
    assert_eq!(db.person(Room::Nemu).unwrap().successes, 0);
    assert_eq!(
        say(&mut db, "また落ちた").evidence,
        offer.evidence[1..].to_vec()
    );
    db.check().unwrap();
}
#[test]
fn previous_like_of_the_same_object_never_replaces_the_current_head() {
    let root = path();
    let mut db = Store::open_v2(&root).unwrap();
    say(&mut db, "今は珈琲が苦手");
    let current = say(&mut db, "珈琲は好き？");
    say(&mut db, "以前は珈琲が好き");
    let old = say(&mut db, "以前は珈琲が好きだった？");
    assert_eq!(old.act, Act::RecallPast);
    assert_ne!(old.evidence, current.evidence);
    assert!(current.reply.contains("苦手"));
    let mut erase = command(&db, "forget", "");
    erase.target = old.evidence[0].clone();
    db.apply(&erase).unwrap();
    drop(db);
    let mut db = Store::open_v2(&root).unwrap();
    assert_eq!(say(&mut db, "珈琲は好き？").evidence, current.evidence);
    assert_eq!(say(&mut db, "以前は珈琲が好きだった？").act, Act::Clarify);
    db.check().unwrap();
}

#[test]
fn ambiguous_past_requires_clarification_without_changing_today() {
    let mut db = Store::open_v2(&path()).unwrap();
    say(&mut db, "紅茶が好き");
    let today = say(&mut db, "紅茶は好き？");
    say(&mut db, "以前は紅茶が好き");
    let other = say(&mut db, "以前は紅茶が苦手");
    let conflict = say(&mut db, "前は紅茶が好きだった？");
    assert_eq!(conflict.act, Act::Clarify);
    assert!(conflict.evidence.is_empty());
    assert_eq!(say(&mut db, "紅茶は好き？").evidence, today.evidence);
    let mut revoke = command(&db, "correct_pref", "");
    revoke.target = other.history[0].id.clone();
    db.apply(&revoke).unwrap();
    let earlier = say(&mut db, "以前は紅茶が好きだった？");
    assert_eq!(earlier.act, Act::RecallPast);
    assert!(earlier.reply.contains("好き"));
    assert_eq!(say(&mut db, "紅茶は好き？").evidence, today.evidence);
    db.check().unwrap();
}
