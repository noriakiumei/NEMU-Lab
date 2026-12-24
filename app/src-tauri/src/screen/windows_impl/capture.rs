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
