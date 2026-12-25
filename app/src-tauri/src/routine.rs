//! ルーティン（#162）：決まった時刻や、しばらく話していないときに、NEMU. のほうから話しかける。
//!
//! 時刻になると、チャットの頭脳（`chat/` の起動しっぱなしの CLI）に「NEMU. から話しかけるひとこと」を作らせ、
//! できたら NEMU. の頭に「！」を出す。「！」をクリックすると、ひとことを吹き出しに出し、チャットの記録にも足す。
//! 「！」を読んだら、何と話しかけたかをチャットの頭脳に渡すので、使う人がチャットで返事をすると、そのまま話の続きになる。
//! 頭脳はチャットとは別の、ルーティン用の軽い頭脳（`chat::ask_quietly`）。組みこみの道具は Web 検索・Web を読むだけにして、
//! 1 回に読むトークンを約 3 分の 1 にした（12/10 にクラウドで測った。Claude Code・Opus で約 24k → 約 8k）。
//! 記憶の道具（`memory_search`・`memory_write` など #284）と、使う人がつないだコネクタ（#183）はそのまま使える。
//! ファイル作りや PC の操作がいるルーティンは、チャットと同じく `start_task`・`use_pc` で「AI に任せる」に渡す。
//! 道具の許可もチャットと同じ（フルアクセスモードなら聞かずに使う。`chat/` の `tool_allowed`）。
//!
//! 「◯分ごとに見る」ルーティン（#183）は、コネクタで予定やメールを見て、知らせることがあるときだけ「！」を出す。
//! なければ頭脳に `NONE` とだけ答えさせ、何も出さない。同じことを2回知らせないよう、前に知らせたことを頭脳に渡す。
//!
//! 用件のない雑談（`is_chatty`。「しばらく話していないとき」や、おはようのあいさつ）は、知らせとは別に扱う（V2.1、`talk/`）。
//! いまの会話の状態を渡して作らせ、できたものは候補として 1 人 1 件だけ持ち、言う直前にもう一度、会話と合うかを見る。
//! 使う人が話し始めたら、作るのをやめる。話しかけないほうがよいと頭脳が決めたら（`SILENT`）、何も出さない。
//!
//! ルーティンの一覧は、アプリのデータのフォルダの `routines.json` に残す（設定画面で足す・消す・オンオフする）。
//! 形を変えるときは、設定画面（`app/src/routine.ts`）とブラウザ用のダミーも合わせる。

mod schedule;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use chrono::{Datelike, Local, NaiveDate, NaiveTime, Timelike};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::chat;
use crate::cli::Brain;
use crate::improvements;
use crate::messages::{send_to_body, show_state, AgentState, BodyCommand, Emotion};
use crate::talk::{self, judge::Verdict};

/// 時刻になったかを見る間隔
const CHECK_EVERY: Duration = Duration::from_secs(15);
/// 「◯分ごとに見る」ルーティンで、知らせることがないときの頭脳の答え
const NOTHING: &str = "NONE";
/// 「◯分ごとに見る」ルーティンで、前に知らせたことをいくつまで頭脳に渡すか
const TOLD_KEEP: usize = 10;
/// ルーティンのひとことに添える、最近の作業の数
const TASKS_SHOWN: usize = 5;
/// 使う人の反応がないまま、雑談をいくつまで作るか（席を外しているあいだに、頭脳を呼び続けないように）
const UNANSWERED_LIMIT: u32 = 3;
/// 毎日の雑談は、時刻からこれだけ過ぎたら、話したばかりでも作る（言うのは、会話が落ち着いてから）
const DAILY_WAIT: i64 = 20;

/// ルーティン1つ
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    /// 設定画面が付ける、ほかと重ならない名前
    pub id: String,
    pub on: bool,
    pub when: When,
    /// NEMU. にしてほしいこと（例：「おはようと言って、今日やりたいことを聞く」）
    pub ask: String,
}

/// いつ話しかけるか
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum When {
    /// 毎日、決まった時刻（"09:00"）
    Daily { time: String },
    /// 使う人と最後に話してから `minutes` 分たったとき。そのあとも、`minutes` 分ごとに話しかける
    Quiet { minutes: u32 },
    /// `minutes` 分ごとに見て、知らせることがあるときだけ話しかける（予定の前・新着メールなど #183）
    Every { minutes: u32 },
}

