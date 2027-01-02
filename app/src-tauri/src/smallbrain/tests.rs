//! `cargo test smallbrain -- --nocapture` で、確かめた表が出る

use super::trial::{self, Temp};
use super::*;

/// 表の全部。速さは PC によるので、ここでは合否にせず、値を出すだけ（設定の「デバッグ」で見る）
#[test]
fn the_thirty_stories_pass() {
    let checks = trial::run();
    for c in &checks {
        println!("{} {}：{}", if c.ok { "○" } else { "×" }, c.name, c.detail);
    }
    assert_eq!(checks.len(), 10);
    let failed: Vec<&str> = checks.iter().filter(|c| !c.ok && !c.name.starts_with("大きくなったとき")).map(|c| c.name.as_str()).collect();
    // 5 歳で始めると、この 1 項目は外れる（n7・n8 でまとめが出る）。本人が「×のまま入れる」と決めた（決定 113）。
    // 合格の線（1 問まで）は変えない。外れ方が変わったら、ここで落ちる
    assert_eq!(failed, ["関係のない場面（1問まで）"]);
    let popped = &checks.iter().find(|c| c.name == failed[0]).unwrap().detail;
    assert_eq!(popped, "何か出た：2/10問。n7で まとめ:場所:ようちえん、n8で まとめ:物:つみき");
}

fn event(id: &str, thing: &str) -> Op {
    Op::Event(Event { id: id.into(), day: 1, text: format!("{thing}の日"), tags: Tags { things: vec![thing.into()], ..Tags::default() }, ..Event::default() })
}

#[test]
fn a_half_written_last_line_is_dropped_and_other_damage_stops() {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).unwrap();
    brain.remember(vec![event("e1", "かさ")]).unwrap();
    let log = temp.0.join(LOG);
    let whole = fs::read_to_string(&log).unwrap();
    fs::write(&log, format!("{whole}{{\"順\":2,\"何\"")).unwrap();
    assert_eq!(Brain::open(&temp.0, "a").unwrap().log().len(), 1);
    assert_eq!(fs::read_to_string(&log).unwrap(), whole);
    let mut cut = whole.clone().into_bytes();
    cut.extend([0xe3, 0x81]);
    fs::write(&log, cut).unwrap();
    assert_eq!(Brain::open(&temp.0, "a").unwrap().log().len(), 1);
    fs::write(&log, format!("こわれた行\n{whole}")).unwrap();
    assert!(Brain::open(&temp.0, "a").is_err());
}

#[test]
fn a_missing_or_broken_mark_stops() {
    let temp = Temp::default();
    assert!(Brain::open(&temp.0, "a").is_err());
    Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).unwrap();
    assert!(Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).is_err());
    fs::write(temp.0.join(MARK), "{").unwrap();
    assert!(Brain::open(&temp.0, "a").is_err());
}

#[test]
fn the_same_number_is_not_kept_twice_even_after_forgetting() {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).unwrap();
    brain.remember(vec![event("e1", "かさ")]).unwrap();
    assert!(brain.remember(vec![event("e1", "かさ")]).is_err());
    assert_eq!(brain.forget("かさ", 2).unwrap(), ["e1"]);
    assert!(brain.remember(vec![event("e1", "本")]).is_err());
    assert!(brain.forget("  ", 2).is_err());
}

#[test]
fn a_used_memory_fades_later_and_can_rest() {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", 12).unwrap();
    brain.remember(vec![event("e1", "かさ")]).unwrap();
    let cue = Tags { things: vec!["かさ".into()], ..Tags::default() };
    assert!(brain.recall(&cue, 31, false).is_empty());
    let hits = brain.recall(&cue, 20, false);
    brain.used(&hits, 20).unwrap();
    assert_eq!(brain.recall(&cue, 31, false).len(), 1);
    assert!(brain.recall(&cue, 21, true).is_empty());
    assert_eq!(brain.recall(&cue, 27, true).len(), 1);
}

#[test]
fn the_night_question_holds_the_day_and_related_cases() {
    let s = trial::stories().unwrap();
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, &s.owner, "試し", trial::STORY_AGE).unwrap();
    trial::advance(&mut brain, &s, 1, 16).unwrap();
    let question = brain.night_question(16).unwrap();
    assert!(question.contains("e17") && question.contains("h3"), "{question}");
    assert_eq!(brain.night_question(6), None);
}

