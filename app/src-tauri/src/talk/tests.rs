//! V2.1 の受入試験（Test 01〜14）。ことばは全部架空で、時計は試験の中で進める。AI は呼ばない。
//! 判断・候補の出し入れは、アプリと同じ関数（`Talks`・`tasks::propose_in`・`take_in`・`drop_stale`）を通す。

use super::judge::{split_meta, Origin};
use super::*;
use crate::tasks::{drop_stale, propose_in, restart, take_in, Book, Notice};
use std::sync::{Arc, Barrier};

/// 頭の「！」と会話の短期記憶だけの、小さな NEMU.
struct Desk {
    talks: Talks,
    book: Book,
    now: NaiveDateTime,
    made: u32,
}

fn at(day: u32, hour: u32, minute: u32) -> NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 3, day).unwrap().and_hms_opt(hour, minute, 0).unwrap()
}

impl Desk {
    fn new() -> Desk {
        Desk { talks: Talks::default(), book: Book::default(), now: at(10, 11, 50), made: 0 }
    }

    fn pass(&mut self, minutes: i64) {
        self.now += Duration::minutes(minutes);
    }

    fn user_in(&mut self, room: Room, text: &str) {
        self.talks.room_mut(room).heard(text, &[], self.now);
        self.refresh();
    }

    fn user(&mut self, text: &str) {
        self.user_in(Room::Nemu, text);
    }

    fn nemu(&mut self, text: &str) {
        self.talks.room_mut(Room::Nemu).said(Owner::Nemu, text, Source::Chat, false, self.now);
    }

    fn rev(&self) -> u64 {
        self.talks.room(Room::Nemu).rev
    }

    /// 更新番号 `rev` の会話を見て作ったひとことが、頭脳から返ってきた
    fn returned(&mut self, rev: u64, line: &str) -> Verdict {
        self.made += 1;
        let (text, meta) = split_meta(line);
        let origin = Origin { id: self.made.to_string(), room: Room::Nemu, from: "quiet", rev, gap: 5 };
        let c = judge::candidate(self.talks.room(Room::Nemu), origin, &text, &meta, self.now);
        let (talks, now) = (&mut self.talks, self.now);
        propose_in(&mut self.book, c, &text, |c, t| talks.judge(c, t, false, "できたとき", now).verdict)
    }

    /// いまの会話を見て作る
    fn makes(&mut self, line: &str) -> Verdict {
        self.returned(self.rev(), line)
    }

    fn refresh(&mut self) {
        let (talks, now) = (&mut self.talks, self.now);
        drop_stale(&mut self.book, |c, t| talks.judge(c, t, false, "見直し", now).verdict);
    }

    /// 「！」をクリックした。出てきたことば
    fn click(&mut self) -> Vec<String> {
        let (talks, now) = (&mut self.talks, self.now);
        take_in(&mut self.book, |c, t| talks.commit(c, t, false, now).verdict).into_iter().map(|n| n.text).collect()
    }

    fn hold(&self) -> Option<&'static str> {
        judge::hold(self.talks.room(Room::Nemu), self.talks.room(Room::Group), 5, false, self.now)
    }

    fn chats(&self) -> usize {
        self.book.notices.iter().filter(|n| n.chat.is_some()).count()
    }

    fn why(&self) -> &'static str {
        self.talks.traces.back().map_or("", |t| t.reason)
    }

    fn brief(&self) -> String {
        self.talks.brief(Owner::Nemu, self.now)
    }
}

const COMPLAINT: &str = "プロダクトのクオリティは間違いなくこれが1番だったんだけどなあ";
const ASK_1: &str = "そういえば昨日のハッカソン、結果どうだった？ちょっと気になってた";
const ASK_2: &str = "昨日のハッカソンの結果って出た？どうなったか教えてほしいな";

/// 修正前と同じ動き（たまった「！」を見直さずに全部出す）なら、問題が起きることを確かめる
#[test]
fn test_00_the_old_way_shows_both() {
    let mut book = Book::default();
    for line in [ASK_1, ASK_2] {
        book.notices.push(Notice::new(line.into(), None, false));
    }
    assert_eq!(take_in(&mut book, |_, _| unreachable!()).len(), 2);
}

#[test]
fn test_01_reported_problem() {
    let mut d = Desk::new();
    // 話す前に作ってあった質問
    d.now = at(10, 11, 30);
    let rev = d.rev();
    assert_eq!(d.returned(rev, ASK_1), Verdict::Deliver);
    assert_eq!(d.returned(rev, ASK_2), Verdict::Deliver);
    assert_eq!(d.chats(), 1, "候補は 1 件まで");
    // 悔しがり、ネムが受け止める
    d.now = at(10, 11, 50);
    d.user(COMPLAINT);
    d.nemu("そっか…。それだけ自信あったんだね。悔しいよね");
    d.pass(1);
    assert!(d.click().is_empty(), "クリックしても、結果を聞くことばは出ない");
    assert_eq!(d.chats(), 0);
    // 会話のあとに返ってきても、5 分たっても、つらそうなあいだは結果を聞かない
    for minutes in [0, 5, 10] {
        d.pass(minutes);
        for line in [ASK_1, ASK_2] {
            assert_eq!(d.returned(rev, line), Verdict::Discard, "{minutes}分 {line}");
            assert_eq!(d.makes(line), Verdict::Discard, "{minutes}分 {line}");
        }
    }
    // 聞いていない順位・受賞は、事実としても、頭脳に渡す文にも出てこない
    assert!(d.talks.room(Room::Nemu).facts.is_empty());
    let brief = d.brief();
    assert!(brief.contains("悔しさ") && brief.contains("推測"), "{brief}");
    for word in ["使う人が言ったこと", "優勝", "位だった", "受賞"] {
        assert!(!brief.contains(word), "{brief}");
    }
}

