//! 声で話しかける（#569）。キー（既定は Copilot キー。設定で変えられる）を押しているあいだだけマイクの音を取り、離したら、この PC の中で文字にして、チャットに送る。
//! 待ち受け（#624）をオンにすると、キーを押さなくても、話した区切り（Silero VAD で見つける）ごとに文字にして送る。
//! 文字起こしは sherpa-onnx と、日本語のモデル（既定は ReazonSpeech。設定で替えられる。`hear/model.rs`）。API キーもお金も使わず、音声はファイルに残さない。外へ送るのは、本人が設定でオンにしたときの Antigravity だけ（決定 092）。
//! 既定のモデル（約 150 MB）は、初めて使うときに Hugging Face からダウンロードする。決めた理由は docs/decisions/033-voice-input.md

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::Mutex;
use tauri::AppHandle;
use tauri_plugin_global_shortcut::{Modifiers, Shortcut, ShortcutState};

use crate::messages::{send_to_body, show_state, AgentState, BodyCommand, Emotion};

/// sherpa-onnx が使う ONNX Runtime を、Windows 付属の古い版ではなく同梱の版で読み込む
#[cfg(windows)]
mod runtime;
/// Copilot キーの Windows の設定を書きかえる・元に戻す（レジストリの読み書きは、インストーラーの同意を読むのにも使う）
pub(crate) mod copilot_key;
/// 小さい声を、聞き取りやすい大きさにそろえる
#[cfg_attr(not(windows), allow(dead_code))]
mod gain;
/// PC から出ている音が、マイクに入ったぶんを消す
#[cfg(windows)]
mod echo;
/// 話し終わりと決まる前の「少し黙った」を見つける
#[cfg_attr(not(windows), allow(dead_code))]
mod pause;
/// NEMU. が話しているあいだの割り込みを見分ける（決定 080）
mod over;
/// 待ち受けのマイクが止まっていないかを見る
#[cfg_attr(not(windows), allow(dead_code))]
mod mic;
#[cfg_attr(not(windows), allow(dead_code))]
mod nod;
/// 名前を呼んだだけのときの、すぐの返事（決定 108）
#[cfg_attr(not(windows), allow(dead_code))]
pub mod hail;
#[cfg(windows)]
mod maai;
mod local;
/// 声の会話の、返事までの時間を測る（決定 088）
pub mod pace;
pub mod predict;
/// 文字起こしのモデルの一覧と、どれを使うか
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) mod model;
/// 文字起こしのあとの直し（キャラの名前・句読点）
#[cfg_attr(not(windows), allow(dead_code))]
mod words;
/// 声の高さと抑揚を測る（決定 089）
mod tone;
pub mod kind;
/// 声の調子を、表情と話し方に使うかを決める（決定 091）
pub(crate) mod feel;
/// 聞こえた声が、登録した声とどれだけ似ているかを記録する（決定 082）
pub(crate) mod who;
/// 聞いたことばに答えるかを決める（決定 083）
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) mod gate;
/// 顔の向きで、NEMU. に話しているかを見分ける試し（決定 111）
#[cfg_attr(not(windows), allow(dead_code))]
pub mod facing;
/// 聞こえた声が全部通る入口（決定 100）
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) mod entry;
/// ほかのアプリがマイクを使っているか（通話しているか）
pub mod call;

/// 押しているあいだ話を聞くキーの既定（#624）。Copilot キーは Win+Shift+F23 として届くので、キーボードのフックで受ける（`copilot`）
pub const COPILOT: &str = "Copilot";
/// Copilot キーのない PC で使うキーの例（設定の画面で選べる）
pub const FALLBACK: &str = "Ctrl+Shift+M";

/// 話を聞くキー：Copilot キーか、ふつうのショートカットキー
#[derive(Clone, Debug, PartialEq)]
pub enum Key {
    Copilot,
    Shortcut(String, Shortcut),
}

impl Key {
    /// 設定に書いた文字から。読めなければ None
    pub fn parse(text: &str) -> Option<Key> {
        let text = text.trim();
        if text.eq_ignore_ascii_case(COPILOT) {
            return Some(Key::Copilot);
        }
        let shortcut = text.parse::<Shortcut>().ok()?;
        // 文字だけのキーを登録すると、ふだん打つ文字が入らなくなる。Ctrl・Alt・Win のどれかか、F キーだけにする
        let function = format!("{:?}", shortcut.key).starts_with('F');
        let held = shortcut.mods.intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER);
        (held || function).then(|| Key::Shortcut(text.to_string(), shortcut))
    }

    /// 画面に出す名前
    pub fn label(&self) -> String {
        match self {
            Key::Copilot => "Copilot キー".into(),
            Key::Shortcut(text, _) => text.clone(),
        }
    }

    fn text(&self) -> String {
        match self {
            Key::Copilot => COPILOT.into(),
            Key::Shortcut(text, _) => text.clone(),
        }
    }
}

static CURRENT: Mutex<Option<Key>> = Mutex::new(None);

fn current_key() -> Key {
    CURRENT.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or(Key::Copilot)
}

fn key_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    Some(app.path().app_data_dir().ok()?.join("hear").join("key"))
}

/// いまのキーが、押されたショートカットキーか（`shortcut.rs` のハンドラーから）
pub fn is_key(pressed: &Shortcut) -> bool {
    matches!(current_key(), Key::Shortcut(_, shortcut) if shortcut == *pressed)
}

/// 起動したとき：保存したキー（なければ Copilot キー）で受けはじめる。Copilot キーのフックも始める
pub fn register_key(app: &AppHandle) {
    let saved = key_file(app).and_then(|path| std::fs::read_to_string(path).ok()).and_then(|text| Key::parse(&text));
    use_key(app, saved.unwrap_or(Key::Copilot));
    start_copilot(app);
}

/// Copilot キーを NEMU. の入力に置き換えるか（インストーラーか設定で選ぶ。初期値はオフ）。
/// オンにすると、変える前の値を残してから Windows の Copilot キーの設定を NEMU. に書きかえ（`copilot_key.rs`）、
/// NEMU. が動いているあいだは、キーボードのフックでキーを受け取る。オフ・アンインストールで、残した値に戻す
static REPLACE: AtomicBool = AtomicBool::new(false);
/// この PC で Copilot キーが押されたのを見たか（Windows から Copilot キーの有無を確かめる方法がないため、押されたら覚える）
static SEEN: AtomicBool = AtomicBool::new(false);

fn copilot_file(app: &AppHandle, name: &str) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    Some(app.path().app_data_dir().ok()?.join("hear").join(name))
}

fn write_flag(app: &AppHandle, name: &str, on: bool) -> Result<(), String> {
    let path = copilot_file(app, name).ok_or("アプリのデータのフォルダがない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, if on { "on" } else { "off" }).map_err(|e| e.to_string())
}

fn read_flag(app: &AppHandle, name: &str) -> bool {
    copilot_file(app, name).is_some_and(|path| std::fs::read_to_string(path).is_ok_and(|text| text.trim() == "on"))
}

/// Copilot キーの置き換えの状態（設定の画面とセットアップに出す）
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopilotState {
    /// この PC で使えるか（Windows だけ）
    pub available: bool,
    /// この PC で Copilot キーが押されたのを見たか
    pub seen: bool,
    /// NEMU. の入力に置き換えているか
    pub replace: bool,
    /// Windows の設定を書きかえられなかった理由。null なら書きかえた（または、オフで書きかえていない）
    pub windows_error: Option<String>,
}

pub fn copilot_state() -> CopilotState {
    CopilotState {
        available: cfg!(windows),
        seen: SEEN.load(Ordering::SeqCst),
        replace: REPLACE.load(Ordering::SeqCst),
        windows_error: WINDOWS_ERROR.lock().unwrap_or_else(|e| e.into_inner()).clone(),
    }
}

/// Copilot キーを NEMU. の入力に置き換える・元に戻す。次に起動したときも同じにする
/// Windows の設定を書きかえられなかったときでも、NEMU. が動いているあいだのフックでの置き換えは続ける
/// （書きかえられなかった理由は `CopilotState::windows_error` で設定の画面に出す）
pub fn copilot_replace_set(app: &AppHandle, on: bool) -> Result<(), String> {
    write_flag(app, "copilot", on)?;
    REPLACE.store(on, Ordering::SeqCst);
    sync_and_remember(app, on);
    sync_hook(app);
    Ok(())
}

/// Windows の設定を書きかえられなかった理由（書きかえられたら消える）
static WINDOWS_ERROR: Mutex<Option<String>> = Mutex::new(None);

fn sync_and_remember(app: &AppHandle, on: bool) {
    // 確認用の起動では、Windows の設定（PC に 1 つ）に触らない：ふだんのアプリの置き換えを、確認用のアプリが戻してしまわないようにする（NEMU-Lab #81）
    if crate::folder::isolated() {
        return;
    }
    let result = sync_windows_setting(app, on);
    if let Err(e) = &result {
        eprintln!("Copilot キーの Windows の設定をそろえられなかった: {e}");
    }
    *WINDOWS_ERROR.lock().unwrap_or_else(|e| e.into_inner()) = result.err();
}

/// Windows の Copilot キーの設定を、置き換えのオン・オフに合わせる（何回呼んでも同じ）
#[cfg(windows)]
fn sync_windows_setting(app: &AppHandle, on: bool) -> Result<(), String> {
    let mut registry = copilot_key::Registry;
    if on {
        copilot_key::apply(&mut registry, &app.config().identifier)
    } else {
        copilot_key::restore(&mut registry)
    }
}

#[cfg(not(windows))]
fn sync_windows_setting(_app: &AppHandle, _on: bool) -> Result<(), String> {
    Ok(())
}

/// 設定の画面から：Copilot キーの置き換えのオン・オフ
#[tauri::command]
pub fn hear_copilot_set(app: AppHandle, on: bool) -> Result<HearSettings, String> {
    copilot_replace_set(&app, on)?;
    Ok(hear_settings())
}

/// キーボードのフックが要るか：Copilot キーを置き換えているか、この PC に Copilot キーがあるかをまだ知らないとき。
/// フックがあると、どのアプリで打つキーも、1 つずつ NEMU. を通ってから届く。要らないときは外しておく
fn hook_needed(replace: bool, seen: bool) -> bool {
    replace || !seen
}

/// フックを、いまの設定に合わせて付ける・外す（何回呼んでも同じ）。
/// 設定を読んでから付け外しが終わるまでを 1 つずつにする（「初めて押した」と、オンへの切りかえが重なっても、外したままにしない）
fn sync_hook(app: &AppHandle) {
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    if !hook_needed(REPLACE.load(Ordering::SeqCst), SEEN.load(Ordering::SeqCst)) {
        copilot::stop();
        return;
    }
    let app = app.clone();
    let result = copilot::start(move |event| match event {
        copilot::Event::Seen => {
            if !SEEN.swap(true, Ordering::SeqCst) {
                let _ = write_flag(&app, "copilot-seen", true);
                use tauri::Emitter;
                let _ = app.emit("consent", crate::consent::consent_get(app.clone()));
                sync_hook(&app);
            }
        }
        copilot::Event::Down => on_key(&app, ShortcutState::Pressed),
        copilot::Event::Up => on_key(&app, ShortcutState::Released),
    });
    if let Err(e) = result {
        eprintln!("Copilot キーのフックを始められなかった: {e}");
    }
}

/// 起動したとき：Copilot キーの設定を読み、要ればフックを付ける。置き換えがオフのあいだは何も止めず、押されたことだけ覚える
fn start_copilot(app: &AppHandle) {
    let replace = read_flag(app, "copilot");
    REPLACE.store(replace, Ordering::SeqCst);
    // 入れ直し（アンインストーラーが戻す）や、途中で落ちたあとでも、Windows の設定を選んだとおりにそろえる
    sync_and_remember(app, replace);
    SEEN.store(read_flag(app, "copilot-seen"), Ordering::SeqCst);
    sync_hook(app);
}

/// キーを替える。前のキーは放す。登録できなければ NEMU. がそう言う
fn use_key(app: &AppHandle, key: Key) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let previous = CURRENT.lock().unwrap_or_else(|e| e.into_inner()).replace(key.clone());
    match previous {
        Some(Key::Shortcut(_, old)) => {
            let _ = app.global_shortcut().unregister(old);
        }
        Some(Key::Copilot) | None => {}
    }
    let result = match &key {
        // Copilot キーのフックは、置き換えの設定に合わせて付け外しする（`sync_hook`）
        Key::Copilot => Ok(()),
        Key::Shortcut(_, shortcut) => app.global_shortcut().register(*shortcut).map_err(|e| e.to_string()),
    };
    if let Err(e) = result {
        eprintln!("声で話しかけるキー {} を使えなかった: {e}", key.label());
        show_state(app, AgentState::Trouble, Some(&format!("{} はほかのアプリが使っていて、声で話しかけるキーにできなかった", key.label())));
    }
}

/// 設定の画面に返す、声で話しかける設定
#[derive(Clone, serde::Serialize)]
pub struct HearSettings {
    always: bool,
    copilot: CopilotState,
    key: String,
    label: String,
    /// Copilot キーのない PC 向けに、設定の画面で出すキーの例
    fallback: &'static str,
}

#[tauri::command]
pub fn hear_settings() -> HearSettings {
    let key = current_key();
    HearSettings { always: ALWAYS.load(Ordering::SeqCst), copilot: copilot_state(), key: key.text(), label: key.label(), fallback: FALLBACK }
}

