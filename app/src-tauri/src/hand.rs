//! NEMU.の手のパーツ：AI（Claude Code・Codex）が呼ぶ道具を、MCP サーバーとしてアプリの中に置く（#14）。
//! 道具は「ウィンドウの一覧・アプリを開く・画面を読む・押す・文字を入れる・キーを押す・スクロールする」。押す・入れる・スクロールは、NEMU. が体で演じてから本当に操作し、
//! 操作のあとの画面の一覧を返す（AI が読み直すための往復を減らすため。実機で、往復が遅さの大きな部分だった）。
//! NEMU. に話させたいことは、操作の `say` に入れる（話すだけの往復をなくすため）。
//! サーバーは `127.0.0.1` だけで待ち、URL に毎回ちがう文字を入れて、ほかのアプリから呼ばれにくくする（`mcp.rs`）。
//! 道具の呼び出しは、AI に任せているあいだだけ受け付け、`ai/` のNEMU.の手のパーツのスレッドに渡す（UI Automation の要素はスレッドをまたげないため）。

use std::sync::mpsc::Sender;
use std::sync::{Mutex, OnceLock};

use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResult, ContentBlock as Content};
use rmcp::{schemars, tool, tool_router, ErrorData};
use serde::Deserialize;
use tokio::sync::oneshot;

/// NEMU.の手のパーツのスレッドにしてほしいこと
pub enum Job {
    Checkpoint { progress: String },
    Windows,
    ClickStart,
    Read { window: Option<usize> },
    Click { id: usize, irreversible: bool, say: Option<String> },
    Type { id: usize, text: String, submit: bool, irreversible: bool, say: Option<String> },
    Scroll { down: bool, say: Option<String> },
    OpenApp { name: String, say: Option<String> },
    Key { key: String, say: Option<String> },
    FindFiles { query: String, folder: Option<String> },
    See,
    Download { url: Option<String>, say: Option<String> },
    /// ふだんの Chrome のタブを閉じる（#573）。window がなければ、いま操作しているタブ
    CloseTab { window: Option<usize>, say: Option<String> },
    ClickAt { x: f64, y: f64, kind: crate::screen::ClickKind, irreversible: bool, say: Option<String> },
    TypeHere { text: String, submit: bool, irreversible: bool, say: Option<String> },
    OpenFiles { paths: Vec<String>, app: Option<String>, say: Option<String> },
    /// 使っていないバックグラウンドプロセスを調べる・閉じる（`care/`）
    IdleProcesses,
    CloseProcesses { keys: Vec<String> },
    /// Claude Code が、前もって許していない道具を使ってよいか聞いてきた（`--permission-prompt-tool`）
    Approve { tool: String, input: serde_json::Value },
}

/// 操作の中身：何のための操作か（#171）。NEMU. は、これと操作の結果（できた・失敗）から、操作のあとの動きを選ぶ（`ai/act.rs` の `reaction`）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
    /// 送る・保存する・買うなど、作業の仕上げ
    Finish,
    /// 調べもの・探しもの
    Search,
    /// 読み込み・再生・処理を待つ
    Wait,
}

impl Purpose {
    /// AI が書いた `purpose` を読む。知らない言葉なら None（操作そのものは止めない）
    fn parse(text: Option<&str>) -> Option<Self> {
        match text?.trim() {
            "finish" => Some(Self::Finish),
            "search" => Some(Self::Search),
            "wait" => Some(Self::Wait),
            _ => None,
        }
    }
}

/// AI が操作に添えたこと：何のための操作か（#171）と、使う人に見せる「いまやっていること」（#434）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Intent {
    pub purpose: Option<Purpose>,
    /// いまやっていることのひとこと（NEMU. のそばに出す）。書いていなければ None
    pub doing: Option<String>,
}

/// NEMU.の手のパーツのスレッドへの頼み（操作の中身つき）と、返事の受け口
pub type Request = (Job, Intent, oneshot::Sender<Result<String, String>>);

