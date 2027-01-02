use super::*;

fn at(month: u32, day: u32, hour: u32) -> NaiveDateTime {
    chrono::NaiveDate::from_ymd_opt(2027, month, day).unwrap().and_hms_opt(hour, 0, 0).unwrap()
}

fn moment(now: NaiveDateTime) -> Moment {
    Moment {
        now,
        did: None,
        cut_short: false,
        cared: false,
        unanswered: false,
        scene: Scene::Alone,
        weather: Weather::Sunny,
        sleepy: false,
        hungry: false,
        wants_gacha: false,
    }
}

/// `m` のときに 1 回だけ浮かべる
fn first(m: &Moment, seed: u64) -> Option<Which> {
    let mut past = Past::default();
    past.wander(m, &mut { seed });
    past.log.back().map(|s| s.which)
}

#[test]
fn the_fifty_are_complete_and_point_at_real_things() {
    const UNDECIDED: [&str; 4] = ["名前の由来", "夢は", "目標", "眠い理由"];
    assert_eq!(EPISODES.iter().map(|e| e.no).collect::<Vec<_>>(), (1..=50).collect::<Vec<_>>());
    let count = |kept| EPISODES.iter().filter(|e| e.kept == kept).count();
    assert_eq!([Kept::Clear, Kept::Patchy, Kept::Mistaken, Kept::Record, Kept::Lost].map(count), [19, 15, 6, 4, 6]);
    let known = |id: &str| super::super::kinds::find(id).is_some();
    for e in EPISODES {
        assert!(e.tell.is_empty() == (e.kept == Kept::Lost) && !e.words.is_empty(), "{}", e.no);
        assert!(UNDECIDED.iter().all(|w| !e.tell.contains(w)), "{}", e.no);
        assert!(e.tilt.iter().all(|(k, x)| known(k) && x.abs() <= 0.35), "{}", e.no);
        assert!(e.cues.iter().flat_map(|g| g.iter()).all(|c| !matches!(c, Cue::Did(k) if !known(k))), "{}", e.no);
        // 思い出せない話は、きっかけがあっても、つぶやかない・理由にもしない
        let blank = matches!(e.kept, Kept::Record | Kept::Lost);
        assert_eq!(blank, e.about.is_empty(), "{}", e.no);
        assert!(!blank || e.lines.is_empty(), "{}", e.no);
        assert_eq!(e.kept == Kept::Record, e.cues.is_empty(), "{}", e.no);
        assert!(e.lines.iter().all(|l| l.chars().count() <= 24 && !l.contains('！')), "{}", e.no);
        assert!(e.words.iter().all(|w| w.chars().count() >= 1), "{}", e.no);
    }
    for t in TOPICS {
        assert!(known(t.kind) && !t.good_lines.is_empty() && (t.bad.is_empty() == t.bad_lines.is_empty()), "{}", t.id);
        for l in t.good_lines.iter().chain(t.bad_lines) {
            assert!(l.replace("{いつ}", "この前の").chars().count() <= 24, "{l}");
        }
    }
}

#[test]
fn a_cue_brings_back_the_matching_memory() {
    let mut m = moment(at(1, 12, 15));
    assert_eq!(first(&m, 1), Some(Which::Past(22)));
    // きっかけがなければ、何も浮かばない
    m.now = at(6, 9, 15);
    m.scene = Scene::Beside;
    assert_eq!(first(&m, 1), None);
    m.did = Some("nap".into());
    assert_eq!(first(&m, 1), Some(Which::Past(25)));
}

#[test]
fn the_forgotten_never_surface_but_leave_a_hunch() {
    let mut m = moment(at(6, 8, 12));
    for seed in 0..200 {
        for did in [None, Some("code"), Some("walk")] {
            m.did = did.map(String::from);
            if let Some(Which::Past(no)) = first(&m, seed) {
                assert!(!matches!(episodes::find(no).unwrap().kept, Kept::Lost | Kept::Record), "{no}");
            }
        }
    }
    // 昼は、なぜか少し食べたい（12）。理由は残らない
    assert!(hunch("eat", &m) > 0.1);
    m.now = at(6, 8, 15);
    assert_eq!(hunch("eat", &m), 0.0);
}

#[test]
fn an_everyday_event_fades_and_recalling_it_keeps_it() {
    let start = at(3, 1, 12);
    let event = |past: &Past, day: i64| past.days.front().map(|e| past.day_base(e, start + Duration::days(day)));
    let mut past = Past::default();
    past.learn(&[(start, "ドリームリンクの 10 連で爆死".into()), (start + Duration::hours(1), "天気がいい".into())], start);
    assert_eq!(past.days.len(), 1, "話題のない日記は覚えない");
    let [d1, d7, d30, d90] = [1, 7, 30, 90].map(|d| event(&past, d).unwrap());
    // はじめ速く、あとはゆっくり
    assert!(d1 > d7 && d7 > d30 && d30 > d90 && (d1 - d7) / 6.0 > (d30 - d90) / 60.0);
    assert!((d30 - DAY_BAR).abs() < NOISE, "{d30}");
    let mut kept = past.clone();
    for day in [3, 10, 30] {
        kept.recall(Which::Day(start), start + Duration::days(day));
    }
    assert!(event(&kept, 90).unwrap() > event(&past, 90).unwrap() + 0.5);
    past.learn(&[], start + Duration::days(500));
    kept.learn(&[], start + Duration::days(120));
    assert_eq!((past.days.len(), kept.days.len()), (0, 1));
}

