//! ネムが見聞きしたことを、使う人が種類ごとにオンにした分だけ AI に見せる（決定 095）。ここは、スイッチと守り。
//!
//! - どの種類も、はじめはオフ（「曲の名前」だけは、はじめはオン。決定 102）。オンにするのは、使う人が設定の「見せるもの」で押したときだけ
//! - 「ちょっと見ないで」は、1 時間、全部を止める。スイッチはそのまま残る
//! - 渡したら、いつ・何の種類を・なぜ渡したかだけを残す（`KEEP` 件まで）。中身も、アプリの名前も残さない
//! - 設定のファイルが読めない・壊れているときは、全部オフとみる
//!
//! 見せない画面の見分けは `except.rs`、いま前にあるウィンドウを読むのは `front.rs`。

mod ears;
mod except;
pub mod face;
pub mod eyes;
mod front;
pub mod look;
pub mod signs;
mod talk;
#[cfg(windows)]
mod sound;
pub mod told;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::cli::{Brain, Setup};

/// 「ちょっと見ないで」の長さ（秒）
const PAUSE: i64 = 60 * 60;
/// 残す、渡した記録の数
const KEEP: usize = 50;
/// 覚えておく、見分けられなかったアプリの数
const UNKNOWN_APPS: usize = 20;

/// 見せるものの種類
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// 動画の話し声（文字）
    Video,
    /// ほかの人の声・通話（文字）
    Others,
    /// アプリ・ウィンドウ・タブの題名
    Titles,
    /// いま使っているウィンドウの画像
    Screen,
    /// 本人の声の調子・笑い・歌
    Voice,
    /// 打っている・離れている
    Work,
    /// なでる・つかむ・クリック・置く
    Touch,
    /// PC の音量・容量・電池
    Pc,
    /// ネムが自分について気づいた好み・習慣
    Own,
    /// 聞いている曲の名前（決定 102）。この種類だけは、はじめからオン
    Song,
    /// 時刻と、通話中・まわりで声がしている様子
    Around,
    /// 本人の声が、ふだんより高い・低い・速い・ゆっくりなど（試し）
    Tone,
    /// PC のカメラの写真。使う人が映りを見て撮った 1 枚だけ（決定 109）
    Camera,
    /// 表情と顔の向き。この PC の中で読んだ、決まった出来事だけ（決定 109）
    Face,
}

/// 渡すところまで作った種類。ここにない種類は、オンにできず、ファイルにオンと書いてあってもオフとみる。
/// 作る前にオンにしておくと、アプリを新しくしたときに、知らないうちに渡りはじめるため
const READY: &[Kind] = &[Kind::Video, Kind::Others, Kind::Titles, Kind::Screen, Kind::Voice, Kind::Work, Kind::Touch, Kind::Pc, Kind::Own, Kind::Song, Kind::Around, Kind::Tone, Kind::Camera, Kind::Face];

/// なぜ渡したか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Why {
    /// 使う人がたずねた
    Asked,
    /// ネムが見たい・聞きたいと思った
    Wanted,
    /// 話しかけられたので、いまの様子を添えた
    Talked,
}

/// 渡した記録の 1 件。中身は持たない
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Sent {
    /// 1970 年からの秒
    at: i64,
    kind: Kind,
    why: Why,
    /// 中身を見せたとき：返事までの秒と、渡した大きさ（バイト）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    took: Option<(f32, usize)>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    on: Vec<Kind>,
    /// 「曲の名前」をオフにした（はじめはオンなので、`on` には入れない）
    song_off: bool,
    /// 「ちょっと見ないで」が終わる時刻（1970 年からの秒）
    paused_until: Option<i64>,
    /// 使う人が「見せてよい」と決めた、見分けられないアプリ
    apps: Vec<String>,
    sent: Vec<Sent>,
    /// ネムが自分から見た日（YYYY-MM-DD）と、その日の回数。記録を消しても数え直さない
    wanted: Option<(String, u32)>,
}

