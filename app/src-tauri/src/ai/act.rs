//! AI が呼んだ道具を1つずつ行う：ウィンドウを選ぶ・押す・打つ・開くなど。NEMU. が体で演じてから本当に行う

use std::sync::atomic::Ordering;

use crate::{confirm, preview};
use crate::chrome::Chrome;
use crate::hand::{self, Job, Purpose};
use crate::messages::{AgentState, Emotion, Reaction, ScrollDirection};
use crate::perform::{self, Performer, Point, Touch};
use crate::screen::{Done, Screen, Wheel};
use super::{clip, not_stopped, Log, STOP};
use super::look::{look, look_after_action, look_settled, settle};

/// 道具の呼び出し1つを行う。返すのは、ログに書く名前と、AI への返事（操作のあとの画面の一覧）
pub(super) fn act(performer: &Performer, screen: &mut Screen, job: Job, log: &mut Log) -> (&'static str, Result<String, String>) {
    let away = behind(performer);
    // 裏で操作するあいだは、操作するウィンドウを「NEMU.」の仮想デスクトップに移す（外部監査 差2、`vdesk.rs`）。
    // 全身で動くときは、本物のマウスで押せるように使う人の画面に戻す
    screen.go_away(away);
    // ふだんの Chrome のタブが使う人の画面に見えていない（後ろのタブ・ほかのウィンドウの後ろ）ときも、体は動かさずに裏で操作する。
    // 見えないところへ歩いていって、ほかのウィンドウの上で押すしぐさをしないように
    let behind = away || screen.out_of_sight();
    // ふだんの Chrome のタブで押した Ctrl+T・Ctrl+W は、ページに送っても Chrome のショートカットにならない（#573）。
    // 新しいタブを開く（一覧の「新しいタブを開く」を選んだのと同じ）・いまのタブを閉じる（close_tab と同じ）に読みかえる
    let job = match job {
        Job::Key { key, say } if screen.on_browser_tab() => match crate::screen::parse_key(&key).ok().and_then(|spec| tab_shortcut(&spec)) {
            Some(TabShortcut::Close) => Job::CloseTab { window: None, say },
            Some(TabShortcut::Open) if screen.new_tab_choice().is_some() => {
                speak(performer, say);
                Job::Read { window: screen.new_tab_choice() }
            }
            _ => Job::Key { key, say },
        },
        job => job,
    };
    // ほかのアプリのウィンドウは、全身で押す・打つ前に前に出す（後ろのウィンドウへ歩いていかないように）
    if !behind && matches!(job, Job::Click { .. } | Job::ClickAt { .. } | Job::Type { .. } | Job::TypeHere { .. } | Job::Key { .. } | Job::Scroll { .. }) {
        if let Err(error) = bring_up(performer, screen, log) {
            return ("bring_up", Err(error));
        }
    }
    match job {
        Job::Checkpoint { .. } => unreachable!("checkpoint is handled by the worker loop"),
        Job::Windows => ("list_windows", list_windows(performer, screen)),
        Job::ClickStart => (
            "click_start",
            (|| {
                if behind {
                    return Err("実際にスタートを押すには、裏操作モードをオフにして NEMU. を表示してね".into());
                }
                let blocked = confirm::blocked_apps(performer.app());
                let at = screen.start_button(&blocked)?;
                performer.press_checked(at, true, |touch| match touch {
                    // 手を伸ばしているあいだに止められた・スタートボタンが動いたら、押さない
                    Touch::Check => {
                        not_stopped()?;
                        if screen.start_button(&blocked)? != at {
                            return Err("押す動きの途中でスタートボタンが移動した".into());
                        }
                        Ok(())
                    }
                    Touch::Send => screen.click_start(at, &blocked),
                })?;
                Ok(format!("スタートボタンを押した。\n{}", look(screen)?))
            })(),
        ),
        Job::Read { window } => (
            "read_screen",
            match window {
                Some(0) => open_chrome(screen),
                // ふだんの Chrome に新しいタブを開くときは、NEMU. がポーチから出して投げる動きをし、はじけたときに開く（#344）。
                // 裏操作モードで NEMU. を隠しているあいだは、動きなしで開く
                Some(id) if !behind && screen.opens_new_tab(id) => {
                    let blocked = confirm::blocked_apps(performer.app());
                    // NEMU. 用の Chrome のウィンドウがあれば、その「新しいタブ」ボタンをめがけて投げる（なければ頭の上の少し横）
                    let at = screen.new_tab_spot(performer.scale());
                    performer.open_tab(at, || screen.switch(id, &blocked))
                }
                Some(id) => screen.switch(id, &confirm::blocked_apps(performer.app())),
                None => Ok(()),
            }
            .and_then(|_| look(screen)),
        ),
        Job::OpenApp { name, say } => (
            "open_app",
            not_stopped().and_then(|_| {
                speak(performer, say);
                screen
                    .open_app(&name, &confirm::blocked_apps(performer.app()))
                    .and_then(|opened| Ok(format!("開いた：{opened}\n{}", look_settled(screen, "")?)))
            }),
        ),
        Job::FindFiles { query, folder } => ("find_files", find_files(performer, &query, folder.as_deref())),
        Job::IdleProcesses => ("list_idle_processes", crate::care::list_for_ai(performer.app())),
        Job::CloseProcesses { keys } => (
            "close_processes",
            not_stopped().and_then(|_| crate::care::close_for_ai(performer.app(), &keys, || STOP.load(Ordering::Relaxed))),
        ),
        Job::Download { url, say } => (
            "download",
            not_stopped().and_then(|_| {
                speak(performer, say);
                screen.download(url.as_deref())
            }),
        ),
        // 閉じたことは拡張が知らせてくるので、AI の作業中なら体は ani_ポケットにしまう をする（`pocket.rs`）
        Job::CloseTab { window, say } => (
            "close_tab",
            not_stopped().and_then(|_| {
                speak(performer, say);
                let title = screen.close_tab(window, &confirm::blocked_apps(performer.app()))?;
                settle(300);
                Ok(if screen.on_browser_tab() {
                    format!("タブ「{title}」を閉じた。\n{}", look(screen)?)
                } else {
                    format!("タブ「{title}」を閉じた。いまは何も選んでいないので、続けるときは list_windows で選び直す。")
                })
            }),
        ),
        Job::OpenFiles { paths, app, say } => (
            "open_files",
            {
                let paths: Vec<std::path::PathBuf> = paths.iter().map(std::path::PathBuf::from).collect();
                if let Some(missing) = paths.iter().find(|p| !p.exists()) {
                    Err(format!("「{}」が見つからない。find_files で探して", missing.display()))
                } else if let Err(e) = not_stopped() {
                    Err(e)
                } else {
                    speak(performer, say);
                    let files = crate::screen::media_files(&paths);
                    screen
                        .open_files(&files, app.as_deref(), &confirm::blocked_apps(performer.app()))
                        .and_then(|opened| {
                            settle(1500);
                            let after = if screen.title().is_empty() { String::new() } else { look_settled(screen, "")? };
                            Ok(format!("{opened}。\n{after}"))
                        })
                }
            },
        ),
        Job::Key { key, say } => (
            "press_key",
            crate::screen::parse_key(&key).and_then(|spec| {
                not_stopped()?;
                speak(performer, say);
                let before = screen.title();
                // 全身で動くときは、本物のキーボードで押す。その場で ani_クリック の動きをする
                if !behind {
                    perform::tap(performer.app());
                }
                if let Done::NeedsMouse = screen.press_key(&spec, !behind)? {
                    return Ok(format!("「{key}」は{NO_MOUSE}\n{}", look(screen)?));
                }
                settle(300);
                let after = if screen.title().is_empty() { String::new() } else { look_settled(screen, &before)? };
                Ok(format!("「{key}」を押した。\n{after}"))
            }),
        ),
        // 共通の権限判定で決め、聞くものは使う人に聞く（`policy.rs`）。答えは Claude Code の permission prompt の形
        Job::Approve { tool, input } => (
            "approve",
            Ok({
                let text = input.to_string();
                let action = crate::policy::Action::Tool { name: &tool, input: &text };
                let ok = crate::policy::allowed(performer.app(), &action, AgentState::Working, || STOP.load(Ordering::Relaxed));
                if ok {
                    serde_json::json!({ "behavior": "allow", "updatedInput": input })
                } else {
                    serde_json::json!({ "behavior": "deny", "message": "使う人の OK が出なかった。この道具を使わずにできることがなければ、ここでやめて、そう答える。" })
                }
                .to_string()
            }),
        ),
        Job::See => (
            "see",
            screen.see().map(|(jpeg, width, height)| {
                hand::pack_image(
                    &jpeg,
                    &format!(
                        "いまのウィンドウの画像（幅 {width}・高さ {height}）。click_at の x・y は、この画像の左上からのピクセルで入れる。\n"
                    ),
                )
            }),
        ),
        Job::ClickAt { x, y, kind, irreversible, say } => (
            "click_at",
            screen.shot_point(x, y).and_then(|at| {
                if !press_ok(performer, "", irreversible, "ここを押していい？")
                {
                    return Ok(format!("{DECLINED}、({x}, {y}) は押さなかった。押さずにできることがなければ、ここでやめて、そう答える。\n{}", look(screen)?));
                }
                not_stopped()?;
                speak(performer, say);
                let before = screen.title();
                if behind {
                    if let Done::NeedsMouse = screen.click_quietly(at, kind)? {
                        return Ok(format!("({x}, {y}) は{NO_MOUSE}\n{}", look(screen)?));
                    }
                } else {
                    performer.press_checked(at, true, |touch| match touch {
                        // 手を伸ばしているあいだに止められたら、押さない。
                        // 画像の座標しか分からないので、見たときと画面が変わっていたら、押さない
                        Touch::Check => {
                            not_stopped()?;
                            screen.check_shot(x, y)
                        }
                        Touch::Send => match screen.click_with_mouse_as(at, kind) {
                            Ok(()) => Ok(()),
                            // 本物のマウスで押せなければ、裏で押す。裏でも届かなければ、押せなかったと返す
                            Err(error) => match screen.click_quietly(at, kind)? {
                                Done::Quietly | Done::Added => Ok(()),
                                Done::NeedsMouse => Err(error),
                            },
                        },
                    })?;
                }
                settle(500);
                Ok(format!(
                    "({x}, {y}) を押した。押せたかは see で確かめる。\n{}",
                    look_after_action(performer, screen, &before)?
                ))
            }),
        ),
        Job::TypeHere { text, submit, irreversible, say } => (
            "type_here",
            {
                speak(performer, say);
                let declined = submit
                    && !press_ok(performer, "", irreversible, &format!("「{}」を送っていい？", clip(&text, 20)));
                let before = screen.title();
                let typed = not_stopped().and_then(|_| {
                    if behind {
                        return screen.type_here(&text, submit && !declined, false);
                    }
                    performer.type_text(&text, None, || screen.type_here(&text, false, true).map(|_| ()))?;
                    if submit && !declined {
                        // 打つ動きのあいだに止められたら、Enter は押さない
                        not_stopped()?;
                        screen.press_enter_with_keyboard()?;
                    }
                    Ok(Done::Quietly)
                });
                typed.and_then(|done| {
                    if done == Done::NeedsMouse {
                        return Ok(format!("文字を入れるのは{NO_MOUSE}\n{}", look(screen)?));
                    }
                    settle(300);
                    let after = look_after_action(performer, screen, &before)?;
                    Ok(if declined {
                        format!("「{text}」を入れたが、{DECLINED} Enter は押さなかった。ここでやめて、そう答える。\n{after}")
                    } else {
                        format!("「{text}」を入れた{}。入ったかは see で確かめる。\n{after}", if submit { "（Enter も押した）" } else { "" })
                    })
                })
            },
        ),
        Job::Click { id, irreversible, say } => (
            "click",
            screen.locate(id).and_then(|item| {
                // 取り消せない操作なら、押す前に使う人に聞く（#164）
                if !press_ok(performer, &item.name, irreversible, &format!("「{}」を押していい？", clip(&item.name, 20)))
                {
                    return Ok(format!(
                        "{DECLINED}、{} 「{}」は押さなかった。押さずにできることがなければ、ここでやめて、そう答える。\n{}",
                        item.kind,
                        item.name,
                        look(screen)?
                    ));
                }
                not_stopped()?;
                speak(performer, say);
                let before = screen.title();
                if behind {
                    if let Done::NeedsMouse = screen.press(id)? {
                        return Ok(format!("{} 「{}」は{NO_MOUSE}\n{}", item.kind, item.name, look(screen)?));
                    }
                } else {
                    // 全身で動くときは、手が届いたところで本物のマウスで押す。
                    // 押せなければ（ほかのウィンドウが重なっているなど）、本物のマウスを使わずに押す
                    performer.press_checked(item.at, true, |touch| match touch {
                        // 手を伸ばしているあいだに止められた・相手が消えた・動いたら、押さない
                        Touch::Check => {
                            not_stopped()?;
                            still_there(&*screen, id, item.at)
                        }
                        Touch::Send => {
                            if screen.click_with_mouse(item.at).is_ok() {
                                return Ok(());
                            }
                            match screen.press(id)? {
                                Done::Quietly | Done::Added => Ok(()),
                                Done::NeedsMouse => Err(format!("「{}」を押せなかった（ほかのウィンドウが重なっている）", item.name)),
                            }
                        }
                    })?;
                }
                settle(300);
                Ok(format!("{} 「{}」を押した。\n{}", item.kind, item.name, look_after_action(performer, screen, &before)?))
            }),
        ),
        Job::Type {
            id,
            text,
            submit,
            irreversible,
            say,
        } => (
            "type_text",
            screen.locate(id).and_then(|item| {
                not_stopped()?;
                speak(performer, say);
                // 全身で動くときは、打つ動きのあいだに Unicode のキー入力で入れる。
                // Enter は動きが終わってから押す（先にページが変わらないようにする）。
                // 長い文・複数行の文が入っていたら、消さずにカーソルの位置に足す（Done::Added）
                let added = std::cell::Cell::new(false);
                if behind {
                    match screen.type_into(id, &text)? {
                        Done::NeedsMouse => {
                            return Ok(format!("{} 「{}」に文字を入れるのは{NO_MOUSE}\n{}", item.kind, item.name, look(screen)?));
                        }
                        done => added.set(done == Done::Added),
                    }
                } else {
                    performer.type_text(&text, Some(item.at), || {
                        // 歩いているあいだに止められたら、打たない
                        not_stopped()?;
                        added.set(screen.type_with_keyboard(id, &text)?);
                        Ok(())
                    })?;
                }
                // Enter で送ってしまう（取り消せない）なら、Enter の前に使う人に聞く（#164）
                let declined = submit
                    && !press_ok(performer, &item.name, irreversible, &format!("「{}」を送っていい？", clip(&text, 20)));
                if declined {
                    return Ok(format!(
                        "「{text}」を入れたが、{DECLINED} Enter は押さなかった。ここでやめて、そう答える。\n{}",
                        look(screen)?
                    ));
                }
                let after = if submit {
                    // 打つ動きのあいだに止められたら、Enter は押さない
                    not_stopped()?;
                    let before = screen.title();
                    // ふだんの Chrome のタブは、本物のキーボードで打ってもアドレスバーには入らない（ページの中の 1 番の欄として
                    // 拡張で開く）。見えているときも submit で送る。本物の Enter だとページに Enter が行くだけで開かない
                    if !behind && !screen.on_browser_tab() {
                        screen.press_enter_with_keyboard()?;
                    } else if let Done::NeedsMouse = screen.submit(id, &text)? {
                        return Ok(format!("「{text}」を入れたが、Enter を押すのは{NO_MOUSE}\n{}", look(screen)?));
                    }
                    settle(300);
                    look_settled(screen, &before)?
                } else {
                    look(screen)?
                };
                Ok(format!(
                    "「{text}」を入れた{}{}。\n{after}",
                    if added.get() { "（長い文が入っていたので、消さずにカーソルの位置に足した）" } else { "" },
                    if submit { "（Enter も押した）" } else { "" },
                ))
            }),
        ),
        Job::Scroll { down, say } => {
            let (direction, wheel) = if down {
                (ScrollDirection::Down, Wheel::Down)
            } else {
                (ScrollDirection::Up, Wheel::Up)
            };
            speak(performer, say);
            let before = screen.title();
            let scrolled = if behind {
                screen.scroll(wheel).map(|done| matches!(done, Done::Quietly))
            } else {
                // 全身で動くときは、本物のホイールでスクロールする。できなければ、本物のマウスを使わずに
                performer
                    .scroll(direction, || {
                        if screen.scroll_with_mouse(wheel).is_ok() {
                            return Ok(());
                        }
                        match screen.scroll(wheel)? {
                            Done::Quietly | Done::Added => Ok(()),
                            Done::NeedsMouse => Err("スクロールできなかった（ほかのウィンドウが重なっている）".into()),
                        }
                    })
                    .map(|_| true)
            };
            (
                "scroll",
                scrolled.and_then(|scrolled| {
                    if !scrolled {
                        return Ok(format!("スクロールは{NO_MOUSE}\n{}", look(screen)?));
                    }
                    Ok(format!("スクロールした。\n{}", look_settled(screen, &before)?))
                }),
            )
        }
    }
}

