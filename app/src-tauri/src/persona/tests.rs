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
    listen(db, place, text, false, BodySignals::default()).unwrap()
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
fn a_secret_is_not_learned_even_when_said_afterwards() {
    let temp = Temp::new("secret");
    let mut db = temp.open();
    let texts = |db: &Store| -> Vec<String> { db.listing(Place::Nemu, 50).unwrap().into_iter().map(|n| n.note.text).collect() };
    say(&mut db, Place::Nemu, "猫が苦手");
    say(&mut db, Place::Nemu, "ないしょだけど、プリンが苦手");
    // 内緒の話の続きは、印がなくても覚えない
    listen(&mut db, Place::Nemu, "ケーキも苦手", true, BodySignals::default()).unwrap();
    let kept = texts(&db);
    assert_eq!(kept, ["猫が苦手"]);
    // あとから言われたら、すぐ前の話しかけで増えたものだけを消す（予定も。後ろが同じ古い記憶は残す）
    for line in ["黒猫が苦手", "明日発表なんだ"] {
        let (last, _) = say(&mut db, Place::Nemu, line);
        assert!(texts(&db).len() > kept.len(), "{line}");
        unsay(&mut db, &last).unwrap();
        assert_eq!(texts(&db), kept, "{line}");
    }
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

/// 全件の検査のあいだも、会話の処理が鍵を取れる。検査中に忘れたことは、公開したバックアップに残らない
#[test]
fn talking_goes_on_while_a_backup_is_checked() {
    let temp = Temp::new("backup");
    *ENGINE.lock().unwrap() = Some(open(temp.0.clone(), false));
    let tell = |text: &str| attempt(|_, db| listen(db, Place::Nemu, text, false, BodySignals::default())).expect("会話の処理ができない");
    tell("紅茶が好き");
    let mut checks = 0;
    let done = back_up(
        |db| db.stage_backup().map(Some),
        |job| {
            checks += 1;
            // ここで鍵が空いていなければ、会話は検査が終わるまで待たされる
            assert!(ENGINE.try_lock().is_ok(), "検査のあいだ、鍵をかけたままになっている");
            tell("今日はいい天気だね");
            if checks == 1 {
                tell("プリンが好き");
                let forgotten = attempt(|_, db| {
                    let id = db.listing(Place::Nemu, 50)?.into_iter().find(|n| n.note.text == "紅茶が好き").ok_or("ない")?.note.id;
                    let c = command(db, Place::Nemu, "forget", "", &id)?;
                    db.apply(&c)
                });
                assert!(forgotten.is_some());
            }
            job.verify()
        },
    );
    assert_eq!(done, Ok(()));
    assert_eq!(checks, 2, "検査中に消したので、1 回だけ取り直す");
    // アプリと同じように閉じてから、バックアップに戻す
    *ENGINE.lock().unwrap() = None;
    let restored = Store::open_durable(&temp.0, true).unwrap();
    let texts: Vec<String> = restored.listing(Place::Nemu, 50).unwrap().into_iter().map(|n| n.note.text).collect();
    assert!(texts.iter().any(|t| t == "プリンが好き") && texts.iter().all(|t| t != "紅茶が好き"), "{texts:?}");
}

/// まだ言い終わったと決まっていないことばでも、思い出すことは同じになる。決まるまでは何も覚えない（決定 071）
#[test]
fn words_not_finished_yet_recall_the_same_and_leave_nothing() {
    let temp = Temp::new("ahead");
    let mut db = temp.open();
    say(&mut db, Place::Nemu, "プリンが大好きなんだ！");
    let count = |db: &Store| db.listing(Place::Nemu, 200).unwrap().len();
    for text in ["おやつにプリン買ってきた", "今日は自分でやる", "ラーメンが大好きなんだ！"] {
        // 前のことばを `say` で覚えた分は数えない
        let before = count(&db);
        let ahead = foresee(&mut db, Place::Nemu, text).unwrap();
        assert_eq!(count(&db), before, "{text}");
        let early = told(&db, &ahead, None);
        if text != "ラーメンが大好きなんだ！" {
            assert!(!early.is_empty(), "{text}");
            let (turn, _) = say(&mut db, Place::Nemu, text);
            assert_eq!(told(&db, &turn, None), early, "{text}");
        }
    }
}
