//! この PC で声を作るためのもの（speech.cpp・モデル・Python）を、設定の「声」のタブから入れる（NEMU-Lab #71）。
//! 取るもの・大きさ・SHA-256・ライセンスは `voice-supply.json` の 1 か所だけに書く。使う人が押すまで、何も取らない

use crate::download::{self, Trouble};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
};
use tauri::AppHandle;

#[derive(Debug, Deserialize)]
struct Supply {
    items: Vec<Item>,
}

/// 入れるもの 1 つ
#[derive(Debug, Deserialize)]
struct Item {
    id: String,
    name: String,
    license: String,
    /// 置き場所（speech のフォルダから見た場所）
    to: String,
    /// このファイルがあれば、もう入っている。なければ（モデル）、声を作るところ（voice.rs）が使えるモデルを見つけられるか
    ready: Option<String>,
    parts: Vec<Part>,
}

/// 取るファイル 1 つ
#[derive(Debug, Deserialize)]
struct Part {
    /// 画面に出す配布元のページ
    source: String,
    url: String,
    size: u64,
    sha256: String,
    /// zip なら、中のどのフォルダを、`to` のどこへ出すか
    unzip: Option<Unzip>,
}

#[derive(Debug, Deserialize)]
struct Unzip {
    from: String,
    to: String,
}

impl Item {
    fn size(&self) -> u64 {
        self.parts.iter().map(|part| part.size).sum()
    }

    fn ready(&self, home: &Path) -> bool {
        match &self.ready {
            Some(file) => home.join(file).is_file(),
            None => crate::voice::speech_model(home).is_some(),
        }
    }
}

impl Part {
    fn file(&self) -> &str {
        self.url.rsplit('/').next().unwrap_or_default()
    }
}

static SUPPLY: LazyLock<Supply> = LazyLock::new(|| serde_json::from_str(include_str!("../voice-supply.json")).expect("voice-supply.json の形がおかしい"));

/// 取っている途中のもの・展開している途中のものの置き場所。入れ終わったら消す
const WORK: &str = "setup";

#[derive(Default)]
struct Run {
    /// 入れている途中のもの。止まっていれば None
    now: Option<&'static str>,
    /// 取り終えて、確かめる・展開するところ
    placing: bool,
    /// 最後の失敗
    error: Option<String>,
}

static RUN: Mutex<Run> = Mutex::new(Run { now: None, placing: false, error: None });
static STOP: AtomicBool = AtomicBool::new(false);

fn run() -> std::sync::MutexGuard<'static, Run> {
    RUN.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupItem {
    id: &'static str,
    name: &'static str,
    license: &'static str,
    sources: Vec<&'static str>,
    size: u64,
    ready: bool,
    /// 取り終えた大きさ（入れている途中だけ）
    got: u64,
}

/// 設定の画面に返す、入れるものと、いまの進み具合
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    /// 置き場所のフォルダ
    place: String,
    items: Vec<SetupItem>,
    running: Option<&'static str>,
    placing: bool,
    error: Option<String>,
}

/// この PC に要るもの。ワーカーを動かす Python が Irodori の環境にあれば、Python は要らない
fn wanted(has_python: bool) -> impl Iterator<Item = &'static Item> {
    SUPPLY.items.iter().filter(move |item| !(has_python && item.id == "python"))
}

