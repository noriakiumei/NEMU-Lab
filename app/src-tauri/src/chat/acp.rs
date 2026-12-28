//! Antigravity CLI（`agy acp`、Agent Client Protocol）との 1 回のやりとり。声のまま渡せるのは、こちらだけ（stream-json は文しか受け取らない。決定 092）。
//! 設定で「声のまま渡す」をオンにしたときだけ使う。文字の話しかけも、同じ会話に送る。
//! 道具を使う前に聞いてくるので、共通の権限判定（`policy.rs`）で決める。
//! `session/cancel` で止めた頼みは、次の頼みのときにやり直されるので（agy 1.6.4 で確かめた）、止めるときは CLI ごと終わらせる

use std::path::Path;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use super::agent::work_dir;
use super::{emit_delta, emit_speech_delta, explain, instructions, permitted, sound, Agent, Reply, Setup, QUIET_LIMIT, START_LIMIT, STOP};
use crate::cli::Brain;
use crate::memory::Owner;
use crate::policy::Action;

impl Agent {
    /// 声を受け取れる `agy acp` を起動する。受け取れない版なら Err
    pub(super) fn start_acp(exe: &Path, owner: Owner, mcp_url: &str, setup: &Setup, full: bool) -> Result<Self, String> {
        let work = work_dir()?;
        super::antigravity::persona_file(&work, &instructions(owner, true))?;
        let mut command = crate::cli::command(exe)?;
        command.arg("acp");
        // 作業フォルダと、添付の写真のフォルダ
        command.arg("--add-dir").arg(crate::folder::work()?);
        command.arg("--add-dir").arg(crate::photo::folder()?);
        let mut agent = Agent::spawn(Brain::Antigravity, command, work)?;
        agent.full = full;
        agent.setup = setup.clone();
        agent.owner = owner;
        agent.acp_open(mcp_url)?;
        Ok(agent)
    }

    /// あいさつして、会話を始め、モデルをそろえる
    pub(super) fn acp_open(&mut self, mcp_url: &str) -> Result<(), String> {
        let hello = self.acp_request("initialize", json!({
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": { "name": "nemu", "title": "NEMU.", "version": env!("CARGO_PKG_VERSION") },
        }))?;
        if hello["agentCapabilities"]["promptCapabilities"]["audio"] != true {
            return Err("この版の Antigravity は、声を受け取れない".into());
        }
        let session = self.acp_request("session/new", json!({
            "cwd": self.work.to_string_lossy(),
            "mcpServers": [{ "type": "http", "name": "nemu_memory", "url": mcp_url, "headers": [] }],
        }))?;
        let id = session["sessionId"].as_str().ok_or("Antigravity の会話を始められなかった")?.to_string();
        self.thread_id = id;
        self.acp = true;
        let (model, effort) = crate::cli::agy_choice(&self.setup);
        let options = self.acp_choose(&session["configOptions"], "model", model.as_deref())?;
        self.acp_choose(&options, "thought_level", effort.as_deref())?;
        Ok(())
    }

    /// 会話の設定 `id` を `want` にする。選べなければ Err（ちがうモデルで、黙って答えない）
    fn acp_choose(&mut self, options: &Value, id: &str, want: Option<&str>) -> Result<Value, String> {
        let Some(want) = want else { return Ok(options.clone()) };
        let option = options.as_array().into_iter().flatten().find(|option| option["id"] == id);
        if option.is_some_and(|option| option["currentValue"] == want) {
            return Ok(options.clone());
        }
        let offered = option.is_some_and(|option| option["options"].as_array().into_iter().flatten().any(|value| value["value"] == want));
        if !offered {
            return Err(format!("Antigravity で「{want}」を選べない"));
        }
        let set = self.acp_request("session/set_config_option", json!({ "sessionId": self.thread_id, "configId": id, "value": want }))?;
        Ok(if set["configOptions"].is_array() { set["configOptions"].clone() } else { options.clone() })
    }

