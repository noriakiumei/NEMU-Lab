//! ほかの人のことば（決定 095 の「イ」）。通話の相手のことばを、使う人が了解を取ってオンにした、その 1 回の通話のあいだだけ聞く。
//!
//! - 聞くのは、使う人が選んだ 1 つのアプリか、Chrome で開いた通話のページの音だけ。オンにできるのは、その通話が始まってから
//! - 持つのは直近 2 分の音。渡すのは、使う人がたずねたときだけ。ネムが自分から渡すことはない
//! - 通話が終わったら、オフに戻す。「ちょっと見ないで」・アプリを開き直したときも、オフに戻る
//! - 声の聞き分けの記録には足さない。そばにいる人の声（マイク）は、聞かない

use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use super::ears::{Ear, Owner, Place, Taken};
use super::except::{self, Tab};
use super::{may, Kind};

const EVERY: Duration = Duration::from_secs(1);
/// アプリの音も、そのアプリのマイクの使用もなくなってから、通話が終わったとみるまで。
/// 同じアプリですぐ次の通話を始めると、続きと分けられないので、短くする
const OVER: Duration = Duration::from_secs(15);
/// ページの音がなくなってから、終わったとみるまで。Chrome のマイクは、どのタブのものか分からないので見ない。だれも話さない間もあるので、長く待つ
const PAGE_OVER: Duration = Duration::from_secs(60);
/// 音を出し続けるアプリがあっても、ここで一度オフに戻す
const LONGEST: Duration = Duration::from_secs(3 * 60 * 60);

const NOTHING: &str = "この 2 分に聞いた、相手のことばがないよ。";
/// 吹き出しに出す知らせ。デスクトップにいるのがネルカでも、おかしくない文にする
const ENDED: &str = "通話が終わったようなので、相手の声を聞くのをやめました。";
const STARTED: &str = "通話の相手の声を聞きはじめました。やめるときは「見ないで」と言ってください。";
const CHROME: &str = "chrome.exe";

static EAR: Ear = Ear::new();
/// 使う人が了解を取ったと選んだ通話と、何回めに選んだか
static CHOSEN: Mutex<(u64, Option<Source>)> = Mutex::new((0, None));

fn chosen() -> MutexGuard<'static, (u64, Option<Source>)> {
    CHOSEN.lock().unwrap_or_else(|e| e.into_inner())
}

/// 聞くのをやめて、聞いた音と、選んだ通話を捨てる
pub fn clear(app: &AppHandle) {
    chosen().1 = None;
    EAR.clear();
    crate::tray::show_listening(app, false);
}

/// 聞いた音だけを捨てる（「〜は忘れて」と言われたとき）。通話のあいだは、また聞く
pub fn drop_sound() {
    EAR.clear();
}

/// 相手の声を聞いているか、聞いた音をまだ持っているか（設定・チャット・タスクトレイの印）
pub fn listening() -> bool {
    EAR.holding()
}

/// 通話の相手の声が出ているところ
#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    /// アプリの名前。ページなら chrome.exe
    exe: String,
    place: Place,
}

impl Source {
    fn page(&self) -> bool {
        self.place.tab != 0
    }

    /// 画面とのやりとりに使う名前
    fn key(&self) -> String {
        if self.page() { format!("tab:{}", self.place.tab) } else { self.exe.to_lowercase() }
    }

    /// 同じ通話か。ページは、同じタブで、同じ会議の場所のとき
    fn same(&self, other: &Self) -> bool {
        self.key() == other.key() && (!self.page() || except::call_place(&self.place.url) == except::call_place(&other.place.url))
    }
}

/// 画面に出す、いま通話していそうなところ
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Caller {
    key: String,
    /// アプリの名前か、ページのサイト
    name: String,
}

/// 了解を取った 1 回の通話
struct Call {
    source: Source,
    on: Instant,
    /// 最後に、その通話が続いていると分かったとき
    last: Instant,
}

