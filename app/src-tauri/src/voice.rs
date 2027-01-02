//! NEMU. の声（#343）。この PC の Irodori-TTS で読み上げるワーカー（voice/irodori_voice.py）を、アプリで 1 つだけ動かす。
//! 声を作るところは、speech.cpp（NEMU-Lab #12。モデルを読み込んだまま待つ）か、前からの Irodori の Python。設定で選ぶ。
//! どちらもない PC では何もしない（吹き出しとチャットは、文字だけになる）。docs/voice.md

use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, State};

use crate::memory::Owner;

#[derive(Default)]
struct VoiceState {
    enabled: bool,
    /// セリフの音量（0〜1。#347）。まだ聞いていなければ None（1 で鳴らす）
    volume: Option<f32>,
    worker: Option<Child>,
    /// 設定で選んだ、声を作るところ（None は「おまかせ」：speech.cpp があればそれ、なければ Irodori）
    engine: Option<Engine>,
    /// この PC だけで声を作る（オンのあいだは、ElevenLabs にキーも文も渡さない）
    local_only: bool,
    /// 動いているワーカーが使っている、声を作るところ
    running: Option<Engine>,
    /// 声のパターン（空は、はじめの声）。声そのものの決まりはワーカーにある（voice/patterns.py）
    pattern: String,
    /// 話さない時間がこれだけ続いたら、この PC の声のモデルを手放す（分。None は手放さない。NEMU-Lab #155）
    rest_minutes: Option<u32>,
}

/// はじめの声（パターン1）。この声だけが、録音済みのセリフと ElevenLabs を使う
const FIRST_PATTERN: &str = "original";

/// 声のパターンの名前として受け取れる形か（知らない名前は、ワーカーがはじめの声として扱う）
fn pattern_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 32 && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// この声は、この PC だけで作る（はじめの声のほかは、設定がどうであっても外に出さない）
fn local_pattern(pattern: &str) -> bool {
    !pattern.is_empty() && pattern != FIRST_PATTERN
}

/// 選んである声に合わせた合図にする。はじめの声には、気分と眠さを渡さない（これまでと同じ合図。文のことばだけで話し方が決まる）
fn for_voice(request: VoiceRequest, pattern: &str) -> VoiceRequest {
    match request {
        VoiceRequest::ChatNext { nelka, answer, .. } if !local_pattern(pattern) => VoiceRequest::ChatNext { nelka, mood: None, sleepiness: None, answer },
        // 先に作る出だしも、返事と同じ話し方にする（違うと、作った声が使われない）
        VoiceRequest::Ahead { lines, .. } if !local_pattern(pattern) => VoiceRequest::Ahead { lines, mood: None, sleepiness: 0.0 },
        other => other,
    }
}

/// この PC で声を作るところ
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    /// speech.cpp ＋ Irodori-TTS v5 Small PDD4（NEMU-Lab #12）
    Speechcpp,
    /// Irodori-TTS の Python（前からの方式）
    Irodori,
}

impl Engine {
    fn name(self) -> &'static str {
        match self {
            Engine::Speechcpp => "speechcpp",
            Engine::Irodori => "irodori",
        }
    }
}

#[derive(Default)]
pub struct Voice(Mutex<VoiceState>);

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum VoiceRequest {
    /// 声のオン・オフと、セリフの音量（0〜1）。フロントエンドから
    Configure {
        enabled: bool,
        #[serde(default = "full_volume")]
        volume: f32,
        /// 声を作るところ（なければ、おまかせ）
        #[serde(default, skip_serializing_if = "Option::is_none")]
        engine: Option<Engine>,
        /// この PC だけで声を作る
        #[serde(default, rename = "localOnly")]
        local_only: bool,
        /// 声のパターン（なければ、はじめの声）
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pattern: Option<String>,
        /// 話さない時間が何分続いたら、この PC の声のモデルを手放すか（なければ、手放さない）
        #[serde(default, rename = "restMinutes", skip_serializing_if = "Option::is_none")]
        rest_minutes: Option<u32>,
    },
    /// 話さない時間が seconds 秒続いたら、この PC の声のモデルを手放す（None は手放さない）。ワーカーにだけ送る
    Rest { seconds: Option<u32> },
    /// 声のパターン。バックエンドだけが送る。load は、その声をいま読み込んでおくか
    Pattern { id: String, load: bool },
    /// セリフの音量（0〜1）。ワーカーにだけ送る（次に鳴らす音から効く）
    Volume { volume: f32 },
    /// モデルの用意を始める（GPU のある PC だけ。ワーカーが決める）
    Warm,
    /// 吹き出しのセリフ
    /// pattern は、設定の「聞く」でその声を 1 回だけ聞くとき（選んである声は変えない）
    /// queue は、デスクトップの吹き出しの順番（"next"・"more"・"light"。ワーカーの `say_bubble`）。なければ、前の声を止めてすぐ読む
    Bubble {
        text: String,
        style: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        pattern: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        queue: Option<String>,
    },
    /// 使う人がチャットで話しかけた（前の読み上げを止め、モデルの用意を始める）
    ChatStart,
    /// 次の返事が始まる（前の返事の読み上げは続ける）。ネルカの返事なら nelka が true
    /// mood と sleepiness は、NEMU. のいまの気分（voice/delivery.py の感情の名前）と眠さ（0〜1）。バックエンドが入れる
    ChatNext {
        #[serde(default)]
        nelka: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mood: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        sleepiness: Option<f32>,
        /// 返事の番号。声を出せなかったとき、ワーカーがどの返事かを返すのに使う（NEMU-Lab #75）
        #[serde(default, skip_serializing_if = "Option::is_none")]
        answer: Option<u64>,
    },
    /// 予測した反応への出だしを、先に作っておく（鳴らさない。決定 103）。バックエンドだけが送る
    Ahead {
        lines: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        mood: Option<String>,
        sleepiness: f32,
    },
    ChatDelta { text: String },
    ChatFinish { text: String },
    ChatStop,
    /// 読み上げをやめる。by は止めたところで、ワーカーが voice.log に書く（聞こえたことばは渡さない）
    Stop {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        by: Option<StopBy>,
    },
    /// 鳴っている鼻歌だけを止める（決定 094）
    HumStop,
    /// 鳴っている声を、その場で休める（on）・続ける。使う人が割り込んだかを確かめるあいだだけ（hear/over.rs）
    Hush { on: bool },
    /// 使う人が話している途中の、短い相づち（決定 087）。何も鳴っていないときだけ鳴らし、鳴っていることは知らせてこない。
    /// within 秒のうちに鳴らしはじめられなければ、鳴らさない
    Nod { within: f32 },
    /// 名前を呼ばれたときの短い返事（決定 108）。声が鳴っていなければ鳴らし、鳴っていることは知らせてこない。
    /// within が 0 なら、声を作っておくだけ。バックエンドだけが送る
    Hail { within: f32 },
    /// 記録を消す。読み上げの待ちと、覚えている音声も捨てる
    Forget,
    /// ElevenLabs のキーと声（#591）。バックエンドだけが送る（フロントエンドからは受けない）。キーが空なら使わない
    /// nelka はネルカの声の ID（空ならネルカは話さない）
    Cloud { key: String, voice: String, nelka: String },
}

/// 読み上げを止めたところ。待ち受けの 2 つ（heard・talked_over）は、設定の「聞く」を止めない（ワーカーの HEARD_STOPS）
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StopBy {
    /// 待ち受けが、NEMU. への話しかけと決めた
    Heard,
    /// NEMU. の声にかぶせて、話し声がした
    TalkedOver,
    /// 話すキーを押した
    Key,
    /// 声の登録を始めた
    Enroll,
    /// AI の利用の同意を取り消した
    Consent,
    /// 「声を出す」をオフにした
    Off,
}

