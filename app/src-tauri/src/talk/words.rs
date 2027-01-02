//! 会話の短期記憶（`talk/`）のための、日本語の読み取り。AI は呼ばず、決まったことばの一覧と文字の種類だけで読む。
//! 読み取れないときは「分からない」にして、推測で事実を作らない。

use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};

/// 1 つの話題に持つことばの数
pub const KEYS: usize = 4;

/// 漢字・カタカナ・英数字の続き（2〜24 文字）を、出てきた順に取り出す
pub fn runs(text: &str, stop: &[&str], max: usize) -> Vec<String> {
    #[derive(PartialEq, Clone, Copy)]
    enum Kind {
        Kanji,
        Kana,
        Latin,
        Other,
    }
    let kind = |c: char| match c {
        '一'..='龯' | '々' => Kind::Kanji,
        'ァ'..='ヺ' | 'ー' => Kind::Kana,
        c if c.is_ascii_alphanumeric() => Kind::Latin,
        _ => Kind::Other,
    };
    let mut out: Vec<String> = Vec::new();
    let mut run = String::new();
    let mut last = Kind::Other;
    for c in text.chars().take(1000).chain(std::iter::once(' ')) {
        let now = kind(c);
        if now != last {
            let word = std::mem::take(&mut run);
            let enough = (2..=24).contains(&word.chars().count());
            if enough && !stop.contains(&word.as_str()) && !out.contains(&word) && out.len() < max {
                out.push(word);
            }
            last = now;
        }
        if now != Kind::Other {
            run.push(c);
        }
    }
    out
}

/// 話題の名前にならないことば（時・程度・呼び名・気持ち・「何を知りたいか」のことば）。長いものから先に外す
const NOT_TOPIC: &[&str] = &[
    "一昨日", "明後日", "今日", "昨日", "明日", "今朝", "今夜", "今晩", "昨夜", "昨晩", "先日", "先週", "来週", "今週", "先月", "来月", "最近",
    "前回", "今回", "今度", "次回", "午前", "午後", "毎日", "自分", "本当", "一緒", "大丈夫", "時間", "何時", "写真", "全部", "普通", "間違",
    "感じ", "結局", "多分", "絶対", "正直", "一番", "最高", "最悪", "最後", "最初", "途中", "出来", "お話", "会話", "気分", "気持", "残念", "不安",
    "心配", "緊張", "限界", "正確", "訂正", "使う人", "ネルカ", "ネム",
    // 何を知りたいか（`Aspect`）
    "審査結果", "結果", "順位", "何位", "評価", "講評", "理由", "原因", "予定", "感想", "体調", "進捗",
];

/// 結果を表すことば。長いものから先に当てる（「準優勝」を「優勝」と読まない）
const OUTCOMES: &[&str] = &[
    "予選敗退", "予選落ち", "最優秀賞", "準優勝", "不合格", "優勝", "入賞", "受賞", "落選", "敗退", "合格", "失敗", "成功", "負け", "勝っ", "勝ち",
    "受かっ", "うまくいった", "うまくいかな", "だめだった", "ダメだった", "駄目だった", "落ちた", "取れなかった",
];

/// 全角の英数字を半角に、英字を小文字にする
pub fn norm(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '！'..='～' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            '　' => ' ',
            c => c,
        })
        .flat_map(char::to_lowercase)
        .collect()
}

/// ひらがなで書かれやすいことばと、ふだんの書き方。長いものから先に当てる
const READINGS: &[(&str, &str)] = &[
    // 話題
    ("ぷれぜんてーしょん", "プレゼン"), ("ぷれぜん", "プレゼン"), ("はっぴょう", "発表"), ("はっかそん", "ハッカソン"), ("こんてすと", "コンテスト"),
    ("たいかい", "大会"), ("しあい", "試合"), ("しけん", "試験"), ("てすと", "テスト"), ("めんせつ", "面接"), ("れぽーと", "レポート"),
    ("しゅくだい", "宿題"), ("かだい", "課題"), ("べんきょう", "勉強"), ("しごと", "仕事"), ("ばいと", "バイト"), ("りょこう", "旅行"),
    ("おでかけ", "外出"), ("お出かけ", "外出"), ("びょういん", "病院"), ("えいが", "映画"), ("げーむ", "ゲーム"), ("らいぶ", "ライブ"),
    // 結果と、知りたいこと
    ("じゅんゆうしょう", "準優勝"), ("ゆうしょう", "優勝"), ("ふごうかく", "不合格"), ("ごうかく", "合格"), ("けっか", "結果"), ("よてい", "予定"),
    ("たいちょう", "体調"),
];

