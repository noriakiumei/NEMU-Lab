//! AI の CLI（`claude -p`・`codex exec`）を起動し、頼みごとの文を渡し、終わったら答えを受け取る

use std::fs::File;
use std::io::Write;
use std::path::Path;
use std::process::{Child, Stdio};
use std::time::Duration;

use crate::cli::{Brain, Setup};

/// AI に渡す頼み方。`folder` は、作業する使う人のフォルダ
pub(super) fn prompt(task: &str, folder: Option<&Path>) -> String {
    let place = folder.map_or_else(String::new, |folder| {
        format!(
            "\n作業するフォルダ：{}（使う人が、使っていいと答えた）\n\
             - このフォルダの中のことは、画面を操作せず、ファイルの道具とシェルで進める。はじめに、フォルダの決まり（AGENTS.md・CLAUDE.md・README など）と今の様子を見て、それに合わせる。\n\
             - このフォルダの外のファイルは、頼まれない限り変えない。使う人が途中まで変えたものを、消さない・戻さない。\n",
            folder.display()
        )
    });
    format!(
        "あなたは NEMU.。使う人のデスクトップに住んでいるキャラクターで、使う人のかわりにパソコンを操作する。\n\
         画面の操作（ウィンドウを選ぶ・押す・文字を入れる・キーを押す・スクロール・アプリやファイルを開く）は、nemu の道具（list_windows・open_app・read_screen・see・click・click_at・type_text・type_here・press_key・scroll・find_files・open_files・download）で行う。NEMU. がその操作を体で演じて使う人に見せるので、画面でできることはシェルで済ませない。\n\
         調べもの・ファイルの準備のような画面のいらないことには、シェルやコネクタなど、ほかの道具も使ってよい。\n\
         \n\
         やること：{task}\n{place}\
         \n\
         進め方：\n\
         - 頼まれた条件を押さえ、操作のあとは画面や成果物を見て満たせたかを確かめる。足りない条件があれば続ける。うまくいかなければ現在の状態を読み直し、許可された範囲の別の手順を試す。送信や購入などは結果が不明でもくり返さない。完了を確認できなかった部分は答えに明記する。\n\
         - スタートから操作するよう頼まれたときは、最初に click_start でタスクバーのスタートボタンを押す。スタートメニューでアプリ名を type_here で打ち、検索結果のアプリをクリックする。開いたブラウザは list_windows と read_screen で選ぶ。\n\
         - それ以外で画面の操作が必要なときは、最初に list_windows で開いているウィンドウを見て、やることに合うアプリのウィンドウを選び、read_screen の window に番号を入れて読む。\n\
         - やることに名前が出てくるアプリ（MusicBee・メモ帳など）は、そのアプリを使う。一覧になければ open_app で開く。\n\
         - Web のページを見る・操作するときは、一覧に「ふだんの Chrome」のタブがあれば、そちらを使う（使う人がログインしたままなので、ログインが要るサイトもそのまま使える）。開いているタブがやることに合えばそのタブを、合わなければ「新しいタブを開く」を選ぶ。「ふだんの Chrome」がなければ、0 番の NEMU. 専用の Chrome を選ぶ（選ぶと開く）。アプリでできることに Chrome を使わない。\n\
         - 番号を選んで click・type_text・press_key・scroll で1つずつ操作する。どれも操作のあとの画面の一覧を返すので、それを見て次を決める（ふつうは読み直さなくてよい）。\n\
         - read_screen の一覧に、押したいもの・入れたいところが出てこないとき（画面を自分で描くアプリ：音楽プレーヤー・ゲーム・お絵かきアプリなど）は、see でウィンドウの画像を見て、click_at で画像の座標を押し、type_here で文字を入れる。押したあとは see で結果を確かめる。\n\
         - 画面の一覧に押すものがほとんど出てこないアプリ（音楽プレーヤーなど）は、press_key のキーでも操作できる。再生・一時停止・次の曲・前の曲・音量は、メディアキー（play_pause・next_track・prev_track・volume_up・volume_down）で、どのウィンドウからでも効く。\n\
         - 音楽をかける頼みで、曲・アルバム・アーティストの指定がなければ、すぐ press_key の play_pause を押す（いまの曲の続きが流れる）。\n\
         - 曲・アルバム・アーティストの指定があって、画面（一覧と see の画像）で選べないときは、find_files でそのフォルダかファイルを探し、open_files でプレーヤーに渡す。見つからなければ、play_pause で続きを流し、選べなかったことを答えに書く。\n\
         - 音を出すアプリは、画面の一覧の最後に「音：」の行が出る。音楽をかけたら、音が出ているかを確かめてから終わる。出ていなければ play_pause を1回押して、もう一度確かめる（押しすぎると止まるので、何度も押さない）。\n\
         - 探しているものが一覧にないときは、スクロールする前に read_screen で1回だけ読み直す（読み込みが遅れて、一覧にまだ出ていないことがある）。\n\
         - ふだんの Chrome のタブを閉じるときは close_tab を使う（タブの並びは画面に写らないので、× を探さない）。新しいタブは、一覧の「新しいタブを開く」を read_screen で選ぶ。\n\
         - ふだんの Chrome でファイル（講義資料の PDF など）を手に入れるときは、download で落とす（リンクを押したり Ctrl+S を押したりしない。後ろのタブでは保存の画面が出ない）。ファイルのリンク（PDF・zip・jar など）にだけ使い、ページへのリンクには使わない。答えの保存した場所を使って続ける。\n\
         - 使っていないバックグラウンドのアプリやプロセスを閉じる頼みは、list_idle_processes で調べ、頼みに合うものだけを close_processes で閉じる。タスクマネージャーやシェル（taskkill・Stop-Process）では閉じない。どれを閉じるか頼みから決まらないときは、起動したアプリがもう終わっているものを選び、ほかは名前を答えに書く。設定でオフと返ってきたら、閉じずに、設定の「PC の手入れ」でオンにできると答える。\n\
         - 確かめるために起動したアプリ・画面・サーバー（java の画面など）は、答える前に閉じる（開いたままだと作業が終わらない）。\n\
         - Chrome で検索するときや URL を開くときは、アドレスバー（textbox）に type_text で言葉か URL を入れて submit を true にする。\n\
         - 操作の say に、いまやることを短く（20 文字くらいで）入れると、NEMU. が使う人に言う。\n\
         - 操作と read_screen の doing に、いまやっていることを使う人に見せるひとことで（30 文字くらいで。例：「天気のサイトで、明日の天気を探してる」）入れる。NEMU. のそばに出るので、やることの区切りが変わったら書きかえる。\n\
         - 操作の purpose に、何のための操作か（送る・保存するなど仕上げは finish、調べもの・探しものは search、読み込みや再生を待つときは wait）を入れると、NEMU. が結果に合わせて動く。分からなければ入れない。\n\
         - ロボット確認（CAPTCHA。「私はロボットではありません」のチェックボックスや、画像を選ぶ問題）は、自分で押したり解いたりしない。NEMU. が見つけて使う人に頼み、その結果を返すので、それに従う。\n\
         - 送る・買う・注文する・消す・投稿する・払うなど、取り消せない操作をするときは、click・click_at・type_text・type_here の irreversible を true にする（設定によっては、NEMU. が使う人の OK をもらってから行う。OK が出なかったら、その操作はしない）。\n\
         - 外への書き込み（GitHub の Issue・PR・コメント・push、メールやメッセージの送信、投稿など）は、上の「やること」に、それをするとはっきり書いてあるときだけする。書いてなければ、画面からもコマンドからも書き込まず、置き場所・題名・中身の案を答えに書いて「{ASK}」で終える。置き場所がはっきりしないときも、推測で決めない。書き込むときは、中身が使う人に見えるように、本文はファイルにせずコマンドに直接書く（gh なら --body と -R）。\n\
         - Issue を作るときは、先にそのリポジトリの Issue の決まり・ひな形・いまある Issue を読み、それに合わせる。1 件に 1 つの問題だけを書く（別々に直せるものを 1 件にまとめない。同じ問題がもうあれば、作らずに知らせる）。題名はその問題の中身にし、本文は、起きていること・どうなってほしいか・直ったと確かめる方法の順に書く。使う人の会話をそのまま写さず、推測は推測と書く。\n\
         - 終わったら、結果をやわらかい話し言葉で答える。ファイルをダウンロードしたり作ったりしたら、その場所（フルパス）も書く。できなかったことは、できなかったとはっきり書く。\n\
         - 答えのいちばん最後の行には、頼まれたことが全部できたら「{DONE}」、できなかったことが 1 つでもあれば「{NOT_DONE}」とだけ書く。\
         1 回しかできない操作（受験の開始・提出など）の手前で、使う人の判断が要って止めたときは「{ASK}」とだけ書く。\n\
         - 「{ASK}」で止めるときは、答えのいちばん上に、確かめたいことを 1〜2 文の質問で書く（「〇〇でいい？」のように、短く答えられる形。おすすめがあれば添える）。調べたこと・案はその下に短く。作業の途中では使う人に聞けないので、聞くことは 1 回にまとめる。前回の答えと同じ説明はくり返さない。"
    )
}