impl When {
    /// 頭脳に伝える「きっかけ」
    fn describe(&self) -> String {
        match self {
            When::Daily { time } => format!("毎日 {time} になった"),
            When::Quiet { minutes } => format!("使う人と {minutes} 分くらい話していない"),
            When::Every { minutes } => format!("{minutes} 分ごとの見回り"),
        }
    }
}

impl Routine {
    /// 用件のない雑談か。迷うものは、かならず届ける知らせとして扱う
    fn is_chatty(&self) -> bool {
        match self.when {
            When::Every { .. } => false,
            When::Daily { .. } => !has_errand(&self.ask) && has_small_talk(&self.ask),
            When::Quiet { .. } => !has_errand(&self.ask),
        }
    }

    /// 会話のあと、雑談を始めるまで待つ長さ（分）
    fn gap(&self) -> i64 {
        match self.when {
            When::Quiet { minutes } => i64::from(minutes.max(1)).min(talk::judge::GAP_MINUTES),
            _ => talk::judge::GAP_MINUTES,
        }
    }
}

/// 声をかけるだけのことば（あいさつ・ねぎらい・お祝い）
const GREETINGS: &[&str] = &[
    "おはよう", "おはよ", "おやすみ", "こんにちは", "こんばんは", "おかえり", "いってらっしゃい", "行ってらっしゃい", "おつかれさま", "おつかれ", "お疲れさま",
    "お疲れ様", "ありがとう", "おめでとう",
];

/// 頼みの文に、届かないと困る用件があるか
fn has_errand(ask: &str) -> bool {
    const ERRAND: &[&str] = &[
        // 知らせる・調べる
        "知らせ", "教え", "伝え", "リマインド", "思い出させ", "忘れ", "調べ", "まとめ", "確認", "確かめ", "チェック", "起こし", "起きる", "タイマー", "アラーム",
        // 予定・期限・外から来るもの
        "予定", "締切", "締め切り", "しめきり", "〆切", "期限", "会議", "授業", "講義", "予約", "約束", "出発", "カレンダー", "メール", "ニュース", "天気",
        // 体と暮らしの用事
        "薬", "くすり", "通院", "病院", "水分", "水を飲", "お水", "休憩", "ゴミ", "ごみ", "洗濯", "掃除", "戸締", "火の元", "鍵", "充電", "支払", "振込", "振り込",
        "買い物", "宿題", "課題", "提出", "運動", "筋トレ", "ストレッチ", "時間だ",
    ];
    // 使う人に「教えて」と聞くのも、「おつかれさまと伝える」のも、用件ではない
    let mut rest = ask.to_string();
    for words in ["教えてもら", "教えてと", "教えてって"] {
        rest = rest.replace(words, " ");
    }
    for hello in GREETINGS {
        for tell in ["と伝え", "って伝え", "を伝え"] {
            rest = rest.replace(&format!("{hello}{tell}"), " ");
        }
    }
    ERRAND.iter().any(|w| rest.contains(w)) || names_a_time(&rest)
}

/// 「15時」「３０分」のような、時刻や長さが書いてあるか（その時に届かないと、意味が変わる）
fn names_a_time(ask: &str) -> bool {
    let chars: Vec<char> = ask.chars().collect();
    let digit = |c: char| c.is_ascii_digit() || ('０'..='９').contains(&c);
    chars.windows(2).any(|w| digit(w[0]) && matches!(w[1], '時' | '分' | ':' | '：'))
}

/// 頼みの文が、話すことそのものを頼んでいるか
fn has_small_talk(ask: &str) -> bool {
    const TALK: &[&str] = &[
        // 話す・聞く
        "あいさつ", "挨拶", "話題", "雑談", "おしゃべり", "話しかけ", "声をかけ", "話をする", "話をして", "話す", "話して", "話を振", "話をふ", "聞く", "聞いて",
        "教えてもら", "教えてと", "教えてって",
        // 気持ちを向ける
        "ほめ", "褒め", "ねぎら", "労う", "労って", "励ま", "はげま", "応援", "甘え",
        // 遊ぶ
        "冗談", "しりとり", "なぞなぞ",
    ];
    TALK.iter().chain(GREETINGS).any(|w| ask.contains(w))
}

