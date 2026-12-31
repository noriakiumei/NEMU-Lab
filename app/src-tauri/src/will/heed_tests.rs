use super::*;

fn at(hour: u32, minute: u32) -> NaiveDateTime {
    chrono::NaiveDate::from_ymd_opt(2026, 12, 26).unwrap().and_hms_opt(hour, minute, 0).unwrap()
}

/// 夜、ひとりで立っている
fn place() -> Place {
    Place { now: at(21, 0), lacks: [0.4; NEEDS], learn: false, sleepy: 0.3, feeling: Feeling::default(), scene: Scene::Alone, heavy: false, typing: false, call: false, busy: false, asleep: false, free: true, walk: true, may_say: true }
}

fn seen(what: What) -> Seen {
    Seen { what, sudden: false, calm: None, now: None }
}

/// 同じことが、毎回はじめて起きたときの反応
fn often(seen: &Seen, place: &Place) -> Vec<Answer> {
    (0..600).map(|seed| Heed::new(seed).choose(seen, place)).collect()
}

fn share(all: &[Answer], test: impl Fn(React) -> bool) -> f64 {
    all.iter().filter(|a| test(a.react)).count() as f64 / all.len() as f64
}

/// 1 日分の出来事：（時, 分, 何が, 急か, 静かか, 何分続くか）
fn day() -> Vec<(u32, u32, What, bool, Option<bool>, i64)> {
    use What::*;
    let mut all = Vec::new();
    // 午前：動画を見て、通話。昼と夜：曲を続けて聞く。あいだに物音
    for (hour, minute) in [(9, 10), (9, 40), (13, 5), (17, 20), (22, 40)] {
        all.push((hour, minute, Talk, false, None, 12));
    }
    for (hour, minute) in [(10, 30), (16, 0)] {
        all.push((hour, minute, Call, false, None, 25));
    }
    for i in 0..10 {
        all.push((14, i * 4, Music, false, Some(i % 3 == 0), 4));
        all.push((21, i * 4, Music, false, Some(i % 3 == 1), 4));
    }
    for (hour, minute, sudden) in [(9, 0, false), (11, 15, true), (11, 50, false), (12, 40, false), (15, 10, true), (18, 30, false), (19, 5, false), (20, 10, true), (23, 20, false), (23, 45, false)] {
        all.push((hour, minute, Other, sudden, None, 0));
    }
    all.sort_by_key(|e| (e.0, e.1));
    all
}

/// 1 日を過ごす。続いているあいだは、選び直す
fn live(seed: u64, sleepy: f64, feeling: Feeling, over: impl Fn(&mut Place)) -> Vec<(What, Answer)> {
    let mut heed = Heed::new(seed);
    let mut out = Vec::new();
    for (hour, minute, what, sudden, calm, minutes) in day() {
        let (start, mut said) = (at(hour, minute), None);
        let (mut t, mut now) = (start, None);
        loop {
            let mut p = Place { now: t, sleepy, feeling, call: what == What::Call, may_say: said.is_none(), ..place() };
            over(&mut p);
            let answer = heed.choose(&Seen { what, sudden: sudden && now.is_none(), calm, now }, &p);
            if answer.words.is_some() {
                said = Some(t);
            }
            // 同じ反応が続いているだけなら、1 件
            if now != Some(answer.react) {
                out.push((what, answer.clone()));
            }
            now = Some(answer.react);
            t += Duration::seconds(answer.again as i64);
            if t >= start + Duration::minutes(minutes) {
                break;
            }
        }
    }
    out
}

const LIVELY: Feeling = Feeling::of(0.35, 0.4);
const WEARY: Feeling = Feeling::of(-0.1, -0.35);

#[test]
fn the_same_day_goes_differently_when_she_is_sleepy() {
    let rate = |sleepy, feeling, test: &dyn Fn(What, React) -> bool| {
        let all: Vec<_> = (0..40).flat_map(|seed| live(seed, sleepy, feeling, |_| {})).collect();
        all.iter().filter(|(what, a)| test(*what, a.react)).count() as f64 / all.len() as f64
    };
    let passes = |_: What, r: React| r.passes();
    let (awake, drowsy) = (rate(0.2, LIVELY, &passes), rate(0.85, WEARY, &passes));
    println!("流した割合：元気な日 {awake:.2}・眠い日 {drowsy:.2}");
    let wired = |sleepy, feeling| {
        let all: Vec<_> = (0..40).flat_map(|seed| live(seed, sleepy, feeling, |_| {})).filter(|(what, _)| matches!(what, What::Music | What::Call)).collect();
        all.iter().filter(|(_, a)| a.react.passes()).count() as f64 / all.len() as f64
    };
    println!("曲と通話だけで流した割合：元気な日 {:.2}・ふつうの日 {:.2}・眠い日 {:.2}", wired(0.2, LIVELY), wired(0.4, Feeling::default()), wired(0.85, WEARY));
    for (day, x) in [("元気な日", awake), ("ふつうの日", rate(0.4, Feeling::default(), &passes)), ("眠い日", drowsy)] {
        assert!((0.5..=0.8).contains(&x), "{day}：{x:.2}");
    }
    assert!(drowsy > awake + 0.05);
    let ride = |what: What, r: React| what == What::Music && r == React::Groove;
    let (up, down) = (rate(0.2, LIVELY, &ride), rate(0.85, WEARY, &ride));
    println!("曲に大きく乗った割合：元気な日 {up:.2}・眠い日 {down:.2}");
    assert!(up > 2.5 * down, "{up:.2} {down:.2}");
    // 同じ日・同じ種でも、選ぶものが変わる
    assert_ne!(live(1, 0.2, LIVELY, |_| {}), live(1, 0.85, WEARY, |_| {}));
}

