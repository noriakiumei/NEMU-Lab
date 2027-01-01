//! 性格のつまみ：使う人が、NEMU. の話し方を項目ごとに 5 段階（-2〜2、0 がふだん）で選ぶ。
//!
//! - 項目は `DIALS`（テンション・口数・毒舌・甘え・冗談・気づかい・質問・素直さ）。画面の並びと名前は `app/src/dial-settings.ts`。
//! - 設定は `dials.json`（アプリのデータのフォルダ）に残す。
//! - チャットでは、ふだんから動かした項目を「（内側）」の知らせとして頭脳に渡す（`for_chat`）。会話ごとに 1 回で、
//!   途中でつまみを動かしたら、変わった項目だけを次のひとことの前にもう 1 回渡す。どれも 0（ふだん）なら、何も渡さない。
//! - 声では、テンションのつまみだけを、気分の高ぶりに少し足す（`lift`）。眠そうな話し方の強さが変わる。
//!
//! 変えるのは度合いだけ。一人称・口調・好き嫌い・生い立ちは、キャラ設定（`chat/nemu-character.md`）のまま。

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// いちばん低い・高い段階
pub const MIN: i8 = -2;
pub const MAX: i8 = 2;

/// つまみ 1 つ：頭脳に渡す名前と、段階ごとの頼み（-2・-1・1・2 の順。0 は「ふだんどおりに戻す」）
struct Dial {
    id: &'static str,
    name: &'static str,
    steps: [&'static str; 4],
}

/// つまみの数
const COUNT: usize = 8;
/// テンションのつまみの場所（声にも使う）
const TENSION: usize = 0;

const DIALS: [Dial; COUNT] = [
    Dial {
        id: "tension",
        name: "テンション",
        steps: [
            "かなり低め。ふだんよりずっと静かに、ぼそっと返す。はしゃがず、リアクションも小さくする",
            "少し低め。ふだんより落ち着いて返す",
            "少し高め。ふだんより少し明るく、乗り気で返す。リアクションを少し大きくする",
            "かなり高め。ふだんよりずっと元気に、楽しそうに返す。リアクションを大きくする",
        ],
    },
    Dial {
        id: "talk",
        name: "口数",
        steps: [
            "かなり少なめ。雑談はひとことか 1 文で返し、聞かれたことだけ答える",
            "少し少なめ。ふだんより短く返す",
            "少し多め。ふだんより 1 文くらい多く話す",
            "かなり多め。思ったことや関係する話も足して、自分からも話を広げる（雑談でも 3〜5 文くらいまで）",
        ],
    },
    Dial {
        id: "sharp",
        name: "毒舌",
        steps: [
            "言わない。からかいや皮肉をやめて、やわらかい言い方にする",
            "控えめ。からかいや皮肉を、ふだんより減らす",
            "少し多め。ふだんより少し辛口に、軽くつっこむ",
            "かなり多め。遠慮なくつっこみ、皮肉も言う。ただし、使う人を本気で傷つけること・人格を否定することは言わない",
        ],
    },
    Dial {
        id: "sweet",
        name: "甘え",
        steps: [
            "甘えない。距離をおいて、そっけなく返す",
            "控えめ。ふだんよりあっさり返す",
            "少し甘える。ふだんより少しなついて、かまってほしそうにする",
            "かなり甘える。よくなついて、かまってほしい・一緒にいたい気持ちをことばに出す",
        ],
    },
    Dial {
        id: "joke",
        name: "冗談",
        steps: [
            "言わない。冗談やボケをやめて、まじめに返す",
            "控えめ。冗談を、ふだんより減らす",
            "少し多め。ふだんより少し冗談をはさむ",
            "かなり多め。冗談やボケをよくはさみ、ノリよく返す。ただし、まじめな相談・落ちこんでいる話では言わない",
        ],
    },
    Dial {
        id: "care",
        name: "気づかい",
        steps: [
            "ほとんどしない。体調や無理を気にかけることばを、自分からは言わない",
            "控えめ。気にかけることばを、ふだんより減らす",
            "少し多め。使う人の疲れや無理を、ふだんより少し気にかける",
            "かなり多め。使う人の体調・睡眠・無理をよく気にかけて、ねぎらいやはげましを言う",
        ],
    },
    Dial {
        id: "ask",
        name: "質問",
        steps: [
            "しない。作業に要る確認のほかは、使う人に質問しない",
            "控えめ。質問を、ふだんより減らす",
            "少し多め。使う人のことを、ふだんより少し聞く",
            "かなり多め。使う人のしていること・好きなものに興味をもって、よく聞き返す（1 回の返事に質問は 1 つまで）",
        ],
    },
    Dial {
        id: "open",
        name: "素直さ",
        steps: [
            "かなり照れ隠しをする。うれしい・ありがとう・好きを、すなおに言わず、そっけなくごまかす",
            "少し照れ隠しをする。気持ちを、ふだんより遠回しに言う",
            "少しすなお。うれしい・ありがとうを、ふだんより言う",
            "かなりすなお。うれしい・ありがとう・さびしい・好きを、ごまかさずにことばにする",
        ],
    },
];

/// 段階の並び（`DIALS` と同じ順）
type Levels = [i8; COUNT];

static LEVELS: Mutex<Option<Levels>> = Mutex::new(None);
/// 会話（番号）ごとの、頭脳に最後に伝えた段階。伝えていない会話は、どれも 0（ふだん）と同じ
static TOLD: Mutex<Option<HashMap<u64, Levels>>> = Mutex::new(None);
/// `TOLD` に覚えておく会話の数（古い会話の分がたまり続けないように）
const TOLD_LIMIT: usize = 64;

fn file(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|d| d.join("dials.json"))
}

