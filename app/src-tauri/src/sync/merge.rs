//! 2 台で同じ Markdown（日記・長期記憶・出来事ログ）を書いたときに、行ごとに混ぜる。
//! 前にそろえた中身（base）があれば 3-way merge（diffy）。同じ所を両方で直していて混ぜられないときは、
//! 向こうの中身に、こっちで足した行を後ろへ足す（足した行は消さない。消した行は、向こうで消したものだけ消える）

use std::collections::HashSet;

/// `base`（前にそろえた中身）から、こっち（`ours`）と向こう（`theirs`）がそれぞれ変えたものを混ぜる
pub fn merge_text(base: &str, ours: &str, theirs: &str) -> String {
    match diffy::merge(base, ours, theirs) {
        Ok(merged) => merged,
        Err(_) => union(base, ours, theirs),
    }
}

/// 向こうの中身 ＋ こっちで足した行（向こうにも base にもない行）
fn union(base: &str, ours: &str, theirs: &str) -> String {
    let base_lines: HashSet<&str> = base.lines().collect();
    let their_lines: HashSet<&str> = theirs.lines().collect();
    let mut out: Vec<&str> = theirs.lines().collect();
    for line in ours.lines() {
        if !their_lines.contains(line) && !base_lines.contains(line) {
            out.push(line);
        }
    }
    let mut text = out.join("\n");
    if !text.is_empty() && (theirs.ends_with('\n') || ours.ends_with('\n')) {
        text.push('\n');
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_appended_to_the_diary() {
        let base = "# 12/11\n- 10:00 起きた\n";
        let ours = "# 12/11\n- 10:00 起きた\n- 12:00 ノートで昼ごはん\n";
        let theirs = "# 12/11\n- 10:00 起きた\n- 11:00 デスクトップでゲーム\n";
        let merged = merge_text(base, ours, theirs);
        assert!(merged.contains("- 11:00 デスクトップでゲーム\n"), "{merged}");
        assert!(merged.contains("- 12:00 ノートで昼ごはん\n"), "{merged}");
        assert!(merged.starts_with("# 12/11\n- 10:00 起きた\n"));
    }

    #[test]
    fn a_line_forgotten_on_one_pc_stays_forgotten() {
        let base = "- 好き：ラーメン\n- 秘密：A\n- 犬を飼っている\n";
        let ours = "- 好き：ラーメン\n- 犬を飼っている\n";
        let theirs = "- 好き：ラーメン\n- 秘密：A\n- 犬を飼っている\n- 猫も飼った\n";
        let merged = merge_text(base, ours, theirs);
        assert!(!merged.contains("秘密"), "{merged}");
        assert!(merged.contains("猫も飼った"));
    }

    #[test]
    fn two_pcs_that_never_synced_keep_both() {
        // はじめてつないだ 2 台目：base がない
        let ours = "# 長期記憶\n- ノートで覚えたこと\n";
        let theirs = "# 長期記憶\n- デスクトップで覚えたこと\n";
        let merged = merge_text("", ours, theirs);
        assert_eq!(merged, "# 長期記憶\n- デスクトップで覚えたこと\n- ノートで覚えたこと\n");
    }

    #[test]
    fn same_line_edited_on_both_keeps_both_versions() {
        let base = "- 呼び名：こうのすけ\n";
        let ours = "- 呼び名：こうちゃん\n";
        let theirs = "- 呼び名：こうのすけ様\n";
        let merged = merge_text(base, ours, theirs);
        assert_eq!(merged, "- 呼び名：こうのすけ様\n- 呼び名：こうちゃん\n");
    }
}
