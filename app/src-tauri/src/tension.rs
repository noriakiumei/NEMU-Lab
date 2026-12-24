//! テンションのつまみ：使う人が、NEMU. の話すテンションを 5 段階（-2〜2、0 がふだん）で選ぶ。
//!
//! - 設定は `tension.json`（アプリのデータのフォルダ）に残す。
//! - チャットでは、選んだ段階を「（内側）」の知らせとして頭脳に渡す（`for_chat`）。会話ごとに 1 回で、
//!   途中でつまみを動かしたら、次のひとことの前にもう 1 回渡す。0（ふだん）のままなら、何も渡さない。
//! - 声では、気分の高ぶりに少し足す（`lift`）。眠そうな話し方の強さが変わる。
//!
//! 変えるのはテンション（元気さ・口数）だけ。一人称・口調・好き嫌いは、キャラ設定（`chat/nemu-character.md`）のまま。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// いちばん低い・高い段階
pub const MIN: i8 = -2;
pub const MAX: i8 = 2;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
struct Settings {
    #[serde(default)]
    level: i8,
}

static LEVEL: Mutex<Option<i8>> = Mutex::new(None);
/// 会話（番号）ごとの、頭脳に最後に伝えた段階。伝えていない会話は 0（ふだん）と同じ
static TOLD: Mutex<Option<HashMap<u64, i8>>> = Mutex::new(None);
/// `TOLD` に覚えておく会話の数（古い会話の分がたまり続けないように）
const TOLD_LIMIT: usize = 64;

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("tension.json"))
}

fn read(text: &str) -> i8 {
    serde_json::from_str::<Settings>(text).map(|s| s.level.clamp(MIN, MAX)).unwrap_or(0)
}

/// いまの段階（-2〜2）
pub fn level(app: &AppHandle) -> i8 {
    let mut slot = LEVEL.lock().unwrap_or_else(|e| e.into_inner());
    *slot.get_or_insert_with(|| file(app).and_then(|f| std::fs::read_to_string(f).ok()).map(|t| read(&t)).unwrap_or(0))
}

/// 頭脳に渡す、段階ごとの頼み（0 は、ほかの段階からふだんに戻したとき）
fn request(level: i8) -> &'static str {
    match level.clamp(MIN, MAX) {
        -2 => "かなり低め。ふだんよりずっと静かに、ぼそっと短く返す。はしゃがず、リアクションも小さくする",
        -1 => "少し低め。ふだんより落ち着いて、口数を少し減らす",
        1 => "少し高め。ふだんより少し明るく、乗り気で返す。リアクションを少し大きくする",
        2 => "かなり高め。ふだんよりずっと元気に、楽しそうに返す。リアクションを大きくして、自分からも話を広げる",
        _ => "ふだんどおりに戻す",
    }
}

/// 会話に渡す知らせの文（`told` は、この会話に前に伝えた段階）。伝えることがなければ None
fn note(level: i8, told: i8) -> Option<String> {
    if level == told {
        return None;
    }
    Some(format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\n- テンション（使う人が設定のつまみで選んだ）：{}。一人称・口調・好き嫌いは、キャラ設定のまま変えない。この知らせには触れない\n（内側ここまで）\n\n",
        request(level)
    ))
}

/// 会話 `conversation` で話しかける前に渡す文。ふだん（0）のまま、または前に渡したのと同じ段階なら空
pub fn for_chat(app: &AppHandle, conversation: u64) -> String {
    let level = level(app);
    let mut slot = TOLD.lock().unwrap_or_else(|e| e.into_inner());
    let told = slot.get_or_insert_with(HashMap::new);
    let Some(text) = note(level, told.get(&conversation).copied().unwrap_or(0)) else {
        return String::new();
    };
    if told.len() >= TOLD_LIMIT && !told.contains_key(&conversation) {
        // 会話の番号は増えていくので、小さい番号（古い会話）から忘れる
        if let Some(oldest) = told.keys().copied().min() {
            told.remove(&oldest);
        }
    }
    told.insert(conversation, level);
    text
}

/// 声の話し方に渡す、気分の高ぶり（-1〜1）に、つまみの分を足す
pub fn lift(activation: f64, level: i8) -> f64 {
    (activation + 0.2 * f64::from(level.clamp(MIN, MAX))).clamp(-1.0, 1.0)
}

// ---- 設定画面から呼ぶコマンド ----

/// いまのテンションの段階
#[tauri::command]
pub fn tension_level(app: AppHandle) -> i8 {
    level(&app)
}

/// テンションの段階を替えて残す（-2〜2 に収める）
#[tauri::command]
pub fn set_tension_level(app: AppHandle, level: i8) -> Result<i8, String> {
    let level = level.clamp(MIN, MAX);
    let path = file(&app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(&Settings { level }).map_err(|e| e.to_string())?;
    std::fs::write(path, text).map_err(|e| e.to_string())?;
    *LEVEL.lock().unwrap_or_else(|e| e.into_inner()) = Some(level);
    Ok(level)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_start_at_usual_and_stay_in_range() {
        assert_eq!(read("{}"), 0);
        assert_eq!(read("こわれたファイル"), 0);
        assert_eq!(read(r#"{"level":2}"#), 2);
        assert_eq!(read(r#"{"level":9}"#), MAX);
        assert_eq!(read(r#"{"level":-9}"#), MIN);
        assert_eq!(serde_json::to_string(&Settings { level: -1 }).unwrap(), r#"{"level":-1}"#);
    }

    #[test]
    fn nothing_is_told_while_the_dial_stays_at_usual() {
        assert_eq!(note(0, 0), None);
        assert_eq!(note(2, 2), None);
    }

    #[test]
    fn a_moved_dial_is_told_once_and_going_back_is_told_too() {
        let up = note(2, 0).unwrap();
        assert!(up.contains("かなり高め") && up.contains("キャラ設定のまま"));
        assert!(note(-1, 2).unwrap().contains("少し低め"));
        assert!(note(0, 2).unwrap().contains("ふだんどおりに戻す"));
    }

    #[test]
    fn each_step_asks_for_something_different() {
        let all: Vec<&str> = (MIN..=MAX).map(request).collect();
        for (i, a) in all.iter().enumerate() {
            assert!(all.iter().skip(i + 1).all(|b| a != b));
        }
    }

    #[test]
    fn the_dial_moves_the_voice_a_little_and_stays_in_range() {
        assert_eq!(lift(0.0, 0), 0.0);
        assert!(lift(0.0, 2) > lift(0.0, 1) && lift(0.0, 1) > 0.0);
        assert!(lift(0.0, -2) < 0.0);
        assert_eq!(lift(0.9, 2), 1.0);
        assert_eq!(lift(-0.9, -2), -1.0);
    }
}
