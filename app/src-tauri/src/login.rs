//! Claude Code のログインが切れたときに、NEMU. の中からログインし直す。
//!
//! 頭脳（チャット・ルーティン・任せた作業・夢日記・箱庭）がログイン切れで失敗したら、`expired` を呼ぶ。
//! 切れるごとに 1 回だけ、デスクトップ通知とチャットのカード（`login.ts`）で知らせる。使う人が見ていない裏の動きで切れても、そこで分かるように。
//! カードの「ログインし直す」で `claude auth login` を起こす。ブラウザでの承認は使う人がする。
//! 終わったらログインを確かめ、頭脳を起動し直す。画面は、切れて答えられなかった文を自分でもう一度送る。
//!
//! パスワード・トークンは扱わない（CLI が自分で保存する）。ログインの URL とコードは、ログにも記録にも残さない。

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::channel;
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::cli::Brain;

/// ログインが切れたときに、返事の代わりに出す文。画面（`login.ts` の EXPIRED）が、送り直してよい失敗かをこの文で見分ける
pub const EXPIRED: &str = "Claude Code のログインが切れちゃった。「ログインし直す」を押すと、つなぎ直せるよ";

/// ブラウザでの承認を待つ長さ
const LOGIN_LIMIT: Duration = Duration::from_secs(10 * 60);
/// `claude auth status` の答えを待つ長さ
const STATUS_LIMIT: Duration = Duration::from_secs(5);
/// ログインし直してからこのあいだに届くログイン切れは、前のログインで動いていたものの遅れた失敗とみなす
const LATE: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "lowercase")]
enum Phase {
    /// 切れていない（または、まだ分からない）
    #[default]
    Idle,
    /// 切れている。使う人がログインし直すのを待っている
    Needed,
    /// ブラウザでの承認を待っている
    Waiting,
    /// ログインし直せた
    Done,
}

/// 画面に渡す状態
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginState {
    phase: Phase,
    /// 前のログインがうまくいかなかった理由
    error: Option<String>,
    /// ログインのページを、NEMU. からも開ける
    can_open: bool,
}

/// いま動いている `claude auth login`
struct Run {
    child: Child,
    stdin: ChildStdin,
    /// CLI が出した、ログインのページの URL（ブラウザが開かないとき用）
    url: Option<String>,
}

struct Inner {
    phase: Phase,
    error: Option<String>,
    run: Option<Run>,
    /// 何回目のログインか（やめたあとに、前の回の待ち手が今の回を触らないように）
    turn: u64,
    /// つながった時刻
    done_at: Option<Instant>,
}

static STATE: Mutex<Inner> = Mutex::new(Inner { phase: Phase::Idle, error: None, run: None, turn: 0, done_at: None });
/// ログインし直せた回数
static GENERATION: AtomicU64 = AtomicU64::new(0);
static APP: OnceLock<AppHandle> = OnceLock::new();

fn lock() -> MutexGuard<'static, Inner> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

impl Inner {
    fn view(&self) -> LoginState {
        LoginState {
            phase: self.phase,
            error: self.error.clone(),
            can_open: self.run.as_ref().is_some_and(|r| r.url.is_some()),
        }
    }

    /// ログイン切れに気づいた。知らせるのは、はじめて気づいたときだけ（true）
    fn expire(&mut self) -> bool {
        if matches!(self.phase, Phase::Needed | Phase::Waiting) || self.done_at.is_some_and(|at| at.elapsed() < LATE) {
            return false;
        }
        self.phase = Phase::Needed;
        self.error = None;
        true
    }

    /// Claude Code が答えた。切れたという知らせを片づける（true なら変わった）
    fn answered(&mut self) -> bool {
        if !matches!(self.phase, Phase::Needed | Phase::Done) {
            return false;
        }
        self.phase = Phase::Idle;
        self.error = None;
        true
    }
}

pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// ログインし直せた回数。頭脳は起動したときの数を覚えておき、増えていたら起動し直す（`chat::prepare`）
pub fn generation() -> u64 {
    GENERATION.load(Ordering::SeqCst)
}

fn show() {
    let state = lock().view();
    if let Some(app) = APP.get() {
        let _ = app.emit_to("settings", "login", state);
    }
}

fn tell(text: &str, waiting: bool) {
    if let Some(app) = APP.get() {
        let room = crate::chat::Room::with(crate::memory::active());
        crate::notify::important(app, room, None, "ログイン", true, waiting, text);
    }
}

// ---- 切れたことに気づく（ほかのモジュールから呼ぶ） ----

