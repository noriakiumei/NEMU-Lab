import { SETTINGS } from "../behavior-record";

// 動きの時間・高さ・速さ（actor.ts とその下の actor/ のファイルで使う）。
// CSS ピクセルで決めている長さ・速さのうち、体の大きさに合わせるもの（export let）は、NEMU. の大きさ 100% のときの値。
// 大きさを変えると（stage.ts の Stage.setSize）、scalePixels で同じ倍率をかける。足すときは BASE_PIXELS にも足す

/** 歩く速さ（CSS ピクセル/秒。速くなりきったときの速さ）。人の少し速めの歩き（約 1.4 メートル/秒）に合わせた */
export let WALK_SPEED = 300;
/** 歩き出してから WALK_SPEED になるまでの時間と、WALK_SPEED から止まるまでの時間（秒） */
export const WALK_ACCEL = 0.6;
export const WALK_DECEL = 0.6;
/** 立っているところから歩き出すとき、足もとが動き出す前に、行き先を見て体を向けはじめる時間（秒） */
export const WALK_LEAD = 0.1;
/** 進む向きへ向いて歩き出すとき、残る足へ体重を移す時間と、横（π/2）を向くために足を踏みかえる時間（秒） */
const STEP_SHIFT = 0.15;
const STEP_OPEN = 0.17;
/** 後ろへ向き直って歩き出す（TURN_BACK ラジアンより大きく回る）ときに、もう 1 歩その場で踏みかえる時間（秒） */
const TURN_BACK = 1.9;
const STEP_BACK = 0.36;
/** turn（ラジアン）だけ向きを変えて歩き出すとき、足もとが動き出す前に要る時間（秒） */
export const stepLead = (turn: number) => STEP_SHIFT + STEP_OPEN * Math.min(1.6, turn / (Math.PI / 2)) + (turn > TURN_BACK ? STEP_BACK : 0);
/** 画面の左右の端から、これより外には出ない（CSS ピクセル） */
export let EDGE = 60;
/** はねる：かがむ（すぐ応えるように短く）・宙にいる・着地してひざで受けとめて立つ時間（秒）と、高さ（メートル。宙にいる時間は、この高さを重力で落ちる時間に合わせてある） */
export const HOP_READY = 0.18;
export const HOP_AIR = 0.38;
export const HOP_LAND = 0.36;
export const HOP_TIME = HOP_READY + HOP_AIR + HOP_LAND;
export const HOP_HEIGHT = 0.18;
/** はねる高さを、1 回ごとに変える幅（1 に対する割合） */
export const HOP_VARY = 0.14;
/** 歩いてきて、後ろを向いて跳んで押すとき、足をそろえて正面を向くまで待つ時間（秒） */
export const LEAP_SETTLE = 0.35;
/** 割り込み前の表示から次のポーズへ移る時間（秒） */
export const TRANSITION_TIME = SETTINGS.switch.time;
/** 動きを途中で切り替えるとき、体の向きが半回転（π）変わるなら、ポーズを切り替える時間をこれだけ足す（秒） */
export const TRANSITION_TURN = SETTINGS.switch.turn;
/** 動きを途中で切り替えて、しゃがんだところから立つときに、腰を上げる速さ（メートル/秒） */
export const TRANSITION_RISE = SETTINGS.switch.rise;
// つかまれていたのを離してから、腕を下ろしきるまでの時間（秒）
export const HELD_RELEASE = 0.45;
/**
 * 後ろを向いてジャンプで押す（pressAt の style）。人の動きに合わせた時間（秒）と高さ（メートル）。
 * stretch：背伸び（つま先立ちを POP_COUNT 回すばやくくり返す）→ 届かない → かがんでジャンプ。leap：最初から深くかがんで大きく跳ぶ
 */
