// 体（フロントエンド）とバックエンド（Rust）のあいだのメッセージ。
// 形を変えるときは、src-tauri/src/messages.rs と backend-mock.ts も一緒に変える。
// 決めた理由は docs/decisions/005-body-messages.md。
import type { EffectKind } from "./effects";

import type { IdleAct } from "./character";
import type { DanceWhat } from "./dance-choice";

/** 気持ち。VRM の表情の名前と同じ */
export type Emotion = "neutral" | "happy" | "angry" | "sad" | "relaxed" | "surprised";

/**
 * バックエンド → 体：NEMU. にしてほしいこと。
 * x・y は、NEMU. のウィンドウの左上からの CSS ピクセル（y は下向き）。
 * id を付けると、終わったときに体が { type: "done", id, interrupted } を返す。
 */
export type BodyCommand =
  /** (x, y) の真下（真上）まで、いま立っている高さのまま歩く。y は使わない */
  | { type: "walkTo"; id?: number; x: number; y: number }
  /** その場でジャンプする。着地して立ったら done を返す */
  | { type: "jump"; id?: number }
  /** seconds 秒（省くと 1.5 秒）しゃがんで、立ち上がる。立ったら done を返す */
  | { type: "crouch"; id?: number; seconds?: number }
  /**
   * ani_クリック：すばやく手を出して押し、戻す（クリックしているように見せるだけで、本当にはクリックしない）。
   * x・y があればその向きへ手を出し、なければ腕を構えて、体の横を人差し指でつつく。手がいちばん出たとき、押した場所（なければ指先）に波紋が出る。
   * 歩いて近づいたり跳んだりはしない（それは pressAt）。
   * 手がいちばん出たときに touched、戻ったら done を返す
   */
  | { type: "tap"; id?: number; x?: number; y?: number; front?: boolean }
  /**
   * text をキーボードで打っているように手を動かす（本当には打たない）。手もとに、打った文字が1文字ずつ出る。
   * x があれば、先にその真下まで歩く（検索欄の下へ行って打つ）。y はまだ使っていない。打ち終わったら done を返す
   */
  | { type: "typeText"; id?: number; text: string; x?: number; y?: number }
  /**
   * マウスカーソルとのかかわり方を変える。"chase"：カーソルの下へ歩いて追いかけ、カーソルを見る。
   * "become"：カーソルのところへ浮かび、指先をカーソルにつけていっしょに動く（そのあいだクリックは下に通す）。"off"：やめる
   */
  | { type: "followCursor"; mode: "chase" | "become" | "off" }
  /** 体の前に透明なパネルを出して、指でちょんちょん押しつづける（on が false でしまう）。裏操作モードで AI に任せているあいだ（#187） */
  | { type: "panel"; on: boolean }
  /**
   * デバッグ用の「クリックを試す」：on が true のあいだ、画面のどこでもクリックを受け取り、押された点を picked で返す（右クリックで pickCancelled）。
   * 1回受け取ったら、体が自分でやめる
   */
  | { type: "pickPoint"; on: boolean }
  /**
   * ani_ポケットにしまう：閉じたタブ・ウィンドウを、その場でぽんっと小さくして、腰のポーチ（ポケット）へ飛ばしてしまう。
   * x・y・width・height は閉じたものがあった場所（真ん中）と大きさ（CSS ピクセル）。紙はそこに出て、小さくなってからポーチへ飛ぶ。
   * 省くと、頭の上の少し横に出る。title は紙のタブに書く名前。ポーチをたたいて立ち直ったら done を返す。
   * style が "fold" なら ani_たたんでしまう（紙が手もとへ飛んできて、両手で 2 回たたんでからポーチに入れる）。
   * しまっている途中に届いたら、最初からやり直さず、手もとの紙に重ねて束にするか、しまい終えてから 1 回だけまとめてしまう。
   * count は閉じた枚数（省くと 1。ウィンドウごと閉じたらタブの数）。
   * restored が true なら、閉じたタブが戻った（Chrome の拡張が知らせる）：紙がまだ手もとなら 1 枚減らし、なくなったら今の姿勢からしまうのをやめる。
   * しまい終えていれば何もしない
   */
  /**
   * openTab（#344。名前はまだない）：ani_ポケットにしまう の逆。腰のポーチから光る粒をつまみ出して投げ、
   * x・y（新しいタブが出る場所の真ん中。CSS ピクセル）でぽんっとはじけて、width・height の紙のタブに広がる。
   * 場所を省くと頭の上の少し横、大きさを省くと小さな紙。title は紙のタブに書く名前（省くと「新しいタブ」）。
   * はじけるのは始めてから 0.95 秒（characters/open-tab-pose.ts の OPEN_POP）。紙が消えたら done を返す
   */
  | { type: "openTab"; id?: number; x?: number; y?: number; width?: number; height?: number; title?: string }
  | {
      type: "pocket";
      id?: number;
      x?: number;
      y?: number;
      width?: number;
      height?: number;
      title?: string;
      style?: "pop" | "fold";
      count?: number;
      restored?: boolean;
    }
  /** seconds 秒（省くと 1.8 秒）、後ろを向いて、シャッターを開け閉めするように全身でスクロールする。direction は "down"（下へ）か "up"（上へ） */
  | { type: "scroll"; id?: number; direction: "up" | "down"; seconds?: number }
  /**
   * (x, y) に手を伸ばして押す。手が届かない高さならジャンプする。
   * 下ろした手より低いところは、しゃがんで押す。足もとより下は、腹ばいになって手を下へ伸ばし、
   * さらに低い場所は、腹ばいで一度押してからとびおりる（touched を返し、release を待たずに着地して done を返す）。
   * 手が届いたら { type: "touched", id } を返し、release が来るまで押したまま待つ（5 秒たったら自分で戻る）。
   * 戻って着地したら done を返す。クリックそのものはバックエンドが送る（体は押しているように見せるだけ）
   */
  | { type: "pressAt"; id?: number; x: number; y: number; style?: PressStyle; adaptive?: boolean }
  /**
   * 見本：跳んで押す動きを見せる（押すふりだけ）。押す場所は、画面のまん中の、NEMU. がいま立っているところから手が届かない高さ。
   * 床からではなく足もとから測るので、高いところに立っているときは、押す場所が画面の上の外になることがある
   */
  | { type: "pressSample"; style: PressStyle }
  /**
   * 見本：低いところを押す動きを見せる（押すふりだけ）。押す場所は、NEMU. がいま立っているところの横の、足もとから測った高さ。
   * とびおりる見本は、落ちる高さが要るので、床の近くにいるときは、先に高いところへ移る
   */
  | { type: "pressLowSample"; how: LowSample }
  /**
   * 見本：ふだんは決まった場面でしか出ない動きを、今すぐ見せる（設定の画面とタスクトレイの「動きを見る」から）。
   * hop：その場で小さくはねる（NEMU. をクリックしたとき）。
   * grab：マウスでつかんで持ち上げ、左右にゆらして、はなす。spin：Ctrl＋ドラッグのように後ろまで回して、正面へ戻す。
   * enter：起動したときの、下から出てくる動き。exit：終了のセリフを出して消え、また出てくる（アプリは終わらない）。
   * pat：マウスで頭を撫でられる（撫でる → わしゃわしゃ → 撫でつづける → 手が離れる）。
   * groove：曲が流れているふりをして、曲に合わせて揺れる（鳴り始め → 乗ったり休んだり → 曲が止まる。#204）。
   * grooveSlow：groove のゆっくりの曲（74 BPM）。体を横にゆったり揺らす乗り方が多くなる
   * grooveTwist・grooveSwing・grooveMarch：人の動きから取った乗り方だけを見せる（腰をひねる・両腕を振る・足踏み）
   * grooveClap・grooveJump・grooveRock・grooveLull・grooveSnap・grooveAkimbo・grooveHeart：手拍子・ジャンプ・体全体で・手を重ねて静かに・指を鳴らす・腰に手を当てて・片手を胸に
   * grooveMixes：今ある乗り方を組み合わせたもの（actor/groove.ts の MIXES）を、順に全部
   * dance：はじめから入っている踊りを 1 回り踊る
   */
  | { type: "sample"; motion: SampleMotion }
  /** 覚えた踊り（id）を、元のテンポの曲が流れているふりをして 1 回り踊る（設定の「踊ってみる」） */
  | { type: "tryDance"; dance: string }
  /** pressAt で押したまま待っている体を、着地させる（バックエンドがクリックを送り終えたとき） */
  | { type: "release"; id: number }
  /** 押す相手が消えた・止められたので、pressAt の id をやめる。立つ形へ戻して done を返す */
  | { type: "cancelPress"; id: number }
  | { type: "headphones"; action: "on" | "off" | "press" | "full" }
  /** 使う人がチャットで話しかけた。ヘッドホンで曲を聞いている途中なら、外して聞き返す（ほかのときは何もしない） */
  | { type: "spokenTo" }
  /** 使う人の声の調子が、はっきり分かった（決定 091）。返事を考えるあいだ、mood（characters/feelings.ts の名前）の顔で聞く。mood がなければ、やめる */
  | { type: "feel"; mood?: string }
  /** 話しかけられたが、返すことがなかった。聞いているのをやめて、曲に戻る */
  | { type: "spokenOver" }
  /** ネムが会話の中で、踊る・曲に乗る・やめる・踊らないを決めた（dance-choice.ts、決定 093）。id があれば、できるかを body_chose で返す */
  | { type: "choose"; id?: number; what: DanceWhat; own?: boolean }
  /** 会話で決めた踊りを、まだ始めていなければ取り消す。dancing なら、踊っている途中でもやめる */
  | { type: "settle"; dancing: boolean }
  /** 使う人に「やめて」「待って」と言われた：自分で選んだ反応（heed.ts、決定 098）をやめる。quiet（「静かに」）なら、歩く・曲に乗るなどもやめる */
  | { type: "hush"; quiet: boolean }
  /** クリックされた。ほかの役目（知らせ・止める確認など）がなかったので、体が返す（決定 098） */
  | { type: "poked" }
  /** デバッグ：待たずに今すぐ散歩して、気になるものを眺める（指示書 D） */
  | { type: "strollNow" }
  /** 吹き出しにセリフを出し、そのあいだ表情を変える */
  | { type: "say"; id?: number; text: string; emotion?: Emotion }
  /**
   * チャットの返事を吹き出しに出す（読み上げはチャットの側でするので、体は声を出さない）。
   * 顔は、文ごとのことばの気持ちに合わせる。said は吹き出しと同じところまでの本文（改行つき）、mood は NEMU. のいまの気分（声の感情の名前。characters/feelings.ts）で、平常なら省く
   */
  | { type: "chatReply"; text: string; said: string; mood?: string; felt: boolean; seen: boolean }
  /** 吹き出しにセリフを 1 つずつ続けて出す（「！」にたまった知らせを全部話す、#418）。途中でほかのセリフが来たら、残りは出さない */
  | { type: "sayLines"; lines: string[]; emotion?: Emotion }
  /**
   * いま何をしているか（#163）を、体の動きと頭の上の印で見せる。text はカーソルを重ねたときに出すひとこと（省くと state ごとの決まり文句）。
   * done と trouble は、しばらくたつと自分で idle に戻る。ほかの動き（歩く・押すなど）のあいだは、状態の動きを止めてその動きを優先する
   */
  | { type: "status"; state: AgentState; text?: string }
  /**
   * AI に任せた作業のあいだ（#434）、NEMU. のそばに「いまやっていること」のひとことと「止める」を出す。doing が null なら消す。
   * 「止める」が押されたら stopTask を返す
   */
  | { type: "task"; doing: string | null }
  /**
   * 頭の上の「！」に、読んでいない知らせの数を伝える（ルーティン #162 で、NEMU. が話したいことがあるとき）。
   * 0 なら消す。2 以上なら、右上に赤丸で件数を出す（#418）。出しているあいだは、クリックされるまで消えない
   */
  | { type: "notice"; count: number }
  /** 表示中のキャラのサンプルからセリフを一つ選んで出す */
  | { type: "saySample" }
  /** キャラを替える。character は app/src/characters/index.ts の一覧の id（"nemu"・"dummy"・"slime"） */
  | { type: "setCharacter"; character: string }
  /** いま動いているアニメーションの名前を、足もとの札に出す・消す（#241）。on を省くと切り替える。選んだものは、次に起動したときも同じ */
  | { type: "motionLabel"; on?: boolean }
  /** 影（キャラのうしろのデスクトップに落ちる影）をつける・消す。選んだものは、次に起動したときも同じ */
  | { type: "setShadow"; on: boolean }
  /**
   * 確かめるため：待機の動き（何も指示がないあいだの動き）を今すぐ見せる。
   * act を省くと、待ち時間を次の段階まで飛ばす（小さなゆれ → あくび・のび → スマホ → 居眠り）
   */
  | { type: "idle"; act?: IdleAct }
  /**
   * いま立っているところに腰かける（`sit`）。床ならタスクバーの上の端、ウィンドウの上に立っていればそのふちに。
   * on が false なら立ち上がる。省くと切り替える。ドラッグでふちの近くに離しても腰かける
   */
  | { type: "sit"; on?: boolean }
  /** 終了のセリフを出してから姿を消す */
  | { type: "quit" }
  /** セリフなしで、体ぜんぶを包むけむりをボフッと出してすぐ姿を消す（家のウィンドウの × で終了するとき） */
  | { type: "vanish" }
  /** ボフッとけむりの中に消える（部屋に戻るとき）。けむりが晴れたら left を返す。次の appear か登場でまた見える */
  | { type: "leave" }
  /** 家から出てくる（place.rs）：(x, y)（ウィンドウの左上からの CSS ピクセル）でつかまれた形で現れ、その下に下りる */
  | { type: "appear"; x: number; y: number }
  /** 頭の上にリアクションのエフェクト（漫符、effects.ts）を出す */
  | { type: "effect"; kind: EffectKind }
  /** AI に任せた操作のあとに、操作の中身と結果に合わせた動きをする（#171、actor.ts の react） */
  | { type: "react"; kind: Reaction };

