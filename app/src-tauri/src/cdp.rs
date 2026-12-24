//! 専用の Chrome を Chrome DevTools Protocol（CDP）で動かす（#187）。
//! 押す・打つ・Enter・スクロール・ページを開くを、Chrome の中だけで起こす。本物のマウスカーソルとキーボードは使わないので、
//! AI に任せているあいだも、使う人はほかのアプリをふつうに使える。Chrome がほかのウィンドウの後ろにあっても動く。
//!
//! Chrome は `--remote-debugging-port=0` で開き（`chrome.rs`）、プロフィールのフォルダの `DevToolsActivePort` からポートを読む。
//! Chrome 136 から、ふだんのプロフィールではこのポートが開かないが、NEMU. は専用のプロフィールなので使える。
//! つなぐ先は、いま前に出ているタブ（UI Automation で読んだウィンドウのタイトルと同じタイトルのページ）。
//! 1つの Chrome に、いくつつないでもよい（作業中の画面を流す `preview` は、別につなぐ）。
//!
//! ふだんの Chrome（使う人がログインしている Chrome）のタブは、NEMU. の Chrome 拡張を通して同じ命令を送る（`Cdp::extension`、`extension.rs`）。

// Windows のほかでは `screen/` が使わないので、使われない警告を出さない
#![cfg_attr(not(windows), allow(dead_code))]

use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tungstenite::{Message, WebSocket};

/// 1つの命令の答えを待つ長さ
const ANSWER_LIMIT: Duration = Duration::from_secs(15);

/// 最後に押した場所（ページの幅・高さを 1 とした割合）。作業中の画面に印を出すのに使う
pub static LAST_PRESS: Mutex<Option<(f64, f64)>> = Mutex::new(None);

/// ページの見え方（CSS ピクセルと、画面の物理ピクセルの比）
#[derive(Debug, Clone, Copy)]
pub struct Viewport {
    /// 物理ピクセル ÷ CSS ピクセル（画面の拡大率と、ページの拡大率をかけたもの）
    pub ratio: f64,
    pub width: f64,
    pub height: f64,
}

/// 専用の Chrome か、ふだんの Chrome のタブへの接続
pub struct Cdp {
    port: u16,
    /// いまつないでいるタブ（id と、つないだ口）
    page: Option<(String, WebSocket<TcpStream>)>,
    next_id: u64,
    /// ふだんの Chrome のタブ（拡張を通して送る）。このときは `port`・`page` は使わない
    tab: Option<i64>,
}