/// 全角・大文字と、ひらがなで書かれたことばを、ふだんの書き方にそろえる。
/// 「やばいと思う」の「ばいと」のように、ほかのことばの途中に出てくるものは変えない（前が、文のはじめ・記号・助詞などのときだけ）
fn plain(text: &str) -> String {
    let t = norm(text);
    let mut out = String::with_capacity(t.len());
    let mut before: Option<char> = None;
    let mut rest = t.as_str();
    while let Some(c) = rest.chars().next() {
        let starts = before.is_none_or(|b| !b.is_alphanumeric() || "のおはがをもとにで".contains(b));
        let found = READINGS.iter().find(|(kana, _)| starts && rest.starts_with(kana));
        let len = match found {
            Some((kana, word)) => {
                out.push_str(word);
                kana.len()
            }
            None => {
                out.push(c);
                c.len_utf8()
            }
        };
        before = rest[..len].chars().next_back();
        rest = &rest[len..];
    }
    out
}

/// 何についての話か（「ハッカソン」「テスト」など）。分からなければ空
pub fn keys(text: &str) -> Vec<String> {
    let mut t = plain(text);
    for word in OUTCOMES.iter().chain(NOT_TOPIC) {
        if t.contains(word) {
            t = t.replace(word, " ");
        }
    }
    let mut out = runs(&t, &["nemu", "nelka"], KEYS * 2);
    out.retain(|w| !w.chars().all(|c| c.is_ascii_digit() || "一二三四五六七八九十ー".contains(c)) && !rank(w));
    out.truncate(KEYS);
    out
}

/// 「2位」「三位」のような順位か
fn rank(word: &str) -> bool {
    word.strip_suffix('位').is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit() || "一二三四五六七八九十".contains(c)))
}

/// 文に出てくる、結果のことば（「準優勝」「2位」など）
pub fn outcomes(text: &str) -> Vec<String> {
    let mut t = plain(text);
    let mut out = Vec::new();
    for word in OUTCOMES {
        if t.contains(word) {
            out.push(word.to_string());
            t = t.replace(word, " ");
        }
    }
    let chars: Vec<char> = t.chars().collect();
    for (i, _) in chars.iter().enumerate().filter(|(_, c)| **c == '位') {
        let from = (0..i).rev().take_while(|&j| chars[j].is_ascii_digit() || "一二三四五六七八九十".contains(chars[j])).last();
        if let Some(from) = from {
            out.push(chars[from..=i].iter().collect());
        }
    }
    out
}

/// 1 文字だけの漢字のことば（「犬を飼う」の「犬」「飼」）。話題としては使わず、直した記憶との照らし合わせにだけ使う
pub fn singles(text: &str) -> Vec<String> {
    let kanji = |c: &char| ('一'..='龥').contains(c);
    let chars: Vec<char> = text.chars().collect();
    let alone = |i: usize| kanji(&chars[i]) && (i == 0 || !kanji(&chars[i - 1])) && chars.get(i + 1).is_none_or(|c| !kanji(c));
    (0..chars.len()).filter(|&i| alone(i)).map(|i| chars[i].to_string()).collect()
}

/// 同じ種類の出来事の言い方。（どれを指すか分からない広い言い方, ほかの言い方）
const KINDS: &[(&[&str], &[&str])] = &[
    (&["大会", "コンテスト", "コンペ", "試合", "イベント", "コンクール", "本番"], &["ハッカソン", "選手権", "トーナメント"]),
    (&["テスト", "試験"], &["受験", "検定", "模試", "期末", "中間"]),
    (&["発表", "プレゼン", "本番"], &["発表会", "登壇"]),
    (&["仕事", "バイト"], &["アルバイト", "シフト"]),
    (&["課題", "宿題"], &["レポート", "提出物"]),
    (&["旅行", "外出"], &["遠足", "観光", "合宿"]),
    (&["朝食", "朝飯"], &["モーニング"]),
    (&["昼食", "昼飯"], &["ランチ"]),
    (&["夕食", "夕飯", "晩飯"], &["ディナー"]),
];

