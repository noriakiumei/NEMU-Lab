//! 外への書き込み（GitHub の Issue・PR・コメント・push、メッセージの送信・投稿など、ほかの人や場所に残るもの）の見分け。
//! フルアクセスモードでも、これだけは使う人に見せて聞く（`policy.rs`）。
//!
//! 見分けるのは、シェルのコマンド（gh・git push・GitHub の API）と、コネクタの道具の名前。
//! スクリプトのファイルに書いて動かしたものや、画面のボタンは見分けられない（頼み方の文で止めている）。

use std::path::Path;
use std::process::Command;

use serde_json::{json, Value};

use crate::confirm::looks_read_only;

/// コネクタの道具の名前に入っていたら、外への書き込みとみなすことば（読むだけの道具は除く）
const WORDS: [&str; 15] = [
    "issue", "pull", "pr", "comment", "review", "discussion", "gist", "release", "merge", "push", "send", "post", "publish", "reply", "tweet",
];

/// gh の、書き込みのあるコマンドと、その中で読むだけのもの
const GH_GROUPS: [&str; 13] = [
    "issue", "pr", "gist", "release", "repo", "label", "discussion", "project", "workflow", "run", "secret", "variable", "ruleset",
];
const GH_READS: [&str; 12] =
    ["list", "ls", "view", "status", "diff", "checks", "checkout", "clone", "download", "watch", "field-list", "item-list"];

/// カードに出す中身の長さ
const SHOWN: usize = 1500;

/// NEMU. 自身の道具か（外には書き込まない）
pub fn own_tool(name: &str) -> bool {
    name.starts_with("mcp__nemu__") || name.starts_with("mcp__nemu_memory__")
}

/// コネクタの道具 `mcp__サーバー__道具` が、外に書き込むものか
pub fn tool(name: &str) -> bool {
    let Some((server, tool)) = name.strip_prefix("mcp__").and_then(|n| n.rsplit_once("__")) else { return false };
    if own_tool(name) || looks_read_only(name) {
        return false;
    }
    let words = words(tool);
    // GitHub の公式の道具は、動詞が後ろに付く（issue_read・issue_write）
    if words.last().is_some_and(|w| w == "read") {
        return false;
    }
    server.to_lowercase().contains("github") || words.iter().any(|w| WORDS.contains(&w.strip_suffix('s').unwrap_or(w)))
}

/// 名前をことばに分ける（create_issue・createIssue → create, issue）
fn words(name: &str) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut lower = false;
    for c in name.chars() {
        if !c.is_ascii_alphanumeric() || (c.is_ascii_uppercase() && lower) {
            out.push(String::new());
        }
        if c.is_ascii_alphanumeric() {
            out.last_mut().unwrap().push(c.to_ascii_lowercase());
        }
        lower = c.is_ascii_lowercase();
    }
    out.retain(|w| !w.is_empty());
    out
}

/// シェルのコマンドが、外に書き込むものか。引用符や `bash -lc '…'` の中も見る。迷うものは書き込みとみなす
pub fn command(command: &str) -> bool {
    // 行の続き（bash の \・PowerShell の `）はつなぎ、コマンドの区切りごとに見る
    let joined = command.replace("\r\n", "\n").replace("\\\n", " ").replace("`\n", " ");
    joined.split(['\n', ';', '|', '&']).any(|part| {
        let tokens: Vec<&str> = part.split(|c: char| c.is_whitespace() || "\"'`(){},".contains(c)).filter(|t| !t.is_empty()).collect();
        tokens.iter().enumerate().any(|(i, token)| match program(token).as_str() {
            "gh" => gh(&tokens[i + 1..], &joined),
            "git" => git(&tokens[i + 1..]),
            _ => false,
        }) || github_api(part, &tokens)
    })
}

/// コマンドの名前（フォルダと .exe を除く）
fn program(token: &str) -> String {
    let name = token.rsplit(['/', '\\']).next().unwrap_or(token).to_lowercase();
    name.strip_suffix(".exe").map(str::to_string).unwrap_or(name)
}

