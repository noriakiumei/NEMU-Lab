//! ウィンドウだけを撮る（画面の本当の画素で）

use super::err;

/// `f` のあいだだけ、このスレッドの座標を画面の本当の画素にする（Per-Monitor V2）。
/// 拡大率が 125% などのとき、そうしないとウィンドウの大きさが小さく返り、撮った画像の右と下が切れる
pub(super) fn in_pixels<T>(f: impl FnOnce() -> T) -> T {
    use windows::Win32::UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    let before = unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
    let result = f();
    if !before.is_invalid() {
        unsafe { SetThreadDpiAwarenessContext(before) };
    }
    result
}

/// ウィンドウだけを撮る（ほかのウィンドウの後ろにあっても）。画像と、画面での左上を返す（画面の本当の画素で）
pub(super) fn capture(hwnd: windows::Win32::Foundation::HWND) -> Result<(image::RgbImage, i32, i32), String> {
    in_pixels(|| capture_in_pixels(hwnd))
}

fn capture_in_pixels(hwnd: windows::Win32::Foundation::HWND) -> Result<(image::RgbImage, i32, i32), String> {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits, ReleaseDC, SelectObject,
        BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
    // ウィンドウの中身を、Chrome・ストアのアプリのように GPU で描くものも撮る
    const PW_RENDERFULLCONTENT: u32 = 2;
    let mut rect = RECT::default();
    unsafe { GetWindowRect(hwnd, &mut rect) }.map_err(err)?;
    let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
    if w <= 0 || h <= 0 {
        return Err("ウィンドウの大きさが 0（最小化している？）".into());
    }
    // 大きすぎるウィンドウ（ふつうの画面の何倍も）は撮らない。メモリを取りすぎないように
    const MAX_SIDE: i32 = 16_384;
    if w > MAX_SIDE || h > MAX_SIDE {
        return Err(format!("ウィンドウが大きすぎて撮れない（{w}×{h}）"));
    }
    let size = (w as usize).checked_mul(h as usize).and_then(|n| n.checked_mul(4)).ok_or("ウィンドウが大きすぎて撮れない")?;
    let mut bgra = vec![0u8; size];
    let printed = unsafe {
        // 作ったものは、途中で失敗しても全部片づける（Drop）
        struct Gdi {
            screen: windows::Win32::Graphics::Gdi::HDC,
            dc: windows::Win32::Graphics::Gdi::HDC,
            bitmap: windows::Win32::Graphics::Gdi::HBITMAP,
        }
        impl Drop for Gdi {
            fn drop(&mut self) {
                unsafe {
                    if !self.bitmap.is_invalid() {
                        let _ = DeleteObject(self.bitmap.into());
                    }
                    if !self.dc.is_invalid() {
                        let _ = DeleteDC(self.dc);
                    }
                    if !self.screen.is_invalid() {
                        ReleaseDC(None, self.screen);
                    }
                }
            }
        }
        let mut gdi = Gdi { screen: GetDC(None), dc: Default::default(), bitmap: Default::default() };
        if gdi.screen.is_invalid() {
            return Err("画面を撮る準備ができなかった（GetDC）".into());
        }
        gdi.dc = CreateCompatibleDC(Some(gdi.screen));
        if gdi.dc.is_invalid() {
            return Err("画面を撮る準備ができなかった（CreateCompatibleDC）".into());
        }
        gdi.bitmap = CreateCompatibleBitmap(gdi.screen, w, h);
        if gdi.bitmap.is_invalid() {
            return Err("画面を撮る準備ができなかった（CreateCompatibleBitmap）".into());
        }
        let (dc, bitmap) = (gdi.dc, gdi.bitmap);
        let old = SelectObject(dc, bitmap.into());
        let printed = PrintWindow(hwnd, dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                // マイナスで、上の行から並べる
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        SelectObject(dc, old);
        let lines = GetDIBits(dc, bitmap, 0, h as u32, Some(bgra.as_mut_ptr().cast()), &mut info, DIB_RGB_COLORS);
        drop(gdi);
        printed && lines == h
    };
    if !printed {
        return Err("ウィンドウの画像を撮れなかった".into());
    }
    let rgb: Vec<u8> = bgra.as_chunks::<4>().0.iter().flat_map(|p| [p[2], p[1], p[0]]).collect();
    let image = image::RgbImage::from_raw(w as u32, h as u32, rgb).ok_or("画像を作れなかった")?;
    // ウィンドウのまわりの見えない縁（大きさを変えるつまみ。撮ると黒い帯になる）を切り落とす
    let mut frame = RECT::default();
    let framed = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            (&mut frame as *mut RECT).cast(),
            std::mem::size_of::<RECT>() as u32,
        )
    }
    .is_ok();
    let Some((x, y, fw, fh)) = framed.then(|| visible_part(&rect, &frame)).flatten() else {
        return Ok((image, rect.left, rect.top));
    };
    let image = image::imageops::crop_imm(&image, x, y, fw, fh).to_image();
    Ok((image, rect.left + x as i32, rect.top + y as i32))
}

