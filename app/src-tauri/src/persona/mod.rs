//! NEMU. の記憶・人格（V2）：経験・好み・感情・関係性を SQLite（`experience/` の `nemu_experience`）に残し、
//! 話し方と「してみたいこと」（行動意図）に反映する。AI への呼び出しは増やさない（計算は全部この PC の中）。
//!
//! 流れ（チャット `chat/` から呼ぶのは `heard`・`context`・`replied` の 3 つだけ）：
//! 1. `heard`：使う人のことばから、経験（ほめられた・好み・覚えて など、`signals.rs`）を確定して記録する
//! 2. `context`：関係する記憶・気分・関係性・行動意図を、頭脳に渡す短い文にする。ふだんと変わらなければ空
//!    （そのときは、話しかけるたびに頭脳へ渡すものは V2 を入れる前と同じ）
//! 3. `replied`：返事が出たあとに、使った記憶を「思い出した」として数える
//!
//! 記憶の持ち場（同じことを 2 か所で正本にしない）：
//! - ドキュメント\NEMU の Markdown（`memory/`）：日記・会話の記録・頭脳が自分で書く長期記憶。ほかの PC との同期も前のまま
//! - ここ：使う人が自分で言った好みと「覚えて」、経験、そこから計算する感情・関係性・習慣・行動意図。この PC の中だけ
//! - 「忘れて」と「忘れる」ボタンは、両方から消す。食い違ったときにどちらを使うかは `GUIDE` で頭脳に伝える
//!
//! 行動意図（`ActionIntent`）は出して持っておくだけで、体は動かさない。したこととして記録もしない。
//! 受け取り口は、イベント `persona-intent` とコマンド `persona_intent`（形は `app/src/action-intent.ts`）。

mod signals;

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use chrono::{DateTime, Local, NaiveDateTime, Timelike};
use nemu_experience::{
    decide_behavior, new_id, Act, ActionIntent, BackupJob, BodySignals, CheckedBackup, Command, Goal, IntentKind, Listed, Note, Personality,
    Room as Place, SessionKey, Store, View, DAY, SUPERSEDED,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Listener, Manager};

use crate::chat::early::When;
use crate::chat::Room;
use crate::memory::Owner;

/// 記憶の使い方の指示に足す文（`memory::instructions`）
pub const GUIDE: &str = "
- ときどき、話しかけられる前に「（内側）」で始まる知らせが届く。いまのあなたの気分・使う人との距離・思い出したことで、NEMU. のアプリが本当にあったことから作っている。読み上げたり「気分の値が」のように説明したりせず、ことばの選び方と反応ににじませる。性格と口調は、キャラ設定のまま変えない。
- 「（内側）」の「思い出したこと」が MEMORY.md と食い違うときは、日付の新しいほうを使い、MEMORY.md の古い行を memory_edit で直す。
- 「してみたいこと」は気持ちであって、まだしていない。したと言わない。";

/// 保守（時計・記憶の整理・バックアップ）の間隔
const UPKEEP: Duration = Duration::from_secs(10 * 60);
/// 記憶の整理の 1 回ごとに空ける間（待っている会話が、先に鍵を取れるように）
const BREATH: Duration = Duration::from_millis(5);
/// バックアップの検査中に記憶が消された・直されたとき、コピーを取り直す回数
const BACKUP_TRIES: u32 = 3;
/// 1 回の話しかけで増える経験の、数の上限（多めに見る）
const ONE_TURN: usize = 100;
/// 1 回に渡す記憶の数と長さ
const NOTES: usize = 4;
const NOTE_CHARS: usize = 100;
/// 設定画面の一覧の数
const LIST: usize = 200;
/// 話しかけずに待つと決めたときの、行動意図の長さ（ミリ秒）
const HOLD_BACK: i64 = 5 * 60_000;
/// 中核が 1 回に受け取る長さ（バイト）
const TEXT_BYTES: usize = 2000;

#[derive(Default)]
struct Engine {
    root: PathBuf,
    db: Option<Store>,
    /// 使えない理由（設定画面に出す）。チャットは記憶・人格なしで前と同じに動く
    error: Option<String>,
    turn: Option<Turn>,
    /// 最後に頭脳へ渡した文（キャラごと。会話の番号, 文）。同じ文はくり返し渡さない
    sent: [(u64, String); 2],
    intent: Option<ActionIntent>,
    life: Option<LifeNow>,
}

/// いまの話しかけについて決めたこと。`heard` で作り、次の話しかけまで使う
struct Turn {
    place: Place,
    /// 表示を確かめる相手（経験を記録した受付番号）
    request: String,
    hint: Option<String>,
    /// 手がかりのことばと、それで見つかった記憶
    terms: Vec<String>,
    notes: Vec<Note>,
    /// この話しかけの前に、いちばん新しかった経験と、話しかけた時刻（中核の時計）。あとから内緒と言われたら、これより新しいものを消す
    before: Option<String>,
    since: i64,
}