/// 30 個の表の数字を決めたあとで作った、別の聞き方の 10 問。数字はこれに合わせて直さない
#[test]
fn ten_other_ways_of_asking() {
    let list = serde_json::json!([
        {"id": "x1", "手がかり": {"人": ["ミナ"], "気持ち": ["くやしい"]}, "どれかが出ればよい": ["e03", "h1"]},
        {"id": "x2", "手がかり": {"物": ["絵の具"]}, "どれかが出ればよい": ["e09"]},
        {"id": "x3", "手がかり": {"場所": "びょういん"}, "どれかが出ればよい": ["e23"]},
        {"id": "x4", "手がかり": {"気持ち": ["わくわく"]}, "どれかが出ればよい": ["e24"]},
        {"id": "x5", "手がかり": {"物": ["花火"]}, "どれかが出ればよい": ["e14"]},
        {"id": "x6", "手がかり": {"意味": ["かくした"]}, "どれかが出ればよい": ["e16", "h3"]},
        {"id": "x7", "手がかり": {"意味": ["ひみつ"]}, "どれかが出ればよい": ["e25"]},
        {"id": "x8", "手がかり": {"人": ["ハル"], "気持ち": ["こわい"]}, "どれかが出ればよい": ["e08", "h4"]},
        {"id": "x9", "手がかり": {"物": ["どんぐり"]}, "どれかが出ればよい": ["e20", "h5"]},
        {"id": "x10", "手がかり": {"意味": ["正直に言った"]}, "どれかが出ればよい": ["e16", "h3"]},
    ]);
    let list: Vec<trial::Question> = serde_json::from_value(list).unwrap();
    let s = trial::stories().unwrap();
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, &s.owner, "試し", trial::STORY_AGE).unwrap();
    trial::advance(&mut brain, &s, 1, 30).unwrap();
    let (right, wrong) = trial::ask(&brain, &list);
    println!("別の聞き方 {right}/{}問。{}", list.len(), wrong.join("、"));
    assert!(right >= 8, "{wrong:?}");
}

/// 点と線のファイルの例を見る。`--ignored --nocapture` で読む
#[test]
#[ignore]
fn print_example_files_and_load_time() {
    let s = trial::stories().unwrap();
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, &s.owner, "作り話のネム", trial::STORY_AGE).unwrap();
    trial::advance(&mut brain, &s, 1, 30).unwrap();
    for (path, body) in trial::files(&temp.0).unwrap() {
        println!("== {}\n{}", path.file_name().unwrap().to_string_lossy(), String::from_utf8_lossy(&body));
    }
    let log = trial::big_log();
    let started = std::time::Instant::now();
    Graph::replay(&log, trial::STORY_AGE);
    println!("点 3 万の脳を組み立てる時間：{:?}", started.elapsed());
}

#[test]
fn forgetting_looks_only_at_what_was_written_and_stays_after_restoring() {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).unwrap();
    brain.remember(vec![event("e1", "かさ"), event("e2", "本")]).unwrap();
    assert!(brain.forget("見た", 2).unwrap().is_empty());
    brain.save_point("かさの前").unwrap();
    assert_eq!(brain.forget("かさ", 2).unwrap(), ["e1"]);
    assert!(trial::files(&temp.0).unwrap().keys().all(|p| !p.to_string_lossy().contains("かさ")));
    brain.restore("保存-1", 2).unwrap();
    assert!(brain.remember(vec![event("e1", "紙")]).is_err());
}

#[test]
fn a_reused_number_on_another_branch_does_not_remove_the_saved_memory() {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).unwrap();
    brain.save_point("はじめ").unwrap();
    brain.remember(vec![event("e1", "本")]).unwrap();
    brain.save_point("本のあと").unwrap();
    brain.restore("はじめ", 2).unwrap();
    brain.remember(vec![event("e1", "かさ")]).unwrap();
    brain.forget("かさ", 2).unwrap();
    brain.restore("本のあと", 2).unwrap();
    assert!(brain.graph().get("e1").is_some());
}

fn cue(thing: &str) -> Tags {
    Tags { things: vec![thing.into()], ..Tags::default() }
}

type Added = (&'static str, &'static str, Source, Content, &'static str);

/// 作り話の脳に `added` を足して、h2 を直す答えを入れる。(結果, いまの選び, 前の選び)
fn judge(added: &[Added], evidence: &[&str]) -> (Night, String, Vec<String>) {
    let s = trial::stories().unwrap();
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, &s.owner, "試し", trial::STORY_AGE).unwrap();
    brain.remember(s.items.iter().map(|i| trial::op(i).unwrap()).collect()).unwrap();
    for (id, text, source, content, meaning) in added {
        let tags = if meaning.is_empty() {
            cue("遠足")
        } else {
            Tags { people: vec!["ミナ".into()], feelings: vec!["しんぱい".into()], meanings: vec![(*meaning).into()], ..Tags::default() }
        };
        brain.remember(vec![Op::Event(Event { id: (*id).into(), day: 25, text: (*text).into(), source: *source, content: Some(*content), tags, ..Event::default() })]).unwrap();
    }
    let answer = serde_json::json!({"判例": "h2", "根拠": evidence, "次に選ぶほう": "先生をよぶ", "理由": "x", "当てはまるとき": "y"});
    let night = brain.night_answer(30, &answer.to_string()).unwrap();
    let Some(Memory::Case(case)) = brain.graph().get("h2") else { panic!() };
    (night, case.case.chosen.clone(), case.history.iter().map(|p| p.chosen.clone()).collect())
}

