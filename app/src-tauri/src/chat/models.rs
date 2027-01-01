//! 頭脳のモデルの候補を CLI から聞き、同じ系統の古いものを外す（#159）

use std::path::Path;
use std::process::Command;

use serde_json::{json, Value};

use crate::cli::Brain;
use super::agent::work_dir;
use super::{Agent, ModelInfo};

impl Agent {
    /// モデルの候補を聞くためだけに、道具も記憶もつながない CLI を起動して、聞いたら終わる
    pub(super) fn list_models(brain: Brain, exe: &Path) -> Result<Vec<ModelInfo>, String> {
        // Antigravity は `agy models` が一覧を出して終わる
        if brain == Brain::Antigravity {
            let output = crate::cli::command(exe)?
                .arg("models")
                .current_dir(work_dir()?)
                .output()
                .map_err(|e| format!("{} を起動できなかった: {e}", brain.label()))?;
            let text = String::from_utf8_lossy(&output.stdout);
            let models = agy_models(&text);
            if models.is_empty() {
                let err = String::from_utf8_lossy(&output.stderr);
                return Err(super::explain(brain, err.trim()));
            }
            return Ok(models);
        }
        Self::ask_models(brain, Self::models_command(brain, exe)?)
    }

    /// モデルの候補を聞くための CLI の起動のしかた
    fn models_command(brain: Brain, exe: &Path) -> Result<Command, String> {
        let mut command = crate::cli::command(exe)?;
        match brain {
            Brain::Claude => {
                command.args([
                    "-p",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--strict-mcp-config",
                    "--tools=",
                ]);
            }
            Brain::Codex => {
                command.arg("app-server");
            }
            Brain::Antigravity => {
                command.arg("models");
            }
        }
        Ok(command)
    }

    /// `command` で起動した CLI に、モデルの候補を聞く（テストでは偽の CLI を渡す）
    fn ask_models(brain: Brain, command: Command) -> Result<Vec<ModelInfo>, String> {
        let mut agent = Agent::spawn(brain, command, work_dir()?)?;
        match brain {
            Brain::Claude => {
                let answer = agent.claude_control(json!({ "subtype": "initialize" }))?;
                Ok(claude_models(&answer))
            }
            Brain::Codex => {
                agent.codex_hello()?;
                let answer = agent.codex_request("model/list", json!({}))?;
                Ok(codex_models(&answer))
            }
            Brain::Antigravity => Err("Antigravity は agy models で聞く".into()),
        }
    }
}

/// モデル名を、系列と版の数に分ける。読めない形なら None（その候補は残す）
/// Claude：`claude-<系列>-<版>[-<日付>]`（例：claude-opus-4-8、claude-haiku-4-5-20251001）
/// Codex：`gpt-<版>-<系列>`（例：gpt-6.2-sol）
fn model_family(id: &str) -> Option<(&str, Vec<u32>)> {
    if let Some(rest) = id.strip_prefix("claude-") {
        let mut parts = rest.split('-');
        let family = parts.next()?;
        // 日付（8桁）は版に入れない
        let version: Vec<u32> = parts.map_while(|n| n.parse().ok()).filter(|n| *n < 1000).collect();
        return (!version.is_empty()).then_some((family, version));
    }
    let (version, family) = id.strip_prefix("gpt-")?.split_once('-')?;
    let version = version.split('.').map(|n| n.parse().ok()).collect::<Option<Vec<u32>>>()?;
    Some((family, version))
}

/// 同じ系列にもっと新しい版がある候補と、中身が前の候補と同じものを外す。既定のモデルは残す
fn keep_newest(models: Vec<(String, ModelInfo)>) -> Vec<ModelInfo> {
    let newer_in_family = |name: &str| {
        let Some((family, version)) = model_family(name) else { return false };
        models.iter().any(|(other, _)| model_family(other).is_some_and(|(f, v)| f == family && v > version))
    };
    models
        .iter()
        .enumerate()
        .filter(|(i, (name, info))| {
            !info.id.is_empty()
                && !models[..*i].iter().any(|(earlier, _)| earlier == name)
                && (info.is_default || !newer_in_family(name))
        })
        .map(|(_, (_, info))| info.clone())
        .collect()
}

