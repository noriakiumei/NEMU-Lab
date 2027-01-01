use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(windows)]
mod silence;

#[derive(Default)]
pub struct Cue(Mutex<Session>);

#[derive(Default)]
struct Session {
    generation: u64,
    snapshot: CueSnapshot,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
pub struct CueConfig {
    pub topics: Vec<String>,
    pub name: String,
    pub features: String,
    pub save: bool,
}

#[derive(Clone, Default, serde::Serialize)]
pub struct CueSnapshot {
    revision: u64,
    config: Option<CueConfig>,
    quiet: bool,
    unavailable: bool,
}

impl Session {
    fn publish(&mut self, app: &AppHandle) {
        self.snapshot.revision += 1;
        let _ = app.emit("cue-session", &self.snapshot);
    }
}

#[tauri::command]
pub fn cue_status(cue: State<'_, Cue>) -> CueSnapshot {
    cue.0.lock().unwrap().snapshot.clone()
}

#[tauri::command]
pub fn configure_cue(app: AppHandle, cue: State<'_, Cue>, config: Option<CueConfig>) {
    let config = config.filter(|config| !config.topics.is_empty());
    let mut session = cue.0.lock().unwrap();
    let was_enabled = session.snapshot.config.is_some();
    let enabled = config.is_some();
    session.snapshot.config = config;
    if was_enabled == enabled {
        session.publish(&app);
        return;
    }

    session.generation += 1;
    let generation = session.generation;
    session.snapshot.quiet = false;
    session.snapshot.unavailable = false;
    session.publish(&app);
    drop(session);

    if enabled {
        std::thread::spawn(move || {
            if monitor(&app, generation).is_err() {
                let cue = app.state::<Cue>();
                let mut session = cue.0.lock().unwrap();
                if session.generation == generation {
                    session.snapshot.unavailable = true;
                    session.snapshot.quiet = false;
                    session.publish(&app);
                }
            }
        });
    }
}

#[cfg(windows)]
fn monitor(app: &AppHandle, generation: u64) -> Result<(), windows::core::Error> {
    use silence::{Notice, Silence};
    use std::time::{Duration, Instant};
    use windows::Win32::Media::Audio::{
        eCapture, eMultimedia, eRender, EDataFlow, Endpoints::IAudioMeterInformation,
        IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    struct ComApartment;
    impl Drop for ComApartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    // Windows のピーク値（0〜1）だけを読む。キャプチャ用ストリームは開かない。
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let _apartment = ComApartment;
    let devices: IMMDeviceEnumerator =
        unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)? };
    let meter = |flow: EDataFlow| -> windows::core::Result<IAudioMeterInformation> {
        unsafe {
            devices
                .GetDefaultAudioEndpoint(flow, eMultimedia)?
                .Activate(CLSCTX_ALL, None)
        }
    };
    let speakers = meter(eRender)?;
    let microphone = meter(eCapture)?;
    let mut silence = Silence::default();
    let cue = app.state::<Cue>();
    loop {
        {
            let mut session = cue.0.lock().unwrap();
            if session.generation != generation {
                return Ok(());
            }
            let (output, input) = unsafe { (speakers.GetPeakValue()?, microphone.GetPeakValue()?) };
            if let Some(notice) = silence.sample(Instant::now(), output, input) {
                session.snapshot.quiet = matches!(notice, Notice::Show);
                session.publish(app);
            }
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

#[cfg(not(windows))]
fn monitor(_app: &AppHandle, _generation: u64) -> Result<(), ()> {
    Err(())
}
