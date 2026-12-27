//! チャットでのファイルの受け渡し。
//!
//! - 使う人 → NEMU.：画面から届いたファイルを、作業フォルダの `received` に写す（`chat_attach_file`）。
//!   作業フォルダの中なので、どの頭脳も、許しを足さずに読める。頭脳には、ことばの最後の「［ファイル：フルパス］」の印で場所を渡す
//! - NEMU. → 使う人：返事に書いてあるファイルの場所を見つけ（`named_in`）、画面は開けるカードにして出す（`chat_open_file`）
//!
//! 返事は AI が書いたものなので、開くのは文書・画像・音などだけ。プログラムやスクリプトは、フォルダで見せるだけにする。

use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request};

/// 受け取るファイルの大きさの上限
const RECEIVE_MAX: usize = 100 * 1024 * 1024;
/// 受け取ったファイルの名前の長さの上限（拡張子もふくむ文字数）
const NAME_CHARS: usize = 100;
/// 1 つの返事に付けるカードの数の上限
const CARDS: usize = 8;
/// 返事の中の、場所とみなす文字数の上限（Windows の長いパスの、ふつうの上限）
const PATH_CHARS: usize = 260;

const MARK_OPEN: &str = "［ファイル：";
const MARK_CLOSE: char = '］';

/// 押したらそのまま開くファイル。ここにないもの（プログラム・スクリプト・マクロを持てる文書など）は、フォルダで見せる。
/// 前の形の doc・xls・ppt は、拡張子を変えずにマクロを持てるので入れない
const OPENS: &[&str] = &[
    "pdf", "docx", "xlsx", "pptx", "txt", "md", "csv", "tsv", "json", "log", "png", "jpg",
    "jpeg", "gif", "webp", "bmp", "mp3", "wav", "m4a", "flac", "ogg", "mp4", "mov", "webm", "mkv", "zip", "ics", "epub",
];

/// 画面に出すカード 1 枚の分
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Card {
    name: String,
    path: String,
}

/// 受け取ったファイルの置き場所（作業フォルダの中）
fn received() -> Result<PathBuf, String> {
    let dir = crate::folder::work()?.join("received");
    std::fs::create_dir_all(&dir).map_err(|e| format!("ファイルの置き場所を作れなかった: {e}"))?;
    Ok(dir)
}

/// 使う人が渡したファイルを置く。中身は本文（バイト列）、名前は `x-file-name`（URL の形にしたもの）で届く
#[tauri::command]
pub async fn chat_attach_file(request: Request<'_>) -> Result<Card, String> {
    let InvokeBody::Raw(bytes) = request.body() else { return Err("ファイルの形が正しくない".into()) };
    let name = request.headers().get("x-file-name").and_then(|v| v.to_str().ok()).unwrap_or("");
    receive(&received()?, &decode(name), bytes)
}

fn receive(dir: &Path, name: &str, bytes: &[u8]) -> Result<Card, String> {
    use std::io::Write;
    if bytes.len() > RECEIVE_MAX {
        return Err("ファイルが大きすぎるよ（100MB まで）".into());
    }
    let name = safe_name(name);
    let (stem, ext) = split_ext(&name);
    for n in 1..1000 {
        let name = if n == 1 { name.clone() } else { numbered(stem, ext, n) };
        let path = dir.join(&name);
        // 前に受け取った同じ名前のファイルは、上書きしない
        let mut file = match std::fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("ファイルを置けなかった: {e}")),
        };
        if let Err(e) = file.write_all(bytes) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(format!("ファイルを置けなかった: {e}"));
        }
        // 写すと「ネットから来た」の印が消えるので、付けておく（Office は保護ビューで開く）。付けられない場所なら、そのまま
        #[cfg(windows)]
        let _ = std::fs::write(format!("{}:Zone.Identifier", path.display()), "[ZoneTransfer]\r\nZoneId=3\r\n");
        return Ok(Card { name, path: path.display().to_string() });
    }
    Err("同じ名前のファイルが多すぎて置けなかった".into())
}

