//! 文字起こしのモデルの一覧と、どれを使うか（NEMU-Lab #107。決定 061）。
//! 既定のモデルは、初めて使うときに取る（hear.rs）。ほかのモデルは大きいので、設定の画面で押したときだけ取り、
//! 使えると分かってから切り替える。それまでは、いまのモデルで聞き取る

use crate::download::{self, Trouble};
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, TryLockError,
    },
    time::Duration,
};
use tauri::AppHandle;

/// 取るファイル 1 つ：名前・大きさ・SHA-256
pub struct Part(pub &'static str, pub u64, pub &'static str);

/// 文字起こしのモデル 1 つ
pub struct Model {
    /// 設定の保存と、置き場所のフォルダの名前に使う。替えない
    pub id: &'static str,
    name: &'static str,
    note: &'static str,
    license: &'static str,
    /// 配布元のページ
    source: &'static str,
    /// 取る場所。中身が変わらないように、版（コミット）まで書く
    pub from: &'static str,
    /// エンコーダー・デコーダー・ジョイナー・文字の表の順
    pub files: [Part; 4],
    /// NeMo の形のモデルか。句読点も自分で書く
    pub nemo: bool,
    /// 2 か所から同時に取ると、同じ途中のファイルに書き足して壊れるので、1 つずつにする
    fetching: Mutex<()>,
}

pub static MODELS: [Model; 2] = [
    Model {
        id: "reazonspeech-k2-v2",
        name: "ReazonSpeech k2 v2",
        note: "はじめから使っているモデルです。軽く、「うん」のような短い返事も拾います。",
        license: "Apache-2.0",
        source: "https://huggingface.co/reazon-research/reazonspeech-k2-v2",
        from: "https://huggingface.co/reazon-research/reazonspeech-k2-v2/resolve/291488c8151be24d7da4bf7af26e533fad96e407",
        files: [
            Part("encoder-epoch-99-avg-1.int8.onnx", 154_670_139, "2c7bd08a8a99f9ddd0d9e458456577b1f6279214e51426f114f9eced44c54e1d"),
            Part("decoder-epoch-99-avg-1.int8.onnx", 2_959_337, "8f0bff94d38797b03b762634ed03211a8e303d06cc4603cdd0cf4199d6eb1485"),
            Part("joiner-epoch-99-avg-1.int8.onnx", 2_696_970, "49cc7ea1d3d35a40a27442db5e89996da64bf0e683a903dce76e99e57a12e4de"),
            Part("tokens.txt", 45_754, "2c3ac659818a48a0c04010e0593bbc4d7c8a24a054340b01131499c05fd52def"),
        ],
        nemo: false,
        fetching: Mutex::new(()),
    },
    Model {
        id: "haas-ja-v1.5",
        name: "Haas-ja-v1.5",
        note: "聞き間違いが少なく、句読点も自分で付けるモデルです。使うあいだのメモリは約 1.5 GB です。「うん」のような短い返事は、聞き落とすことがあります。",
        license: "Apache-2.0（有志が変換したもの）",
        // third-intelligence/Haas-ja-v1.5 を、sherpa-onnx で動く形に変換して配っているもの（公式ではない）
        source: "https://huggingface.co/sakurasui/Haas-ja-v1.5-sherpa-onnx-int8",
        from: "https://huggingface.co/sakurasui/Haas-ja-v1.5-sherpa-onnx-int8/resolve/a37a9abef13de1d96eaf3723f791f4c03701cb9c",
        files: [
            Part("encoder.int8.onnx", 879_748_302, "11a61a5faa17362deddd874aeb1c14a5500ef6674d2d195c27f3d8100e420269"),
            Part("decoder.onnx", 15_793_936, "b0a2ea6c122a44ba4ebaf8eda5f166c7de3598dc81668df8f232c198fa85d717"),
            Part("joiner.onnx", 12_158_641, "2ca1343a85c5d4873fc20ce92f3a6bdfcf881ff2474916a2109f3267b532183b"),
            Part("tokens.txt", 28_704, "ec78b13c5d9f156cf0d5fdbd6b5aec5785680f319c92630c11d5d11b14b83a84"),
        ],
        nemo: true,
        fetching: Mutex::new(()),
    },
];

/// 選んだモデルの id を書いておくファイル（`hear\` の中）
const CHOSEN: &str = "model";

impl Model {
    fn size(&self) -> u64 {
        self.files.iter().map(|part| part.1).sum()
    }

    pub fn dir(&self, home: &Path) -> PathBuf {
        home.join(self.id)
    }

