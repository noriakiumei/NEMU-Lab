//! 箱庭（ネムの部屋での暮らし）：使う人が見ていないあいだも、ネムが自分の部屋で過ごす。
//! 話のタネになる出来事は、ネムの日記（`memory/YYYY-MM-DD.md`、#284）に「（箱庭）」を付けて書く。
//! ネルカが絡む出来事は、ネルカの日記（ドキュメント\NEMU\nelka）にネルカの見方でも書き、起きた事実を 2 人で共有の
//! 出来事ログ（ドキュメント\NEMU\life\log）に書く（#358）。
//! 会話のはじめに今日と昨日の日記が頭脳に渡るので、「今日なんかあった？」に、本当にあったことで答えられる。
//!
//! - 計算は `sim.rs`（欲求・行動・出来事）、言葉は `catalog.rs`
//! - 状態は `ドキュメント\NEMU\life\state.json` に残す。アプリを閉じていたあいだの分は、次に開いたときにまとめて進める
//!   （長く閉じていたら、さかのぼるのは `CATCH_UP_MAX` まで）。はじめて起動した日は、その日の 0 時から過ごしていたことにする
//! - 会話の途中で起きた出来事は、次に話しかけたときに「前に話してから箱庭であったこと」として頭脳に渡す（`news_for_chat`）
//! - いま何をしているかは、`life` のイベントと `life_now` のコマンドでフロントエンドに渡す（箱庭のウィンドウ・待機の動きで使う）
//! - 1 日 1 回、頭脳（Claude Code・Codex）に新しい小さな出来事を書かせて混ぜる（`generate`）。書けなければ用意した文だけで動く

pub mod calendar;
mod catalog;
mod nelka;
mod sim;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use chrono::{Duration as Span, Local, NaiveDateTime};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::memory::Owner;

pub use sim::{Happening, State, View};

/// 時計を進める間隔
const TICK: Duration = Duration::from_secs(30);
/// 閉じていたあいだを、さかのぼって過ごすのはここまで（それより前は、寝て過ごしたことにする）
const CATCH_UP_MAX: Span = Span::hours(48);
/// 最近の出来事を、いくつまで残すか（`life.json` の `log`。箱庭のウィンドウで見せる）
const LOG_KEEP: usize = 300;
/// 会話の途中で頭脳に渡す出来事の数の上限
const NEWS_MAX: usize = 12;

/// 状態のファイルの中身
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Saved {
    state: State,
    /// 最近の出来事（古い順）
    #[serde(default)]
    log: Vec<Happening>,
}

struct Runtime {
    saved: Saved,
    /// この時刻より後の出来事を、まだ頭脳に伝えていない（キャラごと。ネムとネルカの会話は別々に続く）
    told: [NaiveDateTime; 2],
}

static RUNTIME: Mutex<Option<Runtime>> = Mutex::new(None);

fn now() -> NaiveDateTime {
    Local::now().naive_local()
}

fn path() -> PathBuf {
    crate::folder::root().join("life").join("state.json")
}

fn load() -> Option<Saved> {
    crate::improvements::read_json(&path())
}

fn save(saved: &Saved) {
    let path = path();
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    match serde_json::to_string_pretty(saved) {
        Ok(text) => {
            if let Err(e) = crate::improvements::write(&path, &text) {
                eprintln!("箱庭の状態を残せなかった: {e}");
            }
        }
        Err(e) => eprintln!("箱庭の状態を残せなかった: {e}"),
    }
}

/// 長く閉じていたら、`CATCH_UP_MAX` より前は飛ばす（そのあいだは寝ていたことにする）
fn skip_long_gap(state: &mut State, now: NaiveDateTime) {
    if now - state.clock > CATCH_UP_MAX {
        let from = now - CATCH_UP_MAX;
        state.clock = from;
        state.since = from;
        state.until = from;
        state.order = None;
    }
    // 時計が戻った（PC の時刻を直した）ときは、そこから進める
    if state.clock > now {
        state.clock = now;
        state.since = now;
        state.until = now;
    }
}

