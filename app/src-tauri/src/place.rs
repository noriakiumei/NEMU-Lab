//! ネムとネルカがいるところ：家（箱庭のウィンドウの中）か、デスクトップか（#337 の 3）。
//! アプリの本体は家のウィンドウ（`settings.rs`）。起動したら家のウィンドウを開き、体（main のウィンドウ）の準備ができたら
//! ネムがデスクトップに出てくる（`body_ready`、#658）。それまで体は隠しておく。
//! デスクトップの体は 1 つなので、デスクトップに出られるのはネムかネルカのどちらか一方だけ。
//! もう一方が出ているときに出すと、出ていたほうはボフッと消えて家に戻り、替わりに出てくる（体のキャラを替える）。
//! 出す：家の SD をウィンドウの外へドラッグ・チャットの「呼び出す」・タスクトレイ。体はドラッグを離したところ（なければ下から）に出る。
//! 戻す：デスクトップのキャラを表示中の家へドラッグ・チャットの「部屋に戻す」・タスクトレイ。体はボフッとけむりの中に消えてから隠れる。
//! 操作を演じるあいだ（AI に任せる・デモ、`perform.rs`）は体が要るので、だれも出ていなければネムが出てきて、終わったら家に戻る。
//! 変わったら、すべてのウィンドウに `nemu-place`（だれかが出ているか）と `desktop-character`（出ているのはだれか）を知らせる
//! （家の絵・チャットのボタン・タスクトレイの文言を合わせる）

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition};

use crate::messages::{send_to_body, BodyCommand, SampleMotion};

/// デスクトップに出られるキャラ。id は `app/src/characters/list.json` と同じ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Who {
    Nemu,
    Nelka,
}

impl Who {
    /// キャラの id（`BodyCommand::SetCharacter` に渡す）
    pub fn id(self) -> &'static str {
        match self {
            Who::Nemu => "nemu",
            Who::Nelka => "nelka",
        }
    }

    /// タスクトレイの「キャラを替える」の id から。ネムとネルカのほか（仮の体・スライム）は None
    pub fn from_id(id: &str) -> Option<Who> {
        match id {
            "nemu" => Some(Who::Nemu),
            "nelka" => Some(Who::Nelka),
            _ => None,
        }
    }

    /// タスクトレイの文言に出す名前
    pub fn name(self) -> &'static str {
        match self {
            Who::Nemu => "ネム",
            Who::Nelka => "ネルカ",
        }
    }
}

/// デスクトップに出ているキャラ。None ならふたりとも家にいる（起動したときは家）
static OUT: Mutex<Option<Who>> = Mutex::new(None);
/// 体にいま出しているキャラの id（最後に `SetCharacter` で伝えたもの）。同じなら替えない。
/// 起動したときは分からない（体は前に選んだキャラを自分で読む）ので、最初に出すときに伝える
static BODY: Mutex<Option<String>> = Mutex::new(None);
/// 入れ替えのとき、前のキャラのけむり（`Leave`）が晴れたら知らせる先（`left`）
static SWAP: Mutex<Option<Sender<()>>> = Mutex::new(None);
/// 操作を演じるために家から出てきたか（終わったら家に戻す）
static OUT_FOR_WORK: AtomicBool = AtomicBool::new(false);
/// 起動して最初に体の準備ができたか（`body_ready`。体を読み込み直しても、もう一度は出さない）
static STARTED: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Place {
    Room,
    Desktop,
}

/// デスクトップに出ているキャラ（いなければ None）
pub fn out() -> Option<Who> {
    *OUT.lock().unwrap()
}

/// だれかがデスクトップに出ていれば Desktop、ふたりとも家にいれば Room
pub fn current() -> Place {
    if out().is_some() {
        Place::Desktop
    } else {
        Place::Room
    }
}

/// だれかがデスクトップに出ているか（フロントエンドから呼ぶコマンド。出ているのがだれかは `desktop_character`）
#[tauri::command]
pub fn nemu_place() -> Place {
    current()
}

/// デスクトップに出ているキャラ（フロントエンドから呼ぶコマンド）。ふたりとも家にいれば null
#[tauri::command]
pub fn desktop_character() -> Option<Who> {
    out()
}

/// キャラを出す・戻す（家のウィンドウから呼ぶコマンド）。`who` を省くとネム。
/// 戻すとき（Room）は、`who` を省くと出ているキャラを、`who` が出ていなければ何もしない。
/// `screen_x`・`screen_y` は、家の SD をウィンドウの外で離したところ（画面の CSS ピクセル。家のウィンドウの拡大率で物理ピクセルに直す）
#[tauri::command]
pub fn set_nemu_place(
    app: AppHandle,
    window: tauri::WebviewWindow,
    place: Place,
    screen_x: Option<f64>,
    screen_y: Option<f64>,
    who: Option<Who>,
) {
    let at = match (screen_x, screen_y) {
        (Some(x), Some(y)) => window
            .scale_factor()
            .ok()
            .map(|s| PhysicalPosition::new(x * s, y * s)),
        _ => None,
    };
    OUT_FOR_WORK.store(false, Ordering::Relaxed);
    match place {
        Place::Room => {
            if who.is_none() || who == out() {
                to_room(&app);
            }
        }
        Place::Desktop => to_desktop(&app, who.unwrap_or(Who::Nemu), at),
    }
}

