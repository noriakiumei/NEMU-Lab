//! 作った例文で、AI に送る回数を前と後で数える（本人の会話と声は使わない。本物の AI は呼ばない）

use super::*;
use crate::hear::gate::{self, Around, Limits, Voice};
use crate::hear::words::{ending, Ending};

#[derive(Clone, Copy, PartialEq)]
enum At {
    /// NEMU. が言い終えてすぐ
    Plain,
    /// NEMU. がたずねたあと・確認を待っている
    Asked,
    Heavy,
    Call,
    Busy,
}

/// PC の中で返してよい例文
const LOCAL: &[&str] = &[
    "うん。", "うんうん。", "はい。", "はいはい。", "へえ。", "へー。", "ふーん。", "ふうん。", "そっか。", "そうか。", "そうなんだ。", "そうだね。", "そうだよね。", "そうね。", "そうですね。", "なるほど。", "なるほどね。",
    "わかった。", "分かった。", "うん、なるほど。", "へえ、そうなんだ。", "おはよう。", "おはよ。", "おはようございます。", "ネム、おはよう。", "おはようネム。", "こんにちは。", "こんばんは。", "ただいま。",
    "ただいまー。", "いってきます。", "行ってきます。", "おやすみ。", "おやすみなさい。", "ネムおやすみ。", "おつかれ。", "おつかれさま。", "お疲れ様です。", "ありがとう。", "ありがと。", "ありがとうね。",
    "ありがとうございます。", "ネム、ありがとう。", "ありがとうネムちゃん。", "サンキュー。", "バイバイ。", "またね。", "じゃあね。", "うん、ありがとう。", "そっか、おやすみ。",
];

/// AI に渡すべき例文
const AI: &[(&str, At)] = &[
    // 質問
    ("おはよう、今日の天気は？", At::Plain), ("今何時？", At::Plain), ("うん？", At::Plain), ("はい？", At::Plain), ("そうなの？", At::Plain), ("おやすみって何時に言うの？", At::Plain), ("ありがとうって英語でなんて言うの。", At::Plain),
    ("ただいま、何してた？", At::Plain), ("おつかれ、今日の予定は？", At::Plain), ("なるほど、それはどうして？", At::Plain),
    // 頼み
    ("ありがとう、次はタイマーをかけて。", At::Plain), ("おやすみ、7時に起こして。", At::Plain), ("うん、お願い。", At::Plain), ("はい、消して。", At::Plain), ("音楽流して。", At::Plain), ("ありがとう、もう一回言って。", At::Plain),
    ("おはよう、ニュース教えて。", At::Plain), ("そっか、じゃあ調べて。", At::Plain),
    // 中身がある
    ("ただいま、今日すごく疲れた。", At::Plain), ("ありがとう、助かったよ。", At::Plain), ("おはよう、寝坊した。", At::Plain), ("うん、でもそれは違うと思う。", At::Plain), ("そうなんだ、知らなかった。", At::Plain), ("ねむい。", At::Plain),
    ("ねむいから寝る。", At::Plain), ("おやすみする前に話がある。", At::Plain), ("田中さん、おはよう。", At::Plain), ("お腹すいた。", At::Plain),
    // 短くて紛らわしい・答えや続き
    ("ネム。", At::Plain), ("ねえ。", At::Plain), ("ねえネム。", At::Plain), ("うーん。", At::Plain), ("えっと。", At::Plain), ("いや。", At::Plain), ("違う。", At::Plain), ("じゃあ。", At::Plain), ("それで。", At::Plain), ("それで？", At::Plain),
    ("大丈夫。", At::Plain), ("もういい。", At::Plain), ("いいよ。", At::Plain), ("お願い。", At::Plain), ("もう一回。", At::Plain), ("続けて。", At::Plain), ("無理。", At::Plain), ("つらい。", At::Plain), ("じゃあ、おやすみ。", At::Plain),
    ("ううん。", At::Plain), ("やだ。", At::Plain), ("まあね。", At::Plain),
    // NEMU. がたずねた・確認を待っている
    ("うん。", At::Asked), ("はい。", At::Asked), ("うんうん。", At::Asked), ("そうだね。", At::Asked), ("分かった。", At::Asked), ("ありがとう。", At::Asked), ("おやすみ。", At::Asked),
    // 気持ちが重い・通話中・返事の途中
    ("うん。", At::Heavy), ("おやすみ。", At::Heavy), ("ありがとう。", At::Heavy), ("うん。", At::Call), ("おつかれ。", At::Call), ("うん。", At::Busy), ("ありがとう。", At::Busy),
];