/// Claude Code の失敗がログイン切れなら、使う人に知らせて、返事の代わりに出す文を返す
pub fn expired(detail: &str) -> Option<&'static str> {
    if !is_expired(detail, signed_in) {
        return None;
    }
    if lock().expire() {
        // ウィンドウの状態を見るのはメインスレッドの答えを待つ。呼んだ側は頭脳のロックを握っているので、別のスレッドで知らせる
        std::thread::spawn(|| {
            show();
            tell("Claude Code のログインが切れちゃった。ここを押して、チャットからログインし直してね", true);
        });
    }
    Some(EXPIRED)
}

/// 裏の 1 回だけの頼み（夢日記・箱庭）が失敗したとき。これは入っている CLI を順に使うので、
/// 使う人がふだん Claude Code で話しているときだけ知らせる（Codex で話す人に、Claude Code のログインを頼まない）
pub fn expired_in_background(detail: &str) {
    if used_file().is_some_and(|f| f.is_file()) {
        expired(detail);
    }
}

/// 頭脳が答えた。`light` はルーティン用の頭脳（使う人がふだん話している頭脳とは限らない）
pub fn answered(brain: Brain, light: bool) {
    if let Some(file) = used_file().filter(|_| !light) {
        let _ = match brain {
            Brain::Claude if !file.is_file() => std::fs::write(&file, ""),
            Brain::Claude => Ok(()),
            _ => std::fs::remove_file(&file),
        };
    }
    if brain == Brain::Claude && lock().answered() {
        show();
    }
}

/// チャットで最後に答えた頭脳が Claude Code なら置いてある、空のファイル
fn used_file() -> Option<PathBuf> {
    Some(APP.get()?.path().app_data_dir().ok()?.join("claude-used"))
}

/// エラーの文だけでログイン切れと分かれば true。紛らわしい文（"auth"・"401" を含むだけ、など）と、
/// わけを言わずに終わったとき（空）は、`claude auth status` で確かめる
fn is_expired(detail: &str, signed_in: impl Fn() -> Option<bool>) -> bool {
    const SURE: [&str; 7] = [
        "please run /login",
        "not logged in",
        "oauth token revoked",
        "oauth token has expired",
        "oauth session expired",
        "invalid authentication credentials",
        "authentication_error",
    ];
    const MAYBE: [&str; 5] = ["login", "log in", "logged", "auth", "401"];
    let lower = detail.to_lowercase();
    if SURE.iter().any(|w| lower.contains(w)) {
        return true;
    }
    (lower.trim().is_empty() || MAYBE.iter().any(|w| lower.contains(w))) && signed_in() == Some(false)
}

/// `claude auth status`：ログインしているか。分からなければ None
fn signed_in() -> Option<bool> {
    let mut child = crate::cli::command(Brain::Claude.find()?)
        .ok()?
        .args(["auth", "status"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let since = Instant::now();
    // 出力は 1KB もないので、終わってから読んでも詰まらない
    while child.try_wait().ok()?.is_none() {
        if since.elapsed() > STATUS_LIMIT {
            crate::ai::kill_tree(&mut child);
            return None;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let mut out = String::new();
    child.stdout.take()?.read_to_string(&mut out).ok()?;
    read_status(&out)
}

fn read_status(out: &str) -> Option<bool> {
    serde_json::from_str::<serde_json::Value>(out).ok()?["loggedIn"].as_bool()
}

// ---- ログインし直す（画面から） ----

#[tauri::command]
pub fn login_status() -> LoginState {
    lock().view()
}

/// `claude auth login` を起こす。CLI がブラウザを開き、承認されると終わる
#[tauri::command(async)]
pub fn login_start() -> Result<LoginState, String> {
    let exe = Brain::Claude.find().ok_or("Claude Code が見つからないよ")?;
    start(&exe, LOGIN_LIMIT, finished)?;
    show();
    Ok(login_status())
}

fn start(exe: &Path, limit: Duration, done: fn(u64, Result<(), String>)) -> Result<(), String> {
    let mut state = lock();
    // 2 回押しても、起こすのは 1 つだけ
    if state.phase == Phase::Waiting {
        return Ok(());
    }
    let mut child = crate::cli::command(exe)?
        .args(["auth", "login"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Claude Code を起動できなかった: {e}"))?;
    let (Some(stdin), Some(stdout), Some(stderr)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
        crate::ai::kill_tree(&mut child);
        return Err("Claude Code とやりとりできなかった".into());
    };
    state.turn += 1;
    let turn = state.turn;
    state.phase = Phase::Waiting;
    state.error = None;
    state.run = Some(Run { child, stdin, url: None });
    drop(state);

    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            let Some(url) = login_url(&line) else { continue };
            let mut state = lock();
            if state.turn != turn {
                return;
            }
            if let Some(run) = state.run.as_mut() {
                run.url = Some(url);
            }
            drop(state);
            show();
        }
    });
    let (tx, problem) = channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            let _ = tx.send(line);
        }
    });
    std::thread::spawn(move || {
        let since = Instant::now();
        let result = loop {
            std::thread::sleep(Duration::from_millis(200));
            let mut state = lock();
            // やめた・次の回が始まった
            if state.turn != turn {
                return;
            }
            let Some(run) = state.run.as_mut() else { return };
            match run.child.try_wait() {
                Ok(Some(status)) => break Ok(status.success()),
                Ok(None) if since.elapsed() > limit => {
                    crate::ai::kill_tree(&mut run.child);
                    break Err("時間がたったので、いったんやめたよ。もう一度押してね".to_string());
                }
                Ok(None) => {}
                Err(e) => break Err(e.to_string()),
            }
        };
        let result = match result {
            Ok(true) => Ok(()),
            // 開いたブラウザがエラー出力をつかんだままでも、待ち続けない
            Ok(false) => {
                let mut text = String::new();
                while let Ok(line) = problem.recv_timeout(Duration::from_secs(1)) {
                    text.push_str(&line);
                }
                Err(why(&text))
            }
            Err(e) => Err(e),
        };
        done(turn, result);
    });
    Ok(())
}

