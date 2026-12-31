use super::super::{defaults, Routine, State, When};
use super::*;
use crate::hear::entry::{judge_time, Due, Moment};

fn state(tick: Instant, routines: Vec<Routine>) -> State {
    State { last_talk: tick, ..State::new(routines, None, None) }
}

fn at(hour: u32, minute: u32) -> NaiveDateTime {
    chrono::NaiveDate::from_ymd_opt(2026, 12, 10).unwrap().and_hms_opt(hour, minute, 0).unwrap()
}

fn routine(id: &str, when: When, ask: &str) -> Routine {
    Routine { id: id.into(), on: true, when, ask: ask.into() }
}

fn daily(id: &str, time: &str, ask: &str) -> Routine {
    routine(id, When::Daily { time: time.into() }, ask)
}

/// 様子 `moment` で決めて、AI を呼ぶことにしたものは届いたことにする
fn step(state: &mut State, local: NaiveDateTime, tick: Instant, moment: Moment) -> Option<(String, Timed)> {
    state.arrive(local, tick);
    let (r, timed) = state.next_due(local, tick, |r| r.judge(&moment))?;
    if timed.answer == Answer::Talk {
        state.delivered(&r.id);
    }
    Some((r.id, timed))
}

fn talks(got: Option<(String, Timed)>) -> Option<String> {
    got.filter(|(_, t)| t.answer == Answer::Talk).map(|(id, _)| id)
}

const FREE: Moment = Moment { night: false, away: false, call: false, typing: false, talking: false, heavy: false, sleepy: 0.0, moody: false, full: false };

#[test]
fn daily_respects_time_window_retry_delay_and_fired_date() {
    let tick = Instant::now();
    let mut state = state(tick, vec![defaults().remove(0)]);
    assert!(step(&mut state, at(8, 59), tick, FREE).is_none());
    assert!(step(&mut state, at(9, 30), tick, FREE).is_none());
    assert!(talks(step(&mut state, at(9, 0), tick, FREE)).is_some());
    assert!(step(&mut state, at(9, 1), tick, FREE).is_none());

    state.retry_daily("morning", tick);
    assert!(step(&mut state, at(9, 1), tick + Duration::from_secs(119), FREE).is_none());
    assert!(talks(step(&mut state, at(9, 2), tick + Duration::from_secs(120), FREE)).is_some());
}

#[test]
fn first_due_wins_and_intervals_have_a_one_minute_minimum() {
    let tick = Instant::now();
    let local = at(12, 0);
    let mut state = state(tick, vec![routine("quiet", When::Quiet { minutes: 0 }, "話す"), routine("every", When::Every { minutes: 0 }, "話す")]);
    let next = |state: &mut State, tick| step(state, local, tick, FREE).map(|x| x.0);
    assert_eq!(next(&mut state, tick).as_deref(), Some("every"));
    assert!(next(&mut state, tick + Duration::from_secs(59)).is_none());
    let later = tick + Duration::from_secs(60);
    assert_eq!(next(&mut state, later).as_deref(), Some("quiet"));
    assert_eq!(next(&mut state, later).as_deref(), Some("every"));
    assert!(next(&mut state, later).is_none());
}

#[test]
fn waiting_routines_are_not_used_up() {
    let tick = Instant::now();
    let mut state = state(tick, defaults());
    // 通話中は、出したことにしない。終われば出る
    let call = Moment { call: true, ..FREE };
    assert!(step(&mut state, at(9, 0), tick, call).is_none());
    assert_eq!(talks(step(&mut state, at(9, 5), tick, FREE)).as_deref(), Some("morning"));
}

/// 本人が時刻を決めたものは、時刻から 30 分を過ぎても、次の日になっても、起動し直しても残る
#[test]
fn promised_routines_survive_every_kind_of_waiting() {
    let file = std::env::temp_dir().join(format!("nemu-routines-waiting-{}.json", std::process::id()));
    let routines = vec![daily("mine", "21:00", "好きな曲の話をする"), daily("errand", "01:00", "薬を飲んだか聞く")];
    for (moment, hour) in [(Moment { night: true, away: true, ..FREE }, 1), (Moment { away: true, ..FREE }, 21), (Moment { call: true, ..FREE }, 21), (Moment { typing: true, ..FREE }, 21), (Moment { full: true, ..FREE }, 21)] {
        let _ = std::fs::remove_file(&file);
        let tick = Instant::now();
        let mut before = State { waiting_file: Some(file.clone()), ..state(tick, routines.clone()) };
        assert!(talks(step(&mut before, at(hour, 0), tick, moment)).is_none(), "{moment:?}");
        // 起動し直して、次の日の昼に空いた
        let mut after = State::new(routines.clone(), None, Some(file.clone()));
        let next_day = at(12, 0) + chrono::Duration::days(1);
        assert!(talks(step(&mut after, next_day, tick, FREE)).is_some(), "{moment:?}");
        assert!(step(&mut after, next_day, tick, FREE).is_none(), "1 回だけ届ける");
        assert!(State::new(routines.clone(), None, Some(file.clone())).waiting.is_empty());
    }
    let _ = std::fs::remove_file(file);
}

