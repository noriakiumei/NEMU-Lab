//! ウィンドウの中のパーツを UI Automation で読むところ。よじ上る先（`frames.rs`）と地面認識モードの地面（`grounds.rs`）は、
//! 同じ 1 回の読み取りから作る（#450。前は 2 か所が同じウィンドウの木を別々に読んでいた）。
//!
//! ウィンドウの一覧と重なりの順は画面の地図（`crate::desk`）から取り、見えているウィンドウを前から順に読む。
//! スレッドを分けて同時に読むと、アプリの終了のときに UIAutomationCore.dll の後片づけが終わらないことがあるので、並べては読まない。
//! 前のウィンドウにすっかり隠れたウィンドウは読まない。
//! 1 つのウィンドウの中は、キャッシュの要求（TreeScope::Subtree）で木をまとめて 1 回で読み、手もとでたどる。
//! - よじ上る先：スクロールする場所（ScrollPattern のあるもの・ページ表示部分）の中へも入り、その場所の外にはみ出たパーツを除く
//! - 地面：スクロールする場所の中へは入らない（中身はスクロールで動く）。画面の外にあるパーツの中へも入らない
//!
//! 読んだ結果は、ウィンドウの並びと枠が変わらず、読んでから `FRESH` 秒のあいだなら使い回す。
//! 同時に頼まれたら（地面を読んでいるあいだに、よじ上る先を頼まれたなど）、あとのほうは先の読み取りが終わるのを待って、その結果を使う。

use std::sync::Mutex;
use std::time::Instant;

use uiautomation::types::{ControlType, UIProperty};
use uiautomation::variants::Variant;
use uiautomation::core::UICacheRequest;
use uiautomation::{UIAutomation, UIElement};

use super::frames::{cache_request, check_frame, dedup, desktop_icons, frame_kind, hwnd, rect_of, MAX_PER_WINDOW};
use super::grounds::{check_ground, merge};
use super::system::{client, process_name};
use super::Com;
use crate::blocked::is_blocked;
use crate::desk::{self, Rect};
use crate::screen::front_point::visible_regions;
use crate::screen::{Frame, Ground};

/// 見るウィンドウの数（前から）。地面は前の `GROUND_WINDOWS` 個だけ
const MAX_WINDOWS: usize = 8;
const GROUND_WINDOWS: usize = 6;
/// 1 つのウィンドウでたどる要素の数。地面は、スクロールする場所の外の要素を `GROUND_NODES` 個まで
const MAX_NODES: usize = 6000;
const GROUND_NODES: usize = 4000;
/// 読むのにかける時間の目安（秒）。越えたら、それまでに見つけたものを返す
const BUDGET: f64 = 1.5;
/// 読んだ結果を使い回す長さ（秒）。ページをスクロールするとよじ上る先は動くので、短くする
const FRESH: f64 = 1.5;

/// 1 回の読み取りで見つけたもの
#[derive(Clone, Default)]
struct Parts {
    frames: Vec<Frame>,
    grounds: Vec<Ground>,
}

/// 使い回すための、前の読み取り
struct Last {
    at: Instant,
    /// 読んだときのウィンドウの並びと枠（これが変わったら使わない）
    desk: Vec<(isize, Rect, bool)>,
    own: u32,
    blocked: Vec<String>,
    scale: f64,
    parts: Parts,
}

static LAST: Mutex<Option<Last>> = Mutex::new(None);
/// 読んでいるあいだ持つ。同時に 2 回読まないため
static READING: Mutex<()> = Mutex::new(());

/// 画面に見えている、よじ上れそうな枠
pub fn find_frames(own: u32, blocked: &[String], scale: f64) -> Result<Vec<Frame>, String> {
    Ok(parts(own, blocked, scale)?.frames)
}

/// 画面に見えているウィンドウの中の地面
pub fn find_grounds(own: u32, blocked: &[String], scale: f64) -> Result<Vec<Ground>, String> {
    Ok(parts(own, blocked, scale)?.grounds)
}

