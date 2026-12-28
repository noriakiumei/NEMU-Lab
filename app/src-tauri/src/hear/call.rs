//! ほかのアプリがマイクを使っているか（Discord などで通話しているか）。どのアプリかは調べず、残さない

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 見直す間隔
const EVERY: Duration = Duration::from_secs(3);

static ON: AtomicBool = AtomicBool::new(false);
static LOOKED: Mutex<Option<Instant>> = Mutex::new(None);

/// 通話しているか。前に調べた答えをすぐ返し、古ければ、別のスレッドで調べ直す
pub fn on() -> bool {
    let mut looked = LOOKED.lock().unwrap_or_else(|e| e.into_inner());
    if looked.is_none_or(|at| at.elapsed() > EVERY) {
        *looked = Some(Instant::now());
        std::thread::spawn(|| ON.store(used(), Ordering::SeqCst));
    }
    ON.load(Ordering::SeqCst)
}

/// 通話しているかを、その場で調べて待つ（待ち受けを使っていないと、`on` の答えは古いことがある）
pub fn now() -> bool {
    let used = used();
    ON.store(used, Ordering::SeqCst);
    *LOOKED.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    used
}

/// NEMU. のほかに、マイクの音を取っている最中のアプリがあるか。調べられなければ、ないとみる
fn used() -> bool {
    apps(false).is_some_and(|apps| apps.iter().any(Option::is_some))
}

#[cfg(not(windows))]
pub fn apps(_: bool) -> Option<Vec<Option<u32>>> {
    None
}

/// NEMU. のほかに、音を出している（`out`）・マイクの音を取っている最中のアプリの番号。
/// 調べられなかった相手は、中の None。何も調べられなければ、外の None
#[cfg(windows)]
pub fn apps(out: bool) -> Option<Vec<Option<u32>>> {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{eCapture, eRender, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
    let own = std::process::id();
    // SAFETY: このスレッドのために COM を用意し、成功した回だけ片づける。中で作ったものは片づける前に捨てる
    unsafe {
        let ready = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let look = || -> windows::core::Result<Vec<Option<u32>>> {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let ends = devices.EnumAudioEndpoints(if out { eRender } else { eCapture }, DEVICE_STATE_ACTIVE)?;
            // 調べられない機器や相手があっても、ほかを見る
            let on = |i| -> windows::core::Result<Vec<Option<u32>>> {
                let sessions = ends.Item(i)?.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)?.GetSessionEnumerator()?;
                let active = |j| -> windows::core::Result<Option<u32>> {
                    let session = sessions.GetSession(j)?;
                    let pid = session.cast::<IAudioSessionControl2>()?.GetProcessId()?;
                    Ok((session.GetState()? == AudioSessionStateActive && pid != own && pid != 0).then_some(pid))
                };
                Ok((0..sessions.GetCount()?).filter_map(|j| active(j).map_or(Some(None), |pid| pid.map(Some))).collect())
            };
            Ok((0..ends.GetCount()?).flat_map(|i| on(i).unwrap_or_else(|_| vec![None])).collect())
        };
        let found = look().ok();
        if ready {
            CoUninitialize();
        }
        found
    }
}
