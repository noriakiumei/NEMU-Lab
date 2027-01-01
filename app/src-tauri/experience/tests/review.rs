//! 設計レビューの仮説（RV）を 1 件ずつ確かめる。すべて架空のデータ。
//! 「再現した」ものは、いまの動きをそのまま書いてある（直したら、その試験を書き直す）。
use nemu_experience::*;
use std::{path::PathBuf, time::Instant};
fn root() -> PathBuf {
    std::env::temp_dir().join(format!("nemu-rv-{}", new_id().unwrap()))
}
fn run_in(db: &mut Store, room: Room, action: &str, text: &str, target: &str) -> View {
    let c = Command {
        request: new_id().unwrap(),
        room,
        epoch: db.epoch().unwrap(),
        action: action.into(),
        text: text.into(),
        target: target.into(),
        secret: false,
    };
    db.apply(&c).unwrap()
}
fn say(db: &mut Store, s: &str) -> View {
    run_in(db, Room::Nemu, "say", s, "")
}
fn next(db: &mut Store, n: usize) {
    for _ in 0..n {
        run_in(db, Room::Nemu, "next", "", "");
    }
}

/// RV-02　長いあいだの成功のあとに、失敗が続いたとき。
#[test]
fn rv02_recent_failures_against_long_success() {
    // 手順の好み（value）は、5 年の成功のあとでも反例で戻る。
    let mut p = Personality::default();
    let mut day = 0;
    for _ in 0..5 * 365 / 3 {
        p.event("repro_ok", day * DAY);
        day += 3;
    }
    let high = p.value;
    let mut weeks = 0;
    while p.value >= 0.60 && weeks < 200 {
        for _ in 0..3 {
            p.event("repro_fail", day * DAY);
            day += 2;
        }
        day += 1;
        weeks += 1;
    }
    println!(
        "RV-02 value {high} -> {} after {weeks} weeks of failure",
        p.value
    );
    assert!(high > 0.70 && p.value < 0.60 && weeks <= 12);
    // 自己像は「最近は」と言うので、失敗が続いたら戻り、成功が続いたらまた言う（#120）。
    let mut p = Personality::default();
    for i in 0..200 {
        p.event("success", i * DAY);
    }
    assert_eq!(p.self_image(), "この手のバグ、最近は割といける");
    for i in 200..204 {
        p.event("failure", i * DAY);
    }
    assert_eq!(p.self_image(), "この手のバグ、最近は割といける");
    p.event("failure", 204 * DAY);
    println!("RV-02 skill {:.3} self_image {}", p.skill(), p.self_image());
    assert_eq!(p.self_image(), "まだ決めつけないで確認する");
    for i in 205..230 {
        p.event("failure", i * DAY);
    }
    assert_eq!(p.self_image(), "まだ決めつけないで確認する");
    for i in 230..234 {
        p.event("success", i * DAY);
    }
    assert_eq!(p.self_image(), "この手のバグ、最近は割といける");
}

