//! 本人の声の調子を、NEMU. の表情と話し方に使うかを決める（決定 091）。はっきり分かるときだけ決め、あやしければ何もしない。
//! 感情の名前は決めない（笑っているから楽しい、とはみない）。答えるか・割り込むかの判断には使わない

use super::kind::Kinds;
use serde::{Deserialize, Serialize};

/// はっきり分かった、声の調子
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Feel {
    Laughing,
    Singing,
    /// ふだんより高く、弾んでいる
    Lively,
    /// ふだんより低く、ゆっくりか平ら
    Quiet,
}

impl Feel {
    /// NEMU. がどんな気持ちで返すか（voice/delivery.py の FEELINGS・characters/feelings.ts の名前）。
    /// 静かな声には、心配せずに、力の抜けたやわらかい声で返す（静かなわけは分からないため）
    pub fn answer(self) -> &'static str {
        match self {
            Feel::Laughing | Feel::Singing | Feel::Lively => "joy",
            Feel::Quiet => "relief",
        }
    }
}

impl Feel {
    /// 声を受け取れない頭脳に、ことばに添えて伝える文（決定 096）。笑いと歌だけ。
    /// 弾んでいる・静かは、わけが分からないので伝えない（頭脳は、心配や喜びと決めつけやすい）
    pub fn told(self) -> Option<&'static str> {
        match self {
            Feel::Laughing => Some("（NEMU. のアプリから：いまのことばは、笑いながら話しているように聞こえた。わけは決めつけずに、笑いに合った返事をする）\n\n"),
            Feel::Singing => Some("（NEMU. のアプリから：いまのことばは、歌っているように聞こえた。文字は、歌を聞き取ったもの。ほかの人に向けたことばのときと、黙っていてと言われているときのほかは、PASS にせず、歌ったことに触れて、ひとことだけ返す。頼みや質問があれば、それに答える）\n\n"),
            Feel::Lively | Feel::Quiet => None,
        }
    }
}

/// ふだんの値からの離れ方：高さ・抑揚・大きさ・速さ。ふだんの散らばりを 1 とする。分からないものは None
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Apart {
    pub pitch: Option<f32>,
    pub swing: Option<f32>,
    pub loud: Option<f32>,
    pub pace: Option<f32>,
}

/// ふだんと違うところ（高さ・抑揚・大きさ・速さの順。1 は上、-1 は下）
pub type Ways4 = [i8; 4];

/// 弾んでいる・静かとはっきりしたときの、ふだんと違うところ。笑い・歌と、はっきりしないときは None
pub fn differs(feel: Option<Feel>, apart: Apart) -> Option<Ways4> {
    matches!(feel, Some(Feel::Lively | Feel::Quiet))
        .then(|| [apart.pitch, apart.swing, apart.loud, apart.pace].map(|value| value.map_or(0, |value| if value >= FAR { 1 } else if value <= -FAR { -1 } else { 0 })))
}

/// 頭脳に伝える文。数字も気持ちの名前も入れず、聞こえ方だけを言う
pub fn describe([pitch, swing, loud, pace]: Ways4) -> Option<String> {
    let words: Vec<&str> = [(pitch, "高め", "低め"), (swing, "抑揚が大きめ", "抑揚が少なめ"), (loud, "大きめ", "小さめ"), (pace, "速め", "ゆっくりめ")]
        .into_iter()
        .filter_map(|(way, up, down)| match way {
            1 => Some(up),
            -1 => Some(down),
            _ => None,
        })
        .collect();
    (!words.is_empty()).then(|| format!("（NEMU. のアプリから：いまの声は、ふだんと比べて{}だった。聞こえ方だけの話で、わけや気持ちは分からない。決めつけたり、心配しすぎたりしない。聞かれない限り、声のことは口にせず、話し方を合わせるだけにする）\n\n", words.join("・")))
}

/// 笑い・歌とみる点数。記録に付ける見立て（kind.rs）より、ずっと厳しくする（仮の値）
const LAUGH: f32 = 0.5;
const SONG: f32 = 0.4;
/// ふだんの散らばりの、この倍より離れたら、ふだんと違うとみる
const FAR: f32 = 1.5;
/// これより短い声は、高さと速さが当てにならない（秒）
const SHORTEST: f32 = 1.5;