static ENGINE: Mutex<Option<Engine>> = Mutex::new(None);
/// バックアップ・復元・全消去を、同時に 1 つだけにする（検査中のコピーがあるまま、フォルダを消し始めないように）。
/// 鍵をかける順番：ここ → `ENGINE`
static COPYING: Mutex<()> = Mutex::new(());

fn copying() -> MutexGuard<'static, ()> {
    COPYING.lock().unwrap_or_else(|e| e.into_inner())
}

fn with<T>(work: impl FnOnce(&mut Engine) -> T) -> Option<T> {
    ENGINE.lock().unwrap_or_else(|e| e.into_inner()).as_mut().map(work)
}

/// 中核を使う仕事をする。使えない・失敗したときは None（チャットを止めない。本文は記録に書かない）
fn attempt<T>(work: impl FnOnce(&mut Engine, &mut Store) -> Result<T, String>) -> Option<T> {
    with(|e| {
        let mut db = e.db.take()?;
        let result = tick(&mut db).and_then(|_| work(e, &mut db));
        e.db = Some(db);
        result.map_err(|error| eprintln!("記憶・人格の処理ができなかった: {error}")).ok()
    })
    .flatten()
}

/// 設定画面から：失敗の理由を返す
fn demand<T>(work: impl FnOnce(&mut Engine, &mut Store) -> Result<T, String>) -> Result<T, String> {
    with(|e| {
        let mut db = e.db.take().ok_or_else(|| e.error.clone().unwrap_or_else(|| "記憶・人格を準備しているところだよ".into()))?;
        let result = tick(&mut db).and_then(|_| work(e, &mut db));
        e.db = Some(db);
        result
    })
    .unwrap_or_else(|| Err("記憶・人格を準備しているところだよ".into()))
}

/// 中核の時計を、PC の時計に合わせて進める
fn tick(db: &mut Store) -> Result<i64, String> {
    let now = Local::now();
    db.tick(now.timestamp_millis(), i64::from(now.num_seconds_from_midnight() / 60))
}

fn place(room: Room) -> Place {
    match room {
        Room::Nemu => Place::Nemu,
        Room::Nelka => Place::Nelka,
        Room::Group => Place::Group,
    }
}

fn command(db: &Store, place: Place, action: &str, text: &str, target: &str) -> Result<Command, String> {
    Ok(Command {
        request: new_id()?,
        room: place,
        epoch: db.epoch()?,
        action: action.into(),
        text: text.into(),
        target: target.into(),
        secret: false,
    })
}

// ---- 起動と保守 ----

/// 起動のときに 1 回呼ぶ。開くのと保守は別のスレッドでするので、起動を待たせない。
/// 置き場所はアプリのデータのフォルダ（鍵がこの Windows のユーザー専用なので、同期するドキュメント\NEMU には置かない）
pub fn init(app: &AppHandle) {
    let Ok(dir) = app.path().app_local_data_dir() else { return };
    let root = dir.join("persona-v2");
    // 箱庭の出来事は、箱庭がフロントエンドに出している知らせを聞くだけ（箱庭の側は何も変えない）
    let handle = app.clone();
    app.listen("life", move |_| {
        let handle = handle.clone();
        std::thread::spawn(move || life_changed(&handle));
    });
    std::thread::spawn(move || {
        *ENGINE.lock().unwrap_or_else(|e| e.into_inner()) = Some(open(root, false));
        with(|e| e.life = LifeNow::read());
        while !crate::tray::is_quitting() {
            upkeep();
            std::thread::sleep(UPKEEP);
        }
    });
}

/// 開けなかったときは空の記憶で始めず、理由を残して止めておく（元の記憶を上書きしないように。設定画面からバックアップに戻せる）
fn open(root: PathBuf, restore: bool) -> Engine {
    let (db, error) = match Store::open_durable(&root, restore) {
        Ok(db) => (Some(db), None),
        Err(e) => {
            eprintln!("記憶・人格を開けなかった: {e}");
            (None, Some(format!("記憶・人格を開けなかった（{e}）。会話はこれまでどおり使えます")))
        }
    };
    Engine { root, db, error, ..Engine::default() }
}

/// 記憶の整理（1 回に少しずつ）と、必要なときのバックアップ。整理は 1 回ごとに鍵を放し、会話を先に通す
fn upkeep() {
    for place in [Place::Nemu, Place::Nelka, Place::Group] {
        for _ in 0..8 {
            if attempt(|_, db| db.dream(place)).is_none_or(|done| done < 32) {
                break;
            }
            std::thread::sleep(BREATH);
        }
    }
    // 開けていないときは、開いたときに理由を残してある
    if with(|e| e.db.is_some()) != Some(true) {
        return;
    }
    if let Err(error) = back_up(|db| db.stage_due_backup(), BackupJob::verify) {
        eprintln!("記憶・人格のバックアップができなかった: {error}");
    }
}

