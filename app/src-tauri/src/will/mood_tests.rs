use super::*;
use chrono::Duration;

fn at(hour: u32) -> NaiveDateTime {
    chrono::NaiveDate::from_ymd_opt(2026, 12, 26).unwrap().and_hms_opt(hour, 0, 0).unwrap()
}

fn event(id: &str, good: f64, now: NaiveDateTime) -> Happening<'_> {
    Happening { id, good, stir: 0.2, why: format!("{id}から"), dated: false, at: now }
}

const NO_TALK: Feeling = Feeling { good: 0.0, stir: 0.0, moved: 0.0 };

#[test]
fn a_good_thing_lifts_her_and_she_comes_back_to_herself() {
    let mut mood = Mood::default();
    mood.feel(event("ガチャ", 0.35, at(20)), at(20));
    let feeling = |mood: &Mood, now| mood.now(now, 0.2, 0.2, NO_TALK);
    assert_eq!(feeling(&mood, at(20)).tone(), Tone::Happy);
    assert_eq!(mood.why(Tone::Happy, at(20)), Some("ガチャから".into()));
    assert_eq!(mood.why(Tone::Low, at(20)), None);
    mood.pass(24.0 * 60.0);
    let next = at(20) + Duration::days(1);
    assert_eq!(feeling(&mood, next).tone(), Tone::Usual);
    assert!(mood.good.abs() < 0.01 && mood.why(Tone::Happy, next).is_none());
}

#[test]
fn she_gets_used_to_it_and_it_becomes_new_again() {
    let lift = |mood: &mut Mood, now| {
        let mut calm = Mood { expects: mood.expects.clone(), ..Mood::default() };
        calm.feel(event("かまわれた", 0.3, now), now);
        mood.feel(event("かまわれた", 0.3, now), now);
        calm.good
    };
    let mut mood = Mood::default();
    let first = lift(&mut mood, at(10));
    for _ in 0..30 {
        lift(&mut mood, at(10));
    }
    let used = lift(&mut mood, at(10));
    assert!(used < first * 0.35 && used > 0.0, "{first} {used}");
    mood.pass(14.0 * 1440.0);
    assert!(lift(&mut mood, at(10)) > first * 0.9);
}

#[test]
fn nothing_can_push_her_past_the_edge() {
    let mut mood = Mood::default();
    for i in 0..500 {
        let good = if i % 7 == 0 { 0.4 } else { -0.4 };
        mood.feel(event(&format!("{i}"), good, at(12)), at(12));
        let now = mood.now(at(12), 1.0, 1.0, from_talk("悲しみ"));
        assert!(now.good.abs() <= 1.0 && now.stir.abs() <= 1.0);
    }
    assert!(mood.felt.len() <= KEEP);
}

#[test]
fn old_news_moves_her_less() {
    let mut mood = Mood::default();
    let old = Happening { at: at(2), ..event("レスバ", -0.35, at(2)) };
    mood.feel(old, at(20));
    assert!(mood.good.abs() < 0.01 && mood.felt.is_empty());
}

#[test]
fn mornings_are_dull_and_nights_are_not() {
    let mood = Mood::default();
    assert_eq!(mood.now(at(8), 0.7, 0.3, NO_TALK).tone(), Tone::Dull);
    assert_eq!(mood.now(at(23), 0.3, 0.3, NO_TALK).tone(), Tone::Usual);
    assert_eq!(mood.now(at(23), 0.3, 0.3, from_talk("喜び")).tone(), Tone::Happy);
    assert_eq!(mood.now(at(23), 0.3, 0.3, from_talk("悲しみ")).tone(), Tone::Low);
    assert_eq!(from_talk("平常"), NO_TALK);
}

#[test]
fn the_reason_is_told_with_the_day_seen_from_now() {
    let mut mood = Mood::default();
    mood.feel(Happening { dated: true, ..event("ガチャが", -0.4, at(23)) }, at(23));
    assert_eq!(mood.why(Tone::Low, at(23)), Some("今日のガチャがから".into()));
    assert_eq!(mood.why(Tone::Low, at(23) + Duration::hours(2)), Some("昨日のガチャがから".into()));
}
