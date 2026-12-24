//! 出典・ID・原文で判定する。テストの正解を検索結果から生成しない。
use nemu_experience::*;
use std::collections::BTreeSet;
fn path() -> std::path::PathBuf {
    std::env::temp_dir().join(format!("nemu-ja-{}", new_id().unwrap()))
}
fn send(db: &mut Store, action: &str, text: &str, target: &str) -> View {
    let cmd = Command {
        request: new_id().unwrap(),
        room: Room::Nemu,
        epoch: db.epoch().unwrap(),
        action: action.into(),
        text: text.into(),
        target: target.into(),
        secret: false,
    };
    db.apply(&cmd).unwrap()
}
fn hit(db: &mut Store, q: &str, origin: Option<&str>) -> Vec<Note> {
    let key = db.switch(Room::Nemu).unwrap();
    db.lookup(
        &key,
        Room::Nemu,
        q,
        Filter {
            origin,
            ..Filter::default()
        },
    )
    .unwrap()
}
fn ids(notes: &[Note]) -> BTreeSet<String> {
    notes.iter().map(|n| n.id.clone()).collect()
}
#[test]
fn kana_boundaries_and_compounds() {
    let mut db = Store::open(&path()).unwrap();
    let cases: &[(&str, &[&str], &[&str])] = &[
        (
            "プリン",
            &[
                "プリンと紅茶",
                "焼きプリン",
                "カスタードプリン",
                "プリンアラモード",
                "チョコレートプリン",
                "プリントのあとにプリン",
            ],
            &[
                "宿題のプリント",
                "プリンター",
                "スプリント",
                "プリンセス",
                "スプリング",
                "ブログ",
            ],
        ),
        (
            "ﾌﾟﾘﾝ",
            &[
                "ぷりんが好き",
                "ﾌﾟﾘﾝｹｰｷ",
                "プリン・パフェ",
                "ミルクプリンパフェ",
            ],
            &["ﾌﾟﾘﾝﾄ", "すぷりんと", "プリンセス"],
        ),
        (
            "プリント",
            &["配られたプリント", "プリントアウト"],
            &["プリンと", "チョコプリンと紅茶", "スプリント"],
        ),
        (
            "ログ",
            &["ログを読む", "エラーログ", "チャットログ", "ログファイル"],
            &["ブログ", "カタログ", "ログイン", "アナログ"],
        ),
        (
            "テスト",
            &[
                "テストの結果",
                "ユニットテスト",
                "テストコード",
                "ゲームテスト",
            ],
            &["コンテスト", "テストロン"],
        ),
        (
            "バグ",
            &["バグレポート", "別の不具合"],
            &["デバッグ", "バグパイプ"],
        ),
        ("不具合", &["バグの修正", "不具合を確認"], &["バグパイプ"]),
        (
            "徹夜",
            &["朝まで作業した", "朝まで開発していた"],
            &["朝まで作業していない", "早起きして朝まで開発"],
        ),
        (
            "おやつ",
            &[
                "おやつの時間",
                "プリンを食べた",
                "ショートケーキ",
                "クッキー",
                "アイスクリーム",
                "お八つ",
            ],
            &["印刷用プリント", "スプリント", "プリンター"],
        ),
        (
            "プリン",
            &["プリンが好き"],
            &["おやつ", "ケーキ", "クッキー"],
        ),
        ("プリンと", &["プリンと紅茶"], &["プリントを配った"]),
    ];
    for (i, &(q, yes, no)) in cases.iter().enumerate() {
        let day = i as i64;
        let lines = [yes, no].concat();
        let saved = db.quality_day(day, &lines).unwrap();
        let key = db.switch(Room::Nemu).unwrap();
        let notes = db
            .lookup(
                &key,
                Room::Nemu,
                q,
                Filter {
                    since: Some(day * DAY),
                    until: Some((day + 1) * DAY),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            ids(&notes),
            saved[..yes.len()].iter().cloned().collect(),
            "query={q}, hits={notes:?}"
        );
    }
    db.check().unwrap();
}
#[test]
fn diary_is_searchable_but_never_evidence_for_a_user_preference() {
    let dir = path();
    let mut db = Store::open(&dir).unwrap();
    let diary = [
        (0, "本人は宿題のプリントだと思ってる。".into()),
        (0, "焼きプリンを食べた".into()),
    ];
    db.commit_life("synthetic", &[], &diary).unwrap();
    let saved = db.snapshot(Room::Nemu).unwrap().history;
    assert_eq!(saved.len(), 2);
    assert!(saved.iter().all(|n| n.origin == "SIM" && n.kind == "diary"));
    let food = saved.iter().find(|n| n.text == diary[1].1).unwrap();
    let paper = saved.iter().find(|n| n.text == diary[0].1).unwrap();
    assert_ne!(food.id, paper.id);
    assert!(send(&mut db, "say", "プリンは好き？", "")
        .reply
        .contains("まだ"));
    let v = send(&mut db, "say", "プリンが好き", "");
    let pref = v
        .history
        .iter()
        .find(|n| n.kind == "pref_like" && n.origin == "USER")
        .unwrap();
    assert!(send(&mut db, "say", "プリンは好き？", "")
        .reply
        .contains("好きって"));
    for q in ["プリン", "おやつ"] {
        assert_eq!(
            ids(&hit(&mut db, q, None)),
            BTreeSet::from([pref.id.clone(), food.id.clone()])
        );
        assert_eq!(
            ids(&hit(&mut db, q, Some("SIM"))),
            BTreeSet::from([food.id.clone()])
        );
        assert_eq!(
            ids(&hit(&mut db, q, Some("USER"))),
            BTreeSet::from([pref.id.clone()])
        );
    }
    for room in [Room::Nelka, Room::Group] {
        let session = db.switch(room).unwrap();
        assert!(db
            .lookup(&session, room, "おやつ", Filter::default())
            .unwrap()
            .is_empty());
    }
    send(&mut db, "forget", "", &pref.id);
    drop(db);
    let mut db = Store::open(&dir).unwrap();
    db.commit_life("synthetic", &[], &diary).unwrap();
    assert_eq!(ids(&db.snapshot(Room::Nemu).unwrap().history), ids(&saved));
    assert_eq!(
        ids(&hit(&mut db, "プリント", None)),
        BTreeSet::from([paper.id.clone()])
    );
    assert_eq!(
        ids(&hit(&mut db, "おやつ", None)),
        BTreeSet::from([food.id.clone()])
    );
    assert!(hit(&mut db, "プリン", Some("USER")).is_empty());
    assert!(send(&mut db, "say", "プリンは好き？", "")
        .reply
        .contains("まだ"));
    assert_eq!(
        send(&mut db, "say", "プリン覚えてる？", "").act,
        Act::Clarify
    );
    db.check().unwrap();
}
