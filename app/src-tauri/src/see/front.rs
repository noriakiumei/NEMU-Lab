//! いま前にあるウィンドウを、見分け（`except.rs`）に要る分だけ読む。画像は撮らない。読んだ題名は、残さず、ログにも書かない。

use super::except::Front;
#[cfg(any(windows, test))]
use super::except::Tab;

/// 拡張の答え（`background.js` の `focused`）を読む。欄が欠けていれば、確かめられなかったことにする
#[cfg(any(windows, test))]
fn tab(answer: &serde_json::Value) -> Option<Tab> {
    Some(Tab {
        url: answer["url"].as_str()?.to_string(),
        title: answer["title"].as_str()?.to_string(),
        incognito: answer["incognito"].as_bool()?,
    })
}

/// 読む前と後で、ウィンドウか題名が替わっていたら、何も読めなかったことにする
#[cfg(not(windows))]
pub fn read() -> Front {
    Front::default()
}

#[cfg(windows)]
pub fn read() -> Front {
    let Some(before) = win::front() else { return Front::default() };
    if before.pid == std::process::id() {
        return Front { own: true, ..Default::default() };
    }
    let exe = crate::screen::process_name(before.pid);
    // 拡張は Chrome だけ。ほかのブラウザは、確かめられないので見せない（`except.rs`）。
    // シークレットウィンドウを前にしているときは、拡張はふつうのウィンドウを「使っている」と答えない
    let chrome = exe.eq_ignore_ascii_case("chrome.exe");
    let tab = (chrome && crate::extension::connected())
        .then(|| crate::extension::call("focused", serde_json::json!({})).ok().as_ref().and_then(tab))
        .flatten();
    let password = win::password(before.hwnd, chrome);
    if win::front().as_ref() != Some(&before) {
        return Front::default();
    }
    Front { exe, title: before.title, own: false, tab, password }
}

#[cfg(windows)]
mod win {
    use uiautomation::types::{TreeScope, UIProperty};
    use uiautomation::variants::Variant;
    use uiautomation::UIAutomation;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId};

    #[derive(PartialEq)]
    pub struct Window {
        pub hwnd: isize,
        pub pid: u32,
        pub title: String,
    }

    pub fn front() -> Option<Window> {
        // SAFETY: いま前にあるウィンドウの番号・持ち主・題名を読むだけ。ウィンドウがなくなっていれば 0 が返る
        unsafe {
            let hwnd = GetForegroundWindow();
            if hwnd.is_invalid() {
                return None;
            }
            let mut pid = 0;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            let mut buffer = [0u16; 1024];
            let length = GetWindowTextW(hwnd, &mut buffer).max(0) as usize;
            (pid != 0).then(|| Window { hwnd: hwnd.0 as isize, pid, title: String::from_utf16_lossy(&buffer[..length]).trim().to_string() })
        }
    }

    /// パスワードの欄が見えているか。確かめられなければ None。
    /// `page`：Web のページの中も見る。ページの中身がまだ読めないときは、確かめられなかったことにする
    pub fn password(hwnd: isize, page: bool) -> Option<bool> {
        let automation = UIAutomation::new().ok()?;
        let window = automation.element_from_handle(windows::Win32::Foundation::HWND(hwnd as _).into()).ok()?;
        let is = |property, value: Variant| automation.create_property_condition(property, value, None).ok();
        if page {
            let document = is(UIProperty::ControlType, Variant::from(uiautomation::types::ControlType::Document as i32))?;
            let document = window.find_first(TreeScope::Descendants, &document).ok()?;
            document.find_first(TreeScope::Children, &automation.create_true_condition().ok()?).ok()?;
        }
        let field = automation.create_and_condition(is(UIProperty::IsPassword, Variant::from(true))?, is(UIProperty::IsOffscreen, Variant::from(false))?).ok()?;
        // 「見つからない」も Err で返るので、数で見る。読めなかったときだけ Err になる
        window.find_all(TreeScope::Subtree, &field).ok().map(|found| !found.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_answer_with_missing_parts_confirms_nothing() {
        let full = json!({ "url": "https://example.com/", "title": "例", "incognito": false });
        assert_eq!(tab(&full), Some(Tab { url: "https://example.com/".into(), title: "例".into(), incognito: false }));
        for key in ["url", "title", "incognito"] {
            let mut part = full.clone();
            part.as_object_mut().unwrap().remove(key);
            assert_eq!(tab(&part), None, "{key}");
        }
        assert_eq!(tab(&json!(null)), None);
    }
}