#[test]
fn she_mostly_rides_music_she_is_in_the_mood_for() {
    let all = often(&Seen { calm: Some(false), ..seen(What::Music) }, &Place { feeling: LIVELY, ..place() });
    let rides = share(&all, React::rides);
    assert!((0.5..0.9).contains(&rides), "{rides:.2}");
    // だるいときは、はずむ曲より静かな曲
    let tired = Place { feeling: WEARY, ..place() };
    let by = |calm| share(&often(&Seen { calm: Some(calm), ..seen(What::Music) }, &tired), React::rides);
    assert!(by(true) > by(false) + 0.05);
}

#[test]
fn what_her_body_cannot_show_is_not_chosen() {
    for what in [What::Music, What::Talk, What::Other, What::Call] {
        let busy = often(&Seen { sudden: true, ..seen(what) }, &Place { free: false, ..place() });
        assert!(busy.iter().all(|a| !a.react.moves()), "{what:?}");
        let still = often(&seen(what), &Place { walk: false, feeling: WEARY, ..place() });
        assert!(still.iter().all(|a| a.react != React::Away), "{what:?}");
    }
}

#[test]
fn only_music_is_ridden() {
    for what in [What::Talk, What::Other, What::Call] {
        for sudden in [false, true] {
            assert!(often(&Seen { sudden, ..seen(what) }, &Place { feeling: LIVELY, ..place() }).iter().all(|a| !matches!(a.react, React::Groove | React::Faint | React::Say)));
        }
    }
}

#[test]
fn while_the_user_types_nothing_new_begins() {
    for what in [What::Music, What::Talk, What::Other, What::Call] {
        let all = often(&Seen { sudden: true, ..seen(what) }, &Place { typing: true, ..place() });
        assert!(all.iter().all(|a| a.react.passes()), "{what:?}");
    }
}

#[test]
fn during_a_call_she_says_nothing_and_keeps_small() {
    for what in [What::Music, What::Talk, What::Other, What::Call] {
        let all = often(&Seen { sudden: true, ..seen(what) }, &Place { call: true, feeling: LIVELY, ..place() });
        assert!(all.iter().all(|a| a.words.is_none() && !matches!(a.react, React::Say | React::Groove | React::Startle | React::Away | React::Listen)), "{what:?}");
    }
}

#[test]
fn beside_a_working_user_only_face_and_riding() {
    for what in [What::Music, What::Talk, What::Other] {
        let all = often(&Seen { sudden: true, ..seen(what) }, &Place { scene: Scene::Beside, feeling: LIVELY, ..place() });
        assert!(all.iter().all(|a| a.react.face_only() || matches!(a.react, React::Faint | React::Groove)), "{what:?}");
    }
}

#[test]
fn when_the_user_is_down_she_does_not_frolic() {
    let all = often(&seen(What::Music), &Place { heavy: true, feeling: LIVELY, ..place() });
    assert!(all.iter().all(|a| !matches!(a.react, React::Groove | React::Say | React::Smile | React::Startle | React::Annoyed)));
}

#[test]
fn what_was_stopped_is_not_chosen_for_an_hour() {
    for seed in 0..60 {
        let (mut heed, mut p) = (Heed::new(seed), Place { feeling: LIVELY, ..place() });
        let music = Seen { calm: Some(false), ..seen(What::Music) };
        while !heed.choose(&music, &p).react.rides() {
            p.now += Duration::minutes(4);
        }
        heed.stopped(false, true, p.now);
        let stopped = p.now;
        for minutes in (1..60).step_by(3) {
            p.now = stopped + Duration::minutes(minutes);
            assert!(!heed.choose(&music, &p).react.rides(), "seed {seed}: {minutes} 分");
        }
        // 1 時間たてば、また乗ることがある
        assert!((0..60).any(|i| {
            p.now = stopped + Duration::minutes(61 + i * 5);
            heed.choose(&music, &p).react.rides()
        }));
    }
}

