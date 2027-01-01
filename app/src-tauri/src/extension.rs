//! ふだんの Chrome（使う人がログインしている Chrome）とつなぐ。
//! NEMU. の Chrome 拡張（`app/chrome-extension/`）をふだんの Chrome に入れておくと、拡張が `127.0.0.1:PORT` に
//! WebSocket でつないでくる。NEMU. はそのつながりで、タブの一覧を聞き、タブに DevTools Protocol の命令を送る（`cdp.rs`・`tab.rs`）。
//!
//! Chrome 136 から、ふだんのプロフィールでは `--remote-debugging-port` が開かないので、拡張の `chrome.debugger` を通す。
//! つないでくる相手は、NEMU. の拡張（Origin が `chrome-extension://EXTENSION_ID`）だけ受け付ける（Web のページからはつなげない）。
//! つなぐのは最後につないできた 1 つ（Chrome のプロフィールを替えて入れたら、あとのほう）。
//!
//! 拡張のファイルはアプリに入れておき、NEMU. 専用フォルダの `chrome-extension` に書き出す。使う人は Chrome の拡張機能の画面で、
//! デベロッパーモードをオンにして、そのフォルダを「パッケージ化されていない拡張機能を読み込む」で入れる（タスクトレイの「ふだんの Chrome とつなぐ」）。

use std::collections::HashMap;
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tungstenite::Message;

/// 拡張がつないでくるポート（`app/chrome-extension/background.js` の PORT と同じにする）
pub const PORT: u16 = 47615;
/// 拡張の ID（manifest.json の key から決まる。key を変えたら、ここも変える）
pub const EXTENSION_ID: &str = "oeokmeacgdlpgmnbiiajpfpjabclhfmi";

/// 1つの頼みの答えを待つ長さ
const ANSWER_LIMIT: Duration = Duration::from_secs(20);

/// 拡張に送る頼みと、答えの受け口
type Outgoing = (Value, Sender<Result<Value, String>>);

/// いまのつながり（何番目のつながりかと、頼みを渡す口）
static LINK: Mutex<Option<(u64, Sender<Outgoing>)>> = Mutex::new(None);
/// 拡張から、頼んでいないのに届く知らせ（タブを閉じた・閉じたタブが戻ったなど）を受け取るもの
type OnNotice = Box<dyn Fn(&Value) + Send + Sync>;
static ON_NOTICE: OnceLock<OnNotice> = OnceLock::new();
static GENERATION: AtomicU64 = AtomicU64::new(0);
static NEXT_ID: AtomicU64 = AtomicU64::new(1);
static STARTED: AtomicBool = AtomicBool::new(false);
/// タスクトレイの「ふだんの Chrome とつなぐ」で入れ方を案内した（つながったら、NEMU. が知らせる）
static GUIDED: AtomicBool = AtomicBool::new(false);

/// 古い拡張がつないできたことを、もう使う人に言った（1回だけ言う）
static TOLD_OLD: AtomicBool = AtomicBool::new(false);

/// 拡張を待ちはじめる（起動のときに1回）
pub fn start(app: tauri::AppHandle) {
    // 前に拡張を書き出していれば、このアプリの拡張に書き換えておく（新しくした拡張は、Chrome でカードの ↻ を押すと読み直す）
    if crate::folder::root().join("chrome-extension").is_dir() {
        if let Err(e) = write_files() {
            eprintln!("{e}");
        }
    }
    let closed_app = app.clone();
    let _ = ON_NOTICE.set(Box::new(move |notice| match notice["type"].as_str() {
        Some("closed") => crate::pocket::closed(&closed_app, notice),
        Some("restored") => crate::pocket::restored(&closed_app, notice),
        _ => {}
    }));
    listen(move || {
        if GUIDED.swap(false, Ordering::Relaxed) {
            crate::perform::say(&app, "ふだんの Chrome とつながったよ", crate::messages::Emotion::Happy);
        }
        // 入っている拡張が、アプリの中のものより古ければ、再読み込みをたのむ（答えを待つので、別のスレッドで）
        let app = app.clone();
        std::thread::spawn(move || {
            let running = call("version", json!({})).ok().and_then(|v| v.as_str().map(String::from));
            if running.as_deref() != Some(bundled_version().as_str()) && !TOLD_OLD.swap(true, Ordering::Relaxed) {
                crate::perform::say(
                    &app,
                    "NEMU. の Chrome 拡張が新しくなったよ。Chrome の拡張機能の画面で、NEMU. の拡張の「再読み込み」を押してね",
                    crate::messages::Emotion::Happy,
                );
            }
        });
    });
}