/// 同じことばか。日本語は後ろが中心なので「全国大会」は「大会」でもある。「コンテスト」は「テスト」ではない
fn same_key(a: &str, b: &str) -> bool {
    let (long, short) = if a.len() >= b.len() { (a, b) } else { (b, a) };
    let kana = |c: char| ('ァ'..='ー').contains(&c);
    let tail = long.strip_suffix(short).is_some_and(|head| {
        let cut = head.chars().next_back().is_some_and(kana) && short.chars().next().is_some_and(kana);
        !cut || short.chars().count() > 3
    });
    long == short || tail || (long.starts_with(short) && long.chars().count() == short.chars().count() + 1)
}

/// 同じ話題のことか。`a`・`b` のどちらかが空なら false（呼ぶ側が、いまの話題で補う）
pub fn related(a: &[String], b: &[String]) -> bool {
    if a.iter().any(|x| b.iter().any(|y| same_key(x, y))) {
        return true;
    }
    KINDS.iter().any(|(wide, narrow)| {
        let any = |k: &[String]| k.iter().any(|x| wide.iter().chain(*narrow).any(|w| same_key(x, w)));
        let wide_only = |k: &[String]| k.iter().all(|x| wide.contains(&x.as_str()));
        // 「大会」は「ハッカソン」のことかもしれないが、「テニスの大会」は「ハッカソン」ではない
        any(a) && any(b) && (wide_only(a) || wide_only(b))
    })
}

/// 何を知りたいか
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Aspect {
    /// どうなったか（結果・順位・受賞）
    Outcome,
    /// どこを評価されたか
    Review,
    /// なぜか
    Reason,
    /// どこまで進んだか
    Progress,
    /// これからのこと（予定・やりたいこと）
    Plan,
    /// 食べたもの
    Meal,
    /// 体調・眠れたか
    Health,
    /// どう思ったか
    Feeling,
    /// 好み
    Taste,
    /// どれでもない（文の近さで比べる）
    Other,
}

impl Aspect {
    pub fn label(self) -> &'static str {
        match self {
            Aspect::Outcome => "結果",
            Aspect::Review => "評価されたところ",
            Aspect::Reason => "理由",
            Aspect::Progress => "進みぐあい",
            Aspect::Plan => "これからのこと",
            Aspect::Meal => "食べたもの",
            Aspect::Health => "体調",
            Aspect::Feeling => "気持ち",
            Aspect::Taste => "好み",
            Aspect::Other => "ほかのこと",
        }
    }
    /// 話題が何でも、その日のうちは同じことを聞いているとみなすもの
    pub fn daily(self) -> bool {
        matches!(self, Aspect::Plan | Aspect::Meal | Aspect::Health)
    }
}

/// 文が、何について言っている・聞いているか。上から順に当てる
pub fn aspect(text: &str) -> Aspect {
    const WAYS: &[(Aspect, &[&str])] = &[
        (Aspect::Review, &["評価", "褒め", "ほめ", "講評", "審査員", "どんなところ", "どこが"]),
        (Aspect::Reason, &["なんで", "なぜ", "どうして", "理由", "原因"]),
        (Aspect::Meal, &["食べ", "ごはん", "ご飯", "朝食", "昼食", "夕食", "お昼なに", "お昼何", "朝飯", "昼飯", "夕飯", "晩飯", "ランチ", "ディナー"]),
        (Aspect::Health, &["体調", "眠れ", "寝れ", "寝た", "具合", "熱は", "熱ある", "熱下が", "風邪", "寝られ", "寝不足", "体の調子", "疲れてない", "無理してない"]),
        (Aspect::Plan, &["やりたいこと", "なにする", "何する", "したいこと", "やること", "何やる", "なにやる", "何しよ", "なにしよ", "どう過ごす", "予定", "これから", "次は", "次の"]),
        (Aspect::Progress, &["進捗", "進んだ", "進んで", "終わった", "間に合", "できた", "はかど", "捗", "片付", "片づ", "仕上が", "完成", "順調"]),
        (Aspect::Outcome, &["結果", "順位", "何位", "どうだった", "どうなった", "賞", "勝て", "勝敗", "負けて", "どうでした", "どんなだった", "手応え", "手ごたえ", "通った", "通過", "いけた", "いけそう"]),
        (Aspect::Feeling, &["気持ち", "気分", "感想", "どう思", "楽しかった", "大丈夫", "平気"]),
        (Aspect::Taste, &["好き", "おすすめ", "どっち", "嫌い"]),
    ];
    let t = plain(text);
    let found = WAYS.iter().find(|(_, words)| words.iter().any(|w| t.contains(w))).map(|(a, _)| *a);
    match found {
        Some(a @ (Aspect::Review | Aspect::Reason)) => a,
        // 「受賞できた？」は、できたか（進みぐあい）ではなく結果を聞いている
        _ if !outcomes(&t).is_empty() => Aspect::Outcome,
        Some(a) => a,
        None if tells_meal(&t) => Aspect::Meal,
        None => Aspect::Other,
    }
}

