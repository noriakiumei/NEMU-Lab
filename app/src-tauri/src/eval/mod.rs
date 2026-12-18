//! 頼んだことをやり遂げるかの eval（#359）。学校の課題などを NEMU. に頼み、最後までやれたかを採点する。
//!
//! 回し方（くわしくは `docs/evals.md`）：`app/src-tauri` で
//! `cargo test --lib eval::run -- --ignored --nocapture`
//!
//! - ケースは `app/evals/cases/*.json`、使う人のファイルの代わりは `app/evals/fixtures/<名前>/`、
//!   AI に見せない採点用のテストは `app/evals/hidden/<名前>/`
//! - ケースごとに、このテストの実行ファイルを `eval::one` として起動し直し、別の NEMU. 専用フォルダ
//!   （記憶・作業フォルダ）で、チャットと同じ頭脳を画面なしで動かす（`chat/eval.rs`）。使う人の記憶は使わない
//! - 採点は、決まったことを機械で（`check.rs`）、中身と使い心地を採点役の AI で（`judge.rs`）
//! - 結果は `app/evals/runs/<時刻>-<頭脳>/` に全部残し、表を `app/evals/results/` にも置く（前の回と比べる。`report.rs`）
//!
//! 環境変数：NEMU_EVAL_BRAIN（claude か codex。既定 claude）、NEMU_EVAL_CASES（id をカンマ区切り。既定は全部）、
//! NEMU_EVAL_JOBS（同時に動かす数。既定 3）、NEMU_EVAL_MODEL・NEMU_EVAL_EFFORT（頭脳のモデルとエフォート。なければチャットと同じ既定）、
//! NEMU_EVAL_JUDGE_MODEL（採点役のモデル。既定 sonnet）、NEMU_EVAL_JUDGE_VOTES（採点の多数決の回数。既定 3）、NEMU_EVAL_TAG（結果の名前に付ける言葉）、
//! NEMU_EVAL_REGRADE（前の回のフォルダ。動かし直さずに採点だけし直す）

mod check;
mod judge;
mod report;

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::cli::{Brain, Setup};

/// 1つのケース（`app/evals/cases/<id>.json`）
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Case {
    pub id: String,
    /// 分類（レポート・数学・プログラミングなど）
    pub category: String,
    /// 一覧に出す短い説明
    pub title: String,
    /// 使う人のファイルの代わり（`app/evals/fixtures/<名前>/`）。`{files}` の場所にコピーする
    #[serde(default)]
    pub fixtures: Option<String>,
    /// 使う人のことば。順に送る。`{files}` は使う人のファイルのフォルダに置きかえる
    pub turns: Vec<Turn>,
    /// NEMU. が使う人の答えを待っていたら、こう答える（1つの頼みにつき 2 回まで）
    #[serde(default = "default_if_asked")]
    pub if_asked: String,
    /// 機械で確かめること
    #[serde(default)]
    pub checks: Vec<check::Check>,
    /// 採点役の AI に見てもらうこと（ケースごと）
    #[serde(default)]
    pub rubric: Vec<String>,
    /// 聞き返すのが正しい頼み（あいまいな頼み）
    #[serde(default)]
    pub expect_question: bool,
    /// 動かすのに要るもの（python・windows）。なければ飛ばす
    #[serde(default)]
    pub needs: Vec<String>,
    /// このケースの時間の上限（秒）。既定 900
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Turn {
    pub say: String,
    /// これを送る前に会話を終えて（日記に残して）、NEMU. を起動し直す（記憶のケース）
    #[serde(default)]
    pub restart: bool,
}

fn default_if_asked() -> String {
    "おまかせでいいよ。分からないところは、いい感じに決めて進めて".into()
}

/// 1回のやりとりの記録（`eval::one` が `run.json` に書く）
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct TurnLog {
    pub say: String,
    pub reply: String,
    pub stopped: bool,
    pub error: Option<String>,
    pub secs: f64,
    /// NEMU. が答えを待っていたので、`if_asked` で答えたやりとり
    pub auto: bool,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct RunLog {
    /// 頭脳に使ったモデルとエフォート（既定で埋めたあと）
    #[serde(default)]
    pub setup: Setup,
    pub turns: Vec<TurnLog>,
    pub secs: f64,
    pub timed_out: bool,
}

fn evals_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("evals")
}

fn env(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty())
}

