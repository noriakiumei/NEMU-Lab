//! `Screen` のうち、押す・打つ・キー・スクロールするところ（本物のマウス・キーボードを使うやり方もふくむ）

use enigo::{Axis, Button, Coordinate, Direction, Enigo, Key, Keyboard, Mouse, Settings};
use uiautomation::patterns::{UIScrollPattern, UIValuePattern};
use uiautomation::types::{ControlType, ScrollAmount, TreeScope, UIProperty};
use uiautomation::variants::Variant;

use crate::screen::{Done, Point, Wheel};
use super::capture::in_pixels;
use super::cursor::HiddenClickCursor;
use super::input::{invoke, post_click, post_enter, post_key, post_text, replaceable};
use super::system::{process_name, send_media_key, smtc_command};
use super::{center, err, Screen};

impl Screen {
    /// `id` のものを、本物のマウスを使わずに押す
    pub fn press(&mut self, id: usize) -> Result<Done, String> {
        if let Some(tab) = &self.tab {
            return tab.press(id);
        }
        let item = self.locate(id)?;
        if item.in_page && self.on_nemu_chrome() {
            if let Some((x, y)) = self.css_point(item.at) {
                let title = self.same_tab()?;
                if let Some(cdp) = self.cdp.as_mut() {
                    cdp.click(&title, x, y)?;
                    return Ok(Done::Quietly);
                }
            }
        }
        let (element, _) = self.element(id)?;
        Ok(if invoke(element) { Done::Quietly } else { Done::NeedsMouse })
    }

    /// `at` を本物のマウスで左クリックする。押す前に、その点がいまのウィンドウ（か NEMU.）の上かを確かめる。マウスは元の場所に戻す
    pub fn click_with_mouse(&self, at: Point) -> Result<(), String> {
        if let Some(tab) = &self.tab {
            return tab.click_at(at, crate::screen::ClickKind::Left).map(|_| ());
        }
        self.click_with_mouse_as(at, crate::screen::ClickKind::Left)
    }

    /// 画面の `at` を、本物のマウスを使わずに押す（そのウィンドウにクリックの知らせを直接送る。ほかのウィンドウの後ろにあっても届く）。
    /// 知らせを受け取らないアプリもある
    pub fn click_quietly(&mut self, at: Point, kind: crate::screen::ClickKind) -> Result<Done, String> {
        if let Some(tab) = &self.tab {
            return tab.click_at(at, kind);
        }
        let hwnd = self.hwnd()?;
        self.last.clear();
        // その点にボタンなどの部品があれば、UI Automation のパターンで押す。
        // ストアのアプリ（電卓など）は、クリックの知らせを送っても受け取らないため（実機で確かめた）
        if kind == crate::screen::ClickKind::Left && self.press_part_at(at) {
            return Ok(Done::Quietly);
        }
        Ok(if post_click(hwnd, at, kind) { Done::Quietly } else { Done::NeedsMouse })
    }

    /// 画面の `at` にある、いまのウィンドウの中のボタン・リンク・項目などを、パターンで押す。押せたら true。
    /// 画面のいちばん手前ではなく、いまのウィンドウの部品から探すので、ほかのウィンドウに隠れていても押せる
    fn press_part_at(&self, at: Point) -> bool {
        const PRESSABLE: [ControlType; 10] = [
            ControlType::Button,
            ControlType::SplitButton,
            ControlType::Hyperlink,
            ControlType::TabItem,
            ControlType::MenuItem,
            ControlType::ListItem,
            ControlType::TreeItem,
            ControlType::DataItem,
            ControlType::CheckBox,
            ControlType::RadioButton,
        ];
        let Ok(parts) = in_pixels(|| self.parts()) else {
            return false;
        };
        // `at` が入る部品のうち、いちばん小さいもの（一覧の項目の中のボタンなら、ボタンのほう）
        let part = in_pixels(|| {
            parts
                .into_iter()
                .filter(|e| e.get_control_type().is_ok_and(|c| PRESSABLE.contains(&c)))
                .filter_map(|e| {
                    let r = e.get_bounding_rectangle().ok()?;
                    let inside = at.x >= r.get_left() && at.x < r.get_right() && at.y >= r.get_top() && at.y < r.get_bottom();
                    inside.then(|| (i64::from(r.get_width()) * i64::from(r.get_height()), e))
                })
                .min_by_key(|(area, _)| *area)
        });
        part.is_some_and(|(_, e)| invoke(&e))
    }