/** AI に任せた操作のあとの動き（#171）：うまくいった・うまくいかなかった・待っている・調べている */
export type Reaction = "success" | "failure" | "waiting" | "search";

/**
 * pressAt の押し方。省くと、正面を向いて手を伸ばす（届かなければ跳ぶ）。
 * "stretch" は後ろを向き、つま先立ちを 2〜3 回くり返して届かず、ジャンプして押す。"leap" は後ろを向き、最初から大きく跳んで押す。
 * 押す場所が、いま立っているところから跳ばなくても届く高さなら、style は使わず、ふつうに押す。
 * どちらも、いちばん高いところで touched を返し、着地して向き直ったら done を返す（release は待たない）
 */
export type PressStyle = "stretch" | "leap";

/** 見本（sample）で見せる動き */
export type SampleMotion = "hop" | "grab" | "headBump" | "spin" | "enter" | "exit" | "pat" | "groove" | "grooveSlow" | "grooveTwist" | "grooveSwing" | "grooveMarch" | "grooveClap" | "grooveJump" | "grooveRock" | "grooveLull" | "grooveSnap" | "grooveAkimbo" | "grooveHeart" | "grooveMixes" | "dance" | "danceHype" | "danceSome";

/** NEMU. の状態（#163）。idle：何もしていない、thinking：考え中、working：作業中、waiting：使う人の確認待ち、done：できた、trouble：困った */
export type AgentState = "idle" | "thinking" | "working" | "waiting" | "done" | "trouble";

