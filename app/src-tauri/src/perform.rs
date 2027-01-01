//! 操作を体で演じる：押す場所の真下まで歩く → 手を伸ばして（届かなければジャンプして）押す。打つ、スクロールする。
//! 定型のデモ（`demo.rs`）と、AI が使うNEMU.の手のパーツ（`hand.rs`）が使う。演じるのは、いちどに1つだけ。
//! 押す前に使う人の承認は取らない（こうのすけ 12/7「いちいち聞かなくていい」）。止めたいときは NEMU. をクリックする（`ai/`）。

use std::cell::Cell;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use crate::messages::{send_to_body, BodyCommand, BodyEvent, Emotion, ScrollDirection};

#[cfg(test)]
mod press_contract;

/// 演じているあいだ、体で起きたことをここに流す
static INBOX: Mutex<Option<Sender<BodyEvent>>> = Mutex::new(None);
/// 演じるときに体に送る指示の id（ほかの指示と重ならないよう、大きな数から）
static NEXT_ID: AtomicU32 = AtomicU32::new(1000);

/// スクロールの動きを始めてから、後ろを向ききって手をかけるまで（`actor/timing.ts` の SCROLL_TURN_TIME 0.35 秒と、腕を上げる時間）
const SCROLL_GRAB: Duration = Duration::from_millis(450);
/// タブを開く動きを始めてから、投げた粒がはじけて紙に広がるまで（`characters/open-tab-pose.ts` の OPEN_POP。変えたら両方直す）
const OPEN_POP: Duration = Duration::from_millis(950);
/// 押す動きで、体の返事（`Touched`・`Done`）を待つ長さ
const PRESS_REPLY: Duration = Duration::from_secs(10);
/// 押す指示を送ってから、手が届く（`Touched`）までを待つ長さ。歩いていくのも押す動きの一部なので、長めにする
const PRESS_REACH: Duration = Duration::from_secs(30);
/// 手を伸ばしているあいだ、押す相手がまだあるかを確かめる間隔
const CHECK_EVERY: Duration = Duration::from_millis(200);

/// 押す流れが、押す相手に問い合わせること（`Performer::press_checked`）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Touch {
    /// まだ押してよいか（止められていないか、押す相手がいまも同じ場所にあるか）を確かめるだけ。入力は送らない
    Check,
    /// 本当に押す。1 回の押す動きで、多くても 1 回だけ呼ぶ
    Send,
}

/// 押す流れが、どこまで進んで終わったか。`Sent` の手前が、取り消しが間に合う範囲
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PressPhase {
    /// 体に押す指示を送る前に、やめた（手を上げない）
    Before,
    /// 手を伸ばしている途中で、やめた・止まった（`Touched` の前）。入力は送っていない
    Reaching,
    /// 手は届いた（`Touched`）が、押す直前の確かめで、やめた。入力は送っていない
    Touched,
    /// 境界を越えて `Touch::Send` を呼んだ。ここからは取り消さない。
    /// 押せたか分からなくても、送ったものとして扱い、送り直さない
    Sent,
}

/// 画面の物理ピクセルの点（UI Automation とマウスの座標）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
}

/// 体を使って操作を演じる役。持っているあいだ、体で起きたことを受け取る。手放すと、ほかの役が演じられる
pub struct Performer {
    app: AppHandle,
    rx: Receiver<BodyEvent>,
    /// 透明なパネルを出しているか（裏操作モード、#187）
    panel: Cell<bool>,
}

impl Performer {
    /// アプリ（確認のカードを出す・状態を見せるため）
    pub fn app(&self) -> &AppHandle {
        &self.app
    }

    /// 演じはじめる。ほかの役が演じている途中なら None
    pub fn begin(app: &AppHandle) -> Option<Self> {
        let (tx, rx) = channel();
        let mut inbox = INBOX.lock().unwrap();
        if inbox.is_some() {
            return None;
        }
        *inbox = Some(tx);
        // この先はウィンドウの場所をメインスレッドに聞く。メインスレッドも体の知らせでこのロックを待つ（`deliver`）ので、先に放す
        drop(inbox);
        // ふだん別の画面にいる設定なら、メインの画面へ来る（終わったら戻る。`screens.rs`）
        crate::screens::begin_work(app);
        // 家にいたら、体が要るので出てくる（終わったら戻る）
        crate::place::begin_work(app);
        Some(Self {
            app: app.clone(),
            rx,
            panel: Cell::new(false),
        })
    }