#[test]
fn test_02_already_answered() {
    let mut d = Desk::new();
    let rev = d.rev();
    d.user("大会は準優勝だった");
    d.nemu("準優勝！すごいね");
    d.pass(30);
    assert_eq!(d.makes("大会の結果どうだった？"), Verdict::Discard);
    assert_eq!(d.why(), "もう答えてもらった");
    assert_eq!(d.returned(rev, "大会の結果どうだった？"), Verdict::Discard);
    // 日が変わっても、聞き直さない
    d.now = at(12, 15, 0);
    assert_eq!(d.makes("この前の大会って、何位だったの？"), Verdict::Discard);
    assert!(d.brief().contains("大会は準優勝だった"));
}

#[test]
fn test_03_rephrased_question() {
    for (first, second) in [
        ("大会の結果どうだった？", "昨日の大会、結果出た？"),
        ("昨日の大会、結果出た？", "大会って何位だった？"),
        ("今日はなにするの？", "今日やりたいことある？"),
        ("テスト勉強は進んだ？", "テスト、もう終わった？"),
    ] {
        let mut d = Desk::new();
        d.nemu(first);
        d.pass(20);
        assert_eq!(d.makes(second), Verdict::Discard, "{first} → {second}");
    }
    // 似た形でも、別のことを聞くなら止めない
    let mut d = Desk::new();
    d.nemu("大会の結果どうだった？");
    d.pass(20);
    assert_eq!(d.makes("テストの結果どうだった？"), Verdict::Deliver);
}

/// 読み取れずに同じ質問が出ていた言い方（V2-018）。ことばの種類ごとに 1 つ以上、架空の例で確かめる
#[test]
fn test_03b_rephrased_in_other_words() {
    for (first, second) in [
        // 話題がひらがな
        ("テストの結果どうだった？", "てすと、どうだった？"),
        ("しけんどうだった？", "試験の結果って出た？"),
        // 何のことか言わない
        ("大会の結果どうだった？", "あれ、うまくいった？"),
        // 同じ出来事の、別の呼び方
        ("明日の発表の準備は進んだ？", "プレゼンの準備、順調？"),
        ("宿題は終わった？", "課題、もう片付いた？"),
        ("昨日のおでかけ、どうだった？", "旅行はどうだったの？"),
        // 知りたいことの、別の聞き方
        ("面接の結果どうだった？", "面接、手応えあった？"),
        ("面接の結果どうだった？", "面接は通った？"),
        ("レポートは進んだ？", "レポート、はかどってる？"),
        ("今日やりたいことある？", "今日は何しようか、決めた？"),
        ("お昼ごはん食べた？", "ランチは何にしたの？"),
        ("体調どう？", "無理してない？"),
    ] {
        let mut d = Desk::new();
        d.nemu(first);
        d.pass(20);
        assert_eq!(d.makes(second), Verdict::Discard, "{first} → {second}");
    }
    // 言われたことが、質問の答えになっている
    for (said, second) in [("お昼はラーメンにしたよ", "お昼なに食べた？"), ("てすと、ごうかくしたよ", "テストの結果どうだった？")] {
        let mut d = Desk::new();
        d.user(said);
        d.pass(20);
        assert_eq!(d.makes(second), Verdict::Discard, "{said} → {second}");
    }
    // 順位や合否を言わない答えでも、時間がたってから聞き直さない。事実にはしない
    for reply in ["まあまあかな", "ばっちり！", "だめだったよ", "うーん、微妙", "通ったよ！"] {
        let mut d = Desk::new();
        d.nemu("面接の結果どうだった？");
        d.user(reply);
        d.pass(60 * 8);
        assert_eq!(d.makes("面接の結果って出た？"), Verdict::Discard, "{reply}");
    }
    // 別のことは、これまでどおり聞ける
    for (first, second) in [
        ("テストの結果どうだった？", "バイトはどうだった？"),
        ("ランチは何にしたの？", "夕飯は何にするの？"),
        ("大会の結果どうだった？", "宿題は終わった？"),
        ("今日やりたいことある？", "旅行、うまくいった？"),
    ] {
        let mut d = Desk::new();
        d.nemu(first);
        d.pass(20);
        assert_eq!(d.makes(second), Verdict::Deliver, "{first} → {second}（{}）", d.why());
    }
}