/// バックアップを 1 つ取る（`stage` が None なら、いまは要らない）。鍵をかけるのは、コピーを取るときと公開するときだけ。
/// 全件の検査（`check`）は鍵の外でするので、そのあいだも会話や設定画面は待たない。
/// 検査中に記憶が消された・直されたら、古いコピーは捨てて取り直す
fn back_up(
    stage: impl Fn(&Store) -> Result<Option<BackupJob>, String>,
    mut check: impl FnMut(BackupJob) -> CheckedBackup,
) -> Result<(), String> {
    let _one = copying();
    for _ in 0..BACKUP_TRIES {
        let Some(job) = demand(|_, db| stage(db))? else { return Ok(()) };
        let checked = check(job);
        match demand(|_, db| db.publish_verified(checked)) {
            Err(e) if e == SUPERSEDED => continue,
            done => return done,
        }
    }
    Err("記憶が変わっている途中で、バックアップできなかったよ。少ししてから、もう一度試してね".into())
}

// ---- 箱庭 ----

/// 箱庭の状態のファイル（`life/`）のうち、ここで使うところ
#[derive(Clone, Deserialize)]
struct LifeNow {
    act: String,
    until: NaiveDateTime,
    #[serde(default)]
    main_sleep: bool,
    needs: Needs,
}

#[derive(Clone, Deserialize)]
struct Needs {
    hunger: f32,
    sleepy: f32,
    dev: f32,
}

impl LifeNow {
    fn read() -> Option<LifeNow> {
        #[derive(Deserialize)]
        struct Saved {
            state: LifeNow,
        }
        let text = std::fs::read_to_string(crate::folder::root().join("life").join("state.json")).ok()?;
        Some(serde_json::from_str::<Saved>(&text).ok()?.state)
    }

    fn body(&self) -> BodySignals {
        BodySignals { hunger: self.needs.hunger, sleepy: self.needs.sleepy, dev: self.needs.dev, asleep: self.act == "sleep" }
    }
}

/// 箱庭でしていることが `before` から `after` に替わったことを、経験の種類にする
fn life_events(before: &LifeNow, after: &LifeNow, now: NaiveDateTime) -> Vec<&'static str> {
    let mut out = Vec::new();
    if before.act == after.act {
        return out;
    }
    if before.act == "sleep" && before.main_sleep {
        out.push("woke");
    }
    if before.act == "dev" {
        out.push(if now < before.until { "dev_pause" } else { "dev_end" });
    }
    match after.act.as_str() {
        "dev" => out.push("choose_dev"),
        // 自分で選んだ過ごし方だけを数える（食事・睡眠・外出は選んだとは言えない）
        "shorts" | "gacha" | "fight" | "anime" | "laze" => out.push("other"),
        _ => {}
    }
    out
}

