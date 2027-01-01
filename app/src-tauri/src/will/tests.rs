use super::*;

fn at(hour: u32) -> NaiveDateTime {
    chrono::NaiveDate::from_ymd_opt(2026, 12, 26).unwrap().and_hms_opt(hour, 0, 0).unwrap()
}

/// 夜 9 時、ひとりで立っている。箱庭の欲求は `life`
fn around(life: [f64; 6]) -> Around {
    Around { now: at(21), life, heavy: false, scene: Scene::Alone, weather: Weather::Sunny, talk: Feeling::default(), body: true, sitting: false, can_sit: true, stand_up: false, walk: true, dance: true, hum: true, pace: Pace::Mid }
}

const CALM: [f64; 6] = [0.2; 6];

/// `minutes` 分、5 秒ごとに考える。出た意思はすぐにし終える
fn live(mind: &mut Mind, around: &mut Around, minutes: i64) -> Vec<Will> {
    let mut out = Vec::new();
    for _ in 0..minutes * 12 {
        around.now += Duration::seconds(5);
        if let Some(will) = mind.think(around) {
            mind.finished(will.id, End::Done, around.now + Duration::seconds(4));
            out.push(will);
        }
    }
    out
}

fn count(wills: &[Will], id: &str) -> usize {
    wills.iter().filter(|w| w.kind == id).count()
}

#[test]
fn without_any_lack_she_does_nothing() {
    let mut mind = Mind::new(1);
    let mut a = around([0.0; 6]);
    a.now = at(21);
    // 体・つながり・見たい気持ちも、満ちている
    for need in ["body", "company", "curiosity"] {
        mind.eased.insert(need.into(), 1.0);
    }
    assert!(live(&mut mind, &mut a, 3).is_empty());
}

#[test]
fn the_strongest_lack_decides_what_she_wants() {
    for (i, wanted) in [(0, vec!["nap"]), (1, vec!["eat"]), (2, vec!["shorts", "dance", "game"]), (3, vec!["gacha"]), (4, vec!["argue"]), (5, vec!["code"])] {
        for seed in 0..20 {
            let mut life = CALM;
            life[i] = 1.0;
            let first = live(&mut Mind::new(seed), &mut around(life), 10).remove(0);
            assert!(wanted.contains(&first.kind.as_str()), "{i}: {first:?}");
        }
    }
}

#[test]
fn a_strong_lack_becomes_a_decision_and_a_weak_one_a_maybe() {
    let mut life = CALM;
    life[0] = 1.0;
    let strong = live(&mut Mind::new(3), &mut around(life), 10).remove(0);
    assert_eq!(strong.strength, Strength::Go);
    assert_eq!(strong.why, "眠かったから");
    let all: Vec<Will> = (0..20).flat_map(|seed| live(&mut Mind::new(seed), &mut around(CALM), 30)).collect();
    assert!(all.iter().any(|w| w.strength == Strength::Maybe));
}

#[test]
fn doing_it_eases_the_lack_and_it_comes_back() {
    let mut mind = Mind::new(5);
    let mut a = around(CALM);
    let body = Need::Body as usize;
    let before = mind.lacks(&a.life)[body];
    let will = mind.force("stretch", &a).unwrap();
    mind.finished(will.id, End::Done, a.now);
    let after = mind.lacks(&a.life)[body];
    assert!(after < before - 0.3);
    a.now += Duration::minutes(120);
    mind.pass(a.now);
    assert!(mind.lacks(&a.life)[body] > before - 0.05);
}

#[test]
fn a_day_has_variety_and_keeps_its_gaps() {
    for seed in 0..10 {
        let mut a = around([0.5, 0.5, 0.6, 0.4, 0.4, 0.5]);
        let wills = live(&mut Mind::new(seed), &mut a, 240);
        let kinds: std::collections::BTreeSet<_> = wills.iter().map(|w| w.kind.as_str()).collect();
        assert!((20..=120).contains(&wills.len()), "seed {seed}: {} 回", wills.len());
        assert!(kinds.len() >= 7, "seed {seed}: {kinds:?}");
        assert!(wills.windows(2).all(|w| w[1].at - w[0].at >= Duration::seconds(120)));
        // 同じことばかりしない
        assert!(kinds.iter().all(|k| count(&wills, k) * 3 <= wills.len()), "seed {seed}");
        let said: Vec<_> = wills.iter().filter(|w| w.say).collect();
        assert!(said.windows(2).all(|w| w[1].at - w[0].at >= Duration::minutes(6)));
    }
}

#[test]
fn beside_a_working_user_she_moves_and_speaks_less() {
    let life = [0.4, 0.3, 0.6, 0.3, 0.3, 0.4];
    let total = |scene| {
        let mut all = Vec::new();
        for seed in 0..10 {
            let mut a = around(life);
            a.scene = scene;
            all.extend(live(&mut Mind::new(seed), &mut a, 120));
        }
        (all.iter().filter(|w| super::super::kinds::find(&w.kind).unwrap().big).count(), all.iter().filter(|w| w.say).count())
    };
    let (big_beside, said_beside) = total(Scene::Beside);
    let (big_alone, said_alone) = total(Scene::Alone);
    assert!(big_beside < big_alone, "{big_beside} {big_alone}");
    assert!(said_beside < said_alone, "{said_beside} {said_alone}");
}

