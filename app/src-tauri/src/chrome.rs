//! NEMU.の手のパーツ：専用の Chrome を開き、押す場所を Windows UI Automation で探して、押す。
//! UI Automation とクリックは PowerShell のスクリプト（`app/src-tauri/scripts/chrome.ps1`）で行う。
//! #85 のモック v2 から移した。決めた理由は `docs/decisions/007-press-with-ui-automation.md`。

use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

use serde::Deserialize;

/// Chrome の中の押す場所
#[derive(Debug, Clone, Copy)]
pub enum Step {
    /// タブの並びの「新しいタブ」ボタン
    NewTab,
    /// アドレスバー
    Address,
}

impl Step {
    fn arg(self) -> &'static str {
        match self {
            Step::NewTab => "new-tab",
            Step::Address => "address",
        }
    }
}

/// 押す場所。画面の物理ピクセル
#[derive(Debug, Clone, Deserialize)]
pub struct Target {
    pub x: i32,
    pub y: i32,
}

/// NEMU. が操作する、専用の Chrome
pub struct Chrome {
    pid: u32,
    /// プロフィールのフォルダ（DevTools のポートが書かれる。`cdp.rs`）
    profile: PathBuf,
}

const SCRIPT: &str = include_str!("../scripts/chrome.ps1");
/// Chrome を開いてから、操作できるようになるまで待つ長さ
const READY_LIMIT: Duration = Duration::from_secs(20);

impl Chrome {
    /// 使う人の Chrome とは別のプロフィールで、新しい Chrome を開き、UI Automation で「新しいタブ」ボタンが読めるまで待つ（`demo.rs` のタスクトレイのデモ）。
    /// 使う人のログインや履歴には触らない
    pub fn open() -> Result<Self, String> {
        let chrome = Self::launch()?;
        chrome.wait_for_tabs()?;
        Ok(chrome)
    }