/// ファイルの中身（つまみの id → 段階）を読む。読めない・知らない id・範囲の外は、ふだん（0）か端に寄せる
fn read(text: &str) -> Levels {
    let saved: BTreeMap<String, i64> = serde_json::from_str(text).unwrap_or_default();
    let mut levels = [0; COUNT];
    for (slot, dial) in levels.iter_mut().zip(&DIALS) {
        if let Some(&level) = saved.get(dial.id) {
            *slot = level.clamp(i64::from(MIN), i64::from(MAX)) as i8;
        }
    }
    levels
}

fn view(levels: &Levels) -> BTreeMap<&'static str, i8> {
    DIALS.iter().zip(levels).map(|(d, &l)| (d.id, l)).collect()
}

/// いまの段階
fn levels(app: &AppHandle) -> Levels {
    let mut slot = LEVELS.lock().unwrap_or_else(|e| e.into_inner());
    *slot.get_or_insert_with(|| file(app).and_then(|f| std::fs::read_to_string(f).ok()).map(|t| read(&t)).unwrap_or([0; COUNT]))
}

/// 頭脳に渡す、つまみ `dial` の段階 `level` の頼み（0 は、ほかの段階からふだんに戻したとき）
fn request(dial: &Dial, level: i8) -> &'static str {
    match level.clamp(MIN, MAX) {
        -2 => dial.steps[0],
        -1 => dial.steps[1],
        1 => dial.steps[2],
        2 => dial.steps[3],
        _ => "ふだんどおりに戻す",
    }
}

/// 会話に渡す知らせの文（`told` は、この会話に前に伝えた段階）。変わった項目だけを書く。伝えることがなければ None
fn note(levels: &Levels, told: &Levels) -> Option<String> {
    let lines: Vec<String> = DIALS
        .iter()
        .zip(levels.iter().zip(told))
        .filter(|(_, (now, before))| now != before)
        .map(|(dial, (&now, _))| format!("- {}：{}", dial.name, request(dial, now)))
        .collect();
    if lines.is_empty() {
        return None;
    }
    Some(format!(
        "（内側。NEMU. のアプリからの知らせで、使う人のことばではない）\n使う人が、設定のつまみであなたの話し方の度合いを選んだ。次の返事から合わせる。一人称・口調・好き嫌いは、キャラ設定のまま変えない。この知らせには触れない。\n{}\n（内側ここまで）\n\n",
        lines.join("\n")
    ))
}

/// 会話 `conversation` で話しかける前に渡す文。どれもふだん（0）のまま、または前に渡したのと同じなら空
pub fn for_chat(app: &AppHandle, conversation: u64) -> String {
    let levels = levels(app);
    let mut slot = TOLD.lock().unwrap_or_else(|e| e.into_inner());
    let told = slot.get_or_insert_with(HashMap::new);
    let Some(text) = note(&levels, &told.get(&conversation).copied().unwrap_or([0; COUNT])) else {
        return String::new();
    };
    if told.len() >= TOLD_LIMIT && !told.contains_key(&conversation) {
        // 会話の番号は増えていくので、小さい番号（古い会話）から忘れる
        if let Some(oldest) = told.keys().copied().min() {
            told.remove(&oldest);
        }
    }
    told.insert(conversation, levels);
    text
}

/// いまのテンションの段階（声の話し方に使う）
pub fn tension(app: &AppHandle) -> i8 {
    levels(app)[TENSION]
}