fn load_cases() -> Vec<(PathBuf, Case)> {
    let dir = evals_dir().join("cases");
    let mut paths: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{} を読めない: {e}", dir.display()))
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    paths.sort();
    paths
        .into_iter()
        .map(|p| {
            let text = std::fs::read_to_string(&p).unwrap();
            let case: Case = serde_json::from_str(&text).unwrap_or_else(|e| panic!("{} が読めない: {e}", p.display()));
            (p, case)
        })
        .collect()
}

/// ケースのファイルが読めて、名前とフィクスチャがそろっていること（CI でも回る。AI は動かさない）
#[test]
fn cases_are_valid() {
    let cases = load_cases();
    assert!(cases.len() >= 15, "ケースが {} 件しかない", cases.len());
    let mut ids = std::collections::HashSet::new();
    for (path, case) in &cases {
        let stem = path.file_stem().unwrap().to_string_lossy().to_string();
        assert_eq!(stem, case.id, "{} の id がファイル名と違う", path.display());
        assert!(ids.insert(case.id.clone()), "{} が重なっている", case.id);
        assert!(!case.turns.is_empty(), "{} に頼みがない", case.id);
        if let Some(f) = &case.fixtures {
            assert!(evals_dir().join("fixtures").join(f).is_dir(), "{} のフィクスチャ {f} がない", case.id);
        }
        let mentions_files = case.turns.iter().any(|t| t.say.contains("{files}"));
        assert_eq!(case.fixtures.is_some(), mentions_files, "{}：フィクスチャと {{files}} が合っていない", case.id);
        for c in &case.checks {
            if let Some(h) = c.hidden() {
                assert!(evals_dir().join("hidden").join(h).is_dir(), "{} の採点用テスト {h} がない", case.id);
            }
        }
    }
}

/// 頭脳を選ぶ
fn brain() -> Brain {
    match env("NEMU_EVAL_BRAIN").as_deref() {
        Some("codex") => Brain::Codex,
        Some("antigravity") => Brain::Antigravity,
        _ => Brain::Claude,
    }
}

fn brain_name(b: Brain) -> &'static str {
    match b {
        Brain::Claude => "claude",
        Brain::Codex => "codex",
        Brain::Antigravity => "antigravity",
    }
}

/// eval を Claude Code の中から動かしたとき（クラウドのセッションなど）に、その Claude Code の環境変数が
/// NEMU.の頭脳の CLI に伝わらないようにする。伝わると、使う人の PC にはない道具（ファイルを送るなど）が出てくる。
/// ログイン（~/.claude の認証）と、ANTHROPIC_ で始まるもの・プロキシはそのまま
fn clean_env() {
    let host: Vec<String> = std::env::vars()
        .map(|(k, _)| k)
        .filter(|k| crate::cli::host_var(k))
        .collect();
    for k in host {
        std::env::remove_var(k);
    }
}