/// はじめて起動したときのルーティン
fn defaults() -> Vec<Routine> {
    vec![
        Routine {
            id: "morning".into(),
            on: true,
            when: When::Daily { time: "09:00".into() },
            ask: "おはようと言って、今日やりたいことを1つ聞く".into(),
        },
        Routine {
            id: "quiet".into(),
            on: true,
            when: When::Quiet { minutes: 60 },
            ask: "前に話したことや、使う人の好きなことを思い出して、ちょっとした話題をふる".into(),
        },
        // コネクタ（#183）を使う見回り。使う量が増えるので、はじめはオフ
        Routine {
            id: "before-event".into(),
            on: false,
            when: When::Every { minutes: 10 },
            ask: "カレンダーを見て、これから30分以内に始まる予定があれば、何がいつ始まるかを知らせる".into(),
        },
        Routine {
            id: "new-mail".into(),
            on: false,
            when: When::Every { minutes: 15 },
            ask: "Gmail を見て、新しく届いたメールのうち、使う人が早く知りたそうなものがあれば、だれから何のメールかを知らせる".into(),
        },
    ]
}

struct State {
    routines: Vec<Routine>,
    /// 毎日のルーティンが最後に出た日（id ごと）。起動し直しても同じ日に 2 回出さないよう、ファイルにも残す（#392）
    fired: HashMap<String, NaiveDate>,
    /// `fired` を残すファイル
    fired_file: Option<PathBuf>,
    /// 使う人と最後に話したとき（話していないときのルーティンを数える起点）
    last_talk: Instant,
    /// 「◯分ごとに見る」ルーティンを最後に見たとき・毎日のルーティンを出せなかったとき（id ごと）
    checked: HashMap<String, Instant>,
    /// 「◯分ごとに見る」ルーティンが前に知らせたこと（id ごと、新しいものが後ろ）
    told: HashMap<String, Vec<String>>,
}

impl State {
    fn save_fired(&self) {
        let Some(path) = &self.fired_file else { return };
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if let Ok(text) = serde_json::to_string(&self.fired) {
            if let Err(e) = improvements::write(path, &text) {
                eprintln!("ルーティンを出した日を残せなかった: {e}");
            }
        }
    }
}

static STATE: Mutex<Option<State>> = Mutex::new(None);
/// ルーティンのひとことを作っているあいだ true（同時に2つ作らない）
static RUNNING: AtomicBool = AtomicBool::new(false);
/// 頭脳がチャットで最後に使われたもの（ルーティンも同じ頭脳を使う）
static LAST_BRAIN: Mutex<Option<Brain>> = Mutex::new(None);
/// 入力がこれだけなければ、席を外しているとみなす
const AWAY: Duration = Duration::from_secs(10 * 60);
/// 使う人と最後に話してから作った雑談の数
static UNANSWERED: AtomicU32 = AtomicU32::new(0);

/// 起動したときに呼ぶ。ルーティンを読み、時刻を見るスレッドを立てる
pub fn start(app: AppHandle) {
    let routines = file(&app)
        .and_then(|f| std::fs::read_to_string(f).map_err(|e| e.to_string()))
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(defaults);
    let fired_file = fired_file(&app).ok();
    let fired = fired_file
        .as_ref()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default();
    if let Ok(mut state) = STATE.lock() {
        *state = Some(State {
            routines,
            fired,
            fired_file,
            last_talk: Instant::now(),
            checked: HashMap::new(),
            told: HashMap::new(),
        });
    }
    std::thread::spawn(move || loop {
        std::thread::sleep(CHECK_EVERY);
        if crate::tray::is_quitting() {
            break;
        }
        // 待っている雑談があれば見直す（なければ何もしない）
        crate::tasks::refresh(&app);
        toast_chat(&app);
        if let Some(routine) = due() {
            let app = app.clone();
            std::thread::spawn(move || {
                if let Err(e) = run(&app, &routine, None, false) {
                    eprintln!("ルーティン「{}」を出せなかった: {e}", routine.ask);
                    retry_later(&routine);
                }
            });
        }
    });
}

