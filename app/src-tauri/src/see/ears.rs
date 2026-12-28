//! 動画の話し声（決定 095 の「ア」）。Chrome の音だけを、動画だと分かるあいだだけ聞いて、直近 `KEEP` をメモリに持つ。
//!
//! - 聞くのは、スイッチがオンで、`check` が動画だと確かめられたあいだだけ。1 秒ごとに確かめ、前と後ろの両方で確かめられた音だけを残す
//! - 文字にするのは、見る係に見せるとき。それまでは音のまま持ち、ファイルにもログにも残さない。止めたら捨てる
//! - 通話中・人と話すアプリが音を出している・シークレットウィンドウがないと分からないあいだは、聞かないし、前に聞いたものも渡さない

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::AppHandle;

use super::except::{self, Tab};
use super::{may, Kind};

/// 取る音の細かさ（1 秒の数）
pub const RATE: u32 = 48_000;
/// 渡す長さ（仮の値）
const KEEP: Duration = Duration::from_secs(2 * 60);
/// 確かめる間隔と、間が空きすぎたとみる長さ。Chrome は、音がやんでも 2 秒は「音が出ている」と答えるので、
/// それより短く確かめれば、あいだに別のタブが短く鳴っても気づける
const EVERY: Duration = Duration::from_secs(1);
const LATE: Duration = Duration::from_millis(1900);
/// 拡張が答えなかったあと・音を開けなかったあとに、もう一度試すまで
const AGAIN: Duration = Duration::from_secs(10);
/// これより短い音は、ことばにならない
const LEAST: Duration = Duration::from_secs(2);
/// 自分から聞きたくなるまでに、聞いている長さ
const ENOUGH: Duration = Duration::from_secs(60);

/// 音を出している動画か、人と話すアプリ・ページ
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    pub pid: u32,
    /// Chrome のタブ。アプリの音なら 0
    pub tab: i64,
    /// ページの場所。アプリの音なら、アプリの名前
    pub url: String,
}

/// 聞かないわけ。NEMU. が言う
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// 通話中か、人と話すアプリが音を出している。確かめられないときも
    Talking,
    /// シークレットウィンドウがないと確かめられない
    Private,
    /// 拡張とつながっていない・拡張が古い
    Extension,
    /// Chrome を「触らせないアプリ」に入れている
    Blocked,
}

impl Why {
    fn text(self) -> &'static str {
        match self {
            Why::Talking => "だれかと話してるかもしれないから、動画の声は聞かないでおくね。",
            Why::Private => "シークレットウィンドウが開いてるかもしれないから、動画の声は聞かないでおくね。",
            Why::Extension => "Chrome の拡張とつながってなくて、動画の声を聞けない。拡張の「再読み込み」を押してみて。",
            Why::Blocked => "Chrome は、触らないことになってる。",
        }
    }
}

/// 文字にしたことばか、渡せないわけ
pub type Taken = Result<String, &'static str>;
pub type Take = fn(&AppHandle, u64, Duration) -> Taken;

const NOTHING: &str = "この 2 分に聞いた動画の声がない。聞けるのは、拡張をつないだ Chrome で開いた、YouTube みたいな動画のサイトだけだよ。";
const NOT_READY: &str = "ことばを文字にする用意が、まだできてない。一度、声で話しかけてくれたら用意するね。";
const SLOW: &str = "ことばを文字にするのが間に合わなかった。もう一回言って。";
pub const CANNOT_OPEN: &str = "この PC だと、アプリの音だけを聞けないみたい。";

/// これより小さい音は、無音とみる
const SILENT: f32 = 0.001;

/// 聞いた音
struct Tape {
    /// 届いたばかりで、まだ確かめていない音
    fresh: Vec<f32>,
    /// いま確かめている分の終わり
    cut: usize,
    /// 続けて同じ動画だと確かめた回数
    streak: u32,
    place: Option<Place>,
    checked: Option<Instant>,
    /// 確かめた音と、その終わりの時刻（新しいものが後ろ）
    kept: Vec<(Instant, Vec<f32>)>,
}

