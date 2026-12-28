//! 話す係（いつもの頭脳）に渡す、決まった形の情報（決定 095）：打っている・離れている、触られたこと、PC の様子、ネムが気づいた自分のこと。
//!
//! - ここにあるのは、種類・数・時刻だけ。題名・ことば・ファイルの名前・どのキーかは、入れる場所がない
//! - メモリにだけ置く。渡すのは、話しかけられたときに、前と変わったものだけ。合わせて `CHARS` 字まで
//! - 渡してよいかは、種類ごとに `see::may` に聞く。オフ・「ちょっと見ないで」のあいだは、数えもしない（あとでオンにしても、その前のことは渡らない）

use std::collections::HashMap;
use std::sync::Mutex;

use chrono::{DateTime, Duration, Local};
use serde::Deserialize;
use tauri::AppHandle;

use super::{may, sent, Kind, Why};

/// 1 回に渡す長さ（文字。仮の値）
const CHARS: usize = 300;
/// 触られたことを、ひとまとめにする長さ
const TOUCH_FOR: Duration = Duration::minutes(10);
/// 打つのがこれより空いたら、別のひと続きとみる
const WORK_GAP: Duration = Duration::minutes(5);
/// これより短く打ったことは、渡さない
const WORK_SHORTEST: Duration = Duration::minutes(3);
/// これより長く何も触らなければ、離れていたとみる
const AWAY: Duration = Duration::minutes(5);
/// 打っていたこと・離れていたことを渡すのは、終わってからこの長さまで
const NEWS_FOR: Duration = Duration::minutes(30);

type Time = DateTime<Local>;

/// 使う人が NEMU. にしたこと
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Touch {
    Pat,
    /// つかんで、離した
    Hold,
    Click,
}

/// 離した場所（画面を左右 3 つに分けて）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Left,
    Middle,
    Right,
}

/// 始まりと終わり
#[derive(Debug, Clone, Copy, PartialEq)]
struct Span {
    from: Time,
    to: Time,
}

#[derive(Default)]
struct Signs {
    /// いちばん新しい、打っていたひと続きと、そのアプリの種類
    work: Option<(Span, &'static str)>,
    typing: bool,
    /// いちばん新しい、離れていたあいだ
    away: Option<Span>,
    /// 見はじめたとき。離れていた長さを、これより前にさかのぼらせない
    since: Option<Time>,
    touches: Vec<(Time, Touch, u32, Option<Side>)>,
    /// 会話の番号と、そこで渡した中身（種類ごと）
    told: (u64, HashMap<Kind, String>),
}

/// 渡す 1 行。`key` が前と同じなら、渡さない（「何分前」のように、いつも変わるものは入れない）
struct Line {
    kind: Kind,
    key: String,
    text: String,
}

static SIGNS: Mutex<Option<Signs>> = Mutex::new(None);

fn with<T>(work: impl FnOnce(&mut Signs) -> T) -> T {
    work(SIGNS.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Signs::default))
}

impl Signs {
    fn typing(&mut self, on: bool, app: &'static str, now: Time) {
        // 打っているあいだは、終わるまで知らせが来ないので、どれだけ空いても続き
        let going = std::mem::replace(&mut self.typing, on);
        match &mut self.work {
            Some((span, last)) if (going || now - span.to < WORK_GAP) && (*last == app || !on) => span.to = now,
            _ if on => self.work = Some((Span { from: now, to: now }, app)),
            _ => {}
        }
    }

    /// 最後に触ってからの長さを、ときどき聞く
    fn idle(&mut self, idle: Duration, now: Time) {
        let from = (now - idle).max(*self.since.get_or_insert(now));
        if now - from < AWAY {
            return;
        }
        match &mut self.away {
            // 同じ「離れている」の続き。読むたびに少しずれるので、始まりは近ければ同じとみる
            Some(span) if (span.from - from).abs() < Duration::minutes(1) => span.to = now,
            _ => self.away = Some(Span { from, to: now }),
        }
    }

    fn touched(&mut self, touch: Touch, ms: u32, side: Option<Side>, now: Time) {
        self.touches.retain(|(at, ..)| now - *at < TOUCH_FOR);
        self.touches.push((now, touch, ms, side));
        // 続けて何百回も押されても、たまり続けない
        let extra = self.touches.len().saturating_sub(200);
        self.touches.drain(..extra);
    }