/// ルーティンの一覧をファイルから読み直す（クラウドの同期で、ほかの PC で変えた一覧が届いたとき）
pub fn reload(app: &AppHandle) {
    let Some(routines) = file(app)
        .and_then(|f| std::fs::read_to_string(f).map_err(|e| e.to_string()))
        .ok()
        .and_then(|text| serde_json::from_str::<Vec<Routine>>(&text).ok())
    else {
        return;
    };
    if let Ok(mut state) = STATE.lock() {
        if let Some(state) = state.as_mut() {
            state.routines = routines;
        }
    }
    let _ = app.emit_to("settings", "routines", ());
}

/// 使う人と話した（チャットで話しかけた・「！」を読んだ）。話していないときのルーティンを数え直す
pub fn touch(brain: Option<Brain>) {
    UNANSWERED.store(0, Ordering::SeqCst);
    if let Ok(mut state) = STATE.lock() {
        if let Some(state) = state.as_mut() {
            state.last_talk = Instant::now();
        }
    }
    if let (Some(brain), Ok(mut last)) = (brain, LAST_BRAIN.lock()) {
        *last = Some(brain);
    }
}

/// いま出すルーティン。出すと決めたものは、出したことにして返す
fn due() -> Option<Routine> {
    if RUNNING.load(Ordering::SeqCst) || crate::ai::is_running() {
        return None;
    }
    let mut guard = STATE.lock().ok()?;
    let state = guard.as_mut()?;
    // 読んでいない「！」がたまっていたら、足さない（席を外しているあいだに積もらないように。`tasks.rs`）
    if crate::tasks::unread_notices() >= crate::tasks::NOTICE_LIMIT {
        return None;
    }
    let now = Local::now().naive_local();
    state.next_due(now, Instant::now(), |r| r.is_chatty() && chat_waits(r, now.time()))
}

/// 夜（0 時〜7 時）か、使う人が席を外しているか（`idle` は最後の入力からの長さ）。改善の切り替えの `QUIET_NIGHT` で使う
fn resting(now: NaiveTime, idle: Option<Duration>) -> bool {
    now.hour() < 7 || idle.is_some_and(|d| d >= AWAY)
}

/// 雑談のルーティンを、まだ出さないか。出したことにはしないので、待つ理由がなくなったら出る
fn chat_waits(routine: &Routine, now: NaiveTime) -> bool {
    let owner = crate::memory::active();
    match &routine.when {
        When::Daily { time } => {
            let late = NaiveTime::parse_from_str(time, "%H:%M").map_or(0, |at| (now - at).num_minutes());
            late < DAILY_WAIT && talk::hold(owner, routine.gap(), &routine.id)
        }
        When::Quiet { .. } if improvements::on(improvements::QUIET_NIGHT) && resting(now, crate::typing::idle()) => true,
        _ => {
            UNANSWERED.load(Ordering::SeqCst) >= UNANSWERED_LIMIT
                || crate::tasks::chat_candidate(chat::Room::with(owner)).is_some()
                || talk::hold(owner, routine.gap(), &routine.id)
        }
    }
}

/// 言ってよくなった雑談を、デスクトップ通知にも 1 回だけ出す
fn toast_chat(app: &AppHandle) {
    if let Some((room, line)) = crate::tasks::take_toast() {
        crate::notify::important(app, room, None, "", false, false, &line);
    }
}

/// 毎日のルーティンを出せなかったら、今日はまだ出していないことに戻す（監査⑫：出す前に「出した」と書いていた）。
/// 時刻を過ぎてから `DAILY_LATE` のあいだは、`DAILY_RETRY` ごとにやり直す
fn retry_later(routine: &Routine) {
    if !matches!(routine.when, When::Daily { .. }) {
        return;
    }
    if let Ok(mut guard) = STATE.lock() {
        if let Some(state) = guard.as_mut() {
            state.retry_daily(&routine.id, Instant::now());
        }
    }
}