fn bring_up(performer: &Performer, screen: &mut Screen, log: &mut Log) -> Result<(), String> {
    not_stopped()?;
    let Some((hwnd, at)) = screen.bring_up_point(performer.app()) else {
        screen.bring_up();
        return Ok(());
    };
    log.write("front_click", &format!("押しに行く ({}, {})", at.x, at.y));
    let result = performer.press_checked(at, true, |touch| match touch {
        Touch::Check => {
            not_stopped()?;
            screen.check_bring_up_point(hwnd, at)
        }
        Touch::Send => screen.bring_up_at_touch(hwnd),
    });
    log.write("front_click", match &result { Ok(()) => "前に出した", Err(error) => error });
    if result.is_err() {
        // 止められたときは元の操作もやめる。押す点が隠れた・前に出せなかっただけなら、今までどおりプログラムで前に出して続ける
        not_stopped()?;
        screen.bring_up();
    }
    // 前に出たウィンドウが描き終わってから、元の操作の場所を測る。
    settle(150);
    Ok(())
}

/// 使う人が OK を出さなかったので、操作をしなかったときに AI に返すことば（`reaction` も、これで見分ける）
const DECLINED: &str = "使う人の OK が出なかったので";

/// find_files で何も見つからなかったときに AI に返すことば（`reaction` も、これで見分ける）
const NOT_FOUND: &str = "は見つからなかった（探したところ";

