//! 起動しっぱなしの CLI（Claude Code・Codex・Antigravity）を起こす・止める・1行ずつやりとりする。返事の流れは `claude.rs`・`codex.rs`・`antigravity.rs`

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::Ordering;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::cli::Brain;
use crate::memory::Owner;
use super::{instructions, Agent, Reply, Setup, DEFAULT_CONTEXT_WINDOW, ROUTINE_TOOLS};

impl Agent {
    /// `owner` の頭脳を起動する（性格・記憶はその子のもの。`mcp_url` はその子の記憶の道具のサーバー）。
    /// `light` ならルーティン用の軽い頭脳：Claude Code の組みこみの道具は Web 検索・Web を読むだけにする（`ROUTINE_TOOLS`）。
    /// 記憶の道具とコネクタ（MCP）はそのまま使え、重い作業は `start_task`・`use_pc` で任せる
    /// `full` はフルアクセスモード：Antigravity は途中で道具の許可を聞けず、Claude Code は何を NEMU. に聞かせるかを渡すので、起動のときに決める
    #[allow(clippy::too_many_arguments)]
    pub(super) fn start(brain: Brain, exe: &Path, owner: Owner, mcp_url: &str, setup: &Setup, desktop: bool, light: bool, full: bool) -> Result<Self, String> {
        let work = work_dir()?;
        let mut command = crate::cli::command(exe)?;
        match brain {
            Brain::Claude => {
                let persona = work.join("persona.md");
                std::fs::write(&persona, instructions(owner, desktop)).map_err(|e| e.to_string())?;
                let mcp = work.join("mcp.json");
                let config = json!({ "mcpServers": { "nemu_memory": { "type": "http", "url": mcp_url } } });
                std::fs::write(&mcp, config.to_string()).map_err(|e| e.to_string())?;
                command.args([
                    "-p",
                    "--input-format",
                    "stream-json",
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--include-partial-messages",
                ]);
                command.arg("--append-system-prompt-file").arg(&persona);
                // 記憶の MCP を足す。使う人の MCP 設定と claude.ai のコネクタもそのまま読む（#183。--strict-mcp-config を付けない）
                command.arg("--mcp-config").arg(&mcp);
                // 記憶の道具は聞かずに使える。ほかの道具（組みこみの道具・コネクタ）は、使う前に
                // stdin・stdout で NEMU. に聞いてくる（`tool_allowed`）
                command.args([
                    "--allowedTools",
                    "mcp__nemu_memory__memory_search,mcp__nemu_memory__memory_get,mcp__nemu_memory__memory_write,mcp__nemu_memory__memory_edit,mcp__nemu_memory__forget,mcp__nemu_memory__use_pc,mcp__nemu_memory__start_task,mcp__nemu_memory__manage_task,mcp__nemu_memory__ask_project,mcp__nemu_memory__dance,mcp__nemu_memory__my_features",
                    "--permission-prompt-tool",
                    "stdio",
                ]);
                crate::outward::always_ask(&mut command, &work, full, false)?;
                // 組みこみの道具の説明だけで 1 回あたり約 17k トークンある（30 個。12/10 にクラウドで測った）。
                // ひとことを作るルーティンには要らないので、軽い頭脳では Web の 2 つだけにする（MCP の道具は `--tools` の外）
                if light {
                    command.arg("--tools").arg(ROUTINE_TOOLS);
                }
                setup.apply_cli_args(&mut command, brain);
            }
            Brain::Codex => {
                command.arg("app-server");
            }
            Brain::Antigravity => {
                // 性格の文と記憶の道具は、起動する場所（`work`）のファイルで渡す。作業フォルダは読み書きできるように足す
                super::antigravity::setup_files(&work, &instructions(owner, desktop), mcp_url)?;
                command.args(["--input-format", "stream-json", "--output-format", "stream-json"]);
                command.arg("--add-dir").arg(crate::folder::work()?);
                // 添付の写真は、写真のフォルダのファイルを開いて見てもらう（#505）
                command.arg("--add-dir").arg(crate::photo::folder()?);
                // agy は道具を使う前に聞いてこない（聞くはずの道具は断られる）。フルアクセスモードなら全部許す
                if full {
                    command.arg("--dangerously-skip-permissions");
                }
                setup.apply_cli_args(&mut command, brain);
            }
        }
        let mut agent = Agent::spawn(brain, command, work)?;
        agent.full = full;
        agent.setup = setup.clone();
        agent.owner = owner;
        agent.light = light;
        if brain == Brain::Codex {
            agent.codex_start(mcp_url, desktop)?;
        }
        Ok(agent)
    }

