//! 題名と画面（決定 095 の「中身まで見せるもの」）を、見る係に見せる。
//!
//! 見せるのは、使う人が頼んだとき（「画面見て」と言う・チャットの「見せる」を押す）と、ネムが見たくなったとき（1 日 `DAILY` 回まで）だけ。
//! ふだんの会話では呼ばない。使う人がチャットを開いているあいだは NEMU. のウィンドウが前にあるので、その前に使っていたウィンドウを見る。
//! そのために、題名か画面がオンのあいだだけ、いま使っているウィンドウを覚えておく（メモリにだけ。止めたら捨てる）。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::except::{Hide, Seen};
use super::front::Seat;
use super::look::Shown;
use super::{may, Kind};

/// ウィンドウが替わったかを見る間隔
const EVERY: Duration = Duration::from_secs(2);
/// これより短く前に出ただけのものは、「ひとつ前」に数えない
const PASSING: Duration = Duration::from_secs(3);
/// ネムが自分から見るまでに、同じアプリを使っている長さ・前に見てからの長さ
const SETTLED: Duration = Duration::from_secs(4 * 60);
const APART: Duration = Duration::from_secs(40 * 60);
/// 見られるようになってから、見たくなるまでの長さの目安（この間隔で 1 回。仮の値）
const WANTS_EVERY: Duration = Duration::from_secs(15 * 60);
/// 使う人がこれより長く何も触っていなければ、自分から見ない
const AWAY: Duration = Duration::from_secs(5 * 60);
/// 話しかけた・話しかけられたあと、自分から見るのを待つ長さ（分）
const AFTER_TALK: i64 = 10;
/// ネムが自分から見る回数の、1 日の上限（仮の値）
pub const DAILY: u32 = 10;
/// 見せるものを集める長さの上限
const TAKE_LIMIT: Duration = Duration::from_secs(15);
/// 続きを聞かれたとみる長さ
const FOLLOW: Duration = Duration::from_secs(5 * 60);

/// 使っているウィンドウ
struct Sitting {
    seat: Seat,
    /// 題名が、いまのものになったとき
    since: Instant,
    /// このアプリを使いはじめたとき
    app_since: Instant,
}

#[derive(Default)]
struct Eyes {
    now: Option<Sitting>,
    /// ひとつ前に使っていた、別のウィンドウ
    before: Option<Seat>,
    /// 最後に見せたとき・その話（使う人のことば、返事）
    looked: Option<Instant>,
    last: Option<(Instant, String, String)>,
}

static EYES: Mutex<Eyes> = Mutex::new(Eyes { now: None, before: None, looked: None, last: None });

fn eyes() -> std::sync::MutexGuard<'static, Eyes> {
    EYES.lock().unwrap_or_else(|e| e.into_inner())
}

impl Eyes {
    /// いま前にあるもの。ウィンドウも題名も同じなら、タブだけを新しくする
    fn sat(&mut self, seat: Seat, at: Instant) {
        match &mut self.now {
            Some(now) if now.seat.window == seat.window => now.seat = seat,
            _ => self.moved(seat, at),
        }
    }

    /// 前にあるウィンドウか、その題名が替わった
    fn moved(&mut self, seat: Seat, at: Instant) {
        let same_app = self.now.as_ref().filter(|old| old.seat.exe == seat.exe).map(|old| old.app_since);
        if let Some(old) = self.now.take() {
            if at.duration_since(old.since) >= PASSING && old.seat.window.hwnd != seat.window.hwnd {
                self.before = Some(old.seat);
            }
        }
        self.now = Some(Sitting { seat, since: at, app_since: same_app.unwrap_or(at) });
    }
}

/// 題名か画面を、見せてよいか
pub fn on(app: &AppHandle) -> bool {
    may(app, Kind::Screen) || may(app, Kind::Titles)
}

/// 覚えていたウィンドウと、見た話を捨てる（オフにした・「ちょっと見ないで」・チャットの記録を消した）
pub fn clear() {
    *eyes() = Eyes::default();
}

