//! MaAI の相づちの予測（NEMU-Lab #348）。この PC に用意した Python を別のプロセスで動かし（`maai_worker.py`）、
//! マイクの音をパイプで渡して、相づちの確率を受け取る。用意のない PC・読み込み中・止まったときは確率が来ないので、
//! 呼ぶ側は息つぎの決まり（`nod.rs`）に戻る。配るアプリには Python も torch も入れない

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

/// 1 秒に計算する回数
const RATE: f32 = 10.0;
/// 計算に使うスレッドの数
const THREADS: u8 = 2;
/// 1 回に渡すサンプル数（16 kHz）
const FRAME: usize = (16000.0 / RATE) as usize;
/// これより前の確率は使わない
const FRESH: Duration = Duration::from_secs(1);

/// 環境のフォルダ：環境変数 NEMU_MAAI_HOME、アプリのデータの maai、`tools/maai-bench/README.md` の置き場所の順
fn home(app: &AppHandle) -> Option<PathBuf> {
    let set = std::env::var_os("NEMU_MAAI_HOME").map(PathBuf::from);
    let data = app.path().app_data_dir().ok().map(|dir| dir.join("maai"));
    let bench = app.path().home_dir().ok().map(|dir| dir.join("P2HACKS").join("NEMU_maai"));
    [set, data, bench].into_iter().flatten().find(|dir| python(dir).is_file())
}

fn python(home: &Path) -> PathBuf {
    home.join("venv").join("Scripts").join("python.exe")
}

/// 記録を空にして開き直す。子と自分の両方が、末尾に足す
fn fresh_log(path: &Path) -> std::io::Result<std::fs::File> {
    std::fs::File::create(path)?;
    std::fs::OpenOptions::new().append(true).open(path)
}

pub struct Maai {
    child: Child,
    sound: SyncSender<Vec<u8>>,
    pending: Vec<f32>,
    latest: Arc<Mutex<Option<(f32, Instant)>>>,
    log: PathBuf,
}

impl Maai {
    /// 環境がなければ None
    pub fn start(app: &AppHandle) -> Option<Self> {
        let home = home(app)?;
        let log = app.path().app_data_dir().ok()?.join("maai-nod.log");
        let mut command = Command::new(python(&home));
        command
            .args(["-I", "-u", "-X", "utf8", "-c", include_str!("maai_worker.py")])
            .args([RATE.to_string(), THREADS.to_string()])
            .env("HF_HOME", home.join("hf"))
            // モデルは用意のときに取ってある。聞いているあいだは外につながない
            .env("HF_HUB_OFFLINE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(fresh_log(&log).map_or_else(|_| Stdio::null(), Stdio::from));
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            command.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = command.spawn().map_err(|e| eprintln!("MaAI を始められなかった: {e}")).ok()?;
        let (mut stdin, stdout) = (child.stdin.take().expect("piped"), child.stdout.take().expect("piped"));
        // 書き込みで待ち受けが止まらないように、別のスレッドで書く
        let (sound, frames) = sync_channel::<Vec<u8>>(2);
        std::thread::spawn(move || {
            for frame in frames {
                if stdin.write_all(&frame).is_err() {
                    break;
                }
            }
        });
        let latest = Arc::new(Mutex::new(None));
        let heard = latest.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(p) = line.trim().parse::<f32>() {
                    *heard.lock().unwrap_or_else(|e| e.into_inner()) = Some((p, Instant::now()));
                }
            }
        });
        Some(Self { child, sound, pending: Vec::new(), latest, log })
    }

    /// マイクの音（16 kHz）を渡す。たまっていれば捨てる
    pub fn push(&mut self, samples: &[f32]) {
        self.pending.extend_from_slice(samples);
        while self.pending.len() >= FRAME {
            let frame = self.pending.drain(..FRAME).flat_map(f32::to_le_bytes).collect();
            let _ = self.sound.try_send(frame);
        }
    }

    /// いまの相づちの確率。1 秒より長く来ていなければ None
    pub fn probability(&self) -> Option<f32> {
        self.latest.lock().unwrap_or_else(|e| e.into_inner()).filter(|(_, at)| at.elapsed() < FRESH).map(|(p, _)| p)
    }

    /// 打つと決めたことを、記録に足す（しきい値を見直すため。話した中身は書かない）
    pub fn note(&self, p: f32) {
        if let Ok(mut log) = std::fs::OpenOptions::new().append(true).open(&self.log) {
            let _ = writeln!(log, "nod p={p:.2}");
        }
    }
}

impl Drop for Maai {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