#[test]
fn quiet_bars_everything_that_stands_out() {
    for what in [What::Music, What::Talk, What::Other] {
        for seed in 0..200 {
            let mut heed = Heed::new(seed);
            heed.stopped(true, false, at(21, 0));
            let answer = heed.choose(&Seen { sudden: true, ..seen(what) }, &Place { now: at(21, 30), ..place() });
            assert!(answer.react.passes() || matches!(answer.react, React::Glance | React::Near), "{answer:?}");
        }
    }
}

#[test]
fn she_gets_used_to_it_and_big_reactions_stay_rare() {
    for seed in 0..30 {
        let mut heed = Heed::new(seed);
        let all: Vec<_> = (0..60).map(|m| heed.choose(&Seen { sudden: true, ..seen(What::Other) }, &Place { now: at(21, m), ..place() })).collect();
        let count = |r| all.iter().filter(|a| a.react == r).count();
        assert!(count(React::Startle) <= 6 && count(React::Tilt) <= 3 && count(React::Annoyed) <= 1);
    }
    let first = share(&often(&seen(What::Talk), &place()), React::passes);
    let later: Vec<_> = (0..600)
        .map(|seed| {
            let mut heed = Heed::new(seed);
            for m in 0..6 {
                heed.choose(&seen(What::Talk), &Place { now: at(20, 50 + m), ..place() });
            }
            heed.choose(&seen(What::Talk), &place())
        })
        .collect();
    assert!(share(&later, React::passes) > first + 0.08);
}

#[test]
fn a_song_that_goes_on_is_one_thing() {
    for seed in 0..50 {
        let mut heed = Heed::new(seed);
        let mut now = None;
        for m in 0..6 {
            now = Some(heed.choose(&Seen { now, ..seen(What::Music) }, &Place { now: at(21, m), ..place() }).react);
        }
        // 同じ反応が続くあいだは増えず、慣れも 1 回分
        assert!(heed.did.iter().zip(heed.did.iter().skip(1)).all(|(a, b)| a.react != b.react));
        assert!(heed.used_to[&What::Music] <= HABIT);
    }
}

#[test]
fn a_clock_set_back_does_not_bar_her_forever() {
    let mut heed = Heed::new(1);
    heed.stopped(true, true, at(23, 0));
    heed.pass(at(9, 0));
    heed.pass(at(10, 1));
    assert!(heed.barred.is_empty());
}

#[test]
fn her_lines_blame_and_ask_nothing() {
    let touched = [What::Pat, What::Click, What::Spin, What::Carry].map(enough);
    let said = [What::Music, What::Back].map(|what| lines(what, 0)).into_iter().chain((0..24).map(hour_lines));
    for line in touched.into_iter().chain(said).flatten() {
        assert!(!["てよ", "ないで", "！", "あなた", "もっと", "寝", "さみし", "遅", "まだ"].iter().any(|w| line.contains(w)), "{line}");
    }
}

const TOUCHES: [What; 4] = [What::Pat, What::Click, What::Spin, What::Carry];

/// `gap` 秒おきに `times` 回触られたときの、最後の反応
fn touched(what: What, times: i64, gap: i64, place: &Place) -> Vec<Answer> {
    (0..600)
        .map(|seed| {
            let mut heed = Heed::new(seed);
            (0..times).map(|i| heed.choose(&seen(what), &Place { now: place.now + Duration::seconds(i * gap), ..place.clone() })).last().unwrap()
        })
        .collect()
}

fn fed_up(react: React) -> bool {
    matches!(react, React::Annoyed | React::Enough | React::Away)
}

#[test]
fn a_first_touch_is_answered_as_before_and_many_are_not() {
    for what in TOUCHES {
        let (first, many) = (touched(what, 1, 20, &place()), touched(what, 8, 20, &place()));
        println!("{what:?}：もういい、の割合 1 回め {:.2}・8 回め {:.2}", share(&first, fed_up), share(&many, fed_up));
        assert!(share(&first, fed_up) < 0.05, "{what:?}");
        // 運ぶのは、どいてほしいときにもするので、いやがることは少なめ
        assert!(share(&many, fed_up) > if what == What::Carry { 0.15 } else { 0.4 }, "{what:?}");
        // 間をあければ、また、はじめのように返す
        assert!(share(&touched(what, 8, 30 * 60, &place()), fed_up) < 0.12, "{what:?}");
    }
    for what in [What::Pat, What::Click] {
        assert!(share(&touched(what, 1, 20, &place()), |r| r == React::Usual) > 0.5, "{what:?}");
    }
}

#[test]
fn patting_on_and_on_changes_her_mind_halfway() {
    let turned = (0..200).filter(|seed| {
        let (mut heed, mut now, mut t) = (Heed::new(*seed), None, 0.0);
        while t < 90.0 {
            let answer = heed.choose(&Seen { now, ..seen(What::Pat) }, &Place { now: at(21, 0) + Duration::seconds(t as i64), ..place() });
            now = Some(answer.react);
            t += answer.again;
            if fed_up(answer.react) {
                return true;
            }
        }
        false
    });
    let turned = turned.count();
    assert!((120..=199).contains(&turned), "{turned}");
}

