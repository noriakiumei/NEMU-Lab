//! AI に任せた作業（頼みごと）と、頭の「！」の知らせを、NEMU. を終了しても残す（外部監査の 差1・⑫）。
//!
//! - 任せた作業は 1 件ずつ、NEMU. 専用フォルダの `tasks.json` に残す（頼んだ文・頭脳・状態・最後にしたこと・結果）
//! - 作業中のまま NEMU. が終わったら、次の起動で「途中で終わった」にして「！」で知らせ、クリックされたら続けるかを聞く。
//!   聞かずには続けない（送信や購入がもう済んでいたら二重になるため。こうのすけの選んだ形）
//! - 「！」は 1 枠ではなく、残る順番待ち（キュー）。読まないうちに終了しても、次の起動でまた出る。クリックごとに古いものから 1 件話す
//! - 自分から話しかける雑談は、知らせとは分けて「候補」として持つ（`Notice::chat`、V2.1）。1 人 1 件までで、見せる直前に
//!   いまの会話と合うかを見直し（`talk/`）、合わなければ捨てる。言うのを待っているあいだは「！」に数えない。起動し直したら捨てる
//! - チャットの画面の上に、終わっていない作業と、止める・続ける・AI に戻す・自分でやるのボタンを出す（`app/src/tasks.ts`）

mod store;

use std::sync::atomic::{AtomicUsize, Ordering};

use store::{edit_book, read_book};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

use crate::chat::Room;
use crate::cli::{Brain, Setup};
use crate::messages::{send_to_body, BodyCommand};
use crate::talk::judge::{Candidate, Verdict};

/// 残しておく作業の数（古いものから消す）
const KEEP: usize = 30;
/// 続けるときに AI に渡す、前の答えの長さ
const SAID: usize = 6000;
/// 読んでいない「！」がこれだけたまったら、ルーティンは足さない（席を外しているあいだに、見回りの知らせが積もらないように）
pub const NOTICE_LIMIT: usize = 3;

/// 作業の状態
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskState {
    /// AI が操作している
    Working,
    /// できた
    Done,
    /// うまくいかなかった（エラー・時間切れ）
    Trouble,
    /// AI が答えを返したが、頼まれたことが全部できたかを書かなかった（#373。できたとはみなさない）
    Unconfirmed,
    /// 1 回しかできない操作の手前などで、使う人の判断を待って止めた
    NeedsAnswer,
    /// 使う人が止めた
    Stopped,
    /// 使う人が引き取った（作業中の画面を押した・「自分でやる」）
    TakenOver,
    /// 作業中に NEMU. が終わった（落ちた・終了した）
    Interrupted,
}

/// 会話から独立して進める依頼の条件と、受け取った順の追加指示。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Session {
    pub brief: String,
    pub updates: Vec<String>,
    /// この作業がやり直しになる前の作業の番号。「できた」になったら、その失敗の知らせを閉じる（#579）
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retry_of: Vec<u64>,
    /// 作業する、使う人のフォルダ。なければ NEMU. の作業フォルダ。続けるときも、始める前に使う人に聞く
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<std::path::PathBuf>,
    /// Claude のプロジェクトに送るだけの作業なら、その 1 通（`projects.rs`）。始める前に、かならず使う人に聞く
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub send: Option<crate::projects::Message>,
}

impl Session {
    pub fn prompt(&self, ask: &str, delivered: usize) -> String {
        // 送る文は、使う人が見たものだけ。頼みの原文や追加指示は混ぜない
        if let Some(message) = &self.send {
            return message.prompt();
        }
        format!("依頼原文：{ask}\n引き継いだ条件：{}\n追加指示（後の指示を優先）：\n{}\n各工程の区切り・外部への変更の直前・完了前に task_checkpoint を呼び、追加指示を反映する。",
            self.brief, self.updates[..delivered.min(self.updates.len())].join("\n"))
    }
}

/// 任せた作業 1 件
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: u64,
    /// 頼まれたこと
    pub ask: String,
    pub brain: Brain,
    #[serde(default)]
    setup: Option<Setup>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session: Option<Session>,
    pub state: TaskState,
    /// 始めた・変わったとき（UNIX 秒）
    pub started: u64,
    pub updated: u64,
    /// 最後にした操作（続けるときに AI に渡す）
    #[serde(default)]
    pub last_step: String,
    /// AI の答え・エラー
    #[serde(default)]
    pub result: String,
    /// チャットの画面の一覧から消した
    #[serde(default)]
    pub closed: bool,
}

impl Task {
    /// 使う人のフォルダの中で進める作業か
    pub fn in_folder(&self) -> bool {
        self.session.as_ref().is_some_and(|s| s.folder.is_some())
    }

    pub fn session_prompt(&self, delivered: usize) -> String {
        self.session.as_ref().map_or_else(|| self.ask.clone(), |s| s.prompt(&self.ask, delivered))
    }
}

/// 頭の「！」の知らせ 1 件
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    /// クリックされたら話すこと
    pub text: String,
    /// 途中で終わった作業の知らせなら、その作業（クリックされたら続けるかを聞く）
    #[serde(default)]
    pub resume: Option<u64>,
    /// もうチャットの記録にある（クリックされても記録には足さない。`notify_in_chat`）
    #[serde(default)]
    pub in_chat: bool,
    /// 足したとき（UNIX 秒。前の版の知らせは 0）
    #[serde(default)]
    pub at: u64,
    /// 自分から話しかける雑談の候補。None なら、かならず届ける知らせ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<Candidate>,
}

