//! `Screen` の Windows の中身。読む・撮る・押す・開くのそれぞれは、このフォルダの別のファイルにある

mod act;
mod capture;
mod cursor;
mod frames;
mod grounds;
mod input;
mod open;
mod parts;
mod read;
pub(crate) mod song_window;
mod system;

use uiautomation::core::UICondition;
use uiautomation::types::{ControlType, Rect, UIProperty};
use uiautomation::variants::Variant;
use uiautomation::{UIAutomation, UIElement};

use crate::cdp::Cdp;
use crate::tab::Tab;
use crate::screen::{Item, Point, Window};
use system::{client, find_window, TopWindow};

pub(crate) use capture::window_picture;
pub(crate) use cursor::hide_current_cursor;
pub use act::click_anywhere;
pub use parts::{find_frames, find_grounds};
pub use system::fullscreen_app_running;
pub(crate) use system::open_page;
pub(in crate::screen) use system::loudness;
pub(crate) use system::process_name;
#[cfg(test)]
pub(in crate::screen) use system::{send_media_key, smtc_command};

/// AI に見せる要素の最大数（多すぎると読むのが遅く、AI に渡す文も長くなる）
const MAX_ITEMS: usize = 150;

/// 見せる種類と、AI に伝える名前
const KINDS: [(ControlType, &str); 13] = [
    (ControlType::Button, "button"),
    (ControlType::SplitButton, "button"),
    (ControlType::Hyperlink, "link"),
    (ControlType::Edit, "textbox"),
    (ControlType::Document, "textbox"),
    (ControlType::ComboBox, "combobox"),
    (ControlType::TabItem, "tab"),
    (ControlType::MenuItem, "menuitem"),
    (ControlType::ListItem, "listitem"),
    (ControlType::TreeItem, "treeitem"),
    (ControlType::DataItem, "item"),
    (ControlType::CheckBox, "checkbox"),
    (ControlType::RadioButton, "radio"),
];

pub struct Screen {
    automation: UIAutomation,
    /// NEMU. が開いた専用の Chrome のプロセス
    chrome_pid: u32,
    /// いま読んでいるウィンドウのプロセス
    pid: u32,
    window: UIElement,
    condition: UICondition,
    /// 「NEMU.」の仮想デスクトップに移したウィンドウを読む条件（見えていないことになるので、画面の外かを見ない）
    any_place: UICondition,
    /// ページの中身（Document）を探す条件
    document: UICondition,
    /// 裏で操作するときの「NEMU.」の仮想デスクトップ（`vdesk.rs`）。None なら使う人の画面のまま
    place: Option<crate::vdesk::Away>,
    /// 最後に読んだ要素（`Item::id` の順）
    last: Vec<(UIElement, Item)>,
    /// 最後に一覧にしたウィンドウ（`Window::id` の順）と、そのハンドル・プロセス
    listed: Vec<(TopWindow, Window)>,
    /// 専用の Chrome への DevTools Protocol の接続
    cdp: Option<Cdp>,
    /// ウィンドウを選んだか（はじめは何も選んでいない。AI が `list_windows` で選ぶ）
    chosen: bool,
    /// スタートと検索は別のウィンドウなので、この間だけ前面に出た方を読み直す。
    launcher: bool,
    /// 最後に撮ったウィンドウの画像の、画面での左上と縮めた割合（画像の座標 ÷ 割合 ＋ 左上 ＝ 画面の座標）
    shot_frame: Option<(i32, i32, f64)>,
    /// 最後に `see` で撮った画像（押す直前に、変わっていないかを比べる）
    shot: Option<image::RgbImage>,
    /// 最後に読んだときのウィンドウのタイトル。専用の Chrome でタブが変わっていたら、読んだ場所を押さない
    read_title: String,
    /// いま操作している、ふだんの Chrome のタブ（あれば、ウィンドウではなくこのタブを読む・操作する）
    tab: Option<Tab>,
    /// 最後に一覧にした、ふだんの Chrome のタブ（`Window::id` と、タブの id。None は「新しいタブを開く」）
    tab_choices: Vec<(usize, Option<i64>)>,
    /// このスレッドの COM の初期化。UI Automation のものを全部手放してから片づけるので、いちばん最後に置く
    _com: Com,
}