/// 文に分けたもの
pub struct Clause<'a> {
    pub text: &'a str,
    pub question: bool,
}

pub fn clauses(text: &str) -> Vec<Clause<'_>> {
    let mut out = Vec::new();
    let mut start = 0;
    let ends = text.char_indices().filter(|(_, c)| matches!(c, '。' | '！' | '!' | '？' | '?' | '\n')).map(|(i, c)| (i, c.len_utf8(), matches!(c, '？' | '?')));
    for (at, len, mark) in ends.chain(std::iter::once((text.len(), 0, false))) {
        let part = text[start..at].trim();
        if !part.is_empty() {
            out.push(Clause { text: part, question: is_question(part, mark) });
        }
        start = at + len;
    }
    out
}

fn is_question(part: &str, mark: bool) -> bool {
    let t = part.trim_end_matches(['〜', '～', 'ー', '…', '、', 'w', 'ｗ', '笑', ' ']);
    // 「すごいでしょ？」のような念押しは、答えを求めていない
    if ["でしょ", "だよね", "よね", "じゃん", "じゃない"].iter().any(|w| t.ends_with(w)) {
        return false;
    }
    mark || ["かな", "っけ", "教えて", "聞かせて", "聞きたい", "気になる", "気になって", "気になってた", "気になってる"].iter().any(|w| t.ends_with(w))
}

/// 文の近さ（2 文字ずつの重なり。0〜1）
pub fn likeness(a: &str, b: &str) -> f64 {
    let grams = |s: &str| {
        let c: Vec<char> = norm(s).chars().filter(|c| c.is_alphanumeric()).collect();
        let mut g: Vec<(char, char)> = c.windows(2).map(|w| (w[0], w[1])).collect();
        g.sort_unstable();
        g.dedup();
        g
    };
    let (a, b) = (grams(a), grams(b));
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let both = a.iter().filter(|x| b.binary_search(x).is_ok()).count();
    2.0 * both as f64 / (a.len() + b.len()) as f64
}

fn has(text: &str, words: &[&str]) -> bool {
    words.iter().any(|w| text.contains(w))
}

/// 内緒の話か（中核の `Command::is_private` と同じことばに、ひらがなを足したもの）。文は残さない
pub fn secret(text: &str) -> bool {
    let text = norm(text);
    has(&text, HUSH) || has(&text, &["パスワード", "apiキー", "認証情報"])
}

/// 内緒にしてほしい、と言うことば
const HUSH: &[&str] = &["内緒", "ないしょ", "秘密", "ひみつ", "言わないで", "送らないで", "保存しないで", "記録しないで", "覚えないで"];

/// 「パスワードのヒントを覚えておいて」のように、使う人が自分で残してほしいと頼んでいるか。内緒と言われていれば、ちがう
pub fn asks_to_keep(text: &str) -> bool {
    let text = norm(text);
    !has(&text, HUSH) && has(
            &text,
            &[
                "覚えておいて", "覚えといて", "おぼえておいて", "おぼえといて", "覚えてね", "覚えてください", "メモして", "メモっ", "メモお願い", "書いておいて", "書いといて", "記録して", "残しておいて",
                "残しといて",
            ],
        )
}

/// 話題のことばから、「内緒」などを除いたもの
pub fn open_keys(text: &str) -> Vec<String> {
    let mut keys = keys(text);
    keys.retain(|k| !HUSH.contains(&k.as_str()));
    keys
}

