//! チャットの部屋（#435）：ネムとの個チャ、ネルカとの個チャ、使う人・ネム・ネルカのグループの 3 つ。
//!
//! ネムとネルカは、それぞれ自分の頭脳（CLI）と記憶で話す（`memory::Owner`）。個チャとグループで同じ頭脳を使い続けるので、
//! ネムは個チャで聞いたことをグループでも覚えている（ただし、グループで言っていいかは本人が決める）。
//! 部屋が替わるときは、頭脳に「ここから◯◯」と知らせる（`switch_note`）。
//!
//! グループで、だれがどう答えるか：
//! 1. 最初に答えるのは、呼ばれたほう（文の頭の名前 → 1 人だけ名前が出たらその子）。呼ばれていなければ、話の中身で選び
//!    （学校・家事はネルカ、ゲーム・ネット・プログラムはネム）、それでも決まらなければ、前に最初に答えなかったほう（`first_speaker`）
//! 2. 最初の子は必ず答える。そのあと、もう 1 人が読んで、言いたいことがあれば言う（なければ `PASS`）。
//!    言ったら最初の子が返し、話の流れで必要なだけ交互に続ける（どちらかが `PASS` したら終わり）。
//!    1 回の話しかけで、多くて `GROUP_LINES` 回まで（掛け合いが止まらなくならないように、#508）
//! 3. 作業や道具が要る頼みは、最初に答えた子が引き受ける（2 人で同じ作業を始めない）

use serde::{Deserialize, Serialize};

use crate::memory::Owner;

/// 1 回の話しかけで、グループで返事をする回数の上限（最初の子・もう 1 人・… と交互に。こうのすけ「必要に応じて長くなってもいい」#508）
pub const GROUP_LINES: usize = 6;
/// 掛け合いがこの回数を越えたら、「そろそろ区切る」ように頼む
const GROUP_LONG: usize = 3;
/// LINE のように続けて送る発言の数の上限（`split_burst`）
const BURST_MAX: usize = 3;
/// 続けて送る発言 1 つの長さの上限（文字）。これより長い文は分けない
const BURST_CHARS: usize = 60;
/// 頭脳を起動し直したとき（新しい会話のはじめ）に渡す、グループの最近のやりとりの数
pub const GROUP_CONTEXT: usize = 12;
/// 「言うことがない」ときの答え
pub const PASS: &str = "PASS";

/// チャットの部屋。画面（`app/src/chat.ts`）とは "nemu"・"nelka"・"group" でやりとりする
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Room {
    /// ネムとの個チャ
    Nemu,
    /// ネルカとの個チャ
    Nelka,
    /// 使う人・ネム・ネルカのグループ
    Group,
}

impl Room {
    /// `owner` との個チャ
    pub fn with(owner: Owner) -> Room {
        match owner {
            Owner::Nemu => Room::Nemu,
            Owner::Nelka => Room::Nelka,
        }
    }

    /// 個チャの相手。グループなら None
    pub fn partner(self) -> Option<Owner> {
        match self {
            Room::Nemu => Some(Owner::Nemu),
            Room::Nelka => Some(Owner::Nelka),
            Room::Group => None,
        }
    }
}

/// 任せた作業の結果を返す先：頼んだ会話（頭脳を起動するたびに替わる番号）と部屋
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Origin {
    pub conversation: u64,
    pub room: Room,
    /// どの話しかけで頼まれたか（`diary::secret`。内緒の話なら、結果の知らせも残さない）
    pub asked: u64,
}

/// 画面に渡す、話した子の id（`app/src/characters/list.json` の id と同じ）
pub fn speaker_id(owner: Owner) -> &'static str {
    match owner {
        Owner::Nemu => "nemu",
        Owner::Nelka => "nelka",
    }
}

/// グループの 1 行を言った人。None は使う人
pub type Speaker = Option<Owner>;

fn speaker_name(speaker: Speaker) -> &'static str {
    speaker.map_or("使う人", Owner::name)
}

/// 名前の呼び方（ひらがな・ローマ字・あだ名もふくむ）
fn names(owner: Owner) -> &'static [&'static str] {
    match owner {
        Owner::Nemu => &["ネム", "ねむ", "nemu", "NEMU"],
        Owner::Nelka => &["ネルカ", "ねるか", "nelka", "NELKA", "お兄", "おにい", "兄貴", "にいに"],
    }
}

/// 話の中身で、先に答えたがりそうな子を選ぶための言葉
fn topics(owner: Owner) -> &'static [&'static str] {
    match owner {
        Owner::Nemu => &[
            "ゲーム", "ガチャ", "ソシャゲ", "課金", "ショート", "YouTube", "動画", "アニメ", "配信", "レスバ", "X で", "ツイート",
            "プログラム", "コード", "バグ", "開発", "アプリ", "PC", "パソコン", "Uber", "ウーバー", "すやすやタイマー",
        ],
        Owner::Nelka => &[
            "学校", "授業", "勉強", "宿題", "テスト", "試験", "部活", "先生", "家事", "料理", "ごはん", "ご飯", "夕飯", "掃除", "洗濯",
            "買い物", "スーパー", "早起き", "起こして",
        ],
    }
}

