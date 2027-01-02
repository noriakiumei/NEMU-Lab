import type * as THREE from "three";
import type { CuePose } from "./cue-board";
import type { Emotion } from "./messages";
import type { Dance } from "./dance/dance";
import type { LipShape } from "./lip-sync";
import type { Burst, Feeling } from "./characters/feelings";

// キャラの決まり。アプリ（actor.ts）は「いつ・どこへ・何をしているか」を決め、
// キャラの体（CharacterBody）は「それをどう見せるか」を決める。
// 人型（骨を回す）でも、スライム（形を変える）でも、同じ Motion を受け取って動く。
// 決めた理由は docs/decisions/010-characters.md。

/**
 * 毎フレーム、アプリからキャラの体に渡す「いま何をしているか」。
 * 長さはメートル、時間は秒。進み具合（k）は 0〜1。動いていないものは null か 0。
 * キャラが持たない動作は、受け取って何もしなければ省略になる。そのキャラなりの代わりの動きで見せてもよい。
 */
/** キーを打った手が、はねて戻るまでの時間（秒） */
export const KEY_BOUNCE = 0.16;


/** 首に掛けたヘッドホンの様子（指示書 G。actor/headphones.ts）。k は 0 = 首、1 = 耳。left・right は、その手がカップに触れている度合い */
export interface Headphones {
  k: number;
  left: number;
  right: number;
  /** 目を下げる・頭を迎えに行かせる度合い */
  dip: number;
  /** 片耳を押さえている度合い（+ は体の左手、- は右手） */
  press: number;
}

