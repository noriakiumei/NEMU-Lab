//! 思い出した記録（OpenClaw の short-term recall store と同じ考え方）：`memory_search` で日記のどの行が出てきたかを
//! `memory/.dreams/short-term-recall.json` に数えておく。Dreaming の深い眠り（`dreaming.rs`）は、この記録の点数で
//! 長期記憶に移す行を選ぶ。点数の式・重み・閾値は OpenClaw（memory-core 2026.6.6）と同じ。

use std::collections::BTreeMap;

use chrono::{NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

use super::files::{self, Store};
use super::search::Hit;

const MAX_QUERY_HASHES: usize = 32;
const MAX_RECALL_DAYS: usize = 16;
const MAX_ENTRIES: usize = 512;
const MAX_SNIPPET_CHARS: usize = 800;
const DAY_SECS: f64 = 86_400.0;
/// 浅い眠り・REM で出てきたときに足す点（OpenClaw の phase signal boost）
const LIGHT_BOOST_MAX: f64 = 0.06;
const REM_BOOST_MAX: f64 = 0.09;
const PHASE_HALF_LIFE_DAYS: f64 = 14.0;

/// 深い眠りで長期記憶に移す条件（OpenClaw の deep dreaming の既定値）
#[derive(Debug, Clone)]
pub struct Gate {
    pub min_score: f64,
    pub min_recall_count: u32,
    pub min_unique_queries: usize,
    pub max_age_days: f64,
    pub limit: usize,
    pub half_life_days: f64,
}

impl Default for Gate {
    fn default() -> Self {
        Self {
            min_score: 0.8,
            min_recall_count: 3,
            min_unique_queries: 3,
            max_age_days: 30.0,
            limit: 10,
            half_life_days: 14.0,
        }
    }
}

/// どこから来た印か
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Signal {
    /// `memory_search` で出てきた
    Recall,
    /// 浅い眠りが日記を読んだ
    Daily,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub key: String,
    pub path: String,
    pub start_line: usize,
    pub end_line: usize,
    pub snippet: String,
    #[serde(default)]
    pub recall_count: u32,
    #[serde(default)]
    pub daily_count: u32,
    #[serde(default)]
    pub total_score: f64,
    #[serde(default)]
    pub max_score: f64,
    pub first_recalled_at: String,
    pub last_recalled_at: String,
    #[serde(default)]
    pub query_hashes: Vec<String>,
    #[serde(default)]
    pub recall_days: Vec<String>,
    #[serde(default)]
    pub concept_tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub promoted_at: Option<String>,
}

impl Entry {
    fn signal_count(&self) -> u32 {
        self.recall_count + self.daily_count
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecallStore {
    #[serde(default)]
    pub entries: BTreeMap<String, Entry>,
}

/// 浅い眠り・REM で出てきた回数（`phase-signals.json`）
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhaseSignal {
    #[serde(default)]
    pub light_hits: u32,
    #[serde(default)]
    pub rem_hits: u32,
    #[serde(default)]
    pub last_light_at: Option<String>,
    #[serde(default)]
    pub last_rem_at: Option<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct PhaseSignals {
    #[serde(default)]
    pub entries: BTreeMap<String, PhaseSignal>,
}

/// 長期記憶に移す候補
#[derive(Debug, Clone)]
pub struct Candidate {
    pub entry: Entry,
    pub score: f64,
    pub avg_score: f64,
}

const RECALL_FILE: &str = "short-term-recall.json";
const PHASE_FILE: &str = "phase-signals.json";

pub fn load(store: &Store) -> RecallStore {
    store.load_dream_state(RECALL_FILE)
}

pub fn save(store: &Store, state: &RecallStore) -> Result<(), String> {
    store.save_dream_state(RECALL_FILE, state)
}

pub fn load_phase(store: &Store) -> PhaseSignals {
    store.load_dream_state(PHASE_FILE)
}

pub fn save_phase(store: &Store, state: &PhaseSignals) -> Result<(), String> {
    store.save_dream_state(PHASE_FILE, state)
}

fn iso(t: NaiveDateTime) -> String {
    t.format("%Y-%m-%dT%H:%M:%S").to_string()
}

fn parse_iso(s: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(s, "%Y-%m-%dT%H:%M:%S").ok()
}

/// 行の中身が同じかを見分ける短い印（FNV-1a）
pub fn hash(text: &str) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in files::one_line(text).as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{:016x}", h)[..12].to_string()
}

pub fn entry_key(path: &str, start: usize, end: usize, snippet: &str) -> String {
    format!("{path}:{start}:{end}:{}", hash(snippet))
}

/// 見つかった日記の行を数える。`dedupe` なら、同じ言葉で同じ日に出てきたものは 2 回数えない
pub fn record(store: &Store, query: &str, hits: &[Hit], signal: Signal, dedupe: bool, now: NaiveDateTime) -> Result<(), String> {
    let query = query.trim();
    let hits: Vec<&Hit> = hits.iter().filter(|h| files::is_daily_path(&h.chunk.path)).collect();
    if query.is_empty() || hits.is_empty() {
        return Ok(());
    }
    let mut recall = load(store);
    let query_hash = hash(query);
    let today = now.date().format("%Y-%m-%d").to_string();
    for hit in hits {
        let c = &hit.chunk;
        let key = entry_key(&c.path, c.start, c.end, &c.snippet);
        let mut entry = recall.entries.remove(&key).unwrap_or_else(|| Entry {
            key: key.clone(),
            path: c.path.clone(),
            start_line: c.start,
            end_line: c.end,
            first_recalled_at: iso(now),
            ..Default::default()
        });
        let duplicate = dedupe && entry.query_hashes.contains(&query_hash) && entry.recall_days.contains(&today);
        if !duplicate {
            match signal {
                Signal::Recall => entry.recall_count += 1,
                Signal::Daily => entry.daily_count += 1,
            }
            entry.total_score += hit.score.clamp(0.0, 1.0);
            entry.max_score = entry.max_score.max(hit.score.clamp(0.0, 1.0));
        }
        entry.snippet = c.snippet.chars().take(MAX_SNIPPET_CHARS).collect();
        entry.last_recalled_at = iso(now);
        push_distinct(&mut entry.query_hashes, query_hash.clone(), MAX_QUERY_HASHES);
        push_distinct(&mut entry.recall_days, today.clone(), MAX_RECALL_DAYS);
        let tags = concept_tags(&c.snippet);
        if !tags.is_empty() {
            entry.concept_tags = tags;
        }
        recall.entries.insert(key, entry);
    }
    retain(&mut recall);
    save(store, &recall)
}

fn push_distinct(list: &mut Vec<String>, value: String, limit: usize) {
    if !list.contains(&value) {
        list.push(value);
    }
    if list.len() > limit {
        let over = list.len() - limit;
        list.drain(..over);
    }
}

/// 数が多すぎたら、最近思い出したものから残す
fn retain(recall: &mut RecallStore) {
    if recall.entries.len() <= MAX_ENTRIES {
        return;
    }
    let mut all: Vec<Entry> = std::mem::take(&mut recall.entries).into_values().collect();
    all.sort_by(|a, b| b.last_recalled_at.cmp(&a.last_recalled_at));
    all.truncate(MAX_ENTRIES);
    recall.entries = all.into_iter().map(|e| (e.key.clone(), e)).collect();
}

/// 話題を表す言葉（OpenClaw の concept tags）：英数字の 3 文字以上の単語と、カタカナ・漢字が 2 文字以上続くところ。最大 8 個
pub fn concept_tags(text: &str) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    let mut push = |t: String| {
        if !tags.contains(&t) && tags.len() < 8 {
            tags.push(t);
        }
    };
    let mut run = String::new();
    let mut kind = 0u8; // 1: 英数字, 2: カタカナ, 3: 漢字
    let mut flush = |run: &mut String, kind: u8| {
        let n = run.chars().count();
        if (kind == 1 && n >= 3) || (kind >= 2 && n >= 2) {
            push(run.to_lowercase());
        }
        run.clear();
    };
    for c in text.chars() {
        let k = if c.is_ascii_alphanumeric() {
            1
        } else if ('\u{30a1}'..='\u{30ff}').contains(&c) {
            2
        } else if ('\u{4e00}'..='\u{9fff}').contains(&c) || ('\u{3400}'..='\u{4dbf}').contains(&c) {
            3
        } else {
            0
        };
        if k != kind {
            flush(&mut run, kind);
            kind = k;
        }
        if k != 0 {
            run.push(c);
        }
    }
    flush(&mut run, kind);
    tags
}

fn recency(age_days: f64, half_life: f64) -> f64 {
    if age_days < 0.0 || half_life <= 0.0 {
        return 1.0;
    }
    (-(std::f64::consts::LN_2 / half_life) * age_days).exp()
}

/// 何日にわたって思い出されたか（OpenClaw の consolidation）
fn consolidation(days: &[String]) -> f64 {
    let mut parsed: Vec<NaiveDate> = days.iter().filter_map(|d| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok()).collect();
    if parsed.is_empty() {
        return 0.0;
    }
    if parsed.len() == 1 {
        return 0.2;
    }
    parsed.sort();
    let span = (*parsed.last().unwrap() - parsed[0]).num_days() as f64;
    let spacing = ((parsed.len() - 1) as f64).ln_1p() / 4f64.ln_1p();
    (0.55 * spacing.clamp(0.0, 1.0) + 0.45 * (span / 7.0).clamp(0.0, 1.0)).clamp(0.0, 1.0)
}

fn phase_boost(signal: Option<&PhaseSignal>, now: NaiveDateTime) -> f64 {
    let Some(s) = signal else { return 0.0 };
    let strength = |hits: u32| ((hits as f64).ln_1p() / 6f64.ln_1p()).clamp(0.0, 1.0);
    let fresh = |at: &Option<String>| {
        at.as_deref()
            .and_then(parse_iso)
            .map(|t| recency((now - t).num_seconds().max(0) as f64 / DAY_SECS, PHASE_HALF_LIFE_DAYS))
            .unwrap_or(0.0)
    };
    (LIGHT_BOOST_MAX * strength(s.light_hits) * fresh(&s.last_light_at) + REM_BOOST_MAX * strength(s.rem_hits) * fresh(&s.last_rem_at)).clamp(0.0, 1.0)
}

/// 長期記憶に移す候補を、点数の高い順に。重みは OpenClaw と同じ
/// （回数 0.24・関連の強さ 0.30・言葉の多さ 0.15・新しさ 0.15・何日にもわたるか 0.10・話題の多さ 0.06）
pub fn rank(recall: &RecallStore, phase: &PhaseSignals, gate: &Gate, now: NaiveDateTime) -> Vec<Candidate> {
    let mut out = Vec::new();
    for entry in recall.entries.values() {
        if entry.promoted_at.is_some() || !files::is_daily_path(&entry.path) {
            continue;
        }
        let signals = entry.signal_count();
        if signals == 0 || signals < gate.min_recall_count {
            continue;
        }
        let avg = (entry.total_score / signals.max(1) as f64).clamp(0.0, 1.0);
        let frequency = ((signals as f64).ln_1p() / 10f64.ln_1p()).clamp(0.0, 1.0);
        let diversity_count = entry.query_hashes.len().max(entry.recall_days.len());
        if diversity_count < gate.min_unique_queries {
            continue;
        }
        let diversity = (diversity_count as f64 / 5.0).clamp(0.0, 1.0);
        let age = parse_iso(&entry.last_recalled_at)
            .map(|t| (now - t).num_seconds().max(0) as f64 / DAY_SECS)
            .unwrap_or(0.0);
        if gate.max_age_days >= 0.0 && age > gate.max_age_days {
            continue;
        }
        let score = 0.24 * frequency
            + 0.30 * avg
            + 0.15 * diversity
            + 0.15 * recency(age, gate.half_life_days).clamp(0.0, 1.0)
            + 0.10 * consolidation(&entry.recall_days)
            + 0.06 * (entry.concept_tags.len() as f64 / 6.0).clamp(0.0, 1.0)
            + phase_boost(phase.entries.get(&entry.key), now);
        if score < gate.min_score {
            continue;
        }
        out.push(Candidate { entry: entry.clone(), score: score.clamp(0.0, 1.0), avg_score: avg });
    }
    out.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then(b.entry.recall_count.cmp(&a.entry.recall_count))
            .then(a.entry.path.cmp(&b.entry.path))
    });
    out.truncate(gate.limit);
    out
}

