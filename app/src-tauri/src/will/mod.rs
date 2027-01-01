//! ネムの意思：ネムが自分から「〇〇しようかな」「〇〇したい」「〇〇やろう」と思って、つぶやき、動く（決定 073）。
//!
//! 決めるのは `core.rs`（AI は使わない）、したいことの一覧は `kinds.rs`。ここは、まわりの様子を集めて渡し、状態を残すところ。
//! 体が空いているときに `app/src/will.ts` が `will_think` を呼び、意思が返れば、つぶやいて動き、終わったら `will_finished` で知らせる。
//! 気分は `mood.rs`、「こういうときは、こうする」の人柄と気分ごとの言い方は `ways.rs`（決定 074）。
//! 昔の 50 話（`episodes.rs`）と毎日の出来事は、きっかけで浮かんで意思を傾け（`past.rs`）、聞かれたらチャットの頭脳に渡す。
//! 体が空いていないあいだは、ここの時計が代わりに考える（`ponder`。思うだけ）。出た意思は全部、`log.rs` が記録に残す（決定 075）。
//! 楽しかったことは少しずつ好きになり、毎晩の整理で「このごろの自分」になる（`grow.rs`。決定 077）。
//! 曲・通話などに気づいて、流す・聞く・乗るなどを選ぶのは `heed.rs`（決定 098）。
//! 状態は `will.json`（アプリのデータのフォルダ）。ネムがしたこと・思い出したことだけで、使う人のことばは入れない。

pub mod body;
mod core;
mod episodes;
mod grow;
mod heed;
mod hidden;
mod kinds;
mod log;
mod mood;
mod past;
mod ways;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use chrono::{Duration, Local, NaiveDateTime};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use self::core::{Around, End, Mind, Outcome, Pace, Scene, Urge, Will};
use self::mood::{Feeling, Tone};
use crate::chat::Room;
use crate::memory::Owner;
use crate::place::Who;

/// 考えただけの変化（高まりなど）を、ファイルに残す間隔
const SAVE_EVERY: Duration = Duration::minutes(5);
/// チャットの頭脳に伝えるのは、これより新しい意思だけ
const NEWS_FOR: Duration = Duration::minutes(30);
/// 会話から出た気分を聞き直す間隔
const TALK_EVERY: Duration = Duration::minutes(1);
/// 気分をチャットに渡すのは、これより最近に考えていたときだけ（設定が「しない」のときは渡さない）
const AWAKE_FOR: Duration = Duration::minutes(60);
/// 体のほうから、これだけ聞かれなければ、代わりに考える。その時計の間隔
const BODY_QUIET: Duration = Duration::seconds(12);
const PONDER_EVERY: std::time::Duration = std::time::Duration::from_secs(5);
/// 使う人が何をしていたかを、体から聞いたとおりとみなす長さ
const SCENE_FOR: Duration = Duration::minutes(3);
/// `told` に覚えておく会話の数
const TOLD_LIMIT: usize = 64;

struct Runtime {
    mind: Mind,
    path: Option<PathBuf>,
    saved: NaiveDateTime,
    /// 会話（番号）ごとの、頭脳に伝えたこと
    told: HashMap<u64, Told>,
    /// 箱庭の日記を最後に読んだとき
    learned: Option<NaiveDateTime>,
    /// 会話から出た気分と、聞いたとき
    talk: Option<(NaiveDateTime, Feeling)>,
    /// 最後に考えたとき（設定が「しない」なら、考えない）
    thought: Option<NaiveDateTime>,
    /// 体から最後に聞いた、まわりの様子
    seen: Option<(NaiveDateTime, Senses)>,
    /// 最後に書いた「このごろのネム.md」
    page: String,
    /// 記録を書く人
    log: log::Writer,
    /// 気づいたことと、選んだ反応。結果（`heed/lessons`）だけ、ファイルに残す
    heed: heed::Heed,
    heed_path: Option<PathBuf>,
    heed_saved: NaiveDateTime,
}

#[derive(Debug, Clone, Default)]
struct Told {
    /// 最後に伝えた意思
    will: Option<u64>,
    /// 最後に伝えた気分
    mood: Option<Tone>,
    /// 渡した「このごろの自分」
    grown: Vec<String>,
    /// 渡した昔の話の番号
    episodes: Vec<u8>,
}

static RUNTIME: Mutex<Option<Runtime>> = Mutex::new(None);