    fn work_line(&self, now: Time) -> Option<Line> {
        let mut parts = Vec::new();
        let mut key = String::new();
        let work = self.work.map(|(span, app)| (Span { to: if self.typing { now } else { span.to }, ..span }, app));
        if let Some((span, app)) = work.filter(|(span, _)| span.to - span.from >= WORK_SHORTEST && now - span.to < NEWS_FOR) {
            let end = if self.typing { "いまも打っている" } else { "いまは打っていない" };
            parts.push(format!("{}から {} 分、{app}で打っていた（{end}）", clock(span.from), (span.to - span.from).num_minutes()));
            key += &format!("{}{app}{}", span.from, self.typing);
        }
        if let Some(span) = self.away.filter(|span| now - span.to < NEWS_FOR) {
            parts.push(format!("{}から {} 分、PC を触っていなかった", clock(span.from), (span.to - span.from).num_minutes()));
            key += &clock(span.from);
        }
        (!parts.is_empty()).then(|| Line { kind: Kind::Work, key, text: format!("作業：{}", parts.join("。")) })
    }

    fn touch_line(&self, now: Time) -> Option<Line> {
        let recent: Vec<_> = self.touches.iter().filter(|(at, ..)| now - *at < TOUCH_FOR).collect();
        let last = recent.last()?;
        let mut parts = Vec::new();
        for (touch, name) in [(Touch::Pat, "頭をなでられた"), (Touch::Hold, "つかまれた"), (Touch::Click, "クリックされた")] {
            let these: Vec<_> = recent.iter().filter(|(_, t, ..)| *t == touch).collect();
            if these.is_empty() {
                continue;
            }
            let mut more = String::new();
            if touch != Touch::Click {
                let total: u64 = these.iter().map(|(_, _, ms, _)| u64::from(*ms)).sum();
                more += &format!("、合わせて {} 秒", (total / 1000).max(1));
            }
            if let Some(side) = these.last().and_then(|(.., side)| *side) {
                more += match side {
                    Side::Left => "、最後は画面の左に置かれた",
                    Side::Middle => "、最後は画面のまんなかに置かれた",
                    Side::Right => "、最後は画面の右に置かれた",
                };
            }
            parts.push(format!("{name}（{} 回{more}）", these.len()));
        }
        Some(Line { kind: Kind::Touch, key: last.0.to_string(), text: format!("この 10 分にされたこと：{}", parts.join("、")) })
    }

    /// この種類を、いま見てよくない：たまっていた分も捨てる
    fn drop(&mut self, kind: Kind) {
        match kind {
            Kind::Work => {
                self.work = None;
                self.typing = false;
                self.away = None;
                self.since = None;
            }
            Kind::Touch => self.touches.clear(),
            _ => {}
        }
    }

    /// 前と変わった行だけを、`CHARS` 字まで選ぶ。入りきらなかったものは、次に回す
    fn choose(&mut self, conversation: u64, lines: Vec<Line>, mut allow: impl FnMut(Kind) -> bool) -> String {
        if self.told.0 != conversation {
            self.told = (conversation, HashMap::new());
        }
        let mut out = String::new();
        for line in lines {
            let new = self.told.1.get(&line.kind) != Some(&line.key);
            if new && out.chars().count() + line.text.chars().count() + 3 <= CHARS && allow(line.kind) {
                out += &format!("- {}\n", line.text);
                self.told.1.insert(line.kind, line.key);
            }
        }
        out
    }
}

fn clock(at: Time) -> String {
    at.format("%H:%M").to_string()
}

/// PC の様子。少し動いただけでは変わらないように、粗い数にする
#[derive(Debug, Default, Clone, PartialEq)]
struct Pc {
    /// 音量（0〜1）と、消音か
    volume: Option<(f32, bool)>,
    /// 電池（%）と、つないでいるか。電池のない PC では None
    battery: Option<(u8, bool)>,
    /// いちばん空きの少ないドライブの、空き（GB）と割合（%）
    disk: Option<(u64, u64)>,
}

impl Pc {
    fn line(&self) -> Option<Line> {
        let mut parts = Vec::new();
        if let Some((volume, muted)) = self.volume {
            parts.push(if muted { "音は消音".into() } else { format!("音量は {}% くらい", (volume * 10.0).round() as u32 * 10) });
        }
        if let Some((battery, plugged)) = self.battery {
            parts.push(format!("電池は {}% くらい（{}）", (u32::from(battery) + 5) / 10 * 10, if plugged { "電源につないでいる" } else { "電池で動いている" }));
        }
        if let Some((free, percent)) = self.disk {
            parts.push(if percent < 10 { format!("保存場所の空きが少ない（あと {free} GB くらい）") } else { "保存場所の空きは足りている".into() });
        }
        let text = parts.join("、");
        // 空きの GB は毎回動くので、比べるときは「少ないか」だけを見る
        let key = format!("{:?}{:?}{:?}", self.volume.map(|(v, m)| ((v * 10.0).round() as u32, m)), self.battery.map(|(b, p)| ((u32::from(b) + 5) / 10, p)), self.disk.map(|(_, p)| p < 10));
        (!text.is_empty()).then(|| Line { kind: Kind::Pc, key, text: format!("PC：{text}") })
    }

