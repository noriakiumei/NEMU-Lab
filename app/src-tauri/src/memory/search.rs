//! `memory_search` の中身：記憶のファイルを小さなまとまり（chunk）に分けて、キーワードで探す。
//! OpenClaw は埋め込み（embedding）のプロバイダーがないとき、キーワード検索（SQLite FTS5 の BM25）だけを使う。
//! NEMU. は使う人のサブスクの CLI だけで動き、埋め込みの API キーを持たないので、キーワード検索だけにする。
//! - 点数は BM25 を `s / (1 + s)` で 0〜1 にする（OpenClaw の `bm25RankToScore` と同じ）
//! - 日本語は 2 文字ずつ（bigram）で引く。OpenClaw の trigram だと「好き」のような 2 文字の言葉で引けないため
//! - まとまりは、箇条書きは 1 行ずつ、ふつうの文は 4 行・280 文字まで（OpenClaw の日記の分け方。箇条書きは
//!   NEMU. の日記では 1 行が 1 つの出来事なので、まとめずに 1 行ずつにした）

use std::collections::{HashMap, HashSet};

/// 1 回に返す数（OpenClaw の `maxResults` と同じ）
pub const MAX_RESULTS: usize = 6;
const MAX_CHUNK_LINES: usize = 4;
const MAX_SNIPPET_CHARS: usize = 280;
const MIN_SNIPPET_CHARS: usize = 3;

/// 記憶のまとまり 1 つ
#[derive(Debug, Clone, PartialEq)]
pub struct Chunk {
    /// ファイル（`MEMORY.md`・`memory/2026-12-08.md`）
    pub path: String,
    /// 何行目から何行目か（1 から数える）
    pub start: usize,
    pub end: usize,
    /// 中身（「- 」や時刻を取ったもの）
    pub snippet: String,
}

/// ファイルの中身を、まとまりに分ける。見出し・空の行・`<!-- -->` で区切る
pub fn chunks(path: &str, content: &str) -> Vec<Chunk> {
    let mut out = Vec::new();
    let mut lines: Vec<String> = Vec::new();
    let mut start = 0;
    let mut end = 0;
    let mut list = false;
    let flush = |lines: &mut Vec<String>, start: usize, end: usize, out: &mut Vec<Chunk>| {
        if lines.is_empty() {
            return;
        }
        let snippet = lines.join(" ");
        if snippet.chars().count() >= MIN_SNIPPET_CHARS {
            out.push(Chunk { path: path.to_string(), start, end, snippet });
        }
        lines.clear();
    };
    for (i, raw) in content.lines().enumerate() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("<!--") {
            flush(&mut lines, start, end, &mut out);
            continue;
        }
        let is_list = trimmed.starts_with("- ") || trimmed.starts_with("* ") || trimmed.starts_with("+ ");
        let text = super::files::display_text(trimmed);
        if text.is_empty() {
            flush(&mut lines, start, end, &mut out);
            continue;
        }
        let longer = lines.iter().map(|l| l.chars().count() + 1).sum::<usize>() + text.chars().count();
        if !lines.is_empty() && (is_list || list || lines.len() >= MAX_CHUNK_LINES || longer > MAX_SNIPPET_CHARS) {
            flush(&mut lines, start, end, &mut out);
        }
        if lines.is_empty() {
            start = i + 1;
            list = is_list;
        }
        lines.push(clip_chars(&text, MAX_SNIPPET_CHARS));
        end = i + 1;
    }
    flush(&mut lines, start, end, &mut out);
    out
}

/// 見つかったまとまりと点数（0〜1）
#[derive(Debug, Clone)]
pub struct Hit {
    pub chunk: Chunk,
    pub score: f64,
}