/// `gh` の後ろ。`whole` はコマンドの全体（GraphQL の文は、何行にも分かれる）
fn gh(rest: &[&str], whole: &str) -> bool {
    let Some(at) = rest.iter().position(|t| GH_GROUPS.contains(t) || *t == "api") else { return false };
    let args = &rest[at + 1..];
    if rest[at] == "api" {
        return api_writes(args, whole);
    }
    if args.iter().any(|t| *t == "--help" || *t == "-h") {
        return false;
    }
    // -R などの値を飛ばさなくてよいように、読むだけの動詞が先に出てくるかで見る
    let verb = args.iter().enumerate().find(|(i, t)| !t.starts_with('-') && !(*i > 0 && ["-R", "--repo"].contains(&args[i - 1])));
    verb.is_some_and(|(_, t)| !GH_READS.contains(t))
}

/// `gh api` の後ろ。中身（-f・-F・--input）を付けると、方法を書かなくても POST になる
fn api_writes(args: &[&str], whole: &str) -> bool {
    let method = args.iter().enumerate().find_map(|(i, t)| match *t {
        "-X" | "--method" => args.get(i + 1).copied(),
        _ => t.strip_prefix("--method=").or(t.strip_prefix("-X")),
    });
    if args.contains(&"graphql") {
        return whole.contains("mutation") || args.iter().any(|t| t.contains("=@") || t.starts_with("--input"));
    }
    match method {
        Some(method) => !["GET", "HEAD"].contains(&method.to_uppercase().as_str()),
        None => args.iter().any(|t| t.starts_with("-f") || t.starts_with("-F") || ["--field", "--raw-field", "--input"].iter().any(|w| t.starts_with(w))),
    }
}

/// `git` の後ろが push か（`-C フォルダ`・`-c 設定` は飛ばす）
fn git(rest: &[&str]) -> bool {
    let mut words = rest.iter();
    while let Some(word) = words.next() {
        match *word {
            "-C" | "-c" => drop(words.next()),
            "push" => return !rest.contains(&"--dry-run"),
            w if w.starts_with('-') || w.contains('.') => {}
            _ => return false,
        }
    }
    false
}

/// curl・Invoke-RestMethod などで、GitHub の API に書き込むか
fn github_api(part: &str, tokens: &[&str]) -> bool {
    if !part.to_lowercase().contains("api.github.com") {
        return false;
    }
    tokens.iter().any(|t| {
        let lower = t.to_lowercase();
        ["post", "put", "patch", "delete", "-body", "-infile", "--json"].contains(&lower.as_str())
            || ["-xpost", "-xput", "-xpatch", "-xdelete", "--data", "--form"].iter().any(|w| lower.starts_with(w))
            || t.starts_with("-d")
            || t.starts_with("-F")
    })
}

/// カードに出すコマンド。本文がファイルにあるときは、見えていないと書く
pub fn shown(command: &str) -> String {
    let hidden = command.contains("--body-file") || command.contains("--notes-file") || command.contains("--input") || (command.contains(" -F ") && !command.contains(" api "));
    let note = if hidden { "（中身はファイルにあって、ここには出ていない）\n" } else { "" };
    format!("{note}{}", clip(command.trim()))
}

/// カードに出す、道具に渡す中身（1 行に 1 つ）
pub fn fields(input: &Value) -> String {
    let lines: Vec<String> = input
        .as_object()
        .into_iter()
        .flatten()
        .map(|(key, value)| format!("{key}：{}", value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string())))
        .collect();
    clip(&lines.join("\n"))
}

/// 長すぎる中身は、切ったことが分かるように切る
fn clip(text: &str) -> String {
    if text.chars().count() <= SHOWN {
        return text.to_string();
    }
    format!("{}…\n（長いので、ここまで）", text.chars().take(SHOWN).collect::<String>())
}

/// Claude Code に、外への書き込みになりうる道具の前では、かならず NEMU. に聞かせる。
/// 使う人の Claude Code の設定に「聞かずに許す」（allow の `Bash(gh *)` や bypassPermissions）があっても、
/// ask の決まりが先に効く（2.1.358 で確かめた）。設定は `work` のファイルで渡す
pub fn always_ask(command: &mut Command, work: &Path) -> Result<(), String> {
    let path = work.join("ask.json");
    std::fs::write(&path, json!({ "permissions": { "ask": ask_rules() } }).to_string()).map_err(|e| e.to_string())?;
    command.args(["--permission-mode", "default", "--settings"]).arg(path);
    Ok(())
}