export const LEAP_TURN = 0.52; // 後ろを向く
export const LEAP_REACH = 0.7; // 手を前へ出してから、まっすぐ上へ伸ばす
export const POP_COUNT = 3; // つま先立ちの回数
export const POP_TIME = 0.5; // つま先立ち 1 回（すばやく上がり、少しこらえて下り、ひと息つく）
export const POP_RISE = 0.07; // つま先立ちで上がる高さ
export const LEAP_GIVEUP = 0.6; // 届かず、体をまっすぐに戻して腕を引っ込める
export const LEAP_CROUCH = { stretch: 0.32, leap: 0.45 }; // ひざを曲げてかがむ（はずみをつける）
export const LEAP_PUSH = { stretch: 0.12, leap: 0.16 }; // 曲げたひざを伸ばして床をける（まだ足は床についている）
export const LEAP_LAND = { stretch: 0.6, leap: 0.75 }; // 着地して、ひざを大きめに曲げていって受けとめ、立つ
/** 跳んで押すのは、これ以上跳ばないと届かない場所だけ。それより低い場所は、背伸びで届いてしまうので、ふつうに押す */
export const LEAP_MIN = 0.15;
/** 跳んで押すとき、いちばん低く跳ぶ高さ（メートル）。指先が押す場所を大きく越えないよう、跳ぶ高さは押す場所に合わせる */
export const HOP_MIN = 0.05;
/** 見本で押す場所の高さ：手を上げた高さより、これだけ上（背伸びは届きそうで届かない高さ、大ジャンプは 1 m 近く上） */
export const SAMPLE_ABOVE = { stretch: 0.21, leap: 0.85 };
/** 見本で低いところを押す場所：いま立っているところから横へこれだけ（CSS ピクセル） */
export let SAMPLE_LOW_AWAY = 150;
/** とびおりる見本で押す場所：腹ばいでいっぱいにのりだして届く深さより、これだけ下（メートル） */
export const SAMPLE_DROP_BELOW = 0.035;
export const GRAVITY = 9.8; // 跳ぶ・落ちる速さは重力に合わせる（メートル/秒²）
/**
 * 低いところを押す（押す場所が、手を下ろした高さより低いとき）。時間は秒、高さはメートル。
 * しゃがんで押す：しゃがむ → 指先でつんと押す → 指を戻す → ぴょこんと立つ
 */
export const SQUAT_DOWN = 0.4;
export const POKE_OUT = 0.16;
export const POKE_BACK = 0.18;
export const SQUAT_UP = 0.36;
export const SQUAT_POP = 0.04; // 立ち上がるはずみで、少し浮く高さ
/**
 * 腹ばいで手を伸ばす（押す場所が足もとより下）：しゃがんで手をつく → 足を後ろへ出して腹ばい → 手を下へ伸ばす →
 * 届かなければ、ぐっとのりだすのを STRAIN_COUNT 回くり返す → 手を戻す → 起き上がる
 */
export const EDGE_KNEEL = 0.38;
export const EDGE_FLOP = 0.32;
export const EDGE_REACH = 0.45;
export const EDGE_WAVE = 0.6; // 届きそうで届かず、指先をぱたぱたさせる
export const EDGE_LEAN = 0.28; // もうひとのりだしして届かせる
export const STRAIN_COUNT = 3;
export const STRAIN_TIME = 0.5;
export const EDGE_BACK = 0.35;
export const EDGE_GETUP = 0.32;
/** 腹ばいで手を伸ばすとき、足場のふちは、押す場所のこれだけ手前（メートル） */
export const EDGE_LIP = 0.11;
/** 下へ伸ばした手の先から、これだけ下まで写す（CSS ピクセル。そでが手より先まである） */
export let LOW_MARGIN = 40;
/** のりだす量がこれより小さければ、ぱたぱたせずにそのまま押す */
export const LEAN_EASY = 0.12;
/**
 * とびおりる：ふちでかがむ → 小さく跳んで落ちる → 着地してひざで受けとめ、立つ。
 * 落ちる速さは重力に合わせるが、コートが広がって空気を受けるので、DROP_SPEED（メートル/秒）より速くはならない
 */
export const DROP_READY = 0.24;
export const DROP_HOP = 0.12; // とびおりるとき、いったん跳び上がる高さ
export const DROP_SPEED = 3.2;
export const DROP_LAND = 0.62;
/** とびおりるのは、床からこれ以上高いところに立っているときだけ */
export const DROP_MIN = 0.1;
export const DROP_PASS_BELOW = 0.04; // 降りる途中で、押した場所の横を通過する高さ（肩より下のメートル）
export const DROP_LOWER = 0.69;
export const DROP_PRONE_START = 0.18; // しゃがみきる前に、上体を前に倒し始める（秒）
export const DROP_PRONE_SETTLE = 0.16; // 腹ばいになってから手を伸ばすまでの間（秒）
export const DROP_PRONE_LEAN = 0.22; // 手をついてから、押すほうへ体重を移す度合い
export const DROP_GETUP_START = 0.18; // 手を戻しながら、上体を起こし始める度合い
export const DROP_GETUP = 0.40;
export const DROP_PRESS_OUT = 0.16;
export const DROP_PRESS_BACK = 0.18;
export const DROP_DRIFT = 0.25; // 押した場所の横を通りすぎてから、横の速さがゆるむ時間（秒）
/** release が来なくても、押したまま待つのはここまで（秒） */
export const PRESS_HOLD_MAX = 5;
/** release が来てから、最低これだけは押したままにする（秒）。すぐ戻ると押したように見えない */
export const PRESS_HOLD_MIN = 0.2;
/** 押す場所で下のアプリにクリックを通す半径（CSS ピクセル） */
export const PRESS_CLICK_RADIUS = 24;
/** ジャンプ：かがむ時間、跳んでいる時間、着地してから立つまでの時間（秒）と、跳ぶ高さ（メートル） */
export const JUMP_CROUCH = 0.22;
export const JUMP_AIR = 0.5;
export const JUMP_LAND = 0.32;
export const JUMP_HEIGHT = 0.45;

