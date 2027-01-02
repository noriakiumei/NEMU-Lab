//! 取り消せない操作の前の確認（#164）：AI に任せているとき、送信・購入・削除・投稿のような操作の前だけ、
//! NEMU. が「これ押していい？」と使う人に聞き、OK が出るまで押さない。
//!
//! 取り消せないかどうかは2つで見る：AI が道具（`hand.rs` の click・type_text）の `irreversible` で申告したもの、
//! と、押す先の名前に「送信」「購入」などのことばが入っているもの（AI が申告し忘れても止める）。
//! 聞くときは、NEMU. が「？」の状態になってひとこと言い、チャットのウィンドウを開いて OK／やめる のカードを出す。
//! 待っているあいだに NEMU. をクリックしたり、タスクトレイの「AI を止める」を選んだりしたら、やめる。
//!
//! チャットの頭脳がコネクタ（Gmail・カレンダー・GitHub など #183）の道具を使うときも、ここで聞く。
//! 名前が「読むだけ」の動詞（get・list・search など）で始まる道具は聞かずに使わせ、それ以外は聞く。
//! 何を聞くかは、チャット・ルーティン・AI に任せる作業で共通の `policy.rs` が決める（このファイルは聞き方と設定）。
//!
//! 「全部任せる（フルアクセスモード）」がオンなら、外への書き込み（`outward.rs`）のほかは聞かずに進む（はじめはオン。こうのすけ 12/7「いちいちユーザーに聞かなくていい」）。
//! 「裏操作モード」（#187）がオンなら、本物のマウス・キーボードを使わずに裏で操作し、NEMU. はその場で透明なパネルを指で押す。
//! オフなら、NEMU. が全身で動いて本物のマウスで押す（はじめはオン）。
//! オンオフはアプリのデータのフォルダの `ai-settings.json` に残す。

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::messages::{show_state, AgentState, Emotion};

/// 使う人の返事を待つ長さ。過ぎたら「やめる」
const ANSWER_LIMIT: Duration = Duration::from_secs(180);

/// 名前に入っていたら、取り消せない操作とみなすことば（日本語は部分一致）
const JA_WORDS: [&str; 12] = [
    "送信", "購入", "注文", "削除", "投稿", "支払", "決済", "確定", "申し込", "申込", "退会", "送金",
];
/// 英語は単語で一致（"postal" などを拾わないように）
const EN_WORDS: [&str; 12] = [
    "send", "buy", "purchase", "order", "delete", "remove", "post", "submit", "pay", "checkout", "publish", "tweet",
];

/// CLI の組みこみの道具のうち、読むだけのもの（Claude Code の名前）
const READ_TOOLS: [&str; 6] = ["Read", "Glob", "Grep", "WebSearch", "WebFetch", "TodoWrite"];

/// 道具の名前がこの動詞で始まっていたら、読むだけの道具とみなす（コネクタの道具 #183）
const READ_VERBS: [&str; 14] = [
    "get", "list", "search", "read", "find", "fetch", "query", "view", "show", "lookup", "describe", "count",
    "retrieve", "browse",
];

/// 待っている確認（番号・質問・答えを送る先）。チャットと AI に任せる作業が同時に聞くこともあるので、並べて待つ。
/// 答えは番号で返すので、カードに出していた確認と別の確認に OK が届くことはない
static PENDING: Mutex<Vec<(u64, String, Sender<bool>)>> = Mutex::new(Vec::new());
/// 「押していい？」の答えを待っているか
pub fn waiting() -> bool {
    !PENDING.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
}

/// 次の確認の番号
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
/// フルアクセスモード（はじめはオン）
static FULL_ACCESS: AtomicBool = AtomicBool::new(true);
/// 裏操作モード（#187）
static BACKGROUND: AtomicBool = AtomicBool::new(true);
/// 声の会話には、速い頭脳で答える（決定 094）
static QUICK_VOICE: AtomicBool = AtomicBool::new(true);
static TALK_STATE: AtomicBool = AtomicBool::new(true);
static TELL_CUT: AtomicBool = AtomicBool::new(true);
/// 触らせないアプリ（実行ファイルの名前。#187）
static BLOCKED_APPS: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// 触らせないアプリを書いたファイルがあるのに、読めなかった（使う人が書き直すまで）
static BLOCKED_UNREAD: AtomicBool = AtomicBool::new(false);
static LOADED: OnceLock<()> = OnceLock::new();

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    /// はじめはオン
    #[serde(default = "on")]
    full_access: bool,
    /// 裏操作モード（#187）。はじめはオン
    #[serde(default = "on")]
    background: bool,
    /// 声の会話には、速い頭脳で答える（決定 094）。はじめはオン
    #[serde(default = "on")]
    quick_voice: bool,
    /// 話の状態（終わった話・外してほしい条件・箱庭か現実か）を頭脳に添える。はじめはオン
    #[serde(default = "on")]
    talk_state: bool,
    /// 返事を言い終える前に止められたとき、どこまで話したかを頭脳に添える。はじめはオン
    #[serde(default = "on")]
    tell_cut: bool,
    /// AI に読ませない・操作させないアプリ（chrome.exe のような実行ファイルの名前。#187）
    #[serde(default)]
    blocked_apps: Vec<String>,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self { full_access: true, background: true, quick_voice: true, talk_state: true, tell_cut: true, blocked_apps: Vec::new() }
    }
}