    fn acp_send(&mut self, method: &str, params: Value) -> Result<u64, String> {
        let id = self.next_id;
        self.next_id += 1;
        self.write(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))?;
        Ok(id)
    }

    /// リクエストを送って、答えを待つ（起動のときだけ使う）
    fn acp_request(&mut self, method: &str, params: Value) -> Result<Value, String> {
        let id = self.acp_send(method, params)?;
        let since = Instant::now();
        while since.elapsed() < START_LIMIT {
            let Some(j) = self.next(Duration::from_millis(200))? else { continue };
            if self.acp_answer(None, &j)? || j["id"].as_u64() != Some(id) {
                continue;
            }
            return match j.get("error") {
                Some(error) => Err(explain(Brain::Antigravity, &error.to_string())),
                None => Ok(j["result"].clone()),
            };
        }
        Err("Antigravity が起動しなかった".into())
    }

    /// CLI からの問い合わせに答える。問い合わせだったら true。道具の許可のほかは、できないと返す
    fn acp_answer(&mut self, app: Option<&AppHandle>, j: &Value) -> Result<bool, String> {
        let (Some(id), Some(method)) = (j.get("id"), j["method"].as_str()) else { return Ok(false) };
        let answer = if method == "session/request_permission" {
            sound::used();
            let ok = tool_allowed(app, self.full, &j["params"]["toolCall"]);
            let kind = if ok { "allow_once" } else { "reject_once" };
            let option = j["params"]["options"].as_array().into_iter().flatten().find(|option| option["kind"] == kind);
            let outcome = option.map_or(json!({ "outcome": "cancelled" }), |option| json!({ "outcome": "selected", "optionId": option["optionId"] }));
            json!({ "jsonrpc": "2.0", "id": id, "result": { "outcome": outcome } })
        } else {
            json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": "NEMU. にはない" } })
        };
        self.write(&answer)?;
        Ok(true)
    }

    /// `voice` は、添える声（WAV の base64）。声を断られたら、文字だけで頼み直す（道具を使ったあとは、しない）
    pub(super) fn acp_turn(&mut self, app: Option<&AppHandle>, text: &str, voice: Option<&str>) -> Result<Reply, String> {
        let text = super::antigravity::with_photo_paths(text);
        let mut mark = voice.map(|_| sound::Mark::default());
        let prompt = |blocks: Value, session: &str| json!({ "sessionId": session, "prompt": blocks });
        let blocks = match voice {
            Some(sound) => json!([{ "type": "text", "text": format!("{text}\n\n{}", sound::HINT) }, { "type": "audio", "mimeType": "audio/wav", "data": sound }]),
            None => json!([{ "type": "text", "text": text }]),
        };
        let mut id = self.acp_send("session/prompt", prompt(blocks, &self.thread_id))?;
        let mut heard = Instant::now();
        let mut streamed = String::new();
        // 道具を呼んだあと、次の文が来たら区切る
        let mut apart = false;
        loop {
            if STOP.load(Ordering::SeqCst) {
                self.end();
                return Ok(Reply { text: streamed.trim().to_string(), stopped: true, reaction: None });
            }
            if heard.elapsed() > QUIET_LIMIT {
                self.end();
                return Err(format!("{} から返事が来なくなったので、やめたよ", self.brain.label()));
            }
            let Some(j) = self.next(Duration::from_millis(100))? else { continue };
            let asked = self.acp_answer(app, &j)?;
            heard = Instant::now();
            if asked {
                continue;
            }
            if j["method"] == "session/update" {
                let update = &j["params"]["update"];
                match update["sessionUpdate"].as_str() {
                    Some("agent_message_chunk") => {
                        let delta = update["content"]["text"].as_str().unwrap_or("");
                        let shown = mark.as_mut().map_or_else(|| delta.to_string(), |mark| mark.feed(delta));
                        say(app, &mut streamed, &mut apart, &shown);
                    }
                    Some("tool_call") => {
                        sound::used();
                        if let Some(mark) = mark.as_mut() {
                            say(app, &mut streamed, &mut apart, &mark.end());
                            mark.again();
                        }
                        apart = true;
                    }
                    Some("usage_update") => {
                        self.context_tokens = update["used"].as_u64().unwrap_or(self.context_tokens);
                        self.context_window = update["size"].as_u64().filter(|size| *size > 0).unwrap_or(self.context_window);
                    }
                    _ => {}
                }
                continue;
            }
            if j.get("method").is_some() || j["id"].as_u64() != Some(id) {
                continue;
            }
            if let Some(error) = j.get("error") {
                if mark.is_some() && streamed.is_empty() && sound::may_retry() {
                    mark = None;
                    sound::refuse(true);
                    sound::text_only();
                    id = self.acp_send("session/prompt", prompt(json!([{ "type": "text", "text": text }]), &self.thread_id))?;
                    continue;
                }
                // 文字でも断られたなら、声のせいではない（ログイン切れ・使用量の上限など）
                if voice.is_some() && mark.is_none() {
                    sound::refuse(false);
                }
                return Err(explain(Brain::Antigravity, &error.to_string()));
            }
            if let Some(mark) = mark.as_mut() {
                say(app, &mut streamed, &mut apart, &mark.end());
            }
            if streamed.trim().is_empty() && j["result"]["stopReason"] != "end_turn" {
                return Err(explain(Brain::Antigravity, &j["result"]["stopReason"].to_string()));
            }
            return Ok(Reply { text: streamed.trim().to_string(), stopped: false, reaction: None });
        }
    }

    fn end(&mut self) {
        crate::ai::kill_tree(&mut self.child);
        let _ = self.child.wait();
    }
}

/// 返事の文の続きを流す
fn say(app: Option<&AppHandle>, streamed: &mut String, apart: &mut bool, delta: &str) {
    if delta.is_empty() {
        return;
    }
    let gap = std::mem::take(apart) && !streamed.is_empty() && !streamed.ends_with('\n');
    for text in gap.then_some("\n").into_iter().chain([delta]) {
        streamed.push_str(text);
        emit_delta(app, text);
        emit_speech_delta(app, text);
    }
}

/// agy の道具 `call` を使ってよいか。NEMU. の道具は、変えてよいかを道具の側（`memory`）でも見る。
/// フルアクセス（`full`）でなければ、stream-json のときと同じく、ほかの道具は断る
fn tool_allowed(app: Option<&AppHandle>, full: bool, call: &Value) -> bool {
    let input = &call["rawInput"];
    let own = call["name"] == "call_mcp_tool";
    let name = if own {
        format!("mcp__{}__{}", input["ServerName"].as_str().unwrap_or(""), input["ToolName"].as_str().unwrap_or(""))
    } else {
        call["name"].as_str().unwrap_or("").to_string()
    };
    let shown = if own { &input["Arguments"] } else { input }.to_string();
    let action = match input["CommandLine"].as_str() {
        Some(command) if !own => Action::Command(command),
        _ => Action::Tool { name: &name, input: &shown },
    };
    // 声と文字が食い違ったとき・比べた結果が届いていないときは、読むだけの道具と NEMU. の道具のほかは使わせない
    let reads = matches!(action, Action::Tool { .. }) && crate::confirm::looks_read_only(&name);
    (crate::outward::own_tool(&name) || full && (reads || sound::settled().is_ok())) && permitted(app, &action)
}
