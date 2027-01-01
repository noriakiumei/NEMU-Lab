//! `Screen` のうち、アプリを開く・ウィンドウを一覧にして選ぶところ（スタート・検索も）

use uiautomation::types::{ControlType, TreeScope, UIProperty};
use uiautomation::variants::Variant;

use crate::blocked::is_blocked;
use crate::screen::{Point, Window};
use super::system::{find_window, process_name, process_path, restore, shell_open, shell_open_with, start_app, top_windows_with};
use super::{center, clip, err, Screen};
use crate::cdp::Cdp;
use crate::tab::Tab;

impl Screen {
    pub fn start_button(&self, blocked: &[String]) -> Result<Point, String> {
        let (_, at) = self.start_target(blocked)?;
        Ok(at)
    }

    fn start_target(&self, blocked: &[String]) -> Result<(u32, Point), String> {
        use windows::core::{w, PCWSTR};
        use windows::Win32::UI::WindowsAndMessaging::FindWindowW;
        let taskbar = unsafe { FindWindowW(w!("Shell_TrayWnd"), PCWSTR::null()) }
            .map_err(|_| "Windows のタスクバーが見つからない".to_string())?;
        let root = self.automation.element_from_handle(taskbar.into()).map_err(err)?;
        let condition = self.automation.create_property_condition(
            UIProperty::AutomationId, Variant::from("StartButton"), None,
        ).map_err(err)?;
        let start = root.find_first(TreeScope::Descendants, &condition)
            .map_err(|_| "タスクバーに表示中のスタートボタンが見つからない".to_string())?;
        let pid = start.get_process_id().map_err(err)?;
        if is_blocked(&process_name(pid), blocked) || start.is_offscreen().unwrap_or(true) {
            return Err("スタートボタンは現在操作できない".into());
        }
        let rect = start.get_bounding_rectangle().map_err(err)?;
        if rect.get_width() <= 0 || rect.get_height() <= 0 {
            return Err("スタートボタンの位置を取得できなかった".into());
        }
        Ok((pid, center(&rect)))
    }

