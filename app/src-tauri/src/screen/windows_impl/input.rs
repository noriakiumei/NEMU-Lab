//! 本物のマウス・キーボードを使わずに、ウィンドウにクリック・キー・文字の知らせを送る

use uiautomation::patterns::{UIExpandCollapsePattern, UIInvokePattern, UILegacyIAccessiblePattern, UISelectionItemPattern, UITogglePattern};
use uiautomation::{UIAutomation, UIElement};

use crate::screen::Point;
use super::capture::in_pixels;

/// 本物のマウスを使わずに押す。押せたら true。
/// ボタン・リンクは Invoke、チェックは Toggle、一覧の項目は Select、開くものは Expand、どれもなければ既定の操作
pub(super) fn invoke(element: &UIElement) -> bool {
    if let Ok(p) = element.get_pattern::<UIInvokePattern>() {
        if p.invoke().is_ok() {
            return true;
        }
    }
    if let Ok(p) = element.get_pattern::<UITogglePattern>() {
        if p.toggle().is_ok() {
            return true;
        }
    }
    if let Ok(p) = element.get_pattern::<UISelectionItemPattern>() {
        if p.select().is_ok() {
            return true;
        }
    }
    if let Ok(p) = element.get_pattern::<UIExpandCollapsePattern>() {
        if p.expand().is_ok() {
            return true;
        }
    }
    element
        .get_pattern::<UILegacyIAccessiblePattern>()
        .is_ok_and(|p| p.do_default_action().is_ok())
}

/// そのもの（なければ、いちばん近い親）のウィンドウに、Enter のキーの知らせを送る。送れたら true
pub(super) fn post_enter(automation: &UIAutomation, element: &UIElement) -> bool {
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CHAR, WM_KEYDOWN, WM_KEYUP};
    const VK_RETURN: usize = 0x0D;
    let Ok(walker) = automation.get_control_view_walker() else { return false };
    let mut current = element.clone();
    for _ in 0..10 {
        if let Ok(handle) = current.get_native_window_handle() {
            if !handle.is_invalid() {
                let hwnd: HWND = handle.into();
                // lParam：繰り返し 1 回、スキャンコード 0x1C（Enter）
                let down = LPARAM(0x001C_0001);
                let up = LPARAM(0xC01C_0001_u32 as isize);
                return unsafe {
                    PostMessageW(Some(hwnd), WM_KEYDOWN, WPARAM(VK_RETURN), down).is_ok()
                        && PostMessageW(Some(hwnd), WM_CHAR, WPARAM(VK_RETURN), down).is_ok()
                        && PostMessageW(Some(hwnd), WM_KEYUP, WPARAM(VK_RETURN), up).is_ok()
                };
            }
        }
        match walker.get_parent(&current) {
            Ok(parent) => current = parent,
            Err(_) => return false,
        }
    }
    false
}

/// ウィンドウのフォーカスのあるところ（なければウィンドウ）に、キーの知らせを送る。送れたら true
pub(super) fn post_key(window: &UIElement, key: crate::screen::keys::BaseKey) -> bool {
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetGUIThreadInfo, GetWindowThreadProcessId, PostMessageW, GUITHREADINFO, WM_CHAR, WM_KEYDOWN, WM_KEYUP,
    };
    let Ok(handle) = window.get_native_window_handle() else { return false };
    if handle.is_invalid() {
        return false;
    }
    let top: HWND = handle.into();
    let target = unsafe {
        let thread = GetWindowThreadProcessId(top, None);
        let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
        if GetGUIThreadInfo(thread, &mut info).is_ok() && !info.hwndFocus.is_invalid() {
            info.hwndFocus
        } else {
            top
        }
    };
    let down = LPARAM(1);
    let up = LPARAM(0xC000_0001_u32 as isize);
    unsafe {
        match key {
            crate::screen::keys::BaseKey::Char(c) => {
                let mut buf = [0u16; 2];
                c.encode_utf16(&mut buf)
                    .iter()
                    .all(|unit| PostMessageW(Some(target), WM_CHAR, WPARAM(usize::from(*unit)), down).is_ok())
            }
            crate::screen::keys::BaseKey::Named(vk) | crate::screen::keys::BaseKey::Media(vk) => {
                let vk = usize::from(vk);
                // Enter・Tab・Space・BackSpace・Esc は、文字の知らせもいっしょに送る（それで動くアプリが多い）
                let char = matches!(vk, 0x0D | 0x09 | 0x20 | 0x08 | 0x1B);
                PostMessageW(Some(target), WM_KEYDOWN, WPARAM(vk), down).is_ok()
                    && (!char || PostMessageW(Some(target), WM_CHAR, WPARAM(vk), down).is_ok())
                    && PostMessageW(Some(target), WM_KEYUP, WPARAM(vk), up).is_ok()
            }
        }
    }
}