/// 文の中で、いちばん前に出てくる名前の位置
fn first_mention(text: &str, owner: Owner) -> Option<usize> {
    names(owner).iter().filter_map(|n| text.find(n)).min()
}

/// グループで最初に答える子。`last` は前に最初に答えた子
pub fn first_speaker(text: &str, last: Speaker) -> Owner {
    let text = text.trim();
    let head = text.trim_start_matches(['@', '＠']);
    // 文の頭で呼ばれた子（「ネルカ、〜」「@ネム 〜」）
    for owner in Owner::ALL {
        if names(owner).iter().any(|n| head.starts_with(n)) {
            return owner;
        }
    }
    // 1 人だけ名前が出たら、その子
    match (first_mention(text, Owner::Nemu), first_mention(text, Owner::Nelka)) {
        (Some(_), None) => return Owner::Nemu,
        (None, Some(_)) => return Owner::Nelka,
        _ => {}
    }
    // 話の中身
    let score = |owner: Owner| topics(owner).iter().filter(|w| text.contains(*w)).count();
    let (nemu, nelka) = (score(Owner::Nemu), score(Owner::Nelka));
    if nemu != nelka {
        return if nemu > nelka { Owner::Nemu } else { Owner::Nelka };
    }
    // 決まらなければ、前に最初に答えなかったほう（はじめはネム）
    last.map_or(Owner::Nemu, Owner::other)
}

/// 「言うことがない」の答えか（途中まで届いた文が PASS の頭だけのときも、まだ画面に出さない）
pub fn is_pass(text: &str) -> bool {
    let t = text.trim().trim_end_matches(['。', '.']);
    t.eq_ignore_ascii_case(PASS) || t.eq_ignore_ascii_case("NO_REPLY")
}

/// 返事の途中の文字が、まだ PASS になるかもしれない（画面に流すのを待つ）
pub fn may_become_pass(partial: &str) -> bool {
    let t = partial.trim();
    t.is_empty() || is_pass(t) || PASS.starts_with(&t.to_uppercase()) || "NO_REPLY".starts_with(&t.to_uppercase())
}

/// 返事の頭に付けるリアクション（`［👍］本文`）のかっこ。全角でも半角でもよい
const OPEN: [char; 2] = ['［', '['];
const CLOSE: [char; 2] = ['］', ']'];
/// リアクションの絵文字の長さの上限（文字。肌の色や ZWJ でつないだ絵文字も入るように）
const REACTION_CHARS: usize = 8;

/// 返事の頭のリアクション（LINE のように、相手の発言に付ける絵文字）を取り出す。（絵文字, 残りの本文）。なければ (None, 全部)
pub fn split_reaction(text: &str) -> (Option<String>, &str) {
    let t = text.trim_start();
    let Some(open) = t.chars().next().filter(|c| OPEN.contains(c)) else {
        return (None, text);
    };
    let body = &t[open.len_utf8()..];
    let Some(end) = body.find(CLOSE) else {
        return (None, text);
    };
    let emoji = body[..end].trim();
    if !is_emoji(emoji) {
        return (None, text);
    }
    let close = body[end..].chars().next().map_or(0, char::len_utf8);
    (Some(emoji.to_string()), body[end + close..].trim_start())
}

/// 絵文字だけか（文字・数字・記号の入った「［注］」などは、リアクションにしない）
fn is_emoji(s: &str) -> bool {
    let n = s.chars().count();
    (1..=REACTION_CHARS).contains(&n)
        && !s.chars().any(|c| c.is_alphanumeric() || c.is_whitespace() || c.is_ascii_punctuation() || "、。・ー～".contains(c))
}

/// 返事の途中の文字のうち、画面に出してよいところ（頭のリアクションは除く）。
/// リアクションになるかもしれない頭や、PASS になるかもしれないあいだ（`hold`）は None
pub fn visible_partial(partial: &str, hold: bool) -> Option<&str> {
    // 最後の推測の行は、画面にも声にも出さない
    let partial = crate::talk::guess::strip(partial, true).0;
    let t = partial.trim_start();
    let rest = match split_reaction(t) {
        (Some(_), rest) => rest,
        // かっこが開いたまま短いうちは、まだリアクションになるかもしれない
        (None, _) if t.starts_with(OPEN) && !t.contains(CLOSE) && t.chars().count() <= REACTION_CHARS + 1 => return None,
        (None, _) => t,
    };
    if hold && may_become_pass(rest) {
        return None;
    }
    Some(rest)
}