#[test]
fn test_04_following_up_is_fine() {
    let mut d = Desk::new();
    d.nemu("大会の結果どうだった？");
    d.user("大会は準優勝だった");
    d.nemu("すごい！おめでとう");
    d.pass(10);
    assert_eq!(d.makes("ねえ、大会でどんなところを評価されたの？"), Verdict::Deliver);
    assert_eq!(d.click().len(), 1);
    // 一度聞いたら、それも繰り返さない
    d.pass(10);
    assert_eq!(d.makes("大会、どこがほめられたの？"), Verdict::Discard);
}

#[test]
fn test_05_told_while_thinking() {
    let mut d = Desk::new();
    let rev = d.rev(); // ここで頭脳に頼んだ
    d.pass(1);
    d.user("昨日の大会、準優勝だったよ");
    d.pass(8);
    assert_eq!(d.returned(rev, "大会の結果どうだった？"), Verdict::Discard);
    // 質問でなくても、先に進んだ話の古いひとことは言わない
    assert_eq!(d.returned(rev, "大会、いい結果だといいね"), Verdict::Discard);
    assert!(d.click().is_empty());
}

#[test]
fn test_06_one_chat_and_every_notice() {
    let mut d = Desk::new();
    d.book.notices.push(Notice::new("15時から会議だよ".into(), None, false));
    d.makes("さっき本で見た海の話、おもしろかったよ");
    d.makes("そろそろお茶にしない？");
    d.book.notices.push(Notice::new("任せてた資料、できたよ".into(), None, false));
    d.makes("最近どんな音楽きいてるの？");
    d.book.notices.push(Notice::new("途中の作業、続ける？".into(), Some(1), false));
    assert_eq!(d.chats(), 1);
    // 話している最中（雑談は待つ）でも、知らせは全部出る
    d.user("ねえ、これ見て");
    assert_eq!(d.click(), ["15時から会議だよ", "任せてた資料、できたよ"]);
    assert_eq!(d.click(), ["途中の作業、続ける？"]);
    assert!(d.click().is_empty());
    // グループで話しているあいだも待つ
    d.pass(4);
    d.user_in(Room::Group, "ふたりとも、おつかれさま");
    d.pass(3);
    assert!(d.click().is_empty());
    // 落ち着いたら、残っていた雑談が 1 つだけ
    d.pass(3);
    assert_eq!(d.click(), ["最近どんな音楽きいてるの？"]);
    assert!(d.click().is_empty());
}

#[test]
fn test_07_refused_topic() {
    let mut d = Desk::new();
    d.user("昨日の大会、負けちゃった");
    d.nemu("そっか…大会、がんばってたもんね");
    d.user("その話はもうしたくない");
    d.nemu("うん、わかった");
    for minutes in [10, 600, 60 * 24 * 3] {
        d.pass(minutes);
        assert_eq!(d.makes("大会のこと、まだ気にしてる？"), Verdict::Discard, "{minutes}");
        assert_eq!(d.why(), "話したくないと言われた話題");
    }
    assert!(d.brief().contains("自分からは出さない"));
    // ほかの話はしてよい
    assert_eq!(d.makes("外の雲がきれいだよ"), Verdict::Deliver);
    // 使う人が自分で話し始めたら、また話せる
    d.user("やっぱり大会のこと、聞いてもらっていい？");
    d.pass(10);
    assert!(!d.talks.room(Room::Nemu).refused(&["大会".to_string()], d.now));
    assert!(!d.brief().contains("自分からは出さない"));
    assert_eq!(d.makes("大会の練習、どれがいちばん大変だったの？"), Verdict::Deliver);
}

#[test]
fn test_08_correction() {
    let mut d = Desk::new();
    d.user("大会、優勝したよ");
    d.pass(10);
    assert_eq!(d.makes("大会の優勝、ほんとにおめでとう！"), Verdict::Deliver);
    d.user("ごめん、正しくは準優勝だった");
    assert_eq!(d.chats(), 0, "前の情報で作った候補は捨てる");
    let facts = &d.talks.room(Room::Nemu).facts;
    let live: Vec<_> = facts.iter().filter(|f| !f.void).flat_map(|f| f.values.clone()).collect();
    assert_eq!(live, ["準優勝"]);
    d.pass(10);
    assert_eq!(d.makes("大会の結果どうだった？"), Verdict::Discard);
    let brief = d.brief();
    assert!(brief.contains("もう正しくないこと：「大会、優勝したよ」") && brief.contains("正しくは準優勝だった"), "{brief}");
}

