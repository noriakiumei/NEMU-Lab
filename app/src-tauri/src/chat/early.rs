//! 返事の用意を先に始める（決定 069）。待ち受けで使う人が少し黙ったら、話し終わりと決まる前に、そこまでのことばを頭脳に渡しておく。
//! - 話し終わりと決まったら（`decide` に同じことば）、ふだんの返事（`speak`）が、先に届いた分から続きを受け取る。声も文字も、それまで出さない
//! - 話が続いたら（`cancel`）、頭脳を止めて捨てる。言い終えたことばは、ふだんどおり渡し直す
//! - 決まるまでは、何かを変える道具を動かさない。道具を使おうとしたら、先の用意をやめる（記憶を探す・読むだけは使える）
//!
//! 先に頭脳へ渡すのは Claude Code だけ。Codex はフルアクセスモードだと道具を聞かずに使い、Antigravity は途中で止められないので、起動だけしておく

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use super::{compose, history, pick, prepare, voice_prompt, Agent, Room, AGENTS, BUSY, LAST_CHOICE};
use crate::cli::Brain;
use crate::memory;

#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) enum Step {
    /// 話し終わりかどうかを待っている
    Wait,
    /// 話し終わった。続きはふだんの返事が受け取る
    Go,
    /// 話が続いた
    Drop,
}

/// いま先に用意していることばと、その扱い。用意していなければ None
static NOW: Mutex<Option<(String, Step)>> = Mutex::new(None);
/// 話し終わりが決まらないまま、これより長く頭脳を待たせない
const LIMIT: Duration = Duration::from_secs(10);
/// 止めてから、頭脳が止まるまで待つ長さ。過ぎたら起動し直す
const SETTLE_LIMIT: Duration = Duration::from_secs(8);
/// 決まる前でも使ってよい道具（読むだけ）
const READS: [&str; 2] = ["mcp__nemu_memory__memory_search", "mcp__nemu_memory__memory_get"];

fn now() -> std::sync::MutexGuard<'static, Option<(String, Step)>> {
    NOW.lock().unwrap_or_else(|e| e.into_inner())
}

/// 話し終わりを待っているところか（このあいだ、記憶の道具は何も変えない。`memory`）
pub fn waiting() -> bool {
    matches!(*now(), Some((_, Step::Wait)))
}

/// 話が続いた・聞くのをやめた：先の用意を捨てる
pub fn cancel() {
    decide(None);
}

/// 使う人のことばが決まった。先に用意したことばと同じなら続きを使い、違えば捨てる
pub(super) fn decide(text: Option<&str>) {
    if let Some((early, step)) = now().as_mut().filter(|(_, step)| *step == Step::Wait) {
        *step = if text == Some(early.as_str()) { Step::Go } else { Step::Drop };
    }
}

/// ここまでのことば `text` で、返事の用意を始める。決まるまで戻らない（別のスレッドで呼ぶ）。
/// `still` は、まだ話が続いていないか。うまくいかなくても何も言わない（言い終えたあとの、ふだんの返事に任せる）
pub fn start(app: &AppHandle, text: &str, still: impl Fn() -> bool) {
    struct Clear;
    impl Drop for Clear {
        fn drop(&mut self) {
            *now() = None;
        }
    }
    {
        let mut now = now();
        if now.is_some() {
            return;
        }
        *now = Some((text.to_string(), Step::Wait));
    }
    let _clear = Clear;
    // `chat_send` は BUSY を立ててから `decide` を呼ぶので、ここで見れば行き違わない
    let owner = memory::active();
    let room = Room::with(owner);
    if !still() || BUSY.load(std::sync::atomic::Ordering::SeqCst) || !crate::consent::ai_allowed() || history::waits(room) {
        return;
    }
    let (brain, setup) = LAST_CHOICE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
    let Ok((brain, exe)) = pick(brain) else { return };
    let setup = setup.resolved(brain);
    let Ok(mut agents) = AGENTS.try_lock() else { return };
    let slot = &mut agents[owner as usize];
    if prepare(slot, owner, brain, &exe, &setup, false, crate::confirm::full_access(app)).is_err() || !waiting() {
        return;
    }
    let Some(agent) = slot.as_mut().filter(|a| a.brain == Brain::Claude) else { return };
    let sent = compose(app, agent, room, &voice_prompt(text), Some(text));
    if agent.ask_early(text, &sent, step).is_err() {
        *slot = None;
    }
}

fn step() -> Step {
    now().as_ref().map_or(Step::Drop, |(_, step)| *step)
}