/// COM を初期化し、なくなるときに片づける（CoInitializeEx と CoUninitialize を1回ずつ）
struct Com;

impl Com {
    fn new() -> Result<Self, String> {
        use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        // uiautomation の UIAutomation::new と同じ形。すでに同じ形で初期化済み（S_FALSE）でも、片づけは1回いる
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok().map_err(err)?;
        Ok(Com)
    }
}

impl Drop for Com {
    fn drop(&mut self) {
        unsafe { windows::Win32::System::Com::CoUninitialize() };
    }
}

impl Screen {
    /// まだどのウィンドウも選んでいない状態で始める
    pub fn new() -> Result<Self, String> {
        let com = Com::new()?;
        let automation = client()?;
        let window = automation.get_root_element().map_err(err)?;
        let onscreen = automation
            .create_property_condition(UIProperty::IsOffscreen, Variant::from(false), None)
            .map_err(err)?;
        let mut kinds: Option<UICondition> = None;
        for (kind, _) in KINDS {
            let one = automation
                .create_property_condition(UIProperty::ControlType, Variant::from(kind as i32), None)
                .map_err(err)?;
            kinds = Some(match kinds {
                Some(all) => automation.create_or_condition(all, one).map_err(err)?,
                None => one,
            });
        }
        let kinds = kinds.expect("KINDS は空でない");
        let any_place = automation.create_and_condition(kinds.clone(), automation.create_true_condition().map_err(err)?).map_err(err)?;
        let condition = automation.create_and_condition(onscreen, kinds).map_err(err)?;
        let document = automation
            .create_property_condition(UIProperty::ControlType, Variant::from(ControlType::Document as i32), None)
            .map_err(err)?;
        Ok(Self {
            _com: com,
            automation,
            chrome_pid: 0,
            pid: 0,
            window,
            condition,
            any_place,
            document,
            place: None,
            last: Vec::new(),
            listed: Vec::new(),
            cdp: None,
            chosen: false,
            launcher: false,
            shot_frame: None,
            shot: None,
            read_title: String::new(),
            tab: None,
            tab_choices: Vec::new(),
        })
    }

    /// NEMU. が開いた専用の Chrome（`pid`）を覚える
    pub fn set_chrome(&mut self, pid: u32) {
        self.chrome_pid = pid;
    }

    /// 裏で操作するか（`ai/act.rs` の `behind`）。裏なら、選んだウィンドウを「NEMU.」の仮想デスクトップに移して操作する
    /// （外部監査 差2）。裏でなくなったら（全身で本物のマウスを使う）、移したウィンドウを使う人の画面に戻す
    pub fn go_away(&mut self, on: bool) {
        if on {
            if self.place.is_none() {
                self.place = crate::vdesk::Away::begin();
            }
            // 使う人がいま前に出しているウィンドウを覚えておく（移したあとに前に戻すため。いま選んでいるウィンドウは除く）
            let chosen = if self.chosen { self.hwnd().map(|h| h.0 as isize).unwrap_or(0) } else { 0 };
            if let Some(place) = self.place.as_mut() {
                place.note_front(chosen);
            }
            self.take_window();
        } else if let Some(place) = self.place.as_mut() {
            place.bring_back();
        }
    }

    /// 「代わりにやる」：移したウィンドウを使う人の画面に戻して、いま選んでいるウィンドウを前に出す
    pub fn hand_over(&mut self) {
        self.go_away(false);
        if self.chosen {
            let _ = self.front();
        }
    }

    /// いま選んでいるウィンドウを「NEMU.」の仮想デスクトップに移す（裏で操作していて、まだ移していなければ）。
    /// スタートメニューは Windows のものなので移さない
    fn take_window(&mut self) {
        if !self.chosen || self.launcher {
            return;
        }
        let Ok(hwnd) = self.hwnd() else { return };
        if let Some(place) = self.place.as_mut() {
            place.take(hwnd.0 as isize);
        }
    }

    /// いま選んでいるウィンドウを、「NEMU.」の仮想デスクトップに移しているか
    fn away(&self) -> bool {
        match (self.place.as_ref(), self.hwnd()) {
            (Some(place), Ok(hwnd)) => place.has(hwnd.0 as isize),
            _ => false,
        }
    }