/// CLI が終わった。ログインを確かめて、画面に知らせる（頭脳は次に話しかけるときに起動し直す。画面は、答えられなかった文を送り直す）
fn finished(turn: u64, result: Result<(), String>) {
    let result = match result {
        Ok(()) if signed_in() == Some(false) => Err("ログインできていなかったよ。もう一度押してね".to_string()),
        other => other,
    };
    if !settle(turn, &result) {
        return;
    }
    show();
    if result.is_ok() {
        tell("Claude Code につながったよ。続きを話そう", false);
    }
}

/// ログインの結果を状態に入れる。確かめているあいだにやめていたら、何もしない（false）
fn settle(turn: u64, result: &Result<(), String>) -> bool {
    let mut state = lock();
    if state.turn != turn || state.phase != Phase::Waiting {
        return false;
    }
    state.run = None;
    state.phase = if result.is_ok() { Phase::Done } else { Phase::Needed };
    state.error = result.as_ref().err().cloned();
    if result.is_ok() {
        state.done_at = Some(Instant::now());
        GENERATION.fetch_add(1, Ordering::SeqCst);
    }
    true
}

/// ブラウザが開かないとき：ログインのページを NEMU. から開く。このページでは、最後に出るコードを貼る
#[tauri::command(async)]
pub fn login_open() -> Result<(), String> {
    let url = lock().run.as_ref().and_then(|r| r.url.clone()).ok_or("ログインのページがまだ用意できていないよ")?;
    crate::links::chat_open_link(url)
}

/// ログインのページに出たコードを、CLI に渡す
#[tauri::command(async)]
pub fn login_code(code: String) -> Result<(), String> {
    let code = code.trim();
    if code.is_empty() || code.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("コードを、そのまま全部貼ってね".into());
    }
    let mut state = lock();
    let run = state.run.as_mut().ok_or("ログインが終わっているよ。もう一度「ログインし直す」を押してね")?;
    writeln!(run.stdin, "{code}")
        .and_then(|_| run.stdin.flush())
        .map_err(|_| "コードを渡せなかった。もう一度「ログインし直す」を押してね".to_string())
}

/// ログインをやめる（切れたままなので、カードは残す）
#[tauri::command(async)]
pub fn login_cancel() -> LoginState {
    stop();
    show();
    login_status()
}

/// 動いている `claude auth login` を止める（やめる・NEMU. を終了する）
pub fn stop() {
    let mut state = lock();
    if state.phase != Phase::Waiting {
        return;
    }
    state.turn += 1;
    state.phase = Phase::Needed;
    if let Some(mut run) = state.run.take() {
        crate::ai::kill_tree(&mut run.child);
    }
}

/// CLI の出力の 1 行から、ログインのページの URL を取り出す
fn login_url(line: &str) -> Option<String> {
    let url = line.split_whitespace().find(|w| w.starts_with("https://"))?;
    Some(url.to_string())
}