fn on() -> bool {
    true
}

/// 名前から見て、取り消せない操作か
pub fn looks_irreversible(name: &str) -> bool {
    let lower = name.to_lowercase();
    if JA_WORDS.iter().any(|w| lower.contains(w)) {
        return true;
    }
    lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| EN_WORDS.contains(&word))
}

/// 道具の名前（MCP の `mcp__サーバー__道具`）から見て、読むだけの道具か。
/// 最初の単語だけを見る（`list_events`・`searchThreads` は読むだけ、`mark_read`・`send_message` は違う）
pub fn looks_read_only(tool: &str) -> bool {
    if READ_TOOLS.contains(&tool) {
        return true;
    }
    let name = tool.rsplit("__").next().unwrap_or(tool);
    let mut chars = name.chars();
    let Some(first) = chars.next() else { return false };
    let mut verb = first.to_ascii_lowercase().to_string();
    verb.extend(chars.take_while(|c| c.is_ascii_lowercase()));
    READ_VERBS.contains(&verb.as_str())
}

/// フルアクセスモードか（聞かずに進むか）
pub fn full_access(app: &AppHandle) -> bool {
    load(app);
    FULL_ACCESS.load(Ordering::Relaxed)
}

/// 使う人に聞いて、答えを待つ。OK なら true。`stopped` が true を返したら（AI を止めたら）false。
/// 答えが出たら、NEMU. の状態を `after` にもどす
pub fn ask(app: &AppHandle, question: &str, after: AgentState, stopped: impl Fn() -> bool) -> bool {
    let (tx, rx) = channel();
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    if let Ok(mut pending) = PENDING.lock() {
        pending.push((id, question.to_string(), tx));
    }
    // 2 行めから（外に書き込む中身など）は、カードにだけ出す。声と通知は 1 行め
    let head = question.lines().next().unwrap_or(question);
    show_state(app, AgentState::Waiting, Some(head));
    crate::perform::say(app, &format!("{head} チャットで教えてね"), Emotion::Surprised);
    // ほかのアプリを使っていて気づかないかもしれないので、通知でも聞く（チャットを見ていれば出さない）
    let room = crate::chat::Room::with(crate::memory::active());
    crate::notify::important(app, room, None, "確認してほしいこと", true, true, head);
    // チャットのウィンドウを開いて、OK／やめる のカードを出す
    let opener = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::settings::open_settings(opener.clone()).await {
            eprintln!("チャットのウィンドウを開けなかった: {e}");
        }
        let _ = opener.emit_to("settings", "ai-confirm", ());
    });

    let since = Instant::now();
    let ok = loop {
        if stopped() || since.elapsed() > ANSWER_LIMIT {
            break false;
        }
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(ok) => break ok,
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break false,
        }
    };
    // 自分の確認だけを片づける（ほかの確認のカードは残す）
    if let Ok(mut pending) = PENDING.lock() {
        pending.retain(|(other, _, _)| *other != id);
    }
    let _ = app.emit_to("settings", "ai-confirm", ());
    show_state(app, after, None);
    ok
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("ai-settings.json"))
}

fn load(app: &AppHandle) {
    LOADED.get_or_init(|| {
        let (settings, unread) = parse(file(app).map(std::fs::read));
        BLOCKED_UNREAD.store(unread, Ordering::Relaxed);
        FULL_ACCESS.store(settings.full_access, Ordering::Relaxed);
        BACKGROUND.store(settings.background, Ordering::Relaxed);
        QUICK_VOICE.store(settings.quick_voice, Ordering::Relaxed);
        TALK_STATE.store(settings.talk_state, Ordering::Relaxed);
        TELL_CUT.store(settings.tell_cut, Ordering::Relaxed);
        if let Ok(mut blocked) = BLOCKED_APPS.lock() {
            *blocked = settings.blocked_apps;
        }
    });
}

/// 声の会話には、速い頭脳で答えるか（決定 094）
pub fn quick_voice(app: &AppHandle) -> bool {
    load(app);
    QUICK_VOICE.load(Ordering::Relaxed)
}

/// 話の状態を頭脳に添えるか。返事の前（頭脳を起動するとき）に設定を読んでいる
pub fn talk_state() -> bool {
    TALK_STATE.load(Ordering::Relaxed)
}

