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

#[cfg(not(windows))]
fn used() -> bool {
    false
}

/// NEMU. のほかに、マイクの音を取っている最中のアプリがあるか。調べられなければ、ないとみる
#[cfg(windows)]
fn used() -> bool {
    use windows::core::Interface;
    use windows::Win32::Media::Audio::{eCapture, AudioSessionStateActive, IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator, DEVICE_STATE_ACTIVE};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
    let own = std::process::id();
    // SAFETY: このスレッドのために COM を用意し、成功した回だけ片づける。中で作ったものは片づける前に捨てる
    unsafe {
        let ready = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let look = || -> windows::core::Result<bool> {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let mics = devices.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)?;
            // 調べられないマイクや相手があっても、ほかを見る
            let others = |i| -> windows::core::Result<bool> {
                let sessions = mics.Item(i)?.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None)?.GetSessionEnumerator()?;
                let active = |j| -> windows::core::Result<bool> {
                    let session = sessions.GetSession(j)?;
                    let pid = session.cast::<IAudioSessionControl2>()?.GetProcessId()?;
                    Ok(session.GetState()? == AudioSessionStateActive && pid != own && pid != 0)
                };
                Ok((0..sessions.GetCount()?).any(|j| active(j).unwrap_or(false)))
            };
            Ok((0..mics.GetCount()?).any(|i| others(i).unwrap_or(false)))
        };
        let used = look().unwrap_or(false);
        if ready {
            CoUninitialize();
        }
        used
    }
}
