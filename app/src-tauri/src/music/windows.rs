//! Windows で、スピーカーに出ている音の大きさ（WASAPI の音量メーター）と、再生コントロール（SMTC）を読む

use std::time::{Duration, Instant};

use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eMultimedia, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_SHAREMODE_SHARED,
    AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED};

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

/// 波形の形式の番号：整数（PCM）・小数（IEEE float）・くわしい形式が後ろに続く（EXTENSIBLE）
const FORMAT_PCM: u16 = 1;
const FORMAT_FLOAT: u16 = 3;
const FORMAT_EXTENSIBLE: u16 = 0xFFFE;
/// 読むまでに貯めておける長さ（100 ナノ秒の単位）。0.2 秒
const BUFFER: i64 = 2_000_000;
/// バッファーの中身は無音、の印
const SILENT: u32 = 2;
/// 時刻が正しくない、の印
const NO_TIME: u32 = 4;

fn device_id(device: &IMMDevice) -> Option<String> {
    // SAFETY: GetId が確保した文字を、写してから CoTaskMemFree で返す
    unsafe {
        let id = device.GetId().ok()?;
        let text = id.to_string().ok();
        CoTaskMemFree(Some(id.as_ptr() as *const _));
        text
    }
}

/// Windows の細かい時計（秒）。WASAPI が音に付ける時刻と同じ数え方
pub fn clock() -> f64 {
    let (mut now, mut each) = (0i64, 0i64);
    // SAFETY: 渡した場所に値を書くだけ。Windows XP から後は失敗しない
    unsafe {
        let _ = QueryPerformanceCounter(&mut now);
        let _ = QueryPerformanceFrequency(&mut each);
    }
    now as f64 / each.max(1) as f64
}

/// サンプルの入れ方
#[derive(Clone, Copy, PartialEq)]
enum Sample {
    Float32,
    Int16,
    Int32,
}

/// いまの出力先に出ている音の波形（WASAPI のループバック）。録音の許可は要らない。全部のアプリの音を混ぜたあとのもの。
/// 読んだ波形は、呼び出し側が音の鳴り始めの強さを出すのに使うだけで、どこにも残さない
pub struct Loopback {
    client: IAudioClient,
    capture: IAudioCaptureClient,
    rate: f64,
    channels: usize,
    sample: Sample,
    /// 出力先の名前（Windows が決めるもの）
    id: String,
}

impl Loopback {
    /// 開けなければ None（出力先がない・知らない形式）
    pub fn open() -> Option<Self> {
        init_com();
        // SAFETY: COM は、すぐ上で初期化した。`format` は GetMixFormat が確保したもので、読んだあと CoTaskMemFree で返す。
        // 形式が EXTENSIBLE のとき、後ろに続く分（cbSize）があることを確かめてから、その形で読む
        unsafe {
            let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
            let device = devices.GetDefaultAudioEndpoint(eRender, eMultimedia).ok()?;
            let client: IAudioClient = device.Activate(CLSCTX_ALL, None).ok()?;
            let format = client.GetMixFormat().ok()?;
            let WAVEFORMATEX { wFormatTag: tag, nChannels: channels, nSamplesPerSec: rate, wBitsPerSample: bits, cbSize: extra, .. } = format.read_unaligned();
            let tag = if tag == FORMAT_EXTENSIBLE && extra >= 22 {
                // SubFormat の先頭が、形式の番号
                (format as *const WAVEFORMATEXTENSIBLE).read_unaligned().SubFormat.data1 as u16
            } else {
                tag
            };
            let sample = match (tag, bits) {
                (FORMAT_FLOAT, 32) => Some(Sample::Float32),
                (FORMAT_PCM, 16) => Some(Sample::Int16),
                (FORMAT_PCM, 32) => Some(Sample::Int32),
                _ => None,
            };
            let started = sample.filter(|_| channels > 0 && rate > 0).and_then(|sample| {
                client.Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, BUFFER, 0, format, None).ok()?;
                let capture: IAudioCaptureClient = client.GetService().ok()?;
                client.Start().ok()?;
                Some((capture, sample))
            });
            CoTaskMemFree(Some(format as *const _));
            let (capture, sample) = started?;
            let id = device_id(&device).unwrap_or_default();
            Some(Self { id, client, capture, rate: f64::from(rate), channels: usize::from(channels), sample })
        }
    }

    /// いまも、使う人が選んでいる出力先か。分からなければ true（開き直し続けないように）
    pub fn is_default(&self) -> bool {
        // SAFETY: COM は `open` で、このスレッドで初期化した
        let now = unsafe {
            CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL).and_then(|devices| devices.GetDefaultAudioEndpoint(eRender, eMultimedia))
        };
        now.ok().and_then(|device| device_id(&device)).is_none_or(|id| id == self.id)
    }

    /// 1 秒あたりのサンプルの数
    pub fn rate(&self) -> f64 {
        self.rate
    }

    /// 前に読んでから貯まった波形を、1 サンプルずつ `each` に渡す（左右を混ぜたもの・左・右。左右に分かれていなければ、3 つとも同じ）。読めなくなったら false（出力先が替わったなど）
    pub fn read(&mut self, mut each: impl FnMut(f64, f64, f64)) -> bool {
        self.read_timed(|_, sum, left, right| each(sum, left, right))
    }

    /// `read` と同じ。`each` の 1 つ目は、そのサンプルが出力に渡った時刻（`clock` と同じ数え方）
    pub fn read_timed(&mut self, mut each: impl FnMut(f64, f64, f64, f64)) -> bool {
        loop {
            // SAFETY: GetBuffer が返した `data` は、ReleaseBuffer まで `frames` フレーム分（フレームは channels 個のサンプル）読める
            unsafe {
                match self.capture.GetNextPacketSize() {
                    Ok(0) => return true,
                    Ok(_) => {}
                    Err(_) => return false,
                }
                let mut data = std::ptr::null_mut::<u8>();
                let mut frames = 0u32;
                let mut flags = 0u32;
                let mut at = 0u64;
                if self.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, Some(&mut at)).is_err() {
                    return false;
                }
                let silent = flags & SILENT != 0 || data.is_null();
                // 時刻が分からない印が付いていたら、いま届いたものとみる
                let since = if flags & NO_TIME != 0 { clock() - f64::from(frames) / self.rate } else { at as f64 / TICKS };
                for frame in 0..frames as usize {
                    let mut sum = 0.0;
                    let mut sides = [0.0; 2];
                    if !silent {
                        for channel in 0..self.channels {
                            let at = frame * self.channels + channel;
                            let value = match self.sample {
                                Sample::Float32 => f64::from((data as *const f32).add(at).read_unaligned()),
                                Sample::Int16 => f64::from((data as *const i16).add(at).read_unaligned()) / 32768.0,
                                Sample::Int32 => f64::from((data as *const i32).add(at).read_unaligned()) / 2_147_483_648.0,
                            };
                            sum += value;
                            if channel == 0 {
                                sides = [value; 2];
                            } else if channel == 1 {
                                sides[1] = value;
                            }
                        }
                    }
                    each(since + frame as f64 / self.rate, sum / self.channels as f64, sides[0], sides[1]);
                }
                if self.capture.ReleaseBuffer(frames).is_err() {
                    return false;
                }
            }
        }
    }
}