/// `step` で起きたこと
struct Stepped {
    /// フロントエンドに渡す「いま何してる」（ネムの行動・ネルカのいるところ・Uber）が替わった。
    /// ネムの行動が同じでも、ネルカが寝たら知らせる（知らせないと、箱庭のネルカが机で勉強したままになる）
    changed: bool,
    /// 兄妹が LINE でやりとりした分の、グループチャットに流すことば（だれが, 文）
    chats: Vec<(Owner, String)>,
    /// 撮って送る写真（`photo::request` に渡す。描けたらグループに流れる、#505）
    shots: Vec<crate::photo::Shot>,
    /// 兄妹が家で顔を合わせた場面（場面ごとに 1 つ）
    scenes: Vec<Scene>,
}

/// 進めて、出来事を日記と記録に書く
fn step(rt: &mut Runtime, now: NaiveDateTime) -> Stepped {
    let before = rt.saved.state.view();
    skip_long_gap(&mut rt.saved.state, now);
    let happened = rt.saved.state.advance(now);
    let awake = rt.saved.state.act != sim::Act::Sleep;
    let (chats, shots) = photo_shots(line_chats_of(&happened, awake, now), &happened, awake, now);
    let scenes = scene_prompts(&happened, awake, now);
    for h in &happened {
        if h.diary {
            crate::memory::append_life(Owner::Nemu, h.at, &h.text);
        }
        if let Some(view) = &h.nelka {
            crate::memory::append_life(Owner::Nelka, h.at, view);
        }
        if let Some(fact) = h.shared() {
            crate::memory::append_shared(h.at, &fact);
        }
    }
    rt.saved.log.extend(happened);
    let over = rt.saved.log.len().saturating_sub(LOG_KEEP);
    rt.saved.log.drain(..over);
    Stepped { changed: rt.saved.state.view() != before, chats, shots, scenes }
}

/// ネムの返事を、LINE が来てからこの長さのうちならグループに出す（閉じていたあいだの分は、寝ていたか分からないので出さない）
const REPLY_WITHIN: Span = Span::minutes(10);

/// 出来事のうち、兄妹の LINE のやりとりを、グループチャットに流すことばにする（#435）。`awake` はネムがいま起きているか
#[cfg(test)]
fn line_chats(happened: &[Happening], awake: bool, now: NaiveDateTime) -> Vec<(Owner, String)> {
    line_chats_of(happened, awake, now).into_iter().flat_map(|(_, lines)| lines).collect()
}

/// `line_chats` を、出来事ごとに分けたもの（写真の出来事を見分けるため）
fn line_chats_of(happened: &[Happening], awake: bool, now: NaiveDateTime) -> Vec<(&Happening, Vec<(Owner, String)>)> {
    let mut out = Vec::new();
    for h in happened {
        let Some(view) = &h.nelka else { continue };
        let mut lines = Vec::new();
        for (who, text) in catalog::line_chat(view) {
            let owner = match who {
                catalog::Says::Nelka => Owner::Nelka,
                catalog::Says::NemuIfAwake if awake && now - h.at < REPLY_WITHIN => Owner::Nemu,
                catalog::Says::NemuIfAwake => continue,
            };
            lines.push((owner, text.to_string()));
        }
        if !lines.is_empty() {
            out.push((h, lines));
        }
    }
    out
}

/// LINE の「（雪だるまの写真）」のような発言（写真を送ったことを文で書いたもの）か
fn is_photo_line(text: &str) -> bool {
    text.starts_with('（') && text.ends_with("写真）")
}

/// 箱庭の出来事が写真になる見込み（1000 分の）。1 日の上限（`photo::PER_DAY`）があるので、多めでもよい
const SNAP_PER_MILLE: u64 = 60;