#[test]
fn the_bad_feeling_fades_faster_than_the_good() {
    let start = at(3, 1, 12);
    let of = |text: &str, day: i64| Event::new(start, text).unwrap().tilt(start + Duration::days(day)).unwrap().1.abs();
    let left = |text: &str| of(text, 30) / of(text, 0);
    assert!(left("ガチャで爆死") < left("10 連で虹 2 枚"));
    assert!(Event::new(start, "寝る。今日のまとめ：ガチャに 3000円").is_none());
}

#[test]
fn no_memory_takes_over_a_hundred_days() {
    for seed in 0..3 {
        let mut past = Past::default();
        let mut seed = seed;
        let mut seen: BTreeMap<Which, u32> = BTreeMap::new();
        let mut said: Vec<(NaiveDateTime, String)> = Vec::new();
        let kinds = ["eat", "code", "gacha", "walk", "dance", "nap", "argue", "shorts", "look-up", "game", "anime"];
        let mut now = at(1, 1, 12);
        for i in 0..100 * 24u32 {
            now += Duration::hours(1);
            let mut m = moment(now);
            m.did = Some(kinds[(next(&mut seed) * kinds.len() as f64) as usize].into());
            m.scene = if i % 3 == 0 { Scene::Alone } else { Scene::Beside };
            if i % 24 == 0 {
                past.learn(&[(now, "ネオンの 10 連で爆死".into()), (now + Duration::minutes(1), "X で論破のレスバ".into())], now);
            }
            let before = past.log.back().cloned();
            past.wander(&m, &mut seed);
            if past.log.back() != before.as_ref() {
                if let Some(line) = past.say(now, &mut seed) {
                    said.push((now, line));
                }
                *seen.entry(past.log.back().unwrap().which).or_default() += 1;
            }
        }
        // 同じことばを、同じ日に 2 回つぶやかない
        for (i, (at, line)) in said.iter().enumerate() {
            assert!(said[i + 1..].iter().all(|(t, l)| l != line || *t - *at >= Duration::hours(AGAIN)), "{line}");
        }
        let total: u32 = seen.values().sum();
        let past_kinds = seen.keys().filter(|w| matches!(w, Which::Past(_))).count();
        assert!(seen.values().all(|n| n * 100 <= total * 15), "{seen:?}");
        assert!(past_kinds >= 20, "{past_kinds}");
        assert!(past.uses.values().all(|u| u.len() <= USES_KEEP) && past.days.len() <= DAYS_KEEP);
    }
}

#[test]
fn asked_about_the_past_she_tells_only_what_is_left() {
    let mut past = Past::default();
    let now = at(2, 1, 20);
    let mut ask = |text: &str, told: &[u8]| past.asked(text, told, true, now, &mut 1);
    let bike = ask("自転車って乗れる？", &[]);
    assert_eq!(bike[0].0, 47);
    assert!(bike[0].1.contains("乗れる") && !bike[0].1.contains("荷台"));
    assert!(ask("自転車って乗れる？", &[47]).is_empty());
    let lost = ask("昔、返送の手引き書いてたよね", &[]);
    assert!(lost[0].1.contains("知らない") && !lost[0].1.contains("手引き"));
    let old = ask("ネムの昔の話を聞かせて", &[]);
    assert_eq!(old.len(), ASKED);
    // 仕事のことばでは、昔の話を持ち出さない
    for work in [
        "この関数のテストを書いて",
        "エラーが 3 件見つかりました",
        "金曜までに資料を作って",
        "キーボードのショートカット教えて",
        "部屋の片付けのリストを作って",
        "お礼のメールを書いて",
        "文字化けを直して",
        "強制終了したら 2000円分のデータが消えちゃった",
        "くじらの図鑑",
        "パスワードが思い出せない",
        "掲示板のアプリを作って",
    ] {
        assert!(ask(work, &[]).is_empty(), "{work}");
    }
}

#[test]
fn hearing_half_a_sentence_is_not_remembering() {
    let mut past = Past::default();
    let now = at(2, 1, 20);
    assert_eq!(past.asked("自転車って乗れる", &[], false, now, &mut 1).len(), 1);
    assert!(past.uses.is_empty());
}