/// ルーティンを1つ出す：頭脳にひとことを作らせ、できたら「！」を出す。できたひとことを返す。
/// 「◯分ごとに見る」ルーティンで知らせることがないときと、雑談を言わないと決めたときは、何も出さずに None を返す。
/// `asked` は、使う人が「試す」を押したもの（雑談でも、かならず出す）
fn run(app: &AppHandle, routine: &Routine, brain: Option<Brain>, asked: bool) -> Result<Option<String>, String> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("いま、ほかのルーティンを考えているところだよ".into());
    }
    let result = (|| {
        let brain = brain.or_else(|| LAST_BRAIN.lock().ok().and_then(|b| *b));
        let checking = matches!(routine.when, When::Every { .. });
        let doing = if checking { "見回っているよ" } else { "話しかけることを考えているよ" };
        show_state(app, AgentState::Thinking, Some(doing));
        let tasks = crate::tasks::recent_states(TASKS_SHOWN);
        if routine.is_chatty() && !asked {
            let result = chat_line(app, routine, brain, &tasks);
            show_state(app, AgentState::Idle, None);
            return result;
        }
        let text = prompt(routine, &told(&routine.id), &tasks, None);
        let line = chat::ask_quietly(app, brain, &text, Some(routine.ask.trim()), false);
        show_state(app, AgentState::Idle, None);
        let line = line?;
        if checking && is_nothing(&line) {
            return Ok(None);
        }
        if line.trim().is_empty() {
            return Err("頭脳が何も言わなかった".into());
        }
        if checking {
            remember_told(&routine.id, &line);
        }
        if crate::tray::is_quitting() {
            return Ok(Some(line));
        }
        crate::tasks::notify(app, &line);
        crate::notify::important(app, chat::Room::with(crate::memory::active()), None, "", false, false, &line);
        Ok(Some(line))
    })();
    RUNNING.store(false, Ordering::SeqCst);
    result
}

/// 雑談を 1 つ作って、候補にする。頭脳を呼ぶのは 1 回だけ。言わないことにしたら None
fn chat_line(app: &AppHandle, routine: &Routine, brain: Option<Brain>, tasks: &[String]) -> Result<Option<String>, String> {
    let owner = crate::memory::active();
    // 会話の番号は、頭脳に頼む前に控える（考えているあいだに話が進んだら、古い会話を見て作ったと分かる）
    let (rev, brief) = talk::begin(owner);
    let line = chat::ask_quietly(app, brain, &prompt(routine, &[], tasks, Some(&brief)), Some(routine.ask.trim()), true)?;
    UNANSWERED.fetch_add(1, Ordering::SeqCst);
    let (line, meta) = talk::judge::split_meta(&line);
    if talk::judge::is_silent(&line) {
        talk::kept_quiet(owner, &routine.id);
        crate::persona::hold_back(app, chat::Room::with(owner));
        return Ok(None);
    }
    // 考えているあいだに、デスクトップにいる子が替わった
    if owner != crate::memory::active() {
        return Ok(None);
    }
    let candidate = talk::propose(owner, &routine.id, &line, &meta, rev, routine.gap());
    let verdict = crate::tasks::propose(app, candidate, &line);
    toast_chat(app);
    Ok(matches!(verdict, Verdict::Deliver | Verdict::Defer).then_some(line))
}

/// 頭脳の答えが「知らせることはない」か
fn is_nothing(line: &str) -> bool {
    let line = line.trim().trim_matches(|c: char| c == '`' || c == '。' || c == '.');
    line.is_empty() || line.eq_ignore_ascii_case(NOTHING)
}

/// 忘れたこと（`chat::forgot`）を、ルーティンが前に知らせたことからも消す
pub fn forget_told(words: &[String]) {
    if let Ok(mut state) = STATE.lock() {
        if let Some(state) = state.as_mut() {
            for told in state.told.values_mut() {
                told.retain(|line| !words.iter().any(|w| line.contains(w.as_str())));
            }
        }
    }
}

/// 「◯分ごとに見る」ルーティンが前に知らせたこと
fn told(id: &str) -> Vec<String> {
    STATE
        .lock()
        .ok()
        .and_then(|state| state.as_ref().and_then(|s| s.told.get(id).cloned()))
        .unwrap_or_default()
}

fn remember_told(id: &str, line: &str) {
    if let Ok(mut state) = STATE.lock() {
        if let Some(state) = state.as_mut() {
            let told = state.told.entry(id.to_string()).or_default();
            told.push(line.trim().to_string());
            let extra = told.len().saturating_sub(TOLD_KEEP);
            told.drain(..extra);
        }
    }
}

