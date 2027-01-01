//! 意思の記録：出た意思を全部、`ドキュメント\NEMU\will` に残す（決定 075）。ここから、次に作る動き・機能を選ぶ。
//!
//! - `2026-12.jsonl`：月ごと。1 行に意思 1 つ（思っただけ・まだできないことも）。終わり方が決まってから書く
//! - `まとめ.md`：いまの月と前の月の記録を数えたもの。先頭が「次に作るもの」の候補
//!
//! 書くのはネムの気持ちとしたことだけで、使う人のことばは入れない。外には送らない。

use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{RecvTimeoutError, Sender};
use std::time::{Duration, Instant};

use chrono::{NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use super::core::{about_day, Outcome, Will};
use super::kinds::{self, Act};

/// 残しておく月の数
const MONTHS: usize = 12;
/// まとめで数える月の数（いまの月と、その前）
const SUMMED: usize = 2;
/// 仕事がなくても、書きそこねたもの・まとめを見る間隔と、まとめを書き直す間隔
const EVERY: Duration = Duration::from_secs(60);
const SUMMARY_EVERY: Duration = Duration::from_secs(30 * 60);
/// 書けないあいだ、持っておく意思の数
const WAITING: usize = 5000;
const SUMMARY: &str = "まとめ.md";
const STORY: &str = "このごろのネム.md";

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

/// 記録のファイル（`2026-12.jsonl` の形だけ。古い月から）
fn files(dir: &Path) -> Vec<PathBuf> {
    let ours = |p: &PathBuf| {
        let name = p.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_suffix(".jsonl"));
        name.is_some_and(|n| n.len() == 7 && n.bytes().enumerate().all(|(i, c)| if i == 4 { c == b'-' } else { c.is_ascii_digit() }))
    };
    let mut all: Vec<PathBuf> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path()).filter(ours).collect();
    all.sort();
    all
}

/// ファイルの行。途中で切れて文字が壊れていても、ほかの行は読む
fn lines(path: &Path) -> std::io::Result<Vec<Line>> {
    let bytes = std::fs::read(path)?;
    Ok(bytes.split(|b| *b == b'\n').filter_map(|l| serde_json::from_slice(l).ok()).collect())
}

/// 意思を書き足す。書けたものは `wills` から除く（失敗したら、残りをあとでもう一度書く）
fn append(dir: &Path, wills: &mut Vec<Will>) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    while let Some(first) = wills.first() {
        let month = first.at.format("%Y-%m").to_string();
        let n = wills.iter().take_while(|w| w.at.format("%Y-%m").to_string() == month).count();
        let path = dir.join(format!("{month}.jsonl"));
        let new = !path.exists();
        let mut file = std::fs::OpenOptions::new().create(true).read(true).append(true).open(path)?;
        let before = file.metadata()?.len();
        let mut text = String::new();
        // 前に途中で切れた行があれば、つながらないように改行を足す
        if before > 0 {
            let mut end = [0];
            file.seek(SeekFrom::End(-1))?;
            file.read_exact(&mut end)?;
            if end != *b"\n" {
                text.push('\n');
            }
        }
        for will in &wills[..n] {
            text.push_str(&serde_json::to_string(&Line::new(will))?);
            text.push('\n');
        }
        if let Err(e) = file.write_all(text.as_bytes()) {
            let _ = file.set_len(before);
            return Err(e);
        }
        wills.drain(..n);
        if new {
            let all = files(dir);
            for old in &all[..all.len().saturating_sub(MONTHS)] {
                if let Err(e) = std::fs::remove_file(old) {
                    eprintln!("古い意思の記録を消せなかった: {e}");
                }
            }
        }
    }
    Ok(())
}

/// 最近の `months` か月分を読む。読めない行（書きかけ・手で直したもの）は飛ばす
fn read(dir: &Path, months: usize) -> std::io::Result<Vec<Line>> {
    let all = files(dir);
    let mut out = Vec::new();
    for path in &all[all.len().saturating_sub(months)..] {
        out.extend(lines(path)?);
    }
    Ok(out)
}

/// 記録に書いた、最後の意思の番号
pub fn last_id(dir: &Path) -> u64 {
    files(dir).last().and_then(|p| lines(p).ok()).into_iter().flatten().map(|l| l.will.id).max().unwrap_or(0)
}

/// 「忘れて」で消す意思：ことば・理由に `words` が入っているか、`topics` の出来事をもとにしている
#[derive(Debug, Clone)]
struct Gone {
    words: Vec<String>,
    topics: Vec<&'static str>,
}

impl Gone {
    fn has(&self, w: &Will) -> bool {
        self.words.iter().any(|x| w.words.contains(x.as_str()) || w.why.contains(x.as_str())) || about_day(w, &self.topics)
    }
}

