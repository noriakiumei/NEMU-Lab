//! 使う人と別の場所で操作する（外部監査 差2。こうのすけ 12/8「仮想デスクトップから試す」）。
//! 裏で操作するとき（`ai/act.rs` の `behind`）、AI が操作するウィンドウを「NEMU.」という Windows の仮想デスクトップに移す。
//! 使う人の画面からは消え、使う人のウィンドウが前のまま（キーを打っても、見えないアプリには入らない）。
//! 作業中の画面は、いままでどおり右下（`preview.rs`）に流す。終わったら、移したウィンドウを元の仮想デスクトップに戻し、
//! 「NEMU.」の仮想デスクトップを消す（途中で失敗しても、`Drop` で必ず片づける）。
//!
//! 仮想デスクトップは Windows の非公開の COM（`winvd`、Windows 11 24H2 以上）で動かす。使えない Windows では、何もせず
//! いままでどおり使う人の画面のまま裏で操作する。
//! 実機の実験（12/8、26300.9974）で分かったこと：移したウィンドウは UI Automation で読めて、PrintWindow で撮れる。
//! ただし (1) 子のウィンドウ（文字欄など）が、トップのウィンドウの中身の一覧から抜ける（`screen/` が子のウィンドウからも集める）、
//! (2) 移したウィンドウが前のウィンドウのまま残ることがある（ここで使う人のウィンドウを前に戻す）。

#![cfg_attr(not(windows), allow(dead_code))]

/// 移したウィンドウ（ハンドルの数値）
struct Moved {
    hwnd: isize,
    /// そのウィンドウのプロセス（同じプロセスが出したダイアログなどを、使う人のウィンドウと思わないため）
    pid: u32,
    /// 元の仮想デスクトップ（分からなければ、戻すときは使う人のいまの仮想デスクトップ）
    from: Option<[u8; 16]>,
}

/// 「NEMU.」の仮想デスクトップと、そこに移したウィンドウ
pub struct Away {
    #[cfg(windows)]
    desktop: winvd::Desktop,
    moved: Vec<Moved>,
    /// 使う人が最後に前に出していたウィンドウ（移したあとに前に戻す）
    user_front: isize,
    /// 最後に前を戻したときの様子（実機の実験で、どこで失敗したかを見るため）
    pub last_front: String,
}

impl Away {
    /// 「NEMU.」の仮想デスクトップを作る。使えなければ None（いままでどおり、使う人の画面のまま操作する）
    #[cfg(windows)]
    pub fn begin() -> Option<Self> {
        // 前に NEMU. が落ちて残っていたら、それを使う
        let desktop = winvd::get_desktops()
            .ok()?
            .into_iter()
            .find(|d| d.get_name().is_ok_and(|n| n == NAME))
            .or_else(|| {
                let d = winvd::create_desktop().ok()?;
                let _ = d.set_name(NAME);
                Some(d)
            })?;
        Some(Self { desktop, moved: Vec::new(), user_front: win::front_of_user(), last_front: String::new() })
    }

    #[cfg(not(windows))]
    pub fn begin() -> Option<Self> {
        None
    }

    /// `hwnd` を「NEMU.」の仮想デスクトップに移す（もう移していれば何もしない）。移せたら true
    #[cfg(windows)]
    pub fn take(&mut self, hwnd: isize) -> bool {
        if hwnd == 0 {
            return false;
        }
        if self.moved.iter().any(|m| m.hwnd == hwnd) {
            return true;
        }
        // いま前にあるのが移すウィンドウ自身なら（NEMU. が開いたばかりのアプリは、ふつう自分で前に出る）、
        // 前に覚えた使う人のウィンドウをそのまま使う
        self.note_front(hwnd);
        if self.user_front == hwnd {
            self.user_front = 0;
        }
        let from = winvd::get_desktop_by_window(win::vd(hwnd)).ok().and_then(|d| d.get_id().ok()).map(|g| g.to_u128().to_le_bytes());
        if winvd::move_window_to_desktop(self.desktop, &win::vd(hwnd)).is_err() {
            return false;
        }
        // 移したウィンドウが前のままだと、使う人が打ったキーが見えないアプリに入る。移すと Windows が使う人の別のアプリを
        // 前に出すこともあるので、どちらでも使う人のウィンドウを前に戻す
        let (_, note) = win::give_back_front(hwnd, self.user_front);
        self.last_front = note;
        if win::front_is(hwnd) {
            // 戻せず（戻す先がないときもふくむ）、見えないウィンドウが前に残った。キーが見えないアプリに入らないよう、
            // 使う人の画面に戻して、移さずに裏で操作する
            if let Some(back) = from
                .map(|id| winvd::get_desktop(windows058::core::GUID::from_u128(u128::from_le_bytes(id))))
                .or_else(|| winvd::get_current_desktop().ok())
            {
                let _ = winvd::move_window_to_desktop(back, &win::vd(hwnd));
            }
            self.last_front.push_str("、戻せないので移すのをやめた");
            return false;
        }
        self.moved.push(Moved { hwnd, pid: win::pid_of(hwnd), from });
        true
    }

