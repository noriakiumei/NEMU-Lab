//! NEMU. の記憶（#142・#284）：NEMU.の頭脳の CLI（Claude Code・Codex）によらない記憶を、NEMU. の中の MCP サーバーとして出す。
//! どちらの CLI も `127.0.0.1` のこの URL につないで、同じ記憶を読み書きする。同じサーバーに、PC の操作を任せる道具 `use_pc`（#187）も置く。
//!
//! 記憶の形は OpenClaw の Memory に合わせた（#284、こうのすけ 12/9「OpenClawでやろう」）。ファイルはドキュメント\NEMU に置き、使う人が開いて直せる。
//! - 長期記憶 `MEMORY.md`：会話のはじめに毎回、NEMU.の頭脳への指示（`chat/` の PERSONA のあと）に入れる
//! - 日記（短期記憶）`memory/YYYY-MM-DD.md`：今日と昨日の分を、会話の最初のひとことの前に入れる。古い日は `memory_search` で探す
//! - 会話が終わるとき（NEMU.の頭脳の切り替え・会話を新しくする・アプリを閉じる）、最近のやりとりを `memory/YYYY-MM-DD-HHMM.md` に残す
//! - 会話が長くなって CLI が詰める（compaction）前に、黙って一回「残すことを日記に書いて」と頼む（`FLUSH_PROMPT`）
//! - Dreaming（`dreaming.rs`）：毎日 3 時に、何度も思い出された日記の行だけを `MEMORY.md` に移す。記録は `DREAMS.md`
//! - 改善でオンにすると、Dreaming のあとで、後から分かったことを「今はこう思う」に足す（`rethink.rs`。決定 105）
//! - 改善でオンにすると、使う人のことばから関係のある日記の行が、会話で 1 つ浮かぶ（`assoc.rs`。決定 105）
//!
//! キャラごとの記憶（#358）：ネムとネルカは、同じしくみの記憶を別のフォルダに持つ（`Owner`）。
//! - ネムはドキュメント\NEMU（前からの場所のまま）、ネルカはドキュメント\NEMU\nelka
//! - 箱庭で起きた事実は、共有の出来事ログ（ドキュメント\NEMU\life\log）1 か所に書き、どちらも `life/日付.md` として読める
//! - 同じ出来事を、それぞれの日記に自分の見方で書く（`append_life`。文は `life/` が決める）
//! - 使う人との会話は、話しかけた相手（いまのキャラ）の記憶にだけ残す。もう一方に伝えるかは、話している本人が決めて
//!   `tell_sibling` で伝える（使う人に内緒と言われたことは伝えない）。伝えたことは、もう一方の日記に「（◯◯から聞いた）」で入る
//! - 設定画面は、いまのキャラ（タスクトレイの「キャラを替える」）の記憶を見る
//! - チャット（#435）はネムとネルカの頭脳を別々に起動するので、道具のサーバーもキャラごとに立て（URL が別）、
//!   道具はそのキャラの記憶を読み書きする。会話のはじめに渡す長期記憶・日記も、話す相手のもの
//!
//! 道具：`memory_search`・`memory_get`・`memory_write`・`memory_edit`・`forget`・`use_pc`・`dance`（ネムの体を動かす。`will/body.rs`）など。
//! 設定画面では、覚えていることを一覧で見て、1 つずつ消せる（#165）。チャットで「忘れて」と言うと、頭脳が `forget` で消す。

mod assoc;
mod dreaming;
mod files;
mod recall;
mod rethink;
mod search;

use crate::cli::{Brain, Setup};
use crate::improvements;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use chrono::{Duration as Days, Local, NaiveDateTime};
use rmcp::handler::server::wrapper::Parameters;
use rmcp::{schemars, tool, tool_router, ErrorData};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use files::Store;
pub use files::Note as NoteView;

/// 長期記憶を指示に入れる長さの上限（OpenClaw の bootstrapMaxChars）。越えたら、ファイルはそのままで入れる分だけ切る
const LONG_MAX_CHARS: usize = 20_000;
/// 会話のはじめに入れる最近の日記の長さの上限
const STARTUP_MAX_CHARS: usize = 12_000;
/// 会話が終わったときに日記に残す、最近のやりとりの数（OpenClaw の session-memory と同じ 15）
const SESSION_MESSAGES: usize = 15;
/// `memory_get` で一度に返す長さの上限
const GET_MAX_CHARS: usize = 12_000;

/// NEMU.の頭脳への記憶の使い方の指示（OpenClaw のワークスペースの AGENTS.md の「Memory」を NEMU. 向けにしたもの）
pub const GUIDE: &str = "## 記憶
あなたは会話のたびに、まっさらな状態で目を覚ます。続きを覚えているのは、記憶のファイルだけ（nemu_memory の道具で読み書きする）。
- 日記 `memory/YYYY-MM-DD.md`：その日あったことの生のメモ。memory_write の file=daily で足す（1 回に 1 つ、短い文で）。今日と昨日の日記は、会話の最初のひとことの前に渡される。
- 長期記憶 `MEMORY.md`：使う人の好み・名前・決めたこと・ずっと覚えておくことの要約。生の記録は書かない。memory_write の file=long_term で足し、memory_edit で直す。古くなったものは消す。下にあるのが、会話のはじめに読んだ中身。
- 兄妹（ネムならネルカ、ネルカならネム）とは、記憶が別。使う人と話したことは、あなたが伝えない限り向こうは知らない。伝えたいこと・伝えたほうがいいことがあれば、tell_sibling で 1 つずつ伝える。使う人に「内緒」「言わないで」と言われたことは伝えない。日記にも MEMORY.md にも書かず、あとから言われたら、書いてあった行を memory_edit で消す。向こうから聞いた話は、日記に「（◯◯から聞いた）」の行で入っている。
- 箱庭の出来事ログ `life/YYYY-MM-DD.md`：ネムとネルカの家（箱庭）で起きた事実の記録で、2 人で共有している。memory_search で日記と一緒に探せる。書くのはアプリなので、直さない。
- 覚えておきたいことは、頭の中だけで覚えずにファイルに書く。「覚えておいて」と言われたら、日記か MEMORY.md に書く。
- 使う人のことや前に話したことを聞かれたら、答える前に memory_search で探す。くわしく読むときは memory_get。
- 使う人に「〜は忘れて」と言われたら forget で消して、忘れたと伝える。
- パスワードなどの秘密は、頼まれない限り書かない。
- 夜のあいだに、何度も思い出された日記の行は、NEMU. のアプリが自動で MEMORY.md に移す（Dreaming）。";

/// 会話が詰められる前に、黙って頼む（OpenClaw の pre-compaction memory flush。答えはチャットに出さない）
pub const FLUSH_PROMPT: &str = "（これは使う人のことばではなく、NEMU. のアプリからの知らせ）会話がもうすぐ詰められる。\
まだファイルに書いていない、残しておくべきこと（使う人のこと・決めたこと・頼まれたこと）があれば、memory_write の file=daily で今日の日記に足して。\
使う人が「内緒」「言わないで」と言った話は書かない。\
MEMORY.md と DREAMS.md はこのときは直さない。残すことがなければ NO_REPLY とだけ答える。";

/// 記憶のファイルを同時に書かないための鍵（道具・設定画面・Dreaming・会話の終わり・箱庭）
static LOCK: Mutex<()> = Mutex::new(());
/// いまのキャラの記憶（はじめはファイル `character.txt` から読む）
static ACTIVE: Mutex<Option<Owner>> = Mutex::new(None);
/// いまのキャラ（タスクトレイで選んだもの）を残すファイル（ドキュメント\NEMU の下）
const ACTIVE_FILE: &str = "character.txt";

/// 記憶の持ち主
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Owner {
    Nemu,
    Nelka,
}