impl Settings {
    fn paused(&self, now: i64) -> bool {
        self.paused_until.is_some_and(|until| now < until)
    }

    fn may(&self, kind: Kind, ready: &[Kind], now: i64) -> bool {
        ready.contains(&kind) && self.chosen(kind) && !self.paused(now)
    }

    /// 使う人がオンにしているか（止めているかは見ない）
    fn chosen(&self, kind: Kind) -> bool {
        match kind {
            Kind::Song => !self.song_off,
            _ => self.on.contains(&kind),
        }
    }

    fn switch(&mut self, kind: Kind, on: bool, ready: &[Kind]) -> Result<(), String> {
        if on && !ready.contains(&kind) {
            return Err("この種類は、まだ作っている途中".into());
        }
        if kind == Kind::Song {
            self.song_off = !on;
            return Ok(());
        }
        self.on.retain(|k| *k != kind);
        if on {
            self.on.push(kind);
        }
        Ok(())
    }

    /// 「ちょっと見ないで」。ほかの人の声の了解は、止めたら終わり
    fn pause(&mut self, on: bool, now: i64) {
        self.paused_until = on.then_some(now + PAUSE);
        if on {
            self.on.retain(|kind| *kind != Kind::Others);
        }
    }

    /// ほかの人の声をオンにする。相手に了解を取り、止めていないときだけ
    fn agree(&mut self, agreed: bool, now: i64) -> Result<(), String> {
        if !agreed {
            return Err("相手に了解を取ってから使う".into());
        }
        if self.paused(now) {
            return Err("「ちょっと見ないで」のあいだは、オンにできない".into());
        }
        self.switch(Kind::Others, true, READY)
    }

    /// `day` に、ネムがあと何回、自分から見てよいか
    fn wanted_left(&self, day: &str) -> u32 {
        eyes::DAILY.saturating_sub(self.wanted.as_ref().filter(|(d, _)| d == day).map_or(0, |(_, n)| *n))
    }

    /// オンのものだけを記録に足して、足したものを返す
    fn pass(&mut self, kinds: &[Kind], why: Why, ready: &[Kind], now: i64) -> Vec<Kind> {
        let kept: Vec<Kind> = kinds.iter().copied().filter(|kind| self.may(*kind, ready, now)).collect();
        for kind in &kept {
            self.record(*kind, why, now);
        }
        kept
    }

    fn record(&mut self, kind: Kind, why: Why, now: i64) {
        self.sent.push(Sent { at: now, kind, why, took: None });
        let old = self.sent.len().saturating_sub(KEEP);
        self.sent.drain(..old);
    }
}

static SETTINGS: Mutex<Option<Settings>> = Mutex::new(None);
/// 見分けられなかったアプリ（新しいものが後ろ）。アプリを閉じると消える
static UNKNOWN: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("see.json"))
}

/// 読めない・壊れているときは、全部オフ
fn parse(text: Option<String>) -> Settings {
    // ファイルがあるのに読めないときは、はじめからオンの「曲の名前」もオフ
    let mut settings: Settings = match text {
        Some(text) => serde_json::from_str(&text).unwrap_or_else(|_| Settings { song_off: true, ..Default::default() }),
        None => Settings::default(),
    };
    // 相手に了解を取ったのは、その通話だけ。アプリを開き直したら、オフに戻す
    settings.on.retain(|kind| *kind != Kind::Others);
    settings
}

/// ファイルがないときだけ、はじめの設定。あるのに読めないときは、壊れているときと同じ
fn load(read: std::io::Result<String>) -> Settings {
    match read {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => parse(None),
        read => parse(Some(read.unwrap_or_default())),
    }
}

