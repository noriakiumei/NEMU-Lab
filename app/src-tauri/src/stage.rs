//! 舞台：NEMU. のウィンドウをどこにどの大きさで出すか。
//! 決めた理由は `docs/decisions/004-window-shape.md`。

use std::time::Duration;

use tauri::{Emitter, Manager, Monitor, PhysicalPosition, PhysicalSize, WebviewWindow};

/// 環境変数 `NEMU_WINDOW=small` で、試作と同じ小さいウィンドウにする（形を比べるための切り替え）
fn small_window() -> bool {
    std::env::var("NEMU_WINDOW").is_ok_and(|v| v == "small")
}

/// ウィンドウを置く。ふだんはメインのモニターを（下の 1 ピクセルを除いて）覆い、その中で NEMU. を動かす。
/// ふだん別の画面にいる設定（`screens.rs`）で、別のモニターがあれば、そちらを覆う
pub fn place(window: &WebviewWindow) -> tauri::Result<()> {
    if crate::screens::away(window.app_handle()) && !small_window() {
        let monitors = window.available_monitors()?;
        if let Some(i) = primary_of(window, &monitors).and_then(|main| other_monitor(&rects_of(&monitors), main)) {
            return place_on(window, &monitors[i]);
        }
    }
    let Some(monitor) = window.primary_monitor()? else {
        return Ok(());
    };
    place_on(window, &monitor)
}

/// モニターの物理ピクセルの四角（左, 上, 幅, 高さ）
pub fn rect_of(monitor: &Monitor) -> Rect {
    let p = monitor.position();
    let s = monitor.size();
    Rect { x: p.x, y: p.y, width: s.width as i32, height: s.height as i32 }
}

/// 画面の四角（物理ピクセル。副モニターが左や上にあると x・y は負になる）
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    fn contains(&self, x: f64, y: f64) -> bool {
        x >= f64::from(self.x)
            && y >= f64::from(self.y)
            && x < f64::from(self.x) + f64::from(self.width)
            && y < f64::from(self.y) + f64::from(self.height)
    }
}

/// (x, y)（物理ピクセル）を含むモニターの番号。どれにも入らなければ `None`
pub fn monitor_at(monitors: &[Rect], x: f64, y: f64) -> Option<usize> {
    monitors.iter().position(|m| m.contains(x, y))
}

/// ウィンドウ（物理ピクセルの四角）のタイトルバーのまん中が、どれかのモニターに見えているか。
/// 見えていなければ、使う人はそのウィンドウを前に出しても見つけられない
pub fn title_visible(window: Rect, monitors: &[Rect]) -> bool {
    let x = f64::from(window.x) + f64::from(window.width) / 2.0;
    let y = f64::from(window.y) + 12.0;
    monitor_at(monitors, x, y).is_some()
}

/// monitor のまん中に置くときの左上（物理ピクセル）
pub fn centered_in(monitor: Rect, width: i32, height: i32) -> (i32, i32) {
    (
        monitor.x + (monitor.width - width).max(0) / 2,
        monitor.y + (monitor.height - height).max(0) / 2,
    )
}

/// ウィンドウの左上がどのモニターにもない（モニターを外した）か
pub fn lost_monitor(monitors: &[Rect], window_x: i32, window_y: i32) -> bool {
    // 左上の 1 ピクセル内側で見る（ぴったり境目のときに隣と取り違えない）
    monitor_at(monitors, f64::from(window_x) + 1.0, f64::from(window_y) + 1.0).is_none()
}

/// モニター monitor を覆うように置く（拡張ディスプレイへ移るときも、これを使う）
fn place_on(window: &WebviewWindow, monitor: &Monitor) -> tauri::Result<()> {
    if small_window() {
        // tauri.conf.json の大きさのまま、タスクバーの上の右の端に置く
        let size = window.outer_size()?;
        let area = monitor.work_area();
        window.set_position(PhysicalPosition::new(
            area.position.x + area.size.width as i32 - size.width as i32,
            area.position.y + area.size.height as i32 - size.height as i32,
        ))?;
    } else {
        // モニターをぴったり覆うと、Windows が「全画面のアプリが動いている」と見なして、通知のバナーを出さなくなる。
        // 下の 1 ピクセルだけ空けて、そう見なされないようにする（実測は docs/decisions/004-window-shape.md）
        // 表示倍率の違うモニターへ移るときは、先に動かして（Windows が倍率を合わせる）から、物理ピクセルで大きさを決める
        let size = monitor.size();
        window.set_position(*monitor.position())?;
        window.set_size(PhysicalSize::new(
            size.width,
            size.height.saturating_sub(1),
        ))?;
    }
    // マウスの位置を送る見張り（cursor.rs）に、ウィンドウの場所を聞き直させる
    crate::cursor::refresh();
    Ok(())
}

