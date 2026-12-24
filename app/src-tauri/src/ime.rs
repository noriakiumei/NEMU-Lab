//! チャットの入力欄の日本語入力（IME）。待機と再試行は、DOM のフォーカスやキー入力を確認できる chat-ime.ts が担当する。

use tauri::WebviewWindow;

#[derive(serde::Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Read,
    Enable,
    Retry,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    On,
    Off,
    Pending,
    Skip,
}

/// フォーカスを失ったときや状態を読めないときは、推測で書き換えない。
#[tauri::command]
pub async fn chat_ime(window: WebviewWindow, action: Action) -> Status {
    #[cfg(windows)]
    {
        let hwnd = window.hwnd().ok().map(|hwnd| hwnd.0 as isize);
        let Some(hwnd) = hwnd else { return Status::Skip };
        tauri::async_runtime::spawn_blocking(move || win::run(hwnd, action)).await.unwrap_or(Status::Skip)
    }
    #[cfg(not(windows))]
    {
        let _ = (window, action);
        Status::Skip
    }
}

const NATIVE: u32 = 0x1; // IME_CMODE_NATIVE（日本語）

/// 日本語入力の変換モード：ひらがな（全角・日本語）にするか。いまの値に、足りない分だけ足す。
/// もう日本語（IME_CMODE_NATIVE）なら変えない（カタカナなど、使う人が選んだモードを残す）
#[cfg_attr(not(windows), allow(dead_code))]
fn hiragana(conversion: u32) -> Option<u32> {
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
    use super::{Action, Status};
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

    pub fn run(hwnd: isize, action: Action) -> Status {
        let chat = HWND(hwnd as _);
        let Some(focus) = focused_in(chat) else { return Status::Pending };
        let thread = unsafe { GetWindowThreadProcessId(focus, None) };
        let layout = unsafe { GetKeyboardLayout(thread) };
        if !super::japanese(layout.0 as usize) {
            return Status::Skip;
        }
        let ime = unsafe { ImmGetDefaultIMEWnd(focus) };
        if ime.is_invalid() {
            return Status::Pending;
        }
        // 別のアプリや別のキーボードに切り替わっていたら中止する。
        let current = || focused_in(chat) == Some(focus) && unsafe { GetKeyboardLayout(thread) } == layout;
        match control(ime, IMC_GETOPENSTATUS, 0) {
            Some(1) => {
                // IME がオンのまま英数を選んでいる場合もある。
                if action == Action::Read && !matches!(control(ime, IMC_GETCONVERSIONMODE, 0), Some(mode) if mode as u32 & super::NATIVE != 0) {
                    return Status::Skip;
                }
                return Status::On;
            }
            Some(0) if action == Action::Read => return Status::Off,
            Some(0) => (),
            _ => return Status::Pending,
        }
        if action == Action::Retry {
            if current() {
                press(VK_IME_ON);
            }
        } else {
            // Microsoft IME では、オンにしてから変換モードを変えるとすぐオフに戻ることがある。
            if let Some(conversion) = control(ime, IMC_GETCONVERSIONMODE, 0).and_then(|mode| super::hiragana(mode as u32)) {
                if !current() {
                    return Status::Pending;
                }
                control(ime, IMC_SETCONVERSIONMODE, conversion as isize);
            }
            if current() {
                control(ime, IMC_SETOPENSTATUS, 1);
            }
        }
        // 操作前はオフ。実際にオンになったかは少し待ってから読み直す。
        Status::Off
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
            SendMessageTimeoutW(ime, WM_IME_CONTROL, WPARAM(command), LPARAM(value), SMTO_ABORTIFHUNG, 60, Some(&mut result))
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
