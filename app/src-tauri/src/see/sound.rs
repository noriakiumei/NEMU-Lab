//! 1 つのアプリ（とその子）が出している音だけを取る（WASAPI のプロセスごとのループバック。Microsoft の説明では、ビルド 20348（Windows 11 など）から）。
//! 混ぜる前の音なので、ほかのアプリの通話や、ネム自身の声は入らない。読んだものは、呼んだ側のメモリにだけ置く

use std::mem::ManuallyDrop;
use std::sync::mpsc::{sync_channel, SyncSender};
use std::time::Duration;

use windows::core::{implement, Interface, Ref, HRESULT};
use windows::Win32::Foundation::{CloseHandle, HANDLE};
use windows::Win32::Media::Audio::{
    ActivateAudioInterfaceAsync, IActivateAudioInterfaceAsyncOperation, IActivateAudioInterfaceCompletionHandler, IActivateAudioInterfaceCompletionHandler_Impl,
    IAudioCaptureClient, IAudioClient, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_EVENTCALLBACK, AUDCLNT_STREAMFLAGS_LOOPBACK,
    AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0, AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
    PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE, VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX,
};
use windows::Win32::System::Com::StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0};
use windows::Win32::System::Com::{CoInitializeEx, BLOB, COINIT_MULTITHREADED};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::System::Variant::VT_BLOB;

use super::ears::RATE;

/// 波形の形式の番号：小数（IEEE float）
const FLOAT: u16 = 3;
const CHANNELS: u16 = 2;
/// 貯めておける長さ（100 ナノ秒の単位）。0.2 秒
const BUFFER: i64 = 2_000_000;
/// 中身は無音、の印
const SILENT: u32 = 2;
/// 開くのを待つ長さ
const OPEN_LIMIT: Duration = Duration::from_secs(3);

/// 音を開き終えたと、別のスレッドで呼ばれる
#[implement(IActivateAudioInterfaceCompletionHandler)]
struct Opened(SyncSender<()>);

impl IActivateAudioInterfaceCompletionHandler_Impl for Opened_Impl {
    fn ActivateCompleted(&self, _: Ref<IActivateAudioInterfaceAsyncOperation>) -> windows::core::Result<()> {
        let _ = self.0.try_send(());
        Ok(())
    }
}

/// 音が届いた知らせ
struct Ready(HANDLE);

impl Drop for Ready {
    fn drop(&mut self) {
        // SAFETY: 自分で作ったものを、1 回だけ閉じる
        let _ = unsafe { CloseHandle(self.0) };
    }
}

pub struct AppSound {
    // 並びの順に片づく。知らせは、音を閉じてから閉じる
    capture: IAudioCaptureClient,
    client: IAudioClient,
    ready: Ready,
}

impl AppSound {
    /// 開けなければ None（古い Windows など）。読むスレッドで呼ぶ
    pub fn open(pid: u32) -> Option<Self> {
        // SAFETY: このスレッドの COM を用意する（スレッドが終わるまで片づけない）。`params` と `variant` は、開き終わるまで生きている（時間切れのときは、Windows がまだ読むかもしれないので、捨てずに残す）。
        // `variant` は借りたものを指すだけなので、片づけ（PropVariantClear）を呼ばせない
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let mut params = Box::new(AUDIOCLIENT_ACTIVATION_PARAMS {
                ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
                Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                    ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS { TargetProcessId: pid, ProcessLoopbackMode: PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE },
                },
            });
            let blob = BLOB { cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32, pBlobData: (&raw mut *params).cast() };
            let variant = Box::new(ManuallyDrop::new(PROPVARIANT {
                Anonymous: PROPVARIANT_0 {
                    Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 { vt: VT_BLOB, wReserved1: 0, wReserved2: 0, wReserved3: 0, Anonymous: PROPVARIANT_0_0_0 { blob } }),
                },
            }));
            let (send, opened) = sync_channel(1);
            let handler: IActivateAudioInterfaceCompletionHandler = Opened(send).into();
            let doing = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, &IAudioClient::IID, Some(&raw const **variant), &handler).ok()?;
            if opened.recv_timeout(OPEN_LIMIT).is_err() {
                std::mem::forget((params, variant));
                return None;
            }
            let (mut result, mut client) = (HRESULT(0), None);
            doing.GetActivateResult(&mut result, &mut client).ok()?;
            result.ok().ok()?;
            let client: IAudioClient = client?.cast().ok()?;
            let frame = CHANNELS * 4;
            let format = WAVEFORMATEX { wFormatTag: FLOAT, nChannels: CHANNELS, nSamplesPerSec: RATE, nAvgBytesPerSec: RATE * u32::from(frame), nBlockAlign: frame, wBitsPerSample: 32, cbSize: 0 };
            let flags = AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM;
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER, 0, &format, None).ok()?;
            let ready = Ready(CreateEventW(None, false, false, None).ok()?);
            client.SetEventHandle(ready.0).ok()?;
            let capture: IAudioCaptureClient = client.GetService().ok()?;
            client.Start().ok()?;
            Some(Self { capture, client, ready })
        }
    }

    /// 届くのを少し待って、届いた分を足す（左右は平均して 1 つに）。もう読めなければ false
    pub fn read(&mut self, into: &mut Vec<f32>) -> bool {
        // SAFETY: GetBuffer が返した `frames` 個（1 個は CHANNELS × f32）だけを読み、読み終えたら ReleaseBuffer で返す
        unsafe {
            WaitForSingleObject(self.ready.0, 100);
            loop {
                let Ok(size) = self.capture.GetNextPacketSize() else { return false };
                if size == 0 {
                    return true;
                }
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                if self.capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                    return false;
                }
                let frames_read = frames as usize;
                if flags & SILENT != 0 || data.is_null() {
                    into.resize(into.len() + frames_read, 0.0);
                } else {
                    let each = usize::from(CHANNELS);
                    let samples = data.cast::<f32>();
                    into.extend((0..frames_read).map(|i| (0..each).map(|c| samples.add(i * each + c).read_unaligned()).sum::<f32>() / each as f32));
                }
                if self.capture.ReleaseBuffer(frames).is_err() {
                    return false;
                }
            }
        }
    }
}

impl Drop for AppSound {
    fn drop(&mut self) {
        // SAFETY: 読むのをやめるだけ
        let _ = unsafe { self.client.Stop() };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 音の機器がない PC（CI）では開けないこともある。開けても開けなくても、落ちず、止まらずに戻る
    #[test]
    fn opening_and_reading_comes_back() {
        let started = std::time::Instant::now();
        let mut sound = Vec::new();
        let opened = AppSound::open(std::process::id()).map(|mut app| (0..3).all(|_| app.read(&mut sound)));
        println!("開けた・読めた：{opened:?}、{} 個", sound.len());
        assert!(started.elapsed() < Duration::from_secs(10));
        assert!(sound.iter().all(|s| s.abs() < 1e-3), "何も鳴らしていない");
    }
}
