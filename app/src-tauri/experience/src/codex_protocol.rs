//! 通常版 chat/codex.rs と同じ app-server の JSON-RPC を扱う。
//! CLIの起動、設定・認証の読込、MCP、通信はここに持ち込まない。
use crate::{
    DialogueRequest, ReplyProvider, ReplyRequest, Result, Selection, TokenUsage, Tone, DEADLINE,
    DIALOGUE_INSTRUCTIONS, REPLY_LIMIT,
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

/// 通常版 model/list の生レスポンスから、事前に選んだモデルだけを照合。
/// 自動で上位モデルに置き換えない。権限と課金の承認は別の前提。
#[derive(Debug, Clone)]
pub struct ModelChoice {
    id: String,
    effort: &'static str,
}
impl ModelChoice {
    pub fn from_catalog(catalog: &Value, chosen: &str) -> Result<Self> {
        if chosen.is_empty()
            || chosen.len() > 96
            || !chosen
                .bytes()
                .all(|x| x.is_ascii_alphanumeric() || b"._-".contains(&x))
        {
            return Err("invalid model".into());
        }
        let mut matches = catalog["data"]
            .as_array()
            .ok_or("missing list")?
            .iter()
            .filter(|v| v["model"] == chosen);
        let item = matches.next().ok_or("missing model")?;
        if matches.next().is_some() || item["hidden"] == true || !item["upgrade"].is_null() {
            return Err("ambiguous model".into());
        }
        let efforts = item["supportedReasoningEfforts"]
            .as_array()
            .ok_or("no effort")?;
        let effort = ["low", "minimal"]
            .into_iter()
            .find(|v| efforts.iter().any(|e| e["reasoningEffort"] == *v))
            .ok_or("no low effort")?;
        Ok(Self {
            id: chosen.into(),
            effort,
        })
    }
    pub fn id(&self) -> &str {
        &self.id
    }
    pub fn effort(&self) -> &str {
        self.effort
    }
}
fn usage(p: &Value) -> Option<TokenUsage> {
    let last = &p["tokenUsage"]["last"];
    let num = |key: &str| last[key].as_u64().and_then(|x| u32::try_from(x).ok());
    let input = num("inputTokens")?;
    let cached = num("cachedInputTokens").filter(|v| *v <= input);
    Some(TokenUsage {
        input,
        output: num("outputTokens")?,
        cached,
    })
}
/// 1ターン専用の隔離済みスレッド。実接続には別途認可と起動側の権限制限が必要。
pub trait CodexChannel {
    fn thread(&self) -> &str;
    fn model(&self) -> Option<&ModelChoice> {
        None
    }
    fn send(&self, frame: &Value) -> Result<()>;
    fn next(&self, remaining: Duration) -> Result<Vec<u8>>;
}
pub struct CodexProvider<C>(pub C);

/// 本文に関わらない既知の通知だけを識別。JSON-RPC要求・エラー・応答は除く。
pub fn codex_notice(msg: &Value, thread: Option<&str>, closing: bool) -> Result<bool> {
    if ["id", "error", "result"]
        .iter()
        .any(|k| msg.get(*k).is_some())
    {
        return Ok(false);
    }
    let p = &msg["params"];
    let method = msg["method"].as_str().unwrap_or_default();
    let scoped = match method {
        "thread/started" if !closing => Some(&p["thread"]["id"]),
        "thread/status/changed" | "thread/readState/changed" | "thread/name/updated" => {
            Some(&p["threadId"])
        }
        "thread/closed" if closing => Some(&p["threadId"]),
        _ => None,
    };
    if let Some(id) = scoped {
        let expected = thread.ok_or("unexpected thread")?;
        if id.as_str() != Some(expected)
            || p.get("threadId").is_some_and(|v| v != expected)
            || p.get("turnId").is_some()
        {
            return Err("thread mismatch".into());
        }
        return Ok(true);
    }
    let global = match method {
        "account/rateLimits/updated" => p["rateLimits"].is_object(),
        "account/updated" => {
            p.is_object()
                && (p["authMode"] == "chatgpt"
                    || (p["authMode"].is_null() && p["reason"] == "workspaceRoutingReady"))
        }
        "remoteControl/status/changed" => p["status"] == "disabled",
        "skills/changed" => p.as_object().is_some_and(|v| v.is_empty()),
        "app/list/updated" => p["data"].as_array().is_some_and(Vec::is_empty),
        _ => return Ok(false),
    };
    if !global
        || ["threadId", "turnId", "thread", "turn", "item"]
            .iter()
            .any(|k| p.get(*k).is_some())
    {
        return Err("invalid notice".into());
    }
    Ok(true)
}

fn turn_id(value: &Value) -> Result<&str> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128)
        .ok_or_else(|| "turn".into())
}