/// 家に戻す：家のウィンドウを開き、体を隠す。
/// デスクトップにキャラが見えていたら、体はボフッとけむりの中に消えてから隠す（`BodyCommand::Leave` → `BodyEvent::Left`。こうのすけ 12/10）
pub fn to_room(app: &AppHandle) {
    let was_out = OUT.lock().unwrap().take().is_some();
    // 入れ替えの途中なら、やめる（けむりが晴れても、次のキャラは出さない）
    SWAP.lock().unwrap().take();
    if was_out && body_shown(app) {
        send_to_body(app, BodyCommand::Leave);
        // 体が答えなくても、けむりが晴れるころには隠す
        let handle = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(LEAVE_TIMEOUT);
            hide_body(&handle);
        });
    } else {
        hide_body(app);
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::settings::open_settings(handle).await {
            eprintln!("家のウィンドウを開けなかった: {e}");
        }
    });
    changed(app);
}

/// 体のけむり（`Leave`）が晴れた。入れ替えの途中なら次のキャラを出し、家に戻ったのなら体を隠す
pub fn left(app: &AppHandle) {
    let swap = SWAP.lock().unwrap().take();
    if let Some(swap) = swap {
        let _ = swap.send(());
        return;
    }
    hide_body(app);
}

/// `Leave` の返事を待つ長さ（けむりは 0.9 秒）
const LEAVE_TIMEOUT: Duration = Duration::from_millis(1600);

fn body_shown(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .is_some_and(|body| body.is_visible().unwrap_or(false))
}

/// 体のウィンドウを隠す。けむりのあいだにまた出されていたら、隠さない
fn hide_body(app: &AppHandle) {
    if out().is_some() {
        return;
    }
    if let Some(body) = app.get_webview_window("main") {
        if let Err(e) = body.hide() {
            eprintln!("キャラを家に戻せなかった: {e}");
        }
    }
}

/// デスクトップに出す。`at`（画面の物理ピクセル）があればそこに、なければ下から出てくる。
/// もう一方のキャラが出ていたら、そのキャラはボフッと消えて家に戻り、けむりが晴れてから `who` が出てくる。
/// `who` がもう出ていたら、`at` があればそこへ出し直し、なければ何もしない
pub fn to_desktop(app: &AppHandle, who: Who, at: Option<PhysicalPosition<f64>>) {
    let before = OUT.lock().unwrap().replace(who);
    // 話す相手の記憶も、出ているキャラのものにする（#358。タスクトレイの「キャラを替える」と同じ）
    crate::memory::set_character(who.id());
    match before {
        Some(prev) if prev == who => {
            if at.is_some() {
                appear(app, who, at);
            }
        }
        Some(_) if body_shown(app) => {
            // 入れ替え：前のキャラのけむりが晴れるのを待ってから（体が答えなくても、晴れるころには）出す
            let (tx, rx) = channel();
            *SWAP.lock().unwrap() = Some(tx);
            send_to_body(app, BodyCommand::Leave);
            let handle = app.clone();
            std::thread::spawn(move || {
                let _ = rx.recv_timeout(LEAVE_TIMEOUT);
                SWAP.lock().unwrap().take();
                // 待っているあいだに家へ戻された・ほかのキャラに替えられたら、出さない
                if out() == Some(who) {
                    appear(&handle, who, at);
                }
            });
        }
        _ => appear(app, who, at),
    }
    changed(app);
}

/// 体のウィンドウを見せて、`who` を出す（体のキャラがちがえば、先に替える）。
/// `at` が別のモニターなら、先にそこへ移る。`at` がなければ、ふだんいる画面（`screens.rs`）に出す
fn appear(app: &AppHandle, who: Who, at: Option<PhysicalPosition<f64>>) {
    let Some(body) = app.get_webview_window("main") else {
        return;
    };
    set_body_character(app, who.id());
    let moved = match at {
        Some(p) => crate::stage::go_to_point(&body, p.x as i32, p.y as i32),
        None => crate::screens::settle(app, &body),
    };
    if !moved {
        show_body(app, &body, who, at);
        return;
    }
    let handle = app.clone();
    std::thread::spawn(move || {
        // ウィンドウの大きさ・表示倍率が変わり、体が新しい舞台の床に乗るのを待つ
        std::thread::sleep(Duration::from_millis(450));
        // 待っているあいだに家へ戻された・ほかのキャラに替えられたら、出さない
        if out() == Some(who) {
            show_body(&handle, &body, who, at);
        }
    });
}

