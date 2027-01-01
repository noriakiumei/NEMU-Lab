//! ani_ポケットにしまう（#123）：ふだんの Chrome でタブやウィンドウを閉じたら、NEMU. がそれをぽんっと小さくして、腰のポーチにしまう。
//! 演じるのは、AI に任せた作業のあいだに閉じたときだけ（#369。使う人が自分で閉じたときは演じない）。
//! 閉じたこと・戻したことは NEMU. の Chrome 拡張が知らせてくる（`extension.rs`、`app/chrome-extension/background.js`）。
//!
//! 出来事は 4 つに分けて扱う（#51）。
//! - 閉じようとした：拡張には届かない（「このサイトを離れますか？」で取り消したら、何も起きない）
//! - 実際に閉じた：拡張の `chrome.tabs.onRemoved`。ここに `closed` として届く
//! - NEMU. が気づいた：ここで知らせを数えて体に送り、体が "pocket" の指示を受け取ったとき
//! - しまい終えた：体の中で、紙がポーチに入りきったとき（`app/src/characters/pocket-pose.ts` の POCKET_STORED など）
//!
//! 知らせは捨てない。続けて閉じた分は、体が「手もとの紙に重ねて束にする」か「しまい終えてから 1 回だけまとめてしまう」。
//! ここでは、どの知らせを 1 つの束にまとめたかをログに残す。

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::messages::{send_to_body, BodyCommand};

/// 前の知らせからこの長さのうちに届いた「閉じた」は、同じ束として数える（ani_ポケットにしまう の長さ。`pocket-pose.ts` の POCKET_TIME）
const GAP: Duration = Duration::from_millis(1950);
/// 最後に閉じてからこの長さのうちに戻った（復元した）ときだけ、体に知らせる。
/// ani_たたんでしまう の長さ（`pocket-fold-pose.ts` の POCKET_FOLD_TIME、3.6 秒）より少し長く。それより後は、しまい終えている
const RESTORE_WINDOW: Duration = Duration::from_millis(4000);
/// 1 つの知らせで数える枚数の上限（ウィンドウごと閉じたとき）
const TABS_MAX: u64 = 99;
/// 紙のタブに書く名前の長さ（文字）
const TITLE_MAX: usize = 40;

/// 続けて閉じた知らせの束（ログで、どの知らせをまとめたかを説明する）
#[derive(Debug, Clone, Copy, PartialEq)]
struct Batch {
    /// 起動してから何番目の束か
    number: u32,
    /// 束に入った知らせの数と、タブの枚数（ウィンドウごと閉じたら、1 つの知らせで何枚も）
    notices: u32,
    tabs: u32,
    /// 最後に「閉じた」が届いたとき
    last: Instant,
}

static BATCH: Mutex<Option<Batch>> = Mutex::new(None);

/// 「閉じた」を束に入れる。前の知らせから GAP より短ければ同じ束、長ければ新しい束
fn add_to_batch(prev: Option<Batch>, now: Instant, tabs: u32) -> Batch {
    match prev {
        Some(b) if now.saturating_duration_since(b.last) < GAP => {
            Batch { notices: b.notices + 1, tabs: b.tabs + tabs, last: now, ..b }
        }
        _ => Batch { number: prev.map_or(1, |b| b.number + 1), notices: 1, tabs, last: now },
    }
}

/// 戻ったタブを体に知らせるか（最後に閉じてから RESTORE_WINDOW のうちだけ。それより後は、しまい終えている）
fn restore_matters(last_close: Option<Instant>, now: Instant) -> bool {
    last_close.is_some_and(|t| now.saturating_duration_since(t) < RESTORE_WINDOW)
}

/// 知らせの枚数（ウィンドウごと閉じたらタブの数。古い拡張は送らないので 1）
fn tabs_of(notice: &Value) -> u32 {
    notice["tabs"].as_u64().map_or(1, |n| n.clamp(1, TABS_MAX) as u32)
}

fn title_of(notice: &Value) -> String {
    notice["title"].as_str().unwrap_or("").chars().take(TITLE_MAX).collect()
}