#[test]
fn nothing_starts_while_the_user_is_with_her() {
    let mut a = around([1.0; 6]);
    a.scene = Scene::Together;
    assert!(live(&mut Mind::new(1), &mut a, 60).is_empty());
}

#[test]
fn when_the_user_feels_heavy_she_stays_gentle() {
    for seed in 0..10 {
        let mut a = around([0.6, 0.4, 1.0, 0.8, 0.8, 0.5]);
        a.heavy = true;
        a.scene = Scene::Beside;
        for will in live(&mut Mind::new(seed), &mut a, 120) {
            let kind = super::super::kinds::find(&will.kind).unwrap();
            assert!(!kind.lively && !kind.big && kind.act != Act::Call, "{will:?}");
        }
    }
}

#[test]
fn calling_the_user_is_rare_and_stops_when_unanswered() {
    let mut a = around([0.0; 6]);
    a.scene = Scene::Beside;
    a.pace = Pace::High;
    a.walk = false;
    let mut mind = Mind::new(2);
    let wills = live(&mut mind, &mut a, 150);
    let calls: Vec<_> = wills.iter().filter(|w| w.kind == "call").collect();
    assert!((1..=2).contains(&calls.len()), "{}", calls.len());
    // 返事がなかったあとは、間が 2 倍になる
    assert!(calls.windows(2).all(|w| w[1].at - w[0].at >= Duration::minutes(120)));
    mind.calls.ignored = CALL_GIVE_UP;
    assert!(!mind.may_call(&a));
    mind.cared(0.5, false, a.now);
    mind.calls.count = CALLS_A_DAY;
    a.now += Duration::minutes(600);
    assert!(!mind.may_call(&a));
}

#[test]
fn what_was_stopped_is_picked_up_again() {
    let mut resumed = 0;
    for seed in 0..20 {
        let mut mind = Mind::new(seed);
        let mut a = around(CALM);
        let will = mind.force("dance", &a).unwrap();
        mind.finished(will.id, End::Stopped, a.now);
        let next = live(&mut mind, &mut a, 30);
        if let Some(w) = next.iter().find(|w| w.again) {
            assert_eq!(w.kind, "dance");
            assert!(w.words.starts_with("さっきの続き。") && w.why.contains("途中"));
            resumed += 1;
        }
    }
    assert!(resumed >= 10, "{resumed}");
}

#[test]
fn too_much_attention_makes_her_want_quiet() {
    let mut mind = Mind::new(4);
    let mut a = around(CALM);
    for _ in 0..8 {
        mind.cared(0.3, false, a.now);
    }
    let first = live(&mut mind, &mut a, 10).remove(0);
    assert!(["alone", "breathe", "sit", "look-up", "nap"].contains(&first.kind.as_str()), "{first:?}");
}

#[test]
fn what_she_cannot_do_yet_is_counted() {
    let mut mind = Mind::new(1);
    let a = around(CALM);
    mind.force("eat", &a);
    mind.force("eat", &a);
    let will = mind.force("game", &a).unwrap();
    assert_eq!((will.outcome, will.act()), (Outcome::NotYet, Act::NotYet));
    assert_eq!(mind.wishes(), vec![("なにか食べる", 2), ("ゲームをする", 1)]);
}

