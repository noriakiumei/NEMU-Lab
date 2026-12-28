//! `Screen` のうち、選んだウィンドウを読む・撮るところ

use uiautomation::UIElement;
use uiautomation::patterns::UIValuePattern;
use uiautomation::types::{ControlType, Rect, TreeScope};
use tauri::Manager;
use windows::Win32::Foundation::{HWND, POINT};

use crate::desk::{self, Rect as DeskRect};
use crate::screen::front_point;
use crate::screen::{Item, Point};
use super::capture::{capture, in_pixels};
use super::system::{child_windows, find_window, restore, root_at};
use super::{center, clip, err, inside, KINDS, MAX_ITEMS, Screen};

impl Screen {
    /// 画面に見えている、押せるもの・入れられるものを読む。
    /// 1つも読めなければ、少し待ってもう一度読む（Chrome・Discord などの Chromium のアプリは、
    /// UI Automation で最初に聞かれてから中身を出しはじめる）
    pub fn read(&mut self) -> Result<Vec<Item>, String> {
        // ページが画面のどこに見えているかを測ってから読む（体が向かう場所・押す場所がずれないように）
        let view = self.tab_view();
        if let Some(tab) = self.tab.as_mut() {
            tab.set_view(view);
            return tab.read();
        }
        let items = self.read_once()?;
        if !items.is_empty() {
            return Ok(items);
        }
        std::thread::sleep(std::time::Duration::from_millis(700));
        self.read_once()
    }

    fn read_once(&mut self) -> Result<Vec<Item>, String> {
        if !self.chosen {
            return Err("まだウィンドウを選んでいない。list_windows で一覧を見て、read_screen の window に番号を入れる".into());
        }
        // タブを開いたあとなどで、ウィンドウが入れ替わっていることがある
        if self.window.get_bounding_rectangle().is_err() {
            self.window = find_window(&self.automation, self.pid, &self.moved())?;
            self.take_window();
        }
        let frame = self.window.get_bounding_rectangle().map_err(err)?;
        // ページの中身の範囲（Chrome では、最初の Document がいまのタブのページ）
        let page = self
            .on_nemu_chrome()
            .then(|| self.page_rect())
            .flatten();
        let found = self.parts()?;
        let mut last = Vec::new();
        for element in found {
            if last.len() >= MAX_ITEMS {
                break;
            }
            let Ok(rect) = element.get_bounding_rectangle() else {
                continue;
            };
            if rect.get_width() <= 0 || rect.get_height() <= 0 || !inside(&frame, &rect) {
                continue;
            }
            let Ok(control) = element.get_control_type() else {
                continue;
            };
            // Chrome のページ（Document）そのものは、入れられるものとして見せない
            if control == ControlType::Document && self.on_nemu_chrome() {
                continue;
            }
            let kind = KINDS
                .iter()
                .find(|(k, _)| *k == control)
                .map_or("other", |(_, name)| name);
            let name = clip(element.get_name().unwrap_or_default().trim(), 80);
            let value = (kind == "textbox" || kind == "combobox")
                .then(|| element.get_pattern::<UIValuePattern>().ok())
                .flatten()
                .and_then(|p| p.get_value().ok())
                .map(|v| clip(&v, 120));
            // 名前も値もないものは、AI が選べないので見せない
            if name.is_empty() && value.as_deref().unwrap_or("").is_empty() && kind != "textbox" {
                continue;
            }
            let item = Item {
                id: last.len() + 1,
                kind,
                name,
                value,
                at: center(&rect),
                in_page: page.as_ref().is_some_and(|p| inside(p, &rect)),
            };
            last.push((element, item));
        }
        let items = last.iter().map(|(_, item)| item.clone()).collect();
        self.last = last;
        self.read_title = self.title();
        Ok(items)
    }

    /// いまのウィンドウの中の、押せるもの・入れられるもの（`KINDS`）。
    /// 「NEMU.」の仮想デスクトップに移したウィンドウでは、画面の外かを見ず、子のウィンドウ（文字欄など）からも集める
    /// （実機の実験で、移すと子のウィンドウがトップのウィンドウの中身の一覧から抜けた）
    pub(super) fn parts(&self) -> Result<Vec<UIElement>, String> {
        if !self.away() {
            return self.window.find_all(TreeScope::Descendants, &self.condition).map_err(err);
        }
        let mut found = self.window.find_all(TreeScope::Descendants, &self.any_place).map_err(err)?;
        let mut seen: std::collections::HashSet<Vec<i32>> = found.iter().filter_map(|e| e.get_runtime_id().ok()).collect();
        for child in child_windows(self.hwnd()?) {
            let Ok(element) = self.automation.element_from_handle(child.into()) else { continue };
            let Ok(inside) = element.find_all(TreeScope::Subtree, &self.any_place) else { continue };
            for part in inside {
                if part.get_runtime_id().is_ok_and(|id| seen.insert(id)) {
                    found.push(part);
                }
            }
        }
        Ok(found)
    }