fn length(path: &Path) -> u64 {
    fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

fn setup(home: &Path, has_python: bool) -> Setup {
    let run = run();
    let items = wanted(has_python).map(|item| {
        let ready = item.ready(home);
        let got = |part: &Part| {
            let file = home.join(WORK).join(part.file());
            length(&file).max(length(&download::part_of(&file))).min(part.size)
        };
        let got = if ready { 0 } else { item.parts.iter().map(got).sum() };
        SetupItem { id: &item.id, name: &item.name, license: &item.license, sources: item.parts.iter().map(|part| part.source.as_str()).collect(), size: item.size(), ready, got }
    });
    Setup { place: home.to_string_lossy().into_owned(), items: items.collect(), running: run.now, placing: run.placing, error: run.error.clone() }
}

/// 入れるものと進み具合。Windows でなければ None
#[tauri::command]
pub fn voice_setup_state(app: AppHandle) -> Option<Setup> {
    let (home, has_python) = crate::voice::speech_home(&app)?;
    Some(setup(&home, has_python))
}

/// 足りないものを取って入れる。もう入れている途中なら、何もしない
#[tauri::command]
pub fn voice_setup_start(app: AppHandle) -> Result<(), String> {
    let (home, has_python) = crate::voice::speech_home(&app).ok_or("この PC では使えません")?;
    {
        let mut run = run();
        if run.now.is_some() {
            return Ok(());
        }
        let Some(first) = wanted(has_python).find(|item| !item.ready(&home)) else { return Ok(()) };
        STOP.store(false, Ordering::SeqCst);
        *run = Run { now: Some(&first.id), placing: false, error: None };
    }
    std::thread::spawn(move || {
        let done = install_all(&home, wanted(has_python), &STOP);
        *run() = Run { error: done.err().and_then(|trouble| if let Trouble::Failed(why) = trouble { Some(why) } else { None }), ..Run::default() };
    });
    Ok(())
}

/// 途中でやめる。取りかけのファイルは消し、入れ終わったものは残す
#[tauri::command]
pub fn voice_setup_stop() {
    STOP.store(true, Ordering::SeqCst);
}

fn install_all(home: &Path, items: impl Iterator<Item = &'static Item>, stop: &AtomicBool) -> Result<(), Trouble> {
    for item in items.filter(|item| !item.ready(home)) {
        *run() = Run { now: Some(&item.id), ..Run::default() };
        let done = install(home, item, stop, || run().placing = true);
        if done == Err(Trouble::Stopped) {
            let _ = fs::remove_dir_all(home.join(WORK));
        }
        done?;
    }
    // 空のときだけ消える
    let _ = fs::remove_dir(home.join(WORK));
    Ok(())
}

/// 1 つを入れる。全部を取って確かめ、別の場所に広げ終えてから、置き場所へ移す（途中で終わっても、半端なものを「入っている」と数えない）
fn install(home: &Path, item: &Item, stop: &AtomicBool, placing: impl Fn()) -> Result<(), Trouble> {
    let work = home.join(WORK);
    for part in &item.parts {
        let file = work.join(part.file());
        if !file.is_file() {
            download::fetch(&part.url, &file, &part.sha256, stop)?;
        } else if download::sha256(&file, stop)? != part.sha256 {
            fs::remove_file(&file)?;
            download::fetch(&part.url, &file, &part.sha256, stop)?;
        }
    }
    placing();
    let stage = work.join(&item.id);
    if stage.exists() {
        fs::remove_dir_all(&stage)?;
    }
    fs::create_dir_all(&stage)?;
    for part in &item.parts {
        let file = work.join(part.file());
        match &part.unzip {
            Some(unzip) => extract(&file, &unzip.from, &stage.join(&unzip.to), stop)?,
            // 大きいので、途中で失敗しても取り直さずに済むよう、置き場所へ直接移す
            None => {
                fs::create_dir_all(home.join(&item.to))?;
                download::move_to(&file, &home.join(&item.to).join(part.file()))?;
            }
        }
    }
    place(&stage, &home.join(&item.to), item)?;
    let _ = fs::remove_dir_all(&stage);
    for part in &item.parts {
        let _ = fs::remove_file(work.join(part.file()));
    }
    Ok(())
}

/// 広げたものを置き場所へ移す。「入っている」のしるしになるファイルは最後に移す
fn place(stage: &Path, to: &Path, item: &Item) -> Result<(), Trouble> {
    fs::create_dir_all(to)?;
    let mut entries = fs::read_dir(stage)?.collect::<io::Result<Vec<_>>>()?;
    let mark = |name: &std::ffi::OsStr| item.ready.as_ref().is_some_and(|file| Path::new(file).file_name() == Some(name));
    entries.sort_by_key(|entry| mark(&entry.file_name()));
    for entry in entries {
        let target = to.join(entry.file_name());
        // 前に途中で終わった残り。しるしのファイルがないので、使われていない
        if target.is_dir() {
            fs::remove_dir_all(&target)?;
        }
        download::move_to(&entry.path(), &target)?;
    }
    Ok(())
}

/// zip の from フォルダの中身を to に出す。zip の外に出る名前のものがあれば止める
fn extract(file: &Path, from: &str, to: &Path, stop: &AtomicBool) -> Result<(), Trouble> {
    let broken = |e: zip::result::ZipError| Trouble::Failed(format!("{} を展開できなかった: {e}", file.display()));
    let mut archive = zip::ZipArchive::new(io::BufReader::new(File::open(file)?)).map_err(broken)?;
    for index in 0..archive.len() {
        if stop.load(Ordering::SeqCst) {
            return Err(Trouble::Stopped);
        }
        let mut entry = archive.by_index(index).map_err(broken)?;
        let path = entry.enclosed_name().ok_or_else(|| Trouble::Failed(format!("{} におかしな名前のファイルがある", file.display())))?;
        let Ok(path) = path.strip_prefix(from) else { continue };
        let target: PathBuf = to.join(path);
        if entry.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        io::copy(&mut entry, &mut File::create(&target)?)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-voice-setup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn zipped(path: &Path, files: &[(&str, &str)]) {
        let mut zip = zip::ZipWriter::new(File::create(path).unwrap());
        for (name, text) in files {
            zip.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            zip.write_all(text.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }

    fn part(path: &Path, unzip: Option<(&str, &str)>) -> Part {
        Part {
            url: format!("file:///{}", path.to_string_lossy().replace('\\', "/").trim_start_matches('/')),
            size: length(path),
            sha256: download::sha256(path, &AtomicBool::new(false)).unwrap(),
            source: String::new(),
            unzip: unzip.map(|(from, to)| Unzip { from: from.into(), to: to.into() }),
        }
    }

    fn item(to: &str, ready: Option<&str>, parts: Vec<Part>) -> Item {
        Item { id: "x".into(), name: String::new(), license: String::new(), to: to.into(), ready: ready.map(String::from), parts }
    }

    #[test]
    fn supply_is_complete() {
        for item in &SUPPLY.items {
            assert!(!item.name.is_empty() && !item.license.is_empty(), "{}", item.id);
            assert!(item.ready.iter().all(|file| Path::new(file).starts_with(&item.to)), "{}", item.id);
            for part in &item.parts {
                assert!(part.url.starts_with("https://") && part.source.starts_with("https://") && part.size > 0, "{}", part.url);
                assert!(part.sha256.len() == 64 && part.sha256.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()), "{}", part.url);
            }
        }
        assert_eq!(wanted(true).map(|item| item.id.as_str()).collect::<Vec<_>>(), ["speech", "model"]);
        assert_eq!(wanted(false).count(), 3);
    }

    /// 入れ終えたら、声を作るところ（voice.rs）が「そろった」と見る
    #[test]
    fn what_we_install_is_what_the_voice_looks_for() {
        let home = folder("runtime");
        for item in &SUPPLY.items {
            let file = home.join(item.ready.clone().unwrap_or_else(|| format!("{}/{}", item.to, item.parts[0].file())));
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "").unwrap();
        }
        assert!(crate::voice::speech_ready(&home));
        fs::remove_file(home.join("python/python.exe")).unwrap();
        assert!(!crate::voice::speech_ready(&home));
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn installs_several_parts_and_cleans_up() {
        let dir = folder("install");
        let (main, extra) = (dir.join("main.nupkg"), dir.join("extra.whl"));
        zipped(&main, &[("python.nuspec", "x"), ("tools/python.exe", "py"), ("tools/Lib/os.py", "os")]);
        zipped(&extra, &[("numpy/__init__.py", "np")]);
        let home = dir.join("speech");
        // 前に途中で終わった残り
        fs::create_dir_all(home.join("python/Lib/old")).unwrap();
        let item = item("python", Some("python/python.exe"), vec![part(&main, Some(("tools", ""))), part(&extra, Some(("", "Lib/site-packages")))]);
        assert!(!item.ready(&home));
        install(&home, &item, &AtomicBool::new(false), || ()).unwrap();
        assert!(item.ready(&home));
        assert_eq!(fs::read_to_string(home.join("python/Lib/os.py")).unwrap(), "os");
        assert_eq!(fs::read_to_string(home.join("python/Lib/site-packages/numpy/__init__.py")).unwrap(), "np");
        assert!(!home.join("python/python.nuspec").exists() && !home.join("python/Lib/old").exists());
        assert_eq!(fs::read_dir(home.join(WORK)).unwrap().count(), 0);
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_wrong_file_is_never_installed() {
        let dir = folder("wrong");
        let main = dir.join("main.zip");
        zipped(&main, &[("speech.exe", "x")]);
        let mut bad = part(&main, Some(("", "")));
        bad.sha256 = "0".repeat(64);
        let (home, item) = (dir.join("speech"), item("bin", Some("bin/speech.exe"), vec![bad]));
        assert!(matches!(install(&home, &item, &AtomicBool::new(false), || ()), Err(Trouble::Failed(_))));
        assert!(!home.join("bin").exists());
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_plain_file_is_placed_as_it_is_and_stopping_places_nothing() {
        let dir = folder("plain");
        let model = dir.join("m.gguf");
        fs::write(&model, "model").unwrap();
        let (home, item) = (dir.join("speech"), item("models", Some("models/m.gguf"), vec![part(&model, None)]));
        assert_eq!(install(&home, &item, &AtomicBool::new(true), || ()), Err(Trouble::Stopped));
        assert!(!item.ready(&home));
        install(&home, &item, &AtomicBool::new(false), || ()).unwrap();
        assert!(item.ready(&home));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn names_that_leave_the_folder_are_refused() {
        let dir = folder("slip");
        let bad = dir.join("bad.zip");
        zipped(&bad, &[("../out.txt", "x")]);
        assert!(matches!(extract(&bad, "", &dir.join("to"), &AtomicBool::new(false)), Err(Trouble::Failed(_))));
        assert!(!dir.join("out.txt").exists());
        let _ = fs::remove_dir_all(dir);
    }

    /// 本物の配布元から取って入れる（約 1.8 GB）。手で動かす：cargo test --lib installs_the_real_things -- --ignored
    #[test]
    #[ignore]
    fn installs_the_real_things() {
        let home = folder("real");
        install_all(&home, SUPPLY.items.iter(), &AtomicBool::new(false)).unwrap();
        assert!(SUPPLY.items.iter().all(|item| item.ready(&home)));
        assert!(crate::voice::speech_ready(&home));
        assert!(home.join("bin/ggml-vulkan.dll").is_file() && home.join("python/Lib/site-packages/numpy/__init__.py").is_file());
        assert!(!home.join(WORK).exists());
        let _ = fs::remove_dir_all(home);
    }
}
