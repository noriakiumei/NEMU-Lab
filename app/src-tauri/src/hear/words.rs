//! 文字起こしのあとの直し：キャラの名前の聞き間違い（「眠」→「ネム」など）を直し、「、」「。」「？」を入れる。
//! 既定のモデル（ReazonSpeech）は句読点を出さないので、声が途切れたところと、その前の言葉の形で決める。
//! 迷うところは「、」にする。決めた理由は docs/decisions/033-voice-input.md

/// 声が途切れたとみる、いちばん短い時間（秒）。「っ」などの、言葉の中のつまる音より長くする
const PAUSE: f32 = 0.24;
/// これより長く途切れたら、文の終わりにも途中にも使う形（「食べた」「高い」など）を、文の終わりとみる（秒）
const LONG: f32 = 0.5;
/// 途切れはじめた時刻から、ここまで前の字は、途切れたあとの字かもしれない（秒）
const NEAR: f32 = 0.32;
/// 音の大きさを見る幅（秒）
const FRAME: f32 = 0.02;

/// 途切れたところの印（文字にするまでのあいだだけ使う）
const SHORT_MARK: char = '\u{1}';
const LONG_MARK: char = '\u{2}';
/// モデルが自分で書いた句読点の印。途切れと違い、言葉の中には入らない
const WRITTEN_MARK: char = '\u{3}';

/// 文字起こしの結果（1 字ずつの文字と、その時刻）と、渡した音から、直した文を作る。
/// 時刻がなければ、途切れたところは分からないものとして、名前と文の終わりだけを直す
pub fn write(text: &str, tokens: &[String], times: &[f32], samples: &[f32], rate: u32) -> String {
    let marked = if !tokens.is_empty() && tokens.len() == times.len() { marked(tokens, times, &pauses(samples, rate)) } else { text.to_string() };
    punctuated(&names(marked.trim()))
}

/// 句読点を自分で書くモデル（Haas-ja）の文を直す：名前の聞き間違いと、半角の「?」「!」だけ。句読点の場所は変えない
pub fn tidy(text: &str) -> String {
    let marks: Vec<char> = text.chars().filter_map(written).collect();
    let marked: String = text.chars().map(|c| if written(c).is_some() { WRITTEN_MARK } else { c }).collect();
    let mut marks = marks.into_iter();
    names(&marked).chars().map(|c| if is_mark(c) { marks.next().unwrap_or('、') } else { c }).collect()
}

/// 文に書かれた句読点（全角にそろえる）
fn written(c: char) -> Option<char> {
    match c {
        '、' | '。' | '？' | '！' => Some(c),
        '?' => Some('？'),
        '!' => Some('！'),
        _ => None,
    }
}

/// 話している途中で声が途切れたところ（始まりと終わりの秒）。話す前と話し終えたあとは入れない。声の大きさとまわりの雑音から、そのつど境目を決める
fn pauses(samples: &[f32], rate: u32) -> Vec<(f32, f32)> {
    let size = ((rate as f32 * FRAME) as usize).max(1);
    let loud: Vec<f32> = samples.chunks(size).map(|f| (f.iter().map(|s| s * s).sum::<f32>() / f.len() as f32).sqrt()).collect();
    // 足した無音（0）は、まわりの雑音の大きさに数えない
    let mut sorted: Vec<f32> = loud.iter().copied().filter(|v| *v > 0.0).collect();
    if sorted.is_empty() {
        return Vec::new();
    }
    sorted.sort_by(f32::total_cmp);
    let at = |part: f32| sorted[((sorted.len() - 1) as f32 * part) as usize];
    let (noise, voice) = (at(0.05), at(0.9));
    let limit = (noise * 2.0).max(voice * 0.06).min(voice * 0.25);
    let mut found = Vec::new();
    let mut start = None;
    // 最後まで静かなままのところ（話し終えたあと）は、終わりが来ないので入らない
    for (i, quiet) in loud.iter().map(|v| *v < limit).enumerate() {
        match (quiet, start) {
            (true, None) => start = Some(i),
            (false, Some(from)) => {
                start = None;
                let (from, to) = (from as f32 * FRAME, i as f32 * FRAME);
                if from > 0.0 && to - from >= PAUSE {
                    found.push((from, to));
                }
            }
            _ => {}
        }
    }
    found
}

