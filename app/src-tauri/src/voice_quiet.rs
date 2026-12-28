//! Windows の音量が 0 かミュートで、声が聞こえないかを見る（NEMU-Lab #76）。読むだけで、音量・ミュート・出力先は変えない
use serde::Serialize;

/// 声が聞こえない理由
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Quiet {
    Muted,
    Zero,
}

/// 音量（0〜1）とミュートから、聞こえない理由を決める。Windows の画面で 0% と出る大きさは 0 とみる
#[cfg_attr(not(windows), allow(dead_code))]
fn reason(volume: f32, muted: bool) -> Option<Quiet> {
    if muted {
        Some(Quiet::Muted)
    } else if volume < 0.005 {
        Some(Quiet::Zero)
    } else {
        None
    }
}

/// いまの出力先で、声が聞こえない理由。聞こえるはずのとき・読めないときは None
#[tauri::command(async)]
pub fn voice_quiet() -> Option<Quiet> {
    level().and_then(|(volume, muted)| reason(volume, muted))
}

/// いまの出力先の音量（0〜1）と、ミュートか
#[cfg(not(windows))]
pub fn level() -> Option<(f32, bool)> {
    None
}

#[cfg(windows)]
pub fn level() -> Option<(f32, bool)> {
    use windows::Win32::{
        Media::Audio::{eConsole, eRender, Endpoints::IAudioEndpointVolume, IMMDeviceEnumerator, MMDeviceEnumerator},
        System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED},
    };
    // SAFETY: 初めて呼ぶスレッドのために COM を用意し、成功した回だけ片づける。中で作ったものは片づける前に捨てる
    unsafe {
        let ready = CoInitializeEx(None, COINIT_MULTITHREADED).is_ok();
        let look = || -> windows::core::Result<(f32, bool)> {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let volume: IAudioEndpointVolume = devices.GetDefaultAudioEndpoint(eRender, eConsole)?.Activate(CLSCTX_ALL, None)?;
            Ok((volume.GetMasterVolumeLevelScalar()?, volume.GetMute()?.as_bool()))
        };
        let found = look().ok();
        if ready {
            CoUninitialize();
        }
        found
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_muted_or_zero_volume_is_quiet() {
        assert_eq!(reason(0.5, false), None);
        assert_eq!(reason(0.01, false), None);
        assert_eq!(reason(0.0, false), Some(Quiet::Zero));
        assert_eq!(reason(0.0049, false), Some(Quiet::Zero));
        assert_eq!(reason(0.5, true), Some(Quiet::Muted));
        assert_eq!(serde_json::to_string(&Some(Quiet::Muted)).unwrap(), "\"muted\"");
    }
}