fn ask_rules() -> Vec<String> {
    let mut rules = Vec::new();
    for shell in ["Bash", "PowerShell"] {
        for start in ["gh", "gh.exe", "git", "git.exe", "curl", "curl.exe", "Invoke-RestMethod", "Invoke-WebRequest", "irm", "iwr"] {
            // git は push だけ（読むだけの git まで聞かせない）
            let rest = if start.starts_with("git") { "*push*" } else { "*" };
            rules.push(format!("{shell}({start} {rest})"));
        }
    }
    // 道具の名前は大文字と小文字を分けるので、両方を書く（create_issue・createIssue）
    for word in WORDS.iter().filter(|w| **w != "pr").chain(&["github", "gitHub"]) {
        let (first, rest) = word.split_at(1);
        rules.push(format!("mcp__*{word}*"));
        rules.push(format!("mcp__*{}{rest}*", first.to_uppercase()));
    }
    rules
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_commands_that_write_outside() {
        for text in [
            "gh issue create -R a/b --title t",
            "gh -R a/b issue create --title t",
            "gh issue -R a/b comment 3 --body x",
            "cd work && gh pr create --fill",
            r#""C:\Program Files\GitHub CLI\gh.exe" issue create --title t"#,
            "& 'C:/tools/gh.exe' issue close 19",
            "/bin/bash -lc 'gh issue create -R a/b --title t'",
            "powershell.exe -Command \"gh issue edit 3 --add-label x\"",
            "gh issue \\\n  create --title t",
            "url=$(gh issue create --title t)",
            "gh api repos/a/b/issues -f title=t",
            "gh api -X PATCH repos/a/b/issues/1",
            "gh api --method=POST repos/a/b/issues",
            "gh api graphql -f query='mutation { x }'",
            "gh api graphql -F query=@create.graphql",
            "gh api graphql -f query='\n mutation { x }'",
            "gh repo create a/b --private",
            "git push -u origin main",
            "git -C work push",
            "git -c user.name=x push origin main",
            "curl -X POST https://api.github.com/repos/a/b/issues -d '{}'",
            "Invoke-RestMethod -Method Post -Uri https://api.github.com/repos/a/b/issues -Body $b",
        ] {
            assert!(command(text), "{text}");
        }
    }

    #[test]
    fn leaves_reading_and_local_work_alone() {
        for text in [
            "ls",
            "gh issue list -R a/b",
            "gh -R a/b issue view 20",
            "gh issue create --help",
            "gh pr diff 3 | head",
            "gh api repos/a/b/issues",
            "gh api -X GET search/issues -f q=x",
            "gh api graphql -f query='query { x }'",
            "gh auth status",
            "gh search issues x",
            "git status && git commit -m 'push the button'",
            "git log --grep push",
            "git stash push",
            "git push --dry-run",
            "curl https://api.github.com/repos/a/b",
            "npm run issue",
        ] {
            assert!(!command(text), "{text}");
        }
    }

    #[test]
    fn finds_connector_tools_that_write_outside() {
        for name in [
            "mcp__github__create_issue",
            "mcp__github__issue_write",
            "mcp__claude_ai_GitHub__create_branch",
            "mcp__x__createIssue",
            "mcp__claude_ai_Gmail__send_message",
            "mcp__slack__post_message",
            "mcp__x__add_comments",
        ] {
            assert!(tool(name), "{name}");
        }
        for name in [
            "mcp__github__list_issues",
            "mcp__github__issue_read",
            "mcp__github__pull_request_read",
            "mcp__claude_ai_Gmail__create_draft",
            "mcp__calendar__create_event",
            "mcp__nemu__type_text",
            "mcp__nemu_memory__start_task",
            "Write",
        ] {
            assert!(!tool(name), "{name}");
        }
    }

    /// NEMU. 自身の道具まで聞かせると、画面の操作のたびに止まる
    #[test]
    fn ask_rules_do_not_catch_own_tools() {
        let own = include_str!("hand.rs").to_string() + include_str!("memory/mod.rs");
        let names: Vec<&str> = own.split("async fn ").skip(1).filter_map(|s| s.split('(').next()).collect();
        assert!(names.contains(&"type_text") && names.contains(&"start_task"), "{names:?}");
        for word in ask_rules().iter().filter_map(|r| r.strip_prefix("mcp__*")).map(|r| r.trim_end_matches('*')) {
            assert!(!names.iter().any(|n| n.contains(word)), "{word}");
        }
    }

    #[test]
    fn says_when_the_body_is_hidden_or_cut() {
        assert!(shown("gh issue create --body-file x.md").starts_with("（中身はファイル"));
        assert_eq!(shown("gh issue create --body x"), "gh issue create --body x");
        assert!(shown(&"あ".repeat(SHOWN + 1)).ends_with("（長いので、ここまで）"));
    }
}
