//! eval（`crate::eval`、#359）から、チャットと同じ NEMU.の頭脳を画面なしで動かす。
//! 指示（性格・記憶）・道具・CLI の起動のしかたは `reply` と同じものを使う。違うのは次の3つだけ：
//! - 画面がないので、返事の途中は流さず、道具の確認はフルアクセスモードの既定（オン）と同じに許す
//! - CLI とやりとりした行を、時刻つきで `trace` のファイルに残す
//! - `use_pc`（PC の操作を任せる）は、アプリがないので「PC を操作できない」と返る

use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::json;

use super::{Agent, Setup};
use crate::cli::Brain;
use crate::memory;

/// 画面なしの会話。`say` で話しかけ、`restart` で会話を終えて（日記に残して）起動し直す
pub struct Session {
    brain: Brain,
    setup: Setup,
    trace: PathBuf,
    agent: Option<Agent>,
}

impl Session {
    /// `setup` は選ばなかったところをチャットと同じ既定で埋めて使う（`Setup::resolved`）
    pub fn new(brain: Brain, setup: Setup, trace: &Path) -> Self {
        Session {
            brain,
            setup: setup.resolved(brain),
            trace: trace.to_path_buf(),
            agent: None,
        }
    }

    /// 1回話しかけて、返事の本文と「途中で止まったか」を返す（`chat::reply` と同じ流れ）
    pub fn say(&mut self, text: &str) -> Result<(String, bool), String> {
        // 前の CLI が終わっていたら（止めたときにサブエージェントごと終わらせた、など）起動し直す
        if self.agent.as_mut().is_some_and(|a| !a.alive()) {
            self.agent = None;
        }
        if self.agent.is_none() {
            let exe = self
                .brain
                .find()
                .ok_or(format!("{} が見つからない", self.brain.label()))?;
            let owner = memory::active();
            let url = memory::serve(owner)?;
            let mut agent = Agent::start(self.brain, &exe, owner, &url, &self.setup, false, false, true)?;
            agent.trace = Some(
                std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&self.trace)
                    .map_err(|e| e.to_string())?,
            );
            self.agent = Some(agent);
        }
        let agent = self.agent.as_mut().expect("直前に入れた");
        let sent = match (agent.fresh, memory::startup_context(agent.owner)) {
            (true, Some(context)) => format!("{context}{text}"),
            _ => text.to_string(),
        };
        agent.fresh = false;
        if let Some(mut file) = agent.trace.as_ref() {
            let ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let _ = writeln!(file, "{}", json!({ "ms": ms, "dir": "say", "line": text }));
        }
        match agent.turn(None, &sent) {
            Ok(reply) => {
                agent.transcript.add(super::Room::Nemu, super::diary::NONE, &super::diary::Said::One(text.into()), &reply.text);
                Ok((reply.text, reply.stopped))
            }
            Err(e) => {
                self.agent = None;
                Err(e)
            }
        }
    }

    /// 実際に使う設定（モデルとエフォート）
    pub fn setup(&self) -> &Setup {
        &self.setup
    }

    /// 会話を終える（使う人がアプリを閉じたときと同じに、最近のやりとりを日記に残す）。次の `say` で起動し直す
    pub fn restart(&mut self) {
        self.agent = None;
    }
}

/// グループチャット（#435）の掛け合いを、本物の CLI で 1 回ためす。画面がないので `chat::group` と同じ順番をここで回す。
/// `cargo test group_sample -- --ignored --nocapture`（Claude Code にログインしていること。記憶はドキュメント\NEMU を使う）
#[cfg(test)]
mod group_sample {
    use super::super::room::{self, Speaker, GROUP_LINES};
    use super::super::{Agent, Setup};
    use crate::cli::Brain;
    use crate::memory::{self, Owner};

    fn start(owner: Owner) -> Agent {
        let exe = Brain::Claude.find().expect("claude がない");
        let url = memory::serve(owner).unwrap();
        let setup = Setup { model: Some("haiku".into()), effort: None };
        Agent::start(Brain::Claude, &exe, owner, &url, &setup, true, false, true).unwrap()
    }

    #[test]
    #[ignore]
    fn group_sample() {
        let mut agents = [start(Owner::Nemu), start(Owner::Nelka)];
        let mut log: Vec<(Speaker, String)> = Vec::new();
        let mut seen = [0usize; 2];
        let mut last = None;
        let asks = std::env::var("NEMU_GROUP_ASKS").unwrap_or_else(|_| "おはよ〜。二人とも今日なにしてた？|ネルカ、今日の夕飯なに？|ネム、新しいガチャどうだった？".into());
        for ask in asks.split('|') {
            println!("\n使う人: {ask}");
            let first = room::first_speaker(ask, last);
            last = Some(first);
            log.push((None, ask.to_string()));
            let mut owner = first;
            for turn in 0..GROUP_LINES {
                let i = owner as usize;
                let heard: Vec<_> = log[seen[i]..].iter().filter(|(w, _)| *w != Some(owner)).cloned().collect();
                seen[i] = log.len();
                let note = if agents[i].room.is_none() { room::switch_note(owner, super::super::Room::Group) } else { String::new() };
                agents[i].room = Some(super::super::Room::Group);
                let reply = agents[i].turn(None, &format!("{note}{}", room::group_prompt(owner, &heard, turn))).unwrap();
                let (reaction, text) = room::split_reaction(&reply.text);
                if let Some(emoji) = &reaction {
                    println!("（{} が {emoji} のリアクション）", owner.name());
                }
                if turn > 0 && (room::is_pass(text) || text.trim().is_empty()) {
                    println!("（{} は PASS）", owner.name());
                    break;
                }
                println!("{}: {}", owner.name(), text.trim());
                log.push((Some(owner), text.to_string()));
                owner = owner.other();
            }
        }
    }
}
