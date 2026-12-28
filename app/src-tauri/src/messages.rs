//! 体（フロントエンド）とバックエンドのあいだのメッセージ。
//! 形を変えるときは、フロントエンドの `app/src/messages.ts` と `app/src/backend-mock.ts` も一緒に変える。
//! 決めた理由は `docs/decisions/005-body-messages.md`。

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

/// 気持ち。VRM の表情の名前と同じ
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // 使っていない気持ちは、セリフを作る Phase で使う
pub enum Emotion {
    Neutral,
    Happy,
    Angry,
    Sad,
    Relaxed,
    Surprised,
}

/// バックエンド → 体：NEMU. にしてほしいこと。
/// `x`・`y` は、NEMU. のウィンドウの左上からの CSS ピクセル（`y` は下向き）。
/// `id` を付けると、終わったときに体が `BodyEvent::Done` を返す（途中で止められたときも返す）。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BodyCommand {
    /// (x, y) の真下（真上）まで、いま立っている高さのまま ani_歩く で歩く（`y` は使わない）
    WalkTo {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        x: f64,
        y: f64,
    },
    /// その場でジャンプする。着地して立ったら `Done` を返す
    Jump {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
    },
    /// `seconds` 秒（省くと 1.5 秒）しゃがんで、立ち上がる。立ったら `Done` を返す
    Crouch {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        seconds: Option<f64>,
    },
    /// ani_クリック：すばやく手を出して押し、戻す（クリックしているように見せるだけ）。
    /// `x`・`y` があればその向きへ手を出し、なければ体の前を押す。手がいちばん出たときに `Touched`、戻ったら `Done` を返す
    Tap {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
        /// キーボード操作など、体の前で短く押す見せ方
        front: bool,
    },
    /// `text` をキーボードで打っているように手を動かす（本当には打たない）。手もとに打った文字が出る。
    /// `x` があれば、先にその真下まで歩く。打ち終わったら `Done` を返す
    TypeText {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
    },
    /// マウスカーソルとのかかわり方を変える（追いかける・カーソルになる・やめる）
    FollowCursor { mode: FollowMode },
    /// 体の前に透明なパネルを出して、指でちょんちょん押しつづける（`on` が false でしまう）。裏操作モードで AI に任せているあいだ（#187）
    Panel { on: bool },
    /// デバッグ用の「クリックを試す」：`on` が true のあいだ、画面のどこでもクリックを受け取り、押された点を `BodyEvent::Picked` で返す（右クリックで `PickCancelled`）。1回受け取ったら、体が自分でやめる
    PickPoint { on: bool },
    /// ani_ポケットにしまう：閉じたタブ・ウィンドウを、その場でぽんっと小さくして、腰のポーチへ飛ばしてしまう。
    /// `x`・`y`・`width`・`height` は閉じたものがあった場所（真ん中）と大きさ（NEMU. のウィンドウの左上からの CSS ピクセル）。
    /// 省くと、頭の上の少し横に出る。`title` は紙のタブに書く名前。ポーチをたたいて立ち直ったら `Done` を返す
    Pocket {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// 省くと ani_ポケットにしまう。`Fold` なら ani_たたんでしまう
        #[serde(skip_serializing_if = "Option::is_none")]
        style: Option<PocketStyle>,
    },
    /// openTab（#344。名前はまだない）：ani_ポケットにしまう の逆。腰のポーチから光る粒をつまみ出して投げ、
    /// `x`・`y`（新しいタブが出る場所の真ん中。CSS ピクセル）でぽんっとはじけて、`width`・`height` の紙のタブに広がる。
    /// 場所を省くと頭の上の少し横、大きさを省くと小さな紙。はじけるのは始めてから 0.95 秒（`perform.rs` の OPEN_POP）。
    /// 紙が消えたら `Done` を返す
    OpenTab {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
    /// `seconds` 秒（省くと 1.8 秒）、後ろを向いて、シャッターを開け閉めするように全身でスクロールする
    Scroll {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        direction: ScrollDirection,
        #[serde(skip_serializing_if = "Option::is_none")]
        seconds: Option<f64>,
    },
    /// (x, y) に手を伸ばして押す。手が届かない高さならジャンプする。
    /// 下ろした手より低いところは、しゃがんで押す。足もとより下は、腹ばいになって手を下へ伸ばし、
    /// それでも届かなければ、とびおりて落ちながら押す（このときは、触れたら `Touched` を返し、`Release` を待たずに着地して `Done` を返す）。
    /// 手が届いたら `BodyEvent::Touched` を返し、`Release` が来るまで押したまま待つ（5 秒たったら自分で戻る）。
    /// 戻って着地したら `Done` を返す。クリックそのものはバックエンドが送る（体は押しているように見せるだけ）
    ///
    /// `style` を付けると、後ろを向いて（画面を見て）跳んで押す。いちばん高いところで `Touched` を返し、
    /// `Release` は待たずに着地して向き直ってから `Done` を返す。
    /// 押す場所が、体がいま立っているところから跳ばなくても届く高さなら、`style` は使わず、ふつうに押す
    PressAt {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        x: f64,
        y: f64,
        #[serde(skip_serializing_if = "Option::is_none")]
        style: Option<PressStyle>,
        adaptive: bool,
    },
    /// 見本：跳んで押す動きを見せる（押すふりだけ）。押す場所は、画面のまん中の、体がいま立っているところから手が届かない高さ。
    /// 床からではなく足もとから測るので、高いところに立っているときは、押す場所が画面の上の外になることがある
    PressSample { style: PressStyle },
    /// 見本：低いところを押す動きを見せる（押すふりだけ）。押す場所は、体がいま立っているところの横の、足もとから測った高さ。
    /// とびおりる見本は、落ちる高さが要るので、床の近くにいるときは、先に高いところへ移る
    PressLowSample { how: LowSample },
    /// 見本：ふだんは決まった場面でしか出ない動きを、今すぐ見せる（設定の画面とタスクトレイの「動きを見る」から）
    Sample { motion: SampleMotion },
    /// 覚えた踊り（id）を、元のテンポの曲が流れているふりをして 1 回り踊る（設定の「踊ってみる」）
    TryDance { dance: String },
    /// `PressAt` で押したまま待っている体を、着地させる（クリックを送り終えたとき）
    Release { id: u32 },
    /// 押す相手が消えた・止められたので、`PressAt` の id をやめる（依頼文 A1）。体は伸ばしかけた手を、いまの出具合のまま引いて `Done` を返す。
    /// 指がもう届いていたら `Release` と同じ。違う id なら何もしない
    CancelPress { id: u32 },
    /// デバッグ：待たずに今すぐ散歩して、気になるもの（画面に見えている枠のあるもの）を眺める（指示書 D）
    StrollNow,
    /// ヘッドホン（指示書 G）：on・off・press・full（着けてから外すまで通し）
    Headphones { action: String },
    /// 使う人がチャットで話しかけた。ヘッドホンで曲を聞いている途中なら、外して聞き返す（ほかのときは何もしない）
    SpokenTo,
    /// 使う人の声の調子が、はっきり分かった（決定 091）。返事を考えるあいだ、`mood`（声の感情の名前）の顔で聞く。None なら、やめる
    Feel {
        #[serde(skip_serializing_if = "Option::is_none")]
        mood: Option<&'static str>,
    },
    /// 話しかけられたが、返すことがなかった。聞いているのをやめて、曲に戻る
    SpokenOver,
    /// ネムが会話の中で、踊る・曲に乗る・やめる・踊らないを決めた（`will/body.rs`、決定 093）。`id` があれば、体ができるかを `body_chose` で返す
    Choose {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        what: crate::will::body::What,
        /// 頼まれずに、自分から口ずさむ（1 日の数と長さを守る。決定 094）
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        own: bool,
    },
    /// 会話で決めた踊りを、まだ始めていなければ取り消す（返事を止めた・失敗した）。`dancing` なら、踊っている途中でもやめる（通話が始まった・使う人の気持ちが重い）
    Settle { dancing: bool },
    /// 使う人に「やめて」「待って」と言われた。ネムが自分で選んだ反応（`will/heed.rs`、決定 098）をやめる。`quiet`（「静かに」）なら、歩く・曲に乗るなどもやめて静かにする
    Hush { quiet: bool },
    /// クリックされた。知らせ・止める確認・チャットの最小化など、ほかの役目がなかったので、体が返す（決定 098）
    Poked,
    /// 吹き出しにセリフを出し、そのあいだ表情を変える
    Say {
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        emotion: Option<Emotion>,
    },
    /// チャットの返事を吹き出しに出す（読み上げはチャットの側でするので、体は声を出さない）
    /// `said` は同じところまでの本文（改行つき。文ごとの気持ちを読む）、`mood` は NEMU. のいまの気分（声の感情の名前。`voice::feeling_of`）。平常なら省く
    ChatReply {
        text: String,
        said: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        mood: Option<&'static str>,
        /// `mood` が、使う人の声の調子から来たもの（話し終わったあとの顔に残さない）
        felt: bool,
        /// 見たものの話（決定 095）。消えたら残らない吹き出しにだけ出し、作業のパネルには書かない
        seen: bool,
    },
    /// 吹き出しにセリフを 1 つずつ続けて出す（「！」にたまった知らせを 1 回のクリックで全部話す、#418）。
    /// 前のセリフが消えたら次を出す。途中でほかのセリフが来たら、残りは出さない
    SayLines {
        lines: Vec<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        emotion: Option<Emotion>,
    },
    /// いま何をしているか（#163）を、体の動きと頭の上の印で見せる。`text` はカーソルを重ねたときのひとこと。
    /// `Done`・`Trouble` は、しばらくたつと体が自分で `Idle` に戻す
    Status {
        state: AgentState,
        #[serde(skip_serializing_if = "Option::is_none")]
        text: Option<String>,
    },
    /// AI に任せた作業のあいだ（#434）、NEMU. のそばに「いまやっていること」のひとことと「止める」を出す。
    /// `doing` が None なら消す（作業が終わった・止めた）。「止める」が押されたら、体が `BodyEvent::StopTask` を返す
    Task {
        doing: Option<String>,
    },
    /// 頭の上の「！」に、読んでいない知らせの数を伝える（ルーティン #162 で、NEMU. が話したいことがあるとき）。
    /// 0 なら消す。2 以上なら、右上に赤丸で件数を出す（#418）。出しているあいだは、クリックされるまで消えない
    Notice { count: usize },
    /// 表示中のキャラのサンプルからセリフを一つ選んで出す
    SaySample,
    /// キャラを替える。`character` は `app/src/characters/index.ts` の一覧の id
    SetCharacter { character: String },
    /// いま動いているアニメーションの名前を、足もとの札に出す・消す（#241）。`on` を省くと切り替える
    MotionLabel {
        #[serde(skip_serializing_if = "Option::is_none")]
        on: Option<bool>,
    },
    /// いま立っているところ（床かウィンドウの上のふち）に腰かける・立ち上がる（`sit`）。`on` を省くと切り替える
    Sit {
        #[serde(skip_serializing_if = "Option::is_none")]
        on: Option<bool>,
    },
    /// 影（キャラのうしろのデスクトップに落ちる影）をつける・消す。選んだものは、次に起動したときも同じ
    SetShadow { on: bool },
    /// 確かめるため：待機の動き（何も指示がないあいだの動き）を今すぐ見せる。
    /// `act` は `app/src/character.ts` の `IdleAct`（`yawn` など）。省くと、待ち時間を次の段階まで飛ばす
    Idle {
        #[serde(skip_serializing_if = "Option::is_none")]
        act: Option<String>,
    },
    /// 終了のセリフを出してから姿を消す
    Quit,
    /// ボフッとけむりを出して、すぐ姿を消す（家のウィンドウの × で終了するとき、`tray::quit_from_window`）
    Vanish,
    /// ボフッとけむりの中に消える（家に戻るとき、`place::to_room`）。消え終わったら `BodyEvent::Left` を返す。
    /// 次に `Appear` か `Sample`（`Enter`）が来たら、また見えるようにする
    Leave,
    /// 家から出てくる（`place.rs`）：(x, y)（ウィンドウの左上からの CSS ピクセル）でつかまれた形で現れ、その下に下りる
    Appear { x: f64, y: f64 },
    /// 頭の上にリアクションのエフェクト（漫符、`app/src/effects.ts` の `EffectKind`）を出す
    Effect { kind: String },
    /// AI に任せた操作のあとに、操作の中身と結果に合わせた動きをする（#171）。ほかの動きをしているあいだは、しない
    React { kind: Reaction },
    /// ふだんの Chrome でタブ・ウィンドウを閉じた・戻した知らせ（`pocket.rs`）。体は `Pocket` と同じ "pocket" の指示として受け取る。
    /// `count` 枚（ウィンドウごと閉じたらタブの数）を閉じた。ani_ポケットにしまう をしている途中なら、新しく始めずに、手もとの紙に重ねて束にするか、
    /// しまい終えてから 1 回だけまとめてしまう。`restored` が true なら、閉じたタブが戻った：紙がまだ手もとなら 1 枚減らし、なくなったらしまうのをやめる
    #[serde(rename = "pocket")]
    PocketNotice {
        #[serde(skip_serializing_if = "Option::is_none")]
        x: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        y: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        width: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        height: Option<f64>,
        #[serde(skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        count: u32,
        restored: bool,
    },
}