impl Owner {
    pub const ALL: [Owner; 2] = [Owner::Nemu, Owner::Nelka];

    /// キャラの名前（`app/src/characters/list.json` の id）から。ネルカのほか（ネム・スライムなど）はネムの記憶
    pub fn of_character(id: &str) -> Owner {
        if id.trim().eq_ignore_ascii_case("nelka") {
            Owner::Nelka
        } else {
            Owner::Nemu
        }
    }

    /// 日記や「聞いた」の行に書く名前
    pub fn name(self) -> &'static str {
        match self {
            Owner::Nemu => "ネム",
            Owner::Nelka => "ネルカ",
        }
    }

    pub fn other(self) -> Owner {
        match self {
            Owner::Nemu => Owner::Nelka,
            Owner::Nelka => Owner::Nemu,
        }
    }

    /// 記憶のフォルダ。ネムは前からの場所のまま（引っ越ししない）
    fn dir(self, root: &std::path::Path) -> std::path::PathBuf {
        match self {
            Owner::Nemu => root.to_path_buf(),
            Owner::Nelka => root.join("nelka"),
        }
    }

    fn store_in(self, root: &std::path::Path) -> Store {
        Store::new(self.dir(root)).with_shared(shared_dir(root))
    }
}

/// 共有の出来事ログのフォルダ
fn shared_dir(root: &std::path::Path) -> std::path::PathBuf {
    root.join("life").join("log")
}

/// いまのキャラの記憶の持ち主
pub fn active() -> Owner {
    let mut slot = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
    *slot.get_or_insert_with(|| {
        let id = std::fs::read_to_string(crate::folder::root().join(ACTIVE_FILE)).unwrap_or_default();
        Owner::of_character(&id)
    })
}

/// キャラを替えた（タスクトレイ）：設定画面で見る記憶を替えて、次に起動したときのために残す。
/// チャットはキャラごとに別の会話なので、替えても会話は切れない（#435）
pub fn set_character(id: &str) {
    let owner = Owner::of_character(id);
    if let Ok(mut slot) = ACTIVE.lock() {
        *slot = Some(owner);
    }
    let path = crate::folder::root().join(ACTIVE_FILE);
    if let Err(e) = std::fs::write(&path, id.trim()) {
        eprintln!("いまのキャラを残せなかった: {e}");
    }
}
/// 道具のサーバーの URL（キャラごと。`Owner as usize` の順）
static URLS: [OnceLock<String>; 2] = [OnceLock::new(), OnceLock::new()];
/// `use_pc` で操作を任せるためのアプリ
static APP: OnceLock<AppHandle> = OnceLock::new();
/// use_pc は現在のターンと同じ頭脳・設定で作業を始める。
#[derive(Clone)]
struct ChatContext {
    brain: Brain,
    setup: Setup,
    /// 任せた作業の結果を返す先（頼んだ会話と部屋）
    origin: crate::chat::Origin,
    request: Option<String>,
}

static CHAT_SETUP: Mutex<Option<ChatContext>> = Mutex::new(None);

fn store(owner: Owner) -> Store {
    owner.store_in(&crate::folder::root())
}

fn now() -> NaiveDateTime {
    Local::now().naive_local()
}

/// 記憶のファイルの鍵。クラウドの同期（`sync/`）が、記憶のファイルを書きかえるあいだにかける
pub fn file_lock() -> std::sync::MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

/// 鍵をかけて、いまのキャラ（設定画面で見ているキャラ）の記憶で `work` をする
fn locked<T>(work: impl FnOnce(&Store) -> T) -> T {
    locked_as(active(), work)
}

/// 鍵をかけて、`owner` の記憶で `work` をする
fn locked_as<T>(owner: Owner, work: impl FnOnce(&Store) -> T) -> T {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    work(&store(owner))
}

/// 起動したときに1回呼ぶ：前の形の記憶（`memory.json`）を引っ越して、Dreaming の時計を立てる
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let mut olds = vec![crate::folder::root().join("memory.json")];
    // もっと前の置き場所（アプリのデータのフォルダ）
    if let Ok(dir) = app.path().app_data_dir() {
        olds.push(dir.join("memory.json"));
    }
    for old in olds {
        if let Err(e) = locked_as(Owner::Nemu, |s| s.migrate_json(&old)) {
            eprintln!("{e}");
        }
    }
    start_dreaming();
}

/// `use_pc` で使うアプリと、いまのチャットの頭脳と、結果を返す先を知らせる（返事を作る前に呼ぶ）
pub fn set_chat(app: &AppHandle, brain: Brain, setup: Setup, origin: crate::chat::Origin, request: Option<&str>) {
    let _ = APP.set(app.clone());
    *CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()) = Some(ChatContext {
        brain, setup, origin, request: request.map(str::to_string),
    });
}

