//! 作り話 30 個（全部架空。`作り話30個.json`）で、小さな脳を確かめる。テストと、設定の「デバッグ」の
//! 「小さな脳を試す」が同じものを動かす。仮の場所に脳を作り、終わったら消す。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::*;

const STORIES: &str = include_str!("作り話30個.json");
/// 思い出すのにかけてよい時間（ミリ秒）
const LIMIT_MS: f64 = 50.0;

/// 確かめた 1 つ
#[derive(Debug, Clone, Serialize)]
pub struct Check {
    pub name: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Deserialize)]
pub struct Stories {
    #[serde(rename = "持ち主")]
    pub owner: String,
    #[serde(rename = "話")]
    pub items: Vec<Value>,
    #[serde(rename = "思い出す質問")]
    pub questions: Questions,
    #[serde(rename = "関係のない場面")]
    pub unrelated: Questions,
    #[serde(rename = "夜のふり返り")]
    pub night: NightCases,
    #[serde(rename = "ほかの人の脳")]
    pub other: Other,
}

#[derive(Deserialize)]
pub struct Questions {
    #[serde(rename = "問")]
    pub list: Vec<Question>,
}

#[derive(Deserialize)]
pub struct Question {
    pub id: String,
    #[serde(rename = "手がかり")]
    pub cues: Tags,
    #[serde(rename = "どれかが出ればよい", default)]
    pub any_of: Vec<String>,
}

#[derive(Deserialize)]
pub struct NightCases {
    #[serde(rename = "直る")]
    pub fixes: NightCase,
    #[serde(rename = "直らない")]
    pub keeps: NightCase,
}

#[derive(Deserialize)]
pub struct NightCase {
    #[serde(rename = "答え")]
    pub answer: Value,
}

#[derive(Deserialize)]
pub struct Other {
    #[serde(rename = "持ち主")]
    pub owner: String,
    #[serde(rename = "話")]
    pub items: Vec<Value>,
}

pub fn stories() -> Result<Stories, String> {
    serde_json::from_str(STORIES).map_err(|e| format!("作り話を読めない: {e}"))
}

/// 作り話の 1 件を、残す形にする
pub fn op(item: &Value) -> Result<Op, String> {
    let mut item = item.clone();
    let kind = item.as_object_mut().and_then(|o| o.remove("種類")).ok_or("種類がない")?;
    item["何"] = kind;
    serde_json::from_value(item).map_err(|e| format!("作り話を読めない: {e}"))
}

fn day_of(op: &Op) -> u32 {
    match op {
        Op::Event(e) => e.day,
        Op::Case(c) => c.day,
        _ => 0,
    }
}

/// 仮の場所。落とすと消える
pub struct Temp(pub PathBuf);