fn life_changed(app: &AppHandle) {
    let Some(after) = LifeNow::read() else { return };
    let emitted = attempt(|e, db| {
        let before = e.life.replace(after.clone());
        let events = before.map(|b| life_events(&b, &after, Local::now().naive_local())).unwrap_or_default();
        let now = db.time()?;
        if !events.is_empty() {
            let events: Vec<(i64, &str)> = events.into_iter().map(|kind| (now, kind)).collect();
            db.commit_life(r#"{"source":"life/state.json"}"#, &events, &[])?;
        }
        // 自分からの行動意図。個チャでの関係性は混ぜず、箱庭での暮らしだけから決める
        let person = db.person(Place::World)?;
        let key = db.switch(Place::Nemu)?;
        let goals = db.goals(&key)?;
        let view = db.snapshot(Place::Nemu)?;
        let idle = command(db, Place::Nemu, "clock", "", "")?;
        let behavior = decide_behavior(&idle, &view, &person, after.body(), &goals, db.behavior_revision()?);
        Ok(keep_intent(e, behavior.intent))
    });
    if let Some(Some(intent)) = emitted {
        let _ = app.emit("persona-intent", intent);
    }
}

/// 行動意図を持っておき、知らせる形にして返す。なければ、前のものを期限まで残す
fn keep_intent(e: &mut Engine, intent: Option<ActionIntent>) -> Option<serde_json::Value> {
    let intent = intent?;
    let out = serde_json::to_value(&intent).ok();
    e.intent = Some(intent);
    out
}

// ---- チャット ----

/// 使う人が部屋 `room` で話しかけた。経験を 1 回だけ記録し、この話しかけの方針と行動意図を決める
pub fn heard(app: &AppHandle, room: Room, text: &str, hush: crate::talk::Hush) {
    let emitted = attempt(|e, db| {
        // 「今の内緒ね」なら、すぐ前に言ったことを忘れる
        if let Some(last) = e.turn.take().filter(|t| hush.back && t.place == place(room)) {
            unsay(db, &last)?;
        }
        let body = LifeNow::read().map(|l| l.body()).unwrap_or_default();
        let (turn, intent) = listen(db, place(room), text, hush.secret, body)?;
        e.turn = Some(turn);
        Ok(keep_intent(e, intent))
    });
    if let Some(Some(intent)) = emitted {
        let _ = app.emit("persona-intent", intent);
    }
}

/// すぐ前の話しかけ `last` で増えた経験を消す。前からあるものは残す
fn unsay(db: &mut Store, last: &Turn) -> Result<(), String> {
    // 1 つ消すと、それをもとにしたものも消えるので、毎回いちばん新しいものから見る
    for _ in 0..ONE_TURN {
        let newest = db.listing(last.place, 1)?.pop().filter(|n| Some(&n.note.id) != last.before.as_ref() && n.note.at >= last.since);
        let Some(item) = newest else { break };
        let c = command(db, last.place, "forget", "", &item.note.id)?;
        db.apply(&c)?;
    }
    Ok(())
}

/// 使う人のことばを経験にする。`secret`（内緒の話の続き）なら、ことばに印がなくても何も覚えない
fn listen(db: &mut Store, place: Place, text: &str, secret: bool, body: BodySignals) -> Result<(Turn, Option<ActionIntent>), String> {
    let since = db.time()?;
    let before = db.listing(place, 1)?.pop().map(|n| n.note.id);
    let quiet = |request| Turn { place, request, hint: None, terms: Vec::new(), notes: Vec::new(), before: None, since: i64::MAX };
    let whole = command(db, place, "say", clip_bytes(text), "")?;
    // 内緒の話は、経験にも手がかりにもしない
    if secret || private(&whole, text) || text.trim().is_empty() {
        return Ok((quiet(whole.request), None));
    }
    let mut said = signals::read(text);
    // 受け取る経験がなければ、雑談として渡す（中核は何も覚えない）
    if said.is_empty() {
        said.push(whole.text);
    }
    let mut chosen: Option<(u8, Command, View)> = None;
    let mut hold = false;
    for line in &said {
        let c = command(db, place, "say", line, "")?;
        let view = db.apply(&c)?;
        hold |= signals::holds(line);
        let rank = match view.act {
            Act::OfferPair | Act::AskForLog | Act::Recall | Act::RecallPast | Act::FollowUp => 2,
            Act::Converse => 1,
            _ => 0,
        };
        if chosen.as_ref().is_none_or(|(best, ..)| rank > *best) {
            chosen = Some((rank, c, view));
        }
    }
    let (_, c, view) = chosen.ok_or("no turn")?;
    let key = db.switch(place)?;
    let (terms, notes) = recall(db, &key, text, &said)?;
    let ids: Vec<String> = notes.iter().map(|n| n.id.clone()).collect();
    db.observe(&key, &c.request, &ids, false)?;
    let person = db.person(place)?;
    let goals = db.goals(&key)?;
    let behavior = decide_behavior(&c, &view, &person, body, &goals, db.behavior_revision()?);
    let hint = if hold { Some(HOLD_HINT.to_string()) } else { hint(&view) };
    Ok((Turn { place, request: c.request, hint, terms, notes, before, since }, if hold { None } else { behavior.intent }))
}

/// 内緒の話か。中核の見分けに、会話の短期記憶と同じ見分け（ひらがななど）を足す
fn private(whole: &Command, text: &str) -> bool {
    whole.is_private() || crate::talk::secret(text)
}

/// 言われたこと `text` で思い出すこと。たったいま言ったこと（`said`）は「思い出した」と言わない
fn recall(db: &Store, key: &SessionKey, text: &str, said: &[String]) -> Result<(Vec<String>, Vec<Note>), String> {
    let terms = signals::terms(text);
    let mut notes = db.relevant(key, &terms, NOTES)?;
    notes.retain(|n| !said.iter().any(|s| s.ends_with(&n.text)));
    Ok((terms, notes))
}

/// まだ言い終わったと決まっていないことば `text` で、`listen` が思い出すはずのこと。何も覚えない
/// （中核が決める行為による方針は、覚えないと分からないので付かない。`chat/early.rs` が、あとで比べて足りなければ頼み直す）
fn foresee(db: &mut Store, place: Place, text: &str) -> Result<Turn, String> {
    let whole = command(db, place, "say", clip_bytes(text), "")?;
    let mut turn = Turn { place, request: String::new(), hint: None, terms: Vec::new(), notes: Vec::new(), before: None, since: i64::MAX };
    if private(&whole, text) || text.trim().is_empty() {
        return Ok(turn);
    }
    let mut said = signals::read(text);
    if said.is_empty() {
        said.push(whole.text);
    }
    let key = db.switch(place)?;
    (turn.terms, turn.notes) = recall(db, &key, text, &said)?;
    turn.hint = said.iter().any(|line| signals::holds(line)).then(|| HOLD_HINT.to_string());
    Ok(turn)
}

const HOLD_HINT: &str = "使う人の希望を優先する。引き止めず、頼まれるまで手を出さない";

/// 中核が決めた行為を、頭脳への方針の文にする（言い方は頭脳が決める）
fn hint(view: &View) -> Option<String> {
    Some(match view.act {
        Act::OfferPair => "前に、使う人と一緒に原因を調べてうまくいったことが何度かある。プログラムの話なら、また一緒に調べようかと一度だけ誘ってよい。押しつけない".into(),
        Act::AskForLog => "プログラムのテストの話なら、まず落ちたところのログを見せてもらう。一緒に調べた前提では話さない".into(),
        Act::Recall | Act::RecallPast => format!("使う人に聞かれたことの記録：{}", view.reply),
        Act::FollowUp => "使う人が前に「明日発表」と言っていて、今日がその日。ひとこと気にかける".into(),
        _ => return None,
    })
}

/// `owner` の頭脳に、部屋 `room` で話しかける前に渡す文。伝えることがないか、同じ会話（`conversation`）で前に渡したのと同じなら空。
/// `when` は、どのことばについて作るか
pub fn context(owner: Owner, room: Room, conversation: u64, fresh: bool, when: When) -> String {
    attempt(|e, db| {
        let place = place(room);
        let key = db.switch(place)?;
        let standing = if fresh { db.standing(&key, NOTES)? } else { Vec::new() };
        let ahead = when.ahead().map(|text| foresee(db, place, text)).transpose()?;
        let turn = ahead.as_ref().or(e.turn.as_ref()).filter(|t| t.place == place);
        let mut notes: Vec<&Note> = turn.map(|t| t.notes.iter().collect()).unwrap_or_default();
        for n in &standing {
            if notes.iter().all(|x| x.id != n.id) {
                notes.push(n);
            }
        }
        let now = db.time()?;
        let intent = e.intent.as_ref().filter(|i| i.trigger == "conversation" && i.current(place, db.epoch().unwrap_or(-1), i.revision, now));
        let text = inner_text(&db.person(place)?, &notes, turn.and_then(|t| t.hint.as_deref()), intent, now);
        let sent = &mut e.sent[owner as usize];
        if let Some(gone) = when.gone(&text, conversation, sent) {
            return Ok(gone);
        }
        if text.is_empty() || *sent == (conversation, text.clone()) {
            return Ok(String::new());
        }
        *sent = (conversation, text.clone());
        Ok(text)
    })
    .unwrap_or_default()
}

fn inner_text(p: &Personality, notes: &[&Note], hint: Option<&str>, intent: Option<&ActionIntent>, now: i64) -> String {
    let mut lines: Vec<String> = Vec::new();
    if let Some(mood) = mood_text(p) {
        lines.push(format!("- 気分：{mood}"));
    }
    let ties = ties_text(p);
    if !ties.is_empty() {
        lines.push(format!("- 使う人とのあいだ：{}", ties.join("。")));
    }
    if p.successes + p.failures >= 5 {
        lines.push(format!("- 自分のこと：{}", p.self_image()));
    }
    for n in notes {
        lines.push(format!("- 思い出したこと：{}に使う人が言った「{}」", date_of(n.at, now).format("%-m月%-d日"), clip(&n.text, NOTE_CHARS)));
    }
    // 「話を聞きたい」はいつものことなので、わざわざ伝えない（ふだんの会話に渡すものを増やさない）
    if let Some(intent) = intent.filter(|i| i.kind != IntentKind::Listen) {
        lines.push(format!("- してみたいこと：{}", intent.purpose));
    }
    if let Some(hint) = hint {
        lines.push(format!("- この話では：{hint}"));
    }
    if lines.is_empty() {
        return String::new();
    }
    format!("（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\n{}\n（内側ここまで）\n\n", lines.join("\n"))
}

fn mood_text(p: &Personality) -> Option<String> {
    let label = p.mood.label();
    if label != "平常" {
        let strong = p.mood.emotions.iter().copied().fold(0.0, f64::max) >= 0.5;
        return Some(format!("{label}{}", if strong { "が強い" } else { "が少しある" }));
    }
    match p.mood.pleasure {
        x if x >= 0.03 => Some("なんとなく機嫌がいい".into()),
        x if x <= -0.03 => Some("なんとなく沈んでいる".into()),
        _ => None,
    }
}

/// はじめの値から動いたところだけを、ことばにする（並びは `Personality::relationship`）
fn ties_text(p: &Personality) -> Vec<&'static str> {
    let first = Personality::default().relationship;
    const TIES: [(&str, &str); 8] = [
        ("前より信頼している", "信頼が少し揺らいでいる"),
        ("前より打ち解けた", "少し遠慮がある"),
        ("考え方に一目置いている", "考え方に少し疑問がある"),
        ("一緒にいて安心する", "少し身構えている"),
        ("踏みこまれたくない気持ちがある", "警戒がほどけてきた"),
        ("張り合いたい気持ちがある", "張り合う気はない"),
        ("距離をおいて、そっとしておく", "距離が近くなった"),
        ("冗談を言いやすい", "冗談は控える"),
    ];
    let step = 0.03;
    TIES.iter()
        .enumerate()
        .filter_map(|(i, (up, down))| match p.relationship[i] - first[i] {
            d if d >= step => Some(*up),
            d if d <= -step => Some(*down),
            _ => None,
        })
        .collect()
}