fn desk_key() -> Vec<(isize, Rect, bool)> {
    desk::windows().into_iter().map(|w| (w.hwnd, w.rect, w.minimized)).collect()
}

/// 前の読み取りが使えればそれを、なければ読む
fn parts(own: u32, blocked: &[String], scale: f64) -> Result<Parts, String> {
    let fresh = |key: &[(isize, Rect, bool)]| {
        let last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        last.as_ref()
            .filter(|l| {
                l.at.elapsed().as_secs_f64() <= FRESH
                    && l.own == own
                    && l.blocked == blocked
                    && l.scale == scale
                    && l.desk == key
            })
            .map(|l| l.parts.clone())
    };
    if let Some(parts) = fresh(&desk_key()) {
        return Ok(parts);
    }
    let _reading = READING.lock().unwrap_or_else(|e| e.into_inner());
    // 待っているあいだに、ほかの呼び出しが読み終えていることがある
    let key = desk_key();
    if let Some(parts) = fresh(&key) {
        return Ok(parts);
    }
    let parts = read(own, blocked, scale)?;
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) =
        Some(Last { at: Instant::now(), desk: key, own, blocked: blocked.to_vec(), scale, parts: parts.clone() });
    Ok(parts)
}

/// 読むウィンドウ 1 つ分の仕事
struct Job {
    hwnd: isize,
    /// 見えている枠。デスクトップのアイコンは、読むときに UI Automation から取る（`None`）
    frame: Option<Rect>,
    /// 前にあるウィンドウの見えている枠
    front: Vec<Rect>,
    grounds_on: bool,
}

/// 前にあるウィンドウの裏に、すっかり隠れているか
fn covered(rect: Rect, fronts: &[Rect]) -> bool {
    visible_regions(rect, fronts).is_empty()
}

/// 見えているウィンドウを前から順に読む。`own` は NEMU. のプロセス（自分の体は読まない）、`scale` は拡大率（大きさの判定に使う）
fn read(own: u32, blocked: &[String], scale: f64) -> Result<Parts, String> {
    let own_name = if own == 0 { String::new() } else { process_name(own) };
    // 前にあるウィンドウの見えている枠（タスクバー・最前面のもの・NEMU. のチャットと設定もふくむ）。この裏に隠れたものは使わない
    let mut front: Vec<Rect> = Vec::new();
    let mut jobs: Vec<Job> = Vec::new();
    let mut read = 0;
    for window in desk::windows().into_iter().filter(|w| !w.minimized) {
        // NEMU. の体のウィンドウは画面全体をおおう透明なウィンドウなので、読まず、ほかのものを隠すものにも数えない
        if window.body {
            continue;
        }
        // NEMU. のチャットと設定のウィンドウは読まないが、後ろのものを隠すものには数える
        if window.pid == own {
            front.push(window.rect);
            continue;
        }
        // 試すときに別の作業コピーの NEMU. が同時に動いていることもあるので、同じ実行ファイルの名前のものも飛ばす
        if !own_name.is_empty() && process_name(window.pid).eq_ignore_ascii_case(&own_name) {
            continue;
        }
        // タスクバーの中は読まない（床としてフロントエンドが持っている）。前にあるものとしてだけ数える。
        // すっかり隠れたウィンドウは、読んでも使えるパーツがないので読まない
        let skip = covered(window.rect, &front);
        if !window.taskbar && read < MAX_WINDOWS && !skip {
            read += 1;
            if !is_blocked(&process_name(window.pid), blocked) {
                jobs.push(Job { hwnd: window.hwnd, frame: Some(window.rect), front: front.clone(), grounds_on: read <= GROUND_WINDOWS });
            }
        }
        front.push(window.rect);
    }
    // デスクトップのアイコン（よじ上る先だけ）。入っている Progman は地図に入れていない。いちばん後ろにあるものとして読む
    if let Some(icons) = desktop_icons() {
        jobs.push(Job { hwnd: icons.0 as isize, frame: None, front, grounds_on: false });
    }
    let _com = Com::new()?;
    let automation = client()?;
    limit_wait(&automation);
    let request = cache_request(&automation)?;
    let mut frames = Vec::new();
    let mut grounds = Vec::new();
    let started = Instant::now();
    for job in &jobs {
        if started.elapsed().as_secs_f64() > BUDGET {
            break;
        }
        let parts = read_one(&automation, &request, job, scale);
        frames.extend(parts.frames);
        grounds.extend(parts.grounds);
    }
    Ok(Parts { frames: dedup(frames), grounds: merge(grounds, scale) })
}