/// 裏で操作しているときに、本物のマウス・キーボードが要るものを頼まれたら AI に返すことば
const NO_MOUSE: &str = "本物のマウス・キーボードがないとできないが、いまは裏で操作している（裏操作モードか、NEMU. が見えていない）ので、しなかった。ほかのやり方を探すか、できなければここでやめて、そう答える。";

/// 裏で操作するか（#187）：裏操作モードのとき、NEMU. を隠しているとき、全画面のアプリが前にあって NEMU. が見えないとき。
/// 裏で操作するあいだは、NEMU. がその場で透明なパネルを指で押し、作業中の画面を出す。
/// そうでなければ、NEMU. が全身で動いて、本物のマウスで押す
pub(super) fn behind(performer: &Performer) -> bool {
    let on = super::backstage(performer.app());
    performer.panel(on);
    preview::show(on);
    on
}

/// 0 番（NEMU. 専用の Chrome）を選んだ：まだ開いていなければ開いて、DevTools Protocol でつなぎ、これから Chrome を操作する
fn open_chrome(screen: &mut Screen) -> Result<(), String> {
    if !screen.has_chrome() {
        // DevTools Protocol でつなぐ。つなげなければ、UI Automation と本物のマウスで操作する
        let (chrome, cdp) = Chrome::open_for_ai()?;
        screen.set_chrome(chrome.pid());
        if let Some(cdp) = cdp {
            preview::use_cdp(cdp.another());
            screen.use_cdp(cdp);
        }
    }
    screen.use_chrome()
}