/// AI の答えの最後に書いてもらう印（`outcome` で読む）
const DONE: &str = "結果：できた";
const NOT_DONE: &str = "結果：できなかった";
const ASK: &str = "結果：使う人に確かめたい";

/// 任された AI が、頼まれたことを全部できたか（答えの最後の行の印で決める）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// 最後の行がちょうど「結果：できた」
    Done,
    /// 最後の行がちょうど「結果：できなかった」
    NotDone,
    /// 最後の行がちょうど「結果：使う人に確かめたい」（1 回しかできない操作の手前などで、使う人の判断を待って止めた）
    Ask,
    /// 印がない・形が違う（「結果：できたか不明」など）。できたとみなさない
    Unknown,
}

/// AI の答えから、最後の行の「結果：できた／できなかった」を読む。
/// 最後の行が印とぴったり同じときだけ印として読み、外した本文を返す。印がない・形が違うときは `Unknown` で、答えはまるごと返す
pub(super) fn outcome(answer: &str) -> (Outcome, String) {
    let trimmed = answer.trim_end();
    let (body, last) = match trimmed.rfind('\n') {
        Some(i) => (&trimmed[..i], trimmed[i + 1..].trim()),
        None => ("", trimmed.trim()),
    };
    // 太字・コード・かぎかっこで囲んでいても読む（中身は変えない）
    let last = last.trim_matches(|c: char| c == '*' || c == '`' || c == '「' || c == '」').trim();
    let result = if last == DONE {
        Outcome::Done
    } else if last == NOT_DONE {
        Outcome::NotDone
    } else if last == ASK {
        Outcome::Ask
    } else {
        return (Outcome::Unknown, trimmed.to_string());
    };
    (result, body.trim_end().to_string())
}