/// 途切れたところに印を入れた文。
/// モデルは、文字を声より少し（0.1〜0.5 秒）早く出す。途切れたあとの最初の字は、まだ途切れているあいだに出るので、途切れはじめてから最初に出た字の前に入れる
fn marked(tokens: &[String], times: &[f32], pauses: &[(f32, f32)]) -> String {
    let mut marks: Vec<Option<char>> = vec![None; tokens.len()];
    for &(from, to) in pauses {
        let Some(next) = times.iter().position(|t| *t >= from - FRAME) else { continue };
        // 途切れたあとの字が、声の始まりよりずっと遅いなら、字と音が合っていない
        if next == 0 || times[next] > to + PAUSE {
            continue;
        }
        // 字の時刻は 1〜2 字前後にずれることがある。途切れたあたりで、もっと言葉の切れ目らしいところがあれば、そちらに入れる
        let likeness = |i: usize| break_likeness(&tokens[..i].concat(), &tokens[i..].concat());
        let near = |i: &usize| *i > 0 && *i < tokens.len() && times[*i] >= from - NEAR && times[*i] <= to;
        let others = [next.checked_sub(1), Some(next + 1), Some(next + 2), next.checked_sub(2)].into_iter().flatten().filter(near);
        let next = [next].into_iter().chain(others.filter(|i| likeness(*i) >= 2)).min_by_key(|i| std::cmp::Reverse(likeness(*i))).unwrap_or(next);
        // 切れ目らしくないところの途切れは、言葉の途中の息つぎか、小さくなった声とみる（言葉の途中に入れるより、入れないほうが読める）
        // 長く途切れていれば、「食べよう」「もう行く」のような、文の終わりにもなる形のあとには入れる
        let before = tokens[..next].concat();
        if likeness(next) < if to - from >= LONG && (weak_end(&before) || before.ends_with(['ね', 'よ'])) { 1 } else { 2 } {
            continue;
        }
        marks[next] = marks[next].max(Some(if to - from >= LONG { LONG_MARK } else { SHORT_MARK }));
    }
    tokens.iter().zip(marks).flat_map(|(token, mark)| mark.into_iter().chain(token.chars())).collect()
}

/// 言葉の切れ目らしさ（大きいほど切れ目らしい）
fn break_likeness(before: &str, after: &str) -> u8 {
    // 前の言葉の続きの字では切らない（「〜だけ、ど」「多すぎ、て」「楽しかった。です」）。
    // 「保存、しないで」と切ると、覚えないでほしいという頼み（talk/words.rs の secret・refusal）が見つからなくなる
    let hanging = after.starts_with(['っ', 'ゃ', 'ゅ', 'ょ', 'ん', 'ー', 'ら', 'ッ', 'ャ', 'ュ', 'ョ', 'ン'])
        || starts_any(after, &["から", "けど", "の", "を", "が", "うに", "ない", "なく", "しない", "したくない", "しかけ", "ございます", "です", "でした", "でしょう", "ください", "ます", "ました", "ません", "くん", "さん"])
        || after.starts_with("ちゃん") && !after.starts_with("ちゃんと")
        || after.starts_with('て') && !after.starts_with("てん")
        || after.starts_with('ど') && !starts_any(after, &["どう", "どこ", "どれ", "どの", "どん", "どっ", "どち", "どな"]);
    // ひとまとまりの言葉の中では切らない
    let inside = ["ございます", "ください", "おはよう", "ありがとう", "おやすみ", "きょう", "きのう", "あした", "んだけど", "だけど", "ました", "ません", "でした", "でしょう", "です", "ます", "でも", "だから", "それで", "それから", "新しい", "あたらしい",
        "また", "まだ", "という", "ていう", "あります", "ありました", "ありません", "ある", "あった", "います", "いました", "できる", "できた", "できて", "できない", "できます", "できません"]
        .iter()
        .any(|word| word.char_indices().skip(1).any(|(at, _)| before.ends_with(&word[..at]) && after.starts_with(&word[at..])));
    // 漢字のあとの、ひらがなの続き（「勝ち」「思う」「流れ」）。助詞の前でも切らないので、新しいことばが始まるときだけ切れ目とみる。
    // 「眠」は、名前（ネム）の聞き間違いかもしれない。切れ目の印がないと、名前に直せない
    let fresh = starts_any(after, &STARTERS) || starts_any(after, &["もう", "きょう", "あした", "どう", "それ", "これ"]);
    let begins = fresh || starts_any(after, &["どこ", "だれ", "なに", "いつも", "ちょっと", "たぶん", "やっぱ", "あの"]);
    let kana = before.ends_with(is_kanji) && !before.ends_with('眠') && after.starts_with(|c| matches!(c, 'ぁ'..='ん'));
    if hanging || inside || kana && !begins {
        return 0;
    }
    let end = if strong_end(before) || ends_any(before, &["から", "けど", "ので", "のに", "ネム", "ねむ", "ネルカ", "ねるか", "ちゃん", "きょう", "きのう", "あした", "じゃあ", "って", "たら", "でも", "それで"]) {
        3
    } else if before.ends_with(['て', 'で', 'た', 'だ', 'い', 'る']) || before.chars().next_back().is_some_and(|c| is_kanji(c) || is_katakana(c) && !after.starts_with(is_katakana))
        || ends_any(before, &["これは", "それは", "あれは", "では", "には", "とは", "ても", "うん", "えっと", "えーと", "ねえ", "あのさ", "あっ", "まあ"])
        // 「今日は」「雨も」の助詞。「とも（だち）」のような言葉の途中と見分けるため、前が漢字かカタカナのときだけ
        || before.strip_suffix(['は', 'も', 'に']).is_some_and(|word| word.ends_with(|c| is_kanji(c) || is_katakana(c)))
    {
        2
    } else {
        1
    };
    end + 2 * u8::from(fresh)
}