fn scene(at: At) -> Scene {
    Scene { asked: at == At::Asked, heavy: at == At::Heavy, call: at == At::Call, busy: at == At::Busy }
}

/// 話しかけられたとみるか（gate.rs）。NEMU. が言い終えてすぐの、登録した声
fn passes(text: &str, at: At) -> bool {
    let around = Around { call: at == At::Call, since: Some(2.0), asked: at == At::Asked, busy: at == At::Busy, ..Around::default() };
    gate::judge(&Limits::default(), Voice::Mine, text, &around).pass
}

/// 例文ごとに、AI を呼ぶ回数（頼み 1 つ）と、そのうち先に考え始める回数
fn count(examples: &[(&str, At)], on: bool) -> (usize, usize) {
    examples.iter().fold((0, 0), |(sent, early), &(text, at)| {
        let local = on && matches!(route(text, scene(at), None, Instant::now()), Route::Local(_));
        let asks = passes(text, at) && !local;
        // 返事の途中の声では、先に考え始めない（hear.rs の on_pause）
        let ahead = asks && at != At::Busy && ending(text) != Ending::Open;
        (sent + usize::from(asks), early + usize::from(ahead))
    })
}

#[test]
fn nothing_meant_for_the_ai_is_answered_here() {
    let wrong: Vec<&str> = AI.iter().filter(|(text, at)| route(text, scene(*at), None, Instant::now()) != Route::Ai).map(|(text, _)| *text).collect();
    assert!(wrong.is_empty(), "{wrong:?}");
    let missed: Vec<&str> = LOCAL.iter().copied().filter(|text| route(text, Scene::default(), None, Instant::now()) == Route::Ai).collect();
    assert!(missed.is_empty(), "{missed:?}");
}

#[test]
fn count_how_often_the_ai_is_called_before_and_after() {
    let all: Vec<(&str, At)> = LOCAL.iter().map(|text| (*text, At::Plain)).chain(AI.iter().copied()).collect();
    assert!(all.len() >= 100, "{}", all.len());
    let (before, after) = (count(&all, false), count(&all, true));
    println!("例文 {}（PC で返してよい {}、AI に渡すべき {}）", all.len(), LOCAL.len(), AI.len());
    println!("AI に送る回数：前 {} → 後 {}（うち先に考え始めた分：前 {} → 後 {}）", before.0, after.0, before.1, after.1);
    // AI に渡すべき例文は、送る回数が変わらない
    assert_eq!(count(AI, false), count(AI, true));
}

#[test]
fn what_is_said() {
    assert_eq!(form("うん。"), Some(Reply::Nod));
    assert_eq!(form("うん、ありがとう。"), Some(Reply::Say("どういたしまして〜")));
    assert_eq!(form("ネム、おやすみ。"), Some(Reply::Say("おやすみ〜")));
    assert_eq!(form("ネム。"), None);
    assert_eq!(form(""), None);
}

#[test]
fn saying_it_again_or_calling_again_goes_to_the_ai_with_the_words_before() {
    let at = Instant::now();
    let last = Last { at, said: "おはよう。".into(), reply: Reply::Say("おはよう！") };
    let after = |text: &str, seconds: u64| route(text, Scene::default(), Some(&last), at + Duration::from_secs(seconds));
    for text in ["おはよう。", "ネム、おはよう。", "ねえ。", "ねえねえ。", "ネム。", "ちゃんと答えて。", "おはよう？"] {
        assert_eq!(after(text, 5), Route::Again { said: "おはよう。".into(), reply: Reply::Say("おはよう！") }, "{text}");
    }
    assert_eq!(after("ありがとう。", 5), Route::Local(Reply::Say("どういたしまして〜")));
    assert_eq!(after("おはよう。", 31), Route::Local(Reply::Say("おはよう！")));
}