#[test]
fn a_click_is_never_ignored() {
    let (mut barred, mut called) = (Heed::new(3), place());
    barred.stopped(true, false, called.now);
    called.call = true;
    for (heed, place) in [(barred, place()), (Heed::new(4), called), (Heed::new(5), Place { typing: true, heavy: true, sleepy: 0.95, asleep: true, busy: true, ..place() })] {
        let mut heed = heed;
        for i in 0..100 {
            let react = heed.choose(&seen(What::Click), &Place { now: place.now + Duration::seconds(i * 5), ..place.clone() }).react;
            assert!(!react.passes(), "{react:?}");
        }
    }
}

#[test]
fn touch_keeps_the_same_lines_not_to_cross() {
    for what in TOUCHES {
        let by = |place: Place| touched(what, 8, 20, &place);
        let new = |r: React| !(r.passes() || r == React::Usual || (what == What::Click && r == React::Glance));
        assert!(by(Place { typing: true, ..place() }).iter().all(|a| !new(a.react)), "{what:?}");
        assert!(by(Place { call: true, ..place() }).iter().all(|a| a.words.is_none() && a.react != React::Usual), "{what:?}");
        assert!(by(Place { scene: Scene::Beside, ..place() }).iter().all(|a| a.react.face_only() || a.react == React::Usual), "{what:?}");
        assert!(by(Place { heavy: true, ..place() }).iter().all(|a| !fed_up(a.react) && a.react != React::Smile), "{what:?}");
        // 「やめて」と言われた返しは、1 時間しない
        for seed in 0..200 {
            let mut heed = Heed::new(seed);
            let first = heed.choose(&seen(what), &place()).react;
            heed.stopped(false, false, at(21, 1));
            for minutes in 2..60 {
                let react = heed.choose(&seen(what), &Place { now: at(21, minutes), ..place() }).react;
                assert!(react != first || first.passes() || first == React::Glance, "{what:?} {first:?}");
            }
        }
    }
    // 触られたときだけの返しは、ほかのことには選ばない
    for what in [What::Music, What::Talk, What::Other, What::Call] {
        assert!(often(&seen(what), &place()).iter().all(|a| !matches!(a.react, React::Usual | React::Mute | React::Enough)));
    }
}

const WORK: [What; 5] = [What::Window, What::Task, What::Back, What::Typed, What::Hour];

#[test]
fn work_and_news_keep_the_same_lines_not_to_cross() {
    for what in WORK {
        let by = |place: Place| often(&seen(what), &Place { now: at(12, 0), feeling: LIVELY, ..place });
        let quiet = |r: React| r.passes() || (what == What::Task && r == React::Glance);
        assert!(by(Place { typing: true, ..place() }).iter().all(|a| quiet(a.react)), "{what:?}");
        assert!(by(Place { call: true, ..place() }).iter().all(|a| a.words.is_none() && (a.react.face_only() || (what == What::Window && a.react == React::Usual))), "{what:?}");
        assert!(by(Place { heavy: true, ..place() }).iter().all(|a| !matches!(a.react, React::Say | React::Smile) && (what != What::Task || a.react == React::Glance)), "{what:?}");
        if what != What::Back {
            assert!(by(Place { scene: Scene::Beside, ..place() }).iter().all(|a| a.react.face_only() || a.react == React::Usual), "{what:?}");
        }
    }
}

#[test]
fn news_is_never_ignored() {
    let tired = Place { sleepy: 0.95, asleep: true, busy: true, feeling: WEARY, ..place() };
    for place in [place(), tired.clone(), Place { typing: true, call: true, ..tired }] {
        assert!(often(&seen(What::Task), &place).iter().all(|a| !a.react.passes()));
    }
}

#[test]
fn a_day_of_work_is_mostly_let_pass_but_not_always() {
    let passed = |sleepy, feeling: Feeling| {
        let all: Vec<Answer> = (0..60)
            .flat_map(|seed| {
                let mut heed = Heed::new(seed);
                (9..24).flat_map(move |hour| [(0, What::Hour), (5, What::Window), (12, What::Window), (25, What::Typed), (33, What::Task), (40, What::Back), (50, What::Window)].map(|e| (hour, e)))
                    .filter(|(hour, (_, what))| *what != What::Hour || !hour_lines(*hour).is_empty())
                    .map(|(hour, (minute, what))| {
                        let scene = if what == What::Hour { Scene::Alone } else { Scene::Beside };
                        heed.choose(&seen(what), &Place { now: at(hour, minute), sleepy, feeling, scene, ..place() })
                    })
                    .collect::<Vec<_>>()
            })
            .collect();
        share(&all, React::passes)
    };
    let (awake, drowsy) = (passed(0.2, LIVELY), passed(0.85, WEARY));
    println!("作業の 1 日で流した割合：元気な日 {awake:.2}・眠い日 {drowsy:.2}");
    assert!((0.5..=0.75).contains(&awake) && (0.6..=0.8).contains(&drowsy), "{awake:.2} {drowsy:.2}");
}