/// マウスのいる場所（いまのウィンドウの左上からの CSS ピクセル）
#[derive(serde::Serialize, Clone, Copy)]
pub struct CursorAt {
    x: f64,
    y: f64,
}

/// NEMU. をつかんだまま別のモニターでマウスを離したときに呼ぶ（#33）。
/// マウスのいるモニターがいまのウィンドウのモニターと違えば、ウィンドウをそのモニターへ移し、
/// 移った先でのマウスの位置（CSS ピクセル）を返す。移らなかったら `None`
#[tauri::command]
pub fn stage_follow_cursor(window: WebviewWindow) -> Option<CursorAt> {
    if small_window() {
        return None;
    }
    let cursor = window.cursor_position().ok()?;
    let monitors = window.available_monitors().ok()?;
    let rects: Vec<Rect> = monitors.iter().map(rect_of).collect();
    let target = monitor_at(&rects, cursor.x, cursor.y)?;
    let here = window.outer_position().ok()?;
    if monitor_at(&rects, f64::from(here.x) + 1.0, f64::from(here.y) + 1.0) == Some(target) {
        return None;
    }
    let monitor = &monitors[target];
    place_on(&window, monitor).ok()?;
    let r = rects[target];
    let scale = monitor.scale_factor();
    Some(CursorAt {
        x: (cursor.x - f64::from(r.x)) / scale,
        y: (cursor.y - f64::from(r.y)) / scale,
    })
}

/// here の横（dir が 1 なら右、-1 なら左）に、床つづきで歩いて行けるモニターの番号。
/// ふちが接していて、here の下の端から少し上（歩く高さ）が、となりのモニターの高さの中にあるもの
pub fn walkable_neighbor(monitors: &[Rect], here: usize, dir: i32) -> Option<usize> {
    let h = *monitors.get(here)?;
    let y = f64::from(h.y + h.height) - f64::from(h.height) * 0.1;
    let x = if dir > 0 { f64::from(h.x + h.width) + 1.0 } else { f64::from(h.x) - 1.0 };
    monitor_at(monitors, x, y).filter(|i| *i != here)
}

fn rects_of(monitors: &[Monitor]) -> Vec<Rect> {
    monitors.iter().map(rect_of).collect()
}

/// メインのモニターの番号
fn primary_of(window: &WebviewWindow, monitors: &[Monitor]) -> Option<usize> {
    let main = rect_of(&window.primary_monitor().ok()??);
    monitors.iter().position(|m| rect_of(m) == main)
}

/// メイン（main）でないモニターのうち、まん中どうしがいちばん近いもの
pub fn other_monitor(monitors: &[Rect], main: usize) -> Option<usize> {
    let center = |r: &Rect| (i64::from(r.x) * 2 + i64::from(r.width), i64::from(r.y) * 2 + i64::from(r.height));
    let (x, y) = center(monitors.get(main)?);
    (0..monitors.len()).filter(|i| *i != main).min_by_key(|i| {
        let (ox, oy) = center(&monitors[*i]);
        (ox - x).pow(2) + (oy - y).pow(2)
    })
}

/// メインのほかにモニターがあるか
pub fn has_other(window: &WebviewWindow) -> bool {
    let Ok(monitors) = window.available_monitors() else { return false };
    !small_window() && primary_of(window, &monitors).is_some_and(|main| other_monitor(&rects_of(&monitors), main).is_some())
}

/// モニター target へ移して、フロントエンドに知らせる。移したら true
fn move_to(window: &WebviewWindow, target: &Monitor) -> bool {
    if place_on(window, target).is_err() {
        return false;
    }
    let _ = window.emit_to(window.label(), "stage-moved", ());
    true
}

/// メインのモニターへ移る。もういれば false
pub fn go_to_primary(window: &WebviewWindow) -> bool {
    let Some((monitors, _, here)) = where_am_i(window) else { return false };
    primary_of(window, &monitors).is_some_and(|main| main != here && move_to(window, &monitors[main]))
}

/// メインにいるときの、移る先の別のモニター。もう別のモニターにいる・別のモニターがないなら None
fn other_from_here(window: &WebviewWindow) -> Option<Monitor> {
    let (mut monitors, rects, here) = where_am_i(window)?;
    if primary_of(window, &monitors) != Some(here) {
        return None;
    }
    Some(monitors.swap_remove(other_monitor(&rects, here)?))
}