    fn read() -> Self {
        let disk = crate::care::drives().into_iter().filter(|d| d.total > 0).min_by_key(|d| d.free * 100 / d.total);
        Pc { volume: crate::voice_quiet::level(), battery: battery(), disk: disk.map(|d| (d.free / (1 << 30), d.free * 100 / d.total)) }
    }
}

#[cfg(windows)]
fn battery() -> Option<(u8, bool)> {
    use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut status = SYSTEM_POWER_STATUS::default();
    // SAFETY: 電池の様子を読むだけ
    unsafe { GetSystemPowerStatus(&mut status) }.ok()?;
    // 128：電池がない。255：分からない
    (status.BatteryFlag & 128 == 0 && status.BatteryLifePercent <= 100).then_some((status.BatteryLifePercent, status.ACLineStatus == 1))
}

#[cfg(not(windows))]
fn battery() -> Option<(u8, bool)> {
    None
}

/// 打ちはじめた・打ち終えた（`cursor.rs`）。NEMU. のウィンドウで打っているあいだは、来ない
pub fn typing(app: &AppHandle, on: bool) {
    if !may(app, Kind::Work) {
        return drop(Kind::Work);
    }
    let group = if on { crate::typing::front_app().map_or("ほかのアプリ", |exe| super::except::group(&exe)) } else { "" };
    with(|s| s.typing(on, group, Local::now()));
}

/// 体から：なでた・つかんだ・クリックした
pub fn touched(app: &AppHandle, touch: Touch, ms: u32, side: Option<Side>) {
    if !may(app, Kind::Touch) {
        return drop(Kind::Touch);
    }
    with(|s| s.touched(touch, ms, side, Local::now()));
}

/// 離れているあいだを、1 分ごとに見る
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        if !may(&app, Kind::Work) {
            drop(Kind::Work);
        } else if let Some(idle) = crate::typing::idle().and_then(|idle| Duration::from_std(idle).ok()) {
            with(|s| s.idle(idle, Local::now()));
        }
        std::thread::sleep(std::time::Duration::from_secs(60));
    });
}

/// 話しかけられたとき、ネムの頭脳に添える文。オンの種類で、前と変わったものがなければ空
pub fn for_chat(app: &AppHandle, conversation: u64) -> String {
    let on = |kind| may(app, kind);
    let now = Local::now();
    let mut lines = Vec::new();
    // オフの種類は、作りもしない（PC の様子は、読むのにも時間がかかる）
    if on(Kind::Pc) {
        lines.extend(Pc::read().line());
    }
    if on(Kind::Own) {
        let noticed = crate::will::noticed();
        if !noticed.is_empty() {
            let text = noticed.join("。");
            lines.push(Line { kind: Kind::Own, key: text.clone(), text: format!("あなたが、このごろの自分について気づいたこと：{text}") });
        }
    }
    let out = with(|s| {
        // 変わりやすいものを先に
        let mut all = Vec::new();
        if on(Kind::Touch) {
            all.extend(s.touch_line(now));
        }
        if on(Kind::Work) {
            all.extend(s.work_line(now));
        }
        all.extend(lines);
        // 記録に残せないものは、渡さない
        s.choose(conversation, all, |kind| sent(app, kind, Why::Talked).is_ok())
    });
    wrap(&out)
}

fn wrap(lines: &str) -> String {
    if lines.is_empty() {
        return String::new();
    }
    format!("（内側。NEMU. のアプリが見た様子で、使う人のことばではない）\n{lines}話に関係があるときだけ、自分のことばで短く触れる。関係がなければ触れない。見張っているような言い方はしない。\n（内側ここまで）\n\n")
}

/// この種類の、たまっていた分を捨てる（オフにしたとき・「ちょっと見ないで」のとき）
pub fn drop(kind: Kind) {
    with(|s| s.drop(kind));
}