/** しゃがむ：下がる時間と立ち上がる時間（秒）、しゃがんでいる長さを指定しなかったときの長さ（秒） */
export const CROUCH_DOWN = 1.35;
export const CROUCH_UP = 1.5;
export const CROUCH_HOLD = 1.5;
/** ani_クリック：指先を押す場所に止めておく時間（秒） */
export const TAP_HOLD = 0.08;
/**
 * 体の横を人差し指でつつく ani_クリック（透明なパネル・物理キー）の時間割（秒）。人が指でつんつんするときの順：
 * 腕を構える（ready）→ 指を少し引いてためる（cock）→ 突く（strike。ゆっくり出て、触れる前に少し速くなる）→ 触れて止まる（contact）→
 * なめらかに戻って、構えより少し手前まで行く（recoil）→ 構えに落ち着く（settle）。2回続けてつつく2回目は、ためを短くする（quick 倍）。
 * 突くのと戻るのが速すぎると、手を急に出して急に引っこめるように見える（きんぐだむさん、#368）
 */
export const POKE = { ready: 0.22, cock: 0.14, strike: 0.16, contact: 0.08, recoil: 0.22, settle: 0.2, quick: 0.45 };
/** つつく前に指を引く大きさと、戻って行きすぎる大きさ（構えから触れるまでの長さに対する割合） */
export const POKE_COCK = 0.3;
export const POKE_OVERSHOOT = 0.08;
/** 続けてつつくとみなす間（秒）。前につついてからこれより早く次をつつくなら、ためを短くして同じあたりをつつく */
export const POKE_AGAIN = 0.15;
/**
 * 対象を押すクリック（秒）：向き直る時間（POINT_TURN）、腕を動かし始める時刻（POINT_REACH）、指先が届く時刻（POINT_CONTACT）。
 * 腕は、向き直り終わる前から動かし始める
 */
export const POINT_TURN = 0.48;
export const POINT_REACH = 0.28;
export const POINT_CONTACT = 1.0;
/**
 * 腕を動かし始めてから指先が届くまで（0〜1）の、どこからどこまでで動かすか。順に、少しずつ重ねる：
 * ひじを外へ張って曲げる（raise）→ 人差し指だけを出した手の形にする（shape）→ 人差し指を曲げる（hook）→
 * 前腕を回す（roll）→ 押す場所へ手を伸ばす（extend）。人差し指は、届く直前に伸ばす（poke）。ひじは、伸ばすあいだに戻す（tuck）
 */
export const POINT_STAGES = {
  raise: [0, 0.36],
  shape: [0.14, 0.4],
  hook: [0.3, 0.5],
  roll: [0.46, 0.76],
  extend: [0.6, 1],
  poke: [0.84, 1],
  tuck: [0.62, 1],
} as const;
/** 指先が届いたときにも残す、ひじの張り（0〜1） */
export const POINT_ELBOW_KEEP = 0.35;
/** 伸ばす前に、手を引く大きさ（構えた所から押す場所までの長さに対する割合） */
export const POINT_WINDUP = 0.15;
/** 伸ばす速さの山を、どれだけ終わりへ寄せるか（1 で真ん中。大きいほど、届く直前が速い） */
export const POINT_SNAP = 1.4;
export const POINT_WITHDRAW = 0.38;
/** 歩いて押しに行くとき、着くこの秒数前から手を伸ばしはじめる */
export const POINT_WALK_LEAD = 0.3;
export const POINT_RETURN_TIME_SCALE = 1.45;
/** パネルを出してから、はじめに押すまで（秒） */
export const PANEL_READY = 0.5;
/** スクロール：シャッターを1回動かす時間（秒）と、長さを指定しなかったときの長さ（秒） */
export const SCROLL_STROKE = 0.9;
/** 後ろを向くのにかかる時間（秒）。このあいだは、シャッターを動かし始めない */
export const SCROLL_TURN_TIME = 0.35;
export const SCROLL_TIME = 1.8;
/** タイピング：1文字を打つ間隔（秒。少しばらつかせる）と、手を出す・戻す時間（秒） */
export const KEY_INTERVAL = 0.13;
export const TYPE_READY = 0.3;
/** マウスを追いかける：カーソルとの横の距離がこれより離れたら歩き出す。カーソルのこれだけ手前で止まる（CSS ピクセル） */
export let CHASE_START = 110;
export let CHASE_STOP = 70;
/**
 * マウスを追いかけるときの速さ。人が何かに近づくときのように、
 * 加速して上限の速さ（WALK_SPEED）で歩き、近づいたら減速して、カーソルの CHASE_PAUSE 手前でいったん止まる。
 * CHASE_PAUSE_TIME だけ立ち止まってから、CHASE_CREEP の速さでゆっくり CHASE_STOP まで寄る
 */
