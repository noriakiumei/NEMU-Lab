//! チャットの返事のリンク（出典など）を押したとき、ふだんのブラウザで開く。
//! アドレスは AI が書いたもの。`ShellExecute` はファイルやプログラムも開けるので、ウェブページだけを通す。

#[tauri::command(async)]
pub fn chat_open_link(url: String) -> Result<(), String> {
    if !is_web(&url) {
        return Err("開けないアドレス".into());
    }
    #[cfg(windows)]
    if !crate::screen::open_page(&url) {
        return Err("ブラウザで開けなかった".into());
    }
    Ok(())
}

/// http(s) のページか。画面（`chat-links.ts`）が `URL` で整えてから渡すので、ASCII だけのはず
fn is_web(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://")) else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    // 「本物のサイト@別のサイト」の形は、行き先を見まちがえるので開かない
    !host.is_empty() && !host.contains('@') && url.bytes().all(|b| b.is_ascii_graphic() && !matches!(b, b'"' | b'<' | b'>' | b'\\'))
}

#[cfg(test)]
mod tests {
    use super::is_web;

    #[test]
    fn only_web_pages_are_opened() {
        for good in ["https://example.com/a?b=1&c=2#d", "http://example.com/", "https://medium.com/@someone/a", "https://ja.wikipedia.org/wiki/%E6%9D%B1"] {
            assert!(is_web(good), "{good}");
        }
        for bad in ["", "https://", "https:///a", "file:///C:/a.exe", "calc.exe", "C:\\a.exe", "javascript:alert(1)", "https://a.example@evil.example/", "https://example.com/\" /x", "https://example.com/a b", "https://example.com\\a"] {
            assert!(!is_web(bad), "{bad}");
        }
    }
}
