#![cfg(feature = "mock-sync")]
use nemu_experience::{
    mock_sync::{Change, MockServer},
    new_id, Room, Store,
};
fn replica() -> Store {
    Store::open(&std::env::temp_dir().join(new_id().unwrap())).unwrap()
}
#[test]
fn offline_delete_wins_and_old_main_loses() {
    let mut server = MockServer::default();
    server.online = true;
    let mut left = replica();
    let mut right = replica();
    let term = server.elect(1);
    let op = Change {
        op: 1,
        key: 12,
        base: 0,
        revision: 1,
        room: Room::Nemu,
        text: Some("テスト専用".into()),
        term,
    };
    let seq = server.push(1, 0, op.clone()).unwrap();
    assert_eq!(server.push(1, 0, op.clone()).unwrap(), seq);
    server.pull(&mut left).unwrap();
    server.pull(&mut right).unwrap();
    server.pull(&mut right).unwrap();
    assert_eq!(right.snapshot(Room::Nemu).unwrap().history.len(), 1);
    assert!(left.snapshot(Room::Group).unwrap().history.is_empty());
    server.online = false;
    let edit = Change {
        op: 3,
        text: Some("オフラインの編集".into()),
        base: 1,
        revision: 2,
        ..op.clone()
    };
    assert!(server.push(2, seq, edit.clone()).is_err());
    assert!(server.pull(&mut left).is_err());
    server.online = true;
    server
        .push(
            1,
            seq,
            Change {
                op: 2,
                text: None,
                ..op.clone()
            },
        )
        .unwrap();
    assert!(server.push(2, seq, edit.clone()).is_err());
    for db in [&mut left, &mut right] {
        server.pull(db).unwrap();
        assert!(db.snapshot(Room::Nemu).unwrap().history.is_empty());
        db.check().unwrap();
    }
    let new_term = server.elect(2);
    assert!(server.can_advance(2, new_term));
    assert!(!server.can_advance(1, term));
    assert!(server
        .push(
            1,
            seq,
            Change {
                op: 4,
                key: 22,
                room: Room::World,
                ..op
            }
        )
        .is_err());
    server.reset_floor();
    assert_eq!(server.push(2, seq, edit).unwrap_err(), "reseed");
}
