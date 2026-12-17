//! よじ上る先（枠のあるもの）を探す：デスクトップのアイコン、アプリや Web の中のボタン・アイコン・ラベルなど。
//! ほかのウィンドウに隠れていない上の端だけを返す。
//! ウィンドウの中の木は `parts.rs` が地面といっしょに 1 回で読み、パーツごとにここの `check_frame` を呼ぶ。

use uiautomation::core::{UICacheRequest, UICondition};
use uiautomation::types::{ControlType, ElementMode, TreeScope, UIProperty};
use uiautomation::{UIAutomation, UIElement};

use crate::desk::Rect;
use crate::screen::Frame;
use super::err;

/// 枠として見る種類
const FRAME_KINDS: [(ControlType, &str); 12] = [
    (ControlType::Button, "button"),
    (ControlType::SplitButton, "button"),
    (ControlType::ListItem, "icon"),
    (ControlType::Hyperlink, "link"),
    (ControlType::Image, "image"),
    (ControlType::Text, "label"),
    (ControlType::TabItem, "tab"),
    (ControlType::MenuItem, "menuitem"),
    (ControlType::CheckBox, "checkbox"),
    (ControlType::RadioButton, "radio"),
    (ControlType::TreeItem, "item"),
    (ControlType::DataItem, "item"),
];
/// 1 つのウィンドウから見る枠の数
pub(super) const MAX_PER_WINDOW: usize = 300;
/// 枠の大きさ（画面の物理ピクセルを拡大率で割った値）。小さすぎる・大きすぎる（段落・パネル）ものは足場にしない
const MIN_WIDTH: f64 = 24.0;
const MAX_WIDTH: f64 = 520.0;
const MIN_HEIGHT: f64 = 14.0;
const MAX_HEIGHT: f64 = 260.0;

pub(super) fn hwnd(id: isize) -> windows::Win32::Foundation::HWND {
    windows::Win32::Foundation::HWND(id as _)
}

pub(super) fn rect_of(r: &uiautomation::types::Rect) -> Rect {
    Rect { left: r.get_left(), top: r.get_top(), right: r.get_right(), bottom: r.get_bottom() }
}

/// ウィンドウの中の木をまとめて読むためのキャッシュの要求。読むのは、たどるのに要る属性だけ
pub(super) fn cache_request(automation: &UIAutomation) -> Result<UICacheRequest, String> {
    let request = automation.create_cache_request().map_err(err)?;
    for property in [
        UIProperty::BoundingRectangle,
        UIProperty::ControlType,
        UIProperty::IsOffscreen,
        UIProperty::Name,
        UIProperty::IsScrollPatternAvailable,
    ] {
        request.add_property(property).map_err(err)?;
    }
    request.set_tree_scope(TreeScope::Subtree).map_err(err)?;
    let view: UICondition = automation.get_control_view_condition().map_err(err)?;
    request.set_tree_filter(view).map_err(err)?;
    request.set_element_mode(ElementMode::None).map_err(err)?;
    Ok(request)
}

/// 枠として見る種類なら、その名前（button、icon など）
pub(super) fn frame_kind(kind: ControlType) -> Option<&'static str> {
    FRAME_KINDS.iter().find(|(c, _)| *c == kind).map(|(_, n)| *n)
}

/// 枠の大きさと、上の端が見えているかを見て、よじ上る先にできるなら返す。
/// `clip` はそこまでのスクロールする場所を重ねた見えうる範囲、`front` は前にあるウィンドウの見えている枠
pub(super) fn check_frame(part: &UIElement, rect: Rect, clip: Rect, kind: &'static str, front: &[Rect], scale: f64) -> Option<Frame> {
    let w = f64::from(rect.right - rect.left) / scale;
    let h = f64::from(rect.bottom - rect.top) / scale;
    if !(MIN_WIDTH..=MAX_WIDTH).contains(&w) || !(MIN_HEIGHT..=MAX_HEIGHT).contains(&h) {
        return None;
    }
    // 上の端がウィンドウ（とスクロールする場所）の中にあり、前のウィンドウに隠れていないものだけ（その上に立つので）
    let top = rect.top;
    let visible = |x: i32| clip.contains(x, top + 1) && !front.iter().any(|f| f.contains(x, top - 1));
    let mid = (rect.left + rect.right) / 2;
    if !(visible(mid) && visible(rect.left + 4) && visible(rect.right - 4)) {
        return None;
    }
    let name = part.get_cached_name().unwrap_or_default();
    Some(Frame { left: rect.left, top, right: rect.right, bottom: rect.bottom, kind, name })
}

/// デスクトップのアイコンが並ぶウィンドウ（Progman か WorkerW の中の SHELLDLL_DefView → SysListView32）
pub(super) fn desktop_icons() -> Option<windows::Win32::Foundation::HWND> {
    use windows::core::w;
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowExW, IsWindowVisible};
    unsafe {
        let mut view = FindWindowExW(None, None, w!("Progman"), None)
            .and_then(|progman| FindWindowExW(Some(progman), None, w!("SHELLDLL_DefView"), None))
            .ok();
        // 壁紙のスライドショーなどのあとは、WorkerW の中に移っている
        let mut worker = None;
        while view.is_none() {
            let Ok(next) = FindWindowExW(None, worker, w!("WorkerW"), None) else { break };
            worker = Some(next);
            view = FindWindowExW(Some(next), None, w!("SHELLDLL_DefView"), None).ok();
        }
        let list = FindWindowExW(Some(view?), None, w!("SysListView32"), None).ok()?;
        IsWindowVisible(list).as_bool().then_some(list)
    }
}

/// ほぼ同じ上の端で横に重なっているもの（アイコンとその中の画像・文字など）は、いちばん広いものだけ残す
pub(super) fn dedup(mut all: Vec<Frame>) -> Vec<Frame> {
    all.sort_by_key(|f| std::cmp::Reverse(f.right - f.left));
    let mut kept: Vec<Frame> = Vec::new();
    for f in all {
        let same = kept.iter().any(|k| {
            (k.top - f.top).abs() <= 6 && f.left < k.right && k.left < f.right
        });
        if !same {
            kept.push(f);
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    /// 実機で、いま画面に見えている枠を数えて出す（`cargo test prints_frames -- --ignored --nocapture`）
    #[test]
    #[ignore]
    fn prints_frames() {
        let started = std::time::Instant::now();
        // NEMU. が動いていれば、アプリと同じようにそのウィンドウを飛ばす
        let own = crate::desk::windows()
            .into_iter()
            .find(|w| super::super::system::process_name(w.pid).eq_ignore_ascii_case("nemu.exe"))
            .map_or(0, |w| w.pid);
        let found = super::super::parts::find_frames(own, &[], 1.0).expect("枠を探せない");
        println!("{} 個（{:.2} 秒）", found.len(), started.elapsed().as_secs_f64());
        for f in found.iter().take(60) {
            println!("{:>8} 上 {:>5} 左 {:>5} 幅 {:>4} 高さ {:>4} {}", f.kind, f.top, f.left, f.right - f.left, f.bottom - f.top, f.name);
        }
    }
}