/// 使う人がすぐ前に言ったこと（話題が `before`）を、あとから内緒にしているか。
/// 「今の内緒ね」「誰にも言わないで」のように中身のないものと、「転校のことは内緒ね」のように、すぐ前の話題を言ったもの
pub fn takes_back(text: &str, before: &[String]) -> bool {
    let mut rest = norm(text);
    if !has(&rest, HUSH) {
        return false;
    }
    if related(&open_keys(text), before) {
        return true;
    }
    // 長いものから先に消す
    let filler = [
        "にしておいて", "にしといて", "言ったこと", "話したこと", "おねがい", "ください", "ほかの人", "二人だけ", "ふたりだけ", "ネルカ", "お願い", "だれにも", "誰にも", "ぜったい", "ここだけ",
        "言った", "いった", "話した", "はなし", "ほしい", "欲しい", "します", "二人", "ふたり", "さっき", "にして", "絶対", "だから", "ネム", "いま", "この", "その", "これ", "それ", "こと", "だけ",
        "だよ", "です", "から", "まだ", "もう", "ごめん", "やっぱり", "やっぱ", "あと", "今", "話", "人", "の", "は", "も", "に", "と", "ね", "よ", "な", "で", "を", "が", "て", "し", "お",
    ];
    for word in HUSH.iter().chain(&filler) {
        rest = rest.replace(word, "");
    }
    !rest.chars().any(char::is_alphanumeric)
}

/// 話したくないと言われたか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// その話はもうしない（使う人が自分で出すまで）
    Topic,
    /// いまはしない
    Later,
    /// 話しかけないでほしい
    Alone,
}

pub fn refusal(text: &str) -> Option<Refusal> {
    if has(text, &["そっとしておいて", "そっとしといて", "ほっといて", "放っておいて", "一人にして", "ひとりにして", "静かにして", "話しかけないで"]) {
        return Some(Refusal::Alone);
    }
    let talk = has(text, &["話したくない", "聞かないで", "触れないで", "その話はやめ", "話やめ", "思い出したくない", "考えたくない"])
        || (has(text, &["話", "こと"]) && has(text, &["したくない", "もういい", "もうやめ", "やめて", "やめよ", "忘れたい"]));
    if !talk {
        return None;
    }
    Some(if has(text, &["今は", "いまは", "今日は", "また今度", "あとで", "後で"]) { Refusal::Later } else { Refusal::Topic })
}

/// 提案から外してほしいと言っている文
pub fn conditions(text: &str) -> Vec<&str> {
    clauses(text)
        .iter()
        .filter(|c| {
            has(c.text, &["以外", "除いて", "除く", "抜きで", "なしで", "外して", "はずして", "行き尽く", "飽きた", "いらない", "じゃないところ", "じゃないとこ", "じゃないやつ", "ではないもの"])
                // 「行ったことある？」は、条件ではなく質問
                || !c.question && has(c.text, &["もう行った", "行ったことある", "行ったことがある"])
        })
        .map(|c| c.text)
        .collect()
}

/// 前に言った条件を、やめると言っているか
pub fn lifts_conditions(text: &str) -> bool {
    has(text, &["忘れて", "条件はなし", "条件なしで", "条件は気にし", "条件はやめ", "条件やめ", "条件をやめ", "条件はリセット", "条件をリセット", "条件リセット"])
}

/// 箱庭の中の話か。「箱庭じゃなくて」「箱庭の話は置いて」は違う
pub fn in_garden(text: &str) -> bool {
    has(text, &["箱庭"]) && !has(text, &["箱庭じゃな", "箱庭ではな", "箱庭の話じゃな", "箱庭の話ではな", "箱庭は置い", "箱庭の話は置い", "箱庭以外", "箱庭の外"])
}

/// 前に言ったことを直しているか
pub fn corrects(text: &str) -> bool {
    has(text, &["正しくは", "正確には", "訂正", "間違えた", "まちがえた", "間違ってた", "言い間違", "じゃなくて", "ではなくて", "勘違いしてた"])
}

/// 自分のこととして言い切っているか（願い・仮の話・推測・ほかの人の話は言い切りではない）
pub fn certain(clause: &str) -> bool {
    !has(
        clause,
        &[
            "たい", "たかった", "ほしい", "欲しい", "ほしかった", "かも", "かな", "たら", "れば", "だろう", "でしょう", "はず", "たぶん", "多分", "きっと",
            "らしい", "みたい", "つもり", "目指", "狙", "予想", "ように", "友だち", "友達", "あいつ", "相手", "先輩", "後輩", "さんが", "くんが", "ちゃんが",
            "って言われたら", "夢",
        ],
    )
}