/// AI に返す、ウィンドウの一覧
pub(super) fn list_windows(performer: &Performer, screen: &mut Screen) -> Result<String, String> {
    let windows = screen.windows(&confirm::blocked_apps(performer.app()))?;
    let mut text = String::from("ウィンドウの一覧（read_screen の window に番号を入れると切りかえる）：\n");
    for w in windows {
        if w.browser_tab && w.title.is_empty() {
            text.push_str(&format!(
                "{} chrome.exe （ふだんの Chrome に新しいタブを開く。使う人がログインしたまま使える）\n",
                w.id
            ));
            continue;
        }
        text.push_str(&format!(
            "{} {} \"{}\"{}\n",
            w.id,
            w.app,
            w.title,
            if w.nemu_chrome {
                "（NEMU. の Chrome）"
            } else if w.browser_tab {
                "（ふだんの Chrome のタブ。使う人がログインしたまま）"
            } else if w.minimized {
                "（最小化。選ぶと元の大きさに戻る）"
            } else {
                ""
            }
        ));
    }
    text.push_str("頼まれたアプリが一覧になければ、open_app で開く。\n");
    Ok(text)
}

/// `target`（押す先の名前）を押す・送ってよいか。共通の権限判定（`policy.rs`）で決め、聞くものは `question` で聞く（#164）
fn press_ok(performer: &Performer, target: &str, declared: bool, question: &str) -> bool {
    let action = crate::policy::Action::Press { target, declared, question };
    crate::policy::allowed(performer.app(), &action, AgentState::Working, || STOP.load(Ordering::Relaxed))
}

