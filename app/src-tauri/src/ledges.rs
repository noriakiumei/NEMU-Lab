//! NEMU. が腰かけられるウィンドウの上のふち（`sit`）。デスクトップに出ているウィンドウの上の端を、
//! NEMU. のウィンドウの左上からの CSS ピクセルにしてフロントエンドに返す（`app/src/actor/sit.ts` の `Ledge`）。
//! 前にあるウィンドウに隠れている部分は `open` から除く（そこには腰かけない）。ウィンドウの一覧は `desk.rs`。

use tauri::WebviewWindow;

use crate::desk::{self, DeskWindow};

/// ウィンドウの上のふち
#[derive(serde::Serialize, Debug, Clone, PartialEq)]
pub struct Ledge {
    /// ウィンドウを見分ける番号（ウィンドウのハンドル）。0 より大きい
    id: f64,
    left: f64,
    right: f64,
    y: f64,
    /// ウィンドウの下の端（影をウィンドウの面に落とすのに使う）
    bottom: f64,
    /// ほかのウィンドウ（タスクバー・最前面のものもふくむ）に隠れていない部分（[左, 右] の並び）
    open: Vec<[f64; 2]>,
}

/// これより短いところには腰かけない（物理ピクセル。隠れた残りのすき間を入れないため）
const MIN_SPAN: i32 = 24;

/// `all`（画面の地図。前にあるものから順に）のうち、腰かけられるウィンドウの上のふちを、`origin`（NEMU. のウィンドウの左上、
/// 物理ピクセル）からの CSS ピクセルにする。`scale` は拡大率、`own` は NEMU. のプロセス（自分のウィンドウには腰かけない。
/// 体のウィンドウは数えず、チャットと設定のウィンドウは、後ろのふちを隠すものとして数える）。
/// タスクバーには腰かけない（床としてフロントエンドが持っている）が、その裏に隠れたふちは除く
pub fn ledges_of(all: &[DeskWindow], own: u32, origin: (i32, i32), scale: f64) -> Vec<Ledge> {
    let css = |v: i32, o: i32| f64::from(v - o) / scale;
    let shown: Vec<&DeskWindow> = all.iter().filter(|w| !w.minimized && !w.body).collect();
    shown
        .iter()
        .enumerate()
        .filter(|(_, w)| !w.taskbar && w.pid != own)
        .map(|(i, w)| {
            let r = w.rect;
            let fronts: Vec<desk::Rect> = shown[..i].iter().map(|f| f.rect).collect();
            let open = desk::open_spans(r.left, r.right, r.top, &fronts, MIN_SPAN);
            Ledge {
                id: w.hwnd as f64,
                left: css(r.left, origin.0),
                right: css(r.right, origin.0),
                y: css(r.top, origin.1),
                bottom: css(r.bottom, origin.1),
                open: open.into_iter().map(|(a, b)| [css(a, origin.0), css(b, origin.0)]).collect(),
            }
        })
        .collect()
}

/// 腰かけられるウィンドウの上のふち（フロントエンドから呼ぶコマンド）。前にあるウィンドウから順に。
/// 調べられないとき（Windows でない）は空。ふだんは `desk` の知らせで届くので、これは起動したときと念のための聞き直し用。
/// ウィンドウを数えるのに少し時間がかかるので、メインのスレッドを止めないよう async にする
#[tauri::command]
pub async fn window_ledges(window: WebviewWindow) -> Vec<Ledge> {
    let (Ok(pos), Ok(scale)) = (window.inner_position(), window.scale_factor()) else {
        return Vec::new();
    };
    ledges_of(&desk::windows(), std::process::id(), (pos.x, pos.y), scale)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desk::Rect;

    fn win(hwnd: isize, left: i32, top: i32, right: i32, bottom: i32) -> DeskWindow {
        DeskWindow {
            hwnd,
            pid: 1,
            title: "w".into(),
            rect: Rect { left, top, right, bottom },
            minimized: false,
            topmost: false,
            taskbar: false,
            body: false,
        }
    }

    #[test]
    fn converts_to_css_pixels_from_the_window() {
        let got = ledges_of(&[win(7, 300, 500, 900, 800)], 0, (100, 0), 2.0);
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].id, got[0].left, got[0].right, got[0].y), (7.0, 100.0, 400.0, 250.0));
        assert_eq!(got[0].bottom, 400.0);
        assert_eq!(got[0].open, vec![[100.0, 400.0]]);
    }

    #[test]
    fn front_window_hides_part_of_the_edge() {
        let got = ledges_of(&[win(1, 500, 300, 700, 900), win(2, 200, 400, 1000, 800)], 0, (0, 0), 1.0);
        assert_eq!(got[1].open, vec![[200.0, 500.0], [700.0, 1000.0]]);
    }

    #[test]
    fn front_window_below_the_edge_hides_nothing() {
        let got = ledges_of(&[win(1, 500, 600, 700, 900), win(2, 200, 400, 1000, 800)], 0, (0, 0), 1.0);
        assert_eq!(got[1].open, vec![[200.0, 1000.0]]);
    }

    #[test]
    fn short_leftovers_are_dropped() {
        let got = ledges_of(&[win(1, 210, 300, 990, 900), win(2, 200, 400, 1000, 800)], 0, (0, 0), 1.0);
        assert!(got[1].open.is_empty());
    }

    #[test]
    fn taskbar_hides_edges_but_is_not_a_ledge() {
        let mut bar = win(1, 0, 1000, 1920, 1080);
        bar.taskbar = true;
        let got = ledges_of(&[bar, win(2, 200, 1040, 800, 1400)], 0, (0, 0), 1.0);
        assert_eq!(got.len(), 1);
        assert!(got[0].open.is_empty());
    }

    #[test]
    fn nemu_body_and_minimized_windows_are_skipped() {
        let mut mine = win(1, 0, 0, 1920, 1080);
        mine.pid = 42;
        mine.body = true;
        let mut small = win(2, 0, 0, 1920, 1080);
        small.minimized = true;
        let got = ledges_of(&[mine, small, win(3, 200, 400, 800, 900)], 42, (0, 0), 1.0);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].open, vec![[200.0, 800.0]]);
    }

    #[test]
    fn nemu_settings_window_hides_edges_but_is_not_a_ledge() {
        let mut settings = win(1, 300, 300, 600, 900);
        settings.pid = 42;
        let got = ledges_of(&[settings, win(2, 200, 400, 800, 900)], 42, (0, 0), 1.0);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].open, vec![[200.0, 300.0], [600.0, 800.0]]);
    }
}