/// 拡張を待ちはじめる。`on_connect` は、拡張がつないできたたびに呼ぶ
pub(crate) fn listen(on_connect: impl Fn() + Send + Sync + 'static) {
    if STARTED.swap(true, Ordering::Relaxed) {
        return;
    }
    let listener = match TcpListener::bind(("127.0.0.1", PORT)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("ふだんの Chrome を待てなかった（ポート {PORT}）: {e}");
            return;
        }
    };
    let on_connect = std::sync::Arc::new(on_connect);
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let on_connect = on_connect.clone();
            std::thread::spawn(move || serve(stream, &*on_connect));
        }
    });
}

/// 拡張がつながっているか
pub fn connected() -> bool {
    LINK.lock().map(|l| l.is_some()).unwrap_or(false)
}

/// 拡張に頼んで、答えを待つ
pub fn call(cmd: &str, mut args: Value) -> Result<Value, String> {
    let sender = LINK
        .lock()
        .ok()
        .and_then(|l| l.as_ref().map(|(_, s)| s.clone()))
        .ok_or("ふだんの Chrome とつながっていない（NEMU. の拡張が入っていないか、Chrome が開いていない）")?;
    let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
    if !args.is_object() {
        args = json!({});
    }
    // どの命令で止まったかが、ログと AI の答えで分かるように（cdp は、中の命令の名前も出す）
    let what = match args["method"].as_str() {
        Some(method) => format!("{cmd}・{method}"),
        None => cmd.to_string(),
    };
    args["id"] = json!(id);
    args["cmd"] = json!(cmd);
    let (reply, answer) = channel();
    sender
        .send((args, reply))
        .map_err(|_| "ふだんの Chrome とのつながりが切れた".to_string())?;
    let result = answer
        .recv_timeout(ANSWER_LIMIT)
        .map_err(|_| format!("ふだんの Chrome が {} 秒答えなかった（{what}）", ANSWER_LIMIT.as_secs()))
        .and_then(|r| r);
    if let Err(e) = &result {
        eprintln!("ふだんの Chrome（{what}）: {e}");
    }
    result
}

/// つないできた相手が NEMU. の拡張か（Origin を見る。Web のページは Origin を偽れない）
fn from_extension(request: &Request) -> bool {
    request
        .headers()
        .get("origin")
        .and_then(|o| o.to_str().ok())
        .is_some_and(|o| o.trim_end_matches('/') == format!("chrome-extension://{EXTENSION_ID}"))
}

/// 1つのつながりを受け持つ。頼みを送り、答えを頼んだ側に返す
fn serve(stream: TcpStream, on_connect: &(dyn Fn() + Send + Sync)) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let check = |request: &Request, response: Response| -> Result<Response, ErrorResponse> {
        if from_extension(request) {
            Ok(response)
        } else {
            let mut refused = ErrorResponse::new(Some("NEMU. の拡張だけがつなげる".into()));
            *refused.status_mut() = tungstenite::http::StatusCode::FORBIDDEN;
            Err(refused)
        }
    };
    let Ok(mut socket) = tungstenite::accept_hdr(stream, check) else {
        return;
    };
    // 答えを待つあいだに、送る頼みも見られるよう、読むのは少しずつ
    if socket.get_ref().set_read_timeout(Some(Duration::from_millis(30))).is_err() {
        return;
    }
    let generation = GENERATION.fetch_add(1, Ordering::Relaxed) + 1;
    let (sender, requests): (Sender<Outgoing>, Receiver<Outgoing>) = channel();
    if let Ok(mut link) = LINK.lock() {
        *link = Some((generation, sender));
    }
    on_connect();
    let mut waiting: HashMap<u64, Sender<Result<Value, String>>> = HashMap::new();
    loop {
        while let Ok((request, reply)) = requests.try_recv() {
            let id = request["id"].as_u64().unwrap_or(0);
            if socket.send(Message::Text(request.to_string().into())).is_err() {
                let _ = reply.send(Err("ふだんの Chrome に送れなかった".into()));
                continue;
            }
            waiting.insert(id, reply);
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                let Ok(answer) = serde_json::from_str::<Value>(text.as_str()) else { continue };
                let Some(id) = answer["id"].as_u64() else {
                    if let Some(on_notice) = ON_NOTICE.get() {
                        on_notice(&answer);
                    }
                    continue;
                };
                if let Some(reply) = waiting.remove(&id) {
                    let result = if answer["ok"].as_bool() == Some(true) {
                        Ok(answer["result"].clone())
                    } else {
                        Err(format!("ふだんの Chrome がことわった：{}", answer["error"].as_str().unwrap_or("")))
                    };
                    let _ = reply.send(result);
                }
            }
            Ok(Message::Close(_)) => break,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(_) => break,
        }
    }
    if let Ok(mut link) = LINK.lock() {
        if link.as_ref().is_some_and(|(g, _)| *g == generation) {
            *link = None;
        }
    }
    for (_, reply) in waiting {
        let _ = reply.send(Err("ふだんの Chrome とのつながりが切れた".into()));
    }
}