impl<C: CodexChannel> ReplyProvider for CodexProvider<C> {
    fn select(&self, _: &ReplyRequest) -> Result<Selection> {
        Err("use conversation".into())
    }
    fn compose(&self, q: &DialogueRequest) -> Result<Vec<u8>> {
        self.compose_packet(q, &q.encode()?, &mut None)
    }
    fn compose_packet(
        &self,
        _: &DialogueRequest,
        packet: &[u8],
        counts: &mut Option<TokenUsage>,
    ) -> Result<Vec<u8>> {
        let deadline = Instant::now() + DEADLINE;
        let payload = std::str::from_utf8(packet).map_err(|_| "encode")?;
        let thread = self.0.thread();
        if thread.is_empty() {
            return Err("no isolated thread".into());
        }
        let mut frame = json!({"id":1,"method":"turn/start","params":{
            "threadId":thread,
            "input":[{"type":"text","text":format!("{DIALOGUE_INSTRUCTIONS}\n{payload}"),"text_elements":[]}],
            "approvalPolicy":"never","sandboxPolicy":{"type":"readOnly","networkAccess":false}
        }});
        if let Some(model) = self.0.model() {
            frame["params"]["model"] = json!(model.id());
            frame["params"]["effort"] = json!(model.effort());
        }
        self.0.send(&frame)?;
        let mut started: Option<String> = None;
        let mut ack: Option<String> = None;
        let mut complete = false;
        let mut answer = None;
        let mut remaining = 64 * 1024usize;
        for _ in 0..128 {
            let timeout = deadline
                .checked_duration_since(Instant::now())
                .ok_or("deadline")?;
            let bytes = self.0.next(timeout)?;
            remaining = remaining.checked_sub(bytes.len()).ok_or("frame budget")?;
            let msg: Value = serde_json::from_slice(&bytes).map_err(|_| "rpc")?;
            if msg.get("error").is_some() {
                return Err(if msg["error"]["code"] == 429 {
                    "quota"
                } else {
                    "server error"
                }
                .into());
            }
            if msg.get("id").is_some() {
                if msg.get("method").is_some() || msg["id"] != 1 || ack.is_some() {
                    return Err("unexpected server request".into());
                }
                let id = turn_id(&msg["result"]["turn"]["id"])?;
                if started.as_deref().is_some_and(|s| s != id)
                    || msg["result"].get("threadId").is_some_and(|v| v != thread)
                {
                    return Err("turn mismatch".into());
                }
                ack = Some(id.to_owned());
                if complete {
                    return answer.ok_or("no final".into());
                }
                continue;
            }
            if codex_notice(&msg, Some(thread), false)? {
                continue;
            }
            if complete || msg.get("result").is_some() {
                return Err("unexpected event".into());
            }
            let p = &msg["params"];
            let method = msg["method"].as_str().ok_or("method")?;
            let actual = p["threadId"].as_str().ok_or("missing thread id")?;
            if actual != thread {
                return Err("thread mismatch".into());
            }
            if method == "turn/started" {
                let id = turn_id(&p["turn"]["id"])?;
                if started.is_some()
                    || ack.as_deref().is_some_and(|s| s != id)
                    || p.get("turnId").is_some_and(|v| v != id)
                {
                    return Err("turn mismatch".into());
                }
                started = Some(id.to_owned());
                continue;
            }
            let id = started.as_deref().ok_or("no turn")?;
            if method == "turn/completed" {
                if p["turn"]["id"] != id
                    || p["turn"]["status"] != "completed"
                    || p.get("turnId").is_some_and(|v| v != id)
                    || !p["turn"]["error"].is_null()
                {
                    return Err("interrupted".into());
                }
                if ack.is_none() {
                    complete = true;
                    continue;
                }
                return answer.ok_or("no final".into());
            }
            if p["turnId"] != id {
                return Err("turn mismatch".into());
            }
            match method {
                "item/completed" | "item/started" => {
                    let item = &p["item"];
                    match item["type"].as_str() {
                        Some("userMessage" | "reasoning") => {}
                        Some("agentMessage") => {
                            if method == "item/completed"
                                // CLIでphaseが省略されても、候補は1件だけ。
                                // turn完了と、呼び出し側の構造・内容検証は必須。
                                && (item["phase"].is_null()
                                    || matches!(
                                        item["phase"].as_str(),
                                        Some("final_answer" | "finalAnswer")
                                    ))
                            {
                                let text = item["text"].as_str().ok_or("bad final")?;
                                if answer.is_some() || text.len() > REPLY_LIMIT {
                                    return Err("invalid final".into());
                                }
                                answer = Some(text.as_bytes().to_vec());
                            }
                        }
                        _ => return Err("unexpected tool or item".into()),
                    }
                }
                "item/agentMessage/delta"
                | "item/reasoning/summaryTextDelta"
                | "item/reasoning/summaryPartAdded"
                | "item/reasoning/textDelta" => {}
                "thread/tokenUsage/updated" => {
                    *counts = usage(p);
                }
                _ => return Err("unsupported event".into()),
            }
        }
        Err("too many events".into())
    }
}

