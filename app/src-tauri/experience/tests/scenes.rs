//! 設計19.2。発言の字面ではなく、同一の架空入力を与えたときの根拠と状態を検査する。
use nemu_experience::*;

fn store() -> Store {
    let path = std::env::temp_dir().join(format!("NEMU-scene-{}", new_id().unwrap()));
    Store::open(&path).unwrap()
}

fn send(db: &mut Store, action: &str, text: &str) -> View {
    let c = Command {
        request: new_id().unwrap(),
        room: Room::Nemu,
        epoch: db.epoch().unwrap(),
        action: action.into(),
        text: text.into(),
        target: String::new(),
        secret: false,
    };
    db.apply(&c).unwrap()
}
fn say(db: &mut Store, text: &str) -> View {
    send(db, "say", text)
}

#[test]
fn first_meeting_praise_disagreement_and_stop() {
    let mut db = store();
    let initial = db.person(Room::Nemu).unwrap();
    assert_eq!(
        (initial.relationship[1], initial.relationship[6]),
        (0.25, 0.70)
    );
    assert!(db.snapshot(Room::Nemu).unwrap().history.is_empty());
    let v = say(&mut db, "こんにちは");
    assert!(v.evidence.is_empty());
    say(&mut db, "やるね");
    let p = db.person(Room::Nemu).unwrap();
    assert_eq!(p.mood.emotions[0], 0.2);
    assert_eq!(p.mood.emotions[5], 0.1);
    assert_eq!(p.skill(), 0.5);
    say(&mut db, "テスト省こう");
    let p = db.person(Room::Nemu).unwrap();
    assert_eq!(p.mood.emotions[1], 0.);
    assert_eq!(p.relationship, initial.relationship);
    send(&mut db, "next", "");
    assert_eq!(say(&mut db, "勝手に進めないで").act, Act::Wait);
    let p = db.person(Room::Nemu).unwrap();
    assert!((p.mood.emotions[5] - 0.21).abs() < 0.001);
    assert!((p.mood.emotions[2] - 0.33).abs() < 0.001);
    assert_eq!(p.relationship, initial.relationship);
    assert_eq!(say(&mut db, "また落ちた").act, Act::Wait);
}

#[test]
fn failure_absence_and_no_unearned_skill() {
    let mut db = store();
    say(&mut db, "大きな失敗だった");
    let p = db.person(Room::Nemu).unwrap();
    assert_eq!(p.skill(), 0.4);
    assert_eq!(p.mood.emotions[5], 0.35);
    for _ in 0..7 {
        send(&mut db, "next", "");
    }
    let after = db.person(Room::Nemu).unwrap();
    assert_eq!(after.relationship, p.relationship);
    assert_eq!(after.mood.emotions, [0.; 8]);
    assert_eq!((after.mood.pleasure, after.mood.activation), (0., 0.));
    say(&mut db, "テスト落ちた");
    say(&mut db, "一緒に調べよう");
    say(&mut db, "直ったね");
    let v = send(&mut db, "verify", "");
    assert_eq!((v.a, v.b, v.verified), (0, 0, 1));
    assert_eq!(db.person(Room::Nemu).unwrap().skill(), 0.4);
}

#[test]
fn recall_five_times_is_one_experience() {
    let mut db = store();
    say(&mut db, "一緒に調べよう");
    say(&mut db, "二人で調べた。直ったね");
    let v = send(&mut db, "verify", "");
    let id = v
        .history
        .iter()
        .find(|n| n.kind == "participated")
        .unwrap()
        .id
        .clone();
    let key = db.switch(Room::Nemu).unwrap();
    for _ in 0..5 {
        let hits = db
            .lookup(
                &key,
                Room::Nemu,
                "一緒に調べた",
                Filter {
                    origin: Some("USER"),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, id);
        db.observe(&key, &new_id().unwrap(), std::slice::from_ref(&id), false)
            .unwrap();
    }
    db.observe(&key, "confirmed", std::slice::from_ref(&id), true)
        .unwrap();
    let v = db.snapshot(Room::Nemu).unwrap();
    assert_eq!((v.a, v.b, v.support), (1, 0, 2. / 3.));
    assert_eq!(db.counts(&key, &id).unwrap(), (5, 1));
}

#[test]
fn late_plans_and_protected_conversation() {
    let mut db = store();
    say(&mut db, "明日発表");
    send(&mut db, "next", "");
    let n = db.snapshot(Room::Nemu).unwrap().history.len();
    say(&mut db, "内緒、架空の合図");
    assert_eq!(n, db.snapshot(Room::Nemu).unwrap().history.len());
    send(&mut db, "next", "");
    db.dream(Room::Nemu).unwrap();
    assert!(!say(&mut db, "おはよう").reply.contains("発表"));
    for room in [Room::Nemu, Room::Nelka, Room::Group] {
        let key = db.switch(room).unwrap();
        assert!(db
            .lookup(&key, room, "合図", Filter::default())
            .unwrap()
            .is_empty());
    }
}

#[test]
fn both_procedures_are_compared_before_changing_habit() {
    let mut db = store();
    for i in 0..5 {
        say(
            &mut db,
            if i == 0 {
                "再現から失敗"
            } else {
                "再現から成功"
            },
        );
        if i < 4 {
            say(
                &mut db,
                if i == 0 {
                    "ログから成功"
                } else {
                    "ログから失敗"
                },
            );
        }
        send(&mut db, "next", "");
    }
    let now = db.time().unwrap();
    assert_eq!(db.person(Room::Nemu).unwrap().habit(now), "最小再現");
    let v = say(&mut db, "テスト落ちた");
    assert_eq!(v.act, Act::AskForLog);
    assert!(v.reply.contains("最小"));
    assert!(db.person(Room::Nelka).unwrap().habit(now) == "ログ");
}

#[test]
fn failed_attempts_do_not_bias_later_search() {
    let mut db = store();
    db.quality_base(400).unwrap();
    db.quality_base(400).unwrap();
    let a = db
        .quality_day(
            4,
            &["朝まで作業した", "朝まで作業していない", "好きじゃなかった"],
        )
        .unwrap();
    let b = db
        .quality_day(
            4,
            &["朝まで作業した", "朝まで作業していない", "好きじゃなかった"],
        )
        .unwrap();
    assert_eq!(a, b);
    let key = db.switch(Room::Nemu).unwrap();
    let filter = || Filter {
        since: Some(4 * DAY),
        until: Some(5 * DAY),
        ..Default::default()
    };
    let v = db.lookup(&key, Room::Nemu, "徹夜", filter()).unwrap();
    assert_eq!(v.len(), 1);
    assert_eq!(v[0].id, a[0]);
    assert!(db
        .lookup(&key, Room::Nemu, "好き", filter())
        .unwrap()
        .is_empty());
    db.check().unwrap();
}
