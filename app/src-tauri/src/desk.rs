//! 画面の地図：デスクトップに出ているウィンドウ（見えている枠・重なりの順・最前面か・タスクバーか）を1か所で読む。
//! 腰かけるふち（`ledges.rs`）、よじ上る先（`screen/windows_impl/frames.rs`）、ウィンドウの後ろに隠れる（フロントエンド）は、
//! みんなここの一覧を使う。ウィンドウが動いた・前に出た・最小化したなどは Windows の通知（SetWinEventHook）で受け、
//! すぐフロントエンドに `desk` で知らせる（`watch`）。
//!
//! 枠は DWMWA_EXTENDED_FRAME_BOUNDS（見えている枠）で取る。Windows 10 からは GetWindowRect と UI Automation の外枠は、
//! 見えない縁（影。左右と下に約 7 ピクセル）の分だけ大きく、隠れ判定がずれる。

use std::time::{Duration, Instant};

use tauri::{Emitter, WebviewWindow};

/// 画面の上の四角（物理ピクセル）
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub fn is_empty(&self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    /// 重なっている部分（重ならなければ空）
    pub fn intersect(&self, other: &Rect) -> Rect {
        Rect {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }
}

/// 高さ `y` の横の線 `[left, right]` のうち、`fronts`（前にあるものの枠）に隠れていない部分。`min` より短い残りは捨てる
pub fn open_spans(left: i32, right: i32, y: i32, fronts: &[Rect], min: i32) -> Vec<(i32, i32)> {
    let mut open = vec![(left, right)];
    for f in fronts {
        if f.top > y || f.bottom <= y {
            continue;
        }
        open = open
            .into_iter()
            .flat_map(|(a, b)| {
                let mut out = Vec::new();
                if f.left > a {
                    out.push((a, b.min(f.left)));
                }
                if f.right < b {
                    out.push((a.max(f.right), b));
                }
                out
            })
            .filter(|(a, b)| b - a >= min)
            .collect();
    }
    open
}

/// デスクトップに出ている、いちばん上のウィンドウ
#[derive(Clone, Debug)]
pub struct DeskWindow {
    pub hwnd: isize,
    pub pid: u32,
    pub title: String,
    /// 見えている枠（物理ピクセル）
    pub rect: Rect,
    pub minimized: bool,
    /// 最前面（WS_EX_TOPMOST）
    pub topmost: bool,
    /// タスクバー（メインの画面と、ほかの画面のもの）
    pub taskbar: bool,
    /// NEMU. の体のウィンドウ（画面全体をおおう透明なウィンドウ。`watch` に渡したもの）。ウィンドウとして数えない。
    /// NEMU. のほかのウィンドウ（チャットと設定）は、ふつうのウィンドウと同じに、後ろのものを隠す
    pub body: bool,
}

/// NEMU. の体のウィンドウのハンドル（`watch` が入れる。まだなら 0）
static BODY: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);

/// タスクバーのウィンドウのクラス名
pub const TASKBARS: [&str; 2] = ["Shell_TrayWnd", "Shell_SecondaryTrayWnd"];
/// デスクトップ（壁紙とアイコン）のウィンドウのクラス名。ウィンドウとしては数えない（アイコンは `frames.rs` が読む）
const DESKTOP: [&str; 2] = ["Progman", "WorkerW"];

/// NEMU. の体のウィンドウか
#[cfg(windows)]
pub fn is_body(hwnd: isize) -> bool {
    let body = BODY.load(std::sync::atomic::Ordering::Relaxed);
    body != 0 && hwnd == body
}