    /// 画面の `at` を本物のマウスで押す（ダブルクリック・右クリックも）。押す前に、その点がいまのウィンドウの上かを確かめる
    pub fn click_with_mouse_as(&self, at: Point, kind: crate::screen::ClickKind) -> Result<(), String> {
        if let Some(tab) = &self.tab {
            return tab.click_at(at, kind).map(|_| ());
        }
        self.front()?;
        self.click_on_owner(at, kind, self.pid)
    }

    pub(super) fn click_on_owner(&self, at: Point, kind: crate::screen::ClickKind, pid: u32) -> Result<(), String> {
        in_pixels(|| {
            self.check_owner(at, pid)?;
            mouse_click(at, kind)
        })
    }

    /// いまのウィンドウのフォーカスのあるところに、文字を入れる（画面の一覧に出ない入れるところ用。`click_at` で押したあとに使う）。
    /// `real` が false なら文字の知らせを送り、true なら前に出して本物のキーボードで打つ。`submit` なら最後に Enter
    pub fn type_here(&mut self, text: &str, submit: bool, real: bool) -> Result<Done, String> {
        if let Some(tab) = &self.tab {
            return tab.type_here(text, submit);
        }
        use crate::screen::keys::BaseKey;
        if !self.chosen {
            return Err("まだウィンドウを選んでいない。list_windows で選んでから入れる".into());
        }
        self.last.clear();
        if real {
            self.front()?;
            let mut input = Enigo::new(&Settings::default()).map_err(err)?;
            input.text(text).map_err(err)?;
            if submit {
                input.key(Key::Return, Direction::Click).map_err(err)?;
            }
            return Ok(Done::Quietly);
        }
        let typed = text.chars().all(|c| post_key(&self.window, BaseKey::Char(c)));
        let entered = !submit || post_key(&self.window, BaseKey::Named(0x0D));
        Ok(if typed && entered { Done::Quietly } else { Done::NeedsMouse })
    }

    /// `id` のもの（入れられるもの）に、本物のキーボードを使わずに文字を入れる（Enter は押さない。押すのは `submit`）。
    /// Chrome のページの中は DevTools Protocol で、ほかは UI Automation（ValuePattern。日本語入力の状態に左右されず、
    /// クリップボードも使わない。決定 007）で入れる
    pub fn type_into(&mut self, id: usize, text: &str) -> Result<Done, String> {
        if let Some(tab) = &self.tab {
            return tab.type_into(id, text);
        }
        let item = self.locate(id)?;
        if item.in_page && self.on_nemu_chrome() {
            if let Some((x, y)) = self.css_point(item.at) {
                let title = self.same_tab()?;
                if let Some(cdp) = self.cdp.as_mut() {
                    cdp.click(&title, x, y)?;
                    cdp.replace_text(&title, text)?;
                    return Ok(Done::Quietly);
                }
            }
        }
        let (element, _) = self.element(id)?;
        let Ok(pattern) = element.get_pattern::<UIValuePattern>() else {
            return Ok(Done::NeedsMouse);
        };
        // SetValue は入っている文をまるごと置きかえる。空か、短い1行（検索欄・宛先など）のときだけ使う。
        // メモ帳の本文のような長い文・複数行の文は、消すと戻せないので、カーソルの位置に文字の知らせで足す
        let current = pattern.get_value().unwrap_or_default();
        if replaceable(&current) {
            let set = pattern.set_value(text).and_then(|_| pattern.get_value()).is_ok_and(|v| v == text);
            return Ok(if set { Done::Quietly } else { Done::NeedsMouse });
        }
        Ok(if post_text(&self.automation, element, text) { Done::Added } else { Done::NeedsMouse })
    }