/// いまメインにいて、移れる別のモニターがあるか
pub fn can_go_to_other(window: &WebviewWindow) -> bool {
    other_from_here(window).is_some()
}

/// メインにいたら、別のモニターへ移る。移したら true
pub fn go_to_other(window: &WebviewWindow) -> bool {
    other_from_here(window).is_some_and(|m| move_to(window, &m))
}

/// 自分から歩いて行ってよい、となりのモニター。ふだん別の画面にいる設定なら、メインへは自分から行かない
fn stroll_neighbor(window: &WebviewWindow, monitors: &[Monitor], rects: &[Rect], here: usize, dir: i32) -> Option<usize> {
    let to = walkable_neighbor(rects, here, dir)?;
    (!crate::screens::away(window.app_handle()) || primary_of(window, monitors) != Some(to)).then_some(to)
}

/// いまのウィンドウのモニターの一覧・四角・番号
fn where_am_i(window: &WebviewWindow) -> Option<(Vec<Monitor>, Vec<Rect>, usize)> {
    if small_window() {
        return None;
    }
    let monitors = window.available_monitors().ok()?;
    let rects: Vec<Rect> = monitors.iter().map(rect_of).collect();
    let at = window.outer_position().ok()?;
    let here = monitor_at(&rects, f64::from(at.x) + 1.0, f64::from(at.y) + 1.0)?;
    Some((monitors, rects, here))
}

/// 歩いて行けるとなりのモニターがあるか（左・右）
#[tauri::command]
pub fn stage_neighbors(window: WebviewWindow) -> (bool, bool) {
    let Some((monitors, rects, here)) = where_am_i(&window) else { return (false, false) };
    let ok = |dir| stroll_neighbor(&window, &monitors, &rects, here, dir).is_some();
    (ok(-1), ok(1))
}

/// 画面の端まで歩いた NEMU. を、となりのモニターへ移す（自分から歩いて行くとき。要望33）。移したら true
#[tauri::command]
pub fn stage_walk_over(window: WebviewWindow, dir: i32) -> bool {
    let Some((monitors, rects, here)) = where_am_i(&window) else { return false };
    stroll_neighbor(&window, &monitors, &rects, here, dir).is_some_and(|i| place_on(&window, &monitors[i]).is_ok())
}

/// 画面の場所 (x, y)（物理ピクセル）のあるモニターへ移る（AI の操作で、別の画面のものを押すとき。要望33）。移したら true
pub fn go_to_point(window: &WebviewWindow, x: i32, y: i32) -> bool {
    let Some((monitors, rects, here)) = where_am_i(window) else { return false };
    let Some(target) = monitor_at(&rects, f64::from(x), f64::from(y)).filter(|i| *i != here) else { return false };
    move_to(window, &monitors[target])
}