/// 部屋が替わったときに、頭脳に知らせる文（話しかける文の前に付ける）
pub fn switch_note(owner: Owner, room: Room) -> String {
    let other = owner.other().name();
    match room {
        Room::Group => format!(
            "（ここからグループチャット：使う人・あなた・{other}の 3 人。ここで言ったことは {other}も読む。個チャで聞いたことをここで言うかは、使う人の気持ちを考えて決める。内緒と言われたことは言わない）\n"
        ),
        _ => format!("（ここから使う人との個チャ：使う人とあなたの 2 人だけ。{other}には見えない）\n"),
    }
}

/// グループの返事の長さ。3 人の会話なので、1 人が長く話さない（作業の報告はのぞく）
const SHORT: &str = "\nグループでは、LINE のグループのように 1〜2 文の短い話し言葉で返す（箇条書き・見出しにしない。作業の報告や、使う人に頼まれた説明は必要な長さでいい）。";

/// グループで `owner` に話しかける文。`heard` は、前に話してからグループで言われたこと（自分の行はふくめない）。
/// `turn` は、この話しかけで何回目の返事か（0 が最初の子）
pub fn group_prompt(owner: Owner, heard: &[(Speaker, String)], turn: usize) -> String {
    let me = owner.name();
    let other = owner.other().name();
    let lines: Vec<String> = heard.iter().map(|(who, text)| format!("{}: {}", speaker_name(*who), text.trim())).collect();
    let ask = if turn == 0 {
        format!("あなた（{me}）が先に答える。使う人に向けて答える。{other}に話をふってもいい。作業や道具が要る頼みは、あなたが引き受ける。")
    } else {
        let long = if turn >= GROUP_LONG {
            "掛け合いが続いている。話が一区切りついていたら、無理に続けず PASS にする（同じ話を引きのばさない）。"
        } else {
            ""
        };
        format!(
            "{other}が答えた。あなた（{me}）も言いたいことがあれば、短く言う（{other}へのツッコミ・使う人への一言など）。\
             {other}と同じことはくり返さない。作業や道具が要る頼みは{other}が引き受けているので、同じ作業は始めない。{long}\
             言うことがなければ {PASS} とだけ答える（リアクションだけしたいときは、［👍］のように絵文字だけ答える）。"
        )
    };
    format!(
        "（グループチャット。ここから下は、前にあなたが話してからグループで言われたこと）\n{}\n（ここまで）\n{ask}{SHORT}",
        lines.join("\n")
    )
}

/// LINE のように、短い発言を続けて送るときの分け方（#508）。頭脳が空行で区切った 2〜`BURST_MAX` 個の短い 1 行の文なら、
/// 1 つずつの発言にする。長い文・箇条書き・表・コード・見出しは、読みにくくなるので分けない
pub fn split_burst(text: &str) -> Vec<&str> {
    let parts: Vec<&str> = text.trim().split("\n\n").map(str::trim).filter(|p| !p.is_empty()).collect();
    let listy = |p: &str| {
        p.starts_with(['-', '*', '#', '|', '>', '`', '・'])
            || p.chars().next().is_some_and(|c| c.is_ascii_digit()) && p.chars().nth(1).is_some_and(|c| c == '.' || c == ')')
    };
    let short = |p: &&str| !p.contains('\n') && p.chars().count() <= BURST_CHARS && !listy(p);
    if (2..=BURST_MAX).contains(&parts.len()) && parts.iter().all(short) {
        parts
    } else {
        vec![text]
    }
}

