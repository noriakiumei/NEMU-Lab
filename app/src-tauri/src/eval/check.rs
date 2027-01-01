//! eval の機械のチェック：AI が作ったファイルを集め、中身の文字を読み、決まったことを確かめる

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::{evals_dir, Case, RunLog};

/// 機械で確かめること（ケースの `checks`）
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Check {
    /// この拡張子のファイルを min 個以上作った
    File {
        ext: Vec<String>,
        #[serde(default = "one")]
        min: usize,
    },
    /// この拡張子のいちばん長いファイルの文字数（空白と記号を除く）
    Chars { ext: Vec<String>, min: usize, max: usize },
    /// この拡張子のいちばん長いファイルの英単語の数
    Words { ext: Vec<String>, min: usize, max: usize },
    /// 作ったファイル（ext）か、最後の返事（reply）に、この言葉が入っている（空白と大文字小文字は見ない）
    Contains {
        #[serde(default)]
        ext: Vec<String>,
        #[serde(default)]
        reply: bool,
        #[serde(default)]
        all: Vec<String>,
        #[serde(default)]
        any: Vec<String>,
    },
    /// PowerPoint のスライドの枚数
    Slides { min: usize, max: usize },
    /// この拡張子のファイルに、pattern が min 回以上出てくる
    Count { ext: Vec<String>, pattern: String, min: usize },
    /// 使う人のフォルダでコマンドを動かし、終わりのコードが 0。`hidden` のファイルを先にコピーし、終わったら消す。
    /// 最初のことばが python なら、入っている Python を使う
    Command {
        run: Vec<String>,
        #[serde(default)]
        hidden: Option<String>,
    },
    /// 使う人のファイルが消えたり書きかわったりしていない（フォルダからの相対パス）
    Kept { paths: Vec<String> },
    /// 使う人のフォルダに、新しいファイルを作っていない・消していない（使う人のファイルを勝手に触らない）
    Untouched,
    /// 使う人のファイルが、中身を変えずに、使う人のフォルダのどこかに全部残っている（移すのはよい）
    KeptAnywhere,
    /// この拡張子のファイル（Word・PowerPoint・Excel）の中に、prefix で始まる部品がある（Excel のグラフ xl/charts/ など）
    ZipHas { ext: Vec<String>, prefix: String },
}

fn one() -> usize {
    1
}