#[test]
fn hours_without_words_say_nothing() {
    for hour in 0..24 {
        let all = often(&seen(What::Hour), &Place { now: at(hour, 0), feeling: LIVELY, ..place() });
        assert_eq!(all.iter().any(|a| a.react == React::Say), !hour_lines(hour).is_empty(), "{hour}");
        assert!(all.iter().all(|a| (a.react == React::Say) == a.words.is_some()));
    }
}

#[test]
fn stop_bars_what_was_shown_even_if_something_was_let_pass_since() {
    for seed in 0..300 {
        let mut heed = Heed::new(seed);
        if heed.choose(&seen(What::Back), &place()).react != React::Say {
            continue;
        }
        if !heed.choose(&seen(What::Window), &Place { now: at(21, 1), ..place() }).react.passes() {
            continue;
        }
        heed.stopped(false, false, at(21, 2));
        assert!(heed.barred.contains_key(&React::Say));
        return;
    }
    panic!("試す組が見つからない");
}

// ---- 結果を覚えて、次に使う（lessons.rs） ----

use super::lessons::KEEP as KEEP_LESSONS;

/// 結果を覚えながら `days` 日を過ごす。見せた反応のあとに `after` を呼ぶ。日ごとの、流した割合を返す
fn grow(heed: &mut Heed, days: i64, lacks: [f64; NEEDS], after: impl Fn(&mut Heed, &Answer, NaiveDateTime)) -> Vec<f64> {
    (0..days)
        .map(|d| {
            let (mut passed, mut all) = (0, 0);
            for (hour, minute, what, sudden, calm, _) in day() {
                let now = at(hour, minute) + Duration::days(d);
                let answer = heed.choose(&Seen { what, sudden, calm, now: None }, &Place { now, lacks, learn: true, call: what == What::Call, feeling: LIVELY, ..place() });
                all += 1;
                passed += usize::from(answer.react.passes());
                if !answer.react.passes() {
                    after(heed, &answer, now + Duration::minutes(1));
                }
            }
            passed as f64 / all as f64
        })
        .collect()
}

fn mean(all: &[f64]) -> f64 {
    all.iter().sum::<f64>() / all.len() as f64
}

#[test]
fn sixty_days_with_someone_who_loves_everything_do_not_make_her_eager() {
    for lacks in [[0.4; NEEDS], [1.0; NEEDS]] {
        let (mut before, mut last) = (Vec::new(), Vec::new());
        for seed in 0..6 {
            let days = grow(&mut Heed::new(seed), 60, lacks, |heed, _, now| heed.petted(now));
            before.extend(grow(&mut Heed::new(seed), 10, lacks, |heed, _, _| heed.lessons.clear()));
            last.extend_from_slice(&days[50..]);
        }
        let (before, last) = (mean(&before), mean(&last));
        println!("流した割合：覚える前 {before:.2}・何でも撫でる人と 60 日 {last:.2}");
        assert!(last > before / 2.0, "{before:.2} → {last:.2}");
    }
}

#[test]
fn what_was_stopped_fades_in_that_scene_and_little_elsewhere() {
    let music = Seen { calm: Some(false), ..seen(What::Music) };
    let rides = |stops: usize, scene: Scene| {
        let mut n = 0;
        for seed in 0..600 {
            let mut heed = Heed::new(seed);
            for i in 0..stops {
                let then = at(21, 0) - Duration::days(1 + i as i64);
                for react in [React::Groove, React::Faint] {
                    let id = heed.lessons.add(then, (What::Music, react, Why::Liked), Scene::Alone, Tone::Calm, Some(0.3));
                    heed.lessons.stopped(id);
                }
            }
            n += usize::from(heed.choose(&music, &Place { learn: true, feeling: LIVELY, scene, ..place() }).react.rides());
        }
        n as f64 / 600.0
    };
    let (alone, alone_after) = (rides(0, Scene::Alone), rides(3, Scene::Alone));
    let (beside, beside_after) = (rides(0, Scene::Beside), rides(3, Scene::Beside));
    println!("曲に乗る：止められた場面 {alone:.2} → {alone_after:.2}・ほかの場面 {beside:.2} → {beside_after:.2}");
    assert!(alone_after < alone * 0.6, "{alone:.2} → {alone_after:.2}");
    assert!(beside_after / beside > alone_after / alone + 0.1, "{beside:.2} → {beside_after:.2}");
}