    pub fn say(&self, text: &str, emotion: Emotion) {
        say(&self.app, text, emotion);
    }

    /// 体の前に透明なパネルを出して、指でちょんちょん押しつづける（裏操作モード、#187）。`on` が false でしまう。
    /// 体の返事は待たない（NEMU. を隠しているあいだは、体が動かないこともあるため）
    pub fn panel(&self, on: bool) {
        if self.panel.replace(on) != on {
            send_to_body(&self.app, BodyCommand::Panel { on });
        }
    }

    /// `at` へ歩いていって手を伸ばして押す（歩くのも押す動きの一部）。手が届いたら `click` で本当に押す。押したら、体が手を戻すのは待たずに返る。
    /// 押す直前に相手を確かめないとき用（相手を確かめられるなら `press_checked`）
    pub fn press(
        &self,
        at: Point,
        adaptive: bool,
        click: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let mut click = Some(click);
        self.press_checked(at, adaptive, |touch| match touch {
            Touch::Check => Ok(()),
            Touch::Send => match click.take() {
                Some(click) => click(),
                None => Err("もう押した".into()),
            },
        })
    }

    /// `at` へ歩いていって手を伸ばして押す。`target` には、押す流れのとちゅうで
    /// `Touch::Check`（まだ押してよいか。手を上げる前・伸ばしているあいだ・押す直前）と、
    /// `Touch::Send`（本当に押す。多くても 1 回）を問い合わせる。
    /// 押す直前の確かめを通ったら、もう取り消さない（`press_flow`）。押したあとは、手を戻すのを待たずに返る
    pub fn press_checked(
        &self,
        at: Point,
        adaptive: bool,
        target: impl FnMut(Touch) -> Result<(), String>,
    ) -> Result<(), String> {
        self.same_monitor(at);
        let (x, y) = self.to_css(at)?;
        if !adaptive {
            self.walk_to(x, y)?;
        }
        let press = next_id();
        let (phase, result) = press_flow(self, press, (x, y), adaptive, crate::screen::hide_current_cursor, target);
        // 入力側で、どこまで進んで終わったか（取り消しの境界の前か後か）を残す
        match &result {
            Ok(()) => eprintln!("押す {press}：{phase:?} で終わった"),
            Err(e) => eprintln!("押す {press}：{phase:?} で終わった（{e}）"),
        }
        result
    }

    /// `at` の真下まで歩いて、`text` を打つ動きをする。そのあいだに `typing` で本当に打つ
    pub fn type_text(
        &self,
        text: &str,
        at: Option<Point>,
        typing: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let _cursor = crate::screen::hide_current_cursor();
        if let Some(at) = at {
            self.same_monitor(at);
            let (x, y) = self.to_css(at)?;
            self.walk_to(x, y)?;
        }
        let id = next_id();
        send_to_body(
            &self.app,
            BodyCommand::TypeText {
                id: Some(id),
                text: text.into(),
                x: None,
                y: None,
            },
        );
        let typed = typing();
        self.wait(Duration::from_secs(30), |e| match e {
            BodyEvent::Done { id: done, .. } if *done == id => Some(()),
            _ => None,
        })?;
        typed
    }

    /// 全身でスクロールする動きをしながら、`scrolling` で本当にスクロールする。
    /// 本当のスクロールは、後ろを向いて手をかけてから（SCROLL_GRAB のあと）。先にページが動かないように
    pub fn scroll(
        &self,
        direction: ScrollDirection,
        scrolling: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let id = next_id();
        send_to_body(
            &self.app,
            BodyCommand::Scroll {
                id: Some(id),
                direction,
                seconds: Some(1.2),
            },
        );
        if self
            .wait_until(SCROLL_GRAB, |e| match e {
                BodyEvent::Done { id: done, interrupted: true } if *done == id => Some(()),
                _ => None,
            })?
            .is_some()
        {
            return Err("スクロールする前に止められた".into());
        }
        let scrolled = scrolling();
        self.wait(Duration::from_secs(10), |e| match e {
            BodyEvent::Done { id: done, .. } if *done == id => Some(()),
            _ => None,
        })?;
        scrolled
    }

