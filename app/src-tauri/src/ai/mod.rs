//! AI に任せる（#14）：AI（使う人のサブスクの Claude Code か Codex）に頼みごとを渡し、
//! AI がNEMU.の手のパーツ（`hand.rs`）で画面を読んで次の操作を決め、続けて送る。送られた操作は、NEMU. が体で演じてから本当に行う。
//!
//! 流れ：NEMU.の手のパーツの MCP サーバーを立てる → `claude -p` か `codex exec` を起動する →
//! AI が道具を呼ぶたびに、このスレッドでウィンドウを選ぶ・画面を読む・操作する → AI が終わったら、答えを NEMU. が言う。
//! 押す前に使う人の承認は取らない（フルアクセスモードをオフにすると、取り消せない操作の前だけ聞く。`confirm.rs`）。
//! AI は nemu の道具のほかに、CLI の組みこみの道具（シェルなど）と使う人のコネクタも使える。画面の操作は nemu の道具でさせ、NEMU. が演じる。
//! 操作のあとの画面にロボット確認（CAPTCHA）が出ていたら、AI に解かせずに使う人に頼む（`captcha.rs`、#371）。
//! 止めたいときは NEMU. をクリックするか、タスクトレイの「AI を止める」、作業中の画面の「代わりにやる」。
//! 裏操作モード（#187、はじめはオン）や NEMU. が見えないときは、本物のマウス・キーボードを使わずに裏で操作し（`screen/`）、
//! NEMU. はその場で透明なパネルを指で押す。裏操作モードがオフなら、NEMU. が全身で動いて、本物のマウスで押す。
//! はじめはどのウィンドウも選ばず、AI が `list_windows` で頼みごとに合うアプリを選ぶ（なければ `open_app` で開く。設定画面の
//! 「触らせないアプリ」は除く）。専用の Chrome は、AI が 0 番を選んだときに開く。
//! ふだんの Chrome（ログインしたまま）に NEMU. の拡張が入っていれば、そのタブも一覧に出て、選ぶと拡張を通して操作する（`tab.rs`）。
//! 道具の呼び出しと時間と、AI に返した画面の一覧は、NEMU. 専用フォルダ（`folder.rs`）の `logs\nemu-ai-<時刻>.log` に残す（#36 の「かかった時間」を測るため）。
//! AI は NEMU. 専用フォルダの `work` で動く（AI が作ったファイルはそこに残る）。
//! AI の CLI のエラー出力は、終わったあとに同じファイルの最後に足す。

use std::fs::File;
use std::io::Write;
use std::path::Path;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::{Duration, Instant};

use tauri::AppHandle;

pub use launch::Outcome;
use crate::confirm;
use crate::hand::{self, Request};
use crate::messages::{show_state, AgentState, Emotion};
use crate::perform::{self, Performer};
use crate::preview;
use crate::tasks::{Delivery, TaskState};
use crate::screen::Screen;
use crate::cli::{Brain, Setup};

mod act;
mod captcha;
mod launch;
#[cfg(test)]
mod model_eval;
mod look;

use act::{act, behind};
use launch::{answer, launch, output_len, remove_old_logs};

/// タスクトレイから頼める、決まった頼みごと
pub const TASK: &str = "明日の天気を調べて、いちばん上に出た天気予報のサイトを開いて";

/// AI がこの長さのあいだ道具を1つも呼ばなかったら、固まったとみなして止める。
/// 全体の長さでは切らない（長い頼みごとでも、手を動かしているあいだは続ける）
const QUIET_LIMIT: Duration = Duration::from_secs(300);
/// AI が最後の答えを出したのに CLI が終わらないとき（確かめに開いたアプリやサーバーを残したなど）、これだけ静かなら答えを受け取って終える。
/// うしろのサブエージェントが答えのあとに続けることがあるので、すぐには打ち切らない
const ANSWERED_GRACE: Duration = Duration::from_secs(60);

/// 任せているあいだ true
static RUNNING: AtomicBool = AtomicBool::new(false);

/// 止めてと言われたら true
static STOP: AtomicBool = AtomicBool::new(false);

/// AI が呼んだ道具を NEMU. が行っているあいだ true。false のあいだは、AI が次の手を考えている
static ACTING: AtomicBool = AtomicBool::new(false);

/// 任せている作業（状態のひとことに出す）
static DOING: Mutex<String> = Mutex::new(String::new());