#[test]
fn on_time_reminders_show_the_mark_without_the_ai() {
    let tick = Instant::now();
    let mut state = state(tick, vec![daily("leave", "15:00", "15時に出かけると知らせる")]);
    let call = Moment { call: true, ..FREE };
    let (_, timed) = step(&mut state, at(15, 0), tick, call).unwrap();
    assert!(timed.mark && timed.answer != Answer::Talk);
    assert!(step(&mut state, at(15, 1), tick, call).is_none());
    assert!(step(&mut state, at(16, 0), tick, FREE).is_none(), "同じ日に、もう一度は出さない");
}

/// 見回りは変えない：通話中・打っている・離席中でも見る。手がふさがっていれば待つ
#[test]
fn watching_routines_are_as_before() {
    let tick = Instant::now();
    let every = routine("every", When::Every { minutes: 10 }, "カレンダーを見て知らせる");
    for moment in [Moment { call: true, ..FREE }, Moment { typing: true, ..FREE }, Moment { away: true, night: true, ..FREE }] {
        assert_eq!(talks(step(&mut state(tick, vec![every.clone()]), at(3, 0), tick, moment)).as_deref(), Some("every"));
    }
    assert!(step(&mut state(tick, vec![every]), at(3, 0), tick, Moment { full: true, ..FREE }).is_none());
}

/// 頭脳に作らせているあいだは、打ち始めても「！」を足さない
#[test]
fn nothing_is_added_while_the_line_is_being_made() {
    let tick = Instant::now();
    let mut state = state(tick, vec![daily("leave", "15:00", "15時に出かけると知らせる")]);
    state.arrive(at(15, 0), tick);
    assert!(state.next_due(at(15, 0), tick, |r| r.judge(&FREE)).is_some());
    state.making.insert("leave".into());
    let typing = Moment { typing: true, full: true, ..FREE };
    assert!(step(&mut state, at(15, 1), tick, typing).is_none());
    // うまくいかなければ、待たせたまま、少しあとでやり直す
    state.finished("leave");
    state.retry_daily("leave", tick);
    assert!(state.waiting.contains_key("leave") && state.failed["leave"] == 1);
    assert!(talks(step(&mut state, at(15, 40), tick + DAILY_RETRY, FREE)).is_some());
}

/// 調べてから言うものは、頼みの文の「！」で済ませず、手が空いてから AI に作らせる
#[test]
fn reminders_that_need_the_ai_wait_for_it() {
    let tick = Instant::now();
    let mut state = state(tick, vec![daily("weather", "07:00", "7時に天気を調べて教えて")]);
    assert!(step(&mut state, at(7, 0), tick, Moment { away: true, ..FREE }).is_none());
    assert_eq!(talks(step(&mut state, at(9, 0), tick, FREE)).as_deref(), Some("weather"));
}

#[test]
fn edited_or_removed_routines_stop_waiting() {
    let tick = Instant::now();
    let mine = daily("mine", "21:00", "好きな曲の話をする");
    for new in [vec![], vec![Routine { on: false, ..mine.clone() }], vec![daily("mine", "22:00", &mine.ask)]] {
        let mut state = state(tick, vec![mine.clone()]);
        state.arrive(at(21, 0), tick);
        state.replace(new);
        assert!(state.waiting.is_empty());
    }
    let mut state = state(tick, vec![mine.clone()]);
    state.arrive(at(21, 0), tick);
    state.replace(vec![mine]);
    assert_eq!(state.waiting.len(), 1);
}