/// AI を起動する。頼み方は標準入力で渡す（引数で渡すと、日本語や記号の扱いが Windows で崩れやすいため）
/// `full` はフルアクセスモード：オンなら、どの道具も使わせる。ただし Claude Code は、外への書き込みになりうるものを NEMU. に聞いてくる。
/// オフなら、nemu の道具と読むだけの道具のほかは、Claude Code が NEMU. に聞いてくる。
/// `folder` があれば、NEMU. の作業フォルダではなく、そこで起動する（使ってよいかは、呼ぶ前に使う人に聞く）。
/// `codex exec` と `agy` は途中で聞けないので、ここで決める（オンなら、外への書き込みは頼み方の文でだけ止めている）
pub(super) fn launch(brain: Brain, setup: &Setup, url: &str, input: &str, work: &Path, folder: Option<&Path>, full: bool) -> Result<Child, String> {
    let out = File::create(work.join("out.txt")).map_err(|e| e.to_string())?;
    let err = File::create(work.join("stderr.txt")).map_err(|e| e.to_string())?;
    let place = folder.map_or_else(crate::folder::work, |folder| Ok(folder.to_path_buf()))?;
    let mut command = match brain {
        Brain::Claude => {
            let exe = brain
                .find()
                .ok_or("Claude Code（claude）が見つからない。入れてログインしておいてね")?;
            let config = work.join("mcp.json");
            let json = serde_json::json!({ "mcpServers": { "nemu": { "type": "http", "url": url } } });
            std::fs::write(&config, json.to_string()).map_err(|e| e.to_string())?;
            let mut command = crate::cli::command(exe)?;
            // nemu の道具を足す。使う人の MCP 設定と claude.ai のコネクタもそのまま読む（--strict-mcp-config を付けない）
            // 出力は1行ずつの JSON にする。作業が進むたびに out.txt が増えるので、シェルだけで作業していても止まっていないと分かる
            command.args(["-p", "--output-format", "stream-json", "--verbose", "--mcp-config"]);
            command.arg(&config);
            setup.apply_cli_args(&mut command, brain);
            // どちらのモードでも、許していない道具は黙って断られずに NEMU. の approve を通して、共通の権限判定で決める（`policy.rs`）。
            // フルアクセスモードで聞いてくるのは、外への書き込みになりうるもの（`outward.rs`）だけ
            command.args(["--permission-prompt-tool", "mcp__nemu__approve"]);
            crate::outward::always_ask(&mut command, work, full, folder.is_some())?;
            if full {
                command.args(["--permission-mode", "bypassPermissions"]);
            } else {
                // nemu の道具と読むだけの組みこみの道具は、前もって許可しておくので、操作のたびに聞かれない
                command.args([
                    "--allowedTools",
                    "mcp__nemu__task_checkpoint,mcp__nemu__list_windows,mcp__nemu__click_start,mcp__nemu__open_app,mcp__nemu__read_screen,mcp__nemu__click,mcp__nemu__type_text,mcp__nemu__press_key,mcp__nemu__scroll,mcp__nemu__find_files,mcp__nemu__open_files,mcp__nemu__download,mcp__nemu__close_tab,mcp__nemu__see,mcp__nemu__click_at,mcp__nemu__type_here,mcp__nemu__list_idle_processes,mcp__nemu__close_processes,Read,Glob,Grep,WebSearch,WebFetch",
                ]);
            }
            command
        }
        Brain::Codex => {
            let exe = brain
                .find()
                .ok_or("Codex（codex）が見つからない。入れてログインしておいてね")?;
            let mut command = crate::cli::command(exe)?;
            // オフでも、作業フォルダの中の書きこみはチャットの Codex と同じく許す（`codex exec` は途中で使う人に聞けない）
            let sandbox = if full { "danger-full-access" } else { "workspace-write" };
            command.args(["exec", "--skip-git-repo-check", "--sandbox", sandbox, "--color", "never", "--ephemeral"]);
            // 使う人の config.toml（ほかの MCP サーバーなど）もそのまま読む
            // nemu の道具を、操作のたびに聞かずに使えるようにする（値は TOML として読めないので、そのまま文字として入る）
            command.args(["-c", &format!("mcp_servers.nemu.url={url}")]);
            command.args(["-c", "mcp_servers.nemu.default_tools_approval_mode=approve"]);
            command.args(["-c", "mcp_servers.nemu.required=true"]);
            command.arg("-o").arg(work.join("answer.txt"));
            setup.apply_cli_args(&mut command, brain);
            command.arg("-");
            command
        }
        Brain::Antigravity => {
            let exe = brain
                .find()
                .ok_or("Antigravity（agy）が見つからない。入れてログインしておいてね")?;
            // nemu の道具は、起動する場所の .agents/mcp_config.json で渡す（agy に MCP の設定を渡す引数はない）。
            // 起動するのは `work`、作業フォルダは --add-dir で足す
            let agents = work.join(".agents");
            std::fs::create_dir_all(&agents).map_err(|e| e.to_string())?;
            let json = serde_json::json!({ "mcpServers": { "nemu": { "serverUrl": url } } });
            std::fs::write(agents.join("mcp_config.json"), json.to_string()).map_err(|e| e.to_string())?;
            let mut command = crate::cli::command(exe)?;
            // 頼みは stream-json の 1 行で渡し、標準入力を閉じると、答え終わって終わる
            command.args(["--input-format", "stream-json", "--output-format", "stream-json"]);
            command.arg("--add-dir").arg(&place);
            // agy は途中で使う人に聞けない。オフなら、許可の要る道具は断られる（読むだけの道具と nemu の道具は使える）
            if full {
                command.arg("--dangerously-skip-permissions");
            }
            setup.apply_cli_args(&mut command, brain);
            command
        }
    };
    let input = match brain {
        Brain::Antigravity => format!("{}\n", crate::chat::agy_user_line(input)),
        _ => input.to_string(),
    };
    let cwd = if brain == Brain::Antigravity { work.to_path_buf() } else { place };
    let mut child = command
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::from(out))
        .stderr(Stdio::from(err))
        .spawn()
        .map_err(|e| format!("{} を起動できなかった: {e}", brain.label()))?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(input.as_bytes())
            .map_err(|e| e.to_string())?;
    }
    Ok(child)
}

