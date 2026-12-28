//! タスクトレイのアイコン。
//! NEMU. のウィンドウはタスクバーに出ないので、終わるときはここのメニューから終了する。
//! AI に任せる（`ai/`）、操作のデモ（`demo.rs`）と、動きを1つずつ出すデモ（歩く・ジャンプ・しゃがむ）も、ここのメニューから始める。
//! キャラの切り替えと、影をつける・消す、NEMU. を隠す、裏操作モード（#187）も、ここのメニューから。ルーティン（`routine.rs`）を時刻を待たずに試すのも。
//! アイコンは設定の画面で選んだもの（`app_icon.rs`）。
//! 使う人向けの項目はメニューの上に、デバッグ用の項目（動きを見る・キャラを替える・デモなど）は「デバッグ」のサブメニューにまとめる。
//! どちらに出すかは UI の一覧（`app/src/ui.json`、`ui.rs`）で決める。

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::{
    menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
    App, AppHandle, Manager, Wry,
};

use crate::messages::{
    send_to_body, show_state, AgentState, BodyCommand, FollowMode, LowSample, PressStyle, SampleMotion,
    PocketStyle, Reaction, ScrollDirection,
};
use crate::ui::{ui_list, Kind};

/// 「歩く」を選ぶたびに、左と右へ交互に歩く
static WALK_LEFT: AtomicBool = AtomicBool::new(true);
/// 「キャラを替える」に出すキャラの一覧。フロントエンド（`app/src/characters/index.ts`）と同じファイルを読む
const CHARACTER_LIST: &str = include_str!("../../src/characters/list.json");

#[derive(serde::Deserialize)]
struct CharacterEntry {
    id: String,
    name: String,
}

/// キャラの id と名前
fn character_list() -> Vec<CharacterEntry> {
    serde_json::from_str(CHARACTER_LIST).unwrap_or_else(|e| {
        eprintln!("キャラの一覧（app/src/characters/list.json）が読めない: {e}");
        Vec::new()
    })
}

/// 「動きを見る」に出す動きの一覧。設定の画面（`app/src/settings.ts`）と同じファイルを読む。
/// 一覧の id を選んだときにすることは `play_motion`。足し方は `docs/motions.md` の「動きを足すとき」
const MOTION_LIST: &str = include_str!("../../src/motions.json");

#[derive(serde::Deserialize)]
struct MotionEntry {
    id: String,
    /// メニューのどこに出すか：`motion`（動き）・`state`（状態ごとの動き）・`idle`（待機の動き）・`pointer`（マウスとあそぶ）
    group: String,
    label: String,
    /// 別の枠に分けるもの：`music`（曲にノル）・`dance`（曲に合わせて踊る）。なければ、ふつうの動き
    #[serde(default)]
    set: Option<String>,
}

fn motion_list() -> Vec<MotionEntry> {
    serde_json::from_str(MOTION_LIST).unwrap_or_else(|e| {
        eprintln!("動きの一覧（app/src/motions.json）が読めない: {e}");
        Vec::new()
    })
}

/// メニューの「影をつける」。体が影をつけた・消したと知らせてきたら、チェックを合わせる
struct ShadowItem(CheckMenuItem<Wry>);
/// メニューの「ネムを部屋に戻す／デスクトップに出す」と「ネルカを〜」。デスクトップに出ているキャラが変わったら、文言を合わせる（`place.rs`）
struct PlaceItems(Vec<(crate::place::Who, MenuItem<Wry>)>);
/// メニューの「裏操作モード」。設定画面で変えたら、チェックを合わせる
struct BackgroundItem(CheckMenuItem<Wry>);

/// 「ちょっと見ないで」の文
const SEE_PAUSE: &str = "ちょっと見ないで（1 時間）";
/// メニューの「ちょっと見ないで」。設定やチャットの印で変えたら、チェックを合わせる
struct SeePauseItem(CheckMenuItem<Wry>);

/// 「動きを見る」の「透明なパネルを押す」で、パネルを出しているか
static PANEL: AtomicBool = AtomicBool::new(false);

/// NEMU. を隠しているか（#187）。隠しているあいだ、AI はいつも裏で操作する
static HIDDEN: AtomicBool = AtomicBool::new(false);

