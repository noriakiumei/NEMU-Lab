//! ネムの「一番小さな脳」の試し（決定 113）。出来事と判例（迷って選んだこと）を点と線で残し、2 つ先までたどって
//! 思い出し、夜に判例を直し、薄れさせ、「忘れて」で消し、前の脳に戻す。
//! - いまの記憶（`memory/`・日記・箱庭）にはつながない。AI は呼ばない。時計を読まず、日付は外から渡す
//! - 1 人に 1 つのフォルダ：印（`印.json`）、起きたことの記録（`記録.jsonl`。これがもと）、
//!   点と線（`点と線.json`。記録から作り直せる）、保存点（`保存点/`）
//! - 開くときと書く前に印を見て、頼まれた持ち主と違えば 1 文字も書かない

// まだいまのネムにつないでいないので、アプリから呼ぶのは `trial` だけ
#![allow(dead_code, unused_imports)]

use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

mod graph;
mod model;
pub mod trial;

pub use graph::{Graph, Hit, Memory};
pub use model::{Case, Content, Entry, Event, Fix, Op, Source, Tags};

const MARK: &str = "印.json";
const LOG: &str = "記録.jsonl";
const GRAPH: &str = "点と線.json";
const SAVES: &str = "保存点";
const VERSION: u32 = 1;

/// どの脳の記憶かの印
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mark {
    #[serde(rename = "持ち主")]
    pub owner: String,
    #[serde(rename = "名前")]
    pub name: String,
    /// 本体か写しか
    #[serde(rename = "本体")]
    pub original: bool,
    #[serde(rename = "形の版")]
    pub version: u32,
    /// 世界の 1 日目の年齢。脳を作るときに外から渡す
    #[serde(rename = "1日目の年齢")]
    pub start_age: u32,
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    #[serde(rename = "印")]
    mark: Mark,
    #[serde(rename = "記録")]
    log: Vec<Entry>,
}

/// 夜のふり返りの結果
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Night {
    /// 判例を直した
    Fixed,
    /// 判例は変えず、根拠だけを足した
    EvidenceOnly,
    /// 答えが使えないので、何も変えていない
    Rejected,
}

pub struct Brain {
    dir: PathBuf,
    owner: String,
    start_age: u32,
    log: Vec<Entry>,
    graph: Graph,
}

impl Brain {
    /// 空のフォルダに、新しい脳を作る
    pub fn create(dir: &Path, owner: &str, name: &str, start_age: u32) -> Result<Brain, String> {
        if owner.is_empty() {
            return Err("持ち主の番号が空".into());
        }
        if fs::read_dir(dir).is_ok_and(|mut d| d.next().is_some()) {
            return Err("空でないフォルダには、脳を作らない".into());
        }
        fs::create_dir_all(dir.join(SAVES)).map_err(io)?;
        write_json(&dir.join(MARK), &Mark { owner: owner.into(), name: name.into(), original: true, version: VERSION, start_age })?;
        write(&dir.join(LOG), b"")?;
        Brain::open(dir, owner)
    }

    pub fn open(dir: &Path, owner: &str) -> Result<Brain, String> {
        let start_age = check_mark(dir, owner)?.start_age;
        let bytes = fs::read(dir.join(LOG)).map_err(|e| format!("記録を読めない: {e}"))?;
        // 書いている途中で落ちると、最後の行だけが途中（文字の途中も）で切れる。その行は捨てる
        let end = bytes.iter().rposition(|&b| b == b'\n').map_or(0, |i| i + 1);
        let whole = std::str::from_utf8(&bytes[..end]).map_err(|e| format!("記録が壊れている: {e}"))?;
        let log = whole.lines().map(|l| serde_json::from_str::<Entry>(l).map_err(|e| format!("記録が壊れている: {e}"))).collect::<Result<Vec<_>, _>>()?;
        if end != bytes.len() {
            write(&dir.join(LOG), whole.as_bytes())?;
        }
        Ok(Brain { dir: dir.to_path_buf(), owner: owner.into(), graph: Graph::replay(&log, start_age), start_age, log })
    }

