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
/// 動画の話し声を文字にする長さの上限。声だけのとき・画面や題名と一緒のとき（待たせないように短く）
const WORDS_LIMIT: Duration = Duration::from_secs(9);
const WORDS_WITH_SIGHT: Duration = Duration::from_secs(4);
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
    /// 最後に見せたとき・その話（使う人のことば、返事、相手のことばを渡したか）
    looked: Option<Instant>,
    last: Option<(Instant, String, String, bool)>,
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

/// 頼まれたことば
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wish {
    /// 画面を見て。動画の声も聞いていれば、一緒に見せる
    Look,
    /// 動画を見て。画面も題名もオフなら、動画の声だけを見せる
    Watch,
    /// 動画の話を聞いて
    Listen,
    /// 通話の話を聞いて。ほかの人のことばだけを見せる
    Talk,
    /// チャットの「見せる」が押された。オンのもの全部
    Show,
    /// カメラで撮った 1 枚。画面や声は一緒にしない
    Camera,
}

impl Wish {
    /// この頼みで、集めてよい種類か（オンかは、別に見る）
    fn takes(self, kind: Kind) -> bool {
        match kind {
            Kind::Titles | Kind::Screen => !matches!(self, Wish::Listen | Wish::Talk | Wish::Camera),
            Kind::Video => !matches!(self, Wish::Talk | Wish::Camera),
            Kind::Others => matches!(self, Wish::Talk | Wish::Show),
            _ => false,
        }
    }
}

/// 題名か画面を、見せてよいか
fn sight(app: &AppHandle) -> bool {
    may(app, Kind::Screen) || may(app, Kind::Titles)
}

/// 頼まれたことに、答えられる種類がオンか。だめなら、いつもの頭脳に渡す
pub fn on(app: &AppHandle, ask: Wish) -> bool {
    match ask {
        Wish::Look => sight(app),
        Wish::Watch => sight(app) || may(app, Kind::Video),
        Wish::Listen => may(app, Kind::Video),
        Wish::Talk => may(app, Kind::Others),
        Wish::Show => true,
        Wish::Camera => may(app, Kind::Camera),
    }
}

/// カメラで撮った 1 枚を、見せるものにする
pub fn photo(jpeg: Vec<u8>) -> Taken {
    let what = ("画像は何か", "使う人が、自分の映りを確かめてから、PC のカメラで撮った写真".to_string());
    Taken { shown: Shown { words: vec![what], picture: Some(("image/jpeg", jpeg)) }, kinds: vec![Kind::Camera] }
}

/// 「カメラで見て」の形か。画面も題名もオフのとき（`sight` が false）は、「これ見て」もカメラのこととみる
pub fn asks_camera(text: &str, sight: bool) -> bool {
    let all: String = parts(text).into_iter().filter(|part| !CALLS.contains(&part.as_str())).collect();
    let all = called(&all).unwrap_or(&all);
    let all = all.strip_prefix("ちょっと").unwrap_or(all);
    CAMERA.contains(&all) || (!sight && ["これ見て", "これ見てみて", "これ見てよ", "これみて"].contains(&all))
}

const CAMERA: &[&str] = &["カメラ見て", "カメラ見てみて", "カメラで見て", "カメラで見てみて", "これカメラで見て", "カメラで見せるね", "カメラで見せたい", "カメラで見せてもいい"];

/// 題名か画面を、見せてよいか
pub fn sights(app: &AppHandle) -> bool {
    sight(app)
}

/// 覚えていたウィンドウと、見た話を捨てる（オフにした・「ちょっと見ないで」・チャットの記録を消した）
pub fn clear() {
    *eyes() = Eyes::default();
}

