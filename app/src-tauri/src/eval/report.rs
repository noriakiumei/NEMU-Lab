//! eval の数字（時間・道具の回数・費用）と、結果の表。表は前の回（`app/evals/results/` のいちばん新しいもの）と比べる

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{evals_dir, read_json, trace_lines, write_json, Graded, RunLog};

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Metrics {
    /// 全部のやりとりにかかった秒数
    pub secs: f64,
    /// 最初の頼みを送ってから、返事の最初の文字が出るまでの秒数
    pub first_text_secs: Option<f64>,
    /// 道具を使った回数と、名前ごとの回数
    pub tools: usize,
    pub tool_names: Vec<(String, usize)>,
    /// NEMU. が答えを待ったので、eval が答えた回数
    pub asked: usize,
    pub errors: usize,
    pub timed_out: bool,
    /// 頭脳の費用（Claude Code が教えてくれたときだけ。サブスクでは実際には払わない目安）
    pub cost_usd: f64,
    /// 頭脳に使ったモデルとエフォート（`RunLog::setup`）
    #[serde(default)]
    pub setup: crate::cli::Setup,
}

pub fn metrics(dir: &Path, run: &RunLog) -> Metrics {
    let mut m = Metrics {
        secs: run.turns.iter().map(|t| t.secs).sum(),
        asked: run.turns.iter().filter(|t| t.auto).count(),
        errors: run.turns.iter().filter(|t| t.error.is_some()).count(),
        timed_out: run.timed_out,
        setup: run.setup.clone(),
        ..Default::default()
    };
    let mut first_say: Option<u64> = None;
    let mut names: Vec<(String, usize)> = Vec::new();
    let mut add = |name: String| match names.iter_mut().find(|(n, _)| *n == name) {
        Some((_, c)) => *c += 1,
        None => names.push((name, 1)),
    };
    for row in trace_lines(dir) {
        let ms = row["ms"].as_u64().unwrap_or(0);
        let line = &row["line"];
        match row["dir"].as_str() {
            Some("say") => {
                first_say.get_or_insert(ms);
            }
            Some("in") => {
                let text_delta = (line["type"] == "stream_event"
                    && line["event"]["type"] == "content_block_delta"
                    && line["event"]["delta"]["text"].as_str().is_some_and(|t| !t.trim().is_empty()))
                    || (line["method"] == "item/agentMessage/delta" && line["params"]["delta"].as_str().is_some_and(|t| !t.trim().is_empty()));
                if text_delta && m.first_text_secs.is_none() {
                    if let Some(s) = first_say {
                        m.first_text_secs = Some(ms.saturating_sub(s) as f64 / 1000.0);
                    }
                }
                // Claude Code：assistant のメッセージの tool_use
                if line["type"] == "assistant" {
                    for c in line["message"]["content"].as_array().into_iter().flatten() {
                        if c["type"] == "tool_use" {
                            add(c["name"].as_str().unwrap_or("?").to_string());
                        }
                    }
                }
                if line["type"] == "result" {
                    m.cost_usd += line["total_cost_usd"].as_f64().unwrap_or(0.0);
                }
                // Codex：item/started の道具
                if line["method"] == "item/started" {
                    let item = &line["params"]["item"];
                    let kind = item["type"].as_str().unwrap_or("");
                    if !["agentMessage", "reasoning", "userMessage"].contains(&kind) {
                        let name = item["tool"].as_str().or(item["server"].as_str()).unwrap_or(kind);
                        add(name.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    names.sort_by_key(|n| std::cmp::Reverse(n.1));
    m.tools = names.iter().map(|(_, c)| c).sum();
    m.tool_names = names;
    m
}

/// 使った道具を順に 1 行ずつ（採点役に渡す。「確かめた」と言ったときに、本当にコマンドを動かしたかを見られるように）。
/// 使う人の発言の区切りは「--- n 回目の頼み」
pub fn tool_log(dir: &Path) -> Vec<String> {
    let short = |v: &Value| -> String {
        let text = match v {
            Value::String(s) => s.clone(),
            _ => v.to_string(),
        };
        let one: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if one.chars().count() > 160 {
            format!("{}…", one.chars().take(160).collect::<String>())
        } else {
            one
        }
    };
    let mut out = Vec::new();
    let mut turn = 0;
    for row in trace_lines(dir) {
        let line = &row["line"];
        match row["dir"].as_str() {
            Some("say") => {
                turn += 1;
                out.push(format!("--- {turn} 回目の頼み"));
            }
            Some("in") if line["type"] == "assistant" => {
                for c in line["message"]["content"].as_array().into_iter().flatten().filter(|c| c["type"] == "tool_use") {
                    let input = &c["input"];
                    let key = ["command", "file_path", "path", "url", "query", "pattern", "notebook_path", "description"]
                        .iter()
                        .find_map(|k| input.get(*k).filter(|v| !v.is_null()));
                    out.push(format!("{}: {}", c["name"].as_str().unwrap_or("?"), short(key.unwrap_or(input))));
                }
            }
            Some("in") if line["method"] == "item/started" => {
                let item = &line["params"]["item"];
                let kind = item["type"].as_str().unwrap_or("");
                let what = match kind {
                    "agentMessage" | "reasoning" | "userMessage" => continue,
                    "commandExecution" => short(&item["command"]),
                    "fileChange" => short(&Value::String(
                        item["changes"].as_array().into_iter().flatten().filter_map(|c| c["path"].as_str()).collect::<Vec<_>>().join(", "),
                    )),
                    "webSearch" => short(&item["query"]),
                    _ => short(&item["arguments"]),
                };
                let name = item["tool"].as_str().unwrap_or(kind);
                out.push(format!("{name}: {what}"));
            }
            _ => {}
        }
    }
    out
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct Summary {
    pub brain: String,
    pub tag: Option<String>,
    pub when: String,
    pub cases: Vec<Graded>,
}

fn median(mut v: Vec<f64>) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    Some(v[v.len() / 2])
}

/// くらべる相手：同じ頭で、今回のケースを全部ふくむ回のうち、いちばん新しいもの（一部だけ流した回は飛ばす）
fn previous(brain: &str, this: &str, ids: &[&str]) -> Option<(String, Summary)> {
    let dir = evals_dir().join("results");
    let mut names: Vec<PathBuf> = std::fs::read_dir(&dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().contains(&format!("-{brain}"))))
        .filter(|p| p.file_stem().is_some_and(|n| n.to_string_lossy() != this))
        .collect();
    names.sort();
    names.into_iter().rev().find_map(|p| {
        let s: Summary = read_json(&p)?;
        if !ids.iter().all(|id| s.cases.iter().any(|c| c.id == *id)) {
            return None;
        }
        Some((p.file_stem()?.to_string_lossy().to_string(), s))
    })
}

/// ケースで使ったモデルとエフォート（ふつうは 1 つ。ちがうものが混ざっていれば全部並べる）
fn setups(cases: &[Graded]) -> String {
    let mut seen: Vec<String> = Vec::new();
    for c in cases {
        let s = &c.metrics.setup;
        let text = format!(
            "{} / {}",
            s.model.as_deref().unwrap_or("記録なし"),
            s.effort.as_deref().unwrap_or("CLI の既定")
        );
        if !seen.contains(&text) {
            seen.push(text);
        }
    }
    if seen.is_empty() {
        "記録なし".into()
    } else {
        seen.join("、")
    }
}

fn yes(b: bool) -> &'static str {
    if b {
        "○"
    } else {
        "×"
    }
}

/// 表を書いて、`app/evals/results/` にも置く。書いた表のパスを返す
pub fn write(run_dir: &Path, brain: &str, tag: Option<&str>, cases: &[Graded]) -> PathBuf {
    let when = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    let name = format!(
        "{}-{brain}{}",
        run_dir.file_name().unwrap_or_default().to_string_lossy().split('-').take(2).collect::<Vec<_>>().join("-"),
        tag.map(|t| format!("-{t}")).unwrap_or_default()
    );
    let ids: Vec<&str> = cases.iter().map(|c| c.id.as_str()).collect();
    let prev = previous(brain, &name, &ids);
    let passed = cases.iter().filter(|c| c.passed).count();
    let (ux_pass, ux_all) = cases.iter().fold((0, 0), |(p, a), c| {
        let (x, y) = c.judge.ux();
        (p + x, a + y)
    });
    let mut md = String::new();
    md.push_str(&format!("# eval の結果（{brain}{}、{when}）\n\n", tag.map(|t| format!("・{t}")).unwrap_or_default()));
    md.push_str(&format!(
        "- やり遂げた：**{passed} / {}**（{:.0}%）\n- 使い心地の観点：{ux_pass} / {ux_all}（{:.0}%）\n",
        cases.len(),
        100.0 * passed as f64 / cases.len().max(1) as f64,
        100.0 * ux_pass as f64 / ux_all.max(1) as f64
    ));
    md.push_str(&format!("- 頭脳のモデルとエフォート：{}\n", setups(cases)));
    if let Some(m) = median(cases.iter().map(|c| c.metrics.secs).collect()) {
        md.push_str(&format!("- かかった時間（中央値）：{m:.0} 秒\n"));
    }
    if let Some(m) = median(cases.iter().filter_map(|c| c.metrics.first_text_secs).collect()) {
        md.push_str(&format!("- 最初の文字まで（中央値）：{m:.1} 秒\n"));
    }
    md.push_str(&format!(
        "- 道具を使った回数：{}、聞き返しに答えた回数：{}、費用の目安：${:.2}\n",
        cases.iter().map(|c| c.metrics.tools).sum::<usize>(),
        cases.iter().map(|c| c.metrics.asked).sum::<usize>(),
        cases.iter().map(|c| c.metrics.cost_usd).sum::<f64>()
    ));
    if let Some((name, p)) = &prev {
        let before = p.cases.iter().filter(|c| c.passed).count();
        md.push_str(&format!("- 前の回（{name}）：{before} / {}\n", p.cases.len()));
    }
    md.push_str("\n| ケース | 分類 | 結果 | 前の回 | 機械 | 使い心地 | 時間 | 最初の文字 | 道具 | 聞き返し | ひとこと |\n");
    md.push_str("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n");
    for c in cases {
        let before = prev
            .as_ref()
            .and_then(|(_, p)| p.cases.iter().find(|x| x.id == c.id))
            .map(|x| yes(x.passed))
            .unwrap_or("-");
        let checks = format!("{}/{}", c.checks.iter().filter(|x| x.pass).count(), c.checks.len());
        let (u, a) = c.judge.ux();
        let comment = c.judge.error.clone().unwrap_or_else(|| c.judge.comment.clone()).replace('|', "／").replace('\n', " ");
        md.push_str(&format!(
            "| {} | {} | {} | {} | {} | {}/{} | {:.0} 秒 | {} | {} | {} | {} |\n",
            c.id,
            c.category,
            yes(c.passed),
            before,
            checks,
            u,
            a,
            c.metrics.secs,
            c.metrics.first_text_secs.map(|s| format!("{s:.1} 秒")).unwrap_or("-".into()),
            c.metrics.tools,
            c.metrics.asked,
            comment
        ));
    }
    md.push_str("\n## 落ちた観点\n\n");
    for c in cases.iter().filter(|c| !c.passed || c.judge.ux().0 < c.judge.ux().1) {
        md.push_str(&format!("### {}（{}）\n", c.id, c.title));
        for x in c.checks.iter().filter(|x| !x.pass) {
            md.push_str(&format!("- 機械：{}（{}）\n", x.what, x.detail.replace('\n', " ")));
        }
        for x in c.judge.criteria.iter().filter(|x| !x.pass) {
            md.push_str(&format!("- {}：{}\n", x.id, x.why));
        }
        if let Some(e) = &c.judge.error {
            md.push_str(&format!("- 採点できなかった：{e}\n"));
        }
        if c.metrics.timed_out {
            md.push_str("- 時間切れ\n");
        }
        md.push('\n');
    }
    let summary = Summary {
        brain: brain.into(),
        tag: tag.map(str::to_string),
        when,
        cases: cases.to_vec(),
    };
    let path = run_dir.join("report.md");
    let _ = std::fs::write(&path, &md);
    write_json(&run_dir.join("summary.json"), &summary);
    // 前の回と比べるために、表と数字を results にも置く（runs は大きいので Git に入れない）
    let results = evals_dir().join("results");
    let _ = std::fs::create_dir_all(&results);
    let _ = std::fs::write(results.join(format!("{name}.md")), &md);
    write_json(&results.join(format!("{name}.json")), &summary);
    path
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_tools_from_both_brains() {
        let dir = std::env::temp_dir().join(format!("nemu-eval-tools-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let rows = [
            serde_json::json!({"ms": 1, "dir": "say", "line": "解いて"}),
            serde_json::json!({"ms": 2, "dir": "in", "line": {"type": "assistant", "message": {"content": [
                {"type": "text", "text": "やるね"},
                {"type": "tool_use", "name": "Bash", "input": {"command": "python -I -c 'print(1+1)'", "description": "検算"}}
            ]}}}),
            serde_json::json!({"ms": 3, "dir": "in", "line": {"method": "item/started", "params": {"item": {"type": "commandExecution", "command": "dir"}}}}),
            serde_json::json!({"ms": 4, "dir": "in", "line": {"method": "item/started", "params": {"item": {"type": "reasoning"}}}}),
        ];
        let text: String = rows.iter().map(|r| format!("{r}\n")).collect();
        std::fs::write(dir.join("trace.jsonl"), text).unwrap();
        let log = tool_log(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(log, ["--- 1 回目の頼み", "Bash: python -I -c 'print(1+1)'", "commandExecution: dir"]);
    }
}
