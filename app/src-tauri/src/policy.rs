//! 共通の権限判定（外部監査③・差3）：チャット・ルーティン・AI に任せる作業で、何を聞かずにやってよく、何を使う人に聞くかを 1 か所で決める。
//!
//! - フルアクセスモード（はじめはオン）なら、全部聞かずに許す（#207 で決めたこと）
//! - オフなら：
//!   - 道具（CLI の組みこみの道具・コネクタの道具）は、NEMU. の道具と読むだけの道具（名前が get・list・search などで始まるもの、Read・WebSearch など）は許し、それ以外は聞く
//!   - 画面のものを押す・送るは、AI が取り消せないと申告したものと、名前に「送信」「購入」などが入るものだけ聞く
//!   - コマンドの実行・作業フォルダの外のファイルの書きかえは聞く
//!   - 頭脳やコネクタからの問い合わせ（広い権限・フォーム・道具の前の質問）は聞く
//!
//! 聞くときは `confirm::ask` の確認カードを出す。触らせないアプリは、ここではなく画面の側（`blocked.rs`・`screen/`）で断る。

use tauri::AppHandle;

use crate::confirm;
use crate::messages::AgentState;

/// AI がしようとしていること
pub enum Action<'a> {
    /// CLI の組みこみの道具か、コネクタ（MCP サーバー）の道具。`name` は `mcp__サーバー__道具` か、組みこみの道具の名前
    Tool { name: &'a str, input: &'a str },
    /// 画面のものを押す・Enter で送る。`question` は聞くときの文
    Press { target: &'a str, declared: bool, question: &'a str },
    /// コマンドを実行する
    Command(&'a str),
    /// ファイルを書きかえる
    WriteFiles,
    /// 頭脳やコネクタからの問い合わせ（広い権限・フォーム・道具の前の質問）。中身は聞くときの文
    Request(&'a str),
}

/// 判定
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    /// 聞かずにやってよい
    Allow,
    /// 使う人に、この文で聞く
    Ask(String),
}

/// フルアクセスモードかどうか（`full`）と、しようとしていることから決める
pub fn decide(full: bool, action: &Action) -> Decision {
    if full {
        return Decision::Allow;
    }
    match action {
        Action::Tool { name, input } => {
            if name.starts_with("mcp__nemu__") || confirm::looks_read_only(name) {
                return Decision::Allow;
            }
            let mut parts = name.splitn(3, "__");
            let (server, tool) = match (parts.next(), parts.next(), parts.next()) {
                (Some("mcp"), Some(server), Some(tool)) => (server, tool),
                _ => ("", *name),
            };
            let input = clip(input, 120);
            let question = if server.is_empty() {
                format!("「{tool}」を使っていい？ {input}")
            } else {
                format!("{server} の「{tool}」を使っていい？ {input}")
            };
            Decision::Ask(question.trim().to_string())
        }
        Action::Press { target, declared, question } => {
            if *declared || confirm::looks_irreversible(target) {
                Decision::Ask(question.to_string())
            } else {
                Decision::Allow
            }
        }
        Action::Command(command) => Decision::Ask(format!("コマンド「{}」を実行していい？", clip(command, 80))),
        Action::WriteFiles => Decision::Ask("ファイルを書きかえていい？".into()),
        Action::Request(question) => Decision::Ask(question.to_string()),
    }
}

/// 決めて、聞くものは使う人に聞く。やってよければ true。
/// `after` は答えが出たあとの NEMU. の状態、`stopped` が true を返したら（止めたら）聞くのをやめて false
pub fn allowed(app: &AppHandle, action: &Action, after: AgentState, stopped: impl Fn() -> bool) -> bool {
    match decide(confirm::full_access(app), action) {
        Decision::Allow => true,
        Decision::Ask(question) => confirm::ask(app, &question, after, stopped),
    }
}

fn clip(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    text.chars().take(max).chain("…".chars()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(name: &str) -> Decision {
        decide(false, &Action::Tool { name, input: "{}" })
    }

    /// フルアクセスなら、何でも聞かずに許す
    #[test]
    fn full_access_allows_everything() {
        for action in [
            Action::Tool { name: "mcp__gmail__send_message", input: "" },
            Action::Press { target: "送信", declared: true, question: "押していい？" },
            Action::Command("rm -rf build"),
            Action::WriteFiles,
            Action::Request("広い権限を使っていい？"),
        ] {
            assert_eq!(decide(true, &action), Decision::Allow);
        }
    }

    #[test]
    fn asks_only_for_tools_that_change_things() {
        assert_eq!(tool("mcp__gmail__search_threads"), Decision::Allow);
        assert_eq!(tool("Read"), Decision::Allow);
        assert_eq!(tool("mcp__nemu__click"), Decision::Allow);
        let Decision::Ask(question) = tool("mcp__gmail__send_message") else { panic!("聞いていない") };
        assert!(question.starts_with("gmail の「send_message」"));
        assert!(matches!(tool("Bash"), Decision::Ask(_)));
    }

    #[test]
    fn asks_requests_as_they_are() {
        assert_eq!(decide(false, &Action::Request("広い権限を使っていい？")), Decision::Ask("広い権限を使っていい？".into()));
    }

    #[test]
    fn asks_before_pressing_only_irreversible_things() {
        let press = |target, declared| decide(false, &Action::Press { target, declared, question: "押していい？" });
        assert_eq!(press("次へ", false), Decision::Allow);
        assert_eq!(press("送信", false), Decision::Ask("押していい？".into()));
        assert_eq!(press("次へ", true), Decision::Ask("押していい？".into()));
    }
}