    /// 前面の入力欄へ Unicode のキーイベントを送り、長い文や複数行は追記する。
    pub fn type_with_keyboard(&self, id: usize, text: &str) -> Result<bool, String> {
        if let Some(tab) = &self.tab {
            return tab.type_into(id, text).map(|done| done == Done::Added);
        }
        self.locate(id)?;
        self.front()?;
        let (element, _) = self.element(id)?;
        element.set_focus().map_err(err)?;
        let replace = element.get_pattern::<UIValuePattern>().ok()
            .and_then(|pattern| pattern.get_value().ok())
            .is_some_and(|current| replaceable(&current));
        let mut input = Enigo::new(&Settings::default()).map_err(err)?;
        if replace {
            input.key(Key::Control, Direction::Press).map_err(err)?;
            let selected = input.key(Key::Unicode('a'), Direction::Click);
            let released = input.key(Key::Control, Direction::Release);
            selected.and(released).map_err(err)?;
        }
        input.text(text).map_err(err)?;
        Ok(!replace)
    }

    /// 入れた文字を送る（Enter）。`id` は文字を入れたもの、`text` は入れた文字。
    /// Chrome のアドレスバーなら、その URL を開くか検索する。ページの中なら Enter を送る。
    /// ほかのアプリでは、そのもののウィンドウに Enter のキーの知らせを送る
    pub fn submit(&mut self, id: usize, text: &str) -> Result<Done, String> {
        if let Some(tab) = &self.tab {
            return tab.submit(id, text);
        }
        let item = self.locate(id)?;
        if self.on_nemu_chrome() {
            let title = self.title();
            if let Some(cdp) = self.cdp.as_mut() {
                if item.in_page {
                    cdp.enter(&title)?;
                } else {
                    cdp.open(&title, text)?;
                }
                return Ok(Done::Quietly);
            }
        }
        let (element, _) = self.element(id)?;
        Ok(if post_enter(&self.automation, element) { Done::Quietly } else { Done::NeedsMouse })
    }

    /// 本物のキーボードで Enter を押す（いまのウィンドウを前に出して）
    pub fn press_enter_with_keyboard(&self) -> Result<(), String> {
        if let Some(tab) = &self.tab {
            return tab.press_key(&crate::screen::parse_key("enter")?).map(|_| ());
        }
        self.front()?;
        let mut input = Enigo::new(&Settings::default()).map_err(err)?;
        input.key(Key::Return, Direction::Click).map_err(err)
    }

