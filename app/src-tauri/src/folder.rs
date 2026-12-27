//! NEMU. 専用フォルダ（こうのすけ 12/8「専用フォルダは作ろうか」）：AI が作業する場所・ダウンロード・記録を、
//! 使う人が開ける 1 か所（ドキュメント\NEMU）にまとめる。設定画面の「NEMU. のフォルダを開く」で開ける。
//! - `work`：チャットの頭脳と「AI に任せる」の CLI の作業フォルダ（cwd）。AI が作ったファイルはここに残る
//! - `downloads`：専用の Chrome のダウンロード先
//! - `logs`：AI に任せたときの記録（`nemu-ai-<時刻>.log`。画面の一覧も入る）と、CLI に渡す設定ファイル
//!
//! 画面の中身が入る記録はここにしか残さないので、消したいときはこのフォルダを消せばよい。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use tauri::{AppHandle, Manager};

static ROOT: OnceLock<PathBuf> = OnceLock::new();

/// 起動のときに1回呼ぶ。ドキュメントのフォルダが分からなければ、一時フォルダの下にする。
/// デバッグビルドだけ、環境変数 NEMU_DEV_ROOT で置き場所を替えられる（使う人の記憶を使わずに試す。docs/setup.md「隔離して試す」）
pub fn init(app: &AppHandle) {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("NEMU_DEV_ROOT").filter(|v| !v.is_empty()) {
        let _ = ROOT.set(PathBuf::from(root));
        return;
    }
    let docs = app.path().document_dir().unwrap_or_else(|_| std::env::temp_dir());
    let _ = ROOT.set(docs.join("NEMU"));
}

/// 確認用の起動か（デバッグビルドで、NEMU_DEV_ROOT で置き場所を替えている）。
/// このときは、PC に 1 つしかない保存先（Windows の資格情報）を読み書きしない：ふだんのアプリのキーを、確認用のアプリが使わないようにする（NEMU-Lab #81）
pub fn isolated() -> bool {
    cfg!(debug_assertions) && std::env::var_os("NEMU_DEV_ROOT").is_some_and(|v| !v.is_empty())
}

/// eval（#359）：ケースごとの一時フォルダを NEMU. 専用フォルダにする（使う人の記憶・作業フォルダを使わない）
#[cfg(test)]
pub fn set_root_for_eval(path: PathBuf) {
    let _ = ROOT.set(path);
}

/// NEMU. 専用フォルダ（ドキュメント\NEMU）
pub fn root() -> PathBuf {
    ROOT.get().cloned().unwrap_or_else(|| std::env::temp_dir().join("NEMU"))
}

/// 同じフォルダの一時ファイルに書き終えてから置き換える。同じパスへの書き込みは呼び出し側で直列化する。
pub(crate) fn write_atomic(path: &Path, contents: &[u8]) -> std::io::Result<()> {
    let mut temp = path.as_os_str().to_owned();
    temp.push(".tmp");
    let temp = PathBuf::from(temp);
    std::fs::write(&temp, contents)?;
    std::fs::rename(temp, path)
}

fn dir(name: &str) -> Result<PathBuf, String> {
    let dir = root().join(name);
    std::fs::create_dir_all(&dir).map_err(|e| format!("NEMU. のフォルダ（{}）を作れなかった: {e}", dir.display()))?;
    Ok(dir)
}

/// CLI の作業フォルダ
pub fn work() -> Result<PathBuf, String> {
    dir("work")
}

/// AI が「ここで作業する」と言った、使う人のフォルダを確かめる。確認カードに出すので、`..` などを読み解いた場所にして返す
pub fn chosen(path: &str) -> Result<PathBuf, String> {
    let path = path.trim();
    if !Path::new(path).is_absolute() {
        return Err("フォルダは、フルパスで書く".into());
    }
    let path = std::path::absolute(path).map_err(|e| format!("フォルダの場所を読めなかった: {e}"))?;
    if path.parent().is_none() {
        return Err("ドライブ全体は使えない。作業するフォルダまで書く".into());
    }
    if !crate::files::on_this_pc(&path.to_string_lossy()) {
        return Err("使えるのは、この PC の中のフォルダだけ".into());
    }
    if !path.is_dir() {
        return Err(format!("フォルダが見つからない：{}", path.display()));
    }
    Ok(path)
}

/// 専用の Chrome のダウンロード先
pub fn downloads() -> Result<PathBuf, String> {
    dir("downloads")
}

/// 記録と、CLI に渡す設定ファイル
pub fn logs() -> Result<PathBuf, String> {
    dir("logs")
}

/// 設定画面の「NEMU. のフォルダを開く」：エクスプローラーで開く
#[tauri::command]
pub fn open_nemu_folder() -> Result<String, String> {
    work()?;
    downloads()?;
    logs()?;
    let root = root();
    #[cfg(windows)]
    std::process::Command::new("explorer.exe")
        .arg(&root)
        .spawn()
        .map_err(|e| format!("フォルダを開けなかった: {e}"))?;
    Ok(root.display().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_a_folder_that_exists_on_this_pc() {
        let base = std::env::temp_dir().join(format!("nemu-chosen-{}", std::process::id()));
        std::fs::create_dir_all(base.join("maps")).unwrap();
        std::fs::write(base.join("a.txt"), "").unwrap();
        let chosen = |path: &Path| chosen(&path.to_string_lossy());
        assert_eq!(chosen(&base.join("maps")), Ok(base.join("maps")));
        for wrong in [base.join("none"), base.join("a.txt"), PathBuf::from("maps"), PathBuf::from(r"\\server\maps"), base.ancestors().last().unwrap().to_path_buf()] {
            assert!(chosen(&wrong).is_err(), "{}", wrong.display());
        }
        #[cfg(windows)]
        {
            // 確認カードに、ほんとうの場所を出す
            assert_eq!(chosen(&base.join("none").join("..").join("maps")), Ok(base.join("maps")));
            // 区切りを混ぜても、ネットワークの場所は見に行かない
            for share in [r"\\server\maps\a", "//server/maps/a", r"/\server\maps\a", r"\/server/maps/a", r"\\?\UNC\server\maps\a"] {
                assert_eq!(chosen(Path::new(share)), Err("使えるのは、この PC の中のフォルダだけ".into()), "{share}");
            }
        }
        std::fs::remove_dir_all(&base).unwrap();
    }
}