/// AI が操作に添えた「いまやっていること」（#434）。まだ書いていなければ空
static NOW: Mutex<String> = Mutex::new(String::new());

pub fn is_running() -> bool {
    RUNNING.load(Ordering::Relaxed)
}

/// いま操作するなら裏で操作するか（#187）：裏操作モードのとき、NEMU. を隠しているとき、全画面のアプリが前にあって NEMU. が見えないとき
pub fn backstage(app: &AppHandle) -> bool {
    if confirm::background(app) || crate::tray::nemu_hidden() {
        return true;
    }
    #[cfg(windows)]
    let body = {
        use tauri::Manager;
        app.get_webview_window("main").and_then(|window| window.hwnd().ok()).map(|hwnd| hwnd.0 as isize)
    };
    #[cfg(not(windows))]
    let body = None;
    crate::screen::fullscreen_app_running(body)
}

/// 任せている作業の、いまの状態：道具を行っているあいだは「作業中」、AI が次の手を考えているあいだは「考え中」、
/// フォルダを使ってよいか聞いているあいだは「確認待ち」
pub fn phase() -> AgentState {
    if ASKING.load(Ordering::Relaxed) {
        AgentState::Waiting
    } else if ACTING.load(Ordering::Relaxed) {
        AgentState::Working
    } else {
        AgentState::Thinking
    }
}

/// `phase` を切りかえて、体に見せる
fn set_phase(app: &AppHandle, acting: bool) {
    ACTING.store(acting, Ordering::Relaxed);
    show_state(app, phase(), Some(&doing()));
}

/// 任せている作業の、状態のひとこと（`messages::show_state` が、ほかのことが終わっても「作業中」に戻すときに使う）。
/// AI が「いまやっていること」を書いていればそれ、まだなら頼まれた作業
pub fn doing() -> String {
    let now = NOW.lock().map(|n| n.clone()).unwrap_or_default();
    if !now.is_empty() {
        return now;
    }
    DOING.lock().map(|d| d.clone()).unwrap_or_default()
}

/// 任せはじめ：頼まれた作業を状態のひとことにし、「いまやっていること」を忘れる
fn begin_doing(doing: &str) {
    if let Ok(mut d) = DOING.lock() {
        *d = doing.to_string();
    }
    if let Ok(mut now) = NOW.lock() {
        now.clear();
    }
}

/// AI が「いまやっていること」を書いたら覚える。前と変わっていれば true
fn update_now(text: Option<&str>) -> bool {
    let (Some(text), Ok(mut now)) = (text, NOW.lock()) else { return false };
    if *now == text {
        return false;
    }
    *now = text.to_string();
    true
}

/// NEMU. のそばの「いまやっていること」と「止める」（#434）を、いまの様子に合わせる（任せていなければ消す）
fn show_task(app: &AppHandle) {
    let doing = is_running().then(doing).filter(|d| !d.is_empty());
    crate::messages::send_to_body(app, crate::messages::BodyCommand::Task { doing });
}

/// 止めてと言われているか（時間のかかる道具や、体の動きを待つあいだに見る）。
/// 止めた印は次に任せるまで残るので、任せている作業が動いているあいだだけ true にする
/// （止めたあとのタスクトレイの実演などが、すぐ「止められた」にならないように）
pub fn stopping() -> bool {
    RUNNING.load(Ordering::Relaxed) && STOP.load(Ordering::Relaxed)
}

/// 任せているのをやめる（NEMU. のクリック、タスクトレイの「AI を止める」）
pub fn stop() {
    if is_running() {
        STOP.store(true, Ordering::Relaxed);
    }
}

/// 任せた作業が終わったとき、結果をどこへ届けるか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Report {
    /// その場で吹き出しで言い、チャットの記録に足す（タスクトレイから頼んだとき）
    Bubble,
    /// 「！」で知らせる（作業の一覧の「AI に戻す」「続ける」）
    Notice,
    /// チャットの頭脳に返して、使う人への報告と頼みの続きを考えてもらう（`use_pc`、#373）。
    /// `Origin` は頼んだ会話と部屋（#435）。チャットの記録を消して会話が替わっていたら、頭脳には返さない
    Chat(crate::chat::Origin),
    /// 作業の一覧の作業（`start_task`）。結果は頼んだ部屋のチャットに出す
    Session(crate::chat::Origin),
}

