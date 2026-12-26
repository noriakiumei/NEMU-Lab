//! 曲を流しているウィンドウを見つけて、その画像を撮る（「見て覚える」、`dances/watch.rs`）

use super::capture::capture;
use super::system::top_windows_with;

/// 見てよいアプリ（ブラウザー）。ほかのアプリのウィンドウは、題名が合っても撮らない
const BROWSERS: [&str; 7] = ["chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc"];

/// ウィンドウの題名が、その曲のものか：題名が曲名で始まる（ブラウザーは、いま開いているタブの名前が題名のはじめに来る）。
/// はじめの「(3) 」のような知らせの数は飛ばす。曲名のあとは、区切り（空白・記号）か終わり
pub(crate) fn names(title: &str, needle: &str) -> bool {
    let title = title.trim_start();
    let title = match title.strip_prefix('(').and_then(|rest| rest.split_once(')')) {
        Some((count, rest)) if !count.is_empty() && count.chars().all(|c| c.is_ascii_digit() || c == '+') => rest.trim_start(),
        _ => title,
    };
    !needle.is_empty() && title.strip_prefix(needle).is_some_and(|rest| rest.chars().next().is_none_or(|c| !c.is_alphanumeric()))
}

fn browser(pid: u32) -> bool {
    let name = super::system::process_name(pid).to_lowercase();
    let name = name.trim_end_matches(".exe");
    BROWSERS.contains(&name)
}

/// その曲を流している、見えているブラウザーのウィンドウ
pub(crate) fn titled(needle: &str) -> Option<isize> {
    top_windows_with(&[]).into_iter().find(|w| !w.minimized && names(&w.title, needle) && browser(w.pid)).map(|w| w.hwnd.0 as isize)
}

/// そのウィンドウの題名が、いまもその曲のものか（タブを替えた・閉じたら false）
pub(crate) fn still_titled(hwnd: isize, needle: &str) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowTextW, IsIconic, IsWindowVisible};
    let hwnd = HWND(hwnd as *mut std::ffi::c_void);
    let mut buffer = [0u16; 512];
    // SAFETY: 閉じたウィンドウの番号を渡しても、0 や false が返るだけ
    let (shown, length) = unsafe { (IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool(), GetWindowTextW(hwnd, &mut buffer)) };
    shown && names(&String::from_utf16_lossy(&buffer[..length.max(0) as usize]), needle)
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

#[cfg(test)]
mod tests {
    use super::names;

    #[test]
    fn only_a_window_whose_title_starts_with_the_song_is_watched() {
        assert!(names("あの曲 踊ってみた - YouTube - Google Chrome", "あの曲 踊ってみた"));
        assert!(names("(3) あの曲 踊ってみた - YouTube", "あの曲 踊ってみた"), "知らせの数は飛ばす");
        assert!(names("Love", "Love"));
        assert!(!names("受信トレイ - I Love You - メール", "Love"), "途中に入っているだけ");
        assert!(!names("Lovely day - YouTube", "Love"), "言葉の途中で切れている");
        assert!(!names("(仮) あの曲", "あの曲"));
        assert!(!names("なにか", ""));
    }
}