    /// 読んだときと同じタブか。ちがえば（使う人がタブを替えたなど）、読んだ場所はもう別のものなので押さない
    pub(super) fn same_tab(&self) -> Result<String, String> {
        let title = self.title();
        if title != self.read_title {
            return Err(format!("タブが変わった（いまは「{title}」）ので、押さなかった。read_screen で読み直して"));
        }
        Ok(title)
    }

    /// `id` のものが、いまどこにあるか（読んだあとに動いていたら、新しい場所）
    pub fn locate(&self, id: usize) -> Result<Item, String> {
        if let Some(tab) = &self.tab {
            return tab.locate(id);
        }
        let (element, item) = self.element(id)?;
        let rect = element
            .get_bounding_rectangle()
            .map_err(|_| "画面が変わって、それはもうない。read_screen で画面を読み直して")?;
        // 「NEMU.」の仮想デスクトップに移したウィンドウは、全部が画面の外ということになるので見ない
        if rect.get_width() <= 0 || (!self.away() && element.is_offscreen().unwrap_or(true)) {
            return Err("それは画面の外にある。read_screen で画面を読み直して".into());
        }
        Ok(Item {
            at: center(&rect),
            ..item.clone()
        })
    }

    /// ふだんの Chrome（ログインしたまま）でダウンロードする（#391）。`url` がなければ、選んでいるタブのページを落とす
    pub fn download(&mut self, url: Option<&str>) -> Result<String, String> {
        match self.tab.as_ref() {
            Some(tab) => tab.download(url),
            None if url.is_some() && crate::extension::connected() => crate::tab::download(url, None),
            None => Err("download は、ふだんの Chrome のタブを read_screen で選んでから使う（NEMU. 専用の Chrome は、リンクを押せば NEMU. のダウンロードのフォルダに入る）".into()),
        }
    }

    /// いまのウィンドウの画像を撮って、JPEG にして返す（長いほうの辺が SHOT_MAX まで）。幅・高さも返す。
    /// ほかのウィンドウの後ろにあっても、そのウィンドウだけを撮る（PrintWindow）。最小化していたら元の大きさに戻す
    pub fn see(&mut self) -> Result<(Vec<u8>, u32, u32), String> {
        if let Some(tab) = self.tab.as_mut() {
            return tab.see();
        }
        if !self.chosen {
            return Err("まだウィンドウを選んでいない。list_windows で一覧を見て、read_screen の window に番号を入れる".into());
        }
        let hwnd = self.hwnd()?;
        if restore(hwnd) {
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
        let (image, left, top) = capture(hwnd)?;
        let (w, h) = image.dimensions();
        let scale = (f64::from(crate::screen::SHOT_MAX) / f64::from(w.max(h))).min(1.0);
        let image = shrink(image, scale);
        let mut jpeg = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 75)
            .encode_image(&image)
            .map_err(err)?;
        self.shot_frame = Some((left, top, scale));
        let (w, h) = image.dimensions();
        self.shot = Some(image);
        Ok((jpeg, w, h))
    }

    /// 最後に `see` で撮った画像の座標（x, y）に、いまも同じものがあるか。ウィンドウが動いた・画面が変わったなら Err（押さない）。
    /// Chrome のタブは、押すときにタブのほうで確かめるので見ない
    pub fn check_shot(&self, x: f64, y: f64) -> Result<(), String> {
        const CHANGED: &str = "押す前に画面が変わったので、押さなかった。see で見直して";
        if self.tab.is_some() {
            return Ok(());
        }
        let (Some((left, top, scale)), Some(before)) = (self.shot_frame, self.shot.as_ref()) else {
            return Err(CHANGED.into());
        };
        let (now, now_left, now_top) = capture(self.hwnd()?)?;
        if (now_left, now_top) != (left, top) {
            return Err(CHANGED.into());
        }
        let now = shrink(now, scale);
        if crate::screen::patch::same_around(before, &now, x, y) {
            Ok(())
        } else {
            Err(CHANGED.into())
        }
    }