/// 頭脳に渡す頼み。使う人のことばではないことと、いまの時刻を伝える。
/// 「◯分ごとに見る」ルーティンでは、コネクタで調べさせ、知らせることがなければ NONE と答えさせる。
/// 雑談では、いまの会話の状態（`brief`）を渡し、何の話かも書いてもらう
fn prompt(routine: &Routine, told: &[String], tasks: &[String], brief: Option<&str>) -> String {
    const WEEK: [&str; 7] = ["月", "火", "水", "木", "金", "土", "日"];
    let now = Local::now();
    let weekday = WEEK[now.weekday().num_days_from_monday() as usize];
    let mut text = format!(
        "（これは使う人のことばではなく、NEMU. のアプリからの知らせ。使う人はいま話しかけていない）\n\
         NEMU. のほうから使う人に話しかける、最初のひとことを作って。\n\
         - いまは {}月{}日（{weekday}）{}:{:02}。きっかけ：{}。\n\
         - してほしいこと：{}\n\
         - 使う人のことを思い出したほうがよければ memory_search で探す。してほしいことのために、ほかの道具（コネクタ・Web 検索など）も使ってよい。\n\
         - ファイル作り・コマンド・何段階もある作業がいるときは、自分でやらずに start_task で任せる。画面の操作 1 つなら use_pc で任せる。任せたら、任せたことをひとことで言う。\n",
        now.month(),
        now.day(),
        now.hour(),
        now.minute(),
        routine.when.describe(),
        routine.ask.trim(),
    );
    if matches!(routine.when, When::Every { .. }) {
        text.push_str(&format!(
            "- 使う人がつないだコネクタの道具で調べる。\n\
             - 知らせることがないとき、調べる道具がないとき、前に知らせたことと同じ件のときは、{NOTHING} とだけ出す。\n"
        ));
        if !told.is_empty() {
            text.push_str("- 前に知らせたこと：\n");
            for line in told {
                text.push_str(&format!("  - {}\n", line.replace('\n', " ")));
            }
        }
    }
    // 頭脳の会話や日記には、前に任せた作業が「作業中」のまま残っていることがある（起動し直したあとなど）。いまの状態はこちらが正しい
    if !tasks.is_empty() {
        text.push_str("- 任せた作業のいまの状態（会話や日記と食いちがったら、こちらが正しい。作業に触れるときはこれに合わせる）：\n");
        for line in tasks {
            text.push_str(&format!("  - {line}\n"));
        }
    }
    text.push_str("- 使う人を名前で呼ぶのは、記憶に使う人の呼び名が書いてあるときだけ（サイトやアプリの名前を呼び名にしない）。\n");
    let Some(brief) = brief else {
        text.push_str("- ひとことの本文だけを、ふだんの返事と同じ口調と長さで出す。");
        return text;
    };
    if !brief.is_empty() {
        text.push_str(&format!("- いまの会話の状態（NEMU. のアプリの記録。使う人に本当に届いたことばだけが入っている）：\n{brief}\n"));
    }
    text.push_str(
        "- この会話で前に作ったひとことのうち、上にないものは、使う人に届いていない。話したこととして扱わない。\n\
         - もう聞いたこと・答えてもらったことを、言い方を変えて聞き直さない。知らないこと（結果・順位・気持ち）を、知っているように言わない。\n\
         - 質問しなくてもよい。感想・思い出したこと・気づかいのほうが自然なら、そうする。\n\
         - 使う人がつらそうなときや、いまは話しかけないほうがよいと思うときは、SILENT とだけ出す。\n\
         - ひとことの本文を、ふだんの返事と同じ口調と長さで出し、最後の 1 行に、本文とは別に次の形で書く（使う人には見えない）：\n\
         ［話題=何の話か｜知りたいこと=聞いていること（なければ なし）｜目的=質問・共有・気づかい・あいさつ のどれか｜必要度=高・中・低 のどれか］",
    );
    text
}