fn now() -> NaiveDateTime {
    Local::now().naive_local()
}

fn with<T>(work: impl FnOnce(&mut Runtime) -> T) -> Option<T> {
    RUNTIME.lock().unwrap_or_else(|e| e.into_inner()).as_mut().map(work)
}

impl Runtime {
    /// 終わり方の決まった意思を記録に渡し、状態を残す。`changed` でなければ、状態はときどき
    fn keep(&mut self, changed: bool, now: NaiveDateTime) {
        let new = self.mind.unlogged();
        if let Some(last) = new.last() {
            self.mind.logged(last.id);
            self.log.add(new);
        }
        if changed || now - self.saved >= SAVE_EVERY {
            self.save(now);
        }
        if (now - self.heed_saved).abs() >= SAVE_EVERY {
            let _ = self.save_lessons(now);
        }
    }

    /// 反応の結果を残す。変わっていなければ、書かない
    fn save_lessons(&mut self, now: NaiveDateTime) -> Result<(), String> {
        self.heed_saved = now;
        let Some(path) = &self.heed_path else { return Ok(()) };
        self.heed.lessons.save(path).map_err(|e| {
            eprintln!("ネムの反応の結果を残せなかった: {e}");
            format!("ファイルに書けませんでした。少したつと、もう一度書きます（{e}）")
        })
    }

    fn save(&mut self, now: NaiveDateTime) {
        self.saved = now;
        let page = self.mind.grow.page();
        if page != self.page {
            self.log.story(page.clone());
            self.page = page;
        }
        let Some(path) = &self.path else { return };
        if let Err(e) = write_json(path, &self.mind) {
            eprintln!("ネムの意思の状態を残せなかった: {e}");
        }
    }
}

fn write_json(path: &std::path::Path, value: &impl Serialize) -> std::io::Result<()> {
    let text = serde_json::to_string(value)?;
    path.parent().map_or(Ok(()), std::fs::create_dir_all)?;
    crate::improvements::write(path, &text)
}

fn log_dir() -> PathBuf {
    crate::folder::root().join("will")
}

/// 起動したときに 1 回呼ぶ
pub fn init(app: &AppHandle) {
    let path = app.path().app_data_dir().ok().map(|d| d.join("will.json"));
    let heed_path = path.as_ref().map(|p| p.with_file_name("heed.json"));
    let lessons = heed_path.as_deref().and_then(crate::improvements::read_json).unwrap_or_default();
    let now = now();
    let seed = now.and_utc().timestamp() as u64 ^ u64::from(std::process::id());
    let mut mind: Mind = path
        .as_deref()
        .and_then(crate::improvements::read_json)
        .unwrap_or_else(|| Mind::new(seed));
    // 状態を残す前に終わっていても、同じ意思を 2 回書かない・同じ番号を使わない
    mind.logged(log::last_id(&log_dir()));
    *RUNTIME.lock().unwrap_or_else(|e| e.into_inner()) = Some(Runtime { mind, path, saved: now, told: HashMap::new(), learned: None, talk: None, thought: None, seen: None, page: String::new(), log: log::Writer::start(log_dir()), heed: heed::Heed::new(seed ^ 0x6865_6564).with(lessons), heed_path, heed_saved: now });
    std::thread::spawn(|| loop {
        std::thread::sleep(PONDER_EVERY);
        if crate::tray::is_quitting() {
            break;
        }
        ponder();
    });
}

/// 体が空いていない・家にいる・自分から動かない設定のあいだも、思うことは続ける
fn ponder() {
    let now = now();
    let due = with(|rt| rt.seen.as_ref().is_none_or(|(t, _)| (now - *t).abs() >= BODY_QUIET)).unwrap_or(false);
    if due {
        learn(now);
        let around = around(now, None);
        with(|rt| {
            // 体が空いていないので、`think` は時間を進めるだけで、意思を返さない
            rt.mind.think(&around);
            rt.mind.ponder(&around);
            rt.keep(false, now);
        });
    }
}

/// 箱庭の日記の新しい行を、出来事として覚える
fn learn(now: NaiveDateTime) {
    let due = with(|rt| rt.learned.is_none_or(|t| (now - t).abs() >= SAVE_EVERY).then(|| rt.mind.past.read_until())).flatten();
    // 鍵を 2 つ同時に持たないよう、箱庭には外で聞く
    let Some(since) = due else { return };
    let diary = crate::life::diary_since(since);
    with(|rt| {
        rt.learned = Some(now);
        rt.mind.learn(&diary, now);
    });
}