/// まだ分からない・決まっていないという答えか
pub fn unsettled(text: &str) -> bool {
    has(text, &["まだ", "これから", "わからない", "分からない", "わかんない", "知らない", "未定", "待ち"])
}

/// 結果を聞かれて、どうだったかを答えているか（「まあまあ」「ばっちり」「だめ」）。
/// 順位や合否ではないので事実にはしないが、同じことはもう聞かない
pub fn tells_how(text: &str) -> bool {
    has(
        text,
        &[
            "ばっちり", "バッチリ", "完璧", "かんぺき", "よかった", "良かった", "いい感じ", "うまくでき", "上手くでき", "上手くいった", "いけた", "通った", "通過",
            "まあまあ", "まぁまぁ", "そこそこ", "ぼちぼち", "普通", "ふつう", "微妙", "いまいち", "イマイチ", "だめ", "ダメ", "駄目", "ボロボロ", "ぼろぼろ", "散々",
            "さんざん", "できなかった", "ひどかった", "いまひとつ",
        ],
    )
}

/// 食べたものを、「食べた」と言わずに話しているか（「お昼はラーメンにしたよ」）
fn tells_meal(text: &str) -> bool {
    has(text, &["朝は", "昼は", "夜は", "晩は"]) && has(text, &["にした", "済ませ", "すませ", "抜い", "ぬいた"])
}

/// 状況が動いたと言っているか（「結果出たよ」）。前に「まだ」と答えた質問を、もう一度聞いてよくなる
pub fn moved(text: &str) -> bool {
    has(text, &["出たよ", "出たんだ", "出た！", "決まった", "わかったよ", "発表された", "届いた"]) || text.trim_end_matches(['！', '!', '。']).ends_with("出た")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Feeling {
    Chagrin,
    Sad,
    Letdown,
    Angry,
    Anxious,
    Tired,
    Happy,
    Proud,
}

impl Feeling {
    pub fn label(self) -> &'static str {
        match self {
            Feeling::Chagrin => "悔しさ",
            Feeling::Sad => "悲しさ",
            Feeling::Letdown => "落胆",
            Feeling::Angry => "怒り",
            Feeling::Anxious => "不安",
            Feeling::Tired => "疲れ",
            Feeling::Happy => "喜び",
            Feeling::Proud => "達成感",
        }
    }
    /// 傷ついているかもしれない（結果を聞き直すと、こたえる）
    pub fn hurt(self) -> bool {
        matches!(self, Feeling::Chagrin | Feeling::Sad | Feeling::Letdown | Feeling::Angry)
    }
    pub fn heavy(self) -> bool {
        self.hurt() || matches!(self, Feeling::Anxious | Feeling::Tired)
    }
}

/// 使う人の気持ちの推測と、どのくらい確からしいか（0〜1）。確かな事実としては扱わない
pub fn feeling(text: &str) -> Option<(Feeling, f64)> {
    const SIGNS: &[(Feeling, f64, &[&str])] = &[
        (Feeling::Chagrin, 0.9, &["悔し", "くやし"]),
        (Feeling::Chagrin, 0.55, &["だったんだけどな", "たんだけどなあ", "たんだけどなぁ", "のになあ", "のになぁ", "はずだったのに", "惜しかった", "あと少しだった"]),
        (Feeling::Sad, 0.8, &["悲し", "かなし", "泣きそう", "泣いた", "寂し", "さみし", "つらい", "辛い"]),
        (Feeling::Letdown, 0.7, &["がっかり", "落ち込", "へこん", "へこむ", "凹", "ショック", "残念", "だめだった", "ダメだった", "報われな", "心折れ"]),
        (Feeling::Angry, 0.75, &["むかつ", "ムカつ", "腹立", "腹が立", "イライラ", "いらいら", "ふざけんな"]),
        (Feeling::Anxious, 0.7, &["不安", "心配", "緊張", "怖い", "こわい", "どうしよう"]),
        (Feeling::Tired, 0.7, &["疲れ", "つかれた", "しんど", "へとへと", "ヘトヘト", "眠い", "ねむい", "くたくた"]),
        (Feeling::Proud, 0.75, &["やりきった", "やり切った", "完成した", "達成", "やっとできた", "優勝した", "受賞した", "合格した", "受かった"]),
        (Feeling::Happy, 0.8, &["嬉し", "うれし", "最高", "楽しかった", "楽しい", "よっしゃ", "やったー", "やったぁ"]),
    ];
    let mut best: Option<(Feeling, f64)> = None;
    for clause in clauses(text).iter().filter(|c| !c.question) {
        let t = clause.text;
        for (kind, weight, signs) in SIGNS {
            let Some((at, sign)) = signs.iter().find_map(|s| t.find(s).map(|at| (at, *s))) else { continue };
            let after: String = t[at + sign.len()..].chars().take(5).collect();
            if has(&after, &["くない", "くはない", "くなかった", "じゃない", "てない"]) {
                continue;
            }
            // ほかの人の気持ち・人から聞いたことは、確からしさを下げる
            let own = if certain(t) && !t.contains("って言") { 1.0 } else { 0.4 };
            if best.is_none_or(|(_, w)| weight * own > w) {
                best = Some((*kind, weight * own));
            }
        }
    }
    best
}