/// NEMU. がクリックされたとき：「！」を出していれば、知らせを話して true を返す。
/// ふつうの知らせは、たまっている分を全部、吹き出しで続けて話す（#418）。
/// 途中で終わった作業の知らせは 1 件ずつ、続けるかを確認カードで聞き、OK なら続きから AI に任せる（`tasks.rs`）
pub fn deliver(app: &AppHandle) -> bool {
    let notices = crate::tasks::take_notices(app);
    let Some(first) = notices.first() else { return false };
    if let Some(id) = first.resume {
        let line = first.text.clone();
        let asker = app.clone();
        let question = line.clone();
        std::thread::spawn(move || {
            if crate::confirm::ask(&asker, &question, crate::messages::AgentState::Idle, || false) {
                if let Err(e) = crate::tasks::task_again(asker.clone(), id) {
                    crate::perform::say(&asker, &e, Emotion::Sad);
                }
            } else {
                let _ = crate::tasks::task_mine(asker, id);
            }
        });
        touch(None);
        return true;
    }
    let now = Local::now();
    send_to_body(
        app,
        BodyCommand::SayLines {
            lines: notices.iter().map(|n| chat::bubble_text(&n.spoken(now))).collect(),
            // つらそうな人に、うれしそうな顔で話しかけない
            emotion: Some(if talk::heavy(crate::memory::active()) { Emotion::Relaxed } else { Emotion::Happy }),
        },
    );
    for notice in notices.iter().filter(|n| !n.in_chat) {
        if notice.chat.is_some() {
            // 短期記憶には、`take_notices` が判断と一緒に残した
            chat::add_line(app, &notice.text);
        } else {
            chat::add_to_history(app, &notice.spoken(now));
        }
    }
    touch(None);
    true
}

/// 毎日のルーティンを出した日を残すファイル
fn fired_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("routines-fired.json"))
}

fn file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("routines.json"))
}

// ---- 設定画面から呼ぶコマンド ----

/// ルーティンの一覧
#[tauri::command]
pub fn routine_list() -> Vec<Routine> {
    STATE
        .lock()
        .ok()
        .and_then(|state| state.as_ref().map(|s| s.routines.clone()))
        .unwrap_or_else(defaults)
}

/// ルーティンの一覧を置きかえて、ファイルに残す
#[tauri::command]
pub fn routine_save(app: AppHandle, routines: Vec<Routine>) -> Result<(), String> {
    for routine in &routines {
        if let When::Daily { time } = &routine.when {
            NaiveTime::parse_from_str(time, "%H:%M").map_err(|_| format!("時刻「{time}」が読めないよ"))?;
        }
    }
    let path = file(&app)?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(&routines).map_err(|e| e.to_string())?;
    improvements::write(&path, &text).map_err(|e| e.to_string())?;
    if let Ok(mut state) = STATE.lock() {
        if let Some(state) = state.as_mut() {
            state.routines = routines;
        }
    }
    Ok(())
}

/// ルーティンを、時刻を待たずに出してみる（設定画面の「試す」）。できたひとことを返す（知らせることがなければ None）
#[tauri::command]
pub async fn routine_try(app: AppHandle, brain: Option<Brain>, routine: Routine) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || run(&app, &routine, brain, true))
        .await
        .map_err(|e| e.to_string())?
}

