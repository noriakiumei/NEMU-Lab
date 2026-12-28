//! ほかの人のことば（決定 095 の「イ」）。通話の相手のことばを、使う人が了解を取ってオンにした、その 1 回の通話のあいだだけ聞く。
//!
//! - 聞くのは、人と話すアプリか、Chrome で開いた人と話すページの音だけ。そのアプリの音だけを取るので、ほかの音は混ざらない
//! - 持つのは直近 2 分の音。渡すのは、使う人がたずねたときだけ。ネムが自分から渡すことはない
//! - 通話が終わったら、オフに戻す。「ちょっと見ないで」・アプリを開き直したときも、オフに戻る
//! - 声の聞き分けの記録には足さない。そばにいる人の声（マイク）は、聞かない

use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};

use super::ears::{Ear, Place, Taken};
use super::except::{self, Tab};
use super::{may, Kind};

const EVERY: Duration = Duration::from_secs(1);
/// 相手の音も、マイクの使用もなくなってから、通話が終わったとみるまで
const OVER: Duration = Duration::from_secs(30);
/// オンにしたまま、通話が始まらないとき
const NEVER: Duration = Duration::from_secs(10 * 60);

const NOTHING: &str = "この 2 分に聞いた、相手のことばがないよ。";
const ENDED: &str = "通話が終わったみたいだから、相手の声を聞くのはやめたよ。";
const STARTED: &str = "相手の声も聞いてるね。やめるときは「見ないで」って言って。";

static EAR: Ear = Ear::new();

/// 聞くのをやめて、聞いた音を全部捨てる
pub fn clear() {
    EAR.clear();
}

/// いま、相手の声を聞いているか（設定とチャットの印）
pub fn listening() -> bool {
    EAR.listening()
}

/// 通話が終わったかを見る
struct Call {
    on: Instant,
    /// 最後に、通話していると分かったとき
    last: Option<Instant>,
}

impl Call {
    fn over(&mut self, now: Instant, talking: bool) -> bool {
        if talking {
            self.last = Some(now);
        }
        match self.last {
            Some(last) => now.duration_since(last) >= OVER,
            None => now.duration_since(self.on) >= NEVER,
        }
    }
}

/// 音を出しているアプリ（番号と名前）のうち、人と話すアプリ。1 つに決まらなければ None
fn app_place(speakers: &[(u32, String)], blocked: &[String]) -> Option<Place> {
    let mut found = speakers.iter().filter(|(_, exe)| except::talks(exe) && !crate::blocked::is_blocked(exe, blocked));
    let (pid, exe) = found.next()?;
    found.all(|(other, _)| other == pid).then(|| Place { pid: *pid, tab: 0, url: exe.clone() })
}

/// 音を出しているタブが 1 つだけで、人と話すページなら、そこ
fn page_place(pid: u32, tabs: &[Tab]) -> Option<Place> {
    let [tab] = tabs else { return None };
    except::talk_page(tab).then(|| Place { pid, tab: tab.id, url: tab.url.clone() })
}

/// 相手の声が出ているところと、通話していそうか
fn look(app: &AppHandle) -> (Option<Place>, bool) {
    use crate::hear::call;
    let mic = call::apps(false).is_some_and(|apps| apps.iter().any(Option::is_some));
    let Some(blocked) = crate::confirm::known_blocked_apps(app) else { return (None, mic) };
    let pids: Vec<u32> = call::apps(true).unwrap_or_default().into_iter().flatten().collect();
    let speakers: Vec<(u32, String)> = pids.iter().copied().zip(super::ears::names(pids.iter().copied().map(Some).collect())).collect();
    let browser = speakers.iter().any(|(_, exe)| super::front::is_chrome(exe)) && !crate::blocked::is_blocked("chrome.exe", &blocked);
    let place = app_place(&speakers, &blocked).or_else(|| {
        // 人と話すアプリが 2 つ以上鳴っているときは、どちらか分からないので、Chrome も見ない
        let (pid, tabs) = (browser && !speakers.iter().any(|(_, exe)| except::talks(exe)) && crate::extension::connected()).then(super::ears::chrome)?.ok()?;
        page_place(pid, &tabs)
    });
    let talking = mic || place.is_some();
    (place, talking)
}

