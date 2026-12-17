//! 使う人のことばを、記憶・人格の中核（`experience/`）が経験として受け取れる言い方にそろえる。
//! 推測で経験を作らないように、短い文がまるごと決まった言い方に当てはまるときだけ受け取る。
//! 当てはまらないことばは、ただの雑談として扱う（何も覚えない）。

/// 1 回の発言から受け取る経験の数の上限
const MAX: usize = 4;
/// これより長い文は、決まった言い方とは見なさない
const CLAUSE_CHARS: usize = 40;

/// 希望として受け取り、提案や手出しを控えることば（中核に渡す言い方）
const HOLD: [&str; 8] = [
    "勝手に進めないで",
    "今日は自分で",
    "今はいい",
    "今後も自分で",
    "少し距離を置きたい",
    "冗談はやめて",
    "対戦はしない",
    "威圧された",
];

/// （中核に渡す言い方, 使う人の言い方）。使う人の言い方は、文のおわりの記号を取ったものと比べる
const SAYINGS: &[(&str, &[&str])] = &[
    ("ありがとう", &["ありがとう", "ありがと", "ありがとね", "ありがとうね", "ありがとうございます", "助かった", "助かったよ", "助かる"]),
    ("すごい", &["すごい", "すごいね", "すごいじゃん", "さすが", "さすがだね", "えらい", "えらいね", "天才"]),
    ("やるね", &["やるね", "やるじゃん"]),
    ("おはよう", &["おはよう", "おはよ", "おはようございます"]),
    ("こんにちは", &["こんにちは"]),
    ("ただいま", &["ただいま"]),
    ("勝手に進めないで", &["勝手に進めないで", "勝手にやらないで", "勝手にしないで"]),
    ("約束を破った", &["約束を破った", "約束破ったよね"]),
    ("約束を守った", &["約束を守ってくれた", "約束守ってくれたね", "約束を守った"]),
    ("少し距離を置きたい", &["少し距離を置きたい", "ちょっと距離を置きたい"]),
    ("冗談はやめて", &["冗談はやめて", "冗談やめて"]),
    ("冗談歓迎", &["冗談歓迎", "冗談言っていいよ"]),
    ("対戦しよう", &["対戦しよう", "勝負しよう"]),
    ("対戦はしない", &["対戦はしない", "勝負はしない"]),
    ("希望を尊重した", &["気持ちをわかってくれてありがとう", "希望を尊重した"]),
    ("明日発表", &["明日発表", "明日は発表", "明日発表がある", "明日発表があるんだ", "明日発表なんだ", "明日発表だ"]),
    ("発表は中止", &["発表は中止", "発表は中止になった", "発表なくなった"]),
    ("テスト落ちた", &["テスト落ちた", "テストが落ちた", "またテスト落ちた"]),
    ("一緒に調べよう", &["一緒に調べよう", "一緒に調べて", "一緒に見て", "一緒にログ見て"]),
    ("二人で調べた。直ったね", &["二人で調べた。直ったね", "一緒に調べて直ったね", "一緒に調べたら直った"]),
    ("二人で調べた", &["二人で調べた", "一緒に確認した"]),
    ("直ったね", &["直ったね", "直った", "直ったよ"]),
    ("まだ未解決", &["まだ未解決", "まだ直らない", "まだ直ってない"]),
    ("自分で解決", &["自分で解決", "自分で解決した", "一人で解決した", "自分で直した"]),
    ("本当は一人でやりたかった", &["本当は一人でやりたかった"]),
    ("今日は自分で", &["今日は自分で", "今日は自分でやる", "今日は一人で", "今回は自分で", "今回は自分でやる"]),
    ("今はいい", &["今はいい", "今はいいや", "今は大丈夫"]),
    ("今後も自分で", &["今後も自分で", "今後は自分で進めたい", "これからは自分でやる"]),
    ("また誘って", &["また誘って", "また誘ってね"]),
];

/// 提案や手出しを控えてほしいということばか
pub fn holds(saying: &str) -> bool {
    HOLD.contains(&saying)
}

/// 発言から、経験として受け取ることばを取り出す。なければ空
pub fn read(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |s: String| {
        if out.len() < MAX && !out.contains(&s) {
            out.push(s);
        }
    };
    if let Some(said) = saying(text.trim()) {
        push(said.to_string());
        return out;
    }
    for (clause, question) in clauses(text) {
        if clause.is_empty() || clause.chars().count() > CLAUSE_CHARS {
            continue;
        }
        if question {
            if clause.ends_with("覚えてる") {
                push(format!("{clause}？"));
            }
            continue;
        }
        if let Some(said) = saying(clause) {
            push(said.to_string());
        } else if let Some(value) = remember(clause) {
            push(format!("覚えて：{value}"));
        } else if let Some(liking) = liking(clause) {
            push(liking);
        }
    }
    out
}

