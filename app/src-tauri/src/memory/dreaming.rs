//! Dreaming（OpenClaw の Dreaming と同じ形）：毎日 3 時に、日記（短期記憶）から長期記憶（`MEMORY.md`）へ移すものを選ぶ。
//! その時間に PC が寝ていたら、3 時を過ぎてから最初に起きているときにする。
//!
//! 3 つの段階を、浅い眠り → REM → 深い眠りの順にする（OpenClaw と同じ）。長期記憶に書くのは深い眠りだけ。
//! - 浅い眠り：今日と昨日の日記を読んで、思い出した記録（`recall.rs`）に「日記にあった」と数える
//! - REM：最近思い出したものから、何度も出てくる話題を見つける。その話題の行には少し点を足す
//! - 深い眠り：思い出した記録の点数で選び、閾値を超えた行だけを `MEMORY.md` に足す。足す前に日記を読み直し、
//!   消えた・忘れた行は足さない
//!
//! 何をしたかは `DREAMS.md` に書く（使う人が読むためのもの。昇格の元にはしない）。NEMU.の頭脳が使えれば、
//! NEMU. の口調の短い「夢日記」も添える（OpenClaw の Dream Diary。なくても昇格はする）

use std::collections::HashMap;

use chrono::{Duration as Days, NaiveDateTime, NaiveTime};
use serde::{Deserialize, Serialize};

use super::files::{self, Store, PROMOTION_MARKER};
use super::recall::{self, Gate, Signal};
use super::search::{self, Hit};

/// 毎日この時刻にする（OpenClaw の既定 `0 3 * * *`）
pub const HOUR: u32 = 3;
/// 浅い眠りで読む日数（今日と昨日）と、読む行の数の上限（OpenClaw の light dreaming の既定値）
const LIGHT_LOOKBACK_DAYS: i64 = 2;
const LIGHT_LIMIT: usize = 100;
/// 日記にあった行に付ける点（OpenClaw の DAILY_INGESTION_SCORE）
const DAILY_SCORE: f64 = 0.62;
/// REM で見る日数と、拾う話題の数
const REM_LOOKBACK_DAYS: i64 = 7;
const REM_THEMES: usize = 5;
/// 長期記憶に移すときの 1 行の長さ（OpenClaw の maxPromotedSnippetTokens 160 を、1 トークン 4 文字で）
const PROMOTED_CHARS: usize = 640;

/// Dreaming の設定と、最後にした日（`memory/.dreams/state.json`）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    /// オンなら毎日する（NEMU. でははじめからオン。OpenClaw でははじめはオフ）
    #[serde(default = "yes")]
    pub enabled: bool,
    /// 最後にした日（YYYY-MM-DD）
    #[serde(default)]
    pub last_day: Option<String>,
    /// 最後にした時刻
    #[serde(default)]
    pub last_at: Option<String>,
    /// 最後に長期記憶に移した数
    #[serde(default)]
    pub last_promoted: usize,
}

fn yes() -> bool {
    true
}

impl Default for State {
    fn default() -> Self {
        Self { enabled: true, last_day: None, last_at: None, last_promoted: 0 }
    }
}

const STATE_FILE: &str = "state.json";

pub fn load_state(store: &Store) -> State {
    store.load_dream_state(STATE_FILE)
}

pub fn save_state(store: &Store, state: &State) -> Result<(), String> {
    store.save_dream_state(STATE_FILE, state)
}

/// いま Dreaming をする時か：オンで、3 時を過ぎていて、今日まだしていない
pub fn due(state: &State, now: NaiveDateTime) -> bool {
    let today = now.date().format("%Y-%m-%d").to_string();
    state.enabled && now.time() >= NaiveTime::from_hms_opt(HOUR, 0, 0).unwrap() && state.last_day.as_deref() != Some(today.as_str())
}

/// 1 回の Dreaming で何をしたか
#[derive(Debug, Default)]
pub struct Report {
    pub light: Vec<String>,
    pub themes: Vec<(String, usize)>,
    pub promoted: Vec<(String, f64)>,
}