/// はっきり笑った・歌ったか
pub fn laughs_or_sings(kinds: &Kinds) -> Option<Feel> {
    let (laugh, song) = kinds.lively();
    (laugh.max(song) >= if laugh >= song { LAUGH } else { SONG }).then_some(if laugh >= song { Feel::Laughing } else { Feel::Singing })
}

/// 声 1 つの調子。はっきりしなければ None
pub fn of(kinds: Option<Kinds>, apart: Apart, seconds: f32) -> Option<Feel> {
    if let Some(feel) = kinds.as_ref().and_then(laughs_or_sings) {
        return Some(feel);
    }
    let far = |value: Option<f32>, up: f32| value.is_some_and(|value| value * up >= FAR);
    // 1 つの数だけでは決めない。大きさはマイクとの近さで、速さは漢字の多さで変わる
    match () {
        _ if seconds < SHORTEST => None,
        _ if far(apart.pitch, 1.0) && (far(apart.swing, 1.0) || far(apart.loud, 1.0)) => Some(Feel::Lively),
        _ if far(apart.pitch, -1.0) && (far(apart.swing, -1.0) || far(apart.pace, -1.0)) => Some(Feel::Quiet),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(laugh: f32, song: f32) -> Option<Kinds> {
        Some(serde_json::from_value(serde_json::json!({ "talk": 0.5, "laugh": laugh, "song": song, "words": true })).unwrap())
    }

    #[test]
    fn only_a_clear_laugh_or_song_is_used() {
        let feel = |laugh, song| of(kinds(laugh, song), Apart::default(), 1.0);
        assert_eq!((feel(0.7, 0.1), feel(0.1, 0.6), feel(0.6, 0.8), feel(0.8, 0.6)), (Some(Feel::Laughing), Some(Feel::Singing), Some(Feel::Singing), Some(Feel::Laughing)));
        // 記録の見立てでは笑い・歌とみる点数でも、使わない
        assert_eq!((feel(0.3, 0.0), feel(0.0, 0.2)), (None, None));
        assert_eq!(of(None, Apart::default(), 5.0), None);
    }

    #[test]
    fn one_number_alone_does_not_decide() {
        let feel = |pitch, swing, loud, pace| of(kinds(0.0, 0.0), Apart { pitch: Some(pitch), swing: Some(swing), loud: Some(loud), pace: Some(pace) }, 3.0);
        assert_eq!(feel(2.0, 2.0, 0.0, 0.0), Some(Feel::Lively));
        assert_eq!(feel(2.0, 0.0, 2.0, 0.0), Some(Feel::Lively));
        assert_eq!(feel(-2.0, -2.0, 0.0, 0.0), Some(Feel::Quiet));
        assert_eq!(feel(-2.0, 0.0, 0.0, -2.0), Some(Feel::Quiet));
        for (name, found) in [("高さだけ", feel(3.0, 0.0, 0.0, 0.0)), ("マイクに近いだけ", feel(0.0, 0.0, 4.0, 0.0)), ("離れて話しただけ", feel(-1.0, 0.0, -4.0, 0.0)), ("食い違う", feel(2.0, -2.0, -2.0, -2.0)), ("ふだんどおり", feel(0.5, -0.5, 0.5, 0.5))] {
            assert_eq!(found, None, "{name}");
        }
    }

    #[test]
    fn a_different_voice_is_described_as_it_sounds() {
        let apart = Apart { pitch: Some(-2.0), swing: Some(0.2), loud: None, pace: Some(-1.6) };
        let ways = differs(Some(Feel::Quiet), apart).unwrap();
        assert!(describe(ways).unwrap().contains("低め・ゆっくりめだった"));
        assert_eq!(differs(Some(Feel::Laughing), apart), None);
        assert_eq!(differs(None, apart), None);
        assert_eq!(describe([0; 4]), None);
    }

    #[test]
    fn a_short_voice_or_unknown_usual_is_left_alone() {
        let high = Apart { pitch: Some(3.0), swing: Some(3.0), ..Apart::default() };
        assert_eq!(of(None, high, 1.0), None);
        assert_eq!(of(None, high, 2.0), Some(Feel::Lively));
        assert_eq!(of(None, Apart { swing: None, ..high }, 2.0), None);
    }
}
