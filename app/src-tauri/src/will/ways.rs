//! ネムの人柄：「こういうときは、こうする」の決まり（決定 074）と、気分ごとの言い方。
//!
//! 人らしさは、点数の高い低いより、どんな場面で何をするかに出る（Mischel & Shoda 1995）。だから、場面ごとの決まりで持つ。
//! ここは変わらないところ。暮らしのなかで変わっていくのは、段階 5（成長）で足す。
//! 決まりのもとは、キャラ設定（`chat/nemu-character.md`）。どれも したさ を何割か増減するだけで、足りなさがなければ動かない。

use super::core::Strength::{self, *};
use super::mood::Tone::{self, *};

/// ネムにとっての場面
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum When {
    /// 夜がふけた（22〜4 時）・朝から昼まで（5〜12 時）
    Late,
    Morning,
    /// 使う人がとなりで作業している
    Beside,
    /// 少しかまわれた・かまわれすぎた
    Cared,
    Crowded,
    /// 声をかけたけれど、手が空いていなかった
    Unanswered,
    /// 久しぶりに顔を見た
    Back,
    /// 勝った・うまくいったあと／負けた・だめだったあと
    Won,
    Lost,
    Mood(Tone),
    /// となりで作業していて、だれかといたい
    Near,
    /// 負けた・だめだったことが、まだつらい
    Sore,
}

pub struct Way {
    pub when: When,
    /// 設定に見せる「こういうときは」「こうする」
    pub name: (&'static str, &'static str),
    /// 意思の理由に足すことば。空なら、ネムは自分で気づいていない（`hidden.rs`）
    pub because: &'static str,
    pub tilt: &'static [(&'static str, f64)],
}

pub const WAYS: &[Way] = &[
    Way { when: When::Late, name: ("夜がふけるほど", "作りたくなる"), because: "夜だし", tilt: &[("code", 0.25), ("energy-drink", 0.2), ("nap", -0.2)] },
    Way { when: When::Morning, name: ("朝は", "なるべく動かない"), because: "朝だし", tilt: &[("nap", 0.25), ("sit", 0.15), ("shorts", 0.15), ("walk", -0.25), ("dance", -0.3)] },
    Way { when: When::Beside, name: ("だれかが作業していると", "となりで静かにする"), because: "となりで作業してるし", tilt: &[("sit", 0.2), ("code", 0.15), ("game", -0.15), ("argue", -0.15)] },
    Way { when: When::Cared, name: ("かまわれると", "言わないけれど、少し動きたくなる"), because: "", tilt: &[("dance", 0.15), ("stretch", 0.1), ("alone", -0.15)] },
    Way { when: When::Crowded, name: ("かまわれすぎると", "ひとりになりたくなる"), because: "", tilt: &[("alone", 0.25), ("breathe", 0.1), ("call", -0.4)] },
    Way { when: When::Unanswered, name: ("返事がなければ", "追いかけずに自分のことをする"), because: "", tilt: &[("shorts", 0.15), ("game", 0.15), ("code", 0.1), ("call", -0.4)] },
    Way { when: When::Back, name: ("久しぶりに顔を見ると", "少しだけ話したくなる"), because: "久しぶりだし", tilt: &[("call", 0.3), ("alone", -0.2)] },
    Way { when: When::Won, name: ("うまくいったあとは", "だれかに言いたくなる"), because: "いいことあったし", tilt: &[("call", 0.2), ("code", 0.15), ("argue", 0.1)] },
    Way { when: When::Lost, name: ("負けたあとは", "取り返したくなる"), because: "取り返したいし", tilt: &[("game", 0.25), ("argue", 0.2), ("gacha", 0.15)] },
    Way { when: When::Mood(Happy), name: ("機嫌がいいと", "体が先に動く"), because: "気分いいし", tilt: &[("dance", 0.3), ("walk", 0.2), ("stretch", 0.1), ("code", 0.1)] },
    Way { when: When::Mood(Calm), name: ("おだやかなときは", "ぼんやり眺める"), because: "", tilt: &[("look-up", 0.3), ("anime", 0.2), ("sit", 0.15)] },
    Way { when: When::Mood(Low), name: ("沈んでいるときは", "口数が減って、静かなことをする"), because: "", tilt: &[("alone", 0.25), ("anime", 0.15), ("breathe", 0.15), ("call", -0.4), ("dance", -0.3), ("argue", -0.2)] },
    Way { when: When::Mood(Prickly), name: ("気が立っているときは", "だれかに言い返したくなる"), because: "", tilt: &[("argue", 0.3), ("game", 0.2), ("walk", 0.15), ("call", -0.3), ("nap", -0.2)] },
    Way { when: When::Mood(Dull), name: ("だるいときは", "楽なほうを選ぶ"), because: "だるいし", tilt: &[("sit", 0.2), ("shorts", 0.2), ("energy-drink", 0.2), ("walk", -0.25), ("dance", -0.3)] },
    Way { when: When::Near, name: ("使う人がとなりにいると", "用がなくても、そばにいたくなる"), because: "", tilt: &[("sit", 0.2), ("look-up", 0.2), ("breathe", 0.1), ("walk", -0.15)] },
    Way { when: When::Sore, name: ("負けたあとは", "そのことから目をそらす"), because: "", tilt: &[("shorts", 0.2), ("anime", 0.15), ("neck", 0.15), ("code", -0.15)] },
];

