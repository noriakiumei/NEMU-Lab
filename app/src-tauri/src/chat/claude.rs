//! Claude Code（stream-json）との 1 回のやりとり：ことばを送り、返事を少しずつ流し、道具の許可に答える

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::cli::Brain;
use super::{emit_delta, emit_speech_delta, explain, tool_allowed, Agent, Reply, QUIET_LIMIT, START_LIMIT, STOP};

impl Agent {
    // ---- Claude Code ----
    /// control_request を送って、答えを待つ（返事を作っていないときだけ使う）
    pub(super) fn claude_control(&mut self, request: Value) -> Result<Value, String> {
        let id = format!("c{}", self.next_id);
        self.next_id += 1;
        self.write(&json!({ "type": "control_request", "request_id": id, "request": request }))?;
        let since = Instant::now();
        loop {
            if since.elapsed() > START_LIMIT {
                return Err("Claude Code が答えなかった".into());
            }
            let Some(j) = self.next(Duration::from_millis(200))? else { continue };
            let response = &j["response"];
            if j["type"] == "control_response" && response["request_id"] == id.as_str() {
                if response["subtype"] == "success" {
                    return Ok(response["response"].clone());
                }
                return Err(explain(Brain::Claude, response["error"].as_str().unwrap_or("")));
            }
        }
    }

    /// 使う人のことばを送る（返事は待たない）
    pub(super) fn claude_say(&mut self, text: &str) -> Result<(), String> {
        // 写真の印（［写真：名前］）があれば、その画像もことばと一緒に渡す（#505）
        let photos = crate::photo::attached(text);
        let content = if photos.is_empty() {
            json!(text)
        } else {
            use base64::Engine;
            let mut blocks = vec![json!({ "type": "text", "text": text })];
            for path in &photos {
                let Ok(bytes) = std::fs::read(path) else { continue };
                let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                blocks.push(json!({
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": crate::photo::mime_of(&name),
                        "data": base64::engine::general_purpose::STANDARD.encode(bytes),
                    },
                }));
            }
            json!(blocks)
        };
        self.write(&json!({ "type": "user", "message": { "role": "user", "content": content } }))
    }

    /// 作っている返事を止める
    pub(super) fn claude_interrupt(&mut self, id: &str) -> Result<(), String> {
        self.write(&json!({ "type": "control_request", "request_id": id, "request": { "subtype": "interrupt" } }))
    }

    pub(super) fn claude_turn(&mut self, app: Option<&AppHandle>, text: &str) -> Result<Reply, String> {
        // 先に用意していたら（`early.rs`）、もう送ってある
        if !std::mem::take(&mut self.asked) {
            self.claude_say(text)?;
        }
        // CLI が最後に何か出したとき（使う人に確認しているあいだも数えない）
        let mut heard = Instant::now();
        let mut sent_interrupt = false;
        let mut streamed = String::new();
        // うしろで動いているサブエージェントの数。0 でない間の result は「途中の返事」で、
        // 終わると Claude Code が自分で次の返事を始めるので、それも待ってから返す
        let mut background = 0;
        let mut parts: Vec<String> = Vec::new();
        let mut part_from = 0;
        loop {
            if !sent_interrupt && (STOP.load(Ordering::SeqCst) || heard.elapsed() > QUIET_LIMIT) {
                sent_interrupt = true;
                self.claude_interrupt(&format!("i{}", heard.elapsed().as_millis()))?;
            }
            if heard.elapsed() > QUIET_LIMIT + Duration::from_secs(10) {
                return Err(format!("{} から返事が来なくなったので、やめたよ", self.brain.label()));
            }
            let Some(j) = self.next(Duration::from_millis(100))? else { continue };
            heard = Instant::now();
            match j["type"].as_str() {
                // 道具を使っていいか（コネクタ #183）
                Some("control_request") if j["request"]["subtype"] == "can_use_tool" => {
                    let answer = match tool_allowed(app, &j["request"]) {
                        Ok(()) => json!({ "behavior": "allow", "updatedInput": j["request"]["input"] }),
                        Err(message) => json!({ "behavior": "deny", "message": message }),
                    };
                    heard = Instant::now();
                    self.write(&json!({
                        "type": "control_response",
                        "response": { "subtype": "success", "request_id": j["request_id"], "response": answer },
                    }))?;
                }
                Some("stream_event") => {
                    let event = &j["event"];
                    if event["type"] == "content_block_start" && event["content_block"]["type"] == "tool_use" {
                        crate::hear::pace::tool();
                    }
                    if event["type"] == "content_block_delta" {
                        if let Some(delta) = event["delta"]["text"].as_str() {
                            streamed.push_str(delta);
                            let delta = self.echo.unrepeated(delta);
                            emit_delta(app, &delta);
                            emit_speech_delta(app, &delta);
                        }
                    }
                    // 道具を呼んだあと、次の文が来たら区切る
                    if event["type"] == "message_start" && !streamed.is_empty() && !streamed.ends_with('\n') {
                        streamed.push('\n');
                        emit_delta(app, "\n");
                        emit_speech_delta(app, "\n");
                    }
                }
                // 会話の長さ（日記に残す頼みを出すかを決める。`chat::flush_if_long`）
                Some("assistant") => {
                    let usage = &j["message"]["usage"];
                    let tokens: u64 = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
                        .iter()
                        .filter_map(|k| usage[*k].as_u64())
                        .sum();
                    if tokens > 0 {
                        self.context_tokens = tokens;
                    }
                }
                // Claude Code が会話を詰めた。次に長くなったら、また日記に残してもらう
                Some("system") if j["subtype"] == "compact_boundary" => self.flushed = false,
                Some("system") if j["subtype"] == "background_tasks_changed" => {
                    background = j["tasks"].as_array().map_or(0, Vec::len);
                }
                Some("result") => {
                    if let Some(window) = j["modelUsage"]
                        .as_object()
                        .and_then(|m| m.values().filter_map(|v| v["contextWindow"].as_u64()).max())
                        .filter(|w| *w > 0)
                    {
                        self.context_window = window;
                    }
                    let ok = !crate::cli::claude_result_is_error(&j);
                    let result = j["result"].as_str().unwrap_or("").trim().to_string();
                    // 止めたときの結果は error_during_execution。本当のエラーと見分ける
                    if sent_interrupt && STOP.load(Ordering::SeqCst) {
                        // うしろのサブエージェントは止めても動き続け、あとで出す行が次の頼みの返事に混ざる。
                        // 使う人が止めたので、CLI ごと終わらせる（次の頼みで起動し直す。記憶は NEMU. 側にあるので消えない）
                        if background > 0 {
                            crate::ai::kill_tree(&mut self.child);
                            let _ = self.child.wait();
                        }
                        return Ok(Reply { text: streamed.trim().to_string(), stopped: true, reaction: None });
                    }
                    if sent_interrupt {
                        return Err(format!("{} から返事が来なくなったので、やめたよ", self.brain.label()));
                    }
                    if ok {
                        let text = if result.is_empty() { streamed[part_from..].trim().to_string() } else { result };
                        parts.push(text);
                        part_from = streamed.len();
                        if background > 0 {
                            continue;
                        }
                        return Ok(Reply { text: parts.join("\n\n"), stopped: false, reaction: None });
                    }
                    return Err(explain(self.brain, &format!("{} {result}", j["subtype"])));
                }
                _ => {}
            }
        }
    }
}