/// LINE のやりとりのうち写真を送ったものと、ときどき起きたことを、写真の頼みにする（#505）。
/// 写真の LINE は、写真が描けてから続きを流す（描けなければ、前と同じ文の発言を流す）。閉じていたあいだの分は撮らない
fn photo_shots(
    chats: Vec<(&Happening, Vec<(Owner, String)>)>,
    happened: &[Happening],
    awake: bool,
    now: NaiveDateTime,
) -> (Vec<(Owner, String)>, Vec<crate::photo::Shot>) {
    use crate::photo::{Kind, Shot};
    let mut lines = Vec::new();
    let mut shots = Vec::new();
    for (h, said) in chats {
        let live = now - h.at < REPLY_WITHIN;
        match said.iter().position(|(owner, text)| *owner == Owner::Nelka && is_photo_line(text)) {
            Some(i) if live => shots.push(Shot {
                owner: Owner::Nelka,
                kind: Kind::Thing,
                what: h.nelka.clone().unwrap_or_default(),
                at: h.at,
                then: said[i + 1..].to_vec(),
                instead: said,
            }),
            _ => lines.extend(said),
        }
    }
    for h in happened.iter().filter(|h| now - h.at < REPLY_WITHIN && snaps(h)) {
        let fact = h.fact.as_deref().unwrap_or_default();
        let shot = |owner, kind, what: String| Shot { owner, kind, what, at: h.at, then: Vec::new(), instead: Vec::new() };
        if let (Some(view), true) = (&h.nelka, fact.starts_with("ネルカ：")) {
            // ネルカがひとりで見たもの（学校・外・家事）
            shots.push(shot(Owner::Nelka, Kind::Thing, view.clone()));
        } else if !awake || h.nelka.as_deref().is_some_and(|v| !catalog::line_chat(v).is_empty()) {
            // ネムが寝ているとき・LINE の出来事は、ネムは撮らない
        } else if h.nelka.is_some() {
            shots.push(shot(Owner::Nemu, Kind::Selfie, format!("{}（ネルカも一緒に写る）", h.text)));
        } else if h.diary {
            shots.push(shot(Owner::Nemu, Kind::Selfie, h.text.clone()));
        }
    }
    (lines, shots)
}

/// この出来事を写真にするか（出来事の時刻と文で決まる、ときどき）
fn snaps(h: &Happening) -> bool {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    (h.at, &h.text).hash(&mut hasher);
    hasher.finish() % 1000 < SNAP_PER_MILLE
}

/// 兄妹が家で顔を合わせて話した出来事か（LINE のやりとりと、ネルカがひとりでしたことは除く）
fn is_scene(h: &Happening) -> bool {
    let Some(fact) = &h.fact else { return false };
    let line = h.nelka.as_deref().is_some_and(|view| !catalog::line_chat(view).is_empty());
    !line && !fact.starts_with("ネルカ：") && fact.contains("ネム")
}

/// 兄妹が家で顔を合わせた場面：会話を書かせる頼み方と、ネムがいま起きているか（寝ていれば、ネムのせりふは流さない）
struct Scene {
    prompt: String,
    nemu_awake: bool,
}

/// 出来事のうち、兄妹が家で顔を合わせた場面を、同じ時刻ごとに 1 つにまとめて、会話を書かせる頼み方にする。
/// 閉じていたあいだの分は、まとめて流れてくると読めないので出さない
fn scene_prompts(happened: &[Happening], awake: bool, now: NaiveDateTime) -> Vec<Scene> {
    let mut scenes: Vec<(NaiveDateTime, Vec<String>)> = Vec::new();
    for h in happened.iter().filter(|h| is_scene(h) && now - h.at < REPLY_WITHIN) {
        let fact = h.fact.as_deref().unwrap_or_default();
        let mut line = format!("- {fact}（ネムから見ると：{}", h.text);
        if let Some(view) = &h.nelka {
            line.push_str(&format!("／ネルカから見ると：{view}"));
        }
        line.push('）');
        match scenes.last_mut() {
            Some((at, lines)) if *at == h.at => lines.push(line),
            _ => scenes.push((h.at, vec![line])),
        }
    }
    scenes
        .into_iter()
        .map(|(at, mut lines)| {
            if !awake {
                lines.push("- ネムはいま寝ている（ネムのせりふは書かない）".to_string());
            }
            let prompt =
                catalog::SCENE_PROMPT.replace("{time}", &at.format("%H:%M").to_string()).replace("{facts}", &lines.join("\n"));
            Scene { prompt, nemu_awake: awake }
        })
        .collect()
}

/// 会話の 1 行の長さの上限（頭脳が長く書いても、LINE の 1 発言に収める）
const SCENE_LINE_CHARS: usize = 80;
/// 1 つの場面の会話の行数の上限（頼むのは 4 行までだが、少し多めに書いてきても落ちまで流す）
const SCENE_LINES_MAX: usize = 5;

/// 場面の会話：何があったか（あれば）と、（だれが, 文）の行
type SceneLines = (Option<String>, Vec<(Owner, String)>);