export interface Motion {
  /** 見比べる・指さす相手のある向き（-1〜1。画面の右がプラス）。画面のウィンドウから決める */
  sights?: [number, number];
  /** 寄りかかれる壁（画面の端）：どちら側（1 = 画面の右）か、足もとの真ん中からの距離（メートル）。なければ省く */
  wall?: { side: 1 | -1; dist: number } | null;
  /** 前のフレームからの時間と、動き始めてからの時間 */
  dt: number;
  /** 話している（吹き出しを出している）あいだ。モニター側の人間を見て話すのは、look の human で伝える */
  talking?: boolean;
  /** 使う人の話を聞いてうなずいた回数。増えたら 1 回うなずく */
  nods?: number;
  /** 名前を呼ばれて、耳を傾けて聞いている（決定 108） */
  attending?: boolean;
  /** 声に合わせた口（リップシンク。lip-sync.ts）。声が鳴っていないあいだは null か省く */
  lip?: LipShape | null;
  time: number;
  /** このフレームで横に動いた量（CSS ピクセル。プラスで右）。歩く足の運びに使う。浮いているとき・つかまれているときは 0 */
  stride: number;
  /** このフレームで横に動いた量（CSS ピクセル）。つかまれてゆれる向きに使う */
  moved: number;
  /**
   * 歩いて向かっている先（行き先を決めて歩いているあいだだけ。歩き出す前の、行き先を見ているあいだも入る）：
   * left は残りの距離（CSS ピクセル。プラスで右）、eta は着くまでの時間（秒）。
   * 体は、動き出す前に行き先を見て向きを変えはじめ、止まる場所に足をそろえて着く
   */
  walk?: {
    left: number;
    eta: number;
    /** 進む向きへ向いて歩く（true）か、向きを変えずに足を運ぶ（false）か。省くと、体が距離と向きから決める */
    face?: boolean;
  } | null;
  /**
   * 立つ向きを変える頼み（中間アニメーションのルール。actor/links.ts）：by だけ回る（ラジアン。プラスで画面の右へ）。
   * rate は回る速さ（1 秒あたりの割合。小さいほどゆっくり）。id が前と変わったら、新しい頼み。
   * この値が来る体（null でも）は、立つ向きを自分では変えない。来ない体（undefined）は、自分でときどき変える
   */
  restTurn?: { id: number; by: number; rate: number } | null;
  /** 床から浮いている高さ（カーソルになって浮く分・ジャンプ・押すときに跳ぶ分の合計）と、クリックされてはねている高さ */
  lift: number;
  hop: number;
  /** はねているあいだの、ひざ・腕の形（actor/curves.ts の hopAt）。はねていなければ null か省く */
  hopShape?: import("./actor/curves").HopShape | null;
  /** カーソルになって浮いている度合いと、そのために浮いている高さ */
  floating: number;
  floatLift: number;
  /** つかまれている度合い */
  held: number;
  /** しゃがんでいる度合い */
  crouch: number;
  /** ジャンプ：crouch（かがむ）→ air（跳んでいる）→ land（着地してひざで受けとめる）と、その段階の進み */
  jump: { opening?: boolean; mocap?: boolean; /** 横へ跳ぶ側（1 = 画面の右、-1 = 左） */ side?: 1 | -1; /** 腰かけたところから、ふちを押して跳ぶ */ seated?: boolean; /** 着いたコマで、受けとめずに次の動きへ移る */ onward?: boolean; phase: "crouch" | "air" | "land"; k: number } | null;
  /** 後ろを向いてジャンプで押す（pressAt の style）。いまの段階と進み。体は後ろ（画面のほう）を向いて見せる */
  leap: Leap | null;
  /** 低いところを押す（pressAt で、押す場所が手を下ろした高さより低いとき）。していなければ null */
  low: Low | null;
  /**
   * ani_クリック：手を出す度合いと、画面を押す場所（足もとから右・上）。turn は方向転換、weight は重心移動の度合い。
   * 腕は、次の順に少しずつ重ねて動かす（どれも 0〜1）：elbow ひじを体の外へ張って曲げる → finger 人差し指だけを出した手の形 →
   * indexBend 人差し指を曲げる → roll 前腕を回して手の甲を上へ向ける（右腕は NEMU. から指先を見て反時計回り）→ extend 構えた所から押す場所へ手を伸ばす（伸ばす前に少しマイナスになり、手を引く）
   */
  tap: {
    k: number;
    point?: {
      dx: number;
      above: number;
      side: 1 | -1;
      turn: number;
      /** 歩きながら手を伸ばしはじめている（足と体の向きは、歩くほうに任せる） */
      walking?: boolean;
      weight: number;
      finger: number;
      elbow: number;
      indexBend: number;
      roll: number;
      extend: number;
      /** 途中でやめて、手を胸の前へ引き寄せている度合い（0〜1。省くと 0） */
      tuck?: number;
    };
  } | null;
  /**
   * ani_クリック のうち、体の横を人差し指でつつくもの（透明なパネル・物理キー）。脚は使わない（座っていても同じ形でつつける）。
   * ready は腕を構えている度合い（0〜1。ひじを曲げて手を体の横に上げ、人差し指だけを出す）。push は指を出している度合い
   * （0 = 構え、1 = 触れたところ。マイナスは、ためて引いているか、はね返って手前に来ている）。bend は触れて指がたわむ度合い（0〜1）。
   * aim はつつく場所の、構えからのずれ（メートル。x は外、y は上、z は前）。side はつつく手の側（1 = 画面の右）
   */
  poke: { ready: number; push: number; bend: number; aim: { x: number; y: number; z: number }; side: 1 | -1 } | null;
  /** タイピング：手を出している度合い、いま打った手（0 か 1）、最後にキーを打ってからの時間、もう片方の手で打ってからの時間 */
  typing: { k: number; hand: number; sinceKey: number; sinceOther: number } | null;
  /**
   * ani_ポケットにしまう（pocket）。t は始めてからの時間（秒。時間割は characters/pocket-pose.ts）。
   * from は閉じたものがあった場所（真ん中が足もとの真ん中からどれだけ右・上か）と大きさ（メートル）。なければ頭の上の少し横。
   * 紙ときらきらは体ではなく pocket-view.ts が画面に重ねて描くので、体は骨の動きだけを作る。title は紙のタブに書く名前
   */
  pocket: {
    /** pop：ani_ポケットにしまう。fold：ani_たたんでしまう（紙を両手でたたむ。手に届いてからの紙は体が 3D で持つ） */
    // out：openTab（#344。ポーチから光る粒を出して投げ、新しいタブの紙に広げる。時間割は characters/open-tab-pose.ts。from は投げる先）
    style: "pop" | "fold" | "out";
    t: number;
    /** 束の端をそろえている進み（0〜1。していなければ 0） */
    align?: number;
    /** 閉じたタブが戻って、手を止めている・紙を開き直している */
    back?: boolean;
    title: string;
    from: { dx: number; above: number; width: number; height: number } | null;
  } | null;
  /** スクロール：構えている度合いと、手の高さ（0 = ひざの前、1 = 頭の上） */
  scroll: { k: number; high: number } | null;
  /** カンペを両手で取り出し、持っている形 */
  cue: CuePose | null;
  /**
   * 見る場所（画面の CSS ピクセル）と、足もとの位置。マウスを追いかけているときはカーソル。
   * 後ろを向いて跳んで押すときは、近づくところから押し終わるまで押す場所（screen：画面の中、体の後ろ側にある）。
   * weight は頭をそちらへ向ける度合い、eyes は目をそちらへ向ける度合い（どちらも 0〜1。省くと 1）。
   * 近くのカーソルを見るときに、目を先に、頭を少しずつ向けるのに使う。
   * blink・tuck は、カーソルが顔のごく近くに入ったときの一度だけの反応（まぶたを閉じる・顎を引く度合い。0〜1。省くと 0）
   */
  look: {
    x: number;
    y: number;
    feetX: number;
    groundY: number;
    screen?: boolean;
    weight?: number;
    eyes?: number;
    /** モニター側にいる人間を見る（x・y は使わない） */
    human?: boolean;
    /** 首だけでは楽に見られないとき、この秒数だけ見つづけたら、体も向ける（省くと、体は向けない。カーソルは体の決まりで向ける） */
    body?: number;
    /** 画面の中の場所を見るとき、首を回す角度の上限（ラジアン。省くと 0.5） */
    turn?: number;
    blink?: number;
    tuck?: number;
  } | null;
  emotion: Emotion;
  /** 返事を話しているときの、いまの文の気持ち（emotion より細かい）。返事を話していなければ null か省く */
  feeling?: Feeling | null;
  /** いまの文で、大げさな顔をするか（たまにだけ）。しなければ null か省く */
  burst?: Burst | null;
  /** 話のあとに残っている気分。残っていなければ null か省く */
  mood?: Feeling | null;
  /** 夜ふけ（眠い時間）か */
  lateNight?: boolean;
  /** 待機の動き（何も指示がないあいだ）。ほかの動きをしているあいだは null（重ねない。#146） */
  idle: IdleMotion | null;
  /** 使う人がマウスで頭を撫でている（`pat`）。撫でられていなければ null */
  pat: Pat | null;
  /** 画面上端に頭が当たった反応。衝撃、手で押さえる動き、痛そうな顔の度合い（0〜1） */
  headBump: { flinch: number; hold: number; pain: number } | null;
  /** 曲に合わせて揺れている（`groove`。#204）。揺れていなければ null */
  groove: Groove | null;
  /** ヘッドホンを着けている・着けている途中（指示書 G）。首に掛けているだけなら null か省く */
  headphones?: Headphones | null;
  /** ふち（ウィンドウの上のふち・タスクバーの上の端）に腰かけている（`sit`）。座っていなければ null */
  sit: Sit | null;
  /**
   * 考え中（状態が thinking のあいだ。ani_考え中）。考えていなければ null。ほかの動き（押す・歩く・撫でられるなど）のあいだは来ない。
   * 座っていても使えるように、上半身（と顔）だけで見せる
   */
  think: Think | null;
  /**
   * 何もしないで立っている度合い（0〜1）。止まって少しすると 1 になり、ほかの動きが始まるとすぐ 0 に戻る。
   * 立って待っているあいだ、左右の足に交互に体重を乗せかえるのに使う
   */
  rest: number;
  /**
   * 使う人が Ctrl＋ドラッグで回した向き（ラジアン。プラスで体の正面が画面の右へ回る）。
   * アプリが体の入れ物ごと回すので、体はこの分を自分で回さなくてよい。カーソルを見る向きを計算するときに差し引く
   */
  spin: number;
}

