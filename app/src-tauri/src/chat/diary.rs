//! 会話が終わったときに日記へ残す、使う人とのやりとり（`Agent::transcript`）。
//! 「内緒」と言われた話は、使う人のことばも返事も入れない（見分けは `talk::secret`。会話の短期記憶・`persona/` と同じ）。
//! 言ったあとの「今の内緒ね」は、すぐ前のやりとりまでさかのぼって外す。

use std::sync::Mutex;

use super::room::{Room, Speaker};
use crate::talk;

/// 部屋ごとの、使う人が最後に話しかけたこと
#[derive(Clone, Copy)]
struct Asked {
    /// 何回目の話しかけか
    number: u64,
    secret: bool,
}

static ASKED: Mutex<[Asked; 3]> = Mutex::new([Asked { number: 0, secret: false }; 3]);

/// 使う人が部屋 `room` で話しかけた。返事を作る前に 1 回呼ぶ
pub fn asked(room: Room, text: &str) {
    let mut all = ASKED.lock().unwrap_or_else(|e| e.into_inner());
    let last = &mut all[room as usize];
    *last = Asked { number: last.number + 1, secret: talk::secret(text) };
}

/// 部屋 `room` でいま話しているのは、内緒の話か（グループの 2 人目からの返事もふくむ）
pub fn secret(room: Room) -> bool {
    last(room).secret
}

fn last(room: Room) -> Asked {
    ASKED.lock().unwrap_or_else(|e| e.into_inner())[room as usize]
}

/// 日記に残す 1 回のやりとり
struct Entry {
    room: Room,
    number: u64,
    /// 使う人のことば（グループなら、だれが何を言ったか）と、返事
    said: String,
    reply: String,
}

/// 1 つの会話の、日記に残すやりとり
#[derive(Default)]
pub struct Diary(Vec<Entry>);

impl Diary {
    /// 部屋 `room` でのやりとりを足す。`secret`（内緒の話への返事）と、ことばに内緒の印があるものは足さない
    pub fn add(&mut self, room: Room, said: &str, reply: &str, secret: bool) {
        if secret || talk::secret(said) || talk::secret(reply) {
            return;
        }
        self.0.push(Entry { room, number: last(room).number, said: said.into(), reply: reply.into() });
    }

    /// 「今の内緒ね」と言われた（`asked` のあとに呼ぶ）。その前の話しかけでのやりとりを外す
    pub fn take_back(&mut self, room: Room) {
        let from = last(room).number.saturating_sub(1);
        self.0.retain(|e| e.room != room || e.number < from);
    }

    /// `gone` に当てはまることばの入ったやりとりを外す
    pub fn forget(&mut self, gone: impl Fn(&str) -> bool) {
        self.0.retain(|e| !gone(&e.said) && !gone(&e.reply));
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }

    /// `memory::save_session` に渡す形
    pub fn turns(&self) -> Vec<(String, String)> {
        self.0.iter().map(|e| (e.said.clone(), e.reply.clone())).collect()
    }
}

/// グループで言われたこと。頭脳には全部渡すが、内緒の話は日記に入れない
pub struct GroupLine {
    /// 言った子（使う人なら None）
    pub who: Speaker,
    pub text: String,
    pub secret: bool,
}

impl GroupLine {
    /// 使う人のことばか、それへの返事（内緒の話への返事も、内緒にする）
    pub fn chat(who: Speaker, text: String) -> GroupLine {
        GroupLine { secret: secret(Room::Group) || talk::secret(&text), who, text }
    }

    /// 使う人との会話ではないこと（箱庭でのやりとり）
    pub fn life(who: Speaker, text: String) -> GroupLine {
        GroupLine { who, text, secret: false }
    }
}

/// 「今の内緒ね」と言われた：使う人の最後のことばから後ろを、内緒にする
pub fn take_back_group(log: &mut [GroupLine]) {
    let from = log.iter().rposition(|l| l.who.is_none()).unwrap_or(log.len());
    log[from..].iter_mut().for_each(|l| l.secret = true);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memory::{self, Owner};

    /// `ASKED` は全部の試験で 1 つなので、部屋を使う試験を同時に動かさない
    static ONE: Mutex<()> = Mutex::new(());

    /// 使う人が話しかけて、返事が来た
    fn talk_once(diary: &mut Diary, room: Room, text: &str, reply: &str) {
        asked(room, text);
        if talk::takes_back(text) {
            diary.take_back(room);
        }
        diary.add(room, text, reply, secret(room));
    }

    #[test]
    fn a_secret_never_reaches_the_diary() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut diary = Diary::default();
        talk_once(&mut diary, Room::Nemu, "プリンを買ってきた", "いいな");
        talk_once(&mut diary, Room::Nemu, "内緒だけど、転校するかもしれないんだ", "転校かあ。だれにも言わない");
        talk_once(&mut diary, Room::Nemu, "ないしょなんだけど、水族館に行く", "水族館たのしみだね");
        talk_once(&mut diary, Room::Nemu, "パスワードは aaa111", "わかった");
        talk_once(&mut diary, Room::Nemu, "おやすみ", "おやすみ");
        let page = memory::session_page(Owner::Nemu, &diary.turns());
        assert!(page.contains("プリン") && page.contains("おやすみ"), "{page}");
        for word in ["転校", "水族館", "aaa111", "内緒", "ないしょ"] {
            assert!(!page.contains(word), "{word} が日記に残った：{page}");
        }
    }

    #[test]
    fn saying_so_afterwards_takes_back_the_last_exchange_only() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        let mut diary = Diary::default();
        talk_once(&mut diary, Room::Nelka, "プリンを買ってきた", "いいね");
        talk_once(&mut diary, Room::Nemu, "紅茶をいれた", "いい香り");
        talk_once(&mut diary, Room::Nelka, "来月、転校するんだ", "転校するのか");
        talk_once(&mut diary, Room::Nelka, "今の内緒ね", "分かった");
        // もう一度言っても、その前のやりとりまでは消さない
        talk_once(&mut diary, Room::Nelka, "だれにも言わないでね", "言わないよ");
        let turns = diary.turns();
        assert_eq!(turns.iter().map(|(said, _)| said.as_str()).collect::<Vec<_>>(), ["プリンを買ってきた", "紅茶をいれた"]);
    }

    #[test]
    fn answers_to_a_secret_in_the_group_are_secret_too() {
        let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
        asked(Room::Group, "ひみつだけど転校する");
        let mut log = vec![GroupLine::chat(None, "ひみつだけど転校する".into()), GroupLine::chat(Some(Owner::Nemu), "転校？".into())];
        assert!(log.iter().all(|l| l.secret));
        // 次のふつうの話には、前の内緒を持ち越さない
        asked(Room::Group, "おなかすいた");
        log.push(GroupLine::chat(None, "おなかすいた".into()));
        log.push(GroupLine::life(Some(Owner::Nelka), "（部屋で直接）カレーができた".into()));
        assert!(!log[2].secret && !log[3].secret);
        // あとから言われたら、さかのぼる
        take_back_group(&mut log);
        assert!(log[2].secret && log[3].secret);
    }
}