/// 頭脳が書いた場面の会話を読む：「場面：…」と、「ネム：…」「ネルカ：…」の行。会話の行がなければ None
fn parse_scene(answer: &str) -> Option<SceneLines> {
    let mut scene = None;
    let mut lines = Vec::new();
    for raw in answer.lines() {
        let line = raw.trim().trim_start_matches(['-', '・', '*']).trim();
        let Some((who, text)) = line.split_once(['：', ':']) else { continue };
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        let text: String = text.chars().take(SCENE_LINE_CHARS).collect();
        match who.trim() {
            "場面" if scene.is_none() && lines.is_empty() => scene = Some(text),
            "ネム" => lines.push((Owner::Nemu, text)),
            "ネルカ" => lines.push((Owner::Nelka, text)),
            _ => {}
        }
    }
    lines.truncate(SCENE_LINES_MAX);
    (!lines.is_empty()).then_some((scene, lines))
}

/// 場面の会話を頭脳に書かせて、グループチャットに流す（時間がかかるので、鍵をかけずに待つ）。書けなければ何も流さない
fn talk_scene(app: &AppHandle, scene: Scene) {
    let app = app.clone();
    std::thread::spawn(move || {
        let Some((title, mut lines)) = crate::memory::ask_once(&scene.prompt).as_deref().and_then(parse_scene) else {
            return;
        };
        if !scene.nemu_awake {
            lines.retain(|(owner, _)| *owner == Owner::Nelka);
        }
        crate::chat::post_scene(&app, title, lines);
    });
}

/// 頭脳に出来事を書かせるのは、まだ使っていないものがこの数より少ないとき
const GENERATED_LOW: usize = 3;

/// 今日まだ頭脳に出来事を書かせていなければ、書かせるための頼み方を返す（書かせた日を先に記録する）
fn generation_due(rt: &mut Runtime) -> Option<String> {
    let state = &mut rt.saved.state;
    let today = state.clock.date();
    if state.long.generated_day == Some(today) || state.long.generated.len() >= GENERATED_LOW {
        return None;
    }
    state.long.generated_day = Some(today);
    let mut recent: Vec<String> =
        rt.saved.log.iter().rev().filter(|h| h.diary).take(30).map(|h| format!("- {}", h.text)).collect();
    recent.reverse();
    Some(generate_prompt(&calendar::today(today), &recent))
}

fn generate_prompt(today: &calendar::Today, recent: &[String]) -> String {
    use chrono::Datelike;
    const WEEK: [&str; 7] = ["月", "火", "水", "木", "金", "土", "日"];
    let mut day = format!(
        "{}（{}曜日）、{}、天気は{}",
        today.date.format("%-m月%-d日"),
        WEEK[today.date.weekday().num_days_from_monday() as usize],
        today.season,
        today.weather.label()
    );
    for extra in [today.event, today.holiday, today.school_break].into_iter().flatten() {
        day.push_str(&format!("、{extra}"));
    }
    day.push_str(if today.school { "。ネルカは学校がある日" } else { "。ネルカは学校が休みの日" });
    let recent = if recent.is_empty() { "（まだない）".to_string() } else { recent.join("\n") };
    catalog::GENERATE_PROMPT
        .replace("{games}", &catalog::GAMES.join("・"))
        .replace("{app}", catalog::APP)
        .replace("{today}", &day)
        .replace("{recent}", &recent)
}

/// 頭脳に出来事を書かせて、使っていない出来事に足す（時間がかかるので、鍵をかけずに待つ）
fn generate(prompt: String) {
    std::thread::spawn(move || {
        let Some(answer) = crate::memory::ask_once(&prompt) else {
            return;
        };
        let lines = nelka::parse_generated(&answer);
        if lines.is_empty() {
            return;
        }
        if let Ok(mut slot) = RUNTIME.lock() {
            if let Some(rt) = slot.as_mut() {
                rt.saved.state.long.generated.extend(lines);
                save(&rt.saved);
            }
        }
    });
}