impl Call {
    /// 聞いてよいところ。`found` は、いま相手の声が出ているところ全部、`mics` はマイクを使っているアプリ。
    /// `loud` は、無音でない音が届いたか（通話のあとも、音の出口を開けたままのアプリがある）
    fn hear(&mut self, now: Instant, found: &[Source], mics: &[Owner], loud: bool) -> Option<Place> {
        let place = found.iter().find(|found| self.source.same(found)).map(|found| found.place.clone());
        // 録音や配信のアプリがマイクを使い続けていても、通話が続いているとはみない
        if (place.is_some() && loud) || (!self.source.page() && mics.iter().any(|mic| mic.exe.eq_ignore_ascii_case(&self.source.exe))) {
            self.last = now;
        }
        place
    }

    fn over(&self, now: Instant) -> bool {
        now.duration_since(self.last) >= if self.source.page() { PAGE_OVER } else { OVER } || now.duration_since(self.on) >= LONGEST
    }
}

/// 音を出しているアプリのうち、通話のアプリ。触らせないアプリと、その子から別のアプリも音を出しているもの（音を分けて取れない）は除く
fn app_sources(speakers: &[Owner], blocked: &[String]) -> Vec<Source> {
    let mut found: Vec<Source> = Vec::new();
    for app in speakers.iter().filter(|app| except::calls(&app.exe) && !crate::blocked::is_blocked(&app.exe, blocked)) {
        if !mixed(app.pid, speakers) && !found.iter().any(|source| source.exe.eq_ignore_ascii_case(&app.exe)) {
            found.push(Source { exe: app.exe.clone(), place: Place { pid: app.pid, tab: 0, url: app.exe.clone() } });
        }
    }
    found
}

/// `pid` から開いた別のアプリも音を出しているか（音を分けて取れない）
fn mixed(pid: u32, speakers: &[Owner]) -> bool {
    speakers.iter().any(|other| other.above.contains(&pid))
}

/// 音を出しているタブが 1 つだけで、通話のページなら、そこ
fn page_source(pid: u32, tabs: &[Tab], speakers: &[Owner]) -> Option<Source> {
    let [tab] = tabs else { return None };
    (!mixed(pid, speakers) && !tab.incognito && except::call_place(&tab.url).is_some()).then(|| Source { exe: CHROME.into(), place: Place { pid, tab: tab.id, url: tab.url.clone() } })
}

/// 相手の声が出ているところ全部と、マイクを使っているアプリ。`pages` は、Chrome のページも調べるか（拡張に聞くので、要るときだけ）。
/// 音を出しているものを 1 つでも調べられなければ、混ざっているか分からないので、どこもないとみる
fn look(app: &AppHandle, pages: bool) -> (Vec<Source>, Vec<Owner>) {
    use crate::hear::call;
    let mics = super::ears::owners(call::apps(false).unwrap_or_default().into_iter().flatten().collect()).unwrap_or_default();
    let speakers = call::apps(true).and_then(|pids| pids.into_iter().collect::<Option<Vec<_>>>()).and_then(super::ears::owners);
    let (Some(speakers), Some(blocked)) = (speakers, crate::confirm::known_blocked_apps(app)) else { return (Vec::new(), mics) };
    let mut found = app_sources(&speakers, &blocked);
    let chrome = pages && speakers.iter().any(|app| super::front::is_chrome(&app.exe)) && !crate::blocked::is_blocked(CHROME, &blocked) && crate::extension::connected();
    if let Some(Ok((pid, tabs))) = chrome.then(super::ears::chrome) {
        found.extend(page_source(pid, &tabs, &speakers));
    }
    (found, mics)
}

/// いま通話していそうなところ。使う人が、了解を取った 1 つを選ぶ
pub fn callers(app: &AppHandle) -> Vec<Caller> {
    let name = |source: &Source| match except::call_place(&source.place.url).filter(|_| source.page()) {
        Some((site, _)) => format!("Chrome の {site}"),
        None => source.exe.strip_suffix(".exe").unwrap_or(&source.exe).to_string(),
    };
    look(app, true).0.iter().map(|source| Caller { key: source.key(), name: name(source) }).collect()
}