    /// ポーチから光る粒を出して投げ、`at`（新しいタブが出る場所。省くと頭の上の少し横）ではじけさせる動きをする。
    /// 粒がはじけるとき（OPEN_POP のあと）に `opening` で本当にタブを開く。
    /// 紙が消える・うなずくのは待たない（そのあいだに AI が次へ進める。次の動きが来たら、体がそこで切りかえる）
    pub fn open_tab(
        &self,
        at: Option<Point>,
        opening: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        let (x, y) = match at {
            Some(at) => {
                let (x, y) = self.to_css(at)?;
                (Some(x), Some(y))
            }
            None => (None, None),
        };
        let id = next_id();
        send_to_body(
            &self.app,
            BodyCommand::OpenTab {
                id: Some(id),
                x,
                y,
                width: None,
                height: None,
                title: None,
            },
        );
        if self
            .wait_until(OPEN_POP, |e| match e {
                BodyEvent::Done { id: done, interrupted: true } if *done == id => Some(()),
                _ => None,
            })?
            .is_some()
        {
            return Err("タブを開く前に止められた".into());
        }
        opening()
    }

    /// デバッグ用の「クリックを試す」：使う人が画面のどこかを押すのを待ち、その点（画面の物理ピクセル）を返す。
    /// 右クリックか `stopped` が true になったら None。待っているあいだ、体は画面のどこでもクリックを受け取る
    pub fn pick(&self, stopped: impl Fn() -> bool) -> Result<Option<Point>, String> {
        send_to_body(&self.app, BodyCommand::PickPoint { on: true });
        let picked = loop {
            if stopped() {
                break None;
            }
            let event = self.wait_until(Duration::from_millis(200), |e| match e {
                BodyEvent::Picked { x, y } => Some(Some((*x, *y))),
                BodyEvent::PickCancelled => Some(None),
                _ => None,
            })?;
            if let Some(picked) = event {
                break picked;
            }
        };
        send_to_body(&self.app, BodyCommand::PickPoint { on: false });
        picked.map(|(x, y)| self.to_screen(x, y)).transpose()
    }

    fn walk_to(&self, x: f64, y: f64) -> Result<(), String> {
        let walk = next_id();
        send_to_body(&self.app, BodyCommand::WalkTo { id: Some(walk), x, y });
        let arrived = self.wait(Duration::from_secs(30), |e| match e {
            BodyEvent::Done { id, interrupted } if *id == walk => Some(!interrupted),
            _ => None,
        })?;
        if arrived {
            Ok(())
        } else {
            Err("歩いている途中で止められた".into())
        }
    }

    /// 相手が別のモニターにあれば、先にそのモニターへ移る（要望33）
    fn same_monitor(&self, at: Point) {
        if self.app.get_webview_window("main").is_some_and(|w| crate::stage::go_to_point(&w, at.x, at.y)) {
            // ウィンドウの大きさ・表示倍率が変わり、体が新しい舞台の床に乗るのを待つ
            std::thread::sleep(Duration::from_millis(450));
        }
    }

    /// 画面の物理ピクセルを、NEMU. のウィンドウの左上からの CSS ピクセルにする（決定 005）
    /// NEMU. のウィンドウの拡大率（CSS ピクセル 1 つが、画面の物理ピクセルいくつか）
    pub fn scale(&self) -> f64 {
        self.app
            .get_webview_window("main")
            .and_then(|w| w.scale_factor().ok())
            .unwrap_or(1.0)
    }

    fn to_css(&self, at: Point) -> Result<(f64, f64), String> {
        let window = self
            .app
            .get_webview_window("main")
            .ok_or("NEMU. のウィンドウがない")?;
        let pos = window.inner_position().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        Ok((
            f64::from(at.x - pos.x) / scale,
            f64::from(at.y - pos.y) / scale,
        ))
    }

    /// `to_css` の逆：NEMU. のウィンドウの左上からの CSS ピクセルを、画面の物理ピクセルにする
    fn to_screen(&self, x: f64, y: f64) -> Result<Point, String> {
        let window = self
            .app
            .get_webview_window("main")
            .ok_or("NEMU. のウィンドウがない")?;
        let pos = window.inner_position().map_err(|e| e.to_string())?;
        let scale = window.scale_factor().map_err(|e| e.to_string())?;
        Ok(Point {
            x: pos.x + (x * scale).round() as i32,
            y: pos.y + (y * scale).round() as i32,
        })
    }