/// 「〜は忘れて」と言われたことばを含む話を捨てる
pub fn forget(words: &[String]) {
    // 音のままでは、そのことばが入っているか分からないので、全部捨てる
    super::ears::clear();
    super::talk::drop_sound();
    let mut eyes = eyes();
    let hit = |text: &str| words.iter().any(|w| !w.is_empty() && text.contains(w.as_str()));
    if eyes.last.as_ref().is_some_and(|(_, asked, reply, _)| hit(asked) || hit(reply)) {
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
            if !on(&app, Wish::Watch) && !may(&app, Kind::Others) {
                clear();
                continue;
            }
            if !sight(&app) {
                let mut eyes = eyes();
                (eyes.now, eyes.before) = (None, None);
            } else if let Some(window) = super::front::window() {
                let known = eyes().now.as_ref().is_some_and(|now| now.seat.window == window && !super::front::is_chrome(&now.seat.exe));
                // Chrome は、同じ題名のまま別のタブに替わったり、はじめに拡張が答えなかったりするので、毎回聞く
                if !known {
                    let seat = super::front::sit(window);
                    // 調べているあいだに止められていたら、覚えない
                    let mut eyes = eyes();
                    if sight(&app) {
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
        let ready = if sight(app) { eyes.now.as_ref().is_some_and(|now| now.app_since.elapsed() >= SETTLED) } else { super::ears::plenty() };
        ready && eyes.looked.is_none_or(|at| at.elapsed() >= APART)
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

/// 頼まれたことに合う、オンの種類だけを集める。画面や題名を見せられないときは、動画の声も渡さない（わけを言う）。
/// ほかの人のことばは、通話のことをたずねられたときと、「見せる」を押されたときだけ
pub fn take(app: &AppHandle, ticket: u64, ask: Wish) -> Result<Taken, &'static str> {
    let mut taken = Taken { shown: Shown::default(), kinds: Vec::new() };
    let others = ask.takes(Kind::Others) && may(app, Kind::Others);
    let mut why = None;
    if ask.takes(Kind::Screen) && sight(app) {
        match take_sight(app) {
            Ok(sight) => taken = sight,
            // 通話のウィンドウは見せないが、オンにした相手のことばは渡せる
            Err(reason) if others => why = Some(reason),
            Err(reason) => return Err(reason),
        }
    }
    let video = ask.takes(Kind::Video) && why.is_none() && may(app, Kind::Video);
    let sounds: [(bool, Kind, &str, super::ears::Take); 2] = [
        (others, Kind::Others, "直近 2 分の、通話の相手のことば（機械が文字にしたので、聞き間違いがある。だれのことばかは分からない）", super::talk::take),
        (video, Kind::Video, "直近 2 分の動画の話し声（機械が文字にしたので、聞き間違いがある）", super::ears::take),
    ];
    for (_, kind, what, take) in sounds.into_iter().filter(|(on, ..)| *on) {
        let limit = if taken.kinds.is_empty() && !(others && video) { WORDS_LIMIT } else { WORDS_WITH_SIGHT };
        match super::ears::take_in_time(app, ticket, limit, take) {
            Ok(words) => {
                taken.kinds.push(kind);
                taken.shown.words.push((what, words));
            }
            Err(reason) => why = why.or(Some(reason)),
        }
    }
    if taken.kinds.is_empty() { Err(why.unwrap_or("いまは、見せてもらってないよ。")) } else { Ok(taken) }
}

/// 覚えているウィンドウを見分けて、見せてよければ、題名と画面のうちオンのものを集める。だめなら、わけ
fn take_sight(app: &AppHandle) -> Result<Taken, &'static str> {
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
pub fn take_in_time(app: &AppHandle, ticket: u64, ask: Wish) -> Result<Taken, &'static str> {
    let (send, taken) = std::sync::mpsc::channel();
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = send.send(take(&app, ticket, ask));
    });
    wait(&taken, TAKE_LIMIT, || super::look::ticket() != ticket)
}

pub fn wait<T>(taken: &std::sync::mpsc::Receiver<Result<T, &'static str>>, limit: Duration, stopped: impl Fn() -> bool) -> Result<T, &'static str> {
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
/// 相手のことばを渡した話は、通話のことをたずねられたときと、「見せる」のときだけ。1 つめは、その話か
pub fn earlier(ask: Wish) -> Option<(bool, (&'static str, String))> {
    let (_, asked, reply, others) = eyes().last.clone().filter(|(at, .., others)| at.elapsed() < FOLLOW && (!others || ask.takes(Kind::Others)))?;
    Some((others, ("さっき見たときの話", format!("使う人：{}\nあなた：{reply}", if asked.is_empty() { "（何も言っていない）" } else { &asked }))))
}

/// 見せる前に：見せたとき（ネムが自分から見る間隔に使う）
pub fn looking() {
    eyes().looked = Some(Instant::now());
}

pub fn told(asked: &str, reply: &str, others: bool) {
    eyes().last = Some((Instant::now(), asked.to_string(), reply.to_string(), others));
}

/// 通話が終わった：相手のことばを渡した話を捨てる
pub fn forget_others() {
    let mut eyes = eyes();
    if eyes.last.as_ref().is_some_and(|(.., others)| *others) {
        eyes.last = None;
    }
}

/// 見てほしいと頼んだことばか。文の全部が「（この画面を）見て」「画面どう思う」の形のときだけ。
/// ほかのことばが 1 つでも付いていれば（「この画面で操作して」「見てくるね」）、いつもの頭脳に渡す
pub fn asks(text: &str) -> Option<Wish> {
    if asks_to_look(text) {
        return Some(if text.contains("動画") { Wish::Watch } else { Wish::Look });
    }
    // 「この動画、何の話？」も「ネムこの動画何の話」も
    let part = parts(text).into_iter().filter(|part| !CALLS.contains(&part.as_str())).collect::<String>();
    let part = called(&part).unwrap_or(&part);
    let about = |list: &[&str]| {
        list.iter().filter_map(|what| part.strip_prefix(what)).any(|rest| {
            let rest = ["を", "は", "って"].iter().find_map(|p| rest.strip_prefix(p)).unwrap_or(rest);
            SAID.contains(&rest)
        })
    };
    match () {
        _ if about(SOUNDS) => Some(Wish::Listen),
        _ if about(TALKS) => Some(Wish::Talk),
        _ => None,
    }
}

/// 動画の話し声を指すことばと、聞いてほしい・何と言ったかをたずねることば
const SOUNDS: &[&str] = &["この動画の声", "いまの動画の声", "今の動画の声", "動画の声", "この動画", "いまの動画", "今の動画", "動画"];
/// 通話の相手のことばを指すことば
const TALKS: &[&str] = &["この通話", "いまの通話", "今の通話", "通話", "通話の相手", "通話の声"];
const SAID: &[&str] = &["聞いて", "きいて", "聞いてた", "聞いてみて", "なんて言ってた", "何て言ってた", "何と言ってた", "なんて言ってる", "何て言ってる", "何言ってる", "なに言ってる", "何の話", "なんの話", "何の話してる", "なんの話してる"];

fn asks_to_look(text: &str) -> bool {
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
const SCREENS: &[&str] = &["画面", "この画面", "いまの画面", "今の画面", "このページ", "このサイト", "このウィンドウ", "いま見てるの", "今見てるの", "いま見てるやつ", "今見てるやつ", "いま見てるページ", "今見てるページ", "この動画", "いまの動画", "今の動画"];
const LOOKS: &[&str] = &["見て", "みて", "見てみて", "見てよ", "見てね", "見てくれる", "見てくれない", "見てください", "見てほしい", "見てどう思う", "見える", "見えてる"];
const THINK: &[&str] = &["どう", "どう思う", "どう見える", "なに", "何", "なにこれ", "何これ", "これなに", "これ何", "なんて書いてある", "何が見える", "なにが見える"];

/// 頭の呼びかけを外したもの。「ね」だけは、切れていないと「ねこの動画」のようなことばと分けられないので外さない
fn called(part: &str) -> Option<&str> {
    CALLS.iter().filter(|call| **call != "ね").find_map(|call| part.strip_prefix(call))
}

/// 句読点と空白で分ける
fn parts(text: &str) -> Vec<String> {
    text.split(|c: char| c.is_whitespace() || "、。！？!?…〜,.".contains(c)).filter(|part| !part.is_empty()).map(str::to_string).collect()
}

fn asks_part(part: &str) -> bool {
    let start = called(part).or_else(|| part.strip_prefix("ちょっと")).filter(|rest| !rest.is_empty());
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
    ["", "ちょっと", "いまは", "今は", "しばらく", "画面", "画面は", "画面を", "この画面", "この画面は", "これは", "これ", "こっち", "もう", "カメラ", "カメラは", "カメラで"].contains(&before)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::see::front::Window;

    #[test]
    fn only_a_clear_request_looks() {
        for text in ["画面見て", "見て", "ねえ、この画面どう思う？", "いま見てるの、見て。これなに？", "これ見て！", "このページ見て", "ちょっと見て", "ネムこれ見て", "この画面を見てくれる？", "画面、見て"] {
            assert_eq!(asks(text), Some(Wish::Look), "{text}");
        }
        for text in [
            "", "ねえ", "おはよう", "これ何の曲？", "これなに？", "昨日の映画見てた？", "これ見てた？", "これ見てない", "画面が暗い", "この画面で操作して", "このメール読んで", "画面の明るさ、設定で直して",
            "画面見ないで", "この画面を見て、書いてある通りに保存して", "ちょっと見てくるね", "今見てる動画おもしろい", "画面見てると疲れる", "この画面見て、予定に入れて", "これ見てどうするの", "見てたよ", "どう思う？",
        ] {
            assert_eq!(asks(text), None, "{text}");
        }
        for text in ["この動画どう思う？", "ネムこの動画見て", "ね、いまの動画見て"] {
            assert_eq!(asks(text), Some(Wish::Watch), "{text}");
        }
        for text in ["この動画聞いて", "ネム、いまの動画なんて言ってた？", "この動画、何の話？", "この動画何言ってる？"] {
            assert_eq!(asks(text), Some(Wish::Listen), "{text}");
        }
        for text in ["通話の相手なんて言ってた？", "ネム、いまの通話、何の話？"] {
            assert_eq!(asks(text), Some(Wish::Talk), "{text}");
        }
        for text in ["通話するから静かにして", "通話始めて", "ねこの動画見て", "ねこの動画、何の話？", "ねこの画面見て", "動画の話聞いて", "動画の話聞いてくれる？", "いまのなんて言ってた？", "動画聞いてて思ったんだけど", "動画の話聞いてメモして", "動画作るの手伝って", "この動画保存して"] {
            assert_eq!(asks(text), None, "{text}");
        }
    }

    #[test]
    fn the_camera_is_asked_for_by_name() {
        for text in ["カメラで見て", "ねえ、これカメラで見て！", "ネムちょっとカメラ見て"] {
            assert!(asks_camera(text, true), "{text}");
        }
        assert!(asks_camera("これ見て", false) && !asks_camera("これ見て", true), "画面を見せているあいだの「これ見て」は、画面");
        for text in ["", "カメラ買いたい", "カメラで見てるの？", "このカメラどう思う", "画面見て"] {
            assert!(!asks_camera(text, false), "{text}");
        }
    }

    #[test]
    fn only_a_clear_no_stops_everything() {
        for text in ["カメラは見ないで", "見ないで", "いまは見ないで", "見ないでね", "ネム、見ないで！", "画面は見ないで", "見るな"] {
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
    fn each_request_takes_only_what_it_is_about() {
        for ask in [Wish::Look, Wish::Watch, Wish::Listen] {
            assert!(!ask.takes(Kind::Others) && ask.takes(Kind::Video), "{ask:?}");
        }
        assert!(Wish::Talk.takes(Kind::Others) && !Wish::Talk.takes(Kind::Screen) && !Wish::Talk.takes(Kind::Video));
        assert!([Kind::Screen, Kind::Titles, Kind::Video, Kind::Others].into_iter().all(|kind| Wish::Show.takes(kind)));
        // カメラは、撮って見せたときだけ。画面などと一緒にはしない
        for ask in [Wish::Look, Wish::Watch, Wish::Listen, Wish::Talk, Wish::Show, Wish::Camera] {
            assert!(!ask.takes(Kind::Camera), "{ask:?}");
        }
        assert!([Kind::Screen, Kind::Titles, Kind::Video, Kind::Others].into_iter().all(|kind| !Wish::Camera.takes(kind)));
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
        let _one = super::super::ears::ALONE.lock();
        told("これなに", "猫の絵だね", false);
        assert!(earlier(Wish::Look).unwrap().1 .1.contains("猫の絵"));
        forget(&["犬".into()]);
        assert!(earlier(Wish::Look).is_some());
        told("通話の相手なんて言ってた？", "猫の話をしてた", true);
        assert!(earlier(Wish::Look).is_none() && earlier(Wish::Listen).is_none(), "画面のことをたずねても、通話の話は渡さない");
        assert!(earlier(Wish::Talk).unwrap().0);
        forget(&["猫".into()]);
        assert!(earlier(Wish::Look).is_none());
    }
}