/// 実プロセスを必要としない従来の診断用チャンネル。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MockMode {
    Friendly,
    Quiet,
    Disconnected,
    Invalid,
    Quota,
}
pub struct ReplayChannel {
    mode: MockMode,
    frames: std::cell::RefCell<std::collections::VecDeque<Vec<u8>>>,
}
impl ReplayChannel {
    pub fn new(mode: MockMode) -> Self {
        Self {
            mode,
            frames: Default::default(),
        }
    }
}
impl CodexChannel for ReplayChannel {
    fn thread(&self) -> &str {
        "fixture"
    }
    fn send(&self, frame: &Value) -> Result<()> {
        if self.mode == MockMode::Disconnected {
            return Err("offline".into());
        }
        if self.mode == MockMode::Quota {
            self.frames.borrow_mut().push_back(
                json!({"id":1,"error":{"code":429}})
                    .to_string()
                    .into_bytes(),
            );
            return Ok(());
        }
        let payload = frame["params"]["input"][0]["text"]
            .as_str()
            .and_then(|s| s.split_once('\n'))
            .ok_or("payload")?
            .1;
        let q: Value = serde_json::from_str(payload).map_err(|_| "request")?;
        let quiet = self.mode == MockMode::Quiet
            || q["style"]["caution"] == true
            || q["energy"] == 0
            || q["style"]["trust"] == 0;
        let reply = if let Some(choice) = q["choices"][usize::from(quiet)].as_str() {
            choice
        } else if let Some(t) = q["voice"].get("tone") {
            serde_json::from_value::<Tone>(t.clone())
                .map_err(|_| "tone")?
                .line(quiet)
        } else if quiet {
            "少しだけ話す？"
        } else if q["style"]["closeness"] != 0 {
            "もうちょっと話す？"
        } else if q["style"]["skill"] == 2 {
            "どこから試してみる？"
        } else {
            "今はどんな気分？"
        };
        let mut output = json!({"turn":q["turn"],"act":q["act"],"refs":q["refs"],"text":reply});
        if self.mode == MockMode::Invalid {
            output["memory"] = json!("forbidden");
        }
        let mut frames = self.frames.borrow_mut();
        for event in [
            json!({"id":1,"result":{"turn":{"id":"t"}}}),
            json!({"method":"turn/started","params":{"threadId":"fixture","turn":{"id":"t"}}}),
            json!({"method":"item/agentMessage/delta","params":{"threadId":"fixture","turnId":"t","delta":"ignored"}}),
            json!({"method":"item/completed","params":{"threadId":"fixture","turnId":"t","item":{"type":"agentMessage","phase":"final_answer","text":output.to_string()}}}),
            json!({"method":"turn/completed","params":{"threadId":"fixture","turn":{"id":"t","status":"completed"}}}),
        ] {
            frames.push_back(event.to_string().into_bytes())
        }
        Ok(())
    }
    fn next(&self, _: Duration) -> Result<Vec<u8>> {
        self.frames
            .borrow_mut()
            .pop_front()
            .ok_or("no frame".into())
    }
}
// 初回の実接続を想定した予約のみ。CLIの起動、権限の付与、追加購入はできない。
// 新規試験の専用ディレクトリに作る。通常の記憶DBから独立し、失敗時も返却しない。
pub const PILOT_LIMIT: u8 = 5;
#[derive(Default)]
pub struct PilotChecks {
    pub approved: bool,
    pub synthetic_only: bool,
    pub isolated: bool,
    pub no_extra_charges: bool,
    pub development_reserve_confirmed: bool,
}
impl PilotChecks {
    /// ネイティブ側で承認を確認した単発の手動試験用。IPCの引数にはしない。
    pub fn reserve_manual(&self, dir: &std::path::Path, round: u8) -> Result<()> {
        if !self.approved
            || !self.synthetic_only
            || !self.isolated
            || !self.no_extra_charges
            || !self.development_reserve_confirmed
            || !(1..=PILOT_LIMIT).contains(&round)
        {
            return Err("pilot blocked".into());
        }
        if dir.file_name() != Some(std::ffi::OsStr::new("single-codex-pilot")) || !dir.is_absolute()
        {
            return Err("pilot scope".into());
        }
        let marker = |n| dir.join(format!("reserved-{n}"));
        if round > 1 && !marker(round - 1).is_file() {
            return Err("pilot sequence".into());
        }
        let ticket = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(marker(round))
            .map_err(|_| "pilot slot unavailable")?;
        ticket.sync_all().map_err(|_| "pilot ledger".into())
    }
}
