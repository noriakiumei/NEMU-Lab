//! 会話が終わったときに日記へ残す、使う人とのやりとり（`Agent::transcript`）。
//! 「内緒」と言われた話は、使う人のことばも返事も入れない（見分けは `talk::hushed`。会話の短期記憶・`persona/` と同じ答えを使う）。
//! 話しかけを部屋ごとに番号で数え、内緒かどうかは番号に付ける。「今の内緒ね」とあとから言われたら、前の番号にも付くので、
//! そのやりとりも、あとから届く作業の結果も、日記に入らない。

use std::sync::Mutex;

use super::room::{self, Origin, Room, Speaker};
use crate::talk::{self, Hush};

/// 話しかけへの返事ではないもの（ルーティン・箱庭）の番号
pub const NONE: u64 = 0;

/// 部屋ごとの、使う人の話しかけ
struct Asked {
    /// いままでに話しかけた数。最後の話しかけの番号でもある
    last: u64,
    /// 内緒の話だった番号
    secret: Vec<u64>,
    /// 内緒の話に出てきた話題（言われたことばそのものは持たない）
    keys: Vec<String>,
    /// 最後の話しかけの話題と、使う人が残してほしいと頼んだか（`talk::asks_to_keep`）
    topics: Vec<String>,
    keep: bool,
}

static ASKED: Mutex<[Asked; 3]> = Mutex::new([const { Asked { last: NONE, secret: Vec::new(), keys: Vec::new(), topics: Vec::new(), keep: false } }; 3]);

fn with<T>(room: Room, work: impl FnOnce(&mut Asked) -> T) -> T {
    work(&mut ASKED.lock().unwrap_or_else(|e| e.into_inner())[room as usize])
}

/// 使う人が部屋 `room` で話しかけた。返事を作る前に 1 回呼ぶ
pub fn asked(room: Room, text: &str, hush: Hush) {
    with(room, |a| {
        a.last += 1;
        let before = std::mem::replace(&mut a.topics, talk::open_keys(text));
        a.keep = talk::asks_to_keep(text);
        if hush.back && a.last > 1 {
            a.secret.push(a.last - 1);
            a.keys.extend(before);
        }
        if hush.secret {
            a.secret.push(a.last);
            a.keys.extend(a.topics.iter().cloned());
        }
    });
}

/// 部屋 `room` での、いまの話しかけの番号（グループの 2 人目からの返事も同じ番号）
pub fn now(room: Room) -> u64 {
    with(room, |a| a.last)
}

/// 部屋 `room` の `number` 番の話しかけは、内緒の話か
pub fn secret(room: Room, number: u64) -> bool {
    with(room, |a| a.secret.contains(&number))
}

/// 頭脳が記憶に書く・兄妹に伝える文 `text` は、内緒の話か。`origin` は、いま答えている話しかけ（会話を詰める前の日記の頼みなら None）。
/// 使う人がその話しかけで自分から言った話題は、前に内緒の話で出たものでも書いてよい
pub fn hidden(text: &str, origin: Option<Origin>) -> bool {
    let mut open = Vec::new();
    if let Some(o) = origin.filter(|o| o.asked != NONE) {
        let (secret, keep, topics) = with(o.room, |a| (a.secret.contains(&o.asked), a.keep && a.last == o.asked, a.topics.clone()));
        if secret || keep {
            return !keep;
        }
        open = topics;
    }
    let told = |a: &mut Asked| a.keys.iter().any(|k| !open.contains(k) && text.contains(k.as_str()));
    talk::secret(text) || [Room::Nemu, Room::Nelka, Room::Group].into_iter().any(|room| with(room, told))
}

/// 日記に残す 1 回のやりとり
struct Entry {
    room: Room,
    number: u64,
    /// 使う人のことば（グループなら、だれが何を言ったか）と、返事
    said: Said,
    reply: String,
}

/// 頭脳に話しかけた中身のうち、日記に残す分
#[derive(Clone)]
pub enum Said {
    One(String),
    /// グループで聞いたこと（内緒かどうかは、日記に書くときに見る）
    Group(Vec<GroupLine>),
}

impl Said {
    fn text(&self) -> String {
        match self {
            Said::One(text) => text.clone(),
            Said::Group(lines) => {
                let open: Vec<(Speaker, String)> = lines.iter().filter(|l| !l.secret()).map(|l| (l.who, l.said.clone())).collect();
                room::heard_line(&open)
            }
        }
    }
}

/// 1 つの会話の、日記に残すやりとり
#[derive(Default)]
pub struct Diary(Vec<Entry>);

impl Diary {
    pub fn add(&mut self, room: Room, number: u64, said: &Said, reply: &str) {
        self.0.push(Entry { room, number, said: said.clone(), reply: reply.into() });
    }

    /// `gone` に当てはまることばの入ったやりとりを外す
    pub fn forget(&mut self, gone: impl Fn(&str) -> bool) {
        self.0.retain(|e| !gone(&e.said.text()) && !gone(&e.reply));
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// `memory::save_session` に渡す形。内緒の話は外す。返事だけに内緒のことばがあれば、返事だけを外す
    pub fn turns(&self) -> Vec<(String, String)> {
        let reply = |e: &Entry| if talk::secret(&e.reply) { String::new() } else { e.reply.clone() };
        self.0.iter().filter(|e| !secret(e.room, e.number)).map(|e| (e.said.text(), reply(e))).collect()
    }
}

/// グループで言われたこと。頭脳には全部渡すが、内緒の話は日記に入れない
#[derive(Clone)]
pub struct GroupLine {
    /// 言った子（使う人なら None）
    pub who: Speaker,
    /// 頭脳に渡す文
    pub text: String,
    /// 日記に残す文（ほかの PC での話の続きを、頭脳に渡すために付けた前置きは入れない）
    said: String,
    /// どの話しかけのときのことばか
    number: u64,
}

impl GroupLine {
    /// 使う人のことば。`said` は、前置きのない文
    pub fn user(text: &str, said: &str) -> GroupLine {
        GroupLine { who: None, text: text.into(), said: said.into(), number: now(Room::Group) }
    }