/// SetValue で置きかえてよい中身か（空か、改行のない短い文）
pub(super) fn replaceable(current: &str) -> bool {
    current.is_empty() || (!current.contains(['\n', '\r']) && current.chars().count() <= 100)
}

/// そのもの（なければ、いちばん近い親）のウィンドウに、文字の知らせ（WM_CHAR）を1文字ずつ送る。
/// カーソルの位置に入る。送れたら true
pub(super) fn post_text(automation: &UIAutomation, element: &UIElement, text: &str) -> bool {
    use windows::Win32::Foundation::{LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CHAR};
    let Some(hwnd) = nearest_hwnd(automation, element) else { return false };
    let mut buf = [0u16; 2];
    text.replace("\r\n", "\r").replace('\n', "\r").chars().all(|c| {
        c.encode_utf16(&mut buf)
            .iter()
            .all(|unit| unsafe { PostMessageW(Some(hwnd), WM_CHAR, WPARAM(usize::from(*unit)), LPARAM(1)).is_ok() })
    })
}

/// そのものか、いちばん近い親の、ウィンドウのハンドル
fn nearest_hwnd(automation: &UIAutomation, element: &UIElement) -> Option<windows::Win32::Foundation::HWND> {
    let walker = automation.get_control_view_walker().ok()?;
    let mut current = element.clone();
    for _ in 0..10 {
        if let Ok(handle) = current.get_native_window_handle() {
            if !handle.is_invalid() {
                return Some(handle.into());
            }
        }
        current = walker.get_parent(&current).ok()?;
    }
    None
}

/// 画面の `at` にある、`top` の中のいちばん奥の子ウィンドウに、クリックの知らせを送る。送れたら true
pub(super) fn post_click(top: windows::Win32::Foundation::HWND, at: Point, kind: crate::screen::ClickKind) -> bool {
    in_pixels(|| post_click_in_pixels(top, at, kind))
}

fn post_click_in_pixels(top: windows::Win32::Foundation::HWND, at: Point, kind: crate::screen::ClickKind) -> bool {
    use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::WindowsAndMessaging::{
        ChildWindowFromPointEx, PostMessageW, CWP_SKIPDISABLED, CWP_SKIPINVISIBLE, CWP_SKIPTRANSPARENT, WM_LBUTTONDBLCLK,
        WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE, WM_RBUTTONDOWN, WM_RBUTTONUP,
    };
    const MK_LBUTTON: usize = 0x1;
    const MK_RBUTTON: usize = 0x2;
    let client = |hwnd: HWND| {
        let mut p = POINT { x: at.x, y: at.y };
        let _ = unsafe { ScreenToClient(hwnd, &mut p) };
        p
    };
    let mut target = top;
    for _ in 0..20 {
        let child = unsafe {
            ChildWindowFromPointEx(target, client(target), CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT)
        };
        if child.is_invalid() || child == target {
            break;
        }
        target = child;
    }
    let p = client(target);
    let spot = LPARAM((((p.y as u16) as isize) << 16) | (p.x as u16) as isize);
    let post = |message, keys: usize| unsafe { PostMessageW(Some(target), message, WPARAM(keys), spot).is_ok() };
    match kind {
        crate::screen::ClickKind::Left => {
            post(WM_MOUSEMOVE, 0) && post(WM_LBUTTONDOWN, MK_LBUTTON) && post(WM_LBUTTONUP, 0)
        }
        crate::screen::ClickKind::Double => {
            post(WM_MOUSEMOVE, 0)
                && post(WM_LBUTTONDOWN, MK_LBUTTON)
                && post(WM_LBUTTONUP, 0)
                && post(WM_LBUTTONDBLCLK, MK_LBUTTON)
                && post(WM_LBUTTONUP, 0)
        }
        crate::screen::ClickKind::Right => {
            post(WM_MOUSEMOVE, 0) && post(WM_RBUTTONDOWN, MK_RBUTTON) && post(WM_RBUTTONUP, 0)
        }
    }
}
