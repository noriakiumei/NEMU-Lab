use nemu_experience::*;
fn new_store() -> (std::path::PathBuf, Store) {
    let path = std::env::temp_dir().join(format!("nemu-goals-{}", new_id().unwrap()));
    let db = Store::open(&path).unwrap();
    (path, db)
}
fn say(db: &mut Store, text: &str) -> View {
    db.apply(&Command {
        room: Room::Nemu,
        request: new_id().unwrap(),
        text: text.into(),
        action: "say".into(),
        target: String::new(),
        epoch: db.epoch().unwrap(),
        secret: false,
    })
    .unwrap()
}
#[test]
fn goals_are_bounded_and_replayed_only_from_current_sources() {
    let (path, mut db) = new_store();
    db.tick(0, 0).unwrap();
    db.commit_life("one", &[(0, "dev_pause")], &[]).unwrap();
    let world = db.person(Room::World).unwrap();
    say(&mut db, "一緒に調べよう");
    say(&mut db, "明日発表");
    assert_eq!(
        db.person(Room::World).unwrap().resume_priority(0),
        world.resume_priority(0)
    );
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let key = db.switch(Room::Nemu).unwrap();
    let goals = db.goals(&key).unwrap();
    assert_eq!(goals.len(), 3);
    assert!(goals.windows(2).all(|g| g[0].priority >= g[1].priority));
    let group = db.switch(Room::Group).unwrap();
    assert!(db.goals(&group).unwrap().is_empty());
    assert!(db.goals(&key).is_err());
    say(&mut db, "発表は中止");
    let v = say(&mut db, "自分で解決");
    assert_eq!((v.a, v.b, v.verified), (0, 0, 0));
    let key = db.switch(Room::Nemu).unwrap();
    assert_eq!(db.goals(&key).unwrap().len(), 1);
    db.tick(22 * HOUR, 0).unwrap();
    let p = db.person(Room::World).unwrap();
    assert!(p.resume_priority(22 * HOUR).unwrap() > 0.55);
    assert!(p.development_bias(22 * HOUR, 0.) > 0.);
    assert_eq!(p.resume_priority(DAY), None);
    db.commit_life("two", &[(22 * HOUR, "choose_dev")], &[])
        .unwrap();
    assert!(db.goals(&key).unwrap().is_empty());
    assert_eq!(db.person(Room::World).unwrap().skill(), 0.5);
    db.check().unwrap();
}
#[test]
fn every_fifth_free_choice_preserves_existing_scores() {
    let mut p = Personality::default();
    for i in 0..20 {
        if i % 5 == 4 {
            assert_eq!(p.development_bias(i * DAY, 1.), 0.);
        }
        p.event("choose_dev", i * DAY);
        p.event("dev_end", i * DAY + HOUR);
    }
    assert!(p.development_bias(20 * DAY, 0.) > 0.);
    assert!(p.interest(20 * DAY) > 0.9);
    assert_eq!(p.skill(), 0.5);
    assert_eq!(goal_priority(0., 0., 0., 0., 1.), 0.);
    assert!((goal_priority(1., 1., 1., 1., 0.) - 1.).abs() < 0.0001);
}
#[test]
fn one_case_one_axis_and_no_inferred_success() {
    let (_, mut db) = new_store();
    say(&mut db, "テスト落ちた");
    say(&mut db, "一緒に調べよう");
    say(&mut db, "一緒に確認した");
    let v = say(&mut db, "まだ未解決");
    assert_eq!((v.a, v.verified), (0, 0));
    say(&mut db, "約束を守った");
    let before = db.person(Room::Nemu).unwrap().relationship;
    say(&mut db, "約束を守った");
    assert_eq!(before, db.person(Room::Nemu).unwrap().relationship);
    assert_eq!(say(&mut db, "自分で解決").act, Act::Clarify);
    assert_eq!(say(&mut db, "直ったね").a, 1);
    assert_eq!(db.person(Room::Nemu).unwrap().skill(), 0.5);
}
#[test]
fn repeated_explicit_boundary_events_suppress_initiation() {
    let mut p = Personality::default();
    assert!(p.safe_to_initiate());
    for d in 0..10 {
        p.event("boundary", d * DAY)
    }
    assert!(!p.safe_to_initiate());
    for d in 11..25 {
        p.event("repair", d * DAY)
    }
    assert!(p.safe_to_initiate());
}