impl Tape {
    const fn new() -> Self {
        Self { fresh: Vec::new(), cut: 0, streak: 0, place: None, checked: None, kept: Vec::new() }
    }

    /// 確かめはじめる。ここまでに届いた音が、確かめる分。その中に、無音でないところがあるか
    fn check(&mut self) -> bool {
        self.cut = self.fresh.len();
        self.fresh.iter().any(|sample| sample.abs() > SILENT)
    }

    /// `at` に確かめはじめた答え。前の前からずっと同じ動画だったときだけ、その分を残す。
    /// 前の回は、答えが出る前の音も入るので、前の前も要る
    fn checked(&mut self, at: Instant, place: Option<Place>) {
        let sound: Vec<f32> = self.fresh.drain(..self.cut.min(self.fresh.len())).collect();
        self.cut = 0;
        let late = self.checked.replace(at).is_none_or(|before| at.duration_since(before) > LATE);
        self.streak = if place.is_some() && place == self.place && !late { self.streak + 1 } else { 0 };
        self.place = place;
        if self.streak >= 2 && !sound.is_empty() {
            self.kept.push((at, sound));
        }
        self.trim(at);
    }

    fn trim(&mut self, now: Instant) {
        self.kept.retain(|(at, _)| now.duration_since(*at) < KEEP);
    }

    fn length(&self) -> Duration {
        Duration::from_secs_f64(self.kept.iter().map(|(_, sound)| sound.len()).sum::<usize>() as f64 / f64::from(RATE))
    }
}

/// 音を読んでいるスレッドを止める印
struct Reader {
    pid: u32,
    stop: Arc<AtomicBool>,
    failed: Arc<AtomicBool>,
    since: Instant,
}

/// 1 つのアプリの音を聞く耳。動画と、ほかの人の声（`talk.rs`）で 1 つずつ持つ
pub struct Ear {
    tape: Mutex<Tape>,
    reader: Mutex<Option<Reader>>,
}

static EAR: Ear = Ear::new();

impl Ear {
    pub const fn new() -> Self {
        Self { tape: Mutex::new(Tape::new()), reader: Mutex::new(None) }
    }

    fn tape(&self) -> MutexGuard<'_, Tape> {
        self.tape.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 聞くのをやめて、聞いた音を全部捨てる
    pub fn clear(&'static self) {
        self.read_from(None);
        *self.tape() = Tape::new();
    }

    /// 確かめはじめる前に呼ぶ。前に確かめてから、無音でない音が届いたか
    pub fn check(&self) -> bool {
        self.tape().check()
    }

    /// `at` に確かめはじめた答え。聞いてよいところがあれば、そこを聞く
    pub fn checked(&'static self, at: Instant, place: Option<Place>) {
        self.read_from(place.as_ref().map(|place| place.pid));
        self.tape().checked(at, place);
    }

    /// 聞いている長さ
    fn length(&self) -> Duration {
        let mut tape = self.tape();
        tape.trim(Instant::now());
        tape.length()
    }

    /// 聞いているか、聞いた音をまだ持っているか
    pub fn holding(&self) -> bool {
        let mut tape = self.tape();
        tape.trim(Instant::now());
        tape.streak >= 1 || !tape.kept.is_empty()
    }