/// ani_ポケットにしまう（`Pop`、ぽんっと小さくして飛ばす）と、ani_たたんでしまう（`Fold`、両手でたたんで入れる）
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PocketStyle {
    Pop,
    Fold,
}

/// AI に任せた操作のあとの動き（#171）。どの動きで見せるかは `app/src/actor.ts` の `react`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reaction {
    /// うまくいった（作業の仕上げができた）
    Success,
    /// うまくいかなかった（エラー・見つからない・できなかった）
    Failure,
    /// 待っている（読み込み・再生・処理）
    Waiting,
    /// 調べている
    Search,
}

/// NEMU. の状態（#163）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AgentState {
    /// 何もしていない
    Idle,
    /// 考え中（チャットの返事を作っている。AI に任せた作業で、AI が次の手を考えている）
    Thinking,
    /// 作業中（AI に任せた作業で、道具を行っている）
    Working,
    /// 使う人の確認を待っている
    Waiting,
    /// できた
    Done,
    /// 困った（エラー・時間切れ）
    Trouble,
}

/// 状態（#163）を体に見せる。
/// 「できた」「困った」「何もしていない」にするとき、ほかのことがまだ続いていれば、そちらの状態を見せる（監査⑫）：
/// AI に任せた作業の途中でチャットの返事が終わっても「できた」にせず、任せた作業のいまの状態（`ai::phase`。道具を行っているあいだは「作業中」、
/// AI が次の手を考えているあいだは「考え中」）のまま、チャットの返事を考えている途中で任せた作業が終わったら「考え中」のまま（作業の結果は「！」や吹き出しで届く）
pub fn show_state(app: &AppHandle, state: AgentState, text: Option<&str>) {
    let ai = crate::ai::is_running().then(crate::ai::phase);
    let (state, text) = settle(state, text.map(str::to_string), ai, crate::chat::is_busy());
    send_to_body(app, BodyCommand::Status { state, text });
}

