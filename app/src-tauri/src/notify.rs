//! デスクトップ通知（#621）：ネム・ネルカ・グループのメッセージや、AI に任せた作業の結果を、Windows の通知（トースト）で知らせる。
//!
//! 設定の「通知」で、オフ・重要なものだけ・すべて を選ぶ（はじめは重要なものだけ）。アプリのデータのフォルダの `notify-settings.json` に残す。
//! - 重要なもの：使う人に聞くこと（取り消せない操作の確認、任せた作業で確かめたいこと）、AI に任せた作業の結果（できた・できなかった）、
//!   ルーティンの「！」。使う人がほかのことをしていても、返事やひと手間が要るもの
//! - すべて：それに加えて、チャットの返事と、箱庭から兄妹がグループに送った LINE・写真（`Kind::Chatter`。音は鳴らさない）
//!
//! チャットのウィンドウがいちばん前にあるとき（使う人がチャットを見ている）は、チャットに出るものは通知しない（`in_chat`）。
//! チャットに出ないもの（ルーティンの「！」など）は、チャットを見ていても通知する（NEMU. はウィンドウのうしろかもしれない）。
//! 続けて届いたメッセージ（グループの掛け合い・続けて送る発言）は、部屋ごとに `GATHER` のあいだまとめて 1 つの通知にする。
//! 通知を押すと、チャットのウィンドウを開いて、その部屋を出す（`chat-open-room`）。

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::chat::Room;
use crate::memory::{self, Owner};

/// 続けて届いたメッセージをまとめる長さ。グループの次の子の返事や、続けて送る発言（0.6〜1.8 秒の間）を 1 つの通知にする
const GATHER: Duration = Duration::from_millis(2500);
/// 通知に出す、1 つの発言の長さ（Windows は 3〜4 行より先を切る）
const LINE_CHARS: usize = 80;
/// 1 つの通知に出す発言の数（新しいほうから）
const LINES_SHOWN: usize = 3;

/// どこまで通知するか（設定の「通知」）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Off,
    #[default]
    Important,
    All,
}

/// 通知の種類
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// 使う人に聞くこと・任せた作業の結果・ルーティンの「！」
    Important,
    /// 使う人の話しかけへの返事
    Reply,
    /// 箱庭から兄妹が勝手に送ってくる LINE・写真（音を鳴らさない）
    Chatter,
}

fn allowed(level: Level, kind: Kind) -> bool {
    match level {
        Level::Off => false,
        Level::Important => kind == Kind::Important,
        Level::All => true,
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Settings {
    #[serde(default)]
    level: Level,
}

static LEVEL: Mutex<Option<Level>> = Mutex::new(None);

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("notify-settings.json"))
}

fn level(app: &AppHandle) -> Level {
    let mut slot = LEVEL.lock().unwrap_or_else(|e| e.into_inner());
    *slot.get_or_insert_with(|| {
        file(app)
            .and_then(|f| std::fs::read_to_string(f).ok())
            .and_then(|t| serde_json::from_str::<Settings>(&t).ok())
            .unwrap_or_default()
            .level
    })
}

/// 通知 1 つ
#[derive(Debug, Clone, PartialEq)]
#[cfg_attr(not(windows), allow(dead_code))]
struct Toast {
    title: String,
    body: String,
    /// 左上に出す顔
    face: Owner,
    /// 押したら開く部屋
    room: Room,
    /// 音を鳴らす
    sound: bool,
    /// 長く出しておく（返事を待っているとき）
    long: bool,
}

// ---- 知らせる（ほかのモジュールから呼ぶ） ----

/// 重要な知らせ。`owner` の顔で（None なら `room` の子、グループならデスクトップにいる子）、すぐ出す。押すと部屋 `room` を開く。
/// `label` は名前のうしろに付ける、何の知らせか（「任せた作業」など。空なら名前だけ）。
/// `in_chat` はチャットにも出るもの（チャットを見ているあいだは出さない）。`waiting` は使う人の返事を待っているもの
pub fn important(app: &AppHandle, room: Room, owner: Option<Owner>, label: &str, in_chat: bool, waiting: bool, text: &str) {
    if !allowed(level(app), Kind::Important) || (in_chat && chat_in_front(app)) {
        return;
    }
    let face = owner.or(room.partner()).unwrap_or_else(memory::active);
    let title = if label.is_empty() { face.name().to_string() } else { format!("{}（{label}）", face.name()) };
    let body = plain(text, LINE_CHARS * 2);
    if body.is_empty() {
        return;
    }
    show(app, Toast { title, body, face, room, sound: true, long: waiting });
}