/// Claude Code の `initialize` の答えから、モデルの候補を取り出す。
/// 「Default」は中身が同じモデルと重なるので出さず、そのモデルを既定にする。
/// 「ほかのモデル」にしまわれているもの（overflow）と、同じ系列の古い版も出さない
fn claude_models(answer: &Value) -> Vec<ModelInfo> {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    let list: Vec<&Value> = answer["models"].as_array().into_iter().flatten().collect();
    let default = list
        .iter()
        .find(|m| m["value"] == "default")
        .map(|m| text(&m["resolvedModel"]));
    let models = list
        .into_iter()
        .filter(|m| m["overflow"] != true && m["value"] != "default")
        .map(|m| {
            let resolved = m["resolvedModel"].as_str().filter(|r| !r.is_empty());
            let info = ModelInfo {
                id: text(&m["value"]),
                label: text(&m["displayName"]),
                description: text(&m["description"]),
                efforts: m["supportedEffortLevels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|e| e.as_str().map(str::to_string))
                    .collect(),
                default_effort: None,
                is_default: default.as_deref().is_some_and(|d| !d.is_empty() && resolved == Some(d)),
            };
            (resolved.map(str::to_string).unwrap_or_else(|| info.id.clone()), info)
        })
        .collect();
    keep_newest(models)
}

/// Codex の `model/list` の答えから、モデルの候補を取り出す
/// 隠れているもの、乗り換え先（upgrade）が付いた過去の版、同じ系列の古い版は出さない
fn codex_models(answer: &Value) -> Vec<ModelInfo> {
    let text = |v: &Value| v.as_str().unwrap_or("").to_string();
    let models = answer["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["hidden"] != true && m["upgrade"].is_null())
        .map(|m| {
            let info = ModelInfo {
                id: text(&m["model"]),
                label: text(&m["displayName"]),
                description: text(&m["description"]),
                efforts: m["supportedReasoningEfforts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|e| e["reasoningEffort"].as_str().map(str::to_string))
                    .collect(),
                default_effort: m["defaultReasoningEffort"].as_str().map(str::to_string),
                is_default: m["isDefault"] == true,
            };
            (info.id.clone(), info)
        })
        .collect();
    keep_newest(models)
}

/// `agy models` の出力から、モデルの候補を取り出す。
/// agy の名前はエフォートまで入っている（gemini-4-hydrogen-low〜-xhigh）ので、エフォートを外した名前ごとに 1 つにまとめ、
/// うしろのエフォートを選べるエフォートにする（`cli::agy_model_arg` が付け直す）。JSON の行・表・箇条書きのどれでも、
/// モデルの名前らしい語（英小文字・数字・ハイフン・ドットで、ハイフンをふくむ）を拾う
fn agy_models(text: &str) -> Vec<ModelInfo> {
    let mut models: Vec<ModelInfo> = Vec::new();
    for line in text.lines() {
        let Some(slug) = line
            .split(|c: char| c.is_whitespace() || matches!(c, '"' | ',' | '|' | '*' | '(' | ')' | '[' | ']' | ':' | '`'))
            .find(|w| w.contains('-') && w.chars().next().is_some_and(|c| c.is_ascii_lowercase()) && w.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.')))
        else {
            continue;
        };
        let (base, effort) = crate::cli::agy_split(slug);
        let is_default = line.to_lowercase().contains("default") || base == crate::cli::ANTIGRAVITY_MODEL;
        let model = match models.iter_mut().position(|m| m.id == base) {
            Some(i) => &mut models[i],
            None => {
                models.push(ModelInfo {
                    id: base.to_string(),
                    label: agy_label(base),
                    description: String::new(),
                    efforts: Vec::new(),
                    default_effort: None,
                    is_default: false,
                });
                models.last_mut().expect("足した")
            }
        };
        model.is_default |= is_default;
        if let Some(effort) = effort {
            if !model.efforts.iter().any(|e| e == effort) {
                model.efforts.push(effort.to_string());
                // agy は high, xhigh, medium, low の順に出すので、軽い順に並べ直す
                model.efforts.sort_by_key(|e| crate::cli::AGY_EFFORTS.iter().position(|a| a == e));
            }
            if effort == "high" || line.to_lowercase().contains("default") {
                model.default_effort = Some(effort.to_string());
            }
        }
    }
    models
}

/// agy のモデルの名前を、見せる名前にする（gemini-4-hydrogen → Gemini 4 Hydrogen）
fn agy_label(id: &str) -> String {
    id.split('-')
        .map(|w| {
            let mut chars = w.chars();
            chars.next().map(|c| c.to_ascii_uppercase().to_string() + chars.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::sync::atomic::Ordering;

    use crate::chat::early::{may_change, open, preparing, Early, Step};
    use crate::chat::{sound, Room};
    use std::time::Duration;
    use crate::chat::STOP;

    use super::*;

    /// 偽の CLI。テストの実行ファイルを `NEMU_FAKE_CLI` 付きでもう一度起動すると、ここが Claude Code か Codex のふりをする。
    /// ふつうにテストを走らせたときは何もしない
    #[test]
    fn fake_cli() {
        let Ok(kind) = std::env::var("NEMU_FAKE_CLI") else { return };
        let mut out = std::io::stdout();
        let mut lines = std::io::stdin().lines();
        while let Some(Ok(line)) = lines.next() {
            let Ok(j) = serde_json::from_str::<Value>(&line) else { continue };
            // うしろでサブエージェントを動かす Claude Code：止められても、あとからサブエージェントの結果を出す
            if kind == "claude-bg" {
                let said = |v: Value| {
                    let mut out = std::io::stdout();
                    let _ = writeln!(out, "{v}");
                    let _ = out.flush();
                };
                if j["type"] == "user" && j["message"]["content"] == "1" {
                    said(json!({ "type": "system", "subtype": "background_tasks_changed", "tasks": [{ "id": "sub" }] }));
                } else if j["request"]["subtype"] == "interrupt" {
                    said(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "" }));
                    std::thread::spawn(move || {
                        std::thread::sleep(std::time::Duration::from_millis(300));
                        said(json!({ "type": "result", "subtype": "success", "is_error": false, "result": "古い結果" }));
                    });
                } else if j["type"] == "user" {
                    said(json!({ "type": "result", "subtype": "success", "is_error": false, "result": "新しい返事" }));
                }
                continue;
            }
            // 先に渡されたことばに答える Claude Code（`chat/early.rs`）。「道具」なら道具を使おうとし、「長い」なら止められるまで終わらない
            if kind == "claude-early" {
                let mut said = |v: Value| {
                    let _ = writeln!(out, "{v}");
                    let _ = out.flush();
                };
                let result = |text: &str| json!({ "type": "result", "subtype": "success", "is_error": false, "result": text });
                let text = j["message"]["content"].as_str().unwrap_or("");
                if j["request"]["subtype"] == "interrupt" {
                    said(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "result": "" }));
                } else if text == "道具" {
                    said(json!({ "type": "stream_event", "event": { "type": "content_block_start", "content_block": { "type": "tool_use", "name": "Bash" } } }));
                    said(json!({ "type": "control_request", "request_id": "t1", "request": { "subtype": "can_use_tool", "tool_name": "Bash", "input": {} } }));
                } else if text == "思い出す" {
                    said(json!({ "type": "stream_event", "event": { "type": "content_block_start",
                        "content_block": { "type": "tool_use", "name": "mcp__nemu_memory__memory_search" } } }));
                    said(result("思い出した"));
                } else if !text.is_empty() && text != "長い" {
                    said(json!({ "type": "stream_event", "event": { "type": "content_block_delta", "delta": { "text": text } } }));
                    said(result(&format!("聞いた：{text}")));
                }
                continue;
            }
            // Antigravity（agy の stream-json）：最初に init、返事の文を 2 つの手順に分けて流し（あいだに道具）、最後に result
            if kind == "agy" && j["event"] == "user" {
                let said = j["message"]["content"].as_str().unwrap_or("").to_string();
                let step = |index: u64, kind: &str, delta: &str| json!({ "event": "step_update", "step_update": {
                    "conversation_id": "conv-1", "step_index": index, "state": "ACTIVE", "step_type": kind, "text_delta": delta } });
                let lines = [
                    json!({ "event": "init", "conversation_id": "conv-1", "init": { "cwd": ".", "tools": [] } }),
                    step(0, "user_input", &said),
                    step(1, "agent_response", "見てみる"),
                    step(2, "tool", ""),
                    step(3, "agent_response", "聞いた："),
                    step(3, "agent_response", &said),
                    json!({ "event": "result", "result": { "conversation_id": "conv-1", "status": "SUCCESS",
                        "response": format!("聞いた：{said}"), "usage": { "total_tokens": 42 } } }),
                ];
                for line in lines {
                    let _ = writeln!(out, "{line}");
                }
                let _ = out.flush();
                continue;
            }
            // 声を受け取る Antigravity（agy acp）。形は、agy 1.6.4 とのやりとりの記録（NEMU-Lab #308）に合わせる。
            // 声が付いた頼みは、`NEMU_FAKE_SAYS` の「|」で区切った順に答える（「道具：名前」なら使ってよいか聞き、何も言わないなら「黙って：名前」。「断る」なら失敗を返す）
            if kind.starts_with("acp") {
                let mut said = |v: Value| {
                    let _ = writeln!(out, "{v}");
                    let _ = out.flush();
                };
                let update = |v: Value| json!({ "jsonrpc": "2.0", "method": "session/update", "params": { "sessionId": "s1", "update": v } });
                let text = |t: &str| update(json!({ "sessionUpdate": "agent_message_chunk", "content": { "type": "text", "text": t } }));
                let result = |v: Value| json!({ "jsonrpc": "2.0", "id": j["id"], "result": v });
                let options = json!([
                    { "id": "model", "currentValue": "gemini-helium", "options": [{ "value": "gemini-helium" }, { "value": "gemini-4-hydrogen" }] },
                    { "id": "thought_level", "currentValue": "high", "options": [{ "value": "low" }, { "value": "high" }] },
                ]);
                match j["method"].as_str() {
                    Some("initialize") => said(result(json!({ "agentCapabilities": { "promptCapabilities": { "audio": kind != "acp-deaf" } } }))),
                    Some("session/new") => said(result(json!({ "sessionId": "s1", "configOptions": options }))),
                    Some("session/set_config_option") => said(result(json!({ "configOptions": options }))),
                    Some("session/prompt") => {
                        let prompt = &j["params"]["prompt"];
                        if kind == "acp-out" {
                            said(json!({ "jsonrpc": "2.0", "id": j["id"], "error": { "code": -32000, "message": if prompt[1]["type"] == "audio" { "audio" } else { "quota" } } }));
                            continue;
                        }
                        if prompt[1]["type"] != "audio" {
                            said(text(&format!("聞いた：{}", prompt[0]["text"].as_str().unwrap_or(""))));
                            said(result(json!({ "stopReason": "end_turn" })));
                            continue;
                        }
                        for part in std::env::var("NEMU_FAKE_SAYS").unwrap_or_default().split('|') {
                            if part == "断る" {
                                said(json!({ "jsonrpc": "2.0", "id": j["id"], "error": { "code": -32602, "message": "audio" } }));
                            } else if let Some(tool) = part.strip_prefix("道具：").or_else(|| part.strip_prefix("黙って：")) {
                                let call = match tool.split_once('/') {
                                    Some((server, tool)) => json!({ "name": "call_mcp_tool", "rawInput": { "Arguments": {}, "ServerName": server, "ToolName": tool } }),
                                    None => json!({ "name": tool, "rawInput": {} }),
                                };
                                said(update(json!({ "sessionUpdate": "tool_call", "toolCallId": "c1" })));
                                said(json!({ "jsonrpc": "2.0", "id": "1", "method": "session/request_permission", "params": { "sessionId": "s1", "toolCall": call,
                                    "options": [{ "optionId": "allow", "kind": "allow_once" }, { "optionId": "deny", "kind": "reject_once" }] } }));
                                let answer: Value = lines.next().and_then(|line| serde_json::from_str(&line.ok()?).ok()).unwrap_or_default();
                                if part.starts_with("黙って") {
                                    continue;
                                }
                                said(text(&format!("{}。", answer["result"]["outcome"]["optionId"].as_str().unwrap_or("なし"))));
                            } else {
                                said(text(part));
                            }
                        }
                        said(update(json!({ "sessionUpdate": "usage_update", "used": 14783, "size": 1048576 })));
                        said(result(json!({ "stopReason": "end_turn" })));
                    }
                    _ => {}
                }
                continue;
            }
            let answer = match kind.as_str() {
                "claude" if j["request"]["subtype"] == "initialize" => json!({
                    "type": "control_response",
                    "response": {
                        "subtype": "success",
                        "request_id": j["request_id"],
                        "response": { "models": [
                            { "value": "default", "resolvedModel": "fake-big" },
                            { "value": "fake-big", "resolvedModel": "fake-big", "displayName": "Fake Big", "supportedEffortLevels": ["low", "high"] },
                        ] },
                    },
                }),
                "codex" if j["method"] == "initialize" => json!({ "id": j["id"], "result": {} }),
                "codex" if j["method"] == "model/list" => json!({ "id": j["id"], "result": { "data": [
                    { "model": "fake-codex", "displayName": "Fake Codex", "isDefault": true, "defaultReasoningEffort": "medium",
                      "supportedReasoningEfforts": [{ "reasoningEffort": "medium" }] },
                ] } }),
                _ => continue,
            };
            // JSON の前に、ふつうの CLI のような関係ない行もまぜる（捨てられるはず）
            let _ = writeln!(out, "warning: fake");
            let _ = writeln!(out, "{answer}");
            let _ = out.flush();
        }
        std::process::exit(0);
    }

    /// 止める印（`STOP`）は 1 つしかないので、立てるテストと、立っていると困るテストを同時に動かさない
    static STOP_IN_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn fake(kind: &str) -> Command {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command.args(["--exact", "chat::models::tests::fake_cli", "--quiet", "--test-threads=1"]).env("NEMU_FAKE_CLI", kind);
        command
    }

    /// 止める→別の頼み：止めた頼みのサブエージェントの結果が、次の頼みの返事に混ざらない（#362 のレビュー）。
    /// うしろでサブエージェントが動いているときに止めたら、CLI ごと終わらせる（次の頼みで起動し直す）
    #[test]
    fn stopping_with_a_background_subagent_ends_the_cli() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let mut agent = Agent::spawn(Brain::Claude, fake("claude-bg"), work_dir().unwrap()).unwrap();
        STOP.store(true, Ordering::SeqCst);
        let first = agent.claude_turn(None, "1");
        STOP.store(false, Ordering::SeqCst);
        assert!(first.unwrap().stopped);
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(!agent.alive(), "サブエージェントの結果を出す前に、CLI が終わっている");
    }

    /// 話し終わりを待つあいだの進み方：`waits` 回は待ち、そのあと `then`
    fn after(waits: usize, then: Step) -> impl Fn() -> Step {
        let left = std::cell::Cell::new(waits);
        move || match left.get() {
            0 => then,
            n => {
                left.set(n - 1);
                Step::Wait
            }
        }
    }

    fn early(text: &str) -> Early {
        Early { room: Room::Nemu, text: text.into(), fresh: false, told: [false; 2], guess: None }
    }

    /// 先に渡したことばで話し終わったら、同じ返事を受け取る（もう一度は渡さない）
    #[test]
    fn an_early_answer_is_used_when_the_user_is_done() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let mut agent = Agent::spawn(Brain::Claude, fake("claude-early"), work_dir().unwrap()).unwrap();
        for said in ["こんにちは", "思い出す"] {
            agent.ask_early(early(said), said, after(30, Step::Go)).unwrap();
            assert!(!agent.replay.is_empty(), "待っているあいだに届いた行をためている");
            assert!(!may_change(), "引き継ぐまで、何かを変える道具は使えない");
            agent.take_early(Room::Nemu, Some(said), false, |_, _| String::new()).unwrap();
            assert!(agent.asked && preparing(), "頼みを登録するまで開けない");
            open();
            assert!(may_change());
            let reply = agent.claude_turn(None, "").unwrap();
            assert_eq!(reply.text, if said == "思い出す" { "思い出した".to_string() } else { format!("聞いた：{said}") });
            assert!(!agent.unheard && agent.replay.is_empty() && !agent.asked);
        }
        // 部屋かことばが違う・先に渡していない手がかり・声の調子があるなら、捨てて頼み直す
        let same = Some("こんにちは");
        for (room, request, again, cues) in [(Room::Nelka, same, false, ""), (Room::Nemu, Some("別のこと"), false, ""), (Room::Nemu, None, false, ""), (Room::Nemu, same, false, "手がかり"), (Room::Nemu, same, true, "")] {
            agent.ask_early(early("こんにちは"), "こんにちは", after(3, Step::Go)).unwrap();
            agent.take_early(room, request, again, |_, _| cues.to_string()).unwrap();
            assert!(!agent.asked && agent.unheard && agent.early.is_none() && may_change());
            assert_eq!(std::mem::take(&mut agent.cues), cues, "頼み直すときに渡す");
            assert_eq!(agent.claude_turn(None, "カレー").unwrap().text, "聞いた：カレー");
        }
    }

    /// 話が続いた・道具を使おうとしたら捨てる。捨てた返事は、次の返事に混ざらない
    #[test]
    fn an_early_answer_is_dropped_when_the_user_goes_on_or_a_tool_is_needed() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let mut agent = Agent::spawn(Brain::Claude, fake("claude-early"), work_dir().unwrap()).unwrap();
        // 途中で止める・もう書き終えている・道具（決まっていなくても自分でやめる）
        for (said, step) in [("長い", after(3, Step::Drop)), ("ラーメン", after(30, Step::Drop)), ("道具", after(usize::MAX, Step::Wait))] {
            agent.unheard = false;
            // 捨てた返事から呼ばれた道具は、止まったあとに順番が来ても、何も変えない
            let late = std::thread::spawn(|| {
                std::thread::sleep(Duration::from_millis(40));
                may_change()
            });
            agent.ask_early(early(said), said, step).unwrap();
            assert!(agent.unheard && agent.early.is_none() && agent.replay.is_empty(), "{said}");
            if said == "長い" {
                assert!(!late.join().unwrap(), "{said}");
            }
            assert!(may_change());
            let reply = agent.claude_turn(None, "カレー").unwrap();
            assert_eq!(reply.text, "聞いた：カレー", "{said} のあと");
        }
        // 用意したまま頭脳が終わっても、道具は使えるように戻る
        agent.ask_early(early("ラーメン"), "ラーメン", after(1, Step::Go)).unwrap();
        drop(agent);
        assert!(may_change());
    }

    /// Antigravity：1 つの CLI に 2 回話しかけられ、返事の文だけを返す（使う人のことばの写し・道具は入れない）
    #[test]
    fn talks_with_antigravity_twice() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let mut agent = Agent::spawn(Brain::Antigravity, fake("agy"), work_dir().unwrap()).unwrap();
        for said in ["こんにちは", "元気？"] {
            let reply = agent.agy_turn(None, said).unwrap();
            assert_eq!(reply.text, format!("聞いた：{said}"));
            assert!(!reply.stopped);
        }
        assert_eq!(agent.thread_id, "conv-1");
        assert_eq!(agent.context_tokens, 42);
        assert!(agent.alive());
        // agy には止める行がないので、止めたら CLI ごと終わらせる（次の頼みで起動し直す）
        STOP.store(true, Ordering::SeqCst);
        let stopped = agent.agy_turn(None, "止めて");
        STOP.store(false, Ordering::SeqCst);
        assert!(stopped.unwrap().stopped);
        assert!(!agent.alive());
    }

    fn acp(kind: &str, says: &str) -> Agent {
        let mut command = fake(kind);
        command.env("NEMU_FAKE_SAYS", says);
        let mut agent = Agent::spawn(Brain::Antigravity, command, work_dir().unwrap()).unwrap();
        agent.setup = Brain::Antigravity.default_setup();
        agent.full = true;
        agent
    }

    /// 声を添えて頼み、返事と、食い違ったかを返す
    fn heard(says: &str) -> (String, Option<String>) {
        let _turn = sound::Turn::begin();
        let mut agent = acp("acp", says);
        agent.acp_open("http://127.0.0.1:1/mcp").unwrap();
        let reply = agent.acp_turn(None, "7時に起こして", Some("UklGRg==")).unwrap();
        (reply.text, sound::differs())
    }

    /// 声と文字が同じなら、いつもどおり道具を使える。食い違えば、NEMU. の道具（変えるものは `memory` で断る）と読むだけの道具のほかは使わせない
    #[test]
    fn a_voice_that_differs_from_its_words_changes_nothing() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _one = sound::IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(heard("［同|じ］\n|見てみる|道具：run_command|できた"), ("見てみる\nallow。できた".into(), None));
        assert_eq!(heard("［違う：1時に起こして］\n|道具：run_command|1時？ 7時？"), ("deny。1時？ 7時？".into(), Some("1時に起こして".into())));
        assert_eq!(heard("［違う：1時］|道具：nemu_memory/memory_write|道具：read_file").0, "allow。\nallow。");
        assert_eq!(heard("道具：run_command|［同じ］").0, "deny。［同じ］", "印は、返事の頭でだけ読む");
        // フルアクセスでなければ、stream-json のときと同じく、NEMU. の道具しか使わせない
        let mut agent = acp("acp", "［同じ］|道具：read_file|道具：nemu_memory/memory_write");
        agent.full = false;
        agent.acp_open("").unwrap();
        let _turn = sound::Turn::begin();
        assert_eq!(agent.acp_turn(None, "ねえ", Some("UklGRg==")).unwrap().text, "deny。\nallow。");
    }

    /// 声を断られたら、同じ会話に文字だけで頼み直す。道具はふだんどおり使える
    #[test]
    fn a_refused_voice_goes_back_to_words() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _one = sound::IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        sound::refuse(false);
        assert_eq!(heard("断る"), ("聞いた：7時に起こして".into(), None));
        assert!(sound::refused(), "次からは、はじめから文字で渡す");
        sound::refuse(false);
        // 道具を使ったあとの失敗は、同じことを 2 回しないように、頼み直さない
        let _turn = sound::Turn::begin();
        let mut done = acp("acp", "［同じ］|黙って：nemu_memory/memory_write|断る");
        done.acp_open("").unwrap();
        assert!(done.acp_turn(None, "7時に起こして", Some("UklGRg==")).is_err() && !sound::may_retry() && !sound::refused());
        drop(_turn);
        let _turn = sound::Turn::begin();
        // 文字でも断られたら、声のせいにしない（次も声で渡す）
        let mut out = acp("acp-out", "");
        out.acp_open("").unwrap();
        assert!(out.acp_turn(None, "ねえ", Some("UklGRg==")).unwrap_err().contains("quota") && !sound::refused());
        // 声を受け取れない版は、起動のときに分かる（呼んだ側が stream-json で起動し直す）
        assert!(acp("acp-deaf", "").acp_open("").unwrap_err().contains("声を受け取れない"));
        let mut other = acp("acp", "");
        other.setup.model = Some("gemini-9".into());
        assert!(other.acp_open("").unwrap_err().contains("gemini-9"), "ちがうモデルで、黙って答えない");
    }

    /// 文字の話しかけも同じ会話に送れる。止めたら CLI ごと終わらせる
    #[test]
    fn words_go_through_the_same_conversation() {
        let _stop = STOP_IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _one = sound::IN_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let mut agent = acp("acp", "［同じ］うん");
        agent.acp_open("").unwrap();
        assert_eq!(agent.turn(None, "こんにちは").unwrap().text, "聞いた：こんにちは");
        let turn = sound::Turn::begin();
        assert_eq!(agent.acp_turn(None, "ねえ", Some("UklGRg==")).unwrap().text, "うん");
        drop(turn);
        assert_eq!((agent.context_tokens, agent.context_window), (14783, 1048576));
        assert_eq!(agent.turn(None, "またね").unwrap().text, "聞いた：またね");
        STOP.store(true, Ordering::SeqCst);
        let stopped = agent.turn(None, "止めて");
        STOP.store(false, Ordering::SeqCst);
        assert!(stopped.unwrap().stopped && !agent.alive());
    }

    /// `agy models`（12/10 の PC は Gemini 4 Hydrogen の 4 つ）を、モデル 1 つとエフォート 4 つにまとめる
    #[test]
    fn reads_agy_models() {
        // 12/10 の PC（agy 1.5.28）の出力そのまま（名前とタブと見せる名前）。ほかのモデルが出たときの形も足す
        let text = "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\ngemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)\n\
                    gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)\ngemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)\n\
                    gemini-3.1-pro\tGemini 3.1 Pro\n";
        let models = agy_models(text);
        assert_eq!(models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["gemini-4-hydrogen", "gemini-3.1-pro"]);
        assert_eq!(models[0].label, "Gemini 4 Hydrogen");
        assert_eq!(models[0].efforts, ["low", "medium", "high", "xhigh"]);
        assert_eq!(models[0].default_effort.as_deref(), Some("high"));
        assert!(models[0].is_default && !models[1].is_default && models[1].efforts.is_empty());
        // JSON で出ても拾う
        let json = r#"[{"id":"gemini-4-hydrogen-high"},{"id":"gemini-4-hydrogen-low","name":"Gemini 4 Hydrogen (Low)"}]"#;
        assert_eq!(agy_models(&json.replace("},{", "},\n{"))[0].efforts, ["low", "high"]);
    }

    /// Claude Code にモデルの候補を聞くと、一覧が返る（#195 のように「読み込み中…」のままにならない）
    #[test]
    fn lists_models_from_claude() {
        let models = Agent::ask_models(Brain::Claude, fake("claude")).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "fake-big");
        assert!(models[0].is_default);
        assert_eq!(models[0].efforts, ["low", "high"]);
    }

    #[test]
    fn lists_models_from_codex() {
        let models = Agent::ask_models(Brain::Codex, fake("codex")).unwrap();
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].id, "fake-codex");
        assert_eq!(models[0].default_effort.as_deref(), Some("medium"));
    }
}