fn show_body(app: &AppHandle, body: &tauri::WebviewWindow, who: Who, at: Option<PhysicalPosition<f64>>) {
    if let Err(e) = body.show() {
        eprintln!("{}をデスクトップに出せなかった: {e}", who.name());
    }
    // 体のウィンドウの中の CSS ピクセルに直す
    let point = at.and_then(|p| {
        let origin = body.inner_position().ok()?;
        let scale = body.scale_factor().ok()?;
        Some((
            (p.x - f64::from(origin.x)) / scale,
            (p.y - f64::from(origin.y)) / scale,
        ))
    });
    match point {
        Some((x, y)) => send_to_body(app, BodyCommand::Appear { x, y }),
        None => send_to_body(
            app,
            BodyCommand::Sample {
                motion: SampleMotion::Enter,
            },
        ),
    }
}

/// 体のキャラを替える。いま出しているキャラと同じなら何もしない
pub fn set_body_character(app: &AppHandle, id: &str) {
    let mut body = BODY.lock().unwrap();
    if body.as_deref() == Some(id) {
        return;
    }
    *body = Some(id.to_string());
    send_to_body(
        app,
        BodyCommand::SetCharacter {
            character: id.to_string(),
        },
    );
}

/// タスクトレイの「キャラを替える」（デバッグ）。ネムとネルカは、選んだほうをデスクトップに出す（一方だけ）。
/// ほかの体（仮の体・スライム）は、いま出ている体をそのまま替える（家とのやりとりはネムのまま）
pub fn choose_character(app: &AppHandle, id: &str) {
    match Who::from_id(id) {
        Some(who) => {
            OUT_FOR_WORK.store(false, Ordering::Relaxed);
            to_desktop(app, who, None);
        }
        None => {
            crate::memory::set_character(id);
            set_body_character(app, id);
        }
    }
}

/// 体側の離した位置を HOME の WebView 座標に変え、家の表示範囲をフロントエンドで判定する。
pub fn dropped(app: &AppHandle, x: f64, y: f64) {
    let (Some(body), Some(home)) = (
        app.get_webview_window("main"),
        app.get_webview_window("settings"),
    ) else {
        return;
    };
    if current() != Place::Desktop
        || !home.is_visible().unwrap_or(false)
        || home.is_minimized().unwrap_or(true)
    {
        return;
    }
    let (Ok(origin), Ok(scale), Ok(home_origin), Ok(home_scale)) = (
        body.inner_position(),
        body.scale_factor(),
        home.inner_position(),
        home.scale_factor(),
    ) else {
        return;
    };
    let point = (
        (f64::from(origin.x) + x * scale - f64::from(home_origin.x)) / home_scale,
        (f64::from(origin.y) + y * scale - f64::from(home_origin.y)) / home_scale,
    );
    if let Err(e) = app.emit_to(home.label(), "nemu-drop", point) {
        eprintln!("キャラを離した場所を HOME に送れなかった: {e}");
    }
}

/// 体の準備ができた（`BodyEvent::Ready`）。起動して最初の 1 回だけ、だれも出ていなければネムをデスクトップに出す（#658）。
/// 体は前に選んだキャラを自分で読むので、`to_desktop` でネムに替えてから下から出す
pub fn body_ready(app: &AppHandle) {
    if !STARTED.swap(true, Ordering::Relaxed) && out().is_none() {
        to_desktop(app, Who::Nemu, None);
    }
}

/// 操作を演じはじめる前（`perform.rs`）。だれも出ていなければ、体が要るのでネムが出てくる。
/// ネルカが出ていれば、そのままネルカが演じる
pub fn begin_work(app: &AppHandle) {
    if out().is_none() {
        OUT_FOR_WORK.store(true, Ordering::Relaxed);
        to_desktop(app, Who::Nemu, None);
    }
}

/// 操作を演じ終わったあと。仕事のために出てきていたら、家に戻る
pub fn end_work(app: &AppHandle) {
    if OUT_FOR_WORK.swap(false, Ordering::Relaxed) {
        to_room(app);
    }
}

/// タスクトレイから：`who` が家にいれば出す（もう一方が出ていれば入れ替える）、デスクトップにいれば戻す
pub fn toggle(app: &AppHandle, who: Who) {
    OUT_FOR_WORK.store(false, Ordering::Relaxed);
    if out() == Some(who) {
        to_room(app);
    } else {
        to_desktop(app, who, None);
    }
}

fn changed(app: &AppHandle) {
    let who = out();
    crate::tray::show_place(app, who);
    if let Err(e) = app.emit("nemu-place", current()) {
        eprintln!("キャラのいるところを知らせられなかった: {e}");
    }
    if let Err(e) = app.emit("desktop-character", who) {
        eprintln!("デスクトップに出ているキャラを知らせられなかった: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn who_round_trips_character_id() {
        for who in [Who::Nemu, Who::Nelka] {
            assert_eq!(Who::from_id(who.id()), Some(who));
        }
        assert_eq!(Who::from_id("slime"), None);
    }

    #[test]
    fn who_is_sent_as_character_id() {
        assert_eq!(serde_json::to_value(Who::Nelka).unwrap(), "nelka");
        assert_eq!(serde_json::from_value::<Who>("nemu".into()).unwrap(), Who::Nemu);
    }
}