/// 「昨日」「明日」などが、`told`（言った日）から見ていつか。書いていない・「この前」のように決まらないときは None
pub fn day(text: &str, told: NaiveDate) -> Option<NaiveDate> {
    const DAYS: &[(&str, i64)] = &[
        ("一昨日", -2), ("おととい", -2), ("明後日", 2), ("あさって", 2), ("昨日", -1), ("昨夜", -1), ("昨晩", -1), ("明日", 1), ("今日", 0),
        ("今朝", 0), ("さっき", 0),
    ];
    DAYS.iter().find(|(w, _)| text.contains(w)).and_then(|(_, n)| told.checked_add_signed(Duration::days(*n)))
}

/// 言うのが遅れると意味が変わることばがあるか（日をまたいだら言わない）
pub fn bound_to_today(text: &str) -> bool {
    has(text, &["今日", "昨日", "明日", "今朝", "今夜", "今晩", "昨夜", "おととい", "一昨日", "あさって", "明後日", "おはよ", "こんにちは", "こんばんは", "おやすみ", "おつかれ"])
}

/// すぐ言わないとおかしいことばがあるか
pub fn bound_to_now(text: &str) -> bool {
    has(text, &["さっき", "たった今", "いまさっき", "ちょうど今"])
}

/// NEMU. のことばの中の、「〜しようか？」の申し出（最後のもの）
pub fn offer(text: &str) -> Option<&str> {
    const ENDS: &[&str] = &["ようか", "ょうか", "こうか", "ろうか", "そうか", "もうか", "ぼうか", "おうか", "とうか", "のうか", "とくか"];
    // 「何をしようか？」は相談、「そうか？」はあいづち、「でしょうか」はただの質問
    const ASKING: &[&str] = &["何", "なに", "どう", "どっち", "どれ", "どこ", "いつ", "だろうか", "でしょうか"];
    let mut found = None;
    let mut from = 0;
    for (at, c) in text.char_indices().chain(std::iter::once((text.len(), '\n'))) {
        if !"。！？!?\n".contains(c) {
            continue;
        }
        let part = text[from..at].trim();
        from = at + c.len_utf8().min(text.len() - at);
        // 「そうか。」はあいづち。聞いているときと、言い切りでも「ようか」で終わるときだけ申し出にする
        let asks = matches!(c, '？' | '?') && ENDS.iter().any(|e| part.ends_with(e));
        if (asks || part.ends_with("ようか")) && part != "そうか" && !ASKING.iter().any(|a| part.contains(a)) {
            found = Some(part);
        }
    }
    found
}

/// 申し出を受けたと読める、短い返事（「頼む」「うん、お願い」）。断りは入れない
pub fn accepts(text: &str) -> bool {
    const NO: &[&str] = &["いらない", "要らない", "やめ", "いや", "大丈夫", "結構", "いいや", "ううん", "もういい", "別に", "それは", "ない", "しなくて", "自分", "無理", "まだ", "あとで", "後で", "？", "?"];
    const YES: &[&str] = &["頼む", "頼んだ", "頼み", "たのむ", "たのんだ", "お願い", "おねがい", "よろしく", "やって", "そうして", "うん", "はい", "いいね", "ぜひ"];
    text.trim().chars().count() <= 20 && YES.iter().any(|w| text.contains(w)) && !NO.iter().any(|w| text.contains(w))
}

