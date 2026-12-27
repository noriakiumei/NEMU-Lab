//! 外への書き込み（GitHub の Issue・PR・コメント・push、メッセージの送信・投稿など、ほかの人や場所に残るもの）の見分け。
//! フルアクセスモードでも、これだけは使う人に見せて聞く（`policy.rs`）。
//!
//! 見分けるのは、シェルのコマンド（gh・git push・GitHub の API）と、コネクタの道具の名前。
//! スクリプト（Python の requests など）の中の書き込みや、画面のボタンは見分けられない（頼み方の文で止めている）。

use std::path::Path;
use std::process::Command;

use serde_json::{json, Value};

use crate::confirm::looks_read_only;

/// コネクタの道具の名前に入っていたら、外への書き込みとみなすことば（読むだけの道具は除く）
const WORDS: [&str; 14] = [
    "issue", "pr", "comment", "review", "discussion", "gist", "release", "merge", "push", "send", "post", "publish", "reply", "tweet",
];
/// 1 つだけでは決められないことば。下の `MAKES` か request と一緒のときだけ、外への書き込みとみなす（create_message・schedule_email）
const THINGS: [&str; 4] = ["message", "email", "mail", "pull"];
const MAKES: [&str; 7] = ["create", "add", "write", "schedule", "forward", "submit", "request"];

/// gh の、書き込みのあるコマンドと、その中で読むだけのもの
const GH_GROUPS: [&str; 13] = [
    "issue", "pr", "gist", "release", "repo", "label", "discussion", "project", "workflow", "run", "secret", "variable", "ruleset",
];
const GH_READS: [&str; 12] =
    ["list", "ls", "view", "status", "diff", "checks", "checkout", "clone", "download", "watch", "field-list", "item-list"];

/// 引数の文字を、もう一度コマンドとして動かすもの（この中では、引用符の中も見る）
const RUNNERS: [&str; 18] = [
    "bash", "sh", "zsh", "dash", "pwsh", "powershell", "cmd", "wsl", "eval", "iex", "invoke-expression", "start-process", "python", "python3", "py",
    "node", "ssh", "xargs",
];

/// 書き込むと、ほかの人に見えるところ（curl・Invoke-RestMethod の相手）
const HOSTS: [&str; 6] = ["api.github.com", "slack.com", "discord.com", "discordapp.com", "api.telegram.org", "api.line.me"];

/// カードに出す中身の長さ（1 項目・コマンド 1 つ）
const SHOWN: usize = 3000;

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
    // GitHub の公式の道具は、動詞が後ろに付く（issue_read・issue_write・actions_get）
    if words.last().is_some_and(|w| looks_read_only(w)) {
        return false;
    }
    // サービスの名前が頭に付く道具（notion-get-comments・jira_get_issue）
    if let [first, second, ..] = words.as_slice() {
        let known = |w: &str| WORDS.contains(&w) || MAKES.contains(&w) || ["update", "delete", "edit", "remove", "close"].contains(&w);
        if !known(first) && looks_read_only(second) {
            return false;
        }
    }
    let has = |list: &[&str]| words.iter().any(|w| list.contains(&w.as_str()) || list.contains(&w.strip_suffix('s').unwrap_or(w)));
    server.to_lowercase().contains("github") || has(&WORDS) || (has(&THINGS) && has(&MAKES))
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

/// シェルのコマンドが、外に書き込むものか
pub fn command(text: &str) -> bool {
    !places(text).is_empty()
}

/// 外に書き込むコマンドごとの置き場所（はっきりしなければ None）。書き込まないなら空
fn places(text: &str) -> Vec<Option<String>> {
    let (rest, bodies) = without_heredocs(&join_lines(text));
    let (commands, clean) = split(&rest);
    let mut found: Vec<_> = commands.iter().flat_map(|c| writes(c, text)).collect();
    // 引用符が閉じていないと、後ろのコマンドを文字とまちがえるかもしれない。引用符を見ないで分けたものでも調べる
    if !clean {
        found.extend(loose(&rest, text));
    }
    found.extend(loose(&bodies, text));
    found.extend(web(&commands.concat(), text));
    found
}

/// 引用符の中も、全部コマンドとして見る（`bash -c '…'` の中など、区切りの分からないもの）
fn loose(text: &str, whole: &str) -> Vec<Option<String>> {
    let bare: String = text.chars().map(|c| if "\"'`(){},[]".contains(c) { ' ' } else { c }).collect();
    split(&bare).0.iter().flat_map(|c| writes(c, whole)).collect()
}

