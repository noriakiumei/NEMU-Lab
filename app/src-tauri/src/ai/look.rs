//! 操作のあとに画面を読み直し、AI に返す一覧（とページの中身）を作る

use std::time::{Duration, Instant};

use crate::{confirm, preview};
use crate::perform::Performer;
use crate::screen::{Item, Screen};
use super::act::list_windows;

/// 画面を読んで、AI に返す一覧にする
pub(super) fn look(screen: &mut Screen) -> Result<String, String> {
    let items = screen.read()?;
    let title = screen.title();
    preview::set_target(&title, &screen.app_name(), screen.on_browser());
    Ok(describe(&title, &items) + &sound(screen))
}

pub(super) fn look_after_action(performer: &Performer, screen: &mut Screen, before: &str) -> Result<String, String> {
    if screen.launcher_active() && !screen.refresh_start_search(&confirm::blocked_apps(performer.app()))? {
        return list_windows(performer, screen);
    }
    look_settled(screen, before)
}

/// 音を出すアプリなら、いま鳴っているかの1行（音楽をかけたあとに、本当に鳴ったかを AI が確かめるため）
fn sound(screen: &Screen) -> String {
    match screen.sound() {
        Some(true) => "音：このアプリからいま音が出ている\n".into(),
        Some(false) => "音：このアプリからいま音は出ていない\n".into(),
        None => String::new(),
    }
}

/// ページが変わりきるまで待ってから読む。ページの中のものが1つ以上あり、しばらく変わらなくなるまで（長くても SETTLE_LIMIT）。
/// 読み込み中の一覧を返すと、AI が結果が見えていないと思って、いらないスクロールや読み直しをするため。
/// 変わらない時間は、ページが移ったとき（操作の前の `before` からタイトルが変わったとき）は SETTLE_QUIET_MOVED、ほかは SETTLE_QUIET。
/// 実機で、ページが移ったあとは、画面に出てから UI Automation の一覧に入るまで 1 秒以上遅れることがあった
pub(super) fn look_settled(screen: &mut Screen, before: &str) -> Result<String, String> {
    let until = Instant::now() + SETTLE_LIMIT;
    let mut title = screen.title();
    // ページが移る途中は読めないことがある（押せたのに「読めなかった」と返さないよう、読めるまで待つ）
    let mut items = screen.read();
    let mut quiet_since = Instant::now();
    loop {
        let quiet = if title == before { SETTLE_QUIET } else { SETTLE_QUIET_MOVED };
        // Chrome ではページの中のものが出るまで待つ。ほかのアプリはページがないので、変わらなくなるまでだけ待つ
        let loaded = items.as_ref().is_ok_and(|items| !screen.on_browser() || items.iter().any(|i| i.in_page));
        let ready = loaded && quiet_since.elapsed() >= quiet;
        // 止めてと言われたら、落ち着くのを待たずに返す（返事の遅いページで、止まるまで 7 秒かかっていた）
        if ready || Instant::now() >= until || super::stopping() {
            break;
        }
        settle(250);
        let next_title = screen.title();
        let next = screen.read();
        let same = match (&next, &items) {
            (Ok(next), Ok(items)) => page_part(next, screen.on_browser()) == page_part(items, screen.on_browser()),
            _ => false,
        };
        if next_title != title || !same {
            quiet_since = Instant::now();
        }
        title = next_title;
        items = next;
    }
    let items = items?;
    preview::set_target(&title, &screen.app_name(), screen.on_browser());
    Ok(describe(&title, &items) + &sound(screen))
}

/// 落ち着いたかを比べるところ：ページの中のものの種類・名前・文字だけ。
/// Chrome 自身のもの（タブの名前に「メモリ使用量 - 121 MB」が入るなど）と、位置（画像が読み込まれてずれる）は比べない
fn page_part(items: &[Item], chrome: bool) -> Vec<(&str, &str, Option<&str>)> {
    items
        .iter()
        .filter(|i| i.in_page || !chrome)
        .map(|i| (i.kind, i.name.as_str(), i.value.as_deref()))
        .collect()
}

/// ページが変わらないまま、この長さがたったら落ち着いたとする
const SETTLE_QUIET: Duration = Duration::from_millis(1000);

/// ページが移ったときは、変わらないまま、この長さがたったら落ち着いたとする
const SETTLE_QUIET_MOVED: Duration = Duration::from_millis(2000);

/// ページが変わりきるのを待つ長さの上限
const SETTLE_LIMIT: Duration = Duration::from_secs(6);

/// 画面が変わるのを少し待つ
pub(super) fn settle(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

/// AI に返す、画面の一覧（1行に1つ）
fn describe(title: &str, items: &[Item]) -> String {
    let mut text = format!("いまの画面: {title}\n");
    for item in items {
        text.push_str(&format!("{} {} \"{}\"", item.id, item.kind, item.name));
        if let Some(value) = &item.value {
            text.push_str(&format!(" 入っている文字=\"{value}\""));
        }
        text.push('\n');
    }
    if items.is_empty() {
        text.push_str("（押せるものが見つからない。読み込み中かもしれないので、read_screen で読み直して）\n");
    }
    text
}
