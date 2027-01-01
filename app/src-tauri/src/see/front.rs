//! 使っているウィンドウを、見分け（`except.rs`）に要る分だけ読む。画像を撮るのは `picture` だけ。読んだものは、ファイルにもログにも残さない。

use super::except::{Front, Tab};

/// ウィンドウ 1 つ。番号が使い回されることがあるので、持ち主と題名も合わせて、同じかを見る
#[derive(Debug, Clone, PartialEq)]
pub struct Window {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
}

/// 使っているウィンドウと、そのときのタブ
#[derive(Debug, Clone, PartialEq)]
pub struct Seat {
    pub window: Window,
    pub exe: String,
    pub tab: Option<Tab>,
}

/// 拡張の答え（`background.js` の `focused`）を読む。欄が欠けていれば、確かめられなかったことにする
pub fn tab(answer: &serde_json::Value) -> Option<Tab> {
    Some(Tab {
        id: answer["id"].as_i64()?,
        window: answer["windowId"].as_i64()?,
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
    check(&sit(before))
}

/// いま前にあるウィンドウ。なければ・NEMU. のものなら None
#[cfg(windows)]
pub fn window() -> Option<Window> {
    win::front().filter(|w| w.pid != std::process::id())
}

/// 前にあるウィンドウの、アプリとタブを読む。
/// 拡張は Chrome だけ。ほかのブラウザは、確かめられないので見せない（`except.rs`）。
/// シークレットウィンドウを前にしているときは、拡張はふつうのウィンドウを「使っている」と答えない
#[cfg(windows)]
pub fn sit(window: Window) -> Seat {
    let exe = crate::screen::process_name(window.pid);
    let tab = (is_chrome(&exe) && crate::extension::connected())
        .then(|| crate::extension::call("focused", serde_json::json!({})).ok().as_ref().and_then(tab))
        .flatten()
        // 聞いているあいだに別のウィンドウに替わっていたら、どちらのタブか分からない
        .filter(|_| win::front().as_ref() == Some(&window));
    Seat { window, exe, tab }
}

pub fn is_chrome(exe: &str) -> bool {
    exe.eq_ignore_ascii_case("chrome.exe")
}

/// 前に見たタブが、いまも同じウィンドウに出ていれば、いまの題名と場所
#[cfg(windows)]
fn shown_tab(old: &Tab) -> Option<Tab> {
    crate::extension::call("shown_tab", serde_json::json!({ "tabId": old.id })).ok().as_ref().and_then(tab).filter(|now| now.window == old.window)
}

/// NEMU. を前にしているあいだに頼まれたとき：NEMU. のすぐ後ろのウィンドウ。覚えていた `seat` と同じウィンドウなら、
/// 題名とページを読み直す（曲名などで変わるため）。違うウィンドウなら（覚える前に替えた）、ブラウザのタブは確かめられない
#[cfg(windows)]
pub fn behind(seat: Option<&Seat>) -> Option<Seat> {
    let window = win::behind()?;
    let known = seat.filter(|seat| (seat.window.hwnd, seat.window.pid) == (window.hwnd, window.pid));
    Some(match known {
        Some(seat) => Seat { window, exe: seat.exe.clone(), tab: seat.tab.as_ref().and_then(shown_tab) },
        None => Seat { exe: crate::screen::process_name(window.pid), window, tab: None },
    })
}

#[cfg(not(windows))]
pub fn behind(_: Option<&Seat>) -> Option<Seat> {
    None
}

/// `sit` で読んだウィンドウが、いまもそのままかを確かめ、パスワードの欄を調べる。NEMU. の後ろにあってもよい。
/// 題名が同じまま、ページだけが替わることもあるので、タブと場所も、調べる前と後で比べる
#[cfg(windows)]
pub fn check(seat: &Seat) -> Front {
    let same = || {
        win::open(&seat.window)
            && seat.tab.as_ref().is_none_or(|old| shown_tab(old).as_ref() == Some(old))
    };
    if !same() {
        return Front::default();
    }
    let password = win::password(seat.window.hwnd, is_chrome(&seat.exe));
    if !same() {
        return Front::default();
    }
    Front { exe: seat.exe.clone(), title: seat.window.title.clone(), own: false, tab: seat.tab.clone(), password }
}

/// ウィンドウの画像（JPEG）。そのウィンドウだけを撮るので、重なったほかのウィンドウや通知は写らない。
/// ブラウザは、ほかのタブの題名が写らないように、ページの所だけに切り取る。切り取れなければ撮らない
#[cfg(windows)]
pub fn picture(seat: &Seat) -> Result<Vec<u8>, ()> {
    // 撮る前と後で、ウィンドウとページの場所が同じか。全画面をやめたときなどに、古い場所で切り取ると、タブの列が写る
    let place = || {
        let area = if is_chrome(&seat.exe) { Some(win::page_area(seat.window.hwnd, &seat.tab.as_ref()?.title)?) } else { None };
        Some((win::frame(seat.window.hwnd)?, area))
    };
    let before = place().ok_or(())?;
    let picture = crate::screen::window_picture(seat.window.hwnd, before.1).map_err(|_| ())?;
    (place() == Some(before)).then_some(picture).ok_or(())
}

/// 開いている Chrome のウィンドウ全部（最小化したもの・別の仮想デスクトップのものも）の、持ち主と題名。全部を見られなければ None
#[cfg(windows)]
pub fn chromes() -> Option<Vec<(u32, String)>> {
    Some(win::all()?.into_iter().filter(|w| is_chrome(&crate::screen::process_name(w.pid))).map(|w| (w.pid, w.title)).collect())
}

#[cfg(not(windows))]
pub fn chromes() -> Option<Vec<(u32, String)>> {
    None
}

#[cfg(not(windows))]
pub fn window() -> Option<Window> {
    None
}

#[cfg(not(windows))]
pub fn sit(window: Window) -> Seat {
    Seat { window, exe: String::new(), tab: None }
}

#[cfg(not(windows))]
pub fn check(_: &Seat) -> Front {
    Front::default()
}

#[cfg(not(windows))]
pub fn picture(_: &Seat) -> Result<Vec<u8>, ()> {
    Err(())
}

#[cfg(windows)]
mod win {
    use uiautomation::types::{TreeScope, UIProperty};
    use uiautomation::variants::Variant;
    use uiautomation::UIAutomation;
    use super::Window;
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumChildWindows, EnumWindows, GetClassNameW, GetForegroundWindow, GetTopWindow, GetWindow, GetWindowLongW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsHungAppWindow, IsIconic, IsWindowVisible, GWL_EXSTYLE, GW_HWNDNEXT, WS_EX_TOOLWINDOW, WS_EX_TOPMOST};

    pub fn front() -> Option<Window> {
        // SAFETY: いま前にあるウィンドウの番号・持ち主・題名を読むだけ。ウィンドウがなくなっていれば 0 が返る
        unsafe {
            let hwnd = GetForegroundWindow();
            read(hwnd)
        }
    }

    /// NEMU. のウィンドウの後ろで、いちばん手前にある、ふつうのウィンドウ。
    /// いつも手前に出しておくウィンドウ（小さく出した動画など）は、使っていたとは限らないので数えない
    pub fn behind() -> Option<Window> {
        // SAFETY: ウィンドウを重なりの順に見て、様子を読むだけ
        unsafe {
            let mut hwnd = GetTopWindow(None).ok()?;
            loop {
                let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
                let usual = style & (WS_EX_TOOLWINDOW.0 | WS_EX_TOPMOST.0) == 0 && IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() && !cloaked(hwnd);
                if usual {
                    if let Some(window) = read(hwnd).filter(|w| w.pid != std::process::id() && !w.title.is_empty()) {
                        return Some(window);
                    }
                }
                hwnd = GetWindow(hwnd, GW_HWNDNEXT).ok()?;
            }
        }
    }

    /// 題名のある、ふつうのブラウザの仕組みのウィンドウ全部
    pub fn all() -> Option<Vec<Window>> {
        unsafe extern "system" fn each(hwnd: HWND, found: LPARAM) -> BOOL {
            // SAFETY: ウィンドウの様子を読むだけ。`found` は、下で渡した一覧を指し、`EnumWindows` が返るまで生きている
            unsafe {
                if IsWindowVisible(hwnd).as_bool() && draws_pages(hwnd) {
                    (*(found.0 as *mut Vec<Window>)).extend(read(hwnd).filter(|w| !w.title.is_empty()));
                }
            }
            BOOL::from(true)
        }
        let mut found = Vec::new();
        // SAFETY: ウィンドウを順に見るだけ。`found` は、この呼び出しのあいだ生きている
        unsafe { EnumWindows(Some(each), LPARAM(&mut found as *mut Vec<Window> as isize)) }.ok()?;
        Some(found)
    }

    /// 見えているように答えるが、実際には出ていないウィンドウか（別の仮想デスクトップ・止まっているストアのアプリ）
    fn cloaked(hwnd: HWND) -> bool {
        use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
        let mut cloaked = 0u32;
        // SAFETY: 4 バイトの値を 1 つ受け取るだけ
        unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), 4) }.is_ok() && cloaked != 0
    }

    /// まだ開いていて、見えていて（最小化していない）、固まっていず、題名も同じか
    pub fn open(window: &Window) -> bool {
        let hwnd = HWND(window.hwnd as _);
        // SAFETY: ウィンドウの様子を読むだけ
        unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() && !IsHungAppWindow(hwnd).as_bool() && read(hwnd).as_ref() == Some(window) }
    }

    /// ウィンドウの四角（左, 上, 右, 下）
    pub fn frame(hwnd: isize) -> Option<[i32; 4]> {
        let mut rect = windows::Win32::Foundation::RECT::default();
        // SAFETY: ウィンドウの四角を受け取るだけ
        unsafe { GetWindowRect(HWND(hwnd as _), &mut rect) }.ok()?;
        Some([rect.left, rect.top, rect.right, rect.bottom])
    }

    /// 題名が `title` のページが見えている所（画面の本当の画素で。左, 上, 右, 下）。
    /// 横のパネルなど、ほかのページのものを取らないように、題名で選ぶ。1 つに決まらなければ None
    pub fn page_area(hwnd: isize, title: &str) -> Option<[i32; 4]> {
        let automation = UIAutomation::new().ok()?;
        let window = automation.element_from_handle(HWND(hwnd as _).into()).ok()?;
        let document = automation.create_property_condition(UIProperty::ControlType, Variant::from(uiautomation::types::ControlType::Document as i32), None).ok()?;
        let documents = window.find_all(TreeScope::Descendants, &document).ok()?;
        let mut named = documents.iter().filter(|d| d.get_name().is_ok_and(|name| name.trim() == title.trim()));
        let (page, None) = (named.next()?, named.next()) else { return None };
        let area = page.get_bounding_rectangle().ok()?;
        Some([area.get_left(), area.get_top(), area.get_right(), area.get_bottom()])
    }

    /// # Safety
    /// `hwnd` は、どんな値でもよい（ウィンドウがなければ None）
    unsafe fn read(hwnd: HWND) -> Option<Window> {
        // SAFETY: 番号・持ち主・題名を読むだけ
        unsafe {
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

    /// ブラウザの仕組みで描いたウィンドウか
    fn draws_pages(hwnd: HWND) -> bool {
        let mut name = [0u16; 64];
        // SAFETY: ウィンドウの種類の名前を読むだけ
        let length = unsafe { GetClassNameW(hwnd, &mut name) }.max(0) as usize;
        let name = String::from_utf16_lossy(&name[..length]);
        ["Chrome_", "MozillaWindowClass", "Internet Explorer_Server"].iter().any(|start| name.starts_with(start))
    }

    /// ウィンドウか、その中（WebView2 などを埋めたアプリ）に、ブラウザの仕組みで描いた所があるか
    fn has_pages(hwnd: HWND) -> bool {
        unsafe extern "system" fn child(hwnd: HWND, found: LPARAM) -> BOOL {
            let pages = draws_pages(hwnd);
            if pages {
                // SAFETY: 下で渡した `found` を指す。`EnumChildWindows` が返るまで生きている
                unsafe { *(found.0 as *mut bool) = true };
            }
            BOOL::from(!pages)
        }
        let mut found = draws_pages(hwnd);
        if !found {
            // SAFETY: 中のウィンドウを順に見るだけ。`found` は、この呼び出しのあいだ生きている
            let _ = unsafe { EnumChildWindows(Some(hwnd), Some(child), LPARAM(&mut found as *mut bool as isize)) };
        }
        found
    }

    /// パスワードの欄が見えているか。確かめられなければ None。
    /// Web のページと、Chrome の仕組みで動くアプリ（Electron・WebView2 など）は、中身がまだ読めないとき、確かめられなかったことにする
    pub fn password(hwnd: isize, page: bool) -> Option<bool> {
        let hwnd = HWND(hwnd as _);
        let automation = UIAutomation::new().ok()?;
        let window = automation.element_from_handle(hwnd.into()).ok()?;
        let is = |property, value: Variant| automation.create_property_condition(property, value, None).ok();
        if page || has_pages(hwnd) {
            let document = is(UIProperty::ControlType, Variant::from(uiautomation::types::ControlType::Document as i32))?;
            let document = window.find_first(TreeScope::Descendants, &document).ok()?;
            document.find_first(TreeScope::Children, &automation.create_true_condition().ok()?).ok()?;
        }
        let field = automation.create_and_condition(is(UIProperty::IsPassword, Variant::from(true))?, is(UIProperty::IsOffscreen, Variant::from(false))?).ok()?;
        // 「ない」と「読めなかった」を分けたいので、1 つ探すのではなく、全部探して数を見る
        window.find_all(TreeScope::Subtree, &field).ok().map(|found| !found.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_answer_with_missing_parts_confirms_nothing() {
        let full = json!({ "id": 3, "windowId": 1, "url": "https://example.com/", "title": "例", "incognito": false });
        assert_eq!(tab(&full), Some(Tab { id: 3, window: 1, url: "https://example.com/".into(), title: "例".into(), incognito: false }));
        for key in ["id", "windowId", "url", "title", "incognito"] {
            let mut part = full.clone();
            part.as_object_mut().unwrap().remove(key);
            assert_eq!(tab(&part), None, "{key}");
        }
        assert_eq!(tab(&json!(null)), None);
    }
}