fn settings(app: &AppHandle) -> Settings {
    let mut slot = SETTINGS.lock().unwrap_or_else(|e| e.into_inner());
    slot.get_or_insert_with(|| file(app).map_or_else(|| parse(None), |f| load(std::fs::read_to_string(f)))).clone()
}

/// 設定を変えて、ファイルに残す。残せなくても、止める・オフにする変更（`stops`）は、いま動いているアプリには効かせる
fn change(app: &AppHandle, stops: bool, edit: impl FnOnce(&mut Settings) -> Result<(), String>) -> Result<(), String> {
    let saved = store(app, stops, edit)?;
    show(app);
    saved.map_err(|e| if stops { format!("いまは止めたけれど、アプリを開き直すと元に戻ります。{e}") } else { e })
}

/// `change` のうち、残すところだけ。外側の Err は `edit` が断ったとき、内側の Err はファイルに残せなかったとき
fn store(app: &AppHandle, stops: bool, edit: impl FnOnce(&mut Settings) -> Result<(), String>) -> Result<Result<(), String>, String> {
    settings(app);
    let mut slot = SETTINGS.lock().unwrap_or_else(|e| e.into_inner());
    let mut next = slot.clone().unwrap_or_default();
    edit(&mut next)?;
    let saved = save(app, &next);
    if stops || saved.is_ok() {
        *slot = Some(next);
    }
    Ok(saved)
}

