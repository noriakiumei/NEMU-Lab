//! 裏で押すあいだだけ、クリック先のアプリのマウスカーソルを隠す

use crate::screen::Point;
use super::capture::in_pixels;

/// ShowCursor は入力キューごとに効くので、クリック先のキューに結びつけている間だけ隠す。
/// 他のアプリのカーソルテーマは変更せず、マウスを元の場所へ戻してから表示回数も戻す。
pub(crate) struct HiddenClickCursor {
    thread: u32,
    attached: Option<u32>,
    hidden: u32,
}

impl HiddenClickCursor {
    pub(super) fn at(at: Point) -> Self {
        use windows::Win32::Foundation::POINT;
        use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
        use windows::Win32::UI::WindowsAndMessaging::{
            GetWindowThreadProcessId, PeekMessageW, ShowCursor, WindowFromPoint, MSG, PM_NOREMOVE,
        };
        unsafe {
            let thread = GetCurrentThreadId();
            let hwnd = WindowFromPoint(POINT { x: at.x, y: at.y });
            let target = GetWindowThreadProcessId(hwnd, None);
            let mut guard = Self { thread, attached: None, hidden: 0 };
            if target == 0 {
                return guard;
            }
            if thread != target {
                // このワーカースレッドにも入力キューを作る。
                let _ = PeekMessageW(&mut MSG::default(), None, 0, 0, PM_NOREMOVE);
                if !AttachThreadInput(thread, target, true).as_bool() {
                    return guard;
                }
                guard.attached = Some(target);
            }
            for _ in 0..16 {
                guard.hidden += 1;
                if ShowCursor(false) < 0 {
                    break;
                }
            }
            guard
        }
    }
}

impl Drop for HiddenClickCursor {
    fn drop(&mut self) {
        use windows::Win32::System::Threading::AttachThreadInput;
        use windows::Win32::UI::WindowsAndMessaging::ShowCursor;
        unsafe {
            for _ in 0..self.hidden {
                ShowCursor(true);
            }
            if let Some(target) = self.attached {
                let _ = AttachThreadInput(self.thread, target, false);
            }
        }
    }
}

pub(crate) fn hide_current_cursor() -> Option<HiddenClickCursor> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;
    in_pixels(|| {
        let mut at = POINT::default();
        unsafe { GetCursorPos(&mut at) }.ok()?;
        Some(HiddenClickCursor::at(Point { x: at.x, y: at.y }))
    })
}
