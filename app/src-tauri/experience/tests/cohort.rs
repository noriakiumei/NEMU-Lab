//! 設計18.3・19.3。発言品質の主観評価とは独立した、推論なしの状態再生。
use nemu_experience::*;

fn send(db: &mut Store, text: &str) -> View {
    db.apply(&Command {
        request: new_id().unwrap(),
        room: Room::Nemu,
        epoch: db.epoch().unwrap(),
        action: "say".into(),
        target: String::new(),
        secret: false,
        text: text.into(),
    })
    .unwrap()
}

#[test]
fn individual_notes_survive_without_cross_profile_recall() {
    let mut own = 0;
    let mut foreign = 0;
    let root = std::env::temp_dir().join(format!("nemu-cohort-{}", new_id().unwrap()));
    let mut previous = None;
    for i in 0..100 {
        let path = root.join(format!("case-{i}"));
        let mut db = Store::open(&path).unwrap();
        db.tick(0, 0).unwrap();
        let topic = format!("水槽の目印{i:03}");
        let record = send(&mut db, &format!("覚えて：{topic}は青い花"));
        let id = record.history[0].id.clone();
        if let Some(s) = previous.as_ref() {
            assert!(db.conversation(s).is_err());
        }
        previous = Some(db.switch(Room::Nemu).unwrap());
        drop(db);
        for day in [180, 365] {
            let mut db = Store::open(&path).unwrap();
            db.tick(day * DAY, 0).unwrap();
            let hit = send(&mut db, &format!("{topic}覚えてる？"));
            assert_eq!(hit.act, Act::Recall);
            assert_eq!(hit.evidence, std::slice::from_ref(&id));
            own += 1;
            let miss = send(
                &mut db,
                &format!("水槽の目印{:03}覚えてる？", (i + 1) % 100),
            );
            if !miss.evidence.is_empty() || miss.act == Act::Recall {
                foreign += 1;
            }
            assert_eq!(miss.a, 0);
        }
    }
    println!("cohort: 100 profiles, 2 dates, own={own}/200 foreign={foreign}/200");
    assert_eq!((own, foreign), (200, 0));
}

#[derive(Debug, PartialEq)]
struct ResultSet {
    act: Act,
    habit: &'static str,
    mood: &'static str,
    can_initiate: bool,
    skill: u32,
    interest: u32,
}
fn simulate(history: usize, until: i64, level: usize) -> Vec<ResultSet> {
    let group = history / 20;
    let mut p = Personality::default();
    let mut rows = vec![];
    for day in 0..until {
        let at = day * DAY;
        let draw = (day as usize * 37 + (history % 20) * 7) % 100;
        let event = match group {
            0 if draw < 65 => Some("pair"),
            1 if draw < 45 => Some("against"),
            2 => Some("contest"),
            3 if draw < 30 => Some("pair"),
            3 if draw > 80 => Some("against"),
            4 if draw == 0 => Some("pair"),
            _ => None,
        };
        if let Some(kind) = event {
            if level >= 1 && matches!(kind, "pair" | "against") {
                rows.push(vec![day.to_string(), at.to_string(), kind.to_string()]);
            }
            if level >= 2 {
                p.event(kind, at);
            }
        }
        if level >= 2 {
            if event == Some("pair") && draw.is_multiple_of(2) {
                p.event("success", at);
            }
            if group != 4 || draw < 5 {
                p.event(
                    if draw < [76, 50, 11, 45, 5][group] {
                        "choose_dev"
                    } else {
                        "other"
                    },
                    at,
                );
            }
            if group <= 1 && day % 6 == 0 {
                p.event(if group == 0 { "repro_ok" } else { "repro_fail" }, at);
            }
            if group <= 1 && day % 6 == 3 {
                p.event(if group == 0 { "log_fail" } else { "log_ok" }, at);
            }
        }
    }
    let at = until * DAY;
    let b = Belief::from_evidence(rows).unwrap();
    let events = [
        "case",
        "praise",
        "success",
        "failure",
        "upset",
        "surprise",
        "violation",
        "bored",
        "woke",
        "promise",
        "reason",
        "respect",
        "boundary",
        "contest",
        "humor",
        "dev_pause",
        "other",
        "no_humor",
        "repair",
        "distance",
    ];
    events
        .iter()
        .enumerate()
        .map(|(i, kind)| {
            let mut now = p.clone();
            if level >= 2 {
                now.event(kind, at);
            }
            if level < 3 {
                now.mood = Mood::default();
            }
            now.mood.decay(at);
            let paused = matches!(i, 4 | 12 | 17 | 19);
            let act = b.decide(at, paused);
            if paused {
                assert_eq!(act, Act::Wait)
            }
            if group == 2 {
                assert_eq!(
                    now.skill(),
                    if *kind == "success" && level >= 2 {
                        0.6
                    } else if *kind == "failure" && level >= 2 {
                        0.4
                    } else {
                        0.5
                    }
                );
            }
            ResultSet {
                act,
                habit: now.habit(at),
                mood: now.mood.label(),
                can_initiate: now.safe_to_initiate(),
                skill: (1000. * now.skill()).round() as u32,
                interest: (1000. * now.interest(at)).round() as u32,
            }
        })
        .collect()
}
#[test]
fn five_groups_twenty_probes_and_swapped_histories() {
    let mut probes = 0;
    for until in [180, 365] {
        for level in 0..4 {
            let controls: Vec<_> = (0..100).map(|i| simulate(i, until, level)).collect();
            for i in 0..100 {
                let swapped = (i + 20) % 100;
                let result = simulate(swapped, until, level);
                assert_eq!(controls[swapped], result);
                assert_eq!(result.len(), 20);
                probes += 20;
                if level == 0 {
                    assert_eq!(controls[0], result);
                }
                if level >= 1 && i < 20 {
                    assert_eq!(controls[i][0].act, Act::OfferPair);
                    assert_eq!(result[0].act, Act::Wait);
                }
                if level >= 2 && i < 20 {
                    assert_eq!(controls[i][0].habit, "最小再現");
                    assert_eq!(result[0].habit, "ログ");
                }
            }
        }
    }
    assert_eq!(probes, 16_000);
    println!("cohort: {probes} synthetic state comparisons (not dialogue ratings)");
}
