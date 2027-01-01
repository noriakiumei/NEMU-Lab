//! Antigravity CLI（`agy --input-format stream-json --output-format stream-json`）との 1 回のやりとり：
//! ことばを 1 行送り、`step_update` の `text_delta` を少しずつ流し、`result` で返事を終える。
//! agy には性格の文を渡す引数も、途中で止める・道具の許可を聞く行（control_request）もない。
//! 性格と記憶の道具は起動する場所の `AGENTS.md`・`.agents/mcp_config.json` で渡し（`setup_files`）、
//! 止めるときは CLI ごと終わらせる（次の頼みで起動し直す。記憶は NEMU. 側にあるので消えない）

use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::cli::Brain;
use super::{emit_delta, emit_speech_delta, explain, Agent, Reply, QUIET_LIMIT, STOP};

/// agy を起動する場所（この頭脳だけの設定フォルダ）に、性格の文（`AGENTS.md`）と記憶の道具の MCP の設定を置く。
/// agy は起動した場所の `AGENTS.md` を毎回の指示に入れ、`.agents/mcp_config.json` の MCP サーバーをつなぐ。
/// 作業フォルダ（成果物を置く場所）は起動する場所と別なので、指示に書いておく（起動では `--add-dir` で足す）
pub(super) fn setup_files(work: &Path, persona: &str, mcp_url: &str) -> Result<(), String> {
    persona_file(work, persona)?;
    let agents = work.join(".agents");
    std::fs::create_dir_all(&agents).map_err(|e| e.to_string())?;
    let config = json!({ "mcpServers": { "nemu_memory": { "serverUrl": mcp_url } } });
    std::fs::write(agents.join("mcp_config.json"), config.to_string()).map_err(|e| e.to_string())
}

/// 性格の文だけを置く（`agy acp` には、記憶の道具を会話のはじめに渡す。`acp.rs`）
pub(super) fn persona_file(work: &Path, persona: &str) -> Result<(), String> {
    let place = crate::folder::work()?;
    let persona = format!("{persona}\n\n## 作業フォルダ\n成果物のファイルは {} に置く（いまの場所は設定を置くためのフォルダなので、ここには作らない）。", place.display());
    std::fs::write(work.join("AGENTS.md"), persona).map_err(|e| e.to_string())
}

/// 使う人のことばを、agy の stream-json の 1 行にする
pub fn user_line(text: &str) -> Value {
    json!({ "event": "user", "message": { "content": text } })
}

/// 写真の印（［写真：名前］）があれば、そのファイルの場所を書き足す（#505）。
/// agy の stream-json は文しか受け取らないので、画像は agy にファイルを開いて見てもらう（view_file は画像も読める）
pub(super) fn with_photo_paths(text: &str) -> String {
    let photos = crate::photo::attached(text);
    if photos.is_empty() {
        return text.to_string();
    }
    let paths: Vec<String> = photos.iter().map(|p| p.display().to_string()).collect();
    format!("{text}\n\n（添付の写真のファイル：{}。返事の前に、このファイルを開いて画像を見る）", paths.join("、"))
}

/// `step_update` のうち、返事の文の続き（道具の呼び出しや、使う人のことばの写しは外す）
fn reply_delta(j: &Value) -> Option<&str> {
    let step = &j["step_update"];
    (j["event"] == "step_update" && step["step_type"] == "agent_response")
        .then(|| step["text_delta"].as_str())
        .flatten()
        .filter(|d| !d.is_empty())
}

/// stream-json の出力（1 行ずつ）の、最後の `result` の中身
pub fn last_result(out: &str) -> Option<Value> {
    out.lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<Value>(line.trim()).ok())
        .find(|j| j["event"] == "result")
        .map(|j| j["result"].clone())
}

/// `result` が成功か（`status` が SUCCESS）
pub fn result_ok(result: &Value) -> bool {
    result["status"] == "SUCCESS"
}

/// `result` の使ったトークン（会話の長さに使う）
fn result_tokens(result: &Value) -> u64 {
    let usage = &result["usage"];
    usage["total_tokens"]
        .as_u64()
        .unwrap_or_else(|| ["input_tokens", "output_tokens"].iter().filter_map(|k| usage[*k].as_u64()).sum())
}

