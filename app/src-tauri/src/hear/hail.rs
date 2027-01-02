//! 名前を呼んだだけのとき（「ネムー」「ねえネム」）、頭脳を待たずに短い声を返し、聞く体勢になる（決定 108）。
//! 呼んだあと少しのあいだは、名前がなくても本人の声を話しかけとみる

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 呼んだだけかを確かめる声の長さの上限（秒）。これより長ければ、用件が入っているとみる
pub const SHORT: f32 = 3.0;
/// 呼び終わってから声を出すまでに、最低これだけ黙っているのを待つ。用件が続くときに、さえぎらないため
pub const GRACE: Duration = Duration::from_millis(500);
/// 返事をしてから、名前を呼ばなくても話しかけとみる長さ
pub const ATTEND: Duration = Duration::from_secs(12);

/// 呼び方の前に付くことば
const BEFORE: [&str; 8] = ["ねえ", "ねぇ", "ねー", "ねね", "おーい", "ヘイ", "あのね", "あの"];

/// ことばの全部が、名前を呼んでいるだけか。「ねむい」「ねむー」（ひらがなのまま）は、眠いことなので違う（`words.rs` が名前は「ネム」に直す）
pub fn bare(text: &str) -> bool {
    let mut named = false;
    for clause in text.split(['。', '、', '？', '！', '?', '!', '，', ',', '.', ' ', '　', '\n']) {
        let mut rest = clause.trim_matches(['〜', '～', '…', '♪']);
        while !rest.is_empty() {
            if let Some(after) = BEFORE.iter().find_map(|word| rest.strip_prefix(word)) {
                rest = after;
                continue;
            }
            let Some(mut after) = rest.strip_prefix("ネム") else { return false };
            after = ["ちゃん", "さん", "くん"].iter().find_map(|title| after.strip_prefix(title)).unwrap_or(after);
            rest = after.trim_start_matches(['ー', '〜', '～', 'っ', 'ぇ', 'え', '…']);
            named = true;
        }
    }
    named
}

/// いまの話の番号と、その話で返事をしたことば
static TALK: AtomicU64 = AtomicU64::new(0);
static REPLIED: Mutex<Option<(u64, &'static str)>> = Mutex::new(None);
/// 声らしい音がした回数。呼んだあとに話が続いたかを見る
static VOICED: AtomicU64 = AtomicU64::new(0);
/// 最後に返事をした時刻
static ATTENDING: Mutex<Option<Instant>> = Mutex::new(None);
/// 前に返したことばの次を使う（同じものが続かないように。声は、ワーカーが選ぶ）
static NEXT: AtomicUsize = AtomicUsize::new(0);
const LINES: [&str; 3] = ["ん？", "なに？", "はーい"];

/// 話しはじめた
pub fn began() {
    TALK.fetch_add(1, Ordering::SeqCst);
}

/// 声らしい音がしている
pub fn voiced() {
    VOICED.fetch_add(1, Ordering::SeqCst);
}

/// いまの話と、声の続き具合
pub fn now() -> (u64, u64) {
    (TALK.load(Ordering::SeqCst), VOICED.load(Ordering::SeqCst))
}

/// いまの話で、まだ返事をしていなければ、返すことばを決める
pub fn claim(talk: u64) -> Option<&'static str> {
    let mut replied = REPLIED.lock().unwrap_or_else(|e| e.into_inner());
    if replied.is_some_and(|(at, _)| at == talk) {
        return None;
    }
    let line = LINES[NEXT.fetch_add(1, Ordering::SeqCst) % LINES.len()];
    *replied = Some((talk, line));
    *ATTENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    Some(line)
}

/// いまの話で返したことば
pub fn replied() -> Option<&'static str> {
    let replied = *REPLIED.lock().unwrap_or_else(|e| e.into_inner());
    replied.filter(|(at, _)| *at == TALK.load(Ordering::SeqCst)).map(|(_, line)| line)
}

/// `began` に話しはじめたことばは、呼ばれて聞いているあいだのものか
pub fn attending(began: Instant) -> bool {
    ATTENDING.lock().unwrap_or_else(|e| e.into_inner()).is_some_and(|at| began.saturating_duration_since(at) <= ATTEND)
}

/// 前の呼びかけで、呼び終わりから声を頼むまでにかかった時間（設定の画面に出す。ことばは残さない）
#[derive(Debug, Clone, Copy, Default, serde::Serialize)]
pub struct Timing {
    /// 呼び終わりから、確かめはじめるまで（秒）
    pub quiet: f32,
    /// 文字にするのにかかった時間
    pub words: f32,
    /// 声の確認にかかった時間（文字起こしと並べない分）
    pub voice: f32,
    /// 呼び終わりから、声を頼むまで
    pub total: f32,
}

static LAST: Mutex<Option<Timing>> = Mutex::new(None);

pub fn note(timing: Timing) {
    *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some(timing);
}

#[tauri::command]
pub fn hear_hail_last() -> Option<Timing> {
    *LAST.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_call_by_name_is_bare() {
        for text in ["ネム", "ネム。", "ネムー", "ネム？", "ねえネム", "ねえ、ネム。", "ねーネムちゃん", "おーい、ネム！", "ネム、ネム", "ネムーっ"] {
            assert!(bare(text), "{text}");
        }
        for text in ["", "ねえ", "ネムい", "ねむー", "眠い", "ネムがさ", "ネムって", "ネムは", "ネム、明日の天気は？", "ネムとめて", "スキネム", "ネルカ"] {
            assert!(!bare(text), "{text}");
        }
    }

    #[test]
    fn one_talk_gets_one_reply_and_the_same_line_does_not_repeat() {
        began();
        let first = claim(now().0).unwrap();
        assert_eq!(replied(), Some(first));
        assert_eq!(claim(now().0), None);
        began();
        assert_eq!(replied(), None);
        assert_ne!(claim(now().0).unwrap(), first);
        assert!(attending(Instant::now()));
        assert!(!attending(Instant::now() + ATTEND + Duration::from_secs(1)));
    }
}