    /// AI に任せる作業の Chrome を開き、DevTools でページが読めるまで待つ（監査⑥）。
    /// ほかのウィンドウの後ろに隠れていても待てる。DevTools につなげなければ、前と同じく UI Automation で待ち、本物のマウスで操作する
    pub fn open_for_ai() -> Result<(Self, Option<crate::cdp::Cdp>), String> {
        let chrome = Self::launch()?;
        match crate::cdp::Cdp::connect(&chrome.profile) {
            Ok(cdp) => {
                let since = Instant::now();
                while !cdp.has_page() {
                    if since.elapsed() > READY_LIMIT {
                        return Err("Chrome は開いたが、ページが読めるようにならなかった".into());
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
                Ok((chrome, Some(cdp)))
            }
            Err(e) => {
                eprintln!("Chrome に DevTools Protocol でつなげなかった: {e}");
                chrome.wait_for_tabs()?;
                Ok((chrome, None))
            }
        }
    }

    /// ウィンドウが出て、UI Automation で「新しいタブ」ボタンが読めるようになるまで待つ
    fn wait_for_tabs(&self) -> Result<(), String> {
        let since = Instant::now();
        loop {
            std::thread::sleep(Duration::from_millis(700));
            match self.locate(Step::NewTab) {
                Ok(_) => return Ok(()),
                Err(e) if since.elapsed() > READY_LIMIT => return Err(e),
                Err(_) => {}
            }
        }
    }

    /// 新しいプロフィールで Chrome を起動する（待たない）
    fn launch() -> Result<Self, String> {
        let exe = find_chrome().ok_or("Chrome が見つからない（インストールされていない？）")?;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        // 同じプロフィールの Chrome が開いていると、新しいプロセスはそちらに渡して終わってしまう。毎回別のフォルダにする
        let profile = std::env::temp_dir().join(format!("nemu-chrome-{stamp}"));
        remove_old_profiles();
        // ダウンロードは、聞かずに NEMU. 専用フォルダの downloads に入れる（`folder.rs`）
        if let Ok(downloads) = crate::folder::downloads() {
            let prefs = serde_json::json!({
                "download": { "default_directory": downloads, "prompt_for_download": false },
                "savefile": { "default_directory": downloads },
            });
            let default = profile.join("Default");
            if std::fs::create_dir_all(&default).is_ok() {
                let _ = std::fs::write(default.join("Preferences"), prefs.to_string());
            }
        }
        let child = hidden(Command::new(exe))
            .arg(format!("--user-data-dir={}", profile.display()))
            .args([
                "--no-first-run",
                "--no-default-browser-check",
                "--start-maximized",
                // UI Automation でタブやアドレスバーを読めるようにする
                "--force-renderer-accessibility",
                // DevTools Protocol で押す・打つ（#187）。ポートは空いているものを Chrome が選び、プロフィールに書く
                "--remote-debugging-port=0",
                // ほかのウィンドウの後ろに隠れていても、ページを止めずに動かす（使う人が前で別のことをしていても操作できるように）
                "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
                "--disable-background-timer-throttling",
                "--disable-features=CalculateNativeWinOcclusion",
                "about:blank",
            ])
            .spawn()
            .map_err(|e| format!("Chrome を開けなかった: {e}"))?;
        Ok(Self { pid: child.id(), profile })
    }

    /// Chrome のプロセスの番号（`screen/` がウィンドウを探すのに使う）
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// 押す場所を探す（まだ押さない）
    pub fn locate(&self, step: Step) -> Result<Target, String> {
        self.run(&["-Mode", "inspect", "-Step", step.arg()])
    }

    /// 承認された場所を押す。押す直前に、場所が変わっていないかをもう一度確かめる。
    /// `text` があれば、押したあとに文字を入れて Enter を押し、結果が出たかを確かめる
    pub fn press(&self, step: Step, target: &Target, text: Option<&str>) -> Result<(), String> {
        let (x, y) = (target.x.to_string(), target.y.to_string());
        let mut args = vec!["-Mode", "press", "-Step", step.arg(), "-X", &x, "-Y", &y];
        if let Some(text) = text {
            args.extend(["-Text", text]);
        }
        self.run(&args).map(|_: Target| ())
    }

    fn run(&self, args: &[&str]) -> Result<Target, String> {
        let pid = self.pid.to_string();
        let nemu = std::process::id().to_string();
        let output = hidden(Command::new("powershell.exe"))
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File"])
            .arg(script_path()?)
            .args(["-BrowserPid", &pid, "-NemuPid", &nemu])
            .args(args)
            .output()
            .map_err(|e| format!("PowerShell を動かせなかった: {e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            // PowerShell のエラーは何行にもなるので、最初の行（throw した文）だけにする
            let first = err.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("不明なエラー");
            return Err(first.trim_start_matches("Exception: ").to_string());
        }
        serde_json::from_slice(&output.stdout)
            .map_err(|e| format!("押す場所を読めなかった: {e}"))
    }
}

/// スクリプトを一時フォルダに書き出す。Windows PowerShell 5 が日本語を読めるよう、先頭に BOM を付ける
fn script_path() -> Result<PathBuf, String> {
    let path = std::env::temp_dir().join("nemu-chrome.ps1");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice(SCRIPT.as_bytes());
    std::fs::write(&path, bytes).map_err(|e| format!("スクリプトを書き出せなかった: {e}"))?;
    Ok(path)
}

/// 前に開いた専用の Chrome のプロフィール（1 つ 100 MB ほど）を消す。
/// まだ開いている Chrome のものは、ファイルが使われていて消せないので、そのまま残る
fn remove_old_profiles() {
    let Ok(entries) = std::fs::read_dir(std::env::temp_dir()) else {
        return;
    };
    for entry in entries.flatten() {
        if entry.file_name().to_string_lossy().starts_with("nemu-chrome-") {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

/// よくある Chrome の置き場所から探す
pub fn find_chrome() -> Option<PathBuf> {
    ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|dir| PathBuf::from(dir).join(r"Google\Chrome\Application\chrome.exe"))
        .find(|path| path.exists())
}

/// 黒いコンソールのウィンドウを出さずに動かす
#[cfg_attr(not(windows), allow(unused_mut))]
pub fn hidden(mut command: Command) -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}
