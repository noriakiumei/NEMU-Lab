use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use uiautomation::types::TreeScope;
use uiautomation::{UIAutomation, UIElement};
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::UI::WindowsAndMessaging::{GetCursorPos, GetForegroundWindow};

use super::windows_impl::{loudness, process_name, send_media_key, smtc_command};
use super::{Done, Item, Screen};

/// 使う人から見た状態（前にあるウィンドウとマウスの位置）
fn user_state() -> (isize, (i32, i32)) {
    unsafe {
        let front = GetForegroundWindow().0 as isize;
        let mut p = POINT::default();
        let _ = GetCursorPos(&mut p);
        (front, (p.x, p.y))
    }
}

/// 操作を1つして、できたか・かかった時間・使う人の作業をじゃましたかを出す（結果の中身は出さない）
fn step<T>(label: &str, f: impl FnOnce() -> Result<T, String>) -> Option<T> {
    let before = user_state();
    let since = Instant::now();
    let result = f();
    let after = user_state();
    let took = since.elapsed().as_millis();
    let front = if before.0 == after.0 { "前のウィンドウそのまま" } else { "前のウィンドウが変わった" };
    let mouse = if before.1 == after.1 { "マウスそのまま" } else { "マウスが動いた" };
    match &result {
        Ok(_) => println!("  [{label}] OK（{took} ms、{front}、{mouse}）"),
        Err(_) => println!("  [{label}] だめ（{took} ms、{front}、{mouse}）"),
    }
    result.ok()
}

fn kinds(items: &[Item]) -> String {
    let mut count: BTreeMap<&str, usize> = BTreeMap::new();
    for i in items {
        *count.entry(i.kind).or_default() += 1;
    }
    count.iter().map(|(k, n)| format!("{k} {n}")).collect::<Vec<_>>().join("、")
}

/// いちばん上のウィンドウのうち、`pick` に合うもの
fn top_window(pick: impl Fn(&str, &str) -> bool) -> Option<UIElement> {
    let automation = UIAutomation::new().ok()?;
    let root = automation.get_root_element().ok()?;
    let all = root.find_all(TreeScope::Children, &automation.create_true_condition().ok()?).ok()?;
    all.into_iter().find(|w| {
        let app = w.get_process_id().map(process_name).unwrap_or_default().to_lowercase();
        let title = w.get_name().unwrap_or_default().to_lowercase();
        pick(&app, &title)
    })
}

fn hwnd(window: &UIElement) -> Option<HWND> {
    window.get_native_window_handle().ok().filter(|h| !h.is_invalid()).map(Into::into)
}

fn sound(pid: u32) -> &'static str {
    match loudness(pid, 15) {
        None => "音のセッションなし",
        Some(v) if v > 0.001 => "鳴っている",
        Some(_) => "鳴っていない",
    }
}

/// Windows の再生コントロール（SMTC）に出ているアプリと状態（4=再生中、5=一時停止、3=停止）
fn smtc_sessions() -> Vec<(String, i32)> {
    use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager as Manager;
    let Ok(manager) = Manager::RequestAsync().and_then(|a| a.join()) else { return Vec::new() };
    let Ok(sessions) = manager.GetSessions() else { return Vec::new() };
    (0..sessions.Size().unwrap_or(0))
        .filter_map(|i| sessions.GetAt(i).ok())
        .map(|s| {
            let id = s.SourceAppUserModelId().map(|h| h.to_string()).unwrap_or_default();
            let status = s.GetPlaybackInfo().and_then(|p| p.PlaybackStatus()).map(|p| p.0).unwrap_or(-1);
            (id, status)
        })
        .collect()
}

/// ウィンドウに WM_APPCOMMAND（再生・一時停止）を送る。アプリが受け取ったと答えたら true
fn app_command(window: HWND) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{SendMessageTimeoutW, SMTO_ABORTIFHUNG, WM_APPCOMMAND};
    const APPCOMMAND_MEDIA_PLAY_PAUSE: isize = 14;
    let mut answer = 0usize;
    unsafe {
        SendMessageTimeoutW(
            window,
            WM_APPCOMMAND,
            WPARAM(window.0 as usize),
            LPARAM(APPCOMMAND_MEDIA_PLAY_PAUSE << 16),
            SMTO_ABORTIFHUNG,
            1000,
            Some(&mut answer),
        );
    }
    answer != 0
}