/// Dreaming を 1 回する。夢日記は、このあとに `diary_prompt` で頼んで `append_diary` で足す
/// （頭脳の答えを待つあいだ、記憶のファイルの鍵をかけたままにしないため）
pub fn sweep(store: &Store, now: NaiveDateTime) -> Result<Report, String> {
    let mut report = Report::default();
    let mut phase = recall::load_phase(store);
    let stamp = now.format("%Y-%m-%dT%H:%M:%S").to_string();

    // ---- 浅い眠り ----
    let since = now.date() - Days::days(LIGHT_LOOKBACK_DAYS - 1);
    let mut taken = 0;
    for (day, rel) in store.daily_files().into_iter().filter(|(d, _)| *d >= since) {
        if taken >= LIGHT_LIMIT {
            break;
        }
        let body = store.read_rel(&rel)?;
        let hits: Vec<Hit> = search::chunks(&rel, &body)
            .into_iter()
            .take(LIGHT_LIMIT - taken)
            .map(|chunk| Hit { chunk, score: DAILY_SCORE })
            .collect();
        taken += hits.len();
        recall::record(store, &format!("__dreaming_daily__:{day}"), &hits, Signal::Daily, true, now)?;
        for hit in &hits {
            let key = recall::entry_key(&hit.chunk.path, hit.chunk.start, hit.chunk.end, &hit.chunk.snippet);
            let s = phase.entries.entry(key).or_default();
            s.light_hits += 1;
            s.last_light_at = Some(stamp.clone());
            if report.light.len() < 8 {
                report.light.push(hit.chunk.snippet.clone());
            }
        }
    }

    // ---- REM ----
    let store_now = recall::load(store);
    let recent_since = (now - Days::days(REM_LOOKBACK_DAYS)).format("%Y-%m-%dT%H:%M:%S").to_string();
    let recent: Vec<&recall::Entry> = store_now.entries.values().filter(|e| e.last_recalled_at >= recent_since).collect();
    let mut count: HashMap<&str, usize> = HashMap::new();
    for e in &recent {
        for tag in &e.concept_tags {
            *count.entry(tag.as_str()).or_default() += 1;
        }
    }
    let mut themes: Vec<(String, usize)> = count.into_iter().filter(|(_, n)| *n >= 2).map(|(t, n)| (t.to_string(), n)).collect();
    themes.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    themes.truncate(REM_THEMES);
    for e in &recent {
        if e.concept_tags.iter().any(|t| themes.iter().any(|(theme, _)| theme == t)) {
            let s = phase.entries.entry(e.key.clone()).or_default();
            s.rem_hits += 1;
            s.last_rem_at = Some(stamp.clone());
        }
    }
    report.themes = themes;
    recall::save_phase(store, &phase)?;

    // ---- 深い眠り ----
    let mut recall_store = recall::load(store);
    let candidates = recall::rank(&recall_store, &phase, &Gate::default(), now);
    let mut lines = Vec::new();
    for c in candidates {
        // 日記を読み直す。消えた・忘れた行は移さない（行がずれていたら、同じ中身のところを探す）
        let Some(path) = store.resolve(&c.entry.path) else { continue };
        let live = search::chunks(&c.entry.path, &files::read(&path)?);
        let Some(found) = live.iter().find(|k| k.snippet == c.entry.snippet) else { continue };
        let snippet: String = files::one_line(&found.snippet).chars().take(PROMOTED_CHARS).collect();
        lines.push(format!("<!-- {PROMOTION_MARKER}{} -->", c.entry.key));
        lines.push(format!(
            "- {snippet} [score={:.3} recalls={} avg={:.3} source={}:{}-{}]",
            c.score, c.entry.recall_count, c.avg_score, found.path, found.start, found.end
        ));
        report.promoted.push((snippet, c.score));
        if let Some(e) = recall_store.entries.get_mut(&c.entry.key) {
            e.promoted_at = Some(stamp.clone());
        }
    }
    if !lines.is_empty() {
        store.append_long_block(&format!("\n## 短期記憶から移したこと（{}）\n\n{}\n", now.format("%Y-%m-%d"), lines.join("\n")))?;
        recall::save(store, &recall_store)?;
    }

    // ---- DREAMS.md ----
    let mut entry = format!("\n## {} の夢\n\n### 浅い眠り\n\n", now.format("%Y-%m-%d"));
    push_list(&mut entry, report.light.iter().map(|s| s.to_string()), "日記に新しいことはなかった");
    entry.push_str("\n### REM\n\n");
    push_list(&mut entry, report.themes.iter().map(|(t, n)| format!("「{t}」がよく出てきた（{n} 件）")), "目立つ話題はなかった");
    entry.push_str("\n### 深い眠り\n\n");
    push_list(
        &mut entry,
        report.promoted.iter().map(|(s, score)| format!("長期記憶に移した：{s}（点数 {score:.2}）")),
        "長期記憶に移すものはなかった",
    );
    let dreams = store.dreams_path();
    let mut body = files::read(&dreams)?;
    if body.trim().is_empty() {
        body = "# NEMU. の夢\n\nNEMU. が毎晩、日記から長期記憶に移すものを選んだ記録。使う人が読むためのもので、NEMU. はここから覚えない。\n".into();
    }
    body.push_str(&entry);
    files::write(&dreams, &body)?;

    let mut state = load_state(store);
    state.last_day = Some(now.date().format("%Y-%m-%d").to_string());
    state.last_at = Some(stamp);
    state.last_promoted = report.promoted.len();
    save_state(store, &state)?;
    Ok(report)
}

