//! 同期サーバー（server/src/index.ts）の API を呼ぶ。同期のスレッドから呼ぶので、待つ形（ureq）

use std::time::Duration;

use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};

use super::engine::{Page, Put, Remote};

/// 1 回の呼び出しを待つ長さ（写真を送るので長め）
const TIMEOUT: Duration = Duration::from_secs(60);
/// 受け取る中身の大きさの上限（サーバーの 1 ファイルの上限と同じ）
const MAX_BODY: u64 = 25 * 1024 * 1024;

pub struct Client {
    base: String,
    token: String,
    agent: ureq::Agent,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Joined {
    pub token: String,
    pub user: UserInfo,
    pub device: DeviceInfo,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UserInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub main_device: Option<String>,
}

#[derive(Debug, Clone, Deserialize, serde::Serialize)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub last_seen: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Me {
    pub user: UserInfo,
    pub devices: Vec<DeviceInfo>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Code {
    pub code: String,
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().timeout_global(Some(TIMEOUT)).http_status_as_error(false).build().into()
}

/// サーバーの URL を整える。https のほか、手元で試すときの http://localhost・127.0.0.1 だけ通す
pub fn normalize_url(url: &str) -> Result<String, String> {
    let url = url.trim().trim_end_matches('/');
    let local = ["http://localhost", "http://127.0.0.1"].iter().any(|p| url.starts_with(p));
    if !(url.starts_with("https://") || local) || url.contains(char::is_whitespace) || url.len() < 10 {
        return Err("サーバーの URL は https:// から書いてね".into());
    }
    Ok(url.to_string())
}

/// 招待コード（または、ほかの端末で作ったつなぐコード）で、この端末のトークンをもらう
pub fn join(url: &str, code: &str, device: &str) -> Result<Joined, String> {
    let response = agent()
        .post(&format!("{url}/v1/join"))
        .header("content-type", "application/json")
        .send(json!({ "code": code, "device": device }).to_string().as_bytes())
        .map_err(net_error)?;
    read_json(response)
}

impl Client {
    pub fn new(base: &str, token: &str) -> Client {
        Client { base: base.to_string(), token: token.to_string(), agent: agent() }
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }

    fn auth(&self) -> String {
        format!("Bearer {}", self.token)
    }

    pub fn me(&self) -> Result<Me, String> {
        read_json(self.agent.get(&self.url("/v1/me")).header("authorization", &self.auth()).call().map_err(net_error)?)
    }

    pub fn pair(&self) -> Result<Code, String> {
        read_json(self.agent.post(&self.url("/v1/pair")).header("authorization", &self.auth()).send_empty().map_err(net_error)?)
    }

    pub fn set_main(&self) -> Result<(), String> {
        let response = self.agent.put(&self.url("/v1/main")).header("authorization", &self.auth()).send_empty().map_err(net_error)?;
        read_json::<Value>(response).map(|_| ())
    }

    pub fn revoke(&self, device: &str) -> Result<(), String> {
        let url = self.url(&format!("/v1/devices/{}", encode(device)));
        let response = self.agent.delete(&url).header("authorization", &self.auth()).call().map_err(net_error)?;
        read_json::<Value>(response).map(|_| ())
    }

    fn file_url(&self, path: &str) -> String {
        self.url(&format!("/v1/files?path={}", encode(path)))
    }
}

impl Remote for Client {
    fn changes(&self, after: i64) -> Result<Page, String> {
        let url = self.url(&format!("/v1/changes?after={after}"));
        read_json(self.agent.get(&url).header("authorization", &self.auth()).call().map_err(net_error)?)
    }

    fn get(&self, path: &str) -> Result<Vec<u8>, String> {
        let mut response = self.agent.get(&self.file_url(path)).header("authorization", &self.auth()).call().map_err(net_error)?;
        if !response.status().is_success() {
            return Err(server_error(response));
        }
        response.body_mut().with_config().limit(MAX_BODY).read_to_vec().map_err(net_error)
    }

    fn put(&self, path: &str, base: &str, body: &[u8]) -> Result<Put, String> {
        let response = self
            .agent
            .put(&self.file_url(path))
            .header("authorization", &self.auth())
            .header("if-match", base)
            .header("content-type", "application/octet-stream")
            .send(body)
            .map_err(net_error)?;
        written(response)
    }