#[cfg(test)]
mod model_list_tests {
    use super::*;

    fn ids(models: Vec<ModelInfo>) -> Vec<String> {
        models.into_iter().map(|m| m.id).collect()
    }

    #[test]
    fn claude_keeps_only_the_newest_of_each_family() {
        // こうのすけの PC で出ていた並び（overflow の印がない）
        let model = |value: &str, resolved: &str| json!({"value": value, "resolvedModel": resolved, "displayName": value});
        let answer = json!({"models": [
            model("default", "claude-opus-5-5"),
            model("opus", "claude-opus-5-5"),
            model("fable", "claude-fable-5-2"),
            model("sonnet", "claude-sonnet-5-5"),
            model("haiku", "claude-haiku-5-5"),
            model("claude-fable-5-1", "claude-fable-5-1"),
            model("claude-haiku-4-5-20251001", "claude-haiku-4-5-20251001"),
            model("claude-sonnet-5", "claude-sonnet-5"),
            model("claude-opus-5", "claude-opus-5"),
            model("claude-fable-5", "claude-fable-5"),
            model("claude-opus-4-8", "claude-opus-4-8"),
            model("claude-opus-4-6", "claude-opus-4-6"),
            model("claude-sonnet-4-6", "claude-sonnet-4-6"),
            model("claude-opus-5-5", "claude-opus-5-5"),
        ]});
        let models = claude_models(&answer);
        assert!(models[0].is_default);
        assert_eq!(ids(models), ["opus", "fable", "sonnet", "haiku"]);
    }