    /// 音を開けなかったか
    pub fn failed(&self) -> bool {
        self.reader.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|reader| reader.failed.load(Ordering::SeqCst))
    }

    /// 直近の音。短すぎれば None
    pub fn sound(&self) -> Option<Vec<f32>> {
        let mut tape = self.tape();
        tape.trim(Instant::now());
        (tape.length() >= LEAST).then(|| tape.kept.iter().flat_map(|(_, sound)| sound).copied().collect())
    }

    /// `pid` の音を読む（None なら、やめる）。もう読んでいれば、そのまま
    fn read_from(&'static self, pid: Option<u32>) {
        let mut reader = self.reader.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(now) = &*reader {
            let failed = now.failed.load(Ordering::SeqCst);
            if pid == Some(now.pid) && (!failed || now.since.elapsed() < AGAIN) {
                return;
            }
            // 音を足すところは、`tape` のロックの中でこの印を見る
            let _tape = self.tape();
            now.stop.store(true, Ordering::SeqCst);
        }
        *reader = pid.map(|pid| {
            let (stop, failed) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
            let (stopped, trouble) = (stop.clone(), failed.clone());
            std::thread::spawn(move || {
                read(self, pid, &stopped);
                trouble.store(true, Ordering::SeqCst);
            });
            Reader { pid, stop, failed, since: Instant::now() }
        });
    }
}

/// 聞いた動画の音を捨てる
pub fn clear() {
    EAR.clear();
}

/// 自分から聞きたくなるだけの長さを、聞いているか
pub fn plenty() -> bool {
    EAR.length() >= ENOUGH
}

/// 止められるか、読めなくなるまで読む
#[cfg(windows)]
fn read(ear: &Ear, pid: u32, stop: &AtomicBool) {
    let Some(mut app) = super::sound::AppSound::open(pid) else { return };
    let mut sound = Vec::new();
    while !stop.load(Ordering::SeqCst) && app.read(&mut sound) {
        let mut tape = ear.tape();
        if !stop.load(Ordering::SeqCst) {
            tape.fresh.append(&mut sound);
        }
    }
}

#[cfg(not(windows))]
fn read(_: &Ear, _: u32, _: &AtomicBool) {}

/// オンのあいだ、動画だと分かる音を聞く
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut player = Player::new();
        let mut idle = true;
        let mut wait = EVERY;
        loop {
            std::thread::sleep(wait);
            wait = EVERY;
            if !may(&app, Kind::Video) {
                if !std::mem::replace(&mut idle, true) {
                    clear();
                }
                continue;
            }
            idle = false;
            let at = Instant::now();
            EAR.check();
            // 何も再生していなければ、ほかは調べない
            let place = if player.plays() {
                match check(&app) {
                    Ok(place) => place,
                    Err(why) => {
                        if why == Why::Extension {
                            wait = AGAIN;
                        }
                        None
                    }
                }
            } else {
                None
            };
            EAR.checked(at, place);
            // 調べているあいだにオフにされていたら、捨て直す
            if !may(&app, Kind::Video) {
                clear();
            }
        }
    });
}

/// 再生コントロールで、Chrome が再生中か
struct Player {
    #[cfg(windows)]
    smtc: crate::music::windows::Smtc,
}

impl Player {
    fn new() -> Self {
        Self {
            #[cfg(windows)]
            smtc: crate::music::windows::Smtc::new(),
        }
    }

    #[cfg(windows)]
    fn plays(&mut self) -> bool {
        self.smtc.plays("chrome")
    }

    #[cfg(not(windows))]
    fn plays(&mut self) -> bool {
        false
    }
}

/// 拡張（`background.js` の `sounds`）の答え
#[derive(Debug, Default, PartialEq)]
struct Sounds {
    /// 開いているウィンドウの、選ばれているタブの題名と、ふつうのウィンドウか
    windows: Vec<(String, bool)>,
    /// 音を出しているタブ（音を消しているものは除く）
    tabs: Vec<Tab>,
}

