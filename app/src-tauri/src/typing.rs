//! 使う人が、ほかのアプリで文字を打っているかを見る（フロントエンドに `typing` で知らせる）。
//!
//! キーボードのフックは使わない（フックは、キーを 1 つ打つたびに Windows が返事を待つので、打つのを遅らせうる）。
//! どのキーかも見ない。Windows が覚えている「最後に入力があった時刻」（GetLastInputInfo）が進んだのに、
//! マウスの位置もボタンも変わっていなければ、キーボードの入力とみなす（ホイールも入る。どちらも作業中なので分けない）。
//! 見るのは、マウスの位置を見るついで（`cursor.rs`。約 16 ミリ秒ごと）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

/// 続けて打っているとみなす、入力と入力の間
const GAP: Duration = Duration::from_millis(1000);
/// 最後の入力からこれだけたったら、打ち終えたとみなす
const HOLD: Duration = Duration::from_millis(1500);

#[derive(Default)]
pub struct Typing {
    /// 前に見た、最後の入力の時刻（Windows の起動からのミリ秒）と、マウスの位置・ボタン
    seen: Option<(u32, (i64, i64, bool))>,
    /// 前に見たとき、マウスが変わっていた。その入力の時刻は次に見たときに進むことがあるので、1 回は数えない
    moved: bool,
    last_key: Option<Instant>,
    typing: bool,
}

impl Typing {
    /// input は、マウス（pointer）より先に読んだ「最後に入力があった時刻」。own は、NEMU. のウィンドウ（チャットなど）で打っているか。
    /// 打っているかが変わったら、その値を返す
    pub fn sample(&mut self, input: u32, pointer: (i64, i64, bool), own: bool, now: Instant) -> Option<bool> {
        let same = self.seen.is_none_or(|(_, at)| at == pointer);
        let entered = self.seen.is_some_and(|(before, _)| before != input);
        let key = entered && same && !self.moved;
        self.moved = !same || (self.moved && !entered);
        self.seen = Some((input, pointer));
        let since = self.last_key.map(|at| now.saturating_duration_since(at));
        let mut typing = self.typing && !own && since.is_some_and(|s| s < HOLD);
        if key {
            // 1 回だけの入力（ショートカットなど）では始めない
            typing = typing || (!own && since.is_some_and(|s| s < GAP));
            self.last_key = Some(now);
        }
        (typing != std::mem::replace(&mut self.typing, typing)).then_some(typing)
    }
}

static NOW: AtomicBool = AtomicBool::new(false);

/// ほかのアプリで打っているかが変わった（`cursor.rs`）
pub fn set(on: bool) {
    NOW.store(on, Ordering::SeqCst);
}

/// いま打っているか。NEMU. のウィンドウ（チャットなど）では、前にあって数秒のうちに入力があれば、打っているとみる
pub fn busy() -> bool {
    NOW.load(Ordering::SeqCst) || own_window_in_front() && idle().is_some_and(|d| d < Duration::from_secs(5))
}

/// Windows が覚えている、最後に入力があった時刻。読めなければ None
#[cfg(windows)]
pub fn last_input() -> Option<u32> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    // SAFETY: 大きさを入れた構造体を渡して、値を受け取るだけ
    unsafe { GetLastInputInfo(&mut info) }.as_bool().then_some(info.dwTime)
}

#[cfg(not(windows))]
pub fn last_input() -> Option<u32> {
    None
}

/// 最後の入力（キーボード・マウス）からの長さ。読めなければ None
#[cfg(windows)]
pub fn idle() -> Option<Duration> {
    // SAFETY: Windows の起動からのミリ秒を読むだけ
    let now = unsafe { windows::Win32::System::SystemInformation::GetTickCount() };
    // 49 日で 0 に戻るので、差は回り込みを許して取る
    last_input().map(|at| Duration::from_millis(u64::from(now.wrapping_sub(at))))
}

#[cfg(not(windows))]
pub fn idle() -> Option<Duration> {
    None
}

/// 前にあるウィンドウの持ち主の、プロセスの番号
#[cfg(windows)]
fn front_pid() -> u32 {
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
    let mut pid = 0;
    // SAFETY: いま前にあるウィンドウの持ち主の番号を読むだけ
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
    pid
}

/// 前にあるアプリの実行ファイルの名前。読めなければ None
#[cfg(windows)]
pub fn front_app() -> Option<String> {
    Some(crate::screen::process_name(front_pid())).filter(|name| !name.is_empty())
}