/// 任せた作業が終わったか・どこまで進んだかを聞いている
pub fn asks_progress(text: &str) -> bool {
    const WORDS: &[&str] = &[
        "終わった", "終わって", "おわった", "おわって", "終わりそう", "できた？", "できた?", "できてる", "出来た？", "出来てる", "どうなった",
        "どうなって", "進み", "進んで", "進捗", "状況", "届いた", "届いて", "まだ？", "まだ?", "まだかな", "まだなの", "完了した",
    ];
    WORDS.iter().any(|w| text.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn k(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    #[test]
    fn finds_what_it_is_about() {
        assert_eq!(keys("そういえば昨日のハッカソン、結果どうだった？"), ["ハッカソン"]);
        assert_eq!(keys("大会は準優勝だった"), ["大会"]);
        assert_eq!(keys("全国大会の審査結果は２位"), ["全国大会"]);
        assert!(keys("うん、そうだね").is_empty());
    }

    #[test]
    fn wide_words_match_but_other_events_do_not() {
        assert!(related(&k(&["ハッカソン"]), &k(&["大会"])));
        assert!(related(&k(&["全国大会"]), &k(&["大会"])));
        assert!(!related(&k(&["テニス", "大会"]), &k(&["ハッカソン"])));
        assert!(!related(&k(&["大会"]), &k(&["テスト"])));
        assert!(!related(&[], &k(&["大会"])));
    }

    #[test]
    fn tells_what_is_asked() {
        for text in ["ハッカソンの結果どうだった", "ハッカソンの結果って出た", "昨日の大会、受賞できた"] {
            assert_eq!(aspect(text), Aspect::Outcome, "{text}");
        }
        assert_eq!(aspect("どんなところを評価されたの"), Aspect::Review);
        assert_eq!(aspect("今日やりたいことある"), Aspect::Plan);
    }

    #[test]
    fn reads_words_written_in_hiragana() {
        assert_eq!(keys("きのうのしけん、どうだった"), ["試験"]);
        assert_eq!(keys("てすとのけっか、出た"), ["テスト"]);
        assert_eq!(outcomes("じゅんゆうしょうだった"), ["準優勝"]);
        assert_eq!(aspect("てすとのけっか出た"), Aspect::Outcome);
        // ほかのことばの途中は読まない
        for text in ["これやばいと思う", "もっと食べたいかい", "行きたいかい"] {
            assert!(keys(text).iter().all(|k| k != "バイト" && k != "大会"), "{text}");
        }
    }

    #[test]
    fn longer_outcomes_win() {
        assert_eq!(outcomes("準優勝だった"), ["準優勝"]);
        assert_eq!(outcomes("結果は３位だった"), ["3位"]);
        assert!(outcomes("楽しかった").is_empty());
    }

    #[test]
    fn feelings_are_guesses() {
        assert_eq!(feeling("クオリティは間違いなくこれが1番だったんだけどなあ").unwrap().0, Feeling::Chagrin);
        assert!(feeling("悔しくないよ").is_none());
        assert!(feeling("悔しい？").is_none());
        assert!(feeling("友だちが悔しがってた").unwrap().1 < 0.5);
        assert!(feeling("お昼はラーメンにした").is_none());
    }

    #[test]
    fn relative_days_follow_the_day_it_was_said() {
        let told = NaiveDate::from_ymd_opt(2026, 3, 1).unwrap();
        assert_eq!(day("昨日の大会", told), NaiveDate::from_ymd_opt(2026, 2, 28));
        assert_eq!(day("この前の大会", told), None);
    }

    #[test]
    fn refusals() {
        assert_eq!(refusal("その話はもうしたくない"), Some(Refusal::Topic));
        assert_eq!(refusal("今はその話したくない"), Some(Refusal::Later));
        assert_eq!(refusal("ちょっとそっとしておいて"), Some(Refusal::Alone));
        assert_eq!(refusal("この話好きなんだよね"), None);
        assert_eq!(refusal("今日は勉強したくない"), None);
    }
}