/// 会話の記録（日記に残す、聞いたこと）にする文。`memory::GROUP_MARK` を頭に付ける
pub fn heard_line(heard: &[(Speaker, String)]) -> String {
    let lines: Vec<String> = heard.iter().map(|(who, text)| format!("{}: {}", speaker_name(*who), text.trim())).collect();
    format!("{}{}", crate::memory::GROUP_MARK, lines.join(" ／ "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn short_lines_go_one_by_one() {
        assert_eq!(split_burst("え、まじ？\n\nちょっと待って見てくる"), vec!["え、まじ？", "ちょっと待って見てくる"]);
        assert_eq!(split_burst("  草\n\n\nそれな\n\nkwsk  "), vec!["草", "それな", "kwsk"]);
        // 1 つだけ・多すぎる・長い・箇条書き・2 行の文は分けない
        assert_eq!(split_burst("ひとことだけ"), vec!["ひとことだけ"]);
        assert_eq!(split_burst("a\n\nb\n\nc\n\nd").len(), 1);
        assert_eq!(split_burst(&format!("{}\n\n短い", "長".repeat(61))).len(), 1);
        assert_eq!(split_burst("手順はこう\n\n- 開く\n- 押す").len(), 1);
        assert_eq!(split_burst("1. 開く\n\n2. 押す").len(), 1);
        assert_eq!(split_burst("1 行目\n2 行目\n\n次").len(), 1);
    }

    #[test]
    fn long_talks_are_asked_to_wrap_up() {
        assert!(!group_prompt(Owner::Nemu, &[], 1).contains("一区切り"));
        assert!(group_prompt(Owner::Nemu, &[], GROUP_LONG).contains("一区切り"));
    }

    #[test]
    fn the_one_you_call_answers_first() {
        assert_eq!(first_speaker("ネルカ、今日の夕飯なに？", None), Owner::Nelka);
        assert_eq!(first_speaker("@ネム ガチャどうだった", Some(Owner::Nemu)), Owner::Nemu);
        // 文の頭でなくても、1 人だけ名前が出たらその子
        assert_eq!(first_speaker("ねえ、ネルカってテストいつ？", None), Owner::Nelka);
        assert_eq!(first_speaker("そういえばネムは起きてる？", Some(Owner::Nemu)), Owner::Nemu);
        // 頭で呼んだほうが勝つ
        assert_eq!(first_speaker("ネルカ、ネムがまたガチャ回してる", None), Owner::Nelka);
    }

    #[test]
    fn topics_pick_who_cares() {
        assert_eq!(first_speaker("明日のテストの勉強どうしよう", Some(Owner::Nelka)), Owner::Nelka);
        assert_eq!(first_speaker("新しいガチャのキャラ引いた？", Some(Owner::Nemu)), Owner::Nemu);
    }

    #[test]
    fn otherwise_take_turns() {
        assert_eq!(first_speaker("おはよう", None), Owner::Nemu);
        assert_eq!(first_speaker("おはよう", Some(Owner::Nemu)), Owner::Nelka);
        assert_eq!(first_speaker("おはよう", Some(Owner::Nelka)), Owner::Nemu);
    }

    #[test]
    fn pass_is_held_back() {
        for t in ["PASS", "pass", " PASS。", "NO_REPLY"] {
            assert!(is_pass(t), "{t}");
        }
        assert!(!is_pass("PASSWORD は教えない"));
        for t in ["", "P", "PA", "pas", "NO_"] {
            assert!(may_become_pass(t), "{t}");
        }
        assert!(!may_become_pass("PASSWORD"));
        assert!(may_become_pass("PASS。") && may_become_pass("PASS."));
        assert!(!may_become_pass("ネムは"));
    }

    #[test]
    fn group_prompt_says_who_said_what() {
        let heard = vec![(None, "今日なにしてた？".to_string()), (Some(Owner::Nemu), "ガチャ ( ;∀;)".to_string())];
        let p = group_prompt(Owner::Nelka, &heard, 1);
        assert!(p.contains("使う人: 今日なにしてた？\nネム: ガチャ ( ;∀;)"), "{p}");
        assert!(p.contains("PASS"));
        assert!(!group_prompt(Owner::Nemu, &heard[..1], 0).contains("PASS"));
        assert_eq!(heard_line(&heard), "（グループ）使う人: 今日なにしてた？ ／ ネム: ガチャ ( ;∀;)");
    }

    #[test]
    fn rooms_talk_to_the_screen_by_id() {
        assert_eq!(serde_json::to_string(&Room::Group).unwrap(), "\"group\"");
        assert_eq!(serde_json::from_str::<Room>("\"nelka\"").unwrap(), Room::Nelka);
        assert_eq!(Room::with(Owner::Nelka).partner(), Some(Owner::Nelka));
        assert_eq!(Room::Group.partner(), None);
    }

    #[test]
    fn reaction_at_the_head() {
        assert_eq!(split_reaction("［👍］いいね"), (Some("👍".to_string()), "いいね"));
        assert_eq!(split_reaction(" [😇] "), (Some("😇".to_string()), ""));
        assert_eq!(split_reaction("［👩‍💻］作るか"), (Some("👩‍💻".to_string()), "作るか"));
        // 絵文字でないかっこは、そのまま本文
        for t in ["［注］ここ大事", "[1] 一つめ", "［笑］", "いいね［👍］", "［👍 だよ"] {
            assert_eq!(split_reaction(t), (None, t), "{t}");
        }
    }

    #[test]
    fn partial_hides_the_reaction() {
        assert_eq!(visible_partial("［", false), None);
        assert_eq!(visible_partial("［👀", false), None);
        assert_eq!(visible_partial("［👀］ほん", false), Some("ほん"));
        assert_eq!(visible_partial("ほん", false), Some("ほん"));
        assert_eq!(visible_partial("［注］ここ", false), Some("［注］ここ"));
        // グループの 2 人目は、リアクションのあとも PASS かもしれないあいだは出さない
        assert_eq!(visible_partial("［👍］PA", true), None);
        assert_eq!(visible_partial("［👍］そ", true), Some("そ"));
    }
}
