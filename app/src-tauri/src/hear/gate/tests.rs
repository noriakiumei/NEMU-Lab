use super::*;

const NONE: Around = Around { call: false, since: None, asked: false };
const CALL: Around = Around { call: true, since: None, asked: false };
const fn soon(call: bool) -> Around {
    Around { call, since: Some(4.0), asked: false }
}
const fn asked(call: bool) -> Around {
    Around { call, since: Some(4.0), asked: true }
}
const fn later(call: bool) -> Around {
    Around { call, since: Some(22.0), asked: false }
}

fn passes(text: &str, around: Around) -> bool {
    judge(&Limits::default(), Voice::Mine, text, around).pass
}

/// 作った例文（実際の会話ではない）：NEMU. に話しかけた声
const FOR_NEMU: [(&str, Around); 46] = [
    // 通話中・名前を呼ぶ
    ("ネム、明日の天気教えて。", CALL),
    ("ねえネム、今何時？", CALL),
    ("ネムちゃん、音楽止めて。", CALL),
    ("ちょっとごめん。ネム、タイマー3分セットして。", CALL),
    ("ありがとうネム。", CALL),
    ("ネム聞いてよ。", CALL),
    ("ネルカ、こっち来て。", CALL),
    ("ネムはどう思う？", CALL),
    ("今のどう思う、ネム。", CALL),
    ("おはよう、ネム。", CALL),
    // 通話中・会話の続き
    ("じゃあ、明後日は？", soon(true)),
    ("ありがとう。", soon(true)),
    ("もっと詳しく教えて。", soon(true)),
    ("それって何時から？", soon(true)),
    ("違う、そっちじゃなくて。", soon(true)),
    ("もう一回言って。", soon(true)),
    ("それも調べて。", soon(true)),
    ("なるほど、わかった。", soon(true)),
    ("そうなんだ、すごいね。", soon(true)),
    ("カレーがいいな。", asked(true)),
    ("うん。", asked(true)),
    ("いや、いらない。", asked(true)),
    ("明日の3時。", asked(true)),
    ("それで、天気はどうなの？", later(true)),
    ("その曲かけて。", later(true)),
    // 通話していない
    ("明日の天気教えて。", NONE),
    ("今何時？", NONE),
    ("音楽かけて。", NONE),
    ("ただいま。", NONE),
    ("おはよう。", NONE),
    ("これってどういう意味？", NONE),
    ("この問題の解き方を教えてくれない？", NONE),
    ("ネム、疲れたよ。", NONE),
    ("今日は学校で発表があったんだ。", NONE),
    ("聞いてほしいことがあるんだけど。", NONE),
    ("5分たったら起こして。", NONE),
    ("今日は疲れたよ。", soon(false)),
    ("うん、そうだね。", soon(false)),
    ("僕もそう思う。", soon(false)),
    ("明日は早く起きるよ。", soon(false)),
    ("それで怒られちゃってさ。", soon(false)),
    ("ラーメン食べた。", asked(false)),
    ("まだ決めてない。", asked(false)),
    ("ほかにはある？", later(false)),
    ("それ、もう少し教えて。", later(false)),
    ("でもやっぱり不安なんだよね。", later(false)),
];

/// 作った例文：使う人の声だが、NEMU. に話しかけていない
const NOT_FOR_NEMU: [(&str, Around); 50] = [
    // 友達との通話（いちばん多いはず）
    ("え、今どこ？", CALL),
    ("それな。", CALL),
    ("今日何時からやる？", CALL),
    ("画面共有して。", CALL),
    ("後ろ後ろ、敵いるよ。", CALL),
    ("ちょっと待って、今行く。", CALL),
    ("田中くん、回復ちょうだい。", CALL),
    ("やばい、死んだ。", CALL),
    ("それ見せて。", CALL),
    ("明日学校だるいな。", CALL),
    ("宿題終わった？", CALL),
    ("おはよう。", CALL),
    ("おやすみ、また明日。", CALL),
    ("その曲いいよね。", CALL),
    ("何それ、教えてよ。", CALL),
    ("明日の天気やばいらしいよ。", CALL),
    ("うん、うん、そうそう。", CALL),
    ("あのゲームもう買った？", CALL),
    ("ありがとう、助かった。", CALL),
    ("ネムがさっき変なこと言ってた。", CALL),
    ("ネムっていうキャラがいてさ。", CALL),
    ("今ネムに聞いてる。", CALL),
    ("次どこ行く？", CALL),
    ("リンク送って。", CALL),
    ("誰か来た？", CALL),
    ("眠いからもう寝るわ。", CALL),
    ("音楽の先生がさ、面白くて。", CALL),
    ("音楽流してもいい？", CALL),
    ("それで先生に怒られた。", CALL),
    ("わかった、今行く。", CALL),
    // NEMU. と話したすぐあとに、友達へ戻った
    ("ごめんごめん、ネムと話してた。", soon(true)),
    ("で、さっきの続きなんだけど。", soon(true)),
    ("やばい、敵来た。", soon(true)),
    ("佐藤さん、今どこ？", soon(true)),
    ("それなー。", soon(true)),
    ("え、今どこにいるの？", soon(true)),
    ("了解、行くわ。", soon(true)),
    ("雨らしいよ。", soon(true)),
    ("え、まじで？", later(true)),
    ("今日何時までやる？", later(true)),
    ("ちょっとトイレ行ってくる。", later(true)),
    // 通話していないときのひとりごと
    ("やばい、負けた。", NONE),
    ("えっと、どこに置いたかな。", NONE),
    ("よし、できた。", NONE),
    ("うわ、また雨か。", NONE),
    ("ここをこうして、こう。", NONE),
    ("あー、疲れた。", NONE),
    ("くそ、なんでだよ。", NONE),
    ("あれ、違うな。", NONE),
    ("うーん、難しい。", NONE),
];