/// 止められた返事を、どこまで話したかを頭脳に添えるか
pub fn tell_cut() -> bool {
    TELL_CUT.load(Ordering::Relaxed)
}

/// 裏操作モードか（設定のオンオフ。NEMU. が見えないときも裏で操作するのは `ai/`）
pub fn background(app: &AppHandle) -> bool {
    load(app);
    BACKGROUND.load(Ordering::Relaxed)
}

/// 裏操作モードのオンオフ（設定画面とタスクトレイから）
pub fn set_background_mode(app: &AppHandle, on: bool) -> Result<(), String> {
    load(app);
    BACKGROUND.store(on, Ordering::Relaxed);
    crate::tray::show_background(app, on);
    let _ = app.emit_to("settings", "ai-settings", ());
    save(app)
}

/// 触らせないアプリ（#187）
pub fn blocked_apps(app: &AppHandle) -> Vec<String> {
    load(app);
    BLOCKED_APPS.lock().map(|b| b.clone()).unwrap_or_default()
}

/// 触らせないアプリ。設定のファイルがあるのに読めなかったときは、分からないので None（使う人が書き直すまで）
pub fn known_blocked_apps(app: &AppHandle) -> Option<Vec<String>> {
    let apps = blocked_apps(app);
    (!BLOCKED_UNREAD.load(Ordering::Relaxed)).then_some(apps)
}

/// 読んだ設定と、「ファイルがあるのに読めなかった」か。まだファイルがないときは、はじめの設定でよい
fn parse(text: Option<std::io::Result<Vec<u8>>>) -> (AiSettings, bool) {
    let first_time = matches!(&text, Some(Err(e)) if e.kind() == std::io::ErrorKind::NotFound);
    let read = text.and_then(Result::ok).and_then(|t| serde_json::from_slice(&t).ok());
    let unread = read.is_none() && !first_time;
    (read.unwrap_or_default(), unread)
}

