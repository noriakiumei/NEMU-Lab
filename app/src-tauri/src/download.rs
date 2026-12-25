//! 大きいファイルを取って、中身を確かめてから置く（音声入力のモデル hear.rs と、この PC の声 voice_setup.rs）。
//! Windows に入っている curl.exe を使う。途中は `.part` に置き、SHA-256 が合ったものだけ名前を戻す

use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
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
    let mut file = File::open(path)?;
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
    let part = part_of(path);
    let done = fetch_part(url, path, &part, hash, stop);
    if done == Err(Trouble::Stopped) {
        let _ = fs::remove_file(&part);
    }
    done
}

fn fetch_part(url: &str, path: &Path, part: &Path, hash: &str, stop: &AtomicBool) -> Result<(), Trouble> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    // 前に全部取り終えて、確かめる前に終わっていたら、取り直さない
    if !(part.is_file() && sha256(part, stop)? == hash) {
        let mut tries = 1;
        loop {
            // 続きから取るか（途中のものが古い・こわれていると、最後まで取れても中身が合わない）
            let continued = part.metadata().is_ok_and(|file| file.len() > 0);
            let broken = match download(url, part, stop)? {
                Ok(()) if sha256(part, stop)? == hash => break,
                Ok(()) => Broken { why: "中身が合わない".into(), again: continued, restart: true },
                Err(broken) => broken,
            };
            if broken.restart {
                fs::remove_file(part)?;
            }
            if tries == TRIES || !broken.again {
                return Err(Trouble::Failed(format!("{name}: {}", broken.why)));
            }
            tries += 1;
            wait(RETRY_AFTER, stop)?;
        }
    }
    move_to(part, path)
}

/// 何回まで取りに行くかと、その間
const TRIES: u32 = 3;
const RETRY_AFTER: Duration = Duration::from_secs(if cfg!(test) { 0 } else { 3 });

fn wait(time: Duration, stop: &AtomicBool) -> Result<(), Trouble> {
    let until = Instant::now() + time;
    while Instant::now() < until {
        if stop.load(Ordering::SeqCst) {
            return Err(Trouble::Stopped);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Ok(())
}

/// 取れなかったとき、どうするか
struct Broken {
    why: String,
    /// もう一度取りに行ってみる
    again: bool,
    /// 途中のものからは続けられないので、はじめから取る
    restart: bool,
}

/// curl を 1 回動かして、part の続きに書き足す。
/// curl には書かせず、出したものをここで書く：このアプリが途中で終わったら（強制終了でも）、渡す先がなくなって curl も終わる
fn download(url: &str, part: &Path, stop: &AtomicBool) -> Result<Result<(), Broken>, Trouble> {
    let mut file = File::options().append(true).create(true).open(part)?;
    let from = file.metadata()?.len();
    let mut command = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    command.args(["--location", "--fail", "--silent", "--show-error"]).args(CURL_LIMITS);
    if from > 0 {
        command.arg("--continue-at").arg(from.to_string());
    }
    command.arg(url).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(|e| Trouble::Failed(format!("curl.exe を動かせない: {e}")))?;
    let mut out = child.stdout.take().expect("piped");
    let writing = std::thread::spawn(move || std::io::copy(&mut out, &mut file).map(|_| ()));
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if stop.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = writing.join();
            return Err(Trouble::Stopped);
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    if let Err(e) = writing.join().unwrap_or_else(|_| Err(std::io::Error::other("書くところが止まった"))) {
        return Err(Trouble::Failed(format!("{} を書き込めなかった（ディスクの空きを確かめてください）: {e}", part.display())));
    }
    if status.success() {
        return Ok(Ok(()));
    }
    let mut why = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut why);
    }
    Ok(Err(broken(status.code(), why.trim(), from)))
}

/// curl の終わり方から、どうするかを決める
fn broken(code: Option<i32>, why: &str, from: u64) -> Broken {
    // 22 は、サーバーが断った（「… returned error: 503」）
    let http = why.rsplit("error: ").next().and_then(|rest| rest.get(..3)?.parse::<u32>().ok()).filter(|_| code == Some(22));
    // 33・416：続きから取れない（416 を「もう全部ある」と読んで成功で終わる curl もある。そのときは中身が合わないので、やはりはじめから取る）
    let restart = from > 0 && (code == Some(33) || http == Some(416));
    let again = restart || http.map_or(code != Some(22), |http| http >= 500 || matches!(http, 408 | 429));
    Broken { why: why.into(), again, restart }
}

