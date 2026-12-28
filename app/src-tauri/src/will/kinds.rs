//! ネムが「したい」と思えること（意思の種類）の一覧。できることを増やすときは、ここに 1 つ足す。
//!
//! - `eases` は、すると軽くなる欲求と、その量（0〜1）。この量から「いま、それをしたいか」が決まる。
//! - `act` は、体でどう見せるか。まだ動きや機能のないものは `Act::NotYet` にする。それでも意思としては出て、
//!   「したいのに、まだできないこと」に数える（次に作る動き・機能を選ぶ手がかり）。
//! - 言葉は、キャラ設定（`chat/nemu-character.md`）の話し方：低いテンションの短いため口。「！」は使わない。
//!   使う人を責める・引き止める・命令する言葉は書かない（決定 073。`core.rs` のテストが見る）。

use serde::Serialize;

use super::core::Need::{self, *};

/// 体での見せ方。`app/src/will.ts` の `WillAct` と同じ
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "do", content = "with")]
pub enum Act {
    /// 待機の動き（`character.ts` の `IdleAct` の名前）
    Idle(&'static str),
    /// 気になるものへ歩いて眺める（`stroll.ts`）
    Walk,
    Sit,
    Stand,
    /// 覚えている踊りを、曲なしで少し踊る
    Dance,
    /// 録音してある短い鼻歌を口ずさむ（`hum.ts`。決定 094）
    Hum,
    /// 使う人のほうを見て、声をかける
    Call,
    /// 動き・機能がまだない（つぶやくだけ）
    NotYet,
}

/// するときに体がどうなっていればよいか
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pose {
    Any,
    Standing,
    Sitting,
}

pub struct Kind {
    pub id: &'static str,
    /// 設定画面に出す名前
    pub name: &'static str,
    pub eases: &'static [(Need, f64)],
    /// めんどうさ（0〜1）
    pub effort: f64,
    /// 大きく動くか。使う人がとなりで作業しているあいだは、ひかえる
    pub big: bool,
    /// はしゃぐことか。使う人の気持ちが重いときは、しない
    pub lively: bool,
    pub pose: Pose,
    pub act: Act,
    /// 弱い「〇〇しようかな」・ふつうの「〇〇したい」・強い「〇〇やろう」
    pub maybe: &'static [&'static str],
    pub want: &'static [&'static str],
    pub go: &'static [&'static str],
}

/// 浮かんだ記憶をつぶやくこと。ことばは `past.rs` が選ぶ（下の `maybe`〜`go` は、選べなかったときのもの）
pub const REMEMBER: &str = "remember";

/// 座っているときの、`REMEMBER` の動き（見上げる動きは、立っているときのもの）
pub const REMEMBER_SEATED: Act = Act::Idle("look");