    /// `number` 番の話しかけへの返事
    pub fn reply(who: Speaker, text: String, number: u64) -> GroupLine {
        GroupLine { who, said: text.clone(), text, number }
    }

    /// 使う人との会話ではないこと（箱庭でのやりとり）
    pub fn life(who: Speaker, text: String) -> GroupLine {
        GroupLine::reply(who, text, NONE)
    }

    fn secret(&self) -> bool {
        secret(Room::Group, self.number) || self.number != NONE && talk::secret(&self.said)
    }
}

/// `ASKED` は全部の試験で 1 つなので、使う試験を同時に動かさない
#[cfg(test)]
pub static ONE: Mutex<()> = Mutex::new(());

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{self, Owner};

    const PLAIN: Hush = Hush { secret: false, back: false };
    const SECRET: Hush = Hush { secret: true, back: false };
    const BACK: Hush = Hush { secret: true, back: true };

    fn one(diary: &mut Diary, room: Room, text: &str, hush: Hush, reply: &str) {
        asked(room, text, hush);
        diary.add(room, now(room), &Said::One(text.into()), reply);
    }

    #[test]
    fn a_secret_never_reaches_the_diary() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut diary = Diary::default();
        one(&mut diary, Room::Nemu, "プリンを買ってきた", PLAIN, "いいな");
        one(&mut diary, Room::Nemu, "ないしょだけど、転校するかもしれないんだ", SECRET, "転校かあ");
        one(&mut diary, Room::Nemu, "カレーを作った", PLAIN, "おいしそう");
        let page = memory::session_page(Owner::Nemu, &diary.turns());
        assert!(page.contains("プリン") && page.contains("カレー"), "{page}");
        assert!(!page.contains("転校") && !page.contains("ないしょ"), "{page}");
    }

    #[test]
    fn saying_so_afterwards_takes_back_the_last_exchange_only() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut diary = Diary::default();
        one(&mut diary, Room::Nelka, "プリンを買ってきた", PLAIN, "いいね");
        one(&mut diary, Room::Nemu, "紅茶をいれた", PLAIN, "いい香り");
        one(&mut diary, Room::Nelka, "水族館の仕事を調べて", PLAIN, "水族館、調べるね");
        let number = now(Room::Nelka);
        one(&mut diary, Room::Nelka, "今の内緒ね", BACK, "分かった");
        // 頼んだあとで内緒になった作業の結果
        diary.add(Room::Nelka, number, &Said::One("（任せた作業の結果）水族館の仕事".into()), "見つかったよ");
        let turns = diary.turns();
        assert_eq!(turns.iter().map(|(said, _)| said.as_str()).collect::<Vec<_>>(), ["プリンを買ってきた", "紅茶をいれた"]);
    }

    #[test]
    fn only_the_reply_is_left_out_when_the_secret_is_in_the_reply() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut diary = Diary::default();
        one(&mut diary, Room::Nemu, "プリンを買ってきた", PLAIN, "食べたのはネルカには内緒ね");
        assert_eq!(diary.turns(), [("プリンを買ってきた".to_string(), String::new())]);
    }

    #[test]
    fn the_brain_cannot_write_down_a_secret_either() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let ask = |text: &str, hush: Hush| {
            asked(Room::Nemu, text, hush);
            Some(Origin { conversation: 1, room: Room::Nemu, asked: now(Room::Nemu) })
        };
        assert!(hidden("引っ越すらしい", ask("内緒だけど、灯台に引っ越すんだ", SECRET)));
        assert!(!hidden("ヒントは猫", ask("パスワードのヒントは猫って覚えておいて", SECRET)), "使う人が自分で頼んだこと");
        // ふつうの話に戻ったあとも、会話を詰める前の日記の頼みでも、前の内緒の話題は書かせない
        let plain = ask("散歩した", PLAIN);
        assert!(!hidden("散歩した", plain) && hidden("使う人は灯台に引っ越す", plain));
        assert!(!hidden("散歩した", None) && hidden("使う人は灯台に引っ越す", None));
        assert!(!hidden("灯台を見に行った", ask("灯台を見に行った", PLAIN)), "使う人が自分からふつうに話したこと");
        // あとから内緒と言われた話題も
        ask("気球に乗るんだ", PLAIN);
        ask("今の内緒ね", BACK);
        assert!(hidden("使う人は気球に乗る", None));
    }

    #[test]
    fn what_the_other_one_answered_to_a_secret_stays_out_of_a_group_diary() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        asked(Room::Group, "ひみつだけど転校する", SECRET);
        let mut heard = vec![GroupLine::reply(Some(Owner::Nemu), "転校？".into(), now(Room::Group))];
        // 次のふつうの話。ほかの PC での話の続きは、頭脳にだけ渡す
        asked(Room::Group, "おなかすいた", PLAIN);
        heard.push(GroupLine::user("（前の話）ないしょの水族館\n\nおなかすいた", "おなかすいた"));
        heard.push(GroupLine::life(Some(Owner::Nemu), "カレーができた".into()));
        let mut diary = Diary::default();
        diary.add(Room::Group, now(Room::Group), &Said::Group(heard), "食べよう");
        assert_eq!(diary.turns(), [("（グループ）使う人: おなかすいた ／ ネム: カレーができた".to_string(), "食べよう".to_string())]);
    }
}
