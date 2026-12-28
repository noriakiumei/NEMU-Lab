//! ほかの人のことば（決定 095 の「イ」）。通話の相手のことばを、使う人が了解を取ってオンにした、その 1 回の通話のあいだだけ聞く。
//!
//! - 聞くのは、人と話すアプリか、Chrome で開いた人と話すページの音だけ。そのアプリの音だけを取るので、ほかの音は混ざらない
//! - 持つのは直近 2 分の音。渡すのは、使う人がたずねたときだけ。ネムが自分から渡すことはない
//! - 通話が終わったら、オフに戻す。「ちょっと見ないで」・アプリを開き直したときも、オフに戻る
//! - 声の聞き分けの記録には足さない。そばにいる人の声（マイク）は、聞かない

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use super::ears::{Ear, Place, Taken};
use super::except::{self, Tab};
use super::{may, Kind};

const EVERY: Duration = Duration::from_secs(1);
/// 相手の音も、そのアプリのマイクの使用もなくなってから、通話が終わったとみるまで。
/// 同じアプリですぐ次の通話を始めると、続きと分けられないので、短くする
const OVER: Duration = Duration::from_secs(15);
/// オンにしたまま、通話が始まらないとき
const NEVER: Duration = Duration::from_secs(10 * 60);
/// 音もマイクも使い続けるアプリがあっても、ここで一度オフに戻す
const LONGEST: Duration = Duration::from_secs(3 * 60 * 60);

const NOTHING: &str = "この 2 分に聞いた、相手のことばがないよ。";
const ENDED: &str = "通話が終わったみたいだから、相手の声を聞くのはやめたよ。";
const UNUSED: &str = "通話が始まらないから、相手の声を聞くのはオフに戻したよ。";
const STARTED: &str = "相手の声も聞いてるね。やめるときは「見ないで」って言って。";

static EAR: Ear = Ear::new();
/// いま聞いている通話の相手先（`Source`）。渡す前の確かめ直しに使う
static HEARD: Mutex<Option<String>> = Mutex::new(None);

fn heard() -> MutexGuard<'static, Option<String>> {
    HEARD.lock().unwrap_or_else(|e| e.into_inner())
}

/// 聞くのをやめて、聞いた音を全部捨てる
pub fn clear() {
    EAR.clear();
    *heard() = None;
}

/// いま、相手の声を聞けているか（設定・チャット・タスクトレイの印）
pub fn listening() -> bool {
    EAR.listening()
}

/// 相手の声が出ているところ。`exe` はアプリの名前（ページなら chrome.exe）
#[derive(Debug, Clone, PartialEq)]
struct Source {
    exe: String,
    place: Place,
}

impl Source {
    /// 同じ通話か。アプリなら名前、ページなら場所（「?」から後ろは、途中で変わるので見ない）
    fn same(&self, other: &Self) -> bool {
        let page = |source: &Self| source.place.url.split(['?', '#']).next().unwrap_or("").to_string();
        self.exe.eq_ignore_ascii_case(&other.exe) && page(self) == page(other)
    }
}

/// 了解を取った 1 回の通話
struct Call {
    on: Instant,
    /// はじめに聞こえた相手先。ほかの相手先の音は、聞かない
    source: Option<Source>,
    /// 最後に、その通話が続いていると分かったとき
    last: Instant,
}

impl Call {
    fn new(on: Instant) -> Self {
        Self { on, source: None, last: on }
    }

    /// 聞いてよいところ。`found` はいま音を出しているところ、`mics` はマイクを使っているアプリの名前
    fn hear(&mut self, now: Instant, found: Option<Source>, mics: &[String]) -> Option<Place> {
        let found = found.filter(|found| self.source.as_ref().is_none_or(|source| source.same(found)));
        if self.source.is_none() {
            self.source = found.clone();
        }
        // 録音や配信のアプリがマイクを使い続けていても、通話が続いているとはみない
        if found.is_some() || self.source.as_ref().is_some_and(|source| mics.iter().any(|exe| exe.eq_ignore_ascii_case(&source.exe))) {
            self.last = now;
        }
        found.map(|found| found.place)
    }

    fn over(&self, now: Instant) -> bool {
        now.duration_since(self.last) >= if self.source.is_some() { OVER } else { NEVER } || now.duration_since(self.on) >= LONGEST
    }
}

