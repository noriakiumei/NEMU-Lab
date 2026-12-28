//! 会話が終わったときに日記へ残す、使う人とのやりとり（`Agent::transcript`）。
//! 「内緒」と言われた話は、使う人のことばも返事も入れない（見分けは `talk::hushed`。会話の短期記憶・`persona/` と同じ答えを使う）。
//! 話しかけを部屋ごとに番号で数え、内緒かどうかは番号に付ける。「今の内緒ね」とあとから言われたら、前の番号にも付くので、
//! そのやりとりも、あとから届く作業の結果も、日記に入らない。

use std::sync::Mutex;

use super::room::{self, Room, Speaker};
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
}

static ASKED: Mutex<[Asked; 3]> = Mutex::new([const { Asked { last: NONE, secret: Vec::new(), keys: Vec::new() } }; 3]);

fn with<T>(room: Room, work: impl FnOnce(&mut Asked) -> T) -> T {
    work(&mut ASKED.lock().unwrap_or_else(|e| e.into_inner())[room as usize])
}

/// 使う人が部屋 `room` で話しかけた。返事を作る前に 1 回呼ぶ
pub fn asked(room: Room, text: &str, hush: Hush) {
    with(room, |a| {
        a.last += 1;
        if hush.back && a.last > 1 {
            a.secret.push(a.last - 1);
        }
        if hush.secret {
            a.secret.push(a.last);
            a.keys.extend(talk::open_keys(text));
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

/// `text` に、起動してから内緒と言われた話の話題が出てくるか（会話を詰める前に、頭脳が日記に書く文を見る）
pub fn mentions_secret(text: &str) -> bool {
    [Room::Nemu, Room::Nelka, Room::Group].into_iter().any(|room| with(room, |a| a.keys.iter().any(|k| text.contains(k.as_str())))) || talk::secret(text)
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

    /// `memory::save_session` に渡す形。内緒の話は外す
    pub fn turns(&self) -> Vec<(String, String)> {
        self.0.iter().filter(|e| !secret(e.room, e.number) && !talk::secret(&e.reply)).map(|e| (e.said.text(), e.reply.clone())).collect()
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
        // 会話を詰める前に頭脳が書く日記でも、内緒の話題は分かる
        assert!(mentions_secret("使う人は転校するらしい") && !mentions_secret("カレーを作ったらしい"));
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