/// 押す相手が、読んだときから動いたとみなす距離（画面の物理ピクセル）
const MOVED: i32 = 8;

/// 押す直前に、押す相手（`id`）がまだ `at` にあるかを確かめる。入力は送らない。
/// 読んだときのもの（UI Automation の要素、Chrome ならページの中の要素）をそのまま探し直すので、
/// 同じ場所に別のボタンが出ていても、それを同じ相手とはみなさない。消えた・動いたなら押さない（古い場所を押さない）
fn still_there(screen: &Screen, id: usize, at: Point) -> Result<(), String> {
    let now = screen.locate(id)?;
    if (now.at.x - at.x).abs() > MOVED || (now.at.y - at.y).abs() > MOVED {
        return Err(format!("押す前に「{}」が動いたので、押さなかった。read_screen で画面を読み直して", now.name));
    }
    Ok(())
}

/// ファイルを探して、AI に返す一覧にする
fn find_files(performer: &Performer, query: &str, folder: Option<&str>) -> Result<String, String> {
    use tauri::Manager;
    let roots: Vec<std::path::PathBuf> = match folder.map(str::trim).filter(|f| !f.is_empty()) {
        Some(folder) => vec![std::path::PathBuf::from(folder)],
        None => {
            let path = performer.app().path();
            [path.audio_dir(), path.video_dir(), path.desktop_dir(), path.document_dir(), path.download_dir()]
                .into_iter()
                .flatten()
                .collect()
        }
    };
    let found = crate::screen::find_files(&roots, query, 30);
    if found.is_empty() {
        return Ok(format!("「{query}」{NOT_FOUND}：{}）", roots.iter().map(|r| r.display().to_string()).collect::<Vec<_>>().join("、")));
    }
    let mut text = format!("「{query}」で見つかったもの：\n");
    for path in found {
        text.push_str(&format!("{}{}\n", path.display(), if path.is_dir() { "（フォルダ）" } else { "" }));
    }
    Ok(text)
}