impl Cdp {
    /// Chrome が DevTools のポートを開くまで待って、つなぐ準備をする
    pub fn connect(profile: &Path) -> Result<Self, String> {
        let file = profile.join("DevToolsActivePort");
        let since = Instant::now();
        loop {
            if let Some(port) = std::fs::read_to_string(&file)
                .ok()
                .and_then(|text| text.lines().next().and_then(|l| l.trim().parse::<u16>().ok()))
            {
                return Ok(Self { port, page: None, next_id: 1, tab: None });
            }
            if since.elapsed() > Duration::from_secs(20) {
                return Err("Chrome の DevTools につなげなかった".into());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }

    /// ふだんの Chrome の `tab` のタブに、NEMU. の拡張を通して送る（`window_title` は使わない）
    pub fn extension(tab: i64) -> Self {
        Self { port: 0, page: None, next_id: 1, tab: Some(tab) }
    }

    /// Chrome がページ（タブ）を 1 つでも開いて、DevTools で読めるようになったか。
    /// ウィンドウがほかのウィンドウの後ろに隠れていても分かる（監査⑥：前は UI Automation で「新しいタブ」ボタンを探していて、隠れると失敗した）
    pub fn has_page(&self) -> bool {
        self.get("/json/list")
            .ok()
            .and_then(|list| list.as_array().map(|pages| pages.iter().any(|t| t["type"] == "page")))
            .unwrap_or(false)
    }

    /// 同じ Chrome に、もう1つつなぐ（作業中の画面を流すスレッド用）
    pub fn another(&self) -> Self {
        Self { port: self.port, page: None, next_id: 1, tab: self.tab }
    }

    /// 命令を1つ送って、答えを待つ。`window_title` は、いま前に出ているタブを選ぶための、Chrome のウィンドウのタイトル
    pub fn call(&mut self, window_title: &str, method: &str, params: Value) -> Result<Value, String> {
        if let Some(tab) = self.tab {
            return crate::extension::call("cdp", json!({ "tabId": tab, "method": method, "params": params }));
        }
        self.attach(window_title)?;
        let id = self.next_id;
        self.next_id += 1;
        let Some((_, socket)) = self.page.as_mut() else {
            return Err("Chrome のタブにつながっていない".into());
        };
        let sent = json!({ "id": id, "method": method, "params": params }).to_string();
        if let Err(e) = socket.send(Message::Text(sent.into())) {
            self.page = None;
            return Err(format!("Chrome に送れなかった: {e}"));
        }
        let since = Instant::now();
        loop {
            if since.elapsed() > ANSWER_LIMIT {
                self.page = None;
                return Err(format!("Chrome が答えなかった（{method}）"));
            }
            let message = match socket.read() {
                Ok(m) => m,
                Err(tungstenite::Error::Io(e))
                    if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) =>
                {
                    continue
                }
                Err(e) => {
                    self.page = None;
                    return Err(format!("Chrome とのつながりが切れた: {e}"));
                }
            };
            let Message::Text(text) = message else { continue };
            let Ok(answer) = serde_json::from_str::<Value>(text.as_str()) else { continue };
            // 知らせ（イベント）は読みとばす
            if answer["id"].as_u64() != Some(id) {
                continue;
            }
            if let Some(error) = answer.get("error") {
                return Err(format!("Chrome がことわった（{method}）: {}", error["message"].as_str().unwrap_or("")));
            }
            return Ok(answer["result"].clone());
        }
    }

    /// ページの見え方
    pub fn viewport(&mut self, window_title: &str) -> Result<Viewport, String> {
        let result = self.call(
            window_title,
            "Runtime.evaluate",
            json!({ "expression": "[window.devicePixelRatio, innerWidth, innerHeight]", "returnByValue": true }),
        )?;
        let v = &result["result"]["value"];
        let get = |i: usize| v[i].as_f64().filter(|n| *n > 0.0);
        match (get(0), get(1), get(2)) {
            (Some(ratio), Some(width), Some(height)) => Ok(Viewport { ratio, width, height }),
            _ => Err("ページの大きさを読めなかった".into()),
        }
    }

    /// ページの (x, y)（CSS ピクセル）を左クリックする
    pub fn click(&mut self, window_title: &str, x: f64, y: f64) -> Result<(), String> {
        self.click_as(window_title, x, y, "left", 1)
    }

    /// ページの (x, y)（CSS ピクセル）を `button`（left・right）で `clicks` 回（2 ならダブルクリック）押す
    pub fn click_as(&mut self, window_title: &str, x: f64, y: f64, button: &str, clicks: u32) -> Result<(), String> {
        if let Ok(view) = self.viewport(window_title) {
            if let Ok(mut last) = LAST_PRESS.lock() {
                *last = Some((x / view.width, y / view.height));
            }
        }
        self.mouse(window_title, "mouseMoved", x, y, "none", 0)?;
        for count in 1..=clicks.max(1) {
            self.mouse(window_title, "mousePressed", x, y, button, count)?;
            self.mouse(window_title, "mouseReleased", x, y, button, count)?;
        }
        Ok(())
    }

    fn mouse(&mut self, window_title: &str, kind: &str, x: f64, y: f64, button: &str, clicks: u32) -> Result<(), String> {
        let mut params = json!({ "type": kind, "x": x, "y": y });
        if clicks > 0 {
            params["button"] = json!(button);
            params["clickCount"] = json!(clicks);
        }
        self.call(window_title, "Input.dispatchMouseEvent", params).map(|_| ())
    }

    /// いま入力できるところ（クリックしたところ）の文字を消してから、`text` を入れる
    pub fn replace_text(&mut self, window_title: &str, text: &str) -> Result<(), String> {
        // input・textarea はそのまま、contenteditable は全部選んでから入れて置きかえる
        self.call(
            window_title,
            "Runtime.evaluate",
            json!({
                "expression": "(() => { const e = document.activeElement; if (!e) return; \
                    if ('value' in e) { e.select ? e.select() : (e.value = ''); } \
                    else if (e.isContentEditable) { document.execCommand('selectAll'); } })()"
            }),
        )?;
        self.call(window_title, "Input.insertText", json!({ "text": text })).map(|_| ())
    }

    /// Enter を押す
    pub fn enter(&mut self, window_title: &str) -> Result<(), String> {
        let key = json!({ "key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13 });
        let mut down = key.clone();
        down["type"] = json!("keyDown");
        down["text"] = json!("\r");
        let mut up = key;
        up["type"] = json!("keyUp");
        self.call(window_title, "Input.dispatchKeyEvent", down)?;
        self.call(window_title, "Input.dispatchKeyEvent", up).map(|_| ())
    }

    /// ページの真ん中でホイールを回す（画面の 8 割ぶん）
    pub fn scroll(&mut self, window_title: &str, down: bool) -> Result<(), String> {
        let view = self.viewport(window_title)?;
        let delta = view.height * 0.8 * if down { 1.0 } else { -1.0 };
        self.call(
            window_title,
            "Input.dispatchMouseEvent",
            json!({ "type": "mouseWheel", "x": view.width / 2.0, "y": view.height / 2.0, "deltaX": 0, "deltaY": delta }),
        )
        .map(|_| ())
    }

    /// アドレスバーに入れたのと同じように、URL を開くか、言葉で検索する
    pub fn open(&mut self, window_title: &str, text: &str) -> Result<(), String> {
        let url = address(text);
        let result = self.call(window_title, "Page.navigate", json!({ "url": url }))?;
        // 開けなかったときも、Chrome は答え（errorText）を返すだけなので、ここでことわる
        match result["errorText"].as_str().filter(|e| !e.is_empty()) {
            Some(error) => Err(format!("{url} を開けなかった（{error}）")),
            None => Ok(()),
        }
    }

    /// いまのタブを前に出す（使う人が引き取るとき）
    pub fn bring_to_front(&mut self, window_title: &str) -> Result<(), String> {
        if let Some(tab) = self.tab {
            // ふだんの Chrome は、タブを選んでウィンドウも前に出す
            return crate::extension::call("front", json!({ "tabId": tab })).map(|_| ());
        }
        self.call(window_title, "Page.bringToFront", json!({})).map(|_| ())
    }

    /// いまのページの画面（JPEG を base64 にしたもの）。`scale` で小さくする
    pub fn screenshot(&mut self, window_title: &str, scale: f64) -> Result<String, String> {
        let view = self.viewport(window_title)?;
        let result = self.call(
            window_title,
            "Page.captureScreenshot",
            json!({
                "format": "jpeg",
                "quality": 55,
                "optimizeForSpeed": true,
                "clip": { "x": 0, "y": 0, "width": view.width, "height": view.height, "scale": scale },
            }),
        )?;
        result["data"].as_str().map(str::to_string).ok_or("画面を撮れなかった".into())
    }

    /// いま前に出ているタブにつなぐ（つないでいるタブが前のままなら、そのまま）
    fn attach(&mut self, window_title: &str) -> Result<(), String> {
        let pages: Vec<Value> = self
            .get("/json/list")?
            .as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|t| t["type"] == "page")
            .collect();
        let front = pick(&pages, window_title).ok_or("どの Chrome のタブを操作するか決められなかった。read_screen で読み直して")?;
        let id = front["id"].as_str().unwrap_or("").to_string();
        if self.page.as_ref().is_some_and(|(now, _)| *now == id) {
            return Ok(());
        }
        let url = front["webSocketDebuggerUrl"].as_str().ok_or("タブにつなぐ先がない")?;
        let stream = TcpStream::connect(("127.0.0.1", self.port)).map_err(|e| e.to_string())?;
        // あいさつ（handshake）は待ち切りなしで済ませ、そのあと読むのに待ち切りを付ける（`call` で時間切れを見るため）
        stream.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
        let (socket, _) = tungstenite::client(url, stream).map_err(|e| format!("タブにつなげなかった: {e}"))?;
        socket
            .get_ref()
            .set_read_timeout(Some(Duration::from_millis(500)))
            .map_err(|e| e.to_string())?;
        self.page = Some((id, socket));
        Ok(())
    }

    /// DevTools の HTTP の口から JSON を読む
    fn get(&self, path: &str) -> Result<Value, String> {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).map_err(|e| format!("Chrome につなげなかった: {e}"))?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).map_err(|e| e.to_string())?;
        write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", self.port)
            .map_err(|e| e.to_string())?;
        // Chrome は答えのあともつないだままにすることがあるので、Content-Length ぶん読んだら終える
        let mut raw = Vec::new();
        let mut chunk = [0u8; 16 * 1024];
        loop {
            let read = match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if raw.is_empty() => return Err(format!("Chrome が答えなかった: {e}")),
                Err(_) => break,
            };
            raw.extend_from_slice(&chunk[..read]);
            if complete(&raw) {
                break;
            }
        }
        let text = String::from_utf8_lossy(&raw);
        let (head, body) = text.split_once("\r\n\r\n").ok_or("Chrome の答えが読めない")?;
        let body = if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
            unchunk(body)
        } else {
            body.to_string()
        };
        serde_json::from_str(&body).map_err(|e| format!("Chrome の答えが読めない: {e}"))
    }
}