/**
 * 低いところを押す見本（pressLowSample）。"squat" は、しゃがんで指先で押す。"prone" は、腹ばいになって手を下へ伸ばして押す。
 * "drop" は、腹ばいで一度押してからとびおりる
 */
export type LowSample = "squat" | "prone" | "drop";

/** 体 → バックエンド：体で起きたこと */
export type BodyEvent =
  /** 体の準備ができて、指示を受け取れるようになった */
  | { type: "ready" }
  /** 使う人が NEMU. をクリックした */
  | { type: "clicked" }
  /** id の付いた指示が終わった。interrupted が true なら、次の指示が来て途中で止められた（着いていない） */
  | { type: "done"; id: number; interrupted: boolean }
  /** pressAt で手が押す場所に届いた（バックエンドはここでクリックを送る）。tap で手がいちばん出た */
  | { type: "touched"; id: number }
  /** 影をつけた・消した（起動したときと、setShadow で変えたとき）。タスクトレイのメニューのチェックを合わせる */
  | { type: "shadow"; on: boolean }
  /** 終了の演出が終わった */
  | { type: "quitFinished" }
  /** pickPoint のあいだに、使う人が (x, y) を左クリックした */
  | { type: "picked"; x: number; y: number }
  /** pickPoint のあいだに、使う人が右クリックした（やめる） */
  | { type: "pickCancelled" }
  /** 使う人が NEMU. をドラッグして (x, y) で離した。家のウィンドウの上なら家に戻る（place.rs） */
  | { type: "dropped"; x: number; y: number }
  /** AI に任せた作業のそばの「止める」が押された（#434）。タスクトレイの「AI を止める」と同じに止める */
  | { type: "stopTask" }
  /** 使う人が NEMU. をなでた・つかんだ・クリックした。ms は長さ、side はつかんで離した場所（決定 095） */
  | { type: "handled"; how: "pat" | "hold" | "click"; ms: number; side: "left" | "middle" | "right" | null }
  /** leave のけむりが晴れた */
  | { type: "left" };