/// ふだんの Chrome のタブで押したときに、ページに送らずに読みかえるキー（#573）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TabShortcut {
    /// Ctrl+T：新しいタブを開く
    Open,
    /// Ctrl+W：いまのタブを閉じる
    Close,
}

fn tab_shortcut(spec: &crate::screen::KeySpec) -> Option<TabShortcut> {
    if !spec.ctrl || spec.alt || spec.shift {
        return None;
    }
    match spec.key {
        crate::screen::BaseKey::Char(c) if c.eq_ignore_ascii_case(&'t') => Some(TabShortcut::Open),
        crate::screen::BaseKey::Char(c) if c.eq_ignore_ascii_case(&'w') => Some(TabShortcut::Close),
        _ => None,
    }
}

/// AI が操作といっしょに頼んだセリフを言う
fn speak(performer: &Performer, say: Option<String>) {
    if let Some(text) = say.filter(|t| !t.trim().is_empty()) {
        performer.say(&clip(&text, 30), Emotion::Happy);
    }
}

/// 操作のあとに NEMU. がする動きを、操作の中身（AI が書いた `purpose`）と結果から選ぶ（#171）。
/// うまくいかなかったら、中身によらず「うまくいかなかった」。うまくいったら、中身ごとに選ぶ。
/// 止められた・使う人が OK を出さなかったときは、何もしない（使う人が決めたことなので）
pub(super) fn reaction(tool: &str, purpose: Option<Purpose>, result: &Result<String, String>) -> Option<Reaction> {
    let text = match result {
        Err(e) if e.contains("止められた") => return None,
        Err(_) => return Some(Reaction::Failure),
        Ok(text) => text,
    };
    if text.contains(DECLINED) {
        return None;
    }
    if text.contains(NO_MOUSE) || text.contains(NOT_FOUND) {
        return Some(Reaction::Failure);
    }
    // AI が書かなかったときは、道具から決まるものだけ（探す道具は調べもの、ダウンロードは仕上げ）
    let purpose = purpose.or(match tool {
        "find_files" => Some(Purpose::Search),
        "download" => Some(Purpose::Finish),
        _ => None,
    })?;
    Some(match purpose {
        Purpose::Finish => Reaction::Success,
        Purpose::Search => Reaction::Search,
        Purpose::Wait => Reaction::Waiting,
    })
}