/**
 * 待機の動きの種類。look（きょろきょろ）、shift（体重を乗せかえる）、yawn（あくび）、stretch（のび）、
 * neck（首を回す）、toeTap（つま先でトントン）、scratch（頭をかく）、phone（スマホをいじる）、
 * doze（こっくりこっくり → しゃがんで寝る。座っているときは、船をこいで → 背中を丸めて寝る。起こされるまで続く）、startle（はっと気づく）、
 * swing（座ったまま、足をぶらぶらさせる。座っているときだけ）。
 * 立ったしぐさ：reachFront（胸の前で手を組んで、正面へ押し出す）、
 * sigh（溜息）、deepBreath（深呼吸）、heelTap（つま先を残して、かかとでトントン）、cough（口を覆って咳）、
 * fingerPlay（指遊び。片方の親指で反対の手の指先を小指から順に触り、人差し指で少し止まる）、
 * palmWait（空いた手で、小さく「ちょっと待って」と手のひらを見せる）、
 * findLine（居眠りから起きたあと、スマホで読んでいた行を探して、続きを読む）、
 * nodOff（座って居眠りし、上体が支えから外れかけて、はっと起きる。座っているときだけ）、
 * sitSwingBack（足をぶらぶらさせたまま、後ろに手をついて体を倒し、また戻る。人の動きを撮って測った振り。swing とは別の動き。座っているときだけ）
 * 撮った動画（大本.MOV）から測った、眺める動き：gazeUp（腕を下ろしたまま、上をぼんやり見上げる）、claspBehind（手を腰のうしろで組んで立ち、横をちらっと見る）、peekDown（上体を前へ倒して足もとをのぞきこむ）、
 * lookUpHigh（上半身を片側へ向けて高いところを見上げる）、crossLookUp（腕を組み、首をかしげて上を見て考える）。立っているときだけ
 */
