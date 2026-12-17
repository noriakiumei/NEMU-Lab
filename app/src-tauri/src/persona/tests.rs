//! 架空のことばと一時フォルダだけで確かめる（外の AI・使う人の記憶は使わない）
use super::*;

struct Temp(PathBuf);
impl Temp {
    fn new(name: &str) -> Temp {
        Temp(std::env::temp_dir().join(format!("nemu-persona-{name}-{}", new_id().unwrap())))
    }
    fn open(&self) -> Store {
        Store::open_durable(&self.0, false).unwrap()
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn say(db: &mut Store, place: Place, text: &str) -> (Turn, Option<ActionIntent>) {
    listen(db, place, text, BodySignals::default()).unwrap()
}

fn act(db: &mut Store, action: &str) {
    let c = command(db, Place::Nemu, action, "", "").unwrap();
    db.apply(&c).unwrap();
}

fn told(db: &Store, turn: &Turn, intent: Option<&ActionIntent>) -> String {
    let notes: Vec<&Note> = turn.notes.iter().collect();
    inner_text(&db.person(turn.place).unwrap(), &notes, turn.hint.as_deref(), intent, db.time().unwrap())
}

#[test]
fn an_ordinary_first_chat_adds_nothing() {
    let temp = Temp::new("plain");
    let mut db = temp.open();
    let (turn, intent) = say(&mut db, Place::Nemu, "今日はいい天気だね");
    assert_eq!(told(&db, &turn, intent.as_ref()), "");
    assert!(db.listing(Place::Nemu, 10).unwrap().is_empty());
}

#[test]
fn what_you_said_comes_back_in_the_same_room_only() {
    let temp = Temp::new("rooms");
    let mut db = temp.open();
    let (turn, _) = say(&mut db, Place::Nemu, "プリンが大好きなんだ！");
    assert!(turn.notes.is_empty(), "たったいま言ったことは、思い出したことにしない");
    say(&mut db, Place::Nemu, "合言葉はすずらん便って覚えておいて");
    let (turn, _) = say(&mut db, Place::Nemu, "おやつにプリン買ってきた");
    let text = told(&db, &turn, None);
    assert!(text.contains("プリンが好き") && text.contains("思い出したこと"), "{text}");
    for place in [Place::Nelka, Place::Group] {
        let (turn, _) = say(&mut db, place, "おやつにプリン買ってきた");
        assert!(turn.notes.is_empty());
    }
    // 内緒の話は、何も残さず手がかりにもしない
    let before = db.listing(Place::Nemu, 50).unwrap().len();
    let (turn, intent) = say(&mut db, Place::Nemu, "内緒だけどプリンが苦手");
    assert!(turn.notes.is_empty() && intent.is_none());
    assert_eq!(db.listing(Place::Nemu, 50).unwrap().len(), before);
}

#[test]
fn a_new_liking_replaces_the_old_one() {
    let temp = Temp::new("replace");
    let mut db = temp.open();
    say(&mut db, Place::Nemu, "紅茶が好き");
    say(&mut db, Place::Nemu, "紅茶が苦手");
    let (turn, _) = say(&mut db, Place::Nemu, "紅茶いれるね");
    let words: Vec<&str> = turn.notes.iter().map(|n| n.text.as_str()).collect();
    assert_eq!(words, ["紅茶が苦手"]);
    let past: Vec<bool> = db.listing(Place::Nemu, 10).unwrap().iter().map(|n| n.past).collect();
    assert_eq!(past, [false, true]);
}

#[test]
fn experience_changes_both_speech_and_intent() {
    let temp = Temp::new("grow");
    let mut db = temp.open();
    let (turn, first) = say(&mut db, Place::Nemu, "テスト落ちた");
    assert_eq!(first.unwrap().kind, nemu_experience::IntentKind::Think);
    let before = told(&db, &turn, None);
    say(&mut db, Place::Nemu, "ありがとう！");
    let (turn, _) = say(&mut db, Place::Nemu, "ところでさ");
    assert!(told(&db, &turn, None).contains("気分"), "{}", told(&db, &turn, None));
    // 別の日に 2 回、一緒に調べてうまくいく
    for _ in 0..2 {
        act(&mut db, "next");
        for line in ["テスト落ちた", "一緒に調べて", "二人で調べた。直ったね"] {
            say(&mut db, Place::Nemu, line);
        }
    }
    act(&mut db, "next");
    let (turn, intent) = say(&mut db, Place::Nemu, "テスト落ちた");
    let intent = intent.unwrap();
    assert_eq!(intent.kind, nemu_experience::IntentKind::Collaborate);
    let after = told(&db, &turn, Some(&intent));
    assert!(after.contains("一緒に原因を探りたい") && after.contains("打ち解けた"), "{after}");
    assert_ne!(before, after);
    // 行動意図を出しただけでは、経験は増えない
    let count = db.listing(Place::Nemu, 200).unwrap().len();
    say(&mut db, Place::Nemu, "ところでさ");
    assert_eq!(db.listing(Place::Nemu, 200).unwrap().len(), count);
    // 手を出さないでほしいときは、行動意図も出さない
    let (turn, intent) = say(&mut db, Place::Nemu, "今日は自分でやる");
    assert!(intent.is_none() && turn.hint.as_deref() == Some(HOLD_HINT));
}

#[test]
fn edits_and_deletions_survive_a_restart() {
    let temp = Temp::new("restart");
    let mut db = temp.open();
    for line in ["紅茶が好き", "猫の名前はミケって覚えておいて", "ありがとう"] {
        say(&mut db, Place::Nemu, line);
    }
    let id = |db: &Store, text: &str| db.listing(Place::Nemu, 50).unwrap().into_iter().find(|n| n.note.text == text).map(|n| n.note.id);
    let old = id(&db, "猫の名前はミケ").unwrap();
    assert_eq!(edit(&mut db, Place::Nemu, &old, "猫の名前はタマ").unwrap(), "猫の名前はミケ");
    // 残せない文に直そうとしたら、前のまま
    let tea = id(&db, "紅茶が好き").unwrap();
    assert!(edit(&mut db, Place::Nemu, &tea, "これは内緒").is_err());
    assert!(id(&db, "紅茶が好き").is_some());
    let c = command(&db, Place::Nemu, "forget", "", &tea).unwrap();
    db.apply(&c).unwrap();
    let mood = db.person(Place::Nemu).unwrap().mood.emotions;
    assert!(mood[0] > 0.0 || mood[5] > 0.0);
    drop(db);
    let db = temp.open();
    assert!(id(&db, "猫の名前はタマ").is_some() && id(&db, "猫の名前はミケ").is_none() && id(&db, "紅茶が好き").is_none());
    assert_eq!(db.person(Place::Nemu).unwrap().relationship.len(), 8);
    db.check().unwrap();
}

#[test]
fn life_is_read_from_what_really_changed() {
    let now = chrono::NaiveDate::from_ymd_opt(2026, 12, 9).unwrap().and_hms_opt(12, 0, 0).unwrap();
    let life = |act: &str, until: i64, main_sleep: bool| LifeNow {
        act: act.into(),
        until: now + chrono::Duration::minutes(until),
        main_sleep,
        needs: Needs { hunger: 0.0, sleepy: 0.0, dev: 50.0 },
    };
    assert_eq!(life_events(&life("sleep", 0, true), &life("dev", 60, false), now), ["woke", "choose_dev"]);
    assert_eq!(life_events(&life("dev", 30, false), &life("eat", 20, false), now), ["dev_pause"]);
    assert_eq!(life_events(&life("dev", 0, false), &life("shorts", 20, false), now), ["dev_end", "other"]);
    assert!(life_events(&life("dev", 0, false), &life("dev", 20, false), now).is_empty());
}

/// 箱庭が本当に書く状態のファイルを、ここの形で読める（箱庭の形が変わったら、ここで気づく）
#[test]
fn reads_the_state_life_writes() {
    let start = chrono::NaiveDate::from_ymd_opt(2026, 12, 9).unwrap().and_hms_opt(0, 0, 0).unwrap();
    let state = crate::life::State::new(start, 7);
    let read: LifeNow = serde_json::from_value(serde_json::to_value(&state).unwrap()).unwrap();
    assert!(!read.act.is_empty() && read.needs.dev.is_finite());
}
