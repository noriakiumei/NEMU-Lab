//! 表情と顔の向き（決定 110）：画面（`app/src/face-watch.ts`）がこの PC の中で読み、ここには決まった出来事だけが来る。
//! 顔を読むモデルは、使う人がオンにしてから、Google の配布元から取って確かめる（アプリには入れない）。

use std::sync::atomic::AtomicBool;

use tauri::{AppHandle, Manager};

use super::{may, signs, Kind};
use crate::download::{fetch, Trouble};

const URL: &str = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";
/// 2027-01-02 に取ったファイルの MD5 が、配布元の `x-goog-hash` と合うことを確かめてから計算した値
const SHA256: &str = "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff";

/// カメラを開いてよいか。画面が、開く前と、開いているあいだに何度も聞く
#[tauri::command]
pub async fn see_face(app: AppHandle) -> Result<(), String> {
    let calling = tauri::async_runtime::spawn_blocking(crate::hear::call::now).await.map_err(|e| e.to_string())?;
    if !may(&app, Kind::Face) {
        signs::drop(Kind::Face);
        return Err("いまは、カメラで見ないことになっています".into());
    }
    if calling {
        // 通話の前に読んだ分も、渡さない
        signs::drop(Kind::Face);
        return Err("ほかのアプリがマイクを使っているので（通話中かもしれない）、カメラを閉じています".into());
    }
    Ok(())
}

/// 顔を読むモデルの中身。なければ取る
#[tauri::command]
pub async fn see_face_model(app: AppHandle) -> Result<tauri::ipc::Response, String> {
    if !may(&app, Kind::Face) {
        return Err("オフのあいだは、取らない".into());
    }
    let path = app.path().app_data_dir().map_err(|e| e.to_string())?.join("models").join("face_landmarker.task");
    tauri::async_runtime::spawn_blocking(move || {
        static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        if !path.is_file() {
            fetch(URL, &path, SHA256, &AtomicBool::new(false)).map_err(|e| match e {
                Trouble::Failed(why) => format!("顔を読むモデルを取れなかった: {why}"),
                Trouble::Stopped => "やめた".into(),
            })?;
        }
        std::fs::read(&path).map(tauri::ipc::Response::new).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 「見えなくなった・また見えた」ときの、画面の出し方と映りの明るさ
#[derive(Debug, serde::Deserialize, serde::Serialize)]
pub struct Seen {
    hidden: bool,
    light: Option<u8>,
}

/// 読んだ出来事を受け取る
#[tauri::command]
pub fn see_faces(app: AppHandle, faces: Vec<signs::Face>, others: bool, seen: Option<Seen>) {
    signs::faces(&app, &faces, others);
    // 見失うわけを調べる記録（`see/face.jsonl`。時刻と数だけ。決定 111）
    if let Some(seen) = seen.filter(|_| may(&app, Kind::Face)) {
        let Ok(dir) = app.path().app_data_dir() else { return };
        let face = faces.iter().find(|face| matches!(face, signs::Face::Gone | signs::Face::Back));
        let row = serde_json::json!({"at": chrono::Local::now().to_rfc3339(), "face": face, "hidden": seen.hidden, "light": seen.light});
        if let Err(e) = crate::hear::who::append(&dir.join("see").join("face.jsonl"), &row) {
            eprintln!("顔の見え方の記録を残せなかった: {e}");
        }
    }
}