export type IdleAct =
  | "look"
  | "shift"
  | "yawn"
  | "stretch"
  | "neck"
  | "toeTap"
  | "scratch"
  | "phone"
  | "doze"
  | "startle"
  | "swing"
  | "reachFront"
  | "sigh"
  | "deepBreath"
  | "heelTap"
  | "cough"
  | "fingerPlay"
  | "wallLean"
  | "handsBack"
  | "kneeHug"
  | "compare"
  | "footTest"
  | "palmWait"
  | "findLine"
  | "nodOff"
  | "sitSwingBack"
  | "claspBehind"
  | "gazeUp"
  | "peekDown"
  | "lookUpHigh"
  | "crossLookUp";

/** 待機の動きの、いまの様子 */
export interface IdleMotion {
  act: IdleAct;
  /** 始めてからの時間と、この動きの長さ（秒。doze は終わらないので Infinity） */
  t: number;
  time: number;
  /** 重みづけ（0〜1）。ほかの動きが来たら、すばやく 0 へ下げてから消す */
  w: number;
  /** 左右どちら向きにするか（1 か -1）。同じ動きでも毎回少し変える */
  side: number;
  /** はっと気づく（startle）とき：その前にしていた動き。そこからなめらかに戻す */
  prev?: IdleMotion;
  /** 台本で動かすとき：この回に選んだ、場所・速さ・回数など（characters/gesture/。試作） */
  take?: import("./characters/gesture/script").GestureTake;
  /** 前の動きから、手を腰のうしろで組んだまま始まる（idle.ts の CLASPED。いったん下ろしてまた組まない） */
  clasped?: boolean;
  /** 台本のない動きの、この回の速さ（1 がふつう）と、途中の速さの変わり方（ラジアン）。t はこの速さで進む（idle.ts の paceOf） */
  pace?: number;
  drift?: number;
}

/**
 * 撫でられているときの気分。アプリが決め、キャラの体が顔と動きで見せる。
 * startled（触られて、びくっ）→ smile（うれしい）。速く往復されると tickled（わしゃわしゃされて、くすぐったい）、
 * 撫でつづけると melty（とろける）→ sleepy（眠くなる）。
 * 手が離れたあと：長く撫でられていたら more（もっと、と手を見上げる）、短ければ shy（照れる）
 */
export type PatMood = "startled" | "smile" | "tickled" | "melty" | "sleepy" | "enough" | "more" | "shy";

/**
 * 曲に合わせて揺れている様子（`groove`）。いつ・どのくらいかはアプリ（actor/groove.ts）が決め、度合いで渡す。
 * 度合いは、乗り始めは少しずつ上がり、やめるときは少しずつ下がる
 */