    /// そろっているか（取り終えて中身を確かめたものだけが、この名前で置かれる）
    pub fn ready(&self, home: &Path) -> bool {
        self.files.iter().all(|part| self.dir(home).join(part.0).is_file())
    }

    /// 取り終えた大きさ
    fn got(&self, home: &Path) -> u64 {
        let length = |path: &Path| std::fs::metadata(path).map_or(0, |file| file.len());
        self.files.iter().map(|part| (self.dir(home).join(part.0), part.1)).map(|(path, size)| length(&path).max(length(&download::part_of(&path))).min(size)).sum()
    }

    /// 足りないファイルを取る。途中でやめたら、このモデルのものを残さない
    pub fn fetch(&self, home: &Path, stop: &AtomicBool) -> Result<(), Trouble> {
        // ほかで取っているあいだも、やめられるように待つ
        let _only_one = loop {
            match self.fetching.try_lock() {
                Ok(guard) => break guard,
                Err(TryLockError::Poisoned(e)) => break e.into_inner(),
                Err(TryLockError::WouldBlock) if stop.load(Ordering::SeqCst) => return Err(Trouble::Stopped),
                Err(TryLockError::WouldBlock) => std::thread::sleep(Duration::from_millis(100)),
            }
        };
        for part in &self.files {
            let path = self.dir(home).join(part.0);
            if path.is_file() {
                continue;
            }
            let fetched = download::fetch(&format!("{}/{}", self.from, part.0), &path, part.2, stop);
            if fetched == Err(Trouble::Stopped) {
                let _ = std::fs::remove_dir_all(self.dir(home));
            }
            fetched?;
        }
        Ok(())
    }
}

fn find(id: &str) -> Option<&'static Model> {
    MODELS.iter().find(|model| model.id == id)
}

/// いま使うモデル。選んだものがそろっていなければ（消されたなど）、既定のもの
pub fn active(home: &Path) -> &'static Model {
    let chosen = std::fs::read_to_string(home.join(CHOSEN)).ok().and_then(|id| find(id.trim()));
    chosen.filter(|model| model.ready(home)).unwrap_or(&MODELS[0])
}

fn choose(home: &Path, model: &Model) -> Result<(), String> {
    std::fs::create_dir_all(home).and_then(|()| std::fs::write(home.join(CHOSEN), model.id)).map_err(|e| format!("選んだモデルを保存できなかった: {e}"))
}

#[derive(Default)]
struct Run {
    /// 替えようとしているモデル。止まっていれば None
    now: Option<&'static str>,
    /// 取り終えて、読み込んでいるところ
    loading: bool,
    /// 最後の失敗
    error: Option<String>,
}

static RUN: Mutex<Run> = Mutex::new(Run { now: None, loading: false, error: None });
static STOP: AtomicBool = AtomicBool::new(false);

fn run() -> std::sync::MutexGuard<'static, Run> {
    RUN.lock().unwrap_or_else(|e| e.into_inner())
}

#[derive(Serialize)]
pub struct Choice {
    id: &'static str,
    name: &'static str,
    note: &'static str,
    license: &'static str,
    source: &'static str,
    size: u64,
    ready: bool,
    got: u64,
}

/// 設定の画面に返す、選べるモデルと、いまの進み具合
#[derive(Serialize)]
pub struct Choices {
    /// いま使っているモデル
    active: &'static str,
    models: Vec<Choice>,
    running: Option<&'static str>,
    loading: bool,
    error: Option<String>,
}

fn choices(home: &Path) -> Choices {
    let run = run();
    let models = MODELS.iter().map(|m| Choice { id: m.id, name: m.name, note: m.note, license: m.license, source: m.source, size: m.size(), ready: m.ready(home), got: m.got(home) });
    Choices { active: active(home).id, models: models.collect(), running: run.now, loading: run.loading, error: run.error.clone() }
}

/// 選べるモデル。Windows でなければ None
#[tauri::command]
pub fn hear_models(app: AppHandle) -> Option<Choices> {
    cfg!(windows).then(|| super::home(&app)).flatten().map(|home| choices(&home))
}

/// モデルを替える。まだなければ取ってから替える。替え終わるまでは、いまのモデルで聞き取る
#[tauri::command]
pub fn hear_model_set(app: AppHandle, id: String) -> Result<(), String> {
    let model = find(&id).ok_or("知らないモデルです")?;
    let home = super::home(&app).ok_or("アプリのデータのフォルダがない")?;
    {
        let mut run = run();
        if run.now.is_some() {
            return Err("いま、ほかのモデルに替えているところです".into());
        }
        STOP.store(false, Ordering::SeqCst);
        *run = Run { now: Some(model.id), ..Run::default() };
    }
    std::thread::spawn(move || {
        let done = switch(&home, model, &STOP, || super::engine::load(&app, model));
        *run() = Run { error: done.err().and_then(|trouble| if let Trouble::Failed(why) = trouble { Some(why) } else { None }), ..Run::default() };
    });
    Ok(())
}