/// 音を出しているアプリ（番号と名前）のうち、人と話すアプリ。1 つに決まらなければ None
fn app_source(speakers: &[(u32, String)], blocked: &[String]) -> Option<Source> {
    let mut talks = speakers.iter().filter(|(_, exe)| except::talks(exe));
    let (pid, exe) = talks.next()?;
    let alone = talks.all(|(_, other)| other.eq_ignore_ascii_case(exe));
    (alone && !crate::blocked::is_blocked(exe, blocked)).then(|| Source { exe: exe.clone(), place: Place { pid: *pid, tab: 0, url: exe.clone() } })
}

/// 音を出しているタブが 1 つだけで、通話のページなら、そこ
fn page_source(pid: u32, tabs: &[Tab]) -> Option<Source> {
    let [tab] = tabs else { return None };
    except::call_page(tab).then(|| Source { exe: CHROME.into(), place: Place { pid, tab: tab.id, url: tab.url.clone() } })
}

const CHROME: &str = "chrome.exe";

/// 相手の声が出ているところと、マイクを使っているアプリの名前
fn look(app: &AppHandle) -> (Option<Source>, Vec<String>) {
    use crate::hear::call;
    let owners = |out| super::ears::owners(call::apps(out).unwrap_or_default().into_iter().flatten().collect());
    let mics = owners(false).into_iter().map(|(_, exe)| exe).collect();
    let Some(blocked) = crate::confirm::known_blocked_apps(app) else { return (None, mics) };
    let speakers = owners(true);
    let source = app_source(&speakers, &blocked).or_else(|| {
        // 人と話すアプリも鳴っているときは、どちらの相手か分からないので、Chrome も聞かない
        let chrome = speakers.iter().any(|(_, exe)| super::front::is_chrome(exe)) && !speakers.iter().any(|(_, exe)| except::talks(exe));
        let (pid, tabs) = (chrome && !crate::blocked::is_blocked(CHROME, &blocked) && crate::extension::connected()).then(super::ears::chrome)?.ok()?;
        page_source(pid, &tabs)
    });
    (source, mics)
}

/// オンのあいだ、相手の声を聞き、通話が終わったらオフに戻す
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut call: Option<Call> = None;
        let mut shown = false;
        let mut told = false;
        loop {
            std::thread::sleep(EVERY);
            if may(&app, Kind::Others) {
                let at = Instant::now();
                let call = call.get_or_insert_with(|| Call::new(at));
                EAR.check();
                let (source, mics) = look(&app);
                let place = call.hear(at, source, &mics);
                *heard() = call.source.as_ref().map(|source| source.exe.clone());
                EAR.checked(at, place);
                let why = match () {
                    _ if EAR.failed() => Some(super::ears::CANNOT_OPEN),
                    _ if call.over(at) => Some(if call.source.is_some() { ENDED } else { UNUSED }),
                    _ => None,
                };
                if let Some(why) = why {
                    super::end_others(&app);
                    crate::chat::say_lightly(&app, why);
                }
            }
            // 調べているあいだにオフにされていたら、捨て直す
            if !may(&app, Kind::Others) && call.take().is_some() {
                clear();
                told = false;
            }
            let now = listening();
            if std::mem::replace(&mut shown, now) != now {
                crate::tray::show_listening(&app, now);
                let _ = app.emit_to("settings", "see", ());
            }
            if now && !std::mem::replace(&mut told, true) {
                crate::chat::say_lightly(&app, STARTED);
            }
        }
    });
}

/// 聞いた相手先が、触らせないアプリになっていないか
fn allowed(app: &AppHandle) -> bool {
    let exe = heard().clone();
    exe.is_some_and(|exe| crate::confirm::known_blocked_apps(app).is_some_and(|blocked| !crate::blocked::is_blocked(&exe, &blocked)))
}