/// 拡張から「閉じた」が届いた。演じるのは、AI に任せた作業のあいだだけ（#369）。
/// 使う人が自分で閉じたときと、裏で操作しているとき（裏操作モード・NEMU. を隠している・全画面のアプリが前にある）は演じない。
/// AI の作業中に使う人が閉じたタブは、AI が閉じたものと見分けられないので、演じる（見積もり）。
/// 体には、知らせごとにすぐ送る（まとめて 1 回の演技にするのは体）。押した手が戻りきる前に届いたら、体はそこでしまう動きに切りかえる
pub fn closed(app: &AppHandle, notice: &Value) {
    let tabs = tabs_of(notice);
    let title = title_of(notice);
    let window = if notice["window"].as_bool() == Some(true) { "、ウィンドウごと" } else { "" };
    if !crate::ai::is_running() {
        eprintln!("[pocket] 閉じた「{title}」（{tabs} 枚{window}）：AI に任せた作業のあいだではないので演じない");
        return;
    }
    if crate::ai::backstage(app) {
        eprintln!("[pocket] 閉じた「{title}」（{tabs} 枚{window}）：裏で操作しているので演じない");
        return;
    }
    let batch = BATCH
        .lock()
        .map(|mut last| {
            let next = add_to_batch(*last, Instant::now(), tabs);
            *last = Some(next);
            next
        })
        .ok();
    match batch {
        Some(b) if b.notices > 1 => eprintln!(
            "[pocket] 閉じた「{title}」（{tabs} 枚{window}）：束 {} の {} 通目としてまとめる（束は計 {} 枚。体は手もとの紙に重ねるか、しまい終えてから 1 回だけしまう）",
            b.number, b.notices, b.tabs
        ),
        Some(b) => eprintln!("[pocket] 閉じた「{title}」（{tabs} 枚{window}）：束 {} を始める", b.number),
        None => {}
    }
    let rect = rect_of(app, &notice["bounds"]);
    send_to_body(
        app,
        BodyCommand::PocketNotice {
            x: rect.map(|r| r.0),
            y: rect.map(|r| r.1),
            width: rect.map(|r| r.2),
            height: rect.map(|r| r.3),
            title: Some(title),
            count: tabs,
            restored: false,
        },
    );
}

/// 拡張から「閉じたタブが戻った（Ctrl+Shift+T などで復元した）」が届いた。
/// 紙がまだ手もとなら、体がしまうのをやめる。しまい終えていれば何もしない（ウィンドウを開き直したり、前に出したりはしない）
pub fn restored(app: &AppHandle, notice: &Value) {
    let title = title_of(notice);
    let last = BATCH.lock().ok().and_then(|b| b.map(|b| b.last));
    if !restore_matters(last, Instant::now()) {
        eprintln!("[pocket] 戻った「{title}」：しまい終えているので、何もしない");
        return;
    }
    eprintln!("[pocket] 戻った「{title}」：紙がまだ手もとなら、1 枚減らすか、しまうのをやめる（決めるのは体）");
    send_to_body(
        app,
        BodyCommand::PocketNotice { x: None, y: None, width: None, height: None, title: Some(title), count: 1, restored: true },
    );
}

/// Chrome のウィンドウの場所（画面の CSS ピクセル）を、NEMU. のウィンドウの左上からの CSS ピクセルの、真ん中と大きさにする。
/// 画面ごとに拡大率がちがうと、少しずれる（見積もり）
fn rect_of(app: &AppHandle, bounds: &Value) -> Option<(f64, f64, f64, f64)> {
    let left = bounds["left"].as_f64()?;
    let top = bounds["top"].as_f64()?;
    let width = bounds["width"].as_f64()?;
    let height = bounds["height"].as_f64()?;
    let window = app.get_webview_window("main")?;
    let pos = window.inner_position().ok()?;
    let scale = window.scale_factor().ok()?;
    let x = left - f64::from(pos.x) / scale;
    let y = top - f64::from(pos.y) / scale;
    Some((x + width / 2.0, y + height / 2.0, width, height))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn counts_closes_in_a_row_as_one_batch() {
        let t0 = Instant::now();
        let first = add_to_batch(None, t0, 1);
        assert_eq!((first.number, first.notices, first.tabs), (1, 1, 1));
        // 続けて閉じた分は、同じ束に数える（捨てない）
        let second = add_to_batch(Some(first), t0 + Duration::from_millis(300), 1);
        assert_eq!((second.number, second.notices, second.tabs), (1, 2, 2));
        // 前の知らせから数えるので、続くかぎり束はのびる
        let third = add_to_batch(Some(second), t0 + Duration::from_millis(2100), 4);
        assert_eq!((third.number, third.notices, third.tabs), (1, 3, 6));
        // 間があいたら、新しい束
        let next = add_to_batch(Some(third), t0 + Duration::from_millis(2100) + GAP, 1);
        assert_eq!((next.number, next.notices, next.tabs), (2, 1, 1));
    }

    #[test]
    fn tells_the_body_about_restores_only_soon_after_closing() {
        let t0 = Instant::now();
        assert!(!restore_matters(None, t0));
        assert!(restore_matters(Some(t0), t0 + Duration::from_millis(500)));
        assert!(!restore_matters(Some(t0), t0 + RESTORE_WINDOW));
    }

    #[test]
    fn reads_tab_counts_from_notices() {
        assert_eq!(tabs_of(&json!({ "type": "closed" })), 1);
        assert_eq!(tabs_of(&json!({ "tabs": 0 })), 1);
        assert_eq!(tabs_of(&json!({ "tabs": 5 })), 5);
        assert_eq!(tabs_of(&json!({ "tabs": 5000 })), TABS_MAX as u32);
        assert_eq!(title_of(&json!({ "title": "あ".repeat(60) })).chars().count(), TITLE_MAX);
    }
}