pub fn end_turn() {
    *CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// `owner` の記憶の MCP サーバーを立てて（2回目からは立てたもの）、つなぐ URL を返す（立て方は `mcp.rs`）。
/// 道具はこのキャラの記憶を読み書きする
pub fn serve(owner: Owner) -> Result<String, String> {
    let slot = &URLS[owner as usize];
    if let Some(url) = slot.get() {
        return Ok(url.clone());
    }
    let url = crate::mcp::serve("記憶のサーバー", Tools { owner })?;
    Ok(slot.get_or_init(|| url).clone())
}

/// NEMU.の頭脳への指示に入れる、記憶の使い方と `owner` の長期記憶の中身
pub fn instructions(owner: Owner) -> String {
    let long = locked_as(owner, |s| s.read_rel(files::LONG)).unwrap_or_default();
    let long = long.trim();
    let body = if long.is_empty() {
        "（まだ何も書いていない）".to_string()
    } else if long.chars().count() > LONG_MAX_CHARS {
        let head: String = long.chars().take(LONG_MAX_CHARS).collect();
        format!("{head}\n…（長いので、ここまで。続きは memory_get で MEMORY.md を読む）")
    } else {
        long.to_string()
    };
    format!("{GUIDE}{}{}\n\n## 長期記憶（MEMORY.md の中身）\n\n{body}", crate::persona::GUIDE, crate::talk::GUIDE)
}

/// 箱庭（`life/`）の出来事を、`owner` のその時刻の日記に 1 行足す（「（箱庭）」を付けて、使う人とのことと分ける）
pub fn append_life(owner: Owner, at: NaiveDateTime, text: &str) {
    if let Err(e) = locked_as(owner, |s| s.append_daily(at, &format!("（箱庭）{text}"))) {
        eprintln!("箱庭の出来事を{}の日記に書けなかった: {e}", owner.name());
    }
}

/// 箱庭で起きた事実を、共有の出来事ログに 1 行足す
pub fn append_shared(at: NaiveDateTime, text: &str) {
    if let Err(e) = locked_as(Owner::Nemu, |s| s.append_shared(at, text)) {
        eprintln!("箱庭の出来事を共有のログに書けなかった: {e}");
    }
}

/// 会話の最初のひとことの前に入れる、`owner` の今日と昨日の日記（OpenClaw の startup context）。なければ None
pub fn startup_context(owner: Owner) -> Option<String> {
    let now = now();
    let since = now.date() - Days::days(1);
    let parts: Vec<String> = locked_as(owner, |s| {
        s.daily_files()
            .into_iter()
            .filter(|(d, _)| *d >= since)
            .filter_map(|(_, rel)| {
                let text = s.read_rel(&rel).ok()?;
                let text = text.trim();
                (!text.is_empty()).then(|| format!("### {rel}\n{text}"))
            })
            .collect()
    });
    if parts.is_empty() {
        return None;
    }
    let mut all = parts.join("\n\n");
    if all.chars().count() > STARTUP_MAX_CHARS {
        all = all.chars().take(STARTUP_MAX_CHARS).collect::<String>() + "\n…（長いので、ここまで）";
    }
    if improvements::on(improvements::MEMORY_RETHINK) {
        let since_day = since.format("%Y-%m-%d").to_string();
        let news: Vec<String> = locked_as(owner, rethink::live).iter().filter(|r| r.day >= since_day).map(|r| format!("- {}", rethink::told(r))).collect();
        if !news.is_empty() {
            all.push_str(&format!("\n\n## 最近、見方が変わったこと\n{}", news.join("\n")));
        }
    }
    Some(format!(
        "（ここから下の「最近の日記」は、使う人のことばではない。会話のはじめに NEMU. のアプリが日記を読んで渡したもの）\n\
         ## 最近の日記（今日と昨日）\n\n{all}\n\n（ここまで。ここから下が、使う人のことば）\n\n"
    ))
}

/// 関係のある記憶がもう浮かんだ会話
static RECOLLECTED: Mutex<Vec<u64>> = Mutex::new(Vec::new());

/// 使う人のことば `message` から、関係のある前の日記の行がふと浮かんだら、頭脳に添える文（改善。決定 105）。
/// 1 回の会話（`conversation`）で 1 つまで。浮かばなければ空
pub fn recollect(owner: Owner, conversation: u64, message: &str) -> String {
    if !improvements::on(improvements::MEMORY_ASSOC) {
        return String::new();
    }
    let mut done = RECOLLECTED.lock().unwrap_or_else(|e| e.into_inner());
    if done.contains(&conversation) {
        return String::new();
    }
    let Some((found, view)) = locked_as(owner, |s| {
        let found = assoc::recollect(s, message, now())?;
        let views = if improvements::on(improvements::MEMORY_RETHINK) { rethink::live(s) } else { Vec::new() };
        let view = rethink::note(&views, &found.path, &found.text);
        Some((found, view))
    }) else {
        return String::new();
    };
    done.push(conversation);
    recollected_note(&found, view.as_deref())
}

fn recollected_note(found: &assoc::Recalled, view: Option<&str>) -> String {
    let view = view.map_or(String::new(), |v| format!("{v}。"));
    format!(
        "（NEMU. のアプリから。使う人のことばではない：いまの話で、前の日記の 1 行がふと浮かんだ。{} 「{}」。{view}\
         話に合うときだけ、自然にひとことふれてよい。合わなければ黙っておく。使う人がつらそう・急いでいるときも言わない）\n\n",
        found.day, found.text
    )
}

/// 会話が終わった：最近のやりとりを、話していたキャラ `owner` の日記（`memory/YYYY-MM-DD-HHMM.md`）に残す（OpenClaw の session-memory）。
/// 共有の出来事ログには、話したことだけを書く（中身は書かない。もう一方に伝えるかは本人が `tell_sibling` で決める）。
/// `turns` は（使う人のことば, キャラの返事）
pub fn save_session(owner: Owner, turns: &[(String, String)]) {
    if turns.is_empty() {
        return;
    }
    let now = now();
    if let Err(e) = write_session(&store(owner), owner, now, turns) {
        eprintln!("会話を日記に残せなかった: {e}");
    }
    if let Err(e) = locked_as(owner, |s| s.append_shared(now, &format!("{}が使う人と話した", owner.name()))) {
        eprintln!("会話のことを共有のログに書けなかった: {e}");
    }
}

/// `owner` が、もう一方のキャラに話を伝える：もう一方の日記に「（◯◯から聞いた）…」の 1 行を書く
fn tell(store_of_other: &Store, owner: Owner, now: NaiveDateTime, text: &str) -> Result<String, String> {
    store_of_other.append_daily(now, &format!("（{}から聞いた）{text}", owner.name()))
}

fn write_session(store: &Store, owner: Owner, now: NaiveDateTime, turns: &[(String, String)]) -> Result<(), String> {
    let me = match owner {
        Owner::Nemu => "NEMU.",
        Owner::Nelka => "ネルカ",
    };
    let mut lines: Vec<String> = Vec::new();
    for (user, reply) in turns {
        // グループチャットのやりとり（#435）は、だれが言ったかを chat/ が書いて渡す
        match user.strip_prefix(GROUP_MARK) {
            Some(heard) => lines.push(format!("- （グループ）{}", clip(heard, 500))),
            None => lines.push(format!("- 使う人: {}", clip(user, 500))),
        }
        if !reply.trim().is_empty() {
            lines.push(format!("- {me}: {}", clip(reply, 500)));
        }
    }
    let start = lines.len().saturating_sub(SESSION_MESSAGES);
    let body = format!("# {} の会話\n\n{}\n", now.format("%Y-%m-%d %H:%M"), lines[start..].join("\n"));
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let stem = format!("{}/{}", files::DAILY_DIR, now.format("%Y-%m-%d-%H%M"));
    let mut rel = format!("{stem}.md");
    let mut n = 2;
    while store.resolve(&rel).is_some_and(|p| p.exists()) {
        rel = format!("{stem}-{n}.md");
        n += 1;
    }
    let path = store.resolve(&rel).ok_or("日記の場所を作れない")?;
    files::write(&path, &body)
}

/// 会話の記録（`save_session` の turns）で、グループチャットのやりとりの頭に付ける印
pub const GROUP_MARK: &str = "（グループ）";

/// 日記に残したときのページの中身（`chat/diary.rs` の試験用）
#[cfg(test)]
pub fn session_page(owner: Owner, turns: &[(String, String)]) -> String {
    let root = std::env::temp_dir().join(format!("nemu-session-page-{}-{:?}", std::process::id(), std::thread::current().id()));
    let store = Store::new(&root);
    let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 28).unwrap().and_hms_opt(22, 0, 0).unwrap();
    write_session(&store, owner, at, turns).unwrap();
    let page = store.read_rel("memory/2026-12-28-2200.md").unwrap();
    let _ = std::fs::remove_dir_all(&root);
    page
}

/// もう一方のキャラから「聞いた」行
fn is_hearsay(line: &str) -> bool {
    line.contains("から聞いた）")
}

fn clip(text: &str, max: usize) -> String {
    let line = files::one_line(text);
    if line.chars().count() <= max {
        return line;
    }
    line.chars().take(max).collect::<String>() + "…"
}