/// いまの設定をファイルに残す
fn save(app: &AppHandle) -> Result<(), String> {
    // 空の一覧で上書きすると、入れてあった「触らせないアプリ」が消えて、次から触る・見せるようになってしまう
    if BLOCKED_UNREAD.load(Ordering::Relaxed) {
        return Err("前の設定を読めなかったので、いまだけ変えて、ファイルには残していません。「触らせないアプリ」を書き直すと、残せるようになります".into());
    }
    let path = file(app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(&current()).map_err(|e| e.to_string())?;
    crate::improvements::write(&path, &text).map_err(|e| e.to_string())
}

fn current() -> AiSettings {
    AiSettings {
        full_access: FULL_ACCESS.load(Ordering::Relaxed),
        background: BACKGROUND.load(Ordering::Relaxed),
        quick_voice: QUICK_VOICE.load(Ordering::Relaxed),
        talk_state: TALK_STATE.load(Ordering::Relaxed),
        tell_cut: TELL_CUT.load(Ordering::Relaxed),
        blocked_apps: BLOCKED_APPS.lock().map(|b| b.clone()).unwrap_or_default(),
    }
}

// ---- チャットの画面・設定画面から呼ぶコマンド ----

/// カードに出す確認
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Question {
    id: u64,
    question: String,
}

/// いま待っている確認のうち、いちばん先に来たもの（なければ None）
#[tauri::command]
pub fn ai_confirm_status() -> Option<Question> {
    PENDING
        .lock()
        .ok()
        .and_then(|p| p.first().map(|(id, question, _)| Question { id: *id, question: question.clone() }))
}

/// 確認 `id` に答える（OK なら true）。もう待っていない確認（時間切れ・止めた）への答えは捨てる
#[tauri::command]
pub fn ai_confirm(id: u64, ok: bool) {
    if let Ok(mut pending) = PENDING.lock() {
        if let Some(at) = pending.iter().position(|(other, _, _)| *other == id) {
            let (_, _, tx) = pending.remove(at);
            let _ = tx.send(ok);
        }
    }
}

/// AI に任せるときの設定
#[tauri::command]
pub fn ai_settings(app: AppHandle) -> AiSettings {
    load(&app);
    current()
}

/// フルアクセスモードのオンオフ
#[tauri::command]
pub fn set_full_access(app: AppHandle, on: bool) -> Result<(), String> {
    load(&app);
    FULL_ACCESS.store(on, Ordering::Relaxed);
    save(&app)
}

/// 声の会話の速い頭脳のオンオフ。オンにし直すと、うまくいかずに休ませていても、すぐ使う
#[tauri::command]
pub fn set_quick_voice(app: AppHandle, on: bool) -> Result<(), String> {
    load(&app);
    QUICK_VOICE.store(on, Ordering::Relaxed);
    crate::chat::wake_quick_voice();
    save(&app)
}

/// 話の状態を頭脳に添えるかのオンオフ
#[tauri::command]
pub fn set_talk_state(app: AppHandle, on: bool) -> Result<(), String> {
    load(&app);
    TALK_STATE.store(on, Ordering::Relaxed);
    save(&app)
}

/// どこまで話したかを頭脳に添えるかのオンオフ
#[tauri::command]
pub fn set_tell_cut(app: AppHandle, on: bool) -> Result<(), String> {
    load(&app);
    TELL_CUT.store(on, Ordering::Relaxed);
    save(&app)
}

/// 裏操作モードのオンオフ
#[tauri::command]
pub fn set_background(app: AppHandle, on: bool) -> Result<(), String> {
    set_background_mode(&app, on)
}

/// 触らせないアプリを置きかえる（1つ1つは実行ファイルの名前。空の行は捨てる）
#[tauri::command]
pub fn set_blocked_apps(app: AppHandle, apps: Vec<String>) -> Result<(), String> {
    load(&app);
    let apps: Vec<String> = apps.into_iter().map(|a| a.trim().to_string()).filter(|a| !a.is_empty()).collect();
    if let Ok(mut blocked) = BLOCKED_APPS.lock() {
        *blocked = apps;
    }
    let unread = BLOCKED_UNREAD.swap(false, Ordering::Relaxed);
    save(&app).inspect_err(|_| BLOCKED_UNREAD.store(unread, Ordering::Relaxed))
}

#[cfg(test)]
mod tests {
    use super::{ai_confirm, ai_confirm_status, looks_irreversible, looks_read_only, parse, PENDING};
    use std::sync::mpsc::channel;

    #[test]
    fn an_old_settings_file_tells_the_talk_state() {
        let (settings, unread) = super::parse(Some(Ok(br#"{"quickVoice":false}"#.to_vec())));
        assert!(settings.talk_state && !settings.quick_voice && !unread);
    }

    #[test]
    fn a_settings_file_that_cannot_be_read_is_not_taken_as_empty() {
        use std::io::{Error, ErrorKind};
        let (settings, unread) = parse(Some(Ok(br#"{"blockedApps":["secret-notes.exe"]}"#.to_vec())));
        assert!(!unread);
        assert_eq!(settings.blocked_apps, ["secret-notes.exe"]);
        assert!(!parse(Some(Err(Error::from(ErrorKind::NotFound)))).1);
        assert!(parse(Some(Err(Error::from(ErrorKind::PermissionDenied)))).1);
        assert!(parse(Some(Ok(b"{ broken".to_vec()))).1);
        assert!(parse(None).1);
    }

    /// チャットと AI に任せる作業が同時に聞いても、答えは番号の合う確認にだけ届く
    #[test]
    fn answers_only_the_question_shown() {
        let (first_tx, first_rx) = channel();
        let (second_tx, second_rx) = channel();
        {
            let mut pending = PENDING.lock().unwrap();
            pending.push((901, "メールを送っていい？".into(), first_tx));
            pending.push((902, "注文していい？".into(), second_tx));
        }
        let shown = ai_confirm_status().unwrap();
        assert_eq!(shown.id, 901);
        ai_confirm(902, true);
        assert_eq!(second_rx.try_recv(), Ok(true));
        assert!(first_rx.try_recv().is_err(), "別の確認に OK が届いた");
        // もう待っていない確認への答えは捨てる
        ai_confirm(902, false);
        assert!(second_rx.try_recv().is_err());
        ai_confirm(901, false);
        assert_eq!(first_rx.try_recv(), Ok(false));
        assert!(ai_confirm_status().is_none());
    }

    #[test]
    fn finds_irreversible_names() {
        for name in ["送信する", "今すぐ購入", "注文を確定する", "Delete", "Send message", "Place order", "ポストを投稿"] {
            assert!(looks_irreversible(name), "{name}");
        }
        for name in ["Google 検索", "次へ", "天気予報", "Postal code", "Ordered list", "検索"] {
            assert!(!looks_irreversible(name), "{name}");
        }
    }

    #[test]
    fn finds_read_only_tools() {
        for name in [
            "mcp__claude_ai_Google_Calendar__list_events",
            "WebSearch",
            "Read",
            "mcp__claude_ai_Gmail__search_threads",
            "mcp__github__get_pull_request",
            "mcp__x__searchThreads",
            "ReadFile",
        ] {
            assert!(looks_read_only(name), "{name}");
        }
        for name in [
            "mcp__claude_ai_Gmail__send_message",
            "mcp__claude_ai_Gmail__create_draft",
            "mcp__claude_ai_Gmail__mark_read",
            "mcp__github__merge_pull_request",
            "mcp__x__listen",
            "Bash",
            "mcp__x__",
        ] {
            assert!(!looks_read_only(name), "{name}");
        }
    }
}