export let CHASE_ACCEL = 900; // 加速の度合い（CSS ピクセル/秒²）
export let CHASE_DECEL = 800; // 減速の度合い（CSS ピクセル/秒²）
export let CHASE_PAUSE = 170; // いったん止まる距離（CSS ピクセル）
export const CHASE_PAUSE_TIME = 0.45; // 立ち止まる時間（秒）
export let CHASE_CREEP = 70; // ゆっくり寄る速さ（CSS ピクセル/秒）
/** カーソルになる：ついていく速さ（1/秒） */
export const FLOAT_FOLLOW = 9;
/** つかんでからこれだけ動かしたら、クリックでなくドラッグとみなす（CSS ピクセル） */
export const DRAG_START = 6;
/** Ctrl＋ドラッグで回すとき、横に 1 CSS ピクセル動かして回る角度（ラジアン）。300 ピクセルで 1 周 */
export const SPIN_PER_PX = (Math.PI * 2) / 300;
/** 正面へ戻る速さ（1 秒あたり、残りの角度のこの割合ずつ戻る） */
export const SPIN_RETURN = 4;
/**
 * よける：ほかのアプリで何かをドラッグしているカーソルが近づいたら、横へ歩いてよける。
 * 体の中心からこの横の距離（CSS ピクセル）より近く、頭の DODGE_ABOVE 上から足もとまでに来たら、よけ始める
 */
export let DODGE_NEAR = 90;
export let DODGE_ABOVE = 140;
/** カーソルから横にこれだけ離れたところまで歩く（CSS ピクセル） */
export let DODGE_CLEAR = 200;
/** 気づいてカーソルのほうを見てから、歩き出すまでの時間（秒） */
export const DODGE_NOTICE = 0.18;
/** よけて歩く速さ（CSS ピクセル/秒）。ふだん（WALK_SPEED）より少し急ぎ足 */
export let DODGE_SPEED = 620;
/** よけて歩き出してから DODGE_SPEED になるまでの時間と、止まるまでの時間（秒） */
export const DODGE_ACCEL = 0.3;
export const DODGE_DECEL = 0.35;
/** よけ終わってから、またよけるまでに最低これだけ待つ（秒）。行ったり来たりしすぎないように */
export const DODGE_REST = 0.35;
/**
 * 立って待っている度合い（Motion.rest）：止まってから上がり始めるまでの時間、上がりきるまでの時間、
 * ほかの動きが始まってから 0 に戻るまでの時間（秒）
 */
export const REST_DELAY = 0.6;
export const REST_IN = 1.2;
export const REST_OUT = 0.25;

/** 大きさ 100% のときの値（上の export let の初めの値） */
const BASE_PIXELS = { WALK_SPEED, EDGE, SAMPLE_LOW_AWAY, LOW_MARGIN, CHASE_START, CHASE_STOP, CHASE_ACCEL, CHASE_DECEL, CHASE_PAUSE, CHASE_CREEP, DODGE_NEAR, DODGE_ABOVE, DODGE_CLEAR, DODGE_SPEED };

/** 体の大きさに合わせる長さ・速さ（CSS ピクセル）に、大きさの倍率（1 = 100%）をかける */
export function scalePixels(size: number) {
  WALK_SPEED = BASE_PIXELS.WALK_SPEED * size;
  EDGE = BASE_PIXELS.EDGE * size;
  SAMPLE_LOW_AWAY = BASE_PIXELS.SAMPLE_LOW_AWAY * size;
  LOW_MARGIN = BASE_PIXELS.LOW_MARGIN * size;
  CHASE_START = BASE_PIXELS.CHASE_START * size;
  CHASE_STOP = BASE_PIXELS.CHASE_STOP * size;
  CHASE_ACCEL = BASE_PIXELS.CHASE_ACCEL * size;
  CHASE_DECEL = BASE_PIXELS.CHASE_DECEL * size;
  CHASE_PAUSE = BASE_PIXELS.CHASE_PAUSE * size;
  CHASE_CREEP = BASE_PIXELS.CHASE_CREEP * size;
  DODGE_NEAR = BASE_PIXELS.DODGE_NEAR * size;
  DODGE_ABOVE = BASE_PIXELS.DODGE_ABOVE * size;
  DODGE_CLEAR = BASE_PIXELS.DODGE_CLEAR * size;
  DODGE_SPEED = BASE_PIXELS.DODGE_SPEED * size;
}
