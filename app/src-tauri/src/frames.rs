//! よじ上る先（枠のあるもの）を、体（フロントエンド）に渡す。探すのは `screen::find_frames`

use tauri::{AppHandle, WebviewWindow};

/// 枠のあるもの（NEMU. のウィンドウの左上からの CSS ピクセル）
#[derive(Debug, Clone, serde::Serialize)]
pub struct FrameCss {
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub kind: &'static str,
    /// 名前（ボタンの文字・アイコンの名前など。ないときは空）
    pub name: String,
}

/// 画面に見えている、よじ上れそうな枠（デスクトップのアイコン、アプリや Web の中のボタン・アイコン・ラベルなど）。
/// 設定画面の「触らせないアプリ」に入れたアプリの中は見ない
#[tauri::command]
pub async fn find_frames(app: AppHandle, window: WebviewWindow) -> Result<Vec<FrameCss>, String> {
    let pos = window.inner_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let blocked = crate::confirm::blocked_apps(&app);
    let own = std::process::id();
    let found = tauri::async_runtime::spawn_blocking(move || crate::screen::find_frames(own, &blocked, scale))
        .await
        .map_err(|e| e.to_string())??;
    let css = |v: i32, origin: i32| f64::from(v - origin) / scale;
    Ok(found
        .into_iter()
        .map(|f| FrameCss {
            left: css(f.left, pos.x),
            top: css(f.top, pos.y),
            right: css(f.right, pos.x),
            bottom: css(f.bottom, pos.y),
            kind: f.kind,
            name: f.name,
        })
        .collect())
}

/// 地面認識モード（#332）の、ウィンドウの中の地面（NEMU. のウィンドウの左上からの CSS ピクセル）。
/// 形は腰かけるふち（`ledges::Ledge`、フロントエンドの `Ledge`）と同じで、種類と名前と入っているウィンドウを足したもの
#[derive(Debug, Clone, serde::Serialize)]
pub struct GroundCss {
    /// 地面を見分ける番号。ウィンドウが動いても変わらない（ウィンドウのハンドルと、ウィンドウの中の位置と種類から作る）
    pub id: f64,
    pub window: f64,
    pub kind: &'static str,
    pub name: String,
    pub left: f64,
    pub right: f64,
    pub y: f64,
    pub bottom: f64,
    pub open: Vec<[f64; 2]>,
}

/// ウィンドウが動いても変わらない、地面の番号。ウィンドウのハンドルを 65536 倍し、種類とウィンドウの中の位置（4 ピクセルずつ）から作った 16 ビットを足す。
/// ウィンドウのふち（`Ledge` の id はハンドルそのもの）とは重ならない（下の 16 ビットが 0 にならないようにする）
pub fn ground_id(window: isize, kind: &str, offset: (i32, i32)) -> f64 {
    let mut h: u32 = 2166136261;
    for b in kind.bytes().chain((offset.0 / 4).to_le_bytes()).chain((offset.1 / 4).to_le_bytes()) {
        h = (h ^ u32::from(b)).wrapping_mul(16777619);
    }
    let low = (h & 0xffff).max(1);
    (window as f64) * 65536.0 + f64::from(low)
}

/// ウィンドウの中の地面（地面認識モードのときにフロントエンドが呼ぶ）。設定画面の「触らせないアプリ」に入れたアプリの中は見ない
#[tauri::command]
pub async fn find_grounds(app: AppHandle, window: WebviewWindow) -> Result<Vec<GroundCss>, String> {
    let pos = window.inner_position().map_err(|e| e.to_string())?;
    let scale = window.scale_factor().map_err(|e| e.to_string())?;
    let blocked = crate::confirm::blocked_apps(&app);
    let own = std::process::id();
    let found = tauri::async_runtime::spawn_blocking(move || crate::screen::find_grounds(own, &blocked, scale))
        .await
        .map_err(|e| e.to_string())??;
    let css = |v: i32, origin: i32| f64::from(v - origin) / scale;
    Ok(found
        .into_iter()
        .map(|g| GroundCss {
            id: ground_id(g.window, g.kind, g.offset),
            window: g.window as f64,
            kind: g.kind,
            name: g.name,
            left: css(g.left, pos.x),
            right: css(g.right, pos.x),
            y: css(g.top, pos.y),
            bottom: css(g.bottom, pos.y),
            open: g.open.iter().map(|&(a, b)| [css(a, pos.x), css(b, pos.x)]).collect(),
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::ground_id;

    #[test]
    fn ground_id_stays_when_the_window_moves_and_differs_from_the_edge() {
        let a = ground_id(1234, "toolbar", (0, 40));
        assert_eq!(a, ground_id(1234, "toolbar", (1, 41)));
        assert_ne!(a, ground_id(1234, "tabs", (0, 40)));
        assert_ne!(a, 1234.0 * 65536.0);
        assert!(a > 1234.0 * 65536.0 && a < 1235.0 * 65536.0);
    }
}