    /// 体からの知らせを、`pick` が Some を返すまで待つ。ほかの知らせは読み捨てる
    fn wait<T>(
        &self,
        timeout: Duration,
        pick: impl FnMut(&BodyEvent) -> Option<T>,
    ) -> Result<T, String> {
        self.wait_until(timeout, pick)?
            .ok_or_else(|| "体から返事がこなかった".to_string())
    }

    fn wait_until<T>(
        &self,
        timeout: Duration,
        pick: impl FnMut(&BodyEvent) -> Option<T>,
    ) -> Result<Option<T>, String> {
        wait_for(self, timeout, pick)
    }
}

/// 押す流れが体とやりとりするところ。テストでは偽の体に替えて、本当の入力を呼ばずに順番と回数を数える
trait Body {
    fn send(&self, command: BodyCommand);
    /// 体からの知らせを 1 つ待つ。`timeout` までに来なければ Ok(None)
    fn next(&self, timeout: Duration) -> Result<Option<BodyEvent>, String>;
}

impl Body for Performer {
    fn send(&self, command: BodyCommand) {
        send_to_body(&self.app, command);
    }

    fn next(&self, timeout: Duration) -> Result<Option<BodyEvent>, String> {
        match self.rx.recv_timeout(timeout) {
            Ok(event) => Ok(Some(event)),
            Err(RecvTimeoutError::Timeout) => Ok(None),
            Err(RecvTimeoutError::Disconnected) => Err("体から返事がこなかった".into()),
        }
    }
}

/// 体の知らせを待つあいだ、止めてと言われていないかを見る間かく
const STOP_CHECK: Duration = Duration::from_millis(200);

/// 体からの知らせを、`pick` が Some を返すまで待つ。ほかの知らせは読み捨てる。`timeout` までに来なければ Ok(None)。
/// 任せた作業を止めてと言われたら Err
fn wait_for<T>(
    body: &impl Body,
    timeout: Duration,
    mut pick: impl FnMut(&BodyEvent) -> Option<T>,
) -> Result<Option<T>, String> {
    let until = Instant::now() + timeout;
    loop {
        // 止めてと言われたら、動きが終わるのを待たずに返す（打つ動きのあいだに止めると、止まるまで 7 秒かかっていた）。
        // 押す流れでは、押す直前の境界より前ならまだ押していない。越えていたら 1 回押したまま、送り直さない
        if crate::ai::stopping() {
            return Err("止められた".into());
        }
        let left = until.saturating_duration_since(Instant::now());
        let Some(event) = body.next(left.min(STOP_CHECK))? else {
            if Instant::now() >= until {
                return Ok(None);
            }
            continue;
        };
        if let Some(value) = pick(&event) {
            return Ok(Some(value));
        }
    }
}