    pub fn click_start(&mut self, at: Point, blocked: &[String]) -> Result<(), String> {
        let (pid, current) = self.start_target(blocked)?;
        if current != at {
            return Err("押す動きの途中でスタートボタンが移動した".into());
        }
        // タスクバーをフォーカスし直さず、手が届いた位置を押す。
        self.click_on_owner(at, crate::screen::ClickKind::Left, pid)?;
        self.launcher = true;
        let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            if self.refresh_launcher(blocked)? {
                return Ok(());
            }
            if std::time::Instant::now() >= until {
                self.launcher = false;
                return Err("スタートボタンを押したがスタートメニューの表示を確認できなかった".into());
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
    }

    fn refresh_launcher(&mut self, blocked: &[String]) -> Result<bool, String> {
        use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let app = process_name(pid);
        if !["StartMenuExperienceHost.exe", "SearchHost.exe", "SearchApp.exe"]
            .iter().any(|name| app.eq_ignore_ascii_case(name))
        {
            return Ok(false);
        }
        if is_blocked(&app, blocked) {
            return Err("スタートメニューが操作対象から除外されている".into());
        }
        if !self.chosen || self.pid != pid || self.hwnd().ok() != Some(hwnd) {
            self.window = self.automation.element_from_handle(hwnd.into()).map_err(err)?;
            self.pid = pid;
            self.chosen = true;
            self.last.clear();
            self.shot_frame = None;
        }
        Ok(true)
    }

    pub fn launcher_active(&self) -> bool {
        self.launcher
    }

    pub fn refresh_start_search(&mut self, blocked: &[String]) -> Result<bool, String> {
        if !self.launcher {
            return Ok(false);
        }
        self.refresh_launcher(blocked)
    }

    /// `name` のアプリを、スタートメニューかデスクトップのショートカットから開き、そのウィンドウをこれから読む・操作する。
    /// 開いたアプリの名前とウィンドウのタイトルを返す
    pub fn open_app(&mut self, name: &str, blocked: &[String]) -> Result<String, String> {
        // 触らせないアプリは、開く前に止める（監査⑥）。名前・ショートカットの先の実行ファイルで見る
        const BLOCKED: &str = "そのアプリは、使う人が「触らせない」にしている";
        if is_blocked(name, blocked) {
            return Err(BLOCKED.into());
        }
        self.windows(blocked)?;
        let before: Vec<u32> = self.listed.iter().map(|(t, _)| t.pid).collect();
        // 開き方は3つ：スタートメニュー・デスクトップのショートカット → スタートメニューのアプリ一覧（ストアのアプリもふくむ）
        // → 名前のまま（notepad・calc のように、Windows が名前で見つけられるもの）
        let stem = if let Some(shortcut) = crate::screen::files::find_shortcut(&crate::screen::files::shortcut_dirs(), name) {
            if crate::blocked::shortcut_blocked(&shortcut, blocked) {
                return Err(BLOCKED.into());
            }
            if !shell_open(shortcut.as_os_str()) {
                return Err(format!("「{}」を開けなかった", shortcut.display()));
            }
            shortcut.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default()
        } else if let Some((app_name, app_id)) = start_app(name) {
            if !shell_open(std::ffi::OsStr::new(&format!("shell:AppsFolder\\{app_id}"))) {
                return Err(format!("「{app_name}」を開けなかった"));
            }
            app_name.to_lowercase()
        } else if shell_open(std::ffi::OsStr::new(name.trim())) {
            name.trim().to_lowercase()
        } else {
            return Err(format!("「{name}」のアプリが、スタートメニューにもデスクトップにも見つからない"));
        };
        // ウィンドウが出るまで待つ。名前が合うウィンドウか、新しく出たウィンドウを選ぶ
        let want = name.trim().to_lowercase();
        let since = std::time::Instant::now();
        while since.elapsed() < std::time::Duration::from_secs(15) {
            std::thread::sleep(std::time::Duration::from_millis(700));
            self.windows(blocked)?;
            let matches = |w: &Window| {
                let app = w.app.to_lowercase();
                let title = w.title.to_lowercase();
                app.contains(&want) || title.contains(&want) || app.contains(&stem) || title.contains(&stem)
            };
            let hit = self.listed.iter().find(|(_, w)| matches(w)).or_else(|| {
                self.listed
                    .iter()
                    .find(|(t, _)| !before.contains(&t.pid))
            });
            if let Some((_, w)) = hit {
                let w = w.clone();
                self.switch(w.id, blocked)?;
                return Ok(format!("{} \"{}\"", w.app, w.title));
            }
        }
        Err(format!("「{stem}」を開いたが、ウィンドウが見つからなかった。list_windows で探して"))
    }

    /// `files` を、`app`（アプリの名前。なければファイルごとに決まっているアプリ）で開く。
    /// app が開いていればその実行ファイルに、なければスタートメニュー・デスクトップのショートカットに渡す。
    /// 開いたら、そのアプリのウィンドウに切りかえる
    pub fn open_files(&mut self, files: &[std::path::PathBuf], app: Option<&str>, blocked: &[String]) -> Result<String, String> {
        use std::os::windows::ffi::OsStrExt;
        let Some(app) = app.map(str::trim).filter(|a| !a.is_empty()) else {
            // ファイルの種類ごとに Windows が開くアプリが、触らせないアプリなら開かない（監査⑥）
            if let Some(file) = files.iter().take(5).find(|f| crate::blocked::default_app_blocked(f, blocked)) {
                return Err(format!("「{}」を開くアプリは、使う人が「触らせない」にしている", file.display()));
            }
            for file in files.iter().take(5) {
                if !shell_open(file.as_os_str()) {
                    return Err(format!("「{}」を開けなかった", file.display()));
                }
            }
            return Ok(format!("{} 個のファイルを開いた", files.len().min(5)));
        };
        if is_blocked(app, blocked) {
            return Err("そのアプリは、使う人が「触らせない」にしている".into());
        }
        self.windows(blocked)?;
        let want = app.to_lowercase();
        let want = want.trim_end_matches(".exe");
        let running = self
            .listed
            .iter()
            .find(|(_, w)| w.app.to_lowercase().trim_end_matches(".exe").contains(want))
            .map(|(t, _)| process_path(t.pid))
            .filter(|p| !p.is_empty());
        // ファイルの数が多いと、コマンドの長さ（32,767 文字）を超えるので、収まるところまで
        let mut args: Vec<&std::path::PathBuf> = Vec::new();
        let mut length = 0usize;
        for file in files {
            length += file.as_os_str().encode_wide().count() + 3;
            if length > 30_000 {
                break;
            }
            args.push(file);
        }
        if let Some(exe) = running {
            crate::chrome::hidden(std::process::Command::new(&exe))
                .args(&args)
                .spawn()
                .map_err(|e| format!("{app} にファイルを渡せなかった: {e}"))?;
        } else {
            let shortcut = crate::screen::files::find_shortcut(&crate::screen::files::shortcut_dirs(), app)
                .ok_or_else(|| format!("「{app}」が開いていなくて、スタートメニューにも見つからない"))?;
            if crate::blocked::shortcut_blocked(&shortcut, blocked) {
                return Err("そのアプリは、使う人が「触らせない」にしている".into());
            }
            let params = args.iter().map(|a| format!("\"{}\"", a.display())).collect::<Vec<_>>().join(" ");
            if !shell_open_with(shortcut.as_os_str(), std::ffi::OsStr::new(&params)) {
                return Err(format!("「{}」を開けなかった", shortcut.display()));
            }
        }
        // アプリのウィンドウに切りかえる（出るまで少し待つ）
        for _ in 0..10 {
            std::thread::sleep(std::time::Duration::from_millis(500));
            self.windows(blocked)?;
            let hit = self
                .listed
                .iter()
                .find(|(_, w)| w.app.to_lowercase().trim_end_matches(".exe").contains(want))
                .map(|(_, w)| w.id);
            if let Some(id) = hit {
                self.switch(id, blocked)?;
                break;
            }
        }
        Ok(format!("{} 個のファイルを {app} に渡した", args.len()))
    }

    /// デスクトップに出ているウィンドウの一覧。`blocked` のアプリ（実行ファイルの名前）と NEMU. 自身は入れない。
    /// 0 番はいつも NEMU. 専用の Chrome（まだ開いていなければ、選んだときに開く）
    pub fn windows(&mut self, blocked: &[String]) -> Result<Vec<Window>, String> {
        // ウィンドウは Win32 で数える。UI Automation で1つずつ聞くと、固まりかけのアプリ（LINE など）に待たされて、
        // 実機で一覧に数秒かかり、アプリを開いて待つあいだ（何度も一覧にする）が 20 秒を超えた
        // ふだんの Chrome と NEMU. の拡張でつながっていれば、Chrome のウィンドウの代わりに、タブを1つずつ出す（`tab.rs`）
        let tabs = if crate::extension::connected() && !is_blocked("chrome.exe", blocked) {
            crate::extension::call("tabs", serde_json::json!({})).ok().and_then(|t| t.as_array().cloned())
        } else {
            None
        };
        let mut listed = Vec::new();
        for top in top_windows_with(&self.moved()) {
            if top.pid == std::process::id() || (self.chrome_pid != 0 && top.pid == self.chrome_pid) {
                continue;
            }
            let app = process_name(top.pid);
            if is_blocked(&app, blocked) || (tabs.is_some() && app.eq_ignore_ascii_case("chrome.exe")) {
                continue;
            }
            let window = Window {
                id: listed.len() + 1,
                app,
                title: clip(&top.title, 80),
                nemu_chrome: false,
                browser_tab: false,
                minimized: top.minimized,
            };
            listed.push((top, window));
        }
        let chrome = Window {
            id: 0,
            app: "chrome.exe".into(),
            title: if self.has_chrome() {
                find_window(&self.automation, self.chrome_pid, &self.moved())
                    .and_then(|w| w.get_name().map_err(err))
                    .map(|t| clip(&t, 80))
                    .unwrap_or_default()
            } else {
                "（まだ開いていない。Web のページを見る・操作するときに選ぶと開く）".into()
            },
            nemu_chrome: true,
            browser_tab: false,
            minimized: false,
        };
        let mut windows = vec![chrome];
        windows.extend(listed.iter().map(|(_, w)| w.clone()));
        self.tab_choices.clear();
        if let Some(tabs) = tabs {
            for tab in tabs.iter().filter(|t| !t["incognito"].as_bool().unwrap_or(false)).take(60) {
                let id = windows.len();
                let title = tab["title"].as_str().unwrap_or("");
                let url = tab["url"].as_str().unwrap_or("");
                windows.push(Window {
                    id,
                    app: "chrome.exe".into(),
                    title: format!("{} — {}", clip(title, 60), clip(url, 60)),
                    nemu_chrome: false,
                    browser_tab: true,
                    minimized: false,
                });
                self.tab_choices.push((id, tab["id"].as_i64()));
            }
            let id = windows.len();
            windows.push(Window {
                id,
                app: "chrome.exe".into(),
                title: String::new(),
                nemu_chrome: false,
                browser_tab: true,
                minimized: false,
            });
            self.tab_choices.push((id, None));
        }
        self.listed = listed;
        Ok(windows)
    }

    /// `windows` の一覧の `id` が「ふだんの Chrome に新しいタブを開く」なら true（`switch` でタブが開く）
    pub fn opens_new_tab(&self, id: usize) -> bool {
        self.tab_choices.iter().any(|(i, tab)| *i == id && tab.is_none())
    }

    /// `windows` の一覧の「ふだんの Chrome に新しいタブを開く」の番号（一覧をまだ読んでいない・拡張とつながっていなければ None）
    pub fn new_tab_choice(&self) -> Option<usize> {
        self.tab_choices.iter().find(|(_, tab)| tab.is_none()).map(|(i, _)| *i)
    }

    /// いま、ふだんの Chrome のタブを操作しているか
    pub fn on_browser_tab(&self) -> bool {
        self.tab.is_some()
    }

    /// ふだんの Chrome のタブを閉じる（#573）。`id` は `windows` の一覧の番号。省くと、いま操作しているタブ。
    /// 閉じたタブの名前を返す。いま操作しているタブを閉じたら、もう何も選んでいない
    pub fn close_tab(&mut self, id: Option<usize>, blocked: &[String]) -> Result<String, String> {
        if is_blocked("chrome.exe", blocked) {
            return Err("そのアプリは、使う人が「触らせない」にしている".into());
        }
        let tab = match id {
            Some(id) => self
                .tab_choices
                .iter()
                .find(|(i, _)| *i == id)
                .and_then(|(_, tab)| *tab)
                .ok_or("その番号は、ふだんの Chrome の開いているタブではない。list_windows で一覧を読み直して")?,
            None => self
                .tab
                .as_ref()
                .map(Tab::id)
                .ok_or("いまはふだんの Chrome のタブを操作していない。list_windows で閉じるタブの番号を見て、window に入れる")?,
        };
        let title = crate::extension::call("tab", serde_json::json!({ "tabId": tab }))
            .ok()
            .and_then(|t| t["title"].as_str().map(str::to_string))
            .unwrap_or_default();
        if self.tab.as_ref().is_some_and(|t| t.id() == tab) {
            // 先に手放す（debugger を外してから閉じる）
            self.tab = None;
            self.chosen = false;
            self.last.clear();
            self.shot_frame = None;
        }
        crate::tab::close(tab)?;
        self.tab_choices.retain(|(_, t)| *t != Some(tab));
        Ok(title)
    }

    /// `switch` で新しいタブが出る、ふだんの Chrome の NEMU. 用のウィンドウの「新しいタブ」ボタンの場所（画面の物理ピクセル。#344）。
    /// `scale` は拡張が返す場所（CSS ピクセル）を物理ピクセルにする倍率。ウィンドウがまだない・最小化している・見つからないときは None、
    /// ボタンが読めなければウィンドウの上のほうの真ん中
    pub fn new_tab_spot(&self, scale: f64) -> Option<Point> {
        use windows::Win32::Foundation::RECT;
        use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
        let bounds = crate::extension::call("nemu_window", serde_json::json!({})).ok()?;
        let (left, top) = (bounds["left"].as_f64()? * scale, bounds["top"].as_f64()? * scale);
        let width = bounds["width"].as_f64()? * scale;
        super::capture::in_pixels(|| {
            // 拡張が教えた場所にいちばん近い、ふだんの Chrome のウィンドウ
            let (gap, hwnd, rect) = top_windows_with(&self.moved())
                .into_iter()
                .filter(|w| !w.minimized && w.pid != self.chrome_pid && process_name(w.pid).eq_ignore_ascii_case("chrome.exe"))
                .filter_map(|w| {
                    let mut r = RECT::default();
                    unsafe { GetWindowRect(w.hwnd, &mut r) }.ok()?;
                    let gap = (f64::from(r.left) - left).abs()
                        + (f64::from(r.top) - top).abs()
                        + (f64::from(r.right - r.left) - width).abs();
                    Some((gap, w.hwnd, r))
                })
                .min_by(|a, b| a.0.total_cmp(&b.0))?;
            // 拡大率のちがう画面をまたぐとずれるので、少しは許す
            if gap > (width / 4.0).max(120.0) {
                return None;
            }
            let top_area = Point { x: (rect.left + rect.right) / 2, y: rect.top + 20 };
            let Ok(root) = self.automation.element_from_handle(hwnd.into()) else {
                return Some(top_area);
            };
            let Ok(condition) =
                self.automation.create_property_condition(UIProperty::ControlType, Variant::from(ControlType::Button as i32), None)
            else {
                return Some(top_area);
            };
            let button = root.find_all(TreeScope::Descendants, &condition).ok().and_then(|buttons| {
                buttons.into_iter().find(|b| {
                    let name = b.get_name().unwrap_or_default().to_lowercase();
                    let Ok(r) = b.get_bounding_rectangle() else { return false };
                    ["new tab", "新しいタブ", "新規タブ"].iter().any(|n| name.contains(n))
                        && !b.is_offscreen().unwrap_or(true)
                        && r.get_width() > 0
                        && r.get_top() < rect.top + 160
                })
            });
            Some(button.and_then(|b| b.get_bounding_rectangle().ok()).map_or(top_area, |r| center(&r)))
        })
    }

    /// `windows` の一覧の `id` のウィンドウを、これから読む・操作する
    pub fn switch(&mut self, id: usize, blocked: &[String]) -> Result<(), String> {
        if let Some((_, tab)) = self.tab_choices.iter().find(|(i, _)| *i == id).copied() {
            if is_blocked("chrome.exe", blocked) {
                return Err("そのアプリは、使う人が「触らせない」にしている".into());
            }
            // 前のタブを先に手放す（同じタブを選び直したときに、debugger を外したあとでつけ直す）
            self.tab = None;
            let tab = match tab {
                Some(tab) => Tab::attach(tab)?,
                None => Tab::open_new()?,
            };
            crate::preview::use_cdp(Cdp::extension(tab.id()));
            self.tab = Some(tab);
            self.pid = 0;
            self.chosen = true;
            self.launcher = false;
            self.last.clear();
            self.shot_frame = None;
            return Ok(());
        }
        self.tab = None;
        let (top, window) = self
            .listed
            .iter()
            .find(|(_, w)| w.id == id)
            .ok_or("その番号のウィンドウはない。list_windows で一覧を読み直して")?;
        if is_blocked(&window.app, blocked) {
            return Err("そのアプリは、使う人が「触らせない」にしている".into());
        }
        let (hwnd, pid) = (top.hwnd, top.pid);
        // 最小化していたら、前に出さずに元の大きさに戻す（最小化したままでは中を読めない）
        if restore(hwnd) {
            std::thread::sleep(std::time::Duration::from_millis(400));
        }
        self.window = self
            .automation
            .element_from_handle(hwnd.into())
            .map_err(|_| "そのウィンドウはもうない（閉じられた？）。list_windows で一覧を読み直して".to_string())?;
        self.pid = pid;
        self.chosen = true;
        self.launcher = false;
        self.last.clear();
        self.shot_frame = None;
        self.take_window();
        Ok(())
    }
}