/// 頭脳の CLI から見た道具。`owner` の記憶を読み書きする
#[derive(Clone)]
struct Tools {
    owner: Owner,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct StartTaskArgs {
    /// 引き継ぐ条件。前の会話で決めたこと、成果物、保存先、完了の条件を具体的に書く。
    brief: String,
    /// うまくいかなかった・止めた作業をやり直すときだけ、その作業の番号。できたら、その知らせを閉じる。
    #[serde(default)]
    retry_of: Vec<u64>,
    /// 使う人のフォルダ（プログラムのプロジェクトなど）の中で進める頼みのときだけ、そのフルパス。始める前に、NEMU. のアプリが使う人に確認する。場所が分からなければ先に探し、1 つに決まらなければ使う人に聞く。
    #[serde(default)]
    folder: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum TaskAction { Status, Update, Answer, Stop }

#[derive(Deserialize, schemars::JsonSchema)]
struct ManageTaskArgs {
    action: TaskAction,
    /// 作業番号。status のみ、省略すると最近の一覧。
    id: Option<u64>,
    /// update のときの使う人からの追加指示。answer のときは、作業の質問への使う人の答え（使う人が言った意味のまま。言っていないことを足さない）。
    instruction: Option<String>,
    /// answer で、作業するフォルダが変わるときだけ、新しいフォルダのフルパス。
    #[serde(default)]
    folder: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct AskProjectArgs {
    /// 送り先の Claude のプロジェクトの名前（「送れる Claude のプロジェクト」の一覧の名前か呼び名）
    project: String,
    /// 一覧にないプロジェクトのときだけ、使う人から聞いた URL（https://claude.ai/code/project/…）
    #[serde(default)]
    url: Option<String>,
    /// 送る文。使う人からの頼みとして、そのプロジェクトの Claude に向けて書く。この会話を知らない相手が読んで分かるように、何が起きているか・どうしてほしいか・決まっている条件を入れる。別々の問題は 1. 2. と分ける。会話の私的な内容や、ほかの人のことばは入れない
    message: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct UsePcArgs {
    /// 使う人が頼んだことのうち画面の操作がいる部分を、どのアプリでするかと一緒に書く（例：「MusicBee で曲をかける」）。使う人が言っていない曲名・アーティストなどは足さない
    task: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct SearchArgs {
    /// 探す言葉
    query: String,
    /// 返す数（はじめは 6）
    #[serde(default)]
    max_results: Option<usize>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct GetArgs {
    /// 読むファイル（MEMORY.md・DREAMS.md・memory/2026-12-08.md など）
    path: String,
    /// 何行目から読むか（1 から。はじめは 1）
    #[serde(default)]
    from: Option<usize>,
    /// 何行読むか（はじめは全部）
    #[serde(default)]
    lines: Option<usize>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "snake_case")]
enum Target {
    /// 今日の日記（その日あったこと）
    Daily,
    /// 長期記憶 MEMORY.md（使う人の好み・決めたこと・ずっと覚えておくこと）
    LongTerm,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct WriteArgs {
    /// 今日の日記は daily、長期記憶は long_term
    file: Target,
    /// 書くこと（1 つ、短い文で）
    text: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct EditArgs {
    /// 直すファイル（MEMORY.md か memory/2026-12-08.md など）
    path: String,
    /// 直す前の文（ファイルの中にちょうど 1 か所あるもの）
    old_text: String,
    /// 直したあとの文。空なら消す
    #[serde(default)]
    new_text: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ForgetArgs {
    /// この言葉をふくむ記憶を全部消す
    query: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct TellArgs {
    /// 伝えること（1 つ、短い文で。使う人に内緒と言われたことは入れない）
    text: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct FeatureArgs {
    /// 調べたい機能のことば（「相づち」「通知」など）。空なら、全部の名前とオン・オフ
    #[serde(default)]
    query: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct DanceArgs {
    /// どうするか
    what: crate::will::body::What,
}

#[tool_router(server_handler)]
impl Tools {
    #[tool(description = "NEMU.（あなたが動いているアプリ）の切り替えられる機能と、それがいまオンかオフか、オンにするとどうなるかを調べる。自分にできること・設定を聞かれたら、答える前に使う。")]
    async fn my_features(&self, Parameters(args): Parameters<FeatureArgs>) -> Result<String, ErrorData> {
        blocking(move || crate::improvements::describe(args.query.trim(), crate::improvements::on)).await
    }

    #[tool(description = "ネムが、自分の体で踊る(dance)・踊らずに流れている曲に乗る(groove)・やめて止まる(stop)・踊るのを断る(decline)・短い鼻歌を口ずさむ(hum)を、自分で決めて、そのとおりに体を動かす。「踊って」「曲に乗って」「歌って」と頼まれたとき、やめてと言われたとき、自分で気が向いたときに使う。できたか、できない理由が返る。踊りと鼻歌は、返事を言い終えてから始まる。使えるのはネムだけ。")]
    async fn dance(&self, Parameters(args): Parameters<DanceArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        acting(move || dance(owner, args.what)).await
    }

    #[tool(description = "使う人からの複数工程の依頼全体を、専用の作業セッションに渡す。原文は自動で渡る。チャットは待たずに作業番号を伝えて返答する。うまくいかなかった・止めた作業をやり直すときは、その作業番号を retry_of に入れる。使う人のフォルダの中で進める頼み（「〇〇のフォルダで、テストを直して」など）は、folder にその場所を入れる。Claude のプロジェクトに頼む・投げる・送るという頼みには使わない（ask_project を使う）。動くのは、このチャットで選ばれている AI。別の AI を名指しされていたら、始めずに、チャットの右下で切り替えられると伝える。")]
    async fn start_task(&self, Parameters(args): Parameters<StartTaskArgs>) -> Result<String, ErrorData> {
        acting(move || start_task(&args.brief, args.retry_of, args.folder.as_deref())).await
    }

    #[tool(description = "指定した作業の進捗(status)を確認する、動いている作業に追加指示(update)を送る、「確認待ち」（NeedsAnswer）で止まった作業の質問に使う人の答え(answer)を渡して続きから始める、停止(stop)する。変更には作業番号が必要。")]
    async fn manage_task(&self, Parameters(args): Parameters<ManageTaskArgs>) -> Result<String, ErrorData> {
        acting(move || manage_task(args).unwrap_or_else(|e| e)).await
    }

    #[tool(description = "使う人の Claude のプロジェクト（claude.ai/code）に、頼みの文を 1 通送る。「プロジェクトに頼んで」「〇〇プロジェクトに投げて」のように、使う人が送るようはっきり頼んだときに使う。NEMU. のアプリが、送り先と文をカードで見せて、OK が出たら画面を操作して送る。頼まれた作業そのものは、送った先が進めるので、ここでは始めない。")]
    async fn ask_project(&self, Parameters(args): Parameters<AskProjectArgs>) -> Result<String, ErrorData> {
        acting(move || ask_project(&args).unwrap_or_else(|e| format!("送っていない。{e}"))).await
    }

    #[tool(
        description = "使う人のパソコンのアプリやブラウザを、実際に操作する。音楽をかける・アプリで何かする・Web のページを開いて操作する、のように画面の操作がいる頼みごとに使う（調べて答えるだけなら使わない）。終わるのは待たずに返る。終わったら、結果がこの会話に届く。"
    )]
    async fn use_pc(&self, Parameters(args): Parameters<UsePcArgs>) -> Result<String, ErrorData> {
        acting(move || use_pc(args.task.trim())).await
    }

    #[tool(
        description = "NEMU. の記憶（MEMORY.md と日記 memory/*.md）を言葉で探す。使う人のことや前に話したことを答える前に使う。見つかったファイルと行と中身を返す。"
    )]
    async fn memory_search(&self, Parameters(args): Parameters<SearchArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        blocking(move || memory_search(owner, args.query.trim(), args.max_results.unwrap_or(search::MAX_RESULTS))).await
    }

    #[tool(description = "NEMU. の記憶のファイル（MEMORY.md・DREAMS.md・memory/YYYY-MM-DD.md）を読む。from と lines で一部だけ読める。")]
    async fn memory_get(&self, Parameters(args): Parameters<GetArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        blocking(move || memory_get(owner, &args.path, args.from, args.lines)).await
    }

    #[tool(
        description = "NEMU. の記憶に 1 つ書く。その日あったことは file=daily（今日の日記）、使う人の好み・名前・決めたことのようにずっと覚えておくことは file=long_term（MEMORY.md）。1 回に 1 つ、短い文で。"
    )]
    async fn memory_write(&self, Parameters(args): Parameters<WriteArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        keeping(args.text.clone(), move || memory_write(owner, matches!(args.file, Target::LongTerm), args.text.trim())).await
    }

    #[tool(description = "NEMU. の記憶のファイル（MEMORY.md や日記）の文を直す。old_text をちょうど 1 か所ふくむこと。new_text が空なら消す。古くなった長期記憶を直すのに使う。")]
    async fn memory_edit(&self, Parameters(args): Parameters<EditArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        // 消すだけなら、内緒の話の途中でもよい
        if args.new_text.trim().is_empty() {
            return acting(move || memory_edit(owner, &args.path, &args.old_text, "")).await;
        }
        keeping(args.new_text.clone(), move || memory_edit(owner, &args.path, &args.old_text, &args.new_text)).await
    }

    #[tool(
        description = "NEMU. の記憶から消す。使う人に「〜は忘れて」と言われたときに使う。query をふくむ記憶を、長期記憶・日記・夢の記録から全部消して、消したものを返す。"
    )]
    async fn forget(&self, Parameters(args): Parameters<ForgetArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        acting(move || forget_matching(owner, args.query.trim())).await
    }

    #[tool(
        description = "兄妹（ネムなら兄のネルカ、ネルカなら妹のネム）に、使う人と話したことを伝える。記憶は別なので、伝えない限り向こうは知らない。伝えたいことがあるときだけ、1 回に 1 つ、短い文で。使う人に「内緒」「言わないで」と言われたことは伝えない。"
    )]
    async fn tell_sibling(&self, Parameters(args): Parameters<TellArgs>) -> Result<String, ErrorData> {
        let owner = self.owner;
        keeping(args.text.clone(), move || tell_sibling(owner, args.text.trim())).await
    }
}

fn dance(owner: Owner, what: crate::will::body::What) -> String {
    if owner != Owner::Nemu {
        return "使えるのはネムだけ".into();
    }
    match APP.get() {
        Some(app) => crate::will::body::choose(app, what),
        None => "できなかった。アプリの準備がまだ".into(),
    }
}

fn tell_sibling(owner: Owner, text: &str) -> String {
    if text.is_empty() {
        return "伝えることが空っぽ".into();
    }
    match locked_as(owner.other(), |s| tell(s, owner, now(), &files::one_line(text))) {
        Ok(_) => format!("{}に伝えた", owner.other().name()),
        Err(e) => format!("伝えられなかった（{e}）"),
    }
}

/// 何かを変える道具。使う人がまだ話している途中（返事の用意を先に始めているだけ。`chat/early.rs`）なら、使わせない。
/// 話した声と文字が食い違ったとき（`chat/sound.rs`）も使わせない
async fn acting(work: impl FnOnce() -> String + Send + 'static) -> Result<String, ErrorData> {
    blocking(move || {
        if !crate::chat::early::may_change() {
            return "使う人がまだ話している途中なので、いまは使えない".into();
        }
        match crate::chat::sound::may_change() {
            Ok(()) => work(),
            Err(why) => why.into(),
        }
    })
    .await
}

/// 記憶に書く・兄妹に伝える道具。`text` が内緒の話なら、使わせない
async fn keeping(text: String, work: impl FnOnce() -> String + Send + 'static) -> Result<String, ErrorData> {
    acting(move || {
        let origin = CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|c| c.origin);
        if crate::chat::diary::hidden(&text, origin) {
            "使う人が内緒と言った話なので、書いていない".into()
        } else {
            work()
        }
    })
    .await
}