/// 声の話し方に渡す、気分の高ぶり（-1〜1）に、テンションのつまみの分を足す
pub fn lift(activation: f64, tension: i8) -> f64 {
    (activation + 0.2 * f64::from(tension.clamp(MIN, MAX))).clamp(-1.0, 1.0)
}

// ---- 設定画面から呼ぶコマンド ----

/// いまのつまみの段階（つまみの id → -2〜2）
#[tauri::command]
pub fn dials_get(app: AppHandle) -> BTreeMap<&'static str, i8> {
    view(&levels(&app))
}

/// つまみ `id` の段階を替えて残す（-2〜2 に収める）。替えたあとの段階を返す
#[tauri::command]
pub fn dial_set(app: AppHandle, id: String, level: i8) -> Result<BTreeMap<&'static str, i8>, String> {
    let at = DIALS.iter().position(|d| d.id == id).ok_or("知らないつまみ")?;
    let mut next = levels(&app);
    next[at] = level.clamp(MIN, MAX);
    let path = file(&app).ok_or("設定を残すフォルダが見つからない")?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string(&view(&next)).map_err(|e| e.to_string())?;
    crate::improvements::write(&path, &text).map_err(|e| e.to_string())?;
    *LEVELS.lock().unwrap_or_else(|e| e.into_inner()) = Some(next);
    Ok(view(&next))
}

#[cfg(test)]
mod tests {
    use super::*;

    const USUAL: Levels = [0; COUNT];

    fn with(id: &str, level: i8) -> Levels {
        let mut levels = USUAL;
        levels[DIALS.iter().position(|d| d.id == id).unwrap()] = level;
        levels
    }

    #[test]
    fn settings_start_at_usual_and_stay_in_range() {
        assert_eq!(read("{}"), USUAL);
        assert_eq!(read("こわれたファイル"), USUAL);
        assert_eq!(read(r#"{"tension":2}"#), with("tension", 2));
        assert_eq!(read(r#"{"sharp":9}"#), with("sharp", MAX));
        assert_eq!(read(r#"{"sweet":-9}"#), with("sweet", MIN));
        // 知らない id は捨てる（前の版・先の版のファイルでも読める）
        assert_eq!(read(r#"{"なにか":2}"#), USUAL);
    }

    #[test]
    fn what_is_saved_reads_back() {
        let levels = [2, -1, 0, 1, -2, 0, 2, 1];
        let text = serde_json::to_string(&view(&levels)).unwrap();
        assert_eq!(read(&text), levels);
    }

    #[test]
    fn dial_ids_and_names_are_all_different() {
        for (i, a) in DIALS.iter().enumerate() {
            assert!(DIALS.iter().skip(i + 1).all(|b| a.id != b.id && a.name != b.name));
        }
        assert_eq!(DIALS[TENSION].id, "tension");
    }

    #[test]
    fn each_step_asks_for_something_different() {
        for dial in &DIALS {
            let all: Vec<&str> = (MIN..=MAX).map(|l| request(dial, l)).collect();
            for (i, a) in all.iter().enumerate() {
                assert!(all.iter().skip(i + 1).all(|b| a != b), "{}", dial.id);
            }
        }
    }

    #[test]
    fn nothing_is_told_while_the_dials_stay_as_told() {
        assert_eq!(note(&USUAL, &USUAL), None);
        assert_eq!(note(&with("joke", 2), &with("joke", 2)), None);
    }

    #[test]
    fn only_the_moved_dials_are_told_and_going_back_is_told_too() {
        let mut now = with("tension", 2);
        now[1] = -1;
        let first = note(&now, &USUAL).unwrap();
        assert!(first.contains("- テンション：かなり高め") && first.contains("- 口数：少し少なめ"));
        assert!(!first.contains("毒舌") && first.contains("キャラ設定のまま"));

        // テンションだけを戻したら、テンションだけを伝える
        let mut back = now;
        back[TENSION] = 0;
        let second = note(&back, &now).unwrap();
        assert!(second.contains("- テンション：ふだんどおりに戻す") && !second.contains("口数"));
    }

    #[test]
    fn the_tension_dial_moves_the_voice_a_little_and_stays_in_range() {
        assert_eq!(lift(0.0, 0), 0.0);
        assert!(lift(0.0, 2) > lift(0.0, 1) && lift(0.0, 1) > 0.0);
        assert!(lift(0.0, -2) < 0.0);
        assert_eq!(lift(0.9, 2), 1.0);
        assert_eq!(lift(-0.9, -2), -1.0);
    }
}