/// いま AI に任せているNEMU.の手のパーツのスレッド。任せていないときは None
static CURRENT: Mutex<Option<Sender<Request>>> = Mutex::new(None);
/// MCP サーバーの URL（最初に AI に任せるときに立てる）
static URL: OnceLock<String> = OnceLock::new();

/// 道具の呼び出しを、`jobs` に渡すようにする。`stop` を呼ぶまで
pub fn connect(jobs: Sender<Request>) {
    *CURRENT.lock().unwrap() = Some(jobs);
}

pub fn disconnect() {
    *CURRENT.lock().unwrap() = None;
}

/// MCP サーバーを立てて（立っていればそのまま）、URL を返す
pub fn serve() -> Result<String, String> {
    if let Some(url) = URL.get() {
        return Ok(url.clone());
    }
    let url = crate::mcp::serve("MCP サーバー", Hand)?;
    Ok(URL.get_or_init(|| url).clone())
}

/// AI から見た道具
#[derive(Clone)]
struct Hand;

/// 押す・入れる・開くなどの操作に共通の欄
#[derive(Deserialize, schemars::JsonSchema)]
struct IntentArgs {
    /// 何のための操作か（なくてもよい）。"finish"（送る・保存する・買うなど、作業の仕上げ）・"search"（調べもの・探しもの）・"wait"（読み込み・再生・処理を待つ）。
    /// NEMU. が、操作の結果と合わせて、操作のあとの動きを選ぶ
    purpose: Option<String>,
    /// いまやっていることを、使う人に見せるひとことで（30 文字くらいまで。例："天気のサイトで、明日の天気を探してる"）。
    /// NEMU. のそばに「止める」といっしょに出る。やることの区切りが変わったら書きかえる
    doing: Option<String>,
}

impl IntentArgs {
    fn intent(&self) -> Intent {
        Intent { purpose: Purpose::parse(self.purpose.as_deref()), doing: doing(self.doing.as_deref()) }
    }
}

/// AI が書いた「いまやっていること」を、出せる形にする（改行や続いた空白は 1 つの空白に、長すぎたら切る。空なら None）
fn doing(text: Option<&str>) -> Option<String> {
    const MAX: usize = 40;
    let text = text?.split_whitespace().collect::<Vec<_>>().join(" ");
    if text.is_empty() {
        return None;
    }
    let mut out: String = text.chars().take(MAX).collect();
    if text.chars().count() > MAX {
        out.push('…');
    }
    Some(out)
}