    pub fn graph(&self) -> &Graph {
        &self.graph
    }

    pub fn log(&self) -> &[Entry] {
        &self.log
    }

    fn append(&mut self, ops: Vec<Op>) -> Result<(), String> {
        check_mark(&self.dir, &self.owner)?;
        let first = self.log.last().map_or(0, |e| e.seq) + 1;
        let mut text = String::new();
        let mut added = Vec::new();
        for (seq, op) in (first..).zip(ops) {
            let entry = Entry { seq, op };
            text.push_str(&serde_json::to_string(&entry).map_err(|e| e.to_string())?);
            text.push('\n');
            added.push(entry);
        }
        let mut file = fs::OpenOptions::new().append(true).open(self.dir.join(LOG)).map_err(io)?;
        let length = file.metadata().map_err(io)?.len();
        if let Err(e) = file.write_all(text.as_bytes()).and_then(|_| file.sync_data()) {
            // 半端な行を残すと、次に足した行とつながって開けなくなる
            // 足すために開いたファイルは Windows では切り詰められないので、開き直す
            drop(file);
            let _ = fs::OpenOptions::new().write(true).open(self.dir.join(LOG)).and_then(|f| f.set_len(length));
            return Err(io(e));
        }
        self.log.extend(added);
        self.graph = Graph::replay(&self.log, self.start_age);
        Ok(())
    }

    /// 出来事と判例を残す。同じ番号（忘れた番号も）は、残さない
    pub fn remember(&mut self, ops: Vec<Op>) -> Result<(), String> {
        let mut taken: std::collections::HashSet<&str> = self.log.iter().flat_map(|e| ids_of(&e.op)).collect();
        for op in &ops {
            let id = match op {
                Op::Event(e) => &e.id,
                Op::Case(c) => &c.id,
                _ => return Err("残せるのは、出来事と判例".into()),
            };
            if id.is_empty() || !taken.insert(id) {
                return Err(format!("番号が空か、もう使っている: {id}"));
            }
        }
        self.append(ops)
    }

    /// 思い出す。脳は書きかえない
    pub fn recall(&self, cues: &Tags, today: u32, rest: bool) -> Vec<Hit> {
        self.graph.recall(cues, today, rest)
    }

    /// 思い出したものを使った。使った記憶は薄れにくく、線が太くなる
    pub fn used(&mut self, hits: &[Hit], today: u32) -> Result<(), String> {
        let ids: Vec<String> = hits.iter().filter(|h| self.graph.get(&h.id).is_some()).map(|h| h.id.clone()).collect();
        if ids.is_empty() {
            return Ok(());
        }
        self.append(vec![Op::Used { day: today, ids }])
    }

    /// 夜のふり返りで頭脳に渡す文。その日の出来事と関係する判例がなければ None
    pub fn night_question(&self, today: u32) -> Option<String> {
        let events: Vec<&Event> = self.graph.memories().iter().filter_map(|m| match m {
            Memory::Event(e) if e.day == today => Some(e),
            _ => None,
        }).collect();
        let related: Vec<String> = self
            .graph
            .memories()
            .iter()
            .filter_map(|m| match m {
                Memory::Case(c) if events.iter().any(|e| self.graph.related(&e.id, &c.case.id, today)) => {
                    Some(format!("{}：{}（迷い：{}／{}。選んだ：{}。理由：{}）", c.case.id, c.case.scene, c.case.options[0], c.case.options[1], c.case.chosen, c.case.reason))
                }
                _ => None,
            })
            .collect();
        if related.is_empty() {
            return None;
        }
        let events: Vec<String> = events.iter().map(|e| format!("{}：{}", e.id, e.text)).collect();
        Some(format!(
            "今日の出来事を見て、前の判例を直したほうがよければ JSON で 1 つ答えてください。相手にほめられた・いやがられたことだけでは直しません。\n形：{{\"判例\":\"番号\",\"根拠\":[\"出来事の番号\"],\"次に選ぶほう\":\"迷いのどちらか\",\"理由\":\"\",\"当てはまるとき\":\"\"}}\n\n出来事\n{}\n\n判例\n{}",
            events.join("\n"),
            related.join("\n")
        ))
    }