/// 見えている、いちばん上のウィンドウ。前にあるものから順に（重なりの順）。
/// タイトルのあるふつうのウィンドウ（最小化もふくむ）とタスクバーだけ。見えないもの・隠れている（cloaked。
/// ほかの仮想デスクトップ、止まっているストアのアプリ）もの・ツールのウィンドウ・デスクトップ（壁紙）は入れない。
/// クリックを下に通すウィンドウ（WS_EX_TRANSPARENT。画面全体をおおう透明なオーバーレイなど）も入れない：
/// 見た目には何も隠さないのに、数えると後ろのウィンドウが全部隠れている扱いになる。
/// NEMU. の体のウィンドウは入る（`body` が true。クリックを受け取っているあいだは WS_EX_TRANSPARENT が外れるので、ハンドルで見分ける）
#[cfg(windows)]
pub fn windows() -> Vec<DeskWindow> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetClassNameW, GetWindowLongW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT,
    };
    unsafe extern "system" fn collect(hwnd: HWND, all: LPARAM) -> BOOL {
        // SAFETY: `all` は下の `EnumWindows` に渡した `Vec<HWND>` を指す
        unsafe { (*(all.0 as *mut Vec<HWND>)).push(hwnd) };
        true.into()
    }
    let mut all: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(collect), LPARAM(&mut all as *mut Vec<HWND> as isize));
    }
    all.into_iter()
        .filter_map(|hwnd| unsafe {
            if !IsWindowVisible(hwnd).as_bool() {
                return None;
            }
            let body = is_body(hwnd.0 as isize);
            let mut name = [0u16; 64];
            let length = GetClassNameW(hwnd, &mut name);
            let class = String::from_utf16_lossy(&name[..length.max(0) as usize]);
            if DESKTOP.contains(&class.as_str()) {
                return None;
            }
            let taskbar = TASKBARS.contains(&class.as_str());
            let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            if !taskbar && style & WS_EX_TOOLWINDOW.0 != 0 {
                return None;
            }
            if !taskbar && !body && style & WS_EX_TRANSPARENT.0 != 0 {
                return None;
            }
            let mut cloaked = 0u32;
            let read = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            if read.is_ok() && cloaked != 0 {
                return None;
            }
            let mut buffer = [0u16; 512];
            let length = GetWindowTextW(hwnd, &mut buffer);
            let title = String::from_utf16_lossy(&buffer[..length.max(0) as usize]).trim().to_string();
            if !taskbar && title.is_empty() {
                return None;
            }
            let minimized = IsIconic(hwnd).as_bool();
            let mut r = RECT::default();
            let framed = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS,
                &mut r as *mut RECT as *mut std::ffi::c_void,
                std::mem::size_of::<RECT>() as u32,
            );
            if framed.is_err() && GetWindowRect(hwnd, &mut r).is_err() {
                return None;
            }
            let rect = Rect { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
            if !minimized && rect.is_empty() {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            Some(DeskWindow {
                hwnd: hwnd.0 as isize,
                pid,
                title,
                rect,
                minimized,
                topmost: style & WS_EX_TOPMOST.0 != 0,
                taskbar,
                body,
            })
        })
        .collect()
}

#[cfg(not(windows))]
pub fn windows() -> Vec<DeskWindow> {
    Vec::new()
}

/// フロントエンドに知らせるウィンドウ（NEMU. のウィンドウの左上からの CSS ピクセル）。前にあるものから順に並べて送る
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct WindowCss {
    /// ウィンドウを見分ける番号（ウィンドウのハンドル。腰かけるふちの `id` と同じ）
    pub id: f64,
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub title: String,
    pub topmost: bool,
    pub taskbar: bool,
}

/// 画面の地図（フロントエンドに `desk` で送るもの）
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct DeskCss {
    /// 見えているウィンドウ（最小化したもの・NEMU. の体のウィンドウは除く）。前にあるものから順に
    pub windows: Vec<WindowCss>,
    /// 腰かけられるウィンドウの上のふち（`ledges::window_ledges` と同じもの）
    pub ledges: Vec<crate::ledges::Ledge>,
}

/// NEMU. のウィンドウ（`origin` は左上の物理ピクセル、`scale` は拡大率）から見た地図
pub fn css_of(all: &[DeskWindow], own: u32, origin: (i32, i32), scale: f64) -> DeskCss {
    let css = |v: i32, o: i32| f64::from(v - o) / scale;
    let shown: Vec<&DeskWindow> = all.iter().filter(|w| !w.minimized && !w.body).collect();
    DeskCss {
        windows: shown
            .iter()
            .map(|w| WindowCss {
                id: w.hwnd as f64,
                left: css(w.rect.left, origin.0),
                top: css(w.rect.top, origin.1),
                right: css(w.rect.right, origin.0),
                bottom: css(w.rect.bottom, origin.1),
                title: w.title.clone(),
                topmost: w.topmost,
                taskbar: w.taskbar,
            })
            .collect(),
        ledges: crate::ledges::ledges_of(all, own, origin, scale),
    }
}

/// 通知が来てから地図を作り直すまで待つ時間。ウィンドウをドラッグしているあいだは通知が続けて来るので、まとめる
const SETTLE: Duration = Duration::from_millis(40);
/// 通知がなくても作り直す間隔（通知の来ない変化を拾うため）
const REFRESH: Duration = Duration::from_secs(2);