#[test]
fn the_same_seed_lives_the_same_day_and_a_saved_mind_goes_on() {
    let run = |mind: &mut Mind| live(mind, &mut around([0.5; 6]), 60);
    let (mut a, mut b) = (Mind::new(9), Mind::new(9));
    assert_eq!(run(&mut a), run(&mut b));
    let mut read: Mind = serde_json::from_str(&serde_json::to_string(&a).unwrap()).unwrap();
    let again = |mind: &mut Mind| {
        let mut around = around([0.5; 6]);
        around.now = at(23);
        live(mind, &mut around, 60)
    };
    assert_eq!(again(&mut read), again(&mut a));
    // 前の版・先の版のファイルでも読める
    assert!(serde_json::from_str::<Mind>(r#"{"seed":3,"なにか":1}"#).is_ok());
}

#[test]
fn a_clock_that_went_back_does_no_harm() {
    let mut mind = Mind::new(1);
    let mut a = around(CALM);
    live(&mut mind, &mut a, 30);
    a.now -= Duration::hours(5);
    assert!(!live(&mut mind, &mut a, 30).is_empty());
    assert!(mind.lacks(&a.life).iter().all(|x| (0.0..=1.0).contains(x)));
}

#[test]
fn in_the_air_she_does_not_sit_and_what_never_started_eases_nothing() {
    let mut mind = Mind::new(1);
    let mut a = around([1.0, 0.2, 0.2, 0.2, 0.2, 0.2]);
    a.can_sit = false;
    assert!(live(&mut mind, &mut a, 60).iter().all(|w| !["sit", "nap", "alone"].contains(&w.kind.as_str())));

    let mut mind = Mind::new(1);
    let before = mind.lacks(&a.life);
    let will = mind.force("walk", &a).unwrap();
    mind.finished(will.id, End::Never, a.now);
    assert_eq!(mind.lacks(&a.life), before);
    assert_eq!(mind.recent.back().unwrap().outcome, Outcome::Never);
    assert!(mind.unfinished.is_none());
}

#[test]
fn a_wish_that_was_asked_for_is_never_dropped() {
    for seed in 0..60 {
        let will = Mind::new(seed).force("look-up", &around([0.0; 6])).unwrap();
        assert!(will.outcome == Outcome::Doing && !will.words.contains("やっぱ"), "{will:?}");
    }
}

#[test]
fn a_memory_tilts_the_wish_and_becomes_the_reason() {
    let mut a = around([0.2, 0.2, 0.2, 0.7, 0.2, 0.2]);
    a.now = at(23);
    let mut because = 0;
    for seed in 0..40 {
        let mut mind = Mind::new(seed);
        let wills = live(&mut mind, &mut a.clone(), 60);
        // 記憶を理由にするのは、その記憶が浮かんでいるときだけ
        for w in wills.iter().filter(|w| w.why.contains("思い出したから")) {
            assert!(!w.why.starts_with("を"), "{w:?}");
            because += usize::from(w.kind != REMEMBER);
        }
        // 思い出したことばかりつぶやかない
        assert!(count(&wills, REMEMBER) <= 2, "{seed}");
    }
    assert!(because >= 5, "{because}");
}

#[test]
fn a_memory_is_said_once_and_never_to_a_heavy_heart() {
    let mut mind = Mind::new(1);
    let mut a = around(CALM);
    let will = mind.force(REMEMBER, &a).unwrap();
    assert!(will.why.ends_with("を思い出したから") && will.words != "……なんか思い出しかけた", "{will:?}");
    assert!(!mind.allowed(super::super::kinds::find(REMEMBER).unwrap(), &a));
    mind.finished(will.id, End::Stopped, a.now);
    assert!(mind.unfinished.is_none());
    a.heavy = true;
    for seed in 0..20 {
        assert_eq!(count(&live(&mut Mind::new(seed), &mut a.clone(), 60), REMEMBER), 0);
    }
}

#[test]
fn what_she_was_told_to_forget_leaves_no_wish_behind() {
    // 1 時間のうちに思い出す種（思い出すのは、20 個の種のうち半分ほど）
    let mut mind = Mind::new(0);
    let mut a = around(CALM);
    a.now += Duration::days(1);
    mind.past.learn(&[(at(12), "ドリームリンクの 10 連で爆死".into())], a.now);
    let wills = live(&mut mind, &mut a, 60);
    assert!(wills.iter().any(|w| w.why == "昨日のガチャを思い出したから"), "{wills:?}");
    mind.forget(&["10 連で爆死".into()]);
    assert!(mind.recent.iter().all(|w| !w.why.contains("ガチャを思い出した") && !w.words.contains("爆死")));
}

#[test]
fn every_kind_is_complete_and_kind_to_the_user() {
    // 引き止め・責める言葉・命令は、どの意思にも書かない（決定 073 の「外側の決まり」）
    const NEVER: [&str; 9] = ["！", "さみしい", "寂しい", "行かないで", "閉じないで", "無視", "なんで来ない", "しろ", "ですか"];
    for (i, kind) in KINDS.iter().enumerate() {
        assert!(KINDS.iter().skip(i + 1).all(|k| k.id != kind.id && k.name != kind.name), "{}", kind.id);
        assert!(!kind.eases.is_empty() && kind.eases.iter().all(|(_, x)| *x > 0.0 && *x <= 1.0), "{}", kind.id);
        for lines in [kind.maybe, kind.want, kind.go] {
            assert!(!lines.is_empty(), "{}", kind.id);
            for line in lines {
                assert!(line.chars().count() <= 24 && NEVER.iter().all(|w| !line.contains(w)), "{line}");
            }
        }
    }
    for (i, info) in NEED.iter().enumerate() {
        assert_eq!(info.need as usize, i);
    }
}

#[test]
fn the_same_situation_brings_out_the_same_nemu() {
    // 夜・朝と、勝ったあと・負けたあとで、したいことの多さが、どの種でも同じ向きにちがう
    let ate = |hour: u32, diary: Option<&str>, seeds: std::ops::Range<u64>| {
        let mut all = Vec::new();
        for seed in seeds {
            let mut a = around([0.5; 6]);
            a.now = at(hour);
            let mut mind = Mind::new(seed);
            if let Some(text) = diary {
                mind.learn(&[(a.now, text.into())], a.now);
            }
            all.extend(live(&mut mind, &mut a, 120));
        }
        all
    };
    for seeds in [0..8, 8..16] {
        let (late, morning) = (ate(22, None, seeds.clone()), ate(8, None, seeds.clone()));
        assert!(count(&late, "code") > count(&morning, "code"));
        assert!(count(&late, "nap") < count(&morning, "nap"));
        assert!(count(&late, "dance") + count(&late, "walk") > count(&morning, "dance") + count(&morning, "walk"));
        let (won, lost) = (ate(20, Some("10 連で限定が来た"), seeds.clone()), ate(20, Some("ドリームリンクの 10 連で爆死"), seeds));
        assert!(count(&won, "dance") > count(&lost, "dance"));
        let quiet = |w: &[Will]| count(w, "alone") + count(w, "breathe");
        assert!(quiet(&won) < quiet(&lost));
        assert!(count(&won, "game") < count(&lost, "game"));
    }
}

#[test]
fn half_a_year_of_ups_and_downs_leaves_her_herself() {
    let mut tones = BTreeMap::new();
    let mut halves = [BTreeMap::<String, f64>::new(), BTreeMap::new()];
    // 5 つの気分がすべて出る種（「だるい」はめったに出ず、出るのは、どの版でも種の半分ほど）
    let mut mind = Mind::new(3);
    let mut dice = 5;
    let start = at(0);
    for day in 0..180 {
        for hour in [9, 14, 21, 23] {
            let mut a = around([0.0; 6].map(|_: f64| 0.2 + 0.6 * next(&mut dice)));
            a.now = start + Duration::days(day) + Duration::hours(hour);
            let text = ["10 連で限定が来た", "ドリームリンクの 10 連で爆死", "1 時間レスバして論破した", "深夜のレスバを晒された"][(next(&mut dice) * 4.0) as usize];
            if next(&mut dice) < 0.4 {
                mind.learn(&[(a.now, text.into())], a.now);
            }
            // 使う人は、1 か月まるごと来ないこともある
            if !(60..90).contains(&day) && next(&mut dice) < 0.5 {
                mind.cared(next(&mut dice), false, a.now);
            }
            for _ in 0..60 {
                a.now += Duration::seconds(30);
                if let Some(will) = mind.think(&a) {
                    mind.finished(will.id, if next(&mut dice) < 0.1 { End::Stopped } else { End::Done }, a.now);
                    *halves[usize::from(day >= 90)].entry(will.kind).or_default() += 1.0;
                }
            }
            let feeling = mind.feeling(&mind.lacks(&a.life), a.talk, a.now);
            assert!(feeling.good.abs() <= 1.0 && feeling.stir.abs() <= 1.0);
            let away = (75..90).contains(&day);
            *tones.entry((away, feeling.tone().name())).or_insert(0) += 1;
        }
    }
    let share = |away: bool, names: &[&str]| {
        let all: i32 = tones.iter().filter(|(k, _)| k.0 == away).map(|x| x.1).sum();
        f64::from(tones.iter().filter(|(k, _)| k.0 == away && names.contains(&k.1)).map(|x| x.1).sum::<i32>()) / f64::from(all)
    };
    let down = ["少し沈んでいる", "少し気が立っている"];
    // いろいろな気分になるが、いやな気分に居つかない。来ない日が続いても、それだけでは沈まない
    assert!(tones.keys().filter(|k| !k.0).count() >= 5, "{tones:?}");
    assert!(share(false, &down) < 0.35 && share(true, &down) < 0.35, "{tones:?}");
    assert!(share(false, &["ふだんどおり"]) > 0.4 && share(false, &["機嫌がいい"]) < 0.35, "{tones:?}");
    // 前の 3 か月とあとの 3 か月で、することの並びが似ている（相関 0.7 以上）
    let (x, y): (Vec<f64>, Vec<f64>) = KINDS.iter().map(|k| (halves[0].get(k.id).copied().unwrap_or(0.0), halves[1].get(k.id).copied().unwrap_or(0.0))).unzip();
    let mean = |v: &[f64]| v.iter().sum::<f64>() / v.len() as f64;
    let (mx, my) = (mean(&x), mean(&y));
    let sum = |f: &dyn Fn(f64, f64) -> f64| x.iter().zip(&y).map(|(a, b)| f(a - mx, b - my)).sum::<f64>();
    let alike = sum(&|a, b| a * b) / (sum(&|a, _| a * a) * sum(&|_, b| b * b)).sqrt();
    assert!(alike >= 0.7, "{alike}");
}

#[test]
fn no_answer_is_taken_quietly_and_an_answer_gladly() {
    let mut a = around(CALM);
    a.scene = Scene::Beside;
    let call = |answer: Option<i64>| {
        let mut mind = Mind::new(1);
        let will = mind.force("call", &a).unwrap();
        mind.finished(will.id, End::Done, a.now);
        if let Some(minutes) = answer {
            mind.cared(0.3, false, a.now + Duration::minutes(minutes));
        }
        mind.pass(a.now + Duration::minutes(15));
        mind
    };
    let later = a.now + Duration::minutes(15);
    let (none, soon) = (call(None), call(Some(2)));
    let good = |m: &Mind| m.feeling(&m.lacks(&a.life), a.talk, later);
    assert!(good(&soon).good > good(&none).good + 0.2);
    // 返事がなくても、それだけで沈まない。理由にも出さない
    assert_eq!(good(&none).tone(), Tone::Usual);
    assert_eq!(none.mood_why(Tone::Low, later), None);
    assert!(none.whens(Tone::Usual, Some(a.scene), later).contains(&When::Unanswered));
    assert!(!soon.whens(Tone::Usual, Some(a.scene), later).contains(&When::Unanswered));
}

#[test]
fn seeing_the_user_after_days_is_a_quiet_joy_not_a_reproach() {
    let mut mind = Mind::new(1);
    mind.cared(0.2, false, at(9));
    mind.cared(0.2, false, at(20));
    assert_eq!(mind.back, None);
    let later = at(20) + Duration::days(10);
    mind.cared(0.2, false, later);
    let feeling = mind.feeling(&mind.lacks(&CALM), Feeling::default(), later);
    assert_eq!(feeling.tone(), Tone::Happy);
    assert_eq!(mind.mood_why(Tone::Happy, later), Some("久しぶりに顔を見たから".into()));
}

#[test]
fn a_long_talk_does_not_spoil_her_mood() {
    let mut mind = Mind::new(1);
    let mut now = at(15);
    for _ in 0..40 {
        mind.cared(0.4, true, now);
        now += Duration::minutes(1);
        let tone = mind.feeling(&mind.lacks(&CALM), Feeling::default(), now).tone();
        assert!(!matches!(tone, Tone::Low | Tone::Prickly | Tone::Dull), "{tone:?}");
        assert!(!mind.whens(tone, None, now).contains(&When::Crowded));
    }
    // 撫でられすぎて気分が動いても、使う人のせいにした理由は言わない
    for _ in 0..40 {
        mind.cared(0.4, false, now);
    }
    assert_eq!(mind.mood_why(Tone::Prickly, now), None);
}

#[test]
fn what_was_forgotten_leaves_no_mood_reason() {
    for clear in [false, true] {
        let mut mind = Mind::new(1);
        let mut a = around([0.5; 6]);
        mind.learn(&[(a.now, "ドリームリンクの 10 連で爆死".into())], a.now);
        assert_eq!(mind.mood_why(Tone::Low, a.now), Some("今日のガチャがだめだったから".into()));
        for _ in 0..30 {
            live(&mut mind, &mut a, 5);
            if mind.recent.iter().any(|w| w.why.ends_with("取り返したいし")) {
                break;
            }
        }
        assert!(mind.recent.iter().any(|w| w.why.ends_with("取り返したいし")));
        if clear {
            mind.clear(a.now);
        } else {
            mind.forget(&["爆死".into()]);
        }
        assert_eq!(mind.mood_why(Tone::Low, a.now), None);
        assert!(!mind.whens(Tone::Usual, None, a.now).contains(&When::Lost));
        assert!(mind.recent.iter().all(|w| !w.why.contains("取り返したいし")));
    }
}

#[test]
fn working_beside_her_every_day_is_not_a_long_absence() {
    let mut mind = Mind::new(1);
    let mut a = around(CALM);
    a.scene = Scene::Beside;
    mind.cared(0.2, false, a.now);
    for _ in 0..6 {
        a.now += Duration::hours(12);
        mind.think(&a);
    }
    mind.cared(0.2, false, a.now);
    assert_eq!(mind.back, None);
}

/// 1 週間分の記録とまとめを作って読む：`NEMU_WILL_OUT=<フォルダ> cargo test write_a_week -- --ignored`
#[test]
#[ignore = "読むため"]
fn write_a_week() {
    let dir = std::path::PathBuf::from(std::env::var("NEMU_WILL_OUT").expect("NEMU_WILL_OUT に、書き出すフォルダ"));
    let (mut mind, mut dice, mut kept) = (Mind::new(7), 9, Vec::new());
    let mut a = around([0.4; 6]);
    // 箱庭のかわり：欲求は少しずつたまり、ときどき満たされる
    let fills = [0.0006, 0.0011, 0.0016, 0.0008, 0.0007, 0.0009];
    for _ in 0..7 {
        a.now = (a.now + Duration::days(1)).date().and_hms_opt(10, 0, 0).unwrap();
        for i in 0..13 * 720 {
            a.now += Duration::seconds(5);
            if i % 12 == 0 {
                for (x, fill) in a.life.iter_mut().zip(fills) {
                    *x = if next(&mut dice) < 0.004 { 0.1 } else { (*x + fill * 2.0 * next(&mut dice)).min(1.0) };
                }
            }
            if i % 360 == 0 {
                a.scene = [Scene::Alone, Scene::Beside, Scene::Beside, Scene::Together][(next(&mut dice) * 4.0) as usize];
                a.body = next(&mut dice) < 0.6;
                if next(&mut dice) < 0.08 {
                    let text = ["10 連で限定が来た", "ドリームリンクの 10 連で爆死", "1 時間レスバして論破した", "深夜のレスバを晒された"][(next(&mut dice) * 4.0) as usize];
                    mind.learn(&[(a.now, text.into())], a.now);
                }
            }
            if let Some(will) = mind.think(&a) {
                mind.finished(will.id, if next(&mut dice) < 0.1 { End::Stopped } else { End::Done }, a.now);
            }
            mind.ponder(&a);
            let new = mind.unlogged();
            if let Some(last) = new.last() {
                mind.logged(last.id);
                kept.extend(new);
            }
        }
    }
    super::super::log::tests::write_week(&dir, kept);
}

/// 1 晩の意思を読む：`cargo test print_an_evening -- --ignored --nocapture`
#[test]
#[ignore = "読むため"]
fn print_an_evening() {
    for seed in 1..=2 {
        println!("---- {seed}");
        let mut a = around([0.45, 0.5, 0.6, 0.45, 0.35, 0.5]);
        let mut mind = Mind::new(seed);
        let day = |hours: i64, text: &str| (a.now - Duration::hours(hours), text.to_string());
        mind.learn(&[day(50, "ネルカが肉じゃがを作ってくれた"), day(1, if seed == 1 { "ドリームリンクの 10 連で爆死" } else { "1 時間レスバして論破した" }), day(26, "ドリームリンクの 10 連で爆死"), day(4, "すやすやタイマーのバグを 1 つ直したら別のバグが 2 つ増えた")], a.now);
        for i in 0..18 {
            let tone = mind.feeling(&mind.lacks(&a.life), a.talk, a.now).tone();
            println!("〔{}・{}〕", tone.name(), mind.mood_why(tone, a.now).unwrap_or("思い当たらない".into()));
            if i == 9 {
                mind.cared(0.8, false, a.now);
            }
            for w in live(&mut mind, &mut a, 10) {
                println!("{} {}{}（{:?}・{}）", w.at.format("%H:%M"), if w.say { "" } else { "（思っただけ）" }, w.words, w.outcome, w.why);
            }
        }
        println!("浮かんだ記憶：{:?}", mind.past.shown(a.now));
    }
}
#[test]
fn she_always_has_something_in_mind_and_it_does_not_change_what_she_does() {
    let life = [0.45, 0.5, 0.6, 0.45, 0.35, 0.5];
    // 家にいても・話していても、2 分とあけずに何かを思う。体は動かさない
    for scene in [Scene::Alone, Scene::Beside, Scene::Together] {
        let mut a = Around { body: false, scene, ..around(life) };
        let mut mind = Mind::new(3);
        let mut thoughts = Vec::new();
        for _ in 0..240 * 12 {
            a.now += Duration::seconds(5);
            assert!(mind.think(&a).is_none());
            thoughts.extend(mind.ponder(&a).cloned());
        }
        assert!(thoughts.windows(2).all(|w| (60..=120).contains(&(w[1].at - w[0].at).num_seconds())), "{scene:?}");
        assert!(thoughts.iter().all(|w| w.outcome == Outcome::Thought && !w.say && !w.words.is_empty() && !w.mood.is_empty() && w.need.1 > 0.0));
        let kinds: std::collections::BTreeSet<_> = thoughts.iter().map(|w| w.kind.as_str()).collect();
        assert!(kinds.len() >= 10, "{kinds:?}");
        // 同じことを続けて思わない
        assert!(thoughts.windows(2).all(|w| w[0].kind != w[1].kind));
    }
    // 思っても、体ですることの多さは変わらない
    let acted = |ponder: bool| {
        (0..20u64).map(|seed| {
            let mut mind = Mind::new(seed);
            let mut a = around(life);
            let mut n = 0;
            for _ in 0..120 * 12 {
                a.now += Duration::seconds(5);
                if let Some(will) = mind.think(&a) {
                    mind.finished(will.id, End::Done, a.now);
                    n += 1;
                }
                if ponder {
                    mind.ponder(&a);
                }
            }
            n
        }).sum::<i32>()
    };
    let (with, without) = (acted(true), acted(false));
    assert!((with - without).abs() * 10 < without, "{with} {without}");
}

#[test]
fn the_log_waits_for_what_she_is_still_doing() {
    let mut mind = Mind::new(1);
    let mut a = around(CALM);
    let will = mind.force("stretch", &a).unwrap();
    a.now += Duration::seconds(70);
    mind.ponder(&a).unwrap();
    // している途中のものを追いこして書かない（書いたあとで終わり方が変わらないように）
    assert!(mind.unlogged().is_empty());
    mind.finished(will.id, End::Done, a.now);
    assert_eq!(mind.unlogged().iter().map(|w| w.outcome).collect::<Vec<_>>(), [Outcome::Done, Outcome::Thought]);
    mind.logged(2);
    assert!(mind.unlogged().is_empty());
}

#[test]
fn thinking_while_busy_does_not_change_when_she_moves() {
    // 5 分ずつ、体が空く・ふさがるをくり返す。ふさがっているあいだに思っていても、動く時刻は変わらない
    let run = |ponder: bool, seed: u64| {
        let mut mind = Mind::new(seed);
        let mut a = around([0.4, 0.4, 0.8, 0.4, 0.4, 0.4]);
        let mut n = 0;
        for i in 0..240 * 12 {
            a.now += Duration::seconds(5);
            a.body = i / 60 % 2 == 0;
            if !a.body && !ponder {
                continue;
            }
            if let Some(will) = mind.think(&a) {
                mind.finished(will.id, End::Done, a.now);
                n += 1;
            }
            if ponder {
                mind.ponder(&a);
            }
        }
        n
    };
    let (with, without): (i32, i32) = ((0..20).map(|s| run(true, s)).sum(), (0..20).map(|s| run(false, s)).sum());
    assert!((with - without).abs() * 12 < without, "{with} {without}");
}

#[test]
fn forgetting_a_word_also_finds_its_topic_after_the_event_is_gone() {
    let mut mind = Mind::new(1);
    assert_eq!(mind.forget(&["ガチャの話".into()]), ["ガチャ"]);
    assert_eq!(mind.forget(&["10 連で爆死した".into()]), ["ガチャ"]);
    assert!(mind.forget(&["きのうの天気".into()]).is_empty());
}

#[test]
fn sometimes_the_reason_she_gives_is_not_the_real_one() {
    let mut total = 0;
    let mut slips = BTreeMap::<String, usize>::new();
    for seed in 0..20 {
        let mut a = around([0.45, 0.5, 0.6, 0.45, 0.5, 0.5]);
        a.scene = if seed % 2 == 0 { Scene::Beside } else { Scene::Alone };
        let mut mind = Mind::new(seed);
        if seed % 5 == 0 {
            mind.learn(&[(a.now, "ドリームリンクの 10 連で爆死".into())], a.now);
        }
        for w in live(&mut mind, &mut a, 240) {
            total += 1;
            if !w.cause.is_empty() {
                assert_ne!(w.cause, w.why);
                *slips.entry(w.cause).or_default() += 1;
            }
        }
    }
    let share = slips.values().sum::<usize>() as f64 / f64::from(total);
    // 「たまに」。ふだんは、言ったとおりの理由
    assert!((0.05..0.35).contains(&share), "{share} {slips:?}");
    assert!(slips.len() >= 4, "{slips:?}");
}

#[test]
fn habits_grow_over_weeks_but_do_not_take_over() {
    let mut mind = Mind::new(4);
    let mut dice = 3;
    let mut weeks = Vec::new();
    for day in 0..70 {
        if day % 35 == 0 {
            weeks.push(BTreeMap::<String, usize>::new());
        }
        let mut a = around([0.0; 6].map(|_: f64| 0.2 + 0.6 * next(&mut dice)));
        a.now = at(20) + Duration::days(day);
        for w in live(&mut mind, &mut a, 180) {
            *weeks.last_mut().unwrap().entry(w.kind).or_default() += 1;
        }
    }
    assert!(!mind.habits.named().is_empty());
    for week in &weeks {
        let all: usize = week.values().sum();
        assert!(week.len() >= 14 && week.values().all(|n| n * 4 <= all), "{week:?}");
    }
    // 習慣だけでは動かない
    let mut a = around([0.0; 6]);
    a.now = at(20) + Duration::days(71);
    for need in ["body", "company", "curiosity"] {
        mind.pass(a.now);
        mind.eased.insert(need.into(), 1.0);
    }
    mind.mood = Mood::default();
    mind.touched = 0.0;
    let idle = live(&mut mind, &mut a, 3);
    assert!(idle.iter().all(|w| w.kind == REMEMBER), "{idle:?}");
}

/// `days` 日、夜に 3 時間ずつ暮らす。`luck` は、箱庭の出来事のうち、よいことの割合
fn years(seed: u64, days: i64, luck: f64) -> Mind {
    let (mut mind, mut dice) = (Mind::new(seed), seed + 100);
    for day in 0..days {
        let mut a = around([0.0; 6].map(|_: f64| 0.2 + 0.6 * next(&mut dice)));
        a.now = at(20) + Duration::days(day);
        a.scene = if next(&mut dice) < 0.5 { Scene::Beside } else { Scene::Alone };
        if next(&mut dice) < 0.5 {
            let good = next(&mut dice) < luck;
            let text = match (next(&mut dice) < 0.5, good) {
                (true, true) => "10 連で限定が来た",
                (true, false) => "ドリームリンクの 10 連で爆死",
                (false, true) => "1 時間レスバして論破した",
                (false, false) => "深夜のレスバを晒された",
            };
            mind.learn(&[(a.now, text.into())], a.now);
        }
        for _ in 0..180 * 6 {
            a.now += Duration::seconds(10);
            if let Some(will) = mind.think(&a) {
                mind.finished(will.id, if next(&mut dice) < 0.1 { End::Stopped } else { End::Done }, a.now);
                if will.kind == "dance" && next(&mut dice) < 0.6 {
                    mind.cared(0.6, false, a.now + Duration::seconds(30));
                }
            }
        }
    }
    mind
}

#[test]
fn half_a_year_makes_her_a_little_different_but_still_nemu() {
    let (lucky, unlucky) = (years(1, 180, 0.8), years(1, 180, 0.2));
    for mind in [&lucky, &unlucky] {
        // 撫でられた踊りは、好きなほうへ動く
        assert!(mind.grow.pull("dance") > 0.03, "{}", mind.grow.page());
        assert!((2..=20).contains(&mind.grow.story(true).len()), "{}", mind.grow.page());
        assert!(KINDS.iter().all(|k| mind.grow.pull(k.id).abs() <= 0.25));
    }
    // 運のちがいが、好みのちがいになる
    assert!(lucky.grow.pull("gacha") > unlucky.grow.pull("gacha") + 0.05);
    // 好みがついても、ひとつのことばかりにはならない
    let mut mind = lucky.clone();
    let mut a = around([0.45, 0.5, 0.6, 0.45, 0.5, 0.5]);
    a.now = at(20) + Duration::days(181);
    let wills = live(&mut mind, &mut a, 600);
    let most = KINDS.iter().map(|k| count(&wills, k.id)).max().unwrap();
    assert!(most * 4 <= wills.len(), "{most} / {}", wills.len());
}

#[test]
fn asked_to_dance_she_answers_from_how_she_feels() {
    let now = at(21);
    let urge = |mind: &Mind, life: [f64; 6]| mind.dance_urge(&life, Feeling::default(), now).0;
    let mut mind = Mind::new(1);
    mind.pass(now);
    assert_eq!(urge(&mind, CALM), Urge::Mid);
    let mut wants = CALM;
    wants[2] = 1.0;
    assert_eq!(urge(&mind, wants), Urge::High);
    // 眠ければ、刺激がほしくても気が乗らない
    wants[0] = 1.0;
    assert_eq!(mind.dance_urge(&wants, Feeling::default(), now), (Urge::Low, "眠い"));
    // 会話で決めて踊ったあとは、しばらく疲れている。1 時間もすれば戻る
    mind.danced(now);
    assert_eq!(mind.dance_urge(&CALM, Feeling::default(), now), (Urge::Low, "さっき踊ったばかりで、疲れた"));
    let later = now + Duration::minutes(60);
    mind.pass(later);
    assert_ne!(mind.dance_urge(&CALM, Feeling::default(), later).1, "さっき踊ったばかりで、疲れた");
}

#[test]
fn what_the_user_stopped_is_neither_unhappy_nor_unfinished() {
    let a = around(CALM);
    let stop = |hushed: Option<i64>| {
        let mut mind = Mind::new(1);
        let will = mind.force("walk", &a).unwrap();
        if let Some(seconds) = hushed.filter(|s| *s >= 0) {
            mind.hushed(a.now - Duration::seconds(seconds));
        }
        mind.finished(will.id, End::Stopped, a.now);
        // 打ち始めで先に止まり、あとから「やめて」が届くこともある（負の秒）
        if let Some(seconds) = hushed.filter(|s| *s < 0) {
            mind.hushed(a.now - Duration::seconds(seconds));
        }
        // 止められたのかが分かるまで待ってから、楽しさ・気分に入る
        mind.pass(a.now + Duration::seconds(CUT_WAIT));
        assert_eq!(mind.recent.back().unwrap().outcome, Outcome::Stopped);
        mind
    };
    let mut fresh = Mind::new(1);
    fresh.force("walk", &a).unwrap();
    fresh.pass(a.now + Duration::seconds(CUT_WAIT));
    let grow = |mind: &Mind| serde_json::to_string(&mind.grow).unwrap();
    for hushed in [stop(Some(1)), stop(Some(-8))] {
        assert!(hushed.unfinished.is_none() && grow(&hushed) == grow(&fresh));
        assert_eq!(serde_json::to_string(&hushed.mood).unwrap(), serde_json::to_string(&fresh.mood).unwrap());
    }
    // ほかの理由で止まったなら、前のまま
    for other in [stop(None), stop(Some(60))] {
        assert!(other.unfinished.is_some() && grow(&other) != grow(&fresh));
    }
    // 前にしかけていたことの続きも、したがらない
    let mut mind = stop(None);
    mind.hushed(a.now);
    assert!(mind.unfinished.is_none());
}