/// テスト用のファイルを %TEMP% に作り、メモ帳で開いて、そのウィンドウを選ぶ
fn open_test_file(screen: &mut Screen, name: &str, text: &str) -> Option<()> {
    let path = std::env::temp_dir().join(name);
    std::fs::write(&path, text).ok()?;
    std::process::Command::new("notepad.exe").arg(&path).spawn().ok()?;
    let stem = name.trim_end_matches(".txt").to_lowercase();
    for _ in 0..20 {
        std::thread::sleep(Duration::from_millis(500));
        let windows = screen.windows(&[]).ok()?;
        if let Some(w) = windows.iter().find(|w| w.title.to_lowercase().contains(&stem)) {
            return screen.switch(w.id, &[]).ok();
        }
    }
    None
}

/// 選んでいるメモ帳の本文（検索欄でない、入れられるもの）
fn notepad_text(screen: &mut Screen) -> Option<Item> {
    let items = screen.read().ok()?;
    items.into_iter().find(|i| i.kind == "textbox" && i.name != "検索" && i.name != "Search")
}

#[test]
#[ignore]
fn probe_apps() {
    let mut screen = Screen::new().expect("UI Automation を使えない");

    println!("== 1. いま開いているウィンドウを読む（読むだけ。0 個なら少し待って読み直すようにした）");
    let since = Instant::now();
    let windows = screen.windows(&[]).expect("ウィンドウの一覧を読めない");
    println!("  ウィンドウの一覧：{} 個、{} ms", windows.len(), since.elapsed().as_millis());
    println!("  最小化しているウィンドウ：{} 個（一覧に出るようにした）", windows.iter().filter(|w| w.minimized).count());
    for w in windows.iter().filter(|w| w.id != 0 && !w.minimized) {
        if screen.switch(w.id, &[]).is_err() {
            continue;
        }
        let since = Instant::now();
        match screen.read() {
            Ok(items) => {
                println!("  {}：{} 個（{}）{} ms", w.app, items.len(), kinds(&items), since.elapsed().as_millis())
            }
            Err(_) => println!("  {}：読めない", w.app),
        }
    }

    println!("== 2. メモ帳：複数行の文が入ったテスト用ファイルに文字を入れる（消さずに足すはず）");
    if step("テスト用ファイルを開く", || open_test_file(&mut screen, "nemu-probe-long.txt", "1行目\r\n2行目\r\n3行目").ok_or(String::new())).is_some() {
        std::thread::sleep(Duration::from_secs(1));
        match notepad_text(&mut screen) {
            Some(text) if text.value.as_deref().unwrap_or("").contains("1行目") => {
                let id = text.id;
                if let Some(done) = step("文字を入れる", || screen.type_into(id, "追加")) {
                    println!("  やり方：{done:?}（Added なら、消さずに足した）");
                }
                std::thread::sleep(Duration::from_millis(500));
                let after = notepad_text(&mut screen).and_then(|t| t.value).unwrap_or_default();
                println!("  もとの文が残っている：{}", after.contains("1行目") && after.contains("3行目"));
                println!("  足した文字が入った：{}", after.contains("追加"));
            }
            Some(_) => println!("  本文がテスト用ファイルの中身ではなかったので、入れなかった"),
            None => println!("  本文が見つからない"),
        }
    }
    println!("== 3. メモ帳：空のテスト用ファイルに文字を入れる（置きかえで入るはず）");
    if step("テスト用ファイルを開く", || open_test_file(&mut screen, "nemu-probe-empty.txt", "").ok_or(String::new())).is_some() {
        std::thread::sleep(Duration::from_secs(1));
        match notepad_text(&mut screen) {
            Some(text) if text.value.as_deref().unwrap_or("").is_empty() => {
                let id = text.id;
                if let Some(done) = step("文字を入れる", || screen.type_into(id, "NEMU のテスト")) {
                    println!("  やり方：{done:?}");
                }
                let after = notepad_text(&mut screen).and_then(|t| t.value).unwrap_or_default();
                println!("  入った：{}", after == "NEMU のテスト");
            }
            Some(_) => println!("  本文が空ではなかったので、入れなかった"),
            None => println!("  本文が見つからない"),
        }
        println!("  （メモ帳は保存せずに開いたままにする）");
    }

    println!("== 4. 電卓：open_app の速さ → 最小化して一覧から選び直す");
    if step("電卓を開く（open_app）", || screen.open_app("電卓", &[]).or_else(|_| screen.open_app("calculator", &[]))).is_some() {
        let items = screen.read().unwrap_or_default();
        println!("  {} 個（{}）", items.len(), kinds(&items));
        let calc = top_window(|_, title| title.contains("電卓") || title.contains("calculator"));
        if let Some(h) = calc.as_ref().and_then(hwnd) {
            use windows::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_SHOWMINNOACTIVE};
            let _ = unsafe { ShowWindow(h, SW_SHOWMINNOACTIVE) };
            std::thread::sleep(Duration::from_secs(1));
            let windows = screen.windows(&[]).unwrap_or_default();
            match windows.iter().find(|w| w.title.contains("電卓") || w.title.to_lowercase().contains("calculator")) {
                Some(w) => {
                    println!("  最小化した電卓が一覧に出た（最小化の印：{}）", w.minimized);
                    let id = w.id;
                    step("選ぶ（元の大きさに戻す）", || screen.switch(id, &[]));
                    let items = screen.read().unwrap_or_default();
                    println!("  戻して読めた：{} 個", items.len());
                }
                None => println!("  最小化した電卓が一覧に出ない"),
            }
        }
    }

    println!("== 4b. 画像で見る：電卓を撮る（後ろにあっても撮れるか）→ %TEMP%\\nemu-probe-see-calc.jpg に保存");
    let windows = screen.windows(&[]).unwrap_or_default();
    if let Some(w) = windows.iter().find(|w| w.title.contains("電卓") || w.title.to_lowercase().contains("calculator")) {
        let id = w.id;
        let _ = screen.switch(id, &[]);
        if let Some((jpeg, width, height)) = step("撮る", || screen.see()) {
            let path = std::env::temp_dir().join("nemu-probe-see-calc.jpg");
            let _ = std::fs::write(&path, &jpeg);
            println!("  {width}×{height}、{} KB", jpeg.len() / 1024);
        }
    }

    println!("== 5. MusicBee（開いていれば）：再生・一時停止をやり方ごとに試す。音が変わったら同じやり方で戻す");
    let sessions = smtc_sessions();
    println!("  Windows の再生コントロールに出ているアプリ：{sessions:?}（4=再生中、5=一時停止、3=停止）");
    let Some(bee) = top_window(|app, _| app.contains("musicbee")) else {
        println!("  MusicBee は開いていない");
        return;
    };
    let pid = bee.get_process_id().unwrap_or(0);
    let window = hwnd(&bee);
    let try_way = |label: &str, press: &mut dyn FnMut() -> Result<String, String>| {
        let before = sound(pid);
        let said = step(label, &mut *press).unwrap_or_default();
        std::thread::sleep(Duration::from_millis(800));
        let after = sound(pid);
        println!("    答え：{said}／音：{before} → {after}");
        if before != after {
            let _ = press();
            std::thread::sleep(Duration::from_millis(800));
            println!("    同じやり方でもう一度押した → {}", sound(pid));
        }
    };
    try_way("再生コントロール（SMTC）", &mut || {
        smtc_command(0xB3, "MusicBee.exe").map(|ok| format!("受けた={ok}")).map_err(|e| e.to_string())
    });
    if let Some(h) = window {
        try_way("WM_APPCOMMAND をウィンドウに送る", &mut || Ok(format!("受けた={}", app_command(h))));
    }
    try_way("メディアキー（拡張キーの印つき）", &mut || send_media_key(0xB3).map(|_| String::new()));
    let windows = screen.windows(&[]).unwrap_or_default();
    if let Some(w) = windows.iter().find(|w| w.app.to_lowercase().contains("musicbee")) {
        let id = w.id;
        let _ = screen.switch(id, &[]);
        try_way("NEMU. の press_key（実際に使うやり方）", &mut || {
            screen
                .press_key(&super::parse_key("play_pause").unwrap(), false)
                .map(|d| format!("{d:?}"))
        });
    }
    println!("== 6. MusicBee を画像で見る → %TEMP%\\nemu-probe-see-musicbee.jpg に保存（中身は出さない）");
    let windows = screen.windows(&[]).unwrap_or_default();
    if let Some(w) = windows.iter().find(|w| w.app.to_lowercase().contains("musicbee")) {
        let id = w.id;
        let _ = screen.switch(id, &[]);
        if let Some((jpeg, width, height)) = step("撮る", || screen.see()) {
            let path = std::env::temp_dir().join("nemu-probe-see-musicbee.jpg");
            let _ = std::fs::write(&path, &jpeg);
            println!("  {width}×{height}、{} KB", jpeg.len() / 1024);
        }
    }
    let _ = Done::Quietly;
}