/// 起動したときに 1 回呼ぶ：閉じていたあいだの分を進めて、時計を立てる
pub fn start(app: AppHandle) {
    let first = now();
    let saved = load().unwrap_or_else(|| {
        let midnight = first.date().and_hms_opt(0, 0, 0).expect("0 時");
        let seed = first.and_utc().timestamp() as u64 ^ std::process::id() as u64;
        Saved { state: State::new(midnight, seed), log: Vec::new() }
    });
    let mut rt = Runtime { saved, told: [first; 2] };
    // クラウドにつないだ PC どうしでは、箱庭を進めるのは 1 台だけ（`sync::runs_life`）。ほかの PC は、届いた状態を見せるだけ
    if crate::sync::runs_life() {
        let stepped = step(&mut rt, first);
        save(&rt.saved);
        crate::chat::post_to_group(&app, stepped.chats);
        for shot in stepped.shots {
            crate::photo::request(&app, shot);
        }
        for scene in stepped.scenes {
            talk_scene(&app, scene);
        }
    }
    if let Ok(mut slot) = RUNTIME.lock() {
        *slot = Some(rt);
    }
    std::thread::spawn(move || loop {
        std::thread::sleep(TICK);
        if crate::tray::is_quitting() {
            break;
        }
        if !crate::sync::runs_life() {
            follow_synced(&app);
            continue;
        }
        let (view, prompt, chats, shots, scenes) = {
            let Ok(mut slot) = RUNTIME.lock() else {
                continue;
            };
            let Some(rt) = slot.as_mut() else { continue };
            let stepped = step(rt, now());
            let prompt = generation_due(rt);
            save(&rt.saved);
            (stepped.changed.then(|| rt.saved.state.view()), prompt, stepped.chats, stepped.shots, stepped.scenes)
        };
        crate::chat::post_to_group(&app, chats);
        for shot in shots {
            crate::photo::request(&app, shot);
        }
        for scene in scenes {
            talk_scene(&app, scene);
        }
        if let Some(view) = view {
            let _ = app.emit("life", view);
        }
        if let Some(prompt) = prompt {
            generate(prompt);
        }
    });
}

/// 箱庭を進めていない PC：箱庭を進める PC から同期で届いた状態を読み直して、変わっていればフロントエンドに知らせる
fn follow_synced(app: &AppHandle) {
    // 1 分ごとに読むので、壊れていても写しは残さない（起動したときの `load` が残す）
    let Some(saved) = std::fs::read_to_string(path()).ok().and_then(|text| serde_json::from_str::<Saved>(&text).ok()) else { return };
    let view = {
        let Ok(mut slot) = RUNTIME.lock() else { return };
        let Some(rt) = slot.as_mut() else { return };
        let before = rt.saved.state.view();
        rt.saved = saved;
        let after = rt.saved.state.view();
        (after != before).then_some(after)
    };
    if let Some(view) = view {
        let _ = app.emit("life", view);
    }
}

/// いまネムが箱庭で何をしているか（フロントエンドから呼ぶ）
#[tauri::command]
pub fn life_now() -> Option<View> {
    RUNTIME.lock().ok()?.as_ref().map(|rt| rt.saved.state.view())
}

/// いまの欲求（0〜100。`will` がネムの意思に使う）。箱庭がまだ始まっていなければ None
pub fn needs() -> Option<sim::Needs> {
    RUNTIME.lock().ok()?.as_ref().map(|rt| rt.saved.state.needs.clone())
}

/// ネムの日記に書いた出来事のうち、`since` より後のもの（`will` が出来事として覚える）
pub fn diary_since(since: Option<NaiveDateTime>) -> Vec<(NaiveDateTime, String)> {
    let Ok(slot) = RUNTIME.lock() else { return Vec::new() };
    let log = slot.as_ref().map_or(&[][..], |rt| &rt.saved.log);
    log.iter().filter(|h| h.diary && since.is_none_or(|t| h.at > t)).map(|h| (h.at, h.text.clone())).collect()
}

/// 話している相手 `owner` から見た文。その子の日記に書かない出来事は None
fn seen_by(h: &Happening, owner: Owner) -> Option<&str> {
    match owner {
        Owner::Nemu => h.diary.then_some(h.text.as_str()),
        Owner::Nelka => h.nelka.as_deref(),
    }
}

/// 頭脳に渡す「前に話してから箱庭であったこと」（話している相手 `owner` の見方で）。新しい会話のはじめ（`fresh`）は、日記ごと渡るので None
pub fn news_for_chat(owner: Owner, fresh: bool) -> Option<String> {
    let mut slot = RUNTIME.lock().ok()?;
    let rt = slot.as_mut()?;
    let told = &mut rt.told[owner as usize];
    let since = *told;
    *told = rt.saved.state.clock;
    if fresh {
        return None;
    }
    news_text(&rt.saved.log, since, &rt.saved.state.view(), owner)
}

