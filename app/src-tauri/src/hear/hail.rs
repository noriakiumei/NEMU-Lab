//! 名前を呼んだだけのとき（「ネムー」「ねえネム」）、頭脳を待たずに短い声を返し、聞く体勢になる（決定 108）。
//! 呼んだあと少しのあいだは、名前がなくても本人の声を話しかけとみる

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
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

/// いまの話の番号と、返事をした話の番号
static TALK: AtomicU64 = AtomicU64::new(0);
static REPLIED: Mutex<Option<u64>> = Mutex::new(None);
/// 声らしい音がした回数。呼んだあとに話が続いたかを見る
static VOICED: AtomicU64 = AtomicU64::new(0);
/// 確かめはじめた（話と、声の続き具合）。同じ黙りを 2 回確かめない
static CHECKED: Mutex<Option<(u64, u64)>> = Mutex::new(None);
/// 最後に返事をした時刻
static ATTENDING: Mutex<Option<Instant>> = Mutex::new(None);
/// PC の音を読めていて、鳴らした声をマイクの音から消せる
static CLEAN: AtomicBool = AtomicBool::new(false);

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

/// この黙りを、まだ確かめていなければ true
pub fn check(at: (u64, u64)) -> bool {
    CHECKED.lock().unwrap_or_else(|e| e.into_inner()).replace(at) != Some(at)
}

pub fn set_clean(clean: bool) {
    CLEAN.store(clean, Ordering::SeqCst);
}

/// 声を鳴らしてよいか。消せないときは、体の動きだけにする
pub fn clean() -> bool {
    CLEAN.load(Ordering::SeqCst)
}

/// いまの話で、まだ返事をしていなければ、返事をしたことにする
pub fn claim(talk: u64) -> bool {
    let mut replied = REPLIED.lock().unwrap_or_else(|e| e.into_inner());
    if *replied == Some(talk) {
        return false;
    }
    *replied = Some(talk);
    *ATTENDING.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
    true
}

/// いまの話で返事をしたか
pub fn replied() -> bool {
    *REPLIED.lock().unwrap_or_else(|e| e.into_inner()) == Some(TALK.load(Ordering::SeqCst))
}

/// 呼んだあとの用件を聞いた。ここからは、ふだんの決まり
pub fn done() {
    *ATTENDING.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

/// ことばの全部が呼び方で、一緒に渡すもの（流したばかりのことば）もない：頭脳を呼ばない
pub fn only_call(called: bool, recall: bool, text: &str) -> bool {
    called && !recall && bare(text)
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
    fn one_talk_gets_one_reply_and_one_check_for_a_silence() {
        began();
        assert!(!replied());
        assert!(claim(now().0));
        assert!(replied() && !claim(now().0));
        assert!(check(now()) && !check(now()));
        voiced();
        assert!(check(now()), "話が続いたあとの黙りは、確かめ直す");
        assert!(attending(Instant::now()));
        assert!(!attending(Instant::now() + ATTEND + Duration::from_secs(1)));
        done();
        assert!(!attending(Instant::now()));
        began();
        assert!(!replied());
    }

    #[test]
    fn only_a_bare_call_leaves_the_brain_alone() {
        assert!(only_call(true, false, "ねえネム"));
        assert!(!only_call(false, false, "ネム"), "ほかの人の声・設定で通らなかった");
        assert!(!only_call(true, true, "ネム"), "流したばかりのことばがあれば、頭脳が答える");
        assert!(!only_call(true, false, "ネム、明日の天気は？"));
    }
}