    /// 実機の実験（`vdesk.rs` の probe_away）用
    #[cfg(test)]
    pub fn away_for_probe(&self) -> bool {
        self.away()
    }

    /// 実機の実験用：最後に前を戻したときの様子
    #[cfg(test)]
    pub fn front_note_for_probe(&self) -> String {
        self.place.as_ref().map(|p| p.last_front.clone()).unwrap_or_default()
    }

    /// 「NEMU.」の仮想デスクトップに移したウィンドウ（ハンドルの数値）
    fn moved(&self) -> Vec<isize> {
        self.place.as_ref().map(|p| p.windows()).unwrap_or_default()
    }

    /// 専用の Chrome をもう開いたか
    pub fn has_chrome(&self) -> bool {
        self.chrome_pid != 0
    }

    /// これから専用の Chrome を読む・操作する
    pub fn use_chrome(&mut self) -> Result<(), String> {
        if self.tab.take().is_some() {
            // ふだんの Chrome のタブから戻ってきたら、作業中の画面も専用の Chrome を流す
            if let Some(cdp) = &self.cdp {
                crate::preview::use_cdp(cdp.another());
            }
        }
        self.window = find_window(&self.automation, self.chrome_pid, &self.moved())?;
        self.pid = self.chrome_pid;
        self.chosen = true;
        self.launcher = false;
        self.last.clear();
        self.take_window();
        Ok(())
    }

    /// いま選んでいるアプリが音を出しているか（0.6 秒測る）。音を出すアプリでなければ（音のセッションがなければ）None
    pub fn sound(&self) -> Option<bool> {
        if let Some(tab) = &self.tab {
            return tab.sound();
        }
        if !self.chosen {
            return None;
        }
        loudness(self.pid, 6).map(|v| v > 0.001)
    }

    /// 専用の Chrome を DevTools Protocol で動かせるようにする
    pub fn use_cdp(&mut self, cdp: Cdp) {
        self.cdp = Some(cdp);
    }

    /// いま読んでいるのが、NEMU. が開いた専用の Chrome か
    pub fn on_nemu_chrome(&self) -> bool {
        self.tab.is_none() && self.pid == self.chrome_pid
    }

    /// いま読んでいるのが、Chrome のページか（専用の Chrome か、ふだんの Chrome のタブ）
    pub fn on_browser(&self) -> bool {
        self.tab.is_some() || self.on_nemu_chrome()
    }

    /// ウィンドウのタイトル（Chrome なら、ふつうはページのタイトル）
    pub fn title(&self) -> String {
        if let Some(tab) = &self.tab {
            return tab.title();
        }
        if !self.chosen {
            return String::new();
        }
        self.window.get_name().unwrap_or_default()
    }

    /// いま読んでいるアプリの名前（chrome.exe など）
    pub fn app_name(&self) -> String {
        if self.tab.is_some() {
            return "chrome.exe".into();
        }
        process_name(self.pid)
    }

    /// パターンで押したときに、相手にフォーカスを移す設定か（probe で確かめる用。読めなければ None）
    #[cfg(test)]
    pub fn auto_set_focus(&self) -> Option<bool> {
        use windows::core::Interface;
        use windows::Win32::UI::Accessibility::IUIAutomation2;
        let newer = self.automation.as_ref().cast::<IUIAutomation2>().ok()?;
        unsafe { newer.AutoSetFocus() }.ok().map(|on| on.as_bool())
    }

    /// いまのウィンドウのハンドル
    fn hwnd(&self) -> Result<windows::Win32::Foundation::HWND, String> {
        let handle = self.window.get_native_window_handle().map_err(err)?;
        if handle.is_invalid() {
            return Err("ウィンドウのハンドルがない".into());
        }
        Ok(handle.into())
    }
}

fn inside(frame: &Rect, rect: &Rect) -> bool {
    let c = center(rect);
    c.x >= frame.get_left() && c.x < frame.get_right() && c.y >= frame.get_top() && c.y < frame.get_bottom()
}

fn center(rect: &Rect) -> Point {
    Point {
        x: rect.get_left() + rect.get_width() / 2,
        y: rect.get_top() + rect.get_height() / 2,
    }
}

fn clip(text: &str, max: usize) -> String {
    let mut out: String = text.chars().take(max).collect();
    if text.chars().count() > max {
        out.push('…');
    }
    out
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