/// どのアプリでも「画像で見る → 座標で押す → 変わったか見る」を試す（AI が一覧の取れないアプリでするのと同じ流れ）。
/// NEMU_PROBE_APP にアプリかウィンドウの名前の一部。NEMU_PROBE_CLICK に画像の座標「x,y」（なければ撮るだけ）、
/// NEMU_PROBE_KIND に left / double / right。撮った画像は %TEMP%\nemu-probe-before.jpg・nemu-probe-after.jpg
#[test]
#[ignore]
fn probe_click() {
    let mut screen = Screen::new().expect("UI Automation を使えない");
    let want = std::env::var("NEMU_PROBE_APP").expect("NEMU_PROBE_APP にアプリの名前の一部を入れる").to_lowercase();
    let windows = screen.windows(&[]).expect("ウィンドウの一覧を読めない");
    let Some(w) = windows
        .iter()
        .find(|w| w.app.to_lowercase().contains(&want) || w.title.to_lowercase().contains(&want))
    else {
        println!("  「{want}」のウィンドウがない");
        return;
    };
    let id = w.id;
    println!("== {}（最小化：{}）", w.app, w.minimized);
    println!("  押したときに相手にフォーカスを移す設定（AutoSetFocus）：{:?}（false なら移さない）", screen.auto_set_focus());
    step("選ぶ", || screen.switch(id, &[]));
    let save = |name: &str, jpeg: &[u8]| {
        let path = std::env::temp_dir().join(name);
        let _ = std::fs::write(&path, jpeg);
        path
    };
    let Some((jpeg, width, height)) = step("撮る", || screen.see()) else { return };
    println!("  {width}×{height} → {}", save("nemu-probe-before.jpg", &jpeg).display());
    let Some((x, y)) = std::env::var("NEMU_PROBE_CLICK").ok().and_then(|at| {
        let (x, y) = at.split_once(',')?;
        Some((x.trim().parse::<f64>().ok()?, y.trim().parse::<f64>().ok()?))
    }) else {
        println!("  NEMU_PROBE_CLICK がないので、撮るだけにした");
        return;
    };
    let kind = match std::env::var("NEMU_PROBE_KIND").unwrap_or_default().as_str() {
        "double" => super::ClickKind::Double,
        "right" => super::ClickKind::Right,
        _ => super::ClickKind::Left,
    };
    let Ok(at) = screen.shot_point(x, y) else { return };
    println!("  画像の ({x}, {y}) → 画面の ({}, {})", at.x, at.y);
    if let Some(done) = step("裏で押す", || screen.click_quietly(at, kind)) {
        println!("    やり方：{done:?}（NeedsMouse なら知らせを送れなかった）");
    }
    std::thread::sleep(Duration::from_millis(800));
    if let Some((jpeg, width, height)) = step("もう一度撮る", || screen.see()) {
        println!("  {width}×{height} → {}", save("nemu-probe-after.jpg", &jpeg).display());
    }
}