fn is_mark(c: char) -> bool {
    matches!(c, SHORT_MARK | LONG_MARK | WRITTEN_MARK)
}

fn is_kanji(c: char) -> bool {
    matches!(c, '\u{4E00}'..='\u{9FFF}' | '々')
}

fn is_katakana(c: char) -> bool {
    matches!(c, 'ァ'..='ヺ' | 'ー')
}

pub(super) fn starts_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.starts_with(w))
}

pub(super) fn ends_any(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.ends_with(w))
}

/// キャラの名前の聞き間違いを直す。「眠い」「睡眠」「寝るか」のような、ふつうの言葉は変えない
fn names(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        // 名前を優先したぶん「ネムい」と出ることがあるので、眠いことを言っていれば戻す
        if let Some(after) = rest.strip_prefix("ネム").filter(|after| is_tired(after)) {
            out.push('眠');
            rest = after;
            continue;
        }
        let found = [("眠", "ネム", is_nemu_kanji as fn(&str, &str) -> bool), ("ねむ", "ネム", is_nemu_kana), ("ねるか", "ネルカ", is_nelka)]
            .into_iter()
            .find(|(heard, _, is_name)| rest.strip_prefix(heard).is_some_and(|after| is_name(&out, after)));
        if let Some((heard, name, _)) = found {
            out.push_str(name);
            rest = &rest[heard.len()..];
        } else {
            out.push(c);
            rest = &rest[c.len_utf8()..];
        }
    }
    out
}

/// 名前のすぐあとに来る呼び方
const CALLED: [&str; 4] = ["ちゃん", "さん", "くん", "たち"];

/// 「あー、ねむ」「めっちゃ眠」のように、眠いことを言っているか
fn is_sleepy(before: &str, after: &str) -> bool {
    let ends = after.chars().next().is_none_or(is_mark);
    let before = before.trim_end_matches(is_mark);
    ends && ends_any(before, &["あー", "ああ", "うー", "ねー", "なんか", "ちょっと", "すごく", "はあ", "ふあ", "ふぁ", "ふぁー", "まじ", "マジ", "めっちゃ", "超", "くそ", "クソ", "もう", "やば", "ヤバ"])
}

/// あとの形が「眠い」「眠くない」「眠かった」「眠たい」か（途切れをはさんでもよい。モデルが書いた「、」をはさめば、名前を呼んだところ）。「ネム、いま何時」は違う
fn is_tired(after: &str) -> bool {
    let after = after.trim_start_matches([SHORT_MARK, LONG_MARK]);
    after.strip_prefix('い').is_some_and(|rest| rest.chars().next().is_none_or(|c| is_mark(c) || matches!(c, 'の' | 'よ' | 'ね' | 'な' | 'か' | 'け' | 'し' | 'で' | 'ん' | 'わ' | 'ー')) && !starts_any(rest, &["ない", "なく", "なか", "しょ"]) || rest.starts_with("まま"))
        || starts_any(after, &["くな", "くて", "かった", "たい", "たく", "たか"])
}

fn is_nemu_kanji(before: &str, after: &str) -> bool {
    // 「睡眠」「冬眠」など、漢字に続く「眠」は熟語。「今日眠は」のように名前のこともあるので、熟語になる字だけを見る
    if before.ends_with(['睡', '安', '冬', '夏', '春', '不', '永', '仮', '惰', '催', '就', '入', '快', '休', '熟', '断', '傾', '黙', '嗜', '過', '良', '誘']) || is_sleepy(before, after) || is_tired(after) {
        return false;
    }
    if after.starts_with("いま") || starts_any(after, &CALLED) && !after.starts_with("くんな") {
        return true;
    }
    // 「眠い・眠く・眠かった・眠たい・眠そう・眠すぎ・眠って・眠る…」と「眠気」など
    !(after.starts_with(['い', 'く', 'け', 'た', 'っ', 'ら', 'り', 'る', 'れ', 'ろ', 'む', 'ん', 'さ', '気', '剤', '過', '狂'])
        || starts_any(after, &["かっ", "かろ", "かり", "そう", "そー", "すぎ", "みが"]))
}

fn is_nemu_kana(before: &str, after: &str) -> bool {
    if is_sleepy(before, after) || after.starts_with("の木") || after.starts_with("のき") {
        return false;
    }
    // 「そうだね、難しい」の「ねむずかしい」や「ねむい」を変えないように、名前のあとに来る言葉のときだけ直す
    // 句読点のないモデルで、はじめに名前を呼んだところ
    if before.is_empty() && starts_any(after, &["ちょっと", "これ", "それ", "あの", "ありがと", "おはよ", "おやすみ", "ごめん", "きいて", "おしえて", "もう一", "もっと"]) {
        return true;
    }
    let Some(next) = after.chars().next() else { return true };
    is_mark(next)
        || is_kanji(next) && !after.starts_with('気')
        || starts_any(after, &CALLED)
        || starts_any(after, &["は", "が", "の", "に", "を", "と", "も", "で", "へ", "だよ", "だね", "だっ", "じゃな", "から", "まで", "より", "って何", "って誰", "ってさ", "ねむい", "ねむく", "ねむか", "ねむた", "眠"])
}