    /// 夜のふり返りの答えを入れる。読めない答え、無い番号、空の根拠、迷いにない選び方は捨てる。
    /// 直せる根拠（印が「知らせ」か、印がなくて見たもので、その判例と関係がある出来事）が 1 つもなければ、
    /// 判例は変えずに根拠だけを足す
    pub fn night_answer(&mut self, today: u32, answer: &str) -> Result<Night, String> {
        check_mark(&self.dir, &self.owner)?;
        let Ok(fix) = serde_json::from_str::<Fix>(answer.trim()) else { return Ok(Night::Rejected) };
        let Some(Memory::Case(case)) = self.graph.get(&fix.case) else { return Ok(Night::Rejected) };
        // 直した根拠になるのは直せる根拠だけ。ほかは足すだけにする（次の晩に、関係があるとみなさないように）
        let (mut usable, mut others) = (Vec::new(), Vec::new());
        for id in &fix.evidence {
            let Some(Memory::Event(e)) = self.graph.get(id).filter(|m| m.day() <= today) else { return Ok(Night::Rejected) };
            let told = match e.content {
                Some(content) => content == Content::News,
                None => e.source == Source::Seen,
            };
            if told && self.graph.related(id, &fix.case, today) { usable.push(id.clone()) } else { others.push(id.clone()) }
        }
        if fix.evidence.is_empty() || !case.case.options.contains(&fix.chosen) || fix.reason.is_empty() || fix.when.is_empty() {
            return Ok(Night::Rejected);
        }
        if usable.is_empty() {
            self.append(vec![Op::Evidence { day: today, case: fix.case, evidence: fix.evidence }])?;
            return Ok(Night::EvidenceOnly);
        }
        let mut ops = Vec::new();
        if !others.is_empty() {
            ops.push(Op::Evidence { day: today, case: fix.case.clone(), evidence: others });
        }
        ops.push(Op::Fix { day: today, fix: Fix { evidence: usable, ..fix } });
        self.append(ops)?;
        Ok(Night::Fixed)
    }

    /// 点と線のファイルを書く（記録から作る）
    pub fn write_graph(&self, today: u32) -> Result<(), String> {
        check_mark(&self.dir, &self.owner)?;
        write_json(&self.dir.join(GRAPH), &self.graph.export(today))
    }

    /// いまの脳を保存点にする
    pub fn save_point(&self, name: &str) -> Result<(), String> {
        let mark = check_mark(&self.dir, &self.owner)?;
        write_json(&self.save_path(name)?, &Snapshot { mark, log: self.log.clone() })
    }

    fn save_path(&self, name: &str) -> Result<PathBuf, String> {
        if name.is_empty() || name.contains(['/', '\\', '.', ':']) {
            return Err("保存点の名前に使えない".into());
        }
        Ok(self.dir.join(SAVES).join(format!("{name}.json")))
    }

    fn save_files(&self) -> Result<Vec<PathBuf>, String> {
        let mut files: Vec<PathBuf> = fs::read_dir(self.dir.join(SAVES)).map_err(io)?.map(|e| e.map(|e| e.path()).map_err(io)).collect::<Result<_, _>>()?;
        files.sort();
        Ok(files)
    }