/// 決まりがいくつ重なっても、傾けるのはここまで
const MAX: f64 = 0.35;
/// これだけ傾けた決まりは、意思の理由に足す
const BECAUSE: f64 = 0.15;

fn of(way: &Way, kind: &str) -> f64 {
    way.tilt.iter().find(|(k, _)| *k == kind).map_or(0.0, |(_, x)| *x)
}

fn now(whens: &[When]) -> impl Iterator<Item = &'static Way> + '_ {
    WAYS.iter().filter(|w| whens.contains(&w.when))
}

/// `kind` のしたさを、いまの場面の決まりが何割増し・引きにするか
pub fn tilt(kind: &str, whens: &[When]) -> f64 {
    now(whens).map(|w| of(w, kind)).sum::<f64>().clamp(-MAX, MAX)
}

/// そのうち、ネムが自分で気づいている決まりの分
pub fn aware(kind: &str, whens: &[When]) -> f64 {
    now(whens).filter(|w| !w.because.is_empty()).map(|w| of(w, kind)).sum::<f64>().clamp(-MAX, MAX)
}

/// 自分で気づいていない決まりのうち、いちばん `kind` をしたくさせているもの（名前, 何割増しか）
pub fn unaware(kind: &str, whens: &[When]) -> Option<(String, f64)> {
    now(whens).filter(|w| w.because.is_empty() && of(w, kind) > 0.0).max_by(|a, b| of(a, kind).total_cmp(&of(b, kind))).map(|w| (cause(w), of(w, kind)))
}

/// 記録に残す、本当の原因の言い方
fn cause(way: &Way) -> String {
    format!("{}、{}", way.name.0, way.name.1)
}

/// 勝ち負けのあとの、気づいていない決まり（「忘れて」で、記録から消すため）
pub fn of_news(cause_text: &str) -> bool {
    WAYS.iter().filter(|w| matches!(w.when, When::Sore | When::Won | When::Lost)).any(|w| cause(w) == cause_text)
}

/// `kind` をしたくさせた決まりの、理由に足すことば
pub fn because(kind: &str, whens: &[When]) -> Option<&'static str> {
    now(whens).filter(|w| !w.because.is_empty() && of(w, kind) >= BECAUSE).max_by(|a, b| of(a, kind).total_cmp(&of(b, kind))).map(|w| w.because)
}

/// 場面 `when` の、理由に足すことば
pub fn note(when: When) -> Option<&'static str> {
    now(&[when]).map(|w| w.because).find(|b| !b.is_empty())
}

/// いま効いている決まり（設定に見せる）。`aware` は、ネムが自分で気づいているもの
pub fn names(whens: &[When], aware: bool) -> Vec<(&'static str, &'static str)> {
    now(whens).filter(|w| w.because.is_empty() != aware).map(|w| w.name).collect()
}