/// 使う人が選んだ通話を覚える。もう鳴っていなければ false
pub fn choose(app: &AppHandle, key: &str) -> bool {
    let Some(source) = look(app, true).0.into_iter().find(|source| source.key() == key) else { return false };
    EAR.clear();
    let mut chosen = chosen();
    *chosen = (chosen.0 + 1, Some(source));
    true
}

/// オンのあいだ、選んだ通話の相手の声を聞き、通話が終わったらオフに戻す
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut call: Option<(u64, Call)> = None;
        let mut shown = false;
        let mut told = 0;
        loop {
            std::thread::sleep(EVERY);
            let at = Instant::now();
            let (turn, source) = chosen().clone();
            if source.is_none() && may(&app, Kind::Others) && chosen().1.is_none() {
                // 選んだ通話だけが消えた（オンにする途中で、前の通話が終わったなど）
                super::end_others(&app);
            }
            let source = source.filter(|_| may(&app, Kind::Others));
            if let Some(source) = source {
                if call.as_ref().is_none_or(|(number, _)| *number != turn) {
                    call = Some((turn, Call { source, on: at, last: at }));
                }
                let Some((_, call)) = &mut call else { continue };
                let loud = EAR.check();
                let (found, mics) = look(&app, call.source.page());
                let place = call.hear(at, &found, &mics, loud);
                // 調べているあいだに、止められたり、選び直されたりしていないか
                if chosen().0 == turn && may(&app, Kind::Others) {
                    EAR.checked(at, place);
                    let why = match () {
                        _ if EAR.failed() => Some(super::ears::CANNOT_OPEN),
                        _ if call.over(at) => Some(ENDED),
                        _ => None,
                    };
                    if let Some(why) = why {
                        super::end_others(&app);
                        crate::chat::say_lightly(&app, why);
                    }
                }
            }
            if !may(&app, Kind::Others) && (call.take().is_some() || listening()) {
                clear(&app);
            }
            let now = listening();
            if std::mem::replace(&mut shown, now) != now {
                crate::tray::show_listening(&app, now);
                let _ = app.emit_to("settings", "see", ());
            }
            if now && told != turn {
                told = turn;
                crate::chat::say_lightly(&app, STARTED);
            }
        }
    });
}