/// ウィンドウだけを撮って、JPEG にして返す（長いほうの辺が SHOT_MAX まで）。`area`（画面での左, 上, 右, 下）があれば、そこだけに切り取る。
/// ファイルには置かない
pub(crate) fn window_picture(hwnd: isize, area: Option<[i32; 4]>) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::RECT;
    let (image, left, top) = capture(windows::Win32::Foundation::HWND(hwnd as _))?;
    let (w, h) = image.dimensions();
    let image = match area {
        Some([l, t, r, b]) => {
            let outer = RECT { left, top, right: left + w as i32, bottom: top + h as i32 };
            let (x, y, w, h) = visible_part(&outer, &RECT { left: l, top: t, right: r, bottom: b }).ok_or("ページの場所が分からない")?;
            image::imageops::crop_imm(&image, x, y, w, h).to_image()
        }
        None => image,
    };
    let (w, h) = image.dimensions();
    let image = super::read::shrink(image, (f64::from(crate::screen::SHOT_MAX) / f64::from(w.max(h))).min(1.0));
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 75).encode_image(&image).map_err(err)?;
    Ok(jpeg)
}

/// `frame` が `outer` の中のどこか（`outer` の左上からの x, y と幅・高さ）。はみ出す・空なら None
fn visible_part(outer: &windows::Win32::Foundation::RECT, frame: &windows::Win32::Foundation::RECT) -> Option<(u32, u32, u32, u32)> {
    let left = frame.left.max(outer.left);
    let top = frame.top.max(outer.top);
    let right = frame.right.min(outer.right);
    let bottom = frame.bottom.min(outer.bottom);
    (right > left && bottom > top).then(|| {
        ((left - outer.left) as u32, (top - outer.top) as u32, (right - left) as u32, (bottom - top) as u32)
    })
}

#[cfg(test)]
mod tests {
    use windows::core::w;
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::DwmFlush;
    use windows::Win32::Graphics::Gdi::UpdateWindow;
    use windows::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, ShowWindow, SW_SHOWNOACTIVATE, WINDOW_EX_STYLE, WINDOW_STYLE, WS_EX_TOPMOST, WS_POPUP};

    /// 白い四角だけ・枠の色（Windows の設定で変わる。はじめは灰色）の四角だけのウィンドウ
    fn plain(style: u32, over: WINDOW_EX_STYLE) -> HWND {
        // SAFETY: Windows に元からある部品（STATIC）で、このスレッドのウィンドウを作るだけ
        unsafe {
            let hwnd = CreateWindowExW(over, w!("STATIC"), w!("作った例"), WINDOW_STYLE(WS_POPUP.0 | style), 40, 40, 300, 200, None, None, None, None).unwrap();
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = UpdateWindow(hwnd);
            hwnd
        }
    }

    /// 決定 095：重なったほかのウィンドウ・通知は、画像に写らない
    #[test]
    fn a_window_on_top_is_not_in_the_picture() {
        const WHITE: u32 = 6;
        const FRAME: u32 = 4;
        let below = plain(WHITE, WINDOW_EX_STYLE(0));
        let above = plain(FRAME, WS_EX_TOPMOST);
        // SAFETY: 描き終わるのを待つだけ
        let _ = unsafe { DwmFlush() };
        let bright = |jpeg: Vec<u8>| {
            let image = image::load_from_memory(&jpeg).unwrap().to_luma8();
            image.pixels().map(|p| u64::from(p.0[0])).sum::<u64>() / u64::from(image.width() * image.height())
        };
        let whole = super::window_picture(below.0 as isize, None).map(bright);
        let covering = super::window_picture(above.0 as isize, None).map(bright);
        let part = super::window_picture(below.0 as isize, Some([60, 60, 160, 110])).map(|jpeg| {
            let image = image::load_from_memory(&jpeg).unwrap();
            (image.width(), image.height())
        });
        let outside = super::window_picture(below.0 as isize, Some([5000, 5000, 5100, 5100]));
        // SAFETY: 上で作ったウィンドウを閉じる
        unsafe {
            let _ = DestroyWindow(above);
            let _ = DestroyWindow(below);
        }
        assert!(whole.unwrap() > 240, "下のウィンドウだけが写る");
        assert!(covering.unwrap() < 200, "上のウィンドウは、たしかに白くない");
        assert_eq!(part.unwrap(), (100, 50));
        assert!(outside.is_err());
    }
}