/// 替えるのをやめる。取りかけなら消し、取り終えていれば残す（次は取らずに替えられる）
#[tauri::command]
pub fn hear_model_stop() {
    STOP.store(true, Ordering::SeqCst);
}

/// 取って、読み込めると分かってから、選んだことを保存する
fn switch(home: &Path, model: &'static Model, stop: &AtomicBool, load: impl FnOnce() -> Result<(), String>) -> Result<(), Trouble> {
    let go_on = || if stop.load(Ordering::SeqCst) { Err(Trouble::Stopped) } else { Ok(()) };
    model.fetch(home, stop)?;
    go_on()?;
    run().loading = true;
    load().map_err(Trouble::Failed)?;
    go_on()?;
    choose(home, model).map_err(Trouble::Failed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nemu-hear-model-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn put(home: &Path, model: &Model) {
        std::fs::create_dir_all(model.dir(home)).unwrap();
        for part in &model.files {
            std::fs::write(model.dir(home).join(part.0), "x").unwrap();
        }
    }

    #[test]
    fn every_model_is_pinned() {
        for model in &MODELS {
            // 版を決めた URL（main のように動くものではない）
            let version = model.from.rsplit('/').next().unwrap();
            assert!(model.from.starts_with(&format!("{}/resolve/", model.source)) && version.len() == 40 && version.bytes().all(|b| b.is_ascii_hexdigit()), "{}", model.id);
            assert!(model.files.iter().all(|part| part.1 > 0 && part.2.len() == 64));
        }
    }

    /// 選んだものが使えなければ、既定のモデルで聞き取る
    #[test]
    fn the_chosen_model_is_used_only_while_it_is_there() {
        let home = home("active");
        let [first, other] = &MODELS;
        assert_eq!(active(&home).id, first.id);
        choose(&home, other).unwrap();
        assert_eq!(active(&home).id, first.id, "まだ取っていない");
        put(&home, other);
        assert_eq!(active(&home).id, other.id);
        std::fs::remove_file(other.dir(&home).join(other.files[0].0)).unwrap();
        assert_eq!(active(&home).id, first.id, "ファイルが消えた");
        std::fs::write(home.join(CHOSEN), "unknown").unwrap();
        assert_eq!(active(&home).id, first.id);
        let _ = std::fs::remove_dir_all(home);
    }

    /// 読み込めなかったモデルには替えない。やめたら、取りかけのものを残さず、前のモデルのまま
    #[test]
    fn it_switches_only_after_the_model_loads() {
        let home = home("switch");
        let other = &MODELS[1];
        put(&home, other);
        let go = AtomicBool::new(false);
        assert_eq!(switch(&home, other, &go, || Err("読めない".into())), Err(Trouble::Failed("読めない".into())));
        assert_eq!(active(&home).id, MODELS[0].id);
        // 取り終えてから・読み込みのあいだに、やめた
        assert_eq!(switch(&home, other, &AtomicBool::new(true), || panic!("読み込まない")), Err(Trouble::Stopped));
        let stopped_while_loading = || {
            go.store(true, Ordering::SeqCst);
            Ok(())
        };
        assert_eq!(switch(&home, other, &go, stopped_while_loading), Err(Trouble::Stopped));
        assert!(active(&home).id == MODELS[0].id && other.ready(&home));
        go.store(false, Ordering::SeqCst);
        // ほかで取っているあいだに、やめた
        let busy = other.fetching.lock().unwrap();
        assert_eq!(switch(&home, other, &AtomicBool::new(true), || panic!("読み込まない")), Err(Trouble::Stopped));
        drop(busy);
        assert_eq!(switch(&home, other, &go, || Ok(())), Ok(()));
        assert_eq!(active(&home).id, other.id);
        std::fs::remove_dir_all(other.dir(&home)).unwrap();
        std::fs::create_dir_all(other.dir(&home)).unwrap();
        std::fs::write(download::part_of(&other.dir(&home).join(other.files[0].0)), "x").unwrap();
        assert_eq!(switch(&home, other, &AtomicBool::new(true), || panic!("読み込まない")), Err(Trouble::Stopped));
        assert!(!other.dir(&home).exists());
        let _ = std::fs::remove_dir_all(home);
    }
}
