//! 画像の座標だけで押すとき（`click_at`）、押す直前の画面が、見たときと同じかを確かめる（依頼文テスト04）

use image::RgbImage;

/// 押す点のまわりの、比べる範囲（中心からのピクセル）
const REACH: u32 = 20;
/// 色の差（0〜255）の平均がこれを超えたら、別のものになったとみなす
const CHANGED: f64 = 14.0;

/// `before` と `now` で、(x, y) のまわりがほぼ同じか。大きさが違う・範囲の外なら、同じとはいえない
pub(crate) fn same_around(before: &RgbImage, now: &RgbImage, x: f64, y: f64) -> bool {
    let (w, h) = before.dimensions();
    if now.dimensions() != (w, h) || !x.is_finite() || !y.is_finite() || x < 0.0 || y < 0.0 {
        return false;
    }
    let (cx, cy) = (x as u32, y as u32);
    if cx >= w || cy >= h {
        return false;
    }
    let (mut sum, mut count) = (0u64, 0u64);
    for py in cy.saturating_sub(REACH)..(cy + REACH + 1).min(h) {
        for px in cx.saturating_sub(REACH)..(cx + REACH + 1).min(w) {
            for (a, b) in before.get_pixel(px, py).0.iter().zip(now.get_pixel(px, py).0) {
                sum += u64::from(a.abs_diff(b));
                count += 1;
            }
        }
    }
    sum as f64 / count as f64 <= CHANGED
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    /// 灰色の画面の (50, 50) に、色つきのボタン（24×24）を置く
    fn page(button: Option<[u8; 3]>) -> RgbImage {
        RgbImage::from_fn(100, 100, |x, y| match button {
            Some(color) if (38..62).contains(&x) && (38..62).contains(&y) => Rgb(color),
            _ => Rgb([240, 240, 240]),
        })
    }

    #[test]
    fn same_when_nothing_changed_nearby() {
        let before = page(Some([30, 90, 200]));
        let mut now = before.clone();
        assert!(same_around(&before, &now, 50.0, 50.0));
        // 離れた場所の変化と、わずかな色の違いは見ない
        now.put_pixel(2, 2, Rgb([0, 0, 0]));
        now.put_pixel(50, 50, Rgb([40, 100, 210]));
        assert!(same_around(&before, &now, 50.0, 50.0));
    }

    #[test]
    fn different_when_button_gone_replaced_or_resized() {
        let before = page(Some([30, 90, 200]));
        assert!(!same_around(&before, &page(None), 50.0, 50.0));
        assert!(!same_around(&before, &page(Some([210, 40, 40])), 50.0, 50.0));
        assert!(!same_around(&before, &RgbImage::new(80, 100), 50.0, 50.0));
        assert!(!same_around(&before, &before, 100.0, 50.0));
        assert!(!same_around(&before, &before, f64::NAN, 50.0));
    }
}