/// NEMU. を隠しているか
pub fn nemu_hidden() -> bool {
    HIDDEN.load(Ordering::Relaxed)
}

static QUITTING: AtomicBool = AtomicBool::new(false);
/// 家のウィンドウの × で終わるか（セリフを出さずに、ボフッと消える）
static VANISH: AtomicBool = AtomicBool::new(false);

pub fn is_quitting() -> bool {
    QUITTING.load(Ordering::Relaxed)
}

/// 終わるときに体へ送る指示。メニューの「終了」はセリフを出してから、家のウィンドウの × はボフッと消える
pub fn quit_command() -> BodyCommand {
    if VANISH.load(Ordering::Relaxed) {
        BodyCommand::Vanish
    } else {
        BodyCommand::Quit
    }
}

fn request_quit(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::Relaxed) {
        return;
    }
    crate::home_window::remember(app);
    send_to_body(app, BodyCommand::Quit);
    exit_later(app);
}

/// 家のウィンドウ（アプリの本体）の × を押したとき：ウィンドウを閉じて、アプリも終わる。
/// ネムがデスクトップにいれば、ボフッと消えてから。家にいれば、体は見えていないのですぐ終わる
pub fn quit_from_window(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::Relaxed) {
        return;
    }
    VANISH.store(true, Ordering::Relaxed);
    crate::home_window::remember(app);
    if let Some(window) = app.get_webview_window("settings") {
        if let Err(e) = window.hide() {
            eprintln!("家のウィンドウを隠せなかった: {e}");
        }
    }
    if crate::place::current() == crate::place::Place::Room {
        let app = app.clone();
        std::thread::spawn(move || {
            crate::chat::shutdown();
            app.exit(0);
        });
        return;
    }
    send_to_body(app, BodyCommand::Vanish);
    exit_later(app);
}

/// WebView が準備中だったり応答しなかったりしても終了できるようにする。
fn exit_later(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(5));
        app.exit(0);
    });
}

/// メニューの項目（作ったもの）。どこに入れるかは `place` が決める
enum Built {
    Item(MenuItem<Wry>),
    Check(CheckMenuItem<Wry>),
    Sub(Submenu<Wry>),
}

impl Built {
    fn as_item(&self) -> &dyn IsMenuItem<Wry> {
        match self {
            Built::Item(i) => i,
            Built::Check(i) => i,
            Built::Sub(i) => i,
        }
    }
}

/// デバッグ用の項目をまとめるサブメニューの id
pub const DEBUG_MENU: &str = "debug";
/// UI の一覧の `in` で、メニューのいちばん上の段を指す名前
pub const TOP_MENU: &str = "menu";

/// 作った項目を、UI の一覧（`app/src/ui.json`）の順と種別で並べる。
/// 使う人向けはメニューの上に、デバッグ用は「デバッグ」のサブメニューに入れる。
/// `in` があれば、そのサブメニュー（`menu` ならメニューの上）に入れる。デバッグ用でも、決めた場所に残したいものはこれで置く。
/// 一覧にない項目は、使う人に見せないように「デバッグ」に入れる（テストが落ちるので、ふつうは起きない）
fn place(app: &App, made: Vec<(&str, Built)>) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    let debug = Submenu::with_id(app, DEBUG_MENU, "デバッグ", true)?;
    let made: HashMap<&str, Built> = made.into_iter().collect();
    let mut placed = HashSet::new();
    let list = ui_list();
    for e in &list.tray {
        let Some(built) = made.get(e.id.as_str()) else {
            continue; // 「NEMU. を終了」など、ここに来ないもの（いちばん下に置く）
        };
        match (e.parent.as_deref(), e.kind) {
            (Some(TOP_MENU), _) | (None, Kind::User) => menu.append(built.as_item())?,
            (None, Kind::Debug) => debug.append(built.as_item())?,
            (Some(p), _) => match made.get(p) {
                Some(Built::Sub(s)) => s.append(built.as_item())?,
                _ => {
                    eprintln!("UI の一覧の {} の in（{p}）がサブメニューではないので、デバッグに入れた", e.id);
                    debug.append(built.as_item())?;
                }
            },
        }
        placed.insert(e.id.as_str());
    }
    for (id, built) in &made {
        if !placed.contains(id) {
            eprintln!("タスクトレイの項目 {id} が UI の一覧（app/src/ui.json）にないので、デバッグに入れた");
            debug.append(built.as_item())?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&debug)?;
    Ok(menu)
}

