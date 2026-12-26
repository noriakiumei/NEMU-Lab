//! 意思の記録：出た意思を全部、`ドキュメント\NEMU\will` に残す（決定 075）。ここから、次に作る動き・機能を選ぶ。
//!
//! - `2026-12.jsonl`：月ごと。1 行に意思 1 つ（思っただけ・まだできないことも）。終わり方が決まってから書く
//! - `まとめ.md`：いまの月と前の月の記録を数えたもの。先頭が「次に作るもの」の候補
//!
//! 書くのはネムの気持ちとしたことだけで、使う人のことばは入れない。外には送らない。

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};

use chrono::{NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::core::{Outcome, Will};
use super::kinds::{self, Act};

/// 残しておく月の数
const MONTHS: usize = 12;
/// まとめで数える月の数（いまの月と、その前）
const SUMMED: usize = 2;
pub const SUMMARY: &str = "まとめ.md";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Line {
    /// したいことの名前（一覧が変わっても読めるように、書いたときのもの）
    name: String,
    /// 体で見せる動き・機能が、もうあるか
    can: bool,
    #[serde(flatten)]
    will: Will,
}

impl Line {
    fn new(will: &Will) -> Self {
        let kind = kinds::find(&will.kind);
        Self { name: kind.map_or(will.kind.clone(), |k| k.name.into()), can: kind.is_some_and(|k| k.act != Act::NotYet), will: will.clone() }
    }
}

/// 記録のファイル（古い月から）
fn files(dir: &Path) -> Vec<PathBuf> {
    let mut all: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jsonl")).collect();
    all.sort();
    all
}

/// 意思を書き足す
pub fn append(dir: &Path, wills: &[Will]) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut months: BTreeMap<String, String> = BTreeMap::new();
    for will in wills {
        let text = months.entry(will.at.format("%Y-%m").to_string()).or_default();
        text.push_str(&serde_json::to_string(&Line::new(will))?);
        text.push('\n');
    }
    for (month, text) in months {
        let path = dir.join(format!("{month}.jsonl"));
        let new = !path.exists();
        std::fs::OpenOptions::new().create(true).append(true).open(path)?.write_all(text.as_bytes())?;
        if new {
            let all = files(dir);
            for old in &all[..all.len().saturating_sub(MONTHS)] {
                std::fs::remove_file(old)?;
            }
        }
    }
    Ok(())
}

/// 最近の `months` か月分を読む。読めない行（書きかけ・手で直したもの）は飛ばす
fn read(dir: &Path, months: usize) -> Vec<Line> {
    let all = files(dir);
    all[all.len().saturating_sub(months)..].iter().filter_map(|p| std::fs::read_to_string(p).ok()).flat_map(|t| t.lines().filter_map(|l| serde_json::from_str(l).ok()).collect::<Vec<_>>()).collect()
}

/// `drop` に当てはまる意思を、記録から消す
pub fn scrub(dir: &Path, drop: impl Fn(&Will) -> bool) -> std::io::Result<()> {
    for path in files(dir) {
        let text = std::fs::read_to_string(&path)?;
        let kept: String = text.lines().filter(|l| serde_json::from_str::<Line>(l).is_ok_and(|l| !drop(&l.will))).flat_map(|l| [l, "\n"]).collect();
        if kept.len() != text.len() {
            crate::folder::write_atomic(&path, kept.as_bytes())?;
        }
    }
    // まとめにも残っているかもしれないので、作り直す
    if dir.join(SUMMARY).exists() {
        summarize(dir)?;
    }
    Ok(())
}

/// `まとめ.md` を書き直す
pub fn summarize(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    crate::folder::write_atomic(&dir.join(SUMMARY), summary(&read(dir, SUMMED)).as_bytes())
}

/// 多い順に、上から `n` 個
fn top<'a>(all: impl Iterator<Item = &'a str>, n: usize) -> Vec<(&'a str, usize)> {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for x in all {
        *counts.entry(x).or_default() += 1;
    }
    let mut counts: Vec<_> = counts.into_iter().collect();
    counts.sort_by_key(|c| std::cmp::Reverse(c.1));
    counts.truncate(n);
    counts
}

fn time_of(at: NaiveDateTime) -> &'static str {
    match at.hour() {
        5..=11 => "朝",
        12..=16 => "昼",
        17..=21 => "夕方から夜",
        _ => "夜ふけ",
    }
}