fn is_nelka(before: &str, after: &str) -> bool {
    let start = before.is_empty() || before.ends_with(is_mark);
    let first = before.trim_end_matches(is_mark).is_empty();
    // 「尋ねるか」「重ねるか」
    if before.ends_with(is_kanji) {
        return false;
    }
    let next = after.trim_start_matches(is_mark);
    starts_any(after, &CALLED)
        // 「何時にねるかは」は「寝るか」のことなので、言葉のはじめか、「ネムと」「ねえ」などのあとだけ
        || (start || ends_any(before, &["と", "の", "ねえ", "ネム"])) && starts_any(after, &["は", "が", "の", "に", "を", "とネム", "とねむ", "と眠"])
        // 文のはじめで、あとに言葉が続けば呼びかけ。「ねるか」だけ・「ねるかも」「ねるかな」は「寝るか」のこと
        || first && (next.starts_with("ネム") || next.chars().next().is_some_and(|c| !matches!(c, 'も' | 'な' | 'と' | 'っ' | 'ど' | 'ら' | 'ね' | 'よ' | 'ー')))
}

/// 印と言葉の形から、句読点を入れる
fn punctuated(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    // いまの文のはじまり（`out` の中の位置）。「何」などの、たずねる言葉は、その文の中だけで探す
    let mut sentence = 0;
    let mut rest = text;
    while let Some(c) = rest.chars().next() {
        rest = &rest[c.len_utf8()..];
        if is_mark(c) {
            let after = rest.trim_start_matches(is_mark);
            if let Some(mark) = mark_between(&out[sentence..], after, c == LONG_MARK) {
                out.push(mark);
                if mark != '、' {
                    sentence = out.len();
                }
            }
            continue;
        }
        out.push(c);
        if rest.is_empty() || rest.starts_with(is_mark) {
            continue;
        }
        if ends_without_pause(&out[sentence..], rest) {
            out.push(if is_question(&out[sentence..]) { '？' } else { '。' });
            sentence = out.len();
        } else if comma_without_pause(&out[sentence..], rest) {
            out.push('、');
        }
    }
    if !out.is_empty() && !out.ends_with(['、', '。', '？']) {
        out.push(if is_question(&out[sentence..]) { '？' } else { '。' });
    }
    out
}

/// 新しい文を始める言葉
const STARTERS: [&str; 16] =
    ["でも", "だから", "それで", "それから", "それと", "そして", "しかし", "だけど", "ただ", "あと", "じゃあ", "ところで", "そういえば", "ちなみに", "なので", "つまり"];

/// 途切れたところに入れるもの。入れないなら None
fn mark_between(before: &str, after: &str, long: bool) -> Option<char> {
    let (last, next) = (before.chars().next_back()?, after.chars().next()?);
    // 言葉の途中で息をついたところ
    if matches!(next, 'っ' | 'ゃ' | 'ゅ' | 'ょ' | 'ん' | 'ー' | 'ッ' | 'ャ' | 'ュ' | 'ョ' | 'ン') || matches!(last, 'っ' | 'ッ') && before.chars().count() > 2 {
        return None;
    }
    if !long && !ends_any(before, &["ネム", "ネルカ"]) && (is_katakana(last) && is_katakana(next) || is_kanji(last) && is_kanji(next) || last.is_ascii_alphanumeric() && next.is_ascii_alphanumeric()) {
        return None;
    }
    // 「明日の（間）天気」のように、次の言葉がないと終われない助詞のあとの短い間には入れない
    if !long && ends_any(before, &["の", "を", "が", "に", "へ"]) && !ends_any(before, &["ですが", "ますが", "したが", "だが"]) {
        return None;
    }
    let ends = strong_end(before) || weak_end(before) && (long || starts_any(after, &STARTERS));
    Some(match ends {
        true if is_question(before) => '？',
        true => '。',
        false => '、',
    })
}

/// 途切れていなくても「、」を入れるところ：呼びかけのあとと、「〜けど」「〜ので」のあと
fn comma_without_pause(before: &str, after: &str) -> bool {
    let name = ["ネムちゃん", "ネルカちゃん", "ネム", "ネルカ"].into_iter().find_map(|name| before.strip_suffix(name));
    if let Some(lead) = name {
        let calling = lead.is_empty() || matches!(lead.trim_end_matches('、'), "ねえ" | "ねぇ" | "ねー" | "あのさ" | "おはよう" | "ありがとう");
        // 名前のあとに助詞や呼び方が続くなら、呼びかけではない
        let next = after.chars().next().unwrap_or(' ');
        return calling && (is_kanji(next) || is_katakana(next) || starts_any(after, &["おは", "おや", "おき", "ねえ", "ちょっと", "きょう", "あした", "これ", "それ", "あれ", "どこ", "どう", "いま", "ありがとう", "ごめん"]));
    }
    ends_any(before, &["んだけど", "ですけど", "ますけど", "ましたけど", "ですが", "ますが", "ましたが", "ますので", "ましたので", "ですので"]) && !after.starts_with(['も', 'ね', 'さ', 'よ', 'は'])
}