impl Notice {
    /// 話すことば。前の日からの知らせは、いつのものかを添える（「今日」「15 時から」を、読んだ日のことと取り違えないように）
    pub fn spoken(&self, now: chrono::DateTime<chrono::Local>) -> String {
        use chrono::TimeZone;
        let at = i64::try_from(self.at).ok().filter(|t| *t > 0).and_then(|t| now.timezone().timestamp_opt(t, 0).single());
        match at {
            Some(at) if self.chat.is_none() && self.resume.is_none() && !self.in_chat && at.date_naive() < now.date_naive() => {
                format!("（{} の知らせ）{}", at.format("%-m/%-d %H:%M"), self.text)
            }
            _ => self.text.clone(),
        }
    }

    pub(crate) fn new(text: String, resume: Option<u64>, in_chat: bool) -> Notice {
        Notice { text, resume, in_chat, at: now(), chat: None }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Book {
    next_id: u64,
    tasks: Vec<Task>,
    pub(crate) notices: Vec<Notice>,
    /// 操作している途中に忘れたことば。その作業が終わったら、作業の記録ごと消す（落ちても次の起動で消す）
    #[serde(default)]
    forget_later: Vec<String>,
    /// いま AI が操作している作業
    #[serde(skip)]
    current: Option<u64>,
    #[serde(skip)]
    accepting_updates: bool,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 起動したときに呼ぶ：作業中のまま終わった作業を「途中で終わった」にし、知らせが残っていれば「！」を出す
pub fn start(app: &AppHandle) {
    edit_book(|book| {
        restart(book);
        let words = std::mem::take(&mut book.forget_later);
        if !words.is_empty() {
            forget_in(book, &words);
        }
    });
    if unread() > 0 {
        show_count(app);
    }
}

/// 作業中の作業を「途中で終わった」にして、続けるかを聞く知らせを足す。知らせの数を返す
fn mark_interrupted(book: &mut Book) -> usize {
    let at = now();
    for task in book.tasks.iter_mut().filter(|t| t.state == TaskState::Working) {
        task.state = TaskState::Interrupted;
        task.updated = at;
        let text = format!("前に頼まれた「{}」が、途中で止まったままだよ。続ける？", clip(&task.ask, 40));
        book.notices.push(Notice::new(text, Some(task.id), false));
    }
    book.notices.len()
}

/// 任せた作業を記録し、番号を返す
pub fn begin(app: &AppHandle, ask: &str, brain: Brain, setup: Setup, session: Option<Session>) -> u64 {
    let id = edit_book(|book| {
        book.next_id += 1;
        let id = book.next_id;
        let at = now();
        book.accepting_updates = session.is_some();
        book.tasks.push(Task {
            session,
            id,
            ask: ask.to_string(),
            brain,
            setup: Some(setup),
            state: TaskState::Working,
            started: at,
            updated: at,
            last_step: String::new(),
            result: String::new(),
            closed: false,
        });
        let extra = book.tasks.len().saturating_sub(KEEP);
        book.tasks.drain(..extra);
        book.current = Some(id);
        id
    });
    changed(app);
    id
}

#[derive(Clone, Copy)]
pub enum Delivery {
    Checkpoint,
    Finishing,
    Aborted,
}

impl Book {
    fn active_task_mut(&mut self, id: u64) -> Result<&mut Task, String> {
        if self.current != Some(id) {
            let asking = self.tasks.iter().any(|t| t.id == id && waits(t));
            return Err(if asking {
                format!("作業 #{id} は、使う人の答えを待って止まっている。質問への答えを聞いていれば、action を answer にして伝えると、続きから始まる")
            } else {
                format!("作業 #{id} は実行中ではない")
            });
        }
        self.tasks.iter_mut().find(|t| t.id == id).ok_or_else(|| "作業が見つからない".into())
    }

    fn revise(&mut self, id: u64, instruction: &str) -> Result<(), String> {
        let open = self.accepting_updates;
        let task = self.active_task_mut(id)?;
        if !open || instruction.trim().is_empty() {
            return Err("追加指示を受け付けられない".into());
        }
        let session = task.session.as_mut().ok_or("この作業は追加指示を受け付けない")?;
        if session.send.is_some() {
            return Err("プロジェクトに送る文は、確認のあとで変えられない。止めてから、もう一度送る".into());
        }
        session.updates.push(instruction.trim().to_string());
        task.updated = now();
        Ok(())
    }

    // 終了時の未配達確認と受付終了を同じロック内で行う。
    fn take_updates(&mut self, id: u64, seen: &mut usize, delivery: Delivery) -> Option<String> {
        let session = self.active_task_mut(id).ok()?.session.as_ref()?;
        let updates = session.updates.get(*seen..)?;
        let pending = (!updates.is_empty()).then(|| updates.join("\n"));
        *seen = session.updates.len();
        if matches!(delivery, Delivery::Aborted) || (matches!(delivery, Delivery::Finishing) && pending.is_none()) {
            self.accepting_updates = false;
        }
        pending
    }
}

pub fn revise(id: u64, instruction: &str) -> Result<(), String> {
    edit_book(|book| book.revise(id, instruction))
}

pub fn take_updates(id: u64, seen: &mut usize, delivery: Delivery) -> Option<String> {
    store::take_updates(id, seen, delivery)
}

pub fn progress(app: &AppHandle, text: &str) {
    step(text);
    changed(app);
}

/// いま操作している作業の、最後にした操作を残す（続けるときに AI に渡す）
pub fn step(text: &str) {
    edit_book(|book| {
        let Some(id) = book.current else { return };
        if let Some(task) = book.tasks.iter_mut().find(|t| t.id == id) {
            task.last_step = clip(text, 200);
            task.updated = now();
        }
    });
}

/// 作業が終わった。操作している途中に忘れてと言われていたら、その作業の記録を消して true を返す
/// （呼んだ側は、答えを「！」やチャットの記録に残さない）
pub fn finish(app: &AppHandle, id: u64, state: TaskState, result: &str) -> bool {
    let forgotten = edit_book(|book| {
        if book.current == Some(id) {
            book.current = None;
        }
        if let Some(task) = book.tasks.iter_mut().find(|t| t.id == id) {
            task.state = state;
            task.result = if task.session.is_some() { result.to_string() } else { clip(result, 400) };
            task.updated = now();
        }
        if state == TaskState::Done {
            close_retried(book, id);
        }
        let words = std::mem::take(&mut book.forget_later);
        let had = book.tasks.iter().any(|t| t.id == id);
        let removed = !words.is_empty() && forget_in(book, &words).0;
        (had && !book.tasks.iter().any(|t| t.id == id), removed)
    });
    let (forgotten, removed) = forgotten;
    if removed {
        show_count(app);
    }
    changed(app);
    forgotten
}

/// やり直しが「できた」になったので、元の作業のうち、うまくいかなかった・止めたものを一覧から閉じる（#579）。
/// 元の作業もやり直しだったときは、その元もたどる。「確認待ち」は人の答えを待っているので閉じない
fn close_retried(book: &mut Book, id: u64) {
    let mut queue = vec![id];
    let mut seen = std::collections::HashSet::new();
    while let Some(id) = queue.pop() {
        if !seen.insert(id) {
            continue;
        }
        let Some(task) = book.tasks.iter_mut().find(|t| t.id == id) else { continue };
        if matches!(task.state, TaskState::Trouble | TaskState::Stopped | TaskState::Unconfirmed | TaskState::Interrupted) {
            task.closed = true;
            book.notices.retain(|n| n.resume != Some(id));
        }
        if let Some(session) = &task.session {
            queue.extend(&session.retry_of);
        }
    }
}

/// 「！」の知らせを足す
pub fn notify(app: &AppHandle, text: &str) {
    edit_book(|book| {
        book.notices.push(Notice::new(text.to_string(), None, false));
    });
    show_count(app);
}

/// 「！」の知らせを足す。ことばはもうチャットの記録にあるので、クリックされたら話すだけにする（#373）
pub fn notify_in_chat(app: &AppHandle, text: &str) {
    edit_book(|book| {
        book.notices.push(Notice::new(text.to_string(), None, true));
    });
    show_count(app);
}

/// 読んでいない「！」の数。待っている雑談と、いまデスクトップにいない子の雑談は数えない
pub fn unread() -> usize {
    let here = Room::with(crate::memory::active());
    let ready = |c: &Candidate, text: &str| c.room == here && crate::talk::judge(c, text, "見直し") == Verdict::Deliver;
    read_book(|book| book.notices.iter().filter(|n| n.chat.as_ref().is_none_or(|c| ready(c, &n.text))).count())
}

/// かならず届ける知らせのうち、読んでいないものの数
pub fn unread_notices() -> usize {
    read_book(|book| book.notices.iter().filter(|n| n.chat.is_none()).count())
}

/// 最後に体へ伝えた「！」の数
static SHOWN: AtomicUsize = AtomicUsize::new(0);

/// 体に、読んでいない「！」の数を伝える（0 なら「！」を消す。2 以上なら右上に赤丸の件数を出す。#418）
fn show_count(app: &AppHandle) {
    let count = unread();
    SHOWN.store(count, Ordering::SeqCst);
    send_to_body(app, BodyCommand::Notice { count });
}

// ---- 自分から話しかける雑談（V2.1） ----

/// 部屋 `room` で言うのを待っている雑談
pub fn chat_candidate(room: Room) -> Option<Candidate> {
    read_book(|book| book.notices.iter().filter_map(|n| n.chat.clone()).find(|c| c.room == room))
}

/// 通知で見せたが、まだ会話に出ていない雑談（候補, 本文）
pub fn toasted(room: Room) -> Option<(Candidate, String)> {
    read_book(|book| book.notices.iter().find_map(|n| n.chat.clone().filter(|c| c.room == room && c.shown).map(|c| (c, n.text.clone()))))
}

/// 雑談の候補を見直して、言ってよければ持っておく。前の候補は入れかえる（1 人 1 件まで）。
/// 捨てたときは、前の候補も残さない
pub fn propose(app: &AppHandle, candidate: Candidate, text: &str) -> Verdict {
    let verdict = edit_book(|book| propose_in(book, candidate, text, |c, t| crate::talk::judge(c, t, "できたとき")));
    show_count(app);
    verdict
}

/// 起動したとき。前に起動していたときの雑談は、いまの話と合わないので捨てる。知らせと、途中で終わった作業は残す
pub(crate) fn restart(book: &mut Book) {
    book.notices.retain(|n| n.chat.is_none());
    mark_interrupted(book);
}

pub(crate) fn propose_in(book: &mut Book, candidate: Candidate, text: &str, judge: impl FnOnce(&Candidate, &str) -> Verdict) -> Verdict {
    let verdict = judge(&candidate, text);
    book.notices.retain(|n| n.chat.as_ref().is_none_or(|c| c.room != candidate.room));
    if keeps(verdict) {
        book.notices.push(Notice { chat: Some(candidate), ..Notice::new(text.to_string(), None, false) });
    }
    verdict
}

/// まだデスクトップ通知に出していない、言ってよい雑談（部屋, 本文）。取り出したものは、見せたことにする
pub fn take_toast() -> Option<(Room, String)> {
    let here = Room::with(crate::memory::active());
    let ready = |n: &Notice| {
        n.chat.as_ref().is_some_and(|c| !c.shown && c.room == here && crate::talk::judge(c, &n.text, "通知の直前") == Verdict::Deliver)
    };
    // 出すものがないときは、ファイルを書かない
    if !read_book(|book| book.notices.iter().any(ready)) {
        return None;
    }
    edit_book(|book| {
        let n = book.notices.iter_mut().find(|n| ready(n))?;
        let c = n.chat.as_mut()?;
        c.shown = true;
        Some((c.room, n.text.clone()))
    })
}

/// 会話が進んだ・時間がたったので、雑談の候補を見直す。合わなくなったものは捨て、「！」の数をそろえる
pub fn refresh(app: &AppHandle) {
    let judge = |c: &Candidate, text: &str| crate::talk::judge(c, text, "見直し");
    // 捨てるものがないときは、ファイルを書かない
    if read_book(|book| book.notices.iter().any(|n| n.chat.as_ref().is_some_and(|c| !keeps(judge(c, &n.text))))) {
        edit_book(|book| drop_stale(book, judge));
    }
    if unread() != SHOWN.load(Ordering::SeqCst) {
        show_count(app);
    }
}

/// 雑談の候補を全部捨てる（記録を消したとき）
pub fn drop_chat(app: &AppHandle) {
    edit_book(|book| book.notices.retain(|n| n.chat.is_none()));
    show_count(app);
}

/// 言うか、待って持っておく
fn keeps(verdict: Verdict) -> bool {
    matches!(verdict, Verdict::Deliver | Verdict::Defer)
}

pub(crate) fn drop_stale(book: &mut Book, mut judge: impl FnMut(&Candidate, &str) -> Verdict) {
    book.notices.retain(|n| n.chat.as_ref().is_none_or(|c| keeps(judge(c, &n.text))));
}

/// クリックで話す「！」を取り出す（#418）。ふつうの知らせ（作業が終わった・ルーティン）は 1 回で全部。
/// ふつうの知らせがなければ、途中で終わった作業の知らせを 1 件だけ（続けるかを確認カードで 1 件ずつ聞くため）。
/// 雑談は、ここでもう一度いまの会話に照らし、言ってよいものだけを取り出す（`talk::commit` が、言ったことの記録も同時にする）
pub fn take_notices(app: &AppHandle) -> Vec<Notice> {
    let here = Room::with(crate::memory::active());
    let taken = edit_book(|book| {
        take_in(book, |c, t| {
            // いまデスクトップにいない子のことばは、その子がいるときまで待つ
            if c.room == here { crate::talk::commit(c, t) } else { Verdict::Defer }
        })
    });
    // 雑談を捨てただけのときも、「！」の数をそろえる
    if !taken.is_empty() || unread() != SHOWN.load(Ordering::SeqCst) {
        show_count(app);
    }
    taken
}

pub(crate) fn take_in(book: &mut Book, mut commit: impl FnMut(&Candidate, &str) -> Verdict) -> Vec<Notice> {
    let mut plain = Vec::new();
    let mut left = Vec::new();
    for n in book.notices.drain(..) {
        match &n.chat {
            _ if n.resume.is_some() => left.push(n),
            None => plain.push(n),
            Some(c) => match commit(c, &n.text) {
                Verdict::Deliver => plain.push(n),
                Verdict::Defer => left.push(n),
                Verdict::Discard | Verdict::Silent => {}
            },
        }
    }
    book.notices = left;
    if plain.is_empty() {
        if let Some(i) = book.notices.iter().position(|n| n.resume.is_some()) {
            plain.push(book.notices.remove(i));
        }
    }
    plain
}

/// 忘れたことばが入っている作業の記録と「！」の知らせを消す（外部監査⑬。`memory/` の `forget_matching` と
/// `chat/` の `forgot` から呼ぶ）。いま AI が操作している作業は、続きの記録に使うので、終わってから消す（`finish`）
pub fn forget(app: &AppHandle, words: &[String]) {
    let (removed, _) = edit_book(|book| forget_in(book, words));
    if !removed {
        return;
    }
    show_count(app);
    changed(app);
}

/// 消したものがあったかと、残った知らせの数
fn forget_in(book: &mut Book, words: &[String]) -> (bool, usize) {
    let has = |text: &str| words.iter().any(|w| !w.is_empty() && text.contains(w.as_str()));
    let matches = |task: &Task| has(&task.ask) || has(&task.last_step) || has(&task.result)
        || task.session.as_ref().is_some_and(|s| has(&s.brief) || s.folder.as_ref().is_some_and(|f| has(&f.to_string_lossy())) || s.updates.iter().any(|u| has(u))
            || s.send.as_ref().is_some_and(|m| has(&m.name) || has(&m.text)));
    let current = book.current;
    if let Some(task) = book.tasks.iter().find(|t| Some(t.id) == current) {
        if matches(task) {
            book.forget_later.extend(words.iter().cloned());
        }
    }
    let before = (book.tasks.len(), book.notices.len());
    book.tasks
        .retain(|t| Some(t.id) == current || !matches(t));
    let kept: Vec<u64> = book.tasks.iter().map(|t| t.id).collect();
    book.notices
        .retain(|n| !has(&n.text) && n.resume.is_none_or(|id| kept.contains(&id)));
    let removed = before != (book.tasks.len(), book.notices.len());
    (removed, book.notices.len())
}

/// 作業 1 件
pub fn get(id: u64) -> Option<Task> {
    read_book(|book| book.tasks.iter().find(|t| t.id == id).cloned())
}

/// 作業の状態を変える（自分でやる・一覧から消す）
fn update(app: &AppHandle, id: u64, f: impl FnOnce(&mut Task)) -> Result<(), String> {
    edit_book(|book| {
        let task = book.tasks.iter_mut().find(|t| t.id == id).ok_or("その作業は見つからない")?;
        f(task);
        task.updated = now();
        // 続けるかを聞く知らせが残っていれば、もう聞かない
        book.notices.retain(|n| n.resume != Some(id));
        Ok::<(), String>(())
    })?;
    show_count(app);
    changed(app);
    Ok(())
}

/// チャットの画面に、作業の一覧が変わったと知らせる
fn changed(app: &AppHandle) {
    let _ = app.emit_to("settings", "tasks-changed", ());
}

/// 続けるときに AI に渡す頼みごと
pub fn resume_prompt(task: &Task) -> String {
    let last = if task.last_step.is_empty() { "まだ何もしていない".to_string() } else { task.last_step.clone() };
    // 前の答え（質問・調べたこと・案）がないと、同じことを調べ直し、同じことを聞き直す
    let said = if task.result.trim().is_empty() { String::new() } else { format!("前回の答え（あなたが書いたもの）：\n{}\n（前回の答えここまで）\n", clip(&task.result, SAID)) };
    format!(
        "前に頼まれた作業の続き。前回は途中で止まった（最後にしたこと：{last}）。{said}\
         最初に list_windows と read_screen で画面を読み直し、もう済んでいること（送信・購入・投稿など）はくり返さず、続きからやる。\
         済んでいるか分からない取り消せない操作は、やらずに答えでそう伝える。\n頼みごと：{}",
        task.ask
    )
}

fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

/// 作業の状態を、頭脳に伝えることばで
pub fn state_word(state: &TaskState) -> &'static str {
    match state {
        TaskState::Working => "作業中",
        TaskState::Done => "できた",
        TaskState::Trouble => "うまくいかなかった",
        TaskState::Unconfirmed => "終わったが、できたか分からない",
        TaskState::NeedsAnswer => "使う人の判断待ちで止めた",
        TaskState::Stopped => "使う人が止めた",
        TaskState::TakenOver => "使う人が引き取った",
        TaskState::Interrupted => "途中で止まった（NEMU. が終わったため）",
    }
}

/// 最近の作業のいまの状態（新しい順に `limit` 件、1 件 1 行）。ルーティンのひとことで、終わった作業を「途中」と言わないように渡す（#392）
pub fn recent_states(limit: usize) -> Vec<String> {
    read_book(|book| {
        book.tasks
            .iter()
            .rev()
            .take(limit)
            .map(|t| format!("#{} {}：{}", t.id, state_word(&t.state), clip(&t.ask, 40)))
            .collect()
    })
}

/// 使う人が作業の進み具合を聞いているときに、頼みの前に添える、いまの状態。聞いていないか、作業がなければ空
pub fn for_chat(request: Option<&str>) -> String {
    if !request.is_some_and(crate::talk::words::asks_progress) {
        return String::new();
    }
    let open: Vec<String> = tasks_list().iter().map(|t| format!("#{} {}：{}", t.id, state_word(&t.state), clip(&t.ask, 40))).collect();
    states_note(&open)
}

fn states_note(states: &[String]) -> String {
    if states.is_empty() {
        return String::new();
    }
    format!(
        "（NEMU. のアプリの記録：任せた作業のいまの状態。新しい順。作業のことを聞かれていれば、前に自分が言った状態ではなく、これで答える。ほかの話なら触れない。使う人のことばではない）\n{}\n\n",
        states.join("\n")
    )
}

/// チャットの画面に出す作業（閉じていないもの、新しい順に 5 件まで）
#[tauri::command]
pub fn tasks_list() -> Vec<Task> {
    read_book(|book| book.tasks.iter().rev().filter(|t| !t.closed).take(5).cloned().collect())
}

fn keep_last_step(book: &mut Book, id: u64, last: &str) {
    if let Some(task) = book.tasks.iter_mut().find(|t| t.id == id && t.last_step.is_empty()) {
        task.last_step = last.to_string();
    }
}

/// 使う人の答えを待っている作業があるか
pub fn waiting_answer() -> bool {
    read_book(|book| book.tasks.iter().any(waits))
}

/// 使う人の答えを待って止まっているか
fn waits(task: &Task) -> bool {
    !task.closed && task.state == TaskState::NeedsAnswer
}

/// 使う人の答えを足した、続きの条件。`folder` は、作業する場所を変えるときだけ
fn answered(task: &Task, text: &str, folder: Option<std::path::PathBuf>) -> Result<Session, String> {
    if !waits(task) {
        return Err(format!("作業 #{} は、答えを待っていない", task.id));
    }
    let text = text.trim();
    if text.is_empty() {
        return Err("答えを書いてね".into());
    }
    let mut session = task.session.clone().unwrap_or_default();
    // 質問は、続きの作業が答えを残せずに止まっても（フォルダの確認で断ったなど）、次に渡せるように条件に入れておく
    if !task.result.trim().is_empty() {
        session.updates.push(format!("前回の答え（あなたが書いたもの）：\n{}\n（前回の答えここまで）", clip(&task.result, SAID)));
    }
    session.updates.push(format!("前回の答えで確かめたかったことへの、使う人の答え：「{text}」。答えの出たことは聞き直さず、続きを進める。"));
    // フォルダを使ってよいかは、続きでも始める前にまた聞く（決定 081）
    if folder.is_some() {
        session.folder = folder;
    }
    Ok(session)
}

/// 「確認待ち」の質問に、使う人の答えを渡して続きから任せる。新しい作業の番号を返す
pub fn answer(app: &AppHandle, id: u64, text: &str, folder: Option<std::path::PathBuf>, report: crate::ai::Report) -> Result<u64, String> {
    let task = get(id).ok_or("その作業は見つからない")?;
    let session = answered(&task, text, folder)?;
    // 前回の答えは、条件のほうに入れた
    let ask = resume_prompt(&Task { result: String::new(), ..task.clone() });
    go_on(app, &task, &ask, report, Some(session))
}

/// チャットの画面の一覧で書いた答え
#[tauri::command]
pub fn task_answer(app: AppHandle, id: u64, text: String) -> Result<(), String> {
    answer(&app, id, &text, None, crate::ai::Report::Notice).map(|_| ())
}

/// 前の作業を閉じて、続きを新しい作業として始める
fn go_on(app: &AppHandle, task: &Task, ask: &str, report: crate::ai::Report, mut session: Option<Session>) -> Result<u64, String> {
    // 何か操作したあとで止まっていれば、もう届いているかもしれない。カードと頼みの両方で伝える
    if let Some(send) = session.as_mut().and_then(|s| s.send.as_mut()) {
        send.again |= !task.last_step.is_empty();
    }
    const BUSY: &str = "いまほかの操作をしているところだよ。終わってからもう一度押してね";
    if crate::ai::is_running() {
        return Err(BUSY.into());
    }
    let setup = task.setup.clone().unwrap_or_else(|| task.brain.default_setup());
    let new = crate::ai::start_work(app, task.brain, setup, ask, &task.ask, report, session).ok_or(BUSY)?;
    // 何もしないうちに止まっても（フォルダの確認で断ったなど）、次に続けるときに、前にどこまでしたかを伝える
    edit_book(|book| keep_last_step(book, new, &task.last_step));
    update(app, task.id, |t| t.closed = true)?;
    Ok(new)
}

/// 「続ける」「AI に戻す」：同じ頼みごとを、もう一度 AI に任せる。途中で終わったものは続きから
#[tauri::command]
pub fn task_again(app: AppHandle, id: u64) -> Result<(), String> {
    let task = get(id).ok_or("その作業は見つからない")?;
    // 答えを渡さずにやり直すと、また同じことを聞いて止まる
    if waits(&task) {
        return Err("確かめたいことがあって止まってるよ。答えを書いて送ってね".into());
    }
    let ask = if task.state == TaskState::Interrupted || task.session.is_some() { resume_prompt(&task) } else { task.ask.clone() };
    go_on(&app, &task, &ask, crate::ai::Report::Notice, task.session.clone()).map(|_| ())
}

/// 「自分でやる」：AI には戻さない
#[tauri::command]
pub fn task_mine(app: AppHandle, id: u64) -> Result<(), String> {
    let asked = needs_answer(id);
    update(&app, id, |t| {
        if t.state != TaskState::Done {
            t.state = TaskState::TakenOver;
        }
    })?;
    end_waiting(&app, asked);
    Ok(())
}

/// 一覧から消す
#[tauri::command]
pub fn task_close(app: AppHandle, id: u64) -> Result<(), String> {
    let asked = needs_answer(id);
    update(&app, id, |t| t.closed = true)?;
    end_waiting(&app, asked);
    Ok(())
}

/// その作業が「確認待ち」か
fn needs_answer(id: u64) -> bool {
    get(id).is_some_and(|t| t.state == TaskState::NeedsAnswer)
}

/// 閉じていない「確認待ち」の作業があるか
fn waiting(tasks: &[Task]) -> bool {
    tasks.iter().any(waits)
}

/// 「確認待ち」の作業を閉じた・引き取ったあと、ほかに「確認待ち」がなければ、頭の上の「？」を消す（#495）。
/// AI が操作しているあいだは、そちらの状態（取り消せない操作の前の確認を含む）を残す
fn end_waiting(app: &AppHandle, asked: bool) {
    if asked && !read_book(|book| waiting(&book.tasks)) && !crate::ai::is_running() {
        crate::messages::show_state(app, crate::messages::AgentState::Idle, None);
    }
}

/// いま AI が操作している作業を止める
#[tauri::command]
pub fn task_stop(id: u64) -> Result<(), String> {
    edit_book(|book| {
        book.active_task_mut(id)?;
        book.accepting_updates = false;
        crate::ai::stop();
        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: u64, state: TaskState) -> Task {
        Task {
            id,
            ask: format!("頼みごと{id}"),
            brain: Brain::Claude,
            setup: None,
            session: None,
            state,
            started: 0,
            updated: 0,
            last_step: String::new(),
            result: String::new(),
            closed: false,
        }
    }

    /// やり直しができたら、元の失敗（元の元も）だけ閉じ、関係のない失敗と「確認待ち」は残す（#579）
    #[test]
    fn closes_only_the_failures_that_were_retried() {
        let retry = |id, state, of: Vec<u64>| {
            let mut t = task(id, state);
            t.session = Some(Session { retry_of: of, ..Session::default() });
            t
        };
        let mut book = Book {
            tasks: vec![
                task(1, TaskState::Trouble),
                retry(2, TaskState::Stopped, vec![1]),
                task(3, TaskState::Trouble),
                task(4, TaskState::NeedsAnswer),
                retry(5, TaskState::Done, vec![2, 4]),
            ],
            ..Book::default()
        };
        close_retried(&mut book, 5);
        let closed: Vec<u64> = book.tasks.iter().filter(|t| t.closed).map(|t| t.id).collect();
        assert_eq!(closed, vec![1, 2]);
    }

    /// 答えは次の作業に渡り、前の答え（質問）も渡る。同じことを聞いて止まるのをくり返さない
    #[test]
    fn an_answer_reaches_the_next_run() {
        let mut t = task(1, TaskState::NeedsAnswer);
        t.result = "出す先は地図のリポジトリでいい？".into();
        t.session = Some(Session { brief: "条件".into(), folder: Some("D:/maps".into()), ..Session::default() });
        let same = answered(&t, " いいよ ", None).unwrap();
        assert!(same.folder.as_deref() == Some(std::path::Path::new("D:/maps")));
        let prompt = same.prompt(&t.ask, same.updates.len());
        assert!(prompt.contains("地図のリポジトリでいい？") && prompt.contains("「いいよ」") && prompt.contains("条件"), "{prompt}");
        let moved = answered(&t, "そっちで", Some("D:/new".into())).unwrap();
        assert!(moved.folder.as_deref() == Some(std::path::Path::new("D:/new")));
        assert!(answered(&t, " ", None).is_err());
        t.closed = true;
        assert!(answered(&t, "いいよ", None).is_err());
        assert!(answered(&task(2, TaskState::Done), "いいよ", None).is_err());
    }

    /// 確かめた文だけを送る。あとから足せない
    #[test]
    fn a_message_to_a_project_cannot_change_after_the_card() {
        let send = crate::projects::Message { name: "地図".into(), url: "u".into(), text: "直して".into(), again: false };
        let mut t = task(1, TaskState::Working);
        t.session = Some(Session { send: Some(send.clone()), ..Session::default() });
        assert_eq!(t.session_prompt(0), send.prompt());
        let mut book = Book { tasks: vec![t], current: Some(1), accepting_updates: true, ..Book::default() };
        assert!(book.revise(1, "これも足して").is_err());
        let mut book = Book { tasks: vec![task(2, TaskState::NeedsAnswer)], ..Book::default() };
        assert!(book.revise(2, "いいよ").unwrap_err().contains("answer"));
    }

    /// 忘れてと言われたことばが、送った文にだけあっても消す
    #[test]
    fn forgets_what_was_sent_to_a_project() {
        let mut t = task(1, TaskState::Done);
        t.session = Some(Session { send: Some(crate::projects::Message { name: "地図".into(), url: "u".into(), text: "ひみつの道".into(), again: false }), ..Session::default() });
        let mut book = Book { tasks: vec![t, task(2, TaskState::Done)], ..Book::default() };
        forget_in(&mut book, &["ひみつ".to_string()]);
        assert_eq!(book.tasks.iter().map(|t| t.id).collect::<Vec<_>>(), vec![2]);
    }

    /// 閉じた「確認待ち」や、ほかの状態の作業では、「？」を残さない（#495）
    #[test]
    fn waiting_only_for_open_tasks_that_need_an_answer() {
        assert!(!waiting(&[task(1, TaskState::Done), task(2, TaskState::Trouble)]));
        assert!(waiting(&[task(1, TaskState::Done), task(2, TaskState::NeedsAnswer)]));
        let mut closed = task(3, TaskState::NeedsAnswer);
        closed.closed = true;
        assert!(!waiting(&[closed]));
    }

    #[test]
    fn old_tasks_resume_with_defaults_and_new_tasks_retain_their_selection() {
        let mut data = serde_json::to_value(task(1, TaskState::Interrupted)).unwrap();
        data.as_object_mut().unwrap().remove("setup");
        let old: Task = serde_json::from_value(data).unwrap();
        assert_eq!(old.setup.unwrap_or_else(|| old.brain.default_setup()), Brain::Claude.default_setup());
        let mut saved = task(2, TaskState::Interrupted);
        let setup = Setup { model: Some("sonnet".into()), effort: None };
        saved.setup = Some(setup.clone());
        let restored: Task = serde_json::from_slice(&serde_json::to_vec(&saved).unwrap()).unwrap();
        assert_eq!(restored.setup, Some(setup));
    }

    /// 忘れたことばが入った作業と知らせを消し、その作業を続けるかの知らせも消す。いま操作している作業は残す
    #[test]
    fn forgets_tasks_and_notices_with_the_words() {
        let mut secret = task(1, TaskState::Interrupted);
        secret.ask = "ひみつの店を予約して".into();
        let mut working = task(3, TaskState::Working);
        working.last_step = "ひみつの店のページを開いた".into();
        let mut book = Book {
            next_id: 3,
            tasks: vec![secret, task(2, TaskState::Done), working],
            notices: vec![
                Notice::new("続ける？".into(), Some(1), false),
                Notice::new("ひみつの話".into(), None, false),
                Notice::new("できたよ".into(), None, false),
            ],
            forget_later: Vec::new(),
            current: Some(3),
            accepting_updates: false,
        };
        let (removed, left) = forget_in(&mut book, &["ひみつ".to_string()]);
        assert_eq!(book.forget_later, vec!["ひみつ".to_string()]);
        assert!(removed);
        assert_eq!(book.tasks.iter().map(|t| t.id).collect::<Vec<_>>(), vec![2, 3]);
        assert_eq!(left, 1);
        assert_eq!(book.notices[0].text, "できたよ");
        assert_eq!(forget_in(&mut book, &["ない言葉".to_string()]), (false, 1));
        // 操作していた作業は、終わったところで消す（`finish` と同じ手順）
        book.current = None;
        let words = std::mem::take(&mut book.forget_later);
        forget_in(&mut book, &words);
        assert_eq!(book.tasks.iter().map(|t| t.id).collect::<Vec<_>>(), vec![2]);
        assert!(book.forget_later.is_empty());
    }

    /// 作業中のまま終わった作業だけを「途中で終わった」にして、続けるかを聞く
    #[test]
    fn marks_only_working_tasks_as_interrupted() {
        let mut book = Book {
            tasks: vec![task(1, TaskState::Done), task(2, TaskState::Working), task(3, TaskState::Stopped)],
            notices: vec![Notice::new("前の知らせ".into(), None, false)],
            ..Book::default()
        };
        assert_eq!(mark_interrupted(&mut book), 2);
        let states: Vec<_> = book.tasks.iter().map(|t| t.state).collect();
        assert_eq!(states, [TaskState::Done, TaskState::Interrupted, TaskState::Stopped]);
        // 前からある知らせが先に残り、続けるかの知らせはそのあと
        assert_eq!(book.notices[0].resume, None);
        assert_eq!(book.notices[1].resume, Some(2));
        // もう一度起動しても、二重に聞かない
        assert_eq!(mark_interrupted(&mut book), 2);
    }

    /// 保存した形から読み直せる（終了しても知らせと作業が残る）
    #[test]
    fn survives_a_round_trip() {
        let book = Book {
            next_id: 2,
            tasks: vec![task(2, TaskState::Working)],
            notices: vec![Notice::new("できたよ".into(), None, false)],
            forget_later: Vec::new(),
            current: Some(2),
            accepting_updates: false,
        };
        let text = serde_json::to_string(&book).unwrap();
        let back: Book = serde_json::from_str(&text).unwrap();
        assert_eq!(back.next_id, 2);
        assert_eq!(back.tasks[0].state, TaskState::Working);
        assert_eq!(back.notices[0].text, "できたよ");
        assert_eq!(back.current, None);
    }

    #[test]
    fn session_updates_are_scoped_ordered_and_closed_atomically() {
        let mut t = task(7, TaskState::Working);
        t.session = Some(Session { brief: "条件".into(), ..Session::default() });
        let mut book = Book { current: Some(7), accepting_updates: true, tasks: vec![t], ..Book::default() };
        assert!(book.revise(8, "別の作業").is_err());
        book.revise(7, "一つ目").unwrap();
        book.revise(7, "二つ目").unwrap();
        let mut seen = 0;
        assert_eq!(book.take_updates(7, &mut seen, Delivery::Finishing).as_deref(), Some("一つ目\n二つ目"));
        assert!(book.accepting_updates);
        assert!(book.tasks[0].session_prompt(1).contains("一つ目"));
        assert!(!book.tasks[0].session_prompt(1).contains("二つ目"));
        let restored: Book = serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
        assert!(restored.tasks[0].session.as_ref().unwrap().prompt("原文", seen).contains("一つ目\n二つ目"));
        assert_eq!(book.take_updates(7, &mut seen, Delivery::Finishing), None);
        assert!(book.revise(7, "終了後").is_err());
        book.accepting_updates = true;
        book.revise(7, "失敗直前").unwrap();
        assert_eq!(book.take_updates(7, &mut seen, Delivery::Aborted).as_deref(), Some("失敗直前"));
        assert!(book.revise(7, "失敗後").is_err());
    }

    #[test]
    fn a_continued_task_keeps_its_folder_and_last_step() {
        // 前の版の記録には、フォルダがない
        let old: Session = serde_json::from_str(r#"{"brief":"条件","updates":[]}"#).unwrap();
        assert_eq!(old.folder, None);
        let mut t = task(1, TaskState::Working);
        t.last_step = String::new();
        t.session = Some(Session { folder: Some("D:/maps".into()), ..old });
        let mut book = Book { tasks: vec![t], ..Book::default() };
        keep_last_step(&mut book, 1, "地図を直した");
        keep_last_step(&mut book, 1, "上書きしない");
        let mut back: Book = serde_json::from_str(&serde_json::to_string(&book).unwrap()).unwrap();
        assert_eq!(back.tasks[0].session.as_ref().unwrap().folder.as_deref(), Some(std::path::Path::new("D:/maps")));
        assert!(resume_prompt(&back.tasks[0]).contains("最後にしたこと：地図を直した"));
        assert!(forget_in(&mut back, &["maps".into()]).0, "フォルダの名前だけに入っていても、忘れる");
    }

    /// 前の日の知らせは、いつのものか分かる。今日の知らせ・前の版の知らせ（時刻なし）は、そのまま
    #[test]
    fn old_notices_say_when_they_came() {
        let now = chrono::Local::now();
        let mut n = Notice::new("15時から会議だよ".into(), None, false);
        assert_eq!(n.spoken(now), "15時から会議だよ");
        assert!(n.spoken(now + chrono::Duration::days(1)).ends_with("の知らせ）15時から会議だよ"));
        n.at = 0;
        assert_eq!(n.spoken(now + chrono::Duration::days(1)), "15時から会議だよ");
    }

    #[test]
    fn resume_prompt_says_what_was_done() {
        let mut t = task(1, TaskState::Interrupted);
        t.last_step = "click 送信".into();
        let prompt = resume_prompt(&t);
        assert!(prompt.contains("click 送信"));
        assert!(prompt.contains("頼みごと1"));
    }
}

#[cfg(test)]
mod progress_tests {
    #[test]
    fn asking_about_progress_brings_the_current_state() {
        for asked in ["さっきの作業終わった？", "まだ？", "進み具合どう？", "調べ物どうなった"] {
            assert!(crate::talk::words::asks_progress(asked), "{asked}");
        }
        assert!(!crate::talk::words::asks_progress("おはよう"));
        assert_eq!(super::for_chat(Some("おはよう")), "");
        assert_eq!(super::for_chat(None), "");
        let note = super::states_note(&["#7 できた：資料を調べる".to_string()]);
        assert!(note.contains("#7 できた") && note.ends_with("\n\n"), "{note}");
        assert_eq!(super::states_note(&[]), "");
    }
}