#[test]
fn test_09_forgotten_memory() {
    let mut d = Desk::new();
    d.user("来週、水族館に行くんだ");
    d.nemu("水族館いいね");
    d.pass(10);
    let rev = d.rev();
    assert_eq!(d.makes("水族館で何を見るのが楽しみ？"), Verdict::Deliver);
    d.talks.forget(&["水族館".to_string()], d.now);
    d.refresh();
    assert_eq!(d.chats(), 0);
    assert!(d.click().is_empty());
    // 消す前に作り始めて、いま返ってきたものも言わない
    assert_eq!(d.returned(rev, "水族館、たのしみだね"), Verdict::Discard);
    // 消したことばは、短期記憶の話題・発言にも、頭脳に渡す文にも残らない
    let talk = d.talks.room(Room::Nemu);
    assert!(talk.lines.iter().all(|l| !l.text.contains("水族館")) && talk.topics.iter().all(|t| !t.keys.contains(&"水族館".to_string())));
    assert!(!d.brief().contains("水族館"));
    // 長期記憶を直したときも、直す前の話は言わない
    d.pass(10);
    let rev = d.rev();
    d.talks.room_mut(Room::Nemu).revised("- 犬を飼っている", "- 猫を飼っている。前は黒い鳥", d.now);
    assert_eq!(d.returned(rev, "黒い犬は元気？"), Verdict::Discard);
}

#[test]
fn test_10_secrets_stay_in_their_room() {
    let mut d = Desk::new();
    d.user("内緒だけど、転校するかもしれないんだ。パスワードは aaa111");
    d.nemu("転校のこと、だれにも言わないね");
    let saved = String::from_utf8(d.talks.saved()).unwrap();
    for (owner, room) in [(Owner::Nelka, Room::Nelka), (Owner::Nemu, Room::Group), (Owner::Nelka, Room::Group)] {
        let talk = d.talks.room(room);
        let text = [talk.recent(owner, 20, 0, d.now), talk.care(d.now)].concat().join("\n");
        assert!(text.is_empty(), "{text}");
    }
    assert!(d.talks.brief(Owner::Nelka, d.now).is_empty());
    // 同じ部屋でも文は持たず、残すファイルにも入れない
    assert!(!d.brief().contains("転校") && !d.brief().contains("aaa111"));
    assert!(!saved.contains("転校") && !saved.contains("aaa111"), "{saved}");
    // 診断にも本文は出ない
    d.pass(10);
    d.makes("お茶にしない？");
    assert!(!serde_json::to_string(&d.talks.traces).unwrap().contains("お茶"));
}

#[test]
fn a_question_or_a_wish_about_a_secret_is_not_kept() {
    let mut d = Desk::new();
    d.user("ないしょだけど、水族館の試験を受けるんだ");
    d.nemu("水族館の試験、いつなの？");
    d.user("内緒だけど、転校の話はしたくない");
    let saved = String::from_utf8(d.talks.saved()).unwrap();
    assert!(!saved.contains("水族館") && !saved.contains("転校"), "{saved}");
}

#[test]
fn saying_so_afterwards_hides_what_was_just_said() {
    let mut d = Desk::new();
    d.user("プリンを買ってきた");
    d.nemu("いいな");
    d.pass(1);
    d.user("大会は水族館であって、準優勝だった");
    d.nemu("水族館の大会、どうだった？");
    d.pass(1);
    d.user("今の内緒ね");
    let saved = String::from_utf8(d.talks.saved()).unwrap();
    assert!(!saved.contains("水族館") && !saved.contains("準優勝") && !d.brief().contains("水族館"), "{saved}");
    assert!(saved.contains("プリン"), "その前の話は残る：{saved}");
}

#[test]
fn what_follows_a_secret_stays_secret_until_the_topic_changes() {
    let mut d = Desk::new();
    d.user("内緒だけど、水族館の試験を受けた");
    d.nemu("水族館の試験かあ");
    d.pass(1);
    d.user("合格したよ");
    d.nemu("水族館、おめでとう");
    d.user("水族館は来月から");
    d.user("カレーを作った");
    d.nemu("カレーいいな");
    let saved = String::from_utf8(d.talks.saved()).unwrap();
    assert!(!saved.contains("水族館") && !saved.contains("合格"), "{saved}");
    assert!(saved.contains("カレーを作った") && saved.contains("カレーいいな"), "{saved}");
}

#[test]
fn what_comes_after_only_saying_it_is_a_secret_is_the_secret() {
    let mut d = Desk::new();
    d.user("内緒の話なんだけど");
    d.nemu("うん、なに？");
    d.user("実は来月、転校するんだ");
    d.nemu("転校かあ");
    d.user("カレーを作った");
    let saved = String::from_utf8(d.talks.saved()).unwrap();
    assert!(!saved.contains("転校") && saved.contains("カレーを作った"), "{saved}");
    // 「今の内緒ね」のあとの新しい話は、内緒ではない
    d.user("今の内緒ね");
    d.user("プリンを買ってきた");
    assert!(String::from_utf8(d.talks.saved()).unwrap().contains("プリンを買ってきた"));
}