/// 当てはまる意思を、記録とまとめから消す。1 つのファイルで失敗しても、ほかは続ける
fn scrub(dir: &Path, gone: &Gone) -> std::io::Result<()> {
    let mut failed = None;
    for path in files(dir) {
        let done = lines(&path).and_then(|all| {
            if !all.iter().any(|l| gone.has(&l.will)) {
                return Ok(());
            }
            let mut text = String::new();
            for line in all.iter().filter(|l| !gone.has(&l.will)) {
                text.push_str(&serde_json::to_string(line)?);
                text.push('\n');
            }
            crate::folder::write_atomic(&path, text.as_bytes())
        });
        failed = done.err().or(failed);
    }
    if dir.join(SUMMARY).exists() {
        failed = summarize(dir).err().or(failed);
    }
    failed.map_or(Ok(()), Err)
}

/// 書く人への頼み
enum Job {
    Add(Vec<Will>),
    Scrub(Gone),
    /// 「このごろのネム.md」の、新しい中身
    Story(String),
    /// まとめを書き直して、うまくいったかを返す
    Summarize(Sender<Result<(), String>>),
}

/// ファイルの読み書きは、この 1 つのスレッドだけでする（ネムの状態の鍵を持ったまま、ディスクを待たない）
#[derive(Clone)]
pub struct Writer(Sender<Job>);

impl Writer {
    pub fn start(dir: PathBuf) -> Self {
        let (tx, jobs) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut desk = Desk { dir, waiting: Vec::new(), gone: Vec::new(), story: None, unsummed: true, summed: None };
            loop {
                match jobs.recv_timeout(EVERY) {
                    Ok(job) => desk.take(job),
                    Err(RecvTimeoutError::Timeout) => desk.work(),
                    Err(RecvTimeoutError::Disconnected) => break,
                }
            }
        });
        Self(tx)
    }

    pub fn add(&self, wills: Vec<Will>) {
        let _ = self.0.send(Job::Add(wills));
    }

    pub fn scrub(&self, words: Vec<String>, topics: Vec<&'static str>) {
        let _ = self.0.send(Job::Scrub(Gone { words, topics }));
    }

    pub fn story(&self, page: String) {
        let _ = self.0.send(Job::Story(page));
    }

    /// まとめを書き直して待つ
    pub fn summarize(&self) -> Result<(), String> {
        let (tx, done) = std::sync::mpsc::channel();
        let _ = self.0.send(Job::Summarize(tx));
        done.recv_timeout(Duration::from_secs(20)).map_err(|_| "まとめに時間がかかっています。少し待って、もう一度押してください".to_string())?
    }
}

/// 書く人の机：まだ書けていないものを持っておき、書けるまでやり直す
struct Desk {
    dir: PathBuf,
    waiting: Vec<Will>,
    gone: Vec<Gone>,
    story: Option<String>,
    unsummed: bool,
    summed: Option<Instant>,
}

impl Desk {
    fn take(&mut self, job: Job) {
        match job {
            Job::Add(wills) => {
                self.waiting.extend(wills);
                let over = self.waiting.len().saturating_sub(WAITING);
                self.waiting.drain(..over);
                self.work();
            }
            Job::Scrub(gone) => {
                self.waiting.retain(|w| !gone.has(w));
                self.gone.push(gone);
                self.work();
            }
            Job::Story(page) => {
                self.story = Some(page);
                self.work();
            }
            Job::Summarize(done) => {
                let _ = done.send(self.write().and_then(|()| self.summarize()).map_err(|e| format!("記録を書けなかった: {e}")));
            }
        }
    }

    fn write(&mut self) -> std::io::Result<()> {
        // 消すほうが先。消しそこねたものは、消せるまで覚えておく
        while let Some(gone) = self.gone.first() {
            scrub(&self.dir, gone)?;
            self.gone.remove(0);
        }
        if !self.waiting.is_empty() {
            append(&self.dir, &mut self.waiting)?;
            self.unsummed = true;
        }
        if let Some(page) = &self.story {
            std::fs::create_dir_all(&self.dir)?;
            crate::folder::write_atomic(&self.dir.join(STORY), page.as_bytes())?;
            self.story = None;
        }
        Ok(())
    }

    fn summarize(&mut self) -> std::io::Result<()> {
        self.summed = Some(Instant::now());
        summarize(&self.dir)?;
        self.unsummed = false;
        Ok(())
    }

    fn work(&mut self) {
        let mut done = self.write();
        if done.is_ok() && self.unsummed && self.summed.is_none_or(|t| t.elapsed() >= SUMMARY_EVERY) {
            done = self.summarize();
        }
        if let Err(e) = done {
            eprintln!("ネムの意思の記録を書けなかった（あとでやり直す）: {e}");
        }
    }
}

/// `まとめ.md` を書き直す
fn summarize(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    crate::folder::write_atomic(&dir.join(SUMMARY), summary(&read(dir, SUMMED)?).as_bytes())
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
    let slips: Vec<&Line> = lines.iter().filter(|l| !l.will.cause.is_empty()).collect();
    if !slips.is_empty() {
        out += "\n## ネムも気づいていない、本当の原因\n\n| 本当の原因 | 回数 | 多いこと | ネムが言った理由 |\n|---|---|---|---|\n";
        for (cause, n) in top(slips.iter().map(|l| l.will.cause.as_str()), 10) {
            let most = |of: &dyn Fn(&Line) -> &str| top(slips.iter().filter(|l| l.will.cause == cause).map(|l| of(l)), 1)[0].0.to_string();
            out += &format!("| {cause} | {n} | {} | {} |\n", most(&|l| &l.name), most(&|l| &l.will.why));
        }
    }
    out
}