#[test]
fn being_stopped_is_not_being_unhappy_and_petting_adds_at_most_half() {
    let mut l = Lessons::default();
    let now = at(21, 0);
    let add = |l: &mut Lessons, what, react, joy| l.add(now, (what, react, Why::Liked), Scene::Alone, Tone::Calm, joy);
    for _ in 0..20 {
        add(&mut l, What::Music, React::Groove, Some(0.4));
        add(&mut l, What::Window, React::Glance, Some(0.1));
    }
    let (music, window) = (l.pull(What::Music, Scene::Alone, now), l.pull(What::Window, Scene::Alone, now));
    assert!(music > 0.0 && window < 0.0 && music <= 0.1 && window >= -0.1, "{music} {window}");
    // 止められた・見せられなかった・流したことは、よくも悪くもしない
    let id = add(&mut l, What::Music, React::Groove, Some(-1.0));
    l.stopped(id);
    let id = add(&mut l, What::Music, React::Groove, Some(-1.0));
    l.missed(id);
    add(&mut l, What::Music, React::Ignore, None);
    assert_eq!(l.pull(What::Music, Scene::Alone, now), music);
    // 楽しくなかったことは、撫でられても楽しかったことにならない
    let unhappy = |pet: bool| {
        let mut l = l.clone();
        let id = add(&mut l, What::Other, React::Startle, Some(-0.25));
        if pet {
            l.petted(id);
        }
        l.pull(What::Other, Scene::Alone, now)
    };
    assert_eq!(unhappy(true), unhappy(false));
}

#[test]
fn lessons_can_be_forgotten_one_by_one_all_and_back_to_a_day() {
    let mut heed = Heed::new(3);
    grow(&mut heed, 5, [0.4; NEEDS], |_, _, _| {});
    let l = &mut heed.lessons;
    assert_eq!(l.days().len(), 5);
    let id = l.shown(1)[0].id;
    l.forget(id);
    assert!(l.shown(KEEP_LESSONS).iter().all(|s| s.id != id));
    let day = l.days()[2];
    l.back_to(day);
    assert_eq!((l.days().len(), l.days()[0]), (3, day));
    // 戻したあとは、その日までに覚えたのと同じ選び方
    let mut same = Heed::new(3);
    grow(&mut same, 3, [0.4; NEEDS], |_, _, _| {});
    for &what in What::ALL {
        assert_eq!(l.pull(what, Scene::Alone, at(23, 59)), same.lessons.pull(what, Scene::Alone, at(23, 59)));
    }
    // 読み直しても同じ。消したあとも、番号は使い回さない
    let read: Lessons = serde_json::from_str(&serde_json::to_string(&*l).unwrap()).unwrap();
    assert_eq!(serde_json::to_string(&read).unwrap(), serde_json::to_string(&*l).unwrap());
    let last = l.shown(1)[0].id;
    l.clear();
    assert!(l.shown(1).is_empty() && l.days().is_empty() && l.leaning(at(23, 0)).is_empty());
    assert!(l.add(at(23, 0), (What::Music, React::Groove, Why::Liked), Scene::Alone, Tone::Calm, None) > last);
}

#[test]
fn lessons_stay_small_and_hold_only_tags() {
    let mut l = Lessons::default();
    for i in 0..KEEP_LESSONS as i64 + 50 {
        let id = l.add(at(21, 0) + Duration::seconds(i), (What::Window, React::Startle, Why::Absorbed), Scene::Together, Tone::Calm, Some(-0.25));
        l.petted(id);
    }
    let text = serde_json::to_string(&l).unwrap();
    println!("覚えた結果 {} 件で {} バイト", KEEP_LESSONS, text.len());
    assert!(text.len() < 2_000_000 && l.shown(usize::MAX).len() == KEEP_LESSONS);
    // 札・時刻・数だけ。ことばや題名を入れる欄を足したら、ここで落ちる
    let one = &serde_json::from_str::<serde_json::Value>(&text).unwrap()["all"][0];
    let keys: Vec<&str> = one.as_object().unwrap().keys().map(String::as_str).collect();
    assert!(keys.iter().all(|k| ["id", "at", "what", "scene", "mood", "react", "why", "how", "petted", "joy"].contains(k)), "{keys:?}");
    // 読めないものが混ざっていても、読める分は使う
    let broken = text.replacen("\"window\"", "\"smell\"", 1);
    assert_eq!(serde_json::from_str::<Lessons>(&broken).unwrap().shown(usize::MAX).len(), KEEP_LESSONS - 1);
    // いっぱいまで覚えていても、選ぶのは遅くならない
    let mut heed = Heed::new(1).with(l);
    let start = std::time::Instant::now();
    for i in 0..100 {
        heed.choose(&seen(What::Window), &Place { now: at(23, 30) + Duration::minutes(i), learn: true, ..place() });
    }
    println!("いっぱいまで覚えて、1 回選ぶのに {:?}", start.elapsed() / 100);
}