/// 設定の画面から：話を聞くキーを替えて保存する
#[tauri::command]
pub fn hear_key_set(app: AppHandle, key: String) -> Result<HearSettings, String> {
    let key = Key::parse(&key).ok_or("Ctrl・Alt・Win のどれかと一緒に押すキーか、F1〜F24 のキーにしてください")?;
    if crate::shortcut::KEY.parse::<Shortcut>().ok() == match &key { Key::Shortcut(_, shortcut) => Some(*shortcut), Key::Copilot => None } {
        return Err(format!("{} はチャットを開くキーです", crate::shortcut::KEY));
    }
    let path = key_file(&app).ok_or("アプリのデータのフォルダがない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, key.text()).map_err(|e| e.to_string())?;
    use_key(&app, key);
    Ok(hear_settings())
}

/// 待ち受け（キーを押さずに聞く）がオンか
static ALWAYS: AtomicBool = AtomicBool::new(false);
/// 待ち受けで、使う人の声を聞いている途中か
static TALKING: AtomicBool = AtomicBool::new(false);

/// NEMU. の声が鳴り終えてからも、このあいだのマイクの音は、NEMU. の声の残り（部屋の響き・スピーカーの遅れ）として捨てる
const ECHO_TAIL: std::time::Duration = std::time::Duration::from_millis(800);

/// 音声入力のもの（設定・モデル）を置くフォルダ
fn home(app: &AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    Some(app.path().app_data_dir().ok()?.join("hear"))
}

fn always_file(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(home(app)?.join("always"))
}

/// 起動したとき：前にオンにしていれば、待ち受けを始める
pub fn setup(app: &AppHandle) {
    who::setup(app);
    let on = always_file(app).is_some_and(|path| std::fs::read_to_string(path).is_ok_and(|text| text.trim() == "on"));
    if on {
        ALWAYS.store(true, Ordering::SeqCst);
        start_listening(app);
    }
}

/// 設定の画面から：待ち受けのオン・オフ。次に起動したときも同じにする
#[tauri::command]
pub fn hear_always_set(app: AppHandle, on: bool) -> Result<HearSettings, String> {
    let path = always_file(&app).ok_or("アプリのデータのフォルダがない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, if on { "on" } else { "off" }).map_err(|e| e.to_string())?;
    if ALWAYS.swap(on, Ordering::SeqCst) != on {
        if on {
            start_listening(&app);
        } else {
            engine::stop_listening();
            show_words(&app, "");
            crate::voice::stage(&app, "終わり");
        }
    }
    Ok(hear_settings())
}

/// 待ち受けを始める。モデルがなければ先にダウンロードする
fn start_listening(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if !engine::model_ready(&app) || !engine::vad_ready(&app) {
            show_state(&app, AgentState::Working, Some("声を聞きとる準備をしているよ（はじめの 1 回だけ、約 150 MB）"));
            if let Err(e) = engine::download(&app) {
                eprintln!("文字起こしのモデルをダウンロードできなかった: {e}");
                show_state(&app, AgentState::Trouble, Some("声を聞きとる準備ができなかった（ネットにつながっているか見てね）"));
                listening_failed(&app);
                return;
            }
            show_state(&app, AgentState::Idle, None);
        }
        // はじめの声が来る前に、文字起こしのモデルを読み込んでおく
        let _ = engine::recognizer(&app);
        let on_voice = {
            let app = app.clone();
            move |talking: bool| {
                TALKING.store(talking, Ordering::SeqCst);
                if talking {
                    pace::listen();
                    *FOR_NEMU.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    show_words(&app, "");
                    // 起動してすぐは声のワーカーがまだいないので、話しはじめにも、呼ばれたときの声を頼んでおく
                    if hailing() {
                        crate::voice::send(&app, crate::voice::VoiceRequest::Hail { within: 0.0 });
                    }
                }
                // NEMU. が話しているあいだは、段階の表示を読み上げのほうに任せる
                if ALWAYS.load(Ordering::SeqCst) && !crate::voice::speaking() {
                    crate::voice::stage(&app, if talking { "聞いている" } else { "待ち受け中" });
                }
            }
        };
        let on_pause = {
            let app = app.clone();
            move |paused: Option<(engine::Audio, Option<who::Clip>)>| match paused {
                Some((audio, clip)) if ALWAYS.load(Ordering::SeqCst) && !crate::voice::speaking() => {
                    hail_check(&app, &audio, clip.as_ref());
                    let (tail, voice) = (audio.tail(ENDING_SECONDS), clip.clone());
                    prepare_early(&app, audio, clip, false);
                    check_ending(&app, tail, voice);
                }
                // 返事の声を作っているあいだの黙りは、用意はしないが、終わり方は見る（鳴りはじめたときに決める）
                Some((audio, clip)) if ALWAYS.load(Ordering::SeqCst) => {
                    forget_early();
                    check_ending(&app, audio.tail(ENDING_SECONDS), clip);
                }
                // 前の用意を、足したことばの代わりに使わない
                Some(_) | None => forget_early(),
            }
        };
        let on_lull = {
            let app = app.clone();
            move |audio: engine::Audio, clip: Option<who::Clip>| {
                if ALWAYS.load(Ordering::SeqCst) && !crate::voice::speaking() {
                    hail_check(&app, &audio, clip.as_ref());
                    if predict::on() {
                        prepare_early(&app, audio, clip, true);
                    }
                }
            }
        };
        let on_words = {
            let app = app.clone();
            move |audio: engine::Audio| {
                // 友達と通話しているあいだは、話した途中のことばを出さない。NEMU. への話しかけと分かってから出す
                let aside = || who::limits().words_on && (crowded() || call::on() && around(&audio, 0.0).since.is_none());
                if ALWAYS.load(Ordering::SeqCst) && !crate::voice::speaking() && !aside() {
                    words_so_far(&app, audio);
                }
            }
        };
        let on_nothing = {
            let app = app.clone();
            move || {
                forget_cut_in();
                show_words(&app, "");
            }
        };
        let on_segment = {
            let app = app.clone();
            move |audio: engine::Audio, mut clip: Option<who::Clip>| {
                // NEMU. 自身の声は、engine::listen が使う人の声と見分けて、捨ててある
                if !ALWAYS.load(Ordering::SeqCst) {
                    forget_early();
                    show_words(&app, "");
                    return;
                }
                if !crate::chat::is_answering() && !crate::voice::speaking() {
                    crate::voice::stage(&app, "文字にしている");
                }
                let heard_at = std::time::Instant::now();
                let around = around(&audio, patience());
                let cut_in = CUT_IN.lock().unwrap_or_else(|e| e.into_inner()).take();
                forget_cut_in();
                // 黙ってから先に文字にしてあれば、それを使う
                let since = std::time::Instant::now();
                let ahead = early_text();
                let lost = if ahead.is_none() { since.elapsed().as_secs_f32() } else { 0.0 };
                let (text, score, mut spent) = match ahead {
                    Some((text, score, measured, spent)) => {
                        if let Some(clip) = clip.as_mut() {
                            clip.measured = measured;
                        }
                        (text, score, pace::Spent { early: true, ..spent })
                    }
                    None => match both(&app, &audio, clip.as_mut()) {
                        Some((text, score, spent)) => (text, score, pace::Spent { lost, ..spent }),
                        None => return who::note(&app, clip, who::Part::Talk, who::Did::Dropped, None, Some(who::Judgement::NO_WORDS), None),
                    },
                };
                spent.got = Some(std::time::Instant::now());
                let voice = whose(score, clip.as_ref(), &audio);
                // ことばにならない声は、本人の声のとき（笑い声など）だけ。ほかは、物音かもしれない
                if !text.trim().is_empty() || voice == gate::Voice::Mine {
                    notice_voice(&app, voice, score, clip.as_ref(), &audio);
                }
                if text.trim().is_empty() {
                    // ゲームの音の消し残りなど。考えている・読み上げている返事に触らない
                    forget_early();
                    show_words(&app, "");
                    waiting(&app);
                    return who::note(&app, clip, who::Part::Talk, who::Did::Dropped, score, Some(who::Judgement::NO_WORDS), Some(""));
                }
                // 聞こえた声は、全部ここ（入口）を通る。AI に送るのは「ネムに話しかけた」だけ（決定 100）
                let said_again = local_on() && !call::on() && matches!(local::peek(&text, scene(false)), local::Route::Again { .. });
                let spoken = entry::Spoken { voice, text: &text, seconds: audio.seconds(), around: around.clone(), cut_in, said_again, at: heard_at };
                let decision = entry::door().take(&who::limits(), &spoken);
                // 向きの試し：記録だけで、ことばは流さない。別の人の声は、向きを見るまでもなく流している
                if crate::improvements::on(crate::improvements::FACE_ADDRESS) && matches!(voice, gate::Voice::Mine | gate::Voice::Any) {
                    let asked = crate::confirm::waiting() || crate::tasks::waiting_answer() || crate::tasks::toasted(crate::chat::Room::Nemu).is_some_and(|(_, text)| gate::wants_answer(&text));
                    let heard = facing::Heard { text: &text, why: decision.verdict.why, asked };
                    facing::note(&app, audio.ended(), audio.seconds(), heard, &around, cut_in.is_some(), decision.answer == entry::Answer::Talk);
                }
                let judged = who::Judgement { verdict: decision.verdict, letters: text.chars().count() };
                // 「宛てではないが気にする」は、体に知らせるだけ（ことばは渡さない）。どうするかは heed.rs が選ぶ（黙った反応だけ）
                if entry::tells_body(decision.answer, crate::chat::is_answering(), crate::voice::speaking()) {
                    use tauri::Emitter;
                    let _ = app.emit_to("main", "hear-notice", ());
                }
                if decision.answer != entry::Answer::Talk {
                    // 友達との話に戻ったら、会話が切れたとみる。だれの声か決められないものと、短いことば（「えっと」）と、返事が届く前から話していたことばでは決めない
                    if judged.letters > entry::SHORT_WORDS && judged.verdict.why == gate::Why::NotForNemu && matches!(voice, gate::Voice::Mine | gate::Voice::Any) && !around.busy && cut_in.is_none() {
                        gate::turned_away(heard_at);
                    }
                    forget_early();
                    show_words(&app, "");
                    waiting(&app);
                    return who::note(&app, clip, who::Part::Talk, who::Did::Ignored, score, Some(judged), Some(&text));
                }
                if hailing() {
                    // 名前を呼んだだけ：頭脳は呼ばず、呼ばれて返事したことだけ、次の会話に添える
                    if hail::only_call(decision.verdict.why == gate::Why::Called, decision.recall.is_some(), &text) {
                        hail_now(&app);
                        forget_early();
                        crate::chat::sound::forget();
                        crate::chat::note_local(text.trim(), HAILED);
                        show_words(&app, text.trim());
                        waiting(&app);
                        return who::note(&app, clip, who::Part::Talk, who::Did::Local, score, Some(judged), Some(&text));
                    }
                    // 呼んで返事をしたあとに、用件が続いた
                    if hail::replied() {
                        crate::chat::note_local("ネム", HAILED);
                    } else if around.attending && decision.verdict.why != gate::Why::Called {
                        // 呼んだあとの用件は 1 つまで。そのあとは、ふだんの決まり
                        hail::done();
                    }
                }
                // 返事を考えている・声を作っているあいだの言い足しでは、返事を止めない。ことばは取っておく（heard_text）
                if !crate::chat::is_answering() && !crate::voice::speaking() {
                    crate::voice::send(&app, crate::voice::VoiceRequest::stop(crate::voice::StopBy::Heard));
                }
                let felt = who::feel(clip.as_ref(), score, &text);
                if answered_here(&app, &text, felt, around.busy || cut_in.is_some()) {
                    return who::note_felt(&app, clip, who::Part::Talk, who::Did::Local, score, Some(judged), Some(&text), None);
                }
                let since = std::time::Instant::now();
                let as_sound = crate::chat::sound::fits(audio.samples(), audio.rate()) && who::may_send(&app, clip.as_ref(), score);
                spent.check = since.elapsed().as_secs_f32();
                if as_sound {
                    crate::chat::sound::offer(heard_at, &text, audio.samples(), audio.rate());
                } else {
                    crate::chat::sound::forget();
                }
                if let Some(missed) = &decision.recall {
                    // 先の用意には入っていないので、頼み直す
                    forget_early();
                    crate::chat::note_recalled(missed);
                }
                let said = pace::Said::now(Some(audio.ended()), heard_at).after(spent).feeling(felt, who::told(clip.as_ref(), felt)).differing(who::differs(clip.as_ref(), felt, &text));
                // 記録は、返事が決まってから。PASS なら、流したことばとして残す（文字は残さない）
                let record: crate::chat::Record = Box::new(who::held(&app, clip, score, Some(judged), text.clone(), felt, (audio.samples(), audio.rate())));
                heard_text(&app, text, false, said, Some(record));
            }
        };
        let on_over = {
            let app = app.clone();
            move |over: Overlap| match over {
                Overlap::Compare(audio) => compare(&app, audio),
                Overlap::Hush(on) => {
                    if !on {
                        *ACCEPTED.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    }
                    crate::voice::send(&app, crate::voice::VoiceRequest::Hush { on });
                }
                Overlap::Taken { stop } => {
                    pace::listen();
                    TALKING.store(true, Ordering::SeqCst);
                    *FOR_NEMU.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    *CUT_IN.lock().unwrap_or_else(|e| e.into_inner()) = ACCEPTED.lock().unwrap_or_else(|e| e.into_inner()).take().filter(|_| stop);
                    if !stop {
                        return;
                    }
                    crate::voice::send(&app, crate::voice::VoiceRequest::stop(crate::voice::StopBy::TalkedOver));
                    crate::voice::stage(&app, "聞いている");
                }
                Overlap::Judged { before, after, stopped } => {
                    let did = if stopped { who::Did::Stopped } else { who::Did::WentOn };
                    let said = COMPARED.lock().unwrap_or_else(|e| e.into_inner()).take();
                    who::note(&app, before, who::Part::Before, did, None, None, said.as_deref());
                    who::note(&app, after, who::Part::After, did, None, None, None);
                }
            }
        };
        let on_mic = {
            let app = app.clone();
            move |connected: bool| {
                if connected {
                    say(&app, "マイクがつながったよ。また聞いているね", Emotion::Happy);
                } else {
                    say(&app, "マイクの音が届かないよ…。つながったら、また聞くね", Emotion::Sad);
                }
            }
        };
        let on_breath = {
            let app = app.clone();
            move |spoken: f32, audio: engine::Audio, clip: Option<who::Clip>| nod_aloud(&app, spoken, audio, clip)
        };
        // 呼ばれたときの声を、先に作っておく（声のワーカー）
        crate::voice::send(&app, crate::voice::VoiceRequest::Hail { within: 0.0 });
        let on = Listened { voice: on_voice, words: on_words, pause: on_pause, segment: on_segment, nothing: on_nothing, patience, lull: on_lull, over: on_over, answer: || ANSWER.lock().unwrap_or_else(|e| e.into_inner()).take(), mic: on_mic, breath: on_breath };
        forget_cut_in();
        let listened = engine::listen(&app, |from| crate::voice::sounded_since(from, ECHO_TAIL), on);
        forget_early();
        TALKING.store(false, Ordering::SeqCst);
        if let Err(e) = listened {
            eprintln!("待ち受けを始められなかった: {e}");
            say(&app, "マイクが見つからなかった…", Emotion::Sad);
            listening_failed(&app);
        }
    });
}

/// 待ち受けで起きたことを受け取るところ（`engine::listen`）
#[cfg_attr(not(windows), allow(dead_code))]
struct Listened<V, W, P, S, N, T, O, D, M, B, L> {
    voice: V,
    words: W,
    pause: P,
    segment: S,
    nothing: N,
    patience: T,
    /// 話している途中の 0.3 秒の黙り。ここまでの声（改善 `guess-reply` がオンのときだけ）
    lull: L,
    /// NEMU. が話しているあいだに、声らしい音が重なったとき
    over: O,
    /// 前に比べたことば（`Overlap::Compare`）が、NEMU. のことばと違ったか。1 回だけ答える
    answer: D,
    /// マイクがつながらない（false）・またつながった（true）とき
    mic: M,
    /// 話している途中の息つぎ（nod.rs）。ここまで話した長さ（秒）と、その終わりのほうの声
    breath: B,
}

/// NEMU. が話しているあいだに重なった声について、頼むこと（over.rs）
#[cfg_attr(not(windows), allow(dead_code))]
enum Overlap {
    /// このことばが、NEMU. のことばと違うか比べる
    Compare(engine::Audio),
    /// 声を休める・続ける
    Hush(bool),
    /// 使う人の番になった。stop なら、声を止める（鳴り終えたあとも話しているだけなら、NEMU. に話しているとは限らないので、止めない）
    Taken { stop: bool },
    /// 声を休めて（「待って」などでは、休めずに）決めた。その前とあとの音を、記録に渡す
    Judged { before: Option<who::Clip>, after: Option<who::Clip>, stopped: bool },
}

/// 鳴っている鼻歌を、ことばにしたもの
#[cfg_attr(not(windows), allow(dead_code))]
const HUMMED: &str = "ふんふんふーん";

static ANSWER: Mutex<Option<over::Answer>> = Mutex::new(None);
/// 割り込んでよいとした、最後の答え
static ACCEPTED: Mutex<Option<over::Answer>> = Mutex::new(None);
/// 割り込みを決めたことを、すべて忘れる
fn forget_cut_in() {
    for answer in [&ANSWER, &ACCEPTED, &CUT_IN] {
        *answer.lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

/// いま聞いている話が、NEMU. の声を止めた割り込みなら、そのわけ。言い終えたら消す
static CUT_IN: Mutex<Option<over::Answer>> = Mutex::new(None);

/// 割り込みとみたときの、重なって聞こえたことば。記録（who.rs）に渡すまで、メモリーにだけ置く
static COMPARED: Mutex<Option<String>> = Mutex::new(None);

/// 重なって聞こえたことばを文字にして、NEMU. のことばと違うかを見る
fn compare(app: &AppHandle, audio: engine::Audio) {
    if !engine::model_ready(app) || WORDS_BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let answer = engine::compare(&app, &audio).ok().and_then(|(answer, heard)| {
            let answer = answer.filter(|answer| may_cut_in(&app, *answer, &heard, &audio));
            if answer.is_some() {
                *COMPARED.lock().unwrap_or_else(|e| e.into_inner()) = Some(heard);
            }
            answer
        });
        WORDS_BUSY.store(false, Ordering::SeqCst);
        // 比べているあいだに鳴り終わっていれば、次に鳴る声に使わない
        if crate::voice::sounded_since(std::time::Instant::now(), std::time::Duration::ZERO) {
            if answer.is_some() {
                *ACCEPTED.lock().unwrap_or_else(|e| e.into_inner()) = answer;
            }
            *ANSWER.lock().unwrap_or_else(|e| e.into_inner()) = answer;
        }
    });
}

/// NEMU. の話に割り込んでよいことばか（決定 083）。だれの声か決められないあいだは、次に比べるまで待つ
fn may_cut_in(app: &AppHandle, answer: over::Answer, heard: &str, audio: &engine::Audio) -> bool {
    let limits = who::limits();
    let voice = || gate::voice(&limits, limits.voice_on.then(|| who::score(app, audio.samples())).flatten().map(|score| score.value), audio.seconds());
    match answer {
        over::Answer::Stop => voice() != gate::Voice::Other,
        // ことばのほうが、早く決められる
        over::Answer::Differs => gate::may_cut_in(&limits, voice, audio.seconds(), heard, call::on() || crowded()),
    }
}

/// まわりに人がいるらしいか（入口が覚えている）
pub fn crowded() -> bool {
    entry::door().crowded(std::time::Instant::now())
}

/// 待ち受けに戻ったことを出す。NEMU. が考えている・話しているあいだは、その段階のままにする
fn waiting(app: &AppHandle) {
    if !crate::chat::is_answering() && !crate::voice::speaking() {
        crate::voice::stage(app, "待ち受け中");
    }
}

/// 呼ばれて返事したことを、次の会話に添える言い方。鳴らした声は、声のワーカーが選ぶので、ことばは言わない
const HAILED: &str = "（呼ばれて、こちらを向いて聞いた）";

/// 名前を呼んだだけのときに、すぐ返事をするか。ネムがいるときだけ（声がネムのもの）
fn hailing() -> bool {
    who::limits().hail_on && crate::memory::active() == crate::memory::Owner::Nemu
}

/// 聞く体勢になって、短い声を返す。同じ話で 2 回は返さない。返事をしたら true
fn hail_now(app: &AppHandle) -> bool {
    use tauri::Emitter;
    let _ = app.emit_to("main", "hear-call", ());
    // NEMU. の声が鳴っているあいだは重ねない
    if crate::voice::speaking() || !hail::claim(hail::now().0) {
        return false;
    }
    if hail::clean() {
        crate::voice::send(app, crate::voice::VoiceRequest::Hail { within: 1.5 });
    }
    true
}

