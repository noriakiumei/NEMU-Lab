//! 見たものの話（見る係の返事）を、いま開いているアプリの中だけに置く（決定 095）。
//!
//! 見る係の返事には、見せたものの中身が入る。チャットの記録・日記・同期に残すのは決まった文（`KEPT`）だけにして、
//! 返事そのものはメモリに置き、画面が番号で読みにくる。アプリを閉じると消える。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

/// チャットの記録に残す文
pub const KEPT: &str = "（見たものの話）";
/// 見られなかったときに、チャットの記録に残す文
pub const KEPT_NOT_SEEN: &str = "（見られなかった）";
/// いつもの会話の頭脳に伝える文。中身は渡さない
pub const FOR_BRAIN: &str = "（NEMU. のアプリから：あなたは、使う人が見せたものを見て、ひとこと言った。これは使う人のことばではない。何を見て何と言ったかは、ここには書いていない。聞かれたら、もう一度見せてもらう）\n\n";
/// 見られなかったとき、いつもの会話の頭脳に伝える文。どんな画面だったかは渡さない
pub const NOT_SEEN: &str = "（NEMU. のアプリから：使う人が何かを見せようとしたが、あなたは見られなかった。わけは、アプリが使う人に伝えた。これは使う人のことばではない）\n\n";
/// 置いておく数
const KEEP: usize = 50;

static TOLD: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());

/// 置いて、読みにくるための番号を返す
pub fn keep(text: &str) -> String {
    // アプリを開き直しても、前の番号と重ならないように、時刻を付ける（前の記録に、別の返事を出さない）
    static COUNT: AtomicU64 = AtomicU64::new(0);
    let id = format!("{}-{}", chrono::Utc::now().timestamp_micros(), COUNT.fetch_add(1, Ordering::Relaxed));
    let mut told = TOLD.lock().unwrap_or_else(|e| e.into_inner());
    told.push((id.clone(), text.to_string()));
    let old = told.len().saturating_sub(KEEP);
    told.drain(..old);
    id
}

/// 「〜は忘れて」と言われたことばをふくむ返事を捨てる
pub fn forget(words: &[String]) {
    TOLD.lock().unwrap_or_else(|e| e.into_inner()).retain(|(_, text)| !words.iter().any(|w| !w.is_empty() && text.contains(w.as_str())));
}

pub fn clear() {
    TOLD.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// チャットの画面から：番号の返事。もうなければ None
#[tauri::command]
pub fn see_told(id: String) -> Option<String> {
    TOLD.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(i, _)| *i == id).map(|(_, text)| text.clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replies_are_read_by_number_until_cleared() {
        let (a, b) = (keep("へえ、猫だ"), keep("犬もいる"));
        assert_ne!(a, b);
        assert_eq!(see_told(a.clone()).as_deref(), Some("へえ、猫だ"));
        assert_eq!(see_told(b.clone()).as_deref(), Some("犬もいる"));
        assert_eq!(see_told("ない".into()), None);
        forget(&["犬".into(), String::new()]);
        assert_eq!(see_told(b), None);
        assert!(see_told(a.clone()).is_some());
        clear();
        assert_eq!(see_told(a), None);
    }
}