/// 忘れる（チャットの記録を消したとき）
pub fn clear() {
    with(|s| *s = Signs::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(minute: i64) -> Time {
        use chrono::TimeZone;
        Local.with_ymd_and_hms(2027, 1, 5, 10, 0, 0).unwrap() + Duration::minutes(minute)
    }

    fn all(s: &mut Signs, conversation: u64, minute: i64) -> String {
        let lines = [s.touch_line(at(minute)), s.work_line(at(minute))].into_iter().flatten().collect();
        s.choose(conversation, lines, |_| true)
    }

    #[test]
    fn typing_becomes_one_stretch_with_its_start_and_length() {
        let mut s = Signs::default();
        s.typing(true, "文書のアプリ", at(0));
        s.typing(false, "", at(1));
        assert_eq!(all(&mut s, 1, 2), "", "少し打っただけでは、渡さない");
        s.typing(true, "文書のアプリ", at(4));
        s.typing(false, "", at(12));
        assert_eq!(all(&mut s, 1, 13), "- 作業：10:00から 12 分、文書のアプリで打っていた（いまは打っていない）\n");
        assert_eq!(all(&mut s, 1, 14), "", "同じことは、くり返さない");
        assert!(!all(&mut s, 2, 14).is_empty(), "新しい会話には、渡す");
        s.typing(true, "ゲーム", at(15));
        assert!(all(&mut s, 4, 25).contains("10:15から 10 分、ゲームで打っていた（いまも打っている）"));
        assert_eq!(s.work.unwrap().0.from, at(15), "アプリが替わったら、別のひと続き");
        s.typing(false, "", at(26));
        assert_eq!(all(&mut s, 3, 60), "", "古くなったら、渡さない");
    }

    #[test]
    fn being_away_counts_once() {
        let mut s = Signs::default();
        s.idle(Duration::hours(3), at(0));
        assert!(s.away.is_none(), "見はじめる前のことは、数えない");
        s.idle(Duration::minutes(2), at(2));
        assert!(s.away.is_none());
        for minute in 5..=20 {
            s.idle(Duration::minutes(minute), at(minute));
        }
        assert_eq!(all(&mut s, 1, 21), "- 作業：10:00から 20 分、PC を触っていなかった\n");
    }

    #[test]
    fn touches_are_only_counts() {
        let mut s = Signs::default();
        s.touched(Touch::Pat, 3_000, None, at(0));
        s.touched(Touch::Pat, 4_500, None, at(1));
        s.touched(Touch::Hold, 2_000, Some(Side::Right), at(2));
        s.touched(Touch::Click, 0, None, at(3));
        assert_eq!(all(&mut s, 1, 4), "- この 10 分にされたこと：頭をなでられた（2 回、合わせて 7 秒）、つかまれた（1 回、合わせて 2 秒、最後は画面の右に置かれた）、クリックされた（1 回）\n");
        assert_eq!(all(&mut s, 1, 5), "");
        for _ in 0..500 {
            s.touched(Touch::Click, 0, None, at(6));
        }
        assert!(s.touches.len() <= 200);
        assert_eq!(all(&mut s, 2, 30), "");
    }

    #[test]
    fn nothing_from_before_a_stop_comes_out_later() {
        let mut s = Signs::default();
        s.typing(true, "ゲーム", at(0));
        s.typing(false, "", at(4));
        s.touched(Touch::Pat, 3_000, None, at(4));
        s.idle(Duration::zero(), at(4));
        s.drop(Kind::Work);
        s.drop(Kind::Touch);
        // 止めているあいだに始まった・終わったことの、終わりだけが来ても、始まりは分からない
        s.typing(false, "", at(8));
        s.idle(Duration::minutes(9), at(9));
        assert_eq!(all(&mut s, 1, 9), "");
        s.idle(Duration::minutes(15), at(15));
        assert_eq!(all(&mut s, 1, 15), "- 作業：10:09から 6 分、PC を触っていなかった\n");
    }

    #[test]
    fn small_changes_of_the_pc_are_not_news() {
        let pc = Pc { volume: Some((0.31, false)), battery: Some((52, false)), disk: Some((300, 60)) };
        let line = pc.line().unwrap();
        assert_eq!(line.text, "PC：音量は 30% くらい、電池は 50% くらい（電池で動いている）、保存場所の空きは足りている");
        assert_eq!(line.key, Pc { volume: Some((0.29, false)), battery: Some((49, false)), disk: Some((299, 59)) }.line().unwrap().key);
        assert_ne!(line.key, Pc { battery: Some((52, true)), ..pc.clone() }.line().unwrap().key);
        assert!(Pc { disk: Some((9, 3)), ..pc }.line().unwrap().text.contains("あと 9 GB"));
        assert!(Pc::default().line().is_none());
    }

    #[test]
    fn what_is_off_or_too_long_is_left_out() {
        let mut s = Signs::default();
        let line = |kind, n: usize| Line { kind, key: "1".into(), text: "あ".repeat(n) };
        let out = s.choose(1, vec![line(Kind::Touch, 200), line(Kind::Work, 200), line(Kind::Pc, 50)], |_| true);
        assert!(out.chars().count() <= CHARS);
        assert_eq!(out.lines().count(), 2, "入らないものだけを、次に回す");
        assert_eq!(s.choose(1, vec![line(Kind::Work, 200)], |_| true).lines().count(), 1);
        assert_eq!(s.choose(1, vec![line(Kind::Own, 10)], |_| false), "", "記録できないものは、渡さない");
        assert_eq!(wrap(""), "");
    }
}