export interface Groove {
  /** 拍の数（体を揺らすテンポで。整数のところで拍ちょうど）と、そのテンポ（BPM） */
  beat: number;
  bpm: number;
  /** 頭でうなずく・ひざでリズムを取る・左右に揺れる度合い（0〜1） */
  nod: number;
  bounce: number;
  sway: number;
  /** 体を横にゆったり揺らす度合い（0〜1）。4 拍で片方の足からもう片方へ、ゆっくり乗せかえる */
  drift: number;
  /**
   * 人の動きから取った乗り方の度合い（0〜1）。どれも 2 拍で 1 往復：
   * twist は腰をひねる（上半身は逆へ）、swing は腰を左右に出して両腕をそろえて振る、march はその場で足踏み
   */
  twist: number;
  swing: number;
  march: number;
  /**
   * 手拍子・拍ごとのジャンプ・体全体で前後と上下に乗る・
   * 体の前で手を重ねて静かに左右へ揺れる度合い（0〜1）
   */
  clap: number;
  jump: number;
  rock: number;
  lull: number;
  /** 指を鳴らす・腰に手を当てて・片手を胸に当てて（0〜1） */
  snap: number;
  akimbo: number;
  heart: number;
  /** 覚えた踊りを踊っている様子：踊り・度合い（0〜1）・踊りの何拍めか。踊っていなければ null。stay は、足を床の上で動かさない（踊りから切り出した乗り方）。upper は、上半身だけで踊る（踊りの upper を使う） */
  dance: { dance: Dance; k: number; at: number; stay?: boolean; upper?: boolean } | null;
  /** 曲の鳴り始めに「お？」と気づく度合い（0〜1。0.7 秒くらいで上がって下がる） */
  notice: number;
  /** 曲の盛り上がりに合わせた顔（表情の名前）。null は、ふだんの顔 */
  face: string | null;
  /** 大きく乗っている度合い（0 静か・0.5 そこそこ・1 サビ） */
  big: number;
  /** 手を使う乗り方（clap・snap・akimbo・heart・lull）に付いている体の動きを、どれだけ使うか（0〜1）。ほかの体の動きと組み合わせるときは小さい */
  own: number;
  /** 右手で指を鳴らし、左手を腰に当てる度合い（0〜1。snap と akimbo の両方が出ているとき） */
  split: number;
  /** 手拍子・指を鳴らす場所を、ふだんの場所からずらす量（体の左・上がプラス。characters/arm-reach.ts の長さ） */
  place: { x: number; up: number };
  /** 乗る大きさ（何倍か） */
  grow: number;
  /** 手拍子を何拍に 1 回打つか */
  clapEvery: 1 | 2;
  /** 2 拍に 1 回打つとき、どの拍で打つか（0 で偶数・1 で奇数の拍。合わせ直すあいだは、その途中） */
  clapOn: number;
  /** 静かに揺れる動きの、1 往復の拍 */
  long: 4 | 8;
  /** 脚も使って揺れる度合い（0〜1）。座っているときは 0 にして、上半身だけで揺れる */
  legs: number;
}

/** 頭を撫でられている様子（`pat`）。いつ・どのくらいかはアプリ（actor/pat.ts）が決め、度合いで渡す */
export interface Pat {
  /** 手が頭にのっている度合い（0〜1）。手が離れると 0 へ戻る */
  k: number;
  /** 撫ではじめてからの時間（秒） */
  t: number;
  /** 手が頭の真ん中からどれだけ画面の右にあるか（-1〜1。頭の端で ±1）。ばねで少し遅れてついてくる */
  sway: number;
  /** 撫でる手の速さ（プラスで画面の右へ。ふつうに撫でて ±1 くらい） */
  stroke: number;
  /** わしゃわしゃ（速く往復）されている度合い（0〜1） */
  ruffle: number;
  /** とろけている度合い（0〜1）。撫でつづけると上がる */
  melt: number;
  mood: PatMood;
  /** 手が離れたあとの余韻（0〜1。出て、消える）。mood が more か shy のあいだ */
  after: number;
  /** 手（カーソル）の場所：足もとの真ん中から画面の右へ dx、上へ above（メートル）。髪を手でよけるのに使う。手が頭になければ null */
  hand: { dx: number; above: number } | null;
}

/** 考え中の様子（ani_考え中）。いつ・どのくらいかはアプリ（actor/think.ts）が決め、度合いで渡す */
export interface Think {
  /** 考えるポーズに入っている度合い（0〜1）。入るときはゆっくり、抜けるときは少し速く */
  k: number;
  /** 考えはじめてからの時間（秒） */
  t: number;
  /** 手をあごに当てる側（1 = 体の右手、-1 = 左手）。首も、はじめはこちらへかしげる */
  side: 1 | -1;
  /** 首をかしげる度合い（1 で side の側へいっぱい、マイナスで反対へ）。ばねで、少し行きすぎてから止まる */
  tilt: number;
  /** 目を泳がせる先（x：画面の右、y：上がプラス。-1〜1）。考えるときは、上のほう・横（たいていは手と反対の横）を見る */
  gaze: { x: number; y: number };
  /** あごに当てた指で、とんとんしている動き（0〜1。1回ごとに 0 → 1 → 0） */
  tap: number;
  /** 入る前のタメ（0〜1、出て消える）：ふっと息を吸って、少し沈む */
  ready: number;
  /** 考えが抜けたあとの余韻（0〜1、出て消える）：考えがまとまったように、ぱっと顔を上げる */
  release: number;
}