/// 「〜は忘れて」と言われたことばを含む話を捨てる
pub fn forget(words: &[String]) {
    let mut eyes = eyes();
    let hit = |text: &str| words.iter().any(|w| !w.is_empty() && text.contains(w.as_str()));
    if eyes.last.as_ref().is_some_and(|(_, asked, reply)| hit(asked) || hit(reply)) {
        eyes.last = None;
    }
    if eyes.before.as_ref().is_some_and(|seat| hit(&seat.window.title)) {
        eyes.before = None;
    }
}

/// 使うウィンドウを覚え、ネムが見たくなったら見せる
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut dice = chrono::Utc::now().timestamp_subsec_nanos();
        loop {
            std::thread::sleep(EVERY);
            if !on(&app) {
                clear();
                continue;
            }
            if let Some(window) = super::front::window() {
                let known = eyes().now.as_ref().is_some_and(|now| now.seat.window == window && !super::front::is_chrome(&now.seat.exe));
                // Chrome は、同じ題名のまま別のタブに替わったり、はじめに拡張が答えなかったりするので、毎回聞く
                if !known {
                    let seat = super::front::sit(window);
                    // 調べているあいだに止められていたら、覚えない
                    let mut eyes = eyes();
                    if on(&app) {
                        eyes.sat(seat, Instant::now());
                    }
                }
            }
            dice = dice.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let chance = WANTS_EVERY.as_secs() / EVERY.as_secs();
            if u64::from(dice >> 8) % chance == 0 && wants(&app) {
                crate::chat::wants_to_look(&app);
            }
        }
    });
}

/// ネムが、いま自分から見てよいか
fn wants(app: &AppHandle) -> bool {
    use crate::memory::Owner;
    let settled = {
        let eyes = eyes();
        eyes.now.as_ref().is_some_and(|now| now.app_since.elapsed() >= SETTLED) && eyes.looked.is_none_or(|at| at.elapsed() >= APART)
    };
    settled
        && super::wanted_left(app) > 0
        && crate::memory::active() == Owner::Nemu
        && crate::typing::idle().is_some_and(|idle| idle < AWAY)
        && !crate::hear::call::on()
        && !crate::voice::speaking()
        && !crate::talk::hold(Owner::Nemu, AFTER_TALK, "画面を見る")
}

/// 見せなかったわけ。NEMU. が言う
fn why_not(seen: Seen) -> &'static str {
    match seen {
        Seen::Talking => "だれかと話してる画面みたいだから、見ないでおくね。",
        Seen::Hidden(Hide::Own) => "ネムのウィンドウしか見えない。見せたいのを一度前に出してから、もう一回言って。",
        Seen::Hidden(Hide::Unread) => "見ようとしたら、画面が替わっちゃった。一度前に出してから、もう一回言って。",
        Seen::Hidden(Hide::Browser) => "ふつうのタブか確かめられなかったから、見てない。拡張をつないだ Chrome のタブなら見られるよ。",
        Seen::Hidden(Hide::UnknownApp) => "知らないアプリだから、見てない。見せてよければ、設定の「見せるもの」で決めて。",
        Seen::Hidden(Hide::Password | Hide::PasswordUnknown | Hide::Login | Hide::Secret) => "パスワードが見えるかもしれない画面だから、見ないでおくね。",
        Seen::Hidden(Hide::Payment) => "お金の画面みたいだから、見ないでおくね。",
        Seen::Hidden(_) | Seen::Show => "この画面は、見ないことになってる。",
    }
}

/// 見せるもの一式と、撮ってから渡すまでに確かめ直すこと
pub struct Taken {
    pub shown: Shown,
    pub kinds: Vec<Kind>,
}