/// `query` に合うまとまりを、点数の高い順に `max` 個まで
///
/// `fuzzy` なら、ひらがなとカタカナ・全角と半角を区別しない（改善の切り替え）
pub fn search(chunks: &[Chunk], query: &str, max: usize, fuzzy: bool) -> Vec<Hit> {
    let tokens = |text: &str| if fuzzy { tokens(&fold(text)) } else { tokens(text) };
    let query: HashSet<String> = tokens(query).into_iter().collect();
    if query.is_empty() || chunks.is_empty() {
        return Vec::new();
    }
    let docs: Vec<Vec<String>> = chunks.iter().map(|c| tokens(&c.snippet)).collect();
    let n = docs.len() as f64;
    let avg = docs.iter().map(Vec::len).sum::<usize>() as f64 / n;
    let mut df: HashMap<&str, usize> = HashMap::new();
    for doc in &docs {
        let seen: HashSet<&str> = doc.iter().map(String::as_str).collect();
        for t in seen {
            if query.contains(t) {
                *df.entry(t).or_default() += 1;
            }
        }
    }
    const K1: f64 = 1.2;
    const B: f64 = 0.75;
    let mut hits: Vec<Hit> = Vec::new();
    for (chunk, doc) in chunks.iter().zip(&docs) {
        let mut tf: HashMap<&str, usize> = HashMap::new();
        for t in doc {
            if query.contains(t.as_str()) {
                *tf.entry(t.as_str()).or_default() += 1;
            }
        }
        let len = doc.len() as f64;
        let bm25: f64 = tf
            .iter()
            .map(|(t, &f)| {
                let d = df.get(t).copied().unwrap_or(0) as f64;
                let idf = (1.0 + (n - d + 0.5) / (d + 0.5)).ln();
                let f = f as f64;
                idf * f * (K1 + 1.0) / (f + K1 * (1.0 - B + B * len / avg.max(1.0)))
            })
            .sum();
        if bm25 > 0.0 {
            hits.push(Hit { chunk: chunk.clone(), score: bm25 / (1.0 + bm25) });
        }
    }
    hits.sort_by(|a, b| b.score.total_cmp(&a.score).then(b.chunk.path.cmp(&a.chunk.path)).then(a.chunk.start.cmp(&b.chunk.start)));
    hits.truncate(max);
    hits
}

/// 引くための言葉：英数字は小文字の単語、日本語（かな・漢字）は 2 文字ずつ（1 文字だけならその 1 文字）
pub fn tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut word = String::new();
    let mut cjk: Vec<char> = Vec::new();
    let flush_cjk = |cjk: &mut Vec<char>, out: &mut Vec<String>| {
        match cjk.len() {
            0 => {}
            1 => out.push(cjk[0].to_string()),
            _ => out.extend(cjk.windows(2).map(|w| w.iter().collect::<String>())),
        }
        cjk.clear();
    };
    for c in text.chars() {
        if is_cjk(c) {
            if !word.is_empty() {
                out.push(std::mem::take(&mut word));
            }
            cjk.push(c);
        } else if c.is_alphanumeric() || c == '_' {
            flush_cjk(&mut cjk, &mut out);
            word.extend(c.to_lowercase());
        } else {
            flush_cjk(&mut cjk, &mut out);
            if !word.is_empty() {
                out.push(std::mem::take(&mut word));
            }
        }
    }
    flush_cjk(&mut cjk, &mut out);
    if !word.is_empty() {
        out.push(word);
    }
    out
}