/// チャットの返事（使う人が話しかけた部屋 `room` で、`owner` が言ったこと）
pub fn reply(app: &AppHandle, room: Room, owner: Owner, text: &str) {
    gather(app, room, owner, text, Kind::Reply);
}

/// 箱庭から兄妹がグループに送った LINE・写真
pub fn chatter(app: &AppHandle, owner: Owner, text: &str) {
    gather(app, Room::Group, owner, text, Kind::Chatter);
}

/// まだ出していない、部屋 1 つのメッセージ
struct Gathered {
    room: Room,
    /// 言った子とことば（届いた順）
    lines: Vec<(Owner, String)>,
    /// 音を鳴らす（返事がまざっている）
    sound: bool,
}

static GATHERED: Mutex<Vec<Gathered>> = Mutex::new(Vec::new());
/// メッセージが届くたびに増やす。`GATHER` 待って変わっていなければ、まとめて出す
static LAST: AtomicU64 = AtomicU64::new(0);

fn gather(app: &AppHandle, room: Room, owner: Owner, text: &str, kind: Kind) {
    if !allowed(level(app), kind) || text.trim().is_empty() {
        return;
    }
    {
        let mut gathered = GATHERED.lock().unwrap_or_else(|e| e.into_inner());
        let sound = kind == Kind::Reply;
        match gathered.iter_mut().find(|g| g.room == room) {
            Some(g) => {
                g.lines.push((owner, text.to_string()));
                g.sound |= sound;
            }
            None => gathered.push(Gathered { room, lines: vec![(owner, text.to_string())], sound }),
        }
    }
    let mine = LAST.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(GATHER);
        if LAST.load(Ordering::SeqCst) != mine {
            return; // まだ続けて届いている。最後に届いたものの番で出す
        }
        let gathered = std::mem::take(&mut *GATHERED.lock().unwrap_or_else(|e| e.into_inner()));
        // 待っているあいだに設定を替えたり、チャットを開いたりしたら出さない
        if !allowed(level(&app), Kind::Chatter) || chat_in_front(&app) {
            return;
        }
        for g in gathered {
            if let Some(toast) = compose(g.room, &g.lines, g.sound) {
                show(&app, toast);
            }
        }
    });
}

/// 部屋 `room` に届いたメッセージ `lines` を、1 つの通知にする。
/// 個チャは子の名前、グループは「グループ」を題にして、グループの発言には言った子の名前を付ける。多いときは新しい `LINES_SHOWN` 件
fn compose(room: Room, lines: &[(Owner, String)], sound: bool) -> Option<Toast> {
    let lines: Vec<(Owner, String)> =
        lines.iter().map(|(o, t)| (*o, plain(t, LINE_CHARS))).filter(|(_, t)| !t.is_empty()).collect();
    let face = lines.last()?.0;
    let shown = &lines[lines.len().saturating_sub(LINES_SHOWN)..];
    let body = shown
        .iter()
        .map(|(o, t)| if room == Room::Group { format!("{}：{t}", o.name()) } else { t.clone() })
        .collect::<Vec<_>>()
        .join("\n");
    let name = match room.partner() {
        Some(owner) => owner.name(),
        None => "グループ",
    };
    let title = if lines.len() > LINES_SHOWN { format!("{name}（{} 件）", lines.len()) } else { name.to_string() };
    Some(Toast { title, body, face, room, sound, long: false })
}

/// 通知に出せる、ふつうの文にする：写真の印は（写真）に、黒板は（黒板：題名）に、Markdown の飾り（**・`・行頭の #・>・-）は外し、空行をつめて `max` 文字に切る
fn plain(text: &str, max: usize) -> String {
    let mut out = String::new();
    let text = crate::chat::outline(text);
    let mut rest = text.as_str();
    // ［写真：名前］→（写真）
    while let Some(start) = rest.find("［写真：") {
        out.push_str(&rest[..start]);
        match rest[start..].find('］') {
            Some(end) => {
                out.push_str("（写真）");
                rest = &rest[start + end + '］'.len_utf8()..];
            }
            None => {
                rest = "";
            }
        }
    }
    out.push_str(rest);
    let lines: Vec<String> = out
        .lines()
        .map(|line| {
            let line = line.trim().trim_start_matches('#').trim_start_matches('>').trim();
            let line = line.strip_prefix("- ").or_else(|| line.strip_prefix("* ")).unwrap_or(line);
            line.replace("**", "").replace("__", "").replace('`', "")
        })
        .filter(|line| !line.is_empty())
        .collect();
    let joined = lines.join("\n");
    if joined.chars().count() <= max {
        return joined;
    }
    let mut clipped: String = joined.chars().take(max.saturating_sub(1)).collect();
    clipped.push('…');
    clipped
}

