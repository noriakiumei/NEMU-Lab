//! Win32・UI Automation・音・再生コントロールの小さな道具（ウィンドウを数える、アプリを開く、プロセスの名前など）

use uiautomation::types::{TreeScope, UIProperty};
use uiautomation::variants::Variant;
use uiautomation::{UIAutomation, UIElement};

use super::err;

/// 全画面のアプリで NEMU. の体が見えないか。
pub fn fullscreen_app_running(body: Option<isize>) -> bool {
    use windows::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    match unsafe { SHQueryUserNotificationState() } {
        Ok(QUNS_RUNNING_D3D_FULL_SCREEN) => true,
        // ボーダーレス全画面は、体が手前なら見える。プレゼンテーション設定も重なり順と一緒に見る。
        Ok(QUNS_BUSY | QUNS_PRESENTATION_MODE) => body.is_none_or(crate::topmost::foreground_covers_body),
        _ => false,
    }
}

/// UI Automation のクライアントを作る。パターンで押したときに相手にフォーカスを移さない設定にする
/// （はじめは移す設定で、裏で押した電卓・エクスプローラーが前に出てきた。実機）。
/// その設定（AutoSetFocus）は Windows 8 からのクライアント（CUIAutomation8）にしかないので、そちらで作る
pub(super) fn client() -> Result<UIAutomation, String> {
    use windows::core::Interface;
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    use windows::Win32::UI::Accessibility::{CUIAutomation8, IUIAutomation, IUIAutomation2};
    // COM の初期化は呼ぶ側（`Screen::new` の `Com`）でする
    let Ok(automation) = (unsafe { CoCreateInstance::<_, IUIAutomation>(&CUIAutomation8, None, CLSCTX_ALL) }) else {
        return UIAutomation::new_direct().map_err(err);
    };
    match automation.cast::<IUIAutomation2>().map(|newer| unsafe { newer.SetAutoSetFocus(false) }) {
        Ok(Ok(())) => {}
        // 設定できなくても操作はできる。裏で押したアプリが前に出ることがある
        Ok(Err(e)) | Err(e) => eprintln!("UI Automation の AutoSetFocus を切れなかった（裏で押すと前に出ることがある）: {e}"),
    }
    Ok(UIAutomation::from(automation))
}

/// スタートメニューのアプリ一覧（PowerShell の Get-StartApps。ストアのアプリもふくむ）から、`name` に近いアプリの名前と ID
pub(super) fn start_app(name: &str) -> Option<(String, String)> {
    #[derive(serde::Deserialize)]
    struct App {
        #[serde(rename = "Name")]
        name: String,
        #[serde(rename = "AppID")]
        id: String,
    }
    let script = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress";
    let out = crate::chrome::hidden(std::process::Command::new("powershell"))
        .args(["-NoProfile", "-NonInteractive", "-Command", script])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let apps: Vec<App> = serde_json::from_str(text.trim()).ok()?;
    let names: Vec<String> = apps.iter().map(|a| a.name.clone()).collect();
    let i = crate::screen::files::best_name(&names, name)?;
    Some((apps[i].name.clone(), apps[i].id.clone()))
}

/// ファイル（ショートカット）やアプリを、エクスプローラーでダブルクリックしたときと同じように開く。開けたら true。
/// 使う人の作業のじゃまをしないよう、なるべくフォーカスを取らずに出す（アプリによっては前に出る）
pub(super) fn shell_open(target: &std::ffi::OsStr) -> bool {
    shell_open_with(target, std::ffi::OsStr::new(""))
}

/// ウェブページを、ふだんのブラウザで開く。どのアドレスを開いてよいかは、呼ぶ側が確かめる。
/// 使う人が自分で押したときに呼ぶので、ブラウザを前に出す
pub(crate) fn open_page(url: &str) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    shell_execute(std::ffi::OsStr::new(url), std::ffi::OsStr::new(""), SW_SHOWNORMAL)
}

/// `shell_open` に、渡すもの（コマンドの引数）をつけて開く
pub(super) fn shell_open_with(target: &std::ffi::OsStr, params: &std::ffi::OsStr) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNOACTIVATE;
    shell_execute(target, params, SW_SHOWNOACTIVATE)
}