/// 取りこぼしと誤反応を、両方数える。数は決定 083 に書いた。どちらかが増える直しは、ここで落ちる
#[test]
fn misses_and_false_replies_are_both_counted() {
    let missed: Vec<_> = FOR_NEMU.iter().filter(|(text, around)| !passes(text, *around)).map(|(text, _)| text).collect();
    let wrong: Vec<_> = NOT_FOR_NEMU.iter().filter(|(text, around)| passes(text, *around)).map(|(text, _)| text).collect();
    println!("取りこぼし {} / {}：{missed:?}\n誤反応 {} / {}：{wrong:?}", missed.len(), FOR_NEMU.len(), wrong.len(), NOT_FOR_NEMU.len());
    assert!(missed.len() <= 4 && wrong.len() <= 2);
}

#[test]
fn a_voice_is_mine_another_or_too_short_to_tell() {
    let limits = Limits::default();
    assert_eq!(voice(&limits, Some(0.6), 0.8), Voice::Mine);
    assert_eq!(voice(&limits, Some(0.1), 3.0), Voice::Other);
    assert_eq!(voice(&limits, Some(0.1), 0.8), Voice::Short);
    assert_eq!(voice(&limits, None, 0.2), Voice::Short);
    assert_eq!(voice(&limits, None, 3.0), Voice::Any, "点数を出せないときは、今までどおり聞く");
    assert_eq!(voice(&Limits { voice_on: false, ..limits }, Some(0.0), 3.0), Voice::Any);
}

#[test]
fn another_voice_gets_no_answer_even_by_name() {
    let limits = Limits::default();
    let why = |voice, text, around| judge(&limits, voice, text, around).why;
    assert_eq!(why(Voice::Other, "ネム、音楽止めて。", soon(false)), Why::OtherVoice);
    // 短い声は、名前か、会話の続きのときだけ
    assert_eq!(why(Voice::Short, "今何時？", NONE), Why::ShortVoice);
    assert_eq!(why(Voice::Short, "ネム。", CALL), Why::Called);
    assert_eq!(why(Voice::Short, "うん。", asked(true)), Why::GoingOn);
    assert_eq!(why(Voice::Mine, "今何時？", NONE), Why::Asking);
    assert_eq!(why(Voice::Mine, "今何時？", CALL), Why::NotForNemu);
    // どちらもオフなら、何でも聞く
    let off = Limits { voice_on: false, words_on: false, ..limits };
    assert!(judge(&off, voice(&off, Some(0.0), 9.0), "それな。", CALL).pass);
}

#[test]
fn limits_from_the_screen_stay_in_range() {
    let odd = Limits { voice: f32::NAN, words: 9.0, ..Limits::default() }.kept();
    assert_eq!((odd.voice, odd.words), (0.32, 0.8));
    let old: Limits = serde_json::from_str(r#"{"voice_on":false}"#).unwrap();
    assert_eq!(old, Limits { voice_on: false, ..Limits::default() }, "書いていないものは、はじめの値");
}

#[test]
fn a_conversation_goes_on_for_a_while_after_nemu_spoke() {
    turned_away();
    let now = Instant::now();
    assert_eq!(around(now, false, None, true), CALL);
    assert_eq!(around(now, true, None, true).since, Some(0.0), "考えている・話しているあいだ");
    told("カレーとラーメン、どっちにする？");
    let after = |seconds: u64| Instant::now() + Duration::from_secs(seconds);
    let talk = around(after(5), false, None, false);
    assert!(talk.asked && (4.9..5.2).contains(&talk.since.unwrap()));
    // 読み終えたところから数える
    let read = around(after(25), false, Some(after(20)), false);
    assert!((4.9..5.2).contains(&read.since.unwrap()));
    assert_eq!(around(after(40), false, None, false).since, None);
    told("おやすみ。いい夢見てね。");
    assert!(!around(after(1), false, None, false).asked);
    turned_away();
    assert_eq!(around(after(1), false, None, false), NONE);
}