fn save(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = file(app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(settings).map_err(|e| e.to_string())?;
    crate::improvements::write(&path, &text).map_err(|e| format!("設定を残せなかった: {e}"))
}

/// 画面とタスクトレイの印を合わせる
fn show(app: &AppHandle) {
    crate::tray::show_see_pause(app, paused(app));
    let _ = app.emit_to("settings", "see", ());
}

/// この種類を、いま渡してよいか。渡す直前に、毎回聞く
pub fn may(app: &AppHandle, kind: Kind) -> bool {
    settings(app).may(kind, READY, now())
}

/// いまもオンの種類だけを、渡したこととして残し、残せた種類を返す（記録に残せないものは、渡さない）。
/// 頭脳のロックを持って呼ばれるので、メインスレッドを待つこと（タスクトレイの印を替えるなど）はしない
pub fn sent(app: &AppHandle, kinds: &[Kind], why: Why) -> Vec<Kind> {
    if kinds.is_empty() {
        return Vec::new();
    }
    let mut kept = Vec::new();
    let saved = store(app, false, |s| {
        kept = s.pass(kinds, why, READY, now());
        if kept.is_empty() { Err(String::new()) } else { Ok(()) }
    });
    if !matches!(saved, Ok(Ok(()))) {
        return Vec::new();
    }
    let _ = app.emit_to("settings", "see", ());
    kept
}

fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// ネムが、今日あと何回、自分から見てよいか
fn wanted_left(app: &AppHandle) -> u32 {
    settings(app).wanted_left(&today())
}

/// 中身を見せる。`asked` は使う人のことば（ネムが自分から見るときは None）。
/// 見せられないときは Err にわけ（NEMU. が言う文。中身は入らない）。途中で止められたときは、わけも空。
/// `ticket` は、頼まれたときの `look::ticket`。`photo` は、カメラで撮った 1 枚（あれば、これだけを見せる）
#[allow(clippy::too_many_arguments)]
pub fn show_and_ask(app: &AppHandle, ticket: u64, brain: Brain, exe: &std::path::Path, setup: &Setup, asked: Option<&str>, ask: eyes::Wish, photo: Option<Vec<u8>>) -> Result<String, String> {
    look::usable(brain).map_err(|_| format!("いまの頭脳（{}）では、見せてもらえないんだ。Claude Code にすると見られるよ。", brain.label()))?;
    let mut taken = match photo {
        Some(photo) => eyes::photo(photo),
        None => eyes::take_in_time(app, ticket, ask)?,
    };
    if asked.is_some() {
        if let Some((others, story)) = eyes::earlier(ask) {
            taken.shown.words.push(story);
            // 前の返事に相手のことばが入っているなら、それも渡したことにして、オフなら渡さない
            if others && !taken.kinds.contains(&Kind::Others) {
                taken.kinds.push(Kind::Others);
            }
        }
    }
    let at = now();
    let why = if asked.is_some() { Why::Asked } else { Why::Wanted };
    // 記録に残せないものは、渡さない
    change(app, false, |s| {
        // 集めているあいだに、止められていないか・オフにされていないか
        if look::ticket() != ticket {
            return Err(String::new());
        }
        if !taken.kinds.iter().all(|kind| s.may(*kind, READY, at)) {
            return Err("見ないでおくね。".into());
        }
        if asked.is_none() {
            let day = today();
            let used = eyes::DAILY - s.wanted_left(&day);
            if used >= eyes::DAILY {
                return Err("今日はもう見すぎ。".into());
            }
            s.wanted = Some((day, used + 1));
        }
        for kind in &taken.kinds {
            s.record(*kind, why, at);
        }
        Ok(())
    })?;
    eyes::looking();
    let started = std::time::Instant::now();
    let answer = look::look(ticket, brain, exe, setup, &taken.shown, asked.unwrap_or("")).map_err(|_| if look::ticket() == ticket { "うまく見られなかった…".to_string() } else { String::new() })?;
    let took = (started.elapsed().as_secs_f32(), eyes::size(&taken.shown));
    // 測った値は、残せなくても困らない
    let _ = change(app, false, |s| {
        for sent in s.sent.iter_mut().filter(|sent| sent.at == at && taken.kinds.contains(&sent.kind)) {
            sent.took = Some(took);
        }
        Ok(())
    });
    // 答えを待つあいだに、オフにされていたら出さない
    if !taken.kinds.iter().all(|kind| may(app, *kind)) {
        return Err("見ないでおくね。".into());
    }
    let others = taken.kinds.contains(&Kind::Others);
    eyes::told(asked.unwrap_or(""), &answer, others);
    if others && !may(app, Kind::Others) {
        eyes::forget_others();
    }
    Ok(answer)
}

/// チャットの記録を消したとき：覚えているウィンドウ・見た話・聞いた音を捨てる。通話を聞くのも、やめる
pub fn clear(app: &AppHandle) {
    eyes::clear();
    ears::clear();
    if settings(app).on.contains(&Kind::Others) {
        end_others(app);
    } else {
        talk::clear(app);
    }
}

/// 通話が終わった：「ほかの人の声」をオフに戻して、聞いた音を捨てる
fn end_others(app: &AppHandle) {
    // ほかのものを見ている途中かもしれないので、見る係は止めない。相手のことばを渡していたら、答えを出す前の見直しで捨てる
    let _ = change(app, true, |s| s.switch(Kind::Others, false, READY));
    talk::clear(app);
    eyes::forget_others();
}

/// 「見ないで」と言われた：何かがオンなら、「ちょっと見ないで」にして true
pub fn refused(app: &AppHandle) -> bool {
    let s = settings(app);
    let on = !s.paused(now()) && s.on.iter().any(|kind| READY.contains(kind));
    if on {
        let _ = pause(app, true);
    }
    on
}

/// 見せてよいか。種類を知らないアプリなら、設定で選べるように覚えておく
fn judge(app: &AppHandle, front: &except::Front) -> except::Seen {
    // 触らせないアプリが読めないときは、どれがそうか分からないので、全部見せない
    let seen = match crate::confirm::known_blocked_apps(app) {
        Some(blocked) => except::judge(front, &blocked, &settings(app).apps),
        None => except::Seen::Hidden(except::Hide::Blocked),
    };
    if seen == except::Seen::Hidden(except::Hide::UnknownApp) && except::may_choose(&front.exe) {
        remember_unknown(&mut UNKNOWN.lock().unwrap_or_else(|e| e.into_inner()), &front.exe);
    }
    seen
}

/// 「ちょっと見ないで」のあいだか
pub fn paused(app: &AppHandle) -> bool {
    settings(app).paused(now())
}

/// タスクトレイから：チェックは古いことがあるので、いま本当に止めているかで決める
pub fn toggle_pause(app: &AppHandle) -> Result<(), String> {
    // 相手の声を聞いているあいだは、必ず止める側
    pause(app, talk::listening() || !paused(app))
}

/// 「ちょっと見ないで」を始める・やめる。止めているあいだに始めると、そこから 1 時間に延びる
fn pause(app: &AppHandle, on: bool) -> Result<(), String> {
    if on {
        look::stop();
    }
    let saved = change(app, on, |s| {
        s.pause(on, now());
        Ok(())
    });
    if on {
        // 止めたあとに捨てる（先に捨てると、そのあいだに数えたものが残る）
        signs::drop(Kind::Work);
        signs::drop(Kind::Touch);
        signs::drop(Kind::Face);
        eyes::clear();
        ears::clear();
        talk::clear(app);
        show_when_over(app);
    }
    saved
}

/// 起動したとき：前から止めていれば、終わったときに印を戻す
pub fn init(app: &AppHandle) {
    signs::watch(app);
    eyes::watch(app);
    ears::watch(app);
    talk::watch(app);
    if paused(app) {
        show_when_over(app);
    }
}

/// 「ちょっと見ないで」が終わったら、印を戻す。PC が眠っていたあともすぐ合うように、短く見直す
fn show_when_over(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        while paused(&app) {
            std::thread::sleep(std::time::Duration::from_secs(15));
        }
        show(&app);
    });
}