fn shell_execute(target: &std::ffi::OsStr, params: &std::ffi::OsStr, show: windows::Win32::UI::WindowsAndMessaging::SHOW_WINDOW_CMD) -> bool {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{w, PCWSTR};
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::ShellExecuteW;
    let wide: Vec<u16> = target.encode_wide().chain(Some(0)).collect();
    let params: Vec<u16> = params.encode_wide().chain(Some(0)).collect();
    // ShellExecute は STA のスレッドで呼ぶ決まり。UI Automation のスレッド（MTA）で呼ぶと、実機で 20 秒ほど止まった
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let com = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
        let args = if params.len() > 1 { PCWSTR(params.as_ptr()) } else { PCWSTR::null() };
        let done = unsafe { ShellExecuteW(None, w!("open"), PCWSTR(wide.as_ptr()), args, None, show) };
        // 32 より大きければ開けた（ShellExecute の決まり）
        let _ = tx.send(done.0 as isize > 32);
        if com.is_ok() {
            unsafe { CoUninitialize() };
        }
    });
    // 返事が遅いときは、開いたものとしてウィンドウを探しはじめる
    rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or(true)
}

/// `top` の中の子のウィンドウ（孫もふくむ。見えているものだけ）
pub(super) fn child_windows(top: windows::Win32::Foundation::HWND) -> Vec<windows::Win32::Foundation::HWND> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumChildWindows, IsWindowVisible};
    unsafe extern "system" fn collect(hwnd: HWND, all: LPARAM) -> BOOL {
        // SAFETY: `all` は下の `EnumChildWindows` に渡した `Vec<HWND>` を指す
        unsafe { (*(all.0 as *mut Vec<HWND>)).push(hwnd) };
        true.into()
    }
    let mut all: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumChildWindows(Some(top), Some(collect), LPARAM(&mut all as *mut Vec<HWND> as isize));
    }
    all.retain(|&h| unsafe { IsWindowVisible(h) }.as_bool());
    all.truncate(200);
    all
}

/// いちばん上のウィンドウ
pub(super) struct TopWindow {
    pub hwnd: windows::Win32::Foundation::HWND,
    pub pid: u32,
    pub title: String,
    pub minimized: bool,
}

/// デスクトップに出ている（最小化をふくむ）タイトルのある、いちばん上のウィンドウ。前にあるものから順に。
/// 見えないもの・隠れている（cloaked。ほかの仮想デスクトップ、止まっているストアのアプリ）もの・ツールのウィンドウは入れない
/// ただし `moved`（「NEMU.」の仮想デスクトップに移したウィンドウ）は、隠れていても入れる
pub(super) fn top_windows_with(moved: &[isize]) -> Vec<TopWindow> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible,
        GWL_EXSTYLE, WS_EX_TOOLWINDOW,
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
            if !IsWindowVisible(hwnd).as_bool() || GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
                return None;
            }
            let mut cloaked = 0u32;
            let read = DwmGetWindowAttribute(
                hwnd,
                DWMWA_CLOAKED,
                &mut cloaked as *mut u32 as *mut std::ffi::c_void,
                std::mem::size_of::<u32>() as u32,
            );
            if read.is_ok() && cloaked != 0 && !moved.contains(&(hwnd.0 as isize)) {
                return None;
            }
            let minimized = IsIconic(hwnd).as_bool();
            let mut rect = RECT::default();
            let sized = GetWindowRect(hwnd, &mut rect).is_ok() && rect.right > rect.left && rect.bottom > rect.top;
            if !minimized && !sized {
                return None;
            }
            let mut buffer = [0u16; 512];
            let length = GetWindowTextW(hwnd, &mut buffer);
            let title = String::from_utf16_lossy(&buffer[..length.max(0) as usize]).trim().to_string();
            if title.is_empty() {
                return None;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            Some(TopWindow { hwnd, pid, title, minimized })
        })
        .collect()
}

/// 画面の点（物理ピクセル）にある、いちばん外のウィンドウ
pub(super) fn root_at(x: i32, y: i32) -> Option<windows::Win32::Foundation::HWND> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    unsafe {
        let child = WindowFromPoint(POINT { x, y });
        if child.is_invalid() {
            return None;
        }
        let root = GetAncestor(child, GA_ROOT);
        Some(if root.is_invalid() { child } else { root })
    }
}

/// 最小化したウィンドウを、前に出さずに（フォーカスを取らずに）元の大きさに戻す。戻したら true
pub(super) fn restore(hwnd: windows::Win32::Foundation::HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{IsIconic, ShowWindow, SW_SHOWNOACTIVATE};
    unsafe {
        if !IsIconic(hwnd).as_bool() {
            return false;
        }
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
    }
    true
}

