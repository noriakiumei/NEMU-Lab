//! 日本語の候補を原文で照合する。索引のかな統一と、語の境界判定は分ける。
use unicode_normalization::UnicodeNormalization;

fn fold_kana(c: char) -> char {
    match c {
        'ぁ'..='ゖ' => char::from_u32(c as u32 + 96).unwrap_or(c),
        _ => c,
    }
}
pub(crate) fn norm(s: &str) -> String {
    s.nfkc()
        .flat_map(char::to_lowercase)
        .map(fold_kana)
        .collect()
}
fn kata(c: char) -> bool {
    matches!(c, 'ァ'..='ヺ' | 'ー')
}
fn hira(c: char) -> bool {
    matches!(c, 'ぁ'..='ゖ')
}
fn particle(c: char) -> bool {
    matches!(
        c,
        'は' | 'が'
            | 'の'
            | 'と'
            | 'に'
            | 'も'
            | 'を'
            | 'へ'
            | 'や'
            | 'で'
            | 'か'
            | 'ね'
            | 'よ'
            | 'な'
            | 'だ'
            | 'し'
            | 'ら'
            | 'ず'
    )
}

// カタカナ列の途中を無条件に分割しない。周囲が自立した構成語なら複合語内も許可。
// 否定する商品名の一覧にはしない。探索は最大3構成語、32文字まで。
const PARTS: &[&str] = &[
    "チョコレート",
    "チョコ",
    "カスタード",
    "ミルク",
    "マンゴー",
    "バニラ",
    "コーヒー",
    "キャラメル",
    "フルーツ",
    "イチゴ",
    "バナナ",
    "カラメル",
    "スイーツ",
    "デザート",
    "クリーム",
    "コンビニ",
    "プリン",
    "クッキー",
    "ケーキ",
    "ショート",
    "パン",
    "チーズ",
    "ホット",
    "アイス",
    "ラテ",
    "カフェ",
    "アラモード",
    "パフェ",
    "タルト",
    "カップ",
    "ゼリー",
    "ソフト",
    "ドリンク",
    "サンド",
    "ロール",
    "アプリ",
    "ゲーム",
    "バグ",
    "ログ",
    "テスト",
    "デバッグ",
    "コード",
    "データ",
    "システム",
    "ソース",
    "サーバー",
    "サーバ",
    "エラー",
    "アクセス",
    "ファイル",
    "メモリ",
    "イベント",
    "ユニット",
    "フロント",
    "ビルド",
    "ツール",
    "キット",
    "ケース",
    "ドライバ",
    "モード",
    "メッセージ",
    "センター",
    "プレイ",
    "プレイリスト",
    "チャット",
    "レポート",
    "コンソール",
    "ネットワーク",
    "インスタント",
    "ストロベリー",
    "ティー",
    "チョコレートソース",
    "ドーナツ",
    "トッピング",
    "サンデー",
    "ボトル",
    "バックエンド",
    "エンド",
    "ライブラリ",
    "リリース",
    "タイム",
    "アウト",
    "プレイヤー",
    "オンライン",
    "スマホ",
    "パソコン",
    "ブラウザ",
    "マウス",
    "キーボード",
    "ボタン",
];
fn components(s: &str, depth: u8) -> bool {
    if s.is_empty() {
        return true;
    }
    if depth == 0 || s.len() > 96 {
        return false;
    }
    PARTS.iter().any(|part| {
        s.strip_prefix(*part)
            .is_some_and(|rest| components(rest, depth - 1))
    })
}
fn left_ok(s: &str, first: char) -> bool {
    let Some(prev) = s.chars().next_back() else {
        return true;
    };
    if kata(prev) && kata(first) {
        let span = s.rsplit(|c| !kata(c)).next().unwrap_or("");
        return components(span, 3);
    }
    if hira(first) && hira(prev) {
        return particle(prev);
    }
    true
}
fn right_ok(s: &str, last: char) -> bool {
    let Some(next) = s.chars().next() else {
        return true;
    };
    if kata(last) && kata(next) {
        let span = s.split(|c| !kata(c)).next().unwrap_or("");
        return components(span, 3);
    }
    if hira(last) && hira(next) {
        return particle(next) || s.starts_with("です") || s.starts_with("から");
    }
    true
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Relation {
    Literal,
    Equivalent,
    Related,
}
pub(crate) struct Term {
    pub text: String,
    pub relation: Relation,
    kana_word: bool,
    // かなの連続区間に助詞を含む質問は、かな統一前の綴りでも確かめる。
    mixed: Option<String>,
}
impl Term {
    fn new(word: &str, relation: Relation) -> Self {
        let source: String = word.nfkc().flat_map(char::to_lowercase).collect();
        let text: String = source.chars().map(fold_kana).collect();
        let kana_word = !text.is_empty() && text.chars().all(kata);
        let mixed =
            (kana_word && source.chars().any(hira) && source.chars().any(kata)).then_some(source);
        Self {
            text,
            relation,
            kana_word,
            mixed,
        }
    }
    /// ひらがなとカタカナを併記した文を「単語」として連結しない。
    /// 同じ行で別の位置に正しい出現がある場合はその出現を保持。
    pub fn match_text(&self, raw: &str) -> Option<String> {
        if !self.kana_word {
            let text = norm(raw);
            return text.contains(self.text.as_str()).then_some(text);
        }
        // NFKCと小文字化を終えてから対応付ける。fold_kanaだけはUTF-8のバイト長が不変。
        let source: String = raw.nfkc().flat_map(char::to_lowercase).collect();
        let mut text: String = source.chars().map(fold_kana).collect();
        let mut skip = Vec::new();
        let mut matched = false;
        for (i, word) in text.match_indices(self.text.as_str()) {
            let end = i + word.len();
            let surface = &source[i..end];
            let uniform = match self.mixed.as_deref() {
                Some(s) => s == surface,
                None => surface.chars().all(kata) || surface.chars().all(hira),
            };
            if uniform
                && left_ok(&source[..i], surface.chars().next()?)
                && right_ok(&source[end..], surface.chars().next_back()?)
            {
                matched = true;
            } else {
                skip.push(i..end);
            }
        }
        if !matched {
            return None;
        }
        for range in skip.into_iter().rev() {
            text.replace_range(range, " ");
        }
        Some(text)
    }
}
pub(crate) fn variants(query: &str) -> Vec<Term> {
    use Relation::*;
    let first = Term::new(query.trim(), Literal);
    // 同義語は双方向。上位語の展開・時間を伴う言い換えは片方向で、好みの根拠にしない。
    let alternatives: &[(&str, Relation)] = match first.text.as_str() {
        "オヤツ" => &[
            ("お八つ", Equivalent),
            ("プリン", Related),
            ("ケーキ", Related),
            ("クッキー", Related),
            ("アイスクリーム", Related),
        ],
        "徹夜" => &[("朝まで作業", Equivalent), ("朝まで開発", Equivalent)],
        "バグ" => &[("不具合", Equivalent)],
        "不具合" => &[("バグ", Equivalent)],
        "オ菓子" => &[
            ("プリン", Related),
            ("クッキー", Related),
            ("ケーキ", Related),
        ],
        _ => &[],
    };
    let mut result = Vec::with_capacity(1 + alternatives.len());
    result.push(first);
    result.extend(
        alternatives
            .iter()
            .map(|(word, kind)| Term::new(word, *kind)),
    );
    result
}
