//! 共通の権限判定（外部監査③・差3）：チャット・ルーティン・AI に任せる作業で、何を聞かずにやってよく、何を使う人に聞くかを 1 か所で決める。
//!
//! - 外への書き込み（GitHub の Issue・PR・コメント・push、メッセージの送信・投稿など。`outward.rs`）は、フルアクセスモードでも、
//!   置き場所と中身を見せて聞く（頼んでいない Issue を、ちがうリポジトリに作ったため。2026-12-27 本人）
//! - 使う人のフォルダの中で作業を任せる前も、フルアクセスモードでも、どのフォルダかを見せて聞く（決定 081）
//! - ほかは、フルアクセスモード（はじめはオン）なら、全部聞かずに許す（#207 で決めたこと）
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
use crate::outward;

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
    /// 使う人のフォルダ `path` の中で、`ai`（Claude Code など）に作業を任せる
    WorkIn { ai: &'a str, path: &'a str },
    /// Claude のプロジェクト `name`（場所は `url`）に、使う人のかわりに `text` を送る（決定 085）。`again` は、前にも送ろうとして途中で止まったとき
    SendTo { name: &'a str, url: &'a str, text: &'a str, again: bool },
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
    if let Some(question) = outward_question(action) {
        return Decision::Ask(question);
    }
    if let Action::WorkIn { ai, path } = action {
        return Decision::Ask(format!("このフォルダの中で、{ai} に作業を任せていい？\n{path}\nフォルダにある AI 向けの設定や決まりも読みこんで動く。"));
    }
    if let Action::SendTo { name, url, text, again } = action {
        let warn = if *again { "\n前にも送ろうとして途中で止まったので、もう届いているかもしれない。" } else { "" };
        return Decision::Ask(format!("Claude のプロジェクト「{name}」に、これを送っていい？{warn}\n{url}\n{text}"));
    }
    if full {
        return Decision::Allow;
    }
    match action {
        Action::Tool { name, input } => {
            let json: serde_json::Value = serde_json::from_str(input).unwrap_or_default();
            let reads_github = !name.starts_with("mcp__") && json["command"].as_str().is_some_and(outward::only_reads_github);
            if reads_github || outward::own_tool(name) || confirm::looks_read_only(name) {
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
        Action::WorkIn { .. } | Action::SendTo { .. } => unreachable!("フルアクセスかを見る前に聞いている"),
    }
}

/// 外への書き込みなら、聞くときの文（1 行めが質問、2 行めからが置き場所と中身）
fn outward_question(action: &Action) -> Option<String> {
    const HEAD: &str = "GitHub など、外に書き込んでいい？";
    match action {
        Action::Command(command) => outward::command(command).then(|| format!("{HEAD}\n{}", outward::shown(command))),
        Action::Tool { name, input } => {
            let json: serde_json::Value = serde_json::from_str(input).unwrap_or_default();
            // シェルの道具（Bash・PowerShell）は、打つコマンドで見る
            if let Some(command) = json["command"].as_str().filter(|_| !name.starts_with("mcp__")) {
                return outward_question(&Action::Command(command));
            }
            outward::tool(name).then(|| format!("{HEAD}\n{}\n{}", name.trim_start_matches("mcp__").replace("__", " の "), outward::fields(&json)))
        }
        // Codex は、コネクタの道具を使う前に「… run tool "create_issue"?」と聞いてくることがある
        Action::Request(question) => {
            let name = question.split_once("tool \"").and_then(|(_, rest)| rest.split('"').next())?;
            outward::tool(&format!("mcp__x__{name}")).then(|| format!("{HEAD}\n{question}"))
        }
        _ => None,
    }
}

/// フルアクセスモードでも聞く、外への書き込みか
pub fn is_outward(action: &Action) -> bool {
    outward_question(action).is_some()
}

/// 使う人の OK が出なかったときに、AI に返すことば
pub fn declined(action: &Action) -> &'static str {
    if is_outward(action) {
        "使う人の OK が出なかったので、外には書き込んでいない。ほかの道具や画面の操作で、代わりに書き込まない。書き込もうとした置き場所・題名・中身を答えに書いて、ここでやめる。"
    } else {
        "使う人の OK が出なかった。この道具を使わずにできることがなければ、ここでやめて、そう答える。"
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

    /// フルアクセスなら、外への書き込みのほかは聞かずに許す
    #[test]
    fn full_access_allows_everything() {
        for action in [
            Action::Tool { name: "mcp__calendar__create_event", input: "" },
            Action::Tool { name: "Bash", input: r#"{"command":"gh issue list"}"# },
            Action::Press { target: "送信", declared: true, question: "押していい？" },
            Action::Command("rm -rf build"),
            Action::WriteFiles,
            Action::Request("広い権限を使っていい？"),
        ] {
            assert_eq!(decide(true, &action), Decision::Allow);
        }
    }

    /// プロジェクトに送る前は、フルアクセスでも、送り先と文の全部を見せて聞く
    #[test]
    fn always_shows_what_is_sent_to_a_project() {
        for full in [true, false] {
            let Decision::Ask(question) = decide(full, &Action::SendTo { name: "地図", url: "https://claude.ai/code/project/chan_a", text: "テストを直して", again: false }) else { panic!("聞いていない") };
            assert_eq!(question, "Claude のプロジェクト「地図」に、これを送っていい？\nhttps://claude.ai/code/project/chan_a\nテストを直して");
            let Decision::Ask(question) = decide(full, &Action::SendTo { name: "地図", url: "u", text: "t", again: true }) else { panic!("聞いていない") };
            assert!(question.contains("もう届いているかもしれない"));
        }
    }

    #[test]
    fn asks_only_for_tools_that_change_things() {
        assert_eq!(tool("mcp__gmail__search_threads"), Decision::Allow);
        assert_eq!(tool("Read"), Decision::Allow);
        assert_eq!(tool("mcp__nemu__click"), Decision::Allow);
        let Decision::Ask(question) = tool("mcp__gmail__send_message") else { panic!("聞いていない") };
        assert!(question.contains("gmail の send_message"));
        let Decision::Ask(question) = tool("mcp__calendar__create_event") else { panic!("聞いていない") };
        assert!(question.starts_with("calendar の「create_event」"));
        assert_eq!(tool("mcp__nemu_memory__memory_write"), Decision::Allow);
        assert!(matches!(tool("Bash"), Decision::Ask(_)));
    }

    /// フルアクセスでも、外に書き込む前は、置き場所と中身を見せて聞く（study-plan に頼んでいない Issue を作った）
    #[test]
    fn full_access_still_asks_before_writing_outside() {
        let bash = r#"{"command":"gh issue create -R someone/study-plan --title 声の問題 --body 6つ"}"#;
        for action in [
            Action::Tool { name: "Bash", input: bash },
            Action::Tool { name: "PowerShell", input: bash },
            Action::Command("pwsh -Command 'gh issue create -R someone/study-plan --title 声の問題 --body 6つ'"),
            Action::Tool { name: "mcp__github__create_issue", input: r#"{"repo":"study-plan","title":"声の問題","body":"6つ"}"# },
        ] {
            let Decision::Ask(question) = decide(true, &action) else { panic!("聞いていない") };
            for part in ["外に書き込んでいい？\n", "study-plan", "声の問題", "6つ"] {
                assert!(question.contains(part), "{question}");
            }
            assert!(declined(&action).contains("代わりに書き込まない"));
        }
    }

    #[test]
    fn full_access_asks_before_codex_connector_writes() {
        let ask = |tool: &str| decide(true, &Action::Request(&format!("Allow the github MCP server to run tool \"{tool}\"?")));
        assert!(matches!(ask("create_issue"), Decision::Ask(_)));
        assert_eq!(ask("list_issues"), Decision::Allow);
    }

    /// 使う人のフォルダで任せる前は、フルアクセスでも、どこかを見せて聞く
    #[test]
    fn always_asks_before_working_in_a_folder() {
        for full in [true, false] {
            let Decision::Ask(question) = decide(full, &Action::WorkIn { ai: "Claude Code", path: "D:/maps" }) else { panic!("聞いていない") };
            assert!(question.starts_with("このフォルダの中で、Claude Code に作業を任せていい？\nD:/maps\n"), "{question}");
        }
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