/// 忘れたことばをふくむ記録を消す
pub fn forget(store: &Store, query: &str) -> Result<(), String> {
    let mut recall = load(store);
    let gone: Vec<String> = recall.entries.values().filter(|e| e.snippet.contains(query)).map(|e| e.key.clone()).collect();
    if gone.is_empty() {
        return Ok(());
    }
    for key in &gone {
        recall.entries.remove(key);
    }
    save(store, &recall)?;
    let mut phase = load_phase(store);
    for key in &gone {
        phase.entries.remove(key);
    }
    save_phase(store, &phase)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::search::{chunks, Chunk};

    fn at(day: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("{day} 12:00"), "%Y-%m-%d %H:%M").unwrap()
    }

    fn hit(snippet: &str, score: f64) -> Hit {
        Hit {
            chunk: Chunk { path: "memory/2026-12-01.md".into(), start: 3, end: 3, snippet: snippet.into() },
            score,
        }
    }

    #[test]
    fn counts_only_daily_notes_and_dedupes_per_day() {
        let store = files::temp_store("recall-count");
        let long = Hit { chunk: chunks("MEMORY.md", "- プリンが好き").remove(0), score: 0.9 };
        record(&store, "プリン", &[long], Signal::Recall, false, at("2026-12-01")).unwrap();
        assert!(load(&store).entries.is_empty());
        let h = hit("プリンを買った", 0.8);
        record(&store, "プリン", std::slice::from_ref(&h), Signal::Daily, true, at("2026-12-01")).unwrap();
        record(&store, "プリン", std::slice::from_ref(&h), Signal::Daily, true, at("2026-12-01")).unwrap();
        record(&store, "プリン", &[h], Signal::Recall, false, at("2026-12-02")).unwrap();
        let e = load(&store).entries.into_values().next().unwrap();
        assert_eq!((e.daily_count, e.recall_count), (1, 1));
        assert_eq!(e.recall_days, vec!["2026-12-01", "2026-12-02"]);
        assert_eq!(e.concept_tags, vec!["プリン"]);
    }

    #[test]
    fn promotes_only_what_was_recalled_often() {
        let store = files::temp_store("recall-rank");
        // 3 回・3 日だけでは足りない（OpenClaw の閾値は点数 0.8 以上）
        let strong = hit("毎朝 Rust の勉強をしている", 0.9);
        for (day, q) in [("2026-12-01", "勉強"), ("2026-12-03", "Rust"), ("2026-12-05", "毎朝")] {
            record(&store, q, std::slice::from_ref(&strong), Signal::Recall, false, at(day)).unwrap();
        }
        assert!(rank(&load(&store), &PhaseSignals::default(), &Gate::default(), at("2026-12-06")).is_empty());
        // 1 週間にわたって 5 回、別々の言葉で思い出されたら移す
        for (day, q) in [("2026-12-07", "朝の勉強"), ("2026-12-08", "Rust の勉強")] {
            record(&store, q, std::slice::from_ref(&strong), Signal::Recall, false, at(day)).unwrap();
        }
        let mut weak = hit("一度だけ話したこと", 0.85);
        weak.chunk.start = 5;
        weak.chunk.end = 5;
        record(&store, "一度", &[weak.clone()], Signal::Recall, false, at("2026-12-08")).unwrap();
        record(&store, "一度", &[weak], Signal::Recall, false, at("2026-12-08")).unwrap();
        let picked = rank(&load(&store), &PhaseSignals::default(), &Gate::default(), at("2026-12-09"));
        assert_eq!(picked.len(), 1, "{picked:?}");
        assert_eq!(picked[0].entry.snippet, "毎朝 Rust の勉強をしている");
        assert!(picked[0].score >= 0.8);
        // 30 日より前に思い出したものは移さない
        assert!(rank(&load(&store), &PhaseSignals::default(), &Gate::default(), at("2027-01-10")).is_empty());
    }

    #[test]
    fn forgets_recorded_lines() {
        let store = files::temp_store("recall-forget");
        record(&store, "プリン", &[hit("プリンを買った", 0.8)], Signal::Recall, false, at("2026-12-01")).unwrap();
        forget(&store, "プリン").unwrap();
        assert!(load(&store).entries.is_empty());
    }
}