/// AI の最後の答え（NEMU. が言う。長さは縛らず、吹き出しには頭だけ出して、全部はチャットに残す）。AI が失敗して終わったら、わけを短く返す（くわしくはログ）
pub(super) fn answer(brain: Brain, task: &str, folder: Option<&Path>, work: &Path, success: bool) -> Result<String, String> {
    let file = match brain {
        Brain::Claude | Brain::Antigravity => work.join("out.txt"),
        Brain::Codex => work.join("answer.txt"),
    };
    let text = std::fs::read_to_string(file).unwrap_or_default();
    let text = match brain {
        Brain::Claude => claude_result(&text)?,
        Brain::Codex => text,
        Brain::Antigravity => agy_result(&text)?,
    };
    let text = text.trim();
    if success && !text.is_empty() {
        return Ok(text.to_string());
    }
    // Claude Code は、CLI に確かめて、切れていればチャットからログインし直せるように知らせる
    if let Some(text) = (brain == Brain::Claude).then(|| crate::login::expired("")).flatten() {
        return Err(text.into());
    }
    if brain != Brain::Claude && logged_out(task, folder, work) {
        return Err(format!("{}にログインし直してね", brain.label()));
    }
    Err(format!("{}が途中で止まっちゃった。ログはドキュメント\\NEMU\\logs の nemu-ai-…log", brain.label()))
}