#[derive(Deserialize, schemars::JsonSchema)]
struct CheckpointArgs {
    /// どこまで終わったか、確認できた成果やファイルの場所を短く書く。
    progress: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ReadArgs {
    /// list_windows の番号。入れると、そのウィンドウ（アプリ）に切りかえて読む。入れなければ、いま操作しているウィンドウを読む
    window: Option<usize>,
    /// いまやっていることを、使う人に見せるひとことで（操作の doing と同じ。なくてもよい）
    doing: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ClickArgs {
    /// 画面の一覧の番号
    id: usize,
    /// 押すと取り消せない（送信・購入・注文・削除・投稿・支払いなど）なら true。NEMU. が使う人に確認してから押す（#164）
    #[serde(default)]
    irreversible: bool,
    /// 押す前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct TypeArgs {
    /// 画面の一覧の、入れられるもの（textbox・combobox）の番号
    id: usize,
    /// 入れる文字
    text: String,
    /// true なら、入れたあとに Enter を押す（検索するとき）
    #[serde(default)]
    submit: bool,
    /// Enter を押すと取り消せない（メッセージを送る・投稿するなど）なら true。NEMU. が使う人に確認してから Enter を押す（#164）
    #[serde(default)]
    irreversible: bool,
    /// 入れる前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct OpenAppArgs {
    /// アプリの名前（スタートメニューに出ている名前。例："MusicBee"、"メモ帳"、"Spotify"）
    name: String,
    /// 開く前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct KeyArgs {
    /// 押すキー。メディアキー：play_pause・next_track・prev_track・stop・volume_up・volume_down・mute。
    /// ほかに enter・tab・escape・space・backspace・delete・up・down・left・right・home・end・pageup・pagedown・f1〜f12・1文字。
    /// ctrl・alt・shift と + でつなげる（例："ctrl+f"）
    key: String,
    /// 押す前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ClickAtArgs {
    /// see で見た画像の横の位置（左から何ピクセル）
    x: f64,
    /// see で見た画像の縦の位置（上から何ピクセル）
    y: f64,
    /// "left"（ふつう）・"double"（ダブルクリック）・"right"（右クリック）。なければ left
    #[serde(default)]
    button: Option<String>,
    /// 押すと取り消せない（送信・購入・注文・削除・投稿・支払いなど）なら true。NEMU. が使う人に確認してから押す
    #[serde(default)]
    irreversible: bool,
    /// 押す前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct TypeHereArgs {
    /// 入れる文字
    text: String,
    /// true なら、入れたあとに Enter を押す
    #[serde(default)]
    submit: bool,
    /// Enter で送ると取り消せない（送信・投稿など）なら true。NEMU. が使う人に確認してから Enter を押す
    #[serde(default)]
    irreversible: bool,
    /// 入れる前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct DownloadArgs {
    /// 落とすファイルの URL（リンク先など）。なければ、いま選んでいるタブで開いているページ（Chrome で表示している PDF など）を落とす
    url: Option<String>,
    /// 落とす前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct CloseTabArgs {
    /// 閉じるタブの番号（list_windows の一覧の、ふだんの Chrome のタブ）。なければ、いま操作しているタブを閉じる
    window: Option<usize>,
    /// 閉じる前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct FindArgs {
    /// 探す言葉。スペースで区切ると、ぜんぶ入っているものを探す（例："macico"、"macico アルバムの名前"）
    query: String,
    /// 探すフォルダ（なければ、ミュージック・ビデオ・デスクトップ・ドキュメント・ダウンロード）
    folder: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct OpenFilesArgs {
    /// 開くファイルかフォルダの場所（find_files で見つけたもの）。フォルダなら、中の音楽・動画のファイルを名前の順に渡す
    paths: Vec<String>,
    /// 開くアプリの名前（例："MusicBee"）。なければ、ファイルごとに決まっているアプリで開く
    app: Option<String>,
    /// 開く前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ApproveArgs {
    /// 使おうとしている道具の名前
    tool_name: String,
    /// 道具に渡す入力
    #[serde(default)]
    input: serde_json::Value,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct ScrollArgs {
    /// "down"（下へ）か "up"（上へ）
    direction: String,
    /// スクロールする前に NEMU. が使う人に言うこと（20 文字くらいまで。なくてもよい）
    say: Option<String>,
    #[serde(flatten)]
    intent: IntentArgs,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct CloseProcessesArgs {
    /// list_idle_processes の key。閉じるものを全部、1 回で渡す
    keys: Vec<String>,
}

#[tool_router(server_handler)]
impl Hand {
    #[tool(description = "進捗を作業一覧に保存し、使う人からの追加指示を受け取る。各工程の区切り、外部への変更前、完了前に使う。")]
    async fn task_checkpoint(&self, Parameters(args): Parameters<CheckpointArgs>) -> Result<String, ErrorData> {
        ask(Job::Checkpoint { progress: args.progress }, Intent::default()).await
    }

    #[tool(
        description = "パソコンに出ているウィンドウ（アプリ）の一覧（番号・アプリ・タイトル）を返す。最初に使い、頼みごとに合うウィンドウの番号を read_screen の window に入れる。0 番は NEMU. 専用の Chrome（Web を見る・操作するときだけ選ぶ。選ぶと開く）。NEMU. の拡張でつながっていれば、ふだんの Chrome（ログインしたまま）のタブと「新しいタブを開く」も出る。"
    )]
    async fn list_windows(&self) -> Result<String, ErrorData> {
        ask(Job::Windows, Intent::default()).await
    }

    #[tool(
        description = "いま操作しているウィンドウの画面を読む。タイトルと、見えている押せるもの・入れられるものの一覧（番号・種類・名前・入っている文字）を返す。ふだんの Chrome のタブでは、見えている文（設問・課題文・説明など）も種類 text で、上から順に一覧に入る。window に list_windows の番号を入れると、そのウィンドウに切りかえて読む（はじめは何も選んでいないので、最初は window を入れる）。click・type_text・scroll・press_key は操作のあとの一覧を返すので、読み直さなくてよい。"
    )]
    async fn read_screen(&self, Parameters(args): Parameters<ReadArgs>) -> Result<String, ErrorData> {
        ask(Job::Read { window: args.window }, Intent { purpose: None, doing: doing(args.doing.as_deref()) }).await
    }

    #[tool(
        description = "画面の一覧の番号のもの（ボタン・リンク・タブなど）を押す。NEMU. が歩いていって、手を伸ばして押す。押したあとの画面の一覧を返す。"
    )]
    async fn click(&self, Parameters(args): Parameters<ClickArgs>) -> Result<String, ErrorData> {
        ask(Job::Click {
            id: args.id,
            irreversible: args.irreversible,
            say: args.say,
        }, args.intent.intent())
        .await
    }

    #[tool(
        description = "画面の一覧の番号の入れられるもの（textbox など）に文字を入れる。submit が true なら Enter も押す。前に入っていた文字は消える。入れたあとの画面の一覧を返す。"
    )]
    async fn type_text(&self, Parameters(args): Parameters<TypeArgs>) -> Result<String, ErrorData> {
        ask(Job::Type {
            id: args.id,
            text: args.text,
            submit: args.submit,
            irreversible: args.irreversible,
            say: args.say,
        }, args.intent.intent())
        .await
    }

    #[tool(
        description = "Windows のタスクバーにあるスタートボタンを実際にクリックし、開いたスタートメニューの一覧を返す。スタートから操作するよう頼まれたときに使う。アプリを検索するときは、このあと type_here で名前をキーボード入力する。"
    )]
    async fn click_start(&self) -> Result<String, ErrorData> {
        ask(Job::ClickStart, Intent::default()).await
    }

    #[tool(
        description = "スタートメニューかデスクトップにあるアプリを、名前で直接開く。スタートボタン自体を押すときは click_start を使う。"
    )]
    async fn open_app(&self, Parameters(args): Parameters<OpenAppArgs>) -> Result<String, ErrorData> {
        ask(Job::OpenApp { name: args.name, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "キーを押す。音楽の再生・一時停止・次の曲・音量は、メディアキー（play_pause など）で、どのウィンドウでも効く。ほかのキーは、いま操作しているウィンドウに送る。画面の一覧に押すものがほとんどないアプリは、ショートカットのキーで操作する。押したあとの画面の一覧を返す。"
    )]
    async fn press_key(&self, Parameters(args): Parameters<KeyArgs>) -> Result<String, ErrorData> {
        ask(Job::Key { key: args.key, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "いま操作しているウィンドウの画像を見る（ほかのウィンドウの後ろにあっても、そのウィンドウだけを撮る）。read_screen の一覧に押したいものが出てこないとき（画面を自分で描くアプリ：音楽プレーヤー・ゲーム・お絵かきアプリなど）に使い、画像の座標を click_at に入れて押す。"
    )]
    async fn see(&self) -> Result<CallToolResult, ErrorData> {
        let answer = ask(Job::See, Intent::default()).await?;
        let (image, text) = unpack_image(&answer);
        let mut content = vec![Content::text(text)];
        if let Some(image) = image {
            content.push(Content::image(image, "image/jpeg"));
        }
        Ok(CallToolResult::success(content))
    }

    #[tool(
        description = "see で見た画像の座標（x, y）を押す。read_screen の一覧に出てこないもの用（一覧に出ているものは click で押す）。button で、ダブルクリック・右クリックもできる。押したあとの画面の一覧を返す。押せたかは see で確かめる。"
    )]
    async fn click_at(&self, Parameters(args): Parameters<ClickAtArgs>) -> Result<String, ErrorData> {
        use crate::screen::ClickKind;
        let kind = match args.button.as_deref().map(str::trim) {
            Some("double") => ClickKind::Double,
            Some("right") => ClickKind::Right,
            _ => ClickKind::Left,
        };
        ask(Job::ClickAt { x: args.x, y: args.y, kind, irreversible: args.irreversible, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "いまのウィンドウの、カーソルのあるところに文字を入れる。read_screen の一覧に出てこない入れるところ（click_at で押した検索欄など）用。一覧に出ている textbox には type_text を使う。submit が true なら Enter も押す。"
    )]
    async fn type_here(&self, Parameters(args): Parameters<TypeHereArgs>) -> Result<String, ErrorData> {
        ask(Job::TypeHere { text: args.text, submit: args.submit, irreversible: args.irreversible, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "ふだんの Chrome（使う人がログインしたまま）で、ファイルをダウンロードする。保存の画面は出さず、終わったら保存した場所（フルパス）を返す。Chrome で表示している PDF や、リンク先のファイル（講義資料など）を落とすときに使う（Ctrl+S やリンクのクリックより確か）。url がなければ、いま選んでいるタブのページを落とす。"
    )]
    async fn download(&self, Parameters(args): Parameters<DownloadArgs>) -> Result<String, ErrorData> {
        ask(Job::Download { url: args.url, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "ふだんの Chrome のタブを閉じる。window に list_windows の一覧のタブの番号を入れる（なければ、いま操作しているタブ）。タブを閉じるときは、Ctrl+W やタブの × ではなく、これを使う。閉じたら、閉じたタブの名前を返す（そのタブはもう選んでいない）。"
    )]
    async fn close_tab(&self, Parameters(args): Parameters<CloseTabArgs>) -> Result<String, ErrorData> {
        ask(Job::CloseTab { window: args.window, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "パソコンの中のファイル・フォルダを名前で探す（ミュージック・ビデオ・デスクトップ・ドキュメント・ダウンロードの中）。曲・アルバム・アーティストのフォルダや、開きたいファイルを見つけるのに使う。見つかった場所の一覧を返す。"
    )]
    async fn find_files(&self, Parameters(args): Parameters<FindArgs>) -> Result<String, ErrorData> {
        ask(Job::FindFiles { query: args.query, folder: args.folder }, Intent::default()).await
    }

    #[tool(
        description = "使っていないバックグラウンドプロセス（ウィンドウがなく、音も CPU も使っていないアプリ）の一覧を返す。使う人に、裏で動いているものを閉じるよう頼まれたときに使う。設定でオフのときは、オフだと返す。"
    )]
    async fn list_idle_processes(&self) -> Result<String, ErrorData> {
        ask(Job::IdleProcesses, Intent::default()).await
    }

    #[tool(
        description = "list_idle_processes で見つけたアプリを閉じる。NEMU. が名前を出して使う人に聞き、OK が出たら閉じる。頼まれていないのに使わない。"
    )]
    async fn close_processes(&self, Parameters(args): Parameters<CloseProcessesArgs>) -> Result<String, ErrorData> {
        ask(Job::CloseProcesses { keys: args.keys }, Intent::default()).await
    }

    #[tool(
        description = "ファイルやフォルダを、アプリ（例：MusicBee）に渡して開く。音楽プレーヤーにアルバムのフォルダや曲のファイルを渡すと、その曲がかかる（画面で曲を選べないプレーヤーで使う）。開いたあとの画面の一覧を返す。"
    )]
    async fn open_files(&self, Parameters(args): Parameters<OpenFilesArgs>) -> Result<String, ErrorData> {
        ask(Job::OpenFiles { paths: args.paths, app: args.app, say: args.say }, args.intent.intent()).await
    }

    #[tool(
        description = "Claude Code が、道具を使ってよいかを NEMU. に聞くための道具（--permission-prompt-tool）。AI は自分では呼ばない。"
    )]
    async fn approve(&self, Parameters(args): Parameters<ApproveArgs>) -> Result<String, ErrorData> {
        ask(Job::Approve { tool: args.tool_name, input: args.input }, Intent::default()).await
    }

    #[tool(
        description = "ページをスクロールする。direction は \"down\" か \"up\"。スクロールしたあとの画面の一覧を返す。"
    )]
    async fn scroll(&self, Parameters(args): Parameters<ScrollArgs>) -> Result<String, ErrorData> {
        ask(Job::Scroll {
            down: args.direction != "up",
            say: args.say,
        }, args.intent.intent())
        .await
    }
}

