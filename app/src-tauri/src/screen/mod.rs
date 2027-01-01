//! 目とNEMU.の手のパーツの Windows 部分：ウィンドウの画面を UI Automation で読み、操作する。
//! はじめはどのウィンドウも読まない。AI が `list_windows` で選んだウィンドウを読む（#187。0 番の NEMU. 専用の Chrome は、選んだときに開く。
//! 設定画面の「触らせないアプリ」に入れたアプリは、一覧に出さず、読まない）。
//!
//! 操作は、本物のマウスカーソルとキーボードを使わないやり方を先に試す（#187。使う人が PC を使い続けられるように）：
//! - 専用の Chrome のページの中：DevTools Protocol（`cdp.rs`）で押す・打つ・Enter・スクロール。アドレスバーは `Page.navigate`
//! - ほかのアプリ・Chrome 自身のボタン：UI Automation の Invoke・Toggle・Select・Expand・既定の操作、文字は SetValue
//!   （空か短い1行のときだけ。長い文・複数行の文は消さずに、カーソルの位置に WM_CHAR で足す）、
//!   Enter はウィンドウに WM_KEYDOWN を送る、スクロールは ScrollPattern
//! - メディアキー：選んでいるアプリに Windows の再生コントロール（SMTC）で頼み、だめなら拡張キーの印つきのメディアキーを送る
//! - 最小化したウィンドウも一覧に出し、選んだら前に出さずに元の大きさに戻す
//!
//! どれも効かないときだけ `Done::NeedsMouse` を返し、呼んだ側（`ai/`）が本物のマウス・キーボードで行うかを決める。
//! UI Automation は `uiautomation`、本物のマウスとキーボードは `enigo`（#36 の試作 `prototypes/ai-action/` と同じ）。
//! UI Automation の要素はスレッドをまたげないので、`Screen` は作ったスレッドの中だけで使う（`hand.rs` のNEMU.の手のパーツのスレッド）。

use crate::perform::Point;

#[cfg(any(windows, test))]
mod front_point;

/// 画面の中の、押せるもの・入れられるもの
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Item {
    /// AI が押すときに指す番号（`read` のたびに振り直す）
    pub id: usize,
    /// 種類（button、link、textbox、tab など）
    pub kind: &'static str,
    pub name: String,
    /// 入れられるもの（textbox）の、いま入っている文字
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    /// 真ん中の点（画面の物理ピクセル）
    #[serde(skip)]
    pub at: Point,
    /// ページの中のものか（false なら、Chrome 自身のボタン・タブ・アドレスバー。ほかのアプリでは、いつも false）
    #[serde(skip)]
    pub in_page: bool,
}

/// よじ上る先にできる、枠のあるもの（画面の物理ピクセル）。kind は種類（icon、button、label など）
#[derive(Debug, Clone, PartialEq)]
pub struct Frame {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub kind: &'static str,
    /// 名前（ボタンの文字・アイコンの名前など。ないときは空）
    pub name: String,
}

/// 地面認識モードの、ウィンドウの中の地面（タイトルバー・タブの列・ツールバーなどの上の端。画面の物理ピクセル）
#[derive(Debug, Clone, PartialEq)]
pub struct Ground {
    /// 入っているウィンドウ（ハンドル）
    pub window: isize,
    /// 種類（titlebar、tabs、toolbar、menubar、statusbar、header、panel、bar、field）
    pub kind: &'static str,
    pub name: String,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    /// ウィンドウの左上からの位置（ウィンドウが動いても同じ地面だと見分けるため）
    pub offset: (i32, i32),
    /// ほかのウィンドウに隠れていない部分（左, 右）
    pub open: Vec<(i32, i32)>,
}

/// AI が選べるウィンドウ
#[derive(Debug, Clone)]
pub struct Window {
    /// AI が `read_screen` で指す番号（`windows` のたびに振り直す）
    pub id: usize,
    /// アプリの実行ファイルの名前（chrome.exe、notepad.exe など）
    pub app: String,
    pub title: String,
    /// NEMU. が開いた専用の Chrome か
    pub nemu_chrome: bool,
    /// ふだんの Chrome のタブか（NEMU. の拡張を通して操作する。`tab.rs`）。`title` が空なら「新しいタブを開く」
    pub browser_tab: bool,
    /// 最小化されているか（選ぶと、前に出さずに元の大きさに戻す）
    pub minimized: bool,
}

/// 操作のやり方の結果
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Done {
    /// 本物のマウス・キーボードを使わずにできた
    Quietly,
    /// 本物のマウス・キーボードを使わないとできない（まだ何もしていない）
    NeedsMouse,
    /// 文字を、入っていた文を消さずにカーソルの位置に足した（長い文・複数行の文は、消すと戻せないので置きかえない）
    Added,
}

/// 画像の座標で押すときの押し方（`click_at`）
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClickKind {
    Left,
    Double,
    Right,
}

/// AI に見せる画像の長いほうの辺の最大（大きいと AI に渡すのが重くなる）
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) const SHOT_MAX: u32 = 1280;

/// スクロールの向き
#[derive(Debug, Clone, Copy)]
pub enum Wheel {
    Up,
    Down,
}

mod files;
mod keys;
#[cfg_attr(not(windows), allow(dead_code))]
mod patch;

pub use files::{find_files, media_files};
pub use keys::{parse_key, BaseKey, KeySpec};

#[cfg(windows)]
pub use windows_impl::{click_anywhere, find_frames, find_grounds, fullscreen_app_running, Screen};
#[cfg(windows)]
pub(crate) use windows_impl::{hide_current_cursor, open_page, process_name, window_picture};

#[cfg(not(windows))]
pub use stub::{click_anywhere, find_frames, find_grounds, fullscreen_app_running, Screen};

#[cfg(windows)]
mod windows_impl;
#[cfg(windows)]
pub(crate) use windows_impl::song_window;

#[cfg(not(windows))]
pub(crate) fn hide_current_cursor() -> Option<()> {
    None
}

/// Windows のほかでは、ビルドできるようにするだけ（NEMU.の手のパーツは動かない）
#[cfg(not(windows))]
mod stub;

/// 実機で、裏操作でどのアプリをどこまで扱えるかを確かめる（#187）。Windows で
/// `cargo test probe -- --ignored --nocapture --test-threads=1` を実行する。
/// 開いているウィンドウを読むだけでなく、%TEMP% に作ったテスト用のファイルをメモ帳で開いて文字を入れ、電卓を開いて最小化する。
/// MusicBee が開いていれば、再生・一時停止をやり方ごとに試し、音が変わったらすぐ同じやり方で元に戻す。保存・送信のような取り消せない操作はしない。
/// 使う人の作業をじゃましていないか（前のウィンドウとマウスの位置が変わらないか）も、操作ごとに見る。
/// 出すのは数・種類・はい/いいえだけ（ほかのアプリのボタンの名前・ウィンドウのタイトル・入っている文字は出さない）
#[cfg(all(test, windows))]
mod probe;