/// タブの一覧から、ウィンドウのタイトル（「ページのタイトル - Google Chrome」）に合うものを選ぶ。
/// 合うものがなければ、タブが1つだけのときはそれ。いくつもあってどれか決められないときは None（別のタブを操作しないように）
fn pick<'a>(pages: &'a [Value], window_title: &str) -> Option<&'a Value> {
    pages
        .iter()
        .filter(|p| p["title"].as_str().is_some_and(|t| !t.is_empty() && window_title.starts_with(t)))
        // 「Google」と「Google 検索」のように、前が同じタイトルがあれば、長いほう
        .max_by_key(|p| p["title"].as_str().map_or(0, str::len))
        .or(match pages {
            [only] => Some(only),
            _ => None,
        })
}

/// アドレスバーに入れた文字を、開く URL にする。URL らしくなければ Google で検索する
pub fn address(text: &str) -> String {
    let text = text.trim();
    let has_scheme = text.contains("://") || text.starts_with("about:") || text.starts_with("chrome:");
    if has_scheme {
        return text.to_string();
    }
    let looks_like_host = !text.contains(char::is_whitespace)
        && text.contains('.')
        && !text.starts_with('.')
        && !text.ends_with('.');
    if looks_like_host {
        return format!("https://{text}");
    }
    let mut query = String::new();
    for byte in text.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => query.push(*byte as char),
            b' ' => query.push('+'),
            _ => query.push_str(&format!("%{byte:02X}")),
        }
    }
    format!("https://www.google.com/search?q={query}")
}