/// 覚えているウィンドウを見分けて、見せてよければ、オンの種類だけを集める。だめなら、わけ
pub fn take(app: &AppHandle) -> Result<Taken, &'static str> {
    let seat = match super::front::window() {
        // 声で頼まれたときなど、NEMU. のウィンドウが前になければ、いま前にあるもの
        Some(window) => super::front::sit(window),
        None => {
            let known = eyes().now.as_ref().map(|now| now.seat.clone());
            super::front::behind(known.as_ref()).ok_or(why_not(Seen::Hidden(Hide::Own)))?
        }
    };
    let check = || super::judge(app, &super::front::check(&seat));
    match check() {
        Seen::Show => {}
        seen => return Err(why_not(seen)),
    }
    let mut taken = Taken { shown: Shown::default(), kinds: Vec::new() };
    if may(app, Kind::Titles) {
        taken.kinds.push(Kind::Titles);
        taken.shown.words.push(("いま使っているウィンドウの題名", seat.window.title.clone()));
        // いまも開いていて、題名も同じで、いま見分け直しても見せてよいものだけ
        let before = eyes().before.clone().filter(|before| before.window.hwnd != seat.window.hwnd);
        if let Some(before) = before.filter(|before| super::judge(app, &super::front::check(before)) == Seen::Show) {
            taken.shown.words.push(("そのすぐ前に使っていたウィンドウの題名", before.window.title));
        }
    }
    if may(app, Kind::Screen) {
        let picture = same_after(|| super::front::picture(&seat).map_err(|()| "画面をうまく撮れなかった。もう一回言って。"), check)?;
        taken.kinds.push(Kind::Screen);
        taken.shown.picture = Some(("image/jpeg", picture));
    }
    if taken.kinds.is_empty() {
        return Err("いまは、見せてもらってないよ。");
    }
    Ok(taken)
}

/// 撮ったあとに、もう一度見分ける。撮るあいだにページや題名が替わっていたら捨てる
fn same_after<T>(shoot: impl FnOnce() -> Result<T, &'static str>, check: impl FnOnce() -> Seen) -> Result<T, &'static str> {
    let taken = shoot()?;
    match check() {
        Seen::Show => Ok(taken),
        seen => Err(why_not(seen)),
    }
}

/// `take` を、`TAKE_LIMIT` までで切り上げる。相手のアプリや拡張が答えないと、いつまでも戻らないことがあるため。
/// 途中で止められたら（`ticket` から変わったら）、わけも言わずにやめる
pub fn take_in_time(app: &AppHandle, ticket: u64) -> Result<Taken, &'static str> {
    let (send, taken) = std::sync::mpsc::channel();
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = send.send(take(&app));
    });
    wait(&taken, TAKE_LIMIT, || super::look::ticket() != ticket)
}

fn wait<T>(taken: &std::sync::mpsc::Receiver<Result<T, &'static str>>, limit: Duration, stopped: impl Fn() -> bool) -> Result<T, &'static str> {
    let since = Instant::now();
    loop {
        if stopped() {
            return Err("");
        }
        match taken.recv_timeout(Duration::from_millis(100)) {
            Ok(answer) => return answer,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) if since.elapsed() < limit => {}
            Err(_) => return Err("画面がなかなか返事をしなくて、見られなかった。"),
        }
    }
}

/// 渡す大きさ（バイト）
pub fn size(shown: &Shown) -> usize {
    shown.words.iter().map(|(_, text)| text.len()).sum::<usize>() + shown.picture.as_ref().map_or(0, |(_, bytes)| bytes.len())
}

/// さっき見た話の続きなら、その話。見る係は前のことを覚えていないので、一緒に渡す
pub fn earlier() -> Option<(&'static str, String)> {
    let (_, asked, reply) = eyes().last.clone().filter(|(at, ..)| at.elapsed() < FOLLOW)?;
    Some(("さっき見たときの話", format!("使う人：{}\nあなた：{reply}", if asked.is_empty() { "（何も言っていない）" } else { &asked })))
}

/// 見せる前に：見せたとき（ネムが自分から見る間隔に使う）
pub fn looking() {
    eyes().looked = Some(Instant::now());
}

pub fn told(asked: &str, reply: &str) {
    eyes().last = Some((Instant::now(), asked.to_string(), reply.to_string()));
}