fn summary(lines: &[Line]) -> String {
    let mut out = String::from("# ネムの意思のまとめ\n\nこのファイルは自動で書き直される。もとの記録は、同じフォルダの `.jsonl`。\n");
    let (Some(first), Some(last)) = (lines.first(), lines.last()) else {
        return out + "\nまだ記録がありません。\n";
    };
    out += &format!("\n- 期間：{} 〜 {}\n- 意思：{} 個\n", first.will.at.format("%Y-%m-%d %H:%M"), last.will.at.format("%Y-%m-%d %H:%M"), lines.len());

    // したさ：回数だけだと、弱い思いつきが並ぶので、そのときの足りなさを足し合わせる
    let mut wants: BTreeMap<&str, Vec<&Line>> = BTreeMap::new();
    for line in lines {
        wants.entry(&line.name).or_default().push(line);
    }
    let much = |all: &[&Line]| all.iter().map(|l| l.will.need.1).sum::<f64>();
    let mut wants: Vec<_> = wants.into_iter().collect();
    wants.sort_by(|a, b| much(&b.1).total_cmp(&much(&a.1)));

    out += "\n## 次に作るもの（したいのに、まだできないこと。したさの大きい順）\n\n| したいこと | 回数 | したさの合計 | もとの気持ち | 多い時間 | 多い気分 | ことばの例 |\n|---|---|---|---|---|---|---|\n";
    // いまの一覧で、もうできるようになったものは出さない
    let still = |l: &Line| kinds::find(&l.will.kind).map_or(!l.can, |k| k.act == Act::NotYet);
    for (name, all) in wants.iter().filter(|(_, all)| still(all[all.len() - 1])) {
        let most = |of: &dyn Fn(&Line) -> &str| top(all.iter().map(|l| of(l)), 1).first().map_or(String::new(), |t| t.0.to_string());
        out += &format!(
            "| {name} | {} | {:.1} | {} | {} | {} | {} |\n",
            all.len(),
            much(all),
            most(&|l| &l.will.need.0),
            most(&|l| time_of(l.will.at)),
            most(&|l| &l.will.mood),
            most(&|l| &l.will.words)
        );
    }

    out += "\n## できること\n\n| したいこと | 回数 | した | 途中で止まった | 始められなかった | 思っただけ・やめた |\n|---|---|---|---|---|---|\n";
    for (name, all) in wants.iter().filter(|(_, all)| !still(all[all.len() - 1])) {
        let n = |of: &[Outcome]| all.iter().filter(|l| of.contains(&l.will.outcome)).count();
        out += &format!("| {name} | {} | {} | {} | {} | {} |\n", all.len(), n(&[Outcome::Done]), n(&[Outcome::Stopped]), n(&[Outcome::Never]), n(&[Outcome::Thought, Outcome::Dropped, Outcome::NotYet]));
    }

    for (title, of) in [("気分", (|l: &Line| l.will.mood.as_str()) as fn(&Line) -> &str), ("もとの気持ち", |l| l.will.need.0.as_str()), ("理由", |l| l.will.why.as_str())] {
        out += &format!("\n## {title}\n\n");
        for (name, n) in top(lines.iter().map(of), 10) {
            out += &format!("- {name}：{n} 回（{}%）\n", (n * 100 + lines.len() / 2) / lines.len());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::core::{Scene, Strength};
    use super::*;

    fn will(id: u64, month: u32, kind: &str, outcome: Outcome, lack: f64) -> Will {
        Will {
            id,
            at: chrono::NaiveDate::from_ymd_opt(2026, month, 26).unwrap().and_hms_opt(23, 0, 0).unwrap(),
            kind: kind.into(),
            words: format!("{kind}したい"),
            strength: Strength::Want,
            why: "刺激がほしかったから".into(),
            outcome,
            again: false,
            say: false,
            need: ("刺激がほしい".into(), lack),
            mood: "だるい".into(),
            scene: Some(Scene::Alone),
        }
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-will-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn every_will_is_kept_and_the_missing_things_come_first() {
        let dir = folder("log");
        append(&dir, &[will(1, 11, "game", Outcome::NotYet, 0.9), will(2, 12, "dance", Outcome::Done, 0.5)]).unwrap();
        append(&dir, &[will(3, 12, "eat", Outcome::NotYet, 0.3), will(4, 12, "eat", Outcome::NotYet, 0.3), will(5, 12, "dance", Outcome::Thought, 0.4)]).unwrap();
        assert_eq!(files(&dir).len(), 2);
        // 書きかけの行があっても、ほかは読める
        std::fs::OpenOptions::new().append(true).open(dir.join("2026-12.jsonl")).unwrap().write_all("{\"at\":".as_bytes()).unwrap();
        assert_eq!(read(&dir, 9).iter().map(|l| l.will.id).collect::<Vec<_>>(), [1, 2, 3, 4, 5]);
        summarize(&dir).unwrap();
        let text = std::fs::read_to_string(dir.join(SUMMARY)).unwrap();
        // 回数より、したさの大きいものが先。できることは、別の表に出る
        let at = |x: &str| text.find(x).unwrap();
        assert!(at("ゲームをする | 1 | 0.9 | 刺激がほしい | 夜ふけ | だるい") < at("なにか食べる | 2 | 0.6"));
        assert!(at("## できること") < at("| 踊る | 2 | 1 | 0 | 0 | 1 |"));
        scrub(&dir, |w| w.kind == "eat").unwrap();
        assert_eq!(read(&dir, 9).len(), 3);
        assert!(!std::fs::read_to_string(dir.join(SUMMARY)).unwrap().contains("なにか食べる"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_year_is_kept_and_an_empty_log_is_fine() {
        assert!(summary(&[]).contains("まだ記録がありません"));
        let dir = folder("year");
        for year in [2025, 2026] {
            for month in 1..=12 {
                let mut w = will(1, month, "eat", Outcome::NotYet, 0.3);
                w.at = chrono::NaiveDate::from_ymd_opt(year, month, 1).unwrap().and_hms_opt(1, 0, 0).unwrap();
                append(&dir, &[w]).unwrap();
            }
        }
        let names: Vec<_> = files(&dir).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!((names.len(), names[0].as_str()), (MONTHS, "2026-01.jsonl"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