/// 使う人との会話から出た気分（`persona`。決定 040）
fn talk(now: NaiveDateTime) -> Feeling {
    let kept = with(|rt| rt.talk.filter(|(t, _)| (now - *t).abs() < TALK_EVERY).map(|t| t.1)).flatten();
    kept.unwrap_or_else(|| {
        // 鍵を 2 つ同時に持たないよう、外で聞く
        let heard = crate::persona::feeling(Room::Nemu).map_or(Feeling::default(), |(name, _)| mood::from_talk(name));
        with(|rt| rt.talk = Some((now, heard)));
        heard
    })
}

/// 「忘れて」と言われたことばの入った出来事を消す
pub fn forget(words: &[String]) {
    if !words.is_empty() {
        with(|rt| {
            let topics = rt.mind.forget(words);
            rt.log.scrub(words.to_vec(), topics);
            rt.save(now());
        });
    }
}

/// 覚えた毎日の出来事と、最近の意思を消す（設定の「チャットの記録を消す」）
pub fn clear() {
    let now = now();
    with(|rt| {
        rt.mind.clear(now);
        rt.heed.clear();
        let _ = rt.save_lessons(now);
        rt.log.scrub(Vec::new(), past::Past::topics());
        rt.save(now);
    });
}

/// 箱庭の欲求（0〜1。`core.rs` の `NEED` の順）。箱庭がなければ、どれもほどほど
fn life() -> [f64; 6] {
    crate::life::needs().map_or([0.4; 6], |n| {
        [n.sleepy, n.hunger, n.dopamine, n.gacha, n.approval, n.dev].map(|x| f64::from(x / 100.0).clamp(0.0, 1.0))
    })
}

/// 体の様子（`app/src/will.ts` が渡す）
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Senses {
    scene: Scene,
    sitting: bool,
    can_sit: bool,
    stand_up: bool,
    walk: bool,
    dance: bool,
    hum: bool,
    pace: Pace,
}

/// 体に渡す意思
#[derive(Debug, Clone, Serialize)]
pub struct ToBody {
    id: u64,
    words: String,
    say: bool,
    act: kinds::Act,
}

/// まわりの様子。`senses` は体から聞いたもの。なければ、思うだけ
fn around(now: NaiveDateTime, senses: Option<&Senses>) -> Around {
    let last = with(|rt| rt.seen.clone().filter(|(t, _)| (now - *t).abs() < SCENE_FOR).map(|s| s.1)).flatten();
    Around {
        now,
        life: life(),
        heavy: crate::talk::heavy(Owner::Nemu),
        scene: senses.or(last.as_ref()).map_or(Scene::Alone, |s| s.scene),
        weather: crate::life::calendar::today(now.date()).weather,
        talk: talk(now),
        body: senses.is_some(),
        sitting: senses.or(last.as_ref()).is_some_and(|s| s.sitting),
        can_sit: senses.is_none_or(|s| s.can_sit),
        stand_up: senses.is_none_or(|s| s.stand_up),
        walk: senses.is_none_or(|s| s.walk),
        dance: senses.is_none_or(|s| s.dance),
        hum: senses.is_none_or(|s| s.hum && !crate::hear::call::on() && crate::music::quiet()),
        pace: senses.map_or(Pace::Mid, |s| s.pace),
    }
}

/// いまのネムの眠さ（0〜1）と、機嫌が沈んでいる・とがっているか（ルーティンの時間に使う。決定 101）
pub fn mind_now() -> (f64, bool) {
    let now = now();
    let around = around(now, None);
    with(|rt| {
        let mind = rt.mind.at(now);
        let lacks = mind.lacks(&around.life);
        let tone = mind.feeling(&lacks, around.talk, now).tone();
        (lacks[self::core::Need::Sleep as usize], matches!(tone, mood::Tone::Low | mood::Tone::Prickly))
    })
    .unwrap_or_default()
}