impl Drop for Loopback {
    fn drop(&mut self) {
        // SAFETY: 読むのをやめるだけ
        let _ = unsafe { self.client.Stop() };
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

    /// 名前が `app` で始まるアプリが、再生中と知らせているか
    pub fn plays(&mut self, app: &str) -> bool {
        if self.manager.is_none() {
            self.manager = Manager::RequestAsync().and_then(|a| a.join()).ok();
        }
        let Some(sessions) = self.manager.as_ref().and_then(|manager| manager.GetSessions().ok()) else { return false };
        (0..sessions.Size().unwrap_or(0)).filter_map(|i| sessions.GetAt(i).ok()).any(|s| {
            s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).is_ok_and(|st| st == Status::Playing)
                && s.SourceAppUserModelId().is_ok_and(|id| id.to_string().to_lowercase().starts_with(app))
        })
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
        // シークレットウィンドウの曲は、ブラウザが曲名を隠して知らせるので、曲名のない音にする（渡さず、記録もしない。決定 102）
        let (title, artist): (String, String) = if super::heard::hidden_by_browser(&title, &artist) { Default::default() } else { (title, artist) };
        let (position, length) = timeline(&session).unwrap_or_default();
        Media { playing: true, track: format!("{app}\n{title}\n{artist}"), title, artist, position, length, read_at: Some(std::time::Instant::now()) }
    }
}

/// 1601 年（Windows の時刻の始まり）から 1970 年までの秒
const EPOCH_1601: f64 = 11_644_473_600.0;
/// Windows の時間の単位（100 ナノ秒）が、1 秒にいくつあるか
const TICKS: f64 = 1e7;

/// 曲の何秒目か・曲の長さ（秒）。教えてくれないアプリは、長さが 0 で届く
fn timeline(session: &Session) -> Option<(Option<f64>, Option<f64>)> {
    let line = session.GetTimelineProperties().ok()?;
    let length = line.EndTime().ok()?.Duration as f64 / TICKS;
    if length <= 0.0 {
        return None;
    }
    // 届くのは、アプリが最後に知らせたときの場所。そこから進んだ分を足す
    let told = line.LastUpdatedTime().ok()?.UniversalTime as f64 / TICKS - EPOCH_1601;
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs_f64();
    let rate = session.GetPlaybackInfo().and_then(|p| p.PlaybackRate()).and_then(|r| r.Value()).unwrap_or(1.0);
    let position = line.Position().ok()?.Duration as f64 / TICKS + (now - told).max(0.0) * rate;
    Some(((position <= length + super::OVERRUN).then_some(position), Some(length)))
}

/// このスレッドで COM を使えるようにする（スレッドが終わるまで片づけない）
fn init_com() {
    // SAFETY: 引数なしの初期化。2 回目以降・別の形で初期化済みでも、失敗が返るだけ
    let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
}
