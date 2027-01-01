//! 黒板：問題の解説のときに、返事の中の ```board の囲みに図・グラフの命令を書いてもらい、チャットの画面が黒板として描く
//! （`app/src/board-script.ts` が読み、`app/src/board.ts` が描く）。命令を足す・変えるときは、`GUIDE` と両方を合わせる。
//! 命令そのものは読む文ではないので、声・吹き出し・通知・日記には出さない（ここの `spoken`・`outline`）。

/// 黒板の始まりの行
const OPEN: &str = "```board";
/// 黒板の終わりの行
const CLOSE: &str = "```";

/// 頭脳への、黒板の使い方。どちらのキャラにも渡す
pub const GUIDE: &str = r#"
## 黒板
問題の解き方や、図があると分かりやすいこと（数学・理科・グラフ・図形・しくみ・流れ）を解説するときは、黒板に図を描いて授業のように教える。雑談や、ことばだけで足りる答えには使わない。
返事の中に ```board の囲みを書くと、画面に黒板が出て、書いた順に描かれる。1 行に命令を 1 つ書く。座標は数学と同じで、右が +x、上が +y。
- title 題名
- axes x最小 x最大 y最小 y最大 "横の名前" "縦の名前"：座標軸を描く（グラフのとき）。軸のいらない図形は area x最小 x最大 y最小 y最大 で範囲だけ決める。どちらかを最初に書く
- plot 式：y = 式 のグラフ。x・pi・e・+ - * / ^・sin cos tan sqrt abs exp log（自然対数）log10 が使える。範囲は後ろに from 0 to 3
- point x y "名前" ／ line x1 y1 x2 y2 … "名前" ／ arrow x1 y1 x2 y2 "名前" ／ polygon x1 y1 x2 y2 x3 y3 … fill "名前" ／ circle 中心x 中心y 半径 "名前"
- angle 頂点x 頂点y ax ay bx by "名前"：頂点から a と b へ向かう 2 辺のあいだの角の印（直角は四角の印になる）
- box 中心x 中心y 幅 高さ "ことば"：四角の中にことば（流れの図は box を arrow でつなぐ）／ text x y "ことば"
- bar 値 "名前"：棒グラフの棒を左から 1 本ずつ（axes はいらない）
- step 説明：ここから次の段。使う人は 1 段ずつ見られる。その段で描くものを、すぐ下に書く
- write 式やことば：図の下の板書
図形の命令の後ろには、色（white yellow pink blue green）と dashed（点線）を付けられる。図の中の名前は短くし、TeX は使わない。step と write では $…$ の TeX が使える。
例：
```board
title 直角三角形の斜辺
area -1 5 -1 4
polygon 0 0 4 0 0 3
angle 0 0 4 0 0 3
step 分かっている 2 辺は 3 と 4
line 0 0 4 0 yellow "4"
line 0 3 0 0 yellow "3"
step 三平方の定理で $3^2 + 4^2 = 25$、だから斜辺は $5$
line 0 3 4 0 pink "5"
```
描く前に、座標と計算が正しいかを確かめる。1 枚には 1 つの話だけを描き、段は 2〜5 つくらいにする。黒板の中身は声で読み上げないので、大事なことは黒板の外の文でも、いつもの口調で短く言う。問題を解いてと頼まれたのではなく教えてほしいときは、答えだけで終わらせず、考え方の順に見せる。"#;

enum Part<'a> {
    Text(&'a str),
    Board(&'a str),
}

/// コードの囲みの始まりの行なら、その印（``` か ~~~ の並び）
fn code_mark(line: &str) -> Option<&str> {
    let first = line.chars().next().filter(|c| matches!(c, '`' | '~'))?;
    let mark = &line[..line.len() - line.trim_start_matches(first).len()];
    (mark.len() >= 3 && !(first == '`' && line[mark.len()..].contains('`'))).then_some(mark)
}