/// HTTP の答えを読みきったか（Content-Length ぶんの本文か、chunked の終わりが来たか）
fn complete(raw: &[u8]) -> bool {
    let text = String::from_utf8_lossy(raw);
    let Some((head, body)) = text.split_once("\r\n\r\n") else { return false };
    let head = head.to_ascii_lowercase();
    if let Some(length) = head
        .lines()
        .find_map(|l| l.strip_prefix("content-length:").and_then(|n| n.trim().parse::<usize>().ok()))
    {
        let body_start = text.find("\r\n\r\n").map_or(0, |i| i + 4);
        return raw.len() >= body_start + length;
    }
    head.contains("transfer-encoding: chunked") && body.ends_with("0\r\n\r\n")
}

/// HTTP の chunked の本文をつなげる
fn unchunk(body: &str) -> String {
    let mut out = String::new();
    let mut rest = body;
    while let Some((size, after)) = rest.split_once("\r\n") {
        let Ok(size) = usize::from_str_radix(size.trim(), 16) else { break };
        if size == 0 || after.len() < size {
            break;
        }
        out.push_str(&after[..size]);
        rest = after[size..].trim_start_matches("\r\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_addresses() {
        assert_eq!(address("example.com"), "https://example.com");
        assert_eq!(address("https://example.com/a b"), "https://example.com/a b");
        assert_eq!(address("明日の天気"), "https://www.google.com/search?q=%E6%98%8E%E6%97%A5%E3%81%AE%E5%A4%A9%E6%B0%97");
        assert_eq!(address("tokyo weather"), "https://www.google.com/search?q=tokyo+weather");
    }

    #[test]
    fn picks_the_front_tab() {
        let pages = vec![
            json!({ "id": "a", "title": "Google" }),
            json!({ "id": "b", "title": "Google 検索 - 天気" }),
        ];
        assert_eq!(pick(&pages, "Google 検索 - 天気 - Google Chrome").unwrap()["id"], "b");
        // どのタブか決められなければ、別のタブを操作しない
        assert!(pick(&pages, "知らないページ - Google Chrome").is_none());
        // タブが1つだけなら、それ
        assert_eq!(pick(&pages[..1], "知らないページ - Google Chrome").unwrap()["id"], "a");
    }

    /// 入っている Chromium を開いて、本当に押す・打つ・Enter・スクロール・撮るができるか（`cargo test -- --ignored`）
    #[test]
    #[ignore]
    fn drives_a_real_chrome() {
        let exe = std::env::var("NEMU_TEST_CHROME").unwrap_or("/opt/pw-browsers/chromium".into());
        let exe = if Path::new(&exe).is_dir() {
            std::fs::read_dir(&exe)
                .unwrap()
                .flatten()
                .map(|e| e.path().join("chrome-linux/chrome"))
                .find(|p| p.exists())
                .unwrap()
        } else {
            exe.into()
        };
        let profile = std::env::temp_dir().join(format!("nemu-cdp-test-{}", std::process::id()));
        let page = "data:text/html,<title>Test</title><input id=q><button id=b onclick=\"document.title='clicked:'+q.value\" \
            style='position:absolute;left:10px;top:60px;width:100px;height:40px'>go</button>\
            <form onsubmit=\"document.title='sent:'+q.value;return false\"></form><div style='height:5000px'></div>";
        let mut child = std::process::Command::new(exe)
            .arg(format!("--user-data-dir={}", profile.display()))
            .args(["--headless=new", "--no-sandbox", "--remote-debugging-port=0", "--window-size=800,600", page])
            .spawn()
            .unwrap();
        let result = (|| -> Result<(), String> {
            let mut cdp = Cdp::connect(&profile)?;
            std::thread::sleep(Duration::from_millis(800));
            let title = |cdp: &mut Cdp| -> Result<String, String> {
                let r = cdp.call("", "Runtime.evaluate", json!({ "expression": "document.title", "returnByValue": true }))?;
                Ok(r["result"]["value"].as_str().unwrap_or("").to_string())
            };
            cdp.click("", 20.0, 18.0)?; // input にフォーカス（左上）
            cdp.replace_text("", "こんにちは")?;
            cdp.click("", 60.0, 80.0)?; // ボタン
            std::thread::sleep(Duration::from_millis(200));
            assert_eq!(title(&mut cdp)?, "clicked:こんにちは");
            cdp.scroll("", true)?;
            std::thread::sleep(Duration::from_millis(300));
            let r = cdp.call("", "Runtime.evaluate", json!({ "expression": "scrollY", "returnByValue": true }))?;
            assert!(r["result"]["value"].as_f64().unwrap_or(0.0) > 100.0, "{r}");
            let shot = cdp.screenshot("", 0.3)?;
            assert!(shot.len() > 1000);
            cdp.open("", "about:blank")?;
            Ok(())
        })();
        let _ = child.kill();
        let _ = child.wait();
        let _ = std::fs::remove_dir_all(&profile);
        result.unwrap();
    }
}