fn remember_unknown(list: &mut Vec<String>, app: &str) {
    list.retain(|a| !a.eq_ignore_ascii_case(app));
    list.push(app.to_string());
    let old = list.len().saturating_sub(UNKNOWN_APPS);
    list.drain(..old);
}

// ---- 設定の画面から呼ぶコマンド ----

/// 「カメラで見て」と頼まれて、まだ画面が受け取っていないとき（頼まれた時刻）
static WANTS_CAMERA: Mutex<Option<std::time::Instant>> = Mutex::new(None);
/// これより前の頼みは、画面を開いても、カメラを開かない
const CAMERA_WAIT: std::time::Duration = std::time::Duration::from_secs(20);

/// 声やことばで頼まれた：チャットの画面に、映りを出してもらう
pub fn want_camera(app: &AppHandle) {
    *WANTS_CAMERA.lock().unwrap_or_else(|e| e.into_inner()) = Some(std::time::Instant::now());
    let _ = app.emit_to("settings", "camera", ());
}

/// チャットの画面が、頼みを 1 回だけ受け取る
#[tauri::command]
pub fn see_camera_wanted() -> bool {
    WANTS_CAMERA.lock().unwrap_or_else(|e| e.into_inner()).take().is_some_and(|at| at.elapsed() < CAMERA_WAIT)
}

/// チャットの画面が、カメラを開く前に聞く。通話中は、カメラを取り合わないように開かない
#[tauri::command]
pub async fn see_camera(app: AppHandle) -> Result<(), String> {
    if !may(&app, Kind::Camera) {
        return Err("カメラは、いま見せないことになってる。".into());
    }
    let calling = tauri::async_runtime::spawn_blocking(crate::hear::call::now).await.map_err(|e| e.to_string())?;
    if calling {
        return Err("ほかのアプリがマイクを使っていて通話中かもしれないから、カメラは開かないでおくね。".into());
    }
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    on: Vec<Kind>,
    ready: &'static [Kind],
    paused_until: Option<i64>,
    apps: Vec<String>,
    unknown: Vec<String>,
    /// 新しい順
    sent: Vec<Sent>,
    /// いまの頭脳では中身を見せられないわけ。見せられるなら None
    brain: Option<&'static str>,
    /// いま、通話の相手の声を聞いているか
    listening: bool,
}

