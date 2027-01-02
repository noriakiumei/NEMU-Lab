//! 返事の用意を先に始める（決定 071）。待ち受けで使う人が少し黙ったら、話し終わりと決まる前に、そこまでのことばを頭脳に渡しておく。
//! - 話し終わりと決まったら（`decide` に同じことば）、ふだんの返事（`speak`）が、先に届いた分から続きを受け取る。声も文字も、それまで出さない
//! - 話が続いたら（`cancel`）、頭脳を止めて捨てる。言い終えたことばは、ふだんどおり渡し直す
//! - 決まるまでは、何かを変える道具を動かさない。道具を使おうとしたら、先の用意をやめる（記憶を探す・読むだけは使える）
//!
//! 先に頭脳へ渡すのは Claude Code だけ。Codex はフルアクセスモードだと道具を聞かずに使い、Antigravity は途中で止められないので、起動だけしておく

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::AppHandle;

use super::{chat_table, compose, history, pick, prepare, voice_prompt, Agent, Mind, Room, BUSY, LAST_CHOICE};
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

/// 手がかり（`persona::context`・`talk::for_chat`）を、どのことばについて作るか
#[derive(Debug, Clone, Copy)]
pub enum When<'a> {
    /// もう聞いた（`heard` した）ことば
    Now,
    /// まだ言い終わったと決まっていないことば。それを聞いたものとして作り、何も覚えない
    Ahead(&'a str),
    /// 先の用意のあと、もう聞いたことば。`told` は、先の用意に手がかりを付けたか
    After { told: bool },
}

impl<'a> When<'a> {
    pub fn ahead(self) -> Option<&'a str> {
        match self {
            When::Ahead(text) => Some(text),
            _ => None,
        }
    }

    /// 先に渡した手がかりが、言い終えたことばでは要らなくなった（`text` が空）とき、それを伝える文。前に渡した文 `sent` も空にする
    pub fn gone(self, text: &str, conversation: u64, sent: &mut (u64, String)) -> Option<String> {
        if !text.is_empty() || !matches!(self, When::After { told: true }) {
            return None;
        }
        *sent = (conversation, String::new());
        Some("（NEMU. のアプリから：すぐ前に渡した「内側」「いまの会話」の知らせのうち、ここで渡し直さないものは、もう当てはまらない）\n\n".into())
    }
}

/// 先に頭脳へ渡したことば
#[derive(Debug, PartialEq)]
pub(super) struct Early {
    pub(super) room: Room,
    pub(super) text: String,
    /// 会話の最初のひとことだったか
    pub(super) fresh: bool,
    /// 付けた手がかり（`cues_for` の順）
    pub(super) told: [bool; 2],
    /// 反応の予測を添えていれば Some。中は、当たったときの出だし（決定 103）
    pub(super) guess: Option<Option<String>>,
}

/// いま先に用意していることば（部屋・ことば）と、その扱い。用意していなければ None
static NOW: Mutex<Option<(Room, String, Step)>> = Mutex::new(None);
/// 先に渡したことばの返事が、まだ引き継がれていない・止まりきっていない（どれかの `Agent::early` があるあいだ）
static CLOSED: AtomicBool = AtomicBool::new(false);
/// 先の用意を捨てた回数
static DROPS: AtomicU64 = AtomicU64::new(0);
/// 何かを変える道具が、引き継がれるのを待つ長さ
const OPEN_WAIT: Duration = Duration::from_secs(1);
/// 話し終わりが決まらないまま、これより長く頭脳を待たせない
const LIMIT: Duration = Duration::from_secs(10);
/// 止めてから、頭脳が止まるまで待つ長さ。過ぎたら起動し直す
const SETTLE_LIMIT: Duration = Duration::from_secs(8);
/// 決まる前でも使ってよい道具（読むだけ）
const READS: [&str; 3] = ["mcp__nemu_memory__memory_search", "mcp__nemu_memory__memory_get", "mcp__nemu_memory__my_features"];

fn now() -> std::sync::MutexGuard<'static, Option<(Room, String, Step)>> {
    NOW.lock().unwrap_or_else(|e| e.into_inner())
}