/// AI に `task` を任せる。ほかの操作を演じている途中なら何もせず false を返す。結果の届け先は `report`
pub fn start(app: &AppHandle, brain: Brain, task: &str, report: Report) -> bool {
    start_as(app, brain, brain.default_setup(), task, task, report)
}

/// `start` と同じ。作業の一覧（`tasks.rs`）には、AI に渡す `task` ではなく `title`（使う人が頼んだこと）を残す（続きを頼むとき）
pub fn start_as(app: &AppHandle, brain: Brain, setup: Setup, task: &str, title: &str, report: Report) -> bool {
    start_work(app, brain, setup, task, title, report, None).is_some()
}

pub fn start_work(app: &AppHandle, brain: Brain, setup: Setup, task: &str, title: &str, report: Report, session: Option<crate::tasks::Session>) -> Option<u64> {
    let Some(performer) = Performer::begin(app) else {
        perform::say(app, "いま操作しているところだよ", Emotion::Relaxed);
        return None;
    };
    RUNNING.store(true, Ordering::Relaxed);
    STOP.store(false, Ordering::Relaxed);
    // AI を起動するまでは、NEMU. が支度をしているので「作業中」
    ACTING.store(true, Ordering::Relaxed);
    let mut seen = session.as_ref().map(|s| s.updates.len());
    let folder = session.as_ref().and_then(|s| s.folder.clone());
    let send = session.as_ref().and_then(|s| s.send.clone());
    let task = session.as_ref().map_or_else(|| task.to_string(), |s| s.prompt(task, s.updates.len()));
    let app = app.clone();
    let doing = format!("AI に任せた作業：{title}");
    begin_doing(&doing);
    show_state(&app, AgentState::Working, Some(&doing));
    show_task(&app);
    // 頼みごとを残す（NEMU. が途中で終わっても、次の起動で続けられるように。`tasks.rs`）
    let id = crate::tasks::begin(&app, title, brain, setup.clone(), session);
    std::thread::spawn(move || {
        let mut asked = false;
        // プロジェクトに送る文は、使う人が見て OK したときだけ送る
        let sending = send.is_some();
        let unsent = send.is_some_and(|message| !ask_send(&app, &message));
        // AI の答えの最後の「結果：できた／できなかった」を読む（#373。答えが返ってきても、頼みができたとはかぎらない）
        let mut prompt = task.clone();
        let result = loop {
            if unsent {
                break Ok((Outcome::NotDone, "OK がなかったので、送らなかったよ".to_string()));
            }
            if let Some(answer) = refused(folder.as_deref(), &mut asked, |folder| ask_folder(&app, brain, folder)) {
                break answer;
            }
            let pass = run(&performer, brain, &setup, &prompt, folder.as_deref(), id, &mut seen);
            let delivery = if pass.is_err() || STOP.load(Ordering::Relaxed) { Delivery::Aborted } else { Delivery::Finishing };
            let pending = seen.as_mut().and_then(|n| crate::tasks::take_updates(id, n, delivery));
            match (pass, pending) {
                (Ok(previous), Some(_)) if !STOP.load(Ordering::Relaxed) => {
                    // CLI が返答を作る間に届いた指示も、同じ作業として処理する。
                    let Some(saved) = crate::tasks::get(id) else { break Err("作業の記録が見つからない".into()) };
                    prompt = format!("{}\n直前の実行結果：{previous}\n済んだ操作は繰り返さず、現状を確かめて追加指示を反映する。", saved.session_prompt(seen.unwrap_or_default()));
                }
                (Err(error), Some(update)) => break Err(format!("{error}\n反映できなかった追加指示：{update}")),
                (result, _) => {
                    break result.map(|answer| match launch::outcome(&answer) {
                        // 送る文は変えられないので、答えを待っても続けられない。送り直すかは、カードで聞く
                        (Outcome::Ask, answer) if sending => (Outcome::NotDone, answer),
                        other => other,
                    })
                }
            }
        };
        hand::disconnect();
        RUNNING.store(false, Ordering::Relaxed);
        show_task(&app);
        let stopped = STOP.load(Ordering::Relaxed);
        let outcome = match &result {
            Ok((outcome, _)) => *outcome,
            Err(_) => Outcome::NotDone,
        };
        let state = match outcome {
            _ if stopped && asked && preview::taken_over() => TaskState::TakenOver,
            _ if stopped => TaskState::Stopped,
            Outcome::Done => TaskState::Done,
            Outcome::NotDone => TaskState::Trouble,
            Outcome::Unknown => TaskState::Unconfirmed,
            Outcome::Ask => TaskState::NeedsAnswer,
        };
        let said = match &result {
            Ok((_, answer)) => answer.as_str(),
            Err(e) => e.as_str(),
        };
        let forgotten = crate::tasks::finish(&app, id, state, said);
        match outcome {
            _ if stopped => show_state(&app, AgentState::Idle, None),
            Outcome::Done => show_state(&app, AgentState::Done, Some("任された作業ができたよ")),
            Outcome::NotDone => show_state(&app, AgentState::Trouble, Some("任された作業がうまくいかなかった")),
            Outcome::Unknown => show_state(&app, AgentState::Trouble, Some("任された作業ができたか、確かめられなかった")),
            // 作業の一覧の「確認待ち」とそろえる（#495）。一覧で閉じる・自分でやる・AI に戻すまで「？」を出しておく
            Outcome::Ask => show_state(&app, AgentState::Waiting, Some("任された作業で、確かめたいことがあるよ")),
        }
        let emotion = match outcome {
            Outcome::Done => Emotion::Happy,
            Outcome::Ask => Emotion::Relaxed,
            _ => Emotion::Sad,
        };
        let line = match result {
            Ok((_, answer)) => answer,
            Err(e) => format!("うまくいかなかった…（{e}）"),
        };
        if forgotten {
            // 操作している途中に「忘れて」と言われた作業は、答えも「！」やチャットの記録に残さない
            return;
        }
        // 使う人が止めた・引き取った作業は、その場で言うだけ（使う人がそばにいる）
        let report = if stopped && !matches!(report, Report::Session(_)) { Report::Bubble } else { report };
        match report {
            Report::Chat(origin) => {
                // チャットの頭脳が任せた作業：結果を頭脳に渡し、使う人への報告と頼みの続きを考えてもらう（#373）
                drop(performer);
                crate::chat::follow_up(&app, origin, brain, setup, (id, &task), outcome, &line);
            }
            Report::Session(origin) => {
                let label = match state {
                    TaskState::Done => "完了",
                    TaskState::Trouble => "未完了",
                    TaskState::NeedsAnswer => "確認待ち",
                    TaskState::Stopped | TaskState::TakenOver => "停止",
                    _ => "完了を確認できず",
                };
                let line = format!("作業 #{id}（{label}）\n{line}");
                crate::chat::report_session(&app, origin, &line);
            }
            Report::Notice => {
                crate::tasks::notify(&app, &line);
                let room = crate::chat::Room::with(crate::memory::active());
                crate::chat::tell_finished(room, None, &format!("作業 #{id}（{}）\n{line}", crate::tasks::state_word(&state)));
                crate::notify::important(&app, room, None, "任せた作業", false, outcome == Outcome::Ask, &line);
            }
            Report::Bubble => {
                performer.say(&crate::chat::bubble_text(&line), emotion);
                crate::chat::add_to_history(&app, &line);
            }
        }
    });
    Some(id)
}