    /// 最後に `see` で撮った画像の座標（x, y）が、画面のどこか
    pub fn shot_point(&self, x: f64, y: f64) -> Result<Point, String> {
        if let Some(tab) = &self.tab {
            return tab.shot_point(x, y);
        }
        let (left, top, scale) = self.shot_frame.ok_or("先に see でウィンドウの画像を見て、その画像の座標を入れる")?;
        Ok(Point {
            x: left + (x / scale).round() as i32,
            y: top + (y / scale).round() as i32,
        })
    }

    pub(super) fn element(&self, id: usize) -> Result<&(UIElement, Item), String> {
        self.last
            .iter()
            .find(|(_, item)| item.id == id)
            .ok_or_else(|| "その番号はない。read_screen で画面を読み直して".to_string())
    }

    /// Chrome のページの範囲（画面の物理ピクセル）
    /// いま操作している、ふだんの Chrome のタブが使う人の画面に見えているか。見えていなければ true。
    /// 見えていない（後ろのタブ・最小化・ほかのウィンドウに隠れている）ときは、NEMU. は体を動かさずに裏で操作する
    /// （見えないところへ歩いていって、ほかのウィンドウの上で押すしぐさをしないように）
    pub fn out_of_sight(&mut self) -> bool {
        if self.tab.is_none() {
            return false;
        }
        let view = self.tab_view();
        if let Some(tab) = self.tab.as_mut() {
            tab.set_view(view);
        }
        view.is_none()
    }

    /// 全身で動いて押す・打つ前に、いま選んでいるウィンドウ（ふだんの Chrome のタブ以外）を使う人の画面の前に出す。
    /// 最小化していれば元の大きさに戻す。後ろにあるウィンドウへ歩いていって、手前のウィンドウの上で押すしぐさをしないように
    /// （人も、後ろのウィンドウは前に出してから押す）。ふだんの Chrome のタブは `out_of_sight` で裏で操作する
    pub fn bring_up(&mut self) {
        if self.tab.is_some() || !self.chosen || self.launcher {
            return;
        }
        let Ok(hwnd) = self.hwnd() else { return };
        if restore(hwnd) {
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
        if self.front().is_ok() {
            // 前に出たウィンドウが描き終わるのを少し待つ（押す場所を測り直すので）
            std::thread::sleep(std::time::Duration::from_millis(150));
        }
    }

    /// 一部が隠れている選択先を前に出すために、押せる点を探す。
    pub fn bring_up_point(&self, app: &tauri::AppHandle) -> Option<(isize, Point)> {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

        if self.tab.is_some() || !self.chosen || self.launcher {
            return None;
        }
        let hwnd = self.hwnd().ok()?;
        if hwnd == unsafe { GetForegroundWindow() } {
            return None;
        }
        let monitors: Vec<_> = app.get_webview_window("main")?.available_monitors().ok()?
            .iter()
            .map(|monitor| {
                let rect = crate::stage::rect_of(monitor);
                DeskRect { left: rect.x, top: rect.y, right: rect.x + rect.width, bottom: rect.y + rect.height }
            })
            .collect();
        in_pixels(|| {
            let raw = hwnd.0 as isize;
            let (rect, fronts) = window_and_fronts(raw, self.pid)?;
            front_point::choose(rect, title_bar(hwnd), &fronts, &monitors).map(|at| (raw, at))
        })
    }

    /// 押すまで、同じウィンドウの同じ点が見えているかを確かめる。
    pub fn check_bring_up_point(&self, hwnd: isize, at: Point) -> Result<(), String> {
        use windows::Win32::Graphics::Gdi::{MonitorFromPoint, MONITOR_DEFAULTTONULL};

        let shown = in_pixels(|| {
            let Some((rect, fronts)) = window_and_fronts(hwnd, self.pid) else { return false };
            let on_monitor = unsafe { MonitorFromPoint(POINT { x: at.x, y: at.y }, MONITOR_DEFAULTTONULL) };
            !on_monitor.is_invalid()
                && rect.contains(at.x, at.y)
                && !fronts.iter().any(|r| r.contains(at.x, at.y))
                && root_at(at.x, at.y).is_some_and(|root| root.0 as isize == hwnd || desk::is_body(root.0 as isize))
        });
        if shown {
            Ok(())
        } else {
            Err("前に出すウィンドウの、押す場所が見えなくなった".into())
        }
    }

    /// 指が届いたら、マウスの入力を送らずに選択先を前に出す。
    pub fn bring_up_at_touch(&self, hwnd: isize) -> Result<(), String> {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

        let target = HWND(hwnd as _);
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(target, Some(&mut pid)) };
        if pid != self.pid || pid == 0 {
            return Err("前に出すウィンドウがなくなった".into());
        }
        restore(target);
        if unsafe { GetForegroundWindow() } == target || crate::front::win::force_front(hwnd) {
            Ok(())
        } else {
            Err("ウィンドウを前に出せなかった".into())
        }
    }