/// 少し考える。したいことが決まれば返す。`kind` は、確かめるために待たずに出す意思の種類（設定の「意思を試す」）
// 会話の気分を聞くので（`talk`）、画面を止めないように別のスレッドで動かす
#[tauri::command(async)]
pub fn will_think(senses: Senses, kind: Option<String>) -> Option<ToBody> {
    // ネルカがデスクトップにいるあいだは、ネムの意思で体を動かさない
    if crate::place::out() != Some(Who::Nemu) {
        return None;
    }
    let now = now();
    learn(now);
    let around = around(now, Some(&senses));
    with(|rt| {
        rt.thought = Some(now);
        rt.seen = Some((now, senses));
        let will = match &kind {
            Some(id) => rt.mind.force(id, &around),
            None => rt.mind.think(&around),
        };
        rt.mind.ponder(&around);
        rt.keep(will.is_some(), now);
        will.map(|w| {
            let act = if w.kind == kinds::REMEMBER && around.sitting { kinds::REMEMBER_SEATED } else { w.act() };
            ToBody { id: w.id, act, words: w.words, say: w.say }
        })
    })
    .flatten()
}

/// 意思 `id` が、体で終わった
#[tauri::command]
pub fn will_finished(id: u64, how: End) {
    let now = now();
    with(|rt| {
        rt.mind.finished(id, how, now);
        rt.keep(true, now);
    });
}

/// 使う人にかまってもらった。`much` は、その強さ（0〜1）。`talk` は、チャットか
#[tauri::command]
pub fn will_cared(much: f64, talk: bool) {
    if much.is_finite() {
        with(|rt| {
            rt.mind.cared(much.clamp(0.0, 1.0), talk, now());
            if !talk {
                rt.heed.petted(now());
            }
        });
    }
}

/// 体の様子のほかに、反応を選ぶのに要ること（`app/src/heed.ts` が渡す）
#[derive(Debug, Clone, Deserialize)]
pub struct Body {
    /// 使う人が打っている・ネムがほかのことをしている・眠っている
    typing: bool,
    busy: bool,
    asleep: bool,
    /// 待機の動き・歩くことを始めてよい
    free: bool,
    /// 結果を覚えて、次に使うか（設定）
    learn: bool,
}

/// `seen` に気づいて、どう反応するかを選ぶ（決定 098）。ネムがデスクトップにいなければ None
#[tauri::command(async)]
pub fn heed_choose(seen: heed::Seen, senses: Senses, body: Body) -> Option<heed::Answer> {
    if crate::place::out() != Some(Who::Nemu) {
        return None;
    }
    let now = now();
    let around = around(now, Some(&senses));
    // `on` の答えは古いことがあるので、その場で調べる。鍵を持つ前に聞く
    let call = seen.what == heed::What::Call || crate::hear::call::now();
    let music = seen.what == heed::What::Music;
    let answer = with(|rt| {
        let mind = rt.mind.at(now);
        let lacks = mind.lacks(&around.life);
        let place = heed::Place {
            now,
            lacks,
            learn: body.learn,
            sleepy: lacks[self::core::Need::Sleep as usize],
            feeling: mind.feeling(&lacks, around.talk, now),
            scene: around.scene,
            heavy: around.heavy,
            typing: body.typing,
            call,
            busy: body.busy,
            asleep: body.asleep,
            free: body.free,
            walk: around.walk,
            may_say: mind.may_say(&around),
        };
        let answer = rt.heed.choose(&seen, &place);
        if answer.words.is_some() {
            rt.mind.spoke(now);
        }
        answer
    });
    // 気にした曲は、次に話しかけたときに、名前を頭脳に渡してよい（決定 102）
    if music && answer.as_ref().is_some_and(|answer| answer.react.cares_for_song()) {
        crate::music::cared();
    }
    answer
}

/// 使う人が通話しているか。前に調べた答えを返し、古ければ裏で調べ直す
#[tauri::command]
pub fn heed_call() -> bool {
    crate::hear::call::on()
}

/// 使う人に「やめて」「静かに」と言われた（`body.rs`）。`riding` は、曲に乗っていたか
fn told_to_stop(quiet: bool, riding: bool) {
    with(|rt| {
        rt.heed.stopped(quiet, riding, now());
        rt.mind.hushed(now());
    });
}

/// 選んだ反応 `id` を、体で見せられなかった（`heed.ts`・`touch.ts`）
#[tauri::command]
pub fn heed_missed(id: u64) {
    with(|rt| rt.heed.missed(id));
}