/// タスクトレイの「ルーティンを試す」：オンになっている最初のルーティンを、いま出す
pub fn try_first(app: &AppHandle) {
    let Some(routine) = routine_list().into_iter().find(|r| r.on).or_else(|| defaults().into_iter().next()) else {
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let (text, emotion) = match run(&app, &routine, None, true) {
            Ok(Some(_)) => return,
            Ok(None) => ("いまは知らせることがなかったよ".to_string(), Emotion::Neutral),
            Err(e) => (e, Emotion::Sad),
        };
        send_to_body(
            &app,
            BodyCommand::Say {
                id: None,
                text: chat::bubble_text(&text),
                emotion: Some(emotion),
            },
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rests_at_night_and_while_away() {
        let at = |h, m| NaiveTime::from_hms_opt(h, m, 0).unwrap();
        let min = |m: u64| Some(Duration::from_secs(m * 60));
        assert!(resting(at(0, 0), min(0)) && resting(at(6, 59), None));
        assert!(!resting(at(7, 0), min(0)) && !resting(at(23, 59), None));
        assert!(resting(at(12, 0), min(10)) && !resting(at(12, 0), min(9)));
    }

    #[test]
    fn tells_the_brain_where_the_tasks_are() {
        let morning = defaults().remove(0);
        let text = prompt(&morning, &[], &["#10 うまくいかなかった：Hope から資料を落とす".into()], None);
        assert!(text.contains("#10 うまくいかなかった") && text.contains("こちらが正しい"), "{text}");
        // 作業がなければ、作業の行は出さない
        assert!(!prompt(&morning, &[], &[], None).contains("任せた作業"));
    }

    #[test]
    fn only_small_talk_is_small_talk() {
        let routine = |when: When, ask: &str| Routine { id: "x".into(), on: true, when, ask: ask.into() };
        let daily = || When::Daily { time: "09:00".into() };
        let [morning, quiet, event, mail] = <[Routine; 4]>::try_from(defaults()).unwrap();
        assert!(morning.is_chatty() && quiet.is_chatty());
        assert!(!event.is_chatty() && !mail.is_chatty());
        // 用件のあるものと、迷うものは、かならず届ける
        for ask in ["薬を飲む時間だと知らせる", "今日の予定を教える", "レポートの締切を確認する", "ゴミを出す日"] {
            assert!(!routine(daily(), ask).is_chatty(), "{ask}");
        }
        assert!(!routine(When::Quiet { minutes: 60 }, "水を飲むようにリマインドする").is_chatty());
        assert!(!routine(When::Quiet { minutes: 60 }, "休憩しようと声をかける").is_chatty());
        assert_eq!(routine(When::Quiet { minutes: 2 }, "話題をふる").gap(), 2);
        assert_eq!(quiet.gap(), 5);
    }

    /// 自分で作った毎日のルーティンも、雑談なら会話に合わせて見直し、用件なら話している最中でもかならず届ける
    #[test]
    fn tells_small_talk_from_errands_in_your_own_routines() {
        let daily = |ask: &str| Routine { id: "x".into(), on: true, when: When::Daily { time: "21:00".into() }, ask: ask.into() };
        for ask in [
            "一日おつかれさまと言う",
            "お疲れ様と伝える",
            "今日がんばったことをねぎらう",
            "今日いちばん楽しかったことを教えてもらう",
            "今日どんな日だったか教えてと言う",
            "好きな曲の話をする",
            "寝る前におしゃべりする",
            "しりとりに誘う",
            "明るく励ます",
            "いってらっしゃいと言う",
        ] {
            assert!(daily(ask).is_chatty(), "{ask}");
        }
        for ask in [
            // 話しかける形でも、用件がある
            "薬を飲んだか聞く",
            "ゴミを出したか聞く",
            "おはようと言って、今日の予定を伝える",
            "おつかれさまと言って、課題の提出を思い出させる",
            "おやすみと言って、戸締まりしたか聞く",
            "15時に出かけると声をかける",
            "３０分だけ片づけようと話しかける",
            "おはようと伝えて、会議があると伝える",
            "今日の天気を教える",
            "ストレッチしようと声をかける",
            // 迷うものは、知らせのまま
            "部屋の電気を消す",
            "日記を書く",
        ] {
            assert!(!daily(ask).is_chatty(), "{ask}");
        }
    }

    #[test]
    fn small_talk_is_made_from_the_conversation() {
        let quiet = defaults().remove(1);
        let text = prompt(&quiet, &[], &[], Some("- いまの話題：大会"));
        assert!(text.contains("いまの話題：大会") && text.contains("SILENT") && text.contains("［話題="), "{text}");
        // 知らせの頼みは、これまでと同じ
        assert!(!prompt(&quiet, &[], &[], None).contains("SILENT"));
    }

    #[test]
    fn remembers_the_day_across_restarts() {
        let path = std::env::temp_dir().join(format!("nemu-routines-fired-{}.json", std::process::id()));
        let today = Local::now().date_naive();
        let state = State {
            routines: defaults(),
            fired: HashMap::from([("morning".to_string(), today)]),
            fired_file: Some(path.clone()),
            last_talk: Instant::now(),
            checked: HashMap::new(),
            told: HashMap::new(),
        };
        state.save_fired();
        // 起動し直したときと同じ読み方で、今日はもう出したと分かる
        let read: HashMap<String, NaiveDate> = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(read.get("morning"), Some(&today));
        let _ = std::fs::remove_file(path);
    }
}