    #[test]
    fn codex_keeps_only_the_newest_of_each_family() {
        let model = |id: &str, upgrade: Value, hidden: bool| json!({"model": id, "displayName": id, "upgrade": upgrade, "hidden": hidden});
        let answer = json!({"data": [
            model("gpt-6.2-sol", Value::Null, false),
            model("gpt-6.2-astra", Value::Null, false),
            model("gpt-6.1-terra", Value::Null, false),
            model("gpt-6.1-sol", Value::Null, false),
            model("gpt-6-astra", Value::Null, false),
            model("gpt-6-sol", Value::Null, false),
            model("gpt-6-luna", Value::Null, false),
            model("gpt-5.6-luna", json!("gpt-6-luna"), false),
            model("gpt-5.5", json!("gpt-6-sol"), false),
            model("gpt-daybreak-blue-latest", Value::Null, true),
            model("codex-mini", Value::Null, false),
        ]});
        assert_eq!(ids(codex_models(&answer)), ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna", "codex-mini"]);
    }

    #[test]
    fn the_default_stays_even_if_older() {
        let answer = json!({"data": [
            {"model": "gpt-6.2-sol", "upgrade": null},
            {"model": "gpt-6.1-sol", "upgrade": null, "isDefault": true},
        ]});
        assert_eq!(codex_models(&answer).len(), 2);
    }

    #[test]
    fn model_family_reads_version_numbers() {
        assert_eq!(model_family("gpt-6.2-sol"), Some(("sol", vec![6, 2])));
        assert!(model_family("gpt-6.10-sol").unwrap().1 > model_family("gpt-6.9-sol").unwrap().1);
        assert_eq!(model_family("claude-opus-4-8"), Some(("opus", vec![4, 8])));
        assert_eq!(model_family("claude-haiku-4-5-20251001"), Some(("haiku", vec![4, 5])));
        assert!(model_family("claude-opus-5-5").unwrap().1 > model_family("claude-opus-5").unwrap().1);
        assert_eq!(model_family("gpt-5.5"), None);
        assert_eq!(model_family("gpt-daybreak-blue-latest"), None);
        assert_eq!(model_family("opus"), None);
    }
}