/// チャットのウィンドウがいちばん前にあって、使う人が見ているか
fn chat_in_front(app: &AppHandle) -> bool {
    app.get_webview_window("settings").is_some_and(|w| {
        w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(true) && w.is_focused().unwrap_or(false)
    })
}

/// 通知を押した：チャットのウィンドウを開いて（前に出して）、部屋 `room` を出す
#[cfg_attr(not(windows), allow(dead_code))]
fn open(app: &AppHandle, room: Room) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::settings::open_settings(app.clone()).await {
            eprintln!("通知から、チャットのウィンドウを開けなかった: {e}");
            return;
        }
        let _ = app.emit_to("settings", "show-chat", ());
        let _ = app.emit_to("settings", "chat-open-room", room);
    });
}

/// 夜（22 時〜7 時）か。声を小さくする時間（`voice.ts` の isNight）と同じ
#[cfg_attr(not(windows), allow(dead_code))]
fn is_night(hour: u32) -> bool {
    !(7..22).contains(&hour)
}

/// 音を鳴らすか。改善の切り替えの `NIGHT_TOAST` がオンなら、夜は鳴らさない
#[cfg_attr(not(windows), allow(dead_code))]
fn rings(sound: bool) -> bool {
    use chrono::Timelike;
    sound && !(crate::improvements::on(crate::improvements::NIGHT_TOAST) && is_night(chrono::Local::now().hour()))
}

#[cfg(windows)]
fn show(app: &AppHandle, toast: Toast) {
    use tauri_winrt_notification::{Duration as Shown, IconCrop, Sound, Toast as WinToast};
    let id = app_id(app);
    let face = face_file(app, toast.face);
    let app = app.clone();
    // 出すのに COM を使い、少し待つので、呼んだスレッドを止めない
    std::thread::spawn(move || {
        let room = toast.room;
        let opener = app.clone();
        let mut win = WinToast::new(&id)
            .title(&toast.title)
            .text1(&toast.body)
            .sound(rings(toast.sound).then_some(Sound::Default))
            .duration(if toast.long { Shown::Long } else { Shown::Short })
            .on_activated(move |_| {
                open(&opener, room);
                Ok(())
            });
        if let Some(face) = &face {
            win = win.icon(face, IconCrop::Circular, &toast.title);
        }
        if let Err(e) = win.show() {
            eprintln!("通知を出せなかった: {e}");
        }
    });
}

#[cfg(not(windows))]
fn show(_app: &AppHandle, toast: Toast) {
    // Windows のほか（クラウドのテストなど）は出さない
    eprintln!("通知（Windows でだけ出す）：{}：{}", toast.title, toast.body);
}

/// 通知を出すアプリの名前（AppUserModelID）。インストールした NEMU. は、インストーラーがスタートメニューのショートカットに
/// identifier を付けている。`cargo tauri dev` のときはショートカットがないので、PowerShell の名前を借りる
/// （tauri-plugin-notification と同じやり方）
#[cfg(windows)]
fn app_id(app: &AppHandle) -> String {
    let dev = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|d| d.to_string_lossy().to_lowercase()))
        .is_some_and(|dir| dir.ends_with("\\target\\debug") || dir.ends_with("\\target\\release"));
    if dev {
        tauri_winrt_notification::Toast::POWERSHELL_APP_ID.to_string()
    } else {
        app.config().identifier.clone()
    }
}