/// 途切れていなくても、文が終わるところ：「〜ました」「〜です」のすぐあとに次の言葉が来たときと、「でも」「だから」の前
fn ends_without_pause(before: &str, after: &str) -> bool {
    let Some(next) = after.chars().next() else { return false };
    // 「ありました時」「ますように」のように、次の言葉にかかるもの
    let joins = next.is_ascii_punctuation() || matches!(next, '時' | '後' | '際' | '通' | '様' | '上' | '方' | '場' | '以' | '前' | '中');
    // 「励ます言葉」「目を覚ます曲」のような、「ます」で終わる動詞がかかる形は切らない
    let polite = before.strip_suffix("ます").is_some_and(|stem| stem.ends_with(['い', 'き', 'し', 'ち', 'に', 'み', 'り', 'ぎ', 'び', 'え', 'け', 'せ', 'て', 'ね', 'べ', 'め', 'れ']))
        || ends_any(before, &["です", "ました", "でした", "ません", "ください", "ですね", "ますね", "ましたね", "ですよ", "ますよ", "ましたよ", "ですか", "ますか", "ましたか", "ませんか"]);
    polite && !joins && (is_kanji(next) || is_katakana(next) || starts_any(after, &["おやすみ", "きょう", "あした", "それで", "それから", "だから", "でも", "あと", "じゃあ"]))
        || ends_any(before, &["かった", "だった", "だね", "だよ", "よね"]) && starts_any(after, &["だから", "それで", "それから", "でも"])
}

/// ここで文が終わるとみてよい形
fn strong_end(before: &str) -> bool {
    if ends_any(before, &["ますます", "励ます", "覚ます", "済ます", "冷ます", "悩ます", "騙ます", "だます"]) {
        return false;
    }
    if ends_any(before, &["あのね", "でね", "からね", "けどね", "とね", "てね", "はね", "がね", "もね", "にね", "のね", "ネムね"]) {
        return ends_any(before, &["してね", "ってね", "きてね", "けてね", "見てね", "来てね"]);
    }
    ends_any(before, &[
        "です", "ます", "ました", "でした", "ません", "ください", "でしょう", "だよ", "だね", "よね", "るよ", "るね", "たよ", "たね", "いよ", "いね", "うね", "ようよ", "ですか", "ますか", "ましたか", "ませんか",
        "でしょうか", "かな", "かなあ", "だった", "なかった", "かった", "おはよう", "ありがとう", "おやすみ", "ごめん", "ただいま", "おつかれさま", "お疲れさま", "お疲れ様",
    ])
}

/// 文の終わりにも、次の言葉にかかる形にもなるもの（「食べた」「高い」「見る」）
fn weak_end(before: &str) -> bool {
    if ends_any(before, &["また", "まだ", "ただ", "あなた", "うた", "はい", "くらい", "ぐらい", "いっぱい", "だいたい", "みたい", "きのう", "きょう", "もう", "どう", "そう", "こう", "ある", "という", "たぶん", "とりあえず"]) {
        return ends_any(before, &["がある", "もある", "はある", "てある"]);
    }
    before.chars().count() > 2 && before.ends_with(['た', 'だ', 'い', 'る', 'く', 'う', 'す', 'つ', 'む', 'ぶ', 'ぐ', 'ぬ'])
}

/// 黙ったところまでのことばが、言い終えた形か
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Ending {
    /// 言い終えた形（「〜です」「〜かな」「〜して」と頼む形・たずねる形）
    Done,
    /// まだ続く形（「〜を」「〜の」「えっと」「それで」）
    Open,
    /// どちらともいえない（「〜けど」「〜は」「食べた」）
    Either,
}