/// 道具の中身は、ファイルの読み書きや NEMU. の体を動かす準備で止まることがあるので、tokio のスレッドの外でする
async fn blocking(work: impl FnOnce() -> String + Send + 'static) -> Result<String, ErrorData> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| ErrorData::internal_error(e.to_string(), None))
}

fn memory_search(owner: Owner, query: &str, max: usize) -> String {
    if query.is_empty() {
        return "探す言葉が空っぽ".into();
    }
    let max = max.clamp(1, 20);
    let result = locked_as(owner, |s| -> Result<Vec<search::Hit>, String> {
        let mut chunks = Vec::new();
        for rel in s.searchable() {
            chunks.extend(search::chunks(&rel, &s.read_rel(&rel)?));
        }
        let hits = search::search(&chunks, query, max, improvements::on(improvements::MEMORY_FUZZY));
        // 日記の行が思い出されたことを数える（Dreaming が長期記憶に移すかを決めるのに使う）
        // 先に用意している返事は捨てるかもしれないので、数えない
        if !crate::chat::early::preparing() {
            recall::record(s, query, &hits, recall::Signal::Recall, false, now())?;
        }
        Ok(hits)
    });
    // 使う人が自分で言った好み・覚えてと言ったこと（`persona/`）も一緒に返す
    let said = crate::persona::search(owner, query);
    let said = if said.is_empty() { String::new() } else { format!("使う人が自分で言ったこと:\n- {}\n", said.join("\n- ")) };
    match result {
        Err(e) => format!("記憶を探せなかった（{e}）"),
        Ok(hits) if hits.is_empty() && !said.is_empty() => said,
        Ok(hits) if hits.is_empty() => format!("「{query}」に合う記憶はなかった"),
        Ok(hits) => {
            let views = if improvements::on(improvements::MEMORY_RETHINK) { locked_as(owner, rethink::live) } else { Vec::new() };
            let mut out = format!("「{query}」で見つかった記憶（{} 件）:\n", hits.len());
            for (i, h) in hits.iter().enumerate() {
                out.push_str(&format!(
                    "{}. {}:{}-{}（点数 {:.2}）\n   {}\n",
                    i + 1,
                    h.chunk.path,
                    h.chunk.start,
                    h.chunk.end,
                    h.score,
                    h.chunk.snippet
                ));
                if let Some(view) = rethink::note(&views, &h.chunk.path, &h.chunk.snippet) {
                    out.push_str(&format!("   {view}\n"));
                }
            }
            out + &said
        }
    }
}

fn memory_get(owner: Owner, path: &str, from: Option<usize>, lines: Option<usize>) -> String {
    let text = match locked_as(owner, |s| s.read_rel(path)) {
        Ok(t) => t,
        Err(e) => return e,
    };
    if text.is_empty() {
        return format!("{path} はまだない（空っぽ）");
    }
    let from = from.unwrap_or(1).max(1);
    let all: Vec<&str> = text.lines().collect();
    let take = lines.unwrap_or(all.len());
    let part = all.iter().skip(from - 1).take(take).copied().collect::<Vec<_>>().join("\n");
    if part.chars().count() > GET_MAX_CHARS {
        return part.chars().take(GET_MAX_CHARS).collect::<String>() + "\n…（長いので、ここまで。from と lines で続きを読む）";
    }
    part
}

fn memory_write(owner: Owner, long_term: bool, text: &str) -> String {
    if text.is_empty() {
        return "書くことが空っぽ".into();
    }
    let result = locked_as(owner, |s| if long_term { s.append_long(text).map(|_| files::LONG.to_string()) } else { s.append_daily(now(), text) });
    match result {
        Ok(rel) => format!("書いた（{rel}）"),
        Err(e) => format!("書けなかった（{e}）"),
    }
}

fn memory_edit(owner: Owner, path: &str, old: &str, new: &str) -> String {
    if path.trim().replace('\\', "/").trim_start_matches("./").starts_with(&format!("{}/", files::SHARED_DIR)) {
        return "箱庭の出来事ログは、アプリが書くので直せない".into();
    }
    // 直した・消した行をもとにした「今はこう思う」は消す
    let result = locked_as(owner, |s| s.edit(path, old, new).and_then(|_| rethink::forget(s, "")));
    if result.is_ok() {
        // 直す前の記憶をもとにした、まだ言っていない雑談を捨てる
        crate::talk::revised(owner, old, new);
        if let Some(app) = APP.get() {
            crate::tasks::refresh(app);
        }
    }
    match result {
        Ok(()) if new.is_empty() => format!("{path} から消した"),
        Ok(()) => format!("{path} を直した"),
        Err(e) => format!("直せなかった（{e}）"),
    }
}

fn forget_matching(owner: Owner, query: &str) -> String {
    forget_with(owner, query, false)
}