/**
 * ふちに腰かけている様子（`sit`）。いつ座る・立つかはアプリ（actor/sit.ts）が決め、度合い（0〜1）で渡す。
 * 足もとの原点は、腰かけているふちの高さのまま（体は seatHeight だけ下がって、お尻をふちにのせる）。
 * 座る：ふちの上でひざを曲げて腰を落とし（tuck）、ふちに手をつき、脚をふちの前へ下ろす（k が 1 へ）。
 * 立つ：はっと顔を上げ（alert）、ふちに手をついて前へかがみ（lean）、脚をふちの上へ引き上げて（tuck）、立ち上がる（k が 0 へ）
 */
export interface Sit {
  /** 腰を下ろしている度合い（0 = ふちの上に立っている、1 = 腰かけて脚を下ろしている） */
  k: number;
  /** ひざを曲げて、足をふちの上に引き寄せている度合い（座る・立つ途中のしゃがんだ形） */
  tuck: number;
  /** ふちに手をついている度合い */
  hands: number;
  /** 立つ前に、前へかがんで勢いをつけている度合い */
  lean: number;
  /** はっと顔を上げている度合い（タスクが来て、立ち上がる前） */
  alert: number;
  /** 腰を下ろしたときの、はずみ（-1〜1。出て、消える）。プラスで沈む */
  settle: number;
  /** 腰かけて、少し斜めに向く側（1 = 画面の右、-1 = 左）。座る前に向いていた側（正面なら、画面の真ん中のほう）。脚の振りが横から見える */
  face: 1 | -1;
}

/**
 * 後ろを向いてジャンプで押す動きの、いまの段階。
 * turn（後ろを向く）→ reach（手を伸ばす）→ tiptoe（つま先立ちをくり返す）→ giveup（届かず手を下ろす）→
 * crouch（かがむ）→ push（ひざを伸ばして床をける）→ air（跳んで、いちばん上で押して、落ちる）→ land（着地してひざで受けとめる）→ turnBack（向き直る）。
 * reach・tiptoe・giveup は style が "stretch" のときだけ
 */
export interface Leap {
  style: "stretch" | "leap";
  phase: "turn" | "reach" | "tiptoe" | "giveup" | "crouch" | "push" | "air" | "land" | "turnBack";
  /** その段階の進み（0〜1） */
  k: number;
  /** つま先立ちで上がっている度合い（0〜1。tiptoe のときだけ） */
  pop: number;
  /** 跳ぶ高さ（メートル。足もとが床からいちばん高く上がる高さ）。アプリが lift に入れている */
  height: number;
}

/**
 * 低いところを押す動きの、いまの形。アプリが時間割を決め、度合い（0〜1）で渡す。
 * - squat：押す場所の横にしゃがみ、指先でつんと押して、立つ。足もとのあたり（足もとより少し下も）は、前へかがんで、上から押す
 * - edge：押す場所が足もとより下。しゃがんで手をつき（squat）、腹ばいになって（prone）、身をのりだして手を下へ伸ばす（reach・lean）
 * - drop：腹ばいで手を伸ばして一度押し、起きてからとびおりる
 */
export interface Low {
  kind: "squat" | "edge" | "drop";
  /** 押す場所のあるほう（1 = 画面の右、-1 = 左）。しゃがむ・腹ばいになるときは、そちらを向く */
  side: 1 | -1;
  /** 押す場所：いまの足もとの真ん中から画面の右へ dx、上へ above（足もとより下ならマイナス）。メートル */
  dx: number;
  above: number;
  /** しゃがんでいる度合い（0 = 立っている、1 = しゃがみきった） */
  squat: number;
  /** 腹ばいになっている度合い（0 = しゃがんで手をついたところ、1 = 腹ばい） */
  prone: number;
  /** 押す手を出している度合い（0 = 出していない、1 = 指先が押す場所に届いている。届かない場所なら、そちらへ伸ばしきっている） */
  reach: number;
  /** 腹ばいで、さらに身をのりだしている度合い（0〜1） */
  lean: number;
  /** 届かない手の指先を、ぱたぱたさせている度合い（0〜1） */
  flutter: number;
  /** とびおりる：crouch（ふちでかがむ）→ air（跳んで落ちる）→ land（着地してひざで受けとめる）。fall は落ちる高さ（メートル） */
  drop: { phase: "crouch" | "air" | "land"; k: number; fall: number } | null;
}

