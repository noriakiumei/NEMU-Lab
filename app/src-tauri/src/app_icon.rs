//! アプリのアイコンを、設定の画面で A〜D から選べるようにする（#135）。
//! 変わるのは、タスクトレイ、設定のウィンドウ（タイトルバーとタスクバーのボタン）、
//! NEMU. を指すショートカット（デスクトップ・スタートメニュー・タスクバーのピン留め。`shortcut_icon.rs`）。
//! インストーラーや exe そのもののアイコンはビルドで決まるので、いつも既定の A（`icons/` の各サイズ）のまま。
//! 選んだものは、アプリの設定フォルダの `app-icon.txt` に残し、次に起動したときも使う。
//! A・B は 3D の NEMU.（`public/models/nemu.vrm`）を描いたシルエットから作った（#294）。元の絵は `icons/choices/source/<id>.png`
//! （1024px）と、16〜32px 用に Zzz を外して頭を大きくした `<id>-small.png`。C・D の元は `icons/choices/<id>.svg`。
//! 直すときは元の絵を直し、各サイズ（`icons/choices/<id>.png`（32px、small から）・`<id>.ico`（16〜32px は small、48px 以上は元の絵）、
//! `app/public/app-icons/<id>.png`（96px）、既定の A なら `icons/` の各サイズ）を書き出し直す。
//! インストーラーとアンインストーラーのアイコンも `icons/icon.ico`（`tauri.conf.json` の `bundle.windows.nsis`）。

use std::fs;
use std::path::PathBuf;

use tauri::{image::Image, AppHandle, Manager};

/// 何も選んでいないときのアイコン
pub const DEFAULT: &str = "a";

/// 選べるアイコン（id、タスクトレイに出す 32px の絵、ショートカットとタスクバーに使う .ico）。
/// 絵の元はファイルの先頭に書いた。設定の画面に出す絵は `app/public/app-icons/<id>.png`、
/// 名前は `app/src/settings.ts` の一覧にある
struct Choice {
    id: &'static str,
    png: &'static [u8],
    ico: &'static [u8],
}

const CHOICES: [Choice; 4] = [
    Choice {
        id: "a",
        png: include_bytes!("../icons/choices/a.png"),
        ico: include_bytes!("../icons/choices/a.ico"),
    },
    Choice {
        id: "b",
        png: include_bytes!("../icons/choices/b.png"),
        ico: include_bytes!("../icons/choices/b.ico"),
    },
    Choice {
        id: "c",
        png: include_bytes!("../icons/choices/c.png"),
        ico: include_bytes!("../icons/choices/c.ico"),
    },
    Choice {
        id: "d",
        png: include_bytes!("../icons/choices/d.png"),
        ico: include_bytes!("../icons/choices/d.ico"),
    },
];

/// id の選択肢。知らない id なら既定（A）
fn choice(id: &str) -> &'static Choice {
    CHOICES
        .iter()
        .find(|choice| choice.id == id)
        .or_else(|| CHOICES.iter().find(|choice| choice.id == DEFAULT))
        .expect("CHOICES に DEFAULT がない")
}

pub const TRAY_ID: &str = "nemu";

fn saved_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("app-icon.txt"))
}

/// いま選んでいるアイコンの id
pub fn current(app: &AppHandle) -> String {
    saved_path(app)
        .and_then(|path| fs::read_to_string(path).ok())
        .map(|text| text.trim().to_string())
        .filter(|id| CHOICES.iter().any(|choice| choice.id == id))
        .unwrap_or_else(|| DEFAULT.to_string())
}

/// id のアイコンの絵。知らない id なら既定（A）
pub fn image(id: &str) -> tauri::Result<Image<'static>> {
    Image::from_bytes(choice(id).png)
}

/// id のアイコンの .ico を書き出して、その場所を返す（ショートカットとタスクバーのボタンに使う）
fn ico_path(app: &AppHandle, id: &str) -> Option<PathBuf> {
    crate::shortcut_icon::write_ico(app, choice(id).id, choice(id).ico)
        .map_err(|error| eprintln!("アイコンのファイルを書けなかった: {error}"))
        .ok()
}

/// 起動したとき：ショートカットのアイコンを、いま選んでいるものにそろえる。
/// インストーラーは NEMU. を起動したあとにデスクトップのショートカットを作ることがあるので、少しあとにもう一度そろえる
pub fn setup(app: &AppHandle) {
    let Some(ico) = ico_path(app, &current(app)) else {
        return;
    };
    crate::shortcut_icon::sync_shortcuts(app, &ico);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(20));
        crate::shortcut_icon::sync_shortcuts(&app, &ico);
    });
}

/// ウィンドウ（設定のウィンドウ）のタスクバーのボタンとタイトルバーに、いまのアイコンを付ける
pub fn apply_to_window(window: &tauri::WebviewWindow) {
    let app = window.app_handle();
    if let Some(ico) = ico_path(app, &current(app)) {
        crate::shortcut_icon::set_window_icons(window, &ico);
    }
}

/// タスクトレイ、設定のウィンドウ、ショートカットに、id のアイコンを付ける
fn apply(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let icon = image(id)?;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        tray.set_icon(Some(icon.clone()))?;
    }
    let ico = ico_path(app, id);
    if let Some(window) = app.get_webview_window("settings") {
        window.set_icon(icon)?;
        if let Some(ico) = &ico {
            crate::shortcut_icon::set_window_icons(&window, ico);
        }
    }
    if let Some(ico) = &ico {
        crate::shortcut_icon::sync_shortcuts(app, ico);
    }
    Ok(())
}

#[tauri::command]
pub fn app_icon(app: AppHandle) -> String {
    current(&app)
}

/// 設定の画面でアイコンを選んだとき
#[tauri::command]
pub fn set_app_icon(app: AppHandle, id: &str) -> Result<(), String> {
    if !CHOICES.iter().any(|choice| choice.id == id) {
        return Err(format!("知らないアイコン：{id}"));
    }
    // 先に残してから付ける（ショートカットとウィンドウは、残した id を読んで付ける）
    let path = saved_path(&app).ok_or("設定フォルダが見つかりません")?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|error| error.to_string())?;
    }
    fs::write(path, id).map_err(|error| error.to_string())?;
    apply(&app, id).map_err(|error| error.to_string())
}