    /// 保存点に戻す。戻す前の脳も保存点にする（その名前を返す）
    pub fn restore(&mut self, name: &str, today: u32) -> Result<String, String> {
        check_mark(&self.dir, &self.owner)?;
        let snapshot: Snapshot = read_json(&self.save_path(name)?)?;
        if snapshot.mark.owner != self.owner {
            return Err("ほかの人の脳の保存点".into());
        }
        let mut n = 1;
        while self.save_path(&format!("戻す前-{n}"))?.exists() {
            n += 1;
        }
        let before = format!("戻す前-{n}");
        self.save_point(&before)?;
        // 忘れた番号は、戻しても使えないままにする
        let mut log = snapshot.log;
        // 保存点にその番号の記憶が残っていれば、忘れたものとは別（忘れると保存点からも消える）なので、消さない
        let known: std::collections::HashSet<String> = log.iter().flat_map(|e| ids_of(&e.op)).map(String::from).collect();
        let ids: Vec<String> = self.log.iter().filter(|e| matches!(e.op, Op::Forgot { .. })).flat_map(|e| ids_of(&e.op)).filter(|id| !known.contains(*id)).map(String::from).collect();
        if !ids.is_empty() {
            let seq = log.last().map_or(0, |e| e.seq) + 1;
            log.push(Entry { seq, op: Op::Forgot { ids } });
        }
        self.replace_log(log)?;
        self.write_graph(today)?;
        Ok(before)
    }

    fn replace_log(&mut self, log: Vec<Entry>) -> Result<(), String> {
        let mut text = String::new();
        for entry in &log {
            text.push_str(&serde_json::to_string(entry).map_err(|e| e.to_string())?);
            text.push('\n');
        }
        write(&self.dir.join(LOG), text.as_bytes())?;
        self.graph = Graph::replay(&log, self.start_age);
        self.log = log;
        Ok(())
    }

    /// 「忘れて」：`word` を含む出来事と、それだけを根拠にした判例を、記録・点と線・保存点の全部から本当に消す。
    /// 消した番号を返す。途中で落ちたら、もう一度呼ぶ
    pub fn forget(&mut self, word: &str, today: u32) -> Result<Vec<String>, String> {
        check_mark(&self.dir, &self.owner)?;
        let word = word.trim();
        if word.is_empty() {
            return Err("忘れることばが空".into());
        }
        let mut removed = Vec::new();
        for file in self.save_files()? {
            if file.extension().is_some_and(|x| x == "tmp") {
                fs::remove_file(&file).map_err(io)?;
                continue;
            }
            let mut snapshot: Snapshot = read_json(&file)?;
            let (log, ids) = purge(&snapshot.log, word);
            snapshot.log = log;
            removed.extend(ids);
            write_json(&file, &snapshot)?;
            // 保存点の名前にも、ことばを残さない
            if file.file_stem().is_some_and(|n| n.to_string_lossy().contains(word)) {
                let mut n = 1;
                while self.save_path(&format!("保存-{n}"))?.exists() {
                    n += 1;
                }
                fs::rename(&file, self.save_path(&format!("保存-{n}"))?).map_err(io)?;
            }
        }
        for name in [MARK, LOG, GRAPH] {
            let tmp = self.dir.join(format!("{name}.tmp"));
            if tmp.exists() {
                fs::remove_file(tmp).map_err(io)?;
            }
        }
        let (mut log, ids) = purge(&self.log, word);
        removed.extend(ids.iter().cloned());
        if !ids.is_empty() {
            let seq = self.log.last().map_or(0, |e| e.seq) + 1;
            log.push(Entry { seq, op: Op::Forgot { ids } });
        }
        self.replace_log(log)?;
        self.write_graph(today)?;
        removed.sort();
        removed.dedup();
        Ok(removed)
    }
}

/// その操作が出している番号
fn ids_of(op: &Op) -> Vec<&str> {
    match op {
        Op::Event(e) => vec![&e.id],
        Op::Case(c) => vec![&c.id],
        Op::Forgot { ids } => ids.iter().map(String::as_str).collect(),
        _ => Vec::new(),
    }
}

/// 人が書いた中身（文・点の名前・判例の文）に `word` があるか。番号や「見た」などの決まった値は見ない
fn mentions(texts: &[&str], tags: Option<&Tags>, word: &str) -> bool {
    texts.iter().any(|t| t.contains(word)) || tags.is_some_and(|t| t.points().any(|(_, name)| name.contains(word)))
}