fn view(app: &AppHandle) -> View {
    let s = settings(app);
    let paused_until = s.paused_until.filter(|_| s.paused(now()));
    let unknown = UNKNOWN.lock().unwrap_or_else(|e| e.into_inner()).iter().rev().cloned().collect();
    View {
        on: READY.iter().copied().filter(|k| s.chosen(*k)).collect(),
        ready: READY,
        paused_until,
        apps: s.apps,
        unknown,
        sent: s.sent.into_iter().rev().collect(),
        brain: crate::chat::chosen_brain().and_then(|brain| look::usable(brain).err()),
        listening: talk::listening(),
    }
}

#[tauri::command]
pub fn see_view(app: AppHandle) -> View {
    view(&app)
}

#[tauri::command]
pub fn see_switch(app: AppHandle, kind: Kind, on: bool) -> Result<View, String> {
    if on && kind == Kind::Others {
        return Err("相手に了解を取ったことを確かめてから、オンにする".into());
    }
    turn(&app, kind, on)?;
    Ok(view(&app))
}

/// いま通話していそうなところ。使う人は、この中から了解を取った 1 つを選ぶ
#[tauri::command]
pub async fn see_callers(app: AppHandle) -> Result<Vec<talk::Caller>, String> {
    tauri::async_runtime::spawn_blocking(move || talk::callers(&app)).await.map_err(|e| e.to_string())
}