/// 見てほしいと頼んだことばか。文の全部が「（この画面を）見て」「画面どう思う」の形のときだけ。
/// ほかのことばが 1 つでも付いていれば（「この画面で操作して」「見てくるね」）、いつもの頭脳に渡す
pub fn asks(text: &str) -> bool {
    let mut looks = false;
    for part in parts(text) {
        // 「画面、見て」の前のほうは、それだけでは頼みにならない
        if CALLS.contains(&part.as_str()) || SCREENS.contains(&part.as_str()) || part == "これ" {
            continue;
        }
        // 「これ見て、どう思う？」の後ろのほう
        if !(looks && (THINK.contains(&part.as_str()) || ["なにこれ", "何これ", "これなに", "これ何"].contains(&part.as_str()))) {
            if !asks_part(&part) {
                return false;
            }
            looks = true;
        }
    }
    looks
}

const CALLS: &[&str] = &["ねえ", "ねぇ", "ね", "ネム", "ねむ", "NEMU", "あのさ", "ほら", "おい"];
const SCREENS: &[&str] = &["画面", "この画面", "いまの画面", "今の画面", "このページ", "このサイト", "このウィンドウ", "いま見てるの", "今見てるの", "いま見てるやつ", "今見てるやつ", "いま見てるページ", "今見てるページ"];
const LOOKS: &[&str] = &["見て", "みて", "見てみて", "見てよ", "見てね", "見てくれる", "見てくれない", "見てください", "見てほしい", "見てどう思う", "見える", "見えてる"];
const THINK: &[&str] = &["どう", "どう思う", "どう見える", "なに", "何", "なにこれ", "何これ", "これなに", "これ何", "なんて書いてある", "何が見える", "なにが見える"];

/// 句読点と空白で分ける
fn parts(text: &str) -> Vec<String> {
    text.split(|c: char| c.is_whitespace() || "、。！？!?…〜,.".contains(c)).filter(|part| !part.is_empty()).map(str::to_string).collect()
}

fn asks_part(part: &str) -> bool {
    let start = CALLS.iter().chain(&["ちょっと"]).filter_map(|call| part.strip_prefix(call)).find(|rest| !rest.is_empty());
    // 「ネムこれ見て」も「これ見て」も
    [Some(part), start].into_iter().flatten().any(|part| {
        let after = |what: &&str| part.strip_prefix(*what).map(|rest| ["を", "は", "って"].iter().find_map(|p| rest.strip_prefix(p)).unwrap_or(rest));
        LOOKS[..8].contains(&part)
            || SCREENS.iter().filter_map(after).any(|rest| LOOKS.contains(&rest) || THINK.contains(&rest))
            || after(&"これ").is_some_and(|rest| LOOKS.contains(&rest))
    })
}