pub fn setup(app: &App) -> tauri::Result<()> {
    // 項目を作る。どこに出すか（使う人向けはメニューの上、デバッグ用は「デバッグ」のサブメニュー）は、
    // ここではなく UI の一覧（`app/src/ui.json`）の種別で決まる（`place`）。項目を足したら、一覧にも足す（docs/ui.md）
    let mut made: Vec<(&str, Built)> = Vec::new();
    let quit = MenuItem::with_id(app, "quit", "NEMU. を終了", true, None::<&str>)?;
    // 家（箱庭）を開く・ネムとネルカを出す・戻す（#337 の 3、`place.rs`）。デスクトップに出られるのはどちらか一方だけ
    made.push(("house", Built::Item(MenuItem::with_id(app, "house", "家を開く", true, None::<&str>)?)));
    use crate::place::Who;
    let out = crate::place::out();
    let place_nemu = MenuItem::with_id(app, "place", place_label(Who::Nemu, out), true, None::<&str>)?;
    let place_nelka = MenuItem::with_id(app, "place-nelka", place_label(Who::Nelka, out), true, None::<&str>)?;
    app.manage(PlaceItems(vec![(Who::Nemu, place_nemu.clone()), (Who::Nelka, place_nelka.clone())]));
    made.push(("place", Built::Item(place_nemu)));
    made.push(("place-nelka", Built::Item(place_nelka)));
    made.push((
        "demo",
        Built::Item(MenuItem::with_id(
            app,
            "demo",
            "デモ：Chrome で「明日の天気」を調べる",
            true,
            None::<&str>,
        )?),
    ));
    // 裏操作モード（#187）：オンなら本物のマウス・キーボードを使わずに裏で操作し、NEMU. はその場で透明なパネルを指で押す
    let background = CheckMenuItem::with_id(
        app,
        "ai-background",
        "裏操作モード（マウスを使わずに裏で操作する）",
        true,
        crate::confirm::background(app.handle()),
        None::<&str>,
    )?;
    app.manage(BackgroundItem(background.clone()));
    // AI に任せる（#14）。使う人が自分のアカウントでログインした Claude Code・Codex・Antigravity を使う
    made.push(("ai", Built::Sub(Submenu::with_id(app, "ai", "AI に任せる", true)?)));
    made.push((
        "ai-claude",
        Built::Item(MenuItem::with_id(
            app,
            "ai-claude",
            format!("Claude Code：{}", crate::ai::TASK),
            true,
            None::<&str>,
        )?),
    ));
    made.push((
        "ai-codex",
        Built::Item(MenuItem::with_id(
            app,
            "ai-codex",
            format!("Codex：{}", crate::ai::TASK),
            true,
            None::<&str>,
        )?),
    ));
    made.push((
        "ai-antigravity",
        Built::Item(MenuItem::with_id(
            app,
            "ai-antigravity",
            format!("Antigravity：{}", crate::ai::TASK),
            true,
            None::<&str>,
        )?),
    ));
    made.push(("ai-stop", Built::Item(MenuItem::with_id(app, "ai-stop", "AI を止める", true, None::<&str>)?)));
    made.push(("ai-background", Built::Check(background)));
    // ふだんの Chrome（ログインしたまま）のタブを操作できるようにする拡張を入れる（`extension.rs`）
    made.push((
        "ai-chrome-extension",
        Built::Item(MenuItem::with_id(
            app,
            "ai-chrome-extension",
            "ふだんの Chrome とつなぐ（拡張を入れる）",
            true,
            None::<&str>,
        )?),
    ));
    // 「動きを見る」は、動きの一覧（`app/src/motions.json`）から作る。設定の画面と同じ一覧
    let list = motion_list();
    let item = |m: &MotionEntry, label: String| MenuItem::with_id(app, m.id.as_str(), label, true, None::<&str>);
    let motions = Submenu::with_id(app, "motions", "動きを見る", true)?;
    for m in list.iter().filter(|m| m.group == "motion" && m.set.is_none()) {
        motions.append(&item(m, m.label.clone())?)?;
    }
    let music = Submenu::with_id(app, "motions-music", "音楽の動き", true)?;
    for m in list.iter().filter(|m| m.set.is_some()) {
        music.append(&item(m, m.label.clone())?)?;
    }
    made.push(("motions-music", Built::Sub(music)));
    for m in list.iter().filter(|m| m.group == "state") {
        motions.append(&item(m, format!("状態：{}", m.label))?)?;
    }
    motions.append(&PredefinedMenuItem::separator(app)?)?;
    made.push(("motions", Built::Sub(motions.clone())));
    // 待機の動き（何も指示がないあいだの動き）。待ち時間を飛ばすか、動きを1つずつ見る
    let idle = Submenu::with_id(app, "idle", "待機を見る", true)?;
    for m in list.iter().filter(|m| m.group == "idle") {
        idle.append(&item(m, m.label.clone())?)?;
    }
    made.push(("idle", Built::Sub(idle)));
    let characters = Submenu::with_id(app, "characters", "キャラを替える", true)?;
    for CharacterEntry { id, name } in character_list() {
        characters.append(&MenuItem::with_id(
            app,
            format!("character-{id}"),
            name,
            true,
            None::<&str>,
        )?)?;
    }
    made.push(("characters", Built::Sub(characters)));
    // ルーティン（#162）を、時刻を待たずに出す。できたら NEMU. の頭に「！」が出る
    made.push((
        "routine-try",
        Built::Item(MenuItem::with_id(app, "routine-try", "ルーティンを試す（「！」を出す）", true, None::<&str>)?),
    ));
    // 影をつけるかどうかは体が覚えている（次に起動したときも同じ）。はじめのチェックは体の知らせで合わせる
    let shadow = CheckMenuItem::with_id(app, "shadow", "影をつける", true, true, None::<&str>)?;
    app.manage(ShadowItem(shadow.clone()));
    made.push(("shadow", Built::Check(shadow)));
    // いま動いているアニメーションの名前の札（#241）。オン・オフは体が覚えている（設定の画面でも変えられる）ので、チェックにはしない
    made.push((
        "motion-label",
        Built::Item(MenuItem::with_id(app, "motion-label", "動きの名前を出す・消す", true, None::<&str>)?),
    ));
    // ネムに見せるもの（`see/`）を、1 時間、全部止める
    let see_pause = CheckMenuItem::with_id(app, "see-pause", SEE_PAUSE, true, crate::see::paused(app.handle()), None::<&str>)?;
    app.manage(SeePauseItem(see_pause.clone()));
    made.push(("see-pause", Built::Check(see_pause)));
    made.push((
        "hide",
        Built::Check(CheckMenuItem::with_id(app, "hide", "NEMU. を隠す", true, false, None::<&str>)?),
    ));
    let menu = place(app, made)?;
    // 「動きを見る」のいちばん下（「待機を見る」のあと）に、マウスとあそぶ（マウスを追いかける・カーソルになる）
    motions.append(&PredefinedMenuItem::separator(app)?)?;
    for m in list.iter().filter(|m| m.group == "pointer") {
        motions.append(&item(m, m.label.clone())?)?;
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&quit)?;
    let tray = TrayIconBuilder::with_id(crate::app_icon::TRAY_ID)
        .icon(crate::app_icon::image(&crate::app_icon::current(
            app.handle(),
        ))?)
        .tooltip("NEMU.")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => request_quit(app),
            _ if is_quitting() => {}
            "demo" => crate::demo::start(app),
            "house" => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(e) = crate::settings::open_settings(app).await {
                        eprintln!("家のウィンドウを開けなかった: {e}");
                    }
                });
            }
            "place" => crate::place::toggle(app, crate::place::Who::Nemu),
            "place-nelka" => crate::place::toggle(app, crate::place::Who::Nelka),
            "ai-claude" => {
                crate::ai::start(app, crate::cli::Brain::Claude, crate::ai::TASK, crate::ai::Report::Bubble);
            }
            "ai-codex" => {
                crate::ai::start(app, crate::cli::Brain::Codex, crate::ai::TASK, crate::ai::Report::Bubble);
            }
            "ai-antigravity" => {
                crate::ai::start(app, crate::cli::Brain::Antigravity, crate::ai::TASK, crate::ai::Report::Bubble);
            }
            "ai-stop" => crate::ai::stop(),
            "ai-chrome-extension" => crate::extension::open_install(app),
            "ai-background" => {
                let on = app.state::<BackgroundItem>().0.is_checked().unwrap_or(true);
                if let Err(e) = crate::confirm::set_background_mode(app, on) {
                    eprintln!("裏操作モードを残せなかった: {e}");
                }
            }
            // チェックはメニューが先に切り替えている。`show_see_pause` が、実際の様子に合わせ直す
            "see-pause" => {
                if let Err(e) = crate::see::toggle_pause(app) {
                    crate::perform::say(app, &e, crate::messages::Emotion::Sad);
                }
            }
            "hide" => {
                if let Some(window) = app.get_webview_window("main") {
                    let hide = !HIDDEN.load(Ordering::Relaxed);
                    let shown = if hide { window.hide() } else { window.show() };
                    match shown {
                        Ok(()) => HIDDEN.store(hide, Ordering::Relaxed),
                        Err(e) => eprintln!("NEMU. を隠せなかった: {e}"),
                    }
                }
            }
            "motion-label" => send_to_body(app, BodyCommand::MotionLabel { on: None }),
            "routine-try" => crate::routine::try_first(app),
            // チェックはメニューが先に切り替えている。体に伝え、体からの知らせでチェックをもう一度合わせる
            "shadow" => {
                let on = app.state::<ShadowItem>().0.is_checked().unwrap_or(true);
                send_to_body(app, BodyCommand::SetShadow { on });
            }
            id => {
                if let Some(character) = id.strip_prefix("character-") {
                    // ネムとネルカは、選んだほうをデスクトップに出す（一方だけ）。話す相手の記憶も、そのキャラのものにする（#358）
                    crate::place::choose_character(app, character);
                } else {
                    play_motion(app, id);
                }
            }
        });
    tray.build(app)?;
    Ok(())
}