/// 短い黙りのところで、名前を呼んだだけかを確かめる。そうなら、文字起こしの終わりと話し終わりを待たずに返事をする
fn hail_check(app: &AppHandle, audio: &engine::Audio, clip: Option<&who::Clip>) {
    if !hailing() || audio.seconds() >= hail::SHORT || hail::replied() || !engine::model_ready(app) || !hail::check(hail::now()) {
        return;
    }
    let (talk, voiced) = hail::now();
    let (app, audio, clip) = (app.clone(), audio.clone(), clip.cloned());
    let around = around(&audio, pause::PAUSE);
    let quiet = audio.ended().elapsed().as_secs_f32();
    std::thread::spawn(move || {
        let still = || hail::now() == (talk, voiced);
        let since = std::time::Instant::now();
        let (text, score, words) = std::thread::scope(|scope| {
            let score = clip.as_ref().map(|clip| scope.spawn(|| who::score_while(&app, &clip.voice, still)));
            let text = engine::transcribe(&app, &audio).ok();
            let words = since.elapsed().as_secs_f32();
            (text, score.and_then(|score| score.join().ok().flatten()), words)
        });
        let Some(text) = text.filter(|text| hail::bare(text) && still()) else { return };
        let voice = since.elapsed().as_secs_f32() - words;
        let spoken = entry::Spoken { voice: whose(score, clip.as_ref(), &audio), text: &text, seconds: audio.seconds(), around, cut_in: None, said_again: false, at: audio.ended() };
        if entry::door().look(&who::limits(), &spoken).answer != entry::Answer::Talk {
            return;
        }
        // 体勢は、声より先に
        use tauri::Emitter;
        let _ = app.emit_to("main", "hear-call", ());
        std::thread::sleep(hail::GRACE.saturating_sub(audio.ended().elapsed()));
        if !still() {
            return;
        }
        if hail_now(&app) {
            hail::note(hail::Timing { quiet, words, voice, total: audio.ended().elapsed().as_secs_f32() });
        }
    });
}

/// `audio` を話しはじめたときの、まわりのようす。`quiet` は、話し終えてからの長さ（秒）
fn around(audio: &engine::Audio, quiet: f32) -> gate::Around {
    around_since(audio.seconds() + quiet)
}

/// `seconds` 秒前に話しはじめたときの、まわりのようす
fn around_since(seconds: f32) -> gate::Around {
    let spoken = std::time::Duration::from_secs_f32(seconds);
    let now = std::time::Instant::now();
    let began = now.checked_sub(spoken).unwrap_or(now);
    gate::Around { attending: hailing() && hail::attending(began), ..gate::around(began, crate::chat::is_answering() || crate::voice::speaking(), crate::voice::ended(), call::on()) }
}

/// 待ち受けで聞いた声は、だれのものか
fn whose(score: Option<who::Score>, clip: Option<&who::Clip>, audio: &engine::Audio) -> gate::Voice {
    gate::voice(&who::limits(), score.map(|score| score.value), clip.map_or(audio.seconds(), |clip| clip.seconds))
}

/// 使う人が話している途中か
#[cfg_attr(not(windows), allow(dead_code))]
pub fn talking() -> bool {
    TALKING.load(Ordering::SeqCst)
}

/// 言い終えた声に、本人か・ほかの声かの札を付ける（決定 097）。返事をするかには使わない
fn notice_voice(app: &AppHandle, voice: gate::Voice, score: Option<who::Score>, clip: Option<&who::Clip>, audio: &engine::Audio) {
    use crate::notice::{change, mic, seconds_at};
    let ended = seconds_at(audio.ended());
    let mut said = said(voice, score.and_then(|score| score.value), clip, ended - f64::from(audio.seconds()), ended);
    // 長い声の前のほうの点数と、画面への知らせで、返事を待たせない
    let (app, clip) = (app.clone(), clip.filter(|_| mic::is_clear(&said)).cloned());
    std::thread::spawn(move || {
        if let Some(clip) = clip {
            said.before = who::scores_before(&app, &clip);
        }
        change(&app, |shelf| mic::hear(shelf, &said));
    });
}

/// 札を付けるのに使うこと。`began`・`ended` は、アプリを開いてからの秒
fn said(voice: gate::Voice, score: Option<f32>, clip: Option<&who::Clip>, began: f64, ended: f64) -> crate::notice::mic::Said {
    let (laughed, sang) = who::laughs_or_sings(clip);
    crate::notice::mic::Said {
        voice,
        score,
        before: Vec::new(),
        began,
        ended,
        seconds: clip.map_or(0.0, |clip| clip.seconds),
        doubtful: clip.is_none_or(|clip| !clip.clean || clip.reading),
        laughed,
        sang,
    }
}

/// 言い終えた声を文字にするのと並べて、点数を出し、調子を測る（`Clip::measured` に入れる）。文字にできなければ None
fn both(app: &AppHandle, audio: &engine::Audio, clip: Option<&mut who::Clip>) -> Option<(String, Option<who::Score>, pace::Spent)> {
    let (text, score, measured, spent) = std::thread::scope(|scope| {
        let sound = clip.as_deref();
        let score = sound.map(|clip| scope.spawn(|| pace::timed(|| who::score(app, &clip.voice))));
        let measured = sound.map(|clip| scope.spawn(|| pace::timed(|| who::measure(app, clip))));
        let (text, stt) = pace::timed(|| transcribed(app, audio));
        let score = score.and_then(|score| score.join().ok());
        let measured = measured.and_then(|measured| measured.join().ok());
        let spent = pace::Spent {
            stt: Some(stt),
            score: score.map(|(_, span)| span),
            score_ms: score.and_then(|(score, _)| score).map(|score| score.ms),
            tone: measured.map(|(_, span)| span),
            ..Default::default()
        };
        (text, score.and_then(|(score, _)| score), measured.and_then(|(measured, _)| measured), spent)
    });
    if let Some(clip) = clip {
        clip.measured = measured;
    }
    Some((text?, score, spent))
}

/// 話している途中の文字の番号。新しい声・話し終わりで進め、遅れてできた前の文字を出さない
static WORDS: AtomicU64 = AtomicU64::new(0);
/// 途中の文字を作っているところか。重ねて作らない
static WORDS_BUSY: AtomicBool = AtomicBool::new(false);

/// 話している途中：ここまでの声を文字にして、画面に出す。チャットには送らない
fn words_so_far(app: &AppHandle, audio: engine::Audio) {
    if !engine::model_ready(app) || WORDS_BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let number = WORDS.load(Ordering::SeqCst);
    let app = app.clone();
    std::thread::spawn(move || {
        let text = engine::transcribe(&app, &audio);
        WORDS_BUSY.store(false, Ordering::SeqCst);
        if let Ok(text) = text {
            let _turn = WORDS_TURN.lock().unwrap_or_else(|e| e.into_inner());
            if WORDS.load(Ordering::SeqCst) == number && !text.trim().is_empty() {
                emit_words(&app, text.trim(), false);
            }
        }
    });
}

/// 聞き終わったことばを画面に出す。空なら消す。作りかけの途中の文字は、もう出さない
fn show_words(app: &AppHandle, text: &str) {
    let _turn = WORDS_TURN.lock().unwrap_or_else(|e| e.into_inner());
    WORDS.fetch_add(1, Ordering::SeqCst);
    emit_words(app, text, true);
}

/// 画面に出すことば。done は、話し終わったか
#[derive(Clone, serde::Serialize)]
struct HeardWords<'a> {
    text: &'a str,
    done: bool,
}

/// 番号を見て（進めて）から送り終わるまでを、1 つずつにする。遅れてできた途中の文字が、「終わり」のあとに出ないように
static WORDS_TURN: Mutex<()> = Mutex::new(());

fn emit_words(app: &AppHandle, text: &str, done: bool) {
    use tauri::Emitter;
    // 待ち受けのことばは、チャットの画面には出さない（返すと決まったら、発言として出る。決定 100）。消すのは両方
    let to_chat = text.is_empty() || !ALWAYS.load(Ordering::SeqCst);
    for window in ["main", "settings"].into_iter().filter(|window| *window == "main" || to_chat) {
        let _ = app.emit_to(window, "heard-words", HeardWords { text, done });
    }
}

/// 先に始めた用意（決定 071）の番号。話が続いたら進める（前の番号の用意は、もう要らない）
static EARLY: AtomicU64 = AtomicU64::new(0);
/// 先に文字にしたことばと、声の点数と、声の調子
type Early = (String, Option<who::Score>, Option<who::Measured>, pace::Spent);
/// その受け取り口
static EARLY_TEXT: Mutex<Option<Receiver<Early>>> = Mutex::new(None);
/// いまの用意（番号）で、黙ってから話し終わりとみるまでの長さ（秒）。番号が違えば pause::WAIT（決定 079）
static PATIENCE: Mutex<(u64, f32)> = Mutex::new((0, pause::WAIT));
/// 先の文字起こしが終わるのを、話し終わってから待つ長さ。過ぎたら、ふつうに文字にする
const EARLY_WAIT: std::time::Duration = std::time::Duration::from_secs(15);

/// 並べて出した点数と調子を受け取り、かかった時刻をまとめる
fn results(stt: pace::Span, score: &Receiver<(Option<who::Score>, pace::Span)>, measured: &Receiver<(Option<who::Measured>, pace::Span)>) -> (Option<who::Score>, Option<who::Measured>, pace::Spent) {
    let (score, measured) = (score.recv().ok(), measured.recv().ok());
    let spent = pace::Spent {
        stt: Some(stt),
        score: score.map(|(_, span)| span),
        score_ms: score.and_then(|(score, _)| score).map(|score| score.ms),
        tone: measured.map(|(_, span)| span),
        ..Default::default()
    };
    (score.and_then(|(score, _)| score), measured.and_then(|(measured, _)| measured), spent)
}

/// 0.3 秒の黙りで頭脳に渡した用意の番号（`EARLY`）。そのあと声がなければ、0.9 秒の黙りでは作り直さない
static LULLED: AtomicU64 = AtomicU64::new(u64::MAX);

/// 少し黙ったとき：ここまでの声を文字にし、返事の用意を始める。使う人には何も見せない。
/// `lull` は 0.3 秒の黙り（決定 103）。言い終えた形か、予測に当たったときだけ頭脳に渡す
fn prepare_early(app: &AppHandle, audio: engine::Audio, clip: Option<who::Clip>, lull: bool) {
    if !lull && LULLED.load(Ordering::SeqCst) == EARLY.load(Ordering::SeqCst) {
        return;
    }
    forget_early();
    let number = EARLY.load(Ordering::SeqCst);
    // 文字にし終わるまでは、終わり方が分からないので、いちばん長く待つ。0.3 秒の黙りは、まだ話の途中かもしれないので決めない
    if !lull {
        be_patient(number, pause::wait(words::Ending::Open));
    }
    let (tx, rx) = channel();
    *EARLY_TEXT.lock().unwrap_or_else(|e| e.into_inner()) = Some(rx);
    // 考えはじめる前の、会話のようすで決める
    let around = around(&audio, pause::PAUSE);
    // 文字にするのと並べて出す（返事を遅らせない）
    let (scored, score) = channel();
    let (measures, measured) = channel();
    if let Some(clip) = clip.clone() {
        let (app, sound) = (app.clone(), clip.voice.clone());
        let toned = app.clone();
        std::thread::spawn(move || scored.send(pace::timed(|| who::score_while(&app, &sound, || EARLY.load(Ordering::SeqCst) == number))));
        std::thread::spawn(move || measures.send(pace::timed(|| who::measure(&toned, &clip))));
    } else {
        drop((scored, measures));
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let still = || EARLY.load(Ordering::SeqCst) == number;
        // 失敗したら何も渡さない（話し終わってから、ふつうに文字にする）
        let since = std::time::Instant::now();
        let Some(text) = engine::model_ready(&app).then(|| engine::transcribe(&app, &audio).ok()).flatten() else {
            be_patient(number, pause::WAIT);
            return;
        };
        if still() {
            pace::transcribed(since);
        }
        let stt = (since, std::time::Instant::now());
        let text = text.trim().to_string();
        // 名前を呼んだだけ：用件が続くかを長めに待ち、頭脳には渡さない（`hail_check` が返事をする）
        if hailing() && hail::bare(&text) {
            if !lull {
                be_patient(number, pause::wait(words::Ending::Open));
            }
            let (score, measured, spent) = results(stt, &score, &measured);
            let _ = tx.send((text, score, measured, spent));
            return;
        }
        let ending = words::ending(&text);
        // 0.3 秒の黙りで渡さないなら、ここまで。0.9 秒の黙りで、あらためて用意する
        let hand = !lull || ending == words::Ending::Done || ending == words::Ending::Either && predict::hits(&text);
        if hand {
            be_patient(number, pause::wait(ending));
        }
        let (score, measured, spent) = results(stt, &score, &measured);
        let _ = tx.send((text.clone(), score, measured, spent));
        if text.is_empty() || !hand || !still() {
            return;
        }
        // NEMU. への話しかけでなければ、頭脳に送らない・うなずかない
        let spoken = entry::Spoken { voice: whose(score, clip.as_ref(), &audio), text: &text, seconds: audio.seconds(), around: around.clone(), cut_in: None, said_again: false, at: audio.ended() };
        let pass = entry::door().look(&who::limits(), &spoken).answer == entry::Answer::Talk;
        *FOR_NEMU.lock().unwrap_or_else(|e| e.into_inner()) = Some(pass);
        if !pass {
            return;
        }
        // 話が続きそうなら、声を出さずにうなずいて、聞いていることを見せる（決定 086）
        if !lull && ending != words::Ending::Done && !nodded_just_now() {
            use tauri::Emitter;
            let _ = app.emit_to("main", "hear-nod", ());
        }
        // まだ続く形なら、頭脳には渡さない（ほとんどが捨てる返事になる）。この PC の中で返すことば・言い直しも、先に渡さない
        if ending != words::Ending::Open && !(local_on() && local::peek(&text, scene(around.busy)) != local::Route::Ai) {
            if lull {
                LULLED.store(number, Ordering::SeqCst);
            }
            crate::chat::early::start(&app, &text, still);
        }
    });
}

/// 短い声かけに、この PC の中で返すか（決定 099）。設定でオンにした、ネムがいるときだけ
fn local_on() -> bool {
    crate::improvements::on(crate::improvements::LOCAL_REPLY) && crate::memory::active() == crate::memory::Owner::Nemu
}

/// いまの、ことばのほかのようす。`busy` は、呼ぶ側だけが知っている理由
fn scene(busy: bool) -> local::Scene {
    local::Scene {
        // 通知で見せただけのひとこと（`told` を通らない）でたずねていれば、それも待っているとみる
        asked: gate::waits_answer() || crate::confirm::waiting() || crate::tasks::waiting_answer() || crate::tasks::toasted(crate::chat::Room::Nemu).is_some_and(|(_, text)| gate::wants_answer(&text)),
        heavy: crate::talk::heavy(crate::memory::Owner::Nemu),
        call: call::on(),
        // 雑談を作っているあいだも AI に渡して、雑談のほうに譲らせる
        busy: busy || crate::chat::is_busy() || crate::voice::speaking() || !LATER.lock().unwrap_or_else(|e| e.into_inner()).is_empty(),
    }
}

/// 話し終わったことばに、AI に送らずに返せれば返して true。言い直し・呼び直しなら、前のことばを頭脳に伝えて false
fn answered_here(app: &AppHandle, text: &str, feel: Option<feel::Feel>, cut_in: bool) -> bool {
    if !local_on() {
        return false;
    }
    let mut scene = scene(cut_in);
    scene.heavy |= feel == Some(feel::Feel::Quiet);
    match local::take(text, scene) {
        local::Route::Ai => {
            gate::answered();
            false
        }
        local::Route::Again { said, reply } => {
            gate::answered();
            // 相づちを繰り返しただけなら、返事を強いない
            let must = reply != local::Reply::Nod || local::form(text).is_none();
            crate::chat::note_again(&said, reply.told(), must);
            false
        }
        local::Route::Local(reply) => {
            forget_early();
            crate::chat::sound::forget();
            show_state(app, AgentState::Idle, None);
            show_words(app, text.trim());
            crate::chat::note_local(text.trim(), reply.told());
            match reply {
                local::Reply::Nod => {
                    use tauri::Emitter;
                    if !nodded_just_now() {
                        let _ = app.emit_to("main", "hear-nod", ());
                    }
                    waiting(app);
                }
                local::Reply::Say(line) => {
                    say(app, line, Emotion::Happy);
                    // 続きのことばを、名前を呼ばなくても聞く
                    gate::told(line);
                    crate::voice::stage(app, "終わり");
                }
            }
            true
        }
    }
}

/// いまの話が、NEMU. への話しかけと分かったか（少し黙ったときに決める）。まだなら None
static FOR_NEMU: Mutex<Option<bool>> = Mutex::new(None);
/// 声で相づちを打った時刻
static NODDED: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// 息つぎに気づいてから（声がとぎれて 0.4 秒ほど）、相づちを鳴らしはじめるまでの期限。ワーカーで鳴らす直前まで、ひとつの期限で数える。
/// 過ぎたら打たない（もう次のことばを話している）
const NOD_WITHIN: std::time::Duration = std::time::Duration::from_millis(250);

/// 声で打った相づちのすぐあとか。続けてうなずかない
fn nodded_just_now() -> bool {
    NODDED.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|at| at.elapsed() < std::time::Duration::from_secs(2))
}

/// 頼まれた相づちが鳴らなかった。待ち受けが `nod::Breaths` に伝える
static NOD_MISSED: AtomicBool = AtomicBool::new(false);

/// 声のワーカーの知らせ：頼んだ相づちを鳴らすほうへ渡したか、なぜ渡さなかったか
pub fn nod_answered(answer: &str) {
    nod::count(match answer {
        "sent" => "声を出す側へ渡した",
        "no_clip" => "打たない：「うん」の声をまだ作っていない",
        "cloud" => "打たない：ElevenLabs の声で話している",
        _ => "打たない：ほかの声を鳴らしている・作っている",
    });
    // 打ち直すのは「多くする」のときだけ。オフのときの間は変えない
    if answer != "sent" && crate::improvements::on(crate::improvements::NOD_MORE) {
        NOD_MISSED.store(true, Ordering::SeqCst);
    }
}

/// 起動してからの、相づちの回数と打たなかった理由（設定の「デバッグ」で見る）
#[tauri::command]
pub fn hear_nods() -> Vec<(&'static str, u32)> {
    nod::tally()
}