    /// ふだんの Chrome のタブのページが、画面のどこに見えているか（物理ピクセル）。見えていなければ None。
    /// タブがそのウィンドウで選ばれていて、ウィンドウが最小化されておらず、ページの真ん中がほかのウィンドウに隠れていないときだけ
    fn tab_view(&self) -> Option<crate::tab::View> {
        use windows::Win32::UI::HiDpi::GetDpiForWindow;
        let tab = self.tab.as_ref()?;
        let info = crate::extension::call("tab", serde_json::json!({ "tabId": tab.id() })).ok()?;
        if info["active"].as_bool() != Some(true) {
            return None;
        }
        // Chrome のウィンドウのタイトルは「選んでいるタブのタイトル - Google Chrome」
        let title = info["title"].as_str().unwrap_or("").trim().to_string();
        if title.is_empty() {
            return None;
        }
        let window = super::system::top_windows_with(&[])
            .into_iter()
            .find(|w| !w.minimized && w.title.starts_with(&title) && super::system::process_name(w.pid).eq_ignore_ascii_case("chrome.exe"))?;
        let element = self.automation.element_from_handle(window.hwnd.into()).ok()?;
        let page = element
            .find_first(TreeScope::Descendants, &self.document)
            .ok()
            .and_then(|d| d.get_bounding_rectangle().ok())
            .filter(|r| r.get_width() > 0 && r.get_height() > 0)?;
        // ページの真ん中に、ほかのウィンドウが重なっていないか。数えないのは NEMU. の体のウィンドウだけ。
        // NEMU. の家・チャットのウィンドウも、ほかのアプリと同じに「隠している」と数える
        // （家の後ろの Chrome へ歩いていって、家の上で押すしぐさをしていた。12/12）
        let middle = uiautomation::types::Point::new(page.get_left() + page.get_width() / 2, page.get_top() + page.get_height() / 2);
        let owner = self.automation.element_from_point(middle).ok()?.get_process_id().ok()?;
        let body = root_at(middle.get_x(), middle.get_y()).is_some_and(|root| desk::is_body(root.0 as isize));
        if owner != window.pid && !body {
            return None;
        }
        let dpi = unsafe { GetDpiForWindow(window.hwnd) };
        Some(crate::tab::View {
            left: f64::from(page.get_left()),
            top: f64::from(page.get_top()),
            width: f64::from(page.get_width()),
            dip: if dpi == 0 { 1.0 } else { f64::from(dpi) / 96.0 },
        })
    }

    pub(super) fn page_rect(&self) -> Option<Rect> {
        self.window
            .find_first(TreeScope::Descendants, &self.document)
            .ok()
            .and_then(|d| d.get_bounding_rectangle().ok())
            .filter(|r| r.get_width() > 0 && r.get_height() > 0)
    }
}

fn window_and_fronts(hwnd: isize, pid: u32) -> Option<(DeskRect, Vec<DeskRect>)> {
    let mut fronts = Vec::new();
    for window in desk::windows().into_iter().filter(|w| !w.minimized && !w.body) {
        if window.hwnd == hwnd {
            return (window.pid == pid).then_some((window.rect, fronts));
        }
        fronts.push(window.rect);
    }
    None
}

fn title_bar(hwnd: HWND) -> Option<DeskRect> {
    use windows::Win32::UI::WindowsAndMessaging::{GetTitleBarInfo, TITLEBARINFO};

    // TITLEBARINFO の状態フラグ（STATE_SYSTEM_INVISIBLE と STATE_SYSTEM_OFFSCREEN）。
    const HIDDEN: u32 = 0x8000 | 0x10000;

    let mut info = TITLEBARINFO { cbSize: std::mem::size_of::<TITLEBARINFO>() as u32, ..Default::default() };
    unsafe { GetTitleBarInfo(hwnd, &mut info) }.ok()?;
    let rect = info.rcTitleBar;
    (info.rgstate[0] & HIDDEN == 0).then_some(DeskRect { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
}

/// 画像を scale 倍に縮める（1 以上なら、そのまま）
pub(super) fn shrink(image: image::RgbImage, scale: f64) -> image::RgbImage {
    if scale >= 1.0 {
        return image;
    }
    let (w, h) = image.dimensions();
    let (nw, nh) = ((f64::from(w) * scale).round() as u32, (f64::from(h) * scale).round() as u32);
    image::imageops::resize(&image, nw.max(1), nh.max(1), image::imageops::FilterType::Triangle)
}