/// 使う人のフォルダを使ってよいか、確認を待っている
static ASKING: AtomicBool = AtomicBool::new(false);

/// 使う人のフォルダを使ってよいかを、始める前に 1 回だけ聞く。始めてよければ None、始めないならその答え。`ask` は場所を見せて聞く
fn refused(folder: Option<&std::path::Path>, asked: &mut bool, ask: impl FnOnce(&str) -> bool) -> Option<Result<(Outcome, String), String>> {
    let Some(folder) = folder.filter(|_| !*asked) else {
        *asked = true;
        return None;
    };
    // 続けるときは、前に頼んだあとでフォルダがなくなっていることがある
    let folder = match crate::folder::chosen(&folder.to_string_lossy()) {
        Ok(folder) => folder.display().to_string(),
        Err(error) => return Some(Err(error)),
    };
    *asked = ask(&folder);
    (!*asked).then(|| Ok((Outcome::NotDone, format!("OK がなかったので、始めなかったよ（{folder}）"))))
}

/// `refused` の聞き方
fn ask_folder(app: &AppHandle, brain: Brain, folder: &str) -> bool {
    ask_first(app, &crate::policy::Action::WorkIn { ai: brain.label(), path: folder })
}

/// プロジェクトに送ってよいかを、送り先と文を見せて聞く。OK なら、次から名前で送れるように場所を残す
fn ask_send(app: &AppHandle, message: &crate::projects::Message) -> bool {
    let ok = ask_first(app, &crate::policy::Action::SendTo { name: &message.name, url: &message.url, text: &message.text, again: message.again });
    if ok {
        crate::projects::remember(message);
    }
    ok
}

