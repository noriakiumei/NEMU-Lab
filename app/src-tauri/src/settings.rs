use std::sync::Mutex;
use tauri::{AppHandle, LogicalSize, Manager, Monitor, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

use crate::stage::Rect;

static OPENING: Mutex<()> = Mutex::new(());

/// NEMU. を右クリックしたとき：家のウィンドウ（チャット）が見えていれば最小化し、最小化・非表示なら元に戻して前に出す。
/// 閉じる（× ）とアプリが終わるので、ここでは閉じない
#[tauri::command]
pub async fn toggle_settings(app: AppHandle) -> Result<(), String> {
    if minimize_settings(&app) {
        return Ok(());
    }
    open_settings(app).await
}

/// 家のウィンドウが開いていて（最小化していない）見えていれば最小化して true を返す。
/// NEMU. をクリック・右クリックしたとき、チャットを開くキーを押したときに使う
pub fn minimize_settings(app: &AppHandle) -> bool {
    let Some(window) = app.get_webview_window("settings") else { return false };
    let shown = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    if !shown {
        return false;
    }
    if let Err(e) = window.minimize() {
        eprintln!("家のウィンドウを最小化できなかった: {e}");
        return false;
    }
    true
}

/// チャットのウィンドウを開いて、ほかのアプリより前に出す（開いていれば前に出すだけ）。AI の確認（`confirm.rs`）からも呼ぶ
pub async fn open_settings(app: AppHandle) -> Result<(), String> {
    if crate::tray::is_quitting() {
        return Ok(());
    }

    // ウィンドウの取得と作成を順番に行い、続けて右クリックされても1枚だけ開く。
    let _opening = OPENING.lock().map_err(|error| error.to_string())?;
    if let Some(window) = app.get_webview_window("settings") {
        window.show().map_err(|error| error.to_string())?;
        window.unminimize().map_err(|error| error.to_string())?;
        if !visible_on_screen(&window) {
            center_near_nemu(&app, &window);
        }
        crate::front::bring_to_front(&app, &window);
        return Ok(());
    }

    let (width, height) = fit_window((1620.0, 960.0), app.primary_monitor().ok().flatten().as_ref());
    let window = WebviewWindowBuilder::new(&app, "settings", WebviewUrl::App("settings.html".into()))
        .title("NEMU.")
        // 広いと左にチャット・右に家（箱庭、#383）。せまくすると、チャットだけになる（settings.css の .home）
        .inner_size(width, height)
        .min_inner_size(340.0, 300.0)
        .resizable(true)
        // チャットにファイルをドラッグして渡せるように、ドロップは画面（chat.ts）が受け取る
        .disable_drag_drop_handler()
        .center()
        .icon(
            crate::app_icon::image(&crate::app_icon::current(&app))
                .map_err(|error| error.to_string())?,
        )
        .map_err(|error| error.to_string())?;

    // ふつうの（透明でない）ウィンドウ。タイトルバーの明るさは、フロントエンドの theme.ts が昼と夜に合わせる
    let window = window.build().map_err(|error| error.to_string())?;
    // NEMU. を別のモニターへ運んでいたら、そのモニターのまん中に開く（.center() はメインのモニター）
    // 前に閉じたところを残していれば、そこに開く（改善の切り替え。残していなければ、いままでどおり）
    if !crate::home_window::restore(&app, &window) {
        center_near_nemu(&app, &window);
    }
    crate::app_icon::apply_to_window(&window);
    // × で閉じると、アプリも終わる（家のウィンドウがアプリの本体。こうのすけ 12/10）。デスクトップのネムはボフッと消える
    let handle = app.clone();
    window.on_window_event(move |event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            if !crate::tray::is_quitting() {
                api.prevent_close();
                crate::tray::quit_from_window(&handle);
            }
        }
    });
    // NEMU. の体はフォーカスを取らないので、そのままだとほかのアプリのうしろに開く
    crate::front::bring_to_front(&app, &window);
    Ok(())
}