/// ログインできなかった理由（CLI のエラー出力から）
fn why(stderr: &str) -> String {
    // 「Claude Code」や「status code」に当たらないように、CLI の文で見る
    if stderr.contains("code wasn't accepted") {
        return "コードが違うか、古くなっていたみたい。もう一度押してね".into();
    }
    "ログインできなかった。もう一度押してね".into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_an_expired_login_from_other_errors() {
        let never = || -> Option<bool> { panic!("文だけで分かるのに、CLI に聞いた") };
        for detail in [
            r#""success" OAuth token revoked · Please run /login"#,
            "OAuth session expired and could not be refreshed",
            r#""success" Not logged in · Please run /login"#,
            r#"API Error: 401 {"type":"error","error":{"type":"authentication_error"}}"#,
        ] {
            assert!(is_expired(detail, never), "{detail}");
        }
        // 利用上限・通信のエラーは、CLI に聞くまでもなく違う
        for detail in ["You've hit your weekly limit", "API Error: 529 overloaded_error", "Connection error."] {
            assert!(!is_expired(detail, never), "{detail}");
        }
        // 紛らわしい文と、わけを言わずに終わったときは、本当に切れているときだけ
        for detail in ["the author of this file", "MCP server needs auth", "exit 401", ""] {
            assert!(is_expired(detail, || Some(false)), "{detail}");
            assert!(!is_expired(detail, || Some(true)), "{detail}");
            assert!(!is_expired(detail, || None), "{detail}");
        }
    }

    #[test]
    fn reads_the_status_and_the_page() {
        assert_eq!(read_status(r#"{ "loggedIn": false, "authMethod": "none" }"#), Some(false));
        assert_eq!(read_status(r#"{ "loggedIn": true }"#), Some(true));
        assert_eq!(read_status("error: unknown command"), None);
        assert_eq!(login_url("https://claude.ai/oauth/authorize?a=b").as_deref(), Some("https://claude.ai/oauth/authorize?a=b"));
        assert_eq!(login_url("Opening browser to sign in…"), None);
    }

    #[test]
    fn tells_only_once_until_it_is_fixed() {
        let mut state = Inner { phase: Phase::Idle, error: None, run: None, turn: 0, done_at: None };
        assert!(state.expire());
        assert!(!state.expire(), "切れているあいだ、裏の動きのたびに知らせない");
        state.phase = Phase::Waiting;
        assert!(!state.expire() && !state.answered(), "承認を待っているあいだは変えない");
        state.phase = Phase::Done;
        assert!(state.answered());
        assert_eq!(state.phase, Phase::Idle);
        assert!(state.expire(), "つぎに切れたら、また知らせる");
        state.phase = Phase::Done;
        state.done_at = Some(Instant::now());
        assert!(!state.expire(), "つながった直後に届いた、前のログインの失敗では知らせない");
    }

    /// 偽の CLI で、起こす → URL → コード → 終わり、やめる、時間切れを通す（状態が 1 つなので、1 つのテストにまとめる）
    #[cfg(unix)]
    #[test]
    fn runs_the_login() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("nemu-login-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("claude");
        std::fs::write(
            &exe,
            "#!/bin/sh\n[ \"$1 $2\" = 'auth login' ] || exit 9\necho 'visit:'\necho 'https://claude.ai/oauth/authorize?x=1'\nprintf 'Paste code here if prompted > '\nread code\n[ \"$code\" = good ] && exit 0\necho \"That code wasn't accepted\" >&2\nexit 1\n",
        )
        .unwrap();
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        fn done(turn: u64, result: Result<(), String>) {
            settle(turn, &result);
        }
        let until = |what: &str, ok: &dyn Fn(&LoginState) -> bool| {
            let since = Instant::now();
            while !ok(&login_status()) {
                assert!(since.elapsed() < Duration::from_secs(10), "{what}: {:?}", login_status());
                std::thread::sleep(Duration::from_millis(20));
            }
        };
        let long = Duration::from_secs(60);

        start(&exe, long, done).unwrap();
        start(&exe, long, done).unwrap();
        assert_eq!(lock().turn, 1, "2 回押しても 1 つだけ");
        until("URL が出る", &|s| s.phase == Phase::Waiting && s.can_open);
        assert!(login_code(" \n".into()).is_err());
        login_code(" bad \n".into()).unwrap();
        until("違うコード", &|s| s.phase == Phase::Needed);
        assert!(login_status().error.unwrap().contains("コードが違う"));

        start(&exe, long, done).unwrap();
        assert_eq!(login_status().error, None);
        until("URL が出る", &|s| s.can_open);
        login_code("good".into()).unwrap();
        let before = generation();
        until("つながる", &|s| s.phase == Phase::Done);
        assert!(generation() >= before && generation() >= 1, "頭脳を起動し直す印");
        assert_eq!(why("Claude Code: request failed with status code 403"), why(""));
        assert!(login_code("good".into()).is_err());

        start(&exe, long, done).unwrap();
        assert_eq!(login_cancel(), LoginState { phase: Phase::Needed, error: None, can_open: false });

        start(&exe, Duration::from_millis(300), done).unwrap();
        until("時間切れ", &|s| s.phase == Phase::Needed && s.error.is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