/// 「ほかの人の声・通話」をオンにする。画面が、断りの文を読んでから、通話を選んで押したときだけ呼ぶ
#[tauri::command]
pub async fn see_others(app: AppHandle, agreed: bool, caller: String) -> Result<View, String> {
    tauri::async_runtime::spawn_blocking(move || {
        settings(&app).agree(agreed, now())?;
        if !talk::choose(&app, &caller) {
            return Err("その通話が見つからない。通話が始まってから、もう一度押してください".into());
        }
        change(&app, false, |s| s.agree(agreed, now()))?;
        Ok(view(&app))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// スイッチを替える。オフにしたら、その種類の集めたものを捨てる
fn turn(app: &AppHandle, kind: Kind, on: bool) -> Result<(), String> {
    let saved = change(app, !on, |s| s.switch(kind, on, READY));
    if !on {
        signs::drop(kind);
        if matches!(kind, Kind::Titles | Kind::Screen | Kind::Video | Kind::Others | Kind::Camera) {
            look::stop();
            eyes::clear();
        }
        match kind {
            Kind::Video => ears::clear(),
            Kind::Others => talk::clear(app),
            _ => {}
        }
    }
    saved
}

#[tauri::command]
pub fn see_pause(app: AppHandle, on: bool) -> Result<View, String> {
    pause(&app, on)?;
    Ok(view(&app))
}

/// 見分けられないアプリを、見せてよい・見せないにする
#[tauri::command]
pub fn see_app(app: AppHandle, name: String, show: bool) -> Result<View, String> {
    if show && !except::may_choose(&name) {
        return Err("このアプリは、見せてよいにできない".into());
    }
    change(&app, !show, |s| {
        s.apps.retain(|a| !a.eq_ignore_ascii_case(&name));
        if show {
            s.apps.push(name.to_lowercase());
        }
        Ok(())
    })?;
    if show {
        UNKNOWN.lock().unwrap_or_else(|e| e.into_inner()).retain(|a| !a.eq_ignore_ascii_case(&name));
    }
    Ok(view(&app))
}

#[tauri::command]
pub fn see_clear(app: AppHandle) -> Result<View, String> {
    change(&app, true, |s| {
        s.sent.clear();
        Ok(())
    })?;
    Ok(view(&app))
}

/// いま前にあるウィンドウを、見せてよいと見分けるか（設定の「見分けを試す」）。AI には渡さず、題名も返さない
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    /// 実行ファイルの名前。分からなければ空
    app: String,
    seen: except::Seen,
}

#[tauri::command]
pub async fn see_look(app: AppHandle) -> Result<Look, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let front = front::read();
        let seen = judge(&app, &front);
        Look { app: front.exe, seen }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: &[Kind] = &[Kind::Video, Kind::Others, Kind::Titles, Kind::Screen, Kind::Voice, Kind::Work, Kind::Touch, Kind::Pc, Kind::Own, Kind::Song, Kind::Around, Kind::Tone, Kind::Camera, Kind::Face];

    #[test]
    fn everything_starts_off() {
        for text in [None, Some(String::new()), Some("{".into()), Some(r#"{"on":["nothing"]}"#.into()), Some("{}".into())] {
            let s = parse(text);
            assert!(ALL.iter().filter(|k| **k != Kind::Song).all(|k| !s.may(*k, ALL, 0)));
        }
    }

    /// 「曲の名前」だけは、はじめからオン。オフと「ちょっと見ないで」のあいだは渡さない。壊れたファイルならオフ
    #[test]
    fn the_song_name_starts_on_and_can_be_turned_off() {
        for text in [None, Some("{}".into()), Some(r#"{"on":["pc"]}"#.into())] {
            assert!(parse(text).may(Kind::Song, ALL, 0));
        }
        for text in [String::new(), "{".into(), r#"{"on":["nothing"]}"#.into()] {
            assert!(!parse(Some(text)).may(Kind::Song, ALL, 0));
        }
        assert!(load(Err(std::io::ErrorKind::NotFound.into())).may(Kind::Song, ALL, 0));
        assert!(!load(Err(std::io::ErrorKind::PermissionDenied.into())).may(Kind::Song, ALL, 0));
        let mut s = Settings::default();
        s.pause(true, 0);
        assert!(!s.may(Kind::Song, ALL, 1) && s.pass(&[Kind::Song], Why::Asked, ALL, 1).is_empty());
        s.pause(false, 2);
        assert_eq!(s.pass(&[Kind::Song], Why::Asked, ALL, 3), [Kind::Song]);
        s.switch(Kind::Song, false, ALL).unwrap();
        assert!(!parse(Some(serde_json::to_string(&s).unwrap())).may(Kind::Song, ALL, 4));
        s.switch(Kind::Song, true, ALL).unwrap();
        assert!(s.may(Kind::Song, ALL, 4) && s.on.is_empty());
    }

    /// まだ作っていない種類は、オンにできず、ファイルに書いてあっても渡さない
    #[test]
    fn kinds_not_built_yet_cannot_be_on() {
        let mut s = parse(Some(r#"{"on":["screen"]}"#.into()));
        assert!(!s.may(Kind::Screen, &[], 0));
        assert!(s.may(Kind::Screen, &[Kind::Screen], 0));
        assert!(s.switch(Kind::Titles, true, &[Kind::Screen]).is_err());
        assert!(!s.on.contains(&Kind::Titles));
        // オフには、いつでもできる
        s.switch(Kind::Screen, false, &[]).unwrap();
        assert!(s.on.is_empty());
    }

    #[test]
    fn only_the_chosen_kind_is_on_and_off_works_at_once() {
        let mut s = Settings::default();
        s.switch(Kind::Video, true, ALL).unwrap();
        s.switch(Kind::Video, true, ALL).unwrap();
        assert_eq!(s.on, [Kind::Video]);
        // 動画の話し声だけをオンにしても、ほかの人の声は渡さない
        assert!(s.may(Kind::Video, ALL, 0) && !s.may(Kind::Others, ALL, 0));
        s.switch(Kind::Video, false, ALL).unwrap();
        assert!(!s.may(Kind::Video, ALL, 0));
    }

    fn s_agree(agreed: bool, paused_until: Option<i64>) -> Result<(), String> {
        let mut s = Settings { paused_until, ..Default::default() };
        let answer = s.agree(agreed, 50);
        assert_eq!(s.on.contains(&Kind::Others), answer.is_ok());
        answer
    }

    #[test]
    fn pausing_stops_everything_and_keeps_the_switches() {
        let mut s = Settings { on: ALL.iter().copied().filter(|k| *k != Kind::Song).collect(), ..Default::default() };
        s.paused_until = Some(100 + PAUSE);
        assert!(ALL.iter().all(|k| !s.may(*k, ALL, 100) && !s.may(*k, ALL, 99 + PAUSE)));
        assert!(ALL.iter().all(|k| s.may(*k, ALL, 100 + PAUSE)));
        // 時計が戻っても、止めたまま
        assert!(!s.may(Kind::Pc, ALL, 0));
        // 時間が過ぎてから開き直したら、止めていない
        assert!(!s.paused(100 + PAUSE));
        // アプリを開き直しても、止めたまま
        let again = parse(Some(serde_json::to_string(&s).unwrap()));
        s.on.retain(|kind| *kind != Kind::Others);
        assert_eq!(again, s, "ほかの人の声だけは、開き直すとオフに戻る");
        let mut s = Settings { on: vec![Kind::Others, Kind::Pc], ..Default::default() };
        s.pause(true, 0);
        s.pause(false, 1);
        assert_eq!((s.on, s.paused_until), (vec![Kind::Pc], None), "了解は、止めたら終わり");
        assert!(s_agree(false, None).is_err() && s_agree(true, Some(100)).is_err() && s_agree(true, None).is_ok());
    }

    /// 集めているあいだに、オフや「ちょっと見ないで」にされたものは、渡さず、記録もしない
    #[test]
    fn only_what_is_still_on_is_passed_and_recorded() {
        let mut s = Settings { on: vec![Kind::Pc], ..Default::default() };
        assert_eq!(s.pass(&[Kind::Voice, Kind::Pc], Why::Talked, ALL, 5), [Kind::Pc]);
        assert_eq!(s.sent.iter().map(|sent| sent.kind).collect::<Vec<_>>(), [Kind::Pc]);
        s.paused_until = Some(100);
        assert!(s.pass(&[Kind::Pc], Why::Talked, ALL, 50).is_empty() && s.sent.len() == 1);
    }

    #[test]
    fn nemu_looks_by_itself_only_so_often() {
        let mut s = Settings::default();
        assert_eq!(s.wanted_left("2027-01-05"), eyes::DAILY);
        s.wanted = Some(("2027-01-05".into(), 9));
        assert_eq!((s.wanted_left("2027-01-05"), s.wanted_left("2027-01-06")), (1, eyes::DAILY));
        s.wanted = Some(("2027-01-05".into(), 99));
        assert_eq!(s.wanted_left("2027-01-05"), 0);
    }

    #[test]
    fn the_record_keeps_the_newest_without_contents() {
        let mut s = Settings::default();
        for at in 0..60 {
            s.record(Kind::Screen, Why::Asked, at);
        }
        assert_eq!((s.sent.len(), s.sent[0].at, s.sent[KEEP - 1].at), (KEEP, 10, 59));
        assert_eq!(serde_json::to_string(&s.sent[0]).unwrap(), r#"{"at":10,"kind":"screen","why":"asked"}"#);
    }

    #[test]
    fn unknown_apps_are_listed_once() {
        let mut list = Vec::new();
        for i in 0..30 {
            remember_unknown(&mut list, &format!("app{i}.exe"));
        }
        remember_unknown(&mut list, "APP20.exe");
        assert_eq!((list.len(), list.last().unwrap().as_str()), (UNKNOWN_APPS, "APP20.exe"));
        assert!(!list.contains(&"app20.exe".to_string()));
    }
}