/// 同じ名前があるときの、番号を付けた名前。長さの上限に収まるように幹を切る（`marks` が同じ名前として認めるように）
fn numbered(stem: &str, ext: &str, n: u32) -> String {
    let tail = format!(" ({n}){ext}");
    let stem: String = stem.chars().take(NAME_CHARS - tail.chars().count()).collect();
    format!("{}{tail}", stem.trim_end())
}

/// `%E3%81%82` の形（JavaScript の encodeURIComponent）を戻す
fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3)).flatten().and_then(|h| u8::from_str_radix(h, 16).ok());
        out.push(hex.unwrap_or(bytes[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 名前を、幹と拡張子（点をふくむ。なければ空）に分ける
fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(at) if at > 0 => name.split_at(at),
        _ => (name, ""),
    }
}

/// Windows で使えて、印（［ファイル：…］）を壊さない名前にする。フォルダの部分は捨てる
fn safe_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = last
        .chars()
        .map(|c| if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*' | '`' | '［' | '］') { '_' } else { c })
        .collect();
    let clean = clean.trim().trim_end_matches(['.', ' ']);
    let (stem, ext) = split_ext(clean);
    let ext: String = ext.chars().take(16).collect();
    let mut stem: String = stem.chars().take(NAME_CHARS - ext.chars().count()).collect();
    if stem.is_empty() {
        stem = "file".into();
    }
    // CON・NUL・COM1 などは、Windows では機器の名前（拡張子が付いていても、最初の点の前で決まる）
    let head = stem.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let device = matches!(head.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((head.starts_with("COM") || head.starts_with("LPT")) && head.chars().count() == 4);
    if device {
        stem.insert(0, '_');
    }
    format!("{stem}{ext}")
}

/// 渡されたファイル（`chat_attach_file` が返した名前）の印。受け取ったフォルダにあるものだけ
pub fn marks(names: &[String]) -> Result<String, String> {
    let dir = received()?;
    let mut lines = Vec::new();
    for name in names {
        let path = dir.join(name);
        if safe_name(name) != *name || !path.is_file() {
            return Err(format!("渡されたファイル（{name}）が見つからない。もう一度渡してね"));
        }
        lines.push(format!("{MARK_OPEN}{}{MARK_CLOSE}", path.display()));
    }
    Ok(lines.join("\n"))
}

/// ファイルの印を外したことば（場所には「NEMU」が入るので、だれに話しかけたかを決めるときに使わない）
pub fn without_marks(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once(MARK_OPEN) {
        let Some((_, after)) = after.split_once(MARK_CLOSE) else { break };
        out.push_str(before);
        rest = after;
    }
    out.push_str(rest);
    out
}

/// 返事に場所が書いてある、いまあるファイル（書いてある順。重ねない）
pub fn named_in(text: &str) -> Vec<Card> {
    let Ok(work) = crate::folder::work() else { return Vec::new() };
    let is_file = |path: &str| !remote(path) && Path::new(path).is_file();
    find_paths(text, &work.display().to_string(), &is_file).into_iter().map(|path| Card { name: base_name(&path).to_string(), path }).collect()
}

/// この PC のドライブの中の場所か。ネットワークの場所は、見に行くだけで相手のコンピューターにつながるので、中を見る前に確かめる
pub fn on_this_pc(path: &str) -> bool {
    !cfg!(windows) || on_drive(path) && !remote(path)
}

/// ネットワークに割り当てたドライブか（返事が届いただけで、外につなぎに行かないように）
fn remote(path: &str) -> bool {
    #[cfg(windows)]
    {
        const DRIVE_REMOTE: u32 = 4;
        let root = windows::core::HSTRING::from(format!("{}\\", &path[..2]));
        unsafe { windows::Win32::Storage::FileSystem::GetDriveTypeW(&root) == DRIVE_REMOTE }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

fn base_name(path: &str) -> &str {
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// この PC のドライブから始まる場所か（`C:\…`）。`\\サーバー\…` は、調べるだけで外につなぎに行くので使わない
fn on_drive(path: &str) -> bool {
    let b = path.as_bytes();
    b.len() > 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/')
}

fn find_paths(text: &str, work: &str, is_file: &dyn Fn(&str) -> bool) -> Vec<String> {
    let mut found: Vec<(usize, String)> = Vec::new();
    // ドライブから始まる場所：文のどこで終わるか分からないので、行の終わりから縮めて、あるファイルに当たるまで見る
    for (at, _) in text.match_indices(':') {
        let Some(start) = at.checked_sub(1).filter(|s| text.is_char_boundary(*s)) else { continue };
        if text[..start].chars().next_back().is_some_and(|c| c.is_ascii_alphanumeric()) || !on_drive(&text[start..]) {
            continue;
        }
        let line = text[start..].lines().next().unwrap_or("");
        // 場所に使えない文字があれば、そこまで
        let end = line.char_indices().skip(2).find(|(_, c)| matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|' | '`')).map_or(line.len(), |(i, _)| i);
        let line = &line[..end];
        let cuts: Vec<usize> = line.char_indices().map(|(i, c)| i + c.len_utf8()).take(PATH_CHARS).collect();
        let whole = cuts.iter().rev().map(|&cut| &line[..cut]).find(|path| {
            // Windows は終わりの空白と点を無視するので、文の句点や空白までふくめて「ある」と答える
            path.len() > 3 && !path.ends_with(['.', ' ', '\\', '/']) && is_file(path)
        });
        if let Some(path) = whole {
            found.push((start, path.replace('/', "\\")));
        }
    }
    // `名前.docx` のように囲んだ名前：作業フォルダの中を見る
    let mut at = 0;
    for (i, part) in text.split('`').enumerate() {
        let name = part.trim();
        let plain = i % 2 == 1
            && !name.is_empty()
            && name.chars().count() <= PATH_CHARS
            && !split_ext(base_name(name)).1.is_empty()
            && !name.starts_with(['/', '\\'])
            && !name.contains(['\n', ':', '*', '?', '"', '<', '>', '|'])
            && !name.split(['/', '\\']).any(|p| p == "..");
        if plain {
            let path = format!("{work}\\{}", name.trim_start_matches("./").trim_start_matches(".\\").replace('/', "\\"));
            if is_file(&path) {
                found.push((at, path));
            }
        }
        at += part.len() + 1;
    }
    found.sort_by_key(|(at, _)| *at);
    let mut paths: Vec<String> = Vec::new();
    for (_, path) in found {
        if paths.len() < CARDS && !paths.iter().any(|p| p.eq_ignore_ascii_case(&path)) {
            paths.push(path);
        }
    }
    paths
}