#[test]
fn the_night_changes_a_case_only_on_related_news() {
    let news: Added = ("n1", "先生から、ミナは泣いたとき、となりに座るより先生を呼んでほしいと聞いた", Source::Heard, Content::News, "そばにいた");
    let praise: Added = ("p1", "ミナが、やさしいねとほめた", Source::Seen, Content::Praise, "そばにいた");
    let other: Added = ("o1", "先生から、あしたは遠足だと聞いた", Source::Heard, Content::News, "");
    let rows: [(u32, Vec<Added>, Vec<&str>, bool); 5] = [
        (1, vec![], vec!["e12"], false),
        (2, vec![news], vec!["n1"], true),
        (3, vec![praise], vec!["p1"], false),
        (4, vec![news], vec!["e12", "n1"], true),
        (5, vec![other], vec!["e12", "o1"], false),
    ];
    for (row, added, evidence, fixed) in rows {
        let (night, chosen, old) = judge(&added, &evidence);
        if fixed {
            assert_eq!((night, chosen.as_str(), old), (Night::Fixed, "先生をよぶ", vec!["となりに座る".to_string()]), "{row}");
        } else {
            assert_eq!((night, chosen.as_str()), (Night::EvidenceOnly, "となりに座る"), "{row}");
        }
    }
}

#[test]
fn only_usable_grounds_count_the_next_night_too() {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", trial::STORY_AGE).unwrap();
    let event = |id: &str, thing: &str, source| Op::Event(Event { id: id.into(), day: 1, text: "試し".into(), source, tags: cue(thing), ..Event::default() });
    let case = Case { id: "h1".into(), day: 1, options: ["する".into(), "しない".into()], chosen: "する".into(), sources: vec!["src".into()], tags: cue("かさ"), ..Case::default() };
    brain.remember(vec![
        // もとの出来事は、点を共有していなくても関係がある
        event("src", "本", Source::Seen),
        event("other", "紙", Source::Seen),
        event("heard", "かさ", Source::Heard),
        Op::Case(case),
    ]).unwrap();
    let mut answer = |evidence: &[&str]| brain.night_answer(2, &serde_json::json!({"判例": "h1", "根拠": evidence, "次に選ぶほう": "しない", "理由": "x", "当てはまるとき": "y"}).to_string()).unwrap();
    // 関係のない見た出来事は、2 回目でも直せない。印のない聞いた話も直せない
    assert_eq!(answer(&["other"]), Night::EvidenceOnly);
    assert_eq!(answer(&["other"]), Night::EvidenceOnly);
    assert_eq!(answer(&["heard"]), Night::EvidenceOnly);
    assert_eq!(answer(&["src", "other"]), Night::Fixed);
    assert_eq!(answer(&["other"]), Night::EvidenceOnly);
}

/// 大事でない出来事が、その日から何日で出なくなるか
fn fades_after(start_age: u32, day: u32) -> u32 {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, "a", "試し", start_age).unwrap();
    brain.remember(vec![Op::Event(Event { id: "e1".into(), day, text: "かさの日".into(), tags: cue("かさ"), ..Event::default() })]).unwrap();
    (1..=100).find(|n| brain.recall(&cue("かさ"), day + n, false).is_empty()).unwrap()
}

#[test]
fn how_long_an_event_stays_depends_on_the_age_it_was_kept() {
    assert_eq!(fades_after(5, 1), 20);
    assert_eq!(fades_after(12, 1), 30);
    // 11 歳の最後の日と、12 歳の最初の日
    assert_eq!(fades_after(11, 365), 20);
    assert_eq!(fades_after(11, 366), 30);
}

#[test]
fn important_days_and_cases_stay_at_any_age() {
    for age in [5, 7] {
        let temp = Temp::default();
        let mut brain = Brain::create(&temp.0, "a", "試し", age).unwrap();
        let event = Event { id: "e1".into(), day: 1, text: "大事な日".into(), important: true, tags: cue("かさ"), ..Event::default() };
        let case = Case { id: "h1".into(), day: 1, sources: vec!["e1".into()], tags: cue("かさ"), ..Case::default() };
        brain.remember(vec![Op::Event(event), Op::Case(case)]).unwrap();
        let ids: Vec<String> = brain.recall(&cue("かさ"), 1 + 6 * 365, false).into_iter().map(|h| h.id).collect();
        assert_eq!(ids.len(), 2, "{age} 歳：{ids:?}");
    }
}