/// 記憶を探す手がかりのことば（漢字・カタカナ・英数字の続き、2 文字から）
pub fn terms(text: &str) -> Vec<String> {
    const COMMON: [&str; 12] = ["今日", "明日", "昨日", "自分", "本当", "一緒", "最近", "今回", "何時", "写真", "大丈夫", "NEMU"];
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
            let enough = word.chars().count() >= 2 && word.chars().count() <= 24;
            if enough && !COMMON.contains(&word.as_str()) && !out.contains(&word) && out.len() < 6 {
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

/// 文に分ける。（おわりの記号を取った文, 質問か）
fn clauses(text: &str) -> Vec<(&str, bool)> {
    let mut out = Vec::new();
    let mut start = 0;
    for (i, c) in text.char_indices() {
        if matches!(c, '。' | '！' | '!' | '？' | '?' | '\n') {
            out.push((tidy(&text[start..i]), matches!(c, '？' | '?')));
            start = i + c.len_utf8();
        }
    }
    out.push((tidy(&text[start..]), false));
    out
}

fn tidy(s: &str) -> &str {
    s.trim().trim_end_matches(['〜', '～', '…', '、', '.', '笑', 'w', 'ｗ', '♪', ' ', '　']).trim()
}

fn saying(s: &str) -> Option<&'static str> {
    let s = tidy(s.trim_end_matches(['。', '！', '!']));
    SAYINGS.iter().find(|(_, ways)| ways.contains(&s)).map(|(said, _)| *said)
}

/// 「〜を覚えておいて」「覚えておいて、〜」の「〜」
fn remember(s: &str) -> Option<&str> {
    for head in ["覚えておいて", "覚えといて", "覚えて"] {
        if let Some(rest) = s.strip_prefix(head) {
            let value = rest.strip_prefix(['：', ':', '、', ','])?.trim();
            return (!value.is_empty()).then_some(value);
        }
    }
    for tail in ["覚えておいてね", "覚えておいて", "覚えといて", "覚えてね", "覚えて"] {
        if let Some(rest) = s.strip_suffix(tail) {
            let value = ["ってことを", "ということを", "ってこと", "のことを", "って", "と", "を"]
                .iter()
                .find_map(|p| rest.trim_end_matches(['、', ' ']).strip_suffix(p))?
                .trim();
            // 「それを覚えて」のように、何のことか文だけでは分からないものは受け取らない
            let vague = ["それ", "これ", "あれ", "今の", "さっきの", "このこと"].contains(&value);
            return (value.chars().count() >= 2 && !vague).then_some(value);
        }
    }
    None
}

/// 「〜が好き」「〜が嫌い」を、中核の言い方（好き・苦手）にそろえる。何が好きかの確かめは中核がする
fn liking(s: &str) -> Option<String> {
    let mut t = s;
    for tail in ["なんだよね", "なんだよ", "なんだ", "なの", "だよね", "だよ", "だな", "です", "だ", "よ"] {
        if let Some(rest) = t.strip_suffix(tail) {
            t = rest;
            break;
        }
    }
    for (way, said) in [("大好き", "好き"), ("好き", "好き"), ("大嫌い", "苦手"), ("嫌い", "苦手"), ("苦手", "苦手")] {
        if let Some(object) = t.strip_suffix(way) {
            return (!object.is_empty()).then(|| format!("{object}{said}"));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whole_short_sayings_become_experiences() {
        assert_eq!(read("ありがとう！"), ["ありがとう"]);
        assert_eq!(read("助かったよ〜。明日発表があるんだ"), ["ありがとう", "明日発表"]);
        assert_eq!(read("プリンが大好きなんだ"), ["プリンが好き"]);
        assert_eq!(read("パクチーが嫌い"), ["パクチーが苦手"]);
        assert_eq!(read("誕生日は6月1日って覚えておいて"), ["覚えて：誕生日は6月1日"]);
        assert_eq!(read("覚えて：猫を飼っている"), ["覚えて：猫を飼っている"]);
        assert_eq!(read("紅茶のこと覚えてる？"), ["紅茶のこと覚えてる？"]);
    }

    #[test]
    fn ordinary_talk_is_not_an_experience() {
        for text in [
            "友だちにありがとうって言われた話なんだけど",
            "プリンは好き？",
            "それを覚えておいて",
            "すごい雨だね",
            "",
        ] {
            assert!(read(text).is_empty(), "{text}: {:?}", read(text));
        }
    }

    #[test]
    fn terms_are_content_words() {
        assert_eq!(terms("今日のおやつはプリンにしようかな、紅茶も"), ["プリン", "紅茶"]);
        assert!(terms("うん、そうだね").is_empty());
    }
}
