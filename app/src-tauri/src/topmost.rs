//! NEMU. の体を、タスクバーやほかのアプリの最前面ウィンドウより前に保つ。
//! Windows の仕組み上、ゲームなどの排他的全画面には重ねられない。

use std::time::Duration;
#[cfg(windows)]
use tauri::Emitter;
use tauri::WebviewWindow;

/// 重なりの順を見る間隔
#[cfg_attr(not(windows), allow(dead_code))]
const INTERVAL: Duration = Duration::from_millis(150);

#[cfg(any(windows, test))]
struct Above<'a> {
    pid: u32,
    class: &'a str,
    visible: bool,
    topmost: bool,
    tool_window: bool,
    no_activate: bool,
}

#[cfg(any(windows, test))]
fn should_raise(own: u32, above: Above<'_>) -> bool {
    let popup = ["#32768", "tooltips_class32", "SysShadow"]
        .iter()
        .any(|class| class.eq_ignore_ascii_case(above.class))
        || (above.tool_window && above.no_activate);
    above.pid != 0 && above.pid != own && above.visible && above.topmost && !popup
}

/// 前に戻しても、この回数続けてタスクバーに隠れていたら、戻せないとみなす（すぐ戻せるときに、体が立ったり座ったりしないように）
#[cfg(any(windows, test))]
const STUCK_AFTER: u32 = 2;

/// タスクバーが体より前に出たままか。スタートを開くと、タスクバーは最前面のウィンドウより上の層に移り、体を前に戻せない
#[cfg(any(windows, test))]
#[derive(Default)]
struct TaskbarOver {
    seen: u32,
    over: bool,
}

#[cfg(any(windows, test))]
impl TaskbarOver {
    /// 見張りのたびに、いま隠れているかを渡す。様子が変わったときだけ、新しい様子を返す
    fn update(&mut self, covered: bool) -> Option<bool> {
        self.seen = if covered { (self.seen + 1).min(STUCK_AFTER) } else { 0 };
        let over = self.seen == STUCK_AFTER;
        (std::mem::replace(&mut self.over, over) != over).then_some(over)
    }
}