    #[cfg(not(windows))]
    pub fn take(&mut self, _hwnd: isize) -> bool {
        false
    }

    /// いま前にあるウィンドウを、使う人のものとして覚える（NEMU. 自身・移したウィンドウ・`except` なら覚えない）。
    /// AI が操作するたびに（アプリを開く前にも）呼ぶ
    pub fn note_front(&mut self, except: isize) {
        #[cfg(windows)]
        {
            // 移したウィンドウと同じプロセスのもの（AI が開いたアプリが出したダイアログなど）も、使う人のものと思わない
            let front = win::front_of_user();
            let pid = win::pid_of(front);
            let ours = self.moved.iter().any(|m| m.hwnd == front || m.pid == pid) || (except != 0 && win::pid_of(except) == pid);
            if front != 0 && front != except && !ours {
                self.user_front = front;
            }
        }
        #[cfg(not(windows))]
        let _ = except;
    }

    /// 「NEMU.」の仮想デスクトップに移しているウィンドウ
    pub fn windows(&self) -> Vec<isize> {
        self.moved.iter().map(|m| m.hwnd).collect()
    }

    /// `hwnd` をいま「NEMU.」の仮想デスクトップに移しているか
    pub fn has(&self, hwnd: isize) -> bool {
        self.moved.iter().any(|m| m.hwnd == hwnd)
    }

    /// 移したウィンドウを全部、元の仮想デスクトップに戻す（全身で動くことになったとき・終わったとき）。前には出さない
    #[cfg(windows)]
    pub fn bring_back(&mut self) {
        let current = winvd::get_current_desktop().ok();
        for moved in self.moved.drain(..) {
            let back = moved
                .from
                .map(|id| winvd::get_desktop(windows058::core::GUID::from_u128(u128::from_le_bytes(id))))
                .filter(|d| d.get_index().is_ok())
                .or(current);
            if let Some(back) = back {
                let _ = winvd::move_window_to_desktop(back, &win::vd(moved.hwnd));
            }
        }
    }

    #[cfg(not(windows))]
    pub fn bring_back(&mut self) {
        self.moved.clear();
    }
}

impl Drop for Away {
    fn drop(&mut self) {
        self.bring_back();
        #[cfg(windows)]
        if let Ok(current) = winvd::get_current_desktop() {
            // 使う人が「NEMU.」の仮想デスクトップを開いていたら、消さない（見ている画面が替わってしまうので）
            if current.get_id().ok() != self.desktop.get_id().ok() {
                let _ = winvd::remove_desktop(self.desktop, current);
            }
        }
    }
}

/// 「NEMU.」の仮想デスクトップの名前
#[cfg(windows)]
const NAME: &str = "NEMU.";