/// メニューの「影をつける」のチェックを、体の影に合わせる
pub fn show_shadow(app: &AppHandle, on: bool) {
    if let Some(item) = app.try_state::<ShadowItem>() {
        if let Err(e) = item.0.set_checked(on) {
            eprintln!("影のチェックを変えられなかった: {e}");
        }
    }
}

/// `who` の項目の文言。`out` はデスクトップに出ているキャラ
fn place_label(who: crate::place::Who, out: Option<crate::place::Who>) -> String {
    if out == Some(who) {
        format!("{}を部屋に戻す", who.name())
    } else {
        format!("{}をデスクトップに出す", who.name())
    }
}

/// メニューの「ネム（ネルカ）を部屋に戻す／デスクトップに出す」の文言を合わせる
pub fn show_place(app: &AppHandle, out: Option<crate::place::Who>) {
    if let Some(items) = app.try_state::<PlaceItems>() {
        for (who, item) in &items.0 {
            if let Err(e) = item.set_text(place_label(*who, out)) {
                eprintln!("メニューの文言を変えられなかった: {e}");
            }
        }
    }
}

/// メニューの「裏操作モード」のチェックを合わせる
pub fn show_background(app: &AppHandle, on: bool) {
    if let Some(item) = app.try_state::<BackgroundItem>() {
        let _ = item.0.set_checked(on);
    }
}

