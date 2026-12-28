//! ネムが見聞きしたことを、使う人が種類ごとにオンにした分だけ AI に見せる（決定 095）。ここは、スイッチと守り。
//!
//! - どの種類も、はじめはオフ。オンにできるのは、使う人が設定の「見せるもの」で押したときだけ
//! - 「ちょっと見ないで」は、1 時間、全部を止める。スイッチはそのまま残る
//! - 渡したら、いつ・何の種類を・なぜ渡したかだけを残す（`KEEP` 件まで）。中身も、アプリの名前も残さない
//! - 設定のファイルが読めない・壊れているときは、全部オフとみる
//!
//! 見せない画面の見分けは `except.rs`、いま前にあるウィンドウを読むのは `front.rs`。

mod except;
mod front;
pub mod look;
pub mod signs;
pub mod told;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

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
}

/// 渡すところまで作った種類。ここにない種類は、オンにできず、ファイルにオンと書いてあってもオフとみる。
/// 作る前にオンにしておくと、アプリを新しくしたときに、知らないうちに渡りはじめるため
const READY: &[Kind] = &[Kind::Voice, Kind::Work, Kind::Touch, Kind::Pc, Kind::Own];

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
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Settings {
    on: Vec<Kind>,
    /// 「ちょっと見ないで」が終わる時刻（1970 年からの秒）
    paused_until: Option<i64>,
    /// 使う人が「見せてよい」と決めた、見分けられないアプリ
    apps: Vec<String>,
    sent: Vec<Sent>,
}

impl Settings {
    fn paused(&self, now: i64) -> bool {
        self.paused_until.is_some_and(|until| now < until)
    }

    fn may(&self, kind: Kind, ready: &[Kind], now: i64) -> bool {
        ready.contains(&kind) && self.on.contains(&kind) && !self.paused(now)
    }

    fn switch(&mut self, kind: Kind, on: bool, ready: &[Kind]) -> Result<(), String> {
        if on && !ready.contains(&kind) {
            return Err("この種類は、まだ作っている途中".into());
        }
        self.on.retain(|k| *k != kind);
        if on {
            self.on.push(kind);
        }
        Ok(())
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
        self.sent.push(Sent { at: now, kind, why });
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
    text.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn settings(app: &AppHandle) -> Settings {
    let mut slot = SETTINGS.lock().unwrap_or_else(|e| e.into_inner());
    slot.get_or_insert_with(|| parse(file(app).and_then(|f| std::fs::read_to_string(f).ok()))).clone()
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

/// 「ちょっと見ないで」のあいだか
pub fn paused(app: &AppHandle) -> bool {
    settings(app).paused(now())
}

/// タスクトレイから：チェックは古いことがあるので、いま本当に止めているかで決める
pub fn toggle_pause(app: &AppHandle) -> Result<(), String> {
    pause(app, !paused(app))
}

/// 「ちょっと見ないで」を始める・やめる。止めているあいだに始めると、そこから 1 時間に延びる
fn pause(app: &AppHandle, on: bool) -> Result<(), String> {
    if on {
        look::stop();
    }
    let saved = change(app, on, |s| {
        s.paused_until = on.then(|| now() + PAUSE);
        Ok(())
    });
    if on {
        // 止めたあとに捨てる（先に捨てると、そのあいだに数えたものが残る）
        signs::drop(Kind::Work);
        signs::drop(Kind::Touch);
        show_when_over(app);
    }
    saved
}

/// 起動したとき：前から止めていれば、終わったときに印を戻す
pub fn init(app: &AppHandle) {
    signs::watch(app);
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
}

fn view(app: &AppHandle) -> View {
    let s = settings(app);
    let paused_until = s.paused_until.filter(|_| s.paused(now()));
    let unknown = UNKNOWN.lock().unwrap_or_else(|e| e.into_inner()).iter().rev().cloned().collect();
    View {
        on: s.on.into_iter().filter(|k| READY.contains(k)).collect(),
        ready: READY,
        paused_until,
        apps: s.apps,
        unknown,
        sent: s.sent.into_iter().rev().collect(),
    }
}

#[tauri::command]
pub fn see_view(app: AppHandle) -> View {
    view(&app)
}

#[tauri::command]
pub fn see_switch(app: AppHandle, kind: Kind, on: bool) -> Result<View, String> {
    let saved = change(&app, !on, |s| s.switch(kind, on, READY));
    if !on {
        signs::drop(kind);
    }
    saved?;
    Ok(view(&app))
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
        // 触らせないアプリが読めないときは、どれがそうか分からないので、全部見せない
        let seen = match crate::confirm::known_blocked_apps(&app) {
            Some(blocked) => except::judge(&front, &blocked, &settings(&app).apps),
            None => except::Seen::Hidden(except::Hide::Blocked),
        };
        if seen == except::Seen::Hidden(except::Hide::UnknownApp) && except::may_choose(&front.exe) {
            remember_unknown(&mut UNKNOWN.lock().unwrap_or_else(|e| e.into_inner()), &front.exe);
        }
        Look { app: front.exe, seen }
    })
    .await
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    const ALL: &[Kind] = &[Kind::Video, Kind::Others, Kind::Titles, Kind::Screen, Kind::Voice, Kind::Work, Kind::Touch, Kind::Pc, Kind::Own];

    #[test]
    fn everything_starts_off() {
        for text in [None, Some(String::new()), Some("{".into()), Some(r#"{"on":["nothing"]}"#.into()), Some("{}".into())] {
            let s = parse(text);
            assert!(ALL.iter().all(|k| !s.may(*k, ALL, 0)));
        }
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

    #[test]
    fn pausing_stops_everything_and_keeps_the_switches() {
        let mut s = Settings { on: ALL.to_vec(), ..Default::default() };
        s.paused_until = Some(100 + PAUSE);
        assert!(ALL.iter().all(|k| !s.may(*k, ALL, 100) && !s.may(*k, ALL, 99 + PAUSE)));
        assert!(ALL.iter().all(|k| s.may(*k, ALL, 100 + PAUSE)));
        // 時計が戻っても、止めたまま
        assert!(!s.may(Kind::Pc, ALL, 0));
        // 時間が過ぎてから開き直したら、止めていない
        assert!(!s.paused(100 + PAUSE));
        // アプリを開き直しても、止めたまま
        let again = parse(Some(serde_json::to_string(&s).unwrap()));
        assert_eq!(again, s);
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