/// カタカナをひらがなに、全角の英数字と半角のカタカナを、ふつうの幅にそろえる
fn fold(text: &str) -> String {
    /// 半角の「ｦ」（U+FF66）から「ﾝ」（U+FF9D）までに合うひらがな
    const HALF: &str = "をぁぃぅぇぉゃゅょっーあいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわん";
    let shift = |c: char, by: i32| char::from_u32((c as i32 + by) as u32).unwrap_or(c);
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\u{ff01}'..='\u{ff5e}' => out.push(shift(c, -0xfee0)),
            '\u{30a1}'..='\u{30f6}' => out.push(shift(c, -0x60)),
            '\u{ff66}'..='\u{ff9d}' => out.push(HALF.chars().nth(c as usize - 0xff66).unwrap_or(c)),
            // 半角の濁点・半濁点は、前の文字と合わせる（か → が、は → ぱ）
            '\u{ff9e}' | '\u{ff9f}' => match (out.pop(), c) {
                (Some('う'), '\u{ff9e}') => out.push('ゔ'),
                (Some(b), '\u{ff9e}') if "かきくけこさしすせそたちつてとはひふへほ".contains(b) => out.push(shift(b, 1)),
                (Some(b), '\u{ff9f}') if "はひふへほ".contains(b) => out.push(shift(b, 2)),
                (before, _) => out.extend(before),
            },
            _ => out.push(c),
        }
    }
    out
}

/// ひらがな・カタカナ・漢字（と長音「ー」）
pub fn is_cjk(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}' | '\u{ff66}'..='\u{ff9f}')
}

fn clip_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut out: String = text.chars().take(max).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_lists_by_line_and_paragraphs_by_four() {
        let text = "# 2026-12-08\n\n- 10:00 プリンを買った\n- 11:00 発表の練習\n\n一行目\n二行目\n三行目\n四行目\n五行目\n<!-- x -->\n- a\n";
        let c = chunks("memory/2026-12-08.md", text);
        assert_eq!(c[0].snippet, "プリンを買った");
        assert_eq!((c[0].start, c[0].end), (3, 3));
        assert_eq!(c[1].snippet, "発表の練習");
        assert_eq!(c[2].snippet, "一行目 二行目 三行目 四行目");
        assert_eq!((c[2].start, c[2].end), (6, 9));
        assert_eq!(c[3].snippet, "五行目");
        // 短すぎるものは入れない
        assert_eq!(c.len(), 4);
    }

    #[test]
    fn finds_japanese_words_of_two_letters() {
        let c = chunks("MEMORY.md", "- プリンが好き\n- 名前はこうのすけ\n- TypeScript をよく使う\n");
        let hits = search(&c, "好きなおやつ", MAX_RESULTS, false);
        assert_eq!(hits[0].chunk.snippet, "プリンが好き");
        assert!(hits[0].score > 0.0 && hits[0].score < 1.0);
        let hits = search(&c, "typescript", MAX_RESULTS, false);
        assert_eq!(hits.len(), 1);
        assert!(search(&c, "ゼリー", MAX_RESULTS, false).is_empty());
        assert!(search(&c, "   ", MAX_RESULTS, false).is_empty());
    }

    #[test]
    fn fuzzy_ignores_kana_and_width() {
        let c = chunks("MEMORY.md", "- プリンが好き\n- ギターを買った\n- ＡＰＩ の勉強をしている\n");
        for (query, found) in [("ぷりん", "プリンが好き"), ("ﾌﾟﾘﾝ", "プリンが好き"), ("ぎたー", "ギターを買った"), ("api", "ＡＰＩ の勉強をしている")] {
            assert!(search(&c, query, MAX_RESULTS, false).is_empty(), "{query}");
            assert_eq!(search(&c, query, MAX_RESULTS, true)[0].chunk.snippet, found, "{query}");
        }
        assert!(search(&c, "ゼリー", MAX_RESULTS, true).is_empty());
        assert_eq!(fold("ｶﾞｷﾞｸﾞ ｳﾞ ﾊﾞﾊﾟ ﾜｦﾝ ｯｬ ﾞ"), "がぎぐ ゔ ばぱ わをん っゃ ");
    }

    #[test]
    fn tokens_mix_words_and_bigrams() {
        assert_eq!(tokens("Rust で 好き"), vec!["rust", "で", "好き"]);
        assert_eq!(tokens("プリン2個"), vec!["プリ", "リン", "2", "個"]);
    }
}
