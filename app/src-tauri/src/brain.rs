//! 頭：体で起きたことを受け取り、NEMU. が次に何をするかを決める。
//! いまは、クリックされたら「！」と言うだけ。ルーティン（`routine.rs`）が「！」を出していたら、話したかったことを話す。操作を演じているあいだ（`perform.rs`）は、体で起きたことをそちらに渡す。
//! AI に操作を任せているあいだ（`ai/`）にクリックされたら：「！」が出ていれば、その話をするだけ（止めない）。
//! 出ていなければ「止める？」と聞き、少しのあいだにもう一回クリックされたら、任せるのをやめる。
//! NEMU. のそばの「止める」（#434）が押されたら、聞かずにすぐやめる。
//! チャットのウィンドウが開いていたら、クリックで最小化する（「！」は言わない。閉じるとアプリが終わるので閉じない）。
//! 返事のしかたを変えるときは、ブラウザ用のダミー `app/src/backend-mock.ts` も合わせる。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::AppHandle;

use crate::messages::{send_to_body, BodyCommand, BodyEvent, Emotion};
use crate::{ai, perform, place, routine, settings, tray};

/// AI に任せているあいだに「止める？」と聞いた時刻
static STOP_ASKED: Mutex<Option<Instant>> = Mutex::new(None);
/// 「止める？」と聞いてから、もう一回押したら止めるまでの長さ
const STOP_CONFIRM: Duration = Duration::from_secs(5);

/// 「止める？」と聞いてから `STOP_CONFIRM` のうちに押されたか
fn second_click(asked: Option<Instant>, now: Instant) -> bool {
    asked.is_some_and(|at| now.duration_since(at) <= STOP_CONFIRM)
}

/// 体で起きたことを受け取る（フロントエンドから呼ぶコマンド）
#[tauri::command]
pub fn body_event(app: AppHandle, event: BodyEvent) {
    if tray::is_quitting() {
        match event {
            // 起動中に終了が選ばれた場合は、体の準備ができた時点でも指示を送る。
            BodyEvent::Ready => send_to_body(&app, tray::quit_command()),
            BodyEvent::QuitFinished => {
                crate::chat::shutdown();
                app.exit(0)
            }
            _ => {}
        }
        return;
    }
    // 影のつけ外しは、デモが動いていてもメニューのチェックに映す
    if let BodyEvent::Shadow { on } = event {
        tray::show_shadow(&app, on);
        return;
    }
    // メモリで数えるだけ。頭脳に渡すかは、使う人のスイッチで決まる（`see::signs`）
    if let BodyEvent::Handled { how, ms, side } = event {
        crate::see::signs::touched(&app, how, ms, side);
        return;
    }
    // NEMU. のそばの「止める」（#434）：1 回で止める。タスクトレイの「AI を止める」と同じ
    if matches!(event, BodyEvent::StopTask) {
        ai::stop();
        return;
    }
    // AI に任せているときのクリック：「！」の話が先。止めるのは、聞いてからもう一回押されたときだけ
    // （「！」を押したら作業が止まった、という指摘。12/10）
    if matches!(event, BodyEvent::Clicked) && ai::is_running() {
        if routine::deliver(&app) {
            return;
        }
        let now = Instant::now();
        let mut asked = STOP_ASKED.lock().unwrap_or_else(|e| e.into_inner());
        if second_click(*asked, now) {
            *asked = None;
            ai::stop();
        } else {
            *asked = Some(now);
            perform::say(&app, "作業を止める？ 止めるなら、もう一回押してね", Emotion::Surprised);
        }
        return;
    }
    // 家に戻るけむりが晴れたら、体のウィンドウを隠す
    if matches!(event, BodyEvent::Left) {
        place::left(&app);
        return;
    }
    // 起動して体の準備ができたら、ネムがデスクトップに出てくる（#658）
    if matches!(event, BodyEvent::Ready) {
        place::body_ready(&app);
        return;
    }
    if perform::deliver(&event) {
        return;
    }
    // 離した場所が家の上かを HOME に確認してもらう
    if let BodyEvent::Dropped { x, y } = event {
        place::dropped(&app, x, y);
        return;
    }
    // 「！」を出していたら、話したかったことを話す（ルーティン #162）
    if matches!(event, BodyEvent::Clicked) && routine::deliver(&app) {
        return;
    }
    // チャットのウィンドウが開いていたら、クリックで最小化する
    if matches!(event, BodyEvent::Clicked) && settings::minimize_settings(&app) {
        return;
    }
    match event {
        BodyEvent::Clicked => send_to_body(
            &app,
            BodyCommand::Say {
                id: None,
                text: "！".into(),
                emotion: Some(Emotion::Surprised),
            },
        ),
        // デモの外で押す動きを試したとき（開発者ツールから pressAt を送ったとき）は、本当には押さずにすぐ戻す
        BodyEvent::Touched { id } => send_to_body(&app, BodyCommand::Release { id }),
        BodyEvent::Ready
        | BodyEvent::Done { .. }
        | BodyEvent::Shadow { .. }
        | BodyEvent::QuitFinished
        | BodyEvent::Picked { .. }
        | BodyEvent::PickCancelled
        | BodyEvent::Dropped { .. }
        | BodyEvent::StopTask
        | BodyEvent::Handled { .. }
        | BodyEvent::Left => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_only_on_a_second_click_soon_after_asking() {
        let now = Instant::now();
        assert!(!second_click(None, now));
        assert!(second_click(Some(now), now + Duration::from_secs(2)));
        assert!(!second_click(Some(now), now + Duration::from_secs(6)));
    }
}
