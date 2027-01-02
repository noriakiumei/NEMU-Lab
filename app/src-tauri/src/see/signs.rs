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
use crate::chat::Room;

/// 渡した中身を覚えておく会話の数（声と文字で、頭脳が分かれている）
const CONVERSATIONS: usize = 4;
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

/// カメラで読んだ顔の出来事（`app/src/face.ts` の Face と同じ）。決まったものだけで、ことばは入れられない
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Face {
    Smile,
    MouthOpen,
    EyesClosed,
    FacingScreen,
    FacingAside,
    FacingDown,
    Nod,
    Shake,
    Gone,
    Back,
}

impl Face {
    fn words(self) -> &'static str {
        match self {
            Face::Smile => "口角が上がった",
            Face::MouthOpen => "口が開いた",
            Face::EyesClosed => "目を閉じた",
            Face::FacingScreen => "画面のほうを向いた",
            Face::FacingAside => "横を向いた",
            Face::FacingDown => "下を向いた",
            Face::Nod => "うなずいた",
            Face::Shake => "首を横に振った",
            Face::Gone => "顔が見えなくなった",
            Face::Back => "また顔が見えた",
        }
    }
}

/// 顔の出来事を渡すのは、起きてからこの長さまで
const FACE_FOR: Duration = Duration::seconds(60);
/// 覚えておく顔の出来事の数
const FACES: usize = 12;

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
    /// その前の、`WORK_SHORTEST` より長く打っていたひと続き。少しだけ別のアプリで打っても、消えないように
    long: Option<(Span, &'static str)>,
    /// 1 分ごとに読んだ PC の様子（返事の前に読むと、待たせる）
    pc: Pc,
    typing: bool,
    /// いちばん新しい、離れていたあいだ
    away: Option<Span>,
    /// 見はじめたとき。離れていた長さを、これより前にさかのぼらせない
    since: Option<Time>,
    touches: Vec<(Time, Touch, u32, Option<Side>)>,
    /// 顔の出来事（`face.ts` が読んだもの）
    faces: Vec<(Time, Face)>,
    /// 会話の番号と、そこで渡した中身（種類ごと）
    told: Vec<(u64, HashMap<Kind, String>)>,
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
            _ if on => {
                let mut old = self.work.replace((Span { from: now, to: now }, app));
                if let Some((span, _)) = &mut old {
                    if going {
                        span.to = now;
                    }
                }
                self.long = old.filter(|(span, _)| span.to - span.from >= WORK_SHORTEST).or(self.long.take());
            }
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
        let told = |(span, _): &(Span, &str)| span.to - span.from >= WORK_SHORTEST && now - span.to < NEWS_FOR;
        let latest = work.filter(told);
        if let Some((span, app)) = latest.or(self.long.filter(told)) {
            let end = if self.typing && latest.is_some() { "いまも打っている" } else { "いまは打っていない" };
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

    fn saw(&mut self, face: Face, now: Time) {
        self.faces.push((now, face));
        let extra = self.faces.len().saturating_sub(FACES);
        self.faces.drain(..extra);
    }

    /// `told` は、この会話で前に渡した分の目印。そこより後の出来事だけを渡す
    fn face_line(&self, now: Time, told: Option<&str>) -> Option<Line> {
        // 首ふりは、向きを変えただけでも読むので、直るまで渡さない（決定 111）
        let recent: Vec<_> = self.faces.iter().filter(|(at, face)| now - *at < FACE_FOR && *face != Face::Shake).collect();
        let last = recent.last()?;
        let new = told.and_then(|told| recent.iter().rposition(|(at, _)| at.to_string() == told)).map_or(0, |at| at + 1);
        // 新しいものがなくても行は作る（目印が同じなので、渡さない）
        let words = recent[new.min(recent.len() - 1)..].iter().map(|(at, face)| format!("{} 秒前に{}", (now - *at).num_seconds().max(0), face.words()));
        let words = words.collect::<Vec<_>>();
        // 長すぎると 1 行ごと落ちるので、新しいほうを残す
        let words = words[words.len().saturating_sub(8)..].join("、");
        Some(Line { kind: Kind::Face, key: last.0.to_string(), text: format!("カメラに映った使う人の動き（起きた順）：{words}。動きだけで、気持ちは分からない") })
    }

    /// この種類を、いま見てよくない：たまっていた分も捨てる
    fn drop(&mut self, kind: Kind) {
        match kind {
            Kind::Work => {
                self.work = None;
                self.long = None;
                self.typing = false;
                self.away = None;
                self.since = None;
            }
            Kind::Touch => self.touches.clear(),
            Kind::Face => self.faces.clear(),
            Kind::Pc => self.pc = Pc::default(),
            _ => {}
        }
    }

    /// 前と変わった行だけを、`CHARS` 字まで選ぶ。入りきらなかったものは、次に回す
    fn choose(&self, conversation: u64, lines: Vec<Line>) -> Vec<Line> {
        let told = self.told.iter().find(|(id, _)| *id == conversation).map(|(_, told)| told);
        let mut left = CHARS;
        lines
            .into_iter()
            .filter(|line| {
                let size = line.text.chars().count() + 3;
                let new = told.and_then(|told| told.get(&line.kind)) != Some(&line.key) && size <= left;
                left -= if new { size } else { 0 };
                new
            })
            .collect()
    }

    /// 渡したものを覚え、渡す文にする
    fn tell(&mut self, conversation: u64, lines: Vec<Line>) -> String {
        let at = self.told.iter().position(|(id, _)| *id == conversation).unwrap_or_else(|| {
            self.told.push((conversation, HashMap::new()));
            let extra = self.told.len().saturating_sub(CONVERSATIONS);
            self.told.drain(..extra);
            self.told.len() - 1
        });
        lines.into_iter().fold(String::new(), |out, line| {
            self.told[at].1.insert(line.kind, line.key);
            format!("{out}- {}\n", line.text)
        })
    }
}

fn clock(at: Time) -> String {
    at.format("%H:%M").to_string()
}

/// 時刻の大まかな区切り。区切りが変わったときだけ渡し直す
fn period(hour: u32) -> &'static str {
    match hour {
        0..=4 => "深夜",
        5..=10 => "朝",
        11..=15 => "昼",
        16..=18 => "夕方",
        _ => "夜",
    }
}

