//! 定型の操作のデモ：NEMU. が Chrome で新規タブを開き、「明日の天気」を検索する（#85 のモック v2 と同じタスク）。
//! 押すたびに「押す場所を先に取る → 真下まで歩く → 手を伸ばして（届かなければジャンプして）押す」。
//! 操作の中身は決まっている。AI が画面を見て操作を決めるのは `ai/`・`hand.rs`（#14）。

use std::time::Duration;

use tauri::AppHandle;

use crate::chrome::{Chrome, Step};
use crate::messages::Emotion;
use crate::perform::{self, Performer, Point};

/// 検索する言葉
const QUERY: &str = "明日の天気";

/// デモを始める（タスクトレイのメニューから呼ぶ）。ほかの操作を演じている途中なら何もしない
pub fn start(app: &AppHandle) {
    let Some(performer) = Performer::begin(app) else {
        perform::say(app, "いま操作しているところだよ", Emotion::Relaxed);
        return;
    };
    std::thread::spawn(move || {
        if let Err(e) = run(&performer) {
            performer.say(&format!("うまくいかなかった…（{e}）"), Emotion::Sad);
        }
    });
}

fn run(performer: &Performer) -> Result<(), String> {
    performer.say("Chrome を開くね", Emotion::Happy);
    let chrome = Chrome::open()?;
    performer.say("新しいタブを開くよ", Emotion::Happy);
    // 新しいタブのボタンをめがけて、ポーチから出した粒を投げる。はじけたときに本当に開く（#344）
    let target = chrome.locate(Step::NewTab)?;
    let at = Point { x: target.x, y: target.y };
    performer.open_tab(Some(at), || chrome.press(Step::NewTab, &target, None))?;
    // 新しいタブのアドレスバーが出るのを待つ
    std::thread::sleep(Duration::from_millis(800));
    performer.say(&format!("ここに「{QUERY}」を入れて調べるよ"), Emotion::Happy);
    operate(performer, &chrome, Step::Address, Some(QUERY))?;
    performer.say(&format!("「{QUERY}」を調べたよ！"), Emotion::Happy);
    Ok(())
}

/// 1つの操作：押す場所を先に取る → 真下まで歩く → 押す
fn operate(
    performer: &Performer,
    chrome: &Chrome,
    step: Step,
    text: Option<&str>,
) -> Result<(), String> {
    let target = chrome.locate(step)?;
    let at = Point {
        x: target.x,
        y: target.y,
    };
    performer.press(at, false, || chrome.press(step, &target, text))
}