/// 頭脳が、決まる前に使ってはいけない道具を使おうとしているか
fn acts(j: &Value) -> bool {
    let acts = |block: &Value| {
        block["type"].as_str().is_some_and(|t| t.ends_with("tool_use")) && !block["name"].as_str().is_some_and(|n| READS.contains(&n))
    };
    match j["type"].as_str() {
        Some("control_request") => j["request"]["subtype"] == "can_use_tool",
        Some("stream_event") => acts(&j["event"]["content_block"]),
        Some("assistant") => j["message"]["content"].as_array().is_some_and(|blocks| blocks.iter().any(acts)),
        _ => false,
    }
}

impl Agent {
    /// `sent` を頭脳に渡し、話し終わりが決まるまで、届いた行をためておく。
    /// Err なら、頭脳がもう使えない（起動し直す）
    pub(super) fn ask_early(&mut self, text: &str, sent: &str, step: impl Fn() -> Step) -> Result<(), String> {
        self.claude_say(sent)?;
        self.early = Some(text.to_string());
        let since = Instant::now();
        loop {
            match step() {
                Step::Go => return Ok(()),
                Step::Wait if since.elapsed() < LIMIT => {}
                _ => return self.drop_early(),
            }
            let Some(j) = self.receive(Duration::from_millis(30))? else { continue };
            let stop = acts(&j);
            self.replay.push_back(j);
            if stop {
                return self.drop_early();
            }
        }
    }

    /// 先に渡したことばの返事をやめさせ、出しかけの行を捨てる。次に話しかけるときに、届いていないことを伝える
    pub(super) fn drop_early(&mut self) -> Result<(), String> {
        if self.early.take().is_none() {
            return Ok(());
        }
        self.unheard = true;
        let lines = std::mem::take(&mut self.replay);
        if lines.iter().any(|j| j["type"] == "result") {
            return Ok(());
        }
        for j in &lines {
            self.refuse(j)?;
        }
        self.claude_interrupt("early")?;
        let since = Instant::now();
        while since.elapsed() < SETTLE_LIMIT {
            let Some(j) = self.receive(Duration::from_millis(100))? else { continue };
            if j["type"] == "result" {
                return Ok(());
            }
            self.refuse(&j)?;
        }
        Err("先の用意を止められなかった".into())
    }

    /// 道具を使っていいか聞かれていたら、断る
    fn refuse(&mut self, j: &Value) -> Result<(), String> {
        if j["type"] != "control_request" || j["request"]["subtype"] != "can_use_tool" {
            return Ok(());
        }
        self.write(&json!({
            "type": "control_response",
            "response": { "subtype": "success", "request_id": j["request_id"],
                "response": { "behavior": "deny", "message": "使う人がまだ話している途中なので、いまは使えない" } },
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 同じことばのときだけ続きを使う。決まったあとは変わらない
    #[test]
    fn only_the_same_words_keep_the_early_answer() {
        let after = |decisions: &[Option<&str>]| {
            *now() = Some(("ラーメン".into(), Step::Wait));
            assert!(waiting());
            decisions.iter().for_each(|d| decide(*d));
            let last = step();
            *now() = None;
            last
        };
        assert_eq!(after(&[Some("ラーメン")]), Step::Go);
        assert_eq!(after(&[Some("ラーメン"), None]), Step::Go);
        assert_eq!(after(&[Some("ラーメンとカレー")]), Step::Drop);
        assert_eq!(after(&[None, Some("ラーメン")]), Step::Drop);
        assert!(!waiting());
        assert_eq!(step(), Step::Drop);
    }

    #[test]
    fn only_reading_the_memory_is_allowed_before_the_user_is_done() {
        let block = |kind: &str, name: &str| json!({ "type": "stream_event", "event": { "content_block": { "type": kind, "name": name } } });
        assert!(!acts(&block("tool_use", "mcp__nemu_memory__memory_search")));
        for (kind, name) in [("tool_use", "Bash"), ("tool_use", "mcp__nemu_memory__use_pc"), ("server_tool_use", "web_search")] {
            assert!(acts(&block(kind, name)), "{name}");
        }
        assert!(!acts(&json!({ "type": "stream_event", "event": { "content_block": { "type": "text", "text": "" } } })));
        assert!(acts(&json!({ "type": "control_request", "request": { "subtype": "can_use_tool" } })));
        assert!(acts(&json!({ "type": "assistant", "message": { "content": [{ "type": "tool_use", "name": "Write" }] } })));
        assert!(!acts(&json!({ "type": "result" })));
    }
}