/// カードを押したとき：開いてよい種類なら、いつものアプリで開く。`folder` か、ほかの種類なら、フォルダで選んで見せる
#[tauri::command]
pub async fn chat_open_file(path: String, folder: bool) -> Result<(), String> {
    if !on_drive(&path) || path.contains(['"', '\n', '\r']) {
        return Err("ファイルの場所が正しくない".into());
    }
    if !Path::new(&path).is_file() {
        return Err("ファイルが見つからないよ（動かしたか、ほかの PC のファイルかも）".into());
    }
    let args = if folder || !opens(&path) { format!("/select,\"{path}\"") } else { format!("\"{path}\"") };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("explorer.exe").raw_arg(&args).spawn().map_err(|e| format!("ファイルを開けなかった: {e}"))?;
    }
    let _ = args;
    Ok(())
}

fn opens(path: &str) -> bool {
    let ext = split_ext(base_name(path)).1.trim_start_matches('.').to_ascii_lowercase();
    OPENS.contains(&ext.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: &str = r"C:\Users\u\Documents\NEMU\work";

    fn find(text: &str, there: &[&str]) -> Vec<String> {
        find_paths(text, WORK, &|p| there.contains(&p.replace('/', "\\").as_str()))
    }

    #[test]
    fn names_are_made_safe() {
        assert_eq!(safe_name("課題 1.docx"), "課題 1.docx");
        assert_eq!(safe_name(r"..\..\a.txt"), "a.txt");
        assert_eq!(safe_name("../../x/b.pdf"), "b.pdf");
        assert_eq!(safe_name("a:b［写真：x］.txt"), "a_b_写真：x_.txt");
        assert_eq!(safe_name("con.txt"), "_con.txt");
        assert_eq!(safe_name("nul.tar.gz"), "_nul.tar.gz");
        assert_eq!(safe_name(" . "), "file");
        assert_eq!(safe_name(""), "file");
        let long = safe_name(&format!("{}.docx", "あ".repeat(300)));
        assert!(long.ends_with(".docx") && long.chars().count() == NAME_CHARS);
        assert_eq!(decode("%E8%AA%B2%E9%A1%8C%201.docx"), "課題 1.docx");
        assert_eq!(decode("100%"), "100%");
        assert_eq!(decode("%あ"), "%あ");
    }

    #[test]
    fn a_second_file_of_the_same_name_is_kept_apart() {
        let dir = std::env::temp_dir().join(format!("nemu-files-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(receive(&dir, "a.txt", b"1").unwrap().name, "a.txt");
        let second = receive(&dir, "a.txt", b"2").unwrap();
        assert_eq!(second.name, "a (2).txt");
        assert_eq!(std::fs::read(&second.path).unwrap(), b"2");
        assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"1");
        // 上限の長さの名前でも、番号を付けた名前がそのまま認められる
        let long = format!("{}.docx", "a".repeat(300));
        for _ in 0..3 {
            let name = receive(&dir, &long, b"x").unwrap().name;
            assert!(safe_name(&name) == name && name.ends_with(".docx"), "{name}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn marks_carry_only_received_files() {
        let card = receive(&received().unwrap(), "marks-test.txt", b"x").unwrap();
        let mark = marks(std::slice::from_ref(&card.name)).unwrap();
        assert_eq!(mark, format!("［ファイル：{}］", card.path));
        assert!(marks(&["../marks-test.txt".into()]).is_err());
        assert!(marks(&["nothing-here-12345.txt".into()]).is_err());
        assert_eq!(without_marks(&format!("ネルカ見て\n{mark}")), "ネルカ見て\n");
        assert_eq!(without_marks("［ファイル：とじてない"), "［ファイル：とじてない");
        let _ = std::fs::remove_file(&card.path);
    }

    #[test]
    fn finds_the_paths_written_in_a_reply() {
        let a = r"C:\Users\u\Documents\課題 1.docx";
        for text in [
            format!("できたよ。{a} に置いた"),
            format!("`{a}`"),
            format!("場所は「{a}」。"),
            format!("- **ファイル**：{a}\n- 見てね"),
            format!("[課題]({a})"),
            format!("{a}."),
            a.replace('\\', "/"),
        ] {
            assert_eq!(find(&text, &[a]), [a], "{text}");
        }
        // 2 つ・同じもの・ないもの
        let b = r"D:\b.pdf";
        assert_eq!(find(&format!("{b}、{a}、{b}"), &[a, b]), [b, a]);
        assert!(find(&format!("{a} は消した"), &[]).is_empty());
        // Windows は終わりの空白や点を無視して「ある」と答える
        let loose = |p: &str| p.trim_end_matches([' ', '.']) == b;
        assert_eq!(find_paths(&format!("{b} . だよ"), WORK, &loose), [b]);
    }

    #[test]
    fn finds_the_names_in_the_work_folder() {
        let made = format!(r"{WORK}\表\a.xlsx");
        assert_eq!(find("`表/a.xlsx` を作った", &[&made]), [made.as_str()]);
        assert_eq!(find("`./表/a.xlsx`", &[&made]), [made.as_str()]);
        assert!(find("表/a.xlsx を作った", &[&made]).is_empty());
        // 外へ出る場所・ほかの PC は見に行かない
        let never = |p: &str| -> bool { panic!("見に行った：{p}") };
        assert!(find_paths("`../secret.txt` と `\\\\server\\share\\a.txt` と `a` と http://x.y/a.txt", WORK, &never).is_empty());
    }

    #[test]
    fn programs_are_only_shown() {
        for ok in [r"C:\a.pdf", r"C:\a.b\課題.DOCX", r"C:\a.png"] {
            assert!(opens(ok), "{ok}");
        }
        for no in [r"C:\a.exe", r"C:\a.pdf.lnk", r"C:\a.docm", r"C:\a.doc", r"C:\a.xls", r"C:\a.js", r"C:\a.py", r"C:\a.html", r"C:\x.pdf\a", r"C:\a.bat"] {
            assert!(!opens(no), "{no}");
        }
    }
}
