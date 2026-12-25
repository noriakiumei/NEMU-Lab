//! 曲を流しているウィンドウを見つけて、その画像を撮る（「見て覚える」、`dances/watch.rs`）

use super::capture::capture;
use super::system::top_windows_with;

/// 題名に `needle` をふくむ、見えているウィンドウ（NEMU. のものは除く）。ブラウザーは、いま開いているタブの名前が題名になる
pub(crate) fn titled(needle: &str) -> Option<isize> {
    let own = std::process::id();
    top_windows_with(&[]).into_iter().find(|w| !w.minimized && w.pid != own && w.title.contains(needle)).map(|w| w.hwnd.0 as isize)
}

/// そのウィンドウの題名が、いまも `needle` をふくむか（タブを替えた・閉じたら false）
pub(crate) fn still_titled(hwnd: isize, needle: &str) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowTextW, IsIconic, IsWindowVisible};
    let hwnd = HWND(hwnd as *mut std::ffi::c_void);
    let mut buffer = [0u16; 512];
    // SAFETY: 閉じたウィンドウの番号を渡しても、0 や false が返るだけ
    let (shown, length) = unsafe { (IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool(), GetWindowTextW(hwnd, &mut buffer)) };
    shown && String::from_utf16_lossy(&buffer[..length.max(0) as usize]).contains(needle)
}

/// ウィンドウを撮って、長いほうの辺を `side` までに縮めた JPEG にする
pub(crate) fn shot(hwnd: isize, side: u32) -> Result<Vec<u8>, String> {
    let (image, _, _) = capture(windows::Win32::Foundation::HWND(hwnd as *mut std::ffi::c_void))?;
    let (w, h) = image.dimensions();
    let scale = (f64::from(side) / f64::from(w.max(h))).min(1.0);
    // 速さを優先して、いちばん近い点を取るだけにする（1 秒に十数枚撮る）
    let image = if scale < 1.0 {
        let (nw, nh) = ((f64::from(w) * scale).round() as u32, (f64::from(h) * scale).round() as u32);
        image::imageops::resize(&image, nw.max(1), nh.max(1), image::imageops::FilterType::Nearest)
    } else {
        image
    };
    let mut jpeg = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 80).encode_image(&image).map_err(|e| e.to_string())?;
    Ok(jpeg)
}