/// メニューの「ちょっと見ないで」のチェックを合わせる
pub fn show_see_pause(app: &AppHandle, on: bool) {
    if let Some(item) = app.try_state::<SeePauseItem>() {
        let _ = item.0.set_checked(on);
    }
}

/// 通話の相手の声を聞いているあいだ、タスクトレイのアイコンの説明と「ちょっと見ないで」に印を出す
pub fn show_listening(app: &AppHandle, on: bool) {
    if let Some(item) = app.try_state::<SeePauseItem>() {
        let _ = item.0.set_text(if on { "通話の相手の声を聞いている（押すと止める）" } else { SEE_PAUSE });
    }
    if let Some(tray) = app.tray_by_id(crate::app_icon::TRAY_ID) {
        let _ = tray.set_tooltip(Some(if on { "NEMU.：通話の相手の声を聞いている" } else { "NEMU." }));
    }
}

/// タスクトレイと設定画面から同じ動きを実行する。
pub fn play_motion(app: &AppHandle, id: &str) -> bool {
    if is_quitting() {
        return false;
    }
    match id {
        "motion-walk" => walk(app),
        "motion-jump" => send_to_body(app, BodyCommand::Jump { id: None }),
        "motion-crouch" => send_to_body(
            app,
            BodyCommand::Crouch {
                id: None,
                seconds: None,
            },
        ),
        "motion-tap" => send_to_body(
            app,
            BodyCommand::Tap {
                id: None,
                x: None,
                y: None,
                front: false,
            },
        ),
        "motion-stretch" => send_to_body(
            app,
            BodyCommand::PressSample {
                style: PressStyle::Stretch,
            },
        ),
        "motion-leap" => send_to_body(
            app,
            BodyCommand::PressSample {
                style: PressStyle::Leap,
            },
        ),
        "motion-squat-press" => send_to_body(
            app,
            BodyCommand::PressLowSample {
                how: LowSample::Squat,
            },
        ),
        "motion-prone-press" => send_to_body(
            app,
            BodyCommand::PressLowSample {
                how: LowSample::Prone,
            },
        ),
        "motion-drop-press" => send_to_body(
            app,
            BodyCommand::PressLowSample {
                how: LowSample::Drop,
            },
        ),
        "motion-scroll" => send_to_body(
            app,
            BodyCommand::Scroll {
                id: None,
                direction: ScrollDirection::Down,
                seconds: None,
            },
        ),
        "motion-type" => send_to_body(
            app,
            BodyCommand::TypeText {
                id: None,
                text: "明日の天気".into(),
                x: None,
                y: None,
            },
        ),
        "motion-pocket" => send_to_body(
            app,
            BodyCommand::Pocket {
                id: None,
                x: None,
                y: None,
                width: None,
                height: None,
                title: Some("明日の天気".into()),
                style: Some(PocketStyle::Pop),
            },
        ),
        "motion-open-tab" => send_to_body(
            app,
            BodyCommand::OpenTab {
                id: None,
                x: None,
                y: None,
                width: None,
                height: None,
                title: Some("明日の天気".into()),
            },
        ),
        "motion-fold" => send_to_body(
            app,
            BodyCommand::Pocket {
                id: None,
                x: None,
                y: None,
                width: None,
                height: None,
                title: Some("明日の天気".into()),
                style: Some(PocketStyle::Fold),
            },
        ),
        "motion-panel" => {
            let on = !PANEL.fetch_xor(true, Ordering::Relaxed);
            send_to_body(app, BodyCommand::Panel { on });
        }
        "motion-hop" => sample(app, SampleMotion::Hop),
        "motion-grab" => sample(app, SampleMotion::Grab),
        "motion-head-bump" => sample(app, SampleMotion::HeadBump),
        "motion-spin" => sample(app, SampleMotion::Spin),
        "motion-pat" => sample(app, SampleMotion::Pat),
        "motion-groove" => sample(app, SampleMotion::Groove),
        "motion-groove-slow" => sample(app, SampleMotion::GrooveSlow),
        "groove-twist" => sample(app, SampleMotion::GrooveTwist),
        "groove-swing" => sample(app, SampleMotion::GrooveSwing),
        "groove-march" => sample(app, SampleMotion::GrooveMarch),
        "groove-clap" => sample(app, SampleMotion::GrooveClap),
        "groove-jump" => sample(app, SampleMotion::GrooveJump),
        "groove-rock" => sample(app, SampleMotion::GrooveRock),
        "groove-lull" => sample(app, SampleMotion::GrooveLull),
        "groove-snap" => sample(app, SampleMotion::GrooveSnap),
        "groove-akimbo" => sample(app, SampleMotion::GrooveAkimbo),
        "groove-heart" => sample(app, SampleMotion::GrooveHeart),
        "groove-mixes" => sample(app, SampleMotion::GrooveMixes),
        "groove-dance" => sample(app, SampleMotion::Dance),
        "groove-dance-hype" => sample(app, SampleMotion::DanceHype),
        "groove-dance-some" => sample(app, SampleMotion::DanceSome),
        "motion-sit" => send_to_body(app, BodyCommand::Sit { on: Some(true) }),
        "motion-stand-up" => send_to_body(app, BodyCommand::Sit { on: Some(false) }),
        "motion-enter" => sample(app, SampleMotion::Enter),
        "motion-exit" => sample(app, SampleMotion::Exit),
        "motion-say" => send_to_body(app, BodyCommand::SaySample),
        "motion-stroll" => send_to_body(app, BodyCommand::StrollNow),
        "headphones-on" => send_to_body(app, BodyCommand::Headphones { action: "on".to_string() }),
        "headphones-off" => send_to_body(app, BodyCommand::Headphones { action: "off".to_string() }),
        "headphones-press" => send_to_body(app, BodyCommand::Headphones { action: "press".to_string() }),
        "headphones-full" => send_to_body(app, BodyCommand::Headphones { action: "full".to_string() }),
        id if id.starts_with("idle-") => {
            let act = &id["idle-".len()..];
            send_to_body(
                app,
                BodyCommand::Idle {
                    act: (act != "skip").then(|| act.to_string()),
                },
            );
        }
        "state-thinking" => show_state(app, AgentState::Thinking, None),
        "state-working" => show_state(app, AgentState::Working, None),
        "state-waiting" => show_state(app, AgentState::Waiting, None),
        "state-done" => show_state(app, AgentState::Done, None),
        "state-trouble" => show_state(app, AgentState::Trouble, None),
        "state-idle" => show_state(app, AgentState::Idle, None),
        "react-success" => send_to_body(app, BodyCommand::React { kind: Reaction::Success }),
        "react-failure" => send_to_body(app, BodyCommand::React { kind: Reaction::Failure }),
        "react-waiting" => send_to_body(app, BodyCommand::React { kind: Reaction::Waiting }),
        "react-search" => send_to_body(app, BodyCommand::React { kind: Reaction::Search }),
        "follow-chase" => follow(app, FollowMode::Chase),
        "follow-become" => follow(app, FollowMode::Become),
        "follow-off" => follow(app, FollowMode::Off),
        _ => return false,
    }
    true
}