#[cfg(windows)]
mod win {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId, IsWindow, SwitchToThisWindow};

    /// winvd が使う版の HWND
    pub fn vd(hwnd: isize) -> windows058::Win32::Foundation::HWND {
        windows058::Win32::Foundation::HWND(hwnd as _)
    }

    /// いま前にあるウィンドウ。NEMU. 自身（体・チャット）なら 0
    pub fn front_of_user() -> isize {
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        if hwnd.0.is_null() || pid == std::process::id() {
            0
        } else {
            hwnd.0 as isize
        }
    }

    /// `hwnd` のプロセス
    pub fn pid_of(hwnd: isize) -> u32 {
        let mut pid = 0u32;
        if hwnd != 0 {
            unsafe { GetWindowThreadProcessId(HWND(hwnd as _), Some(&mut pid)) };
        }
        pid
    }

    /// いま前にあるのが `hwnd` か
    pub fn front_is(hwnd: isize) -> bool {
        unsafe { GetForegroundWindow() }.0 as isize == hwnd
    }

    /// 移したあと、前のウィンドウが使う人のウィンドウ `user` でなくなっていたら、`user` を前に戻す。
    /// `user` がない（0・閉じられた・移したウィンドウ自身）なら何もしない（前に出すと、使う人の画面が「NEMU.」に切りかわるので）。
    /// 前にないアプリからの SetForegroundWindow は Windows に断られる（実機で、戻らなかった）ので、
    /// いま前にあるウィンドウのスレッドに入力をつないでから頼み（`front::win::force_front`）、本当に戻ったかを見て、数回やり直す。
    /// 戻ったか（`user` がないときも true）と、様子を返す
    pub fn give_back_front(moved: isize, user: isize) -> (bool, String) {
        std::thread::sleep(std::time::Duration::from_millis(150));
        if user == 0 || user == moved || !unsafe { IsWindow(Some(HWND(user as _))) }.as_bool() {
            return (true, format!("戻す先なし（{user:#x}）"));
        }
        let target = HWND(user as _);
        for attempt in 1..=4 {
            let front = unsafe { GetForegroundWindow() };
            if front == target {
                return (true, format!("{user:#x} が前（{attempt} 回目で確かめた）"));
            }
            let set = crate::front::win::force_front(user);
            std::thread::sleep(std::time::Duration::from_millis(80));
            if front_is(user) {
                return (true, format!("{user:#x} に戻した（{attempt} 回目、SetForegroundWindow={set}）"));
            }
            if attempt == 3 {
                unsafe { SwitchToThisWindow(target, true) };
                std::thread::sleep(std::time::Duration::from_millis(150));
            }
        }
        let now = unsafe { GetForegroundWindow() }.0 as isize;
        (now == user, format!("{user:#x} に戻せなかった（いま {now:#x}）"))
    }
}

/// 実機で、「NEMU.」の仮想デスクトップに移したウィンドウを、NEMU. の読み方・押し方でそのまま扱えるかを確かめる（外部監査 差2）。
/// Windows で `cargo test probe_away -- --ignored --nocapture --test-threads=1` を実行する。
/// 使い捨てのウィンドウ（PowerShell の WinForms。文字欄とボタンだけ、専用のプロセス）を開いて移し、読む・入れる・押す・撮る。
/// そのあと NEMU. 専用の Chrome（専用のプロフィール）も移して読む。最後に全部を元の仮想デスクトップに戻し、「NEMU.」を消す。
/// 使う人のアプリ・メモ帳には触らない。行の頭が OK / NG
#[cfg(all(test, windows))]
mod probe {
    use std::time::{Duration, Instant};

    use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

    use crate::screen::{Done, Screen};

    fn line(ok: bool, what: &str, detail: impl std::fmt::Display) {
        println!("{} {what}: {detail}", if ok { "OK" } else { "NG" });
    }

    fn front() -> isize {
        unsafe { GetForegroundWindow() }.0 as isize
    }

    /// 使い捨てのウィンドウ。手放すとプロセスごと閉じる（専用の PowerShell なので、ほかのウィンドウは巻きこまない）
    struct Form(std::process::Child);

    impl Drop for Form {
        fn drop(&mut self) {
            let _ = self.0.kill();
        }
    }

    const FORM: &str = "Add-Type -AssemblyName System.Windows.Forms; \
        $f = New-Object Windows.Forms.Form; $f.Text = 'NEMU away probe'; $f.Width = 500; $f.Height = 300; \
        $t = New-Object Windows.Forms.TextBox; $t.Left = 20; $t.Top = 20; $t.Width = 300; $t.AccessibleName = 'box'; \
        $b = New-Object Windows.Forms.Button; $b.Text = 'Press'; $b.Left = 20; $b.Top = 70; $b.Add_Click({ $t.Text = 'pressed' }); \
        $f.Controls.Add($t); $f.Controls.Add($b); [void]$f.ShowDialog()";