#[cfg(not(windows))]
pub fn front_app() -> Option<String> {
    None
}

/// 前にあるウィンドウが NEMU. のもの（チャット・設定）か
#[cfg(windows)]
pub fn own_window_in_front() -> bool {
    front_pid() == std::process::id()
}

#[cfg(not(windows))]
pub fn own_window_in_front() -> bool {
    false
}

/// 前にあるアプリの、文字を入れている場所（画面の物理ピクセルの [左, 上, 右, 下]）。知らせないアプリ（多くのブラウザなど）では None。
/// Windows が覚えている値を読むだけで、アプリに聞かない（UI Automation で聞くと、打っているアプリが止まる）
#[cfg(windows)]
pub fn caret() -> Option<[i32; 4]> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::ClientToScreen;
    use windows::Win32::UI::WindowsAndMessaging::{GetGUIThreadInfo, GUITHREADINFO};
    let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
    // SAFETY: 大きさを入れた構造体を渡して、値を受け取るだけ（0 は、前にあるウィンドウのスレッド）
    unsafe { GetGUIThreadInfo(0, &mut info) }.ok()?;
    let r = info.rcCaret;
    if info.hwndCaret.is_invalid() || r.bottom <= r.top {
        return None;
    }
    let mut at = POINT { x: r.left, y: r.top };
    // SAFETY: 座標を画面のものに直すだけ。ウィンドウがもうなければ false が返る
    unsafe { ClientToScreen(info.hwndCaret, &mut at) }.as_bool().then_some([
        at.x,
        at.y,
        at.x + r.right - r.left,
        at.y + r.bottom - r.top,
    ])
}

#[cfg(not(windows))]
pub fn caret() -> Option<[i32; 4]> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const HERE: (i64, i64, bool) = (10, 10, false);

    #[test]
    fn keys_in_a_row_are_typing_until_they_stop() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut typing = Typing::default();
        assert_eq!(typing.sample(1, HERE, false, at(0)), None);
        // 1 回だけでは始めない
        assert_eq!(typing.sample(2, HERE, false, at(16)), None);
        assert_eq!(typing.sample(3, HERE, false, at(200)), Some(true));
        assert_eq!(typing.sample(3, HERE, false, at(1600)), None);
        assert_eq!(typing.sample(3, HERE, false, at(1700)), Some(false));
        // 間のあいた 1 回ずつは、続けて打っていない
        assert_eq!(typing.sample(4, HERE, false, at(5000)), None);
        assert_eq!(typing.sample(5, HERE, false, at(9000)), None);
    }

    #[test]
    fn moving_or_clicking_the_mouse_is_not_typing() {
        let start = Instant::now();
        let mut typing = Typing::default();
        for i in 0..20u32 {
            let pointer = (i64::from(i), 10, i % 2 == 0);
            assert_eq!(typing.sample(i, pointer, false, start + Duration::from_millis(u64::from(i) * 16)), None);
        }
    }

    /// 入力の時刻を読んだあとにマウスが動くと、位置だけ先に変わり、時刻は次に見たときに進む
    #[test]
    fn a_move_seen_before_its_time_is_not_typing() {
        let start = Instant::now();
        let mut typing = Typing::default();
        typing.sample(0, HERE, false, start);
        for i in 1..10u32 {
            let at = start + Duration::from_millis(u64::from(i) * 100);
            let pointer = (10 + i64::from(i), 10, false);
            assert_eq!(typing.sample(i - 1, pointer, false, at), None);
            assert_eq!(typing.sample(i, pointer, false, at + Duration::from_millis(16)), None);
        }
        // マウスを止めてから打てば、打っているとみなす
        assert_eq!(typing.sample(10, (19, 10, false), false, start + Duration::from_millis(1200)), None);
        assert_eq!(typing.sample(11, (19, 10, false), false, start + Duration::from_millis(1300)), Some(true));
    }

    #[test]
    fn typing_in_nemus_own_window_does_not_count() {
        let start = Instant::now();
        let mut typing = Typing::default();
        for i in 0..20u32 {
            assert_eq!(typing.sample(i, HERE, true, start + Duration::from_millis(u64::from(i) * 100)), None);
        }
        assert_eq!(typing.sample(21, HERE, false, start + Duration::from_millis(2100)), Some(true));
        assert_eq!(typing.sample(22, HERE, true, start + Duration::from_millis(2200)), Some(false));
    }
}