/// 1 つのコマンドの、外への書き込み。`whole` はもとの全体
fn writes(tokens: &[String], whole: &str) -> Vec<Option<String>> {
    let list: Vec<&str> = tokens.iter().map(String::as_str).collect();
    let programs: Vec<String> = list.iter().map(|t| program(t)).collect();
    let runs_text = programs.iter().any(|p| RUNNERS.contains(&p.as_str()));
    let mut found = Vec::new();
    for (i, token) in list.iter().enumerate() {
        if token.contains(char::is_whitespace) && (runs_text || token.contains("$(") || token.contains('`')) {
            found.extend(loose(token, whole));
        }
        let rest = &list[i + 1..];
        match programs[i].as_str() {
            "gh" if gh(rest, whole) => found.push(repo(rest)),
            "git" if git(rest) => found.push(None),
            _ => {}
        }
    }
    found
}

/// `gh` の後ろに書いてある置き場所。2 つ以上あって決められなければ None
fn repo(rest: &[&str]) -> Option<String> {
    let mut found: Vec<&str> = rest
        .iter()
        .enumerate()
        .filter_map(|(i, t)| match *t {
            "-R" | "--repo" => rest.get(i + 1).copied(),
            t => t.strip_prefix("--repo=").or_else(|| t.trim_start_matches('/').strip_prefix("repos/")),
        })
        .collect();
    found.dedup();
    match found.as_slice() {
        [one] => Some(one.to_string()),
        _ => None,
    }
}

/// ヒアドキュメントの中身を除いたものと、中身のうちシェルなどに渡して動かすもの
fn without_heredocs(text: &str) -> (String, String) {
    let (mut rest, mut bodies) = (String::new(), String::new());
    let mut lines = text.lines();
    while let Some(line) = lines.next() {
        rest.push_str(line);
        rest.push('\n');
        let Some(end) = heredoc_end(line).filter(|end| lines.clone().any(|l| l.trim() == end)) else { continue };
        let runs = line.split(|c: char| c.is_whitespace() || "|;&(".contains(c)).any(|t| RUNNERS.contains(&program(t).as_str()));
        for body in lines.by_ref().take_while(|l| l.trim() != end) {
            if runs {
                bodies.push_str(body);
                bodies.push('\n');
            }
        }
    }
    (rest, bodies)
}

/// `<<EOF`・`<<-'EOF'` の終わりの印（`<<<` は違う）
fn heredoc_end(line: &str) -> Option<String> {
    let (_, after) = line.split_once("<<")?;
    let word = after.trim_start_matches(['-', ' ', '\'', '"', '\\']);
    let end: String = word.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
    (!end.is_empty() && !after.starts_with('<')).then_some(end)
}

/// 行の続き（bash の \・PowerShell の `）をつなぐ
fn join_lines(text: &str) -> String {
    text.replace("\r\n", "\n").replace("\\\n", " ").replace("`\n", " ")
}

/// コマンドの区切り（改行・; | & と、( ) { }）と空白で分ける。引用符の中は 1 つの引数のまま。
/// 引用符が閉じていたら、2 つめが true
fn split(text: &str) -> (Vec<Vec<String>>, bool) {
    let mut commands = vec![Vec::new()];
    let mut token: Option<String> = None;
    let mut quote: Option<char> = None;
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match quote {
            Some(q) if c == q => quote = None,
            Some('"') if c == '\\' && chars.peek() == Some(&'"') => token.get_or_insert_default().push(chars.next().unwrap()),
            Some(_) => token.get_or_insert_default().push(c),
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                token.get_or_insert_default();
            }
            None if c.is_whitespace() || ";|&(){}`".contains(c) => {
                commands.last_mut().unwrap().extend(token.take());
                if c == '\n' || !c.is_whitespace() {
                    commands.push(Vec::new());
                }
            }
            None => token.get_or_insert_default().push(c),
        }
    }
    commands.last_mut().unwrap().extend(token);
    commands.retain(|c| !c.is_empty());
    (commands, quote.is_none())
}

/// コマンドの名前（フォルダと .exe を除く）
fn program(token: &str) -> String {
    let name = token.rsplit(['/', '\\']).next().unwrap_or(token).to_lowercase();
    name.strip_suffix(".exe").map(str::to_string).unwrap_or(name)
}