    /// CLI を起動して、出力を1行ずつ読み始める
    pub(super) fn spawn(brain: Brain, mut command: Command, work: PathBuf) -> Result<Self, String> {
        // 作業するのは NEMU. 専用フォルダ（`folder.rs`）。AI が作ったファイルはそこに残る。
        // Antigravity は性格の文（AGENTS.md）を起動した場所から読むので、設定フォルダで起動する（作業フォルダは --add-dir で足す）
        let cwd = if brain == Brain::Antigravity { work.clone() } else { crate::folder::work()? };
        let mut child = command
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("{} を起動できなかった: {e}", brain.label()))?;
        let stdin = child.stdin.take().ok_or("CLI に書けない")?;
        let stdout = child.stdout.take().ok_or("CLI の出力を読めない")?;
        let (tx, lines) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                // JSON でない行（警告など）は捨てる
                if let Ok(json) = serde_json::from_str::<Value>(line.trim()) {
                    if tx.send(json).is_err() {
                        break;
                    }
                }
            }
        });

        Ok(Agent {
            brain,
            child,
            stdin,
            lines,
            work,
            next_id: 1,
            thread_id: String::new(),
            setup: Setup::default(),
            chat: None,
            told: String::new(),
            fresh: true,
            owner: crate::memory::active(),
            conversation: 0,
            room: None,
            group_seen: 0,
            transcript: Default::default(),
            light: false,
            context_tokens: 0,
            context_window: DEFAULT_CONTEXT_WINDOW,
            flushed: false,
            trace: None,
            full: false,
            login: crate::login::generation(),
            agy_step: None,
            acp: false,
            early: None,
            guess: None,
            echo: Default::default(),
            cues: String::new(),
            asked: false,
            unheard: false,
            replay: Default::default(),
        })
    }

    /// 会話を続けたまま、モデルとエフォートを替える。
    /// 既定に戻すとき（None にするとき）や CLI が断ったときはエラーにする（呼んだ側が起動し直す）
    pub(super) fn change(&mut self, setup: &Setup) -> Result<(), String> {
        let back_to_default = |now: &Option<String>, next: &Option<String>| now.is_some() && next.is_none();
        if back_to_default(&self.setup.model, &setup.model) || back_to_default(&self.setup.effort, &setup.effort) {
            return Err("既定に戻すので起動し直す".into());
        }
        // Antigravity は会話の途中でモデルを替える行がない（起動の引数だけ）
        if self.brain == Brain::Antigravity && self.setup != *setup {
            return Err("Antigravity はモデルを替えるときに起動し直す".into());
        }
        if self.brain == Brain::Claude {
            if self.setup.model != setup.model {
                if let Some(model) = &setup.model {
                    self.claude_control(json!({ "subtype": "set_model", "model": model }))?;
                }
            }
            if self.setup.effort != setup.effort {
                if let Some(effort) = &setup.effort {
                    let settings = json!({ "effortLevel": effort });
                    self.claude_control(json!({ "subtype": "apply_flag_settings", "settings": settings }))?;
                }
            }
        }
        // Codex のモデルとエフォートは turn/start ごとに渡す
        self.setup = setup.clone();
        Ok(())
    }

    /// チャットで選んだ頭脳と設定。任せた作業に使う（声の会話のあいだは、いま使っているものと違う）
    pub(super) fn chosen(&self) -> (Brain, &Setup) {
        self.chat.as_ref().map_or((self.brain, &self.setup), |(brain, setup)| (*brain, setup))
    }

    /// 声の会話だけの頭脳か
    pub(super) fn apart(&self) -> bool {
        self.chosen().0 != self.brain
    }

    /// 声の会話で替えていたモデルとエフォートを、チャットで選んだものに戻す（任せた作業の報告・日記）。戻せなければ、いまのまま答える
    pub(super) fn back_to_chat(&mut self) {
        if self.apart() {
            return;
        }
        if let Some((_, setup)) = self.chat.clone() {
            match self.change(&setup) {
                Ok(()) => self.chat = None,
                Err(e) => eprintln!("声の会話のモデルから戻せなかった: {e}"),
            }
        }
    }

    pub(super) fn alive(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    pub(super) fn write(&mut self, json: &Value) -> Result<(), String> {
        self.record("out", json);
        writeln!(self.stdin, "{json}")
            .and_then(|_| self.stdin.flush())
            .map_err(|_| format!("{} が止まっちゃった", self.brain.label()))
    }

    /// 1行待つ。先の用意（`early.rs`）でためた行があれば、それから返す
    pub(super) fn next(&mut self, wait: Duration) -> Result<Option<Value>, String> {
        match self.replay.pop_front() {
            Some(line) => Ok(Some(line)),
            None => self.receive(wait),
        }
    }

    /// CLI から1行待つ。CLI が終わっていたらエラー、時間切れなら None
    pub(super) fn receive(&self, wait: Duration) -> Result<Option<Value>, String> {
        match self.lines.recv_timeout(wait) {
            Ok(v) => {
                self.record("in", &v);
                Ok(Some(v))
            }
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err(match self.brain {
                // わけを言わずに終わったので、本当にログインが切れているときだけ、そう言う
                Brain::Claude => match crate::login::expired("") {
                    Some(text) => text.into(),
                    None => "Claude Code が途中で終わっちゃった。もう一度話しかけてみてね".into(),
                },
                _ => format!("{} が途中で終わっちゃった。ログインし直してみてね", self.brain.label()),
            }),
        }
    }

    /// eval のときだけ、CLI とやりとりした行を時刻つきで残す（`chat/eval.rs` が、最初の文字までの時間や道具の回数を数える）
    fn record(&self, dir: &str, json: &Value) {
        let Some(mut file) = self.trace.as_ref() else { return };
        let ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let _ = writeln!(file, "{}", json!({ "ms": ms, "dir": dir, "line": json }));
    }

    /// 1回話しかけて、返事が終わるまで待つ
    pub(super) fn turn(&mut self, app: Option<&AppHandle>, text: &str) -> Result<Reply, String> {
        match self.brain {
            Brain::Claude => self.claude_turn(app, text),
            Brain::Codex => self.codex_turn(app, text),
            Brain::Antigravity if self.acp => self.acp_turn(app, text, None),
            Brain::Antigravity => self.agy_turn(app, text),
        }
    }
}

/// CLI に渡す設定ファイル（性格の文・MCP の設定）を置くフォルダ。NEMU. 専用フォルダの logs の下に作り、CLI を止めたら消す
pub(super) fn work_dir() -> Result<PathBuf, String> {
    static COUNT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let n = COUNT.fetch_add(1, Ordering::SeqCst);
    let work = crate::folder::logs()?.join(format!("nemu-chat-{stamp}-{n}"));
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    Ok(work)
}