/// 応えないアプリを待つ長さ（ミリ秒）。固まったアプリがあっても、読み取り（とそれを待つ、よじ上る・地面）が長く止まらないようにする
const WAIT_MS: u32 = 1500;

/// UI Automation が相手のアプリを待つ長さを `WAIT_MS` にする（ふだんは 20 秒ほど待つ）。設定できなければそのまま
fn limit_wait(automation: &UIAutomation) {
    use windows::core::Interface;
    use windows::Win32::UI::Accessibility::{IUIAutomation, IUIAutomation2};
    let raw: &IUIAutomation = automation.as_ref();
    if let Ok(newer) = raw.cast::<IUIAutomation2>() {
        unsafe {
            let _ = newer.SetTransactionTimeout(WAIT_MS);
            let _ = newer.SetConnectionTimeout(WAIT_MS);
        }
    }
}

/// ウィンドウ 1 つを読む。途中で閉じたウィンドウなど、読めないものは空で返す
fn read_one(automation: &UIAutomation, request: &UICacheRequest, job: &Job, scale: f64) -> Parts {
    let mut parts = Parts::default();
    let Ok(element) = automation.element_from_handle(hwnd(job.hwnd).into()) else { return parts };
    let frame = match job.frame {
        Some(frame) => frame,
        None => match element.get_bounding_rectangle() {
            Ok(r) => rect_of(&r),
            Err(_) => return parts,
        },
    };
    let Ok(root) = element.build_updated_cache(request) else { return parts };
    let mut walk = Walk {
        window: job.hwnd,
        frame,
        front: &job.front,
        scale,
        grounds_on: job.grounds_on,
        frames: &mut parts.frames,
        grounds: &mut parts.grounds,
        seen: 0,
        nodes: 0,
        ground_nodes: 0,
    };
    walk.children(&root, frame, job.grounds_on.then_some(frame));
    parts
}

/// 1 つのウィンドウの木をたどる
struct Walk<'a> {
    window: isize,
    frame: Rect,
    front: &'a [Rect],
    scale: f64,
    /// このウィンドウで地面を探すか
    grounds_on: bool,
    frames: &'a mut Vec<Frame>,
    grounds: &'a mut Vec<Ground>,
    /// 見た枠の種類のものの数
    seen: usize,
    /// たどった要素の数（全部と、地面を探す範囲のもの）
    nodes: usize,
    ground_nodes: usize,
}