/// 始める前に聞く。OK がなければ、使う人が止めたのと同じに扱う
fn ask_first(app: &AppHandle, action: &crate::policy::Action) -> bool {
    ASKING.store(true, Ordering::Relaxed);
    let ok = crate::policy::allowed(app, action, AgentState::Working, || STOP.load(Ordering::Relaxed));
    ASKING.store(false, Ordering::Relaxed);
    if !ok {
        STOP.store(true, Ordering::Relaxed);
    }
    ok
}

fn run(performer: &Performer, brain: Brain, setup: &Setup, task: &str, folder: Option<&std::path::Path>, id: u64, seen: &mut Option<usize>) -> Result<String, String> {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    remove_old_logs();
    let log_path = crate::folder::logs()?.join(format!("nemu-ai-{stamp}.log"));
    let mut log = Log::create(&log_path)?;
    log.write("task", &format!("{} {task}", brain.label()));

    performer.say(&format!("{}といっしょにやるね", brain.label()), Emotion::Happy);
    // はじめはどのウィンドウも選ばない。AI が list_windows で、頼みごとに合うアプリを選ぶ（#187）。
    // 専用の Chrome は、AI が選んだときに開く（Web がいらない頼みごとで Chrome を開かないように）
    let mut screen = Screen::new()?;
    let _preview = preview::start(performer.app(), None);
    behind(performer);

    let url = hand::serve()?;
    let (jobs, inbox) = channel::<Request>();
    hand::connect(jobs);
    // CLI の出力と設定ファイルを置くフォルダ（作業するのは `folder::work`）
    let work = crate::folder::logs()?.join(format!("nemu-ai-{stamp}"));
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let mut child = launch(brain, setup, &url, &launch::prompt(task, folder), &work, folder, confirm::full_access(performer.app()))?;
    log.write("ai_started", "");
    performer.say("考えるね…", Emotion::Relaxed);
    // ここからは、道具を行っているあいだだけ「作業中」。AI が次の手を考えているあいだは「考え中」
    set_phase(performer.app(), false);

    let since = Instant::now();
    // AI が最後に何かしたとき（道具を使い終わったとき、または出力が増えたとき。使う人への確認を待つあいだは数えない）。
    // シェルやコネクタだけで作業していても、出力が増えていれば止めない
    let mut heard = Instant::now();
    let mut output_size = 0;
    loop {
        let size = output_len(&work);
        if size != output_size {
            output_size = size;
            heard = Instant::now();
        }
        if STOP.load(Ordering::Relaxed) {
            kill_tree(&mut child);
            log.write("stopped", "");
            log.append_file("ai_stderr", &work.join("stderr.txt"));
            if preview::taken_over() {
                // 「NEMU.」の仮想デスクトップに移していたら、使う人の画面に戻して前に出す
                screen.hand_over();
                return Ok("ここからはおまかせするね".into());
            }
            return Ok("止めたよ".into());
        }
        // 答えはもう出ているのに CLI が終わらない（確かめに起動したアプリを残したなど）。答えを受け取り、残ったものは片づける
        if heard.elapsed() > ANSWERED_GRACE && launch::answered(brain, &work) {
            kill_tree(&mut child);
            log.write("ai_answered", &format!("CLI が終わらないので片づけた {} s", since.elapsed().as_secs()));
            log.append_file("ai_stderr", &work.join("stderr.txt"));
            return answer(brain, task, folder, &work, true);
        }
        if heard.elapsed() > QUIET_LIMIT {
            kill_tree(&mut child);
            log.write("timeout", "");
            log.append_file("ai_stderr", &work.join("stderr.txt"));
            return Err("AI がしばらく何もしなくなったので、やめた".into());
        }
        match inbox.recv_timeout(Duration::from_millis(200)) {
            Ok((job, intent, reply)) => {
                // 承認の返事には CLI 専用の形式がある。画面操作は新しい指示を読んでから出し直してもらう。
                if !matches!(job, hand::Job::Approve { .. }) {
                    let previous = *seen;
                    let updates = seen.as_mut().and_then(|n| crate::tasks::take_updates(id, n, Delivery::Checkpoint));
                    if let hand::Job::Checkpoint { progress } = &job {
                        crate::tasks::progress(performer.app(), progress);
                        let message = updates.map_or_else(|| "追加指示なし".into(), |u| format!("使う人からの追加指示：{u}"));
                        if reply.send(Ok(message)).is_err() { *seen = previous; }
                        heard = Instant::now();
                        continue;
                    }
                    if let Some(update) = updates {
                        let message = format!("この操作は未実行。使う人からの追加指示を反映して続ける：{update}");
                        if reply.send(Err(message)).is_err() { *seen = previous; }
                        heard = Instant::now();
                        continue;
                    }
                }
                // AI が「いまやっていること」を書きかえたら、NEMU. のそばのひとことも変える（#434）
                if update_now(intent.doing.as_deref()) {
                    show_task(performer.app());
                }
                set_phase(performer.app(), true);
                let started = Instant::now();
                let (name, result) = act(performer, &mut screen, job, &mut log);
                // ロボット確認（CAPTCHA）が出ていたら、AI に解かせずに使う人に頼む（#371）。道具の許可の返事は、画面の一覧ではないので見ない
                let result = match result {
                    Ok(text) if name != "approve" && captcha::found(&hand::without_image(&text)) => {
                        log.write("captcha", "使う人に頼む");
                        captcha::ask_user(performer, &mut screen)
                    }
                    other => other,
                };
                log.write(
                    name,
                    &format!(
                        "{} ms {}",
                        started.elapsed().as_millis(),
                        match &result {
                            Ok(text) => first_line(&hand::without_image(text)),
                            Err(e) => format!("error: {e}"),
                        }
                    ),
                );
                if let Ok(text) = &result {
                    // 画像（see の JPEG）はログに残さない。AI に返した文だけ残す
                    log.detail(&hand::without_image(text));
                }
                crate::tasks::step(&format!("{name} {}", result.as_deref().map(|text| first_line(&hand::without_image(text))).unwrap_or_else(|e| format!("error: {e}"))));
                let reaction = act::reaction(name, intent.purpose, &result);
                let _ = reply.send(result);
                set_phase(performer.app(), false);
                // 操作の中身と結果に合わせた動き（#171）。「考え中」に戻したあとに送る（状態の知らせで、体が待機の動きをやめるため）
                if let Some(kind) = reaction {
                    crate::messages::send_to_body(performer.app(), crate::messages::BodyCommand::React { kind });
                }
                heard = Instant::now();
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return Err("NEMU.の手のパーツがつながらなくなった".into()),
        }
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            log.write("ai_finished", &format!("{status} {} s", since.elapsed().as_secs()));
            log.append_file("ai_stderr", &work.join("stderr.txt"));
            return answer(brain, task, folder, &work, status.success());
        }
    }
}