#[test]
fn only_untouched_small_talk_may_be_skipped() {
    let [morning, quiet, ..] = <[Routine; 4]>::try_from(defaults()).unwrap();
    assert_eq!(morning.due_kind(), Due::Chat);
    assert_eq!(quiet.due_kind(), Due::Chat);
    assert_eq!(Routine { on: false, ..morning.clone() }.due_kind(), Due::Chat);
    assert_eq!(daily("morning", "08:00", &morning.ask).due_kind(), Due::Promised { on_time: false });
    assert_eq!(daily("x", "09:00", "おはようと言う").due_kind(), Due::Promised { on_time: false });
    assert_eq!(daily("x", "07:00", "起こして").due_kind(), Due::Promised { on_time: true });
    assert_eq!(routine("x", When::Quiet { minutes: 60 }, "水を飲むようにリマインドする").due_kind(), Due::Promised { on_time: false });
}

/// 作り物の 1 日を 15 秒ごとに流して、AI を呼ぶ回数を数える。本物の AI は呼ばない。
/// 「前」は、直す前の決まり（時間が来れば呼ぶ。返事のない雑談が 3 件たまった「話していない」だけ待つ）
#[test]
fn a_made_up_day_calls_the_ai_less() {
    let moment = |h: u32, m: u32| {
        let t = h * 60 + m;
        let within = |from: u32, to: u32| (from * 60..to * 60).contains(&t);
        Moment {
            night: h < 7,
            // 0〜7 時は寝ている。昼と夕方に席を外す
            away: h < 7 || within(12, 13) || within(18, 19) || within(23, 24),
            // 午前の会議と、夜の通話
            call: within(10, 11) || within(21, 22),
            // 午後の 30 分のうち、前半は打っている
            typing: within(14, 17) && m % 30 < 15,
            ..FREE
        }
    };
    let mut routines = defaults();
    routines.push(daily("leave", "10:00", "10時に出かけると知らせる"));
    routines.push(daily("medicine", "12:30", "薬を飲んだか聞く"));
    routines.push(daily("song", "21:30", "好きな曲の話をする"));
    // 使う人がネムと話す時刻
    let chats = [(8, 30), (13, 10), (19, 30)];
    let day = |brain: bool| {
        let start = Instant::now();
        let mut state = state(start, routines.clone());
        let (mut calls, mut unanswered, mut got) = (Vec::new(), 0, Vec::new());
        for n in 0..24 * 60 * 4u64 {
            let tick = start + Duration::from_secs(n * 15);
            let local = at(0, 0) + chrono::Duration::seconds(n as i64 * 15);
            let (h, m) = ((n / 240) as u32, (n / 4 % 60) as u32);
            if n % 4 == 0 && chats.contains(&(h, m)) {
                (state.last_talk, unanswered) = (tick, 0);
            }
            let now = moment(h, m);
            state.arrive(local, tick);
            let next = state.next_due(local, tick, |r| {
                let talking = matches!(r.when, When::Quiet { .. }) && unanswered >= 3;
                if brain {
                    r.judge(&Moment { talking: talking && r.due_kind() == Due::Chat, ..now })
                } else if talking {
                    Timed { answer: Answer::Later, ..judge_time(Due::Chat, &FREE) }
                } else {
                    judge_time(Due::Chat, &FREE)
                }
            });
            let Some((r, timed)) = next else { continue };
            if timed.mark {
                got.push(r.id.clone());
            } else if timed.answer == Answer::Talk {
                state.delivered(&r.id);
                unanswered += u32::from(r.is_chatty());
                calls.push((r.id.clone(), now));
                got.push(r.id.clone());
            }
        }
        (calls, got)
    };
    let (before, _) = day(false);
    let (after, got) = day(true);
    assert!(after.iter().all(|(_, at)| !at.call && !at.typing && !at.away), "{after:?}");
    for id in ["morning", "leave", "medicine", "song"] {
        assert_eq!(got.iter().filter(|x| *x == id).count(), 1, "{id} {got:?}");
    }
    type Span = (&'static str, fn(&Moment) -> bool);
    let spans: [Span; 5] = [
        ("夜", |m| m.night),
        ("通話中", |m| !m.night && m.call),
        ("打っているあいだ", |m| !m.night && m.typing),
        ("離席中", |m| !m.night && m.away),
        ("手が空いている", |m| !m.night && !m.call && !m.typing && !m.away),
    ];
    for (name, span) in spans {
        let count = |calls: &[(String, Moment)]| calls.iter().filter(|(_, m)| span(m)).count();
        println!("{name}: {} -> {}", count(&before), count(&after));
    }
    println!("合計: {} -> {}", before.len(), after.len());
    assert!(after.len() < before.len());
}