/// 欄が欠けていれば、確かめられなかったことにする。シークレットウィンドウが 1 つでも見えていれば Private
fn sounds(answer: &Value) -> Result<Sounds, Why> {
    let read = || {
        let windows = answer["windows"].as_array()?.iter().map(|w| Some((w["title"].as_str()?.to_string(), w["type"].as_str()? == "normal", w["incognito"].as_bool()?))).collect::<Option<Vec<_>>>()?;
        let tabs = answer["tabs"].as_array()?.iter().map(super::front::tab).collect::<Option<Vec<_>>>()?;
        Some((windows, tabs))
    };
    let (windows, tabs) = read().ok_or(Why::Extension)?;
    if windows.iter().any(|(.., incognito)| *incognito) || tabs.iter().any(|tab| tab.incognito) {
        return Err(Why::Private);
    }
    Ok(Sounds { windows: windows.into_iter().map(|(title, normal, _)| (title, normal)).collect(), tabs })
}

/// Windows に見えている Chrome のウィンドウ（題名）が、全部、拡張の知っているふつうのウィンドウか。
/// 拡張には、シークレットウィンドウと別のプロフィールのウィンドウが見えない。1 つでも余れば、それかもしれない
fn all_known(open: &[String], known: &[(String, bool)]) -> bool {
    let mut left: Vec<String> = known.iter().map(|(title, normal)| if *normal { format!("{} - Google Chrome", title.trim()) } else { title.trim().to_string() }).collect();
    open.iter().all(|title| {
        // 小さく出した動画。もとのウィンドウは、別に数える
        ["ピクチャー イン ピクチャー", "Picture in picture", "Picture-in-picture"].contains(&title.trim())
            || left.iter().position(|known| known == title.trim()).map(|i| left.swap_remove(i)).is_some()
    })
}

/// 通話も、人と話すアプリの音もないと、確かめられたか。`mics` はマイクを使っている、`speakers` は音を出しているアプリの名前。
/// 調べられなかったものは空、全部調べられなければ None
fn nobody_talks(mics: Option<Vec<String>>, speakers: Option<Vec<String>>) -> bool {
    mics.is_some_and(|mics| mics.is_empty()) && speakers.is_some_and(|speakers| speakers.iter().all(|exe| !exe.is_empty() && !except::may_talk(exe)))
}

/// Chrome の番号と、音を出しているタブ。シークレットウィンドウがないと確かめられたときだけ
pub fn chrome() -> Result<(u32, Vec<Tab>), Why> {
    if !crate::extension::connected() {
        return Err(Why::Extension);
    }
    // 題名が替わる途中では、合わないことがある。少しおいて、もう一度だけ見る
    let look = || {
        let sounds = sounds(&crate::extension::call("sounds", serde_json::json!({})).map_err(|_| Why::Extension)?)?;
        let open = super::front::chromes().ok_or(Why::Private)?;
        let titles: Vec<String> = open.iter().map(|(_, title)| title.clone()).collect();
        let pid = open.first().map(|(pid, _)| *pid).filter(|pid| open.iter().all(|(other, _)| other == pid));
        match pid {
            Some(pid) if all_known(&titles, &sounds.windows) => Ok((pid, sounds.tabs)),
            _ => Err(Why::Private),
        }
    };
    match look() {
        Err(Why::Private) => {
            std::thread::sleep(Duration::from_millis(250));
            look()
        }
        answer => answer,
    }
}

/// 聞いてはいけないときでなければ、いま鳴っている動画（動画だと言い切れるものがなければ None）
fn check(app: &AppHandle) -> Result<Option<Place>, Why> {
    use crate::hear::call;
    match crate::confirm::known_blocked_apps(app) {
        Some(blocked) if !crate::blocked::is_blocked("chrome.exe", &blocked) => {}
        _ => return Err(Why::Blocked),
    }
    if !nobody_talks(call::apps(false).map(names), call::apps(true).map(names)) {
        return Err(Why::Talking);
    }
    let (pid, tabs) = chrome()?;
    Ok(match tabs.as_slice() {
        // 2 つ以上のタブが鳴っていれば、動画でない音も混ざっている
        [tab] if except::video(tab) => Some(Place { pid, tab: tab.id, url: tab.url.clone() }),
        _ => None,
    })
}