/// デバッグ用の「クリックを試す」：AI の CLI を起動せずに、使う人が画面のどこかを押すと、NEMU. がそこまで行って押す（AI の click と同じ動き）。
/// 本当にクリックする。右クリック・「終える」・NEMU. のクリック・タスクトレイの「AI を止める」まで、くり返す。
/// 状態は AI に任せたときと同じ「作業中」にする。裏操作モードは使わず、いつも全身で動いて本物のマウスで押す（動きを確かめるため）。
/// ほかの操作を演じている途中なら Err
pub fn start_manual(app: &AppHandle) -> Result<(), String> {
    let Some(performer) = Performer::begin(app) else {
        return Err("いまほかの操作をしているところ".into());
    };
    RUNNING.store(true, Ordering::Relaxed);
    STOP.store(false, Ordering::Relaxed);
    // AI は考えないので、終わるまで「作業中」
    ACTING.store(true, Ordering::Relaxed);
    let doing = "クリックを試す（デバッグ）";
    begin_doing(doing);
    show_state(app, AgentState::Working, Some(doing));
    show_task(app);
    let app = app.clone();
    std::thread::spawn(move || {
        let result = click_where_picked(&performer);
        RUNNING.store(false, Ordering::Relaxed);
        show_task(&app);
        show_state(&app, AgentState::Idle, None);
        if let Err(e) = result {
            performer.say(&format!("うまくいかなかった…（{e}）"), Emotion::Sad);
        }
    });
    Ok(())
}