/// 相づちの切り替えがどれかオンか
fn nods_on() -> bool {
    [crate::improvements::VOICE_NOD, crate::improvements::MAAI_NOD, crate::improvements::NOD_MORE].into_iter().any(crate::improvements::on)
}

/// 話している途中の息つぎで、短い声の相づちを打つ（決定 087）。文字にするのを待たずに決める
fn nod_aloud(app: &AppHandle, spoken: f32, audio: engine::Audio, clip: Option<who::Clip>) {
    let quiet = || !crate::chat::is_answering() && !crate::voice::speaking();
    let missed = |why: &'static str| {
        nod::count(why);
        NOD_MISSED.store(true, Ordering::SeqCst);
    };
    if !nods_on() {
        return NOD_MISSED.store(true, Ordering::SeqCst);
    }
    nod::count("打つところを決めた");
    if !ALWAYS.load(Ordering::SeqCst) || !quiet() {
        return missed("打たない：ネムが返事をしている・待ち受けが止まった");
    }
    if !crate::voice::enabled(app) {
        // 数えるだけ。打つ間はこれまでどおり
        nod::count("打たない：声を出す設定がオフ");
        return;
    }
    let known = *FOR_NEMU.lock().unwrap_or_else(|e| e.into_inner());
    let around = gate::Around { crowd: crowded(), ..around_since(spoken) };
    if !gate::may_nod(&around, known) {
        return missed(if around.call {
            "打たない：通話中"
        } else if around.crowd {
            "打たない：まわりに人がいるらしい"
        } else {
            "打たない：ネムへの話しかけとまだ分からない（ネムが話し終えた直後ではない）"
        });
    }
    let (app, at) = (app.clone(), std::time::Instant::now());
    std::thread::spawn(move || {
        // 登録した声と分かったときだけ。ほかの人・動画の声には打たない
        let score = clip.as_ref().and_then(|clip| who::score_while(&app, &clip.voice, || at.elapsed() < NOD_WITHIN));
        let voice = whose(score, clip.as_ref(), &audio);
        let left = NOD_WITHIN.saturating_sub(at.elapsed());
        if voice != gate::Voice::Mine {
            return missed("打たない：登録した声と分からない（確認の時間切れを含む）");
        }
        if left.is_zero() {
            return missed("打たない：本人と分かったが間に合わない");
        }
        if !TALKING.load(Ordering::SeqCst) || !quiet() {
            return missed("打たない：話が終わった・ネムが返事を始めた");
        }
        *NODDED.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
        crate::voice::send(&app, crate::voice::VoiceRequest::Nod { within: left.as_secs_f32() });
        use tauri::Emitter;
        let _ = app.emit_to("main", "hear-nod", ());
    });
}

/// いまの黙り（番号）で分かった、ことばの終わり方と、NEMU. の声を止めて聞き続けてよい声か（決定 111）
static ENDING: Mutex<Option<(u64, words::Ending, bool)>> = Mutex::new(None);
/// 終わり方を見る、末尾の長さ（秒）。全部を文字にすると、長い話では間に合わない
const ENDING_SECONDS: f32 = 8.0;

/// 黙ったところで、末尾だけを文字にして、終わり方を見る
fn check_ending(app: &AppHandle, tail: engine::Audio, clip: Option<who::Clip>) {
    if !engine::model_ready(app) {
        return;
    }
    let (app, number) = (app.clone(), EARLY.load(Ordering::SeqCst));
    std::thread::spawn(move || {
        let still = || EARLY.load(Ordering::SeqCst) == number;
        let Ok(text) = engine::transcribe(&app, &tail) else { return };
        let text = text.trim();
        let ending = words::ending(text);
        // 登録した声と分かる（見分けていなければ、どの声でも）ときだけ。呼んだだけなら、返事の声を止めない
        let score = clip.as_ref().and_then(|clip| who::score_while(&app, &clip.voice, still));
        let voice = whose(score, clip.as_ref(), &tail);
        let may = !text.is_empty() && matches!(voice, gate::Voice::Mine | gate::Voice::Any) && !(hailing() && hail::bare(text));
        let mut known = ENDING.lock().unwrap_or_else(|e| e.into_inner());
        if still() {
            *known = Some((number, ending, may));
            drop(known);
            if ending == words::Ending::Open {
                be_patient(number, pause::wait(ending));
            }
        }
    });
}

/// いまの黙りの終わり方。まだ分からなければ None
fn ending_now() -> Option<(words::Ending, bool)> {
    let known = *ENDING.lock().unwrap_or_else(|e| e.into_inner());
    known.filter(|known| known.0 == EARLY.load(Ordering::SeqCst)).map(|known| (known.1, known.2))
}

/// 区切ったわけを、この PC の中の `hear/cuts.jsonl` に残す（ことばは入れない）
fn note_cut(app: &AppHandle, road: &'static str, ending: Option<words::Ending>, seconds: f32, silence: f32) {
    let Some(file) = home(app).map(|home| home.join("cuts.jsonl")) else { return };
    let ending = match ending {
        Some(words::Ending::Done) => "done",
        Some(words::Ending::Open) => "open",
        Some(words::Ending::Either) => "either",
        None => "unknown",
    };
    let round = |x: f32| (x * 10.0).round() / 10.0;
    let row = serde_json::json!({"at": chrono::Local::now().to_rfc3339(), "road": road, "ending": ending, "seconds": round(seconds), "silence": round(silence)});
    std::thread::spawn(move || {
        static ONE: Mutex<()> = Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        if let Err(e) = who::append(&file, &row) {
            eprintln!("区切りの記録を残せなかった: {e}");
        }
    });
}

/// 用意 `number` で待つ長さを決める。もう次の用意に進んでいれば、何もしない
fn be_patient(number: u64, wait: f32) {
    let mut patience = PATIENCE.lock().unwrap_or_else(|e| e.into_inner());
    if EARLY.load(Ordering::SeqCst) == number {
        *patience = (number, wait);
    }
}

/// 黙ってから話し終わりとみるまでの長さ（秒）
fn patience() -> f32 {
    let (number, wait) = *PATIENCE.lock().unwrap_or_else(|e| e.into_inner());
    if number == EARLY.load(Ordering::SeqCst) { wait } else { pause::WAIT }
}

/// 話が続いた・聞くのをやめた：先の用意を捨てる
fn forget_early() {
    EARLY.fetch_add(1, Ordering::SeqCst);
    *EARLY_TEXT.lock().unwrap_or_else(|e| e.into_inner()) = None;
    crate::chat::early::cancel();
}

/// 話し終わったとき：先に文字にしたことば
fn early_text() -> Option<Early> {
    // この話で決めた長さ・0.3 秒の黙りの用意を、次の話に使わない
    LULLED.store(u64::MAX, Ordering::SeqCst);
    *PATIENCE.lock().unwrap_or_else(|e| e.into_inner()) = (u64::MAX, pause::WAIT);
    let text = EARLY_TEXT.lock().unwrap_or_else(|e| e.into_inner()).take().and_then(|rx| rx.recv_timeout(EARLY_WAIT).ok());
    if text.as_ref().is_none_or(|(text, ..)| text.is_empty()) {
        forget_early();
    }
    text
}

/// 待ち受けを始められなかったとき：オフに戻し、設定の画面に知らせる（画面がオンのまま、何も聞いていない状態にしない）。
/// 保存（hear/always）は "on" のまま残し、次に起動したときにもう一度試す（ネットやマイクが直っていれば、そのまま聞きはじめる）
fn listening_failed(app: &AppHandle) {
    use tauri::Emitter;
    ALWAYS.store(false, Ordering::SeqCst);
    crate::voice::stage(app, "終わり");
    let _ = app.emit_to("settings", "hear-settings", hear_settings());
}

/// 待ち受けで、いま取り出したマイクの音をどうするか
#[derive(Debug, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
enum Heard {
    Use,
    /// 捨てる
    Drop,
    /// 捨てて、聞いている途中だった声も忘れる（NEMU. の声が混ざる）
    Forget,
}

/// 待ち受けの耳。NEMU. 自身の声が入っている音は、使う人の声の区切りを見つける前に捨てる
#[derive(Default)]
#[cfg_attr(not(windows), allow(dead_code))]
struct Ears {
    muted: bool,
}

#[cfg_attr(not(windows), allow(dead_code))]
impl Ears {
    fn hear(&mut self, own_voice: bool) -> Heard {
        match (std::mem::replace(&mut self.muted, own_voice), own_voice) {
            (_, false) => Heard::Use,
            (false, true) => Heard::Forget,
            (true, true) => Heard::Drop,
        }
    }
}

/// もう 1 回文字にするときの、声の速さ（1 が元のまま）
#[cfg(windows)]
const SLOWED: f32 = 0.9;

/// これより短い押し方は、話しかけずにチャットの入力欄を開く（秒）
const SHORTEST: f32 = 0.3;
/// 音声入力の部品（DLL）を読み込めなかったときのエラーの、はじめのことば
const PARTS: &str = "音声入力の部品を読み込めなかった";

/// 使う人が話している途中か。キーを押しているあいだと、待ち受けで声を聞いているあいだ（話し終わりを待つ 2 秒も）、声を登録しているあいだ（このあいだ、NEMU. は吹き出しのひとことを声に出さない）
pub fn holding() -> bool {
    engine::recording() || TALKING.load(Ordering::SeqCst) || who::enrolling()
}

/// NEMU. のひとこと（吹き出し）
fn say(app: &AppHandle, text: &str, emotion: Emotion) {
    send_to_body(
        app,
        BodyCommand::Say {
            id: None,
            text: text.to_string(),
            emotion: Some(emotion),
        },
    );
}

/// NEMU. が考えている・読んでいる途中でキーを押した（そのことばは PC の中で済ませない）
static KEY_OVER: AtomicBool = AtomicBool::new(false);

/// キーを押した・離した
pub fn on_key(app: &AppHandle, state: ShortcutState) {
    if crate::tray::is_quitting() {
        return;
    }
    // 声を登録しているあいだは、登録の声をチャットに送らない。登録と同時に押していたら、録ったものを捨てる
    if who::enrolling() {
        if let Some(recording) = (state == ShortcutState::Released).then(engine::stop).flatten() {
            std::thread::spawn(move || recording.finish());
            show_state(app, AgentState::Idle, None);
            crate::voice::stage(app, "終わり");
        }
        return;
    }
    if ALWAYS.load(Ordering::SeqCst) {
        // 待ち受け中は声をいつも聞いているので、キーはチャットの入力欄を前に出す
        if state == ShortcutState::Pressed {
            crate::shortcut::open_chat(app);
        }
        return;
    }
    match state {
        ShortcutState::Pressed => {
            KEY_OVER.store(crate::chat::is_answering() || crate::voice::speaking(), Ordering::SeqCst);
            // NEMU. が話している途中でも、押したら読み上げを止めて聞く（#595）
            crate::voice::send(app, crate::voice::VoiceRequest::stop(crate::voice::StopBy::Key));
            pace::listen();
            // マイクが開くまで 0.4 秒ほどかかる。「聞いているよ」は、開いて音を取りはじめてから出す（それより前の声は入らないため）
            let listening = app.clone();
            let ready = move || {
                crate::voice::stage(&listening, "聞いている");
                show_state(&listening, AgentState::Waiting, Some("聞いているよ（キーを離すと送るよ）"));
            };
            if engine::start(app, ready) {
                // 聞いているあいだに、文字起こしのモデルを読み込んでおく（はじめの 1 回だけ、数秒から十数秒かかる）
                let app = app.clone();
                std::thread::spawn(move || {
                    if engine::model_ready(&app) {
                        let _ = engine::recognizer(&app);
                    }
                });
            }
        }
        ShortcutState::Released => {
            let Some(recording) = engine::stop() else { return };
            crate::voice::stage(app, "文字にしている");
            let app = app.clone();
            let released = std::time::Instant::now();
            std::thread::spawn(move || heard(&app, recording, released));
        }
    }
}

/// 離したあと：文字にして、チャットに送る
fn heard(app: &AppHandle, recording: engine::Recording, released: std::time::Instant) {
    let held = recording.held();
    let audio = match recording.finish() {
        Ok(audio) => audio,
        // 短く押しただけなら、録れなくても入力欄を開く
        Err(_) if held < SHORTEST => {
            show_state(app, AgentState::Idle, None);
            crate::voice::stage(app, "終わり");
            crate::shortcut::open_chat(app);
            return;
        }
        Err(e) if e.starts_with(PARTS) => {
            eprintln!("{e}");
            show_state(app, AgentState::Trouble, Some("声を聞きとる部品を読み込めなかった"));
            crate::voice::stage(app, "終わり");
            return;
        }
        Err(e) => {
            eprintln!("マイクの音を取れなかった: {e}");
            show_state(app, AgentState::Idle, None);
            say(app, "マイクが見つからなかった…", Emotion::Sad);
            crate::voice::stage(app, "終わり");
            return;
        }
    };
    heard_audio(app, audio, released);
}

/// 聞いた音を文字にして、チャットに送る。key は、キーを押して話したとき（待ち受けでは、聞きとれなくても何も言わない）。送ったら true
fn heard_audio(app: &AppHandle, audio: engine::Audio, released: std::time::Instant) {
    if audio.seconds() < SHORTEST {
        // 短く押しただけなら、チャットの入力欄を前に出して、文字で話しかけられるようにする
        show_state(app, AgentState::Idle, None);
        crate::voice::stage(app, "終わり");
        crate::shortcut::open_chat(app);
        return;
    }
    if let Some(text) = transcribed(app, &audio) {
        if !answered_here(app, &text, None, KEY_OVER.swap(false, Ordering::SeqCst)) {
            heard_text(app, text, true, pace::Said::now(None, released), None);
        }
    }
}

/// 音の中の話し声を文字にする（ネムが動画を聞くとき。`see/ears.rs`）。モデルの用意がまだなら、外の None。`until` までに 1 つもできなければ、中の None
pub fn words(app: &AppHandle, sound: Vec<f32>, rate: u32, until: std::time::Instant, stopped: &dyn Fn() -> bool) -> Option<Result<Option<Vec<String>>, String>> {
    if !engine::model_ready(app) {
        return None;
    }
    // 声の区切りのモデル（約 2 MB）だけがなければ、ここで取る
    Some(engine::fetch_vad(app, &AtomicBool::new(false)).and_then(|()| engine::words(app, sound, rate, until, stopped)))
}

/// 声を文字にする。モデルがまだなければ取る。できなければ、そう知らせて None
fn transcribed(app: &AppHandle, audio: &engine::Audio) -> Option<String> {
    let failed = |why: &str| {
        show_state(app, AgentState::Trouble, Some(why));
        show_words(app, "");
        crate::voice::stage(app, "終わり");
    };
    if !engine::model_ready(app) {
        show_state(app, AgentState::Working, Some("声を聞きとる準備をしているよ（はじめの 1 回だけ、約 150 MB）"));
        if let Err(e) = engine::download(app) {
            eprintln!("文字起こしのモデルをダウンロードできなかった: {e}");
            failed("声を聞きとる準備ができなかった（ネットにつながっているか見てね）");
            return None;
        }
        show_state(app, AgentState::Idle, None);
    }
    let since = std::time::Instant::now();
    engine::transcribe(app, audio)
        .inspect(|_| pace::transcribed(since))
        .map_err(|e| {
            eprintln!("文字にできなかった: {e}");
            failed("声を文字にできなかった");
        })
        .ok()
}

/// 文字にしたことばを、チャットに送る。`record` は、返事が決まったら呼ぶ記録
fn heard_text(app: &AppHandle, text: String, key: bool, mut said: pace::Said, record: Option<crate::chat::Record>) {
    show_state(app, AgentState::Idle, None);
    show_words(app, text.trim());
    if text.trim().is_empty() {
        if key {
            say(app, "うまく聞きとれなかった…もう一回言って？", Emotion::Sad);
        }
        crate::voice::stage(app, "終わり");
        return;
    }
    let app = app.clone();
    // 「見ないで」は、ためずに、すぐ止める（決定 095）
    if !key && !crate::see::eyes::refuses(&text) {
        let mut later = LATER.lock().unwrap_or_else(|e| e.into_inner());
        if !later.is_empty() || crate::chat::is_answering() || crate::voice::speaking() {
            said.waited = Some(pace::why(crate::chat::is_answering()));
            let adds = adds_words(&text);
            later.push((text, said, record));
            if later.len() == 1 {
                let app = app.clone();
                std::thread::spawn(move || send_later(app));
            }
            drop(later);
            // 声が鳴る前の言い足しなら、前の返事はやめて、合わせて答え直す（決定 112）
            if adds {
                crate::chat::take_back(&app);
            }
            return;
        }
    }
    send_text(app, text, said, key, record.into_iter().collect());
}

/// 相づち・あいさつ・ひとことでなく、言い足しといえることばか
fn adds_words(text: &str) -> bool {
    local::form(text).is_none() && text.trim().chars().count() > entry::SHORT_WORDS
}

/// 返事を考えている・返事の声を作っているあいだに、待ち受けで聞いたことば。返事が終わったら、まとめて送る
static LATER: Mutex<Vec<(String, pace::Said, Option<crate::chat::Record>)>> = Mutex::new(Vec::new());
/// それを取っておく長さ。過ぎたら、ふつうに送って断ってもらう
const LATER_WAIT: std::time::Duration = std::time::Duration::from_secs(120);

