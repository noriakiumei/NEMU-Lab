use nemu_experience::*;
fn open() -> (std::path::PathBuf, Store) {
    let root = std::env::temp_dir().join(format!("NEMU-intent-{}", new_id().unwrap()));
    let db = Store::open(&root).unwrap();
    (root, db)
}
fn send(db: &mut Store, text: &str) -> (String, View) {
    let request = new_id().unwrap();
    let action = match text {
        "next" | "hour" => text,
        _ => "say",
    };
    let cmd = Command {
        room: Room::Nemu,
        action: action.into(),
        text: text.into(),
        target: String::new(),
        request: request.clone(),
        epoch: db.epoch().unwrap(),
        secret: false,
    };
    (request, db.apply(&cmd).unwrap())
}
fn due(db: &mut Store) -> String {
    let id = send(db, "明日発表").1.history[0].id.clone();
    assert_ne!(send(db, "こんにちは").1.act, Act::FollowUp);
    send(db, "next");
    id
}
#[test]
fn only_display_ack_completes_a_plan() {
    let (_, mut db) = open();
    let id = due(&mut db);
    let (request, v) = send(&mut db, "ただいま");
    assert_eq!(v.act, Act::FollowUp);
    assert_eq!(v.evidence, std::slice::from_ref(&id));
    let s = db.switch(Room::Nemu).unwrap();
    assert_eq!(db.plan_status(&s, &id).unwrap(), "claimed");
    db.context(&s, &v).unwrap();
    for _ in 0..2 {
        db.displayed(&s, &request).unwrap()
    }
    assert_eq!(db.plan_status(&s, &id).unwrap(), "done");
    assert!(db.context(&s, &v).is_err());
    assert_ne!(send(&mut db, "今日の予定は？").1.act, Act::FollowUp);
}
#[test]
fn uncertain_delivery_never_repeats_after_restart() {
    let (root, mut db) = open();
    let id = due(&mut db);
    let (request, _) = send(&mut db, "おはよう");
    drop(db);
    let mut db = Store::open(&root).unwrap();
    send(&mut db, "hour");
    assert_ne!(send(&mut db, "こんにちは").1.act, Act::FollowUp);
    let s = db.switch(Room::Nemu).unwrap();
    assert!(db.displayed(&s, &request).is_err());
    send(&mut db, "next");
    db.dream(Room::Nemu).unwrap();
    assert_eq!(db.plan_status(&s, &id).unwrap(), "expired");
}
#[test]
fn one_confirmed_non_render_retry_and_no_cross_room_ack() {
    let (_, mut db) = open();
    let id = due(&mut db);
    for _ in 0..2 {
        let (req, v) = send(&mut db, "こんにちは");
        assert_eq!(v.act, Act::FollowUp);
        let group = db.switch(Room::Group).unwrap();
        assert!(db.displayed(&group, &req).is_err());
        let key = db.switch(Room::Nemu).unwrap();
        db.not_rendered(&key, &req).unwrap();
        assert!(db.displayed(&key, &req).is_err());
    }
    assert_ne!(send(&mut db, "おはよう").1.act, Act::FollowUp);
    let key = db.switch(Room::Nemu).unwrap();
    assert_eq!(db.plan_status(&key, &id).unwrap(), "stopped");
}
#[test]
fn cancelled_before_ack_does_not_return() {
    let (_, mut db) = open();
    let id = due(&mut db);
    let (req, v) = send(&mut db, "こんにちは");
    send(&mut db, "発表は中止");
    let key = db.switch(Room::Nemu).unwrap();
    assert!(db.displayed(&key, &req).is_err());
    assert!(db.context(&key, &v).is_err());
    assert_eq!(db.plan_status(&key, &id).unwrap(), "cancelled");
    db.check().unwrap();
}
#[test]
fn removing_allow_does_not_revive_old_refusal() {
    let (_, mut db) = open();
    send(&mut db, "今後も自分で");
    let v = send(&mut db, "また誘って").1;
    let cmd = Command {
        request: new_id().unwrap(),
        room: Room::Nemu,
        action: "forget".into(),
        target: v.history[0].id.clone(),
        text: String::new(),
        secret: false,
        epoch: v.epoch,
    };
    db.apply(&cmd).unwrap();
    assert_eq!(send(&mut db, "テスト落ちた").1.act, Act::AskForLog);
}
