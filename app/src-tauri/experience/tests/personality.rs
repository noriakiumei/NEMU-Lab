use nemu_experience::*;
#[test]
fn continuous_feelings_and_body() {
    let mut m = Mood::default();
    m.update(0, [1., 0., 0., 0., 0., 0., 0., 1., 0.], 1., true);
    assert_eq!(m.emotions[0], 0.65);
    assert_eq!(m.emotions[6], 0.8);
    assert!((m.pleasure - 0.213).abs() < 1e-8);
    m.decay(HOUR / 2);
    assert!((m.emotions[0] - 0.325).abs() < 1e-8);
    m.decay(0);
    assert!((m.emotions[0] - 0.325).abs() < 1e-8);
    assert!(m.current(100., 90., 0.).0 < m.pleasure);
    m.decay(8 * DAY);
    assert_eq!(m.emotions, [0.; 8]);
    assert_eq!(m.pleasure, 0.);
    let mut p = Personality::default();
    p.event("failure", 0);
    assert_eq!(p.skill(), 0.4);
    assert_eq!(p.mood.emotions[2], 0.55);
    assert_eq!(p.mood.emotions[3], 0.53);
    assert!(importance(5, 0, None, 0.8, 0.7, 1., false) > 0.62);
    assert!(importance(1, 1, Some(0), 0.8, 0.7, 1., false) < 0.62);
}
fn replay(id: i64) -> Personality {
    let mut person = Personality::default();
    for day in 0..365 {
        let t = day * DAY;
        let tag = (day * 37 + id * 7) % 100;
        if tag < id {
            person.event("pair", t);
            person.event("success", t);
            person.event("choose_dev", t);
        } else {
            person.event("other", t);
            if day % 10 == 0 {
                person.event("failure", t);
            }
        }
        if day % 3 == 0 {
            person.event(if id > 50 { "repro_ok" } else { "repro_fail" }, t)
        }
        if day % 3 == 1 {
            person.event(if id > 50 { "log_fail" } else { "log_ok" }, t)
        }
        if day == 179 {
            assert_eq!(person.habit(t), if id > 50 { "最小再現" } else { "ログ" })
        }
    }
    person
}
#[test]
fn one_hundred_lifetimes() {
    let people = (0..100).map(replay).collect::<Vec<_>>();
    for (i, p) in people.iter().enumerate() {
        let control = replay(i as i64);
        assert_eq!(p.relationship, control.relationship);
        assert!((0.45..=0.75).contains(&p.value));
        assert!(p.relationship.iter().all(|n| (0.0..=1.0).contains(n)));
    }
    assert!(people[99].interest(364 * DAY) > 0.9);
    assert!(people[0].interest(364 * DAY) < 0.1);
    assert!(people[99].skill() > people[0].skill());
    assert!(people[99].value > people[0].value);
    assert_ne!(people[99].self_image(), people[0].self_image());
}
#[test]
fn emotion_latency() {
    let mut mood = Mood::default();
    let mut times = vec![];
    for i in 0..20000 {
        let t = std::time::Instant::now();
        mood.update(i * 1000, [0.6; 9], 1., false);
        std::hint::black_box(&mood);
        times.push(t.elapsed().as_nanos());
    }
    times.sort();
    println!(
        "affect ns p95={} p99={} max={}",
        times[18999],
        times[19799],
        times.last().unwrap()
    );
    assert!(times[18999] < 1_000_000);
}