/// モニターを外したなどで、ウィンドウがどのモニターにも乗っていなくなったら、メインのモニターへ戻す。
/// モニターの並びが変わってメインにいたら、ふだん別の画面にいる設定なら、そちらへ移ってよいと体に知らせる。
/// 戻したらフロントエンドに `stage-moved` を送る（NEMU. は毎フレーム舞台の中に収まる）
pub fn watch_monitors(window: WebviewWindow) {
    if small_window() {
        return;
    }
    // つないだ・外した・メインを入れ替えたのを見つける
    let layout = |window: &WebviewWindow| {
        let main = window.primary_monitor().ok().flatten().map(|m| rect_of(&m));
        (window.available_monitors().map(|m| rects_of(&m)).unwrap_or_default(), main)
    };
    let mut before = layout(&window);
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
        let now = layout(&window);
        if now != before {
            before = now;
            crate::screens::ask_home(window.app_handle());
        }
        let (Ok(monitors), Ok(here)) = (window.available_monitors(), window.outer_position()) else {
            break; // ウィンドウが閉じられた
        };
        let rects: Vec<Rect> = monitors.iter().map(rect_of).collect();
        if rects.is_empty() || !lost_monitor(&rects, here.x, here.y) {
            continue;
        }
        if place(&window).is_ok() {
            let _ = window.emit_to(window.label(), "stage-moved", ());
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Rect = Rect { x: 0, y: 0, width: 1920, height: 1080 };
    /// メインの左にある副モニター（座標が負になる）
    const LEFT: Rect = Rect { x: -2560, y: -200, width: 2560, height: 1440 };
    /// メインの上にある副モニター
    const ABOVE: Rect = Rect { x: 0, y: -1080, width: 1920, height: 1080 };

    #[test]
    fn finds_the_monitor_under_the_cursor_with_negative_coordinates() {
        let monitors = [MAIN, LEFT, ABOVE];
        assert_eq!(monitor_at(&monitors, 100.0, 100.0), Some(0));
        assert_eq!(monitor_at(&monitors, -10.0, 500.0), Some(1));
        assert_eq!(monitor_at(&monitors, -2560.0, -200.0), Some(1));
        assert_eq!(monitor_at(&monitors, 500.0, -5.0), Some(2));
        // 境目は右・下のモニターに入る（四角は右・下の端を含まない）
        assert_eq!(monitor_at(&monitors, 0.0, 0.0), Some(0));
        // どこにもない場所（左のモニターの下の、何もないところ）
        assert_eq!(monitor_at(&monitors, -100.0, 1300.0), None);
    }

    #[test]
    fn walks_only_to_a_monitor_that_touches_at_floor_height() {
        // まん中・左（座標が負）・右（表示倍率が違って低い）・上
        let r = [
            Rect { x: 0, y: 0, width: 1920, height: 1080 },
            Rect { x: -1280, y: 200, width: 1280, height: 1024 },
            Rect { x: 1920, y: 0, width: 1280, height: 720 },
            Rect { x: 0, y: -1080, width: 1920, height: 1080 },
        ];
        assert_eq!(walkable_neighbor(&r, 0, -1), Some(1));
        assert_eq!(walkable_neighbor(&r, 1, 1), None); // 左の画面の床は、まん中の画面より下
        assert_eq!(walkable_neighbor(&r, 0, 1), None); // 右は床の高さに画面がない
        assert_eq!(walkable_neighbor(&r, 2, -1), Some(0));
        assert_eq!(walkable_neighbor(&r, 3, 1), None);
        assert_eq!(walkable_neighbor(&r, 9, 1), None);
    }

    #[test]
    fn picks_the_nearest_screen_that_is_not_the_main_one() {
        assert_eq!(other_monitor(&[MAIN], 0), None);
        assert_eq!(other_monitor(&[MAIN, LEFT], 0), Some(1));
        // メインが一覧の先頭でなくても、近いほうを選ぶ
        assert_eq!(other_monitor(&[LEFT, MAIN, ABOVE], 1), Some(2));
        assert_eq!(other_monitor(&[MAIN], 5), None);
    }

    #[test]
    fn settings_window_off_screen_is_noticed_and_recentred() {
        let chat = Rect { x: 100, y: 100, width: 420, height: 640 };
        assert!(title_visible(chat, &[MAIN]));
        // 外したモニター（左）に残っていた
        let lost = Rect { x: -2000, y: 100, width: 420, height: 640 };
        assert!(title_visible(lost, &[MAIN, LEFT]));
        assert!(!title_visible(lost, &[MAIN]));
        // タイトルバーだけ画面の上に出ていて、つかめない
        let above = Rect { x: 100, y: -50, width: 420, height: 640 };
        assert!(!title_visible(above, &[MAIN]));
        assert_eq!(centered_in(MAIN, 420, 640), (750, 220));
        assert_eq!(centered_in(LEFT, 420, 640), (-2560 + 1070, -200 + 400));
        // モニターより大きいときは左上にそろえる
        assert_eq!(centered_in(MAIN, 3000, 640), (0, 220));
    }

    #[test]
    fn notices_when_the_monitor_under_the_window_is_gone() {
        assert!(!lost_monitor(&[MAIN, LEFT], -2560, -200));
        // 左のモニターを外した
        assert!(lost_monitor(&[MAIN], -2560, -200));
        assert!(!lost_monitor(&[MAIN], 0, 0));
    }
}

/// フロントエンドに返す舞台の情報
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StageInfo {
    /// 床（タスクバーの上の端）の高さ。ウィンドウの上からの CSS ピクセル。
    /// 分からないときは `None`（フロントエンドはウィンドウの下の端を床にする）
    floor_y: Option<f64>,
}

/// 床（タスクバーの上の端）の高さ。ウィンドウの上からの CSS ピクセル
fn floor_y(window: &WebviewWindow) -> tauri::Result<Option<f64>> {
    let Some(monitor) = window.current_monitor()? else {
        return Ok(None);
    };
    let area = monitor.work_area();
    let bottom = area.position.y + area.size.height as i32;
    let top = window.inner_position()?.y;
    Ok(Some(f64::from(bottom - top) / window.scale_factor()?))
}

/// 舞台の情報を返す（フロントエンドから呼ぶコマンド）
#[tauri::command]
pub fn stage_info(window: WebviewWindow) -> StageInfo {
    StageInfo {
        floor_y: floor_y(&window).unwrap_or(None),
    }
}