#[test]
fn a_request_to_hush_takes_back_the_last_words() {
    let before = words::open_keys("来月、転校するんだ");
    for text in [
        "今の内緒ね", "さっきの話は秘密にして！", "これ、誰にも言わないでね。", "ないしょだよ", "今の話、ネルカには内緒ね", "今言ったことは内緒ね", "さっき言ったの内緒にして",
        "内緒にしててね", "内緒でお願いします", "誰にも言わないでほしい", "今のはなし、ないしょね", "今のは二人だけの秘密ね", "転校のことは内緒ね",
    ] {
        assert!(words::takes_back(text, &before), "{text}");
    }
    for text in ["内緒だけど、灯台に引っ越すんだ", "おやすみ", "この話は水族館の人には内緒ね", "パスワードは aaa111", "転校の準備をした"] {
        assert!(!words::takes_back(text, &before), "{text}");
    }
    assert!(words::asks_to_keep("パスワードのヒントは猫って覚えておいて"));
    assert!(!words::asks_to_keep("内緒だけど覚えておいて") && !words::asks_to_keep("パスワードは aaa111"));
    assert!(!words::asks_to_keep("前に話したの覚えてる？") && !words::asks_to_keep("パスワードは紙に書いてある"));
}

#[test]
fn test_11_restart() {
    let mut d = Desk::new();
    d.user("大会は準優勝だった");
    d.pass(10);
    d.makes("最近どんな音楽きいてるの？");
    d.book.notices.push(Notice::new("15時から会議だよ".into(), None, false));
    assert_eq!(d.chats(), 1);
    // 残したファイルから読み直す
    let (saved, book) = (d.talks.saved(), serde_json::to_vec(&d.book).unwrap());
    let mut e = Desk::new();
    e.now = d.now + Duration::minutes(30);
    e.talks.restore(&saved, e.now);
    e.book = serde_json::from_slice(&book).unwrap();
    restart(&mut e.book);
    assert_eq!(e.click(), ["15時から会議だよ"], "雑談は出し直さず、知らせは残る");
    // 起動し直しても、答えてもらったことは覚えている
    assert_eq!(e.makes("大会の結果どうだった？"), Verdict::Discard);
    // 前の版の tasks.json（`at`・`chat` がない）も読める
    let old: Book = serde_json::from_str(r#"{"nextId":1,"tasks":[],"notices":[{"text":"薬の時間だよ","resume":null}]}"#).unwrap();
    assert!(old.notices[0].chat.is_none() && old.notices[0].text == "薬の時間だよ");
    // 壊れたファイルなら、空から始める
    let mut broken = Talks::default();
    broken.restore(b"{", e.now);
    assert_eq!(broken.room(Room::Nemu).rev, 0);
}

#[test]
fn test_12_silence_keeps_the_wish() {
    let mut d = Desk::new();
    d.user("もうしんどい、悔しくて何もしたくない");
    // つらそうなあいだは、ふだん（5 分）より長く待つ
    d.pass(6);
    assert_eq!(d.hold(), Some("話したばかり"));
    d.pass(5);
    assert_eq!(d.hold(), None);
    // 頭脳が黙ると決めた。理由と、したかったこと（話を聞く）が残り、言ったことにはならない
    assert!(judge::is_silent("SILENT") && judge::is_silent("「SILENT」。") && !judge::is_silent("しーん"));
    d.talks.quiet(Room::Nemu, "quiet", "できたとき", "頭脳が、いまは話しかけないと決めた", d.now);
    let t = d.talks.traces.back().unwrap();
    assert_eq!((t.verdict, t.intent.as_str()), (Verdict::Silent, "Listen"));
    assert_eq!(d.talks.room(Room::Nemu).lines.len(), 1);
    // 必要度の低いひとことは黙る。気づかいは言える。どちらも行動意図を持つ
    assert_eq!(d.makes("雲が白いね\n［話題=雲｜知りたいこと=なし｜目的=共有｜必要度=低］"), Verdict::Silent);
    assert_eq!(d.talks.traces.back().unwrap().intent, "Explore");
    assert_eq!(d.makes("となりにいるね。\n［話題=なし｜知りたいこと=なし｜目的=気づかい｜必要度=高］"), Verdict::Deliver);
    assert_eq!(d.talks.traces.back().unwrap().intent, "Encourage");
    assert_eq!(d.click(), ["となりにいるね。"], "添えた情報は見せない");
    // そっとしておいてほしいと言われたら、待つ
    d.user("ちょっとそっとしておいて");
    d.pass(60);
    assert!(d.hold().is_some());
    d.pass(130);
    assert!(d.hold().is_none());
}

#[test]
fn test_13_still_talks() {
    // ふだんの会話のあとの、いろいろな話しかけ方
    let before: &[&[&str]] = &[&[], &["お昼はラーメンにしたよ"], &["大会は準優勝だった", "うれしい！"], &["レポートやっと終わった"]];
    let lines = [
        "外の雲がきれいだよ",
        "ねえ、最近どんな音楽きいてるの？",
        "前に話してた猫の動画、また見たいな",
        "肩こってない？ちょっと伸びしよ",
        "ネム、新しいおやつを見つけたんだ",
        "週末の映画、楽しみだね",
        "その帽子の話、もっと聞かせて",
    ];
    let mut d;
    for said in before {
        for line in lines {
            d = Desk::new();
            said.iter().for_each(|s| d.user(s));
            d.pass(6);
            assert_eq!(d.makes(line), Verdict::Deliver, "{said:?} → {line}（{}）", d.why());
            assert_eq!(d.click(), [line]);
        }
    }
    // 1 日じゅう話しかけても、別の話なら止まらない
    d = Desk::new();
    for line in lines {
        d.pass(60);
        assert_eq!(d.makes(line), Verdict::Deliver, "{line}（{}）", d.why());
        assert_eq!(d.click(), [line]);
    }
    // 次の朝には、同じ形の問いかけもできる
    d.nemu("今日やりたいことある？");
    d.user("レポート書きたい");
    d.now = at(11, 9, 0);
    assert_eq!(d.makes("おはよう！今日やりたいことを1つ教えて"), Verdict::Deliver, "{}", d.why());
    // 「まだ」と言われた結果も、出たと聞けば話せる
    d.nemu("検定の結果どうだった？");
    d.user("まだわからない");
    d.pass(30);
    assert_eq!(d.makes("検定の結果、出た？"), Verdict::Discard);
    d.user("検定の結果、出たよ");
    d.pass(10);
    assert_eq!(d.makes("検定の結果、どうだった？"), Verdict::Deliver, "{}", d.why());
}

#[test]
fn test_14_at_the_same_time() {
    for round in 0..60 {
        let mut first = Desk::new();
        first.book.notices.push(Notice::new("15時から会議だよ".into(), None, false));
        first.makes("大会の結果どうだった？");
        // アプリと同じ順番（「！」の記録 → 短期記憶）で鍵をかける
        let book = Arc::new(Mutex::new(std::mem::take(&mut first.book)));
        let talks = Arc::new(Mutex::new(std::mem::take(&mut first.talks)));
        let now = first.now;
        let gate = Arc::new(Barrier::new(6));
        let mut hands = Vec::new();
        for who in 0..6 {
            let (book, talks, gate) = (book.clone(), talks.clone(), gate.clone());
            hands.push(std::thread::spawn(move || -> (Vec<String>, bool) {
                gate.wait();
                match who {
                    // 「！」を 3 か所から同時に押す
                    0..=2 => {
                        let mut book = book.lock().unwrap();
                        // 結果を話したあとなら、出してはいけない
                        let told = |t: &Talks| t.room(Room::Nemu).facts.iter().any(|f| !f.void);
                        let mut late = false;
                        let out = take_in(&mut book, |c, line| {
                            let mut talks = talks.lock().unwrap();
                            let known = told(&talks);
                            let v = talks.commit(c, line, false, now).verdict;
                            late |= known && v == Verdict::Deliver;
                            v
                        });
                        (out.into_iter().map(|n| n.text).collect(), late)
                    }
                    // 使う人が結果を話す
                    3 => {
                        talks.lock().unwrap().room_mut(Room::Nemu).heard("大会は準優勝だった", &[], now);
                        (vec![], false)
                    }
                    // 見直しと、新しい候補
                    4 => {
                        drop_stale(&mut book.lock().unwrap(), |c, t| talks.lock().unwrap().judge(c, t, false, "見直し", now).verdict);
                        (vec![], false)
                    }
                    _ => {
                        let origin = Origin { id: "b".into(), room: Room::Nemu, from: "quiet", rev: 0, gap: 5 };
                        let line = "昨日の大会、結果出た？";
                        let c = judge::candidate(talks.lock().unwrap().room(Room::Nemu), origin, line, &judge::Meta::default(), now);
                        propose_in(&mut book.lock().unwrap(), c, line, |c, t| talks.lock().unwrap().judge(c, t, false, "できたとき", now).verdict);
                        (vec![], false)
                    }
                }
            }));
        }
        let results: Vec<_> = hands.into_iter().map(|h| h.join().unwrap()).collect();
        let lines: Vec<&String> = results.iter().flat_map(|(l, _)| l).collect();
        assert!(results.iter().all(|(_, late)| !late), "{round}: 古い状態のまま出した");
        assert_eq!(lines.iter().filter(|l| l.contains("会議")).count(), 1, "{round}: 知らせはちょうど 1 回");
        assert!(lines.iter().filter(|l| l.contains("大会")).count() <= 1, "{round}: 同じ質問を 2 回出した");
        let talks = talks.lock().unwrap();
        let talk = talks.room(Room::Nemu);
        assert_eq!(talk.facts.len(), 1);
        let shown = lines.iter().filter(|l| l.contains("大会")).count();
        assert_eq!(talk.lines.iter().filter(|l| !l.user).count(), shown, "{round}: 見せたものだけを、言ったことにする");
        assert!(book.lock().unwrap().notices.iter().filter(|n| n.chat.is_some()).count() <= 1);
    }
}

/// 通知で見せて、返事のなかった質問は、聞いたこととして扱う
#[test]
fn toasted_questions_are_not_asked_again() {
    let mut d = Desk::new();
    d.makes("大会の結果どうだった？");
    d.book.notices[0].chat.as_mut().unwrap().shown = true;
    d.pass(200);
    d.refresh();
    assert_eq!(d.chats(), 0);
    assert_eq!(d.makes("昨日の大会、結果出た？"), Verdict::Discard);
}

#[test]
fn old_lines_expire_and_days_stay_right() {
    let mut d = Desk::new();
    d.now = at(10, 23, 30);
    d.makes("昨日の映画、どんな話だったの？");
    d.pass(40);
    d.refresh();
    assert_eq!(d.chats(), 0, "日をまたいだ「昨日」は言わない");
    // 「昨日」は、言った日から見た日付で残る
    d.user("昨日の大会、準優勝だった");
    d.now = at(13, 9, 0);
    assert!(d.brief().contains("3月10日のこと"), "{}", d.brief());
}

/// 大きさと速さ。`--nocapture` で数字を出す
#[test]
fn stays_small_and_fast() {
    let mut d = Desk::new();
    let mut heard = Vec::new();
    let mut judged = Vec::new();
    for i in 0..2000 {
        d.pass(3);
        let n = i % 50;
        let t = std::time::Instant::now();
        d.user(&format!("今日は企画{n}の大会が{n}位で終わって、友だちと長い時間かけて作品{n}の話をしたんだ。{}", "とても楽しかった。".repeat(12)));
        heard.push(t.elapsed().as_micros());
        d.nemu(&format!("作品{n}、どんなところを評価されたの？{}", "もっと聞きたいな。".repeat(12)));
        let t = std::time::Instant::now();
        d.makes(&format!("映画{n}の結果どうだった？"));
        judged.push(t.elapsed().as_micros());
    }
    // 3 部屋とも、いっぱいにする
    let full = d.talks.rooms[0].clone();
    d.talks.rooms = [full.clone(), full.clone(), full];
    let talk = d.talks.room(Room::Nemu);
    assert!(talk.lines.len() <= LINES && talk.topics.len() <= TOPICS && talk.facts.len() <= FACTS && talk.questions.len() <= QUESTIONS);
    let saved = d.talks.saved().len();
    let traces = serde_json::to_vec(&d.talks.traces).unwrap().len();
    heard.sort_unstable();
    judged.sort_unstable();
    let p95 = |v: &[u128]| v[v.len() * 95 / 100];
    println!("短期記憶 3 部屋={saved}B 判断の記録={traces}B 聞く p95={}us 判断 p95={}us", p95(&heard), p95(&judged));
    // 残せる大きさ（64 KB）に収まる
    assert!(saved < 64 * 1024, "{saved}");
    assert!(saved + traces < 200 * 1024);
    #[cfg(windows)]
    {
        let t = std::time::Instant::now();
        let sealed = seal(&d.talks.saved()).unwrap();
        println!("暗号化したファイル={}B 暗号化={}us", sealed.len(), t.elapsed().as_micros());
        assert_eq!(unseal(&sealed).unwrap(), d.talks.saved());
        assert!(!sealed.windows("大会".len()).any(|w| w == "大会".as_bytes()));
    }
}

/// まだ言い終わったと決まっていないことばでも、手がかりは同じになる。決まるまでは何も覚えない（決定 071）
#[test]
fn words_not_finished_yet_give_the_same_cues_and_leave_nothing() {
    let said = "仕事の話はもうしたくない";
    let cues = |conversation, when| for_chat(Owner::Nelka, Room::Nelka, conversation, false, None, when);
    let early = cues(1, When::Ahead(said));
    assert!(!early.is_empty());
    assert_eq!(cues(2, When::Now), "", "覚えていない");
    heard(Room::Nelka, said, &[]);
    assert_eq!(cues(1, When::After { told: true }), "", "先に渡したものと同じ");
    assert_eq!(cues(2, When::Now), early);
}

/// 先に渡した手がかりが要らなくなったら、そう伝える。先に渡していなければ何も言わない（決定 071）
#[test]
fn cues_that_no_longer_hold_are_taken_back() {
    let mut sent = (1, "前の手がかり".to_string());
    assert!(When::After { told: true }.gone("いまの手がかり", 1, &mut sent).is_none());
    assert!(When::After { told: false }.gone("", 1, &mut sent).is_none());
    assert!(When::Now.gone("", 1, &mut sent).is_none());
    assert_eq!(sent.1, "前の手がかり");
    assert!(When::After { told: true }.gone("", 1, &mut sent).is_some());
    assert_eq!(sent, (1, String::new()), "次に同じ手がかりが要れば、また渡す");
}

/// 終わった話・外してほしい条件・箱庭か現実かを、頭脳に伝える（ことばは架空）
#[test]
fn a_short_yes_points_back_to_the_offer() {
    let mut desk = Desk::new();
    let state = |desk: &Desk| desk.talks.room(Room::Nemu).offered(Owner::Nemu).unwrap_or_default();
    desk.user_in(Room::Nemu, "植物の育て方が気になる");
    desk.talks.room_mut(Room::Nemu).said(Owner::Nemu, &format!("{}調べてまとめようか？", "長い前置き。".repeat(30)), Source::Chat, false, desk.now);
    desk.pass(1);
    desk.user_in(Room::Nemu, "ちょっと頼むわ");
    assert!(state(&desk).contains("申し出「調べてまとめようか」への返事"), "{}", state(&desk));
    // 次のことばには付けない
    desk.pass(1);
    desk.user_in(Room::Nemu, "うん");
    assert!(!state(&desk).contains("申し出"), "{}", state(&desk));
    // 断り・ほかの話には付けない
    for reply in ["いや、いいや", "今日は雨だね", "ううん", "もういいよ", "自分でやってみる"] {
        desk.talks.room_mut(Room::Nemu).said(Owner::Nemu, "音楽でもかけようか？", Source::Chat, false, desk.now);
        desk.user_in(Room::Nemu, reply);
        assert!(!state(&desk).contains("申し出"), "{reply}");
    }
    // ほかの子の申し出には付けない
    desk.talks.room_mut(Room::Nemu).said(Owner::Nelka, "調べようか？", Source::Chat, false, desk.now);
    desk.user_in(Room::Nemu, "頼む");
    assert_eq!(state(&desk), "");
    for not in ["そうか。それは大変だったね", "そうか？", "晩ごはんは何にしようか？"] {
        assert_eq!(words::offer(not), None, "{not}");
    }
    assert!(words::offer("調べましょうか？").is_some());
}

#[test]
fn state_of_the_talk_is_told() {
    let mut desk = Desk::new();
    let state = |desk: &Desk, fresh| desk.talks.room(Room::Nemu).state(fresh, desk.now).join("\n");
    desk.user("文化祭の結果、優勝したよ");
    assert!(!state(&desk, false).contains("もう聞いた結果"), "言われたばかりのことは、終わった話にしない");
    desk.pass(2);
    desk.user("駅前以外でおすすめのお店ある？ 喫茶ミナトはもう行った。");
    desk.pass(1);
    let told = state(&desk, false);
    assert!(told.contains("もう聞いた結果") && told.contains("優勝"), "{told}");
    assert!(told.contains("駅前以外") && told.contains("喫茶ミナトはもう行った"), "{told}");
    assert!(!state(&desk, true).contains("もう聞いた結果"), "新しい会話のはじめは、最近のやりとりに入る");
    desk.user("開発の続きをやるね");
    assert!(state(&desk, false).contains("現実のこと"));
    desk.user("箱庭の部屋の開発はどう？");
    assert!(state(&desk, false).contains("箱庭の中のこと"));
    desk.talks.forget(&["喫茶ミナト".to_string()], desk.now);
    assert!(!state(&desk, false).contains("喫茶ミナト"), "忘れたことは、状態からも消える");
    desk.user("さっきの条件はなしで");
    assert!(!state(&desk, false).contains("外してほしい"));
    desk.user("映画館以外がいい");
    desk.pass(13 * 60);
    desk.user("ただいま");
    assert!(!state(&desk, false).contains("映画館"), "半日で忘れる");
}

#[test]
fn a_question_about_having_been_is_not_a_condition() {
    assert!(words::conditions("あの公園、行ったことある？").is_empty());
    assert_eq!(words::conditions("あの公園は行ったことある。").len(), 1);
    assert_eq!(words::conditions("辛いもの以外で！").len(), 1);
    assert!(words::conditions("今日はいい天気だね").is_empty());
}

#[test]
fn a_secret_condition_is_not_told() {
    let mut desk = Desk::new();
    desk.user("内緒なんだけど、青空商店街以外で探したい");
    assert!(!desk.talks.room(Room::Nemu).state(false, desk.now).join("\n").contains("青空商店街"));
}

#[test]
fn secrets_and_forgetting_leave_no_condition_text() {
    let mut desk = Desk::new();
    desk.user("内緒なんだけど、青空商店街以外で探したい");
    desk.user("川ぞいのカフェ以外がいい");
    desk.user("今の内緒ね");
    assert!(desk.talks.room(Room::Nemu).conditions.is_empty(), "内緒の条件は、文を残さない");
    desk.user("喫茶ミナトはもう行った。");
    desk.user("喫茶ミナトはもう行ったのは忘れて");
    assert!(desk.talks.room(Room::Nemu).conditions.is_empty());
    desk.user("条件は禁煙で、チェーン店はなしで");
    assert_eq!(desk.talks.room(Room::Nemu).conditions.len(), 1, "条件を言っただけでは、解除にしない");
}

#[test]
fn old_or_negated_garden_words_do_not_count() {
    let mut desk = Desk::new();
    let state = |desk: &Desk| desk.talks.room(Room::Nemu).state(false, desk.now).join("\n");
    desk.user("箱庭じゃなくて仕事の話ね");
    assert!(state(&desk).contains("現実のこと") && !state(&desk).contains("箱庭の中"));
    desk.pass(3 * 24 * 60);
    assert!(state(&desk).is_empty(), "何日も前の発言は、いまの話にしない");
}