/// 記憶の道具が、何かを変えてよいか（`memory`）。先の用意のあいだは変えない。話が続いても、頭脳が止まりきるまで開けない。
/// ちょうどふだんの返事に引き継がれるところなら、少し待つ（tokio のスレッドの外で呼ぶ）
pub fn may_change() -> bool {
    let (drops, since) = (DROPS.load(Ordering::SeqCst), Instant::now());
    while CLOSED.load(Ordering::SeqCst) {
        if since.elapsed() > OPEN_WAIT {
            return false;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    drops == DROPS.load(Ordering::SeqCst)
}

/// 先に渡したことばの返事が、まだ引き継がれていないか
pub fn preparing() -> bool {
    CLOSED.load(Ordering::SeqCst)
}

/// 先の用意が引き継がれた・終わった
pub(super) fn open() {
    CLOSED.store(false, Ordering::SeqCst);
}

/// 話が続いた・聞くのをやめた：先の用意を捨てる
pub fn cancel() {
    decide(None);
}

/// 使う人のことばが決まった。先に用意したことばと、部屋もことばも同じなら続きを使い、違えば捨てる
pub(super) fn decide(said: Option<(Room, &str)>) {
    if let Some((room, early, step)) = now().as_mut().filter(|(.., step)| *step == Step::Wait) {
        *step = if said == Some((*room, early.as_str())) { Step::Go } else { Step::Drop };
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
    let owner = memory::active();
    let room = Room::with(owner);
    loop {
        let mut now = now();
        match now.as_ref() {
            None => {
                *now = Some((room, text.to_string(), Step::Wait));
                break;
            }
            // 捨てた用意が止まりきるのを待つ。待たずにやめると、最後の 1 回が抜ける
            Some((.., Step::Drop)) if still() && crate::hear::predict::on() => {}
            Some(_) => return,
        }
        drop(now);
        std::thread::sleep(Duration::from_millis(30));
    }
    let _clear = Clear;
    // `chat_send` は BUSY を立ててから `decide` を呼ぶので、ここで見れば行き違わない
    if !still() || BUSY.load(Ordering::SeqCst) || !crate::consent::ai_allowed() || history::waits(room) {
        return;
    }
    let (brain, setup) = LAST_CHOICE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default();
    let Ok((brain, exe)) = pick(brain) else { return };
    let mind = Mind::new(brain, exe, setup).for_voice(app);
    let Ok(mut agents) = chat_table(&mind).try_lock() else { return };
    let slot = &mut agents[owner as usize];
    if prepare(slot, owner, &mind, false, crate::confirm::full_access(app)).is_err() || step() != Step::Wait {
        return;
    }
    let Some(agent) = slot.as_mut().filter(|a| a.brain == Brain::Claude) else { return };
    let fresh = agent.fresh;
    // 前の先の用意が残っていれば、先に片づける
    let result = agent.drop_early().and_then(|_| {
        crate::hear::pace::ahead();
        let (sent, told) = compose(app, agent, room, &voice_prompt(text, ""), Some(text), When::Ahead(text));
        // 予測はネムとの会話から作る。ほかの子の部屋には渡さない
        let (note, guess) = crate::hear::predict::note(text).filter(|_| room == Room::Nemu).map_or((String::new(), None), |(note, opener)| (note, Some(opener)));
        let early = Early { room, text: text.to_string(), fresh, told, guess };
        agent.ask_early(early, &(sent + &note), step)
    });
    if result.is_err() {
        if let Some(agent) = slot.as_ref() {
            super::give_back(agent);
        }
        *slot = None;
    }
}

/// 使わないほうの頭脳（`table`）に残った先の用意を片づける。用意のあとに設定を変えると、別の頭脳が答える
pub(super) fn leave(table: &Mutex<[Option<Agent>; 2]>) {
    for slot in table.lock().unwrap_or_else(|e| e.into_inner()).iter_mut() {
        if slot.as_mut().is_some_and(|agent| agent.drop_early().is_err()) {
            *slot = None;
        }
    }
}

fn step() -> Step {
    now().as_ref().map_or(Step::Drop, |(.., step)| *step)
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
    pub(super) fn ask_early(&mut self, early: Early, sent: &str, step: impl Fn() -> Step) -> Result<(), String> {
        self.early = Some(early);
        CLOSED.store(true, Ordering::SeqCst);
        self.claude_say(sent)?;
        let since = Instant::now();
        loop {
            match step() {
                Step::Go => return Ok(()),
                Step::Wait if since.elapsed() < LIMIT => {}
                _ => return self.drop_early(),
            }
            let Some(j) = self.receive(Duration::from_millis(30))? else { continue };
            let stop = acts(&j);
            if j["event"]["delta"]["text"].as_str().is_some_and(|text| !text.is_empty()) {
                crate::hear::pace::came_ahead();
            }
            self.replay.push_back(j);
            if stop {
                return self.drop_early();
            }
        }
    }

    /// 使う人のことばが `request` に決まった。先に渡したのが同じことばなら、次の `turn` はその続きを受け取る。違えば捨てる。
    /// 引き継いでも、何かを変える道具は、頼みを登録する（`memory::set_chat`）まで閉じておく（`speak` が開ける）。
    /// 同じことばでも、聞いてから分かった手がかり（気分・思い出したこと・話したくない話題など）が先に渡したものと違えば、頼み直す（`cues` は、まだ渡していない手がかり。`cues_for`）
    /// `again` なら、先に渡したときに分からなかったこと（声の調子）を伝えるので、同じことばでも頼み直す
    pub(super) fn take_early(&mut self, room: Room, request: Option<&str>, again: bool, cues: impl FnOnce(&Agent, &Early) -> String) -> Result<(), String> {
        let Some(early) = self.early.as_ref().filter(|e| e.room == room && Some(e.text.as_str()) == request) else {
            return self.drop_early();
        };
        self.cues = cues(self, early);
        if again || !self.cues.is_empty() {
            return self.drop_early();
        }
        self.guess = self.early.take().and_then(|early| early.guess);
        self.asked = true;
        Ok(())
    }

    /// 頭脳に渡す手がかり：いまの気分・関係・思い出したこと（V2）と、会話の短期記憶（V2.1。気持ちの推測・言い直し・話したくない話題・
    /// 通知で見せたひとこと。ルーティンは頼みの文に入れてある）。前に渡したのと同じなら空。`when` も V2・V2.1 の順
    pub(super) fn cues_for(&self, room: Room, request: Option<&str>, fresh: bool, when: [When; 2]) -> [String; 2] {
        let inner = crate::persona::context(self.owner, room, self.conversation, fresh, when[0]);
        if self.light {
            return [inner, String::new()];
        }
        let toast = request.and_then(|_| crate::tasks::toasted(room)).map(|(c, text)| (c.keys, text));
        let toast = toast.as_ref().map(|(keys, text)| (keys.as_slice(), text.as_str()));
        [inner, crate::talk::for_chat(self.owner, room, self.conversation, fresh, toast, when[1])]
    }

    /// 先に渡したことばの返事をやめさせ、出しかけの行を捨てる。次に話しかけるときに、届いていないことを伝える
    pub(super) fn drop_early(&mut self) -> Result<(), String> {
        if self.early.take().is_none() {
            return Ok(());
        }
        DROPS.fetch_add(1, Ordering::SeqCst);
        crate::hear::pace::dropped();
        let settled = self.settle();
        open();
        settled
    }

    /// 返事をやめさせ、止まるのを待つ
    fn settle(&mut self) -> Result<(), String> {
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

    /// 部屋もことばも同じときだけ続きを使う。決まったあとは変わらない
    #[test]
    fn only_the_same_words_keep_the_early_answer() {
        let after = |decisions: &[Option<(Room, &str)>]| {
            *now() = Some((Room::Nemu, "ラーメン".into(), Step::Wait));
            assert_eq!(step(), Step::Wait);
            decisions.iter().for_each(|d| decide(*d));
            let last = step();
            *now() = None;
            last
        };
        let ramen = Some((Room::Nemu, "ラーメン"));
        assert_eq!(after(&[ramen]), Step::Go);
        assert_eq!(after(&[ramen, None]), Step::Go);
        assert_eq!(after(&[Some((Room::Nemu, "ラーメンとカレー"))]), Step::Drop);
        assert_eq!(after(&[Some((Room::Nelka, "ラーメン"))]), Step::Drop);
        assert_eq!(after(&[None, ramen]), Step::Drop);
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