    #[test]
    #[ignore]
    fn probe_away() {
        let user_front = front();
        let desktops = winvd::get_desktop_count().unwrap_or(0);
        let user_desktop = winvd::get_current_desktop().ok().and_then(|d| d.get_id().ok());
        line(desktops > 0, "仮想デスクトップの API", format!("いまの数 {desktops}"));

        // アプリでの順番と同じに、使う人のウィンドウを覚えてから（裏で操作すると決めてから）開く
        let mut screen = Screen::new().expect("UI Automation が使えない");
        screen.go_away(true);
        let child = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", FORM])
            .spawn()
            .expect("PowerShell を起動できない");
        let _form = Form(child);
        let since = Instant::now();
        let id = loop {
            let windows = screen.windows(&[]).unwrap_or_default();
            if let Some(w) = windows.iter().find(|w| w.title.contains("NEMU away probe")) {
                break w.id;
            }
            assert!(since.elapsed() < Duration::from_secs(20), "使い捨てのウィンドウが出なかった");
            std::thread::sleep(Duration::from_millis(300));
        };
        std::thread::sleep(Duration::from_millis(500));

        // アプリでは、開いて移すまでが 1 回の操作なので、ここでは go_away を呼び直さない
        let switched = screen.switch(id, &[]);
        line(switched.is_ok(), "選んで「NEMU.」に移す", format!("{switched:?}"));
        let now = winvd::get_current_desktop().ok().and_then(|d| d.get_id().ok());
        line(now == user_desktop, "使う人の仮想デスクトップは変わらない", "");
        line(screen.away_for_probe(), "使い捨てのウィンドウは「NEMU.」にある", "");
        let f = front();
        line(f == user_front, "使う人のウィンドウが前に戻った", format!("前 {user_front:#x} → いま {f:#x}。{}", screen.front_note_for_probe()));
        let listed = screen.windows(&[]).unwrap_or_default().iter().any(|w| w.title.contains("NEMU away probe"));
        line(listed, "移したあとも list_windows に出る", "");

        let items = screen.read().unwrap_or_default();
        let kinds: Vec<_> = items.iter().map(|i| i.kind).collect();
        let textbox = items.iter().find(|i| i.kind == "textbox").map(|i| i.id);
        let button = items.iter().find(|i| i.kind == "button" && i.name == "Press").map(|i| i.id);
        line(textbox.is_some() && button.is_some(), "読む（文字欄とボタンが見える）", format!("{kinds:?}"));

        if let Some(textbox) = textbox {
            let typed = screen.type_into(textbox, "typed away");
            let value = screen.read().unwrap_or_default().into_iter().find(|i| i.kind == "textbox").and_then(|i| i.value);
            line(
                matches!(typed, Ok(Done::Quietly | Done::Added)) && value.as_deref() == Some("typed away"),
                "文字を入れて、読み返す",
                format!("{typed:?} → {value:?}"),
            );
        }
        if let Some(button) = button {
            let before = front();
            let pressed = screen.press(button);
            std::thread::sleep(Duration::from_millis(300));
            let value = screen.read().unwrap_or_default().into_iter().find(|i| i.kind == "textbox").and_then(|i| i.value);
            line(
                matches!(pressed, Ok(Done::Quietly)) && value.as_deref() == Some("pressed"),
                "ボタンを押して、効いたかを読み返す",
                format!("{pressed:?} → {value:?}"),
            );
            line(front() == before, "押しても前のウィンドウは変わらない", "");
        }
        let shot = screen.see();
        line(shot.as_ref().is_ok_and(|(jpeg, _, _)| !jpeg.is_empty()), "撮る", match &shot {
            Ok((_, w, h)) => format!("{w}×{h}"),
            Err(e) => e.clone(),
        });

        // 専用の Chrome も移して読む
        match crate::chrome::Chrome::open() {
            Ok(chrome) => {
                screen.set_chrome(chrome.pid());
                let used = screen.use_chrome();
                line(used.is_ok() && screen.away_for_probe(), "専用の Chrome を「NEMU.」に移す", format!("{used:?}"));
                let f = front();
                line(f == user_front, "Chrome を移したあと、使う人のウィンドウが前に戻った", format!("{f:#x}。{}", screen.front_note_for_probe()));
                std::thread::sleep(Duration::from_millis(1500));
                let items = screen.read().unwrap_or_default();
                line(!items.is_empty(), "専用の Chrome を読む", format!("{} 個", items.len()));
                let shot = screen.see();
                line(shot.is_ok(), "専用の Chrome を撮る", shot.map(|(_, w, h)| format!("{w}×{h}")).unwrap_or_else(|e| e));
            }
            Err(e) => line(false, "専用の Chrome を開く", e),
        }
        let f = front();
        line(f == user_front, "最後まで使う人のウィンドウが前のまま", format!("{f:#x}"));

        drop(screen);
        std::thread::sleep(Duration::from_millis(500));
        let after = winvd::get_desktop_count().unwrap_or(0);
        line(after == desktops, "片づけ：「NEMU.」の仮想デスクトップを消した", format!("{desktops} → {after}"));
    }
}