/// アプリの名前。画面を WebView2 で描くアプリ（Teams など）は、音も WebView2 が出すので、そのもとのアプリの名前。分からなければ空
#[cfg(windows)]
pub fn names(pids: Vec<Option<u32>>) -> Vec<String> {
    use crate::screen::process_name;
    let mut parents = None;
    let mut name = |mut pid: u32| {
        for _ in 0..8 {
            let name = process_name(pid);
            if !name.eq_ignore_ascii_case("msedgewebview2.exe") {
                return name;
            }
            let parents = parents.get_or_insert_with(|| crate::care::process::entries().unwrap_or_default());
            let Some((_, parent)) = parents.iter().find(|(child, _)| *child == pid) else { break };
            pid = *parent;
        }
        String::new()
    };
    pids.into_iter().map(|pid| pid.map(&mut name).unwrap_or_default()).collect()
}

#[cfg(not(windows))]
pub fn names(pids: Vec<Option<u32>>) -> Vec<String> {
    vec![String::new(); pids.len()]
}

/// 音を扱っているプロセスの、もとのアプリ
#[derive(Debug, Clone, PartialEq)]
pub struct Owner {
    pub pid: u32,
    pub exe: String,
    /// さらに上の、別のアプリの番号（このアプリを起動したもの）
    pub above: Vec<u32>,
}

/// 声と通知音を別の子が出すアプリもあるので、同じ名前が続くいちばん上まで上る。親子を調べられなければ None
#[cfg(windows)]
pub fn owners(pids: Vec<u32>) -> Option<Vec<Owner>> {
    use crate::screen::process_name;
    if pids.is_empty() {
        return Some(Vec::new());
    }
    let parents: std::collections::HashMap<u32, u32> = crate::care::process::entries().ok()?.into_iter().collect();
    let up = |pid: u32| parents.get(&pid).copied().filter(|parent| *parent != 0 && *parent != pid);
    let top = |mut pid: u32| {
        let mut exe = process_name(pid);
        for _ in 0..8 {
            let Some(parent) = up(pid) else { break };
            let name = process_name(parent);
            if name.is_empty() || !(name.eq_ignore_ascii_case(&exe) || exe.eq_ignore_ascii_case("msedgewebview2.exe")) {
                break;
            }
            (pid, exe) = (parent, name);
        }
        Owner { pid, exe, above: std::iter::successors(up(pid), |pid| up(*pid)).take(16).collect() }
    };
    Some(pids.into_iter().map(top).collect())
}

#[cfg(not(windows))]
pub fn owners(_: Vec<u32>) -> Option<Vec<Owner>> {
    None
}

/// 音の中の話し声を、`until` までに文字にする。止められたら（`ticket` から変わる・`kind` がオフになる）、わけも言わずにやめる
pub fn write(app: &AppHandle, kind: Kind, ticket: u64, until: Instant, sound: Vec<f32>) -> Result<Vec<String>, &'static str> {
    let stopped = || super::look::ticket() != ticket || !may(app, kind);
    let words = crate::hear::words(app, sound, RATE, until, &stopped).ok_or(NOT_READY)?.map_err(|_| "うまく聞き取れなかった。もう一回言って。")?;
    if stopped() {
        return Err("");
    }
    words.ok_or(SLOW)
}

/// `take` を、`limit` で切り上げる。拡張やモデルの読み込みを待って、一緒に見せる画面まで遅らせないため
pub fn take_in_time(app: &AppHandle, ticket: u64, limit: Duration, take: Take) -> Taken {
    let (send, taken) = std::sync::mpsc::channel();
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = send.send(take(&app, ticket, limit.mul_f32(0.8)));
    });
    super::eyes::wait(&taken, limit, || super::look::ticket() != ticket).map_err(|why| if why.is_empty() { why } else { SLOW })
}

