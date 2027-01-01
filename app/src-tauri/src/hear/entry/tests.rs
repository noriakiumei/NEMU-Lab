use super::*;

/// 作った例文（実際の会話ではない）：車の中での注文・店員とのやりとり・となりの人との雑談。どれも NEMU. 宛てではない
const AROUND: [&str; 26] = [
    "ポテトのエムを一つお願い。", "飲み物はコーラでいい？", "袋はいりますか？", "ポイントカードはお持ちですか？", "支払いはカードでお願いします。", "店内でお召し上がりですか？",
    "ご注文は以上でよろしいですか？", "次のレジまでお進みください。", "ストローも付けてください。", "やっぱりアイスコーヒーに変えて。", "レシートはいらないです。",
    "そこの角を右に曲がって。", "次のコンビニ寄ってくれる？", "駐車場はどこに停める？", "後ろのドア、開けていい？", "エアコンの温度下げて。", "この道こんでるね。", "何時に着くかな。",
    "昨日のドラマ見た？", "それで先生がさ、急に帰っちゃって。", "ありがとう、助かった。", "うん、そうだね。", "じゃあそれにしようか。", "お腹すいたから何か食べたいな。",
    "明日の天気どうだっけ？", "この曲いいから音量上げて。",
];

/// 作った例文：まわりに人がいるときの、名前を呼んだ呼びかけ
const CALLS: [&str; 12] = [
    "ネム、今何時？", "ねえネム、明日の天気教えて。", "ネムちゃん、音楽止めて。", "ネム、タイマー3分かけて。", "ネム。", "ちょっとごめん、ネム、次の予定は？",
    "ネムもう一回言って", "今のどう思う、ネム。", "ネム、ありがとう。", "ネム聞いてよ。", "起きてネム", "ネム、静かにして。",
];

fn spoken<'a>(voice: Voice, text: &'a str, since: Option<f32>, at: Instant) -> Spoken<'a> {
    Spoken { voice, text, seconds: 2.0, around: Around { since, ..Around::default() }, cut_in: None, said_again: false, at }
}

fn after(start: Instant, seconds: u64) -> Instant {
    start + Duration::from_secs(seconds)
}

/// 返事の直後・20 秒後・会話なし
const STATES: [Option<f32>; 3] = [Some(4.0), Some(20.0), None];

/// 宛てでないことばは、どの声でも、いつでも通さない。名前を呼んだ呼びかけは、本人か決められない声なら、まわりに人がいても通る
#[test]
fn talk_around_nemu_is_not_for_her_and_her_name_still_is() {
    let limits = Limits::default();
    let start = Instant::now();
    for voice in [Voice::Mine, Voice::Unsure, Voice::Any, Voice::Other] {
        for since in STATES {
            let door = Door::new();
            let wrong: Vec<_> = AROUND.iter().filter(|text| door.look(&limits, &spoken(voice, text, since, start)).answer == Answer::Talk).collect();
            println!("{voice:?} {since:?} 宛てでないのに通した {} / {}：{wrong:?}", wrong.len(), AROUND.len());
            // 本人の声で、ひとりだけに聞こえるときは、ことばだけでは分けられない頼み・質問が残る
            if matches!(voice, Voice::Unsure | Voice::Other) {
                assert!(wrong.is_empty());
            }
            // まわりに人がいると分かったあとは、何も通さない
            let mut door = Door::new();
            door.take(&limits, &spoken(Voice::Other, "今日は混んでるね。", None, start));
            assert!(AROUND.iter().all(|text| door.look(&limits, &spoken(voice, text, since, after(start, 10))).answer != Answer::Talk));
            let lost: Vec<_> = CALLS.iter().filter(|text| door.look(&limits, &spoken(voice, text, since, after(start, 10))).answer != Answer::Talk).collect();
            assert_eq!(lost.len(), if voice == Voice::Other { CALLS.len() } else { 0 }, "{voice:?} {lost:?}");
        }
    }
}

#[test]
fn the_body_is_told_only_of_a_voice_not_for_her() {
    assert!(tells_body(Answer::Notice, false, false));
    for (answer, answering, speaking) in [(Answer::Talk, false, false), (Answer::Ignore, false, false), (Answer::Notice, true, false), (Answer::Notice, false, true)] {
        assert!(!tells_body(answer, answering, speaking));
    }
}

#[test]
fn stop_looking_is_heard_even_in_a_crowd() {
    let mut door = Door::new();
    let at = Instant::now();
    door.take(&Limits::default(), &spoken(Voice::Other, "それでさ。", None, at));
    for voice in [Voice::Mine, Voice::Unsure] {
        assert_eq!(door.look(&Limits::default(), &spoken(voice, "見ないで。", None, at)).answer, Answer::Talk);
    }
}