/// `show_state` で、ほかに続いていることがあれば、そちらの状態にかえる。ai は、AI に任せた作業が続いていれば、そのいまの状態
fn settle(state: AgentState, text: Option<String>, ai: Option<AgentState>, thinking: bool) -> (AgentState, Option<String>) {
    let finished = matches!(state, AgentState::Idle | AgentState::Done | AgentState::Trouble);
    if let Some(ai) = ai.filter(|_| finished) {
        (ai, Some(crate::ai::doing()).filter(|d| !d.is_empty()))
    } else if finished && thinking {
        (AgentState::Thinking, Some("考えているところだよ".to_string()))
    } else {
        (state, text)
    }
}

/// 見本（`Sample`）で見せる動き。くわしくは `app/src/messages.ts` の `sample`
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SampleMotion {
    /// その場で小さくはねる（NEMU. をクリックしたとき）
    Hop,
    /// マウスでつかまれて持ち上げられ、ゆらされて、はなされる
    Grab,
    /// 画面の上端まで持ち上げられ、頭をぶつける
    HeadBump,
    /// Ctrl＋ドラッグのように後ろまで回されて、正面へ戻る
    Spin,
    /// マウスカーソルで頭を撫でられる（ゆっくり → わしゃわしゃ → 長く撫でて、手が離れる）
    Pat,
    /// 曲が流れているふりをして、曲に合わせて揺れる（鳴り始め → 乗ったり休んだり → 曲が止まる。#204）
    Groove,
    /// `Groove` のゆっくりの曲（74 BPM）。体を横にゆったり揺らす乗り方が多くなる
    GrooveSlow,
    /// 人の動きから取った乗り方だけを見せる（腰をひねる・腰を左右に出して両腕を振る・その場で足踏み）
    GrooveTwist,
    GrooveSwing,
    GrooveMarch,
    /// 手拍子・ジャンプ・体全体で・手を重ねて静かに・指を鳴らす・腰に手を当てて・片手を胸に
    GrooveClap,
    GrooveJump,
    GrooveRock,
    GrooveLull,
    GrooveSnap,
    GrooveAkimbo,
    GrooveHeart,
    /// 今ある乗り方を組み合わせたものを、順に全部
    GrooveMixes,
    /// はじめから入っている踊りを 1 回り踊る
    Dance,
    /// 曲が盛り上がったところだけ踊る
    DanceHype,
    /// 曲のところどころで踊る
    DanceSome,
    /// 起動したときの、下から出てくる動き
    Enter,
    /// 終了のセリフを出して消え、また出てくる（アプリは終わらない）
    Exit,
}