/// `known`：記憶・人格（`persona/`）から、このことばを消したあと。Markdown になくても、チャットの記録と会話の流れから消す
fn forget_with(owner: Owner, query: &str, known: bool) -> String {
    if query.is_empty() {
        return "消すものの言葉が空っぽ（全部は消さない）".into();
    }
    let mut gone = match locked_as(owner, |s| s.forget(query).and_then(|gone| recall::forget(s, query).and_then(|_| rethink::forget(s, query)).map(|_| gone))) {
        Ok(gone) => gone,
        Err(e) => return format!("忘れられなかった（{e}）"),
    };
    // 使う人が自分で言ったこと（`persona/`）からも消す。片方にだけ残って食い違わないように
    gone.extend(crate::persona::forget(owner, query));
    // もう一方のキャラが「聞いた」行からも消す（その子自身の記憶は消さない）
    if let Err(e) = locked_as(owner.other(), |s| s.forget_if(query, is_hearsay)) {
        eprintln!("{}の日記の「聞いた」行を消せなかった: {e}", owner.other().name());
    }
    // 会話の流れを新しくし、忘れたものがあればチャットの記録からも消す（返事が終わってから。`chat::forgot`）。
    // 当てはまる記憶がなかったときは、関係ないやりとりを消さないように、チャットにはことばを渡さない。
    // 任せた作業の記録と「！」は、記憶になくても、頼まれたことばをふくむものを消す（`tasks::forget`）
    // ネムの推測は、記憶に当てはまる行がなくても消す
    crate::talk::guess::forget(&[query.to_string()]);
    if let Some(app) = APP.get() {
        let words = chat_words(query, &gone, known);
        if words.is_empty() {
            crate::tasks::forget(app, &[query.to_string()]);
        }
        crate::chat::forgot(app, words);
    }
    if gone.is_empty() {
        format!("「{query}」をふくむ記憶はなかった")
    } else {
        format!("忘れた:\n{}", gone.iter().map(|t| format!("- {t}")).collect::<Vec<_>>().join("\n"))
    }
}

/// チャットの記録と会話の流れから消すことば。忘れたものがなければ空（関係ないやりとりを消さない）
fn chat_words(query: &str, gone: &[String], known: bool) -> Vec<String> {
    if gone.is_empty() && !known {
        return Vec::new();
    }
    gone.iter().cloned().chain([query.to_string()]).collect()
}

fn start_task(brief: &str, retry_of: Vec<u64>, folder: Option<&str>) -> String {
    let context = CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some(ChatContext { brain, setup, origin, request: Some(ask) }) = context else {
        return "使う人からの依頼を受けているときだけ作業を開始できる".into();
    };
    let Some(app) = APP.get() else { return "アプリを利用できない".into() };
    let folder = match folder.filter(|f| !f.trim().is_empty()).map(crate::folder::chosen).transpose() {
        Ok(folder) => folder,
        Err(error) => return format!("作業を始めていない。{error}"),
    };
    let place = folder.as_ref().map_or("", |_| "いま、フォルダを使っていいかをカードで使う人に聞いている。OK なら始まる、とも伝える。");
    let session = crate::tasks::Session { brief: brief.trim().into(), retry_of, folder, ..Default::default() };
    match crate::ai::start_work(app, brain, setup, &ask, &ask, crate::ai::Report::Session(origin), Some(session)) {
        Some(id) => format!("作業 #{id} を開始した。番号を伝えて返答する。{place}"),
        None => "別の作業を実行中。新しい作業は開始していない。".into(),
    }
}

fn ask_project(args: &AskProjectArgs) -> Result<String, String> {
    let context = CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some(ChatContext { brain, setup, origin, request: Some(ask) }) = context else {
        return Err("使う人からの依頼を受けているときだけ送れる".into());
    };
    let app = APP.get().ok_or("アプリを利用できない")?;
    let message = crate::projects::message(&args.project, args.url.as_deref(), &args.message)?;
    let name = message.name.clone();
    let session = crate::tasks::Session { send: Some(message), ..Default::default() };
    let id = crate::ai::start_work(app, brain, setup, &ask, &ask, crate::ai::Report::Session(origin), Some(session)).ok_or("別の作業を実行中")?;
    Ok(format!("作業 #{id}：いま、「{name}」に送る文をカードで使う人に見せている。まだ送っていない。OK なら送りはじめ、結果はこの会話に届く、と短く伝える。"))
}

fn manage_task(args: ManageTaskArgs) -> Result<String, String> {
    if CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_none_or(|c| c.request.is_none()) {
        return Err("使う人との会話中だけ作業を管理できる".into());
    }
    if matches!(args.action, TaskAction::Status) {
        let tasks = match args.id {
            Some(id) => vec![crate::tasks::get(id).ok_or("作業が見つからない")?],
            None => crate::tasks::tasks_list(),
        };
        return Ok(tasks.iter().map(|t| format!("#{} {:?} {}\n{} {}", t.id, t.state, t.ask, t.last_step, t.result))
            .collect::<Vec<_>>().join("\n"));
    }
    let id = args.id.ok_or("作業番号が必要")?;
    match args.action {
        TaskAction::Update => {
            crate::tasks::revise(id, args.instruction.as_deref().unwrap_or(""))?;
            Ok(format!("作業 #{id} の追加指示を受け付けた。次の区切りで反映する。"))
        }
        TaskAction::Answer => {
            let origin = CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|c| c.origin).ok_or("使う人との会話中だけ作業を管理できる")?;
            let app = APP.get().ok_or("アプリを利用できない")?;
            let folder = args.folder.as_deref().filter(|f| !f.trim().is_empty()).map(crate::folder::chosen).transpose()?;
            let place = if folder.is_some() || crate::tasks::get(id).is_some_and(|t| t.in_folder()) { "いま、フォルダを使っていいかをカードで使う人に聞いている。OK なら始まる、とも伝える。" } else { "" };
            let new = crate::tasks::answer(app, id, args.instruction.as_deref().unwrap_or(""), folder, crate::ai::Report::Session(origin))?;
            Ok(format!("答えを渡して、作業 #{id} の続きを #{new} として始めた。{place}"))
        }
        TaskAction::Stop => {
            crate::tasks::task_stop(id)?;
            Ok(format!("作業 #{id} の停止を要求した。"))
        }
        TaskAction::Status => unreachable!(),
    }
}

fn use_pc(task: &str) -> String {
    if task.is_empty() {
        return "task が空っぽ".into();
    }
    let Some(app) = APP.get() else {
        return "PC を操作できない".into();
    };
    let Some(ChatContext { brain, setup, origin, .. }) = CHAT_SETUP.lock().unwrap_or_else(|e| e.into_inner()).clone() else {
        return "チャットの頭脳がまだ決まっていない".into();
    };
    let report = crate::ai::Report::Chat(origin);
    if crate::ai::start_as(app, brain, setup, task, task, report) {
        "任せた。いま NEMU. が操作している。終わったら結果がこの会話に届くので、頼みに続きがあれば（取ってきたファイルで課題を作る など）、そのときに続ける。いまは、やりはじめたことをひとことで答える（使う人にもう一度頼ませない）。".into()
    } else {
        "いまほかの操作をしているところなので、任せられなかった。終わってからもう一度頼んでと答える。".into()
    }
}


/// 覚えていることの一覧（設定画面の「NEMU. の記憶」）。チャットをまだ始めていなくても、ファイルから読む
pub fn list() -> Vec<NoteView> {
    locked(|s| s.notes())
}

/// 設定画面の「記憶・人格」で消した・直したことば `text` を、`owner` の Markdown の記憶と会話の流れからも消す
pub fn forget_words(owner: Owner, text: &str) {
    forget_with(owner, text, true);
}

/// 記憶を 1 行消す（設定画面の「忘れる」）。消せたら Ok(true)、もうなければ Ok(false)
pub fn forget_one(note: &NoteView) -> Result<bool, String> {
    locked(|s| {
        let found = s.forget_line(&note.path, &note.line)?;
        if found {
            recall::forget(s, &note.text)?;
            rethink::forget(s, &note.text)?;
        }
        Ok(found)
    })
    .inspect(|found| {
        if *found {
            crate::persona::forget(active(), &note.text);
        }
    })
}

