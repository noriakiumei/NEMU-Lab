//! 大きいファイルを取って、中身を確かめてから置く（音声入力のモデル hear.rs と、この PC の声 voice_setup.rs）。
//! Windows に入っている curl.exe を使う。途中は `.part` に置き、SHA-256 が合ったものだけ名前を戻す

use sha2::{Digest, Sha256};
use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};

/// 「つながらない（20 秒）」と「1 KB/秒 より遅いまま 60 秒進まない」で切る。上限がないと、ネットが途中で止まったとき
/// 「準備をしているよ」のまま固まり、ダウンロードのロックも放さない
const CURL_LIMITS: [&str; 6] = ["--connect-timeout", "20", "--speed-limit", "1024", "--speed-time", "60"];

#[derive(Debug, PartialEq)]
pub enum Trouble {
    /// 使う人がやめた
    Stopped,
    Failed(String),
}

impl From<std::io::Error> for Trouble {
    fn from(error: std::io::Error) -> Self {
        Trouble::Failed(error.to_string())
    }
}

/// 取っている途中のファイル
pub fn part_of(path: &Path) -> PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".part");
    path.with_file_name(name)
}

/// stop が true になるまで続ける。true なら、やめて Stopped を返す
pub fn sha256(path: &Path, stop: &AtomicBool) -> Result<String, Trouble> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut chunk = vec![0u8; 1 << 20];
    loop {
        if stop.load(Ordering::SeqCst) {
            return Err(Trouble::Stopped);
        }
        let read = file.read(&mut chunk)?;
        if read == 0 {
            break;
        }
        hasher.update(&chunk[..read]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// url を path に取る。前に途中で切れたものが残っていれば、続きから取る。
/// つながらなかったときは途中のものを残し、使う人がやめたとき・中身が合わないときは消す
pub fn fetch(url: &str, path: &Path, hash: &str, stop: &AtomicBool) -> Result<(), Trouble> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let part = part_of(path);
    // 前に全部取り終えて、確かめる前に終わっていたら、取り直さない
    if !(part.is_file() && sha256(&part, stop).inspect_err(|t| clear_if_stopped(t, &part))? == hash) {
        download(url, &part, &name, stop).inspect_err(|t| clear_if_stopped(t, &part))?;
        if sha256(&part, stop).inspect_err(|t| clear_if_stopped(t, &part))? != hash {
            let _ = std::fs::remove_file(&part);
            return Err(Trouble::Failed(format!("{name} の中身が合わない")));
        }
    }
    Ok(std::fs::rename(&part, path)?)
}

fn clear_if_stopped(trouble: &Trouble, part: &Path) {
    if *trouble == Trouble::Stopped {
        let _ = std::fs::remove_file(part);
    }
}

fn download(url: &str, part: &Path, name: &str, stop: &AtomicBool) -> Result<(), Trouble> {
    let mut command = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    command
        .args(["--location", "--fail", "--silent", "--show-error", "--retry", "2", "--continue-at", "-"])
        .args(CURL_LIMITS)
        .arg("--output")
        .arg(part)
        .arg(url)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|e| Trouble::Failed(format!("curl.exe を動かせない: {e}")))?;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if stop.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Trouble::Stopped);
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    if status.success() {
        return Ok(());
    }
    let mut why = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut why);
    }
    // 途中のものを残すと次も同じところで止まるもの：22（サーバーが断った。続きを頼む場所が合わないときも）・23（書き込めない。たいてい空きがない）・33（続きから取れない）
    if matches!(status.code(), Some(22 | 23 | 33)) {
        let _ = std::fs::remove_file(part);
    }
    if status.code() == Some(23) {
        return Err(Trouble::Failed(format!("{name} を書き込めなかった（ディスクの空きを確かめてください）")));
    }
    Err(Trouble::Failed(format!("{name}: {}", why.trim())))
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-download-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// この PC の中のファイルを、curl で取る（ネットは使わない）
    fn url(path: &Path) -> String {
        format!("file:///{}", path.to_string_lossy().replace('\\', "/").trim_start_matches('/'))
    }

    #[test]
    fn keeps_only_what_matches() {
        let dir = folder("match");
        let from = dir.join("from");
        std::fs::write(&from, "hello").unwrap();
        let (to, go) = (dir.join("in/to.bin"), AtomicBool::new(false));
        assert_eq!(fetch(&url(&from), &to, &"0".repeat(64), &go), Err(Trouble::Failed("to.bin の中身が合わない".into())));
        assert!(!to.exists() && !part_of(&to).exists());
        fetch(&url(&from), &to, HELLO, &go).unwrap();
        assert_eq!(std::fs::read_to_string(&to).unwrap(), "hello");
        assert!(!part_of(&to).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn continues_and_does_not_fetch_twice() {
        let dir = folder("resume");
        let (from, to, go) = (dir.join("from"), dir.join("to.bin"), AtomicBool::new(false));
        std::fs::write(&from, "hello").unwrap();
        std::fs::write(part_of(&to), "hel").unwrap();
        fetch(&url(&from), &to, HELLO, &go).unwrap();
        assert_eq!(std::fs::read_to_string(&to).unwrap(), "hello");
        // 全部取れていれば、取りに行かない（元がなくても終わる）
        std::fs::rename(&to, part_of(&to)).unwrap();
        fetch(&url(&dir.join("none")), &to, HELLO, &go).unwrap();
        assert!(to.is_file());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn stopping_leaves_nothing() {
        let dir = folder("stop");
        let to = dir.join("to.bin");
        std::fs::write(part_of(&to), "hel").unwrap();
        assert_eq!(fetch(&url(&dir.join("from")), &to, HELLO, &AtomicBool::new(true)), Err(Trouble::Stopped));
        assert!(!to.exists() && !part_of(&to).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ダウンロードが止まったまま固まらないように、つながるまでと、進まないときの上限を curl.exe に渡す
    #[test]
    fn downloads_give_up_when_stalled() {
        let value = |flag: &str| CURL_LIMITS.iter().position(|a| *a == flag).and_then(|i| CURL_LIMITS.get(i + 1)?.parse::<u32>().ok());
        assert!(value("--connect-timeout").is_some_and(|s| (5..=60).contains(&s)));
        assert!(value("--speed-limit").is_some_and(|s| s > 0));
        assert!(value("--speed-time").is_some_and(|s| (10..=120).contains(&s)));
    }
}
