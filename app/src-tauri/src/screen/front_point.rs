//! 見えている枠から、ウィンドウを前に出すために押す点を選ぶ。

use crate::desk::Rect;
use crate::perform::Point;

/// 前にある枠で隠れた部分を差し引く。
pub(super) fn visible_regions(rect: Rect, fronts: &[Rect]) -> Vec<Rect> {
    if rect.is_empty() {
        return Vec::new();
    }
    let mut visible = vec![rect];
    for front in fronts {
        let mut remaining = Vec::new();
        for rect in visible {
            let hit = rect.intersect(front);
            if hit.is_empty() {
                remaining.push(rect);
                continue;
            }
            remaining.extend([
                Rect { bottom: hit.top, ..rect },
                Rect { top: hit.bottom, ..rect },
                Rect { top: hit.top, bottom: hit.bottom, right: hit.left, ..rect },
                Rect { top: hit.top, bottom: hit.bottom, left: hit.right, ..rect },
            ].into_iter().filter(|r| !r.is_empty()));
        }
        visible = remaining;
        if visible.is_empty() {
            break;
        }
    }
    visible
}

/// 一部がほかのウィンドウに隠れているときだけ、モニター上に見える点を返す。
/// タイトルバーを優先し、各領域では境目から余裕のあるところを選ぶ。
pub(super) fn choose(rect: Rect, title_bar: Option<Rect>, fronts: &[Rect], monitors: &[Rect]) -> Option<Point> {
    let on_screen: Vec<_> = monitors.iter().map(|m| m.intersect(&rect)).filter(|r| !r.is_empty()).collect();
    if !on_screen.iter().any(|r| fronts.iter().any(|f| !r.intersect(f).is_empty())) {
        return None;
    }
    let visible: Vec<_> = on_screen.into_iter().flat_map(|r| visible_regions(r, fronts)).collect();
    let title = title_bar.into_iter().flat_map(|bar| visible.iter().map(move |r| r.intersect(&bar)));
    safest_center(title).or_else(|| safest_center(visible.iter().copied()))
}

fn safest_center(rects: impl Iterator<Item = Rect>) -> Option<Point> {
    let rect = rects.filter(|r| !r.is_empty()).max_by_key(|r| {
        let width = r.right - r.left;
        let height = r.bottom - r.top;
        (width.min(height), i64::from(width) * i64::from(height))
    })?;
    Some(Point { x: rect.left + (rect.right - rect.left) / 2, y: rect.top + (rect.bottom - rect.top) / 2 })
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(left: i32, top: i32, right: i32, bottom: i32) -> Rect {
        Rect { left, top, right, bottom }
    }

    const WINDOW: Rect = rect(0, 0, 100, 100);
    const TITLE: Rect = rect(0, 0, 100, 10);
    const MONITOR: Rect = rect(0, 0, 200, 200);

    #[test]
    fn prefers_the_visible_title_bar_to_larger_content() {
        assert_eq!(choose(WINDOW, Some(TITLE), &[rect(20, 0, 100, 20)], &[MONITOR]), Some(Point { x: 10, y: 5 }));
    }

    #[test]
    fn chooses_a_point_inside_the_visible_content_when_the_title_bar_is_covered() {
        let fronts = [rect(0, 0, 100, 10), rect(0, 10, 20, 100), rect(80, 10, 100, 100)];
        assert_eq!(choose(WINDOW, Some(TITLE), &fronts, &[MONITOR]), Some(Point { x: 50, y: 55 }));
    }

    #[test]
    fn skips_uncovered_or_fully_covered_windows() {
        assert_eq!(choose(WINDOW, Some(TITLE), &[rect(100, 0, 200, 100)], &[MONITOR]), None);
        assert_eq!(choose(WINDOW, Some(TITLE), &[rect(0, 0, 50, 100), rect(50, 0, 100, 100)], &[MONITOR]), None);
    }

    #[test]
    fn ignores_off_screen_regions_and_keeps_points_on_the_monitor() {
        let window = rect(-100, -100, 100, 60);
        assert_eq!(choose(window, None, &[rect(-100, -100, 0, 60)], &[MONITOR]), None);
        assert_eq!(choose(window, None, &[rect(0, 0, 100, 50)], &[MONITOR]), Some(Point { x: 50, y: 55 }));
    }

    #[test]
    fn can_use_a_single_visible_pixel_on_a_secondary_monitor() {
        let monitor = rect(-100, 0, 0, 100);
        let fronts = [rect(-100, 0, -1, 100), rect(-1, 0, 0, 99)];
        assert_eq!(choose(monitor, None, &fronts, &[monitor]), Some(Point { x: -1, y: 99 }));
    }
}