/// 箱庭の日記に出る文（`life/catalog.rs`）を全部通す。気持ちを取りちがえるなら、覚えないほうがよい
#[test]
fn the_diary_is_read_with_the_right_feeling() {
    let of = |text: &str| Event::new(at(3, 1, 12), text).map(|e| (e.topic, e.bad));
    let is = |topic: &str, bad: bool| Some((topic.to_string(), bad));
    assert_eq!(of("X で「ガチャは悪か」のレスバ。論破した。相手はブロックして逃げた"), is("argue", false));
    assert_eq!(of("X で「React と Vue」のレスバ。相手が強すぎて引用で晒された。つらい"), is("argue", true));
    assert_eq!(of("ネルカにガチャを止められた。でも「1 回だけな」って許された。チョロい"), None);
    assert_eq!(of("ソファで「魔法少女☆バグフィクス」を 40 分見てた。1 クール一気見はもう趣味"), None);
    assert_eq!(of("寝る。今日のまとめ：ショート 20 分、ガチャに 3000円"), None);
    let catalog = include_str!("../life/catalog.rs");
    let own = catalog.split("// ---- ネルカの 1 日").next().unwrap().to_string() + catalog.split("// ここから下は、兄のネルカ").nth(1).unwrap().split("pub const GENERATE_PROMPT").next().unwrap();
    let mut kept: BTreeMap<(String, bool), usize> = BTreeMap::new();
    for text in own.split('"').skip(1).step_by(2) {
        if let Some(e) = of(text) {
            *kept.entry(e).or_default() += 1;
        }
    }
    // 文を足した・変えたら、ここで落ちる。つぶやきと合っているかを読んで、数を直す
    let want = [
        ("anime", false, 1),
        ("argue", false, 2),
        ("argue", true, 4),
        ("code", false, 1),
        ("code", true, 4),
        ("delivery", false, 3),
        ("delivery", true, 3),
        ("dish", false, 5),
        ("gacha", false, 4),
        ("gacha", true, 3),
        ("shorts", false, 1),
        ("shorts", true, 2),
    ];
    assert_eq!(kept, want.into_iter().map(|(t, bad, n)| ((t.to_string(), bad), n)).collect());
}

#[test]
fn when_full_the_faintest_goes_first() {
    let start = at(1, 1, 0);
    let mut past = Past::default();
    past.learn(&[(start, "はじめて 10 連で爆死".into())], start);
    for day in [5, 15, 25] {
        past.recall(Which::Day(start), start + Duration::days(day));
    }
    let many: Vec<_> = (0..300).map(|i| (start + Duration::hours(2 * i + 1), "X で論破した".to_string())).collect();
    past.learn(&many, start + Duration::days(26));
    assert_eq!(past.days.len(), DAYS_KEEP);
    assert!(past.days.iter().any(|e| e.at == start));
}

#[test]
fn forgetting_and_a_clock_that_went_back() {
    let start = at(3, 1, 12);
    let mut past = Past::default();
    past.learn(&[(start, "ガチャで爆死".into())], start);
    past.surface(Which::Day(start), false, start + Duration::hours(3));
    past.force(start + Duration::hours(4), &mut 1);
    past.clamp(start - Duration::days(1));
    assert!(past.log.iter().all(|s| s.at < start));
    assert!(past.forget(&["爆死".into()]) == ["ガチャ"]);
    assert!(past.days.is_empty() && past.day_uses.is_empty() && past.log.len() == 1);
}

/// 大きな出来事があると、前の似た出来事も忘れにくくなる（改善がオンのときだけ）
#[test]
fn a_big_event_keeps_similar_ones_longer() {
    let start = at(1, 10, 12);
    let diary = [
        (start, "10 連で爆死".to_string()),
        (start + Duration::hours(1), "X で平行線のレスバ".to_string()),
        (start + Duration::days(2), "天井まで回した".to_string()),
    ];
    let mut on = Past::default();
    let mut off = Past::default();
    on.learn_with(&diary, start + Duration::days(2), true);
    off.learn_with(&diary, start + Duration::days(2), false);
    let lifted = |p: &Past| p.days.iter().filter(|e| e.lifted_by.is_some()).map(|e| e.text.clone()).collect::<Vec<_>>();
    assert_eq!(lifted(&on), ["10 連で爆死"]);
    assert!(lifted(&off).is_empty());
    // 前なら消えるころにも残る。オフにすると、前と同じに戻る
    let later = start + Duration::days(500);
    let mut switched = on.clone();
    on.learn_with(&[], later, true);
    off.learn_with(&[], later, false);
    switched.learn_with(&[], later, false);
    assert_eq!(on.days.iter().map(|e| e.text.as_str()).collect::<Vec<_>>(), ["10 連で爆死"]);
    assert!(off.days.is_empty() && switched.days.is_empty());
}

/// いやな出来事ばかりが残らないように、上限がある。大きな出来事を忘れたら、つながりも消える
#[test]
fn the_lift_is_capped_and_forgotten_with_its_cause() {
    let start = at(1, 1, 12);
    let mut past = Past::default();
    for i in 0..30 {
        let when = start + Duration::days(i * 2);
        past.learn_with(&[(when, "10 連で爆死".into()), (when + Duration::hours(1), "天井まで回した".into())], when + Duration::hours(1), true);
    }
    assert_eq!(past.days.iter().filter(|e| e.bad && e.lifted_by.is_some()).count(), LIFT_MAX);
    past.forget(&["天井".to_string()]);
    assert!(past.days.iter().all(|e| e.lifted_by.is_none()));
}