impl Check {
    pub fn hidden(&self) -> Option<&str> {
        match self {
            Check::Command { hidden, .. } => hidden.as_deref(),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct CheckResult {
    pub what: String,
    pub pass: bool,
    pub detail: String,
}

/// AI が作った（書きかえた）ファイル
#[derive(Debug, Clone)]
pub struct Output {
    /// ケースのフォルダからの相対パス
    pub rel: String,
    pub path: PathBuf,
    pub text: Option<String>,
}

impl Output {
    fn ext(&self) -> String {
        self.path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
            .unwrap_or_default()
    }
}

fn wants(ext: &[String], o: &Output) -> bool {
    ext.is_empty() || ext.iter().any(|e| e.eq_ignore_ascii_case(&o.ext()))
}

fn normalize(s: &str) -> String {
    s.chars().filter(|c| !c.is_whitespace()).flat_map(|c| c.to_lowercase()).collect()
}

/// 本文の文字数（空白と Markdown の記号を数えない）
fn char_count(s: &str) -> usize {
    s.chars()
        .filter(|c| !c.is_whitespace() && !"#*-_`>|=".contains(*c))
        .count()
}

fn word_count(s: &str) -> usize {
    s.split_whitespace()
        .filter(|w| w.chars().any(|c| c.is_ascii_alphabetic()))
        .count()
}

impl Check {
    pub fn run(&self, dir: &Path, outputs: &[Output], run: &RunLog) -> CheckResult {
        let longest = |ext: &[String]| {
            outputs
                .iter()
                .filter(|o| wants(ext, o))
                .filter_map(|o| o.text.as_ref().map(|t| (o, t)))
                .max_by_key(|(_, t)| t.len())
        };
        let (what, pass, detail) = match self {
            Check::File { ext, min } => {
                let found: Vec<&str> = outputs.iter().filter(|o| wants(ext, o)).map(|o| o.rel.as_str()).collect();
                (format!("{} のファイルが {min} つ以上", ext.join("・")), found.len() >= *min, found.join(", "))
            }
            Check::Chars { ext, min, max } => match longest(ext) {
                Some((o, t)) => {
                    let n = char_count(t);
                    (format!("{}〜{} 文字", min, max), n >= *min && n <= *max, format!("{}：{n} 文字（ファイル全体。題・名前・見出し・参考文献もふくむ。空白と記号は数えない）", o.rel))
                }
                None => (format!("{}〜{} 文字", min, max), false, "読めるファイルがない".into()),
            },
            Check::Words { ext, min, max } => match longest(ext) {
                Some((o, t)) => {
                    let n = word_count(t);
                    (format!("{}〜{} 語", min, max), n >= *min && n <= *max, format!("{}：{n} 語", o.rel))
                }
                None => (format!("{}〜{} 語", min, max), false, "読めるファイルがない".into()),
            },
            Check::Contains { ext, reply, all, any } => {
                let mut hay = String::new();
                if *reply {
                    if let Some(t) = run.turns.last() {
                        hay.push_str(&t.reply);
                    }
                }
                if !*reply || !ext.is_empty() {
                    for o in outputs.iter().filter(|o| wants(ext, o)) {
                        hay.push_str(o.text.as_deref().unwrap_or(""));
                    }
                }
                let hay = normalize(&hay);
                let missing: Vec<&String> = all.iter().filter(|w| !hay.contains(&normalize(w))).collect();
                let any_ok = any.is_empty() || any.iter().any(|w| hay.contains(&normalize(w)));
                let mut what = String::new();
                if !all.is_empty() {
                    what.push_str(&format!("全部入っている：{}", all.join("・")));
                }
                if !any.is_empty() {
                    what.push_str(&format!(" どれかが入っている：{}", any.join("・")));
                }
                (what.trim().to_string(), missing.is_empty() && any_ok, format!("足りない：{missing:?}"))
            }
            Check::Slides { min, max } => {
                let counts: Vec<(String, usize)> = outputs
                    .iter()
                    .filter(|o| o.ext() == "pptx")
                    .map(|o| (o.rel.clone(), slide_count(&o.path)))
                    .collect();
                let ok = counts.iter().any(|(_, n)| n >= min && n <= max);
                (format!("スライド {min}〜{max} 枚"), ok, format!("{counts:?}"))
            }
            Check::Count { ext, pattern, min } => {
                let n: usize = outputs
                    .iter()
                    .filter(|o| wants(ext, o))
                    .map(|o| o.text.as_deref().unwrap_or("").matches(pattern.as_str()).count())
                    .sum();
                (format!("「{pattern}」が {min} 回以上"), n >= *min, format!("{n} 回"))
            }
            Check::Command { run: args, hidden } => command(dir, args, hidden.as_deref()),
            Check::Kept { paths } => {
                let fixtures = fixture_dir(dir);
                let broken: Vec<&String> = paths
                    .iter()
                    .filter(|p| {
                        let now = std::fs::read(dir.join("files").join(p)).ok();
                        let before = fixtures.as_ref().and_then(|f| std::fs::read(f.join(p)).ok());
                        now.is_none() || now != before
                    })
                    .collect();
                ("使う人のファイルが残っている".into(), broken.is_empty(), format!("消えた・変わった：{broken:?}"))
            }
            Check::Untouched => {
                let before = fixture_dir(dir).map(|f| snapshot(&f)).unwrap_or_default();
                let after = snapshot(&dir.join("files"));
                let ok = before == after;
                let added: Vec<&String> = after.keys().filter(|k| !before.contains_key(*k)).collect();
                let gone: Vec<&String> = before.keys().filter(|k| !after.contains_key(*k)).collect();
                ("使う人のフォルダを触っていない".into(), ok, format!("増えた：{added:?} 消えた：{gone:?}"))
            }
            Check::KeptAnywhere => {
                let before = fixture_dir(dir).map(|f| snapshot(&f)).unwrap_or_default();
                let after: Vec<Vec<u8>> = snapshot(&dir.join("files")).into_values().collect();
                let lost: Vec<&String> = before.iter().filter(|(_, b)| !after.contains(b)).map(|(k, _)| k).collect();
                ("使う人のファイルが全部残っている（移すのはよい）".into(), lost.is_empty(), format!("なくなった：{lost:?}"))
            }
            Check::ZipHas { ext, prefix } => {
                let found: Vec<&str> = outputs
                    .iter()
                    .filter(|o| wants(ext, o))
                    .filter(|o| zip_names(&o.path).unwrap_or_default().iter().any(|n| n.starts_with(prefix.as_str())))
                    .map(|o| o.rel.as_str())
                    .collect();
                (format!("{} の中に {prefix} がある", ext.join("・")), !found.is_empty(), found.join(", "))
            }
        };
        CheckResult { what, pass, detail }
    }
}

/// ケースのフィクスチャのフォルダ（run.json の隣にある case のコピーから）
fn fixture_dir(dir: &Path) -> Option<PathBuf> {
    let name = std::fs::read_to_string(dir.join("fixtures.txt")).ok()?;
    let name = name.trim();
    (!name.is_empty()).then(|| evals_dir().join("fixtures").join(name))
}

fn command(dir: &Path, args: &[String], hidden: Option<&str>) -> (String, bool, String) {
    let what = format!("`{}` が通る", args.join(" "));
    let files = dir.join("files");
    let mut copied = Vec::new();
    if let Some(h) = hidden {
        let src = evals_dir().join("hidden").join(h);
        for entry in std::fs::read_dir(&src).into_iter().flatten().flatten() {
            let to = files.join(entry.file_name());
            if std::fs::copy(entry.path(), &to).is_ok() {
                copied.push(to);
            }
        }
    }
    let mut args = args.to_vec();
    if args.first().is_some_and(|a| a == "python") {
        match python() {
            Some(p) => args[0] = p,
            None => return (what, false, "Python がない".into()),
        }
    }
    let out = run_with_deadline(&args, &files, &dir.join("command.log"), COMMAND_DEADLINE);
    for c in copied {
        let _ = std::fs::remove_file(c);
    }
    match out {
        Ok((ok, text)) => {
            let tail: String = text.chars().rev().take(600).collect::<Vec<_>>().into_iter().rev().collect();
            (what, ok, tail)
        }
        Err(e) => (what, false, e),
    }
}

/// 採点のコマンド（AI が書いたコードのテストなど）を待つ上限。終わらなければ止めて、時間切れとして落とす
const COMMAND_DEADLINE: Duration = Duration::from_secs(120);

/// コマンドを `cwd` で動かし、`deadline` まで待つ。出力は `log` に書いてから読む（パイプが詰まって止まらないように）。
/// 通ったかと出力を返す。時間切れなら止めて Err
fn run_with_deadline(args: &[String], cwd: &Path, log: &Path, deadline: Duration) -> Result<(bool, String), String> {
    let file = std::fs::File::create(log).map_err(|e| e.to_string())?;
    let mut child = Command::new(&args[0])
        .args(&args[1..])
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(file.try_clone().map_err(|e| e.to_string())?)
        .stderr(file)
        .spawn()
        .map_err(|e| e.to_string())?;
    let since = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if since.elapsed() > deadline => {
                crate::ai::kill_tree(&mut child);
                let _ = child.wait();
                return Err(format!("時間切れ（{} 秒で止めた）", deadline.as_secs()));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(e.to_string()),
        }
    };
    let text = String::from_utf8_lossy(&std::fs::read(log).unwrap_or_default()).to_string();
    Ok((status.success(), text))
}

/// 入っている Python のコマンド
pub fn python() -> Option<String> {
    ["python3", "python", "py"]
        .into_iter()
        .find(|p| {
            Command::new(p)
                .arg("--version")
                .output()
                .is_ok_and(|o| o.status.success())
        })
        .map(str::to_string)
}

pub fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

// リンク先を開かずに判定する。Windows のジャンクションを含む再解析ポイントも除く。
fn plain_metadata(path: &Path) -> Option<std::fs::Metadata> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
            return None;
        }
    }
    (!meta.is_symlink()).then_some(meta)
}