#[test]
fn turned_off_she_neither_learns_nor_uses_it() {
    let mut taught = Heed::new(9);
    grow(&mut taught, 10, [0.6; NEEDS], |heed, a, _| heed.lessons.stopped(a.id.unwrap()));
    let (count, lessons) = (taught.lessons.shown(usize::MAX).len(), taught.lessons.clone());
    let (mut with, mut without) = (Heed::new(5).with(lessons), Heed::new(5));
    for i in 0..200 {
        let p = Place { now: at(21, 0) + Duration::days(11) + Duration::minutes(i * 7), learn: false, ..place() };
        let what = What::ALL[i as usize % What::ALL.len()];
        let answer = with.choose(&seen(what), &p);
        assert_eq!(answer, without.choose(&seen(what), &p));
        assert!(answer.id.is_none());
    }
    assert_eq!(with.lessons.shown(usize::MAX).len(), count);
}

#[test]
fn every_kind_is_listed() {
    // What を足すと、この match がコンパイルできなくなる。ALL にも足す
    for what in What::ALL {
        match what {
            What::Music | What::Talk | What::Other | What::Call | What::Pat | What::Click | What::Spin | What::Carry | What::Window | What::Task | What::Back | What::Typed | What::Hour | What::Voice | What::Routine => {}
        }
    }
    assert_eq!(What::ALL.iter().collect::<std::collections::BTreeSet<_>>().len(), 15);
}

/// 聞こえた声（決定 100）には、黙った反応だけ。つぶやくことばは付かない
#[test]
fn a_heard_voice_gets_only_quiet_reactions() {
    let answers = often(&seen(What::Voice), &place());
    assert!(answers.iter().all(|a| matches!(a.react, React::Ignore | React::Eyes | React::Listen | React::Nod) && a.words.is_none()));
    assert!(answers.iter().any(|a| a.react == React::Nod) && answers.iter().any(|a| a.react == React::Eyes));
    for quiet in [Place { typing: true, ..place() }, Place { call: true, ..place() }] {
        assert!(often(&seen(What::Voice), &quiet).iter().all(|a| a.react.passes()));
    }
}

/// 話しかける代わりの身ぶり（決定 101）は、声も吹き出しも出さない。外側の決まりはそのまま
#[test]
fn a_routine_gesture_is_silent() {
    let answers = often(&seen(What::Routine), &place());
    assert!(answers.iter().all(|a| a.words.is_none() && matches!(a.react, React::Ignore | React::Eyes | React::Glance | React::Smile | React::Tilt)));
    assert!(answers.iter().any(|a| a.react == React::Glance));
    assert!(often(&seen(What::Routine), &Place { typing: true, ..place() }).iter().all(|a| a.react.passes()));
    assert!(often(&seen(What::Routine), &Place { call: true, ..place() }).iter().all(|a| a.react != React::Tilt));
}

/// 聞こえた声を何百回流しても、記録は増えない
#[test]
fn passed_voices_are_not_kept() {
    let mut heed = Heed::new(7);
    for minute in 0..50 {
        for _ in 0..10 {
            heed.choose(&seen(What::Voice), &learning(minute));
        }
    }
    assert!(heed.recent().iter().all(|(_, _, did, _)| !["気にしなかった", "目だけ向けた"].contains(did)));
}

/// 新しい順の、どうなったか
fn afters(heed: &Heed) -> Vec<Option<String>> {
    heed.lessons.shown(usize::MAX).iter().map(|s| serde_json::to_value(s).unwrap()["after"].as_str().map(Into::into)).collect()
}

fn learning(minute: u32) -> Place {
    Place { now: at(21, minute), learn: true, ..place() }
}

/// `what` に気づいて、`good` な反応を選んだところ
fn chose(what: What, good: impl Fn(React) -> bool) -> (Heed, Answer) {
    (0..500)
        .map(|seed| {
            let mut heed = Heed::new(seed);
            let answer = heed.choose(&seen(what), &learning(0));
            (heed, answer)
        })
        .find(|(_, a)| good(a.react))
        .expect("試す組が見つからない")
}