#[cfg(test)]
pub mod tests {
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
            cause: String::new(),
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
        append(&dir, &mut vec![will(1, 11, "game", Outcome::NotYet, 0.9), will(2, 12, "dance", Outcome::Done, 0.5)]).unwrap();
        append(&dir, &mut vec![will(3, 12, "eat", Outcome::NotYet, 0.3), will(4, 12, "eat", Outcome::NotYet, 0.3), will(5, 12, "dance", Outcome::Thought, 0.4)]).unwrap();
        assert_eq!(files(&dir).len(), 2);
        // 書きかけの行があっても、ほかは読める
        std::fs::OpenOptions::new().append(true).open(dir.join("2026-12.jsonl")).unwrap().write_all("{\"at\":".as_bytes()).unwrap();
        assert_eq!(read(&dir, 9).unwrap().iter().map(|l| l.will.id).collect::<Vec<_>>(), [1, 2, 3, 4, 5]);
        summarize(&dir).unwrap();
        let text = std::fs::read_to_string(dir.join(SUMMARY)).unwrap();
        // 回数より、したさの大きいものが先。できることは、別の表に出る
        let at = |x: &str| text.find(x).unwrap();
        assert!(at("ゲームをする | 1 | 0.9 | 刺激がほしい | 夜ふけ | だるい") < at("なにか食べる | 2 | 0.6"));
        assert!(at("## できること") < at("| 踊る | 2 | 1 | 0 | 0 | 1 |"));
        // 書きかけの行につなげて書かない。使う人が置いた写しは数えない
        std::fs::copy(dir.join("2026-12.jsonl"), dir.join("2026-12 - コピー.jsonl")).unwrap();
        append(&dir, &mut vec![will(6, 12, "eat", Outcome::Thought, 0.3)]).unwrap();
        assert_eq!((read(&dir, 9).unwrap().len(), last_id(&dir)), (6, 6));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_was_forgotten_goes_from_the_log_and_the_summary() {
        let dir = folder("gone");
        let because = |id, why: &str| Will { why: why.into(), ..will(id, 12, "game", Outcome::NotYet, 0.5) };
        let mut all = vec![because(1, "昨日のガチャを思い出したから"), because(2, "刺激がほしかったから"), because(3, "刺激がほしかったから。取り返したいし"), because(4, "音が消えた夜を思い出したから")];
        append(&dir, &mut all).unwrap();
        assert!(all.is_empty());
        summarize(&dir).unwrap();
        // 読めないものがあっても、ほかの月は消し、失敗は伝える
        std::fs::create_dir(dir.join("2026-01.jsonl")).unwrap();
        let mut desk = Desk { dir: dir.clone(), waiting: Vec::new(), gone: Vec::new(), story: None, unsummed: false, summed: None };
        desk.take(Job::Scrub(Gone { words: Vec::new(), topics: vec!["ガチャ"] }));
        assert_eq!(lines(&dir.join("2026-12.jsonl")).unwrap().iter().map(|l| l.will.id).collect::<Vec<_>>(), [2, 4]);
        assert_eq!(desk.gone.len(), 1);
        std::fs::remove_dir(dir.join("2026-01.jsonl")).unwrap();
        desk.work();
        assert!(desk.gone.is_empty());
        desk.take(Job::Scrub(Gone { words: vec!["音が消えた".into()], topics: Vec::new() }));
        let text = std::fs::read_to_string(dir.join(SUMMARY)).unwrap();
        assert!(text.contains("意思：1 個") && !text.contains("ガチャを思い出した") && !text.contains("音が消えた"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn what_could_not_be_written_is_written_later_once() {
        let dir = folder("later");
        std::fs::write(&dir, "じゃま").unwrap();
        let mut desk = Desk { dir: dir.clone(), waiting: Vec::new(), gone: Vec::new(), story: None, unsummed: false, summed: None };
        desk.take(Job::Add(vec![will(1, 11, "eat", Outcome::NotYet, 0.3), will(2, 12, "eat", Outcome::NotYet, 0.3)]));
        assert_eq!(desk.waiting.len(), 2);
        std::fs::remove_file(&dir).unwrap();
        desk.take(Job::Add(vec![will(3, 12, "eat", Outcome::NotYet, 0.3)]));
        desk.work();
        assert_eq!(read(&dir, 9).unwrap().iter().map(|l| l.will.id).collect::<Vec<_>>(), [1, 2, 3]);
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
                append(&dir, &mut vec![w]).unwrap();
            }
        }
        let names: Vec<_> = files(&dir).iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!((names.len(), names[0].as_str()), (MONTHS, "2026-01.jsonl"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// 1 週間分を書き出す（`tests.rs` の `write_a_week`）
    pub fn write_week(dir: &Path, mut wills: Vec<Will>) {
        append(dir, &mut wills).unwrap();
        summarize(dir).unwrap();
    }
}