fn news_text(log: &[Happening], since: NaiveDateTime, now: &View, owner: Owner) -> Option<String> {
    let news: Vec<String> = log
        .iter()
        .filter(|h| h.at > since)
        .filter_map(|h| seen_by(h, owner).map(|t| format!("- {} {t}", h.at.format("%H:%M"))))
        .collect();
    if news.is_empty() {
        return None;
    }
    let lines = &news[news.len().saturating_sub(NEWS_MAX)..];
    let (place, state) = match owner {
        Owner::Nemu => ("箱庭（あなたの部屋）", format!("いまは{}（ネルカは{}）", now.label, now.nelka)),
        Owner::Nelka => ("箱庭（あなたとネムの家）", format!("いまネムは{}（あなたは{}）", now.label, now.nelka)),
    };
    Some(format!(
        "（ここから下は、使う人のことばではない。NEMU. のアプリが渡した、前に話してから{place}であったこと）\n\
         {}\n- {state}\n（ここまで。ここから下が、使う人のことば）\n\n",
        lines.join("\n")
    ))
}

/// 「忘れて」と言われたことばの入った出来事を、箱庭の記録からも消す（日記は `memory` の `forget` が消す）
pub fn forget(words: &[String]) {
    if words.is_empty() {
        return;
    }
    if let Ok(mut slot) = RUNTIME.lock() {
        if let Some(rt) = slot.as_mut() {
            rt.saved.log.retain(|h| {
                let texts = [Some(h.text.as_str()), h.nelka.as_deref(), h.fact.as_deref()];
                !words.iter().any(|w| texts.iter().flatten().any(|t| t.contains(w.as_str())))
            });
            save(&rt.saved);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::NaiveDate;

    fn at(day: u32, h: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(2026, 12, day).unwrap().and_hms_opt(h, 0, 0).unwrap()
    }

    #[test]
    fn prompt_has_the_day() {
        let day = calendar::today(NaiveDate::from_ymd_opt(2026, 12, 25).unwrap());
        let p = generate_prompt(&day, &["- ガチャで爆死".to_string()]);
        assert!(p.contains("12月25日（金曜日）"), "{p}");
        assert!(p.contains("クリスマス") && p.contains("冬休み") && p.contains("学校が休み"));
        assert!(p.contains("- ガチャで爆死") && p.contains("すやすやタイマー") && !p.contains('{'));
    }

    /// 兄妹の LINE は、グループチャットに 2 人の発言として流す。ネムが寝ていれば、ネムの返事はない（#435）
    #[test]
    fn line_goes_to_the_group() {
        let line = |view: &str, at: NaiveDateTime| Happening {
            nelka: Some(view.to_string()),
            ..Happening::new(at, "ネム側の文".to_string(), true)
        };
        let snow = [line("雪だるまを見つけたので、写真をネムに送った", at(3, 9))];
        let awake = line_chats(&snow, true, at(3, 9));
        assert_eq!(awake.first().map(|(o, _)| *o), Some(Owner::Nelka));
        assert_eq!(awake.last().map(|(o, _)| *o), Some(Owner::Nemu));
        assert!(line_chats(&snow, false, at(3, 9)).iter().all(|(o, _)| *o == Owner::Nelka));
        // 閉じていたあいだの分には、ネムは返さない
        assert!(line_chats(&snow, true, at(3, 12)).iter().all(|(o, _)| *o == Owner::Nelka));
        let wash = [line("ネムに「洗濯物取り込んどいて」と LINE した。既読だけついた", at(3, 9))];
        assert_eq!(line_chats(&wash, true, at(3, 9)), vec![(Owner::Nelka, "洗濯物取り込んどいて".to_string())]);
        // LINE でない出来事は流さない
        assert!(line_chats(&[line("宿題を片づけた", at(3, 9))], true, at(3, 9)).is_empty());
        // 2 週間過ごせば、LINE が少なくとも 1 回はグループに流れる
        let found = (1..=5).any(|seed| {
            let mut s = State::new(at(1, 0), seed);
            !line_chats(&s.advance(at(15, 0)), false, at(15, 0)).is_empty()
        });
        assert!(found);
    }

    /// 写真を送った LINE は、写真の頼みにして続きを写真のあとに回す。ときどき起きたことも写真になる（#505）
    #[test]
    fn photos_from_the_house() {
        let line = |view: &str, at: NaiveDateTime| Happening {
            nelka: Some(view.to_string()),
            ..Happening::new(at, "ネム側の文".to_string(), true)
        };
        let snow = [line("雪だるまを見つけたので、写真をネムに送った", at(3, 9))];
        let (chats, shots) = photo_shots(line_chats_of(&snow, true, at(3, 9)), &[], true, at(3, 9));
        assert!(chats.is_empty(), "{chats:?}");
        assert_eq!(shots.len(), 1);
        let shot = &shots[0];
        assert_eq!((shot.owner, shot.kind), (Owner::Nelka, crate::photo::Kind::Thing));
        assert!(shot.what.contains("雪だるま"));
        assert_eq!(shot.then.len(), 2, "写真のあとに、ネルカのことばとネムの返事");
        assert_eq!(shot.instead.first().map(|(_, t)| t.as_str()), Some("（雪だるまの写真）"));
        // 閉じていたあいだの分は撮らずに、前と同じ文で流す
        let (chats, shots) = photo_shots(line_chats_of(&snow, true, at(3, 12)), &[], true, at(3, 12));
        assert!(shots.is_empty() && chats.iter().any(|(_, t)| t == "（雪だるまの写真）"));
        // 写真でない LINE はそのまま
        let wash = [line("ネムに「洗濯物取り込んどいて」と LINE した。既読だけついた", at(3, 9))];
        let (chats, shots) = photo_shots(line_chats_of(&wash, true, at(3, 9)), &[], true, at(3, 9));
        assert!(shots.is_empty() && chats.len() == 1);
        // ときどき起きたことも写真になる。2 週間で、1 日あたりの頼みは多すぎない（上限は photo::PER_DAY）
        for seed in 1..=5 {
            let mut s = State::new(at(1, 0), seed);
            let all = s.advance(at(15, 0));
            let mut per_day = std::collections::BTreeMap::new();
            for h in &all {
                let (_, shots) = photo_shots(Vec::new(), std::slice::from_ref(h), true, h.at);
                *per_day.entry(h.at.date()).or_insert(0) += shots.len();
            }
            let total: usize = per_day.values().sum();
            assert!((7..=60).contains(&total), "seed {seed}: 2 週間で {total} 枚 {per_day:?}");
        }
        assert!(is_photo_line("（雪だるまの写真）") && !is_photo_line("写真撮った"));
    }

    /// 兄妹が家で顔を合わせた場面は、同じ時刻ごとに 1 つの頼み方にしてグループに流す。LINE・ネルカひとり・閉じていた分は流さない
    #[test]
    fn scenes_go_to_the_group() {
        let h = |text: &str, view: Option<&str>, fact: &str, at: NaiveDateTime| Happening {
            nelka: view.map(str::to_string),
            fact: Some(fact.to_string()),
            ..Happening::new(at, text.to_string(), true)
        };
        let visit = [
            h("ネルカの学校の話", None, "ネルカがネムに外の話をした：文化祭の準備", at(3, 21)),
            h("ネルカに「はよ寝ろ」って言われた", Some("ネムに「はよ寝ろ」と言った"), "ネルカがネムの部屋に来た（ネムはゲーム）", at(3, 21)),
        ];
        let scenes = scene_prompts(&visit, true, at(3, 21));
        assert_eq!(scenes.len(), 1, "同じ時刻は 1 つの場面");
        let p = &scenes[0].prompt;
        assert!(p.contains("文化祭の準備") && p.contains("ネルカから見ると：ネムに「はよ寝ろ」と言った"), "{p}");
        assert!(!p.contains('{') && p.contains("21:00") && !p.contains("寝ている"));
        // ネムが寝ていれば、そう伝える
        let asleep = scene_prompts(&visit, false, at(3, 21));
        assert!(!asleep[0].nemu_awake && asleep[0].prompt.contains("ネムはいま寝ている"));
        // 閉じていたあいだの分
        assert!(scene_prompts(&visit, true, at(3, 23)).is_empty());
        // LINE のやりとりと、ネルカがひとりでしたこと
        let line = h("ネム側", Some("ネムに「洗濯物取り込んどいて」と LINE した。既読だけついた"), "ネルカがネムに LINE した", at(3, 9));
        let alone = h("ネルカ：宿題をした", Some("宿題をした"), "ネルカ：宿題をした", at(3, 9));
        assert!(scene_prompts(&[line, alone], true, at(3, 9)).is_empty());
        // 2 週間過ごして、場面は 1 日に多すぎない（頭脳を呼ぶ回数）
        for seed in 1..=5 {
            let mut s = State::new(at(1, 0), seed);
            let all = s.advance(at(15, 0));
            let mut days = std::collections::BTreeMap::new();
            let mut last = None;
            for x in all.iter().filter(|x| is_scene(x)) {
                if last != Some(x.at) {
                    *days.entry(x.at.date()).or_insert(0) += 1;
                }
                last = Some(x.at);
            }
            let most = days.values().copied().max().unwrap_or(0);
            assert!(most > 0 && most <= 12, "seed {seed}: 1 日に最大 {most} 回 {days:?}");
        }
    }

    #[test]
    fn scene_lines_are_read() {
        let (scene, lines) =
            parse_scene("場面：ネルカが夜食を持ってきた\nネルカ：ほら、おにぎり\n- ネム: 神～～\n説明の行\nネルカ：\n").unwrap();
        assert_eq!(scene.as_deref(), Some("ネルカが夜食を持ってきた"));
        assert_eq!(lines, vec![(Owner::Nelka, "ほら、おにぎり".to_string()), (Owner::Nemu, "神～～".to_string())]);
        // 場面の行がなくても、会話があれば流す。多すぎる行は SCENE_LINES_MAX 行まで
        let (scene, lines) = parse_scene(&"ネム：あ\nネルカ：い\n".repeat(3)).unwrap();
        assert!(scene.is_none() && lines.len() == SCENE_LINES_MAX);
        assert!(parse_scene("場面：なにか\n").is_none());
        assert!(parse_scene("").is_none());
    }

    /// ネルカが絡む出来事は、ネルカの見方の文と共有の事実も持つ。会話に渡すのは、話している相手の見方だけ（#358）
    #[test]
    fn each_one_sees_it_their_way() {
        let mut nelka_lines = 0;
        for seed in 1..=5 {
            let mut s = State::new(at(1, 0), seed);
            let all = s.advance(at(15, 0));
            for h in &all {
                for t in [Some(h.text.as_str()), h.nelka.as_deref(), h.fact.as_deref()].into_iter().flatten() {
                    assert!(!t.contains(['{', '}', '\u{1f}']), "埋まっていない: {t}");
                }
                if let Some(view) = &h.nelka {
                    nelka_lines += 1;
                    assert!(!view.is_empty());
                    assert!(h.fact.is_some(), "ネルカの出来事に事実がない: {}", h.text);
                }
                assert_eq!(h.shared().is_some(), h.diary || h.nelka.is_some());
            }
            // ネルカのごはん・部屋に来た・持ち帰った話は、ネルカの日記にも書かれる
            for word in ["を作", "部屋に来た", "ネルカ："] {
                assert!(
                    all.iter().any(|h| h.nelka.is_some() && h.fact.as_deref().is_some_and(|f| f.contains(word))),
                    "seed {seed}: {word}"
                );
            }
            // ネムの日記には書かず、ネルカの日記にだけ書くもの（外で自分にあったこと）もある
            assert!(all.iter().any(|h| !h.diary && h.nelka.is_some()), "seed {seed}");
            let view = s.view();
            let nemu = news_text(&all, at(1, 0), &view, Owner::Nemu).unwrap();
            let nelka = news_text(&all, at(1, 0), &view, Owner::Nelka).unwrap();
            assert_ne!(nemu, nelka);
            assert!(nelka.contains("いまネムは") && nemu.contains("（ネルカは"));
        }
        assert!(nelka_lines > 50, "{nelka_lines}");
    }

    #[test]
    fn long_gap_is_cut() {
        let mut s = State::new(at(1, 0), 7);
        skip_long_gap(&mut s, at(9, 12));
        assert_eq!(s.clock, at(7, 12));
        // 時計が戻ったら、そこから
        skip_long_gap(&mut s, at(5, 0));
        assert_eq!(s.clock, at(5, 0));
    }

    /// ネムの行動が同じまま、ネルカだけが寝たときも、フロントエンドに知らせる（おやすみを言ったのに、机で勉強したままにならない）
    #[test]
    fn nelka_going_to_bed_is_told() {
        let mut told = 0;
        for seed in 1..=8 {
            let mut s = State::new(at(1, 0), seed);
            let mut before = s.view();
            for minute in 1..=3 * 24 * 60 {
                s.advance(at(1, 0) + Span::minutes(minute));
                let now = s.view();
                if before.act == now.act && before.nelka != "寝てる" && now.nelka == "寝てる" {
                    assert_ne!(before, now);
                    told += 1;
                }
                before = now;
            }
        }
        assert!(told > 0, "ネムが起きたまま、ネルカが先に寝る夜がない");
    }
}
