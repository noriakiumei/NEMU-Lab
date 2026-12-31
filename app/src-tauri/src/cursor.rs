//! マウスの位置をフロントエンドに送る。
//!
//! Tauri には Electron の `setIgnoreMouseEvents(true, { forward: true })` にあたる機能がない。
//! クリックを下に通しているあいだは WebView にマウスの動きが届かないので、
//! Rust 側で約 60 回/秒 マウスの位置を見て、動いたときだけフロントエンドに送る。
//! フロントエンド（`app/src/click-through.ts`）は、その位置のピクセルが NEMU. かどうかで切り替える。
//! いっしょにマウスのボタンを押しているかも送る（何かをドラッグしているあいだ、NEMU. がよけるため）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{Emitter, Manager, WebviewWindow};

/// ウィンドウを別のモニターへ移したなど、場所が変わったので、すぐ聞き直してほしい
static REFRESH: AtomicBool = AtomicBool::new(false);

/// 次の見張りで、ウィンドウの場所と拡大率を聞き直させる（stage.rs がウィンドウを動かしたあとに呼ぶ）
pub fn refresh() {
    REFRESH.store(true, Ordering::Relaxed);
}

/// マウスの位置を見る間隔
const INTERVAL: Duration = Duration::from_millis(16);
/// ウィンドウの場所を聞き直す間隔（`INTERVAL` の何回に1回か）。約 1 秒
const FRAME_EVERY: u32 = 60;

/// フロントエンドに送るマウスの位置（ウィンドウの左上からの論理ピクセル）
#[derive(Clone, serde::Serialize)]
struct CursorPayload {
    x: f64,
    y: f64,
    inside: bool,
    /// マウスの（主な）ボタンを押しているか。どのアプリの上かは問わない
    button: bool,
}

/// 文字を入れている場所（ウィンドウの左上からの論理ピクセル）
#[derive(Clone, PartialEq, serde::Serialize)]
struct CaretPayload {
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
}

/// 打っているあいだ、文字を入れている場所を見る間隔（`INTERVAL` の何回に1回か）。約 0.5 秒
const CARET_EVERY: u32 = 30;

/// ウィンドウの場所（物理ピクセル）と拡大率
#[derive(Clone, Copy)]
struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
}

impl Frame {
    fn of(window: &WebviewWindow) -> Option<Self> {
        let pos = window.inner_position().ok()?;
        let size = window.inner_size().ok()?;
        Some(Self {
            x: f64::from(pos.x),
            y: f64::from(pos.y),
            width: f64::from(size.width),
            height: f64::from(size.height),
            scale: window.scale_factor().ok()?,
        })
    }
}

pub fn watch(window: WebviewWindow) {
    std::thread::spawn(move || {
        let mut frame = None;
        let mut last: Option<(i64, i64, bool)> = None;
        let mut tick: u32 = 0;
        let mut typing = crate::typing::Typing::default();
        let mut is_typing = false;
        let mut caret: Option<CaretPayload> = None;
        loop {
            std::thread::sleep(INTERVAL);
            // マウスの位置より先に読む（あとに読むと、そのあいだに動いたマウスを、キーボードの入力と取り違える）
            let input = crate::typing::last_input();
            // ウィンドウに何かを聞くたびにメインのスレッドを起こすので、毎回聞くのはマウスの位置だけにする。
            // ウィンドウの場所はめったに変わらないので、ときどき聞き直す
            if tick.is_multiple_of(FRAME_EVERY) || REFRESH.swap(false, Ordering::Relaxed) {
                frame = Frame::of(&window);
            }
            tick = tick.wrapping_add(1);
            let (Some(f), Some(cursor)) = (frame, cursor_position(&window)) else {
                continue;
            };
            // ここまでは物理ピクセル。拡大率で割って、CSS と同じ論理ピクセルにする
            let lx = cursor.x - f.x;
            let ly = cursor.y - f.y;
            let button = primary_button_down();
            let key = (lx.round() as i64, ly.round() as i64, button);
            if let Some(on) = input.and_then(|at| typing.sample(at, key, crate::typing::own_window_in_front(), std::time::Instant::now())) {
                is_typing = on;
                crate::typing::set(on);
                crate::see::signs::typing(window.app_handle(), on);
                let _ = window.emit_to(window.label(), "typing", on);
            }
            // 打っているあいだだけ見る。打ち終えたあとは、フロントエンドが最後の場所を覚えている（app/src/keep-clear.ts）
            if is_typing && tick.is_multiple_of(CARET_EVERY) {
                let at = crate::typing::caret().map(|[left, top, right, bottom]| CaretPayload {
                    left: (f64::from(left) - f.x) / f.scale,
                    top: (f64::from(top) - f.y) / f.scale,
                    right: (f64::from(right) - f.x) / f.scale,
                    bottom: (f64::from(bottom) - f.y) / f.scale,
                });
                if at.is_some() && at != caret {
                    let _ = window.emit_to(window.label(), "caret", at.clone());
                    caret = at;
                }
            }
            if last == Some(key) {
                continue;
            }
            last = Some(key);
            let payload = CursorPayload {
                x: lx / f.scale,
                y: ly / f.scale,
                inside: lx >= 0.0 && ly >= 0.0 && lx < f.width && ly < f.height,
                button,
            };
            if window.emit_to(window.label(), "cursor", payload).is_err() {
                break; // ウィンドウが閉じられた
            }
        }
    });
}

/// マウスの位置（画面の物理ピクセル）。
/// `WebviewWindow::cursor_position` は、聞くたびにメインのスレッドを起こして答えを待つ。1 秒に約 60 回それをすると、
/// 何もしていなくても CPU を使いつづけるので、OS に直接聞く（NEMU-Lab #160）
#[cfg(windows)]
fn cursor_position(_window: &WebviewWindow) -> Option<tauri::PhysicalPosition<f64>> {
    #[repr(C)]
    struct Point {
        x: i32,
        y: i32,
    }
    #[link(name = "user32")]
    extern "system" {
        fn GetCursorPos(point: *mut Point) -> i32;
    }
    let mut point = Point { x: 0, y: 0 };
    // SAFETY: point は、この呼び出しのあいだ生きている、書きこめる場所
    (unsafe { GetCursorPos(&mut point) } != 0).then(|| tauri::PhysicalPosition::new(f64::from(point.x), f64::from(point.y)))
}

#[cfg(not(windows))]
fn cursor_position(window: &WebviewWindow) -> Option<tauri::PhysicalPosition<f64>> {
    window.cursor_position().ok()
}

/// マウスの主なボタン（ふつうは左。左右を入れ替えている人は右）を、いま押しているか。
/// クリックを下に通しているあいだは WebView にボタンの動きも届かないので、OS に直接聞く
#[cfg(windows)]
fn primary_button_down() -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
        fn GetSystemMetrics(index: i32) -> i32;
    }
    const VK_LBUTTON: i32 = 0x01;
    const VK_RBUTTON: i32 = 0x02;
    const SM_SWAPBUTTON: i32 = 23;
    // SAFETY: どちらも引数の値を読むだけの Win32 API
    unsafe {
        let key = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
        GetAsyncKeyState(key) < 0
    }
}

#[cfg(not(windows))]
fn primary_button_down() -> bool {
    false
}