/// オンのあいだ、相手の声を聞き、通話が終わったらオフに戻す
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut call: Option<Call> = None;
        let mut told = false;
        loop {
            std::thread::sleep(EVERY);
            if !may(&app, Kind::Others) {
                if call.take().is_some() {
                    clear();
                    let _ = app.emit_to("settings", "see", ());
                }
                told = false;
                continue;
            }
            let at = Instant::now();
            let call = call.get_or_insert(Call { on: at, last: None });
            EAR.check();
            let (place, talking) = look(&app);
            let before = listening();
            EAR.checked(at, place);
            if call.over(at, talking) {
                let started = call.last.is_some();
                super::end_others(&app);
                if started {
                    crate::chat::say_lightly(&app, ENDED);
                }
                continue;
            }
            // 調べているあいだにオフにされていたら、捨て直す
            if !may(&app, Kind::Others) {
                clear();
            }
            if before != listening() {
                let _ = app.emit_to("settings", "see", ());
            }
            if listening() && !std::mem::replace(&mut told, true) {
                crate::chat::say_lightly(&app, STARTED);
            }
        }
    });
}

/// 直近の、相手のことば
pub fn take(app: &AppHandle, ticket: u64, limit: Duration) -> Taken {
    let until = Instant::now() + limit;
    if !may(app, Kind::Others) {
        return Err("いまは、相手の声は聞いてないよ。");
    }
    let sound = EAR.sound().ok_or(if EAR.failed() { super::ears::CANNOT_OPEN } else { NOTHING })?;
    let words = super::ears::write(app, Kind::Others, ticket, until, sound)?;
    if words.is_empty() { Err(NOTHING) } else { Ok(words.join("\n")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_ends_with_the_call() {
        let start = Instant::now();
        let at = |s: u64| start + Duration::from_secs(s);
        let mut call = Call { on: start, last: None };
        assert!(!call.over(at(5), false) && !call.over(at(60), true) && !call.over(at(80), false));
        assert!(!call.over(at(85), true) && !call.over(at(114), false), "相手が黙っているだけ");
        assert!(call.over(at(115), false));
        let mut never = Call { on: start, last: None };
        assert!(!never.over(at(599), false) && never.over(at(600), false), "つけたまま忘れない");
    }

    #[test]
    fn only_one_talking_app_is_heard() {
        let on = |list: &[(u32, &str)]| list.iter().map(|(pid, exe)| (*pid, exe.to_string())).collect::<Vec<_>>();
        let place = |list: &[(u32, &str)]| app_place(&on(list), &["LINE.exe".to_string()]).map(|place| place.pid);
        assert_eq!(place(&[(1, "Spotify.exe"), (2, "Discord.exe")]), Some(2));
        assert_eq!(place(&[(2, "Discord.exe"), (3, "Zoom.exe")]), None, "どちらの相手に了解を取ったか分からない");
        assert_eq!(place(&[(4, "LINE.exe")]), None, "触らせないアプリ");
        assert_eq!(place(&[(5, "msedge.exe"), (6, "")]), None);
    }

    #[test]
    fn only_one_talking_page_is_heard() {
        let tab = |url: &str, incognito| Tab { id: 7, window: 1, url: url.into(), title: "作った会議".into(), incognito };
        let meet = tab("https://meet.google.com/abc-defg-hij", false);
        assert_eq!(page_place(1, std::slice::from_ref(&meet)).map(|place| place.tab), Some(7));
        assert!(page_place(1, &[meet.clone(), tab("https://www.youtube.com/watch?v=a", false)]).is_none());
        for other in [tab("https://www.youtube.com/watch?v=a", false), tab("https://x.com/home", false), tab("https://meet.google.com/abc", true)] {
            assert!(page_place(1, &[other]).is_none());
        }
    }
}