/// 文字にしたことば（`write`・`tidy` のあと）の終わり方。迷うものは Either にする
pub fn ending(text: &str) -> Ending {
    const FILLERS: [&str; 12] = ["えっと", "えーと", "ええと", "えと", "うーんと", "んーと", "あのー", "そのー", "なんか", "まあ", "ていうか", "っていうか"];
    // 相手のことばへの短い返事。これだけなら言い終えている（文のあとに付く「うん」は、続くことも多いので数えない）
    const REPLIES: [&str; 13] = ["うん", "うんうん", "うんうんうん", "はい", "はいはい", "そうね", "そっか", "そうか", "なるほど", "なるほどね", "了解", "オッケー", "オーケー"];
    // 言い切る形（話し言葉と、関西の言い方）
    const SETTLED: [&str; 6] = ["と思う", "なんや", "るんや", "たんや", "いんや", "んね"];
    const ASKS: [&str; 15] = ["教えて", "おしえて", "見せて", "みせて", "止めて", "とめて", "やめて", "開いて", "ひらいて", "聞かせて", "手伝って", "待って", "ちょうだい", "お願い", "おねがい"];
    let marked = text.trim().ends_with('？');
    let text = text.trim().trim_end_matches(['、', '。', '？', '！']);
    let sentence = text.rsplit(['。', '？', '！']).next().unwrap_or(text);
    if sentence.is_empty() {
        return Ending::Either;
    }
    let last = sentence.rsplit('、').next().unwrap_or(sentence);
    // 「なんか」は、たずねる形（「〜んか」）に見えるので、先に見る
    if !marked && ends_any(sentence, &FILLERS) {
        return Ending::Open;
    }
    // 人の会話では、このあとにも話が続くことが半分ある
    if !marked && ends_any(sentence, &["ですよね", "すよね"]) {
        return Ending::Either;
    }
    if marked || is_question(sentence) || strong_end(sentence) || ends_any(sentence, &ASKS) || text.split(['。', '、']).all(|part| REPLIES.contains(&part)) || ends_any(sentence, &SETTLED) {
        return Ending::Done;
    }
    if STARTERS.contains(&last) {
        return Ending::Open;
    }
    // 次の言葉がないと終われない助詞。「〜ですが」「〜のに」「〜なの」は、そこで言い終えることもある
    if ends_any(sentence, &["の", "を", "が", "に", "へ", "と", "や"]) && !ends_any(sentence, &["ですが", "ますが", "したが", "だが", "のに", "なの", "たの", "るの", "いの", "本当に", "ほんとに", "別に", "確かに", "たしかに", "もっと", "ずっと", "ちょっと", "やっと", "きっと", "ほんと", "ありがと", "おめでと", "こと", "いや"]) {
        return Ending::Open;
    }
    Ending::Either
}

