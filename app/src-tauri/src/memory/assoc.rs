//! 関係のある記憶がふっと浮かぶ（決定 105）。設定の「デバッグ」の改善でオンにしたときだけ。
//! 日記の行を、人・話題（漢字・カタカナ・英単語）と日付でつなぎ、使う人のことばから 1 つ先までたどる。
//! - 多くの行とつながるものほど弱くする（ACT-R の S − ln fan。`will/past.rs` のきっかけと同じ式）
//! - 浮かぶのは 1 回の会話で 1 つまで。同じ行は 7 日は浮かばない
//! - 今日と昨日の日記は、会話のはじめにもう渡っているので見ない
//! - AI のモデルは足さず、AI も呼ばない

use std::collections::{HashMap, HashSet};

use chrono::{Duration as Days, NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

use super::files::Store;
use super::{recall, search};

/// 浮かぶのに要る点数
const BAR: f64 = 0.7;
/// 1 つ先の行は、少し弱くする
const HOP: f64 = 0.8;
/// 同じ日というつながりは、話題のつながりの半分
const SAME_DAY: f64 = 0.5;
/// 同じ行が、また浮かぶまでの日数
const AGAIN_DAYS: i64 = 7;
const FILE: &str = "assoc.json";

/// どの話にも出るので、つながりにしないことば
const COMMON: &[&str] = &[
    "今日", "昨日", "明日", "今週", "来週", "先週", "今月", "来月", "先月", "今年", "去年", "来年", "最近", "毎日", "毎朝", "今朝", "今夜", "午前", "午後",
    "時間", "自分", "本人", "一緒", "会話", "日記", "予定", "感じ", "気分", "全部", "大変", "大丈夫", "相手", "ネム", "ネルカ", "nemu",
];

/// 浮かんだ行
#[derive(Debug, Clone, PartialEq)]
pub struct Recalled {
    pub day: NaiveDate,
    pub path: String,
    pub text: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct State {
    /// 浮かんだ行の印と、その日
    recent: Vec<(String, NaiveDate)>,
}

struct Node {
    day: NaiveDate,
    path: String,
    text: String,
    tags: HashSet<String>,
}

fn tags(text: &str) -> HashSet<String> {
    recall::concept_tags(text).into_iter().filter(|t| !COMMON.contains(&t.as_str())).collect()
}

/// つながりの強さ：多くの行にあるものほど弱い
fn weight(fan: usize) -> f64 {
    (2.0 - (fan.max(1) as f64).ln()).max(0.0)
}

fn nodes(store: &Store, before: NaiveDate) -> Vec<Node> {
    let mut all = Vec::new();
    for (day, path) in store.daily_files().into_iter().filter(|(d, _)| *d < before) {
        let Ok(body) = store.read_rel(&path) else { continue };
        for c in search::chunks(&path, &body) {
            if ["NEMU.: ", "ネルカ: ", "（箱庭）"].iter().any(|p| c.snippet.starts_with(p)) {
                continue;
            }
            let said = c.snippet.strip_prefix("使う人: ").unwrap_or(&c.snippet);
            all.push(Node { day, path: path.clone(), tags: tags(said), text: c.snippet });
        }
    }
    all
}

/// `message` から浮かぶ行を 1 つ選ぶ。なければ None。`skip` は、浮かんだばかりの行の印
fn pick(nodes: &[Node], message: &str, skip: &HashSet<String>) -> Option<usize> {
    let said = tags(message);
    if said.is_empty() {
        return None;
    }
    let mut fan: HashMap<&str, usize> = HashMap::new();
    let mut days: HashMap<NaiveDate, usize> = HashMap::new();
    for n in nodes {
        *days.entry(n.day).or_default() += 1;
        for t in &n.tags {
            *fan.entry(t.as_str()).or_default() += 1;
        }
    }
    let w = |t: &String| weight(fan.get(t.as_str()).copied().unwrap_or(1));
    let direct: Vec<f64> = nodes.iter().map(|n| n.tags.intersection(&said).map(w).sum()).collect();
    let seeds: Vec<usize> = (0..nodes.len()).filter(|&i| direct[i] > 0.0).collect();
    let linked = |i: usize| -> f64 {
        seeds
            .iter()
            .map(|&s| {
                let mut link: f64 = nodes[i].tags.intersection(&nodes[s].tags).filter(|t| !said.contains(*t)).map(w).sum();
                if nodes[i].day == nodes[s].day {
                    link += SAME_DAY * weight(days[&nodes[i].day]);
                }
                link.min(direct[s]) * HOP
            })
            .fold(0.0, f64::max)
    };
    let free = |i: &usize| !skip.contains(&recall::hash(&nodes[*i].text)) && recall::hash(&nodes[*i].text) != recall::hash(message);
    let best = |scores: Vec<(usize, f64)>| {
        scores.into_iter().filter(|(_, x)| *x >= BAR).max_by(|a, b| a.1.total_cmp(&b.1).then(nodes[b.0].day.cmp(&nodes[a.0].day))).map(|x| x.0)
    };
    // ことばで直接は出てこない行（1 つ先）を先に。なければ、直接の行
    best((0..nodes.len()).filter(|&i| direct[i] == 0.0).filter(free).map(|i| (i, linked(i))).collect())
        .or_else(|| best(seeds.iter().copied().filter(free).map(|i| (i, direct[i])).collect()))
}

/// 使う人のことば `message` から、浮かぶ行を 1 つ返す。返した行は、しばらく浮かばないように残す
pub fn recollect(store: &Store, message: &str, now: NaiveDateTime) -> Option<Recalled> {
    let today = now.date();
    let mut state: State = store.load_dream_state(FILE);
    state.recent.retain(|(_, day)| today - *day < Days::days(AGAIN_DAYS));
    let skip: HashSet<String> = state.recent.iter().map(|(h, _)| h.clone()).collect();
    let all = nodes(store, today - Days::days(1));
    let node = &all[pick(&all, message, &skip)?];
    state.recent.push((recall::hash(&node.text), today));
    if let Err(e) = store.save_dream_state(FILE, &state) {
        eprintln!("浮かんだ記憶を残せなかった: {e}");
    }
    Some(Recalled { day: node.day, path: node.path.clone(), text: node.text.clone() })
}

#[cfg(test)]
mod tests {
    use super::super::files;
    use super::*;

    fn at(day: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("{day} 12:00"), "%Y-%m-%d %H:%M").unwrap()
    }

    /// 作った例文の日記
    fn store(name: &str) -> Store {
        let store = files::temp_store(name);
        for (day, line) in [
            ("2026-11-02", "ゼミの発表があるので緊張している"),
            ("2026-11-03", "緊張してあまり眠れなかった"),
            ("2026-11-05", "カレーを作った"),
            ("2026-11-08", "図書館で本を借りた"),
            ("2026-11-10", "弟とサッカーを見た"),
            ("2026-11-12", "サッカーのあとラーメンを食べた"),
            ("2026-11-15", "洗濯機が壊れた"),
            ("2026-11-18", "NEMU.: 発表おつかれさま"),
            ("2026-11-20", "傘を電車に忘れた"),
            ("2026-11-22", "歯医者の予約をした"),
        ] {
            store.append_daily(at(day), line).unwrap();
        }
        store
    }

    #[test]
    fn a_topic_brings_back_the_linked_day() {
        let store = store("assoc");
        let found = recollect(&store, "来週また発表なんだ", at("2026-12-01")).unwrap();
        assert_eq!(found.text, "緊張してあまり眠れなかった");
        // 同じ行は 7 日は浮かばない。そのときは、直接の行
        assert_eq!(recollect(&store, "来週また発表なんだ", at("2026-12-02")).unwrap().text, "ゼミの発表があるので緊張している");
        assert_eq!(recollect(&store, "来週また発表なんだ", at("2026-12-02")), None);
        assert_eq!(recollect(&store, "来週また発表なんだ", at("2026-12-20")).unwrap().text, "緊張してあまり眠れなかった");
    }

    #[test]
    fn todays_and_yesterdays_lines_are_left_out() {
        let store = files::temp_store("assoc-new");
        store.append_daily(at("2026-11-30"), "ゼミの発表がある").unwrap();
        assert_eq!(recollect(&store, "発表どうしよう", at("2026-12-01")), None);
        assert!(recollect(&store, "発表どうしよう", at("2026-12-02")).is_some());
    }

    #[test]
    fn common_words_link_nothing() {
        let store = files::temp_store("assoc-common");
        for day in 1..=12 {
            store.append_daily(at(&format!("2026-11-{day:02}")), &format!("大学で課題{day}をした")).unwrap();
        }
        assert_eq!(recollect(&store, "今日も大学の課題だ", at("2026-12-01")), None);
    }

    /// 関係のない話から浮かばないこと。割合は `--nocapture` で読む
    #[test]
    fn unrelated_talk_brings_back_nothing() {
        let store = store("assoc-unrelated");
        let all = nodes(&store, at("2026-12-01").date());
        let unrelated = [
            "おはよう", "今日は寒いね", "プログラムのエラーが直らない", "旅行の計画を立てたい", "新しいゲームを始めた",
            "部屋の掃除をしたよ", "お腹すいた", "英語の単語を覚えたい", "映画を見に行きたいな", "明日は早起きする",
        ];
        let popped = unrelated.iter().filter(|m| pick(&all, m, &HashSet::new()).is_some()).count();
        println!("関係のない話で浮かんだ割合：{popped}/{}", unrelated.len());
        assert_eq!(popped, 0);
        let related = [
            ("発表の資料を作ってる", "緊張してあまり眠れなかった"),
            ("サッカーの試合がある", "サッカーのあとラーメンを食べた"),
            ("洗濯機を買い替える", "洗濯機が壊れた"),
            ("歯医者に行ってきた", "歯医者の予約をした"),
        ];
        let right = related.iter().filter(|(m, want)| pick(&all, m, &HashSet::new()).is_some_and(|i| all[i].text == *want)).count();
        println!("関係のある話で思った行が浮かんだ割合：{right}/{}", related.len());
        assert!(right >= 3, "{right}");
    }

    /// 日記が多いときにかかる時間。`--ignored --nocapture` で読む
    #[test]
    #[ignore]
    fn print_time_with_a_long_diary() {
        let store = files::temp_store("assoc-long");
        let words = ["発表", "勉強", "サッカー", "料理", "電車", "映画", "課題", "散歩", "掃除", "買物"];
        for i in 0..365u64 {
            let day = chrono::NaiveDate::from_ymd_opt(2026, 1, 1).unwrap() + Days::days(i as i64);
            let body: String = (0..10).map(|j| format!("- 10:00 {}と{}の話をした{i}\n", words[(i as usize + j) % 10], words[(j * 3) % 10])).collect();
            super::super::files::write(&store.root().join(format!("memory/{day}.md")), &body).unwrap();
        }
        let started = std::time::Instant::now();
        let found = recollect(&store, "発表の練習をする", at("2027-01-10"));
        println!("3650 行：{:?} {found:?}", started.elapsed());
    }
}