#[test]
fn a_crowd_is_forgotten_after_a_minute() {
    let limits = Limits::default();
    let start = Instant::now();
    let asks = |door: &Door, at| door.look(&limits, &spoken(Voice::Mine, "明日の天気教えて。", None, at)).verdict.why;
    for (voice, text) in [(Voice::Other, "それでさ。"), (Voice::Unsure, "それでさ。"), (Voice::Mine, "そこの角を右に曲がって。")] {
        let mut door = Door::new();
        door.take(&limits, &spoken(voice, text, None, start));
        assert_eq!(asks(&door, after(start, 59)), Why::Crowd, "{voice:?}");
        assert_eq!(asks(&door, after(start, 61)), Why::Asking);
    }
    // 短いことば・短い決められない声・聞き取れなかった声では、決めない
    let mut door = Door::new();
    door.take(&limits, &spoken(Voice::Mine, "えっと。", None, start));
    door.take(&limits, &Spoken { seconds: 0.8, ..spoken(Voice::Unsure, "はい。", None, start) });
    door.take(&limits, &spoken(Voice::Other, "", None, start));
    assert!(!door.crowded(after(start, 1)));
    // 通話が終わってからも、少しのあいだ
    door.take(&limits, &Spoken { around: Around { call: true, ..Around::default() }, ..spoken(Voice::Mine, "うん。", None, start) });
    assert!(door.crowded(after(start, 30)));
}

#[test]
fn an_answer_to_her_question_is_heard_unless_someone_else_spoke_after_it() {
    let limits = Limits::default();
    let start = Instant::now();
    let answer = |door: &Door, at| door.look(&limits, &Spoken { around: Around { since: Some(5.0), asked: true, ..Around::default() }, ..spoken(Voice::Mine, "明日の3時。", None, at) }).answer;
    let mut door = Door::new();
    assert_eq!(answer(&door, after(start, 30)), Answer::Talk);
    door.take(&limits, &spoken(Voice::Other, "それでさ。", None, start));
    assert_eq!(answer(&door, after(start, 30)), Answer::Talk, "問い（7 秒前）より前の気配");
    door.take(&limits, &spoken(Voice::Other, "それでさ。", None, after(start, 28)));
    assert_eq!(answer(&door, after(start, 30)), Answer::Notice, "問いのあとに、別の人が話した");
}

#[test]
fn the_name_brings_back_only_my_own_words_just_dropped() {
    let limits = Limits::default();
    let start = Instant::now();
    let name = |door: &mut Door, at| door.take(&limits, &spoken(Voice::Unsure, "ネム。", None, at)).recall;
    let mut door = Door::new();
    door.take(&limits, &spoken(Voice::Mine, "明日は雨らしいね。", None, start));
    assert_eq!(name(&mut door, after(start, 10)).as_deref(), Some("明日は雨らしいね。"));
    assert_eq!(name(&mut door, after(start, 11)), None, "1 回だけ");
    door.take(&limits, &spoken(Voice::Mine, "明日は雨らしいね。", None, start));
    assert_eq!(name(&mut door, after(start, 31)), None, "30 秒だけ");
    for voice in [Voice::Other, Voice::Unsure, Voice::Any] {
        let mut door = Door::new();
        door.take(&limits, &spoken(voice, "今日は疲れたね。", None, start));
        assert_eq!(name(&mut door, after(start, 5)), None, "{voice:?}");
    }
    // 先の用意で見るだけのときは、何も覚えず、何も出さない
    let door = Door::new();
    door.look(&limits, &spoken(Voice::Mine, "明日は雨らしいね。", None, start));
    assert!(door.missed.is_none() && door.crowd.is_none());
}

#[test]
fn what_is_not_for_her_is_noticed_and_no_words_are_ignored() {
    let limits = Limits::default();
    let at = Instant::now();
    let answer = |voice, text| Door::new().look(&limits, &spoken(voice, text, None, at)).answer;
    assert_eq!(answer(Voice::Other, "ネム、音楽止めて。"), Answer::Notice, "別の人の声は、名前を呼んでも通さない");
    assert_eq!(answer(Voice::Mine, "今日は疲れたよ。"), Answer::Notice);
    assert_eq!(answer(Voice::Mine, ""), Answer::Ignore);
    assert_eq!(answer(Voice::Mine, "明日の天気教えて。"), Answer::Talk);
    let cut = Spoken { cut_in: Some(over::Answer::Differs), ..spoken(Voice::Mine, "今日は疲れたよ。", None, at) };
    assert_eq!(Door::new().look(&limits, &cut).answer, Answer::Talk, "声を止めたことばには答える");
}