/**
 * 低いところを押す動きができる体が、アプリに教える寸法（メートル）。アプリはこれを見て、どの動きにするか・どこに立つかを決める
 */
export interface LowReach {
  /** 立ったまま手が届くいちばん低い高さ（足もとから）。これより低い場所は、しゃがむか腹ばいで押す */
  hand: number;
  /**
   * しゃがんで指先が届くいちばん低い高さ（足もとから。足もとより下ならマイナス）。これより低い場所は、腹ばいで押す。
   * 足もとより少し下なら、しゃがんだまま前へかがんで、ふちから手を下へ伸ばす
   */
  squatMin: number;
  /** しゃがんで押すとき、押す場所（足もとから above の高さ）から横にどれだけ離れて立つか */
  squatAt(above: number): number;
  /** 腹ばいで押すとき、押す場所から横にどれだけ離れて立つか */
  edgeAt: number;
  /** 腹ばいで手が届く深さ（足もとから下へ）：のりだす前と、いっぱいにのりだしたとき */
  edgeReach: [number, number];
  /** とびおりて押すとき、押す場所から横にどれだけ離れたところを落ちるか */
  dropAt: number;
  /** 降りる途中で、押した場所の横を通過する高さを決めるための肩の高さ（足もとから） */
  dropHand: number;
  /** とびおりる見本の開始位置を決めるための、床からの高さの目安 */
  dropMin: number;
}