/// NEMU.の手のパーツのスレッドに頼んで、返事を待つ
async fn ask(job: Job, intent: Intent) -> Result<String, ErrorData> {
    let (reply, answer) = oneshot::channel();
    let sent = CURRENT
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|jobs| jobs.send((job, intent, reply)).is_ok());
    if !sent {
        return Err(fail("NEMU. はいま操作を任されていない（止められた）"));
    }
    answer
        .await
        .map_err(|_| fail("NEMU. が操作をやめた（止められた）"))?
        .map_err(|e| fail(&e))
}

/// 画像つきの返事の頭の印（`ai/` が `see` の返事に、JPEG を base64 にしてつける）
const IMAGE_MARK: &str = "\u{1}image:";

/// `see` の返事を作る：JPEG の画像と、AI に読ませる文
pub fn pack_image(jpeg: &[u8], text: &str) -> String {
    use base64::Engine;
    format!("{IMAGE_MARK}{}\u{1}{text}", base64::engine::general_purpose::STANDARD.encode(jpeg))
}

/// `pack_image` の返事から画像を外して、文だけにする（ログに画像を残さないため）
pub fn without_image(answer: &str) -> String {
    match unpack_image(answer) {
        (Some(_), text) => format!("（画像は省略）{text}"),
        (None, text) => text,
    }
}