/// `-R 置き場所`・`--repo 置き場所` を除いた、`gh` の後ろの引数
fn without_repo<'a>(rest: &[&'a str]) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut rest = rest.iter();
    while let Some(t) = rest.next() {
        match *t {
            "-R" | "--repo" => drop(rest.next()),
            t if t.starts_with("--repo=") || t.starts_with("-R") => {}
            t => out.push(t),
        }
    }
    out
}

/// `gh` の後ろ。`whole` はコマンドの全体（GraphQL の文は、何行にも分かれることがある）
fn gh(rest: &[&str], whole: &str) -> bool {
    let args = without_repo(rest);
    match args.first() {
        Some(&"api") => api_writes(&args[1..], whole),
        Some(group) if GH_GROUPS.contains(group) => match args.get(1) {
            Some(verb) => !verb.starts_with('-') && !GH_READS.contains(verb) && !matches!(args.get(2), Some(&"--help" | &"-h")),
            None => false,
        },
        _ => false,
    }
}

/// `gh api` の後ろ。中身（-f・-F・--input）を付けると、方法を書かなくても POST になる
fn api_writes(args: &[&str], whole: &str) -> bool {
    if args.contains(&"graphql") {
        // 読むだけだと見て分かるもの（文がそのまま書いてあり、mutation がない）だけ、書き込みとみなさない
        return whole.contains("mutation") || whole.contains("=@") || whole.contains("$(") || whole.contains("--input") || !whole.contains('{');
    }
    let method = args.iter().enumerate().find_map(|(i, t)| match *t {
        "-X" | "--method" => args.get(i + 1).copied(),
        _ => t.strip_prefix("--method=").or(t.strip_prefix("-X")),
    });
    match method {
        Some(method) => !["GET", "HEAD"].contains(&method.to_uppercase().as_str()),
        None => args.iter().any(|t| ["-f", "-F", "--field", "--raw-field", "--input"].iter().any(|w| t.starts_with(w))),
    }
}

/// `git` の後ろが push か（`-C フォルダ`・`-c 設定` は飛ばす）
fn git(rest: &[&str]) -> bool {
    let mut words = rest.iter();
    while let Some(word) = words.next() {
        match *word {
            "-C" | "-c" => drop(words.next()),
            "push" => return !rest.contains(&"--dry-run"),
            w if w.starts_with('-') => {}
            _ => return false,
        }
    }
    false
}

/// curl・Invoke-RestMethod などで、`HOSTS` に書き込むか。URL を変数に入れたり `@{…}` をはさんだりするので、全体で見る
fn web(tokens: &[String], whole: &str) -> Option<Option<String>> {
    let host = HOSTS.iter().find(|h| whole.to_lowercase().contains(*h))?;
    let at = tokens.iter().position(|t| ["curl", "invoke-restmethod", "invoke-webrequest", "irm", "iwr", "wget"].contains(&program(t).as_str()))?;
    let url = tokens.iter().find(|t| t.to_lowercase().contains(host)).map(|t| t.rsplit_once('=').filter(|(k, _)| k.starts_with('$')).map_or(t.as_str(), |(_, v)| v).to_string());
    web_writes(&tokens[at + 1..]).then(|| url.or(Some(host.to_string())))
}

fn web_writes(rest: &[String]) -> bool {
    rest.iter().any(|t| {
        let lower = t.to_lowercase();
        if ["post", "put", "patch", "delete", "-body", "-infile"].contains(&lower.as_str()) {
            return true;
        }
        if t.starts_with("--") {
            return ["--data", "--form", "--json", "--post", "--upload", "--request=p", "--request=d"].iter().any(|w| lower.starts_with(w));
        }
        // -sXPOST・-sd のように、短い印はまとめて書ける
        let Some(short) = t.strip_prefix('-').filter(|s| !s.to_lowercase().starts_with("method") && !s.to_lowercase().starts_with("uri")) else { return false };
        match short.split_once('X') {
            Some((_, method)) => !["", "GET", "HEAD"].contains(&method),
            None => short.starts_with(['d', 'F', 'T']) || (short.len() <= 4 && short.contains(['d', 'F', 'T'])),
        }
    })
}