/// 前の返事を考え終え、読み終えるのを待って、取っておいたことばを送る
fn send_later(app: AppHandle) {
    let since = std::time::Instant::now();
    while (crate::chat::is_answering() || crate::voice::speaking()) && since.elapsed() < LATER_WAIT {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let (mut texts, mut said, mut records) = (Vec::new(), Vec::new(), Vec::new());
    for (text, at, record) in std::mem::take(&mut *LATER.lock().unwrap_or_else(|e| e.into_inner())) {
        texts.push(text);
        said.push(at);
        records.extend(record);
    }
    // 時間は、最後のことばから数える。待った理由は、最初のことばのもの
    let (waited, queued) = (said.first().and_then(|said| said.waited), texts.len() as u32);
    let Some(mut last) = said.pop() else { return };
    (last.waited, last.queued) = (waited, queued);
    // 笑い・歌と分かったのは最後のことばだけなので、まとめたことばには添えない
    last.told = last.told.filter(|_| said.is_empty());
    send_text(app, texts.concat(), last, false, records);
}

fn send_text(app: AppHandle, text: String, said: pace::Said, key: bool, records: Vec<crate::chat::Record>) {
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::chat::send_heard(app.clone(), text, said, key, records).await {
            // 断られたら、先の用意も要らない
            forget_early();
            crate::voice::stage(&app, "終わり");
            say(&app, &e, Emotion::Neutral);
        }
    });
}

#[cfg(windows)]
mod engine {
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{ErrorKind, FromSample, SampleFormat, SizedSample};
    use sherpa_onnx::{LinearResampler, OfflineRecognizer, OfflineRecognizerConfig, OfflineTransducerModelConfig};
    use super::mic;
    use super::over::{self, Act, Answer, Over};
    use super::pause::{Event, Found, Span, Talk};
    use super::who::{self, Clip};
    use super::{echo, home};
    use crate::music::windows::{clock, Loopback};
    use super::model::{self, Model};
    use crate::download::Trouble;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread::JoinHandle;
    use std::time::{Duration, Instant};
    use tauri::{AppHandle, Manager};

    /// 聞き取りで優先する言葉（キャラの名前）と、その強さ
    const HOTWORDS: [&str; 2] = ["ネム", "ネルカ"];
    const HOTWORDS_FILE: &str = "hotwords.txt";
    const HOTWORDS_SCORE: f32 = 4.0;
    /// 押しっぱなしでも、これより長くは聞かない
    const LONGEST: Duration = Duration::from_secs(60);

    #[derive(Clone)]
    pub struct Audio {
        samples: Vec<f32>,
        rate: u32,
        /// 同じあいだに PC から出ていた音（同じ速さ）。鳴っていなければ None
        played: Option<Vec<f32>>,
        /// この音の終わりの時刻
        ended: Instant,
    }

    impl Audio {
        pub fn samples(&self) -> &[f32] {
            &self.samples
        }

        pub fn rate(&self) -> u32 {
            self.rate
        }

        pub fn seconds(&self) -> f32 {
            self.samples.len() as f32 / self.rate.max(1) as f32
        }

        pub fn ended(&self) -> Instant {
            self.ended
        }

        /// 終わりの `seconds` 秒
        pub fn tail(&self, seconds: f32) -> Audio {
            let cut = |all: &[f32]| all[all.len().saturating_sub((seconds * self.rate as f32) as usize)..].to_vec();
            Audio { samples: cut(&self.samples), rate: self.rate, played: self.played.as_deref().map(cut), ended: self.ended }
        }
    }

    pub struct Recording {
        stop: Arc<AtomicBool>,
        thread: JoinHandle<Result<Audio, String>>,
        since: Instant,
    }

    impl Recording {
        /// 録りはじめてからの長さ（秒）
        pub fn held(&self) -> f32 {
            self.since.elapsed().as_secs_f32()
        }

        pub fn finish(self) -> Result<Audio, String> {
            self.stop.store(true, Ordering::SeqCst);
            self.thread.join().map_err(|_| "録音が止まった".to_string())?
        }
    }

    /// 声を見分ける道具（who.rs）
    pub struct Matcher(super::who::voiceprint::Voiceprint);

    impl Matcher {
        pub fn open(app: &AppHandle, model: &Path) -> Result<Self, String> {
            prepare_runtime(app)?;
            super::who::voiceprint::Voiceprint::open(model).map(Self)
        }

        pub fn of(&self, sound: &[f32]) -> Option<Vec<f32>> {
            self.0.of(sound)
        }
    }

    /// 音の種類を見分ける道具（kind.rs）
    pub struct Tagger(super::kind::tagger::Tagger);

    impl Tagger {
        pub fn open(app: &AppHandle, model: &Path, labels: &Path) -> Result<Self, String> {
            prepare_runtime(app)?;
            super::kind::tagger::Tagger::open(model, labels).map(Self)
        }

        pub fn of(&self, sound: &[f32]) -> Vec<(i32, f32)> {
            self.0.of(sound)
        }

        /// 1 秒に `rate` 個の音を聞く
        pub fn at(&self, rate: i32, sound: &[f32]) -> Vec<(i32, f32)> {
            self.0.at(rate, sound)
        }
    }

    /// 登録で聞いた声
    pub struct Voice {
        pub mic: Vec<f32>,
        /// PC の音がマイクに入っていたか
        pub pc: bool,
    }

    /// 登録の声を、stop か longest まで聞く。ファイルには残さない
    pub fn record_voice(app: &AppHandle, stop: &AtomicBool, longest: Duration, ready: impl FnOnce()) -> Result<Voice, String> {
        let tape = record_tape(Some(app), stop, longest, ready)?;
        Ok(Voice { mic: tape.mic(0, tape.end()).to_vec(), pc: tape.played(0, tape.end()).is_some() })
    }

    /// 声のあるところだけをつなげる
    pub fn spoken(app: &AppHandle, sound: &[f32]) -> Result<Vec<f32>, String> {
        super::who::voiceprint::spoken(&vad_path(app).ok_or("アプリのデータのフォルダがない")?, sound)
    }

    static RECORDING: Mutex<Option<Recording>> = Mutex::new(None);
    /// 読み込んである文字起こしの道具と、そのモデルの id
    static RECOGNIZER: Mutex<Option<(&'static str, Arc<OfflineRecognizer>)>> = Mutex::new(None);
    static DOWNLOADING: Mutex<()> = Mutex::new(());

    /// 録音を始める。もう録っていれば false（キーを押しっぱなしにすると、押したが何度も届くため）
    pub fn start(app: &AppHandle, ready: impl FnOnce() + Send + 'static) -> bool {
        let mut slot = RECORDING.lock().unwrap_or_else(|e| e.into_inner());
        if slot.is_some() {
            return false;
        }
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let app = app.clone();
        let thread = std::thread::spawn(move || record(Some(&app), &flag, ready));
        *slot = Some(Recording { stop, thread, since: Instant::now() });
        true
    }

    pub fn stop() -> Option<Recording> {
        RECORDING.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// キーを押して話しているあいだか
    pub fn recording() -> bool {
        RECORDING.lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    /// マイクから届いた、まだ使っていない音と、最後のサンプルが届いた時刻（`clock`）
    #[derive(Default)]
    struct Fresh {
        samples: Vec<f32>,
        end: f64,
    }

    /// 既定のマイクを開いて、音を buffer にためはじめる（いくつかのチャンネルは平均して 1 つにする）。Stream を落とすと閉じる
    fn open_mic(buffer: Arc<Mutex<Fresh>>, stopped: Arc<AtomicBool>) -> Result<(cpal::Stream, u32), String> {
        let device = cpal::default_host().default_input_device().ok_or("マイクがない")?;
        let supported = device.default_input_config().map_err(|e| e.to_string())?;
        let channels = supported.channels().max(1) as usize;
        let rate = supported.sample_rate();
        let config = supported.config();
        let stream = match supported.sample_format() {
            SampleFormat::F32 => open::<f32>(&device, config, channels, buffer, stopped),
            SampleFormat::I16 => open::<i16>(&device, config, channels, buffer, stopped),
            SampleFormat::I32 => open::<i32>(&device, config, channels, buffer, stopped),
            SampleFormat::U16 => open::<u16>(&device, config, channels, buffer, stopped),
            other => return Err(format!("このマイクの形式（{other:?}）は読めない")),
        }?;
        stream.play().map_err(|e| e.to_string())?;
        Ok((stream, rate))
    }

    fn open<T>(device: &cpal::Device, config: cpal::StreamConfig, channels: usize, buffer: Arc<Mutex<Fresh>>, stopped: Arc<AtomicBool>) -> Result<cpal::Stream, String>
    where
        T: SizedSample + Send + 'static,
        f32: FromSample<T>,
    {
        device
            .build_input_stream::<T, _, _>(
                config,
                move |data: &[T], _| {
                    let mut buffer = buffer.lock().unwrap_or_else(|e| e.into_inner());
                    for frame in data.chunks(channels) {
                        let sum: f32 = frame.iter().map(|&s| f32::from_sample_(s)).sum();
                        buffer.samples.push(sum / frame.len() as f32);
                    }
                    buffer.end = clock();
                },
                move |e| {
                    eprintln!("マイクの音を取れなかった: {e}");
                    // 音が少し飛んだだけなら、そのまま続く。ほか（既定のマイクが替わった・抜けた）は、もう音が届かない
                    if !matches!(e.kind(), ErrorKind::Xrun | ErrorKind::RealtimeDenied) {
                        stopped.store(true, Ordering::SeqCst);
                    }
                },
                None,
            )
            .map_err(|e| e.to_string())
    }

    /// 音の速さを、聞き取りの速さ（16 kHz）に変える。同じ速さなら何もしない
    struct Pace(Option<LinearResampler>);

    impl Pace {
        fn new(rate: u32) -> Result<Self, String> {
            Ok(Self(if rate == echo::RATE { None } else { Some(LinearResampler::create(rate as i32, echo::RATE as i32).ok_or("音の速さを変えられない")?) }))
        }

        fn change(&self, sound: Vec<f32>) -> Vec<f32> {
            match &self.0 {
                Some(resampler) => resampler.resample(&sound, false),
                None => sound,
            }
        }
    }

    /// PC から出ている音を読み続ける。落とすと止まる
    struct Speakers {
        line: Arc<Mutex<echo::Line>>,
        /// いま鳴らした音を、終わりまで読めるか（開き直すまでに `NOD_ROOM` より長くある）
        steady: Arc<AtomicBool>,
        /// 読めなくなった・また読めるようになった回数。奇数のあいだは読めていなくて、鳴っていても分からない
        gaps: Arc<AtomicUsize>,
        stop: Arc<AtomicBool>,
    }

    impl Speakers {
        /// 読む間隔。マイクの音は、これより長く待ってから使う（`echo` の LAG）
        const EVERY: Duration = Duration::from_millis(20);
        /// 音が届かないまま、これだけたったら、開き直す（出力先を替えたときに追いつく）
        const REOPEN: Duration = Duration::from_secs(5);
        /// 使う人が出力先を替えたかを見る間隔。気づくまでに言い終えた短い声は、渡す前に気づけるように、話し終わりを待つ長さより短くする
        const CHECK: Duration = Duration::from_millis(500);
        /// 相づち（決定 087）を頼んでから鳴り終わるまで。開き直すあいだに鳴ると、使う人の声から消せない
        const NOD_ROOM: Duration = Duration::from_millis(1500);

        /// 読めないとき（出力先がない・知らない形式）は、何も鳴っていないとみる。エコーは消えないが、聞き取りは続ける。
        /// ただし、鳴っていたかもしれないので、声のまま外へは渡さない（`gaps`。決定 092）
        fn listen() -> Self {
            let (line, stop) = (Arc::new(Mutex::new(echo::Line::default())), Arc::new(AtomicBool::new(false)));
            let (to, ended) = (line.clone(), stop.clone());
            let steady = Arc::new(AtomicBool::new(false));
            let reading = steady.clone();
            let gaps = Arc::new(AtomicUsize::new(1));
            let count = gaps.clone();
            std::thread::spawn(move || {
                while !ended.load(Ordering::SeqCst) {
                    let opened = Loopback::open().and_then(|from| Some((Pace::new(from.rate() as u32).ok()?, from)));
                    count.store(echo::gaps(count.load(Ordering::SeqCst), opened.is_some()), Ordering::SeqCst);
                    let mut heard = Instant::now();
                    // 鳴っていないので開き直すだけ。あいだに鳴りはじめても、すぐ続きを読める
                    let mut quiet = false;
                    if let Some((pace, mut from)) = opened {
                        let mut alive = true;
                        let mut moved = false;
                        let mut checked = Instant::now();
                        while alive && heard.elapsed() < Self::REOPEN && !ended.load(Ordering::SeqCst) {
                            std::thread::sleep(Self::EVERY);
                            // 前の出力先が鳴り続けていても、使う人が替えたら、新しいほうを読む
                            if checked.elapsed() > Self::CHECK {
                                checked = Instant::now();
                                if !from.is_default() {
                                    moved = true;
                                    break;
                                }
                            }
                            let mut since = None;
                            let mut sound = Vec::new();
                            alive = from.read_timed(|at, sample, _, _| {
                                since.get_or_insert(at);
                                sound.push(sample as f32);
                            });
                            if let Some(since) = since {
                                heard = Instant::now();
                                let sound = pace.change(sound);
                                to.lock().unwrap_or_else(|e| e.into_inner()).push(since, &sound);
                            }
                            reading.store(alive && heard.elapsed() + Self::NOD_ROOM < Self::REOPEN, Ordering::SeqCst);
                        }
                        quiet = alive && !moved && from.is_default();
                        if !quiet {
                            count.store(echo::gaps(count.load(Ordering::SeqCst), false), Ordering::SeqCst);
                        }
                    }
                    reading.store(false, Ordering::SeqCst);
                    // 開けないとき・すぐ読めなくなるときに、休まず開き直し続けない
                    if !quiet && !ended.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(300));
                    }
                }
            });
            Self { line, steady, gaps, stop }
        }
    }

    impl Drop for Speakers {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
        }
    }

    /// 開いているマイク。PC から出ている音（YouTube など）は消してから渡す
    struct Mic {
        /// 開き直しているあいだだけ None
        stream: Option<cpal::Stream>,
        /// 開いているマイクが止まった（`open` のエラー）
        stopped: Arc<AtomicBool>,
        watch: mic::Watch,
        fresh: Arc<Mutex<Fresh>>,
        pace: Pace,
        speakers: Speakers,
        cleaner: echo::Cleaner,
    }

    impl Mic {
        /// ready は、音を取りはじめたとき。app がなければ（テスト）、音声入力の部品は開発用の場所から読む
        fn open(app: Option<&AppHandle>, ready: impl FnOnce()) -> Result<Self, String> {
            let fresh = Arc::new(Mutex::new(Fresh::default()));
            let stopped = Arc::new(AtomicBool::new(false));
            let (stream, rate) = open_mic(fresh.clone(), stopped.clone())?;
            ready();
            // 音の速さを変えるのに sherpa-onnx を使う。読み込むあいだの音は、fresh にたまる
            match app {
                Some(app) => prepare_runtime(app)?,
                None => super::runtime::prepare(None).map(|_| ()).map_err(|e| format!("{}：{e}", super::PARTS))?,
            }
            Ok(Self { stream: Some(stream), stopped, watch: mic::Watch::new(clock()), fresh, pace: Pace::new(rate)?, speakers: Speakers::listen(), cleaner: echo::Cleaner::new() })
        }

        /// 届いている音を取り出す
        fn take(&mut self) {
            let fresh = std::mem::take(&mut *self.fresh.lock().unwrap_or_else(|e| e.into_inner()));
            if !fresh.samples.is_empty() {
                self.cleaner.push(fresh.end, &self.pace.change(fresh.samples));
            }
        }

        /// マイクが止まっていたら開き直す。つながらない（false）・またつながった（true）と知らせるときだけ Some
        fn keep(&mut self) -> Option<bool> {
            let sound = !self.fresh.lock().unwrap_or_else(|e| e.into_inner()).samples.is_empty();
            match self.watch.step(clock(), sound, self.stopped.load(Ordering::SeqCst))? {
                mic::Act::Lost => Some(false),
                mic::Act::Back => Some(true),
                mic::Act::Reopen => {
                    self.stream = None;
                    // 止まる前に届いていた音を使ってから、前のマイクの音が混ざらないように、入れ物ごと替える
                    self.take();
                    self.fresh = Arc::default();
                    self.stopped = Arc::default();
                    let opened = open_mic(self.fresh.clone(), self.stopped.clone()).and_then(|(stream, rate)| Ok((stream, Pace::new(rate)?)));
                    match opened {
                        Ok((stream, pace)) => (self.stream, self.pace) = (Some(stream), pace),
                        Err(e) => {
                            eprintln!("マイクを開き直せなかった: {e}");
                            self.stopped.store(true, Ordering::SeqCst);
                        }
                    }
                    None
                }
            }
        }

        /// 前に呼んでから使えるようになった音を、10 ミリ秒ずつ渡す
        fn read(&mut self, each: impl FnMut(echo::Cleaned)) {
            self.take();
            let line = self.speakers.line.lock().unwrap_or_else(|e| e.into_inner());
            self.cleaner.run(clock(), &line, each);
        }
    }

    /// 既定のマイクから、止めるまで取る。マイクは止めたら閉じる
    fn record(app: Option<&AppHandle>, stop: &AtomicBool, ready: impl FnOnce()) -> Result<Audio, String> {
        let tape = record_tape(app, stop, LONGEST, ready)?;
        Ok(Audio { samples: tape.voice(0, tape.end()).to_vec(), rate: echo::RATE, played: tape.played(0, tape.end()), ended: Instant::now() })
    }