impl Walk<'_> {
    /// `parent` の子を見ていく。`scroll_clip` はそこまでのスクロールする場所を重ねた見えうる範囲（よじ上る先に使う）、
    /// `ground_clip` はそこまでの親の枠を全部重ねた範囲（地面に使う。スクロールする場所や画面の外のパーツの中では `None`）
    fn children(&mut self, parent: &UIElement, scroll_clip: Rect, ground_clip: Option<Rect>) {
        let Ok(children) = parent.get_cached_children() else { return };
        for child in children {
            self.nodes += 1;
            if self.nodes > MAX_NODES {
                return;
            }
            let Ok(rect) = child.get_cached_bounding_rectangle().map(|r| rect_of(&r)) else { continue };
            let kind = child.get_cached_control_type().ok();
            let offscreen = child.is_cached_offscreen().unwrap_or(false);
            if self.seen < MAX_PER_WINDOW && !offscreen {
                if let Some(name) = kind.and_then(frame_kind) {
                    self.seen += 1;
                    if let Some(f) = check_frame(&child, rect, scroll_clip, name, self.front, self.scale) {
                        self.frames.push(f);
                    }
                }
            }
            let scrolls = kind == Some(ControlType::Document)
                || child
                    .get_cached_property_value(UIProperty::IsScrollPatternAvailable)
                    .ok()
                    .and_then(|v: Variant| v.try_into().ok())
                    .unwrap_or(false);
            let mut inner_ground = None;
            if let Some(clip) = ground_clip.filter(|_| self.grounds_on && self.ground_nodes < GROUND_NODES) {
                self.ground_nodes += 1;
                if !offscreen && !scrolls {
                    if let Some(k) = kind {
                        if let Some(g) = check_ground(&child, k, rect, clip, self.window, self.frame, self.front, self.scale) {
                            self.grounds.push(g);
                        }
                    }
                    inner_ground = Some(clip.intersect(&rect)).filter(|r| !r.is_empty());
                }
            }
            // スクロールする場所（ページ表示部分など）の中身は、その場所の外では見えない
            let inner_scroll = if scrolls { scroll_clip.intersect(&rect) } else { scroll_clip };
            if !inner_scroll.is_empty() || inner_ground.is_some() {
                self.children(&child, inner_scroll, inner_ground);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{covered, Rect};

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> Rect {
        Rect { left, top, right, bottom }
    }

    #[test]
    fn a_window_is_covered_only_when_no_part_is_left() {
        let back = rect(100, 100, 500, 400);
        assert!(!covered(back, &[]));
        assert!(covered(back, &[rect(0, 0, 1920, 1080)]));
        // 2 つのウィンドウで、ちょうど左右を分けて隠す
        assert!(covered(back, &[rect(0, 0, 300, 1080), rect(300, 0, 1920, 1080)]));
        // 1 ピクセルでも見えていれば読む
        assert!(!covered(back, &[rect(0, 0, 300, 1080), rect(301, 0, 1920, 1080)]));
        assert!(!covered(back, &[rect(150, 150, 450, 350)]));
    }

    /// 実機で、1 回の読み取りの時間と、続けて頼んだときに使い回せるかを出す（`cargo test prints_parts -- --ignored --nocapture`）
    #[test]
    #[ignore]
    fn prints_parts() {
        // 拡大率が 100% でない画面でも、ウィンドウの枠と部品の座標を同じ単位（物理ピクセル）でもらう（アプリは Tauri が同じ設定にしている）
        unsafe {
            use windows::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        for round in 0..3 {
            *super::LAST.lock().unwrap() = None;
            let started = std::time::Instant::now();
            let grounds = super::find_grounds(0, &[], 1.0).expect("地面を探せない");
            let read = started.elapsed().as_secs_f64();
            let started = std::time::Instant::now();
            let frames = super::find_frames(0, &[], 1.0).expect("枠を探せない");
            let reused = started.elapsed().as_secs_f64();
            println!("{round} 回目：読む {read:.3} 秒（地面 {} 個）→ 続けてよじ上る先 {reused:.4} 秒（枠 {} 個）", grounds.len(), frames.len());
        }
        // 2 つのスレッドから同時に頼んでも、読むのは 1 回
        *super::LAST.lock().unwrap() = None;
        let started = std::time::Instant::now();
        let a = std::thread::spawn(|| super::find_grounds(0, &[], 1.0).map(|g| g.len()));
        let b = std::thread::spawn(|| super::find_frames(0, &[], 1.0).map(|f| f.len()));
        let (a, b) = (a.join().unwrap(), b.join().unwrap());
        println!("同時に 2 つ：{:.3} 秒（地面 {:?}、枠 {:?}）", started.elapsed().as_secs_f64(), a, b);
    }
}