/// GitHub を読むだけのコマンド 1 つか（gh issue list など。つなげたもの・ファイルに書くものは違う）
pub fn only_reads_github(text: &str) -> bool {
    let (commands, clean) = split(&join_lines(text));
    let [tokens] = commands.as_slice() else { return false };
    let args: Vec<&str> = tokens.iter().map(String::as_str).collect();
    clean
        && !text.contains(['>', '<', '$', '`'])
        && program(args[0]) == "gh"
        && matches!(without_repo(&args[1..]).as_slice(), [group, "list" | "ls" | "view" | "status" | "diff" | "checks", ..] if GH_GROUPS.contains(group))
}

/// カードに出すコマンド。置き場所と、本文が見えていないことを、先に書く
pub fn shown(command: &str) -> String {
    let mut places: Vec<String> =
        places(command).into_iter().map(|p| p.unwrap_or_else(|| "コマンドからは分からない（心当たりがなければ、やめてね）".into())).collect();
    places.dedup();
    let mut lines = vec![format!("置き場所：{}", places.join("、"))];
    let file = |w: &str| command.contains(w);
    let inline = file("<<");
    if file("--body-file") || file("--notes-file") || file("--input") || file("=@") || file("Get-Content") || file("$(<") || (file("$(cat") && !inline) || (file(" -F ") && !file(" api ")) {
        lines.push("（中身はファイルにあって、ここには出ていない）".into());
    }
    lines.push(clip(command.trim()));
    lines.join("\n")
}

/// カードに出す、道具に渡す中身（1 行に 1 つ）。置き場所や題名が長い本文に押し出されないように、短いものから並べる
pub fn fields(input: &Value) -> String {
    let mut lines: Vec<String> = input
        .as_object()
        .into_iter()
        .flatten()
        .map(|(key, value)| format!("{key}：{}", clip(&value.as_str().map(str::to_string).unwrap_or_else(|| value.to_string()))))
        .collect();
    lines.sort_by_key(|l| l.chars().count());
    lines.join("\n")
}

/// 長すぎる中身は、切ったことが分かるように、まん中を切る（終わりにある題名や置き場所も見えるように）
fn clip(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= SHOWN {
        return text.to_string();
    }
    let end = SHOWN / 4;
    let part = |c: &[char]| c.iter().collect::<String>();
    format!("{}\n…（長いので、ここは省いた）…\n{}", part(&chars[..SHOWN - end]), part(&chars[chars.len() - end..]))
}

/// Claude Code に、外への書き込みになりうる道具の前では、かならず NEMU. に聞かせる。
/// 使う人の Claude Code の設定に「聞かずに許す」（allow の `Bash(gh *)` や bypassPermissions）があっても、
/// ask の決まりが先に効く（2.1.358 で確かめた）。設定は `work` のファイルで渡す。
/// `full`（フルアクセスモード）なら、`policy.rs` がその場で許すので、シェルは全部聞かせる。
/// オフのときは、聞かれる回数が増えないように、外への書き込みになりうるものだけ。
/// ただし `folder`（使う人のフォルダで動く）なら、そのフォルダの設定の「聞かずに許す」で確認が減らないように、変えるもの全部
pub fn always_ask(command: &mut Command, work: &Path, full: bool, folder: bool) -> Result<(), String> {
    let path = work.join("ask.json");
    std::fs::write(&path, json!({ "permissions": { "ask": ask_rules(full, folder) } }).to_string()).map_err(|e| e.to_string())?;
    command.arg("--settings").arg(path);
    Ok(())
}

