//! 声の会話だけ、速い頭脳で答える（決定 094）。文字のチャットと、任せた作業の頭脳は変えない。
//! - チャットが Claude Code なら、同じ会話のまま、モデルとエフォートだけを替える
//! - チャットがほかの頭脳なら、声の会話だけの Claude Code を別に動かし（`VOICE_AGENTS`）、話したことを互いに伝える（`exchange_note`）

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::sound;
use crate::cli::{Brain, Setup};

/// 比べた中で、はじめの文がいちばん早く届き、記憶の道具も使えたもの（#312）
const MODEL: &str = "sonnet";
const EFFORT: &str = "low";
/// 別に動かす頭脳がうまく答えられなかったら、これだけのあいだ、チャットの頭脳で答える
const REST: Duration = Duration::from_secs(600);
static FAILED: Mutex<Option<Instant>> = Mutex::new(None);

/// 1 回の返事に使う頭脳
#[derive(Debug, Clone)]
pub(super) struct Mind {
    pub(super) brain: Brain,
    pub(super) exe: PathBuf,
    pub(super) setup: Setup,
    /// 声の会話のあいだ替えているときの、チャットの頭脳。任せた作業には、こちらを使う
    pub(super) chat: Option<(Brain, Setup)>,
}

impl Mind {
    /// チャットで選んだ頭脳
    pub(super) fn new(brain: Brain, exe: PathBuf, setup: Setup) -> Self {
        Self { brain, exe, setup: setup.resolved(brain), chat: None }
    }

    /// 声の会話に使う頭脳
    pub(super) fn for_voice(self, app: &AppHandle) -> Self {
        if !crate::confirm::quick_voice(app) {
            return self;
        }
        let resting = FAILED.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|at| at.elapsed() < REST);
        self.quick(sound::chosen(), if resting { None } else { Brain::Claude.find() })
    }

    /// `sends` は声のまま渡すことにしているか（決定 092。受け取れるのは Antigravity だけなので替えない）。`claude` は、別に動かす Claude Code の場所
    fn quick(self, sends: bool, claude: Option<PathBuf>) -> Self {
        let setup = |effort: Option<&str>| Setup { model: Some(MODEL.into()), effort: effort.map(Into::into) };
        match (self.brain, claude) {
            // エフォートを選んでいないと、あとで元に戻せない（`Agent::change`）ので、モデルだけを替える
            (Brain::Claude, _) => Self { setup: setup(self.setup.effort.as_ref().map(|_| EFFORT)), chat: Some((self.brain, self.setup)), ..self },
            (Brain::Antigravity, _) if sends => self,
            (_, Some(exe)) => Self { brain: Brain::Claude, exe, setup: setup(Some(EFFORT)), chat: Some((self.brain, self.setup)) },
            (_, None) => self,
        }
    }

    /// チャットとは別に動かす頭脳か
    pub(super) fn apart(&self) -> bool {
        self.chat.as_ref().is_some_and(|(brain, _)| *brain != self.brain)
    }

    /// 声の会話と文字のチャットで、頭脳が分かれうるか（チャットが Claude Code なら、同じ会話を続ける）
    pub(super) fn told_apart(&self) -> bool {
        self.apart() || self.brain != Brain::Claude
    }
}

/// 別に動かす頭脳が答えられなかった（ログインしていない・使える量を超えた）
pub(super) fn failed() {
    *FAILED.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
}

pub fn wake() {
    *FAILED.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// もう一方の頭脳で話したことを伝える文。`voice` は、声の会話で話したか
pub(super) fn exchange_note(voice: bool, user: &str, reply: &str) -> String {
    let or = |text: &str, none: &str| if text.trim().is_empty() { none.to_string() } else { text.trim().to_string() };
    let (user, reply) = (or(user, "（写真かファイルを渡した）"), or(reply, "（何も言わなかった）"));
    let place = if voice { "声の会話" } else { "文字のチャット" };
    format!("（NEMU. のアプリから：さっき、{place}でこう話した。いまの話の続きとして覚えておく）\n使う人：{user}\nあなた：{reply}\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mind(brain: Brain) -> Mind {
        Mind::new(brain, "chat".into(), Setup::default())
    }

    #[test]
    fn a_voice_talk_uses_the_quick_model_and_remembers_the_chat_brain() {
        let quick = mind(Brain::Claude).quick(false, Some("claude".into()));
        assert_eq!((quick.brain, quick.setup.model.as_deref(), quick.setup.effort.as_deref()), (Brain::Claude, Some(MODEL), Some(EFFORT)));
        assert!(!quick.apart() && quick.exe.as_os_str() == "chat", "同じ会話を続ける");
        assert_eq!(quick.chat, Some((Brain::Claude, Brain::Claude.default_setup())));
        for brain in [Brain::Antigravity, Brain::Codex] {
            let quick = mind(brain).quick(false, Some("claude".into()));
            assert!(quick.apart() && quick.brain == Brain::Claude && quick.exe.as_os_str() == "claude");
            assert!(quick.told_apart() && mind(brain).told_apart() && !mind(Brain::Claude).told_apart());
            assert_eq!(quick.chat, Some((brain, brain.default_setup())));
            assert!(mind(brain).quick(false, None).chat.is_none(), "Claude Code がなければ替えない");
        }
    }

    #[test]
    fn an_exchange_without_words_is_still_told() {
        let told = exchange_note(true, "ふーん", " ");
        assert!(told.contains("使う人：ふーん") && told.contains("あなた：（何も言わなかった）"), "{told}");
        assert!(exchange_note(false, "", "いい写真").contains("使う人：（写真かファイルを渡した）"));
    }

    #[test]
    fn a_voice_sent_as_it_is_stays_with_antigravity() {
        let kept = mind(Brain::Antigravity).quick(true, Some("claude".into()));
        assert!(kept.brain == Brain::Antigravity && kept.chat.is_none());
    }

    #[test]
    fn an_effort_that_was_not_chosen_is_left_alone() {
        let chosen = Mind::new(Brain::Claude, "chat".into(), Setup { model: Some("opus".into()), effort: None });
        assert_eq!(chosen.quick(false, None).setup, Setup { model: Some(MODEL.into()), effort: None });
    }
}