fn click_where_picked(performer: &Performer) -> Result<(), String> {
    let stopped = || STOP.load(Ordering::Relaxed);
    while let Some(at) = performer.pick(stopped)? {
        performer.press(at, true, || {
            // 歩いているあいだに止められたら、押さない
            not_stopped()?;
            crate::screen::click_anywhere(at)
        })?;
        // 押されたアプリがクリックを受け取ってから、次の場所を選んでもらう（選ぶあいだは、画面全体のクリックを NEMU. が受け取るため）
        std::thread::sleep(Duration::from_millis(300));
    }
    Ok(())
}

/// デバッグ用の画面の「クリックを試す」の「始める」
#[tauri::command]
pub fn ai_manual_start(app: AppHandle) -> Result<(), String> {
    start_manual(&app)
}

/// デバッグ用の画面の「クリックを試す」の「終える」（AI に任せているときも止める）
#[tauri::command]
pub fn ai_manual_stop() {
    stop();
}

/// 止めてと言われていたら Err。押す・打つ・開くの直前に見て、止めたあとに1手進まないようにする
fn not_stopped() -> Result<(), String> {
    if STOP.load(Ordering::Relaxed) {
        Err("止められたので、しなかった".into())
    } else {
        Ok(())
    }
}

/// AI の CLI を、CLI が起動したもの（シェル・MCP サーバーなど）ごと止める
pub fn kill_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        use std::process::{Command, Stdio};
        let _ = crate::chrome::hidden(Command::new("taskkill"))
            .args(["/PID", &child.id().to_string(), "/T", "/F"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn first_line(text: &str) -> String {
    clip(text.lines().next().unwrap_or(""), 100)
}

fn clip(text: &str, max: usize) -> String {
    let mut out: String = text.chars().take(max).collect();
    if text.chars().count() > max {
        out.push('…');
    }
    out
}

/// 道具の呼び出しと時間のログ。時刻は任せはじめてからのミリ秒
struct Log {
    file: File,
    since: Instant,
}

impl Log {
    fn create(path: &Path) -> Result<Self, String> {
        Ok(Self {
            file: std::fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .map_err(|e| format!("ログを作れなかった: {e}"))?,
            since: Instant::now(),
        })
    }

    fn write(&mut self, event: &str, detail: &str) {
        let _ = writeln!(self.file, "{} ms {event} {detail}", self.since.elapsed().as_millis());
        let _ = self.file.flush();
    }

    /// AI に返した文（画面の一覧）を、字下げして残す。AI がなぜその操作を選んだかを、あとで見られるように
    fn detail(&mut self, text: &str) {
        for line in text.lines() {
            let _ = writeln!(self.file, "    {line}");
        }
        let _ = self.file.flush();
    }

    /// ファイルの中身を、見出しをつけて最後に足す
    fn append_file(&mut self, event: &str, path: &Path) {
        self.write(event, "");
        if let Ok(text) = std::fs::read_to_string(path) {
            self.detail(&text);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 使う人のフォルダは、OK のときだけ始める。追加の指示で続けるときは、聞き直さない
    #[test]
    fn starts_in_a_folder_only_after_ok() {
        let folder = std::env::temp_dir().join(format!("nemu-ask-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let mut asked = false;
        assert!(matches!(refused(Some(&folder), &mut asked, |_| false), Some(Ok((Outcome::NotDone, _)))));
        assert!(!asked);
        assert!(refused(Some(&folder), &mut asked, |shown| shown == folder.display().to_string()).is_none());
        assert!(asked);
        assert!(refused(Some(&folder), &mut asked, |_| panic!("2 回聞いた")).is_none());
        std::fs::remove_dir_all(&folder).unwrap();
        // なくなったフォルダでは、聞かずにやめる。フォルダのない作業では、聞かずに始める
        assert!(matches!(refused(Some(&folder), &mut false, |_| panic!("聞いた")), Some(Err(_))));
        assert!(refused(None, &mut false, |_| panic!("聞いた")).is_none());
    }

    #[test]
    fn log_keeps_text_without_image() {
        let packed = hand::pack_image(&[0xff, 0xd8, 0xff], "いまのウィンドウの画像");
        let text = hand::without_image(&packed);
        assert!(text.contains("いまのウィンドウの画像"));
        assert!(!text.contains("/9j/"), "base64 の画像がログに残っている: {text}");
        assert_eq!(hand::without_image("ふつうの返事"), "ふつうの返事");
    }
}