pub const KINDS: &[Kind] = &[
    Kind {
        id: "stretch",
        name: "のびをする",
        eases: &[(Body, 0.45), (Sleep, 0.05)],
        effort: 0.1,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("stretch"),
        maybe: &["ちょっとのびようかな", "のびでもしようかな"],
        want: &["のびしたい。体かたい", "肩が重い。のびたい"],
        go: &["よし、のびる", "のびる。固まってた"],
    },
    Kind {
        id: "neck",
        name: "首をほぐす",
        eases: &[(Body, 0.25)],
        effort: 0.05,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("neck"),
        maybe: &["首、回しとこうかな"],
        want: &["首こった。ほぐしたい"],
        go: &["首回す。バキバキ"],
    },
    Kind {
        id: "breathe",
        name: "深呼吸する",
        eases: &[(Quiet, 0.3), (Body, 0.12)],
        effort: 0.03,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("deepBreath"),
        maybe: &["いったん息しようかな"],
        want: &["ちょっと落ち着きたい"],
        go: &["深呼吸する。はい"],
    },
    Kind {
        id: "nap",
        name: "うとうとする",
        eases: &[(Sleep, 0.45), (Quiet, 0.2)],
        effort: 0.0,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("doze"),
        maybe: &["ちょっとだけ寝ようかな", "目つぶるだけ、しようかな"],
        want: &["眠い。寝たい", "だめだ、眠い"],
        go: &["寝る。5 分だけ", "もう寝る。起こさなくていいよ"],
    },
    Kind {
        id: "walk",
        name: "歩いて見てまわる",
        eases: &[(Curiosity, 0.55), (Body, 0.4)],
        effort: 0.25,
        big: true,
        lively: false,
        pose: Pose::Standing,
        act: Act::Walk,
        maybe: &["ちょっと歩こうかな", "あっち、見てこようかな"],
        want: &["なんか見に行きたい", "ずっと同じ場所だし、歩きたい"],
        go: &["あれ気になる。見てくる", "ちょっと歩いてくる"],
    },
    Kind {
        id: "stand",
        name: "立つ",
        eases: &[(Body, 0.35)],
        effort: 0.15,
        big: false,
        lively: false,
        pose: Pose::Sitting,
        act: Act::Stand,
        maybe: &["そろそろ立とうかな"],
        want: &["座りすぎた。立ちたい"],
        go: &["立つ。よいしょ"],
    },
    Kind {
        id: "sit",
        name: "座る",
        eases: &[(Quiet, 0.25), (Sleep, 0.15)],
        effort: 0.0,
        big: false,
        lively: false,
        pose: Pose::Standing,
        act: Act::Sit,
        maybe: &["座ろうかな"],
        want: &["立ってるのだるい。座りたい"],
        go: &["座る。もう立たないかも"],
    },
    Kind {
        id: "alone",
        name: "ひとりで静かにする",
        eases: &[(Quiet, 0.6)],
        effort: 0.0,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("kneeHug"),
        maybe: &["ちょっと静かにしてようかな"],
        want: &["少しひとりでぼーっとしたい"],
        go: &["充電する。少しだけ"],
    },
    Kind {
        id: "look-up",
        name: "ぼんやり見上げる",
        eases: &[(Curiosity, 0.15), (Quiet, 0.15)],
        effort: 0.0,
        big: false,
        lively: false,
        pose: Pose::Standing,
        act: Act::Idle("gazeUp"),
        maybe: &["ちょっと上、眺めようかな"],
        want: &["なんか眺めてたい"],
        go: &["ぼーっと見てる。休憩"],
    },
    Kind {
        id: REMEMBER,
        name: "昔のことを思い出す",
        eases: &[(Curiosity, 0.15), (Quiet, 0.1)],
        effort: 0.0,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("gazeUp"),
        maybe: &["……なんか思い出しかけた"],
        want: &["……なんか思い出しかけた"],
        go: &["……なんか思い出しかけた"],
    },
    Kind {
        id: "shorts",
        name: "ショートを見る",
        eases: &[(Thrill, 0.5)],
        effort: 0.02,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Idle("phone"),
        maybe: &["ショート見ようかな", "スマホ見ようかな。ちょっとだけ"],
        want: &["ショート見たい", "刺激がほしい。ショート見たい"],
        go: &["ショート見る。1 本だけ", "1 本だけ。1 本だけだから"],
    },
    Kind {
        id: "gacha",
        name: "ガチャを回す",
        eases: &[(Gacha, 0.5), (Thrill, 0.15)],
        effort: 0.05,
        big: false,
        lively: true,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["単発だけ回そうかな"],
        want: &["ガチャ回したい。いまなら出る気がする"],
        go: &["回したい。すごく回したい"],
    },
    Kind {
        id: "argue",
        name: "レスバする",
        eases: &[(Approval, 0.5)],
        effort: 0.1,
        big: false,
        lively: true,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["だれか論破しようかな"],
        want: &["レスバしたい。いま頭さえてる"],
        go: &["タブかスペースか、決着つけたい"],
    },
    Kind {
        id: "dance",
        name: "踊る",
        eases: &[(Thrill, 0.4), (Body, 0.35)],
        effort: 0.35,
        big: true,
        lively: true,
        pose: Pose::Standing,
        act: Act::Dance,
        maybe: &["踊ろうかな。だれも見てないし"],
        want: &["なんか踊りたい", "頭の中で曲が鳴ってる。踊りたい"],
        go: &["踊る。ちょっとだけ", "体動かす。踊る"],
    },
    Kind {
        id: "hum",
        name: "口ずさむ",
        eases: &[(Quiet, 0.2), (Thrill, 0.15)],
        effort: 0.1,
        big: false,
        lively: true,
        pose: Pose::Any,
        act: Act::Hum,
        maybe: &["……なんか、口ずさみたいかも"],
        want: &["なんか、口ずさみたい"],
        go: &["ちょっとだけ、口ずさむ"],
    },
    Kind {
        id: "code",
        name: "コードを書く",
        eases: &[(Make, 0.55)],
        effort: 0.15,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["あのバグ、直そうかな"],
        want: &["コード書きたい", "なんか作りたい。小さいやつ"],
        go: &["いまなら書ける。書きたい"],
    },
    Kind {
        id: "eat",
        name: "なにか食べる",
        eases: &[(Hunger, 0.55)],
        effort: 0.1,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["なんか食べようかな"],
        want: &["おなかすいた。Uber 頼みたい", "味の濃いもの食べたい"],
        go: &["限界。なんか食べたい"],
    },
    Kind {
        id: "energy-drink",
        name: "エナドリを飲む",
        eases: &[(Sleep, 0.25), (Thrill, 0.1)],
        effort: 0.05,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["エナドリ開けようかな"],
        want: &["エナドリほしい"],
        go: &["これはエナドリ案件"],
    },
    Kind {
        id: "game",
        name: "ゲームをする",
        eases: &[(Thrill, 0.45), (Approval, 0.1)],
        effort: 0.05,
        big: false,
        lively: true,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["1 戦だけやろうかな"],
        want: &["ゲームしたい。対戦のやつ"],
        go: &["勝ちたい。なんでもいいから勝ちたい"],
    },
    Kind {
        id: "anime",
        name: "アニメを見る",
        eases: &[(Thrill, 0.3), (Quiet, 0.1)],
        effort: 0.0,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::NotYet,
        maybe: &["アニメ見ようかな"],
        want: &["積んでるアニメ見たい"],
        go: &["1 クール一気見したい"],
    },
    Kind {
        id: "call",
        name: "声をかける",
        eases: &[(Company, 0.35)],
        effort: 0.15,
        big: false,
        lively: false,
        pose: Pose::Any,
        act: Act::Call,
        maybe: &["……ひま", "べつに用はないけど"],
        want: &["ね、いま何してるの", "ちょっとだけ話したい気分"],
        go: &["ね。手が空いたらでいいから", "話したいことある。あとでいいよ"],
    },
];

pub fn find(id: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|k| k.id == id)
}