/// 拡張のファイル（アプリに入れておき、NEMU. 専用フォルダに書き出す）
const FILES: [(&str, &[u8]); 4] = [
    ("manifest.json", include_bytes!("../../chrome-extension/manifest.json")),
    ("background.js", include_bytes!("../../chrome-extension/background.js")),
    ("icon32.png", include_bytes!("../../chrome-extension/icon32.png")),
    ("icon128.png", include_bytes!("../../chrome-extension/icon128.png")),
];

/// アプリに入っている拡張の版（manifest.json の version）
fn bundled_version() -> String {
    serde_json::from_slice::<Value>(FILES[0].1)
        .ok()
        .and_then(|m| m["version"].as_str().map(String::from))
        .unwrap_or_default()
}

/// 拡張のファイルを NEMU. 専用フォルダの `chrome-extension` に書き出して、そのフォルダを返す（中身が同じなら書かない）
pub fn write_files() -> Result<std::path::PathBuf, String> {
    let dir = crate::folder::root().join("chrome-extension");
    std::fs::create_dir_all(&dir).map_err(|e| format!("拡張のフォルダを作れなかった: {e}"))?;
    for (name, bytes) in FILES {
        let path = dir.join(name);
        if std::fs::read(&path).ok().as_deref() != Some(bytes) {
            std::fs::write(&path, bytes).map_err(|e| format!("{name} を書き出せなかった: {e}"))?;
        }
    }
    Ok(dir)
}

/// タスクトレイの「ふだんの Chrome とつなぐ」：拡張のフォルダをエクスプローラーで開き、ふだんの Chrome で拡張機能の画面を開く
pub fn open_install(app: &tauri::AppHandle) {
    use crate::messages::Emotion;
    if connected() {
        // 拡張が新しくなっていたら、フォルダの中身だけ書きかえておく（Chrome の拡張機能の画面で「再読み込み」すると新しくなる）
        if let Err(e) = write_files() {
            eprintln!("拡張のファイルを書きかえられなかった: {e}");
        }
        crate::perform::say(app, "もう、ふだんの Chrome とつながっているよ", Emotion::Happy);
        return;
    }
    let dir = match write_files() {
        Ok(dir) => dir,
        Err(e) => {
            crate::perform::say(app, &format!("拡張を用意できなかった…（{e}）"), Emotion::Sad);
            return;
        }
    };
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer.exe").arg(&dir).spawn();
        if let Some(chrome) = crate::chrome::find_chrome() {
            let _ = crate::chrome::hidden(std::process::Command::new(chrome))
                .arg("chrome://extensions/")
                .spawn();
        }
    }
    eprintln!("NEMU. の拡張のフォルダ: {}", dir.display());
    GUIDED.store(true, Ordering::Relaxed);
    crate::perform::say(
        app,
        "Chrome の拡張機能の画面で、右上のデベロッパーモードをオンにして、「パッケージ化されていない拡張機能を読み込む」で、開いたフォルダを選んでね",
        Emotion::Happy,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_extension_can_connect() {
        let request = |origin: &str| Request::builder().uri("/").header("origin", origin).body(()).unwrap();
        assert!(from_extension(&request(&format!("chrome-extension://{EXTENSION_ID}"))));
        assert!(!from_extension(&request("https://example.com")));
        assert!(!from_extension(&request("chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")));
        assert!(!from_extension(&Request::builder().uri("/").body(()).unwrap()));
    }

    #[test]
    fn extension_id_matches_the_key() {
        // Chrome は manifest.json の key（公開鍵）の SHA-256 の先頭 16 バイトを、0〜f を a〜p に置きかえて ID にする
        use base64::Engine;
        let manifest: Value = serde_json::from_slice(FILES[0].1).unwrap();
        let key = base64::engine::general_purpose::STANDARD
            .decode(manifest["key"].as_str().unwrap())
            .unwrap();
        use sha2::Digest;
        let digest = sha2::Sha256::digest(&key);
        let id: String = digest[..16]
            .iter()
            .flat_map(|b| [b >> 4, b & 0xF])
            .map(|n| (b'a' + n) as char)
            .collect();
        assert_eq!(id, EXTENSION_ID);
        let script = String::from_utf8_lossy(FILES[1].1);
        assert!(script.contains(&format!("const PORT = {PORT};")), "background.js の PORT が {PORT} でない");
    }
}