    fn record_tape(app: Option<&AppHandle>, stop: &AtomicBool, longest: Duration, ready: impl FnOnce()) -> Result<echo::Tape, String> {
        let mut mic = Mic::open(app, ready)?;
        let since = Instant::now();
        let mut heard = Vec::new();
        while !stop.load(Ordering::SeqCst) && since.elapsed() < longest {
            std::thread::sleep(Duration::from_millis(20));
            mic.read(|cleaned| heard.push((cleaned.mic, cleaned.played)));
        }
        // 離す直前の音は、少し遅れて使えるようになる
        std::thread::sleep(Duration::from_millis(100));
        mic.read(|cleaned| heard.push((cleaned.mic, cleaned.played)));
        // 部屋の響きを覚えるのに 1 秒ほどかかるので、覚えたところで、はじめから消し直す
        let mut tape = echo::Tape::new(heard.len() * echo::FRAME + 1);
        for (sound, played) in heard {
            tape.push(&mic.cleaner.clean(sound, played));
        }
        Ok(tape)
    }

    /// 待ち受け（#624）で、声の区切りを見つけるモデル（Silero VAD、MIT、約 0.6 MB）
    const VAD_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";
    const VAD_FILE: (&str, &str) = ("silero_vad.onnx", "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6");
    /// VAD は 16 kHz で、512 サンプルずつ見る
    const VAD_RATE: u32 = 16_000;
    const VAD_WINDOW: usize = 512;

    /// 話しはじめが PC の音の消し残りでないかを見る長さ（サンプル数。0.6 秒）
    const STARTED: usize = VAD_RATE as usize * 6 / 10;
    /// 話している途中の文字を、はじめに出すまでと、出し直す間隔（サンプル数。1 秒と 0.7 秒）
    const WORDS_FIRST: usize = VAD_RATE as usize;
    const WORDS_EVERY: usize = VAD_RATE as usize * 7 / 10;

    /// NEMU. の声が鳴りはじめてから、PC の音として読めるまで待つ長さと、読めているとみなし続ける長さ
    const UNREAD: Duration = Duration::from_millis(600);
    /// NEMU. の声が鳴りはじめたときに、終わり方が分かるのを待つ長さ
    const ENDING_WAIT: Duration = Duration::from_millis(1500);
    const READ: Duration = Duration::from_secs(2);
    /// 重なった声と比べる、PC の音の長さ（サンプル数。6 秒）
    const COMPARED: usize = VAD_RATE as usize * 6;

    /// 相づちの前に、だれの声かを見る長さ（サンプル数。4 秒）
    const NOD_VOICE: usize = VAD_RATE as usize * 4;

    /// 直近の音を残す長さ（サンプル数。90 秒）。ひとつの話は、声が 60 秒を過ぎて次に黙るまで（pause.rs）。間が入っても収まる
    const TAPE: usize = VAD_RATE as usize * 90;

    static LISTENING: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

    fn vad_path(app: &AppHandle) -> Option<PathBuf> {
        Some(app.path().app_data_dir().ok()?.join("hear").join(VAD_FILE.0))
    }

    pub fn vad_ready(app: &AppHandle) -> bool {
        vad_path(app).is_some_and(|path| path.is_file())
    }

    /// 待ち受けを止める
    pub fn stop_listening() {
        if let Some(stop) = LISTENING.lock().unwrap_or_else(|e| e.into_inner()).take() {
            stop.store(true, Ordering::SeqCst);
        }
    }