/// たずねている文か。声の上がり下がりは見ていないので、形で分かるものだけ
pub(super) fn is_question(sentence: &str) -> bool {
    const ASKING: [&str; 14] = ["何", "なに", "なん", "誰", "だれ", "どこ", "いつ", "どう", "どれ", "どっち", "どの", "どんな", "なぜ", "いくつ"];
    if ends_any(sentence, &["ですか", "ますか", "でしたか", "ましたか", "ませんか", "でしょうか", "のか", "んか", "るの", "たの", "いの", "なの", "だっけ"]) {
        return !ends_any(sentence, &["なんか", "もの", "ようなの", "みたいなの", "そんなの", "こんなの"]);
    }
    // たずねる言葉が、たまたま入っている言葉
    let sentence = ["みんなに", "そんなに", "こんなに", "どんなに", "あいつ", "こいつ", "そいつ", "ぶどう", "どうぶつ", "どうせ", "どうぞ", "うんどう", "どうやら", "どうにか", "なんとなく", "なんて"]
        .iter()
        .fold(sentence.to_string(), |text, word| text.replace(word, "・"));
    // 「いつも」「どうも」「何か」「何も」は、たずねる言葉ではない
    let asks = ASKING.iter().any(|word| sentence.match_indices(word).any(|(at, _)| !sentence[at + word.len()..].starts_with(['も', 'か', 'で'])));
    asks && ends_any(&sentence, &["か", "の", "かな", "る", "い", "何", "なに", "誰", "どこ", "いつ", "好き", "だろう", "した", "だった", "どう", "どれ", "どっち", "思う"])
        && !ends_any(&sentence, &["ない", "たい"])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 句読点を自分で書くモデルでは、名前と半角の記号だけを直す
    #[test]
    fn a_model_that_writes_its_own_marks_keeps_them() {
        for (heard, wrote) in [
            ("ねえ眠、今何時?", "ねえネム、今何時？"),
            ("眠、おはよう。もう眠い!", "ネム、おはよう。もう眠い！"),
            ("ネムとネルカ、どっちが好き?", "ネムとネルカ、どっちが好き？"),
            ("昨日、あの、えっと、映画を見たんだけど、すごく面白かった。", "昨日、あの、えっと、映画を見たんだけど、すごく面白かった。"),
            ("保存しないで。", "保存しないで。"),
            ("ネム、いけそう?", "ネム、いけそう？"),
            ("眠、いかがですか?", "ネム、いかがですか？"),
            ("ネム、たい焼き食べたい。", "ネム、たい焼き食べたい。"),
            ("", ""),
        ] {
            assert_eq!(tidy(heard), wrote);
        }
    }

    #[test]
    fn names_are_fixed_and_sleepy_words_stay() {
        for (heard, right) in [
            ("眠", "ネム"),
            ("眠は何してるの", "ネムは何してるの"),
            ("眠ちゃん音楽かけて", "ネムちゃん音楽かけて"),
            ("眠くんおはよう", "ネムくんおはよう"),
            ("ねえ眠今日の天気", "ねえネム今日の天気"),
            ("それでねむに聞きたい", "それでネムに聞きたい"),
            ("ねむねむいの", "ネムねむいの"),
            ("ねるかとねむはどっちが好き", "ネルカとネムはどっちが好き"),
            ("ねるかちゃんを呼んで", "ネルカちゃんを呼んで"),
            ("ねるか元気", "ネルカ元気"),
            ("眠いま何時", "ネムいま何時"),
            ("ネムとねるかは仲良し", "ネムとネルカは仲良し"),
            ("ねむちょっと聞いて", "ネムちょっと聞いて"),
            ("ネムいの", "眠いの"),
            ("ネムくない", "眠くない"),
            ("ねるかネムを呼んで", "ネルカネムを呼んで"),
        ] {
            assert_eq!(names(heard), right);
        }
        for same in [
            "眠いからもう寝るね", "ねむい", "ねむたい", "ねむそうだね", "眠そうだね", "眠かった", "眠くなってきた", "眠くない", "眠くんなってきた", "眠気がひどい", "眠れない", "眠ってた", "よくねむってた", "眠りたい", "眠すぎる",
            "睡眠時間が足りない", "冬眠", "不眠", "あーねむ", "もう眠", "ねむの木を見た", "そうだねむずかしいね", "そうだねむかしの話", "もうねるか", "ねるか", "ねるかも", "もう寝るかと思った", "寝るかは決めてない", "ネムとネルカ", "ネムいる", "ネムいないの", "眠\u{1}いから寝る", "誰に尋ねるかを決める", "何を重ねるかが大事", "何時にねるかは決めてない", "ねるかー",
            "そうだねむやみに食べると", "そうだねむじゃきだね", "なんかねむ", "すごく眠", "眠いまま",
        ] {
            assert_eq!(names(same), same);
        }
    }

    fn put(text: &str) -> String {
        punctuated(&names(&text.replace('/', "\u{1}").replace('|', "\u{2}")))
    }

    #[test]
    fn pauses_become_commas_and_full_stops() {
        for (heard, right) in [
            ("ネム/おはよう", "ネム、おはよう。"),
            ("眠/起きて", "ネム、起きて。"),
            ("ねえ眠今日の天気を教えて", "ねえネム、今日の天気を教えて。"),
            ("今日はすごく眠かった/でも/ちゃんと起きたよ", "今日はすごく眠かった。でも、ちゃんと起きたよ。"),
            ("結果はだめだった|悔しいから/次は頑張りたい", "結果はだめだった。悔しいから、次は頑張りたい。"),
            ("昨日買った/本を読んだ", "昨日買った、本を読んだ。"),
            ("ご飯を食べた|明日は早い", "ご飯を食べた。明日は早い。"),
            ("これは何ですか|教えてください", "これは何ですか？教えてください。"),
            ("聞きたいんだけど明日は雨かな", "聞きたいんだけど、明日は雨かな。"),
            ("明日の/天気は", "明日の天気は。"),
            ("ハッカ/ソン", "ハッカソン。"),
            ("ネムは何してるの", "ネムは何してるの？"),
            ("新しいカメラを買いました写真を見せますね", "新しいカメラを買いました。写真を見せますね。"),
            ("眠れなかっただから今日は眠い", "眠れなかった。だから今日は眠い。"),
            ("着きましたら教えてください", "着きましたら教えてください。"),
            ("ますます元気になった", "ますます元気になった。"),
            ("友達を励ます言葉を教えて", "友達を励ます言葉を教えて。"),
            ("目を覚ます曲をかけて", "目を覚ます曲をかけて。"),
            ("明日行きます準備して", "明日行きます。準備して。"),
            ("昨日みんなに話した", "昨日みんなに話した。"),
            ("ぶどうが好き", "ぶどうが好き。"),
            ("あいつが好き", "あいつが好き。"),
            ("そんなに高い", "そんなに高い。"),
            ("いつもありがとう", "いつもありがとう。"),
            ("", ""),
        ] {
            assert_eq!(put(heard), right);
        }
    }

    #[test]
    fn the_ending_tells_whether_more_is_coming() {
        for text in ["明日の天気を教えて。", "今日は疲れたよね。", "これでいいですか？", "おはよう。", "今日は休みです。昨日は何してた？", "音楽を止めて", "あれ、名前なんだっけ？", "うん、うん。", "あ、そうなんや。", "それがいいと思う。", "なるほどね。"] {
            assert_eq!(ending(text), Ending::Done, "{text}");
        }
        for text in ["明日の。", "勉強計画を、", "えっと。", "今日はね、えっと", "友達と。", "疲れたよね。それで。", "新しい画面が", "それでなんか。"] {
            assert_eq!(ending(text), Ending::Open, "{text}");
        }
        for text in ["", "聞きたいことがあるんだけど。", "明日の天気は。", "昨日食べた。", "ちょっと。", "頼みたいのですが。", "ありがと。", "うん、確かに。", "難しいですよね。", "分けるね、うん。"] {
            assert_eq!(ending(text), Ending::Either, "{text}");
        }
    }

    /// 句読点を出さないモデルでは、`write` が印を足してから終わり方を見る
    #[test]
    fn the_ending_is_seen_through_the_marks() {
        let through = |text: &str| ending(&write(text, &[], &[], &[], 16_000));
        for text in ["それでなんか", "昨日さなんか", "なんか", "えっと"] {
            assert_eq!(through(text), Ending::Open, "{text}");
        }
        for text in ["うん", "そうなんや", "なるほど", "何時に起きるんか"] {
            assert_eq!(through(text), Ending::Done, "{text}");
        }
        assert_eq!(through("田中さんや"), Ending::Open);
    }

    #[test]
    fn a_silence_is_found_and_placed_between_the_words() {
        let voice = |seconds: f32| (0..(16_000.0 * seconds) as usize).map(|i| (i as f32 * 0.1).sin() * 0.5);
        let noise = |seconds: f32| (0..(16_000.0 * seconds) as usize).map(|i| (i as f32 * 1.7).sin() * 0.004);
        let samples: Vec<f32> = voice(1.0).chain(noise(0.4)).chain(voice(0.5)).chain(noise(0.1)).chain(voice(0.5)).collect();
        let found = pauses(&samples, 16_000);
        // 0.1 秒の途切れは数えない
        assert_eq!(found.len(), 1, "{found:?}");
        assert!((found[0].0 - 1.0).abs() < 0.05 && (found[0].1 - 1.4).abs() < 0.05, "{found:?}");
        let tokens: Vec<String> = ["ネ", "ム", "起", "き", "て"].map(String::from).into();
        assert_eq!(write("ネム起きて", &tokens, &[0.0, 0.5, 1.2, 1.5, 2.0], &samples, 16_000), "ネム、起きて。");
    }

    /// 文字の時刻は 1〜2 字ずれるので、途切れはじめた時刻ちょうどではなく、近くの言葉の切れ目に入れる
    #[test]
    fn marks_go_to_the_nearest_break_between_words() {
        let at = |words: &str, times: &[f32]| {
            let tokens: Vec<String> = words.chars().map(String::from).collect();
            marked(&tokens, times, &[(1.0, 1.4)]).replace(SHORT_MARK, "/")
        };
        assert_eq!(at("休みだからゆっくり", &[0.0, 0.3, 0.5, 0.7, 1.1, 1.3, 1.5, 1.6, 1.7]), "休みだから/ゆっくり");
        assert_eq!(at("疲れたあした", &[0.0, 0.3, 0.6, 0.9, 1.1, 1.3]), "疲れた/あした");
        // 言葉の途中で息をついても、切らない。「しないで」の前で切ると、覚えないでほしい頼みを見落とす
        let cut = |before: &str, after: &str| break_likeness(before, after) >= 2;
        for (before, after) in [("ありがとう", "ございます"), ("楽しかった", "です"), ("教えて", "ください"), ("あたら", "しい"), ("とも", "だち"), ("保存", "しないで"), ("言わ", "ないで")] {
            assert!(!cut(before, after), "{before}/{after}");
        }
        assert!(cut("今日は", "寒い") && cut("でも", "ちゃんと起きた") && cut("ファイル", "もう一度") && cut("悪くない", "かも"));
        for (before, after) in [("ゲームで勝", "ちたい"), ("いいと思", "う"), ("ま", "た明日"), ("行くってい", "うか"), ("時間があ", "ります"), ("電車で行くことがで", "きます"), ("映画を見たん", "だけど"), ("それ", "でも行く")] {
            assert!(!cut(before, after), "{before}/{after}");
        }
        for (before, after) in [("今日", "どうする"), ("明日", "もう一回"), ("今", "どこにいる"), ("今日", "ちょっと疲れた"), ("今日は寒い", "たぶん雪"), ("値段が高い", "ただおいしい"), ("今日は寒い", "たくさん着た")] {
            assert!(cut(before, after), "{before}/{after}");
        }
        assert_eq!(at("眠さっき起きた", &[0.0, 1.1, 1.3, 1.5, 1.6, 1.7, 1.8]), "眠/さっき起きた");
        // 長く途切れたら、文の終わりにもなる形のあとにも入れる
        let tokens: Vec<String> = "もう行くまたね".chars().map(String::from).collect();
        assert_eq!(marked(&tokens, &[0.0, 0.3, 0.6, 0.9, 1.1, 1.8, 1.9], &[(1.0, 1.8)]).replace(LONG_MARK, "/"), "もう行く/またね");
        assert_eq!(at("消してください", &[0.0, 0.2, 0.4, 0.6, 0.65, 1.1, 1.5]), "消してください");
    }

    #[test]
    fn missing_times_and_silent_audio_do_not_break() {
        assert_eq!(write("眠は元気", &[], &[], &[0.0; 100], 16_000), "ネムは元気。");
        assert_eq!(write("", &[], &[], &[], 0), "");
        assert!(pauses(&[0.0; 16_000], 16_000).is_empty());
    }
}