/// 返事が終わった（`reply` は返事の本文。失敗・中止なら None）。返事に出てきた記憶だけを「使った」と数える
pub fn replied(room: Room, reply: Option<&str>) {
    attempt(|e, db| {
        let Some(turn) = e.turn.as_mut().filter(|t| t.place == place(room)) else { return Ok(()) };
        let key = db.switch(turn.place)?;
        let request = turn.request.clone();
        let Some(reply) = reply else {
            let _ = db.not_rendered(&key, &request);
            return Ok(());
        };
        // 提案・引用・予定の声かけでなければ、確かめる表示はない
        let _ = db.displayed(&key, &request);
        let used: Vec<String> = turn
            .notes
            .iter()
            .filter(|n| turn.terms.iter().any(|t| n.text.contains(t.as_str()) && reply.contains(t.as_str())))
            .map(|n| n.id.clone())
            .collect();
        db.observe(&key, &request, &used, true)
    });
}

/// 気になっていることはあるが、いまは聞かずに待つと決めた。言わなかっただけで気持ちは残るので、行動意図（話を聞く）として出す。
/// したことではないので、経験には記録しない
pub fn hold_back(app: &AppHandle, room: Room) {
    let emitted = attempt(|e, db| {
        let room = place(room);
        if room != Place::Nemu {
            return Ok(None);
        }
        let person = db.person(room)?;
        let now = db.time()?;
        let intent = ActionIntent {
            version: 1,
            room,
            epoch: db.epoch()?,
            revision: db.behavior_revision()?,
            trigger: "autonomous",
            kind: IntentKind::Listen,
            purpose: "話を聞きたいが、いまは待つ",
            target: "user",
            intensity: 0.3,
            priority: 0.5,
            emotion: person.mood.label(),
            issued_ms: now,
            expires_ms: now.saturating_add(HOLD_BACK),
            reason: "いまは話しかけないほうがよいと判断",
            evidence: Vec::new(),
        };
        Ok(keep_intent(e, Some(intent)))
    });
    if let Some(Some(intent)) = emitted {
        let _ = app.emit("persona-intent", intent);
    }
}