/// 直近の動画の話し声を、`limit` までに文字にする。渡せなければ、わけ。`ticket` から変わったら（止められたら）、途中でやめる
pub fn take(app: &AppHandle, ticket: u64, limit: Duration) -> Taken {
    let until = Instant::now() + limit;
    if !may(app, Kind::Video) {
        return Err("いまは、聞かせてもらってないよ。");
    }
    check(app).map_err(Why::text)?;
    let sound = EAR.sound().ok_or(if EAR.failed() { CANNOT_OPEN } else { NOTHING })?;
    let words = write(app, Kind::Video, ticket, until, sound)?;
    // 文字にしているあいだに、通話が始まったり、シークレットウィンドウが開いたりしていないか
    check(app).map_err(Why::text)?;
    if words.is_empty() {
        return Err(NOTHING);
    }
    Ok(words.join("\n"))
}

/// `EAR` を触る試験を、1 つずつにする
#[cfg(test)]
pub static ALONE: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn place(url: &str) -> Option<Place> {
        Some(Place { pid: 1, tab: 1, url: url.into() })
    }

    /// 1 秒ごとに、その 1 秒の音（`mark` の値）と、終わりに確かめた答えを足す
    fn run(steps: &[(f32, Option<Place>)]) -> Vec<f32> {
        let mut tape = Tape::new();
        let start = Instant::now();
        for (i, (mark, place)) in steps.iter().enumerate() {
            tape.fresh.push(*mark);
            tape.check();
            // 確かめているあいだに届いた音は、次の回に回る
            tape.fresh.push(mark + 0.5);
            tape.checked(start + EVERY * i as u32, place.clone());
        }
        tape.kept.into_iter().flat_map(|(_, sound)| sound).collect()
    }

    #[test]
    fn only_sound_between_two_checks_is_kept() {
        let video = place("a");
        assert_eq!(run(&[(1.0, video.clone()), (2.0, video.clone()), (3.0, video.clone()), (4.0, video.clone())]), [2.5, 3.0, 3.5, 4.0]);
        assert_eq!(run(&[(1.0, video.clone()), (2.0, video.clone()), (3.0, None), (4.0, video.clone()), (5.0, video.clone())]), [] as [f32; 0], "通話が始まる直前の音も、終わった直後の音も残さない");
        assert_eq!(run(&[(1.0, video.clone()), (2.0, video.clone()), (3.0, place("b")), (4.0, place("b"))]), [] as [f32; 0], "別のページに替わる前後も残さない");
    }

    #[test]
    fn a_late_check_and_old_sound_are_dropped() {
        let mut tape = Tape::new();
        let start = Instant::now();
        let mut step = |seconds: f32| {
            tape.fresh.push(seconds);
            tape.check();
            tape.checked(start + Duration::from_secs_f32(seconds), place("a"));
            tape.kept.iter().map(|(_, sound)| sound[0]).collect::<Vec<_>>()
        };
        step(0.0);
        step(1.0);
        assert_eq!(step(2.0), [2.0]);
        assert_eq!(step(5.0), [2.0], "間が空いたら、あいだに何が鳴ったか分からない");
        step(6.0);
        assert_eq!(step(7.0), [2.0, 7.0]);
        assert_eq!(step(124.0), [7.0]);
        assert_eq!(step(130.0), [] as [f32; 0]);
    }

    #[test]
    fn an_unknown_window_may_be_private() {
        let known = [("作った動画 - YouTube".to_string(), true), ("新しいタブ".to_string(), true), ("小さいページ".to_string(), false)];
        let open = |titles: &[&str]| titles.iter().map(|t| t.to_string()).collect::<Vec<_>>();
        assert!(all_known(&open(&["作った動画 - YouTube - Google Chrome", "小さいページ", "ピクチャー イン ピクチャー"]), &known));
        assert!(!all_known(&open(&["作った動画 - YouTube - Google Chrome", "ひみつ - Google Chrome"]), &known));
        assert!(!all_known(&open(&["新しいタブ - Google Chrome", "新しいタブ - Google Chrome"]), &known), "同じ題名のシークレットウィンドウ");
        assert!(!all_known(&open(&["新しいタブ - Google Chrome (シークレット)"]), &known));
    }

    #[test]
    fn the_answer_must_be_whole_and_without_private_windows() {
        let tab = json!({ "id": 1, "windowId": 1, "url": "https://www.youtube.com/watch?v=x", "title": "作った動画", "incognito": false });
        let window = |incognito| json!({ "title": "作った動画", "type": "normal", "incognito": incognito });
        let answer = sounds(&json!({ "windows": [window(false)], "tabs": [tab] })).unwrap();
        assert_eq!((answer.windows, answer.tabs.len()), (vec![("作った動画".to_string(), true)], 1));
        assert_eq!(sounds(&json!({ "windows": [window(false), window(true)], "tabs": [] })), Err(Why::Private));
        for broken in [json!(null), json!({ "windows": [] }), json!({ "windows": [{ "title": "a", "type": "normal" }], "tabs": [] }), json!({ "windows": [], "tabs": [{ "id": 1 }] })] {
            assert_eq!(sounds(&broken), Err(Why::Extension), "{broken}");
        }
    }

    #[test]
    fn calls_and_voice_messages_stop_it() {
        let names = |list: &[&str]| Some(list.iter().map(|n| n.to_string()).collect::<Vec<_>>());
        assert!(nobody_talks(names(&[]), names(&["chrome.exe", "Spotify.exe"])));
        for (mics, speakers, why) in [
            (names(&["Discord.exe"]), names(&["chrome.exe"]), "通話中"),
            (names(&["chrome.exe"]), names(&["chrome.exe"]), "ブラウザでの通話"),
            (names(&[]), names(&["chrome.exe", "Discord.exe"]), "聞くだけの通話・ボイスメッセージ"),
            (names(&[]), names(&["LINE.exe"]), "ボイスメッセージ"),
            (names(&[]), names(&["chrome.exe", "msedge.exe"]), "ほかのブラウザで聞いている通話"),
            (names(&[]), names(&["mstsc.exe"]), "中で何が動いているか分からないもの"),
            (names(&[""]), names(&[]), "調べられないマイク"),
            (names(&[]), names(&["chrome.exe", ""]), "調べられない音"),
            (None, names(&[]), "マイクを調べられない"),
            (names(&[]), None, "音を調べられない"),
        ] {
            assert!(!nobody_talks(mics, speakers), "{why}");
        }
    }

    #[test]
    fn only_pages_made_for_videos_count() {
        let tab = |url: &str| Tab { id: 1, window: 1, url: url.into(), title: "作った動画".into(), incognito: false };
        for url in ["https://www.youtube.com/watch?v=abc", "https://www.youtube.com/shorts/abc", "https://www.twitch.tv/someone", "https://www.nicovideo.jp/watch/sm9"] {
            assert!(except::video(&tab(url)), "{url}");
        }
        for url in [
            "https://discord.com/channels/@me/1", "https://meet.google.com/abc", "https://x.com/home", "https://www.instagram.com/reel/a", "https://www.messenger.com/t/1", "https://web.whatsapp.com/", "https://example.com/video",
            "https://www.youtube.com/", "https://music.youtube.com/watch?v=a", "http://www.youtube.com/watch?v=a", "https://youtube.com.example.com/watch", "https://studio.youtube.com/watch", "https://www.twitch.tv/messages", "chrome://newtab",
        ] {
            assert!(!except::video(&tab(url)), "{url}");
        }
        assert!(!except::video(&Tab { incognito: true, ..tab("https://www.youtube.com/watch?v=abc") }));
    }

    #[test]
    fn stopping_drops_everything() {
        let _one = ALONE.lock();
        EAR.tape().kept.push((Instant::now(), vec![0.1; RATE as usize * 61]));
        assert!(plenty() && EAR.sound().is_some());
        clear();
        assert!(!plenty() && EAR.sound().is_none());
    }
}
