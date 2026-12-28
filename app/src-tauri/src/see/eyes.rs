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
    /// ひとつ前の題名。見せてよいと見分けたものだけ
    before: Option<String>,
    /// 最後に見せたとき・その話（使う人のことば、返事）
    looked: Option<Instant>,
    last: Option<(Instant, String, String)>,
}

static EYES: Mutex<Eyes> = Mutex::new(Eyes { now: None, before: None, looked: None, last: None });

fn eyes() -> std::sync::MutexGuard<'static, Eyes> {
    EYES.lock().unwrap_or_else(|e| e.into_inner())
}

impl Eyes {
    /// 前にあるウィンドウが替わった。`fine` は、替わる前の題名を見せてよいか
    fn moved(&mut self, seat: Seat, fine: impl FnOnce(&Seat) -> bool, at: Instant) {
        let same_app = self.now.as_ref().filter(|old| old.seat.exe == seat.exe).map(|old| old.app_since);
        if let Some(old) = self.now.take() {
            if at.duration_since(old.since) >= PASSING && old.seat.window.title != seat.window.title && fine(&old.seat) {
                self.before = Some(old.seat.window.title);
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
    if eyes.before.as_deref().is_some_and(hit) {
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
                let known = eyes().now.as_ref().is_some_and(|now| now.seat.window == window);
                if !known {
                    let seat = super::front::sit(window);
                    let fine = |old: &Seat| super::judge(&app, &old.titled()) == Seen::Show;
                    // 調べているあいだに止められていたら、覚えない
                    let mut eyes = eyes();
                    if on(&app) {
                        eyes.moved(seat, fine, Instant::now());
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
        Seen::Hidden(Hide::Unread) => "見ようとしたら、画面が替わっちゃった。もう一回言って。",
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
        None => eyes().now.as_ref().map(|now| now.seat.clone()).ok_or(why_not(Seen::Hidden(Hide::Own)))?,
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
        if let Some(before) = eyes().before.clone().filter(|before| *before != seat.window.title) {
            taken.shown.words.push(("そのすぐ前に使っていたウィンドウの題名", before));
        }
    }
    if may(app, Kind::Screen) {
        let picture = super::front::picture(&seat).map_err(|()| "画面をうまく撮れなかった。もう一回言って。")?;
        // 撮るあいだに、ページや題名が替わっていたら捨てる
        match check() {
            Seen::Show => {}
            seen => return Err(why_not(seen)),
        }
        taken.kinds.push(Kind::Screen);
        taken.shown.picture = Some(("image/jpeg", picture));
    }
    if taken.kinds.is_empty() {
        return Err("いまは、見せてもらってないよ。");
    }
    Ok(taken)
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

/// 見てほしいと頼んだことばか。はっきり「画面を見て」と分かる、短いことばだけ。
/// 操作・読み取りの頼み（「この画面で操作して」「このメール読んで」）は、いつもの頭脳に渡す
pub fn asks(text: &str) -> bool {
    let text: String = text.chars().filter(|c| !c.is_whitespace() && !"、。！？!?…〜".contains(*c)).collect();
    let has = |words: &[&str]| words.iter().any(|w| text.contains(w));
    if text.is_empty() || text.chars().count() > 30 || has(OTHER_WORK) || refuses(&text) {
        return false;
    }
    if ["これ見て", "これみて", "ちょっと見て", "ねえ見て", "ネム見て"].iter().any(|start| text.strip_prefix(start).is_some_and(|rest| !rest.starts_with(['た', 'る', 'い', 'な']))) {
        return true;
    }
    has(&["画面", "いま見てる", "今見てる", "このページ", "このサイト", "このウィンドウ"])
        && has(&["見て", "みて", "見える", "見えてる", "どう思", "なにこれ", "何これ", "これなに", "これ何", "どんな"])
        && !has(&["見てた", "見ててた", "見てなかった", "見てない"])
}

const OTHER_WORK: &[&str] = &["操作", "押し", "クリック", "開い", "開け", "閉じ", "読んで", "読み上げ", "直し", "送っ", "書い", "入力", "調べ", "探し", "メール", "設定", "動かし", "作っ", "保存"];

/// 「見ないで」と言われたか
pub fn refuses(text: &str) -> bool {
    let text = text.trim();
    text.chars().count() <= 20 && ["見ないで", "みないで", "見るな", "見んといて"].iter().any(|w| text.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::see::front::Window;

    #[test]
    fn only_a_clear_request_looks() {
        for text in ["画面見て", "ねえ、この画面どう思う？", "いま見てるの、これなに？", "これ見て！", "このページ見て", "ちょっと見て"] {
            assert!(asks(text), "{text}");
        }
        for text in [
            "", "おはよう", "これ何の曲？", "昨日の映画見てた？", "これ見てた？", "これ見てない", "画面が暗い", "この画面で操作して", "このメール読んで", "画面の明るさ、設定で直して",
            "画面見ないで", "見てほしい画面があるんだけど、明日になったら説明するから待っててね。いまはいいや", "この画面を見て、書いてある通りに保存して",
        ] {
            assert!(!asks(text), "{text}");
        }
        assert!(refuses("いまは見ないで") && refuses("見ないでね") && !refuses("見て"));
    }

    fn seat(exe: &str, title: &str) -> Seat {
        Seat { window: Window { hwnd: 1, pid: 1, title: title.into() }, exe: exe.into(), tab: None }
    }

    #[test]
    fn the_one_before_is_kept_only_when_it_may_be_shown() {
        let mut eyes = Eyes::default();
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        eyes.moved(seat("Code.exe", "a.rs"), |_| true, at(0));
        eyes.moved(seat("Code.exe", "b.rs"), |_| true, at(10));
        assert_eq!(eyes.before.as_deref(), Some("a.rs"));
        assert_eq!(eyes.now.as_ref().unwrap().app_since, at(0), "同じアプリの中で題名が替わっても、使っている長さは続く");
        eyes.moved(seat("chrome.exe", "通りすがり"), |_| true, at(20));
        eyes.moved(seat("Code.exe", "c.rs"), |_| true, at(21));
        assert_eq!(eyes.before.as_deref(), Some("b.rs"), "少し前に出ただけのもの");
        eyes.moved(seat("Discord.exe", "友だち"), |_| true, at(30));
        eyes.moved(seat("Code.exe", "d.rs"), |_| false, at(60));
        assert_eq!(eyes.before.as_deref(), Some("c.rs"), "見せないものの題名は、覚えない");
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