/// いまの時刻と、通話中・まわりの様子。`before` は、この会話で前に渡した分の目印（通話が終わったことを伝える）
fn around_line(now: Time, call: bool, crowd: bool, before: Option<&str>) -> Line {
    use chrono::Timelike;
    let period = period(now.hour());
    let mut text = format!("いま：{}（{period}）", clock(now));
    if call {
        text += "。通話中（ほかのアプリがマイクを使っている）。返事は短くする";
    } else if before.is_some_and(|key| key.contains("通話")) {
        text += "。通話は終わった";
    }
    if crowd {
        text += "。まわりで、ほかの人の声がしている";
    }
    let key = format!("{}{period}{}{}", now.date_naive(), if call { "通話" } else { "" }, if crowd { "人" } else { "" });
    Line { kind: Kind::Around, key, text }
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

/// カメラの画面から：顔の出来事。`others` は、ほかの人の顔が映ったので、読んだ分を捨てる
pub fn faces(app: &AppHandle, faces: &[Face], others: bool) {
    if !may(app, Kind::Face) || others {
        return drop(Kind::Face);
    }
    let now = Local::now();
    with(|s| faces.iter().take(FACES).for_each(|face| s.saw(*face, now)));
}

/// 離れているあいだと PC の様子を、1 分ごとに見る
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || loop {
        if !may(&app, Kind::Work) {
            drop(Kind::Work);
        } else if let Some(idle) = crate::typing::idle().and_then(|idle| Duration::from_std(idle).ok()) {
            with(|s| s.idle(idle, Local::now()));
        }
        if may(&app, Kind::Pc) {
            let pc = Pc::read();
            with(|s| s.pc = pc);
            // 読んでいるあいだに止められていたら、捨てる
            if !may(&app, Kind::Pc) {
                drop(Kind::Pc);
            }
        } else {
            drop(Kind::Pc);
        }
        std::thread::sleep(std::time::Duration::from_secs(60));
    });
}

/// 様子（笑い・歌も）を添えてよい話しかけか：ネムとの個チャで、使う人が話しかけたときだけ。
/// グループ・ネルカ・ルーティン（`light`）・任せた作業の続き（`asked` が false）には添えない
pub fn fits(room: Room, light: bool, asked: bool) -> bool {
    room == Room::Nemu && !light && asked
}