    /// 止めるまで、マイクを開いたままにして、話した区切りごとに on_segment を呼ぶ（このスレッドで動く）。
    /// own_voice（渡した時刻からいままでに NEMU. の声が鳴ったか）が true のあいだは、使う人が割り込んだと分かるまで（over.rs）、
    /// 聞こえたものを画面にもチャットにも出さない。PC の音を読めず、NEMU. の声を消せないときは、聞かずに捨てる。
    /// on_voice は、声が始まった（true）・終わった（false）とき。
    /// on_pause は、話し終わりと決まる前に少し黙ったとき（ここまでの声）と、そこからまた話しはじめた・忘れたとき（None）。
    /// on_segment は、話し終わったとき。渡すのは、最後の on_pause と同じ声。patience は、黙ってから話し終わりとみるまでの長さ（秒）。
    /// on_words は、話している途中の、ここまでの声。on_nothing は、声とみなしたところが、PC の音の消し残りだけだったとき
    pub fn listen(app: &AppHandle, own_voice: impl Fn(std::time::Instant) -> bool, on: super::Listened<impl Fn(bool), impl Fn(Audio), impl Fn(Option<(Audio, Option<super::who::Clip>)>), impl Fn(Audio, Option<super::who::Clip>), impl Fn(), impl Fn() -> f32, impl Fn(super::Overlap), impl Fn() -> Option<super::over::Answer>, impl Fn(bool), impl Fn(f32, Audio, Option<super::who::Clip>), impl Fn(Audio, Option<super::who::Clip>)>) -> Result<(), String> {
        let super::Listened { voice: on_voice, words: on_words, pause: on_pause, segment: on_segment, nothing: on_nothing, patience, over: on_over, answer, mic: on_mic, breath: on_breath, lull: on_lull } = on;
        use sherpa_onnx::{SileroVadModelConfig, VadModelConfig, VoiceActivityDetector};
        prepare_runtime(app)?;
        let stop = Arc::new(AtomicBool::new(false));
        if let Some(old) = LISTENING.lock().unwrap_or_else(|e| e.into_inner()).replace(stop.clone()) {
            old.store(true, Ordering::SeqCst);
        }
        let config = |silence: f32, speech: f32| VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: vad_path(app).map(|path| path.to_string_lossy().into_owned()),
                // 小さな物音では区切らない。0.4 では、まわりに音がある部屋の小さい声を聞き逃していた
                threshold: 0.3,
                // 話し終わりは、ここで見つけた声をつなぎながら決める（pause.rs）
                min_silence_duration: silence,
                min_speech_duration: speech,
                window_size: VAD_WINDOW as i32,
                max_speech_duration: 20.0,
            },
            sample_rate: VAD_RATE as i32,
            num_threads: 1,
            ..Default::default()
        };
        // 0.3 秒より短い音（せき・キーの音）は声とみない
        let vad = VoiceActivityDetector::create(&config(super::pause::PAUSE, 0.3), 30.0).ok_or("声の区切りのモデルを読み込めなかった")?;
        // 間のあとの短いことばと、話の再開を早く見つける。これだけでは話を始めない
        let near = VoiceActivityDetector::create(&config(0.3, 0.03), 30.0).ok_or("声の区切りのモデルを読み込めなかった")?;
        let mut talk = Talk::default();
        let spans = |vad: &VoiceActivityDetector, tape: &echo::Tape| {
            let mut spans = Vec::new();
            while let Some(segment) = vad.front() {
                let from = segment.start().max(0) as usize;
                let to = from + segment.samples().len();
                vad.pop();
                if !tape.only_played(from, to) {
                    spans.push((from, to));
                }
            }
            spans
        };
        // 最後に on_pause に渡した声と、その点数を出す音
        let mut last: Option<(Audio, Option<Clip>)> = None;
        let mut mic = Mic::open(Some(app), || {})?;
        on_voice(false);
        let mut pending: Vec<f32> = Vec::new();
        let mut tape = echo::Tape::new(TAPE);
        // 区切りの長さは、いつも VAD に渡した分だけ数える
        let cut = |tape: &echo::Tape, from: usize, to: usize| {
            let ago = Duration::from_secs_f32(tape.end().saturating_sub(to) as f32 / VAD_RATE as f32);
            Audio { samples: tape.voice(from, to).to_vec(), rate: VAD_RATE, played: tape.played(from, to), ended: Instant::now().checked_sub(ago).unwrap_or_else(Instant::now) }
        };
        // 声の点数を出す音（who.rs）。登録していなければ、取り分けない
        let clip = |tape: &echo::Tape, from: usize, to: usize, gaps: &[Span], reading: bool| {
            let parts = if who::watching() { who::without(from, to, gaps) } else { Vec::new() };
            (!parts.is_empty()).then(|| {
                let mut clip = Clip::new(parts.iter().flat_map(|&(from, to)| tape.voice(from, to).to_vec()).collect(), tape.played(from, to).is_some(), reading);
                clip.clean = who::sends() && tape.clean(from, to);
                clip
            })
        };
        let mut cuts = who::Cuts::default();
        // 途中の文字を次に出す位置
        let mut next_words = 0;
        let mut ears = super::Ears::default();
        let mut over = Over::default();
        let mut breaths = super::nod::Breaths::default();
        // PC の音が読めず打てなかったと数えた話の、話しはじめ
        let mut unheard_talk = None;
        // MaAI の予測（設定の「デバッグ」でオンのときだけ）。始められなければ、オンにし直すまで試さない
        let mut maai: Option<super::maai::Maai> = None;
        let mut maai_tried = false;
        // NEMU. の声が鳴りはじめた時刻
        let mut own_began: Option<std::time::Instant> = None;
        // PC から出ている音を、最後に読めた時刻
        let mut read_at: Option<std::time::Instant> = None;
        let mut forget = false;
        // `Speakers::gaps` を最後に見たときの数
        let mut gaps_seen = 0;
        // ここまでのことばの音
        let words = |tape: &echo::Tape, said: Option<(Span, &[Span])>, cut_in: bool| {
            said.map(|((from, to), gaps)| {
                let mut audio = cut(tape, from, to);
                // 間に PC の音の消し残りだけがあれば、文字にしない
                for &(a, b) in gaps.iter().filter(|gap| tape.only_played(gap.0, gap.1)) {
                    audio.samples.iter_mut().take(b.saturating_sub(from)).skip(a.saturating_sub(from)).for_each(|x| *x = 0.0);
                }
                (audio, clip(tape, from, to, gaps, cut_in))
            })
        };
        let mut follow = super::gain::Follow::new();
        // 前にマイクの音を取り出した時刻。文字にしているあいだ（on_segment）は取り出せないので、間があくことがある
        let mut taken = std::time::Instant::now();
        while !stop.load(Ordering::SeqCst) && !crate::tray::is_quitting() {
            std::thread::sleep(Duration::from_millis(30));
            if let Some(connected) = mic.keep() {
                on_mic(connected);
                if !connected {
                    // 話の途中で切れたら、終わりが来ない。言い終えていたことばは渡し、あとは忘れる
                    if let Some((audio, clip)) = last.take().filter(|_| talk.quiet() && !over.unsure()) {
                        talk = Talk::default();
                        on_voice(false);
                        on_segment(audio, clip);
                    }
                    forget = true;
                }
            }
            if !crate::improvements::on(crate::improvements::MAAI_NOD) {
                (maai, maai_tried) = (None, false);
            } else if !maai_tried {
                (maai, maai_tried) = (super::maai::Maai::start(app), true);
            }
            let mut fresh = Vec::new();
            mic.read(|cleaned| fresh.push(cleaned));
            let own = own_voice(std::mem::replace(&mut taken, std::time::Instant::now()));
            own_began = own.then(|| own_began.unwrap_or_else(std::time::Instant::now));
            // 鳴っているはずの NEMU. の声が、PC の音として読めていない（消せない）
            if fresh.iter().any(echo::Cleaned::playing) {
                read_at = Some(std::time::Instant::now());
            }
            // 使う人の番になったあとは、止めた声の余韻を待っているだけなので、聞いたことばを捨てない
            let unread = !over.taken() && own_began.is_some_and(|began| began.elapsed() > UNREAD) && read_at.is_none_or(|at| at.elapsed() > READ);
            let heard = ears.hear(unread || who::closed());
            match if std::mem::take(&mut forget) { super::Heard::Forget } else { heard } {
                super::Heard::Use => {}
                super::Heard::Drop => continue,
                super::Heard::Forget => {
                    pending.clear();
                    vad.reset();
                    near.reset();
                    // VAD の数える位置も 0 に戻る
                    tape = echo::Tape::new(TAPE);
                    last = None;
                    cuts = who::Cuts::default();
                    breaths = super::nod::Breaths::default();
                    if std::mem::take(&mut over).resting() {
                        on_over(super::Overlap::Hush(false));
                    }
                    let forgotten = std::mem::take(&mut talk);
                    if forgotten.quiet() {
                        on_pause(None);
                    }
                    // NEMU. の声に合わせて下げた倍率を、使う人の声に持ち越さない
                    follow = super::gain::Follow::new();
                    if forgotten.talking() {
                        on_voice(false);
                        on_nothing();
                    }
                    continue;
                }
            }
            for cleaned in fresh {
                pending.extend(cleaned.found);
                tape.push(&cleaned);
            }
            let whole = pending.len() / VAD_WINDOW * VAD_WINDOW;
            for window in pending[..whole].chunks_mut(VAD_WINDOW) {
                // しきい値を下げるより、小さい声を大きくしてから渡すほうが聞き逃さない
                follow.apply(window);
                vad.accept_waveform(window);
                near.accept_waveform(window);
                // CPU を使い続けないように、話しているあいだだけ渡す
                if let Some(maai) = maai.as_mut().filter(|_| talk.talking()) {
                    maai.push(window);
                }
            }
            pending.drain(..whole);
            let now = tape.end();
            // 見ていないあいだに、読めなくなって戻ったことも数で分かる
            let gaps = mic.speakers.gaps.load(Ordering::SeqCst);
            super::hail::set_clean(gaps % 2 == 0);
            if gaps % 2 == 1 || gaps != gaps_seen {
                gaps_seen = gaps;
                tape.unread();
                // 話し終わりを待っているあいだに気づいた
                if let Some((_, Some(clip))) = &mut last {
                    clip.clean = false;
                }
            }
            // PC の音の消し残りは、使う人の声に数えない。話しているあいだは、区切れてから見る
            let mine = |length: usize| !tape.only_played(now.saturating_sub(length), now);
            let going = talk.talking() && !talk.quiet();
            let found = Found { voiced: vad.detected() && (going || mine(STARTED)), pieces: spans(&vad, &tape), near: near.detected() && mine(STARTED / 2), short: spans(&near, &tape) };
            let own = own && !unread;
            // 黙っているところで NEMU. の声が鳴りはじめた。文字起こしがまだなら、少しだけ終わり方を待つ
            let fresh_own = own && !over.own() && talk.quiet();
            let ending = super::ending_now();
            let waiting_ending = fresh_own && ending.is_none() && own_began.is_some_and(|began| began.elapsed() < ENDING_WAIT);
            let own = own && !waiting_ending;
            // 続きそうな形で黙っているなら、渡さずに、NEMU. の声を止めて聞き続ける（決定 111）。通話中・まわりに人がいるときは、いままでどおり。
            // PC の音は、使う人のことばの終わりまでを見る（待っているあいだに鳴った NEMU. の声は数えない）
            let open = fresh_own
                && !waiting_ending
                && ending == Some((super::words::Ending::Open, true))
                && !crate::hear::call::on()
                && !super::crowded()
                // 全部の文字起こしから、宛てでないと分かっていれば止めない
                && *super::FOR_NEMU.lock().unwrap_or_else(|e| e.into_inner()) != Some(false)
                && talk.said().is_some_and(|((_, to), _)| tape.played(talk.began(), to).is_none());
            let finished = fresh_own && !waiting_ending && !open;
            if open {
                let seconds = talk.said().map_or(0.0, |((from, to), _)| to.saturating_sub(from) as f32 / VAD_RATE as f32);
                super::note_cut(app, "held-open", ending.map(|e| e.0), seconds, 0.0);
            }
            if finished {
                if let Some(((from, to), _)) = talk.said() {
                    super::note_cut(app, "nemu-voice", ending.map(|e| e.0), to.saturating_sub(from) as f32 / VAD_RATE as f32, now.saturating_sub(to) as f32 / VAD_RATE as f32);
                }
                // 言い終えて黙っているところで鳴りはじめた。待つのをやめ、そこまでを渡す
                talk = Talk::default();
                on_voice(false);
                if let Some((audio, clip)) = last.take() {
                    on_segment(audio, clip);
                }
                cuts.cut_in = false;
            }
            let resting = over.resting();
            let act = over.step(
                over::Now {
                    at: now,
                    own,
                    near: found.near,
                    voice: found.voiced.then(|| if talk.talking() { talk.began() } else { now.saturating_sub(STARTED) }),
                    loud: tape.left_over(now.saturating_sub(VAD_RATE as usize), now),
                    answer: answer(),
                    talking: talk.talking().then(|| (talk.began(), open || tape.played(talk.began(), now).is_none())),
                    open,
                    wary: who::wary(),
                },
                VAD_RATE as usize,
                |before, after| tape.steady(before, after),
            );
            if finished {
                over.handed(now);
            }
            if let Some(judged) = cuts.step(act, now, own, VAD_RATE as usize) {
                let clip = |(from, to): Span| clip(&tape, from, to, &[], true);
                on_over(super::Overlap::Judged { before: clip(judged.before), after: judged.after.and_then(clip), stopped: judged.stopped });
            }
            // 話していたのは使う人が先なので、割り込みとは数えない
            if open {
                cuts.cut_in = false;
            }
            match act {
                // 比べる相手は、少し前から。NEMU. の声と、消し残りの切れ目は、そろわない
                Some(Act::Ask(from)) => on_over(super::Overlap::Compare(Audio { samples: tape.voice(from, now).to_vec(), rate: VAD_RATE, played: tape.played(now.saturating_sub(COMPARED), now), ended: Instant::now() })),
                Some(Act::Rest) => on_over(super::Overlap::Hush(true)),
                Some(Act::GoOn) => on_over(super::Overlap::Hush(false)),
                Some(Act::Taken(from)) => {
                    talk.start_at(from);
                    last = words(&tape, talk.said(), cuts.cut_in);
                    next_words = now;
                    // 鳴り終わりで決めたのは、声がまだ続いているというだけ。次の文の声を作っている途中のこともある
                    on_over(super::Overlap::Taken { stop: own || resting || !who::wary() });
                    if !talk.talking() && !found.voiced {
                        // 比べているあいだに、もう言い終えていた
                        on_voice(false);
                        on_segment(cut(&tape, from, now), clip(&tape, from, now, &[], true));
                        cuts.cut_in = false;
                    }
                }
                Some(Act::Forget) => {
                    if let Some((from, to)) = over.said(now) {
                        talk = Talk::default();
                        on_pause(None);
                        on_voice(false);
                        on_segment(cut(&tape, from, to), clip(&tape, from, to, &[], true));
                    } else {
                        on_nothing();
                    }
                    forget = true;
                    continue;
                }
                None => {}
            }
            let unsure = over.unsure();
            // PC の音を読めないと、相づちが使う人の声に混ざるので、打たない
            let aloud = read_at.is_some() && mic.speakers.steady.load(Ordering::SeqCst) && !own && !unsure;
            let began = (aloud && talk.talking() && !talk.quiet()).then(|| talk.began());
            if super::nods_on() && !aloud && talk.talking() && !talk.quiet() && now - talk.began() >= 2 * VAD_RATE as usize && unheard_talk != Some(talk.began()) {
                unheard_talk = Some(talk.began());
                super::nod::count("打てなかった話：PC の音が読めない・ネムの声が鳴っている");
            }
            breaths.more = crate::improvements::on(crate::improvements::NOD_MORE);
            if super::NOD_MISSED.swap(false, Ordering::SeqCst) {
                breaths.missed();
            }
            // MaAI の確率が来ているあいだは MaAI が、ほかは息つぎの決まりが、相づちを打つところを決める
            let nod = match maai.as_ref().and_then(|maai| maai.probability().map(|p| (maai, p))) {
                Some((maai, p)) => {
                    let nod = breaths.predicted(now, VAD_RATE as usize, began, p);
                    if nod {
                        maai.note(p);
                    }
                    nod
                }
                None => breaths.step(now, VAD_RATE as usize, began, found.near),
            };
            if nod {
                let from = talk.began().max(now.saturating_sub(NOD_VOICE));
                on_breath((now - talk.began()) as f32 / VAD_RATE as f32, cut(&tape, from, now), clip(&tape, from, now, &[], false));
            }
            if !unsure && found.voiced && going && now >= next_words && !tape.only_played(talk.began(), now) {
                next_words = now + WORDS_EVERY;
                on_words(cut(&tape, talk.began(), now));
            }
            if found.near && talk.talking() {
                super::hail::voiced();
            }
            for event in talk.step(now, VAD_RATE as usize, found, patience()) {
                if event == Event::Began {
                    super::hail::began();
                }
                match event {
                    // NEMU. の声かもしれないあいだは、聞いていることを出さず、用意も始めない
                    Event::Began if unsure => next_words = talk.began() + WORDS_FIRST,
                    Event::Paused if unsure => {
                        last = words(&tape, talk.said(), cuts.cut_in);
                        on_pause(None);
                        if let Some((from, to)) = over.said(talk.said().map_or(now, |said| said.0.1)) {
                            on_segment(cut(&tape, from, to), clip(&tape, from, to, &[], true));
                        }
                    }
                    Event::Over | Event::Nothing if unsure => {
                        last = None;
                        over.ended();
                        cuts.cut_in = false;
                        on_pause(None);
                        on_voice(false);
                        on_nothing();
                    }
                    Event::Began => {
                        on_voice(true);
                        next_words = talk.began() + WORDS_FIRST;
                    }
                    Event::Resumed => on_pause(None),
                    Event::Lull(to) => {
                        let short = now - talk.began() < super::hail::SHORT as usize * VAD_RATE as usize;
                        if !unsure && (super::predict::on() || short && super::hailing()) {
                            let said = words(&tape, Some(talk.so_far(to)), cuts.cut_in);
                            if let Some((audio, clip)) = said {
                                talk.lulled();
                                on_lull(audio, clip);
                            }
                        }
                    }
                    Event::Paused => {
                        last = words(&tape, talk.said(), cuts.cut_in);
                        on_pause(last.clone());
                        // 札を付けるとき（決定 097）に使う。返事の用意を始めてから調べる
                        if let (Some((_, Some(clip))), Some(((from, to), _))) = (&mut last, talk.said()) {
                            clip.clean = !clip.reading && tape.clean(from, to);
                        }
                    }
                    Event::Over => {
                        if let Some(cut) = talk.cut() {
                            super::note_cut(app, cut.road, super::ending_now().map(|e| e.0), cut.seconds, cut.silence);
                        }
                        on_voice(false);
                        cuts.cut_in = false;
                        if let Some((audio, clip)) = last.take() {
                            on_segment(audio, clip);
                        }
                    }
                    Event::Nothing => {
                        cuts.cut_in = false;
                        on_voice(false);
                        on_nothing();
                    }
                }
            }
        }
        Ok(())
    }

    /// いま使うモデルがそろっているか
    pub fn model_ready(app: &AppHandle) -> bool {
        home(app).is_some_and(|home| model::active(&home).ready(&home))
    }

    /// いま使うモデルをダウンロードする（download.rs。sha256 が合ったものだけを置く）
    pub fn download(app: &AppHandle) -> Result<(), String> {
        let home = home(app).ok_or("アプリのデータのフォルダがない")?;
        model::active(&home).fetch(&home, &AtomicBool::new(false)).map_err(why)?;
        fetch_vad(app, &AtomicBool::new(false))
    }

    /// 声の区切りのモデルがなければ取る
    pub fn fetch_vad(app: &AppHandle, stop: &AtomicBool) -> Result<(), String> {
        let vad = vad_path(app).ok_or("アプリのデータのフォルダがない")?;
        // 2 か所から同時に取ると、同じ途中のファイルに書き足して壊れる
        let _only_one = DOWNLOADING.lock().unwrap_or_else(|e| e.into_inner());
        if !vad.is_file() {
            crate::download::fetch(VAD_URL, &vad, VAD_FILE.1, stop).map_err(why)?;
        }
        Ok(())
    }

    fn why(trouble: Trouble) -> String {
        match trouble {
            Trouble::Failed(why) => why,
            Trouble::Stopped => "ダウンロードをやめた".into(),
        }
    }

    /// いま使うモデルの文字起こしの道具（はじめの 1 回だけ読み込み、あとは使い回す）
    pub fn recognizer(app: &AppHandle) -> Result<(&'static Model, Arc<OfflineRecognizer>), String> {
        prepare_runtime(app)?;
        let home = home(app).ok_or("アプリのデータのフォルダがない")?;
        let model = model::active(&home);
        Ok((model, recognizer_at(model, &model.dir(&home))?))
    }

    /// 替えようとしているモデルを読み込んでみる
    pub fn load(app: &AppHandle, model: &'static Model) -> Result<(), String> {
        let home = home(app).ok_or("アプリのデータのフォルダがない")?;
        prepare_runtime(app)?;
        recognizer_at(model, &model.dir(&home)).map(|_| ())
    }

    /// sherpa-onnx を初めて使う前に、同梱の ONNX Runtime を読み込む。
    /// System32 の古い版（Windows 付属の 1.17 など）が読まれると、sherpa-onnx がアクセス違反でアプリごと落ちるので、その前にエラーにする
    fn prepare_runtime(app: &AppHandle) -> Result<(), String> {
        let resources = app.path().resource_dir().ok();
        super::runtime::prepare(resources.as_deref()).map(|_| ()).map_err(|e| format!("{}：{e}", super::PARTS))
    }

    fn recognizer_at(model: &'static Model, dir: &Path) -> Result<Arc<OfflineRecognizer>, String> {
        super::runtime::prepare(None).map_err(|e| format!("{}：{e}", super::PARTS))?;
        let mut slot = RECOGNIZER.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, recognizer)) = slot.as_ref().filter(|(id, _)| *id == model.id) {
            return Ok(recognizer.clone());
        }
        // 前のモデルを先に手放す（2 つ分のメモリを使わない）。文字にしている最中なら、終わるのを待つ（そちらは、もうこのロックを取らない）
        if let Some((_, old)) = slot.take() {
            while Arc::strong_count(&old) > 1 {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
        }
        let file = |name: &str| Some(dir.join(name).to_string_lossy().into_owned());
        let mut config = OfflineRecognizerConfig::default();
        config.model_config.transducer = OfflineTransducerModelConfig {
            encoder: file(model.files[0].0),
            decoder: file(model.files[1].0),
            joiner: file(model.files[2].0),
        };
        config.model_config.tokens = file(model.files[3].0);
        // 2 本で 14 秒の文が 0.4 秒ほど。NEMU. の体を描く分を残す
        config.model_config.num_threads = 2;
        if model.nemo {
            // 名前も句読点も自分で書くので、候補を増やしたり、優先する言葉を渡したりしない（試すと、変わらなかった）
            config.model_config.model_type = Some("nemo_transducer".into());
            config.feat_config.feature_dim = 128;
        } else {
            // 候補を 4 本ずつ残して選ぶ（1 本だけで決める greedy_search より、聞き間違いが減る）
            config.decoding_method = Some("modified_beam_search".into());
            config.max_active_paths = 4;
            // キャラの名前を優先して聞き取る（「ネム」が「ねむ」「眠」になっていた。それでも残るものは words.rs で直す）。モデルの文字は 1 字ずつなので cjkchar
            let hotwords = dir.join(HOTWORDS_FILE);
            if std::fs::write(&hotwords, HOTWORDS.join("\n") + "\n").is_ok() {
                config.model_config.modeling_unit = Some("cjkchar".into());
                config.hotwords_file = Some(hotwords.to_string_lossy().into_owned());
                config.hotwords_score = HOTWORDS_SCORE;
            }
        }
        let recognizer = Arc::new(OfflineRecognizer::create(&config).ok_or("文字起こしのモデルを読み込めなかった")?);
        *slot = Some((model.id, recognizer.clone()));
        Ok(recognizer)
    }

    /// 少し遅くした音を、もう 1 回文字にする（`who.rs` が、はじめの文字と比べる）。モデルは 1 秒の数を見て合わせるので、小さく伝えると遅くなる
    pub fn again(app: &AppHandle, samples: &[f32], rate: u32) -> Option<String> {
        let (model, recognizer) = recognizer(app).ok()?;
        let slow = Audio { samples: samples.to_vec(), rate: (rate as f32 * super::SLOWED) as u32, played: None, ended: Instant::now() };
        transcribe_with(model, &recognizer, &slow).ok().map(|text| text.trim().to_string())
    }

    pub fn transcribe(app: &AppHandle, audio: &Audio) -> Result<String, String> {
        let (model, recognizer) = recognizer(app)?;
        let text = transcribe_with(model, &recognizer, audio)?;
        let Some(played) = audio.played.as_ref().filter(|_| !text.is_empty()) else { return Ok(text) };
        // PC から出ていたことばと同じなら、使う人の声ではなく、消し残り
        let played = transcribe_with(model, &recognizer, &Audio { samples: played.clone(), rate: audio.rate, played: None, ended: audio.ended })?;
        Ok(if echo::same_words(&text, &played) { String::new() } else { text })
    }

    /// `sound`（1 秒に `rate` 個）の中の話し声を、文字にする。新しいほうから、`until` までにできた分だけを、もとの順で返す
    /// 話し声があるのに 1 つもできなければ None。`stopped` になったら、途中でやめる
    pub fn words(app: &AppHandle, sound: Vec<f32>, rate: u32, until: Instant, stopped: &dyn Fn() -> bool) -> Result<Option<Vec<String>>, String> {
        let (model, recognizer) = recognizer(app)?;
        let sound = Pace::new(rate)?.change(sound);
        let parts = super::who::voiceprint::segments(&vad_path(app).ok_or("アプリのデータのフォルダがない")?, &sound)?;
        let (all, mut done) = (parts.len(), 0);
        let mut said = Vec::new();
        for part in parts.into_iter().rev().take_while(|_| Instant::now() < until && !stopped()) {
            let text = transcribe_with(model, &recognizer, &Audio { samples: part, rate: echo::RATE, played: None, ended: until })?;
            done += 1;
            if !text.is_empty() {
                said.push(text);
            }
        }
        said.reverse();
        Ok((all == 0 || done > 0).then_some(said))
    }

    /// 重なって聞こえたことばと、それが NEMU. のことばと違うか
    pub fn compare(app: &AppHandle, audio: &Audio) -> Result<(Option<super::over::Answer>, String), String> {
        let (model, recognizer) = recognizer(app)?;
        let part = |samples: &[f32]| transcribe_with(model, &recognizer, &Audio { samples: samples.to_vec(), rate: audio.rate, played: None, ended: audio.ended });
        let heard = part(&audio.samples)?;
        let played = audio.played.as_ref().map_or(Ok(String::new()), |played| part(played))?;
        // 鼻歌は、文字にならないことがある。NEMU. のことばが分からないと、短い「やめて」で止まれない（asks_to_stop）
        let played = if played.is_empty() && crate::voice::humming(super::ECHO_TAIL) { super::HUMMED.to_string() } else { played };
        let answer = match () {
            _ if echo::asks_to_stop(&heard, &played) => Some(Answer::Stop),
            _ if echo::other_words(&heard, &played) => Some(Answer::Differs),
            _ => None,
        };
        Ok((answer, heard))
    }

    /// 文字起こしに渡す音：小さい声を大きくし、前に 0.25 秒・後ろに 0.5 秒の無音を足す（言いはじめと言い終わりの音を落とさない）
    fn prepared(audio: &Audio) -> Vec<f32> {
        let gain = super::gain::whole(&audio.samples, audio.rate);
        let lead = audio.rate as usize / 4;
        let tail = audio.rate as usize / 2;
        let mut out = vec![0.0; lead];
        out.extend(audio.samples.iter().map(|s| (s * gain).clamp(-1.0, 1.0)));
        out.resize(out.len() + tail, 0.0);
        out
    }

    fn transcribe_with(model: &Model, recognizer: &OfflineRecognizer, audio: &Audio) -> Result<String, String> {
        // モデルは 16 kHz。ほかの速さは sherpa-onnx が変換する
        let samples = prepared(audio);
        let decode = |sound: &[f32]| {
            let stream = recognizer.create_stream();
            stream.accept_waveform(audio.rate as i32, sound);
            recognizer.decode(&stream);
            stream.get_result()
        };
        if model.nemo {
            return Ok(decode(&samples).map_or(String::new(), |result| super::words::tidy(result.text.trim())));
        }
        // 長い音は、分けて文字にする（まとめて渡すと、ことばが抜ける。決定 111）
        let rate = audio.rate as usize;
        let parts = super::pause::chunks(&samples, rate);
        let (mut text, mut tokens, mut times) = (String::new(), Vec::new(), Vec::new());
        let whole = parts.len() == 1;
        for part in parts {
            let (lead, start) = if whole { (0, 0) } else { (rate / 4, part.start) };
            let mut sound = vec![0.0; lead];
            sound.extend_from_slice(&samples[part]);
            sound.resize(sound.len() + if whole { 0 } else { rate / 2 }, 0.0);
            let Some(result) = decode(&sound) else { continue };
            text.push_str(result.text.trim());
            tokens.extend(result.tokens);
            let shift = (start as f32 - lead as f32) / rate as f32;
            times.extend(result.timestamps.unwrap_or_default().into_iter().map(|at| (at + shift).max(0.0)));
        }
        // モデルは句読点を出さず、名前を「眠」「ねむ」と書くことがあるので、ここで直す
        Ok(super::words::write(&text, &tokens, &times, &samples, audio.rate))
    }

    /// TUF などの Windows で、ネットとマイクを使って確かめる（ふだんのテストでは動かさない）：
    /// `NEMU_HEAR_TEST_WAV=<16 kHz の日本語の wav> cargo test hear -- --ignored --nocapture`
    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn prepared_raises_a_quiet_voice_and_pads_silence() {
            let audio = Audio { samples: vec![0.001, -0.002, 0.0], rate: 16_000, played: None, ended: Instant::now() };
            let out = prepared(&audio);
            assert_eq!(out.len(), 4_000 + 3 + 8_000);
            // 30 倍まで
            assert!((out[4_001] + 0.06).abs() < 1e-6);
            assert!(out[..4_000].iter().chain(&out[4_003..]).all(|s| *s == 0.0));
        }

        #[test]
        #[ignore]
        fn downloads_the_model_and_transcribes_japanese() {
            let home = std::env::temp_dir().join("nemu-hear-test");
            let model = model::MODELS.iter().find(|model| std::env::var("NEMU_HEAR_TEST_MODEL").map_or(!model.nemo, |id| id == model.id)).expect("NEMU_HEAR_TEST_MODEL");
            let dir = model.dir(&home);
            let since = Instant::now();
            model.fetch(&home, &AtomicBool::new(false)).expect("ダウンロード");
            println!("ダウンロード：{:.1} 秒", since.elapsed().as_secs_f32());
            let since = Instant::now();
            let recognizer = recognizer_at(model, &dir).expect("読み込み");
            println!("読み込み：{:.1} 秒", since.elapsed().as_secs_f32());
            let wav = std::env::var("NEMU_HEAR_TEST_WAV").expect("NEMU_HEAR_TEST_WAV");
            let wave = sherpa_onnx::Wave::read(&wav).expect("wav");
            let audio = Audio { samples: wave.samples().to_vec(), rate: wave.sample_rate() as u32, played: None, ended: Instant::now() };
            let since = Instant::now();
            let text = transcribe_with(model, &recognizer, &audio).expect("文字起こし");
            println!("{:.1} 秒の音声を {:.2} 秒で：{text}", audio.seconds(), since.elapsed().as_secs_f32());
            assert!(!text.is_empty());
        }

        #[test]
        #[ignore]
        fn records_from_the_default_microphone() {
            let stop = Arc::new(AtomicBool::new(false));
            let flag = stop.clone();
            let thread = std::thread::spawn(move || record(None, &flag, || println!("マイクが開いた")));
            std::thread::sleep(Duration::from_secs(2));
            let audio = Recording { stop, thread, since: Instant::now() }.finish().expect("録音");
            let peak = audio.samples.iter().fold(0f32, |m, s| m.max(s.abs()));
            println!("{:.1} 秒、{} Hz、いちばん大きい音 {peak:.3}", audio.seconds(), audio.rate);
            assert!(audio.seconds() > 1.5);
        }
    }
}