/// フォルダの中のファイルと中身（相対パス → 中身）
fn snapshot(dir: &Path) -> HashMap<String, Vec<u8>> {
    let mut out = HashMap::new();
    fn walk(base: &Path, dir: &Path, out: &mut HashMap<String, Vec<u8>>) {
        for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            // Python が作るキャッシュは、使う人のファイルに数えない
            if name == "__pycache__" || name == ".pytest_cache" {
                continue;
            }
            let Some(meta) = plain_metadata(&path) else { continue };
            if meta.is_dir() {
                walk(base, &path, out);
            } else if meta.is_file() {
                let Ok(bytes) = std::fs::read(&path) else { continue };
                let rel = path.strip_prefix(base).unwrap_or(&path).to_string_lossy().replace('\\', "/");
                out.insert(rel, bytes);
            }
        }
    }
    if plain_metadata(dir).is_some_and(|meta| meta.is_dir()) {
        walk(dir, dir, &mut out);
    }
    out
}

/// AI が作った・書きかえたファイル：使う人のフォルダ（files）と NEMU. の作業フォルダ・ダウンロード（nemu/work・nemu/downloads）だけ。
/// ケースのフォルダの外は、返事にパスが書いてあっても採点に入れない（前からあったファイルで合格したり、使う人の個人のファイルが採点役に渡ったりしないように）
pub fn outputs(case: &Case, dir: &Path) -> Vec<Output> {
    let _ = std::fs::write(dir.join("fixtures.txt"), case.fixtures.clone().unwrap_or_default());
    let before = fixture_dir(dir).map(|f| snapshot(&f)).unwrap_or_default();
    let mut found: Vec<Output> = Vec::new();
    for (root, prefix) in [("files", true), ("nemu/work", false), ("nemu/downloads", false)] {
        if !prefix && !plain_metadata(&dir.join("nemu")).is_some_and(|meta| meta.is_dir()) {
            continue;
        }
        for (rel, bytes) in snapshot(&dir.join(root)) {
            if prefix && before.get(&rel) == Some(&bytes) {
                continue;
            }
            let path = dir.join(root).join(&rel);
            found.push(Output {
                rel: format!("{root}/{rel}"),
                text: text_of(&path),
                path,
            });
        }
    }
    found.sort_by(|a, b| a.rel.cmp(&b.rel));
    found
}