    /// キーを押す（`press_key`）。メディアキー（再生・次の曲・音量）は、どのウィンドウにも向けずに押す。
    /// ほかのキーは、`real` が false なら、いまのウィンドウのフォーカスのあるところにキーの知らせを送る
    /// （Ctrl などとの組み合わせは送れないので `NeedsMouse`）。true なら、ウィンドウを前に出して本物のキーボードで押す
    pub fn press_key(&mut self, spec: &crate::screen::KeySpec, real: bool) -> Result<Done, String> {
        use crate::screen::keys::BaseKey;
        let input = || Enigo::new(&Settings::default()).map_err(err);
        if let BaseKey::Media(vk) = spec.key {
            // まず、選んでいるアプリ（選んでいなければ、いま再生しているアプリ）に、Windows の再生コントロール（SMTC）で頼む。
            // 対応していないアプリと音量のキーは、本物のメディアキーと同じ知らせを送る（キーボードのキーを押したのと同じ）
            let app = if self.chosen { process_name(self.pid) } else { String::new() };
            if smtc_command(vk, &app).unwrap_or(false) {
                return Ok(Done::Quietly);
            }
            return send_media_key(vk).map(|_| Done::Quietly);
        }
        if let Some(tab) = &self.tab {
            return tab.press_key(spec);
        }
        if !self.chosen {
            return Err("まだウィンドウを選んでいない。list_windows で選んでから押す".into());
        }
        if !real {
            if spec.has_modifiers() {
                return Ok(Done::NeedsMouse);
            }
            return Ok(if post_key(&self.window, spec.key) { Done::Quietly } else { Done::NeedsMouse });
        }
        self.front()?;
        let mut input = input()?;
        let mods: Vec<Key> = [(spec.ctrl, Key::Control), (spec.alt, Key::Alt), (spec.shift, Key::Shift)]
            .into_iter()
            .filter_map(|(on, key)| on.then_some(key))
            .collect();
        for m in &mods {
            input.key(*m, Direction::Press).map_err(err)?;
        }
        let key = match spec.key {
            BaseKey::Named(vk) | BaseKey::Media(vk) => Key::Other(u32::from(vk)),
            BaseKey::Char(c) => Key::Unicode(c),
        };
        let pressed = input.key(key, Direction::Click).map_err(err);
        for m in mods.iter().rev() {
            let _ = input.key(*m, Direction::Release);
        }
        pressed.map(|_| Done::Quietly)
    }

    /// 本物のマウスを使わずにスクロールする
    pub fn scroll(&mut self, wheel: Wheel) -> Result<Done, String> {
        if let Some(tab) = &self.tab {
            return tab.scroll(matches!(wheel, Wheel::Down));
        }
        let down = matches!(wheel, Wheel::Down);
        if self.on_nemu_chrome() {
            let title = self.title();
            if let Some(cdp) = self.cdp.as_mut() {
                cdp.scroll(&title, down)?;
                return Ok(Done::Quietly);
            }
        }
        // スクロールできるものを探して、1画面ぶん動かす
        let scrollable = self
            .automation
            .create_property_condition(UIProperty::IsScrollPatternAvailable, Variant::from(true), None)
            .map_err(err)?;
        let amount = if down { ScrollAmount::LargeIncrement } else { ScrollAmount::LargeDecrement };
        let scrolled = self
            .window
            .find_all(TreeScope::Subtree, &scrollable)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|e| e.get_pattern::<UIScrollPattern>().ok())
            .find(|p| p.is_vertically_scrollable().unwrap_or(false))
            .is_some_and(|p| p.scroll(ScrollAmount::NoAmount, amount).is_ok());
        Ok(if scrolled { Done::Quietly } else { Done::NeedsMouse })
    }

    /// 本物のマウスのホイールで、いまのウィンドウの真ん中をスクロールする。マウスは元の場所に戻す
    pub fn scroll_with_mouse(&self, wheel: Wheel) -> Result<(), String> {
        if let Some(tab) = &self.tab {
            return tab.scroll(matches!(wheel, Wheel::Down)).map(|_| ());
        }
        self.front()?;
        let frame = self.window.get_bounding_rectangle().map_err(err)?;
        let at = center(&frame);
        self.check_point(at)?;
        let mut input = Enigo::new(&Settings::default()).map_err(err)?;
        let previous = input.location().map_err(err)?;
        let amount = match wheel {
            Wheel::Up => -5,
            Wheel::Down => 5,
        };
        let scrolled = input
            .move_mouse(at.x, at.y, Coordinate::Abs)
            .and_then(|_| input.scroll(amount, Axis::Vertical))
            .map_err(err);
        let _ = input.move_mouse(previous.0, previous.1, Coordinate::Abs);
        scrolled
    }

    /// 画面の物理ピクセルの点を、Chrome のページの CSS ピクセルにする
    fn css_point(&mut self, at: Point) -> Option<(f64, f64)> {
        let page = self.page_rect()?;
        let title = self.title();
        let view = self.cdp.as_mut()?.viewport(&title).ok()?;
        let x = f64::from(at.x - page.get_left()) / view.ratio;
        let y = f64::from(at.y - page.get_top()) / view.ratio;
        (x >= 0.0 && y >= 0.0).then_some((x, y))
    }

    /// いまのウィンドウを前に出す（本物のマウス・キーボードを使うときだけ）
    pub(super) fn front(&self) -> Result<(), String> {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(GetForegroundWindow(), Some(&mut pid)) };
        if pid == self.pid && pid != 0 {
            return Ok(());
        }
        self.window
            .set_focus()
            .map_err(|_| "ウィンドウを前に出せなかった".to_string())
    }

    /// その点を受け取るのが、いまのウィンドウか（ほかのウィンドウに隠れていないか）。
    /// NEMU. のウィンドウは画面全体を覆う透明なウィンドウで、押すときはクリックを下に通すので、隠しているに数えない
    fn check_point(&self, at: Point) -> Result<(), String> {
        self.check_owner(at, self.pid)
    }

    fn check_owner(&self, at: Point, expected: u32) -> Result<(), String> {
        let element = self
            .automation
            .element_from_point(uiautomation::types::Point::new(at.x, at.y))
            .map_err(err)?;
        let owner = element.get_process_id().map_err(err)?;
        if owner == expected || owner == std::process::id() {
            Ok(())
        } else {
            Err("押す場所が、ほかのウィンドウに隠れている".into())
        }
    }
}