impl Default for Temp {
    fn default() -> Temp {
        static N: AtomicU32 = AtomicU32::new(0);
        let dir = std::env::temp_dir().join(format!("nemu-smallbrain-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let _ = std::fs::remove_dir_all(&dir);
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `from` 日目から `to` 日目まで、1 日ずつ残して、夜のふり返りをする
pub fn advance(brain: &mut Brain, s: &Stories, from: u32, to: u32) -> Result<(), String> {
    let ops = s.items.iter().map(op).collect::<Result<Vec<_>, _>>()?;
    for day in from..=to {
        let today: Vec<Op> = ops.iter().filter(|o| day_of(o) == day).cloned().collect();
        if !today.is_empty() {
            brain.remember(today)?;
        }
        // 夜のふり返り。AI は呼ばず、決まった答えを入れる
        // 「評判だけ」は作り話の答えにないので、頭脳の代わりにここで足す（h2 はほめられただけ、h3 は起きたこと）
        let night = match day {
            11 => Some((&s.night.keeps, true)),
            16 => Some((&s.night.fixes, false)),
            _ => None,
        };
        if let Some((night, praise_only)) = night {
            let mut answer = night.answer.clone();
            answer["評判だけ"] = praise_only.into();
            brain.night_answer(day, &answer.to_string())?;
        }
    }
    brain.write_graph(to)
}

/// 30 日目の脳
fn grown(s: &Stories, dir: &Path) -> Result<Brain, String> {
    let mut brain = Brain::create(dir, &s.owner, "作り話のネム")?;
    advance(&mut brain, s, 1, 30)?;
    Ok(brain)
}

/// 出るはずのものが出たか。(当たった数, 外れた問いと出たもの)
pub fn ask(brain: &Brain, questions: &[Question]) -> (usize, Vec<String>) {
    let mut right = 0;
    let mut wrong = Vec::new();
    for q in questions {
        let hits = brain.recall(&q.cues, 30, false);
        if hits.iter().any(|h| q.any_of.contains(&h.id)) {
            right += 1;
        } else {
            wrong.push(format!("{}は {} が出た", q.id, shown(&hits)));
        }
    }
    (right, wrong)
}

fn shown(hits: &[Hit]) -> String {
    if hits.is_empty() {
        return "なし".into();
    }
    hits.iter().map(|h| h.id.as_str()).collect::<Vec<_>>().join("・")
}

/// フォルダの中の全部のファイルと中身
pub fn files(dir: &Path) -> Result<BTreeMap<PathBuf, Vec<u8>>, String> {
    let mut all = BTreeMap::new();
    for entry in std::fs::read_dir(dir).map_err(io)? {
        let path = entry.map_err(io)?.path();
        if path.is_dir() {
            all.extend(files(&path)?);
        } else {
            let body = std::fs::read(&path).map_err(io)?;
            all.insert(path, body);
        }
    }
    Ok(all)
}

fn count(dir: &Path, word: &str) -> Result<usize, String> {
    Ok(files(dir)?.values().map(|b| String::from_utf8_lossy(b).matches(word).count()).sum())
}

fn check(name: &str, ok: bool, detail: impl Into<String>) -> Check {
    Check { name: name.into(), ok, detail: detail.into() }
}

fn recall_checks(s: &Stories) -> Result<Vec<Check>, String> {
    let temp = Temp::default();
    let brain = grown(s, &temp.0)?;
    let (right, wrong) = ask(&brain, &s.questions.list);
    let two_steps = ["q9", "q10"].iter().all(|id| {
        s.questions.list.iter().filter(|q| q.id == *id).any(|q| {
            brain.recall(&q.cues, 30, false).iter().any(|h| q.any_of.contains(&h.id) && h.path.len() == 4)
        })
    });
    let popped: Vec<String> = s.unrelated.list.iter().filter_map(|q| {
        let hits = brain.recall(&q.cues, 30, false);
        (!hits.is_empty()).then(|| format!("{}で {}", q.id, shown(&hits)))
    }).collect();
    Ok(vec![
        check("思い出す（8問以上）", right >= 8, format!("{right}/{}問。{}", s.questions.list.len(), wrong.join("、"))),
        check("2つ先（q9・q10）", two_steps, "線を2つたどって出る"),
        check("関係のない場面（1問まで）", popped.len() <= 1, format!("何か出た：{}/{}問。{}", popped.len(), s.unrelated.list.len(), popped.join("、"))),
    ])
}

fn fade_check(s: &Stories) -> Result<Check, String> {
    let temp = Temp::default();
    let brain = grown(s, &temp.0)?;
    let cue = |thing: &str| Tags { things: vec![thing.into()], ..Tags::default() };
    let blocks = ["e01", "e02", "e04", "e07", "e10", "e13", "e18", "e21"];
    let hits = brain.recall(&cue("つみき"), 75, false);
    let exported = brain.graph().export(75).to_string();
    let texts_gone = blocks.iter().all(|id| {
        let Some(Memory::Event(e)) = brain.graph().get(id) else { return false };
        !exported.contains(&e.text) && hits.iter().all(|h| h.text != e.text)
    });
    let summary = hits.iter().find_map(|h| h.count);
    let kept = brain.recall(&cue("赤いつみき"), 75, false).iter().any(|h| h.id == "e03") && brain.recall(&cue("コップ"), 75, false).iter().any(|h| h.id == "e16");
    Ok(check(
        "薄れる（75日目）",
        texts_gone && summary == Some(8) && kept,
        format!("つみきの日の文：{}。まとめの回数：{summary:?}。大事な日：{}", if texts_gone { "出ない" } else { "出る" }, if kept { "残る" } else { "消えた" }),
    ))
}

fn night_checks(s: &Stories) -> Result<Vec<Check>, String> {
    let temp = Temp::default();
    let mut brain = grown(s, &temp.0)?;
    let case = |brain: &Brain, id: &str| match brain.graph().get(id) {
        Some(Memory::Case(c)) => Ok(c.clone()),
        _ => Err(format!("判例 {id} がない")),
    };
    let h3 = case(&brain, "h3")?;
    let fixed = h3.case.chosen == "すぐ言う" && h3.history.iter().any(|p| p.chosen == "かくす" && p.day == 16 && p.evidence == ["e17"]);
    let h2 = case(&brain, "h2")?;
    let kept = h2.case.chosen == "となりに座る" && h2.case.when == "けがが軽いとき" && h2.history.is_empty() && h2.extra == ["e12"];
    let before = files(&temp.0)?;
    let broken = [
        "直したほうがいいと思います".to_string(),
        r#"{"判例":"h99","根拠":["e17"],"次に選ぶほう":"すぐ言う","理由":"x","当てはまるとき":"y"}"#.to_string(),
        r#"{"判例":"h3","根拠":[],"次に選ぶほう":"かくす","理由":"x","当てはまるとき":"y"}"#.to_string(),
    ];
    let mut rejected = true;
    for answer in &broken {
        rejected &= brain.night_answer(30, answer)? == Night::Rejected;
    }
    let unchanged = rejected && files(&temp.0)? == before;
    Ok(vec![
        check("夜に直る（h3）", fixed, format!("いまは「{}」。前の選びと根拠{}", h3.case.chosen, if fixed { "も残る" } else { "がない" })),
        check("夜に直さない（ほめられただけ・壊れた答え）", kept && unchanged, format!("h2は「{}」のまま。壊れた答え3つで{}", h2.case.chosen, if unchanged { "何も変わらない" } else { "変わった" })),
    ])
}

/// 記憶 `ids` の点と、そこから出る線
fn part(brain: &Brain, ids: &[String]) -> Vec<Value> {
    let all = brain.graph().export(30);
    let pick = |key: &str, field: &str| -> Vec<Value> {
        all[key].as_array().into_iter().flatten().filter(|v| v[field].as_str().is_some_and(|id| ids.iter().any(|x| x == id))).cloned().collect()
    };
    [pick("点", "点"), pick("線", "から")].concat()
}

fn forget_check(s: &Stories) -> Result<Check, String> {
    let temp = Temp::default();
    let mut brain = grown(s, &temp.0)?;
    brain.save_point("消す前")?;
    let rest: Vec<String> = brain.graph().memories().iter().map(|m| m.id().to_string()).filter(|id| !["e16", "e17", "h3"].contains(&id.as_str())).collect();
    let before = part(&brain, &rest);
    let removed = brain.forget("コップ", 30)?;
    let left = count(&temp.0, "コップ")?;
    let lines = brain.graph().export(30)["線"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|l| [&l["から"], &l["へ"]].iter().any(|v| removed.iter().any(|id| v.as_str() == Some(id.as_str()))))
        .count();
    let same = rest.len() == 27 && part(&brain, &rest) == before;
    brain.restore("消す前", 30)?;
    let after_restore = count(&temp.0, "コップ")?;
    Ok(check(
        "忘れる（コップ）",
        removed == ["e16", "e17", "h3"] && left == 0 && lines == 0 && same && after_restore == 0,
        format!("消えた：{}。残った「コップ」{left}件、線{lines}本。残りの{}個は{}。消す前に戻して{after_restore}件", removed.join("・"), rest.len(), if same { "同じ" } else { "変わった" }),
    ))
}

fn restore_check(s: &Stories) -> Result<Check, String> {
    let temp = Temp::default();
    let mut brain = Brain::create(&temp.0, &s.owner, "作り話のネム")?;
    advance(&mut brain, s, 1, 10)?;
    brain.save_point("10日目")?;
    let day10 = (brain.log().to_vec(), brain.graph().export(10));
    advance(&mut brain, s, 11, 30)?;
    let day30 = (brain.log().to_vec(), brain.graph().export(30));
    brain.restore("10日目", 10)?;
    let back = (brain.log().to_vec(), brain.graph().export(10)) == day10;
    advance(&mut brain, s, 11, 30)?;
    let again = (brain.log().to_vec(), brain.graph().export(30)) == day30;
    Ok(check("戻す（10日目）", back && again, format!("戻した脳は{}。進め直した30日目は{}", if back { "10日目と同じ" } else { "違う" }, if again { "同じ" } else { "違う" })))
}

fn two_brains_check(s: &Stories) -> Result<Check, String> {
    let (mine, theirs) = (Temp::default(), Temp::default());
    let mut nemu = grown(s, &mine.0)?;
    let mut nelka = Brain::create(&theirs.0, &s.other.owner, "作り話のネルカ")?;
    nelka.remember(s.other.items.iter().map(op).collect::<Result<_, _>>()?)?;
    nelka.write_graph(30)?;
    let text = |b: &Brain| b.graph().get("e01").map(Memory::text);
    let apart = text(&nemu) != text(&nelka) && nemu.graph().memories().len() == 30 && nelka.graph().memories().len() == 2;
    let before = files(&theirs.0)?;
    let refused = Brain::open(&theirs.0, &s.owner).is_err() && files(&theirs.0)? == before;
    // 開いたあとで中身が入れ替わっても、書く前に止まる
    std::fs::copy(theirs.0.join(MARK), mine.0.join(MARK)).map_err(io)?;
    let swapped = files(&mine.0)?;
    let stopped = nemu.forget("コップ", 30).is_err() && nemu.save_point("だめ").is_err() && files(&mine.0)? == swapped;
    write_json(&mine.0.join(MARK), &Mark { owner: s.owner.clone(), name: "作り話のネム".into(), original: true, version: VERSION })?;
    nemu.forget("コップ", 30)?;
    let untouched = files(&theirs.0)? == before;
    Ok(check(
        "2人の脳",
        apart && refused && stopped && untouched,
        format!("混ざらない：{apart}。持ち主が違えば書かない：{}。忘れても相手は変わらない：{untouched}", refused && stopped),
    ))
}

/// 点 3 万・線 25 万の脳（出来事 28,000、点にする名前 2,000）
pub fn big_log() -> Vec<Entry> {
    let mut state = 12345u64;
    let mut name = |kind: &str, n: u64| {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        format!("{kind}{}", (state >> 33) % n)
    };
    (0..28_000u32)
        .map(|i| {
            let tags = Tags {
                people: vec![name("人", 100), name("人", 100)],
                things: vec![name("物", 1600), name("物", 1600), name("物", 1600)],
                place: name("場所", 50),
                feelings: vec![name("気持ち", 50), name("気持ち", 50)],
                meanings: vec![name("意味", 200)],
            };
            let event = Event { id: format!("e{i:05}"), day: 1 + i / 4, text: format!("作り話{i}"), important: i % 3 == 0, source: Source::Seen, tags };
            Entry { seq: u64::from(i) + 1, op: Op::Event(event) }
        })
        .collect()
}

fn speed_check() -> Check {
    let log = big_log();
    let graph = Graph::replay(&log);
    let (points, lines) = graph.size();
    let mut worst = 0.0f64;
    let mut found = 0;
    for entry in log.iter().step_by(1400) {
        let Op::Event(e) = &entry.op else { continue };
        let cues = Tags { people: e.tags.people.clone(), things: e.tags.things.clone(), place: e.tags.place.clone(), ..Tags::default() };
        let started = Instant::now();
        let hits = graph.recall(&cues, 7000, false);
        worst = worst.max(started.elapsed().as_secs_f64() * 1000.0);
        found += usize::from(!hits.is_empty());
    }
    check(
        "大きくなったとき（50ミリ秒以内）",
        worst <= LIMIT_MS && found == 20,
        format!("点{points}・線{lines}。20問のいちばん遅い回で{worst:.1}ミリ秒（{found}問で出た）"),
    )
}

/// 全部を確かめる
pub fn run() -> Vec<Check> {
    let s = match stories() {
        Ok(s) => s,
        Err(e) => return vec![check("作り話を読む", false, e)],
    };
    let one = |name: &str, r: Result<Check, String>| r.unwrap_or_else(|e| check(name, false, e));
    let many = |name: &str, r: Result<Vec<Check>, String>| r.unwrap_or_else(|e| vec![check(name, false, e)]);
    let mut all = many("思い出す", recall_checks(&s));
    all.push(one("薄れる", fade_check(&s)));
    all.extend(many("夜のふり返り", night_checks(&s)));
    all.push(one("忘れる", forget_check(&s)));
    all.push(one("戻す", restore_check(&s)));
    all.push(one("2人の脳", two_brains_check(&s)));
    all.push(speed_check());
    all
}
