//! Codex（app-server の JSON-RPC）との 1 回のやりとり：会話を始め、ことばを送り、承認・問い合わせに答える

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::cli::Brain;
use super::{choose_option, clip, elicitation_question, emit_delta, emit_speech_delta, explain, instructions, permitted, Agent, Reply, QUIET_LIMIT, START_LIMIT, STOP};

impl Agent {
    // ---- Codex（app-server） ----
    /// app-server とあいさつする（最初に1回）
    pub(super) fn codex_hello(&mut self) -> Result<(), String> {
        self.codex_request(
            "initialize",
            json!({ "clientInfo": { "name": "nemu", "title": "NEMU.", "version": "0.1.0" }, "capabilities": null }),
        )?;
        self.write(&json!({ "method": "initialized", "params": {} }))
    }

    pub(super) fn codex_start(&mut self, mcp_url: &str, desktop: bool) -> Result<(), String> {
        self.codex_hello()?;
        let cwd = crate::folder::work()?.to_string_lossy().to_string();
        let thread = self.codex_request(
            "thread/start",
            json!({
                "cwd": cwd,
                "model": self.setup.model,
                "developerInstructions": instructions(self.owner, desktop),
                "ephemeral": true,
                "config": {
                    "mcp_servers.nemu_memory.url": mcp_url,
                    "mcp_servers.nemu_memory.default_tools_approval_mode": "approve",
                },
            }),
        )?;
        self.thread_id = thread["thread"]["id"]
            .as_str()
            .ok_or("Codex の会話を始められなかった")?
            .to_string();
        Ok(())
    }

    /// リクエストを送る。番号を返す
    fn codex_send(&mut self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.write(&json!({ "id": id, "method": method, "params": params }))?;
        Ok(id)
    }