/// 記憶を全部消す（設定画面の「チャットの記録を消す」）。Dreaming のオンオフは残す
pub fn clear() -> Result<(), String> {
    crate::persona::clear()?;
    locked(|s| {
        let state = dreaming::load_state(s);
        s.clear()?;
        dreaming::save_state(s, &dreaming::State { enabled: state.enabled, ..Default::default() })
    })
}

/// 設定画面に見せる Dreaming の状態
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DreamingView {
    enabled: bool,
    /// 最後にした時刻（YYYY-MM-DDTHH:MM:SS）
    last_at: Option<String>,
    last_promoted: usize,
    /// いまのキャラの記憶のフォルダ（ネムはドキュメント\NEMU、ネルカはドキュメント\NEMU\nelka）
    folder: String,
}

/// Dreaming の状態（設定画面）
#[tauri::command]
pub fn memory_dreaming() -> DreamingView {
    let state = locked(dreaming::load_state);
    DreamingView {
        enabled: state.enabled,
        last_at: state.last_at,
        last_promoted: state.last_promoted,
        folder: active().dir(&crate::folder::root()).display().to_string(),
    }
}

/// Dreaming のオンオフ（設定画面）。ネムとネルカの両方に効く
#[tauri::command]
pub fn set_memory_dreaming(enabled: bool) -> Result<(), String> {
    for owner in Owner::ALL {
        locked_as(owner, |s| {
            let mut state = dreaming::load_state(s);
            state.enabled = enabled;
            dreaming::save_state(s, &state)
        })?;
    }
    Ok(())
}

/// Dreaming の時計：1 分ごとに見て、3 時を過ぎていて今日まだなら、する（キャラごとに）
fn start_dreaming() {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(60));
        if crate::tray::is_quitting() {
            break;
        }
        // クラウドにつないだ PC どうしでは、箱庭を進める PC だけが Dreaming する（2 台で同じ行を長期記憶へ移さない）
        if !crate::sync::runs_life() {
            continue;
        }
        let now = now();
        for owner in Owner::ALL {
            if locked_as(owner, |s| dreaming::due(&dreaming::load_state(s), now)) {
                dream(owner, now);
            }
        }
    });
}

fn dream(owner: Owner, now: NaiveDateTime) {
    match locked_as(owner, |s| dreaming::sweep(s, now)) {
        Ok(report) => {
            eprintln!("Dreaming（{}）：{} 件を長期記憶に移した", owner.name(), report.promoted.len());
            // 夢日記は、別に CLI を 1 回だけ起動して書いてもらう（チャットの会話には混ぜない。待つあいだは鍵をかけない）
            if let Some(text) = dreaming::diary_prompt(&report, dreamer(owner)).and_then(|prompt| ask_once(&prompt)) {
                if let Err(e) = locked_as(owner, |s| dreaming::append_diary(s, &text)) {
                    eprintln!("夢日記を書けなかった: {e}");
                }
            }
            if improvements::on(improvements::MEMORY_RETHINK) {
                rethink_night(owner, now);
            }
        }
        Err(e) => {
            eprintln!("Dreaming できなかった: {e}");
            // 次の 1 分でまたやり直さないよう、今日はしたことにする
            locked_as(owner, |s| {
                let mut state = dreaming::load_state(s);
                state.last_day = Some(now.date().format("%Y-%m-%d").to_string());
                let _ = dreaming::save_state(s, &state);
            });
        }
    }
}

/// 後で分かったことで、前の出来事の見方が変わるかを頭脳に 1 回聞く（聞くことがなければ呼ばない）
fn rethink_night(owner: Owner, now: NaiveDateTime) {
    let Some(ask) = locked_as(owner, |s| rethink::ask(s, now)) else { return };
    let Some(answer) = ask_once(&ask.prompt) else { return };
    match locked_as(owner, |s| rethink::apply(s, &ask, &answer, now)) {
        Ok(added) => eprintln!("見方が変わったこと（{}）：{added} 件", owner.name()),
        Err(e) => eprintln!("「今はこう思う」を残せなかった: {e}"),
    }
}

/// 夢日記を書かせるときの、書く人の説明
fn dreamer(owner: Owner) -> &'static str {
    match owner {
        Owner::Nemu => "あなたは NEMU.（ねむ）。使う人のデスクトップに住む小さなキャラクター。",
        Owner::Nelka => "あなたはネルカ。NEMU.（ねむ）の兄で、学校にちゃんと行く優等生寄りだが、妹のネムには甘い。",
    }
}

/// NEMU.の頭脳の CLI を、道具なしで 1 回だけ起動して答えをもらう（夢日記・箱庭の出来事）。使えなければ None
pub(crate) fn ask_once(prompt: &str) -> Option<String> {
    let (brain, exe) = crate::cli::BRAINS.iter().find_map(|&b| b.find().map(|exe| (b, exe)))?;
    ask_once_with(brain, &exe, prompt)
}

/// `ask_once` を、頭脳を決めて呼ぶ
pub(crate) fn ask_once_with(brain: crate::cli::Brain, exe: &std::path::Path, prompt: &str) -> Option<String> {
    ask(brain, exe, &[], prompt)
}

/// `ask_once` を、Claude Code のモデルを決めて呼ぶ
pub(crate) fn ask_once_model(exe: &std::path::Path, model: &str, prompt: &str) -> Option<String> {
    ask(crate::cli::Brain::Claude, exe, &["--model", model], prompt)
}