impl VoiceRequest {
    pub fn stop(by: StopBy) -> Self {
        Self::Stop { by: Some(by) }
    }
}

fn full_volume() -> f32 {
    1.0
}

/// Irodori の環境の Python（仮想環境のフォルダの名前は env か venv）
fn python(root: &Path) -> Option<PathBuf> {
    ["env", "venv"].iter().map(|name| root.join(name).join("Scripts/python.exe")).find(|path| path.is_file())
}

fn runtime_present(root: &Path) -> bool {
    python(root).is_some()
        && root.join("src/irodori_tts/inference_runtime.py").is_file()
        && ["", "-MF"].iter().any(|name| root.join(format!("hf-cache/hub/models--Aratako--Irodori-TTS-v5-Small{name}")).is_dir())
        && root.join("hf-cache/hub/models--Aratako--Semantic-DACVAE-Japanese-32dim").is_dir()
}

/// speech.cpp のモデル。`models\` にある最初のものを使う（どれも w384-48k のデコーダーが入っている）。
/// 2 ステップ版を先にする：この PC（Core i5-1335U）の内蔵 GPU で、4 ステップ版の半分ほどの時間で作れる（NEMU-Lab #78）。
/// 環境変数 NEMU_SPEECH_MODEL_FILE にファイル名を入れると、それを使う（4 ステップ版に戻すときなど）
const SPEECH_MODELS: [&str; 2] = ["Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf", "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf"];

/// speech.cpp の環境（`bin\speech.exe` と `models\` のモデル）
#[derive(Clone, Debug, PartialEq)]
struct Speech {
    home: PathBuf,
    exe: PathBuf,
    model: PathBuf,
}

fn speech_present(home: &Path) -> Option<Speech> {
    speech_present_with(home, std::env::var("NEMU_SPEECH_MODEL_FILE").ok().as_deref())
}

/// `models\` にある、使うモデル
pub fn speech_model(home: &Path) -> Option<PathBuf> {
    speech_model_with(home, std::env::var("NEMU_SPEECH_MODEL_FILE").ok().as_deref())
}

fn speech_model_with(home: &Path, chosen: Option<&str>) -> Option<PathBuf> {
    // 選んだ名前はファイル名だけを使う（フォルダをまたがない）
    let chosen = chosen.and_then(|name| Path::new(name).file_name()).and_then(|name| name.to_str());
    chosen.into_iter().chain(SPEECH_MODELS).map(|name| home.join("models").join(name)).find(|model| model.is_file())
}

fn speech_present_with(home: &Path, chosen: Option<&str>) -> Option<Speech> {
    let exe = home.join("bin/speech.exe");
    let model = speech_model_with(home, chosen)?;
    exe.is_file().then(|| Speech { home: home.to_path_buf(), exe, model })
}

/// この PC で声を作れるもの。ワーカー（irodori_voice.py）を動かす Python は、Irodori の環境のものか、speech.cpp の環境の `python\python.exe`
#[derive(Clone, Debug, PartialEq)]
struct Runtime {
    python: PathBuf,
    /// Irodori の環境（モデルまでそろっているとき）
    irodori: Option<PathBuf>,
    speech: Option<Speech>,
}

impl Runtime {
    /// 設定で選んだものが使えればそれ。選んでいなければ speech.cpp、なければ Irodori。
    /// 選んだものがこの PC になければ、もう片方で読む（どちらもこの PC の中で作る）
    fn engine(&self, chosen: Option<Engine>) -> Engine {
        match chosen {
            Some(Engine::Irodori) if self.irodori.is_some() => Engine::Irodori,
            Some(Engine::Speechcpp) if self.speech.is_some() => Engine::Speechcpp,
            _ if self.speech.is_some() => Engine::Speechcpp,
            _ => Engine::Irodori,
        }
    }

    /// ワーカーを動かすフォルダ
    fn root(&self, engine: Engine) -> &Path {
        match (engine, &self.irodori, &self.speech) {
            (Engine::Irodori, Some(root), _) | (_, Some(root), None) => root,
            (_, _, Some(speech)) => &speech.home,
            (_, None, None) => Path::new("."),
        }
    }
}

fn runtime_at(irodori: &Path, speech: &Path) -> Option<Runtime> {
    let speech_python = speech.join("python/python.exe");
    let python = python(irodori).or_else(|| speech_python.is_file().then_some(speech_python))?;
    let runtime = Runtime { python, irodori: runtime_present(irodori).then(|| irodori.to_path_buf()), speech: speech_present(speech) };
    (runtime.irodori.is_some() || runtime.speech.is_some()).then_some(runtime)
}

/// Irodori の環境：環境変数 NEMU_IRODORI_HOME か、アプリのデータのフォルダの irodori。
/// speech.cpp の環境：環境変数 NEMU_SPEECH_HOME か、アプリのデータのフォルダの speech
fn homes(app: &AppHandle) -> Option<(PathBuf, PathBuf)> {
    if !cfg!(windows) {
        return None;
    }
    let data = app.path().app_data_dir().ok()?;
    let folder = |variable: &str, name: &str| std::env::var_os(variable).map(PathBuf::from).unwrap_or_else(|| data.join(name));
    Some((folder("NEMU_IRODORI_HOME", "irodori"), folder("NEMU_SPEECH_HOME", "speech")))
}

fn runtime(app: &AppHandle) -> Option<Runtime> {
    let (irodori, speech) = homes(app)?;
    runtime_at(&irodori, &speech)
}

/// speech.cpp の環境を置くフォルダと、ワーカーを動かす Python が Irodori の環境にもうあるか（設定から入れるとき。voice_setup.rs）
pub fn speech_home(app: &AppHandle) -> Option<(PathBuf, bool)> {
    let (irodori, speech) = homes(app)?;
    Some((speech, python(&irodori).is_some()))
}

/// speech.cpp の環境だけで声を作れるか
#[cfg(test)]
pub fn speech_ready(home: &Path) -> bool {
    runtime_at(Path::new("none"), home).is_some_and(|found| found.speech.is_some())
}

/// デバッグ用の声の段階の表示（#595）。段階が変わるたびに、前の段階にかかった秒数と一緒に NEMU. のウィンドウへ送る。
/// 段階：（待ち受け中 →）聞いている → 文字にしている → 返事を考え中 → 声を作っている → 読み上げ中 → 終わり
static STAGE: Mutex<Option<(String, std::time::Instant)>> = Mutex::new(None);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StageEvent {
    stage: String,
    /// 前の段階と、それにかかった秒数
    previous: Option<String>,
    seconds: Option<f32>,
}

/// 声が鳴っているか・作っているか。いまのワーカーの知らせ（{"sounding": …} と {"voicing": …}。true か false）だけで決める。
/// 段階（STAGE）は表示のためのもので、鳴っている途中でも「返事を考え中」などに書きかわり、作るのをやめたときに戻らないこともあるので、
/// ここには使わない
struct Sounding {
    /// いまのワーカーの番号。前のワーカーが遅れて送った知らせと終わりは使わない
    worker: u64,
    on: bool,
    ended: Option<std::time::Instant>,
    /// 声を作っている・鳴らすのを待っている・鳴っている
    voicing: bool,
    /// 鳴っている声（鳴り終えていれば、最後に鳴った声）が、鼻歌か（決定 094）
    hum: bool,
}

static SOUNDING: Mutex<Sounding> = Mutex::new(Sounding { worker: 0, on: false, ended: None, voicing: false, hum: false });

impl Sounding {
    /// 新しいワーカーになった。その番号を返す
    fn next_worker(&mut self, now: std::time::Instant) -> u64 {
        self.stop(now);
        self.worker += 1;
        self.worker
    }