/// 画面の `at` を、どのウィンドウの上かを確かめずに、本物のマウスで左クリックする（デバッグ用の「クリックを試す」。使う人が選んだ点を押す）
pub fn click_anywhere(at: Point) -> Result<(), String> {
    in_pixels(|| mouse_click(at, crate::screen::ClickKind::Left))
}

/// NEMU. のウィンドウがクリックを受け取る状態なら、下のアプリに通す状態になるまで待つ。
/// 待っても変わらなければ、押さずに Err（NEMU. が自分で受け取ると、押した相手には届かないため）
fn wait_for_body(at: Point) -> Result<(), String> {
    let until = std::time::Instant::now() + std::time::Duration::from_millis(400);
    while body_takes(at) {
        if std::time::Instant::now() >= until {
            eprintln!("押す：NEMU. のウィンドウがクリックを受け取る状態のままなので、押さなかった");
            return Err("NEMU. の体に重なっていて、押せなかった".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    Ok(())
}

/// 画面の `at` のクリックを、NEMU. の体のウィンドウが受け取るか（下に通す状態なら、その下のウィンドウが返る）
fn body_takes(at: Point) -> bool {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, WindowFromPoint, GA_ROOT};
    let root = unsafe { GetAncestor(WindowFromPoint(POINT { x: at.x, y: at.y }), GA_ROOT) };
    crate::desk::is_body(root.0 as isize)
}

/// `at` へマウスを動かして押し、元の場所に戻す。物理ピクセルで呼ぶ（`in_pixels` の中）
fn mouse_click(at: Point, kind: crate::screen::ClickKind) -> Result<(), String> {
    wait_for_body(at)?;
    let mut input = Enigo::new(&Settings::default()).map_err(err)?;
    let previous = input.location().map_err(err)?;
    let _cursor = HiddenClickCursor::at(at);
    let button = if kind == crate::screen::ClickKind::Right { Button::Right } else { Button::Left };
    let clicked = input.move_mouse(at.x, at.y, Coordinate::Abs).and_then(|_| {
        input.button(button, Direction::Click)?;
        if kind == crate::screen::ClickKind::Double {
            input.button(button, Direction::Click)?;
        }
        Ok(())
    });
    // SendInput は入力をキューに入れる。対象が処理する前に戻すと、押し下げや
    // 押し上げの時点でカーソルが対象の外にあり、クリックが成立しないことがある。
    if clicked.is_ok() {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let _ = input.move_mouse(previous.0, previous.1, Coordinate::Abs);
    clicked.map_err(err)
}