/// 「見ないで」と頼まれたか。文の全部がその形のときだけ（「映画見るなら」「見ないで寝た」では止めない）
pub fn refuses(text: &str) -> bool {
    let parts: Vec<String> = parts(text).into_iter().filter(|part| !CALLS.contains(&part.as_str())).collect();
    let [part] = parts.as_slice() else { return false };
    let Some(before) = ["見ないで", "みないで", "見ないでね", "見ないでよ", "見ないでください", "見ないでほしい", "見るな"].iter().find_map(|end| part.strip_suffix(end)) else { return false };
    ["", "ちょっと", "いまは", "今は", "しばらく", "画面", "画面は", "画面を", "この画面", "この画面は", "これは", "これ", "こっち", "もう"].contains(&before)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::see::front::Window;

    #[test]
    fn only_a_clear_request_looks() {
        for text in ["画面見て", "見て", "ねえ、この画面どう思う？", "いま見てるの、見て。これなに？", "これ見て！", "このページ見て", "ちょっと見て", "ネムこれ見て", "この画面を見てくれる？", "画面、見て"] {
            assert!(asks(text), "{text}");
        }
        for text in [
            "", "ねえ", "おはよう", "これ何の曲？", "これなに？", "昨日の映画見てた？", "これ見てた？", "これ見てない", "画面が暗い", "この画面で操作して", "このメール読んで", "画面の明るさ、設定で直して",
            "画面見ないで", "この画面を見て、書いてある通りに保存して", "ちょっと見てくるね", "今見てる動画おもしろい", "画面見てると疲れる", "この画面見て、予定に入れて", "これ見てどうするの", "見てたよ", "どう思う？",
        ] {
            assert!(!asks(text), "{text}");
        }
    }

    #[test]
    fn only_a_clear_no_stops_everything() {
        for text in ["見ないで", "いまは見ないで", "見ないでね", "ネム、見ないで！", "画面は見ないで", "見るな"] {
            assert!(refuses(text), "{text}");
        }
        for text in ["見て", "映画見るなら何がいい？", "昨日はテレビ見ないで寝た", "見ないでいいよ、あとで話す", "ネタバレ見ないで見たい"] {
            assert!(!refuses(text), "{text}");
        }
    }

    fn seat(hwnd: isize, exe: &str, title: &str) -> Seat {
        Seat { window: Window { hwnd, pid: 1, title: title.into() }, exe: exe.into(), tab: None }
    }

    #[test]
    fn the_one_before_is_another_window_that_stayed_a_while() {
        let mut eyes = Eyes::default();
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let before = |eyes: &Eyes| eyes.before.as_ref().map(|seat| seat.window.title.clone());
        eyes.moved(seat(1, "Code.exe", "a.rs"), at(0));
        eyes.moved(seat(1, "Code.exe", "b.rs"), at(10));
        assert_eq!(before(&eyes), None, "同じウィンドウの前の題名は、確かめ直せないので渡さない");
        assert_eq!(eyes.now.as_ref().unwrap().app_since, at(0), "同じアプリの中で題名が替わっても、使っている長さは続く");
        eyes.moved(seat(2, "chrome.exe", "通りすがり"), at(20));
        assert_eq!(before(&eyes).as_deref(), Some("b.rs"));
        eyes.moved(seat(1, "Code.exe", "c.rs"), at(21));
        assert_eq!(before(&eyes).as_deref(), Some("b.rs"), "少し前に出ただけのものは、数えない");
    }

    #[test]
    fn the_same_title_only_renews_the_tab() {
        let mut eyes = Eyes::default();
        let start = Instant::now();
        eyes.sat(seat(1, "chrome.exe", "例"), start);
        let tab = super::super::except::Tab { id: 7, ..Default::default() };
        eyes.sat(Seat { tab: Some(tab), ..seat(1, "chrome.exe", "例") }, start + Duration::from_secs(9));
        let now = eyes.now.as_ref().unwrap();
        assert_eq!((now.seat.tab.as_ref().unwrap().id, now.since), (7, start));
    }

    #[test]
    fn a_picture_is_thrown_away_when_the_window_changed_meanwhile() {
        assert_eq!(same_after(|| Ok(1), || Seen::Show), Ok(1));
        for seen in [Seen::Talking, Seen::Hidden(Hide::Unread), Seen::Hidden(Hide::Password)] {
            assert!(same_after(|| Ok(1), || seen).is_err());
        }
    }

    #[test]
    fn waiting_ends_when_stopped_or_too_long() {
        let (_send, never) = std::sync::mpsc::channel::<Result<u8, &str>>();
        let started = Instant::now();
        assert_eq!(wait(&never, Duration::from_secs(60), || started.elapsed() > Duration::from_millis(50)), Err(""));
        assert!(wait(&never, Duration::from_millis(50), || false).unwrap_err().contains("返事をしなくて"));
        let (send, soon) = std::sync::mpsc::channel();
        send.send(Ok(3)).unwrap();
        assert_eq!(wait(&soon, Duration::from_secs(1), || false), Ok(3));
        assert_eq!(wait(&soon, Duration::from_secs(1), || true), Err(""), "止めたあとに届いても、使わない");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn what_was_said_is_forgotten_on_request() {
        told("これなに", "猫の絵だね");
        assert!(earlier().unwrap().1.contains("猫の絵"));
        forget(&["犬".into()]);
        assert!(earlier().is_some());
        forget(&["猫".into()]);
        assert!(earlier().is_none());
    }
}