/// 部屋 `room` での、いまの気分（診断用）
pub fn mood(room: Room) -> Option<&'static str> {
    attempt(|_, db| Ok(db.person(place(room))?.mood.label()))
}

/// 部屋 `room` で、頭脳に渡すほどの気分がないか（`will` が、ネムのふだんの気分を代わりに渡してよいか）
pub fn settled(room: Room) -> bool {
    attempt(|_, db| Ok(mood_text(&db.person(place(room))?).is_none())).unwrap_or(true)
}

/// 部屋 `room` での、いまの気分の名前と高ぶり（-1〜1）。声の話し方に使う
pub fn feeling(room: Room) -> Option<(&'static str, f64)> {
    attempt(|_, db| {
        let mood = db.person(place(room))?.mood;
        Ok((mood.label(), mood.activation))
    })
}

// ---- 記憶の道具（`memory/`）から ----

/// 頭脳の `memory_search` に足す、使う人が自分で言ったこと
pub fn search(owner: Owner, query: &str) -> Vec<String> {
    attempt(|_, db| {
        let key = db.switch(place(Room::with(owner)))?;
        let mut terms = signals::terms(query);
        terms.insert(0, query.chars().take(60).collect());
        let notes = db.relevant(&key, &terms, NOTES)?;
        let now = db.time()?;
        Ok(notes.iter().map(|n| format!("{} 使う人が言った：{}", date_of(n.at, now).format("%Y-%m-%d"), clip(&n.text, NOTE_CHARS))).collect())
    })
    .unwrap_or_default()
}

/// `query` をふくむ、使う人が言ったことを、`owner` との個チャとグループから消す。消したものを返す
pub fn forget(owner: Owner, query: &str) -> Vec<String> {
    let query = query.trim();
    if query.is_empty() {
        return Vec::new();
    }
    attempt(|e, db| {
        e.turn = None;
        let mut gone = Vec::new();
        for place in [place(Room::with(owner)), Place::Group] {
            for item in db.listing(place, usize::MAX >> 1)? {
                if is_words(&item.note.kind) && item.note.text.contains(query) {
                    let c = command(db, place, "forget", "", &item.note.id)?;
                    db.apply(&c)?;
                    gone.push(item.note.text);
                }
            }
        }
        Ok(gone)
    })
    .unwrap_or_default()
}