    /// ワーカーの知らせ 1 行。声の知らせなら true（番号が古ければ、読むだけで使わない）
    fn report(&mut self, worker: u64, value: &serde_json::Value, now: std::time::Instant) -> bool {
        let read = |key| value.get(key).and_then(serde_json::Value::as_bool);
        let (sounding, voicing) = (read("sounding"), read("voicing"));
        if worker == self.worker {
            if let Some(on) = sounding {
                self.set(on, now);
                if on {
                    self.hum = read("hum").unwrap_or(false);
                }
            }
            self.voicing = voicing.unwrap_or(self.voicing);
        }
        sounding.or(voicing).is_some()
    }

    /// ワーカーが終わった（途中で落ちたときも、待ち受けが聞こえないままにならないように）
    fn worker_ended(&mut self, worker: u64, now: std::time::Instant) {
        if worker == self.worker {
            self.stop(now);
        }
    }

    fn stop(&mut self, now: std::time::Instant) {
        self.set(false, now);
        self.voicing = false;
    }

    fn set(&mut self, on: bool, now: std::time::Instant) {
        if self.on && !on {
            self.ended = Some(now);
        }
        self.on = on;
    }

    /// 鳴っているか、now のときに、鳴り終えてから tail がたっていない（now のあとに鳴り終えたときも）
    fn within(&self, tail: std::time::Duration, now: std::time::Instant) -> bool {
        self.on || self.ended.is_some_and(|at| now.saturating_duration_since(at) < tail)
    }
}

fn sounding() -> std::sync::MutexGuard<'static, Sounding> {
    SOUNDING.lock().unwrap_or_else(|e| e.into_inner())
}

/// from からいままでに声が鳴ったか（鳴り終えてから tail まで入れる）。待ち受け（#624）は、from から録った音を捨てる
pub fn sounded_since(from: std::time::Instant, tail: std::time::Duration) -> bool {
    sounding().within(tail, from)
}

/// ネムの鼻歌が鳴っているか、鳴り終えてから tail がたっていないか
#[cfg_attr(not(windows), allow(dead_code))]
pub fn humming(tail: std::time::Duration) -> bool {
    let now = sounding();
    now.hum && now.within(tail, std::time::Instant::now())
}

/// 声が最後に鳴り終えた時刻
pub fn ended() -> Option<std::time::Instant> {
    sounding().ended
}

/// NEMU. が声を出しているか、出そうとしているか
pub fn speaking() -> bool {
    let now = sounding();
    now.on || now.voicing
}

/// 声を作っているか・鳴っているかを、デスクトップのキャラに知らせる（返事の声より先に、踊り・鼻歌を始めないように）
fn tell_voicing(app: &AppHandle) {
    use tauri::Emitter;
    let _ = app.emit_to("main", "voice-voicing", speaking());
}

pub fn stage(app: &AppHandle, name: &str) {
    use tauri::Emitter;
    let mut current = STAGE.lock().unwrap_or_else(|e| e.into_inner());
    if current.as_ref().is_some_and(|(stage, _)| stage == name) {
        return;
    }
    let previous = current.take();
    *current = Some((name.to_string(), std::time::Instant::now()));
    let event = StageEvent {
        stage: name.into(),
        seconds: previous.as_ref().map(|(_, since)| since.elapsed().as_secs_f32()),
        previous: previous.map(|(stage, _)| stage),
    };
    let _ = app.emit_to("main", "voice-stage", event);
}

/// 声を出す設定がオンで、声を作れるか
pub fn enabled(app: &AppHandle) -> bool {
    app.state::<Voice>().0.lock().is_ok_and(|state| state.enabled) && runtime(app).is_some()
}

#[tauri::command]
pub fn voice_available(app: AppHandle) -> bool {
    runtime(&app).is_some()
}

/// 設定の画面に返す、この PC で声を作れるところ
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceEngines {
    speechcpp: bool,
    irodori: bool,
    /// 設定で選んでいないときに使うもの
    auto: Option<Engine>,
}

#[tauri::command]
pub fn voice_engines(app: AppHandle) -> VoiceEngines {
    let found = runtime(&app);
    VoiceEngines {
        speechcpp: found.as_ref().is_some_and(|r| r.speech.is_some()),
        irodori: found.as_ref().is_some_and(|r| r.irodori.is_some()),
        auto: found.as_ref().map(|r| r.engine(None)),
    }
}

