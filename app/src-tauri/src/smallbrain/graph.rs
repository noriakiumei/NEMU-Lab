//! 起きたことの記録から、点と線を作り、思い出す。ファイルは読まない。時計も読まず、日付は外から渡す。

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::Serialize;

use super::model::{Case, Entry, Event, Op, Tags, KINDS};

/// 思い出すのは、この数まで
pub const LIMIT: usize = 2;
/// 思い出すのに要る点数（`memory/assoc.rs` と同じ）
const BAR: f64 = 0.7;
/// 2 つ先の記憶は、少し弱くする（同じ）
const HOP: f64 = 0.8;
/// 大事でない出来事が、使われないまま、この日数がたつと文として出なくなる。覚えたときの年齢で変える（仮の値）。
/// [`OLDER_AGE`] 歳になる前に覚えたものは [`CHILD_FADE_DAYS`] 日
const CHILD_FADE_DAYS: u32 = 20;
const FADE_DAYS: u32 = 30;
const OLDER_AGE: u32 = 12;
const YEAR_DAYS: u32 = 365;
/// 同じ点を通る薄れた出来事がこの数あれば、まとめる
const SUMMARY_MIN: usize = 3;
/// 浮かんだ記憶を休ませる日数（`memory/assoc.rs` と同じ）
const REST_DAYS: u32 = 7;
/// 2 つ先をたどる出発点の数の上限（大きくなっても時間が伸びないように）
const SEEDS: usize = 16;