/// 名前を変える（移す）。Windows では、ウイルス対策のソフトなどが開いているあいだは断られるので、少し待ってくり返す
pub fn move_to(from: &Path, to: &Path) -> Result<(), Trouble> {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        match fs::rename(from, to) {
            Err(e) if cfg!(windows) && e.kind() == std::io::ErrorKind::PermissionDenied && Instant::now() < until => std::thread::sleep(Duration::from_millis(300)),
            Err(e) => return Err(Trouble::Failed(format!("{} を置けなかった: {e}", to.display()))),
            Ok(()) => return Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HELLO: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-download-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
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
        fs::write(&from, "hello").unwrap();
        let (to, go) = (dir.join("in/to.bin"), AtomicBool::new(false));
        assert_eq!(fetch(&url(&from), &to, &"0".repeat(64), &go), Err(Trouble::Failed("to.bin: 中身が合わない".into())));
        assert!(!to.exists() && !part_of(&to).exists());
        fetch(&url(&from), &to, HELLO, &go).unwrap();
        assert_eq!(fs::read_to_string(&to).unwrap(), "hello");
        assert!(!part_of(&to).exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn continues_and_does_not_fetch_twice() {
        let dir = folder("resume");
        let (from, to, go) = (dir.join("from"), dir.join("to.bin"), AtomicBool::new(false));
        fs::write(&from, "hello").unwrap();
        fs::write(part_of(&to), "hel").unwrap();
        fetch(&url(&from), &to, HELLO, &go).unwrap();
        assert_eq!(fs::read_to_string(&to).unwrap(), "hello");
        // 全部取れていれば、取りに行かない（元がなくても終わる）
        fs::rename(&to, part_of(&to)).unwrap();
        fetch(&url(&dir.join("none")), &to, HELLO, &go).unwrap();
        assert!(to.is_file());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn stopping_leaves_nothing() {
        let dir = folder("stop");
        let to = dir.join("to.bin");
        fs::write(part_of(&to), "hel").unwrap();
        assert_eq!(fetch(&url(&dir.join("from")), &to, HELLO, &AtomicBool::new(true)), Err(Trouble::Stopped));
        assert!(!to.exists() && !part_of(&to).exists());
        let _ = fs::remove_dir_all(dir);
    }

    /// 決めた返事を 1 回に 1 つずつ返す、この PC の中のサーバー。来た頼みの Range を返す
    fn server(answers: Vec<&'static str>) -> (String, std::thread::JoinHandle<Vec<Option<String>>>) {
        use std::io::{BufRead, BufReader, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/to.bin", listener.local_addr().unwrap());
        let asked = std::thread::spawn(move || {
            let mut ranges = Vec::new();
            for answer in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let lines = BufReader::new(stream.try_clone().unwrap()).lines().map_while(Result::ok).take_while(|line| !line.is_empty());
                ranges.push(lines.filter_map(|line| line.to_ascii_lowercase().strip_prefix("range: ").map(String::from)).last());
                stream.write_all(answer.as_bytes()).unwrap();
            }
            ranges
        });
        (url, asked)
    }

    /// 途中で切れる・サーバーが一時的に断る、のどちらでも、取れたところから続ける
    #[test]
    fn a_broken_line_or_a_busy_server_does_not_lose_what_we_have() {
        let dir = folder("broken");
        let to = dir.join("to.bin");
        let (url, asked) = server(vec![
            "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhel",
            "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 3-4/5\r\nContent-Length: 2\r\nConnection: close\r\n\r\nlo",
        ]);
        fetch(&url, &to, HELLO, &AtomicBool::new(false)).unwrap();
        assert_eq!(fs::read_to_string(&to).unwrap(), "hello");
        assert_eq!(asked.join().unwrap(), [None, Some("bytes=3-".into()), Some("bytes=3-".into())]);
        let _ = fs::remove_dir_all(dir);
    }

    /// 続きから取れないときは、はじめから取る。なくなったファイルは、くり返し取りに行かない
    #[test]
    fn starts_over_only_when_it_cannot_continue() {
        let dir = folder("over");
        let to = dir.join("to.bin");
        fs::write(part_of(&to), "xxxxxxx").unwrap();
        let (url, asked) = server(vec![
            "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello",
        ]);
        fetch(&url, &to, HELLO, &AtomicBool::new(false)).unwrap();
        assert_eq!(asked.join().unwrap(), [Some("bytes=7-".into()), None]);
        let (url, asked) = server(vec!["HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"]);
        assert!(matches!(fetch(&url, &dir.join("none.bin"), HELLO, &AtomicBool::new(false)), Err(Trouble::Failed(why)) if why.contains("404")));
        assert_eq!(asked.join().unwrap().len(), 1);
        let _ = fs::remove_dir_all(dir);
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