/// スクロールの向き
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)] // 上へは、AI の操作に合わせる Phase（#14）で使う
pub enum ScrollDirection {
    Up,
    Down,
}

/// 跳んで押すときの動き方（`PressAt` の `style`、`PressSample`）
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PressStyle {
    /// 背伸びして、つま先立ちを何回かくり返す。届かないので、かがんでジャンプして押す
    Stretch,
    /// 最初から深くかがんで、大きくジャンプして押す
    Leap,
}

/// 低いところを押す見本（`PressLowSample`）
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LowSample {
    /// しゃがんで、指先で押す
    Squat,
    /// 腹ばいになって、手を下へ伸ばして押す
    Prone,
    /// 腹ばいでは届かないので、とびおりて、落ちながら押す
    Drop,
}

/// マウスカーソルとのかかわり方
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FollowMode {
    /// カーソルの下へ歩いて追いかけ、カーソルを見る
    Chase,
    /// カーソルのところへ浮かび、指先をカーソルにつけていっしょに動く
    Become,
    /// やめる
    Off,
}

/// 体 → バックエンド：体で起きたこと
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum BodyEvent {
    /// 体の準備ができて、指示を受け取れるようになった
    Ready,
    /// 使う人が NEMU. をクリックした
    Clicked,
    /// `id` の付いた指示が終わった。
    /// `interrupted` が true なら、次の指示が来て途中で止められた（`WalkTo` なら着いていない）
    Done { id: u32, interrupted: bool },
    /// `PressAt` で手が押す場所に届いた（バックエンドはここでクリックを送る）。`Tap` で手がいちばん出た
    Touched { id: u32 },
    /// 影をつけた・消した（起動したときと、`SetShadow` で変えたとき）。タスクトレイのメニューのチェックを合わせる
    Shadow { on: bool },
    /// 終了の演出が終わった
    QuitFinished,
    /// `PickPoint` のあいだに、使う人が (x, y)（NEMU. のウィンドウの左上からの CSS ピクセル）を左クリックした
    Picked { x: f64, y: f64 },
    /// `PickPoint` のあいだに、使う人が右クリックした（やめる）
    PickCancelled,
    /// 使う人が NEMU. をドラッグして (x, y)（NEMU. のウィンドウの左上からの CSS ピクセル）で離した。家のウィンドウの上なら家に戻る（`place.rs`）
    Dropped { x: f64, y: f64 },
    /// AI に任せた作業のそばの「止める」が押された（#434）。タスクトレイの「AI を止める」と同じに止める
    StopTask,
    /// 使う人が NEMU. をなでた・つかんだ・クリックした。`ms` は長さ、`side` はつかんで離した場所（決定 095）
    Handled { how: crate::see::signs::Touch, ms: u32, side: Option<crate::see::signs::Side> },
    /// `Leave` のけむりが晴れた（家に戻るので、体のウィンドウを隠してよい）
    Left,
}