#[cfg(test)]
mod tests {
    use super::{reaction, tab_shortcut, TabShortcut, NO_MOUSE};
    use crate::hand::Purpose;
    use crate::messages::Reaction;
    use crate::screen::parse_key;

    #[test]
    fn reads_ctrl_t_and_ctrl_w_as_tab_shortcuts() {
        let of = |key: &str| tab_shortcut(&parse_key(key).unwrap());
        assert_eq!(of("ctrl+t"), Some(TabShortcut::Open));
        assert_eq!(of("ctrl+T"), Some(TabShortcut::Open));
        assert_eq!(of("ctrl+w"), Some(TabShortcut::Close));
        // ほかの組み合わせは、ページにそのまま送る
        assert_eq!(of("ctrl+shift+t"), None);
        assert_eq!(of("ctrl+f"), None);
        assert_eq!(of("w"), None);
    }

    #[test]
    fn picks_reaction_from_purpose_and_result() {
        let ok = |text: &str| Ok::<String, String>(text.to_string());
        assert_eq!(reaction("click", Some(Purpose::Finish), &ok("button 「送信」を押した。")), Some(Reaction::Success));
        assert_eq!(reaction("type_text", Some(Purpose::Search), &ok("「天気」を入れた。")), Some(Reaction::Search));
        assert_eq!(reaction("press_key", Some(Purpose::Wait), &ok("「play_pause」を押した。")), Some(Reaction::Waiting));
        // 中身が分からない、ふつうの操作は何もしない
        assert_eq!(reaction("click", None, &ok("button 「次へ」を押した。")), None);
        // 道具から決まるもの
        assert_eq!(reaction("find_files", None, &ok("「macico」で見つかったもの：")), Some(Reaction::Search));
        assert_eq!(reaction("download", None, &ok("C:\\a.pdf")), Some(Reaction::Success));
        // うまくいかなかったら、中身によらず困る
        assert_eq!(reaction("click", Some(Purpose::Finish), &Err("番号 9 は一覧にない".into())), Some(Reaction::Failure));
        assert_eq!(reaction("find_files", None, &ok("「x」は見つからなかった（探したところ：C:\\）")), Some(Reaction::Failure));
        assert_eq!(reaction("scroll", None, &ok(&format!("スクロールは{NO_MOUSE}"))), Some(Reaction::Failure));
        // 止められた・使う人が OK を出さなかったときは何もしない
        assert_eq!(reaction("click", Some(Purpose::Finish), &Err("止められたので、しなかった".into())), None);
        assert_eq!(
            reaction("click", Some(Purpose::Finish), &ok("使う人の OK が出なかったので、button 「送信」は押さなかった。")),
            None
        );
    }
}