/// 押す流れ：手を上げる前に相手を確かめ → `PressAt` を送り、手が届く（`Touched`）まで CHECK_EVERY ごとに相手を確かめ →
/// 押す直前にもう一度確かめ（ここが取り消しの境界）→ `Touch::Send` を 1 回だけ呼び → `Release` を送って着地を待つ。
/// 境界より前にやめたら、入力は 0 回。境界を越えたら 1 回のまま、送り直さない。
/// 体の知らせは `press` の id のものだけを見る（ほかの指示の `Touched`・`Done` が遅れて・重ねて届いても読み捨てる）。
/// `hide` は本物のカーソルを隠す（押すあいだだけ見せる）。返すのは、どこまで進んだかと、結果
fn press_flow<B: Body, C>(
    body: &B,
    press: u32,
    (x, y): (f64, f64),
    adaptive: bool,
    hide: impl Fn() -> C,
    mut target: impl FnMut(Touch) -> Result<(), String>,
) -> (PressPhase, Result<(), String>) {
    // 歩いたあいだに相手が消えていたら、手を上げない
    if let Err(e) = target(Touch::Check) {
        return (PressPhase::Before, Err(e));
    }
    let cursor = if adaptive { Some(hide()) } else { None };
    body.send(BodyCommand::PressAt { id: Some(press), x, y, style: None, adaptive });
    let until = Instant::now() + PRESS_REACH;
    let touched = loop {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() {
            // 体が返事をしないので、戻るのは待たない。手が残らないように Release だけ送る
            body.send(BodyCommand::Release { id: press });
            return (PressPhase::Reaching, Err("体から返事がこなかった".into()));
        }
        let event = wait_for(body, left.min(CHECK_EVERY), |e| match e {
            BodyEvent::Touched { id } if *id == press => Some(true),
            BodyEvent::Done { id, .. } if *id == press => Some(false),
            _ => None,
        });
        match event {
            Ok(Some(touched)) => break touched,
            // 手を伸ばしているあいだに相手が消えた・止められたら、押さずに手を戻させる
            Ok(None) => {
                if let Err(e) = target(Touch::Check) {
                    return (PressPhase::Reaching, Err(withdraw(body, press, e)));
                }
            }
            // 止められた：押さずに手を戻させる
            Err(e) => return (PressPhase::Reaching, Err(withdraw(body, press, e))),
        }
    };
    if !touched {
        return (PressPhase::Reaching, Err("押す動きがクリックの前に止まった".into()));
    }
    // 手が届いたあと、押す前に体が止められていたら（つかまれたなど）、押さない。すでに届いている知らせだけを見る
    let stopped = wait_for(body, Duration::ZERO, |e| match e {
        BodyEvent::Done { id, .. } if *id == press => Some(()),
        _ => None,
    });
    match stopped {
        Ok(None) => {}
        Ok(Some(())) => return (PressPhase::Touched, Err("押す直前に押す動きが止められた".into())),
        // 作業を止められた：押さずに手を戻させる
        Err(e) => return (PressPhase::Touched, Err(withdraw(body, press, e))),
    }
    // ここが取り消しの境界：この確かめを通ったら、もう取り消さない
    if let Err(e) = target(Touch::Check) {
        return (PressPhase::Touched, Err(withdraw(body, press, e)));
    }
    drop(cursor);
    let clicked = target(Touch::Send);
    body.send(BodyCommand::Release { id: press });
    // 手を戻す・着地するのは待たない（そのあいだに AI が次へ進める。次の動きが来たら、体がそこでつなぐ）
    (PressPhase::Sent, clicked)
}

/// 押す前にやめる：伸ばしかけた手を、いまの出具合のまま引かせ（`CancelPress`。届いていたら体は `Release` と同じにする）、
/// 戻るのを待つ。入力は送らない。`reason` をそのまま返す
fn withdraw(body: &impl Body, press: u32, reason: String) -> String {
    body.send(BodyCommand::CancelPress { id: press });
    let _ = wait_for(body, PRESS_REPLY, |e| match e {
        BodyEvent::Done { id, .. } if *id == press => Some(()),
        _ => None,
    });
    reason
}

impl Drop for Performer {
    fn drop(&mut self) {
        self.panel(false);
        // 役を手放す前に終わらせる。あとにすると、すぐ始まった次の作業を「終わった」にしてしまう
        crate::place::end_work(&self.app);
        crate::screens::end_work(&self.app);
        *INBOX.lock().unwrap() = None;
    }
}

/// 体で起きたことを、演じている役に渡す。演じている役がいて受け取ったら true
pub fn deliver(event: &BodyEvent) -> bool {
    match INBOX.lock().unwrap().as_ref() {
        Some(tx) => tx.send(event.clone()).is_ok(),
        None => false,
    }
}

/// その場で体の前を押す、ani_クリック の動きをする（キーを押すときなど。終わるのは待たない）
pub fn tap(app: &AppHandle) {
    send_to_body(app, BodyCommand::Tap { id: None, x: None, y: None, front: true });
}

pub fn say(app: &AppHandle, text: &str, emotion: Emotion) {
    send_to_body(
        app,
        BodyCommand::Say {
            id: None,
            text: text.into(),
            emotion: Some(emotion),
        },
    );
}

fn next_id() -> u32 {
    NEXT_ID.fetch_add(1, Ordering::Relaxed)
}