/// 判例の、直す前の選び方
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Past {
    #[serde(rename = "直した日")]
    pub day: u32,
    #[serde(rename = "前の選んだほう")]
    pub chosen: String,
    #[serde(rename = "前の理由")]
    pub reason: String,
    #[serde(rename = "前の当てはまるとき")]
    pub when: String,
    #[serde(rename = "根拠")]
    pub evidence: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CaseState {
    #[serde(flatten)]
    pub case: Case,
    #[serde(rename = "直した記録")]
    pub history: Vec<Past>,
    /// もとの出来事のほかの根拠
    #[serde(rename = "足した根拠")]
    pub extra: Vec<String>,
}

#[derive(Debug, Clone)]
pub enum Memory {
    Event(Event),
    Case(CaseState),
}

impl Memory {
    pub fn id(&self) -> &str {
        match self {
            Memory::Event(e) => &e.id,
            Memory::Case(c) => &c.case.id,
        }
    }

    pub fn day(&self) -> u32 {
        match self {
            Memory::Event(e) => e.day,
            Memory::Case(c) => c.case.day,
        }
    }

    fn tags(&self) -> &Tags {
        match self {
            Memory::Event(e) => &e.tags,
            Memory::Case(c) => &c.case.tags,
        }
    }

    pub fn text(&self) -> String {
        match self {
            Memory::Event(e) => e.text.clone(),
            Memory::Case(c) => format!("{}とき、{}（{}）", c.case.scene, c.case.chosen, c.case.reason),
        }
    }
}

/// 思い出したもの
#[derive(Debug, Clone, PartialEq)]
pub struct Hit {
    /// 記憶の番号。まとめは「まとめ:種類:名前」
    pub id: String,
    pub text: String,
    /// まとめのときの回数
    pub count: Option<usize>,
    /// 通った線
    pub path: Vec<String>,
}

/// 記憶まで通った道。`seed == 行き先` なら 1 つ先
#[derive(Debug, Clone, Copy)]
struct Way {
    score: f64,
    via: usize,
    seed: usize,
    through: Option<usize>,
}

impl Way {
    /// 点数が高いほう。同じなら、番号の小さいほう（いつも同じ道になるように）
    fn better(&self, other: &Way) -> bool {
        self.score > other.score || (self.score == other.score && (self.seed, self.through) < (other.seed, other.through))
    }
}

#[derive(Debug, Default)]
pub struct Graph {
    /// 世界の 1 日目の年齢（脳の外から渡す）
    start_age: u32,
    /// 番号順
    memories: Vec<Memory>,
    index: HashMap<String, usize>,
    names: Vec<(usize, String)>,
    point_of: HashMap<(usize, String), usize>,
    /// 点 → 記憶
    members: Vec<Vec<usize>>,
    /// 記憶 → 点
    points: Vec<Vec<usize>>,
    /// 判例 ⇔ もとの出来事・足した根拠
    links: Vec<Vec<usize>>,
    /// 最後に使った日と、使った回数
    used: Vec<(u32, u32)>,
}

impl Graph {
    pub fn replay(log: &[Entry], start_age: u32) -> Graph {
        let mut events: BTreeMap<&str, &Event> = BTreeMap::new();
        let mut cases: BTreeMap<&str, CaseState> = BTreeMap::new();
        let mut used: HashMap<&str, (u32, u32)> = HashMap::new();
        for entry in log {
            match &entry.op {
                Op::Event(e) => {
                    events.insert(&e.id, e);
                }
                Op::Case(c) => {
                    cases.insert(&c.id, CaseState { case: c.clone(), history: Vec::new(), extra: Vec::new() });
                }
                Op::Fix { day, fix } => {
                    let Some(c) = cases.get_mut(fix.case.as_str()) else { continue };
                    c.history.push(Past { day: *day, chosen: c.case.chosen.clone(), reason: c.case.reason.clone(), when: c.case.when.clone(), evidence: fix.evidence.clone() });
                    c.case.chosen = fix.chosen.clone();
                    c.case.reason = fix.reason.clone();
                    c.case.when = fix.when.clone();
                    add_extra(c, &fix.evidence);
                }
                Op::Evidence { case, evidence, .. } => {
                    if let Some(c) = cases.get_mut(case.as_str()) {
                        add_extra(c, evidence);
                    }
                }
                Op::Used { day, ids } => {
                    for id in ids {
                        let u = used.entry(id).or_default();
                        *u = (u.0.max(*day), u.1 + 1);
                    }
                }
                Op::Forgot { ids } => {
                    for id in ids {
                        events.remove(id.as_str());
                        cases.remove(id.as_str());
                    }
                }
            }
        }
        let mut memories: Vec<Memory> = events.into_values().cloned().map(Memory::Event).chain(cases.into_values().map(Memory::Case)).collect();
        memories.sort_by(|a, b| a.id().cmp(b.id()));
        let mut g = Graph { index: memories.iter().enumerate().map(|(i, m)| (m.id().to_string(), i)).collect(), start_age, ..Graph::default() };
        g.used = memories.iter().map(|m| used.get(m.id()).copied().unwrap_or_default()).collect();
        g.links = vec![Vec::new(); memories.len()];
        for (i, m) in memories.iter().enumerate() {
            let mut mine = Vec::new();
            for (kind, name) in m.tags().points() {
                let next = g.names.len();
                let p = *g.point_of.entry((kind, name.to_string())).or_insert(next);
                if p == next {
                    g.names.push((kind, name.to_string()));
                    g.members.push(Vec::new());
                }
                if !mine.contains(&p) {
                    mine.push(p);
                    g.members[p].push(i);
                }
            }
            g.points.push(mine);
            if let Memory::Case(c) = m {
                for source in c.case.sources.iter().chain(&c.extra) {
                    if let Some(&j) = g.index.get(source) {
                        if !g.links[i].contains(&j) {
                            g.links[i].push(j);
                            g.links[j].push(i);
                        }
                    }
                }
            }
        }
        g.memories = memories;
        g
    }

    pub fn get(&self, id: &str) -> Option<&Memory> {
        self.index.get(id).map(|&i| &self.memories[i])
    }

    pub fn memories(&self) -> &[Memory] {
        &self.memories
    }

    /// 点（記憶・まとめを除く）の数と、線の数
    pub fn size(&self) -> (usize, usize) {
        let lines = self.points.iter().map(Vec::len).sum::<usize>() + self.links.iter().map(Vec::len).sum::<usize>() / 2;
        (self.memories.len() + self.names.len(), lines)
    }

    /// その日に覚えた出来事が、使われないまま残る日数
    fn fade_days(&self, day: u32) -> u32 {
        let age = self.start_age + day.saturating_sub(1) / YEAR_DAYS;
        if age < OLDER_AGE { CHILD_FADE_DAYS } else { FADE_DAYS }
    }

    /// 文として出せるか。判例と大事な出来事は薄れない
    fn alive(&self, i: usize, today: u32) -> bool {
        match &self.memories[i] {
            Memory::Event(e) => e.important || today.saturating_sub(e.day.max(self.used[i].0)) < self.fade_days(e.day),
            Memory::Case(_) => true,
        }
    }

    /// つながりの強さ：多くの記憶につながる点ほど弱い。
    /// 30 個ほどの脳では `memory/assoc.rs` と同じ 2 − ln(数)。脳が大きくなった分だけ、全体を底上げする
    fn weight(&self, point: usize, today: u32) -> f64 {
        let fan = self.members[point].iter().filter(|&&i| self.memories[i].day() <= today).count();
        let base = ((self.memories.len().max(1) as f64).ln() - 1.4).max(2.0);
        (base - (fan.max(1) as f64).ln()).max(0.0)
    }

    /// 出来事が判例と関係するか：もとの出来事か、判例を直した根拠か、共有する点が珍しい（強さの合計が、思い出せる点数以上）。
    /// 根拠として足しただけの出来事は、それだけでは関係があるとしない
    pub fn related(&self, event: &str, case: &str, today: u32) -> bool {
        let (Some(&i), Some(&j)) = (self.index.get(event), self.index.get(case)) else { return false };
        let Memory::Case(c) = &self.memories[j] else { return false };
        let mut grounds = c.case.sources.iter().chain(c.history.iter().flat_map(|p| &p.evidence));
        let shared: f64 = self.points[i].iter().filter(|p| self.points[j].contains(p)).map(|&p| self.weight(p, today)).sum();
        grounds.any(|id| id == event) || shared >= BAR
    }

    fn label(&self, point: usize) -> String {
        let (kind, name) = &self.names[point];
        format!("{}:{name}", KINDS[*kind].0)
    }

    /// 薄れた出来事のまとめ。(点, 出来事) を、回数の多い順に
    fn summaries(&self, today: u32) -> Vec<(usize, Vec<usize>)> {
        (0..self.names.len()).filter_map(|p| self.summary(p, today).map(|s| (p, s))).collect()
    }

    fn summary(&self, point: usize, today: u32) -> Option<Vec<usize>> {
        let faded: Vec<usize> = self.members[point].iter().copied().filter(|&i| self.memories[i].day() <= today && !self.alive(i, today)).collect();
        (faded.len() >= SUMMARY_MIN).then_some(faded)
    }

    fn summary_hit(&self, point: usize, faded: &[usize]) -> Hit {
        let days = faded.iter().map(|&i| self.memories[i].day());
        let (from, to) = (days.clone().min().unwrap_or(0), days.max().unwrap_or(0));
        let (kind, name) = &self.names[point];
        Hit {
            id: format!("まとめ:{}:{name}", KINDS[*kind].0),
            text: format!("{from}日目から{to}日目にかけて、「{name}」のことがよくあった（{}回）", faded.len()),
            count: Some(faded.len()),
            path: vec![self.label(point)],
        }
    }

    /// 手がかりに合う記憶を、線を 2 つ先までたどって、[`LIMIT`] 件まで。`rest` は、使ったばかりの記憶を休ませる
    pub fn recall(&self, cues: &Tags, today: u32, rest: bool) -> Vec<Hit> {
        let said: BTreeSet<usize> = cues.points().filter_map(|(k, n)| self.point_of.get(&(k, n.to_string())).copied()).collect();
        let weights: HashMap<usize, f64> = said.iter().map(|&p| (p, self.weight(p, today))).collect();
        // 1 つ先：手がかりの点につながる記憶
        let mut direct: BTreeMap<usize, (f64, usize)> = BTreeMap::new();
        for &p in &said {
            for &i in &self.members[p] {
                if self.memories[i].day() <= today && weights[&p] > 0.0 {
                    let d = direct.entry(i).or_insert((0.0, p));
                    d.0 += weights[&p];
                }
            }
        }
        let mut seeds: Vec<(usize, f64, usize)> = direct.iter().filter(|(_, (s, _))| *s * HOP >= BAR).map(|(&i, &(s, p))| (i, s, p)).collect();
        seeds.sort_by(|a, b| b.1.total_cmp(&a.1).then(self.memories[b.0].day().cmp(&self.memories[a.0].day())).then(a.0.cmp(&b.0)));
        seeds.truncate(SEEDS);
        // 2 つ先：その記憶と、共通の点か「もとの出来事」でつながる記憶
        let mut second: HashMap<usize, Way> = HashMap::new();
        let mut cache: HashMap<usize, f64> = HashMap::new();
        for &(seed, strength, via) in &seeds {
            let mut shared: HashMap<usize, (f64, usize)> = HashMap::new();
            for &p in &self.points[seed] {
                if said.contains(&p) {
                    continue;
                }
                let w = *cache.entry(p).or_insert_with(|| self.weight(p, today));
                if w > 0.0 {
                    for &i in &self.members[p] {
                        shared.entry(i).or_insert((0.0, p)).0 += w;
                    }
                }
            }
            let linked = self.links[seed].iter().map(|&i| (i, strength, None));
            for (i, link, through) in linked.chain(shared.into_iter().map(|(i, (link, p))| (i, link, Some(p)))) {
                if i == seed || direct.contains_key(&i) || self.memories[i].day() > today {
                    continue;
                }
                let way = Way { score: link.min(strength) * HOP, via, seed, through };
                let best = second.entry(i).or_insert(way);
                if way.better(best) {
                    *best = way;
                }
            }
        }
        let shown = |i: usize, score: f64| score >= BAR && self.alive(i, today) && !(rest && self.used[i].1 > 0 && today.saturating_sub(self.used[i].0) < REST_DAYS);
        let mut found: Vec<(f64, usize, Way)> = direct
            .iter()
            .map(|(&i, &(score, via))| (score, i, Way { score, via, seed: i, through: None }))
            .chain(second.into_iter().map(|(i, way)| (way.score, i, way)))
            .filter(|(score, i, _)| shown(*i, *score))
            .collect();
        let lines = |i: usize| self.used[i].1;
        found.sort_by(|a, b| {
            b.0.partial_cmp(&a.0)
                .unwrap_or(Ordering::Equal)
                .then(lines(b.1).cmp(&lines(a.1)))
                .then(self.memories[b.1].day().cmp(&self.memories[a.1].day()))
                .then(self.memories[a.1].id().cmp(self.memories[b.1].id()))
        });
        // まとめは、手がかりの点で薄れた出来事があれば、いちばん回数の多いものを 1 つ先に出す
        let summary = said
            .iter()
            .filter_map(|&p| self.summary(p, today).map(|s| (p, s)))
            .max_by(|a, b| a.1.len().cmp(&b.1.len()).then(b.0.cmp(&a.0)))
            .map(|(p, faded)| self.summary_hit(p, &faded));
        let rest_of = found.into_iter().take(LIMIT).map(|(_, i, way)| {
            let id = self.memories[i].id().to_string();
            let mut path = vec![self.label(way.via)];
            if way.seed != i {
                path.push(self.memories[way.seed].id().to_string());
                path.push(way.through.map_or_else(|| "もとの出来事".to_string(), |p| self.label(p)));
            }
            path.push(id.clone());
            Hit { id, text: self.memories[i].text(), count: None, path }
        });
        summary.into_iter().chain(rest_of).take(LIMIT).collect()
    }

    /// 点と線を、ファイルに書く形にする。`today` は、薄れたかとまとめを見る日
    pub fn export(&self, today: u32) -> serde_json::Value {
        use serde_json::json;
        let mut nodes: Vec<serde_json::Value> = Vec::new();
        let mut lines: Vec<serde_json::Value> = Vec::new();
        for (i, m) in self.memories.iter().enumerate() {
            let (last, times) = self.used[i];
            let mut node = match m {
                Memory::Event(e) => json!({"点": e.id, "種類": "出来事", "日": e.day, "大事": e.important, "知り方": e.source, "中身": e.content}),
                Memory::Case(c) => json!({"点": c.case.id, "種類": "判例", "日": c.case.day, "場面": c.case.scene, "迷い": c.case.options, "選んだほう": c.case.chosen, "理由": c.case.reason, "当てはまるとき": c.case.when, "もとの出来事": c.case.sources, "直した記録": c.history}),
            };
            if let Memory::Event(e) = m {
                if self.alive(i, today) {
                    node["文"] = json!(e.text);
                } else {
                    node["薄れた"] = json!(true);
                }
            }
            nodes.push(node);
            let line = |to: String, why: &str| json!({"から": m.id(), "へ": to, "理由": why, "太さ": 1 + times, "最後に使った日": last.max(m.day())});
            for &p in &self.points[i] {
                lines.push(line(self.label(p), KINDS[self.names[p].0].1));
            }
            if let Memory::Case(c) = m {
                for (ids, why) in [(&c.case.sources, "この出来事から判例ができた"), (&c.extra, "この出来事が根拠になった")] {
                    for id in ids.iter().filter(|id| self.index.contains_key(*id)) {
                        lines.push(line(id.clone(), why));
                    }
                }
            }
        }
        for p in 0..self.names.len() {
            let (kind, name) = &self.names[p];
            nodes.push(json!({"点": self.label(p), "種類": KINDS[*kind].0, "名前": name}));
        }
        for (p, faded) in self.summaries(today) {
            let hit = self.summary_hit(p, &faded);
            let ids: Vec<&str> = faded.iter().map(|&i| self.memories[i].id()).collect();
            for &i in &faded {
                lines.push(json!({"から": hit.id, "へ": self.memories[i].id(), "理由": "まとめのもと", "太さ": 1, "最後に使った日": self.memories[i].day()}));
            }
            nodes.push(json!({"点": hit.id, "種類": "まとめ", "文": hit.text, "回数": faded.len(), "もとの出来事": ids}));
        }
        json!({"点": nodes, "線": lines})
    }
}

fn add_extra(c: &mut CaseState, evidence: &[String]) {
    for id in evidence {
        if !c.case.sources.contains(id) && !c.extra.contains(id) {
            c.extra.push(id.clone());
        }
    }
}