fn sample(app: &AppHandle, motion: SampleMotion) {
    send_to_body(app, BodyCommand::Sample { motion });
}

fn follow(app: &AppHandle, mode: FollowMode) {
    send_to_body(app, BodyCommand::FollowCursor { mode });
}

/// NEMU. のウィンドウの大きさ（CSS ピクセル）
fn css_size(app: &AppHandle) -> Option<(f64, f64)> {
    let window = app.get_webview_window("main")?;
    let size = window.inner_size().ok()?;
    let scale = window.scale_factor().ok()?;
    Some((
        f64::from(size.width) / scale,
        f64::from(size.height) / scale,
    ))
}

/// 画面の左の 3 割のところと、右の端の近く（最初に立っている場所）へ、交互に歩く
fn walk(app: &AppHandle) {
    let Some((width, _)) = css_size(app) else {
        return;
    };
    let left = WALK_LEFT.fetch_xor(true, Ordering::Relaxed);
    let x = if left { width * 0.3 } else { width - 200.0 };
    send_to_body(
        app,
        BodyCommand::WalkTo {
            id: None,
            x,
            y: 0.0,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// キャラの一覧（フロントエンドと同じファイル）が読めて、最初に出すキャラ（nemu）が入っている
    #[test]
    fn reads_character_list() {
        let list = character_list();
        assert!(list.iter().any(|c| c.id == "nemu"));
        assert!(list.iter().all(|c| !c.id.is_empty() && !c.name.is_empty()));
    }

    /// 動きの一覧（app/src/motions.json）が読めて、どの項目もメニューのどこかに出る
    #[test]
    fn motion_list_is_readable() {
        let list = motion_list();
        assert!(!list.is_empty());
        for m in &list {
            assert!(["motion", "state", "idle", "pointer"].contains(&m.group.as_str()), "{} の group", m.id);
            assert!(!m.label.is_empty(), "{} の label", m.id);
        }
    }
}