/// 記憶・人格を、バックアップごと全部消して、はじめの状態に戻す（設定画面の「全部消す」）
pub fn clear() -> Result<(), String> {
    let _one = copying();
    with(|e| {
        let root = e.root.clone();
        // 開いたままだと消せないので、先に閉じる
        *e = Engine { root: root.clone(), ..Engine::default() };
        let removed = match std::fs::remove_dir_all(&root) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!("記憶・人格を消せなかった: {error}")),
            _ => Ok(()),
        };
        *e = open(root, false);
        removed
    })
    .unwrap_or(Ok(()))
}

/// 使う人のことばそのものを残した種類か（経験の印ではなく）
fn is_words(kind: &str) -> bool {
    matches!(kind, "note" | "pref_like" | "pref_dislike" | "pref_past")
}

// ---- 設定画面 ----

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaView {
    available: bool,
    error: Option<String>,
    notes: Vec<NoteView>,
    state: Option<StateView>,
    intent: Option<serde_json::Value>,
}

#[derive(Serialize)]
pub struct NoteView {
    id: String,
    label: &'static str,
    text: String,
    /// UNIX 秒
    at: i64,
    pinned: bool,
    /// 新しい発言で置き換わった、前の好み
    past: bool,
    /// 文を直せる（使う人のことばそのもの）
    words: bool,
    /// 固定できる
    pinnable: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateView {
    mood: &'static str,
    emotions: Vec<(&'static str, f64)>,
    pleasure: f64,
    activation: f64,
    relationship: Vec<(&'static str, f64)>,
    skill: f64,
    successes: u32,
    failures: u32,
    habit: &'static str,
    self_image: &'static str,
    interest: f64,
    goals: Vec<Goal>,
    db_bytes: u64,
    backup_bytes: u64,
}

fn label(kind: &str) -> &'static str {
    match kind {
        "note" => "覚えてと言われた",
        "pref_like" | "pref_dislike" => "好み",
        "pref_past" => "前の好み",
        "praise" => "ほめられた・感謝された",
        "success" => "うまくいった",
        "failure" => "失敗した",
        "upset" | "threat" | "boundary" | "broken_promise" => "いやだったこと",
        "pause" | "alone" | "distance" | "no_humor" | "no_contest" => "使う人の希望",
        "plan" => "予定",
        "pair" | "participated" | "request" => "一緒に調べた",
        "correction" => "訂正した",
        "lesson" => "学んだこと",
        _ => "経験",
    }
}

fn note_view(item: Listed, now: i64) -> NoteView {
    let n = item.note;
    NoteView {
        label: label(&n.kind),
        at: date_of(n.at, now).timestamp(),
        pinned: n.pinned,
        past: item.past,
        words: is_words(&n.kind),
        pinnable: n.kind == "note",
        id: n.id,
        text: n.text,
    }
}

fn state_view(db: &mut Store, place: Place) -> Result<StateView, String> {
    const EMOTIONS: [&str; 8] = ["喜び", "怒り", "悲しみ", "不安", "驚き", "照れ", "達成感", "退屈"];
    const TIES: [&str; 8] = ["信頼", "親密さ", "尊敬", "安心感", "警戒心", "競争意識", "心理的距離", "冗談の通じやすさ"];
    let key = db.switch(place)?;
    let now = db.time()?;
    let p = db.person(place)?;
    let storage = db.storage(place)?;
    Ok(StateView {
        mood: p.mood.label(),
        emotions: EMOTIONS.into_iter().zip(p.mood.emotions).collect(),
        pleasure: p.mood.pleasure,
        activation: p.mood.activation,
        relationship: TIES.into_iter().zip(p.relationship).collect(),
        skill: p.skill(),
        successes: p.successes,
        failures: p.failures,
        habit: p.habit(now),
        self_image: p.self_image(),
        interest: db.person(Place::World)?.interest(now),
        goals: db.goals(&key)?,
        db_bytes: storage.db + storage.wal,
        backup_bytes: storage.backup,
    })
}

/// 設定画面の「記憶・人格」
#[tauri::command]
pub async fn persona_view(room: Room) -> Result<PersonaView, String> {
    blocking(move || {
        let view = demand(|e, db| {
            let now = db.time()?;
            let place = place(room);
            let notes = db.listing(place, LIST)?.into_iter().map(|n| note_view(n, now)).collect();
            let intent = e.intent.as_ref().filter(|i| i.room == place).and_then(|i| serde_json::to_value(i).ok());
            Ok(PersonaView { available: true, error: None, notes, state: Some(state_view(db, place)?), intent })
        });
        Ok(view.unwrap_or_else(|error| PersonaView { available: false, error: Some(error), notes: Vec::new(), state: None, intent: None }))
    })
    .await
}

/// いまの行動意図（期限内のものだけ）。将来、行動記録ファイルやアニメーションがここから受け取る
#[tauri::command]
pub async fn persona_intent() -> Option<serde_json::Value> {
    blocking(|| {
        demand(|e, db| {
            let (epoch, now) = (db.epoch()?, db.time()?);
            let intent = e.intent.as_ref().filter(|i| i.current(i.room, epoch, i.revision, now));
            Ok(intent.and_then(|i| serde_json::to_value(i).ok()))
        })
    })
    .await
    .ok()
    .flatten()
}

/// 使う人のことばの記憶を直す。新しい文を残せたのを確かめてから、前のものを消す
#[tauri::command]
pub async fn persona_edit(room: Room, id: String, text: String) -> Result<(), String> {
    blocking(move || {
        let old = demand(|_, db| edit(db, place(room), &id, &text))?;
        // 書き足しただけなら、前のことばは新しい文にも入っている。消すと、直した文まで消えてしまう
        if !text.contains(&old) {
            forget_words(room, &old);
        }
        Ok(())
    })
    .await
}

fn edit(db: &mut Store, place: Place, id: &str, text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("文が空っぽだよ".into());
    }
    let find = |db: &Store| -> Result<Vec<Listed>, String> { db.listing(place, usize::MAX >> 1) };
    let before = find(db)?;
    let old = before.iter().find(|n| n.note.id == id && is_words(&n.note.kind)).ok_or("その記憶は、もうなかったよ")?.note.clone();
    if old.text == text {
        return Ok(String::new());
    }
    // 好みの文なら好みとして、そうでなければ「覚えて」として残す
    let liking = signals::read(text).into_iter().find(|s| s.ends_with("好き") || s.ends_with("苦手"));
    for line in liking.into_iter().chain([format!("覚えて：{text}")]) {
        let c = command(db, place, "say", &line, "")?;
        db.apply(&c)?;
        if find(db)?.iter().any(|n| before.iter().all(|b| b.note.id != n.note.id)) {
            let c = command(db, place, "forget", "", id)?;
            db.apply(&c)?;
            return Ok(old.text);
        }
    }
    Err("その文は覚えられなかったので、前のまま残したよ".into())
}

/// 記憶・経験を 1 つ消す。そこから作った判断も消え、感情や関係性は残りの経験から計算し直す
#[tauri::command]
pub async fn persona_forget(room: Room, id: String) -> Result<(), String> {
    blocking(move || {
        let text = demand(|e, db| {
            e.turn = None;
            let place = place(room);
            let item = db.listing(place, usize::MAX >> 1)?.into_iter().find(|n| n.note.id == id).ok_or("その記憶は、もうなかったよ")?;
            let c = command(db, place, "forget", "", &id)?;
            db.apply(&c)?;
            Ok(if is_words(&item.note.kind) { item.note.text } else { String::new() })
        })?;
        forget_words(room, &text);
        Ok(())
    })
    .await
}

/// 消したことばを、Markdown の記憶と、頭脳の会話の流れからも消す（片方にだけ残って食い違わないように）
fn forget_words(room: Room, text: &str) {
    // 短すぎることばは、関係のない行まで消してしまうので、ここの記憶だけから消す
    if text.chars().count() < 4 {
        return;
    }
    let owners = room.partner().map_or(Owner::ALL.to_vec(), |o| vec![o]);
    for owner in owners {
        crate::memory::forget_words(owner, text);
    }
}

#[tauri::command]
pub async fn persona_pin(room: Room, id: String, pinned: bool) -> Result<(), String> {
    blocking(move || {
        demand(|_, db| {
            let c = command(db, place(room), if pinned { "pin" } else { "unpin" }, "", &id)?;
            db.apply(&c).map(|_| ())
        })
    })
    .await
}

#[tauri::command]
pub async fn persona_backup() -> Result<(), String> {
    blocking(|| back_up(|db| db.stage_backup().map(Some), BackupJob::verify)).await
}

/// 最後のバックアップに戻す。検査に通らなければ、いまの記憶のまま変えない
#[tauri::command]
pub async fn persona_restore() -> Result<(), String> {
    blocking(|| {
        let _one = copying();
        with(|e| {
            let root = e.root.clone();
            *e = Engine { root: root.clone(), ..Engine::default() };
            let restored = open(root.clone(), true);
            let failed = restored.error.clone();
            *e = if failed.is_some() { open(root, false) } else { restored };
            failed.map_or(Ok(()), |_| Err("使えるバックアップがなかったので、戻していないよ（記憶を消したあとは、その前のバックアップには戻せません）".into()))
        })
        .unwrap_or_else(|| Err("記憶・人格を準備しているところだよ".into()))
    })
    .await
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())?
}

// ---- 文 ----

/// 中核の時計の時刻を、PC の日時にする
fn date_of(at: i64, now: i64) -> DateTime<Local> {
    Local::now() - chrono::Duration::milliseconds((now - at).clamp(0, 36525 * DAY))
}

fn clip(text: &str, max: usize) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    line.chars().take(max).collect::<String>() + "…"
}

fn clip_bytes(text: &str) -> &str {
    let mut end = text.len().min(TEXT_BYTES);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

#[cfg(test)]
mod tests;