    /// リクエストを送って、答えを待つ（起動のときだけ使う）
    pub(super) fn codex_request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.codex_send(method, params)?;
        let since = Instant::now();
        loop {
            if since.elapsed() > START_LIMIT {
                return Err("Codex が起動しなかった".into());
            }
            let Some(j) = self.next(Duration::from_millis(200))? else { continue };
            if self.codex_answer_server(&j, None, false)? {
                continue;
            }
            if j.get("method").is_none() && j["id"].as_u64() == Some(id) {
                if let Some(error) = j.get("error") {
                    return Err(explain(Brain::Codex, &error.to_string()));
                }
                return Ok(j["result"].clone());
            }
        }
    }

    /// CLI からの問い合わせ（承認など）に答える。問い合わせだったら true。
    /// フルアクセスモードなら、外への書き込みのほかは聞かずに OK する。オフなら使う人に聞く（監査③：前はコネクタの問い合わせを、聞かずに OK していた）。
    /// 起動のとき（`in_turn` でない）は聞けないので断る。形は Codex 0.167 の `codex app-server generate-json-schema` で確かめた
    fn codex_answer_server(&mut self, j: &Value, app: Option<&AppHandle>, in_turn: bool) -> Result<bool, String> {
        let (Some(id), Some(method)) = (j.get("id"), j["method"].as_str()) else {
            return Ok(false);
        };
        let params = &j["params"];
        // 何を聞くかは、共通の権限判定で決める（`policy.rs`）
        let allowed = |action: crate::policy::Action| {
            in_turn && permitted(app, &action)
        };
        let ask = |what: &str| allowed(crate::policy::Action::Request(what));
        let result = match method {
            // コネクタの道具を使う前の問い合わせ。道具の名前と中身で決める
            "mcpServer/elicitation/request" if params["_meta"]["codex_approval_kind"] == "mcp_tool_call" => {
                let meta = &params["_meta"];
                let name = format!("mcp__{}__{}", params["serverName"].as_str().unwrap_or(""), meta["tool_name"].as_str().unwrap_or(""));
                let input = meta["tool_params"].to_string();
                let tool = crate::policy::Action::Tool { name: &name, input: &input };
                // 外への書き込みなら、中身も見せて聞く。ほかは、下のふつうの問い合わせと同じ
                if if crate::policy::is_outward(&tool) { allowed(tool) } else { ask(&elicitation_question(params)) } {
                    json!({ "action": "accept", "content": {} })
                } else {
                    json!({ "action": "decline", "content": null })
                }
            }
            // コネクタ（MCP サーバー）が、使う人に聞きたいことがある（フォームか、開いてほしい URL）
            "mcpServer/elicitation/request" => {
                let ok = ask(&elicitation_question(params));
                if ok {
                    json!({ "action": "accept", "content": {} })
                } else {
                    json!({ "action": "decline", "content": null })
                }
            }
            "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
                let action = if method.contains("commandExecution") {
                    crate::policy::Action::Command(params["command"].as_str().unwrap_or(""))
                } else {
                    crate::policy::Action::WriteFiles
                };
                json!({ "decision": if allowed(action) { "accept" } else { "decline" } })
            }
            // サンドボックスの外の読み書き・ネットワークを、このターンだけ使わせてほしい
            "item/permissions/requestApproval" => {
                let reason = params["reason"].as_str().unwrap_or("").trim();
                let what = if reason.is_empty() {
                    "ふだんより広い権限（ファイル・ネットワーク）を使っていい？".to_string()
                } else {
                    format!("ふだんより広い権限を使っていい？（{}）", clip(reason, 80))
                };
                let granted = if ask(&what) { params["permissions"].clone() } else { json!({}) };
                json!({ "permissions": granted, "scope": "turn" })
            }
            // 道具を使う前の問い合わせ（選択肢つきの質問）。OK なら「許可」の選択肢、だめなら「断る」の選択肢を選ぶ
            "item/tool/requestUserInput" => {
                let mut answers = serde_json::Map::new();
                for question in params["questions"].as_array().into_iter().flatten() {
                    let text = question["question"].as_str().unwrap_or("");
                    let labels: Vec<&str> = question["options"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|o| o["label"].as_str())
                        .collect();
                    let pick = choose_option(&labels, ask(&format!("{}（{}）", clip(text, 100), labels.join("／"))));
                    let id = question["id"].as_str().unwrap_or("").to_string();
                    answers.insert(id, json!({ "answers": pick.into_iter().collect::<Vec<_>>() }));
                }
                json!({ "answers": answers })
            }
            _ => json!({}),
        };
        self.write(&json!({ "id": id, "result": result }))?;
        Ok(true)
    }

    pub(super) fn codex_turn(&mut self, app: Option<&AppHandle>, text: &str) -> Result<Reply, String> {
        let thread_id = self.thread_id.clone();
        // 写真の印（［写真：名前］）があれば、その画像もことばと一緒に渡す（#505）
        let mut input = vec![json!({ "type": "text", "text": text, "text_elements": [] })];
        input.extend(crate::photo::attached(text).into_iter().map(|path| json!({ "type": "localImage", "path": path })));
        // 画面のないとき（eval）は、フルアクセスモードの既定（オン）と同じにする
        let full = app.is_none_or(crate::confirm::full_access);
        let start_id = self.codex_send(
            "turn/start",
            json!({
                "threadId": thread_id,
                "input": input,
                "model": self.setup.model,
                "effort": self.setup.effort,
                // フルアクセスモードなら何でもできる。ただし、外への書き込みを見分けるために、どの道具も先に NEMU. に聞いてもらう
                // （ほとんどは `policy.rs` がその場で許す。"never" だと、頼んでいない Issue も止められない）。オフなら、作業フォルダの外を書くときやコマンドの前に聞いてくる
                "approvalPolicy": if full { "untrusted" } else { "on-request" },
                "sandboxPolicy": if full {
                    json!({ "type": "dangerFullAccess" })
                } else {
                    json!({ "type": "workspaceWrite", "writableRoots": [], "networkAccess": true, "excludeTmpdirEnvVar": false, "excludeSlashTmp": false })
                },
            }),
        )?;
        // CLI が最後に何か出したとき
        let mut heard = Instant::now();
        let mut turn_id: Option<String> = None;
        let mut sent_interrupt = false;
        let mut streamed = String::new();
        let mut answer: Option<String> = None;
        // 最終の返事の item（声は、途中の作業の報告を読まない）
        let mut final_item: Option<String> = None;
        loop {
            if !sent_interrupt && (STOP.load(Ordering::SeqCst) || heard.elapsed() > QUIET_LIMIT) {
                if let Some(turn) = &turn_id {
                    sent_interrupt = true;
                    let params = json!({ "threadId": thread_id, "turnId": turn });
                    self.codex_send("turn/interrupt", params)?;
                }
            }
            if heard.elapsed() > QUIET_LIMIT + Duration::from_secs(10) {
                return Err("Codex から返事が来なくなったので、やめたよ".into());
            }
            let Some(j) = self.next(Duration::from_millis(100))? else { continue };
            heard = Instant::now();
            if self.codex_answer_server(&j, app, true)? {
                // 使う人が確認カードを読んでいたあいだは、Codex が黙っていた時間に数えない
                heard = Instant::now();
                continue;
            }
            // turn/start への答えがエラーなら、話しかけられなかった
            if j.get("method").is_none() {
                if j["id"].as_u64() == Some(start_id) {
                    if let Some(error) = j.get("error") {
                        return Err(explain(Brain::Codex, &error.to_string()));
                    }
                }
                continue;
            }
            let p = &j["params"];
            match j["method"].as_str().unwrap_or("") {
                "item/started" if !matches!(p["item"]["type"].as_str(), Some("agentMessage" | "userMessage" | "reasoning")) => crate::hear::pace::tool(),
                "turn/started" => turn_id = p["turn"]["id"].as_str().map(str::to_string),
                "item/started" if p["item"]["type"] == "agentMessage" => {
                    let last = p["item"]["phase"] == "final_answer" || p["item"]["phase"] == "finalAnswer";
                    final_item = p["item"]["id"].as_str().filter(|_| last).map(str::to_string);
                    // 作業の報告と次の文を、画面でつなげない（最終の返事が黒板で始まるとき、行の頭でないと図にならない）
                    if !streamed.is_empty() && !streamed.ends_with('\n') {
                        streamed.push('\n');
                        emit_delta(app, "\n");
                    }
                }
                "item/agentMessage/delta" => {
                    if let Some(delta) = p["delta"].as_str() {
                        streamed.push_str(delta);
                        emit_delta(app, delta);
                        if final_item.is_some() && final_item.as_deref() == p["itemId"].as_str() {
                            emit_speech_delta(app, delta);
                        }
                    }
                }
                "item/completed" if p["item"]["type"] == "agentMessage" => {
                    answer = p["item"]["text"].as_str().map(str::to_string);
                }
                // 会話の長さ（日記に残す頼みを出すかを決める。`chat::flush_if_long`）
                "thread/tokenUsage/updated" => {
                    let usage = &p["tokenUsage"];
                    let last = &usage["last"];
                    self.context_tokens = last["inputTokens"].as_u64().unwrap_or(0) + last["outputTokens"].as_u64().unwrap_or(0);
                    if let Some(window) = usage["modelContextWindow"].as_u64().filter(|w| *w > 0) {
                        self.context_window = window;
                    }
                }
                // Codex が会話を詰めた。次に長くなったら、また日記に残してもらう
                "thread/compacted" => self.flushed = false,
                "turn/completed" => {
                    let status = p["turn"]["status"].as_str().unwrap_or("");
                    if status == "interrupted" || (sent_interrupt && STOP.load(Ordering::SeqCst)) {
                        if !STOP.load(Ordering::SeqCst) {
                            return Err("Codex から返事が来なくなったので、やめたよ".into());
                        }
                        return Ok(Reply { text: streamed.trim().to_string(), stopped: true, reaction: None });
                    }
                    if status == "completed" {
                        let text = answer.unwrap_or(streamed).trim().to_string();
                        return Ok(Reply { text, stopped: false, reaction: None });
                    }
                    let message = p["turn"]["error"]["message"].as_str().unwrap_or(status);
                    return Err(explain(Brain::Codex, message));
                }
                _ => {}
            }
        }
    }
}