/// AI が最後の答えを出し終えたか（Claude Code は stream-json の最後の行が `result`、Codex は答えのファイルができた）。
/// CLI が終わらないままでも、答えがあれば作業は終わっている
pub(super) fn answered(brain: Brain, work: &Path) -> bool {
    match brain {
        Brain::Claude => std::fs::read_to_string(work.join("out.txt"))
            .ok()
            .and_then(|out| out.lines().rev().find(|l| !l.trim().is_empty()).and_then(|l| serde_json::from_str::<serde_json::Value>(l).ok()))
            .is_some_and(|last| last["type"] == "result"),
        Brain::Codex => std::fs::read_to_string(work.join("answer.txt")).is_ok_and(|a| !a.trim().is_empty()),
        Brain::Antigravity => std::fs::read_to_string(work.join("out.txt")).is_ok_and(|out| crate::chat::agy_last_result(&out).is_some()),
    }
}

/// agy の stream-json の出力から、最後の答えを取り出す
fn agy_result(out: &str) -> Result<String, String> {
    let Some(result) = crate::chat::agy_last_result(out) else { return Ok(String::new()) };
    if !crate::chat::agy_result_ok(&result) {
        let detail = result["error"].as_str().or_else(|| result["error"]["message"].as_str()).unwrap_or("error");
        return Err(format!("Antigravity が作業を終えられなかった（{}）", detail.chars().take(180).collect::<String>()));
    }
    Ok(result["response"].as_str().unwrap_or("").trim().to_string())
}