fn push_list(out: &mut String, items: impl Iterator<Item = String>, empty: &str) {
    let mut any = false;
    for item in items {
        out.push_str(&format!("- {}\n", files::one_line(&item)));
        any = true;
    }
    if !any {
        out.push_str(&format!("- {empty}\n"));
    }
}

/// 夢日記を DREAMS.md の終わり（いちばん新しい夢）に足す
pub fn append_diary(store: &Store, text: &str) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(());
    }
    let dreams = store.dreams_path();
    let mut body = files::read(&dreams)?;
    if !body.ends_with('\n') {
        body.push('\n');
    }
    body.push_str(&format!("\n### 夢日記\n\n{text}\n"));
    files::write(&dreams, &body)
}

/// 夢日記を頼む文。書くことがなければ None
pub fn diary_prompt(report: &Report, who: &str) -> Option<String> {
    if report.light.is_empty() && report.promoted.is_empty() && report.themes.is_empty() {
        return None;
    }
    let mut text = format!(
        "{who}いま夜で、眠りながら今日のことを整理した。\n\
         下のかけらから、自分の夢日記を 2〜4 文で書いて。やわらかい話し言葉、敬語なし。かけらにないことは作らない。日記の本文だけを出す。\n\n"
    );
    for s in &report.light {
        text.push_str(&format!("- 今日のこと：{s}\n"));
    }
    for (t, _) in &report.themes {
        text.push_str(&format!("- よく出た話題：{t}\n"));
    }
    for (s, _) in &report.promoted {
        text.push_str(&format!("- ずっと覚えておくことにした：{s}\n"));
    }
    Some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::search::search;

    fn at(day: &str, hm: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("{day} {hm}"), "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn reads_existing_state_and_defaults_only_the_unreadable_record() {
        let store = files::temp_store("dream-state-files");
        let dir = store.root().join("memory").join(".dreams");
        assert!(load_state(&store).enabled);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("state.json"), r#"{"enabled":false,"lastDay":"2026-12-09"}"#).unwrap();
        std::fs::write(dir.join("short-term-recall.json"), "{").unwrap();
        std::fs::write(dir.join("phase-signals.json"), r#"{"entries":{"k":{"lightHits":3}}}"#).unwrap();
        let state = load_state(&store);
        assert!(!state.enabled);
        assert_eq!(state.last_day.as_deref(), Some("2026-12-09"));
        assert!(recall::load(&store).entries.is_empty());
        assert_eq!(recall::load_phase(&store).entries["k"].light_hits, 3);
    }

    #[test]
    fn runs_after_three_once_a_day() {
        let mut s = State::default();
        assert!(!due(&s, at("2026-12-09", "02:59")));
        assert!(due(&s, at("2026-12-09", "03:00")));
        assert!(due(&s, at("2026-12-09", "10:00")));
        s.last_day = Some("2026-12-09".into());
        assert!(!due(&s, at("2026-12-09", "23:00")));
        assert!(due(&s, at("2026-12-10", "03:01")));
        s.enabled = false;
        assert!(!due(&s, at("2026-12-10", "03:01")));
    }

    /// 1 週間、いろいろな言葉で何度も思い出された日記の行だけが、長期記憶に移る
    #[test]
    fn promotes_lines_recalled_often_into_memory_md() {
        let store = files::temp_store("dreaming");
        store.append_daily(at("2026-12-01", "09:00"), "毎朝 Rust の勉強をしている").unwrap();
        store.append_daily(at("2026-12-01", "09:05"), "今日は雨だった").unwrap();
        for (i, note) in ["カレーを作った", "発表のスライドを直した", "猫の動画を見た", "部屋を片づけた", "友だちと電話した", "散歩に行った", "早めに寝た", "コーヒーを飲んだ"]
            .iter()
            .enumerate()
        {
            store.append_daily(at("2026-11-30", &format!("1{i}:00")), note).unwrap();
        }
        for (day, query) in [
            ("2026-12-02", "Rust の勉強"),
            ("2026-12-03", "毎朝なにしてる"),
            ("2026-12-05", "勉強の習慣"),
            ("2026-12-07", "朝の Rust"),
            ("2026-12-08", "毎朝の勉強"),
        ] {
            let chunks: Vec<_> = store
                .searchable()
                .iter()
                .flat_map(|rel| search::chunks(rel, &store.read_rel(rel).unwrap()))
                .collect();
            let hits = search(&chunks, query, search::MAX_RESULTS, false);
            assert_eq!(hits[0].chunk.snippet, "毎朝 Rust の勉強をしている", "{query}");
            recall::record(&store, query, &hits[..1], Signal::Recall, false, at(day, "12:00")).unwrap();
        }
        let report = sweep(&store, at("2026-12-09", "03:00")).unwrap();
        assert_eq!(report.promoted.len(), 1, "{report:?}");
        assert!(diary_prompt(&report, "あなたは NEMU.（ねむ）。").unwrap().contains("毎朝 Rust の勉強をしている"));
        append_diary(&store, "Rust の夢を見たよ。").unwrap();
        let long = store.read_rel("MEMORY.md").unwrap();
        assert!(long.contains("- 毎朝 Rust の勉強をしている [score="), "{long}");
        assert!(!long.contains("雨"));
        let dreams = store.read_rel("DREAMS.md").unwrap();
        assert!(dreams.contains("長期記憶に移した：毎朝 Rust の勉強をしている"), "{dreams}");
        assert!(dreams.contains("Rust の夢を見たよ。"));
        assert_eq!(load_state(&store).last_day.as_deref(), Some("2026-12-09"));
        // 2 回目は移さない（もう移したので）
        let again = sweep(&store, at("2026-12-10", "03:00")).unwrap();
        assert!(again.promoted.is_empty());
        assert_eq!(store.read_rel("MEMORY.md").unwrap().matches("毎朝 Rust").count(), 1);
    }

    /// 忘れた行は、思い出した記録に残っていても長期記憶に移さない
    #[test]
    fn does_not_promote_forgotten_lines() {
        let store = files::temp_store("dreaming-forgot");
        store.append_daily(at("2026-12-01", "09:00"), "ひみつの店に行った").unwrap();
        let chunk = search::chunks("memory/2026-12-01.md", &store.read_rel("memory/2026-12-01.md").unwrap()).remove(0);
        for (day, q) in [("2026-12-02", "a"), ("2026-12-03", "b"), ("2026-12-05", "c"), ("2026-12-07", "d"), ("2026-12-08", "e")] {
            recall::record(&store, q, &[Hit { chunk: chunk.clone(), score: 0.95 }], Signal::Recall, false, at(day, "12:00")).unwrap();
        }
        // 記録には残したまま、日記からだけ消す（行がなくなったとき）
        store.edit("memory/2026-12-01.md", "- 09:00 ひみつの店に行った\n", "").unwrap();
        let report = sweep(&store, at("2026-12-09", "03:00")).unwrap();
        assert!(report.promoted.is_empty());
        assert!(!store.read_rel("MEMORY.md").unwrap().contains("ひみつ"));
    }
}