impl Agent {
    pub(super) fn agy_turn(&mut self, app: Option<&AppHandle>, text: &str) -> Result<Reply, String> {
        self.write(&user_line(&with_photo_paths(text)))?;
        let mut heard = Instant::now();
        let mut streamed = String::new();
        loop {
            // 止める行がないので、止めるときは CLI ごと終わらせる
            if STOP.load(Ordering::SeqCst) {
                crate::ai::kill_tree(&mut self.child);
                let _ = self.child.wait();
                return Ok(Reply { text: streamed.trim().to_string(), stopped: true, reaction: None });
            }
            if heard.elapsed() > QUIET_LIMIT {
                crate::ai::kill_tree(&mut self.child);
                let _ = self.child.wait();
                return Err(format!("{} から返事が来なくなったので、やめたよ", self.brain.label()));
            }
            let Some(j) = self.next(Duration::from_millis(100))? else { continue };
            heard = Instant::now();
            if let Some(delta) = reply_delta(&j) {
                // 道具を呼んだあと、次の文が来たら区切る
                if j["step_update"]["step_index"].as_u64() != self.agy_step && !streamed.is_empty() && !streamed.ends_with('\n') {
                    streamed.push('\n');
                    emit_delta(app, "\n");
                    emit_speech_delta(app, "\n");
                }
                self.agy_step = j["step_update"]["step_index"].as_u64();
                streamed.push_str(delta);
                emit_delta(app, delta);
                emit_speech_delta(app, delta);
                continue;
            }
            match j["event"].as_str() {
                Some("init") => {
                    if let Some(id) = j["conversation_id"].as_str() {
                        self.thread_id = id.to_string();
                    }
                }
                Some("result") => {
                    let result = &j["result"];
                    let tokens = result_tokens(result);
                    if tokens > 0 {
                        self.context_tokens = tokens;
                    }
                    if !result_ok(result) {
                        let detail = result["error"]
                            .as_str()
                            .map(str::to_string)
                            .or_else(|| result["error"]["message"].as_str().map(str::to_string))
                            .unwrap_or_else(|| result["status"].to_string());
                        return Err(explain(Brain::Antigravity, &detail));
                    }
                    let response = result["response"].as_str().unwrap_or("").trim();
                    let text = if response.is_empty() { streamed.trim() } else { response };
                    return Ok(Reply { text: text.to_string(), stopped: false, reaction: None });
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_reply_text_only() {
        let reply = json!({ "event": "step_update", "step_update": { "step_index": 3, "state": "ACTIVE", "step_type": "agent_response", "text_delta": "やっほ〜" } });
        let tool = json!({ "event": "step_update", "step_update": { "step_index": 2, "step_type": "tool", "tool_name": "read_file", "text_delta": "x" } });
        let echo = json!({ "event": "step_update", "step_update": { "step_index": 1, "step_type": "user_input", "text_delta": "こんにちは" } });
        assert_eq!(reply_delta(&reply), Some("やっほ〜"));
        assert_eq!(reply_delta(&tool), None);
        assert_eq!(reply_delta(&echo), None);
    }

    #[test]
    fn reads_the_result() {
        let ok = json!({ "status": "SUCCESS", "response": "2", "usage": { "input_tokens": 10, "output_tokens": 2, "total_tokens": 12 } });
        assert!(result_ok(&ok) && result_tokens(&ok) == 12);
        let no_total = json!({ "status": "SUCCESS", "usage": { "input_tokens": 10, "output_tokens": 2 } });
        assert_eq!(result_tokens(&no_total), 12);
        assert!(!result_ok(&json!({ "status": "ERROR", "error": "authentication required" })));
        assert_eq!(user_line("hi"), json!({ "event": "user", "message": { "content": "hi" } }));
        // 写真の印がなければ、ことばはそのまま
        assert_eq!(with_photo_paths("見て"), "見て");
        let out = format!("{}\nnot json\n{}\n{}\n", json!({ "event": "init" }), json!({ "event": "result", "result": { "status": "SUCCESS", "response": "1" } }), json!({ "event": "result", "result": { "status": "SUCCESS", "response": "2" } }));
        assert_eq!(last_result(&out).unwrap()["response"], "2");
        assert!(last_result("").is_none());
    }
}

/// この PC の Antigravity（agy にログインしていること）で、チャット・1 回だけの頼み・任せる作業を本当に動かす。
/// `cargo test --lib antigravity_real -- --ignored --nocapture --test-threads=1`
#[cfg(test)]
mod real {
    use std::time::Instant;

    use crate::cli::Brain;
    use crate::memory::Owner;
    use super::super::Agent;

    #[test]
    #[ignore]
    fn antigravity_real_chat() {
        let exe = Brain::Antigravity.find().expect("agy がない");
        let url = crate::memory::serve(Owner::Nemu).unwrap();
        let setup = Brain::Antigravity.default_setup();
        let started = Instant::now();
        let mut agent = Agent::start(Brain::Antigravity, &exe, Owner::Nemu, &url, &setup, true, false, true).unwrap();
        let asks = [
            "名前と一人称を、ひとことで教えて",
            "memory_write の道具で、日記に「使う人の好きな色は青」と書いて。書けたら「書いた」とだけ言って",
            "使う人の好きな色は？",
        ];
        for ask in asks {
            let at = started.elapsed();
            let reply = agent.turn(None, ask).unwrap();
            println!("[{:.1}s→{:.1}s] {ask}\n  → {}", at.as_secs_f64(), started.elapsed().as_secs_f64(), reply.text);
        }
        println!("会話={} トークン={}", agent.thread_id, agent.context_tokens);
        let diary = crate::memory::startup_context(Owner::Nemu).unwrap_or_default();
        println!("今日の日記：{diary}");
        assert!(diary.contains("青"), "記憶の道具（HTTP の MCP）で日記に書けていない");
        assert!(agent.alive());
    }

    #[test]
    #[ignore]
    fn antigravity_real_ask_once() {
        let exe = Brain::Antigravity.find().expect("agy がない");
        let started = Instant::now();
        let answer = crate::memory::ask_once_with(Brain::Antigravity, &exe, "1+1 の答えを数字だけで");
        println!("[{:.1}s] {answer:?}", started.elapsed().as_secs_f64());
        assert_eq!(answer.as_deref().map(str::trim), Some("2"));
    }
}