/// 直近の、相手のことば
pub fn take(app: &AppHandle, ticket: u64, limit: Duration) -> Taken {
    let until = Instant::now() + limit;
    if !may(app, Kind::Others) {
        return Err("いまは、相手の声は聞いてないよ。");
    }
    if !allowed(app) {
        return Err(NOTHING);
    }
    let sound = EAR.sound().ok_or(if EAR.failed() { super::ears::CANNOT_OPEN } else { NOTHING })?;
    let words = super::ears::write(app, Kind::Others, ticket, until, sound)?;
    if words.is_empty() || !allowed(app) { Err(NOTHING) } else { Ok(words.join("\n")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(exe: &str, url: &str) -> Source {
        Source { exe: exe.into(), place: Place { pid: 1, tab: 0, url: url.into() } }
    }

    #[test]
    fn it_ends_with_the_call() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let zoom = || Some(source("Zoom.exe", "Zoom.exe"));
        let names = |list: &[&str]| list.iter().map(|n| n.to_string()).collect::<Vec<_>>();
        let mut call = Call::new(start);
        call.hear(at(5), None, &names(&["obs64.exe"]));
        assert!(!call.over(at(5)));
        assert!(call.hear(at(60), zoom(), &[]).is_some());
        call.hear(at(80), None, &names(&["zoom.exe"]));
        assert!(!call.over(at(94)), "相手が黙っていても、そのアプリがマイクを使っている");
        call.hear(at(94), None, &names(&["obs64.exe"]));
        assert!(call.over(at(95)), "関係のないアプリのマイクだけでは、続かない");
        let mut never = Call::new(start);
        never.hear(at(599), None, &names(&["obs64.exe"]));
        assert!(!never.over(at(599)) && never.over(at(600)), "つけたまま忘れない");
        let mut long = Call::new(start);
        long.hear(at(3 * 60 * 60), zoom(), &[]);
        assert!(long.over(at(3 * 60 * 60)));
    }

    #[test]
    fn a_yes_is_only_for_one_partner() {
        let now = Instant::now();
        let mut call = Call::new(now);
        assert!(call.hear(now, Some(source("Zoom.exe", "Zoom.exe")), &[]).is_some());
        let later = now + Duration::from_secs(20);
        assert!(call.hear(later, Some(source("Discord.exe", "Discord.exe")), &["Discord.exe".into()]).is_none());
        assert!(call.over(later), "別のアプリの通話では、続かない");
        let mut call = Call::new(now);
        assert!(call.hear(now, Some(source(CHROME, "https://meet.google.com/abc?x=1")), &[]).is_some());
        assert!(call.hear(now, Some(source(CHROME, "https://meet.google.com/abc?x=2")), &[]).is_some());
        assert!(call.hear(now, Some(source(CHROME, "https://meet.google.com/zzz")), &[]).is_none(), "別の会議");
    }

    #[test]
    fn only_one_talking_app_is_heard() {
        let on = |list: &[(u32, &str)]| list.iter().map(|(pid, exe)| (*pid, exe.to_string())).collect::<Vec<_>>();
        let pid = |list: &[(u32, &str)]| app_source(&on(list), &["LINE.exe".to_string()]).map(|source| source.place.pid);
        assert_eq!(pid(&[(1, "Spotify.exe"), (2, "Discord.exe")]), Some(2));
        assert_eq!(pid(&[(2, "Discord.exe"), (3, "Zoom.exe")]), None, "どちらの相手に了解を取ったか分からない");
        assert_eq!(pid(&[(2, "Discord.exe"), (4, "LINE.exe")]), None);
        assert_eq!(pid(&[(4, "LINE.exe")]), None, "触らせないアプリ");
        assert_eq!(pid(&[(5, "msedge.exe"), (6, "")]), None);
    }

    #[test]
    fn only_one_call_page_is_heard() {
        let tab = |url: &str| Tab { id: 7, window: 1, url: url.into(), title: "作った会議".into(), incognito: false };
        let meet = tab("https://meet.google.com/abc-defg-hij");
        assert_eq!(page_source(1, std::slice::from_ref(&meet)).map(|source| source.place.tab), Some(7));
        assert!(page_source(1, &[tab("https://discord.com/channels/1/2")]).is_some());
        assert!(page_source(1, &[meet.clone(), tab("https://www.youtube.com/watch?v=a")]).is_none());
        for url in ["https://www.youtube.com/watch?v=a", "https://x.com/home", "https://chat.openai.com/c/1", "https://example.com/videos/meeting-tips", "https://example.com/?q=meeting", "https://discord.com/blog", "https://meet.google.com.example.com/a"] {
            assert!(page_source(1, &[tab(url)]).is_none(), "{url}");
        }
        assert!(page_source(1, &[Tab { incognito: true, ..meet }]).is_none());
    }
}