/// 設定に見せる、覚えた結果
#[derive(Debug, Clone, Serialize)]
pub struct LessonsView {
    /// 新しい順
    items: Vec<heed::lessons::Shown>,
    /// 覚えたことのある日（新しい順）
    days: Vec<chrono::NaiveDate>,
    /// いま、次の選び方に効いていること
    leaning: Vec<(&'static str, String)>,
}

/// 覚えた結果を、新しい順に `count` 件まで
#[tauri::command(async)]
pub fn heed_lessons(count: usize) -> Option<LessonsView> {
    let now = now();
    with(|rt| {
        let lessons = &rt.heed.lessons;
        LessonsView { items: lessons.shown(count), days: lessons.days(), leaning: lessons.leaning(now) }
    })
}

/// 覚えた結果を 1 つ忘れる。`id` がなければ、全部
#[tauri::command(async)]
pub fn heed_forget(id: Option<u64>) -> Result<(), String> {
    with(|rt| {
        match id {
            Some(id) => rt.heed.lessons.forget(id),
            None => rt.heed.lessons.clear(),
        }
        rt.save_lessons(now())
    })
    .unwrap_or(Ok(()))
}

/// `day` の終わりの状態に戻す（そのあとに覚えた結果を忘れる）
#[tauri::command(async)]
pub fn heed_back(day: chrono::NaiveDate) -> Result<(), String> {
    with(|rt| {
        rt.heed.lessons.back_to(day);
        rt.save_lessons(now())
    })
    .unwrap_or(Ok(()))
}

/// 会話の中で決めて、踊り始めた（`body.rs`）。意思で踊ったときと同じだけ、軽くなって飽きる
fn danced() {
    let now = now();
    with(|rt| {
        rt.mind.danced(now);
        rt.keep(true, now);
    });
}

/// いま、どれくらい踊りたいかと、その理由。頼まれたときに、応じるか断るかの手がかりにする
fn dance_urge() -> (Urge, &'static str) {
    let (now, life) = (now(), life());
    let talk = talk(now);
    with(|rt| rt.mind.at(now).dance_urge(&life, talk, now)).unwrap_or((Urge::Mid, "ふつう"))
}

/// 設定の「記録のフォルダを開く」：まとめを書き直してから、エクスプローラーで開く
#[tauri::command(async)]
pub fn will_log_open() -> Result<(), String> {
    with(|rt| rt.log.clone()).ok_or("まだ準備中")?.summarize()?;
    #[cfg(windows)]
    std::process::Command::new("explorer.exe").arg(log_dir()).spawn().map_err(|e| format!("フォルダを開けなかった: {e}"))?;
    Ok(())
}

/// 設定画面に見せる、いまの欲求と最近の意思
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    /// いまの気分と、そのもとになったこと
    mood: (&'static str, Option<String>),
    /// いま効いている人柄（こういうときは, こうする）
    ways: Vec<(&'static str, &'static str)>,
    /// ネムが自分で気づいていない決まりと、ついた習慣
    unaware: Vec<(String, String)>,
    /// 自分について気づいたこと（新しい順。いつから, ことば）
    grown: Vec<(NaiveDateTime, String)>,
    needs: Vec<(&'static str, f64)>,
    /// 新しい順
    recent: Vec<Will>,
    /// 最近、気づいたこと（新しい順。いつ, 何に, どうした, なぜ）
    heeded: Vec<(NaiveDateTime, &'static str, &'static str, &'static str)>,
    /// いま思っていること（新しい順）
    thoughts: Vec<Will>,
    /// 最近浮かんだ記憶（新しい順）
    memories: Vec<past::Shown>,
    /// したいのに、まだできないこと（多い順）
    not_yet: Vec<(&'static str, u32)>,
    /// したいと思えることの全部（id, 名前。「意思を試す」に並べる）
    kinds: Vec<(&'static str, &'static str)>,
}

#[tauri::command(async)]
pub fn will_view() -> Option<View> {
    let life = life();
    let now = now();
    let talk = talk(now);
    with(|rt| {
        let mind = rt.mind.at(now);
        let lacks = mind.lacks(&life);
        let tone = mind.feeling(&lacks, talk, now).tone();
        let whens = mind.whens(tone, None, now);
        View {
            mood: (tone.name(), mind.mood_why(tone, now)),
            ways: ways::names(&whens, true),
            unaware: ways::names(&whens, false).into_iter().map(|(when, does)| (when.to_string(), does.to_string())).chain(mind.habits.strong().into_iter().filter(|(cue, kind)| !mind.grow.knows_habit(cue, kind)).filter_map(|(cue, kind)| hidden::name(&cue, &kind)).take(5)).collect(),
            grown: mind.grow.story(true).into_iter().take(5).collect(),
            needs: self::core::named(&lacks),
            recent: rt.mind.recent.iter().rev().take(10).cloned().collect(),
            heeded: rt.heed.recent().into_iter().take(8).collect(),
            thoughts: rt.mind.thoughts.iter().rev().take(3).cloned().collect(),
            memories: rt.mind.past.shown(now).into_iter().take(5).collect(),
            not_yet: rt.mind.wishes(),
            kinds: kinds::KINDS.iter().map(|k| (k.id, k.name)).collect(),
        }
    })
}

/// 会話 `conversation` で話しかける前に渡す文：少し前に自分からしたことと、`request`（使う人のことば）に出てきた昔の話。
/// 前に渡したのと同じか、なければ空。`heard` は、使う人がもう言い終えたか
pub fn for_chat(room: Room, conversation: u64, request: Option<&str>, heard: bool) -> String {
    let now = now();
    let life = life();
    // この部屋の会話から出た気分があれば、それは `persona` が渡す。気分を 2 つ渡さない（だから、ここでは会話の分を重ねない）
    let quiet = crate::persona::settled(room);
    with(|rt| {
        if rt.told.len() >= TOLD_LIMIT && !rt.told.contains_key(&conversation) {
            // 会話の番号は増えていくので、小さい番号（古い会話）から忘れる
            if let Some(oldest) = rt.told.keys().copied().min() {
                rt.told.remove(&oldest);
            }
        }
        let told = rt.told.entry(conversation).or_default();
        let mut out = String::new();
        if quiet && rt.thought.is_some_and(|t| now - t <= AWAKE_FOR) {
            let mind = rt.mind.at(now);
            let tone = mind.feeling(&mind.lacks(&life), Feeling::default(), now).tone();
            if told.mood.unwrap_or(Tone::Usual) != tone {
                told.mood = Some(tone);
                out = mood_note(tone, mind.mood_why(tone, now).as_deref());
            }
        }
        let mut stories = Vec::new();
        if let Some(will) = rt.mind.recent.back().filter(|w| now - w.at <= NEWS_FOR && told.will != Some(w.id)) {
            told.will = Some(will.id);
            out += &note(will, now);
            if will.kind == kinds::REMEMBER {
                if let Some((no, story)) = rt.mind.past.said_story(now).filter(|(no, _)| no.is_none_or(|n| !told.episodes.contains(&n))) {
                    told.episodes.extend(no);
                    stories.push(story);
                }
            }
        }
        if let Some(request) = request {
            let grown: Vec<String> = if about_lately(request) { rt.mind.grow.story(false).into_iter().take(3).map(|s| s.1).collect() } else { Vec::new() };
            if !grown.is_empty() && told.grown != grown {
                out += &lately(&grown);
                told.grown = grown;
            }
            for (no, story) in rt.mind.asked(request, &told.episodes, heard, now) {
                told.episodes.push(no);
                stories.push(story);
            }
        }
        out + &memories(&stories)
    })
    .unwrap_or_default()
}

/// ネムが自分について気づいていて、いまも続いている好み・習慣（新しい順に 3 つ）。気づいていない習慣や、本当の原因は入らない
pub fn noticed() -> Vec<String> {
    with(|rt| rt.mind.grow.story(false).into_iter().take(3).map(|s| s.1).collect()).unwrap_or_default()
}

/// ネムの好み・近ごろのことを聞いていると分かることばか
fn about_lately(text: &str) -> bool {
    const WORDS: &[&str] = &["何が好き", "なにが好き", "なに好き", "何好き", "好きなこと", "好きなもの", "ハマって", "はまって", "趣味", "マイブーム", "最近どう", "最近なに", "最近何", "最近は何", "最近はどう", "このごろどう"];
    WORDS.iter().any(|w| text.contains(w))
}

fn lately(grown: &[String]) -> String {
    format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\nあなた（ネム）が、このごろの自分について気づいたこと：\n- {}\n話に関係があるときだけ、自分のことばで短く話す。関係がなければ触れない。\n（内側ここまで）\n\n",
        grown.join("\n- ")
    )
}

fn memories(stories: &[String]) -> String {
    if stories.is_empty() {
        return String::new();
    }
    format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\nあなた（ネム）の昔の記憶：\n- {}\n話に関係があるときだけ、自分のことばで短く話す。関係がなければ触れない。ここにない昔のことは作らず、「忘れた」か「それはまだ言わない」にする。\n（内側ここまで）\n\n",
        stories.join("\n- ")
    )
}

fn mood_note(tone: Tone, why: Option<&str>) -> String {
    let why = why.map(|w| format!("（{w}）")).unwrap_or_default();
    format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\nあなた（ネム）のいまの気分：{}{why}\n口数とことばの選び方に、少しだけ出す。自分からは説明しない。使う人のせいにしない。頼まれたことは、いつもどおりにやる。\n（内側ここまで）\n\n",
        tone.name()
    )
}

fn note(will: &Will, now: NaiveDateTime) -> String {
    let name = kinds::find(&will.kind).map_or("", |k| k.name);
    let how = match will.outcome {
        Outcome::Doing => "しているところ",
        Outcome::Done => "した",
        Outcome::Stopped => "途中で止まった",
        Outcome::Dropped => "思い直してやめた",
        Outcome::Never => "できなかった",
        Outcome::NotYet | Outcome::Thought => "まだしていない（思っただけ）",
    };
    let ago = match (now - will.at).num_minutes() {
        0 => "ついさっき".to_string(),
        m => format!("{m} 分前"),
    };
    format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\n{ago}に、あなたは自分から「{}」と思った。\n- したかったこと：{name}（{how}）\n- 理由：{}\n聞かれたら答えてよい。自分からは持ち出さない。\n（内側ここまで）\n\n",
        will.words, will.why
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 画面側（`main.ts` の `chooseReact`）から届く形を読めるか。1 つでも足りないと、反応を選べず、ずっと「前のまま」になる
    #[test]
    fn reads_what_the_screen_sends_to_choose_a_reaction() {
        serde_json::from_str::<heed::Seen>(r#"{"what":"music","sudden":false,"calm":null,"now":null}"#).unwrap();
        serde_json::from_str::<Senses>(r#"{"scene":"alone","sitting":false,"canSit":true,"standUp":false,"walk":true,"dance":false,"hum":false,"pace":"mid"}"#).unwrap();
        serde_json::from_str::<Body>(r#"{"typing":false,"busy":false,"asleep":false,"free":true,"learn":true}"#).unwrap();
    }

    #[test]
    fn she_talks_about_her_tastes_only_when_asked() {
        assert!(about_lately("ネムって最近なにしてるの？") && about_lately("何が好き？"));
        assert!(!about_lately("このバグ直して") && !about_lately("最近のコミットを見せて"));
        let text = lately(&["踊るのが、好きになってきた".into()]);
        assert!(text.contains("踊るのが、好きになってきた") && text.contains("関係がなければ触れない"));
    }

    #[test]
    fn the_chat_hears_her_mood_without_blame() {
        let text = mood_note(Tone::Low, Some("今日のガチャがだめだったから"));
        assert!(text.contains("少し沈んでいる（今日のガチャがだめだったから）") && text.contains("使う人のせいにしない"));
        assert!(mood_note(Tone::Dull, None).contains("だるい\n"));
    }

    #[test]
    fn the_chat_hears_what_she_did_and_why() {
        let at = chrono::NaiveDate::from_ymd_opt(2026, 12, 26).unwrap().and_hms_opt(22, 0, 0).unwrap();
        let will = Will {
            id: 1,
            at,
            kind: "stretch".into(),
            words: "よし、のびる".into(),
            strength: self::core::Strength::Go,
            why: "体が固まってきたから".into(),
            outcome: Outcome::Done,
            again: false,
            say: true,
            need: Default::default(),
            cause: "本当は、いつもの癖".into(),
            mood: String::new(),
            scene: None,
        };
        let text = note(&will, at + Duration::minutes(4));
        assert!(text.starts_with("（内側。") && text.contains("（内側ここまで）"));
        assert!(text.contains("4 分前") && text.contains("のびをする（した）") && text.contains("体が固まってきたから"));
        // 本当の原因は、頭脳に渡さない（渡すと話してしまう）
        assert!(!text.contains("いつもの癖"));
    }
}