/// 体に指示を送る
pub fn send_to_body(app: &AppHandle, command: BodyCommand) {
    if let Err(e) = app.emit_to("main", "body-command", command) {
        eprintln!("体に指示を送れなかった: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 任せた作業の途中でチャットの返事が終わっても、「できた」にしない
    #[test]
    fn keeps_working_while_the_ai_works() {
        let (state, _) = settle(AgentState::Done, Some("返事したよ".into()), Some(AgentState::Working), false);
        assert_eq!(state, AgentState::Working);
        let (state, _) = settle(AgentState::Idle, None, Some(AgentState::Working), false);
        assert_eq!(state, AgentState::Working);
        // AI が次の手を考えているあいだなら、「考え中」に戻す
        let (state, _) = settle(AgentState::Done, Some("返事したよ".into()), Some(AgentState::Thinking), false);
        assert_eq!(state, AgentState::Thinking);
    }

    #[test]
    fn keeps_thinking_while_the_chat_thinks() {
        let (state, _) = settle(AgentState::Done, Some("任された作業ができたよ".into()), None, true);
        assert_eq!(state, AgentState::Thinking);
    }

    #[test]
    fn shows_the_state_when_nothing_else_runs() {
        let (state, text) = settle(AgentState::Done, Some("返事したよ".into()), None, false);
        assert_eq!(state, AgentState::Done);
        assert_eq!(text.as_deref(), Some("返事したよ"));
        // 確認を待つ・考え中は、ほかが続いていてもそのまま見せる
        let (state, _) = settle(AgentState::Waiting, None, Some(AgentState::Working), true);
        assert_eq!(state, AgentState::Waiting);
    }
}