/// 話しかけられたとき、ネムの頭脳に添える文。オンの種類で、前と変わったものがなければ空
pub fn for_chat(app: &AppHandle, conversation: u64) -> String {
    let now = Local::now();
    // 通話中は、顔の動きを渡さない（画面が 5 秒ごとに閉じるまでの分も）
    if may(app, Kind::Face) && crate::hear::call::now() {
        drop(Kind::Face);
    }
    let noticed = if may(app, Kind::Own) { crate::will::noticed().join("。") } else { String::new() };
    let around = may(app, Kind::Around).then(|| (crate::hear::call::now(), crate::hear::crowded()));
    let lines = with(|s| {
        // 変わりやすいものを先に。オフの種類は、たまっていないので出ない
        let seen = s.told.iter().find(|(id, _)| *id == conversation).and_then(|(_, told)| told.get(&Kind::Face));
        let mut lines: Vec<Line> = [s.face_line(now, seen.map(String::as_str)), s.touch_line(now), s.work_line(now), s.pc.line()].into_iter().flatten().collect();
        if !noticed.is_empty() {
            lines.push(Line { kind: Kind::Own, key: noticed.clone(), text: format!("あなたが、このごろの自分について気づいたこと：{noticed}") });
        }
        if let Some((call, crowd)) = around {
            let before = s.told.iter().find(|(id, _)| *id == conversation).and_then(|(_, told)| told.get(&Kind::Around));
            lines.insert(0, around_line(now, call, crowd, before.map(String::as_str)));
        }
        s.choose(conversation, lines)
    });
    let kinds: Vec<Kind> = lines.iter().map(|line| line.kind).collect();
    let kept = sent(app, &kinds, Why::Talked);
    let lines: Vec<Line> = lines.into_iter().filter(|line| kept.contains(&line.kind)).collect();
    if lines.is_empty() {
        return String::new();
    }
    wrap(&with(|s| s.tell(conversation, lines)))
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
        let chosen = s.choose(conversation, lines);
        s.tell(conversation, chosen)
    }

    #[test]
    fn what_the_face_did_is_told_once_and_only_while_new() {
        let mut s = Signs::default();
        s.saw(Face::Smile, at(0));
        s.saw(Face::Shake, at(0));
        s.saw(Face::Nod, at(0));
        let line = s.face_line(at(0), None).unwrap();
        assert!(line.text.contains("0 秒前に口角が上がった、0 秒前にうなずいた。動きだけ"), "{}", line.text);
        assert!(!line.text.contains("首"), "首ふりは渡さない");
        assert_eq!(s.choose(1, vec![line]).len(), 1);
        assert!(s.face_line(at(2), None).is_none(), "古いものは渡さない");
        s.saw(Face::Gone, at(0) + Duration::seconds(20));
        let told = s.face_line(at(0), None).unwrap().key;
        let next = s.face_line(at(0) + Duration::seconds(30), Some(&at(0).to_string())).unwrap();
        assert!(next.text.contains("：10 秒前に顔が見えなくなった。") && next.key == told, "前に渡した分は繰り返さない: {}", next.text);
        s.drop(Kind::Face);
        assert!(s.face_line(at(3), None).is_none());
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
    fn talking_by_voice_and_by_letters_does_not_repeat_it() {
        let mut s = Signs::default();
        s.touched(Touch::Pat, 3_000, None, at(0));
        assert!(!all(&mut s, 1, 1).is_empty() && !all(&mut s, 2, 1).is_empty());
        assert_eq!((all(&mut s, 1, 2), all(&mut s, 2, 2)), (String::new(), String::new()));
    }

    #[test]
    fn a_few_letters_elsewhere_do_not_hide_long_work() {
        let mut s = Signs::default();
        s.typing(true, "プログラムを書くアプリ", at(0));
        s.typing(true, "ブラウザ", at(60));
        s.typing(false, "", at(61));
        assert!(all(&mut s, 1, 61).contains("10:00から 60 分、プログラムを書くアプリで打っていた（いまは打っていない）"));
    }

    #[test]
    fn only_a_private_talk_with_nemu_gets_them() {
        assert!(fits(Room::Nemu, false, true));
        for (room, light, asked) in [(Room::Nelka, false, true), (Room::Group, false, true), (Room::Nemu, true, true), (Room::Nemu, false, false)] {
            assert!(!fits(room, light, asked), "{room:?} {light} {asked}");
        }
    }

    #[test]
    fn the_time_and_a_call_are_told_only_when_they_change() {
        let mut s = Signs::default();
        let mut tell = |minute, call, crowd| {
            let before = s.told.first().and_then(|(_, told)| told.get(&Kind::Around)).cloned();
            let chosen = s.choose(1, vec![around_line(at(minute), call, crowd, before.as_deref())]);
            s.tell(1, chosen)
        };
        assert_eq!(tell(0, false, false), "- いま：10:00（朝）\n");
        assert_eq!(tell(5, false, false), "");
        assert!(tell(6, true, false).contains("通話中"));
        assert_eq!(tell(7, true, false), "");
        assert!(tell(8, false, false).contains("通話は終わった"));
        assert!(tell(9, false, true).contains("ほかの人の声"));
        assert!(tell(70, false, true).contains("（昼）"), "区切りが変わったら渡す");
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
    fn what_is_too_long_waits_for_the_next_time() {
        let mut s = Signs::default();
        let line = |kind, n: usize| Line { kind, key: "1".into(), text: "あ".repeat(n) };
        let chosen = s.choose(1, vec![line(Kind::Touch, 200), line(Kind::Work, 200), line(Kind::Pc, 50)]);
        let out = s.tell(1, chosen);
        assert!(out.chars().count() <= CHARS);
        assert_eq!(out.lines().count(), 2, "入らないものだけを、次に回す");
        assert_eq!(s.choose(1, vec![line(Kind::Work, 200), line(Kind::Pc, 50)]).len(), 1);
        assert_eq!(wrap(""), "");
    }
}
