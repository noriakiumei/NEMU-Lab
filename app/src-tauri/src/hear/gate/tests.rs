use super::*;

/// 通話中か・NEMU. が話し終えてからの秒数・たずねて終わったか
type Set = (bool, Option<f32>, bool);

const NONE: Set = (false, None, false);
const CALL: Set = (true, None, false);
const fn soon(call: bool) -> Set {
    (call, Some(4.0), false)
}
const fn asked(call: bool) -> Set {
    (call, Some(4.0), true)
}
const fn later(call: bool) -> Set {
    (call, Some(22.0), false)
}

fn at((call, since, asked): Set) -> Around {
    Around { call, since, asked, ..Default::default() }
}

fn passes(text: &str, set: Set) -> bool {
    judge(&Limits::default(), Voice::Mine, text, &at(set)).pass
}

/// 作った例文（実際の会話ではない）：NEMU. に話しかけた声
const FOR_NEMU: [(&str, Set); 46] = [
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
const NOT_FOR_NEMU: [(&str, Set); 50] = [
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
    // 取りこぼし 22 のうち 16 は通話中（名前を呼んだときだけ通す。決定 100）。残り 6 は、手がかりのないひとこと
    assert!(missed.len() <= 22 && wrong.is_empty());
}

#[test]
fn a_voice_is_mine_another_or_unsure() {
    let limits = Limits::default();
    assert_eq!(voice(&limits, Some(Some(0.6)), 0.8), Voice::Mine);
    assert_eq!(voice(&limits, Some(Some(0.1)), 3.0), Voice::Other);
    // 境のあたりは、本人の声に別の声が重なったところかもしれない
    assert_eq!(voice(&limits, Some(Some(0.19)), 3.0), Voice::Other);
    assert_eq!(voice(&limits, Some(Some(0.21)), 3.0), Voice::Unsure);
    assert_eq!(voice(&limits, Some(Some(0.35)), 3.0), Voice::Unsure);
    assert_eq!(voice(&limits, Some(Some(0.36)), 3.0), Voice::Mine);
    assert_eq!(voice(&limits, Some(Some(0.1)), 0.8), Voice::Unsure);
    assert_eq!(voice(&limits, Some(None), 0.2), Voice::Unsure);
    assert_eq!(voice(&limits, None, 0.2), Voice::Any, "モデルを読めないときは、短くても今までどおり");
    assert_eq!(voice(&limits, None, 3.0), Voice::Any, "点数を出せないときは、今までどおり聞く");
    assert_eq!(voice(&Limits { voice_on: false, ..limits }, Some(Some(0.0)), 3.0), Voice::Any);
}

#[test]
fn another_voice_gets_no_answer_even_by_name() {
    let limits = Limits::default();
    let why = |voice, text, set| judge(&limits, voice, text, &at(set)).why;
    assert_eq!(why(Voice::Other, "ネム、音楽止めて。", soon(false)), Why::OtherVoice);
    // 決められない声は、名前を呼んだときだけ
    assert_eq!(why(Voice::Unsure, "今何時？", NONE), Why::UnsureVoice);
    assert_eq!(why(Voice::Unsure, "ネム。", CALL), Why::Called);
    assert_eq!(why(Voice::Unsure, "うん。", asked(false)), Why::UnsureVoice);
    // 通話中は、会話の続きでも、名前を呼んだときだけ
    assert_eq!(why(Voice::Mine, "もっと詳しく教えて。", soon(true)), Why::Crowd);
    assert_eq!(why(Voice::Mine, "うん。", asked(false)), Why::GoingOn, "たずねた答えは、手がかりがなくても聞く");
    assert_eq!(why(Voice::Mine, "僕もそう思う。", soon(false)), Why::NotForNemu, "時間だけでは通さない");
    assert_eq!(why(Voice::Mine, "今何時？", NONE), Why::Asking);
    assert_eq!(why(Voice::Mine, "今何時？", CALL), Why::Crowd);
    // どちらもオフなら、何でも聞く
    let off = Limits { voice_on: false, words_on: false, ..limits };
    assert!(judge(&off, voice(&off, Some(Some(0.0)), 9.0), "それな。", &at(CALL)).pass);
}

#[test]
fn an_unsure_voice_cuts_in_only_by_name() {
    let on = Limits::default();
    let off = Limits { words_on: false, ..on };
    let cuts = |limits: &Limits, voice, seconds, text| may_cut_in(limits, || voice, seconds, text, true);
    for limits in [&on, &off] {
        assert!(cuts(limits, Voice::Mine, 1.0, "ネム、違うよ。"));
        assert!(cuts(limits, Voice::Unsure, 2.0, "ネム、違うよ。"), "ことばで見分けないときも、名前は聞く");
        assert!(!cuts(limits, Voice::Unsure, 1.0, "ネム、違うよ。"), "短い声では決めない");
        assert!(!cuts(limits, Voice::Unsure, 2.0, "それでさ、昨日の試合。"));
        assert!(!cuts(limits, Voice::Other, 2.0, "ネム、違うよ。"));
    }
    assert!(!cuts(&on, Voice::Mine, 2.0, "それでさ、昨日の試合。"));
    assert!(cuts(&off, Voice::Mine, 2.0, "それでさ、昨日の試合。"));
}

#[test]
fn limits_from_the_screen_stay_in_range() {
    let odd = Limits { voice: f32::NAN, words: 9.0, ..Limits::default() }.kept();
    assert_eq!((odd.voice, odd.words), (0.36, 0.8));
    let old: Limits = serde_json::from_str(r#"{"voice_on":false}"#).unwrap();
    assert_eq!(old, Limits { voice_on: false, ..Limits::default() }, "書いていないものは、はじめの値");
}

#[test]
fn a_conversation_goes_on_for_a_while_after_nemu_spoke() {
    turned_away(Instant::now());
    let now = Instant::now();
    assert_eq!(around(now, false, None, true), at(CALL));
    assert_eq!(around(now, true, None, true).since, Some(0.0), "考えている・話しているあいだ");
    told("カレーとラーメン、どっちにする？");
    let after = |seconds: u64| Instant::now() + Duration::from_secs(seconds);
    let talk = around(after(5), false, None, false);
    assert!(talk.asked && (4.8..5.2).contains(&talk.since.unwrap()));
    // 読み終えたところから数える
    let read = around(after(25), false, Some(after(20)), false);
    assert!((4.8..5.2).contains(&read.since.unwrap()));
    assert_eq!(around(after(40), false, None, false).since, None);
    told("おやすみ。いい夢見てね。");
    assert!(!around(after(1), false, None, false).asked);
    // 返事が届く前から友達と話していたことばは、返事への答えではない
    told("どっちにする？");
    let before = around(Instant::now().checked_sub(Duration::from_secs(4)).unwrap(), false, None, true);
    assert!(before.busy && !before.asked);
    turned_away(Instant::now().checked_sub(Duration::from_secs(1)).unwrap());
    assert!(around(after(1), false, None, true).since.is_some(), "そのあとに NEMU. が言った");
    turned_away(Instant::now());
    assert_eq!(around(after(1), false, None, false), at(NONE));
}

/// 決まりを読んでいない別の AI が、先に書いた例文（文・NEMU. に話したか・通話中か・話し終えてからの秒数・たずねて終わったか）
const BLIND: [(&str, bool, bool, Option<f32>, bool); 40] = [
    ("ネム今何時", true, true, None, false),
    ("ねむちょっとタイマー3分かけて", true, true, None, false),
    ("眠明日の天気教えて", true, true, None, false),
    ("ねえネムこのボスの弱点って何", true, true, None, false),
    ("じゃあそれでお願い", true, true, Some(4.0), true),
    ("うんそっちの方がいいかな", true, true, Some(3.0), true),
    ("えっともう一回言って", true, true, Some(5.0), false),
    ("さっきのやつもうちょっと詳しく教えて", true, true, Some(12.0), false),
    ("音楽止めて", true, true, None, false),
    ("あのさネムさっき頼んだやつ終わった", true, true, Some(95.0), false),
    ("2番目のやつで", true, true, Some(6.0), true),
    ("いやそうじゃなくて明日の方", true, true, Some(4.0), false),
    ("今日の予定って何があったっけ", true, false, None, false),
    ("ありがとう助かった", true, true, Some(3.0), false),
    ("ネムうるさいちょっと静かにして", true, true, Some(1.0), false),
    ("メモしといて牛乳買うって", true, false, Some(40.0), false),
    ("ごめんネムやっぱ今のなし", true, true, Some(7.0), false),
    ("はい", true, false, Some(2.0), true),
    ("大阪までどれくらいかかるか調べてくれる", true, false, None, false),
    ("それって無料で使えるの", true, false, Some(9.0), false),
    ("やばいやばい後ろから来てる", false, true, None, false),
    ("それ昨日も言ってたじゃん", false, true, Some(8.0), false),
    ("ちょっと待って今回復する", false, true, Some(3.0), false),
    ("え何時からやる", false, true, None, false),
    ("ネムがさ昨日変なこと言っててさ", false, true, None, false),
    ("めっちゃ眠いんだけど", false, true, None, false),
    ("うんうんわかる", false, true, Some(5.0), true),
    ("お前それ取っといて", false, true, Some(15.0), false),
    ("右の部屋見てきてくれない", false, true, None, false),
    ("あーもうなんでだよ", false, false, None, false),
    ("今うちのAIがしゃべっただけ気にしないで", false, true, Some(4.0), false),
    ("じゃあ次のマップ行こうか", false, true, Some(6.0), false),
    ("明日バイト何時まで", false, true, Some(30.0), false),
    ("いや違うそっちじゃなくて左左", false, true, Some(2.0), false),
    ("えーと鍵どこ置いたっけな", false, false, Some(50.0), false),
    ("眠くなってきたしそろそろ落ちるわ", false, true, None, false),
    ("それ調べたら出てくるよ", false, true, Some(10.0), true),
    ("よし勝った", false, false, Some(7.0), false),
    ("ネムに聞いてみるからちょっと待ってて", false, true, None, false),
    ("教えてくれてありがとうまじ助かる", false, true, Some(20.0), false),
];

/// 句読点のない文字起こしを、名前と句読点を直してから見分ける
#[test]
fn sentences_written_without_seeing_the_rules_are_counted_too() {
    let wrong = |for_nemu: bool| -> Vec<&str> {
        let judged = BLIND.iter().filter(|row| row.1 == for_nemu).map(|&(text, _, call, since, asked)| (text, passes(&crate::hear::words::write(text, &[], &[], &[], 16_000), (call, since, asked))));
        judged.filter(|(_, pass)| *pass != for_nemu).map(|(text, _)| text).collect()
    };
    let (missed, false_replies) = (wrong(true), wrong(false));
    println!("取りこぼし {} / 20：{missed:?}\n誤反応 {} / 20：{false_replies:?}", missed.len(), false_replies.len());
    // 取りこぼしは、通話中に名前を呼んでいないものと、手がかりのないもの（決定 100）
    assert!(missed.len() <= 9 && false_replies.is_empty());
}

/// 通話しながら返事を待つ・聞くあいだに、友達へ言ったことでは、止まらず、送らない
#[test]
fn while_nemu_is_busy_on_a_call_only_her_name_or_a_correction_gets_through() {
    let busy = |call| Around { call, since: Some(0.0), busy: true, about: ["天気".to_string()].into(), ..Default::default() };
    let passes = |text, call| judge(&Limits::default(), Voice::Mine, text, &busy(call)).pass;
    for text in ["今日何時からやる？", "それ見せて。", "ありがとう。", "天気やばいね。", "違う、そっちじゃない。"] {
        assert!(!passes(text, true), "{text}");
    }
    assert!(passes("ネム、もういいよ。", true) && passes("ネム止めて。", true));
    assert!(passes("今日何時からやる？", false) && passes("ありがとう。", false), "通話していなければ、今までどおり割り込める");
}

/// 文字起こしが「、」を落としても、名前のあとの頼みを助詞と取り違えない
#[test]
fn a_name_followed_by_an_order_is_a_call() {
    for text in ["ネムもう一回言って", "ネムもっと教えて", "ネムとめて", "ネムだまって", "ネムはやく", "ネムでもさあ", "ねえネムちゃん聞いて", "起きてネム"] {
        assert_eq!(called(text), Some(true), "{text}");
    }
    for text in ["ネムが言ってた", "ネムちゃんの声", "ネムって知ってる", "ネムみたいな子", "ネルカとネム", "ネムと話してた", "ネムも来た"] {
        assert_eq!(called(text), Some(false), "{text}");
    }
    assert_eq!(called("眠いね"), None);
}

/// NEMU. が言ったことの話なら、会話の続きとみやすい
#[test]
fn the_same_topic_counts_as_going_on() {
    assert_eq!(&*subjects("今日の天気は雨で、カレーが人気だよ。ネムも食べたい。"), ["カレー", "人気", "天気"]);
    let around = |about: &str| Around { since: Some(5.0), about: subjects(about), ..Default::default() };
    let passes = |text, about| judge(&Limits::default(), Voice::Mine, text, &around(about)).pass;
    assert!(passes("カレーおいしいよね。", "カレーが人気だよ。") && !passes("カレーおいしいよね。", "明日は雨だよ。"));
}

#[test]
fn asking_to_be_listened_to_is_a_request_only_in_that_form() {
    for text in ["聞いてほしいことがあるんだけど。", "ちょっと聞いてくれる？", "話を聞いてほしい。"] {
        assert!(passes(text, NONE), "{text}");
    }
    for text in ["あいつ全然聞いてくれるわけないよ。", "先生が聞いてくれるって言ってた。"] {
        assert!(!passes(text, NONE), "{text}");
    }
}

/// 声の相づちは、会話の続きか、話しかけと分かった話だけに。通話中と、別の人への話には打たない
#[test]
fn nods_aloud_only_in_a_talk_with_nemu() {
    let at = |call: bool, since: Option<f32>| Around { call, since, ..Around::default() };
    assert!(may_nod(&at(false, Some(3.0)), None));
    assert!(may_nod(&at(false, None), Some(true)));
    assert!(!may_nod(&Around { busy: true, ..at(false, Some(0.0)) }, None));
    for (around, known) in [(at(false, None), None), (at(false, Some(20.0)), None), (at(false, Some(3.0)), Some(false)), (at(true, Some(3.0)), Some(true))] {
        assert!(!may_nod(&around, known), "{around:?} {known:?}");
    }
}

#[test]
fn a_question_or_a_wait_for_an_answer_is_noticed() {
    for text in ["今日はもう寝る？", "どっちにするか教えて。", "やっておこうか。", "終わったら言ってね。どうする。", "いい？じゃあ待ってる。", "一緒にやろう。", "よかったら聞かせてほしいな。", "何があったのか話して。", "次はどうしよう。", "どうかな（笑）", "今日はどうする～", "どうだった😊"] {
        assert!(wants_answer(text), "{text}");
    }
    for text in ["おはよう！", "どういたしまして〜", "いってらっしゃい！", "おやすみ〜", "タイマーをかけたよ。"] {
        assert!(!wants_answer(text), "{text}");
    }
}

#[test]
fn after_being_called_my_voice_needs_no_clue_unless_others_are_there() {
    let limits = Limits::default();
    let around = Around { attending: true, ..Around::default() };
    assert!(judge(&limits, Voice::Mine, "明日の天気", &around).pass);
    assert!(!judge(&limits, Voice::Mine, "明日の天気", &Around::default()).pass);
    assert!(!judge(&limits, Voice::Mine, "やばい", &around).pass);
    assert!(!judge(&limits, Voice::Any, "田中さん", &around).pass);
    assert!(!judge(&limits, Voice::Other, "明日の天気", &around).pass);
    assert!(!judge(&limits, Voice::Unsure, "明日の天気", &around).pass);
    assert!(!judge(&limits, Voice::Mine, "明日の天気", &Around { call: true, ..around.clone() }).pass);
    assert!(!judge(&limits, Voice::Mine, "明日の天気", &Around { crowd: true, ..around }).pass);
}