fn ask_rules(full: bool, folder: bool) -> Vec<String> {
    let mut rules = Vec::new();
    if folder && !full {
        rules.extend(["Edit", "Write", "NotebookEdit", "mcp__*"].map(String::from));
    }
    for shell in ["Bash", "PowerShell"] {
        if full || folder {
            rules.push(shell.to_string());
            continue;
        }
        for program in ["gh", "gh.exe"] {
            rules.push(format!("{shell}({program} *)"));
        }
        for program in ["git", "git.exe"] {
            rules.push(format!("{shell}({program} *push*)"));
        }
        for program in ["curl", "curl.exe", "Invoke-RestMethod", "Invoke-WebRequest", "irm", "iwr"] {
            rules.extend(HOSTS.iter().map(|host| format!("{shell}({program} *{host}*)")));
        }
    }
    // 道具の名前は大文字と小文字を分けるので、両方を書く（create_issue・createIssue）
    for word in WORDS.iter().filter(|w| **w != "pr").chain(&THINGS).chain(&["github", "gitHub"]) {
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
            "echo \"$(gh issue create --title t)\"",
            "gh issue create -R a/b --body 'use --help to see'",
            "git -C \"C:/Users/x/My Project\" push",
            "git -c \"user.name=Foo Bar\" push",
            "GH_TOKEN=x gh issue create --title t",
            "cat <<EOF > x.md\ndon't\nEOF\ngh issue create --title 'it is' --body-file x.md",
            "python -c \"import os; os.system('gh issue create --title t')\"",
            "gh api graphql -f query=\"$(cat q.graphql)\"",
            "irm -Uri https://api.github.com/repos/a/b/issues -Headers @{ A = 'x' } -Method Post -Body $b",
            "URL=https://hooks.slack.com/x\ncurl -d '{}' \"$URL\"",
            "bash <<'EOF'\ngh issue create --title t\nEOF",
            "gh issue create -R a/b --body \"$(cat <<'EOF'\ndon't\nEOF\n)\"",
            "curl -sXPOST https://api.github.com/repos/a/b/issues",
            "curl -s -d '{}' https://hooks.slack.com/x",
            "curl --json '{}' https://discord.com/api/webhooks/x",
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
            "cat <<'EOF' > memo.md\ngit push\ngh issue create\nEOF",
            "git commit -m \"$(cat <<'EOF'\ngit push の前に聞く\nEOF\n)\"",
            "git commit -m 'git push の前に聞く'",
            "grep -rn 'gh issue create' .",
            "gh search prs label bug",
            "curl -fsSL https://slack.com/x",
            "curl -X POST http://localhost:3000/api -d x",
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
            "mcp__slack__slack_schedule_message",
            "mcp__discord__create_message",
            "mcp__mail__forward_email",
            "mcp__x__create_pull_request",
        ] {
            assert!(tool(name), "{name}");
        }
        for name in [
            "mcp__github__list_issues",
            "mcp__github__issue_read",
            "mcp__github__pull_request_read",
            "mcp__github__actions_get",
            "mcp__github__projects_list",
            "mcp__docker__pull_image",
            "mcp__notion__notion-get-comments",
            "mcp__atlassian__jira_get_issue",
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
        for word in ask_rules(true, false).iter().filter_map(|r| r.strip_prefix("mcp__*")).map(|r| r.trim_end_matches('*')) {
            assert!(!names.iter().any(|n| n.contains(word)), "{word}");
        }
    }

    #[test]
    fn shows_the_place_and_title_even_when_the_body_is_long() {
        let long = "あ".repeat(SHOWN * 2);
        let text = shown(&format!("gh issue create --title 題 --body '{long}' -R a/b"));
        assert!(text.starts_with("置き場所：a/b\n") && text.contains("題") && text.contains("省いた"));
        assert!(shown("gh api repos/a/b/issues -f title=t").starts_with("置き場所：a/b/issues\n"));
        assert!(shown("gh issue create --title t").starts_with("置き場所：コマンドからは分からない"));
        assert!(shown("gh issue list -R a/b; gh issue create -R c/d --body 'use -R x/y'").starts_with("置き場所：c/d\n"));
        assert!(shown("grep -R foo . && git push").starts_with("置き場所：コマンドからは"));
        assert!(shown("$u='https://discord.com/api/x'\nirm -Uri $u -Method Post").starts_with("置き場所：https://discord.com/api/x\n"));
        assert!(fields(&json!({ "body": long, "repo": "study-plan", "title": "題" })).starts_with("title：題\nrepo：study-plan\nbody："));
    }

    #[test]
    fn says_when_the_body_is_not_shown() {
        for text in ["gh issue create --body-file x.md", "gh issue create -F x.md", "gh issue create --body \"$(cat x.md)\""] {
            assert!(shown(text).contains("中身はファイル"), "{text}");
        }
        for text in ["gh issue create --body x", "gh issue create --body \"$(cat <<'EOF'\nx\nEOF\n)\""] {
            assert!(!shown(text).contains("中身はファイル"), "{text}");
        }
    }

    #[test]
    fn knows_a_single_command_that_only_reads_github() {
        assert!(only_reads_github("gh issue list -R a/b") && only_reads_github("gh -R a/b pr view 3"));
        for text in ["gh issue list; rm -rf x", "gh issue list > x", "gh issue create --title t", "ls", "gh pr checkout 3", "gh issue view $(rm x)", ""] {
            assert!(!only_reads_github(text), "{text}");
        }
    }
}