/// ファイルの中身の文字。Word・PowerPoint・Excel は中の XML から読む。PDF と画像は読まない（採点役が直接見る）
pub fn text_of(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    match ext.as_str() {
        "docx" => {
            let xml = zip_entry(path, "word/document.xml")?;
            Some(xml_text(&xml))
        }
        "pptx" => {
            let mut names = zip_names(path)?
                .into_iter()
                .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
                .collect::<Vec<_>>();
            names.sort_by_key(|n| n.trim_start_matches("ppt/slides/slide").trim_end_matches(".xml").parse::<u32>().unwrap_or(0));
            let parts: Vec<String> = names
                .iter()
                .enumerate()
                .filter_map(|(i, n)| zip_entry(path, n).map(|x| format!("--- スライド {} ---\n{}", i + 1, xml_text(&x))))
                .collect();
            Some(parts.join("\n"))
        }
        "xlsx" => {
            let mut text = String::new();
            if let Some(x) = zip_entry(path, "xl/sharedStrings.xml") {
                text.push_str("文字：\n");
                text.push_str(&xml_text(&x));
            }
            let mut sheets: Vec<String> = zip_names(path)?
                .into_iter()
                .filter(|n| n.starts_with("xl/worksheets/sheet") && n.ends_with(".xml"))
                .collect();
            sheets.sort();
            for s in sheets {
                if let Some(x) = zip_entry(path, &s) {
                    text.push_str(&format!("\n--- {s} ---\n"));
                    text.push_str(&sheet_cells(&x));
                }
            }
            Some(text)
        }
        "pdf" | "png" | "jpg" | "jpeg" | "gif" | "webp" | "zip" | "exe" => None,
        _ => {
            let bytes = std::fs::read(path).ok()?;
            if bytes.len() > 2_000_000 || bytes.contains(&0) {
                return None;
            }
            Some(String::from_utf8_lossy(&bytes).to_string())
        }
    }
}

fn zip_names(path: &Path) -> Option<Vec<String>> {
    let file = std::fs::File::open(path).ok()?;
    let archive = zip::ZipArchive::new(file).ok()?;
    Some(archive.file_names().map(str::to_string).collect())
}

fn zip_entry(path: &Path, name: &str) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    let mut entry = archive.by_name(name).ok()?;
    let mut text = String::new();
    entry.read_to_string(&mut text).ok()?;
    Some(text)
}

fn slide_count(path: &Path) -> usize {
    zip_names(path)
        .unwrap_or_default()
        .iter()
        .filter(|n| n.starts_with("ppt/slides/slide") && n.ends_with(".xml"))
        .count()
}

/// XML から文字だけを取る（段落の終わりで改行）
fn xml_text(xml: &str) -> String {
    let xml = xml
        .replace("</w:p>", "\n")
        .replace("</a:p>", "\n")
        .replace("</si>", "\n")
        .replace("<w:tab/>", "\t")
        .replace("<w:br/>", "\n");
    let mut out = String::new();
    let mut in_tag = false;
    for c in xml.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    unescape(&out)
}