/// RV-03　習慣の数値で言い方が変わるとき、もとになった記録を診断でたどれる。
#[test]
fn rv03_habit_switch_is_traceable_in_diagnostics() {
    let mut db = Store::open(&root()).unwrap();
    let before = say(&mut db, "テスト落ちた");
    assert!(before.reply.starts_with("どこで落ちた"));
    say(&mut db, "自分で解決");
    for _ in 0..3 {
        next(&mut db, 1);
        say(&mut db, "再現から成功");
        say(&mut db, "ログから失敗");
    }
    next(&mut db, 31);
    let pre = db.start_inspection(Room::Nemu).unwrap();
    let after = say(&mut db, "テスト落ちた");
    assert!(after.reply.starts_with("最小の例に絞れる"));
    // 返事の根拠（evidence）は、本人に引用する記録だけ。習慣のもとは、診断でたどれる（#121）。
    assert!(after.evidence.is_empty());
    let key = db.switch(Room::Nemu).unwrap();
    let report = serde_json::to_value(db.inspect(&key, &after, pre, "say").unwrap()).unwrap();
    assert_eq!(report["current"]["habit"], "最小再現");
    let kinds = report["causes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| x["kind"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    println!("RV-03 {} -> {} causes={kinds:?}", before.reply, after.reply);
    assert_eq!(kinds.iter().filter(|k| *k == "repro_ok").count(), 3);
    assert_eq!(kinds.iter().filter(|k| *k == "log_fail").count(), 3);
}

/// RV-05　休眠を決める式。使った日数が効く（#122）。
#[test]
fn rv05_used_notes_outlive_unused_ones() {
    // 見直しの式は、使った日数を回数にも数える。
    let score = |days: u32, last: Option<i64>| importance(1 + days, days, last, 0., 0.2, 1., false);
    assert!(score(0, None) < 0.45);
    assert!(score(1, Some(0)) < 0.45);
    assert!(score(2, Some(30)) >= 0.45 && score(2, Some(90)) < 0.45);
    assert!(score(3, Some(3650)) >= 0.45);
    // 3 日使ったメモは残り、使っていないメモは 2 回の見直し（約 2 か月）で休眠する。
    let mut db = Store::open(&root()).unwrap();
    let rare = say(&mut db, "祖母の命日は三月九日").history[0].id.clone();
    let used = say(&mut db, "机の上に青い付箋").history[0].id.clone();
    for _ in 0..3 {
        next(&mut db, 1);
        let key = db.switch(Room::Nemu).unwrap();
        db.observe(&key, &new_id().unwrap(), std::slice::from_ref(&used), true)
            .unwrap();
    }
    let archived = |db: &Store, id: &str| {
        db.snapshot(Room::Nemu)
            .unwrap()
            .history
            .iter()
            .find(|n| n.id == id)
            .map(|n| n.archived)
    };
    let mut log = vec![];
    for _ in 0..6 {
        next(&mut db, 31);
        db.dream(Room::Nemu).unwrap();
        log.push((archived(&db, &rare), archived(&db, &used)));
    }
    println!("RV-05 archived (unused, used 3 days) per month: {log:?}");
    assert_eq!(log[0], (Some(false), Some(false)));
    assert_eq!(log[1], (Some(true), Some(false)));
    assert_eq!(log[5], (Some(true), Some(false)));
}

/// RV-06　好みだけを 1 日 100 件ためたときの容量。
#[test]
fn rv06_bytes_per_preference_row() {
    let path = root();
    let mut db = Store::open_v2(&path).unwrap();
    let empty = {
        drop(db);
        let n = std::fs::metadata(path.join("memory.db")).unwrap().len();
        db = Store::open_v2(&path).unwrap();
        n
    };
    // 既定は 2,000 件。RV06_ROWS=36500 で 1 年ぶん。
    let rows: u64 = std::env::var("RV06_ROWS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(2000);
    for i in 0..rows {
        let v = say(&mut db, &format!("果物{i}が好き"));
        assert!(i > 0 || v.history.iter().any(|n| n.kind == "pref_like"));
        if i % 100 == 99 {
            next(&mut db, 1);
        }
    }
    db.check().unwrap();
    drop(db);
    let full = std::fs::metadata(path.join("memory.db")).unwrap().len();
    let per = (full - empty) / rows;
    println!(
        "RV-06 rows={rows} {per} B/row, {:.2} MB/year at 100 rows/day",
        per as f64 * 36500. / 1e6
    );
    assert!(per > 0);
}

/// RV-07　書き手のちがう、まだ試していない言い方。決めつけ・保留・正しい保存を分ける。
#[test]
fn rv07_unseen_japanese() {
    // (言ったこと, 保存されてよい好み。空は「保存しないのが正しい」)
    let cases: &[(&str, &[&str])] = &[
        ("とても猫が好き", &["猫が好き"]),
        ("すごく犬が好き", &["犬が好き"]),
        ("やっぱり紅茶が好き", &["紅茶が好き"]),
        ("何が好き", &[]),
        ("どっちが好き", &[]),
        ("みんな犬が好き", &[]),
        ("昨日まで納豆が苦手", &[]),
        ("弟もピーマンも苦手", &[]),
        ("姉は猫が好き", &[]),
        ("猫が好きって言われた", &[]),
        ("猫が好きな人が苦手", &[]),
        ("パクチーが大好き", &["パクチーが好き"]),
        ("辛いのが苦手", &["辛いのが苦手"]),
        ("猫好き", &["猫が好き"]),
        ("猫がすき", &["猫が好き"]),
        ("猫が好きなんだ", &["猫が好き"]),
        ("猫は好きじゃない", &[]),
        ("猫が好きかもしれない", &[]),
        ("ピーマンだけは苦手", &["ピーマンが苦手"]),
        ("雨の日が好き", &["雨の日が好き"]),
        ("ところてんが好き", &["ところてんが好き"]),
        ("本当にまぐろが好き", &["まぐろが好き"]),
        ("どれが苦手", &[]),
    ];
    let (mut right, mut held, mut wrong) = (vec![], vec![], vec![]);
    for (text, want) in cases {
        let mut db = Store::open_v2(&root()).unwrap();
        let v = say(&mut db, text);
        let saved = v
            .history
            .iter()
            .filter(|n| n.kind.starts_with("pref_"))
            .map(|n| n.text.clone())
            .collect::<Vec<_>>();
        if saved == *want {
            right.push(*text)
        } else if saved.is_empty() {
            held.push(*text)
        } else {
            wrong.push(format!("{text} => {saved:?}"))
        }
    }
    println!(
        "RV-07 right={} held={} wrong={}",
        right.len(),
        held.len(),
        wrong.len()
    );
    println!("RV-07 held: {held:?}");
    println!("RV-07 wrong: {wrong:?}");
    // 質問・別の人・過去の話を、本人のいまの好みとして保存しない（#123）。
    assert!(wrong.is_empty(), "{wrong:?}");
    assert_eq!((right.len(), held.len()), (18, 5));
}

/// RV-08　途中の 1 件を消したあとの人格は、はじめからその 1 件がなかった場合と同じか。
#[test]
fn rv08_forget_in_the_middle_equals_replay_without_it() {
    fn play(skip: Option<usize>, forget: Option<usize>) -> (Personality, String) {
        let mut db = Store::open(&root()).unwrap();
        let lines = [
            "約束を守った",
            "再現から成功",
            "冗談歓迎",
            "ログから失敗",
            "根拠を示した",
            "再現から成功",
            "希望を尊重した",
            "少し距離を置きたい",
            "対戦しよう",
            "再現から失敗",
            "約束を破った",
            "やるね",
        ];
        let mut target = None;
        for month in 0..12 {
            for (i, line) in lines.iter().enumerate() {
                let n = month * lines.len() + i;
                next(&mut db, 2);
                if skip == Some(n) {
                    continue;
                }
                let v = say(&mut db, line);
                if forget == Some(n) {
                    target = Some(v.history[0].id.clone());
                }
            }
            next(&mut db, 6);
        }
        if let Some(id) = target {
            run_in(&mut db, Room::Nemu, "forget", "", &id);
        }
        db.check().unwrap();
        let p = db.person(Room::Nemu).unwrap();
        let now = db.time().unwrap();
        let habit = format!("{} {:.3}", p.habit(now), p.interest(now));
        (p, habit)
    }
    let base = play(None, None).0;
    for n in [0, 5, 41, 67, 70, 100, 143] {
        let (a, ha) = play(None, Some(n));
        let (b, hb) = play(Some(n), None);
        assert_eq!(a.relationship, b.relationship, "n={n}");
        assert_eq!((a.successes, a.failures), (b.successes, b.failures));
        assert_eq!(a.value, b.value, "n={n}");
        assert_eq!(a.mood.emotions, b.mood.emotions);
        assert_eq!(ha, hb);
        println!(
            "RV-08 n={n} same as replay; differs from base: {}",
            a.relationship != base.relationship || a.value != base.value
        );
    }
}

/// RV-10　中断した開発を再開したい気持ちは、1 日で消え、1 年くり返しても強くなり続けない。
#[test]
fn rv10_resume_intent_stays_bounded() {
    let mut p = Personality::default();
    let mut top: f64 = 0.;
    for day in 0..365 {
        let t = day * DAY;
        p.event("choose_dev", t);
        p.event("dev_pause", t + HOUR);
        let now = p.resume_priority(t + HOUR).unwrap();
        let half = p.resume_priority(t + 13 * HOUR).unwrap();
        top = top.max(now);
        // 中断から時間がたつほど少し上がり、1 日で消える。
        assert!(half > now && half <= 0.70);
        assert!(p.resume_priority(t + HOUR + DAY).is_none());
    }
    println!("RV-10 top priority over a year {top:.3}");
    assert!(top <= 0.70);
    p.event("choose_dev", 400 * DAY);
    assert!(p.resume_priority(400 * DAY).is_none());
}

/// RV-11　同じことばを、別の部屋で逆に言っても混ざらない。
#[test]
fn rv11_same_word_in_two_rooms() {
    let mut db = Store::open_v2(&root()).unwrap();
    run_in(&mut db, Room::Nemu, "say", "プリンが好き", "");
    run_in(&mut db, Room::Nelka, "say", "プリンが苦手", "");
    let a = run_in(&mut db, Room::Nemu, "say", "プリンは好き？", "");
    let b = run_in(&mut db, Room::Nelka, "say", "プリンは好き？", "");
    let g = run_in(&mut db, Room::Group, "say", "プリンは好き？", "");
    println!("RV-11 nemu={} nelka={} group={}", a.reply, b.reply, g.reply);
    assert!(a.reply.contains("好き") && !a.reply.contains("苦手"));
    assert!(b.reply.contains("苦手"));
    assert_eq!(g.act, Act::Clarify);
    assert!(g.evidence.is_empty());
}

/// RV-12　診断を入れたときと入れないときの、1 回の会話にかかる時間。
#[test]
fn rv12_diagnostics_overhead() {
    fn measure(on: bool) -> (u128, u128) {
        let mut db = Store::open_v2(&root()).unwrap();
        for i in 0..200 {
            say(&mut db, &format!("野菜{i}が好き"));
        }
        let mut us = vec![];
        for i in 0..200 {
            let t = Instant::now();
            let pre = on.then(|| db.start_inspection(Room::Nemu).unwrap());
            let v = say(&mut db, &format!("野菜{i}は好き？"));
            if let Some(pre) = pre {
                let key = db.switch(Room::Nemu).unwrap();
                db.inspect(&key, &v, pre, "say").unwrap();
            }
            us.push(t.elapsed().as_micros());
        }
        us.sort();
        (us[100], us[190])
    }
    let off = measure(false);
    let on = measure(true);
    let off2 = measure(false);
    println!(
        "RV-12 off p50={} p95={} us / on p50={} p95={} us / off again p50={} p95={} us",
        off.0, off.1, on.0, on.1, off2.0, off2.1
    );
    // 時間は PC の混み具合で変わるので、数字は出すだけ。
    assert!(off.0 > 0 && on.0 > 0);
}
