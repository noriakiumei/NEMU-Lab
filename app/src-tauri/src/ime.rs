//! チャットの入力欄で、日本語入力（IME）をオンにする。
//! Windows は日本語入力のオン・オフをウィンドウごとに覚えていて、新しく開いたチャットのウィンドウはオフ（A）から始まる。
//! 直前のアプリが「あ」でも引き継がれない（ふつうの Edge の入力欄でも同じ）。NEMU. のチャットはほぼ日本語で話すので、
//! チャットのウィンドウを作ってから最初に入力欄へフォーカスが来たときだけ、オンにする。そのあとは使う人が A にしても戻さない
//! （ウィンドウが自分の状態を覚えているので、閉じて開き直しても A のまま）。
//!
//! 実機（Microsoft IME、WebView2 158）で確かめた順：変換モードを先に「ひらがな」にしてから、オンにする（逆の順だとすぐオフに戻った）。
//! それでもオフに戻ったときだけ、日本語入力をオンにするキー（VK_IME_ON）を 1 回送る。

use tauri::WebviewWindow;

/// チャットの入力欄にフォーカスが来たときに、フロントエンド（chat.ts）が呼ぶ。
/// もう一度呼ばなくてよければ true（オンにした・もとからオン・日本語のキーボードではない）。
/// チャットのウィンドウがまだ前にない・入力欄にフォーカスがないときは false（次にフォーカスが来たときにやり直す）
#[tauri::command]
pub async fn chat_ime_on(window: WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        // HWND はスレッドをまたげないので、await の前に数にしておく
        let hwnd: Option<isize> = window.hwnd().ok().map(|hwnd| hwnd.0 as isize);
        let Some(hwnd) = hwnd else { return true };
        // 別のプロセス（WebView2）のウィンドウに SendMessage するので、待ってもいいスレッドで
        tauri::async_runtime::spawn_blocking(move || win::turn_on(hwnd)).await.unwrap_or(true)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        true
    }
}

/// 日本語入力の変換モード：ひらがな（全角・日本語）にするか。いまの値に、足りない分だけ足す。
/// もう日本語（IME_CMODE_NATIVE）なら変えない（カタカナなど、使う人が選んだモードを残す）
#[cfg_attr(not(windows), allow(dead_code))]
fn hiragana(conversion: u32) -> Option<u32> {
    const NATIVE: u32 = 0x1; // IME_CMODE_NATIVE（日本語）
    const FULLSHAPE: u32 = 0x8; // IME_CMODE_FULLSHAPE（全角）
    (conversion & NATIVE == 0).then_some(conversion | NATIVE | FULLSHAPE)
}

/// キーボードの言語が日本語か（GetKeyboardLayout の下位 16 ビットが 0x0411）
#[cfg_attr(not(windows), allow(dead_code))]
fn japanese(layout: usize) -> bool {
    layout & 0xFFFF == 0x0411
}

#[cfg(windows)]
mod win {
    use std::time::Duration;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::Input::Ime::ImmGetDefaultIMEWnd;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        GetKeyboardLayout, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetGUIThreadInfo, GetWindowThreadProcessId, IsChild, SendMessageTimeoutW, GUITHREADINFO, SMTO_ABORTIFHUNG,
    };

    const WM_IME_CONTROL: u32 = 0x283;
    const IMC_GETCONVERSIONMODE: usize = 0x1;
    const IMC_SETCONVERSIONMODE: usize = 0x2;
    const IMC_GETOPENSTATUS: usize = 0x5;
    const IMC_SETOPENSTATUS: usize = 0x6;
    /// 日本語入力をオンにするキー（Windows 10 1903 からの Microsoft IME が受ける）
    const VK_IME_ON: u16 = 0x16;
    /// オンにしたあと、戻されていないかを見るまでの時間（実機では 1 秒以内に戻った）
    const SETTLE: Duration = Duration::from_millis(500);

    pub fn turn_on(hwnd: isize) -> bool {
        let chat = HWND(hwnd as _);
        // フォーカスが入力欄（WebView2 の中のウィンドウ）に移るのを少し待つ
        let mut focus = None;
        for _ in 0..10 {
            focus = focused_in(chat);
            if focus.is_some() {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let Some(focus) = focus else { return false };
        let thread = unsafe { GetWindowThreadProcessId(focus, None) };
        if !super::japanese(unsafe { GetKeyboardLayout(thread) }.0 as usize) {
            return true;
        }
        let ime = unsafe { ImmGetDefaultIMEWnd(focus) };
        if ime.is_invalid() {
            return true;
        }
        if control(ime, IMC_GETOPENSTATUS, 0) == Some(1) {
            return true;
        }
        if let Some(conversion) = control(ime, IMC_GETCONVERSIONMODE, 0).and_then(|mode| super::hiragana(mode as u32)) {
            control(ime, IMC_SETCONVERSIONMODE, conversion as isize);
        }
        control(ime, IMC_SETOPENSTATUS, 1);
        std::thread::sleep(SETTLE);
        if control(ime, IMC_GETOPENSTATUS, 0) == Some(1) {
            return true;
        }
        // 戻された：オンにするキーを送る。キーは前にあるウィンドウに届くので、まだチャットが前にあるときだけ
        if focused_in(chat) == Some(focus) {
            press(VK_IME_ON);
        }
        true
    }

    /// チャットのウィンドウが前にあって、その中（WebView2）にキーボードのフォーカスがあれば、そのウィンドウ
    fn focused_in(chat: HWND) -> Option<HWND> {
        unsafe {
            if GetForegroundWindow() != chat {
                return None;
            }
            let thread = GetWindowThreadProcessId(chat, None);
            let mut info = GUITHREADINFO { cbSize: std::mem::size_of::<GUITHREADINFO>() as u32, ..Default::default() };
            GetGUIThreadInfo(thread, &mut info).ok()?;
            let focus = info.hwndFocus;
            (!focus.is_invalid() && IsChild(chat, focus).as_bool()).then_some(focus)
        }
    }

    /// 日本語入力のウィンドウに頼む。答えが来なければ None（相手が固まっていても待ち続けない）
    fn control(ime: HWND, command: usize, value: isize) -> Option<isize> {
        let mut result = 0usize;
        let sent = unsafe {
            SendMessageTimeoutW(ime, WM_IME_CONTROL, WPARAM(command), LPARAM(value), SMTO_ABORTIFHUNG, 500, Some(&mut result))
        };
        (sent.0 != 0).then_some(result as isize)
    }

    fn press(vk: u16) {
        let key = |flags| INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
        };
        let inputs = [key(Default::default()), key(KEYEVENTF_KEYUP)];
        unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 実機で「あ」が打てた変換モード（9 = 日本語・全角、25 = それにローマ字）にそろう。日本語ならそのまま
    #[test]
    fn conversion_becomes_hiragana_only_when_needed() {
        assert_eq!(hiragana(0), Some(9));
        assert_eq!(hiragana(16), Some(25));
        assert_eq!(hiragana(25), None);
        assert_eq!(hiragana(9), None);
        // 全角カタカナ（日本語・カタカナ・全角）は使う人が選んだので変えない
        assert_eq!(hiragana(0x1 | 0x2 | 0x8), None);
    }

    #[test]
    fn only_japanese_keyboards() {
        assert!(japanese(0x0411_0411));
        assert!(japanese(0xE020_0411));
        assert!(!japanese(0x0409_0409));
    }
}