/// 選んだアプリが、触らせないアプリになっていないか
fn allowed(app: &AppHandle) -> bool {
    let source = chosen().1.clone();
    source.is_some_and(|source| crate::confirm::known_blocked_apps(app).is_some_and(|blocked| !crate::blocked::is_blocked(&source.exe, &blocked)))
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

    fn app(exe: &str) -> Source {
        Source { exe: exe.into(), place: Place { pid: 1, tab: 0, url: exe.into() } }
    }

    fn page(tab: i64, url: &str) -> Source {
        Source { exe: CHROME.into(), place: Place { pid: 1, tab, url: url.into() } }
    }

    fn owner(pid: u32, exe: &str, above: &[u32]) -> Owner {
        Owner { pid, exe: exe.into(), above: above.to_vec() }
    }

    fn call(source: Source, at: Instant) -> Call {
        Call { source, on: at, last: at }
    }

    #[test]
    fn it_ends_with_the_call() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut zoom = call(app("Zoom.exe"), start);
        assert!(zoom.hear(at(60), &[app("Zoom.exe")], &[], true).is_some());
        zoom.hear(at(80), &[], &[owner(1, "zoom.exe", &[])], true);
        assert!(!zoom.over(at(94)), "相手が黙っていても、そのアプリがマイクを使っている");
        zoom.hear(at(94), &[], &[owner(9, "obs64.exe", &[])], true);
        assert!(zoom.over(at(95)), "関係のないアプリのマイクだけでは、続かない");
        let mut quiet = call(app("Zoom.exe"), start);
        quiet.hear(at(14), &[app("Zoom.exe")], &[], false);
        assert!(quiet.over(at(15)), "切ったあとも、無音の出口を開けたままのアプリ");
        zoom.hear(at(3 * 60 * 60), &[app("Zoom.exe")], &[], true);
        assert!(zoom.over(at(3 * 60 * 60)), "音を出し続けるアプリでも、一度オフに戻す");

        let mut meet = call(page(7, "https://meet.google.com/abc"), start);
        meet.hear(at(59), &[], &[owner(1, CHROME, &[])], true);
        assert!(!meet.over(at(59)) && meet.over(at(60)), "Chrome のマイクは、別のタブのものかもしれない");
    }

    #[test]
    fn a_yes_is_only_for_the_chosen_call() {
        let now = Instant::now();
        let mut zoom = call(app("Zoom.exe"), now);
        assert!(zoom.hear(now, &[app("LINE.exe")], &[], true).is_none(), "別のアプリの着信");
        assert!(zoom.hear(now, &[app("LINE.exe"), app("Zoom.exe")], &[], true).is_some());
        let mut meet = call(page(7, "https://meet.google.com/abc?x=1"), now);
        assert!(meet.hear(now, &[page(7, "https://meet.google.com/abc?x=2")], &[], true).is_some());
        for other in [page(7, "https://meet.google.com/zzz"), page(8, "https://meet.google.com/abc"), app(CHROME)] {
            assert!(meet.hear(now, std::slice::from_ref(&other), &[], true).is_none(), "{other:?}");
        }
        let mut web = call(page(7, "https://discord.com/channels/1/2"), now);
        assert!(web.hear(now, &[page(7, "https://discord.com/channels/1/3")], &[], true).is_some(), "通話したまま、別のチャンネルを開く");
    }

    #[test]
    fn only_call_apps_whose_sound_can_be_split_are_offered() {
        let exes = |speakers: &[Owner]| app_sources(speakers, &["LINE.exe".to_string()]).into_iter().map(|source| source.place.pid).collect::<Vec<_>>();
        assert_eq!(exes(&[owner(1, "Spotify.exe", &[]), owner(2, "Discord.exe", &[]), owner(2, "Discord.exe", &[]), owner(3, "Zoom.exe", &[])]), [2, 3]);
        assert!(exes(&[owner(4, "LINE.exe", &[]), owner(5, "OUTLOOK.EXE", &[]), owner(6, "msedge.exe", &[]), owner(7, "", &[])]).is_empty(), "触らせないアプリ・メール・ほかのブラウザ");
        assert!(exes(&[owner(2, "Discord.exe", &[]), owner(8, "chrome.exe", &[2])]).is_empty(), "Discord から開いた Chrome の音が混ざる");
    }

    #[test]
    fn only_one_call_page_is_heard() {
        let tab = |url: &str| Tab { id: 7, window: 1, url: url.into(), title: "作った会議".into(), incognito: false };
        let meet = tab("https://meet.google.com/abc-defg-hij");
        assert_eq!(page_source(1, std::slice::from_ref(&meet), &[]).map(|source| source.place.tab), Some(7));
        assert!(page_source(1, &[tab("https://discord.com/channels/1/2")], &[]).is_some());
        assert!(page_source(1, &[meet.clone(), tab("https://www.youtube.com/watch?v=a")], &[]).is_none());
        for url in ["https://www.youtube.com/watch?v=a", "https://x.com/home", "https://chat.openai.com/c/1", "https://example.com/videos/meeting-tips", "https://example.com/?q=meeting", "https://discord.com/blog", "https://meet.google.com.example.com/a"] {
            assert!(page_source(1, &[tab(url)], &[]).is_none(), "{url}");
        }
        assert!(page_source(1, std::slice::from_ref(&meet), &[owner(3, "Zoom.exe", &[1])]).is_none(), "Chrome から開いた Zoom の音が混ざる");
        assert!(page_source(1, &[Tab { incognito: true, ..meet }], &[]).is_none());
    }
}