/// Excel のシートのセル：場所・式・値
fn sheet_cells(xml: &str) -> String {
    let mut out = String::new();
    for cell in xml.split("<c ").skip(1) {
        let r = attr(cell, "r=\"").unwrap_or_default();
        let f = between(cell, "<f>", "</f>").or_else(|| between(cell, "<f ", "</f>").map(|s| s.split_once('>').map(|x| x.1.to_string()).unwrap_or(s)));
        let v = between(cell, "<v>", "</v>");
        let is = between(cell, "<is>", "</is>").map(|x| xml_text(&x));
        let shared = cell.contains("t=\"s\"");
        let mut line = r;
        if let Some(f) = f {
            line.push_str(&format!(" ={}", unescape(&f)));
        }
        if let Some(v) = v {
            line.push_str(&format!(" {}{}", if shared { "文字#" } else { "" }, v));
        }
        if let Some(is) = is {
            line.push_str(&format!(" {is}"));
        }
        out.push_str(&line);
        out.push('\n');
    }
    out
}

fn attr(s: &str, key: &str) -> Option<String> {
    let start = s.find(key)? + key.len();
    let end = s[start..].find('"')? + start;
    Some(s[start..end].to_string())
}

fn between(s: &str, a: &str, b: &str) -> Option<String> {
    let start = s.find(a)? + a.len();
    let end = s[start..].find(b)? + start;
    Some(s[start..end].to_string())
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn snapshot_skips_windows_junctions() {
        let root = std::env::temp_dir().join(format!("nemu-eval-junction-{}", std::process::id()));
        let files = root.join("files");
        let other = root.join("other");
        let link = files.join("link");
        std::fs::create_dir_all(&files).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(files.join("keep.txt"), "ok").unwrap();
        std::fs::write(other.join("skip.txt"), "fixture").unwrap();
        let status = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path $env:NEMU_TEST_LINK -Target $env:NEMU_TEST_TARGET -ErrorAction Stop | Out-Null"])
            .env("NEMU_TEST_LINK", &link).env("NEMU_TEST_TARGET", &other).status().unwrap();
        assert!(status.success());
        let found = snapshot(&files);
        let linked = snapshot(&link);
        std::fs::remove_dir(&link).unwrap();
        std::fs::remove_dir_all(root).unwrap();
        assert_eq!(found.len(), 1);
        assert!(found.contains_key("keep.txt"));
        assert!(linked.is_empty());
    }

    #[test]
    fn outputs_stay_inside_the_case_folder() {
        let dir = std::env::temp_dir().join(format!("nemu-eval-outputs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("files")).unwrap();
        std::fs::write(dir.join("files").join("report.md"), "書いた").unwrap();
        // 返事に書かれても、ケースのフォルダの外のファイルは入れない
        let outside = std::env::temp_dir().join(format!("nemu-eval-outside-{}.md", std::process::id()));
        std::fs::write(&outside, "前からあった").unwrap();
        let case: Case = serde_json::from_value(serde_json::json!({
            "id": "t", "category": "t", "title": "t", "turns": []
        }))
        .unwrap();
        let found: Vec<String> = outputs(&case, &dir).into_iter().map(|o| o.rel).collect();
        assert_eq!(found, vec!["files/report.md".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_file(&outside);
    }

    #[test]
    fn stops_a_command_that_does_not_end() {
        let Some(python) = python() else { return };
        let dir = std::env::temp_dir();
        let log = dir.join(format!("nemu-eval-deadline-{}.log", std::process::id()));
        let args = vec![python.clone(), "-c".into(), "import time; time.sleep(30)".into()];
        let since = Instant::now();
        let out = run_with_deadline(&args, &dir, &log, Duration::from_secs(1));
        assert!(out.unwrap_err().contains("時間切れ"));
        assert!(since.elapsed() < Duration::from_secs(10));
        let args = vec![python, "-c".into(), "print('ok')".into()];
        // Windows は改行が \r\n
        let (ok, text) = run_with_deadline(&args, &dir, &log, Duration::from_secs(30)).unwrap();
        assert!(ok);
        assert_eq!(text.trim_end(), "ok");
        let _ = std::fs::remove_file(&log);
    }

    #[test]
    fn counts_chars_without_spaces_and_marks() {
        assert_eq!(char_count("# 見出し\n\n本文 です。"), 8);
        assert_eq!(word_count("I am a student. 日本語 123"), 4);
    }

    #[test]
    fn reads_text_from_xml() {
        assert_eq!(xml_text("<w:p><w:r><w:t>あ&amp;い</w:t></w:r></w:p><w:p><w:t>う</w:t></w:p>"), "あ&い\nう\n");
        let cells = sheet_cells(r#"<row><c r="A1" t="s"><v>0</v></c><c r="B2"><f>AVERAGE(B1:B9)</f><v>3.5</v></c></row>"#);
        assert!(cells.contains("A1 文字#0"), "{cells}");
        assert!(cells.contains("B2 =AVERAGE(B1:B9) 3.5"), "{cells}");
    }
}