/** キャラの体。アプリは object を足もとの位置に置き、毎フレーム pose → （置く）→ settle の順に呼ぶ */
export interface CharacterBody {
  /** その場で跳ぶモーションキャプチャの各段階の長さ（秒） */
  readonly mocapJump?: { crouch: number; air: number; land: number };
  /** 立つ向き（ラジアン。0 が正面、プラスで画面の右、π で真後ろ）を置き直す。向きを持たない体は、なくてよい */
  setFacing?(yaw: number): void;
  /** いまの体の向き（ラジアン。0 が正面、プラスで画面の右） */
  readonly facing?: number;
  /** 立ったまま手で押すとき、対象からどれだけ横に離れて立てるか（メートル）。 */
  pointTapOffset?(above: number): number | null;
  /** 3D の体。原点が足もとの真ん中、正面が +z。向き（体を回す）と形は、体が自分で決める */
  readonly object: THREE.Object3D;
  /** 腕を下ろして立ったときの横幅の目安（メートル） */
  readonly width: number;
  /** 背の高さ。吹き出しを頭の上に出す・画面の上に出ないようにするのに使う */
  readonly height: number;
  /** 跳ばずに押せる高さ（足もとから）。これより高い場所を押すときは、アプリが足りない分だけ跳ばせる */
  readonly reach: number;
  /** 押す部分（人型なら押す腕の肩）が、体の真ん中から右にずれている長さ。押す場所の真下へ歩くとき、この分ずらす */
  readonly pressOffset: number;
  /**
   * 後ろを向いて跳んで押すとき（pressAt の style）の、伸ばした指先の場所（足もとの真ん中から画面の右へ leapOffset、上へ leapReach）。
   * 人型は腕を斜めに伸ばすので、押す場所の真下ではなく、この分だけ左に立つ。なければ pressOffset と reach を使う
   */
  readonly leapOffset?: number;
  readonly leapReach?: number;
  /** 低いところを押す動き（しゃがむ・腹ばい・とびおりる）ができる体だけが持つ。なければ、低いところも立ったまま押す */
  readonly low?: LowReach;
  /** 「マウスカーソルになる」で、カーソルにつける点（足もとの真ん中から右・上） */
  readonly pointer: { x: number; y: number };
  /** 手もとの高さ（足もとから）。打った文字を出す場所 */
  readonly handHeight: number;
  /**
   * 撫でられる頭の場所（立っているとき）：真ん中の高さ（足もとから）と半径（メートル）。
   * なければ、体のいちばん上のあたりを頭とみなす
   */
  readonly head?: { y: number; r: number };
  /** いまのポーズでの頭の先の高さ（体の原点から、メートル。腕などは含めない） */
  readonly crownHeight?: number;
  /**
   * ふちに腰かけるとき、お尻をのせる高さ（立っているときの足もとから。メートル）。腰かけると、体はこの分だけ下がる。
   * なければ、背の高さの 0.45 倍
   */
  readonly seatHeight?: number;
  /** 腰かけたとき、ふちより下に下がる脚の長さ（メートル）。キャンバスをここまで写す。なければ、背の高さの 0.3 倍 */
  readonly seatHang?: number;
  /**
   * 腰かけたとき、ふちの前の面（ウィンドウ・タスクバーの手前の面）が、腰の真ん中からどれだけ手前にあるか（メートル）。
   * お尻と太ももの中ほどまでが上の面にのり、そこから先の脚がふちの前に垂れる。なければ、背の高さの 0.1 倍
   */
  readonly seatDepth?: number;
  /** pose のあとの値：腰が下がった量、体の動きで浮いた量、体と伸ばした手のいちばん上（足もとから、浮いた分を除く） */
  readonly drop: number;
  readonly rise: number;
  readonly top: number;
  /** ポーズが直接変えるオブジェクト。割り込み時に表示中の形を保存するために使う */
  readonly poseObjects?: readonly THREE.Object3D[];
  /** poseObjects のうち、脚の関節（動きを切り替えるときの混ぜ方を、ほかの関節と分ける） */
  readonly legObjects?: ReadonlySet<THREE.Object3D>;
  /** 足首の、画面の中での位置（左・右の順）。動きを切り替えるとき、足を滑らせずに踏みかえるのに使う */
  feet?(): THREE.Vector3[];
  /** 立っているときの足首の高さ（メートル） */
  readonly ankle?: number;
  /** 足首を targets（ワールド座標。null の足はそのまま）へ weight だけ寄せる。切り返しでは、足に届くように腰を下げる量（メートル）を返す */
  putFeet?(targets: (THREE.Vector3 | null)[], weight: number, reversing?: boolean): number;
  /** 割り込まれた動きの足運びなどを、次のポーズの計算に持ち越さない */
  resetMotion?(): void;
  /** この体が見せられる待機の動き。入っていない動きは、アプリが選ばない */
  readonly idleActs: readonly IdleAct[];
  /** いまの動きに合わせて形（ポーズ）を決める */
  pose(m: Motion): void;
  /** 足もとの位置に置いたあとに呼ぶ。表情、服やゆれもの。dx・dy はこのフレームで体が動いた量（メートル） */
  settle(m: Motion, dx: number, dy: number, offsetY: number): void;
  /** アプリに入れた直後に1回呼ぶ（ゆれものを、いまの位置で止めておく） */
  reset?(): void;
  /** ani_クリック の波紋を出す場所（人型なら右手の指先。3D の位置）。なければ null */
  typingTip?(side: "left" | "right"): THREE.Vector3 | null;
  /** ani_ポケットにしまう で、しまうものが飛びこむ腰のポーチの口（ワールド座標）。なければ体の真ん中より少し下へ飛ばす */
  pouchSpot?(): THREE.Vector3 | null;
  /** ani_たたんでしまう で、飛んできた紙を受け取る両手のあいだ（ワールド座標）。なければポーチへ飛ばす */
  holdSpot?(): THREE.Vector3 | null;
  fingertip(): THREE.Vector3 | null;
  /** カンペを持つ右手首の位置（アプリ側の体の入れ物から見た座標） */
  cueWrist?(): THREE.Vector3 | null;
  /** 体を替えるときに呼ぶ。GPU のメモリを返す */
  dispose(): void;
}

/**
 * 頭を撫でられたときのセリフ。tickled：わしゃわしゃされているあいだ、sleepy：撫でつづけられて眠くなったとき、
 * more：長く撫でたあとに手が離れたとき、shy：少し撫でて手が離れたとき
 */
export type PatLines = Record<"tickled" | "sleepy" | "more" | "shy", readonly [string, ...string[]]>;

/** キャラの定義。characters/index.ts の一覧に足すと、切り替えのメニューに出る */
export interface CharacterDef {
  /** 切り替えの指示（setCharacter）で使う名前。英小文字 */
  id: string;
  /** メニューに出す名前 */
  name: string;
  /** 「セリフを試す」で表示するセリフ */
  sampleLines?: readonly [string, ...string[]];
  /** アプリを終了するときに表示するセリフ */
  farewellLines?: readonly [string, ...string[]];
  /** 頭を撫でられたときのセリフ（気分ごと）。なければ、どのキャラにも合うセリフ */
  patLines?: PatLines;
  /** 体を作る（モデルを読む） */
  create(): Promise<CharacterBody>;
}