/// 気分のときの言い方（意思の種類, 気分, 強さ, ことば）。ここになければ、`kinds.rs` のふだんの言い方
const LINES: &[(&str, Tone, Strength, &str)] = &[
    ("stretch", Happy, Want, "のびしたい。今日は体が軽い"),
    ("walk", Happy, Maybe, "ちょっと歩こうかな。気分いいし"),
    ("walk", Happy, Want, "なんか見に行きたい。いま調子いい"),
    ("walk", Happy, Go, "見てくる。すぐ戻る"),
    ("dance", Happy, Maybe, "踊ろうかな。そういう気分"),
    ("dance", Happy, Want, "踊りたい。今日はいける"),
    ("dance", Happy, Go, "踊る。いまなら合う気がする"),
    ("shorts", Happy, Maybe, "ショート見ようかな。ごほうび"),
    ("code", Happy, Want, "いま書きたい。手が動く"),
    ("code", Happy, Go, "今日は勝てる。書きたい"),
    ("gacha", Happy, Want, "この流れで回したい"),
    ("argue", Happy, Want, "いまなら論破できる。したい"),
    ("eat", Happy, Want, "ごほうびに、なんか食べたい"),
    ("game", Happy, Want, "この調子でゲームしたい"),
    ("call", Happy, Maybe, "……今日、わりといい日"),
    ("call", Happy, Want, "ね。ちょっと聞いてほしい"),
    ("stretch", Calm, Maybe, "ゆっくりのびようかな"),
    ("breathe", Calm, Want, "このまま、ゆっくりしたい"),
    ("sit", Calm, Maybe, "座ろうかな。いい感じだし"),
    ("look-up", Calm, Maybe, "ちょっと眺めようかな。静かだし"),
    ("look-up", Calm, Want, "もう少し、ぼんやりしたい"),
    ("walk", Calm, Maybe, "ゆっくり歩こうかな"),
    ("anime", Calm, Want, "こういう日は、アニメ見たい"),
    ("stretch", Low, Maybe, "……のびとこうかな"),
    ("stretch", Low, Want, "……のびたい"),
    ("breathe", Low, Want, "……いったん、落ち着きたい"),
    ("nap", Low, Maybe, "……寝ちゃおうかな"),
    ("nap", Low, Want, "……もう寝たい"),
    ("sit", Low, Maybe, "……座ってようかな"),
    ("sit", Low, Want, "……座りたい"),
    ("alone", Low, Maybe, "……しばらく黙ってようかな"),
    ("alone", Low, Want, "……ちょっと、ひとりがいい"),
    ("alone", Low, Go, "……充電する"),
    ("look-up", Low, Maybe, "……上でも見てようかな"),
    ("shorts", Low, Want, "……なにも考えないで見たい"),
    ("walk", Low, Maybe, "……歩いたら変わるかな"),
    ("eat", Low, Want, "……なんか、あったかいもの食べたい"),
    ("anime", Low, Want, "……泣けるやつ見たい"),
    ("code", Low, Want, "……コード書いて忘れたい"),
    ("stretch", Prickly, Want, "のびたい。肩に力入ってる"),
    ("breathe", Prickly, Want, "落ち着きたい。落ち着こう"),
    ("breathe", Prickly, Go, "深呼吸する。……よし"),
    ("alone", Prickly, Want, "いまは、ひとりがいい"),
    ("walk", Prickly, Want, "じっとしてられない。歩きたい"),
    ("argue", Prickly, Want, "いまなら 3 人は論破したい"),
    ("argue", Prickly, Go, "言い返したい。すぐ"),
    ("game", Prickly, Want, "なんかに勝ちたい。ゲームしたい"),
    ("game", Prickly, Go, "取り返したい。勝つまでやりたい"),
    ("code", Prickly, Want, "バグに八つ当たりしたい"),
    ("eat", Prickly, Want, "やけ食いしたい"),
    ("stretch", Dull, Maybe, "だる……のびとこうかな"),
    ("stretch", Dull, Want, "体が起きてない。のびたい"),
    ("breathe", Dull, Maybe, "息だけ、しとこうかな"),
    ("sit", Dull, Maybe, "だるい。座ろうかな"),
    ("sit", Dull, Want, "立ってるのむり。座りたい"),
    ("nap", Dull, Want, "起きてるけど、寝たい"),
    ("nap", Dull, Go, "寝る。話はあとで"),
    ("shorts", Dull, Maybe, "だるいし、ショート見ようかな"),
    ("walk", Dull, Maybe, "歩いたら目が覚めるかな"),
    ("eat", Dull, Want, "作るのむり。頼みたい"),
    ("energy-drink", Dull, Want, "エナドリないと動けない"),
    ("call", Dull, Maybe, "……ねむ"),
];

/// 気分 `tone` のときの、`kind` の言い方
pub fn lines(kind: &str, tone: Tone, strength: Strength) -> Vec<&'static str> {
    LINES.iter().filter(|(k, t, s, _)| (*k, *t, *s) == (kind, tone, strength)).map(|l| l.3).collect()
}

#[cfg(test)]
mod tests {
    use super::super::kinds::{find, KINDS};
    use super::*;

    #[test]
    fn the_ways_and_lines_point_at_real_kinds_and_stay_kind() {
        // 使う人を責める・引き止める・同情をさそうことばは、沈んだときの言い方にも書かない（決定 073 の「外側の決まり」）
        const NEVER: [&str; 12] = ["！", "さみしい", "寂しい", "行かないで", "閉じないで", "無視", "なんで来ない", "しろ", "ですか", "どうせ", "待ってた", "消えたい"];
        for way in WAYS {
            assert!(WAYS.iter().filter(|w| w.when == way.when).count() == 1 && !way.name.0.is_empty());
            assert!(way.tilt.iter().all(|(k, x)| find(k).is_some() && x.abs() <= 0.4), "{:?}", way.name);
        }
        for (kind, tone, strength, line) in LINES {
            assert!(find(kind).is_some() && *tone != Usual, "{line}");
            assert!(line.chars().count() <= 24 && NEVER.iter().all(|w| !line.contains(w)), "{line}");
            // 言い方の強さがそろっている
            assert!(!line.ends_with("したい") || *strength != Maybe, "{line}");
            assert!(!line.contains("ようかな") || *strength == Maybe, "{line}");
        }
        // 沈んでいるとき・気が立っているときは、声をかけない言い方しか持たない
        assert!(LINES.iter().all(|(k, t, ..)| *k != "call" || !matches!(t, Low | Prickly)));
    }

    #[test]
    fn many_ways_at_once_stay_small() {
        let all: Vec<When> = WAYS.iter().map(|w| w.when).collect();
        assert!(KINDS.iter().all(|k| tilt(k.id, &all).abs() <= MAX));
        assert_eq!(tilt("code", &[]), 0.0);
        assert_eq!(because("code", &[When::Late, When::Beside]), Some("夜だし"));
        assert_eq!(because("alone", &[When::Crowded]), None);
    }
}