/// Claude Code の stream-json の出力から、最後の答え（`result`）を取り出す
fn claude_result(out: &str) -> Result<String, String> {
    let result = out.lines()
        .rev()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .find(|j| j["type"] == "result");
    let Some(result) = result else { return Ok(String::new()) };
    let text = result["result"].as_str().unwrap_or("").trim();
    if crate::cli::claude_result_is_error(&result) {
        let detail = if text.is_empty() { result["subtype"].as_str().unwrap_or("error") } else { text };
        if let Some(text) = crate::login::expired(detail) {
            return Err(text.into());
        }
        return Err(format!("Claude Code が作業を終えられなかった（{}）", detail.chars().take(180).collect::<String>()));
    }
    Ok(text.to_string())
}

/// ログインが切れて止まったか。AI の出力とエラー出力の最後のほうに、ログインのエラーが出ているかで見る。
/// Codex はエラー出力に頼み方の文（「ログインする…操作はしない」）や道具の結果をそのまま書くので、
/// 頼み方の行は除き、最後のほうだけを見る（ログイン切れなら、道具を呼ぶ前にすぐ止まる）
fn logged_out(task: &str, folder: Option<&Path>, work: &Path) -> bool {
    let asked = prompt(task, folder);
    let read = |name: &str| std::fs::read_to_string(work.join(name)).unwrap_or_default();
    let text = format!("{}\n{}", read("out.txt"), read("stderr.txt"));
    let lines: Vec<String> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !asked.contains(*l))
        .map(str::to_lowercase)
        .collect();
    let tail = &lines[lines.len().saturating_sub(15)..];
    let words = ["not logged in", "/login", "log in", "login", "unauthorized", "401 ", "ログイン"];
    tail.iter().any(|l| words.iter().any(|w| l.contains(w)))
}

/// AI の CLI の出力（out.txt と stderr.txt）の大きさの合計。増えていれば、AI はまだ作業している
pub(super) fn output_len(work: &Path) -> u64 {
    ["out.txt", "stderr.txt"]
        .iter()
        .filter_map(|name| std::fs::metadata(work.join(name)).ok())
        .map(|m| m.len())
        .sum()
}

