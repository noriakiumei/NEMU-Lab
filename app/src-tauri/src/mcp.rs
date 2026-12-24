//! NEMU. の中の MCP サーバー（`hand.rs` の手の道具と、`memory/` の記憶の道具）を立てる共通の部分（外部監査⑰）。
//! どちらも rmcp の Streamable HTTP を axum で出す。`127.0.0.1` だけで待ち、URL に毎回ちがう文字を入れて、
//! ほかのアプリから当てずっぽうでつながれないようにする。

use std::sync::Arc;

use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use rmcp::ServerHandler;

/// MCP サーバーを立てて、つなぐ URL を返す。`name` はエラーの文に入れる名前（「記憶のサーバー」など）。
/// どのスレッドから呼んでもよい（tokio の中から呼んでも止まらないように、待ち受けはふつうのソケットで先に作る）
pub fn serve<S>(name: &str, server: S) -> Result<String, String>
where
    S: ServerHandler + Clone + Send + Sync + 'static,
{
    let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e| format!("{name}を立てられなかった: {e}"))?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let path = format!("/mcp-{}", secret());
    let url = format!("http://127.0.0.1:{port}{path}");
    let name = name.to_string();
    tauri::async_runtime::spawn(async move {
        let listener = match tokio::net::TcpListener::from_std(listener) {
            Ok(listener) => listener,
            Err(e) => return eprintln!("{name}を立てられなかった: {e}"),
        };
        let service = StreamableHttpService::new(
            move || Ok(server.clone()),
            Arc::new(LocalSessionManager::default()),
            StreamableHttpServerConfig::default(),
        );
        let router = axum::Router::new().nest_service(&path, service);
        if let Err(e) = axum::serve(listener, router).await {
            eprintln!("{name}が止まった: {e}");
        }
    });
    Ok(url)
}

/// URL に入れる、毎回ちがう文字
fn secret() -> String {
    use std::hash::{BuildHasher, Hasher};
    let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
    hasher.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0),
    );
    format!("{:016x}", hasher.finish())
}