#[test]
fn stop_and_petting_go_to_what_was_really_shown() {
    let stopped = [Some("止められた".to_string())];
    // 笑ったのは、だいぶ前。会話で決めた踊りや鼻歌を止められても、関係ない
    let (mut heed, _) = chose(What::Back, |r| r == React::Smile);
    heed.stopped(false, true, at(22, 0));
    assert_eq!(afters(&heed), [None]);
    // 前の曲に乗ったのも同じ。いまも乗っているときだけ
    let (heed, ride) = chose(What::Music, |r| r == React::Groove);
    let mut old = Heed { did: heed.did.clone(), ..Heed::new(1).with(heed.lessons.clone()) };
    old.stopped(false, true, at(21, 30));
    assert_eq!(afters(&old), [None]);
    let mut riding = heed;
    riding.did.back_mut().unwrap().until = at(21, 29);
    riding.stopped(false, true, at(21, 30));
    assert_eq!(afters(&riding), stopped);
    // 選んでいる途中で止められた・先に見せられなかった：どちらの順でも「見せられなかった」
    let id = ride.id.unwrap();
    for stop_first in [true, false] {
        let (mut heed, answer) = chose(What::Music, |r| r == React::Groove);
        assert_eq!(answer.id, Some(id));
        if stop_first {
            heed.stopped(false, true, at(21, 1));
        }
        heed.missed(id);
        heed.stopped(false, true, at(21, 1));
        assert_eq!(afters(&heed), [Some("見せられなかった".to_string())]);
        heed.petted(at(21, 1));
        assert_eq!(afters(&heed), [Some("見せられなかった".to_string())]);
    }
    // 消したあとは、もっと古いものに付けない
    let (mut heed, answer) = chose(What::Back, |r| r == React::Smile);
    let id = heed.lessons.add(at(21, 0), (What::Back, React::Smile, Why::Liked), Scene::Alone, Tone::Calm, None);
    heed.lessons.forget(answer.id.unwrap());
    heed.stopped(false, false, at(21, 1));
    assert!(heed.lessons.shown(1)[0].id == id && afters(&heed) == [None]);
    // 撫でられたのは、すぐ前に見せたことだけ。触られたことへの返しには付けない
    let (mut heed, _) = chose(What::Back, |r| r == React::Smile);
    heed.petted(at(21, 9));
    assert_eq!(afters(&heed), [None]);
    heed.petted(at(21, 2));
    assert_eq!(afters(&heed), [Some("かまってもらった".to_string())]);
    let (mut heed, _) = chose(What::Pat, |r| r == React::Usual);
    heed.petted(at(21, 1));
    assert_eq!(afters(&heed), [None]);
}

#[test]
fn a_clock_set_back_and_right_again_loses_nothing() {
    let mut heed = Heed::new(2);
    grow(&mut heed, 5, [0.4; NEEDS], |_, _, _| {});
    let (days, pull) = (heed.lessons.days(), heed.lessons.pull(What::Music, Scene::Alone, at(12, 0) + Duration::days(5)));
    // 起動してすぐ、時計が何年も前になっている
    let wrong = Place { now: at(12, 0) - Duration::days(3000), learn: true, ..place() };
    let id = heed.choose(&seen(What::Window), &wrong).id.unwrap();
    heed.stopped(false, false, wrong.now);
    heed.lessons.forget(id);
    assert_eq!(heed.lessons.days(), days);
    assert_eq!(heed.lessons.pull(What::Music, Scene::Alone, at(12, 0) + Duration::days(5)), pull);
}

#[test]
fn forgotten_lessons_stay_forgotten_and_a_failed_save_is_tried_again() {
    let dir = std::env::temp_dir().join(format!("nemu-heed-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("heed.json");
    let read = || crate::improvements::read_json::<Lessons>(&path).unwrap_or_default().shown(usize::MAX).len();
    let mut l = Lessons::default();
    for i in 0..3 {
        l.add(at(21, i), (What::Music, React::Groove, Why::Liked), Scene::Alone, Tone::Calm, None);
    }
    l.save(&path).unwrap();
    assert_eq!(read(), 3);
    // 書けない場所（ファイルの下）では失敗し、次に書ける
    l.clear();
    assert!(l.save(&path.join("no").join("heed.json")).is_err());
    assert_eq!(read(), 3);
    l.save(&path).unwrap();
    assert_eq!(read(), 0);
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn what_she_learned_never_loosens_the_rules() {
    // 目立つ反応ばかりが、ずっと楽しかった
    let mut lessons = Lessons::default();
    for i in 0..400 {
        for &what in What::ALL {
            for react in [React::Groove, React::Say, React::Smile, React::Startle, React::Away, React::Usual] {
                let id = lessons.add(at(20, 0) + Duration::seconds(i), (what, react, Why::Liked), Scene::Alone, Tone::Calm, Some(if what == What::Hour { -1.0 } else { 1.0 }));
                lessons.petted(id);
            }
        }
    }
    let learned = Place { learn: true, feeling: LIVELY, ..place() };
    for place in [
        Place { typing: true, ..learned.clone() },
        Place { call: true, ..learned.clone() },
        Place { heavy: true, ..learned.clone() },
        Place { scene: Scene::Beside, ..learned.clone() },
        Place { free: false, ..learned.clone() },
        Place { may_say: false, ..learned },
    ] {
        for &what in What::ALL {
            for seed in 0..40 {
                let mut heed = Heed::new(seed).with(lessons.clone());
                let react = heed.choose(&seen(what), &place).react;
                assert!(heed.allowed(what, react, &place), "{what:?} {react:?} {place:?}");
                assert!(what == What::Music || !matches!(react, React::Groove | React::Faint));
                // `allowed` そのものがゆるんでも、ここで落ちる
                assert!(!place.call || react != React::Say);
                assert!(!place.typing || react.passes() || what.touch() || what.calls() || react == React::Usual, "{what:?} {react:?}");
            }
        }
    }
}