/// 前に任せたときの記録と CLI の出力のフォルダ（NEMU. のフォルダの logs と、前の版が置いた %TEMP% の nemu-ai-…）のうち、
/// 7 日より古いものを消す
pub(super) fn remove_old_logs() {
    const KEEP: Duration = Duration::from_secs(7 * 24 * 60 * 60);
    let dirs = [crate::folder::logs().ok(), Some(std::env::temp_dir())];
    let entries = dirs.into_iter().flatten().filter_map(|dir| std::fs::read_dir(dir).ok()).flatten();
    for entry in entries {
        let Ok(entry) = entry else { continue };
        if !entry.file_name().to_string_lossy().starts_with("nemu-ai-") {
            continue;
        }
        let old = entry
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.elapsed().ok())
            .is_some_and(|age| age > KEEP);
        if old {
            let path = entry.path();
            let _ = if path.is_dir() { std::fs::remove_dir_all(&path) } else { std::fs::remove_file(&path) };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sees_the_answer_before_the_cli_ends() {
        let work = std::env::temp_dir().join(format!("nemu-answered-{}", std::process::id()));
        std::fs::create_dir_all(&work).unwrap();
        let out = work.join("out.txt");
        std::fs::write(&out, "{\"type\":\"assistant\"}\n").unwrap();
        assert!(!answered(Brain::Claude, &work));
        // 答えを出したあと、確かめに開いたアプリが残っていて CLI が終わらないとき
        std::fs::write(&out, "{\"type\":\"assistant\"}\n{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"できたよ\"}\n").unwrap();
        assert!(answered(Brain::Claude, &work));
        assert!(!answered(Brain::Codex, &work));
        std::fs::write(work.join("answer.txt"), "できたよ").unwrap();
        assert!(answered(Brain::Codex, &work));
        let _ = std::fs::remove_dir_all(&work);
    }

    #[test]
    fn delegated_model_and_effort_match_the_chat_selection() {
        let args = |brain, setup: Setup| {
            let mut cmd = std::process::Command::new("test");
            setup.apply_cli_args(&mut cmd, brain);
            cmd.get_args().map(|s| s.to_str().unwrap().to_owned()).collect::<Vec<_>>()
        };
        assert_eq!(args(Brain::Codex, Brain::Codex.default_setup()), ["--model", "gpt-6.2-sol", "-c", "model_reasoning_effort=high"]);
        assert_eq!(args(Brain::Claude, Brain::Claude.default_setup()), ["--model", "opus", "--effort", "high"]);
        let custom = Setup { model: Some("sonnet".into()), effort: None };
        assert_eq!(args(Brain::Claude, custom), ["--model", "sonnet"]);
    }

    #[test]
    fn claude_result_takes_the_last_result_line() {
        let out = concat!(
            "{\"type\":\"system\",\"subtype\":\"init\"}\n",
            "{\"type\":\"assistant\",\"message\":{\"content\":[{\"type\":\"text\",\"text\":\"途中\"}]}}\n",
            "{\"type\":\"result\",\"subtype\":\"success\",\"result\":\"曲をかけたよ\"}\n"
        );
        assert_eq!(claude_result(out).unwrap(), "曲をかけたよ");
        assert_eq!(claude_result("壊れた出力").unwrap(), "");
        let limit = r#"{"type":"result","subtype":"success","is_error":true,"result":"5-hour limit"}"#;
        assert!(claude_result(limit).unwrap_err().contains("5-hour limit"));
    }

    #[test]
    fn output_len_grows_with_cli_output() {
        let work = std::env::temp_dir().join(format!("nemu-test-output-len-{}", std::process::id()));
        std::fs::create_dir_all(&work).unwrap();
        std::fs::write(work.join("out.txt"), "a").unwrap();
        let before = output_len(&work);
        std::fs::write(work.join("stderr.txt"), "bb").unwrap();
        assert!(output_len(&work) > before);
        let _ = std::fs::remove_dir_all(&work);
    }
}

#[cfg(test)]
mod outcome_tests {
    use super::{outcome, prompt, Outcome};

    #[test]
    fn tells_the_folder_only_when_there_is_one() {
        let folder = std::path::Path::new("D:/maps");
        assert!(prompt("地図を直して", Some(folder)).contains("やること：地図を直して\n\n作業するフォルダ：D:/maps（"));
        assert!(!prompt("地図を直して", None).contains("作業するフォルダ："));
    }

    #[test]
    fn reads_only_the_exact_result_line() {
        assert_eq!(outcome("ダウンロードできなかった…\n結果：できなかった"), (Outcome::NotDone, "ダウンロードできなかった…".into()));
        assert_eq!(outcome("落としたよ。C:\\a.pdf\n\n**結果：できた**\n"), (Outcome::Done, "落としたよ。C:\\a.pdf".into()));
        assert_eq!(outcome("結果：できなかった"), (Outcome::NotDone, "".into()));
        assert_eq!(outcome("受験は 1 回だけなので、始める前に止めたよ\n結果：使う人に確かめたい"), (Outcome::Ask, "受験は 1 回だけなので、始める前に止めたよ".into()));
        // 印がない・形が違うときは、できたとみなさず、答えはまるごと残す
        assert_eq!(outcome("かけたよ"), (Outcome::Unknown, "かけたよ".into()));
        assert_eq!(outcome("保存した\n結果：できたか不明"), (Outcome::Unknown, "保存した\n結果：できたか不明".into()));
        assert_eq!(outcome("開いた\n保存できなかった"), (Outcome::Unknown, "開いた\n保存できなかった".into()));
        assert_eq!(outcome("結果：できた。ただし保存はまだ"), (Outcome::Unknown, "結果：できた。ただし保存はまだ".into()));
    }
}