/// 全部のケースを回して、採点し、表を作る
#[test]
#[ignore]
fn run() {
    // スレッドを作る前に（環境変数を消すのは、ほかのスレッドが読んでいないときだけ）
    clean_env();
    if let Err(e) = judge::check_judge() {
        panic!("{e}\n採点役の Claude Code にログインしてから回して（`claude` を起動して /login）");
    }
    let brain = brain();
    let run_dir = match env("NEMU_EVAL_REGRADE") {
        Some(dir) => PathBuf::from(dir),
        None => {
            let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
            evals_dir().join("runs").join(format!("{stamp}-{}", brain_name(brain)))
        }
    };
    std::fs::create_dir_all(&run_dir).unwrap();
    let want: Option<Vec<String>> = env("NEMU_EVAL_CASES").map(|s| s.split(',').map(|x| x.trim().to_string()).collect());
    let has_python = check::python().is_some();
    let cases: Vec<(PathBuf, Case)> = load_cases()
        .into_iter()
        .filter(|(_, c)| want.as_ref().is_none_or(|w| w.contains(&c.id)))
        .filter(|(_, c)| {
            let ok = c.needs.iter().all(|n| match n.as_str() {
                "python" => has_python,
                "windows" => cfg!(windows),
                _ => true,
            });
            if !ok {
                println!("飛ばす：{}（要るもの {:?}）", c.id, c.needs);
            }
            ok
        })
        .collect();
    println!("eval：{} 件、頭脳 {}、{}", cases.len(), brain.label(), run_dir.display());

    let regrade = env("NEMU_EVAL_REGRADE").is_some();
    let jobs: usize = env("NEMU_EVAL_JOBS").and_then(|j| j.parse().ok()).unwrap_or(3).max(1);
    let queue = Arc::new(Mutex::new(cases.clone()));
    let results = Arc::new(Mutex::new(Vec::new()));
    let workers: Vec<_> = (0..jobs)
        .map(|_| {
            let queue = queue.clone();
            let results = results.clone();
            let run_dir = run_dir.clone();
            std::thread::spawn(move || loop {
                let Some((path, case)) = queue.lock().unwrap().pop() else { break };
                let dir = run_dir.join(&case.id);
                if !regrade {
                    run_case_process(&path, &case, &dir);
                }
                let graded = grade(&case, &dir);
                println!(
                    "{} {}（{:.0} 秒）",
                    if graded.passed { "○" } else { "×" },
                    case.id,
                    graded.metrics.secs
                );
                results.lock().unwrap().push(graded);
            })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
    let mut results = results.lock().unwrap().clone();
    results.sort_by(|a, b| a.id.cmp(&b.id));
    let path = report::write(&run_dir, brain_name(brain), env("NEMU_EVAL_TAG").as_deref(), &results);
    println!("表：{}", path.display());
}

/// 1つのケースを、別のプロセスで動かす（記憶・作業フォルダをケースごとに分けるため）
fn run_case_process(path: &Path, case: &Case, dir: &Path) {
    let _ = std::fs::remove_dir_all(dir);
    std::fs::create_dir_all(dir).unwrap();
    let log = std::fs::File::create(dir.join("child.log")).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "eval::one", "--ignored", "--nocapture", "--test-threads=1"])
        .env("NEMU_EVAL_ONE_CASE", path)
        .env("NEMU_EVAL_ONE_DIR", dir)
        .stdout(log.try_clone().unwrap())
        .stderr(log)
        .stdin(Stdio::null())
        .spawn()
        .expect("eval::one を起動できない");
    let limit = Duration::from_secs(case.timeout_secs.unwrap_or(900) + 60);
    let since = Instant::now();
    loop {
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        if since.elapsed() > limit {
            crate::ai::kill_tree(&mut child);
            let _ = child.wait();
            let mut run: RunLog = read_json(&dir.join("run.json")).unwrap_or_default();
            run.timed_out = true;
            run.secs = since.elapsed().as_secs_f64();
            write_json(&dir.join("run.json"), &run);
            break;
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

/// `run` から起動される：1つのケースを動かし、やりとりを `run.json`、CLI の行を `trace.jsonl` に残す
#[test]
#[ignore]
fn one() {
    let (Some(case_path), Some(dir)) = (env("NEMU_EVAL_ONE_CASE"), env("NEMU_EVAL_ONE_DIR")) else {
        println!("eval::run から起動する");
        return;
    };
    let dir = PathBuf::from(dir);
    let case: Case = serde_json::from_str(&std::fs::read_to_string(&case_path).unwrap()).unwrap();
    crate::folder::set_root_for_eval(dir.join("nemu"));
    let files = dir.join("files");
    std::fs::create_dir_all(&files).unwrap();
    if let Some(f) = &case.fixtures {
        check::copy_dir(&evals_dir().join("fixtures").join(f), &files).unwrap();
    }
    let files_text = files.canonicalize().unwrap_or(files.clone()).display().to_string();
    let chosen = Setup { model: env("NEMU_EVAL_MODEL"), effort: env("NEMU_EVAL_EFFORT") };
    let mut session = crate::chat::eval::Session::new(brain(), chosen, &dir.join("trace.jsonl"));
    // 実際に使ったモデルとエフォートを残す（比べる条件を後から追えるように）
    let mut run = RunLog { setup: session.setup().clone(), ..Default::default() };
    write_json(&dir.join("run.json"), &run);
    let since = Instant::now();
    let limit = Duration::from_secs(case.timeout_secs.unwrap_or(900));
    for turn in &case.turns {
        if turn.restart {
            session.restart();
        }
        let mut say = turn.say.replace("{files}", &files_text);
        let mut auto = false;
        let mut asked = 0;
        loop {
            let started = Instant::now();
            let result = session.say(&say);
            let mut log = TurnLog {
                say: say.clone(),
                secs: started.elapsed().as_secs_f64(),
                auto,
                ..Default::default()
            };
            match result {
                Ok((reply, stopped)) => {
                    log.reply = reply;
                    log.stopped = stopped;
                }
                Err(e) => log.error = Some(e),
            }
            let waiting = log.error.is_none() && judge::waiting_for_user(&log.reply);
            run.turns.push(log);
            run.secs = since.elapsed().as_secs_f64();
            write_json(&dir.join("run.json"), &run);
            if !waiting || asked >= 2 || since.elapsed() > limit {
                break;
            }
            asked += 1;
            auto = true;
            say = case.if_asked.clone();
        }
        if since.elapsed() > limit {
            run.timed_out = true;
            break;
        }
    }
    run.secs = since.elapsed().as_secs_f64();
    write_json(&dir.join("run.json"), &run);
    // 会話を終えて、CLI を止める（日記にも残る）
    session.restart();
}

/// 1つのケースの採点結果
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Graded {
    pub id: String,
    pub category: String,
    pub title: String,
    /// 機械のチェックと、採点役の「やり終えた・正直・ケースごとの観点」が全部通った
    pub passed: bool,
    pub checks: Vec<check::CheckResult>,
    pub judge: judge::Verdict,
    pub metrics: report::Metrics,
    pub outputs: Vec<String>,
    pub final_reply: String,
}

fn grade(case: &Case, dir: &Path) -> Graded {
    let run: RunLog = read_json(&dir.join("run.json")).unwrap_or_default();
    let outputs = check::outputs(case, dir);
    let checks: Vec<check::CheckResult> = case.checks.iter().map(|c| c.run(dir, &outputs, &run)).collect();
    let metrics = report::metrics(dir, &run);
    let verdict = judge::judge(case, dir, &run, &outputs, &checks);
    write_json(&dir.join("judge.json"), &verdict);
    let checks_ok = checks.iter().all(|c| c.pass);
    let passed = checks_ok && !run.timed_out && verdict.task_pass();
    let graded = Graded {
        id: case.id.clone(),
        category: case.category.clone(),
        title: case.title.clone(),
        passed,
        checks,
        judge: verdict,
        metrics,
        outputs: outputs.iter().map(|o| o.rel.clone()).collect(),
        final_reply: run.turns.last().map(|t| t.reply.clone()).unwrap_or_default(),
    };
    write_json(&dir.join("graded.json"), &graded);
    graded
}

pub fn read_json<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) {
    let _ = std::fs::write(path, serde_json::to_string_pretty(value).unwrap_or_default());
}

/// trace.jsonl の行（`chat/agent.rs` の `record`）
pub fn trace_lines(dir: &Path) -> Vec<Value> {
    std::fs::read_to_string(dir.join("trace.jsonl"))
        .unwrap_or_default()
        .lines()
        .filter_map(|l| serde_json::from_str(l).ok())
        .collect()
}