/// 体のウィンドウを最前面のいちばん上に保つ（裏で見張りを続ける）。
/// 戻せないままタスクバーに隠れたら、フロントエンドに `taskbar-over` で知らせる。
pub fn keep(window: &WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = window.hwnd() {
        let hwnd = hwnd.0 as isize;
        let window = window.clone();
        std::thread::spawn(move || {
            let mut taskbar = TaskbarOver::default();
            loop {
                std::thread::sleep(INTERVAL);
                if let Some(over) = taskbar.update(win::taskbar_covers(hwnd)) {
                    let _ = window.emit_to(window.label(), "taskbar-over", over);
                }
                win::raise_if_covered(hwnd);
            }
        });
    }
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
pub(crate) use win::foreground_covers_body;

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::Graphics::Gdi::{MonitorFromWindow, MONITOR_DEFAULTTONULL};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetForegroundWindow, GetWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible, SetWindowPos, GWL_EXSTYLE, GW_HWNDPREV, HWND_TOPMOST, SWP_ASYNCWINDOWPOS,
        SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
    };

    /// 近いウィンドウから順にたどる。途中で並びが変わっても回り続けないように上限をつける。
    fn windows_above(hwnd: HWND) -> impl Iterator<Item = HWND> {
        std::iter::successors(Some(hwnd), |&at| unsafe { GetWindow(at, GW_HWNDPREV) }.ok().filter(|h| !h.is_invalid()))
            .skip(1)
            .take(256)
    }

    fn visible_rect(hwnd: HWND) -> Option<RECT> {
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return None;
            }
            let mut rect = RECT::default();
            GetWindowRect(hwnd, &mut rect).ok()?;
            if rect.right <= rect.left || rect.bottom <= rect.top
                || MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL).is_invalid()
            {
                return None;
            }
            let mut cloaked = 0u32;
            let _ = DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), std::mem::size_of::<u32>() as u32);
            (cloaked == 0).then_some(rect)
        }
    }

    fn class_of(hwnd: HWND) -> String {
        let mut name = [0u16; 64];
        let length = unsafe { GetClassNameW(hwnd, &mut name) };
        String::from_utf16_lossy(&name[..length.max(0) as usize])
    }

    fn external_topmost(hwnd: HWND, own: u32) -> bool {
        let style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let class = class_of(hwnd);
        super::should_raise(own, super::Above {
            pid,
            class: &class,
            visible: visible_rect(hwnd).is_some(),
            topmost: style & WS_EX_TOPMOST.0 != 0,
            tool_window: style & WS_EX_TOOLWINDOW.0 != 0,
            no_activate: style & WS_EX_NOACTIVATE.0 != 0,
        })
    }

    /// タスクバーが体より前にあり、体のウィンドウに重なっているか。
    /// 自動的に隠れたタスクバーは画面の端に 2px ほど残るだけなので、数えない
    pub fn taskbar_covers(hwnd: isize) -> bool {
        const EDGE: i32 = 8;
        let body = HWND(hwnd as _);
        let Some(me) = visible_rect(body) else { return false };
        windows_above(body).any(|w| {
            crate::desk::TASKBARS.contains(&class_of(w).as_str())
                && visible_rect(w).is_some_and(|bar| {
                    bar.right.min(me.right) - bar.left.max(me.left) > EDGE
                        && bar.bottom.min(me.bottom) - bar.top.max(me.top) > EDGE
                })
        })
    }

    /// 体が表示されているときは、前面のウィンドウが実際に体を覆っているかを見る。
    pub(crate) fn foreground_covers_body(hwnd: isize) -> bool {
        let body = HWND(hwnd as _);
        let Some(body_rect) = visible_rect(body) else { return true };
        let front = unsafe { GetForegroundWindow() };
        let Some(front_rect) = visible_rect(front) else { return false };
        windows_above(body).any(|w| w == front)
            && front_rect.left <= body_rect.left && front_rect.top <= body_rect.top
            && front_rect.right >= body_rect.right && front_rect.bottom >= body_rect.bottom
    }

    /// ほかのアプリの最前面ウィンドウが体より上に来たら、フォーカスを取らずに体を前に戻す。
    /// NEMU. のウィンドウを作ったスレッドが忙しくても待たない（SWP_ASYNCWINDOWPOS）
    pub fn raise_if_covered(hwnd: isize) {
        let me = HWND(hwnd as _);
        let own = std::process::id();
        if !unsafe { IsWindowVisible(me) }.as_bool() || !windows_above(me).any(|w| external_topmost(w, own)) {
            return;
        }
        unsafe {
            let _ = SetWindowPos(
                me,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS,
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWN: u32 = 5;

    fn external() -> Above<'static> {
        Above { pid: 30, class: "OtherApp", visible: true, topmost: true, tool_window: false, no_activate: false }
    }

    #[test]
    fn raises_for_external_topmost_windows_and_taskbars() {
        assert!(should_raise(OWN, external()));
        for class in crate::desk::TASKBARS {
            assert!(should_raise(OWN, Above { class, ..external() }));
        }
        assert!(should_raise(OWN, Above { tool_window: true, ..external() }));
    }

    #[test]
    fn ignores_own_hidden_and_ordinary_windows() {
        assert!(!should_raise(OWN, Above { pid: OWN, ..external() }));
        assert!(!should_raise(OWN, Above { pid: 0, ..external() }));
        assert!(!should_raise(OWN, Above { topmost: false, ..external() }));
        assert!(!should_raise(OWN, Above { visible: false, ..external() }));
        assert!(!should_raise(OWN, Above { visible: false, tool_window: true, ..external() }));
    }

    #[test]
    fn tells_only_when_the_taskbar_stays_over() {
        let mut taskbar = TaskbarOver::default();
        // すぐ戻せたときは知らせない
        assert_eq!([true, false, false, true, false].map(|c| taskbar.update(c)), [None; 5]);
        // 出たままなら 1 回だけ知らせ、もとに戻ったらすぐ知らせる
        assert_eq!([true, true, true].map(|c| taskbar.update(c)), [None, Some(true), None]);
        assert_eq!([false, false].map(|c| taskbar.update(c)), [Some(false), None]);
    }

    #[test]
    fn ignores_temporary_popups() {
        for class in ["#32768", "ToolTips_Class32", "SysShadow"] {
            assert!(!should_raise(OWN, Above { class, ..external() }));
        }
        assert!(!should_raise(OWN, Above { tool_window: true, no_activate: true, ..external() }));
    }
}