/// ウィンドウの変化を見張り、地図が変わったら `window` に `desk` で送る。Windows でなければ何もしない
pub fn watch(window: WebviewWindow) {
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            BODY.store(hwnd.0 as isize, std::sync::atomic::Ordering::Relaxed);
        }
        win::hook();
        std::thread::spawn(move || {
            let own = std::process::id();
            let mut last: Option<DeskCss> = None;
            let mut refreshed = Instant::now();
            loop {
                std::thread::sleep(SETTLE);
                let changed = win::take_changed();
                if !changed && refreshed.elapsed() < REFRESH {
                    continue;
                }
                refreshed = Instant::now();
                let (Ok(pos), Ok(scale)) = (window.inner_position(), window.scale_factor()) else {
                    continue;
                };
                let map = css_of(&windows(), own, (pos.x, pos.y), scale);
                if last.as_ref() == Some(&map) {
                    continue;
                }
                if window.emit_to(window.label(), "desk", map.clone()).is_err() {
                    break; // ウィンドウが閉じられた
                }
                last = Some(map);
            }
        });
    }
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
mod win {
    use std::sync::atomic::{AtomicBool, Ordering};

    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetMessageW, EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE, EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE,
        EVENT_OBJECT_REORDER, EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND, MSG, OBJID_WINDOW,
        WINEVENT_OUTOFCONTEXT, WINEVENT_SKIPOWNPROCESS,
    };

    /// 前に地図を作ってから、ウィンドウが変わったか
    static CHANGED: AtomicBool = AtomicBool::new(true);

    pub fn take_changed() -> bool {
        CHANGED.swap(false, Ordering::AcqRel)
    }

    unsafe extern "system" fn on_event(
        _hook: HWINEVENTHOOK,
        _event: u32,
        hwnd: HWND,
        object: i32,
        child: i32,
        _thread: u32,
        _time: u32,
    ) {
        // ウィンドウそのものの変化だけ（カーソルやキャレット、ウィンドウの中の部品の変化は数えない）
        if object == OBJID_WINDOW.0 && child == 0 && !hwnd.is_invalid() {
            CHANGED.store(true, Ordering::Release);
        }
    }

    /// 通知を受けるスレッドを立てる（通知はそのスレッドのメッセージの待ち行列に届く）
    pub fn hook() {
        std::thread::spawn(|| unsafe {
            // 前に出た（FOREGROUND）〜最小化から戻った（MINIMIZEEND）は 0x0003〜0x0017 に並ぶ。ドラッグの始まり・終わりも入る
            let ranges = [
                (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_MINIMIZEEND),
                // 消えた・出た・隠れた（DESTROY、SHOW、HIDE）
                (EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE),
                (EVENT_OBJECT_REORDER, EVENT_OBJECT_REORDER),
                (EVENT_OBJECT_LOCATIONCHANGE, EVENT_OBJECT_NAMECHANGE),
            ];
            for (first, last) in ranges {
                let _ = SetWinEventHook(
                    first,
                    last,
                    None,
                    Some(on_event),
                    0,
                    0,
                    WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS,
                );
            }
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {}
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn window(hwnd: isize, pid: u32, rect: Rect) -> DeskWindow {
        DeskWindow {
            hwnd,
            pid,
            title: "w".into(),
            rect,
            minimized: false,
            topmost: false,
            taskbar: false,
            body: false,
        }
    }

    #[test]
    fn map_skips_nemu_and_converts_to_css() {
        let r = Rect { left: 300, top: 500, right: 900, bottom: 800 };
        let mut body = window(1, 9, r);
        body.body = true;
        let all = [body, window(2, 5, r)];
        let map = css_of(&all, 9, (100, 0), 2.0);
        assert_eq!(map.windows.len(), 1);
        let w = &map.windows[0];
        assert_eq!((w.id, w.left, w.top, w.right, w.bottom), (2.0, 100.0, 250.0, 400.0, 400.0));
    }

    #[test]
    fn rect_intersection() {
        let a = Rect { left: 0, top: 0, right: 10, bottom: 10 };
        let b = Rect { left: 5, top: 5, right: 20, bottom: 20 };
        assert_eq!(a.intersect(&b), Rect { left: 5, top: 5, right: 10, bottom: 10 });
        assert!(a.intersect(&Rect { left: 10, top: 0, right: 12, bottom: 5 }).is_empty());
    }
}