fn start_worker(app: &AppHandle, runtime: &Runtime, engine: Engine) -> std::io::Result<Child> {
    let root = runtime.root(engine);
    let assets = app.path().resource_dir().map_err(std::io::Error::other)?.join("voice");
    // Python が読めるように、先頭の \\?\ を外す
    let assets = PathBuf::from(assets.to_string_lossy().trim_start_matches(r"\\?\"));
    let logs = app.path().app_cache_dir().map_err(std::io::Error::other)?;
    fs::create_dir_all(&logs)?;
    // 前のワーカーのログを 1 つだけ残す（起動し直すたびに消えると、声が出なかった回のことが分からなくなる。NEMU-Lab #74）
    let _ = fs::rename(logs.join("voice.log"), logs.join("voice.previous.log"));
    let log = File::create(logs.join("voice.log"))?;
    let mut command = Command::new(&runtime.python);
    command
        .args(["-I", "-X", "utf8", "-B", "-u"])
        .arg(assets.join("irodori_voice.py"))
        .arg(root)
        .arg(assets)
        .current_dir(root)
        .env("HF_HOME", root.join("hf-cache"))
        .env("HF_HUB_OFFLINE", "1")
        .env("TRANSFORMERS_OFFLINE", "1")
        .env("OPENBLAS_NUM_THREADS", "1")
        .env("NEMU_VOICE_ENGINE", engine.name())
        // speech.cpp は更新を確かめに行かない（ワーカーはもともと行かないが、念のため）
        .env("SPEECH_NO_UPDATE_CHECK", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log.try_clone()?);
    match runtime.speech.as_ref().filter(|_| engine == Engine::Speechcpp) {
        // モデルはファイルの場所で渡す（名前で渡すと、speech.cpp が Hugging Face から取りに行く）
        // 声ファイル（参照の録音から 1 回だけ作る）は、ログと同じキャッシュのフォルダに置く
        Some(speech) => command.env("NEMU_SPEECH_EXE", &speech.exe).env("NEMU_SPEECH_MODEL", &speech.model).env("NEMU_SPEECH_CACHE", &logs),
        None => command.env_remove("NEMU_SPEECH_EXE").env_remove("NEMU_SPEECH_MODEL"),
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn()?;
    // ワーカーは段階（{"stage": …}）を 1 行ずつ書く。ほかの行はログへ
    if let Some(out) = child.stdout.take() {
        let app = app.clone();
        let worker = sounding().next_worker(std::time::Instant::now());
        std::thread::spawn(move || {
            use std::io::BufRead;
            let mut log = log;
            for line in std::io::BufReader::new(out).lines().map_while(Result::ok) {
                let value = serde_json::from_str::<serde_json::Value>(&line).ok();
                // 口の形（リップシンク）は、そのままデスクトップのキャラのウィンドウへ（app/src/lip-sync.ts）。ログには書かない
                if let Some(lip) = value.as_ref().filter(|v| is_lip_report(v)) {
                    use tauri::Emitter;
                    let _ = app.emit_to("main", "voice-lip", lip);
                    continue;
                }
                if value.as_ref().is_some_and(|v| sounding().report(worker, v, std::time::Instant::now())) {
                    tell_voicing(&app);
                    continue;
                }
                if let Some(answer) = value.as_ref().and_then(|v| v.get("nodded")?.as_str()) {
                    crate::hear::nod_answered(answer);
                    continue;
                }
                if let Some(report) = value.as_ref().and_then(cloud_report) {
                    cloud_failed(&app, report);
                    continue;
                }
                // 選んだ声の用意（用意している・使える・使えない）は、設定の画面へ
                if let Some(report) = value.as_ref().and_then(pattern_report) {
                    use tauri::Emitter;
                    *PATTERN_STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(report.clone());
                    let _ = app.emit_to("settings", "voice-pattern", report);
                    continue;
                }
                // GPU で声を作っているあいだは、キャラの描画を減らす（app/src/main.ts。内蔵 GPU を分け合うため、#80）
                if let Some(on) = value.as_ref().and_then(making_report) {
                    use tauri::Emitter;
                    let _ = app.emit_to("main", "voice-making", on);
                    continue;
                }
                // 返事の声を出せなかった文がある：その返事の下に小さく出す（app/src/chat.ts、NEMU-Lab #75）
                if let Some(skipped) = value.as_ref().and_then(skipped_report) {
                    use tauri::Emitter;
                    let _ = app.emit_to("settings", "voice-skipped", skipped);
                    continue;
                }
                // 返事を言い終える前に止められた：次の話しかけで、どこまで話したかを頭脳に伝える（ログには書かない）
                if let Some((answer, said)) = value.as_ref().and_then(cut_report) {
                    crate::chat::cut_off(answer, said);
                    continue;
                }
                // 返事の声が鳴りはじめた（返事までの時間を測る。hear/pace.rs）
                if let Some((answer, waited)) = value.as_ref().and_then(started_report) {
                    crate::hear::pace::sounded(answer, waited);
                    continue;
                }
                match value.and_then(|v| v.get("stage")?.as_str().map(String::from)) {
                    Some(name) => stage(&app, &name),
                    // 読めなかった行でも、返事のことばが入るかもしれないものは、ログに残さない
                    None if line.contains("\"cut\"") => {}
                    None => {
                        let _ = writeln!(log, "{line}");
                    }
                }
            }
            sounding().worker_ended(worker, std::time::Instant::now());
            tell_voicing(&app);
        });
    }
    Ok(child)
}

/// ワーカーの「GPU で声を作りはじめた・作り終えた」の知らせ（{"making": true か false}）
/// ワーカーが最後に知らせた、選んだ声の用意
static PATTERN_STATE: Mutex<Option<PatternState>> = Mutex::new(None);

/// 声のパターンの用意。state は preparing（用意している）・ready（使える）・failed（使えない）
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct PatternState {
    id: String,
    state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

/// ワーカーの {"pattern": {"id", "state", "reason"}}
fn pattern_report(value: &serde_json::Value) -> Option<PatternState> {
    let report = value.get("pattern")?;
    let id = report.get("id")?.as_str().filter(|id| pattern_id(id))?;
    let state = report.get("state")?.as_str().filter(|state| ["preparing", "ready", "failed"].contains(state))?;
    let reason = report.get("reason").and_then(|r| r.as_str()).filter(|r| ["engine", "start", "stalled"].contains(r));
    Some(PatternState { id: id.into(), state: state.into(), reason: reason.map(String::from) })
}

/// 設定の画面から：選んだ声の用意（まだ何も知らされていなければ None）
#[tauri::command]
pub fn voice_pattern_state() -> Option<PatternState> {
    PATTERN_STATE.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// 声を出せなかった文のある返事（answer は `ChatNext` で渡した番号）
#[derive(Clone, Debug, PartialEq, Serialize)]
struct Skipped {
    answer: u64,
    reason: &'static str,
}

/// ワーカーの {"cut": {"answer": 番号, "said": 鳴りはじめた文}}
fn cut_report(value: &serde_json::Value) -> Option<(u64, &str)> {
    let report = value.get("cut")?;
    Some((report.get("answer")?.as_u64()?, report.get("said")?.as_str()?))
}

/// ワーカーの {"skipped": {"answer": 番号, "reason": "busy" か "failed"}}。ほかの値は受け取らない
fn skipped_report(value: &serde_json::Value) -> Option<Skipped> {
    let report = value.get("skipped")?;
    let reason = match report.get("reason")?.as_str()? {
        "busy" => "busy",
        "failed" => "failed",
        _ => return None,
    };
    Some(Skipped { answer: report.get("answer")?.as_u64()?, reason })
}

/// ワーカーの {"started": {"answer": 番号, "waited": 文を受け取ってからの秒数}}
fn started_report(value: &serde_json::Value) -> Option<(u64, f32)> {
    let report = value.get("started")?;
    Some((report.get("answer")?.as_u64()?, report.get("waited")?.as_f64()? as f32))
}

fn making_report(value: &serde_json::Value) -> Option<bool> {
    value.get("making")?.as_bool()
}

/// ワーカーの口の形の知らせ（{"lip": {...}}・{"lip": null}・{"lipAt": 秒}）か
fn is_lip_report(value: &serde_json::Value) -> bool {
    value.get("lip").is_some() || value.get("lipAt").is_some_and(serde_json::Value::is_number)
}

impl Voice {
    fn request(&self, app: &AppHandle, request: VoiceRequest) -> Result<(), String> {
        let mut state = self.0.lock().map_err(|error| error.to_string())?;
        let request = match request {
            VoiceRequest::Configure { enabled, volume, engine, local_only, pattern, rest_minutes } => {
                state.enabled = enabled;
                state.engine = engine;
                state.local_only = local_only;
                state.rest_minutes = rest_minutes.filter(|minutes| (1..=REST_MINUTES_MAX).contains(minutes));
                let rest = rest_request(state.rest_minutes);
                state.pattern = pattern.filter(|id| pattern_id(id)).unwrap_or_default();
                let local_only = local_only || local_pattern(&state.pattern);
                let pattern = VoiceRequest::Pattern { id: state.pattern.clone(), load: enabled };
                // 声を作るところを替えたら、動いているワーカーを終わらせる（次に話すときに、選んだほうで始める）
                let wanted = runtime(app).map(|found| found.engine(engine));
                if state.worker.is_some() && state.running != wanted {
                    retire(state.worker.take());
                }
                let volume = if volume.is_finite() { volume.clamp(0.0, 1.0) } else { 1.0 };
                state.volume = Some(volume);
                // 動いているワーカーには、すぐ音量を渡す（止まっていれば、起動したときに渡す）
                if let Some(stdin) = state.worker.as_mut().and_then(|child| child.stdin.as_mut()) {
                    write_line(stdin, &VoiceRequest::Volume { volume })?;
                    write_line(stdin, &rest)?;
                    // 声のパターンを替えたら、その場で渡す（ワーカーは、前の声で作っていたものと鳴らしていたものを捨てる）
                    write_line(stdin, &pattern)?;
                    // 「この PC だけで声を作る」を替えたら、その場でキーを渡し直す（オンなら空）。次の返事まで待つと、
                    // そのあいだの吹き出しが ElevenLabs に送られ、この PC の声の読み込みも次の返事まで始まらない（NEMU-Lab #78）
                    let (key, voice, nelka) = cloud_in_use(local_only);
                    write_line(stdin, &VoiceRequest::Cloud { key, voice, nelka })?;
                }
                if enabled {
                    VoiceRequest::Warm
                } else {
                    VoiceRequest::stop(StopBy::Off)
                }
            }
            other => for_voice(other, &state.pattern),
        };
        let quiet = matches!(request, VoiceRequest::Stop { .. } | VoiceRequest::Forget | VoiceRequest::ChatStop);
        if !state.enabled && !quiet {
            return Ok(());
        }
        let volume = state.volume.unwrap_or(1.0);
        let (chosen, local_only) = (state.engine, state.local_only || local_pattern(&state.pattern));
        let pattern = VoiceRequest::Pattern { id: state.pattern.clone(), load: false };
        let rest = rest_request(state.rest_minutes);
        let state = &mut *state;
        let worker = &mut state.worker;
        if let Some(child) = worker.as_mut() {
            if child.try_wait().map_err(|error| error.to_string())?.is_some() {
                *worker = None;
            }
        }
        if worker.is_none() && matches!(request, VoiceRequest::Warm | VoiceRequest::Bubble { .. } | VoiceRequest::ChatStart | VoiceRequest::ChatNext { .. }) {
            if let Some(found) = runtime(app) {
                let engine = found.engine(chosen);
                let mut child = start_worker(app, &found, engine).map_err(|error| error.to_string())?;
                state.running = Some(engine);
                // 起動したワーカーには、まず ElevenLabs のキーと声を渡す
                let (key, voice, nelka) = cloud_in_use(local_only);
                if let Some(stdin) = child.stdin.as_mut() {
                    // 声のパターンを先に渡す（はじめの声のほかは、ワーカーがキーを受け取っても ElevenLabs を使わない）
                    write_line(stdin, &pattern)?;
                    write_line(stdin, &VoiceRequest::Cloud { key, voice, nelka })?;
                    write_line(stdin, &VoiceRequest::Volume { volume })?;
                    write_line(stdin, &rest)?;
                }
                *worker = Some(child);
            }
        }
        if let Some(stdin) = worker.as_mut().and_then(|child| child.stdin.as_mut()) {
            // 返事を読むたびに、保存してあるキーと声を渡し直す。起動したときに渡せていなかったり、
            // 一度失敗して ElevenLabs を止めていたりしても、「保存する」を押さずに次の返事から ElevenLabs で読む
            if matches!(request, VoiceRequest::ChatStart | VoiceRequest::ChatNext { .. }) {
                let (key, voice, nelka) = cloud_in_use(local_only);
                write_line(stdin, &VoiceRequest::Cloud { key, voice, nelka })?;
            }
            write_line(stdin, &request)?;
        }
        Ok(())
    }
}

/// 手放すまでの時間の上限（分）。これより長い値は、手放さないあつかいにする
const REST_MINUTES_MAX: u32 = 24 * 60;

/// ワーカーに渡す「話さない時間が続いたら、声のモデルを手放す」
fn rest_request(minutes: Option<u32>) -> VoiceRequest {
    VoiceRequest::Rest { seconds: minutes.map(|minutes| minutes * 60) }
}

fn write_line(stdin: &mut std::process::ChildStdin, request: &VoiceRequest) -> Result<(), String> {
    let mut message = serde_json::to_vec(request).map_err(|error| error.to_string())?;
    message.push(b'\n');
    stdin.write_all(&message).map_err(|error| error.to_string())
}

/// 声の ID を入れていないときの NEMU. の声（Irodori の声の3分の見本から作ったクローン）
const DEFAULT_VOICE: &str = "dDJKwqbMTcVaveToxEwj";
/// ネルカの声の ID を入れていないときのネルカの声（チームが選んだ声）
const DEFAULT_NELKA: &str = "eymz1ANTJnON6eFsgi2l";

/// 前に既定だった NEMU. の声（「NEMU. P8-1」「NEMU.1」）。保存されていても、今の既定の声に読み替える
const OLD_VOICES: [&str; 2] = ["wW8KIEcuJe4vydoWAPay", "MhrDlQMNapfxJL7Fwopy"];

/// 保存しておく声の ID。既定の声（前の既定も）なら空にして、既定が変わったらそれに付いていく
fn to_store(id: String, default: &str) -> String {
    if id == default || OLD_VOICES.contains(&id.as_str()) { String::new() } else { id }
}

/// 空（または前の既定の声）なら既定の声
fn or_default(id: String, default: &str) -> String {
    let id = to_store(id, default);
    if id.is_empty() { default.to_string() } else { id }
}

/// ワーカーに渡すキーと声。声の ID を入れていなければ、既定の声にする。
/// 「この PC だけで声を作る」がオンなら、キーを渡さない（ワーカーは、キーがなければ ElevenLabs に何も送らない。保存したキーは消さない）
fn cloud_in_use(local_only: bool) -> (String, String, String) {
    // この PC だけで作るあいだは、保存してあるキーを読みもしない
    let (key, voice, nelka) = if local_only { Default::default() } else { saved_cloud() };
    cloud_for_worker(local_only, key, voice, nelka)
}

/// 保存してある ElevenLabs のキーと声。確認用の起動（`folder::isolated`）では、ないものとして扱う
fn saved_cloud() -> (String, String, String) {
    saved_cloud_when(crate::folder::isolated(), cloud::load)
}

fn saved_cloud_when(isolated: bool, load: impl FnOnce() -> Option<(String, String, String)>) -> (String, String, String) {
    if isolated {
        return Default::default();
    }
    load().unwrap_or_default()
}

fn cloud_for_worker(local_only: bool, key: String, voice: String, nelka: String) -> (String, String, String) {
    let key = if local_only { String::new() } else { key };
    (key, or_default(voice, DEFAULT_VOICE), or_default(nelka, DEFAULT_NELKA))
}

/// ワーカーを終わらせる。入力を閉じると、ワーカーは読み上げを止め、声を作る子プロセスも止めて終わる。
/// 少し待っても終わらなければ、止める
fn retire(worker: Option<Child>) {
    let Some(mut child) = worker else { return };
    drop(child.stdin.take());
    std::thread::spawn(move || {
        for _ in 0..30 {
            if matches!(child.try_wait(), Ok(Some(_)) | Err(_)) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        let _ = child.kill();
        let _ = child.wait();
    });
}

/// ElevenLabs の最後の失敗（ワーカーが知らせる。読めたら消える）。設定の画面に出す
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudFailure {
    /// "key"（キー・声の ID が違う）、"network"、"busy"、"credits"（irodori_voice.py の CloudError）
    kind: String,
    /// ElevenLabs のエラー名と状態（例：401 invalid_api_key）。キーは入らない
    reason: String,
}

static CLOUD_FAILURE: Mutex<Option<CloudFailure>> = Mutex::new(None);
/// キーが違うことを、吹き出しで言ったか（キーを保存し直すまで、くり返し言わない）
static KEY_TOLD: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// ワーカーの行 `{"cloud": {"failed": 種類か null, "reason": …}}` を読む。Some(None) は「読めるようになった」
fn cloud_report(value: &serde_json::Value) -> Option<Option<CloudFailure>> {
    let report = value.get("cloud")?;
    let kind = report.get("failed")?;
    if kind.is_null() {
        return Some(None);
    }
    let kind = kind.as_str().filter(|kind| ["key", "network", "busy", "credits"].contains(kind))?;
    let reason = report.get("reason").and_then(|r| r.as_str()).unwrap_or_default().chars().take(80).collect();
    Some(Some(CloudFailure { kind: kind.into(), reason }))
}

/// ElevenLabs の失敗を覚え、設定の画面に知らせる。キー・声の ID が違うときだけ、NEMU. が 1 回だけ言う
/// （ほかの失敗は、この PC の声に切りかえて読むので、吹き出しにはしない）
fn cloud_failed(app: &AppHandle, failure: Option<CloudFailure>) {
    use std::sync::atomic::Ordering;
    use tauri::Emitter;
    let key = failure.as_ref().is_some_and(|f| f.kind == "key");
    *CLOUD_FAILURE.lock().unwrap_or_else(|e| e.into_inner()) = failure;
    if key && !KEY_TOLD.swap(true, Ordering::SeqCst) {
        crate::messages::send_to_body(
            app,
            crate::messages::BodyCommand::Say {
                id: None,
                text: "ElevenLabs のキーか声の ID がちがうみたい…設定を見てね".into(),
                emotion: Some(crate::messages::Emotion::Sad),
            },
        );
    }
    let _ = app.emit_to("settings", "voice-cloud", voice_cloud_get());
}

/// 設定の画面に返す ElevenLabs の状態。キーそのものは返さない
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudVoice {
    has_key: bool,
    voice: String,
    nelka: String,
    /// 最後の失敗。なければ null
    last_error: Option<CloudFailure>,
}

impl CloudVoice {
    fn new(key: &str, voice: String, nelka: String) -> Self {
        let last_error = if key.is_empty() { None } else { CLOUD_FAILURE.lock().unwrap_or_else(|e| e.into_inner()).clone() };
        CloudVoice { has_key: !key.is_empty(), voice: or_default(voice, DEFAULT_VOICE), nelka: or_default(nelka, DEFAULT_NELKA), last_error }
    }
}

#[tauri::command]
pub fn voice_cloud_get() -> CloudVoice {
    let (key, voice, nelka) = saved_cloud();
    CloudVoice::new(&key, voice, nelka)
}

/// 声の ID（Voice ID）の形を確かめる。空は「なし」
fn voice_id(id: &str) -> Result<String, String> {
    let id = id.trim().to_string();
    if id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("声の ID は英数字だけで入れてください".into());
    }
    Ok(id)
}

/// 設定の画面から：ElevenLabs のキー（None なら今のまま、空なら消す）と、NEMU. とネルカの声を保存し、動いているワーカーに渡す
#[tauri::command]
pub fn voice_cloud_set(voice_state: State<'_, Voice>, key: Option<String>, voice: String, nelka: Option<String>) -> Result<CloudVoice, String> {
    let voice = to_store(voice_id(&voice)?, DEFAULT_VOICE);
    let nelka = to_store(voice_id(nelka.as_deref().unwrap_or_default())?, DEFAULT_NELKA);
    let key = match key {
        Some(key) => key.trim().to_string(),
        None => saved_cloud().0,
    };
    if key.len() > 256 || !key.chars().all(|c| c.is_ascii_graphic()) {
        return Err("API キーの形が正しくありません".into());
    }
    if crate::folder::isolated() {
        return Err("確認用の起動では、ElevenLabs のキーを保存しません（ふだんのアプリのキーを変えないため）".into());
    }
    cloud::save(&key, &voice, &nelka)?;
    // 保存し直したら、前の失敗は忘れる（新しいキーで読めなければ、ワーカーがまた知らせる）
    *CLOUD_FAILURE.lock().unwrap_or_else(|e| e.into_inner()) = None;
    KEY_TOLD.store(false, std::sync::atomic::Ordering::SeqCst);
    let mut state = voice_state.0.lock().map_err(|error| error.to_string())?;
    let local_only = state.local_only || local_pattern(&state.pattern);
    if let Some(stdin) = state.worker.as_mut().and_then(|child| child.stdin.as_mut()) {
        // ワーカーが止まっていても、次に起動したときに読み直すので、ここの失敗は無視する
        let (key, voice, nelka) = cloud_in_use(local_only);
        let _ = write_line(stdin, &VoiceRequest::Cloud { key, voice, nelka });
    }
    Ok(CloudVoice::new(&key, voice, nelka))
}

/// ElevenLabs のキーと声（NEMU. とネルカ）を、Windows の資格情報（この PC のこのユーザーだけが読める）に置く。ファイルやログには書かない
#[cfg(windows)]
mod cloud {
    use windows::{
        core::{HSTRING, PWSTR},
        Win32::Security::Credentials::{CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC},
    };

    const TARGET: &str = "NEMU./ElevenLabs";

    pub fn load() -> Option<(String, String, String)> {
        let mut found: *mut CREDENTIALW = std::ptr::null_mut();
        unsafe { CredReadW(&HSTRING::from(TARGET), CRED_TYPE_GENERIC, None, &mut found) }.ok()?;
        let blob = unsafe {
            let credential = &*found;
            std::slice::from_raw_parts(credential.CredentialBlob, credential.CredentialBlobSize as usize).to_vec()
        };
        unsafe { CredFree(found as *const _) };
        let saved: serde_json::Value = serde_json::from_slice(&blob).ok()?;
        let field = |name: &str| saved.get(name).and_then(|value| value.as_str()).unwrap_or_default().to_string();
        Some((field("key"), field("voice"), field("nelka")))
    }

    pub fn save(key: &str, voice: &str, nelka: &str) -> Result<(), String> {
        let target = HSTRING::from(TARGET);
        if key.is_empty() && voice.is_empty() && nelka.is_empty() {
            let _ = unsafe { CredDeleteW(&target, CRED_TYPE_GENERIC, None) };
            return Ok(());
        }
        let mut blob = serde_json::to_vec(&serde_json::json!({ "key": key, "voice": voice, "nelka": nelka })).map_err(|error| error.to_string())?;
        let mut name: Vec<u16> = TARGET.encode_utf16().chain([0]).collect();
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(name.as_mut_ptr()),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        unsafe { CredWriteW(&credential, 0) }.map_err(|error| format!("キーを保存できませんでした（{}）", error.code()))
    }
}

#[cfg(not(windows))]
mod cloud {
    pub fn load() -> Option<(String, String, String)> {
        None
    }

    pub fn save(_key: &str, _voice: &str, _nelka: &str) -> Result<(), String> {
        Err("この OS では保存できません".into())
    }
}

/// フロントエンドから：声のオン・オフと、吹き出しの読み上げ
#[tauri::command]
pub fn voice_request(app: AppHandle, voice: State<'_, Voice>, request: VoiceRequest) -> Result<(), String> {
    match &request {
        VoiceRequest::Bubble { text, style, pattern, queue } => {
            if text.len() > 20_000
                || !matches!(style.as_str(), "neutral" | "sleepy" | "happy" | "awkward")
                || pattern.as_deref().is_some_and(|id| !pattern_id(id))
                || queue.as_deref().is_some_and(|queue| !matches!(queue, "next" | "more" | "light"))
            {
                return Err("読み上げの本文か話し方が無効です".into());
            }
            // 使う人が話しているあいだは、吹き出しを読まない（NEMU. の声が混ざるか、待ち受けが聞いたことばを捨ててしまう）
            if queue.is_some() && crate::hear::holding() {
                return Ok(());
            }
        }
        VoiceRequest::Configure { .. } | VoiceRequest::ChatStop | VoiceRequest::HumStop => {}
        _ => return Err("使えない読み上げ操作です".into()),
    }
    voice.request(&app, request)
}

/// バックエンドから
pub fn send(app: &AppHandle, request: VoiceRequest) {
    if let Err(error) = app.state::<Voice>().request(app, request) {
        eprintln!("声のワーカーに送れなかった: {error}");
    }
}

/// チャットの返事を声のワーカーに送る。ネルカの返事は、ネルカの声があるときだけワーカーが読む
pub fn chat(app: &AppHandle, owner: Owner, request: VoiceRequest) {
    let request = match request {
        VoiceRequest::ChatNext { mood, sleepiness, answer, .. } if owner != Owner::Nelka => VoiceRequest::ChatNext { nelka: false, mood, sleepiness, answer },
        VoiceRequest::ChatNext { answer, .. } => VoiceRequest::ChatNext { nelka: true, mood: None, sleepiness: None, answer },
        other => other,
    };
    send(app, request);
}

/// 人格（V2）の気分の名前を、声の感情の名前（voice/delivery.py の FEELINGS）にする。平常・知らない名前は None（文のことばで決める）
pub fn feeling_of(mood: &str) -> Option<&'static str> {
    Some(match mood {
        "喜び" | "達成感" => "joy",
        "悲しみ" => "sad",
        "不安" => "worry",
        "驚き" => "surprise",
        "照れ" => "shy",
        "怒り" => "pout",
        "退屈" => "drowsy",
        _ => return None,
    })
}

/// 眠さがこれ以上なら、ふつうの文を眠そうに話す（voice/delivery.py の SLEEPY と同じ値）
pub const SLEEPY: f32 = 0.6;

/// 返事を読むときの眠さ（0〜1）。時刻（夜ふけと昼すぎは眠い）から決め、気持ちが高ぶっていれば下げ、沈んでいれば上げる。
/// activation は人格（V2）の気分の高ぶり（-1〜1）
pub fn sleepiness_at(hour: u32, activation: f64) -> f32 {
    let base = match hour {
        0..=4 => 0.75,
        5..=6 | 23 => 0.6,
        22 => 0.5,
        13..=14 => 0.4,
        _ => 0.25,
    };
    (base - 0.35 * activation).clamp(0.0, 1.0) as f32
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn own_voice_covers_the_clip_and_its_tail() {
        use std::time::{Duration, Instant};
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let tail = Duration::from_millis(800);
        let mut voice = Sounding { worker: 0, on: false, ended: None, voicing: false, hum: false };
        // 一度も話していない：起動してすぐでも聞く
        assert!(!voice.within(tail, start));
        voice.set(true, at(0));
        assert!(voice.within(tail, at(60_000)));
        voice.set(false, at(60_000));
        assert!(voice.within(tail, at(60_799)));
        assert!(!voice.within(tail, at(60_800)));
        assert!(!voice.within(Duration::ZERO, at(60_000)));
        // 鳴っていないときの「終わり」では、聞かない時間を延ばさない
        voice.set(false, at(70_000));
        assert!(!voice.within(tail, at(70_000)));
    }

    #[test]
    fn only_the_worker_in_use_says_when_the_voice_is_made_and_sounds() {
        use std::time::{Duration, Instant};
        let now = Instant::now();
        let mut voice = Sounding { worker: 0, on: false, ended: None, voicing: false, hum: false };
        let first = voice.next_worker(now);
        assert!(voice.report(first, &json!({"voicing": true}), now));
        assert!(voice.voicing && !voice.on);
        assert!(voice.report(first, &json!({"sounding": true}), now));
        assert!(voice.on);
        assert!(!voice.report(first, &json!({"stage": "読み上げ中"}), now));
        // 作っている・鳴っている途中でワーカーが落ちても、もとに戻る
        voice.worker_ended(first, now);
        assert!(!voice.on && !voice.voicing);
        // 次のワーカーが鳴らしているあいだに、前のワーカーの知らせと終わりが来ても、変わらない
        let second = voice.next_worker(now);
        voice.report(second, &json!({"sounding": true}), now);
        assert!(voice.report(first, &json!({"sounding": false}), now));
        voice.worker_ended(first, now);
        assert!(voice.on);
        assert!(!voice.hum);
        voice.report(second, &json!({"sounding": true, "hum": true}), now);
        // 作っているかの知らせと、鳴り終わりでは、変わらない（余韻のあいだも、鼻歌とみる）
        voice.report(second, &json!({"voicing": false}), now);
        assert!(voice.hum);
        // 録りはじめたあとに鳴り終えた声も、その音に混ざっている
        voice.report(second, &json!({"sounding": false}), now + Duration::from_secs(5));
        assert!(voice.within(Duration::ZERO + Duration::from_millis(1), now));
    }

    #[test]
    fn the_mood_and_the_hour_become_a_feeling_and_a_sleepiness_for_the_voice() {
        assert_eq!(feeling_of("喜び"), Some("joy"));
        assert_eq!(feeling_of("照れ"), Some("shy"));
        assert_eq!(feeling_of("平常"), None);
        assert_eq!(feeling_of("知らない気分"), None);
        // 夜ふけは眠く、昼は眠くない。高ぶっていれば下がり、0〜1 に収まる
        assert!(sleepiness_at(2, 0.0) >= 0.7);
        assert!(sleepiness_at(10, 0.0) < 0.5);
        assert!(sleepiness_at(2, 1.0) < sleepiness_at(2, 0.0));
        assert_eq!(sleepiness_at(10, 1.0), 0.0);
        assert_eq!(sleepiness_at(2, -1.0), 1.0);
    }

    #[test]
    fn a_chat_says_the_mood_only_in_the_words_the_worker_reads() {
        let plain = serde_json::to_value(VoiceRequest::ChatNext { nelka: false, mood: None, sleepiness: None, answer: Some(2) }).unwrap();
        assert_eq!(plain, json!({"type": "chatNext", "nelka": false, "answer": 2})); // はじめの声には、気分のない合図
        let felt = || VoiceRequest::ChatNext { nelka: false, mood: Some("joy".into()), sleepiness: Some(0.5), answer: Some(2) };
        // 選んでいない・はじめの声のときは、気分と眠さを落とす。ほかの声には、そのまま渡す
        for first in ["", FIRST_PATTERN] {
            assert_eq!(serde_json::to_value(for_voice(felt(), first)).unwrap(), plain);
        }
        let felt = serde_json::to_value(for_voice(felt(), "voice2")).unwrap();
        assert_eq!(felt, json!({"type": "chatNext", "nelka": false, "mood": "joy", "sleepiness": 0.5, "answer": 2}));
    }

    #[test]
    fn worker_reports_cloud_failures_and_recovery() {
        let failed = cloud_report(&json!({"cloud": {"failed": "key", "reason": "401 invalid_api_key"}}));
        assert_eq!(failed, Some(Some(CloudFailure { kind: "key".into(), reason: "401 invalid_api_key".into() })));
        assert_eq!(cloud_report(&json!({"cloud": {"failed": null, "reason": ""}})), Some(None));
        // 段階の行や、知らない種類は、失敗として読まない
        assert_eq!(cloud_report(&json!({"stage": "読み上げ中"})), None);
        assert_eq!(cloud_report(&json!({"cloud": {"failed": "other"}})), None);
    }

    #[test]
    fn an_isolated_start_never_reads_the_saved_key() {
        let saved = || Some(("secret".to_string(), "voice".to_string(), String::new()));
        assert_eq!(saved_cloud_when(false, saved).0, "secret");
        // 確認用の起動では、読みにも行かない
        assert_eq!(saved_cloud_when(true, || panic!("資格情報を読んだ")), Default::default());
        assert_eq!(saved_cloud_when(false, || None), Default::default());
    }

    #[test]
    fn local_only_never_gives_the_key_to_the_worker() {
        let cloud = |local_only| cloud_for_worker(local_only, "secret".into(), String::new(), String::new());
        assert_eq!(cloud(false), ("secret".into(), DEFAULT_VOICE.into(), DEFAULT_NELKA.into()));
        // キーが空なら、ワーカーは ElevenLabs を使わない（irodori_voice.py の "cloud"）
        assert_eq!(cloud(true).0, "");
    }

    #[test]
    fn the_engine_is_the_chosen_one_when_this_pc_has_it() {
        let speech = Speech { home: "s".into(), exe: "s/bin/speech.exe".into(), model: "s/models/m.gguf".into() };
        let both = Runtime { python: "p".into(), irodori: Some("i".into()), speech: Some(speech.clone()) };
        assert_eq!(both.engine(None), Engine::Speechcpp);
        assert_eq!(both.engine(Some(Engine::Irodori)), Engine::Irodori);
        assert_eq!(both.engine(Some(Engine::Speechcpp)), Engine::Speechcpp);
        assert_eq!(both.root(Engine::Irodori), Path::new("i"));
        let old = Runtime { speech: None, ..both.clone() };
        assert_eq!(old.engine(None), Engine::Irodori);
        assert_eq!(old.engine(Some(Engine::Speechcpp)), Engine::Irodori);
        let new = Runtime { irodori: None, ..both };
        assert_eq!(new.engine(Some(Engine::Irodori)), Engine::Speechcpp);
        assert_eq!(new.root(Engine::Speechcpp), Path::new("s"));
    }

    #[test]
    fn speech_cpp_needs_its_program_and_model() {
        let home = std::env::temp_dir().join(format!("nemu-speech-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&home);
        fs::create_dir_all(home.join("bin")).unwrap();
        fs::create_dir_all(home.join("models")).unwrap();
        fs::write(home.join("bin/speech.exe"), b"").unwrap();
        assert_eq!(speech_present_with(&home, None), None);
        fs::write(home.join("models").join(SPEECH_MODELS[1]), b"").unwrap();
        assert_eq!(speech_present_with(&home, None).unwrap().model, home.join("models").join(SPEECH_MODELS[1]));
        // 2 ステップ版があればそれを先に使い、名前を選べば（ファイル名だけ）それを使う
        fs::write(home.join("models").join(SPEECH_MODELS[0]), b"").unwrap();
        assert_eq!(speech_present_with(&home, None).unwrap().model, home.join("models").join(SPEECH_MODELS[0]));
        assert_eq!(speech_present_with(&home, Some(SPEECH_MODELS[1])).unwrap().model, home.join("models").join(SPEECH_MODELS[1]));
        assert_eq!(speech_present_with(&home, Some("../models/none.gguf")).unwrap().model, home.join("models").join(SPEECH_MODELS[0]));
        // 動かす Python がなければ、声は作れない
        assert_eq!(runtime_at(&home.join("none"), &home), None);
        fs::create_dir_all(home.join("python")).unwrap();
        fs::write(home.join("python/python.exe"), b"").unwrap();
        let found = runtime_at(&home.join("none"), &home).unwrap();
        assert!(found.irodori.is_none() && found.speech.is_some());
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn configure_reads_the_engine_and_local_only() {
        let request: VoiceRequest = serde_json::from_value(json!({"type": "configure", "enabled": true, "engine": "irodori", "localOnly": true})).unwrap();
        assert!(matches!(request, VoiceRequest::Configure { engine: Some(Engine::Irodori), local_only: true, .. }));
        let request: VoiceRequest = serde_json::from_value(json!({"type": "configure", "enabled": true})).unwrap();
        assert!(matches!(request, VoiceRequest::Configure { engine: None, local_only: false, .. }));
    }

    #[test]
    fn configure_reads_the_rest_minutes_and_gives_seconds_to_the_worker() {
        // 名前がワーカーの HEARD_STOPS とずれると、押した「聞く」がまた止まる
        for (by, name) in [(StopBy::Heard, "heard"), (StopBy::TalkedOver, "talked_over")] {
            assert_eq!(serde_json::to_value(VoiceRequest::stop(by)).unwrap(), json!({"type": "stop", "by": name}));
        }
        let request: VoiceRequest = serde_json::from_value(json!({"type": "configure", "enabled": true, "restMinutes": 10})).unwrap();
        assert!(matches!(request, VoiceRequest::Configure { rest_minutes: Some(10), .. }));
        let request: VoiceRequest = serde_json::from_value(json!({"type": "configure", "enabled": true})).unwrap();
        assert!(matches!(request, VoiceRequest::Configure { rest_minutes: None, .. }));
        assert_eq!(serde_json::to_value(rest_request(Some(10))).unwrap(), json!({"type": "rest", "seconds": 600}));
        assert_eq!(serde_json::to_value(rest_request(None)).unwrap(), json!({"type": "rest", "seconds": null}));
    }

    #[test]
    fn configure_reads_the_voice_pattern() {
        let request: VoiceRequest = serde_json::from_value(json!({"type": "configure", "enabled": true, "pattern": "presentation"})).unwrap();
        assert!(matches!(request, VoiceRequest::Configure { pattern: Some(ref id), .. } if id == "presentation"));
        // 前の版の設定（声のパターンがない）は、はじめの声
        let request: VoiceRequest = serde_json::from_value(json!({"type": "configure", "enabled": true})).unwrap();
        assert!(matches!(request, VoiceRequest::Configure { pattern: None, .. }));
        assert!(pattern_id("presentation") && pattern_id("voice-3"));
        assert!(!pattern_id("") && !pattern_id("../x") && !pattern_id("A") && !pattern_id(&"a".repeat(33)));
    }

    #[test]
    fn only_the_first_voice_may_leave_this_pc() {
        assert!(!local_pattern("") && !local_pattern(FIRST_PATTERN));
        assert!(local_pattern("presentation"));
        // ワーカーへは {"type":"pattern","id":…,"load":…}、聞くだけのときは吹き出しに pattern を付ける
        let line = serde_json::to_value(VoiceRequest::Pattern { id: "presentation".into(), load: true }).unwrap();
        assert_eq!(line, json!({"type": "pattern", "id": "presentation", "load": true}));
        let line = serde_json::to_value(VoiceRequest::Bubble { text: "a".into(), style: "neutral".into(), pattern: None, queue: None }).unwrap();
        assert_eq!(line, json!({"type": "bubble", "text": "a", "style": "neutral"}));
        let said = json!({"type": "bubble", "text": "a", "style": "neutral", "queue": "next"});
        assert_eq!(serde_json::to_value(serde_json::from_value::<VoiceRequest>(said.clone()).unwrap()).unwrap(), said);
    }

    #[test]
    fn worker_reports_how_far_the_chosen_voice_is() {
        let report = pattern_report(&json!({"pattern": {"id": "presentation", "state": "failed", "reason": "engine"}})).unwrap();
        assert_eq!(report, PatternState { id: "presentation".into(), state: "failed".into(), reason: Some("engine".into()) });
        assert_eq!(pattern_report(&json!({"pattern": {"id": "presentation", "state": "ready"}})).unwrap().reason, None);
        assert_eq!(pattern_report(&json!({"pattern": {"id": "x", "state": "whatever"}})), None);
        assert_eq!(pattern_report(&json!({"stage": "読み上げ中"})), None);
    }

    #[test]
    fn worker_reports_mouth_shapes() {
        assert!(is_lip_report(&json!({"lip": {"speaker": "nemu", "fps": 50, "frames": [[40, 90, 2, 2, 3, 3]]}})));
        assert!(is_lip_report(&json!({"lip": null})));
        assert!(is_lip_report(&json!({"lipAt": 0.42})));
        assert!(!is_lip_report(&json!({"lipAt": "0.42"})));
        assert!(!is_lip_report(&json!({"stage": "読み上げ中"})));
        assert_eq!(making_report(&json!({"making": true})), Some(true));
        assert_eq!(making_report(&json!({"making": false})), Some(false));
        assert_eq!(making_report(&json!({"stage": "読み上げ中"})), None);
    }

    #[test]
    fn worker_reports_an_answer_stopped_halfway() {
        assert_eq!(cut_report(&json!({"cut": {"answer": 2, "said": "今日は晴れ。"}})), Some((2, "今日は晴れ。")));
        assert_eq!(cut_report(&json!({"stage": "読み上げ中"})), None);
    }

    #[test]
    fn worker_reports_when_an_answer_starts_to_sound() {
        assert_eq!(started_report(&json!({"started": {"answer": 3, "waited": 0.5}})), Some((3, 0.5)));
        assert_eq!(started_report(&json!({"started": {"waited": 0.5}})), None);
        assert_eq!(started_report(&json!({"stage": "読み上げ中"})), None);
    }

    #[test]
    fn worker_reports_a_sentence_without_a_voice() {
        let skipped = |reason| skipped_report(&json!({"skipped": {"answer": 3, "reason": reason}}));
        assert_eq!(skipped("busy"), Some(Skipped { answer: 3, reason: "busy" }));
        assert_eq!(skipped("failed"), Some(Skipped { answer: 3, reason: "failed" }));
        assert_eq!(skipped("other"), None);
        assert_eq!(skipped_report(&json!({"skipped": {"reason": "busy"}})), None);
        assert_eq!(skipped_report(&json!({"stage": "読み上げ中"})), None);
    }
}