/// 通知の左上に出す顔（チャットのアイコンと同じ絵）。Windows はファイルの絵しか出せないので、アプリのデータのフォルダに書き出す
#[cfg(windows)]
fn face_file(app: &AppHandle, owner: Owner) -> Option<PathBuf> {
    static WRITTEN: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    let dir = WRITTEN
        .get_or_init(|| {
            let dir = app.path().app_data_dir().ok()?.join("notify");
            std::fs::create_dir_all(&dir).ok()?;
            for (name, bytes) in [
                ("nemu.png", &include_bytes!("../../public/nemu-avatar.png")[..]),
                ("nelka.png", &include_bytes!("../../public/nelka-avatar.png")[..]),
            ] {
                std::fs::write(dir.join(name), bytes).ok()?;
            }
            Some(dir)
        })
        .as_ref()?;
    let name = match owner {
        Owner::Nemu => "nemu.png",
        Owner::Nelka => "nelka.png",
    };
    Some(dir.join(name))
}

// ---- 設定画面から呼ぶコマンド ----

/// いまの通知の設定
#[tauri::command]
pub fn notify_level(app: AppHandle) -> Level {
    level(&app)
}

/// 通知の設定を替えて残す
#[tauri::command]
pub fn set_notify_level(app: AppHandle, level: Level) -> Result<(), String> {
    *LEVEL.lock().unwrap_or_else(|e| e.into_inner()) = Some(level);
    let path = file(&app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(&Settings { level }).map_err(|e| e.to_string())?;
    crate::improvements::write(&path, &text).map_err(|e| e.to_string())
}

/// 試しに 1 つ出す（設定の「試しに出す」）。設定とチャットを見ているかにかかわらず出す
#[tauri::command]
pub fn notify_try(app: AppHandle) {
    let owner = memory::active();
    let body = match owner {
        Owner::Nemu => "通知はこんなふうに出るよ～ 押すとチャットが開くからね",
        Owner::Nelka => "通知はこんなふうに出るよ。押すとチャットが開く",
    };
    show(&app, Toast { title: owner.name().into(), body: body.into(), face: owner, room: Room::with(owner), sound: true, long: false });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn night_is_from_ten_to_seven() {
        let night: Vec<u32> = (0..24).filter(|h| is_night(*h)).collect();
        assert_eq!(night, [0, 1, 2, 3, 4, 5, 6, 22, 23]);
        // 切り替えがオフなら、夜でも鳴らす
        assert!(rings(true) && !rings(false));
    }

    #[test]
    fn levels_let_through_what_they_say() {
        assert!(!allowed(Level::Off, Kind::Important));
        assert!(allowed(Level::Important, Kind::Important));
        assert!(!allowed(Level::Important, Kind::Reply));
        assert!(!allowed(Level::Important, Kind::Chatter));
        assert!(allowed(Level::All, Kind::Reply) && allowed(Level::All, Kind::Chatter));
    }

    #[test]
    fn settings_start_at_important_and_read_back() {
        assert_eq!(serde_json::from_str::<Settings>("{}").unwrap().level, Level::Important);
        let text = serde_json::to_string(&Settings { level: Level::All }).unwrap();
        assert_eq!(text, r#"{"level":"all"}"#);
        assert_eq!(serde_json::from_str::<Settings>(&text).unwrap().level, Level::All);
    }

    #[test]
    fn plain_drops_markdown_and_photo_marks() {
        let text = "## まとめ\n\n- **できた**よ\n`a.docx` を作った［写真：x.jpg］";
        assert_eq!(plain(text, 100), "まとめ\nできたよ\na.docx を作った（写真）");
        assert_eq!(plain("あいうえお", 3), "あい…");
    }

    #[test]
    fn a_direct_room_shows_the_newest_lines_under_the_name() {
        let lines: Vec<(Owner, String)> = (1..=5).map(|i| (Owner::Nemu, format!("{i}"))).collect();
        let toast = compose(Room::Nemu, &lines, true).unwrap();
        assert_eq!(toast.title, "ネム（5 件）");
        assert_eq!(toast.body, "3\n4\n5");
        assert_eq!(toast.face, Owner::Nemu);
    }

    #[test]
    fn the_group_names_who_said_what_and_shows_the_last_face() {
        let lines = vec![(Owner::Nelka, "洗濯物取り込んどいて".to_string()), (Owner::Nemu, "えー".to_string())];
        let toast = compose(Room::Group, &lines, false).unwrap();
        assert_eq!(toast.title, "グループ");
        assert_eq!(toast.body, "ネルカ：洗濯物取り込んどいて\nネム：えー");
        assert_eq!((toast.face, toast.room, toast.sound), (Owner::Nemu, Room::Group, false));
        assert!(compose(Room::Group, &[(Owner::Nemu, "  ".into())], true).is_none());
    }
}