/// `pack_image` の返事を、画像（base64）と文に分ける
fn unpack_image(answer: &str) -> (Option<String>, String) {
    match answer.strip_prefix(IMAGE_MARK).and_then(|rest| rest.split_once('\u{1}')) {
        Some((image, text)) => (Some(image.to_string()), text.to_string()),
        None => (None, answer.to_string()),
    }
}

fn fail(message: &str) -> ErrorData {
    ErrorData::internal_error(message.to_string(), None)
}

#[cfg(test)]
mod tests {
    #[test]
    fn packs_images() {
        let packed = super::pack_image(&[0xFF, 0xD8, 0xFF], "画像（幅 10・高さ 20）");
        assert_eq!(
            super::unpack_image(&packed),
            (Some("/9j/".to_string()), "画像（幅 10・高さ 20）".to_string())
        );
        assert_eq!(super::unpack_image("ふつうの返事"), (None, "ふつうの返事".to_string()));
    }

    /// purpose は、ほかの欄といっしょに読める。なくても・知らない言葉でも、操作は止めない（#171）
    #[test]
    fn reads_purpose() {
        use super::{ClickArgs, Purpose};
        let read = |json: &str| serde_json::from_str::<ClickArgs>(json).unwrap();
        let args = read(r#"{"id": 3, "irreversible": true, "purpose": "finish"}"#);
        assert_eq!((args.id, args.irreversible, args.intent.intent().purpose), (3, true, Some(Purpose::Finish)));
        assert_eq!(read(r#"{"id": 3}"#).intent.intent().purpose, None);
        assert_eq!(read(r#"{"id": 3, "purpose": "dance"}"#).intent.intent().purpose, None);
    }

    /// doing（いまやっていること #434）は、ほかの欄といっしょに読める。改行は空白に、空白だけなら None、長すぎたら切る
    #[test]
    fn reads_doing() {
        use super::ClickArgs;
        let read = |json: &str| serde_json::from_str::<ClickArgs>(json).unwrap().intent.intent().doing;
        assert_eq!(
            read(r#"{"id": 3, "doing": " 天気のサイトで、\n明日の天気を探してる "}"#).as_deref(),
            Some("天気のサイトで、 明日の天気を探してる")
        );
        assert_eq!(read(r#"{"id": 3, "doing": "  "}"#), None);
        assert_eq!(read(r#"{"id": 3}"#), None);
        let long = read(&format!(r#"{{"id": 3, "doing": "{}"}}"#, "あ".repeat(60))).unwrap();
        assert_eq!(long.chars().count(), 41);
        assert!(long.ends_with('…'));
    }
}