/// 記録から `word` のことを抜く。残りの記録と、消えた出来事・判例の番号を返す
fn purge(log: &[Entry], word: &str) -> (Vec<Entry>, Vec<String>) {
    use std::collections::{BTreeMap, BTreeSet};
    let mut gone: BTreeSet<String> = log.iter().filter_map(|e| match &e.op {
        Op::Event(ev) if mentions(&[&ev.text], Some(&ev.tags), word) => Some(ev.id.clone()),
        _ => None,
    }).collect();
    // 判例の根拠（もとの出来事と、あとから足した根拠）が全部消えるなら、判例も消す
    let mut grounds: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for e in log {
        let (case, ids) = match &e.op {
            Op::Case(c) => (c.id.as_str(), &c.sources),
            Op::Fix { fix, .. } => (fix.case.as_str(), &fix.evidence),
            Op::Evidence { case, evidence, .. } => (case.as_str(), evidence),
            _ => continue,
        };
        grounds.entry(case).or_default().extend(ids.iter().map(String::as_str));
    }
    let cases: Vec<String> = log.iter().filter_map(|e| match &e.op {
        Op::Case(c) => {
            let all = grounds.get(c.id.as_str()).map(Vec::as_slice).unwrap_or_default();
            (mentions(&[&c.scene, &c.options[0], &c.options[1], &c.chosen, &c.reason, &c.when], Some(&c.tags), word) || (!all.is_empty() && all.iter().all(|id| gone.contains(*id)))).then(|| c.id.clone())
        }
        _ => None,
    }).collect();
    gone.extend(cases);
    let keep = |ids: &[String]| -> Vec<String> { ids.iter().filter(|id| !gone.contains(*id)).cloned().collect() };
    let rest = log
        .iter()
        .filter_map(|entry| {
            let op = match &entry.op {
                Op::Event(e) => (!gone.contains(&e.id)).then(|| entry.op.clone())?,
                Op::Case(c) => (!gone.contains(&c.id)).then(|| Op::Case(Case { sources: keep(&c.sources), ..c.clone() }))?,
                Op::Fix { day, fix } => {
                    let fix = Fix { evidence: keep(&fix.evidence), ..fix.clone() };
                    (!gone.contains(&fix.case) && !fix.evidence.is_empty() && !mentions(&[&fix.chosen, &fix.reason, &fix.when], None, word)).then_some(Op::Fix { day: *day, fix })?
                }
                Op::Evidence { day, case, evidence } => {
                    let evidence = keep(evidence);
                    (!gone.contains(case) && !evidence.is_empty()).then(|| Op::Evidence { day: *day, case: case.clone(), evidence })?
                }
                Op::Used { day, ids } => {
                    let ids = keep(ids);
                    (!ids.is_empty()).then_some(Op::Used { day: *day, ids })?
                }
                Op::Forgot { .. } => entry.op.clone(),
            };
            Some(Entry { seq: entry.seq, op })
        })
        .collect();
    (rest, gone.into_iter().collect())
}

fn check_mark(dir: &Path, owner: &str) -> Result<Mark, String> {
    let mark: Mark = read_json(&dir.join(MARK)).map_err(|e| format!("印を読めないので、止める（{e}）"))?;
    if mark.owner != owner {
        return Err("ほかの持ち主の脳なので、止める".into());
    }
    if mark.version != VERSION {
        return Err("知らない版の脳なので、止める".into());
    }
    Ok(mark)
}

fn io(e: std::io::Error) -> String {
    format!("脳のファイル: {e}")
}

/// 同じフォルダの一時ファイルに書き終えてから置き換える
fn write(path: &Path, contents: &[u8]) -> Result<(), String> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(".tmp");
    let temp = PathBuf::from(temp);
    fs::File::create(&temp)
        .and_then(|mut f| f.write_all(contents).and_then(|_| f.sync_all()))
        .and_then(|_| fs::rename(&temp, path))
        .map_err(io)
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    write(path, &serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Result<T, String> {
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests;