fn ask(brain: crate::cli::Brain, exe: &std::path::Path, extra: &[&str], prompt: &str) -> Option<String> {
    use std::io::{Read, Write};
    use std::process::Stdio;
    // AI との接続に同意していなければ、起こさない
    let mut command = crate::cli::command(exe).ok()?;
    let work = crate::folder::work().ok()?;
    // 夢日記と箱庭が同時に呼んでも、答えのファイルが重ならないようにする
    static CALLS: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let call = CALLS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let out_file = crate::folder::logs().ok()?.join(format!("nemu-ask-{}-{call}.txt", std::process::id()));
    match brain {
        crate::cli::Brain::Claude => {
            command.args(["-p", "--output-format", "text", "--tools", "", "--strict-mcp-config", "--no-session-persistence"]);
        }
        crate::cli::Brain::Codex => {
            command.args(["exec", "--skip-git-repo-check", "--ephemeral", "-s", "read-only", "-o"]).arg(&out_file).arg("-");
        }
        // 頼みは stream-json の 1 行で渡す。道具は許さない（聞く道具は断られる）
        crate::cli::Brain::Antigravity => {
            command.args(["--input-format", "stream-json", "--output-format", "stream-json"]);
        }
    }
    command.args(extra);
    let prompt = match brain {
        crate::cli::Brain::Antigravity => format!("{}\n", crate::chat::agy_user_line(prompt)),
        _ => prompt.to_string(),
    };
    let mut child = command
        .current_dir(work)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    child.stdin.take()?.write_all(prompt.as_bytes()).ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        text
    });
    let started = std::time::Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() > Duration::from_secs(120) => {
                crate::ai::kill_tree(&mut child);
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(200)),
            Err(_) => return None,
        }
    };
    let printed = reader.join().ok()?;
    // Claude Code は、失敗のわけ（「Not logged in」など）も標準出力に出す。答えとして日記や箱庭に残さない
    if brain == crate::cli::Brain::Claude && !status.success() {
        crate::login::expired_in_background(&printed);
        return None;
    }
    let text = match brain {
        crate::cli::Brain::Claude => printed,
        crate::cli::Brain::Antigravity => crate::chat::agy_last_result(&printed)
            .filter(crate::chat::agy_result_ok)
            .and_then(|r| r["response"].as_str().map(str::to_string))
            .unwrap_or_default(),
        crate::cli::Brain::Codex => {
            let t = std::fs::read_to_string(&out_file).unwrap_or_default();
            let _ = std::fs::remove_file(&out_file);
            t
        }
    };
    let text = text.trim().to_string();
    (!text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn asks_nothing_without_consent() {
        let dir = std::env::temp_dir().join(format!("nemu-ask-consent-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (exe, ran) = (dir.join("claude"), dir.join("ran"));
        std::fs::write(&exe, format!("#!/bin/sh\ntouch '{}'\necho hi\n", ran.display())).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
        crate::consent::deny_in_this_thread();
        assert_eq!(ask_once_with(crate::cli::Brain::Claude, &exe, "x"), None);
        assert!(!ran.exists(), "同意していないのに CLI を起こした");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn words_gone_from_persona_also_leave_the_chat() {
        // 記憶・人格から消したことばは、Markdown になくてもチャットの記録から消す（V2-021。前は残り、日記に書き戻されていた）
        assert_eq!(chat_words("プリンが好き", &[], true), ["プリンが好き"]);
        // チャットで頼まれたことばが、どの記憶にもなければ、関係ないやりとりを消さない
        assert!(chat_words("プリン", &[], false).is_empty());
        assert_eq!(chat_words("プリン", &["プリンが好き".into()], false), ["プリンが好き", "プリン"]);
    }

    /// HTTP で 1 回送って、答えの見出しと中身を返す
    fn post(url: &str, session: Option<&str>, body: &str) -> (String, String) {
        use std::io::{Read, Write};
        let rest = url.strip_prefix("http://").unwrap();
        let (host, path) = rest.split_at(rest.find('/').unwrap());
        let mut stream = std::net::TcpStream::connect(host).unwrap();
        stream.set_read_timeout(Some(std::time::Duration::from_secs(5))).unwrap();
        let session = session.map(|s| format!("Mcp-Session-Id: {s}\r\n")).unwrap_or_default();
        write!(
            stream,
            "POST {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\n{session}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut answer = String::new();
        let _ = stream.read_to_string(&mut answer);
        let (head, body) = answer.split_once("\r\n\r\n").unwrap_or((&answer, ""));
        (head.to_string(), body.to_string())
    }

    fn temp_root(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-owner-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn at(hm: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(&format!("2026-12-09 {hm}"), "%Y-%m-%d %H:%M").unwrap()
    }

    #[test]
    fn owners_have_their_own_folders() {
        assert_eq!(Owner::of_character("nelka"), Owner::Nelka);
        for id in ["nemu", "slime", "dummy", ""] {
            assert_eq!(Owner::of_character(id), Owner::Nemu, "{id}");
        }
        let root = temp_root("dirs");
        let nemu = Owner::Nemu.store_in(&root);
        let nelka = Owner::Nelka.store_in(&root);
        nemu.append_daily(at("10:00"), "ネムのこと").unwrap();
        nelka.append_daily(at("10:00"), "ネルカのこと").unwrap();
        // ネムは前からの場所のまま、ネルカは nelka の下
        assert!(root.join("memory/2026-12-09.md").exists());
        assert!(root.join("nelka/memory/2026-12-09.md").exists());
        assert!(!nemu.read_rel("memory/2026-12-09.md").unwrap().contains("ネルカのこと"));
        // 共有の出来事ログは 1 か所で、どちらからも同じ名前で読めて探せる
        nemu.append_shared(at("21:00"), "ネムとネルカでカレーを食べた").unwrap();
        assert!(root.join("life/log/2026-12-09.md").exists());
        for store in [&nemu, &nelka] {
            assert!(store.read_rel("life/2026-12-09.md").unwrap().contains("- 21:00 ネムとネルカでカレーを食べた"));
            assert!(store.searchable().contains(&"life/2026-12-09.md".to_string()));
        }
        // 共有のログのほかの場所は読ませない。共有のログを持たない記憶では読めない
        for bad in ["life/../x.md", "life/a/2026-12-09.md", "life/notes.md"] {
            assert!(nemu.resolve(bad).is_none(), "{bad}");
        }
        assert!(Store::new(&root).resolve("life/2026-12-09.md").is_none());
    }

    #[test]
    fn a_chat_stays_with_the_one_you_talked_to() {
        let root = temp_root("chat");
        let turns = vec![("明日の発表の練習につきあって".to_string(), "いいよ".to_string())];
        let nelka = Owner::Nelka.store_in(&root);
        let nemu = Owner::Nemu.store_in(&root);
        write_session(&nelka, Owner::Nelka, at("20:30"), &turns).unwrap();
        let session = nelka.read_rel("memory/2026-12-09-2030.md").unwrap();
        assert!(session.contains("- 使う人: 明日の発表の練習につきあって") && session.contains("- ネルカ: いいよ"), "{session}");
        // ネムの記憶には、会話そのものは入らない。ネルカが伝えたことだけが、聞いた形で入る
        assert!(nemu.daily_files().is_empty());
        tell(&nemu, Owner::Nelka, at("20:31"), "使う人は明日発表があるらしい").unwrap();
        assert!(nemu.daily_files().iter().all(|(_, rel)| !rel.ends_with("-2030.md")));
        let heard = nemu.read_rel("memory/2026-12-09.md").unwrap();
        assert!(heard.contains("- 20:31 （ネルカから聞いた）使う人は明日発表があるらしい"), "{heard}");
        assert!(!heard.contains("いいよ"));
        // 「忘れて」：話した相手の記憶から消し、もう一方は「聞いた」行だけ消す
        nemu.append_daily(at("21:00"), "ネムも発表の話を知ってる").unwrap();
        nelka.forget("発表").unwrap();
        let gone = nemu.forget_if("発表", is_hearsay).unwrap();
        assert_eq!(gone.len(), 1, "{gone:?}");
        let left = nemu.read_rel("memory/2026-12-09.md").unwrap();
        assert!(!left.contains("聞いた") && left.contains("ネムも発表の話を知ってる"), "{left}");
    }

    /// 頭脳の CLI と同じ順で話しかけて、記憶の道具が見えること（外部監査⑰で rmcp に替えたので）
    #[test]
    fn memory_server_lists_tools() {
        let url = crate::mcp::serve("記憶のサーバー", Tools { owner: Owner::Nemu }).unwrap();
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"test","version":"0"}}}"#;
        let mut tries = 0;
        let (head, body) = loop {
            let answer = post(&url, None, init);
            if answer.0.starts_with("HTTP/1.1 200") || tries > 20 {
                break answer;
            }
            tries += 1;
            std::thread::sleep(std::time::Duration::from_millis(50));
        };
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        assert!(body.contains("serverInfo"), "{body}");
        let session = head
            .lines()
            .find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("mcp-session-id")).map(|(_, v)| v.trim().to_string()))
            .expect("Mcp-Session-Id がない");
        post(&url, Some(&session), r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#);
        let (head, body) = post(&url, Some(&session), r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#);
        assert!(head.starts_with("HTTP/1.1 200"), "{head}");
        for tool in ["use_pc", "memory_search", "memory_get", "memory_write", "memory_edit", "forget", "tell_sibling", "my_features"] {
            assert!(body.contains(&format!("\"name\":\"{tool}\"")), "{tool} がない: {body}");
        }
        assert!(body.contains("\"long_term\""), "file の候補がない: {body}");
        // 道具を呼べる（記憶のファイルのほかは読ませない）
        let (_, body) = post(
            &url,
            Some(&session),
            r#"{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"memory_get","arguments":{"path":"../secret.md"}}}"#,
        );
        assert!(body.contains("記憶のファイルではない"), "{body}");
    }
}