    fn delete(&self, path: &str, base: &str) -> Result<Put, String> {
        let response = self
            .agent
            .delete(&self.file_url(path))
            .header("authorization", &self.auth())
            .header("if-match", base)
            .call()
            .map_err(net_error)?;
        written(response)
    }
}

fn written(response: ureq::http::Response<ureq::Body>) -> Result<Put, String> {
    if response.status().as_u16() == 409 {
        return Ok(Put::Conflict);
    }
    #[derive(Deserialize)]
    struct Done {
        hash: String,
    }
    read_json::<Done>(response).map(|d| Put::Done(d.hash))
}

fn read_json<T: DeserializeOwned>(mut response: ureq::http::Response<ureq::Body>) -> Result<T, String> {
    if !response.status().is_success() {
        return Err(server_error(response));
    }
    let bytes = response.body_mut().with_config().limit(MAX_BODY).read_to_vec().map_err(net_error)?;
    serde_json::from_slice(&bytes).map_err(|e| format!("サーバーの返事が読めなかった: {e}"))
}

/// サーバーが断ったとき：返事の error の文（サーバーは日本語で返す）
fn server_error(mut response: ureq::http::Response<ureq::Body>) -> String {
    let status = response.status().as_u16();
    let text = response.body_mut().with_config().limit(64 * 1024).read_to_string().unwrap_or_default();
    let message = serde_json::from_str::<Value>(&text)
        .ok()
        .and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_else(|| "サーバーが断った".to_string());
    format!("{message}（{status}）")
}

fn net_error(e: ureq::Error) -> String {
    format!("サーバーにつながらなかった: {e}")
}

/// URL の ? のあとに入れるために、英数字と - _ . ~ / のほかを %XX にする
fn encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(byte as char),
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_must_be_https_except_on_this_pc() {
        assert_eq!(normalize_url(" https://nemu-sync.example.workers.dev/ ").unwrap(), "https://nemu-sync.example.workers.dev");
        assert!(normalize_url("http://127.0.0.1:8787").is_ok());
        assert!(normalize_url("http://example.com").is_err());
        assert!(normalize_url("nemu-sync.example.workers.dev").is_err());
    }

    #[test]
    fn paths_are_encoded_for_the_query() {
        assert_eq!(encode("photos/ネム 1.png"), "photos/%E3%83%8D%E3%83%A0%201.png");
    }

    /// 手元のサーバー（server/ で npm run dev）に本当につないで、2 台分の同期を回す。
    /// `NEMU_SYNC_TEST_URL=http://127.0.0.1:8787 NEMU_SYNC_TEST_ADMIN=... cargo test sync -- --ignored`
    #[test]
    #[ignore]
    fn against_a_local_server() {
        use super::super::engine::{sync_once, Layout, Options, State};
        let url = std::env::var("NEMU_SYNC_TEST_URL").expect("NEMU_SYNC_TEST_URL");
        let admin = std::env::var("NEMU_SYNC_TEST_ADMIN").expect("NEMU_SYNC_TEST_ADMIN");
        let invite: Code = read_json(
            agent()
                .post(&format!("{url}/v1/invites"))
                .header("authorization", &format!("Bearer {admin}"))
                .header("content-type", "application/json")
                .send(br#"{"name":"test"}"#.as_slice())
                .unwrap(),
        )
        .unwrap();
        let desk = join(&url, &invite.code, "デスクトップ").unwrap();
        let desk_client = Client::new(&url, &desk.token);
        let pair = desk_client.pair().unwrap();
        let note = join(&url, &pair.code, "ノート").unwrap();
        assert_eq!(desk.user.id, note.user.id);
        let note_client = Client::new(&url, &note.token);

        let dir = std::env::temp_dir().join(format!("nemu-sync-live-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let layout = |name: &str| Layout { root: dir.join(name).join("NEMU"), app_data: dir.join(name).join("app") };
        let (desk_layout, note_layout) = (layout("desk"), layout("note"));
        std::fs::create_dir_all(desk_layout.root.join("photos")).unwrap();
        std::fs::write(desk_layout.root.join("MEMORY.md"), "# 長期記憶\n- 好き：ラーメン\n").unwrap();
        std::fs::write(desk_layout.root.join("photos").join("ネム 1.png"), [137u8, 80, 78, 71, 0, 1, 2]).unwrap();
        let lock = || -> Box<dyn std::any::Any> { Box::new(()) };
        let options = Options { is_main: true, skip_bad: false };
        let (mut desk_state, mut note_state) = (State::default(), State::default());
        let sent = sync_once(&desk_layout, &mut desk_state, &desk_client, options, &lock).unwrap();
        assert_eq!(sent.pushed, 2);
        let got = sync_once(&note_layout, &mut note_state, &note_client, Options { is_main: false, skip_bad: false }, &lock).unwrap();
        assert_eq!(got.pulled, 2);
        assert_eq!(std::fs::read_to_string(note_layout.root.join("MEMORY.md")).unwrap(), "# 長期記憶\n- 好き：ラーメン\n");
        assert_eq!(std::fs::read(note_layout.root.join("photos").join("ネム 1.png")).unwrap(), [137u8, 80, 78, 71, 0, 1, 2]);

        // 2 台で同時に長期記憶へ書く
        std::fs::write(desk_layout.root.join("MEMORY.md"), "# 長期記憶\n- 好き：ラーメン\n- デスクトップで：犬\n").unwrap();
        std::fs::write(note_layout.root.join("MEMORY.md"), "# 長期記憶\n- 好き：ラーメン\n- ノートで：猫\n").unwrap();
        sync_once(&desk_layout, &mut desk_state, &desk_client, options, &lock).unwrap();
        let merged = sync_once(&note_layout, &mut note_state, &note_client, Options { is_main: false, skip_bad: false }, &lock).unwrap();
        assert_eq!(merged.merged, 1);
        sync_once(&desk_layout, &mut desk_state, &desk_client, options, &lock).unwrap();
        let a = std::fs::read_to_string(desk_layout.root.join("MEMORY.md")).unwrap();
        let b = std::fs::read_to_string(note_layout.root.join("MEMORY.md")).unwrap();
        assert_eq!(a, b);
        assert!(a.contains("犬") && a.contains("猫"), "{a}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