/// 返事を、黒板とそれ以外に分ける（画面の `splitBoards` と同じ分け方）。終わりの行がまだない黒板は、最後まで黒板。
/// ほかのコードの囲みの中にある黒板の書き方は、黒板にしない
fn parts(text: &str) -> Vec<Part<'_>> {
    let mut parts = Vec::new();
    let (mut start, mut at, mut inside) = (0, 0, false);
    let mut code: Option<&str> = None;
    for line in text.split_inclusive('\n') {
        let next = at + line.len();
        let word = line.trim();
        if let Some(mark) = code {
            if word.starts_with(mark) && word.trim_start_matches(&mark[..1]).is_empty() {
                code = None;
            }
        } else if !inside && word == OPEN && line.ends_with('\n') {
            parts.push(Part::Text(&text[start..at]));
            (start, inside) = (next, true);
        } else if inside {
            if word == CLOSE {
                parts.push(Part::Board(&text[start..at]));
                (start, inside) = (next, false);
            }
        } else {
            code = code_mark(word);
        }
        at = next;
    }
    parts.push(if inside { Part::Board(&text[start..]) } else { Part::Text(&text[start..]) });
    parts
}

/// 声に出すところ（黒板の外の文）だけにする。`partial`（まだ届いている途中）なら、黒板の始まりになるかもしれない
/// 書きかけの行を待つ。そこまでの答えは、続きが届いても変わらない（後ろに伸びるだけ）
pub fn spoken(text: &str, partial: bool) -> String {
    let mut out: String = parts(text).iter().map(|p| if let Part::Text(t) = p { *t } else { "" }).collect();
    if partial {
        let line = out.rfind('\n').map_or(0, |i| i + 1);
        let tail = out[line..].trim();
        if text.ends_with(&out[line..]) && (OPEN.starts_with(tail) || tail == OPEN) {
            out.truncate(line);
        }
    }
    out
}

/// 黒板を「（黒板：題名）」の印に替える（吹き出し・通知・日記・ほかの子に伝える文）
pub fn outline(text: &str) -> String {
    parts(text)
        .iter()
        .map(|p| match p {
            Part::Text(t) => t.to_string(),
            Part::Board(b) => {
                let title = b.lines().find_map(|l| l.trim().strip_prefix("title ")).map(str::trim).unwrap_or("");
                if title.is_empty() { "（黒板）\n".to_string() } else { format!("（黒板：{title}）\n") }
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPLY: &str = "図で見よ。\n```board\ntitle 円\ncircle 0 0 1\n```\nわかった？";

    #[test]
    fn board_is_not_read_aloud() {
        assert_eq!(spoken(REPLY, false), "図で見よ。\nわかった？");
        assert_eq!(spoken("```board\npoint 1 2", false), "");
        // 黒板でないコードは、そのまま
        for code in ["見て\n```js\nboard\n```\n", "````md\n```board\ntitle a\n```\n````\nこう書く", "~~~\n```board\n~~~\n"] {
            assert_eq!(spoken(code, false), code);
            assert_eq!(outline(code), code);
        }
    }

    /// 途中の文が、あとで取り消されない（声のワーカーには、伸びた分だけを送る）
    #[test]
    fn streamed_speech_only_grows() {
        for text in [REPLY, "`a` だよ\n```js\nx\n```\nおわり", "```board\r\ntitle a\r\n```\r\nうん", "````md\n```board\ntitle a\n```\n````\nこう"] {
            let whole = spoken(text, false);
            let mut before = String::new();
            for end in (0..=text.len()).filter(|&i| text.is_char_boundary(i)) {
                let now = spoken(&text[..end], true);
                assert!(now.starts_with(&before), "{before:?} → {now:?}");
                assert!(whole.starts_with(&now), "{now:?} は {whole:?} の途中でない");
                before = now;
            }
        }
    }

    #[test]
    fn outline_names_the_board() {
        assert_eq!(outline(REPLY), "図で見よ。\n（黒板：円）\nわかった？");
        assert_eq!(outline("```board\npoint 1 2\n```"), "（黒板）\n");
        assert_eq!(outline("ふつうの返事"), "ふつうの返事");
    }

    /// 説明の例が、囲みとして読める
    #[test]
    fn guide_example_is_a_board() {
        assert!(outline(GUIDE).contains("（黒板：直角三角形の斜辺）"));
    }
}