/// Windows のほか（開発で cargo check するとき）は、何もしない
#[cfg(not(windows))]
mod engine {
    use tauri::AppHandle;

    #[derive(Clone)]
    pub struct Audio;
    impl Audio {
        pub fn samples(&self) -> &[f32] {
            &[]
        }
        pub fn rate(&self) -> u32 {
            0
        }
        pub fn seconds(&self) -> f32 {
            0.0
        }
        pub fn ended(&self) -> std::time::Instant {
            std::time::Instant::now()
        }
        pub fn tail(&self, _: f32) -> Audio {
            Audio
        }
    }
    pub struct Matcher;
    impl Matcher {
        pub fn open(_: &AppHandle, _: &std::path::Path) -> Result<Self, String> {
            Err("声を見分けるのは Windows だけ".into())
        }
        pub fn of(&self, _: &[f32]) -> Option<Vec<f32>> {
            None
        }
    }
    pub struct Tagger;
    impl Tagger {
        pub fn open(_: &AppHandle, _: &std::path::Path, _: &std::path::Path) -> Result<Self, String> {
            Err("音の種類を見分けるのは Windows だけ".into())
        }
        pub fn of(&self, _: &[f32]) -> Vec<(i32, f32)> {
            Vec::new()
        }
    }
    pub struct Voice {
        pub mic: Vec<f32>,
        pub pc: bool,
    }
    pub fn record_voice(_: &AppHandle, _: &std::sync::atomic::AtomicBool, _: std::time::Duration, _ready: impl FnOnce()) -> Result<Voice, String> {
        Err("声を見分けるのは Windows だけ".into())
    }
    pub fn spoken(_: &AppHandle, _: &[f32]) -> Result<Vec<f32>, String> {
        Err("声を見分けるのは Windows だけ".into())
    }
    pub fn fetch_vad(_: &AppHandle, _: &std::sync::atomic::AtomicBool) -> Result<(), String> {
        Err("声を見分けるのは Windows だけ".into())
    }
    pub struct Recording;
    impl Recording {
        pub fn held(&self) -> f32 {
            0.0
        }
        pub fn finish(self) -> Result<Audio, String> {
            Err("声で話しかけるのは Windows だけ".into())
        }
    }
    pub fn start(_: &AppHandle, _ready: impl FnOnce() + Send + 'static) -> bool {
        false
    }
    pub fn stop() -> Option<Recording> {
        None
    }
    pub fn model_ready(_: &AppHandle) -> bool {
        false
    }
    pub fn vad_ready(_: &AppHandle) -> bool {
        false
    }
    pub fn stop_listening() {}
    pub fn recording() -> bool {
        false
    }
    pub fn listen(_: &AppHandle, _own_voice: impl Fn(std::time::Instant) -> bool, _on: super::Listened<impl Fn(bool), impl Fn(Audio), impl Fn(Option<(Audio, Option<super::who::Clip>)>), impl Fn(Audio, Option<super::who::Clip>), impl Fn(), impl Fn() -> f32, impl Fn(super::Overlap), impl Fn() -> Option<super::over::Answer>, impl Fn(bool), impl Fn(f32, Audio, Option<super::who::Clip>), impl Fn(Audio, Option<super::who::Clip>)>) -> Result<(), String> {
        Err("声で話しかけるのは Windows だけ".into())
    }
    pub fn download(_: &AppHandle) -> Result<(), String> {
        Err("声で話しかけるのは Windows だけ".into())
    }
    pub fn load(_: &AppHandle, _: &super::model::Model) -> Result<(), String> {
        Err("声で話しかけるのは Windows だけ".into())
    }
    pub fn recognizer(_: &AppHandle) -> Result<(), String> {
        Err("声で話しかけるのは Windows だけ".into())
    }
    pub fn words(_: &AppHandle, _: Vec<f32>, _: u32, _: std::time::Instant, _: &dyn Fn() -> bool) -> Result<Option<Vec<String>>, String> {
        Err("Windows でだけ使える".into())
    }
    pub fn compare(_: &AppHandle, _: &Audio) -> Result<(Option<super::over::Answer>, String), String> {
        Err("Windows でだけ使える".into())
    }
    pub fn again(_: &AppHandle, _: &[f32], _: u32) -> Option<String> {
        None
    }
    pub fn transcribe(_: &AppHandle, _: &Audio) -> Result<String, String> {
        Err("声で話しかけるのは Windows だけ".into())
    }
}

#[cfg(test)]
mod steps_tests {
    use super::*;

    /// 並べた仕事の時刻と点数の時間が、それぞれの欄に入る
    #[test]
    fn the_results_keep_each_job_in_its_own_place() {
        let start = std::time::Instant::now();
        let span = |ms| (start, start + std::time::Duration::from_millis(ms));
        let (scored, score) = channel();
        let (measures, measured) = channel();
        scored.send((Some(who::Score { value: Some(0.5), ms: 40 }), span(200))).unwrap();
        measures.send((None, span(300))).unwrap();
        let (score, measured, spent) = results(span(100), &score, &measured);
        assert!(score.is_some() && measured.is_none());
        assert_eq!((spent.stt, spent.score, spent.score_ms, spent.tone), (Some(span(100)), Some(span(200)), Some(40), Some(span(300))));
    }
}

#[cfg(test)]
mod said_tests {
    use super::*;

    #[test]
    fn a_voice_that_may_hold_other_sounds_is_doubtful() {
        let of = |clean, reading| {
            let mut clip = who::Clip::new(vec![0.1; 48_000], false, reading);
            clip.clean = clean;
            said(gate::Voice::Mine, Some(0.6), Some(&clip), 1.0, 4.0).doubtful
        };
        assert!(!of(true, false));
        assert!(of(false, false) && of(true, true), "PC の音が混ざっていないと確かめていない・読み上げに重なった");
        assert!(said(gate::Voice::Mine, Some(0.6), None, 1.0, 4.0).doubtful, "点数を出す音がない");
    }
}

#[cfg(test)]
mod key_tests {
    use super::*;
    use tauri_plugin_global_shortcut::Code;

    /// 表示するキーと、実際に登録するキーがずれないように（#569 で Ctrl+Alt+M に変えたとき、登録だけ古いままだった）。
    /// 声で話しかけるキーは、設定に書いた文字をそのまま読んで登録する（#624）
    /// 置き換えがオフで、Copilot キーがあると分かっている PC では、打つキーを NEMU. に通さない
    #[test]
    fn the_keyboard_hook_is_only_there_when_needed() {
        assert!(hook_needed(true, true));
        assert!(hook_needed(true, false));
        assert!(hook_needed(false, false));
        assert!(!hook_needed(false, true));
    }

    #[test]
    fn registered_key_matches_the_shown_key() {
        assert_eq!(Key::parse(FALLBACK), Some(Key::Shortcut(FALLBACK.into(), Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyM))));
        assert_eq!(Key::parse("copilot"), Some(Key::Copilot));
        assert_eq!(Key::parse(COPILOT).map(|key| key.label()), Some("Copilot キー".into()));
        // 文字だけ・Shift と文字だけは、ふだんの入力を奪うので使わない
        assert_eq!(Key::parse("M"), None);
        assert_eq!(Key::parse("Shift+M"), None);
        assert!(Key::parse("F9").is_some());
        assert_eq!(Key::parse("でたらめ"), None);
        assert_eq!(crate::shortcut::KEY.parse::<Shortcut>().unwrap(), crate::shortcut::shortcut());
    }
}

/// Copilot キー（#624）。キーボードは Copilot キーを「左 Win → 左 Shift → F23」を押す・「F23 → 左 Shift → 左 Win」を離す、として送る。
/// キーボードのフック（WH_KEYBOARD_LL）でこの並びを見つけて、Windows に届く前に止める（Copilot のアプリは開かない）。
/// 並びが途中で崩れたら（Win だけ・Win+E など）、止めていたキーをそのまま送り直すので、ほかの Win のキーはふだんどおり使える
#[cfg(windows)]
mod copilot {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_F23, VK_LSHIFT, VK_LWIN,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, GetMessageW, PeekMessageW, PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, KBDLLHOOKSTRUCT, LLKHF_EXTENDED,
        LLKHF_UP, MSG, PM_NOREMOVE, WH_KEYBOARD_LL, WM_QUIT,
    };
    use windows::Win32::System::Threading::{GetCurrentThread, GetCurrentThreadId, SetThreadPriority, THREAD_PRIORITY_TIME_CRITICAL};

    /// 送り直したキーの印（フックがもう一度止めないように）
    const MARK: usize = 0x4E45_4D55; // "NEMU"
    /// Win を押してから、ここまでに Shift と F23 が来なければ、Copilot キーではない
    const WAIT: Duration = Duration::from_millis(100);

    #[derive(Clone, Copy, PartialEq)]
    enum Stage {
        Idle,
        /// 左 Win（と左 Shift）を止めて、F23 を待っている
        Waiting,
        /// Copilot キーが押されている
        Down,
        /// F23 を離したあと、左 Shift と左 Win の離すを止める
        Releasing,
    }

    /// フックから別のスレッドへ渡すこと
    pub enum Event {
        /// Copilot キーが押された（置き換えがオフでも知らせる。この PC に Copilot キーがあると分かる）
        Seen,
        /// 置き換えがオンのとき：押した
        Down,
        /// 置き換えがオンのとき：離した
        Up,
    }

    struct State {
        stage: Stage,
        held: Vec<KBDLLHOOKSTRUCT>,
        since: Instant,
        /// 別のスレッドへ渡す。フックはすぐ返さないと Windows に外される
        events: std::sync::mpsc::Sender<Event>,
    }

    static STATE: Mutex<Option<State>> = Mutex::new(None);

    /// 動いているフックのスレッド（番号と、終わるのを待つためのもの）。なければ外れている
    static RUNNING: Mutex<Option<(u32, std::thread::JoinHandle<()>)>> = Mutex::new(None);

    /// フックを外す。外れるまで待つ（すぐ付け直しても、前のスレッドの後片づけと重ならないように）
    pub fn stop() {
        let Some((id, thread)) = RUNNING.lock().unwrap_or_else(|e| e.into_inner()).take() else { return };
        let _ = unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) };
        let _ = thread.join();
    }

    /// フックを付ける。もう付いていれば何もしない
    pub fn start(handler: impl Fn(Event) + Send + 'static) -> Result<(), String> {
        let mut running = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
        if running.is_some() {
            return Ok(());
        }
        let (events, received) = std::sync::mpsc::channel::<Event>();
        std::thread::spawn(move || {
            for event in received {
                handler(event);
            }
        });
        let (sender, receiver) = std::sync::mpsc::channel();
        let thread = std::thread::spawn(move || {
            // 打つキーは、このスレッドが返事をするまで届かない。PC が忙しくても待たせないように、優先度を上げる（することは、ごくわずか）
            let _ = unsafe { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL) };
            let mut message = MSG::default();
            // メッセージの待ち行列を先に作る（作る前に届いた「外す」の合図は、なくなってしまう）
            let _ = unsafe { PeekMessageW(&mut message, None, 0, 0, PM_NOREMOVE) };
            *STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(State { stage: Stage::Idle, held: Vec::new(), since: Instant::now(), events });
            let hook = match unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(hook), None, 0) } {
                Ok(hook) => hook,
                Err(e) => {
                    let _ = sender.send(Err(e.to_string()));
                    *STATE.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    return;
                }
            };
            let _ = sender.send(Ok(unsafe { GetCurrentThreadId() }));
            // フックは、このスレッドがメッセージを待っているあいだに呼ばれる
            while unsafe { GetMessageW(&mut message, None, 0, 0) }.as_bool() {}
            // 止めていたキーがあれば、送り直してから外す（外したあとだと、本物の「離す」に追いこされて、押しっぱなしになる）
            let state = STATE.lock().unwrap_or_else(|e| e.into_inner()).take();
            if let Some(state) = state {
                if state.stage == Stage::Down {
                    let _ = state.events.send(Event::Up); // 話している途中で外すときは、離したことにする
                }
                replay(&state.held);
            }
            let _ = unsafe { UnhookWindowsHookEx(hook) };
        });
        let id = receiver.recv().map_err(|e| e.to_string())??;
        *running = Some((id, thread));
        Ok(())
    }

    /// 止めていたキーを、そのまま送り直す
    fn replay(keys: &[KBDLLHOOKSTRUCT]) {
        let inputs: Vec<INPUT> = keys
            .iter()
            .map(|key| {
                let mut flags = Default::default();
                if key.flags.contains(LLKHF_UP) {
                    flags |= KEYEVENTF_KEYUP;
                }
                if key.flags.contains(LLKHF_EXTENDED) {
                    flags |= KEYEVENTF_EXTENDEDKEY;
                }
                INPUT {
                    r#type: INPUT_KEYBOARD,
                    Anonymous: INPUT_0 {
                        ki: KEYBDINPUT { wVk: VIRTUAL_KEY(key.vkCode as u16), wScan: key.scanCode as u16, dwFlags: flags, time: 0, dwExtraInfo: MARK },
                    },
                }
            })
            .collect();
        if !inputs.is_empty() {
            unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
        }
    }

    unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0 {
            let key = unsafe { *(lparam.0 as *const KBDLLHOOKSTRUCT) };
            if key.dwExtraInfo != MARK && handle(key) {
                return LRESULT(1);
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    /// 止めるなら true
    fn handle(key: KBDLLHOOKSTRUCT) -> bool {
        let mut slot = STATE.lock().unwrap_or_else(|e| e.into_inner());
        let Some(state) = slot.as_mut() else { return false };
        let up = key.flags.contains(LLKHF_UP);
        let vk = VIRTUAL_KEY(key.vkCode as u16);
        // 置き換えがオフ：何も止めない（Copilot キーは Windows の Copilot を開く）。F23 は Copilot キーだけが送るので、来たら覚える
        if !super::REPLACE.load(std::sync::atomic::Ordering::SeqCst) {
            if vk == VK_F23 && !up && !super::SEEN.load(std::sync::atomic::Ordering::SeqCst) {
                let _ = state.events.send(Event::Seen);
            }
            // 止めている途中でオフにされたら、止めていたキーを送り直す。話している途中なら、離したことにする
            if std::mem::replace(&mut state.stage, Stage::Idle) == Stage::Down {
                let _ = state.events.send(Event::Up);
            }
            let held = std::mem::take(&mut state.held);
            drop(slot);
            replay(&held);
            return false;
        }
        match state.stage {
            Stage::Idle if vk == VK_LWIN && !up => {
                state.stage = Stage::Waiting;
                state.held = vec![key];
                state.since = Instant::now();
                true
            }
            Stage::Idle => false,
            Stage::Waiting => {
                let in_time = state.since.elapsed() < WAIT;
                if in_time && !up && vk == VK_LSHIFT && state.held.len() == 1 {
                    state.held.push(key);
                    true
                } else if in_time && !up && vk == VK_F23 && state.held.len() == 2 {
                    state.stage = Stage::Down;
                    state.held.clear();
                    let _ = state.events.send(Event::Seen);
                    let _ = state.events.send(Event::Down);
                    true
                } else {
                    // Copilot キーではなかった：止めていたキーと、このキーを、その順に送り直す
                    let mut keys = std::mem::take(&mut state.held);
                    keys.push(key);
                    state.stage = Stage::Idle;
                    drop(slot);
                    replay(&keys);
                    true
                }
            }
            Stage::Down if vk == VK_F23 && up => {
                state.stage = Stage::Releasing;
                let _ = state.events.send(Event::Up);
                true
            }
            // 押しているあいだの F23 のくり返し
            Stage::Down => vk == VK_F23 || (vk == VK_LWIN || vk == VK_LSHIFT) && !up,
            Stage::Releasing if up && (vk == VK_LSHIFT || vk == VK_LWIN) => {
                if vk == VK_LWIN {
                    state.stage = Stage::Idle;
                }
                true
            }
            Stage::Releasing => {
                state.stage = Stage::Idle;
                false
            }
        }
    }
}

#[cfg(not(windows))]
mod copilot {
    #[allow(dead_code)]
    pub enum Event {
        Seen,
        Down,
        Up,
    }
    pub fn start(_handler: impl Fn(Event) + Send + 'static) -> Result<(), String> {
        Err("Copilot キーは Windows だけ".into())
    }
    pub fn stop() {}
}

#[cfg(test)]
mod ears_tests {
    use super::*;

    #[test]
    fn own_voice_is_dropped_and_listening_comes_back() {
        let mut ears = Ears::default();
        let heard: Vec<Heard> = [false, true, true, false, true].map(|own| ears.hear(own)).into();
        // 鳴りはじめたら、途中まで聞いた声も忘れる。鳴り終えたら、また聞く
        assert_eq!(heard, [Heard::Use, Heard::Forget, Heard::Drop, Heard::Use, Heard::Forget]);
    }
}