/// チャットだけが表示される幅（600px 以下）の縦長ウィンドウにする。
#[tauri::command]
pub async fn compact_chat(window: WebviewWindow) -> Result<(), String> {
    let monitor = window.current_monitor().map_err(|error| error.to_string())?;
    if window.is_maximized().map_err(|error| error.to_string())? {
        window.unmaximize().map_err(|error| error.to_string())?;
    }
    let (width, height) = fit_window((420.0, 700.0), monitor.as_ref());
    window
        .set_size(LogicalSize::new(width, height))
        .map_err(|error| error.to_string())?;

    // いまの位置を使い、はみ出るときだけ同じモニターの作業領域内に収める。
    if let (Some(monitor), Ok(position), Ok(size)) = (monitor, window.outer_position(), window.outer_size()) {
        let area = monitor.work_area();
        let x = position.x.clamp(area.position.x, area.position.x + (area.size.width as i32 - size.width as i32).max(0));
        let y = position.y.clamp(area.position.y, area.position.y + (area.size.height as i32 - size.height as i32).max(0));
        if (x, y) != (position.x, position.y) {
            window.set_position(PhysicalPosition::new(x, y)).map_err(|error| error.to_string())?;
        }
    }
    Ok(())
}

/// 画面に入らないときは、作業できる広さの 92% に縦横の比を保って縮める（論理 px）。
fn fit_window(wanted: (f64, f64), monitor: Option<&Monitor>) -> (f64, f64) {
    const FIT: f64 = 0.92;
    let Some(monitor) = monitor else {
        return wanted;
    };
    let area = monitor.work_area().size.to_logical::<f64>(monitor.scale_factor());
    let k = (area.width * FIT / wanted.0).min(area.height * FIT / wanted.1).min(1.0);
    (wanted.0 * k, wanted.1 * k)
}

/// チャットのウィンドウのタイトルバーが、どれかのモニターに見えているか（モニターを外すと、外したモニターに残る）
fn visible_on_screen(window: &WebviewWindow) -> bool {
    let (Ok(pos), Ok(size), Ok(monitors)) = (window.outer_position(), window.outer_size(), window.available_monitors()) else {
        return true; // 分からないときは動かさない
    };
    let rects: Vec<Rect> = monitors.iter().map(crate::stage::rect_of).collect();
    let me = Rect { x: pos.x, y: pos.y, width: size.width as i32, height: size.height as i32 };
    crate::stage::title_visible(me, &rects)
}

/// NEMU. のいるモニターのまん中へ置く。NEMU. のウィンドウがなければ、メインのモニター
fn center_near_nemu(app: &AppHandle, window: &WebviewWindow) {
    let monitor = app
        .get_webview_window("main")
        .and_then(|main| main.current_monitor().ok().flatten())
        .or_else(|| window.primary_monitor().ok().flatten());
    let (Some(monitor), Ok(size)) = (monitor, window.outer_size()) else {
        return;
    };
    let (x, y) = crate::stage::centered_in(crate::stage::rect_of(&monitor), size.width as i32, size.height as i32);
    let _ = window.set_position(PhysicalPosition::new(x, y));
}

#[tauri::command]
pub fn play_motion(app: AppHandle, motion: &str) -> Result<(), String> {
    if crate::tray::play_motion(&app, motion) {
        Ok(())
    } else {
        Err("動きを再生できませんでした".into())
    }
}

/// 設定画面のデバッグ用の「リアクションのエフェクト」から、体の頭の上にエフェクトを出す
#[tauri::command]
pub fn show_effect(app: AppHandle, kind: String) {
    if !crate::tray::is_quitting() {
        crate::messages::send_to_body(&app, crate::messages::BodyCommand::Effect { kind });
    }
}

/// 設定画面の「影をつける」から、体の影をつける・消す
#[tauri::command]
pub fn set_shadow(app: AppHandle, on: bool) {
    if !crate::tray::is_quitting() {
        crate::messages::send_to_body(&app, crate::messages::BodyCommand::SetShadow { on });
    }
}