/// Windows の再生コントロール（SMTC。音楽・動画のアプリが Windows に「いま再生中」を知らせるしくみ）で、
/// 再生・一時停止・次・前・停止を頼む。`app`（実行ファイルの名前）が空なら、いま再生しているアプリに頼む。
/// そのアプリが SMTC に出ていない・音量のキーなら false
pub(in crate::screen) fn smtc_command(vk: u16, app: &str) -> windows::core::Result<bool> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager as Manager;
    if !matches!(vk, 0xB0..=0xB3) {
        return Ok(false);
    }
    let manager = Manager::RequestAsync()?.join()?;
    let session = if app.is_empty() {
        manager.GetCurrentSession().ok()
    } else {
        let stem = app.to_lowercase().trim_end_matches(".exe").to_string();
        let sessions = manager.GetSessions()?;
        (0..sessions.Size()?).filter_map(|i| sessions.GetAt(i).ok()).find(|s| {
            s.SourceAppUserModelId()
                .is_ok_and(|id| id.to_string().to_lowercase().contains(&stem))
        })
    };
    let Some(session) = session else { return Ok(false) };
    let asked = match vk {
        0xB3 => session.TryTogglePlayPauseAsync()?,
        0xB0 => session.TrySkipNextAsync()?,
        0xB1 => session.TrySkipPreviousAsync()?,
        _ => session.TryStopAsync()?,
    };
    asked.join()
}

/// 本物のメディアキーと同じ知らせを送る（拡張キーの印をつける。印がないと受け取らないアプリがある）
pub(in crate::screen) fn send_media_key(vk: u16) -> Result<(), String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VIRTUAL_KEY,
    };
    let scan = unsafe { MapVirtualKeyW(u32::from(vk), MAPVK_VK_TO_VSC) } as u16;
    let key = |flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: VIRTUAL_KEY(vk), wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    };
    let inputs = [key(KEYEVENTF_EXTENDEDKEY), key(KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent == 2 {
        Ok(())
    } else {
        Err("メディアキーを送れなかった".into())
    }
}

/// そのプロセスの音の大きさ（0〜1）の、`samples` 回（0.1 秒ごと）測ったうちのいちばん大きい値。
/// 音のセッションがなければ（音を出すアプリでなければ）None。いまの出力先のスピーカー・ヘッドホンで測る
pub(in crate::screen) fn loudness(pid: u32, samples: usize) -> Option<f32> {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
    use windows::Win32::Media::Audio::{
        eMultimedia, eRender, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    let meters: Vec<IAudioMeterInformation> = unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
        let manager: IAudioSessionManager2 = device.Activate(CLSCTX_ALL, None).ok()?;
        let sessions = manager.GetSessionEnumerator().ok()?;
        (0..sessions.GetCount().ok()?)
            .filter_map(|i| sessions.GetSession(i).ok())
            .filter(|c| c.cast::<IAudioSessionControl2>().is_ok_and(|c2| c2.GetProcessId().ok() == Some(pid)))
            .filter_map(|c| c.cast::<IAudioMeterInformation>().ok())
            .collect()
    };
    if meters.is_empty() {
        return None;
    }
    let mut loudest = 0.0f32;
    for i in 0..samples {
        for m in &meters {
            loudest = loudest.max(unsafe { m.GetPeakValue() }.unwrap_or(0.0));
        }
        if i + 1 < samples {
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }
    Some(loudest)
}

/// プロセスの実行ファイルの名前（chrome.exe など）。読めなければ空
pub(in crate::screen) fn process_name(pid: u32) -> String {
    process_path(pid).rsplit(['\\', '/']).next().unwrap_or("").to_string()
}

/// プロセスの実行ファイルの場所。読めなければ空
pub(super) fn process_path(pid: u32) -> String {
    use windows::core::PWSTR;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    unsafe {
        let Ok(handle) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            return String::new();
        };
        let mut buffer = [0u16; 1024];
        let mut size = buffer.len() as u32;
        let read = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, PWSTR(buffer.as_mut_ptr()), &mut size);
        let _ = CloseHandle(handle);
        if read.is_err() {
            return String::new();
        }
        String::from_utf16_lossy(&buffer[..size as usize])
    }
}

/// `pid` の、見えているいちばん大きいウィンドウ。`moved`（「NEMU.」の仮想デスクトップに移したウィンドウ）は、見えていなくてもよい
pub(super) fn find_window(automation: &UIAutomation, pid: u32, moved: &[isize]) -> Result<UIElement, String> {
    let root = automation.get_root_element().map_err(err)?;
    let mine = automation
        .create_property_condition(UIProperty::ProcessId, Variant::from(pid as i32), None)
        .map_err(err)?;
    root.find_all(TreeScope::Children, &mine)
        .map_err(err)?
        .into_iter()
        .filter_map(|w| {
            let rect = w.get_bounding_rectangle().ok()?;
            let area = i64::from(rect.get_width()) * i64::from(rect.get_height());
            let away = w.get_native_window_handle().is_ok_and(|h| moved.contains(&(windows::Win32::Foundation::HWND::from(h).0 as isize)));
            (area > 0 && (away || !w.is_offscreen().unwrap_or(true))).then_some((area, w))
        })
        .max_by_key(|(area, _)| *area)
        .map(|(_, w)| w)
        .ok_or_else(|| "ウィンドウが見つからない（閉じられた？）".to_string())
}
