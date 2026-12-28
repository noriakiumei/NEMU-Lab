//! まわりで気づいたことを、1 か所にまとめる（NEMU-Lab #313。決定 096）。いまは音だけ。
//! 1 件は「何か（札）・どれだけ確かか・出どころ・始まり・続いた長さ・手がかり」。音のほかの情報も、同じ欄で足せるようにしておく。
//! メモリーにだけ置き、ファイルにも外にも出さない。聞き取ったことばは入れない。頭脳にはまだ渡さない

#[cfg(windows)]
pub mod ear;
pub mod mic;
mod pc;
mod shelf;

pub use shelf::{Cues, Notice, Shelf, Source, Sure, What};

use serde::Serialize;
use std::{
    sync::{Mutex, MutexGuard},
    time::Instant,
};
use tauri::{AppHandle, Emitter};

static SHELF: Mutex<Shelf> = Mutex::new(Shelf::new());
static START: Mutex<Option<Instant>> = Mutex::new(None);

fn shelf() -> MutexGuard<'static, Shelf> {
    SHELF.lock().unwrap_or_else(|e| e.into_inner())
}

/// アプリを開いてからの秒
pub fn seconds() -> f64 {
    START.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(Instant::now).elapsed().as_secs_f64()
}

/// `at` は、アプリを開いてからの何秒か
pub fn seconds_at(at: Instant) -> f64 {
    seconds() - at.elapsed().as_secs_f64()
}

/// 棚を変え、変わっていれば、全部のウィンドウに知らせる（中身は `notices` と同じ）
#[cfg_attr(not(windows), allow(dead_code))]
pub fn change(app: &AppHandle, work: impl FnOnce(&mut Shelf) -> bool) -> bool {
    let changed = work(&mut shelf());
    if changed {
        let _ = app.emit("notices", notices());
    }
    changed
}

/// いま続いているもの
#[allow(dead_code)] // 反応を選ぶところ（#314）が読む
pub fn now() -> Vec<Notice> {
    shelf().now().to_vec()
}

/// 曲を忘れるよう言われた。題名を消す
pub fn forget_titles() {
    shelf().forget_titles();
}

/// 題名を消した回数（`pc::Scene::forgets`）
#[cfg(windows)]
fn forgets() -> u32 {
    shelf().forgets()
}

/// 画面に返す 1 件
#[derive(Clone, Serialize)]
pub struct Shown {
    what: What,
    sure: Sure,
    from: Source,
    /// 始まった日時
    at: String,
    seconds: f64,
    going: bool,
    cues: Cues,
}

/// いま聞こえている音と、少し前の音（新しい順）
#[cfg_attr(not(windows), allow(dead_code))]
pub fn notices() -> Vec<Shown> {
    let now = seconds();
    let clock = chrono::Local::now();
    let show = |notice: &Notice| Shown {
        what: notice.what,
        sure: notice.sure,
        from: notice.from,
        at: (clock - chrono::Duration::milliseconds(((now - notice.began) * 1000.0) as i64)).to_rfc3339_opts(chrono::SecondsFormat::Secs, false),
        seconds: notice.ended - notice.began,
        going: notice.going,
        cues: notice.cues.clone(),
    };
    let shelf = shelf();
    shelf.now().iter().chain(shelf.past(now)).map(show).collect()
}