/// 押す流れの順番と入力の回数（依頼文の受け入れテスト 01〜06・09・10 の入力側）。
/// 本当の体・マウスは使わず、偽の体と偽の押す相手で数える
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::collections::VecDeque;

    const ID: u32 = 7;
    const OLD: u32 = 6;

    /// 偽の体：送られた指示を残し、指示を受けたら決めた知らせを順に返す。知らせが尽きたら「待っても来なかった」
    struct FakeBody {
        queue: RefCell<VecDeque<BodyEvent>>,
        on_press: Vec<BodyEvent>,
        on_release: Vec<BodyEvent>,
        sent: RefCell<Vec<BodyCommand>>,
    }

    impl FakeBody {
        /// `waiting`：押しはじめる前から届いている知らせ。`on_press`・`on_release`：その指示を受けたあとに届く知らせ
        fn new(waiting: Vec<BodyEvent>, on_press: Vec<BodyEvent>, on_release: Vec<BodyEvent>) -> Self {
            Self {
                queue: RefCell::new(waiting.into()),
                on_press,
                on_release,
                sent: RefCell::new(Vec::new()),
            }
        }

        fn presses(&self) -> usize {
            self.sent.borrow().iter().filter(|c| matches!(c, BodyCommand::PressAt { .. })).count()
        }

        fn releases(&self, of: u32) -> usize {
            self.sent
                .borrow()
                .iter()
                .filter(|c| matches!(c, BodyCommand::Release { id } if *id == of))
                .count()
        }

        /// 押す前にやめた（手を引かせた）回数
        fn cancels(&self, of: u32) -> usize {
            self.sent
                .borrow()
                .iter()
                .filter(|c| matches!(c, BodyCommand::CancelPress { id } if *id == of))
                .count()
        }
    }

    impl Body for FakeBody {
        fn send(&self, command: BodyCommand) {
            let reply = match &command {
                BodyCommand::PressAt { .. } => self.on_press.clone(),
                // 手を引かせても、戻ったら Done が来る（戻し方が違うだけ）
                BodyCommand::Release { .. } | BodyCommand::CancelPress { .. } => self.on_release.clone(),
                _ => Vec::new(),
            };
            self.queue.borrow_mut().extend(reply);
            self.sent.borrow_mut().push(command);
        }

        fn next(&self, _timeout: Duration) -> Result<Option<BodyEvent>, String> {
            Ok(self.queue.borrow_mut().pop_front())
        }
    }

    fn touched(id: u32) -> BodyEvent {
        BodyEvent::Touched { id }
    }

    fn done(id: u32, interrupted: bool) -> BodyEvent {
        BodyEvent::Done { id, interrupted }
    }

    /// 押す流れを 1 回動かす。`gone_at` 回目の確かめから「相手が消えた」と答える。
    /// 返すのは、どこまで進んだか・結果・確かめた回数・本当に押した回数
    fn run(body: &FakeBody, gone_at: Option<usize>) -> (PressPhase, Result<(), String>, usize, usize) {
        let checks = Cell::new(0);
        let sends = Cell::new(0);
        let (phase, result) = press_flow(body, ID, (0.0, 0.0), true, || (), |touch| match touch {
            Touch::Check => {
                checks.set(checks.get() + 1);
                if gone_at.is_some_and(|n| checks.get() >= n) {
                    Err("押す相手が消えた".into())
                } else {
                    Ok(())
                }
            }
            Touch::Send => {
                sends.set(sends.get() + 1);
                Ok(())
            }
        });
        (phase, result, checks.get(), sends.get())
    }

    /// 01：相手が残っていれば 1 回だけ押し、手を戻す合図を送る
    #[test]
    fn press_sends_once_when_target_stays() {
        let body = FakeBody::new(vec![], vec![touched(ID)], vec![done(ID, false)]);
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Sent);
        assert!(result.is_ok());
        assert_eq!(sends, 1);
        assert_eq!(body.presses(), 1);
        assert_eq!(body.releases(ID), 1);
    }

    /// 02：手を上げる前に相手が消えていたら、押す指示も送らず 0 回
    #[test]
    fn press_skips_when_target_gone_before_reaching() {
        let body = FakeBody::new(vec![], vec![touched(ID)], vec![done(ID, false)]);
        let (phase, result, _, sends) = run(&body, Some(1));
        assert_eq!(phase, PressPhase::Before);
        assert!(result.is_err());
        assert_eq!(sends, 0);
        assert_eq!(body.presses(), 0);
    }

    /// 03：手を伸ばしている途中で相手が消えたら、押さずに手を戻させる（0 回）
    #[test]
    fn press_withdraws_when_target_gone_while_reaching() {
        // Touched がまだ来ないうちに、2 回目の確かめで消える
        let body = FakeBody::new(vec![], vec![], vec![done(ID, false)]);
        let (phase, result, _, sends) = run(&body, Some(2));
        assert_eq!(phase, PressPhase::Reaching);
        assert!(result.is_err());
        assert_eq!(sends, 0);
        // 押し終えた戻し方（Release）ではなく、伸ばしかけた手を引かせる（CancelPress）
        assert_eq!(body.cancels(ID), 1);
        assert_eq!(body.releases(ID), 0);
    }

    /// 04・05：手が届いた（Touched）あとでも、押す直前の確かめで消えていれば押さない（0 回）
    #[test]
    fn press_withdraws_when_target_gone_after_touched() {
        let body = FakeBody::new(vec![], vec![touched(ID)], vec![done(ID, false)]);
        let (phase, result, checks, sends) = run(&body, Some(2));
        assert_eq!(phase, PressPhase::Touched);
        assert!(result.is_err());
        assert_eq!(checks, 2);
        assert_eq!(sends, 0);
        assert_eq!(body.cancels(ID), 1);
        assert_eq!(body.releases(ID), 0);
    }

    /// 09：手が届いたあと、押す前に体が止められた（つかまれたなど）なら押さない（0 回）
    #[test]
    fn press_skips_when_body_stopped_after_touched() {
        let body = FakeBody::new(vec![], vec![touched(ID), done(ID, true)], vec![]);
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Touched);
        assert!(result.is_err());
        assert_eq!(sends, 0);
    }

    /// 体が Touched より先に止まったら（Done が先）、押さない（0 回）
    #[test]
    fn press_skips_when_done_comes_first() {
        let body = FakeBody::new(vec![], vec![done(ID, true), touched(ID)], vec![]);
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Reaching);
        assert!(result.is_err());
        assert_eq!(sends, 0);
    }

    /// 06：押したあと、Touched・Done が遅れて重ねて届いても、押すのは 1 回のまま
    #[test]
    fn press_ignores_repeated_touched_and_done() {
        let body = FakeBody::new(
            vec![],
            vec![touched(ID), touched(ID)],
            vec![touched(ID), done(ID, false), done(ID, false)],
        );
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Sent);
        assert!(result.is_ok());
        assert_eq!(sends, 1);
        assert_eq!(body.releases(ID), 1);
    }

    /// 06：押したあと体から返事がこなくても、押したものとして Ok を返す（送り直させない）
    #[test]
    fn press_keeps_sent_when_body_does_not_return() {
        let body = FakeBody::new(vec![], vec![touched(ID)], vec![]);
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Sent);
        assert!(result.is_ok());
        assert_eq!(sends, 1);
    }

    /// 10：前の指示の Touched・Done が遅れて混ざっても、それでは押さず・戻さず、今の指示の知らせだけで進む
    #[test]
    fn press_ignores_other_ids() {
        let body = FakeBody::new(
            vec![touched(OLD), done(OLD, false)],
            vec![done(OLD, true), touched(OLD), touched(ID)],
            vec![touched(OLD), done(OLD, false), done(ID, false)],
        );
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Sent);
        assert!(result.is_ok());
        assert_eq!(sends, 1);
        assert_eq!(body.releases(OLD), 0);
        assert_eq!(body.cancels(OLD), 0);
        assert_eq!(body.releases(ID), 1);
    }

    /// 10：前の指示の Done が、今の指示の手が届く前に来ても、今の指示を止めたことにしない
    #[test]
    fn press_ignores_old_done_before_touched() {
        let body = FakeBody::new(vec![], vec![done(OLD, true), touched(ID), done(OLD, false)], vec![done(ID, false)]);
        let (phase, result, _, sends) = run(&body, None);
        assert_eq!(phase, PressPhase::Sent);
        assert!(result.is_ok());
        assert_eq!(sends, 1);
    }
}
