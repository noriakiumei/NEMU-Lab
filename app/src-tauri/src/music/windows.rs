//! Windows で、スピーカーに出ている音の大きさ（WASAPI の音量メーター）と、再生コントロール（SMTC）を読む

use std::time::{Duration, Instant};

use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{eMultimedia, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

use super::Media;

/// 出力先（スピーカー・ヘッドホン）を変えたときに追いつくよう、ときどき測り直す
const REOPEN: Duration = Duration::from_secs(5);

/// いまの出力先の音量メーター。全部のアプリの音を混ぜたあとの大きさを測る
pub struct Meter {
    meter: Option<IAudioMeterInformation>,
    opened: Option<Instant>,
}

impl Meter {
    pub fn new() -> Self {
        init_com();
        Self { meter: None, opened: None }
    }

    /// いちばん大きいところ（0〜1）。測れなければ 0
    pub fn peak(&mut self) -> f64 {
        if self.opened.is_none_or(|at| at.elapsed() > REOPEN) {
            self.meter = open_meter();
            self.opened = Some(Instant::now());
        }
        let Some(meter) = &self.meter else { return 0.0 };
        // SAFETY: 値を読むだけ
        unsafe { meter.GetPeakValue() }.map_or(0.0, f64::from)
    }
}

fn open_meter() -> Option<IAudioMeterInformation> {
    // SAFETY: COM はこのスレッドで初期化してある
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
        device.Activate(CLSCTX_ALL, None).ok()
    }
}

/// 再生コントロール（SMTC）
pub struct Smtc {
    manager: Option<Manager>,
}

impl Smtc {
    pub fn new() -> Self {
        init_com();
        Self { manager: None }
    }

    /// 再生中のアプリがあるかと、その曲
    pub fn read(&mut self) -> Media {
        if self.manager.is_none() {
            self.manager = Manager::RequestAsync().and_then(|a| a.join()).ok();
        }
        let Some(manager) = &self.manager else { return Media::default() };
        let Ok(sessions) = manager.GetSessions() else { return Media::default() };
        let playing = (0..sessions.Size().unwrap_or(0))
            .filter_map(|i| sessions.GetAt(i).ok())
            .find(|s| s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).is_ok_and(|st| st == Status::Playing));
        let Some(session) = playing else { return Media::default() };
        let app = session.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();
        let (title, artist) = session
            .TryGetMediaPropertiesAsync()
            .and_then(|a| a.join())
            .map(|p| {
                (
                    p.Title().map(|h| h.to_string()).unwrap_or_default(),
                    p.Artist().map(|h| h.to_string()).unwrap_or_default(),
                )
            })
            .unwrap_or_default();
        Media { playing: true, track: format!("{app}\n{title}\n{artist}") }
    }
}

/// このスレッドで COM を使えるようにする（スレッドが終わるまで片づけない）
fn init_com() {
    // SAFETY: 引数なしの初期化。2 回目以降・別の形で初期化済みでも、失敗が返るだけ
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
}
