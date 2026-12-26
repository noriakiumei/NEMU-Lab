import { poseMocapJump } from "./mocap-jump";
import { HEAD_EASY, HeadAim, softLimit, Spring } from "./gaze";
import * as THREE from "three";
import { KEY_BOUNCE } from "../character";
import { GAZING } from "../idle";
import type { CharacterBody, IdleAct, Low, LowReach, Motion } from "../character";
import { CUE_PICKUP, CUE_REACH_START, cueBoardLayout, cueEase, cueFacing, cueGrip, type CuePose } from "../cue-board";
import { ClipFeet, TAKE_TIME } from "./clip-feet";
import { Gait } from "./gait";
import { LegSprings } from "./leg-spring";
import { JointSprings, SPRING } from "./joint-spring";
import { HandContact } from "./contact";
import { LeapFeet } from "./leap-feet";
import { dozeHands, HUMANOID_IDLE_ACTS, idleWeight, gestureState, palmAmount, poseIdle, restState } from "./idle-pose";
import { glanceAt, poseBreath } from "./living";
import { TalkBody } from "./talk-pose";
import { gestureAt } from "./gesture/play";
import { HeadSurface } from "./gesture/surface";
import { posePat } from "./pat-pose";
import { poseDance } from "./dance-pose";
import { applyTake, landing, sizeOf, takeAmount } from "./dance-take";
import { grooveAmount, poseGroove } from "./groove-pose";
import { fitArms } from "./arm-fit";
import { poseSit, SEAT_PAD, seatDepthOf, SIT_YAW, sitSwingBody, swingBody } from "./sit-pose";
import { poseMocapSwing } from "./swing-mocap";
import { poseThink } from "./think-pose";
import { Phone } from "./phone";
import { PocketCardProp } from "./pocket-card";
import { posePocketFold, type PocketCard } from "./pocket-fold-pose";
import { poseOpenTab } from "./open-tab-pose";
import { posePocket } from "./pocket-pose";
import { clamp, PX_PER_METER } from "../stage";
import {
  TYPING_FINGERS,
  addRotation,
  applyPose,
  bendLegs,
  BONES,
  FINGER_CHAINS,
  type BoneName,
  moveFoot,
  plantFeet,
  type Pose,
  type Rig,
  soleOf,
  squatLegs,
  walkPose,
  turnToward,
} from "./motion";
import { clipPhase, clipPose, clipStep, walkClip, type ClipMove } from "./walk-clip";

// 人型のキャラの体：アプリから受け取った Motion を、VRM の humanoid と同じ決まりの骨の角度にする。
// NEMU.（VRM）も仮の体も、この体で動く。骨の決まりと動きの部品は motion.ts。

/** 1歩の長さ（メートル）。脚の骨がそろっていない体が、歩く速さに合わせて脚を振るのに使う（そろっている体の足の運びは gait.ts） */
const STEP = 0.5;
/**
 * NEMU. は、見られていることを知らない人として動く。体の向きは、本人の用事（進む先・見ているもの・次にすること）だけで決める。
 * 使う人に顔や手を見せるために、正面へ向き直ったり、斜めに立ったりはしない
 */
/** 歩くとき、進む向きへ体を回す角度（ラジアン。π/2 で真横）。進む向きへまっすぐ向く */
const WALK_TURN = Math.PI / 2;
/** 行き先までの残りがこれより短ければ（CSS ピクセル）、着くところとみなす（残りの符号が変わっても、新しい行き先としない） */
const WALK_SAME = 1;
/**
 * 歩く距離（メートル）がこれより短ければ、いまの向きのまま足を運ぶ（横へ 1〜2 歩、後ろへ 1〜2 歩）。長ければ、進む向きへ向いて歩く。
 * 人は、すぐそばへ動くだけなら向きを変えない。中間の向き（斜め）で歩くことはしない
 */
const SIDESTEP = 0.45;
/** いまの向きが進む向きにこれだけ近ければ（向きの sin）、近くても進む向きへ向いて歩く */
const SIDESTEP_ALONG = 0.6;
/** 歩き出すとき進む向きへ向ききるまでの時間と、止まるとき歩く形から立つ形へ戻る時間、着く何秒前から戻りはじめるか（秒） */
const WALK_IN = 0.4;
const WALK_OUT = 0.3;
const WALK_ARRIVE = 0.15;
/** 歩き出すとき、床に残っている足と体の向きのねじれの上限と、その手前で回る速さをゆるめはじめる残り（ラジアン） */
const TWIST_MAX = 0.8;
const TWIST_EASE = 0.35;
/** 回る速さの度合いが戻る速さ（1/秒） */
const TWIST_RATE = 7;
/** 腕の振りがいっぱいになる速さ（メートル/秒）と、歩き出す 1 歩めの腕の振りの度合い */
const STEP_ARMS = 1.2;
const FIRST_ARMS = 0.35;
/** gait で歩くあいだ、上半身をこれだけのせたら、その腰の傾きや揺れを、床の足に一切伝えない（のせる度合いのまま弱めると、途中で支えの足が 1cm ほどずれる） */
const UPPER_HOLD = 0.12;
/** 歩き出すときに変える向きがこれより大きければ、向き終わるころまで腕を振らない（ラジアン） */
const ABOUT_ARMS = 2;
/** 足の進みが 1 コマでこれより飛んだら（ラジアン）、上半身はなめらかに追いつかせる。そのばねの時間と、上半身をのせる度合いのばねの時間（秒） */
const PHASE_JUMP = 0.25;
const PHASE_TIME = 0.12;
const UPPER_TIME = 0.08;
/** 歩き出したあと、向きの残りがこれより小さくなり（ラジアン）、速さ（メートル/秒）がこれを超えたら、脚も ani_歩く の周期へ移る */
const TURN_FACED = 0.25;
const TURN_SPEED = 1.2;
/** 周期へ移ってよい、両足の前後の開き（周期の 1 歩の長さとの比）。歩き出しの小さい 1 歩で移ると、足が周期の場所へ引きずられる */
const STEP_OPEN = 0.7;
/** 着いたところで足がそろうよう、ani_歩く の歩幅を伸び縮みさせる割合の上限 */
const STEP_FIT = 0.12;
/** gait から ani_歩く へ移ってよい、その伸び縮みの割合（これより大きくずれるなら、次の 1 歩まで待つ） */
const STEP_CLOSE = 0.11;
/**
 * 立っているときの体の向き。360° のどの向きにもなる（使う人に見せるためには決めない。後ろ向きにもなる）：
 * - 歩いて止まったら、歩いてきた向きのまま立つ
 * - カーソルなど見ているものを ATTEND_TIME 秒以上見つづけたら、首だけでなく体もそちらへ向ける
 * - しばらく立っていると、REST_WANDER 秒ごとくらいに、立つ向きを変える。変える先は 360° のどこでもよく、
 *   いまの向きから REST_SHIFT（小さいほう〜大きいほう）だけ、右か左へ足を踏みかえて回る
 * - 話す・しゃがむ・体の前で手を動かす・つかまれる、などのあいだも、そのときの向きのまま動く
 * - 向きが決まっている動きだけ、その向きへ向く：歩く（進む向き）、押す・スクロール・よじ上る（押す場所や画面のほう）、
 *   腰かける・飛ぶ・カーソルになる・カンペを出す（画面の向きに合わせて作ってある動き。いちばん近い正面へ向く）
 * 向きを変えるときは、目と首が先に向き、REST_LAG 秒おくれて体が足を踏みかえながら回る。
 * 体の向きの値は -π〜π に丸めずに続けて持つ（丸めると、真後ろをまたぐときに遠回りして回る）。
 * 決まった向き（真横・正面・真後ろ）へ向くときは、closest でいまの向きにいちばん近い値を選ぶ
 */
const ATTEND_TIME = 1.0;
const REST_WANDER = [5, 10] as const;
/** 動きが終わったあと、立つ向きを変えないでいる時間（秒） */
const REST_AFTER = [6, 12] as const;
const REST_SHIFT = [0.35, Math.PI] as const;
const REST_LAG = 0.35;
/** 曲に乗っているあいだの体の向き（正面からの角度。ラジアン）：正面とみなすところと、いちばんななめ。正面を向く割合と、向きを変える間（拍） */
const GROOVE_FACE = [0.15, 0.6] as const;
const GROOVE_FRONT = 0.3;
const GROOVE_TURN = [32, 64] as const;
/** 見るものが、体の向きからこの角度（ラジアン）より後ろにあるときは、見ない（首と目では向けない） */
const LOOK_BEHIND = 2.2;
/** 角度を -π〜π に直す */
const negate = (q: THREE.Quaternion) => q.set(-q.x, -q.y, -q.z, -q.w);
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/** target と同じ向きを表す角度のうち、ref にいちばん近いもの */
const closest = (target: number, ref: number) => ref + wrap(target - ref);
/** 立つ向きを変える速さ（1 秒あたりの割合） */
const REST_RATE = 2.2;
// 体の向きを変える速さの上限（ラジアン/秒）。後ろ向きから正面へのような大きい向き替えは、半回転で約 0.6 秒かける
const YAW_SPEED = 5.5;
/** 横へ跳ぶときに、跳ぶ側へ向く角度（ラジアン）。顔も見えるよう、真横までは向かない */
const JUMP_SIDE_TURN = 1.0;
/** 脚の骨がそろっていない体が、立つ向きを変えるときに 1 歩で回る角度（ラジアン） */
const REST_STEP = 0.3;
/** ほぼ真後ろへ向き直るとき（歩き出し）、この角度（ラジアン）より真後ろに近ければ、右回りと左回りを半々に選ぶ */
const ABOUT_FACE = 0.35;
/** スクロールのとき、画面を見るために後ろを向く角度（ラジアン。π で真後ろ）。両手を左右そろえて見せるため、真後ろ */
const SCROLL_TURN = Math.PI;
const TURN_STEP = Math.PI / 3;

/** ジャンプで押すとき、かがんでから跳ぶまで曲げておくひじの角度（ラジアン）。跳んでから頂点に近づくほど伸ばす */
const ELBOW_BENT = 1.3;
/**
 * 片腕（右腕）を高いところへ伸ばすときの体の形（poseSide）。人がいちばん高く手を伸ばせる形にする：
 * - 腕は地面に対してまっすぐ上（垂直）。右肩を持ち上げる（SHRUG）
 * - 右肩と右腕を持ち上げると、上半身は反対（左）へ曲がる（骨盤 hips・背骨 spine・胸 chest に分けて曲げる）。右の脇腹が伸び、左の脇腹が縮む。
 *   頭も上半身といっしょに左へ傾き、伸ばした手を見上げる
 * - 骨盤も右が上がり、腰は腕の側（右）へ少し出て（shift）、左へ曲がった上半身とつり合う。
 *   左足で立ち、右脚は床から浮きかけて、ひざが少し曲がり、つま先が下がる
 * 右手の指先がいちばん上、左足がいちばん下になる。跳んでいるとき（air）は、さらに体全体を左へ傾ける（LEAN）。
 * 角度はラジアン、長さはメートル
 */
const SIDE = {
  ground: { hips: 0.09, spine: 0.09, chest: 0.08, shift: 0.03 },
  air: { hips: 0.06, spine: 0.06, chest: 0.06, shift: 0 },
};
const SHRUG = 0.5; // 右肩を持ち上げる角度
/** 背伸びで伸ばした腕の角度（0 が真下、π が真上）。つま先立ちのたびに、真上まで伸びきる */
const REACH_UP = Math.PI - 0.04;
/** 伸ばした腕を引っ込めた形：上腕は体の少し前に下ろし、ひじを曲げて手を胸の前に寄せる（上腕の角度） */
const RETRACT_ARM = 0.3;
/** かがむときに、ひじを後ろへ引く角度（上腕。マイナスが後ろ） */
const ELBOW_BACK = -0.3;
/** 引っ込めた腕の、わきをあける角度 */
const ELBOW_OUT = 0.15;
/** 跳んで押すいちばん上で、指先を中心に体全体を左へ傾ける角度（ラジアン）。右手の指先がいちばん上、左足がいちばん下になる */
const LEAN = 0.1;
// 空中で押す腕を伸ばす時間割（空中の時間に対する割合。0.5 がいちばん上）：ARM_UP までに真上へ伸ばしきり、ARM_HELD まで伸ばしたまま保つ
const ARM_UP = 0.5;
const ARM_HELD = 0.72;
/**
 * 跳んで押すあいだの左腕（女の子らしく）：わきをしめてひじを曲げ（GIRL_ELBOW）、前腕を体の左前へ向ける（GIRL_OUT：真正面から外へ向ける角度）。
 * 手首は、ほんの少し左前へ向ける（GIRL_WRIST）
 */
const GIRL_ELBOW = 1.35;
const GIRL_OUT = 0.6;
const GIRL_WRIST = 0.25;
/** 内また：ももを内へひねり（twist）、ひざを寄せて（knees）、すねを外へ開く（shins）。つま先が内を向き、足は腰の下に残る */
const KNOCK = { twist: 0.3, knees: 0.07, shins: 0.11 };
/** 床をけって足が離れるときの、腕を振り出した角度（ラジアン。0 が真下、π が真上） */
const SWING_AT_TAKEOFF = 0.75;
/** 跳んで押す腕が、足が離れるときに振り上がっている速さ（ARM_UP までの時間で回る角度。ラジアン）。床をける速さから途切れずに続ける */
const SWING_ON = 3;
/** ani_ジャンプ：跳んでいる時間のうち、はじめに床をけってひざと腕を伸ばす割合 */
const JUMP_PUSH = 0.18;
/** 後ろ（画面のほう）を向くばねの時間（秒。小さいほど速い） */
const SCREEN_TIME = 0.5;
/** 脚と腰の高さを追いかけるばねの速さ（1/秒。leg-spring.ts）。押す場所が決まっている動きの足は、着く時刻がずれないように速くする */
const LEG_RATE = 45;
const LEG_RATE_TOUCH = 90;
/** かがんで脚を縮め、再び伸ばすまでを 1 としたとき、足が床を離れるところ（0.5 でいちばん深くかがむ） */
const JUMP_TAKEOFF = 0.65;
/** 手を伸ばす上腕の、回る側を替えるときに、前の側から移すコマ数 */
const REACH_SWAP = 10;
/** しゃがんで押す前の手：肩より前へ出しておく長さ、肩より下げておく長さと、そこへなめらかに寄せる幅（メートル） */
const POKE_AHEAD = { front: 0.17, below: 0.08, room: 0.03 };
/** ani_ジャンプ：着地の時間のうち、ひざで受けとめきるまでの割合 */
const JUMP_CATCH = 0.45;
/** ani_ジャンプ：着く手前で、ひざをゆるめておく深さ（伸びきった脚で着くと、着いた瞬間にひざがかくんと曲がる） */
const JUMP_READY = 0.14;
/** 跳んで押す動き（leap）：床を離れるときと着くときに、ひざをゆるめておく深さ */
const LEAP_READY = 0.2;
/** 後ろを向いて押すとき、画面の中の押す場所を見る：目から画面までの距離（メートル） */
const GAZE_DEPTH = 0.6;
/** カーソルが顔のごく近くに入ったとき、顎を引く角度（ラジアン） */
const CLOSE_TUCK = 0.16;
/** 目が向ききる角度（ラジアン）。頭はこれより大きく回るので、目のほうが先にカーソルへ向く */
const EYE_YAW = 0.45;
const EYE_PITCH = 0.3;
/** 待機のしぐさで首を回すとき、目が先に向く時間（秒。首がこの先に向く角度だけ、目を先に向ける）と、向けるいちばん大きい量 */
const EYE_LEAD = 0.18;
const EYE_LEAD_MAX = 0.7;
/** 目の向きを追いかける速さ（1 秒あたりの割合。目は速いが、1 コマでは飛ばさない） */
const EYE_RATE = 30;
/** 顔を向ける角度のうち、首の骨で回す割合（残りは頭の骨） */
const NECK_SHARE = 0.4;
/** 人間（モニター側）を見るとき：体がこの角度（ラジアン）より後ろを向いていたら、首と目では見られない */
const HUMAN_BEHIND = 2.3;
/** 話しかけるために体を向ける速さ（1 秒あたりの割合。REST_RATE より速い：短いセリフでも、話しているうちに顔が見えるように） */
const TALK_RATE = 4.5;
/** 画面の中のものを見るとき、顔と体を奥へ向けてよい限界（モニター側からの角度。ラジアン）。横顔が見えるところまで */
const SCREEN_FACE = 1.95;
/** 画面の中の場所（体から横へ dx メートル）の向き。ほぼ真後ろなら、いま向いている yaw に近いほうの側とする */
function screenYaw(dx: number, yaw: number): number {
  const at = Math.atan2(dx, -GAZE_DEPTH);
  const side = Math.abs(at) > 2.6 ? Math.sign(wrap(yaw)) || Math.sign(at) : Math.sign(at);
  return (side || 1) * Math.abs(at);
}
/** 人間の顔は、NEMU. の目より少し上にある：見上げる角度（ラジアン） */
const HUMAN_UP = 0.1;
const POINT_DEPTH = 0.03;
/** クリックで指が届かない高さは、つま先立ちになって届かせる：かかとを上げるいちばん大きい角度（ラジアン） */
const TAP_TIPTOE = 0.7;
/** 立ったまま押すとき、肩から人差し指の先までの長さのうち、ここまでを届く範囲とする割合 */
const POINT_REACH = 1.0;
/**
 * クリックで構えるとき（ひじを体の外へ張って曲げたとき）の、人差し指の先の場所。腕の長さに対する割合。
 * 腕の向きは押すときと同じにして、押す場所から、指の向きにそって pull だけ手前へ引き、押す腕の側へ out だけ寄せる
 * （ひじを張っても、前腕が押すときと同じ向きになる）。手首は、肩より near 前までしか引かない
 */
const POINT_READY = { pull: 0.3, out: 0.15, near: 0.15 };
/** 構えたときのひじの向き：下向きから、押す腕の側の外へ張る度合い（out）と、後ろへ引く度合い（back） */
const POINT_ELBOW = { out: 1.1, back: 0.35 };
/**
 * 手の甲の向き（ラジアン）。0 で押す腕の側の外を向き（親指が上）、π/2 で上を向く（手のひらが下）。
 * 構えたとき（ready）から押すとき（press）へ、右腕は NEMU. から指先を見て反時計回り（左腕は鏡写し）に回る
 */
const POINT_ROLL = { ready: -0.2, press: 1.25 };
/** 手の向きのうち、前腕を長軸まわりに回して受け持つ割合（残りは手首） */
const POINT_FOREARM_TWIST = 0.85;
/** 台本のしぐさ（reachScript）で、前腕をひねる速さの上限（ラジアン／秒） */
const SCRIPT_TWIST_SPEED = 7;
/**
 * 体の横を人差し指でつつく（Motion.poke）ときの、指先の場所。腕の長さ（肩から指先）に対する割合。
 * 構え：肩から、つつく側の外へ out、前へ front、下へ down。ひじは曲げたまま、手を体の横に上げておく。
 * 触れるところは、構えから指の向きへ reach 先（ひじを伸ばしきらず、前腕で突く）
 */
const POKE_READY = { out: 0.78, front: 0.15, down: 0.32, reach: 0.13 };
/** つつく指の向き：外（1）に対して、前へ front、下へ down 傾ける */
const POKE_DIR = { front: 0.2, down: 0.1 };
/** つつく手の甲の向き（ラジアン）。0 で外、π/2 で上 */
const POKE_ROLL = 1.15;
/** カーソルになる：指さす向き（ラジアン。左上） */
const POINT_ANGLE = (Math.PI * 3) / 4;
/** 腕を下ろした形（z の角度。右腕はプラス、左腕はマイナス） */
const ARM_DOWN = 1.2;
/**
 * スマホ：出し始める度合い（0〜1。両手が体の前でそろうころ）、画面を顔のほうへ傾ける角度（ラジアン）、
 * 両方の手首の真ん中から上・前へずらす長さ（メートル。idle-pose.ts の PHONE_ARM・PHONE_FINGERS・PHONE_THUMB の持ち方で、
 * 4 本の指が裏に、親指が画面に添う長さ。指がスマホに入らない）。
 * 手首の骨がない体は、指先の真ん中から PHONE_UP_TIP だけ上に置く
 */
const PHONE_SHOW = 0.75;
/** ani_ポケットにしまう：右の脚のつけ根から見た、腰のポーチの口の場所（メートル。体の右は -x） */
const POUCH_AT = new THREE.Vector3(-0.07, 0.02, 0.1);
/** ani_たたんでしまう：紙を持つ場所を、両手首の真ん中から上・前へずらす長さ（メートル） */
const CARD_UP = 0.03;
const CARD_FRONT = 0.06;
const PHONE_TILT = 0.7;
const PHONE_UP = 0.0783;
const PHONE_FRONT = 0.0495;
const PHONE_UP_TIP = 0.05;
/** スマホ：親指を 1 回すべらせたとき（idle-pose.ts の swipe の 0.06）に、タイムラインが進む量（画面の高さを 1 とする） */
const PHONE_SCROLL = 0.35 / 0.06;
/**
 * 低いところを押す（Motion.low）ときの、しゃがむ形：ももを前へ thigh、すねを前へ shin 傾けて、かかとの上に腰を落とす。
 * 背中を丸め（spine・chest）、顔は起こす（head）。角度はラジアン
 */
const SQUAT = { thigh: 2.1, shin: 0.6, spine: 0.5, chest: 0.4, head: -0.5 };
/**
 * しゃがむ（Motion.crouch）の形：ももを前へ（thigh）、すねを前へ（shin）傾ける角度と、背中（spine・chest）・首（head）の角度（ラジアン）。
 * 足の裏を床にしっかりつけたまま、おしりがかかとの近くまで下がる、深いしゃがみ方にする
 */
const CROUCH = { thigh: 2.15, shin: 0.62, spine: 0.35, chest: 0.3, head: -0.5 };
/** しゃがむとき、手を下ろす場所：ひざより前へ（front）、下へ（down）ずらす長さ（メートル） */
const CROUCH_HANDS = { front: 0.2, down: -0.05 };
/** 居眠りでしゃがむとき、手を置く場所：ひざより前へ（front）、上へ（up）ずらす長さと、内へ（in）寄せる長さ（メートル） */
const DOZE_HANDS = { front: 0.1, up: 0.03, in: 0.02 };
/** 押す場所が高めのときは、浅くしゃがむ：この高さ（メートル）より上で浅くしはじめ、手を下ろした高さでいちばん浅い（SQUAT_SHALLOW 倍） */
const SQUAT_FULL_BELOW = 0.42;
const SQUAT_SHALLOW = 0.6;
/**
 * 足もとのあたりを押すときは、しゃがんだまま前へかがむ（bow）：押す場所が from（メートル。足もとから）より低いほど深く、
 * 足もとより depth 下でいちばん深い。背中（spine・chest）を前へ倒し、首（head）は押す場所を見下ろす。
 * おしりは後ろへ引いて（back。メートル）、つりあいをとる
 */
const SQUAT_BOW = { from: 0.22, depth: 0.2, spine: 0.5, chest: 0.45, head: 0.6, back: 0.05 };
/** しゃがんで押すとき、押す場所を、つま先からこれだけ前（体の真ん中から。メートル）より近くにしない（手が足に重なって見えないように） */
const SQUAT_CLEAR = 0.17;
/** 押す場所の上で、指先をいったん止める高さ（メートル）。そこから下へ、つんと押す */
const POKE_HOVER = 0.07;
/** 腕を伸ばして押すとき、腕の長さのこの割合まで伸ばす（伸ばしきらず、ひじを少し残す） */
const ARM_STRETCH = 0.93;
/**
 * 腹ばい：腰の骨の床からの高さ（belly。おなかの厚みの半分。メートル）、背中をそらす角度（arch。spine・chest それぞれ）、
 * 下をのぞく首の角度（head）、顔を見せるために首を使う人のほうへ回す角度（face）、体を後ろへずらす長さ（back。頭が描く範囲から出ないように）、
 * 身をのりだすとき前へ出る長さ（lean）と、胸を下げる角度（dip。spine・chest の合計）、
 * ひざから下をゆっくり交互に上げ下げする角度（sway。ラジアン）と速さ（swaySpeed。ラジアン/秒）
 */
const PRONE = {
  belly: 0.1,
  arch: -0.12,
  head: 0.3,
  face: 0.3,
  back: 0.08,
  lean: 0.1,
  dip: 0.55,
  sway: 0.07,
  swaySpeed: 2,
};
const DROP_SQUAT_DEPTH = 0.68;

/** 人型のモデル。VRM（vrm.ts）か仮の体（placeholder.ts）から作る */
export interface HumanoidModel {
  object: THREE.Object3D;
  rig: Rig;
  /** 背の高さ、肩の高さ、腕の長さ（メートル） */
  height: number;
  shoulder: number;
  armLength: number;
  /** 肩が体の真ん中から横にずれている長さ（メートル） */
  shoulderX: number;
  /** 体と頭の太さ（測れるモデルだけ。body-shape.ts）。踊りの腕を、体の外へ出すのに使う */
  shape?: import("./body-shape").BodyShape;
  /** 撫でられる頭の場所（立っているとき）：真ん中の高さと半径（メートル）。省くと、背の高さからの目安 */
  head?: { y: number; r: number };
  /** 髪や飾りを除いた頭頂の位置（頭の骨のローカル座標） */
  crownOffset?: THREE.Vector3;
  /** 止まっているとき、ゆっくり左右に向きを変える（顔の表情がない仮の体を、生きているように見せる） */
  idleSway?: boolean;
  /**
   * 目を向ける向きを決める（settle の前に、毎フレーム呼ぶ）。x は顔から見て画面の右、y は上がプラス（-1〜1）。0 は正面。
   * 目を動かせない体は、決めなくてよい
   */
  eyes?(x: number, y: number): void;
  /** 骨にポーズを当て、足もとの位置に置いたあとに呼ぶ（表情、服、ゆれもの） */
  settle?(m: Motion, dx: number, dy: number, floor: number): void;
  /** 骨に当てたポーズを、すぐメッシュに反映する（横幅を測るとき） */
  syncPose?(): void;
  /** 置いた直後に1回呼ぶ（ゆれものを、いまの位置で止めておく） */
  reset?(): void;
  /**
   * 体に持たせた道具（ジェットパックなど）に、髪や服のゆれ（spring bone）が突きぬけないよう、当たりを付ける。
   * parent の中の offset から tail までの棒（カプセル）。返す関数で、棒の太さ（ワールドの長さ）を変える（0 で当たらない）
   */
  addCollider?(parent: THREE.Object3D, offset: THREE.Vector3, tail: THREE.Vector3): (radius: number) => void;
  dispose(): void;
}

/** 台本で動かすしぐさで、指の骨が頭の表面（髪とフードを含む）からあけておく長さ（メートル。マイナスなら少し沈む） */
const TOUCH_DEEP = 0;

/** 指が along、手の甲が normal を向く、手の向き（足もとの入れ物の座標） */
function handBasis(arm: "left" | "right", along: THREE.Vector3, normal: THREE.Vector3): THREE.Quaternion {
  const x = along.clone().normalize();
  const y = normal.clone().addScaledVector(x, -normal.dot(x)).normalize();
  const basis = (a: THREE.Vector3, b: THREE.Vector3) =>
    new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(a, b, a.clone().cross(b)));
  return basis(x, y).multiply(basis(new THREE.Vector3(arm === "left" ? 1 : -1, 0, 0), new THREE.Vector3(0, 1, 0)).invert());
}

export class HumanoidBody implements CharacterBody {
  useMocapSwing = false;
  /** ふだんの歩き（ani_歩く）の名前（walk-clip.ts）。体つきに合わせて計算したものがあれば入れる */
  ownWalk?: string;
  mocapJump?: CharacterBody["mocapJump"];
  readonly object = new THREE.Group();
  readonly width: number;
  readonly height: number;
  readonly reach: number;
  readonly pressOffset: number;
  readonly pointer: { x: number; y: number };
  readonly handHeight: number;
  readonly head?: { y: number; r: number };
  readonly poseObjects: readonly THREE.Object3D[];
  readonly legObjects: ReadonlySet<THREE.Object3D>;
  readonly idleActs: readonly IdleAct[] = HUMANOID_IDLE_ACTS;
  drop = 0;
  rise = 0;
  top: number;

  private readonly rig: Rig;
  private readonly leapFeet: LeapFeet;
  /** 歩く・立って向きを変えるときの足の運び */
  private readonly gait: Gait;
  private leapFootPitch = 0;
  /** クリックでつま先立ちになっている、かかとの角度（ラジアン） */
  private tapPitch = 0;
  /** ani_クリックで体を乗り出した分（腰の横・前へのずれ。メートル） */
  private readonly tapLean = { shift: 0, slide: 0 };
  /** gait で歩くあいだに、体を足のほうへ寄せる量（体の左・前がプラス） */
  private readonly walkLean = { shift: 0, slide: 0 };
  private readonly pose_: Pose = {};
  private readonly shoulder: number;
  private readonly armLength: number;
  private readonly shoulderX: number;
  private readonly bodyShape?: import("./body-shape").BodyShape;
  /** 歩いている度合い（0〜1）と、足の運びの進み（ラジアン）、進む向き */
  private walkWeight = 0;
  private stepPhase = 0;
  /** 撮った歩き（walk-clip）で歩いている。そのあいだ gait は足を運ばない */
  private clipWalk = false;
  /** 向きを変えながら歩き出したところで、まだ gait が足を運んでいるか */
  private turnStart = false;
  /** 歩き出すときに、後ろのほうへ向き直っている */
  private aboutFace = false;
  /** 歩いている途中で、ほかの動き（折り返すなど）に切りかわった */
  private walkCut = false;
  /** gait から ani_歩く の周期へ移した度合い（0〜1）と、移したときの腕の振り */
  private clipIn = 1;
  /** gait で歩くあいだに、計算した歩きの上半身をのせている度合いと、周期へ引き継いだところでの度合い・進みのずれ */
  private stepUpper = 0;
  /** 歩き出すときに体を回す速さの度合い（足とのねじれで下がる） */
  private twistOpen = 1;
  private readonly upperIn = new Spring();
  private upperFrom = { k: 0, phase: 0 };
  /** 上半身の進み（gait の進みに合わせる。足を替えて進みが飛んだ分 off は、少しずつなくす） */
  private readonly upperAt = { cycle: 0, off: new Spring(), phase: 0 };
  /** その歩きで、骨盤が支える足のほうへ動く量 */
  private clipMove: ClipMove = { drop: 0, shift: 0, slide: 0 };
  /** その歩きで、床についている足を床の同じ場所に残す */
  private readonly clipFeet: ClipFeet;
  /** 動きの切りかえ（putFeet）が足の場所を決めた、最後のコマ */
  private feetPut = -1;
  /** 切りかえが足を置いてから、進む向きへ向き終わるまで。歩きの足は床に残さない（両方で決めると、腰が上下にぶれる） */
  private clipYield = false;
  private walkDir = 0;
  /** 歩くあいだ進む向きへ向く度合い（0 = 向きを変えずに横へ足を運ぶ、1 = 進む向きへ向いて歩く）と、歩き出す前の立つ向き・止まったあとの立つ向き */
  private walkFace = 1;
  private walkFrom = 0;
  private stopYaw = 0;
  /** 前のコマで向かっていた先までの残りの距離（CSS ピクセル。行き先を決めて歩いていなければ null） */
  private walkLeft: number | null = null;
  /** 歩き終えたら、立つ向きを stopYaw にする */
  private restPending = false;
  /** 歩く形でいる（歩き出す前の向きを変えはじめるところから、着く少し前まで） */
  private walkOn = false;
  /** 前のコマで決めた、向きたい体の向き（目と首を先に向けるのに使う） */
  private turnWant = 0;
  /** ani_クリック・跳んで押す動きで向きを変える前の、体の向き */
  private turnFrom = 0;
  /** 歩き終えたあとも残している、歩いてきた向き（ラジアン）と、止まってからの時間 */
  private restYaw = 0;
  /** 体の向きのうち、待機の動き（きょろきょろ）でひねっている分（ラジアン） */
  private idleYaw = 0;
  /** 次に向きたい向きと、それが決まってからの時間・見つづけている時間・次に向きを変えるまでの時間 */
  private restTarget = 0;
  private restSince = 0;
  private attendT = 0;
  private wanderT: number = REST_WANDER[0];
  /** 立つ向きを変える速さ（1 秒あたりの割合）と、最後に受けた向きを変える頼み（Motion.restTurn）の id */
  private restRate = REST_RATE;
  private grooveTurnAt: number | null = null;
  private restTurnId = 0;
  /** その場で向きを変えるときの足踏みの度合い（0〜1）と、足の運びの進み（ラジアン。π で 1 歩） */
  private turnWeight = 0;
  private turnPhase = 0;
  /** 体の前で手を動かしている度合い（0〜1）。横を向く角度に使う */
  private handsFront = 0;
  /** スクロールで後ろを向いている度合い（0〜1） */
  private facingScreen = 0;
  private readonly screenTurn = new Spring();
  private scrollSway = 1;
  /** 体の向き（ラジアン。0 が正面、プラスで画面の右を向く） */
  private yaw = 0;
  private cueYaw = 0;
  /** カンペを出す動きのあいだ、正面へ向く度合い（0〜1） */
  private cueFront = 0;
  /** 目を向ける向き（-1〜1。x は画面の右、y は上がプラス）。見るものがなければ 0 */
  private eyeX = 0;
  private eyeY = 0;
  private readonly talkBody = new TalkBody();
  /** 待機の動きが頭に足した角度（いまのコマと、前のコマ） */
  private idleHead = { yaw: 0, pitch: 0 };
  private idleHeadLast = { yaw: 0, pitch: 0 };
  /** 画面に出す目の向き（eyeX・eyeY を、1 コマで飛ばないようになめらかにした値） */
  private eyeShownX = 0;
  private eyeShownY = 0;
  /**
   * 見たいものへ顔を向ける角度（このコマで、いろいろな動きが出した分の合計。ラジアン）。
   * 頭の骨へは直接足さず、pose の終わりに headAim がまとめて、首が回る範囲におさめる（gaze.ts）
   */
  private aimYaw = 0;
  private aimPitch = 0;
  /** すぐ見る度合い（0〜1。指示された動きで、押す場所を見るとき） */
  private aimQuick = 0;
  private readonly headAim = new HeadAim();
  /** スクロールで後ろを向く前の体の向き */
  private scrollFrom = 0;
  /** 低いところを押しはじめる前の体の向きと、押す場所のほうへ回った度合い（0〜1。押し終えても戻さない） */
  private lowFrom = 0;
  private lowTurn = 0;
  /** 向きが決まっている動きをしているか（keepFacing） */
  private bound = false;
  private tappingHand: "left" | "right" | null = null;
  /** 後ろを向いてジャンプで押すとき、伸ばした指先の高さ（足もとから、浮いた分を除く。メートル） */
  private leapHand = 0;
  /** 描いた回数と、手を伸ばす腕（reachArm）の前のコマの向き */
  private frame = 0;
  private readonly springs: JointSprings;
  readonly contact: HandContact;
  private readonly legSprings: LegSprings;
  private readonly reached: Partial<Record<"left" | "right", { frame: number; from: THREE.Quaternion; goal: THREE.Quaternion; swap: number }>> = {};
  /**
   * 跳んで押すいちばん上で、指先（leanPivot。足もとの真ん中から画面の右・上へ。メートル）を中心に体全体を傾ける角度
   * （ラジアン。画面から見て時計回りがプラス。マイナスなら、頭が画面の左へ、足が右へ寄る）
   */
  private lean = 0;
  private readonly leanPivot = new THREE.Vector2();
  /** 腰を体の左へずらしている長さ（メートル。マイナスなら右）。足は元の場所に残す（poseSide） */
  private shift = 0;
  /** 骨盤の真ん中から脚のつけ根までの横の長さ（メートル）。骨盤を傾けたとき、足が床から離れない高さを出すのに使う */
  private readonly hipHalf: number;
  /** 体つきと、立っているときの腰の骨の場所（踊りの、骨ごとの動きに使う。dance-take.ts） */
  private readonly danceSize: readonly number[];
  private readonly hipsRest: THREE.Vector3 | null;
  /** 腰の骨から、脚のつけ根までの高さ（メートル。つけ根が下にあればプラス） */
  private readonly hipDown: number;
  /** 足もとの真ん中から骨盤までの前後の長さ（メートル。プラスで前）。体の向きを変えたとき、腰が横へ動く量を出すのに使う */
  private readonly hipFront: number;
  /** 右腕を斜め上へ伸ばしきった形（poseSide）のときの指先の場所（後ろ向き。足もとの真ん中から画面の右・上へ。メートル） */
  private readonly leapTip: THREE.Vector2;
  readonly leapOffset: number;
  readonly leapReach: number;
  /** 待機の動きで持つスマホ。両手のあいだに置く */
  private readonly phone = new Phone();
  /** スマホを出している度合い（0〜1） */
  private phoneShow = 0;
  /** スマホの画面をすべらせている量（idle-pose.ts の swipe）と、タイムラインを送った位置 */
  private phoneSwipe = 0;
  private phoneScroll = 0;
  /** 頭の表面の形（台本で動かすしぐさで使う。はじめて要るときに測る） */
  private headSurface: HeadSurface | null = null;
  /** 台本で動かすしぐさの手首：前のコマの、前腕をひねる角度と手首の向き（回る側を続けるため） */
  private scriptTurn: { frame: number; time: number; twisted: number; angle: number; hand: THREE.Quaternion } | null = null;
  /** ani_たたんでしまう でたたむ紙と、いまの様子・紙のタブに書く名前 */
  private readonly card = new PocketCardProp();
  private cardState: PocketCard | null = null;
  private cardTitle = "";
  readonly low: LowReach;
  readonly seatHeight: number;
  readonly seatHang: number;
  readonly seatDepth: number;
  /** 体を、向いているほうへずらしている長さ（メートル。マイナスなら後ろ）。しゃがむとき、足を動かさずに腰を後ろへ引くのに使う */
  private slide = 0;
  /** 立っているときの、腰の骨の高さ（メートル） */
  private readonly hipsY: number;
  private readonly crownToHead: number;

  constructor(private readonly model: HumanoidModel, private readonly random = Math.random) {
    this.object.add(model.object);
    this.rig = model.rig;
    this.leapFeet = new LeapFeet(this.rig, this.object);
    this.gait = new Gait(this.rig, this.object);
    this.springs = new JointSprings(this.rig);
    this.contact = new HandContact(this.rig);
    this.legSprings = new LegSprings(this.rig, this.object);
    this.clipFeet = new ClipFeet(this.rig, this.object);
    this.legObjects = new Set(BONES.flatMap((name) => (/Leg|Foot|Toe/.test(name) && this.rig.bones[name]) || []));
    this.poseObjects = [this.object, ...BONES.flatMap((name) => this.rig.bones[name] ?? [])];
    this.height = model.height;
    this.shoulder = model.shoulder;
    this.armLength = model.armLength;
    this.shoulderX = model.shoulderX;
    this.bodyShape = model.shape;
    this.width = this.measureWidth();
    this.top = model.height;
    // 押すのは左腕（画面の右の肩）
    this.reach = model.shoulder + model.armLength;
    this.pressOffset = model.shoulderX;
    // カーソルになるときは、右腕（画面の左の肩）を POINT_ANGLE へ伸ばした指先をカーソルにつける
    this.pointer = {
      x: -model.shoulderX + Math.cos(POINT_ANGLE) * model.armLength,
      y: model.shoulder + Math.sin(POINT_ANGLE) * model.armLength,
    };
    this.handHeight = model.shoulder * 0.55;
    this.head = model.head;
    const headY = this.rig.bones.head?.getWorldPosition(new THREE.Vector3()).y ?? model.height;
    this.crownToHead = model.height - headY;
    this.hipHalf = this.measureHipHalf();
    this.danceSize = sizeOf(this.rig);
    this.hipsRest = this.rig.bones.hips?.position.clone() ?? null;
    this.hipDown = this.measureHipDown();
    this.hipFront = this.measureHipFront();
    this.leapTip = this.measureLeapTip();
    this.leapOffset = this.leapTip.x;
    this.leapReach = this.leapTip.y;
    this.object.add(this.phone.object);
    this.object.add(this.card.object);
    this.hipsY = this.rig.bones.hips?.getWorldPosition(new THREE.Vector3()).y ?? model.height * 0.5;
    this.low = this.measureLow();
    // 腰かける高さ：脚のつけ根の骨から、お尻の厚みの分だけ下。脚はふちから、すねの長さと少しだけ下がる
    const legRoot = this.rig.bones.leftUpperLeg?.getWorldPosition(new THREE.Vector3()).y ?? this.hipsY;
    this.seatHeight = legRoot - SEAT_PAD;
    this.seatHang = this.rig.shin + this.rig.thigh * 0.15 + soleOf(this.rig).ankle;
    this.seatDepth = seatDepthOf(this.rig);
  }

  /**
   * スマホを両手のあいだに置き、画面を上へ傾ける。両手がスマホの下半分を持つように、手首より少し上に置く。
   * 両手が体の前でそろってから、手の中に出す
   */
  private placePhone() {
    const size = THREE.MathUtils.smoothstep(this.phoneShow, PHONE_SHOW, 1);
    const { rightHand, leftHand } = this.rig.bones;
    const wrists = rightHand && leftHand;
    const right = wrists ? rightHand.getWorldPosition(new THREE.Vector3()) : this.fingertip("right");
    const left = wrists ? leftHand.getWorldPosition(new THREE.Vector3()) : this.fingertip("left");
    const phone = this.phone.object;
    phone.visible = size > 0 && !!right && !!left;
    if (!phone.visible || !right || !left) return;
    this.object.updateWorldMatrix(true, false);
    const at = this.object.worldToLocal(right.add(left).multiplyScalar(0.5));
    phone.position.set(at.x, at.y + (wrists ? PHONE_UP : PHONE_UP_TIP), at.z + (wrists ? PHONE_FRONT : 0));
    // 画面を NEMU. の顔のほうへ向ける（裏を見ている人に向け、上の端を前へ傾ける）
    phone.rotation.set(PHONE_TILT, Math.PI, 0);
    phone.scale.setScalar(size);
  }

  private measureHipHalf(): number {
    const hips = this.rig.bones.hips;
    const leg = this.rig.bones.leftUpperLeg;
    if (!hips || !leg) return 0;
    this.object.updateWorldMatrix(true, true);
    return Math.abs(leg.getWorldPosition(new THREE.Vector3()).x - hips.getWorldPosition(new THREE.Vector3()).x);
  }

  private measureHipDown(): number {
    const hips = this.rig.bones.hips;
    const leg = this.rig.bones.leftUpperLeg;
    if (!hips || !leg) return 0;
    this.object.updateWorldMatrix(true, true);
    return hips.getWorldPosition(new THREE.Vector3()).y - leg.getWorldPosition(new THREE.Vector3()).y;
  }

  private measureHipFront(): number {
    const leg = this.rig.bones.leftUpperLeg;
    if (!leg) return 0;
    this.object.updateWorldMatrix(true, true);
    return leg.getWorldPosition(new THREE.Vector3()).z - this.object.getWorldPosition(new THREE.Vector3()).z;
  }

  /** 腕を下ろして立ったときの横幅を、見えているメッシュから一度だけ測る */
  private measureWidth(): number {
    const pose: Pose = {};
    addRotation(pose, "rightUpperArm", 0, 0, ARM_DOWN);
    addRotation(pose, "leftUpperArm", 0, 0, -ARM_DOWN);
    if (this.rig.armFit) fitArms(pose, this.rig.armFit);
    applyPose(this.rig, pose);
    this.model.syncPose?.();
    this.model.object.updateMatrixWorld(true);
    const at = new THREE.Vector3();
    const xs: number[] = [];
    this.model.object.traverseVisible((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      const count = mesh.geometry.getAttribute("position").count;
      // 目安でよいので、8 個に 1 個だけ見る（起動を遅くしない）
      const step = count > 800 ? 8 : 1;
      for (let i = 0; i < count; i += step) {
        const x = mesh.getVertexPosition(i, at).applyMatrix4(mesh.matrixWorld).x;
        if (Number.isFinite(x)) xs.push(x);
      }
    });
    applyPose(this.rig, {});
    this.model.syncPose?.();
    this.model.object.updateMatrixWorld(true);
    if (xs.length === 0) return 2 * this.shoulderX;
    xs.sort((a, b) => a - b);
    // 髪や服の端の少しの頂点は、横幅に入れない
    const trim = Math.floor(xs.length * 0.01);
    return xs[xs.length - 1 - trim] - xs[trim];
  }

  /** 右腕を斜め上へ伸ばしきった形にして、指先の場所を骨から測る（モデルごとに体の比率が違うので、計算ではなく測る） */
  private measureLeapTip(): THREE.Vector2 {
    const pose: Pose = {};
    addRotation(pose, "rightUpperArm", -Math.PI, 0, Math.PI / 2 - this.sideArmOut(1, true));
    this.poseSide(pose, 1, true, 1);
    applyPose(this.rig, pose);
    this.object.updateWorldMatrix(true, true);
    const tip = this.fingertip();
    applyPose(this.rig, {});
    this.shift = 0;
    // 後ろを向くと、体の右（-x）が画面の右になる
    return tip
      ? new THREE.Vector2(-tip.x, tip.y)
      : new THREE.Vector2(this.shoulderX, this.shoulder + this.armLength);
  }

  /** 片腕を伸ばす形（度合い s）のとき、腕が地面に対してまっすぐ上を向くよう、腕を体から開く角度（上半身が左へ傾いた分と、肩を上げた分） */
  private sideArmOut(s: number, air: boolean): number {
    return (this.rig.bones.rightShoulder ? SHRUG : 0) * s + this.sideLean(s, air);
  }

  /** 片腕を伸ばす形（度合い s）のとき、上半身が左へ傾く角度（骨盤・背骨・胸の合計） */
  private sideLean(s: number, air: boolean): number {
    const side = air ? SIDE.air : SIDE.ground;
    return (side.hips + side.spine + (this.rig.bones.chest ? side.chest : 0)) * s;
  }

  /**
   * 片腕（右腕）を高いところへ伸ばすときの、腕以外の体の形を足す（SIDE のところに書いた形）。
   * s はその度合い（0〜1）。air は空中にいるとき（足を床に残さない）。knee は右ひざを曲げる度合い
   * z の回転は、プラスで体の上のほうが体の右（-x）へ、マイナスで体の左へ傾く
   */
  private poseSide(pose: Pose, s: number, air: boolean, knee: number) {
    if (s <= 0) return;
    const side = air ? SIDE.air : SIDE.ground;
    // 上半身を左へ曲げる（骨盤は右が上がる）
    addRotation(pose, "hips", 0, 0, -side.hips * s);
    addRotation(pose, "spine", 0, 0, -side.spine * s);
    addRotation(pose, "chest", 0, 0, -side.chest * s);
    // 右肩（鎖骨）を持ち上げる。左肩は、上半身が傾いた分だけ下がる
    addRotation(pose, "rightShoulder", 0, 0, -SHRUG * s);
    // 脚：骨盤を傾けた分を戻して、下へ向ける
    let legs = side.hips * s;
    if (!air) {
      // 床に立っているとき：腰を腕の側（右）へ出し、その分だけ両脚を傾けて、足は元の場所に残す
      const left = -side.shift * s;
      const tilt = Math.asin(clamp(left / (this.rig.thigh + this.rig.shin), -1, 1));
      legs -= tilt;
      addRotation(pose, "leftFoot", 0, 0, tilt);
      addRotation(pose, "rightFoot", 0, 0, tilt);
      this.shift = left;
      // 骨盤の左が下がった分だけ体を上げて、左足を床につけたままにする（右足は床から浮きかける）
      this.drop -= this.hipHalf * Math.sin(side.hips * s);
    }
    addRotation(pose, "leftUpperLeg", 0, 0, legs);
    addRotation(pose, "rightUpperLeg", 0, 0, legs);
    if (air) {
      // 空中：左脚は伸ばしたまま、右脚はひざから下を後ろへはね上げる（かかとがお尻のほうへ。つま先は伸ばす）
      addRotation(pose, "rightUpperLeg", -0.12 * knee * s, 0, 0);
      addRotation(pose, "rightLowerLeg", 1.1 * knee * s, 0, 0);
      addRotation(pose, "rightFoot", 0.5 * knee * s, 0, 0);
    } else {
      // 体重がのっていない右脚は、ひざを少し曲げる（かかとが上がり、つま先が下を向く）
      addRotation(pose, "rightUpperLeg", -0.45 * knee * s, 0, 0);
      addRotation(pose, "rightLowerLeg", 0.9 * knee * s, 0, 0);
      addRotation(pose, "rightFoot", 0.4 * knee * s, 0, 0);
    }
  }

  /** 内また（度合い w）：ももを内へひねってひざを寄せ、すねを外へ開く。ひざを曲げると、ひざが寄って足が開く */
  private poseKnock(pose: Pose, w: number) {
    if (w <= 0) return;
    addRotation(pose, "leftUpperLeg", 0, -KNOCK.twist * w, -KNOCK.knees * w);
    addRotation(pose, "rightUpperLeg", 0, KNOCK.twist * w, KNOCK.knees * w);
    addRotation(pose, "leftLowerLeg", 0, 0, KNOCK.shins * w);
    addRotation(pose, "rightLowerLeg", 0, 0, -KNOCK.shins * w);
  }

  get ankle(): number {
    return this.leapFeet.ankle;
  }

  feet(): THREE.Vector3[] {
    return this.leapFeet.feet();
  }

  putFeet(targets: (THREE.Vector3 | null)[], weight: number, reversing = false) {
    this.feetPut = this.frame;
    this.clipYield = true;
    return this.object.parent ? this.leapFeet.putFeet(targets, this.yaw, this.object.parent, weight, reversing) : 0;
  }

  resetMotion() {
    this.stepUpper = 0;
    this.gait.reset();
    this.clipFeet.reset();
    this.walkCut = this.walkWeight > 0;
    this.walkWeight = this.turnWeight = 0;
    this.handsFront = this.facingScreen = 0;
    this.screenTurn.reset();
  }

  pose(m: Motion) {
    // 見比べる・指さす相手の向きを、体の正面から見た向きに直す（立つ向きは 360° のどこでもよい）
    if (m.sights) m = { ...m, sights: m.sights.map((v) => clamp(wrap(v * 1.4 - this.yaw) / 1.4, -1, 1)) as [number, number] };
    const pose = this.pose_;
    const dt = m.dt;
    this.frame++;
    for (const name of Object.keys(pose) as BoneName[]) pose[name]!.set(0, 0, 0);
    addRotation(pose, "rightUpperArm", 0, 0, ARM_DOWN);
    addRotation(pose, "leftUpperArm", 0, 0, -ARM_DOWN);
    this.eyeX = 0;
    this.eyeY = 0;
    this.aimYaw = this.aimPitch = this.aimQuick = 0;
    this.drop = 0;
    this.rise = 0;
    // 呼吸：止まっているあいだは、胸と肩が上下するのが見えるくらいに
    // 1 回ごとに長さと深さが違う（living.ts）。肩は、吐ききったときが下ろした位置になるように、少し上げておく
    const still = (1 - this.walkWeight) * (1 - m.held);
    poseBreath(pose, m.time, still, !!this.rig.bones.chest);
    addRotation(pose, "rightShoulder", 0, 0, -0.03 * still);
    addRotation(pose, "leftShoulder", 0, 0, 0.03 * still);

    this.keepFacing(m);
    this.updateWalk(dt, m);
    // カーソルになっているとき：浮かび、指さす腕をカーソルへ向け、足を少し曲げてぶらさげる（宙に浮いているので、腰は下げない）
    if (m.floating > 0) {
      this.pointArm(POINT_ANGLE, m.floating, m.floatLift);
      bendLegs(pose, this.rig, 0.25 * m.floating * Math.min(1, m.floatLift / 0.1));
    }
    this.poseHeld(m);
    // しゃがむ：足の裏を床につけたまま、深くしゃがむ。腰は足首より後ろへ下がるので、そのぶん体を後ろへずらす
    let crouchSlide = 0;
    if (m.crouch > 0) {
      const k = m.crouch;
      const legs = squatLegs(pose, this.rig, CROUCH.thigh * k, CROUCH.shin * k);
      this.drop += legs.drop;
      crouchSlide = -legs.back;
      // 背中を少し丸めて前へかがみ、顔は起こして前を見る（腕は reachCrouch でひざの前へ下ろす）
      addRotation(pose, "spine", CROUCH.spine * k, 0, 0);
      addRotation(pose, "chest", CROUCH.chest * k, 0, 0);
      addRotation(pose, "head", CROUCH.head * k, 0, 0);
    }
    this.poseJump(m);
    this.poseHop(m);
    const back = this.poseLeap(m);
    const low = this.poseLow(m);
    this.slide += crouchSlide;
    if (this.clipWalk) {
      this.shift += this.clipMove.shift;
      this.slide += this.clipMove.slide;
    }
    this.poseScroll(m);
    // 歩きながら手を伸ばしはじめているあいだは、足と向きは歩くほうに任せる
    const tap = m.tap?.point?.walking ? undefined : m.tap?.point;
    const fold = m.pocket?.style === "fold" ? posePocketFold(this.pose_, this.rig, m) : null;
    if (m.pocket?.style === "pop") this.rise += posePocket(this.pose_, m);
    if (m.pocket?.style === "out") poseOpenTab(this.pose_, m);
    this.drop += fold?.drop ?? 0;
    this.cardState = fold?.card ?? null;
    const front = Math.max(this.poseTap(m), this.poseTyping(m), fold?.front ?? 0);
    this.posePoke(m);
    // 待機の動き（ほかの動きをしていないときだけ来る）
    const headBefore = { yaw: pose.head?.y ?? 0, pitch: pose.head?.x ?? 0 };
    const idle = poseIdle(pose, this.rig, m, ARM_DOWN, { half: this.hipHalf, front: this.hipFront, down: this.hipDown });
    this.idleHead = { yaw: (pose.head?.y ?? 0) - headBefore.yaw, pitch: (pose.head?.x ?? 0) - headBefore.pitch };
    this.slide += idle.slide;
    this.drop += idle.drop;
    this.rise += idle.rise;
    this.phoneShow = idle.phone;
    // 親指を上へすべらせているあいだだけ、タイムラインを送る（戻すときは送らない）
    if (idle.swipe > this.phoneSwipe) this.phoneScroll += (idle.swipe - this.phoneSwipe) * PHONE_SCROLL;
    this.phoneSwipe = idle.swipe;
    this.phone.scroll = this.phoneScroll;
    // 頭を撫でられる（ほかの動きをしていないときだけ来る）
    const pat = posePat(pose, this.rig, m);
    this.drop += pat.drop;
    this.rise += pat.rise;
    // 曲に合わせて揺れる（ほかの動きをしていないときだけ来る）
    const hipsBefore = pose.hips?.y ?? 0;
    const groove = poseGroove(pose, this.rig, m, { half: this.hipHalf, front: this.hipFront });
    this.drop += groove.drop;
    this.rise += groove.rise;
    this.slide += groove.slide;
    // 覚えた踊りを踊る（曲に乗っているあいだだけ来る）
    const take = takeAmount(m.groove, this.danceSize);
    const dance = m.groove?.dance && take === 0
      ? poseDance(pose, this.rig, m.groove, { half: this.hipHalf, front: this.hipFront, shoulder: this.shoulderX, arm: this.armLength, shape: this.bodyShape })
      : null;
    this.drop += dance?.drop ?? 0;
    this.rise += dance?.rise ?? 0;
    this.slide += dance?.slide ?? 0;
    // 曲に合わせて腰を回した分は、もう足を残してある（下の idle.plant で、もう一度戻さない）
    const grooveYaw = (pose.hips?.y ?? 0) - hipsBefore;
    // ヘッドホン：着ける・外すときは目を下げて、頭を少し迎えに行かせる。片耳を押さえるときは、その手へ少し傾ける
    const hp = m.headphones;
    if (hp) {
      addRotation(pose, "neck", 0.1 * hp.dip, 0, 0);
      addRotation(pose, "head", 0.14 * hp.dip, 0, -0.14 * hp.press);
      addRotation(pose, "neck", 0.04 * Math.abs(hp.press), 0, -0.05 * hp.press);
    }
    // 考え中（ほかの動きをしていないときだけ来る。上半身だけ）
    const think = poseThink(pose, m);
    // 話しているあいだの、うなずき・首のかしげ・手ぶり
    this.talkBody.pose(pose, this.rig, m);
    this.handsFront += (front - this.handsFront) * Math.min(1, dt * 8);
    // 後ろを向くのは、くるりと回るので、手を出すより少しゆっくり
    // スクロールの終わりに手を下ろすあいだも、後ろを向いたまま（向きは戻さない）
    if (m.leap) this.screenTurn.reset(back);
    this.facingScreen = m.leap ? back : this.screenTurn.update(m.scroll ? 1 : 0, SCREEN_TIME, Infinity, dt);

    // 体の向き：立つ向きは 360° のどこでもよく、話す・しゃがむ・体の前で手を動かす・つかまれるあいだも、その向きのまま動く。
    // 歩くときは進む向きへ。スクロールのときは、画面を見るために後ろを向く。
    // 画面の向きに合わせて作ってある動き（腰かける・飛ぶ・カーソルになる・カンペを出す・立って押す）のあいだだけ、いちばん近い正面へ向く
    const restYaw = this.updateRest(m, dt, still);
    const sitK = m.sit?.k ?? 0;
    // 正面から測った立つ向き（-π〜π）と、いまの向きにいちばん近い正面
    const rest = wrap(restYaw);
    const frontYaw = restYaw - rest;
    const side = rest < 0 ? -1 : 1;
    // スクロールで後ろを向いたときの向き（いまの向きから近い側へ回る）
    const screenYaw = frontYaw + side * SCROLL_TURN;
    this.cueFront += ((m.cue ? 1 : 0) - this.cueFront) * Math.min(1, dt * 6);
    let stand = frontYaw + rest * (1 - sitK) * (1 - m.floating) * (1 - this.cueFront);
    stand += (screenYaw - stand) * this.facingScreen;
    stand += idle.yaw * (1 - sitK) + (m.sit ? SIT_YAW * m.sit.face * sitK : 0);
    // 歩くときは進む向きへ（近い場所へは、向きを変えずに横へ足を運ぶ）。歩き出しと止まるときは、なめらかに向きを移す
    const walkK = THREE.MathUtils.smoothstep(this.walkWeight, 0, 1);
    const walkYaw = this.stopYaw;
    const turn =
      low !== null
        ? low
        : walkYaw * walkK + stand * (1 - walkK);
    // 向き終わったときの向き（歩き出すときは、進む向きへ向ききったところ）。目と首を先に向け、足もその向きに置く
    const heading = low === null && this.walkOn ? walkYaw : turn;
    this.turnWant = heading;
    const yawBefore = this.yaw;
    // 歩きだすときは進む向きへすばやく向く。立つ向きを変えているだけのあいだは、ゆっくり回る。
    // 向きが決まっている動き（スクロール・立って押す・腰かける・飛ぶ・カーソルになる・カンペを出す）へは、立つ向きを変えた直後でも、ふつうの速さで向く
    const strolling = this.restSince < 3 && this.facingScreen < 0.001 && !m.scroll && !m.sit &&
      m.floating < 0.01 && !m.cue;
    const rate = this.walkWeight > 0.05 || m.jump?.side ? 10 : strolling ? this.restRate : 5;
    // 待機の動きで体をひねっている分（足を床に残す分）。体の向き（yaw）と同じ速さで追わせて、立つ向き（rest）の分と分けておく
    const idleTurn = low !== null || tap || m.leap ? 0 : idle.yaw * (1 - (m.sit?.k ?? 0)) * still;
    this.idleYaw += (idleTurn - this.idleYaw) * Math.min(1, dt * rate);
    // ani_クリック・跳んで押す動き・よじ上る動きは、いまの向き（turnFrom）から近い側へ回る（終わったら、その向きのまま。keepFacing）
    const fromFront = wrap(this.turnFrom);
    const backYaw = this.turnFrom - fromFront + (fromFront < 0 ? -SCROLL_TURN : SCROLL_TURN);
    const tapYaw = tap ? closest(tap.side * Math.PI / 2, this.turnFrom) : 0;
    this.yaw = tap
      ? this.turnFrom + (tapYaw - this.turnFrom) * tap.turn
      : m.leap ? this.turnFrom + (backYaw - this.turnFrom) * back : this.yaw + this.twistRoom(THREE.MathUtils.clamp((turn - this.yaw) * Math.min(1, dt * rate), -YAW_SPEED * dt, YAW_SPEED * dt), dt);
    if (!tap && !m.leap) this.turnFrom = this.yaw;
    // 足踏みは、後ろを向く・向き直るときと、しゃがむ前に向きを変える・立ってから向き直るとき。
    // 手を前に出すときの小さな向き替えは、いままでどおり体をひねるだけ。しゃがんでいるあいだは足を上げない
    // ani_クリックで横を向くときの足の位置は、アニメーションの進みに合わせて解く。
    // 立つ向きを変えるときも、足踏みして回る（その場で滑って回らないように）
    // 立つ向きを変えるときは、足を踏みかえて回る（その場で滑って回らないように）。足の運びは gait が決める
    const returning = !m.sit && Math.abs(this.restTarget - this.restYaw) > 0.03;
    const cueYaw = cueFacing(m.cue);
    const cueTurn = m.cue ? cueYaw - this.cueYaw : 0;
    this.cueYaw = cueYaw;
    // ani_クリックの足：押す側へ回るときと、つま先立ちのときだけ、足を置き直す。
    // 歩いてきた足がまだそろっていなければ、そろうまで gait に任せる（床についた足を、押す形の場所へ滑らせない）
    const tapFeet = !!tap && (!this.gait.active || this.tapPitch > 0.001);
    const scrollFeet = !m.cue && !m.leap && !tap && (!!m.scroll || this.facingScreen > 0.0001);
    // スクロールで後ろを向く前の体の向き（足は、この向きから後ろ向きまでを置き直す。終わったら、この向きへ戻る）
    if (!scrollFeet) this.scrollFrom = this.yaw;
    if (m.leap || tap || scrollFeet) {
      this.turnWeight = this.turnPhase = 0;
    } else {
      // 足の運びを gait が決める体は、ここでは足踏みしない（会話のきっかけの動きと、よじ上るときだけ）
      const about = m.cue ? 1 : this.gait.available ? 0 : returning ? 1 : 0;
      // 立つ向きを変えるときは小さく踏んで回る。よじ上る前後の半回りは、後ろを向くときと同じ歩幅
      const step = m.cue ? TURN_STEP : REST_STEP;
      this.stepTurn(dt, this.yaw - yawBefore + cueTurn, about * (1 - this.walkWeight) * (1 - m.floating) * (1 - m.held), step);
    }
    // 待機：体の向きを変えても、足は床の元の場所に残す。腰は横へずらす（足を残してあるので、画面の横へそのまま動かす）
    // 足を残すのは、待機の動きでひねった分だけ（立つ向きの分は、足もその向きに置いてある）
    const planted = this.idleYaw * idle.plant;
    // 足の運び：歩く・立つ向きを変えるあいだ、床に置いた足をその場に残し、遅れたら踏み出す。
    // ほかの脚の動き（跳ぶ、しゃがむ、腰かける、後ろを向く、宙に浮くなど）をしているあいだは、そちらに任せる
    const feetYaw = this.yaw - planted;
    // しゃがむときは、足を置いたまま（向きを変えるなら踏みかえて）ひざを曲げるので、働かせたままにする
    const onFloor =
      !m.leap && !tapFeet && (!m.low || m.low.kind === "squat") && !m.jump && !m.sit && !m.pocket &&
      m.held < 0.01 && m.floating < 0.01 && !scrollFeet && !m.cue && m.lift === 0 && m.hop === 0;
    const move = { x: (m.stride / PX_PER_METER) * Math.cos(m.spin), z: (m.stride / PX_PER_METER) * Math.sin(m.spin) };
    if (this.gait.available) {
      if (!this.clipWalk) {
        const sunk = this.clipFeet.sunk;
        const ankles = this.clipFeet.release();
        if (ankles && onFloor) this.gait.take(ankles, feetYaw, sunk);
      }
      const c = Math.cos(m.spin);
      const sn = Math.sin(m.spin);
      const left = m.walk ? m.walk.left / PX_PER_METER : 0;
      const stopYaw = this.stopYaw;
      this.gait.advance({
        dt,
        strideScale: 1,
        moveX: move.x,
        moveZ: move.z,
        yaw: feetYaw,
        stop: m.walk ? { x: left * c, z: left * sn, eta: m.walk.eta, yaw: stopYaw } : null,
        // 体が向きを変えている途中なら、向き終わったときの足の向き（立つ向きを変えるときは、体が回りはじめる前から分かっている）
        turnTo: tap
          ? Math.abs(tapYaw - this.yaw) > 0.05 ? feetYaw + (tapYaw - this.yaw) : null
          : returning && this.walkWeight === 0
            ? feetYaw + (this.restTarget - this.restYaw)
            : Math.abs(heading - this.yaw) > 0.05 ? feetYaw + (heading - this.yaw) : null,
        enabled: onFloor && !this.clipWalk,
      });
      // 歩き出すとき、体重をかける足のほうへ体を寄せる
      const { x, z } = this.gait.bear;
      const cos = Math.cos(this.yaw);
      const sin = Math.sin(this.yaw);
      this.walkLean.shift += x * cos - z * sin;
      this.walkLean.slide += x * sin + z * cos;
      this.shift += this.walkLean.shift;
      this.slide += this.walkLean.slide;
    }
    if (idle.plant > 0) {
      this.drop += plantFeet(pose, this.rig, this.hipHalf, this.hipFront, planted, ((pose.hips?.y ?? 0) - grooveYaw) * idle.plant);
    }
    this.shift += idle.shift / Math.cos(planted) + pat.shift + groove.shift + (dance?.shift ?? 0);
    // ふちに腰かける：脚は腰かけた形に置きかえ、脚で決まる体の上下・横のずれを消す（上半身の動きは残す）
    if (this.useMocapSwing && m.sit) poseMocapSwing(pose, m, "upperBody");
    else swingBody(pose, m);
    sitSwingBody(pose, m);
    const sit = poseSit(pose, this.rig, m, this.seatHeight, this.drop, this.useMocapSwing);
    if (sit) {
      this.drop = sit.drop;
      this.rise *= 1 - sit.k;
      this.shift *= 1 - sit.k;
      this.slide = this.slide * (1 - sit.k) - sit.back;
    }
    // 顔と目を向ける（腰かけて体が下がった高さと、顔を戻すのに回した胸と頭の角度が決まってから）
    const aim = m.tap?.point;
    if (aim) {
      const want = Math.atan2(aim.dx, -0.16) - this.yaw - m.spin;
      const yaw = Math.atan2(Math.sin(want), Math.cos(want));
      // 体が回り終わるのを待たずに、すぐ押す場所を見る（頭が先、体はあとから）。速さはばねが決める
      this.aimPitch -= clamp(Math.atan2(aim.above - this.height + 0.12, GAZE_DEPTH), -0.55, 0.55);
      this.aimYaw += softLimit(yaw, 0.75);
      this.aimQuick = 1;
    } else if (m.poke) {
      // つつく指先を見る：つつく側へ向き、少し下を見る。
      // つつくたびに上体は乗り出す（posePoke）が、頭はその分を打ち消して、指先を見たままほぼ動かさない
      // （頭までいっしょに揺れると、首がガクガクして見える。#368）
      const p = m.poke;
      const lean = Math.max(0, p.push) * p.ready;
      const back = Math.max(0, -p.push) * p.ready;
      addRotation(pose, "head", (0.14 + 0.015 * p.bend) * p.ready - 0.05 * lean + 0.02 * back,
        p.side * (0.42 * p.ready - 0.04 * lean), 0);
      this.eyeX = p.side * 0.7 * p.ready;
      this.eyeY = -0.35 * p.ready;
    } else if (!m.cue) {
      // ふらふら眺めているあいだは、カーソルを見ない（撮った動きの首の向きのまま）
      this.lookAtCursor(m, sit?.turn ?? 0);
    }
    this.livingEyes(m, dt);
    // 考え中は、目を上のほう・横へ泳がせる
    const e = think.eyes;
    this.eyeX += (e.x - this.eyeX) * e.w;
    this.eyeY += (e.y - this.eyeY) * e.w;
    // 顔の向きを、ここでまとめて決める：ほかの動きが頭に足した角度と合わせて首が回る範囲におさめ、ばねで追いかける。
    // 首の骨がある体は、首と頭に分けて回す（頭だけを大きく回すと、首の付け根で折れて見える）
    const head = pose.head ?? (pose.head = new THREE.Vector3());
    const turned = this.headAim.update(dt, { yaw: head.y, pitch: head.x }, { yaw: this.aimYaw, pitch: this.aimPitch }, this.aimQuick);
    const neck = this.rig.bones.neck ? NECK_SHARE : 0;
    if (neck > 0) addRotation(pose, "neck", turned.pitch * neck, turned.yaw * neck, 0);
    addRotation(pose, "head", turned.pitch * (1 - neck), turned.yaw * (1 - neck), 0);
    // 目は、顔がまだ向ききれていない分だけ先に向く（見はじめは目から。戻るときも目から）
    this.eyeX = clamp(this.eyeX + turned.lagYaw / EYE_YAW, -1, 1);
    this.eyeY = clamp(this.eyeY - turned.lagPitch / EYE_PITCH, -1, 1);
    this.leanOnWall(m);
    // 骨ごとの動きで踊るときは、腰の場所もその動きが決める
    this.drop *= 1 - take;
    this.rise *= 1 - take;
    this.shift *= 1 - take;
    this.slide *= 1 - take;
    this.applyLean();
    // 支持足を固定した向き直りから、待機中の体の揺れにゆっくり戻す。
    // 動きが始まるときも、揺れを急に消さない（体が一瞬で回って見えないように）
    const swayOff = scrollFeet || !!m.leap || !!tap;
    this.scrollSway = clamp(this.scrollSway + (swayOff ? -dt * 6 : dt * 3), 0, 1);
    if (this.model.idleSway && this.scrollSway > 0) {
      this.object.rotation.y +=
        Math.sin(m.time * 0.7) * THREE.MathUtils.smoothstep(this.scrollSway, 0, 1) *
        0.15 *
        (1 - this.walkWeight) *
        (1 - this.facingScreen) *
        (1 - idleWeight(m, true)) *
        (1 - (m.think?.k ?? 0)) *
        // 体ごと回るので、曲に乗っているあいだは、小さく乗っていても止める（足が床の上で回って見える）
        (1 - Math.min(1, 4 * grooveAmount(m.groove)));
    }
    // 体が細いキャラは、下ろしている腕を体へ寄せる（動きを全部足し終わってから）
    if (this.rig.armFit) fitArms(pose, this.rig.armFit);
    applyPose(this.rig, pose);
    // 前のコマでばねが動かした腰の高さを戻してから、足を置く
    if (this.hipsRest) this.rig.bones.hips!.position.copy(this.hipsRest);
    if (this.object.parent) {
      if (this.feetPut < this.frame - 1 && Math.abs(wrap(this.turnWant - this.yaw)) < 0.1) this.clipYield = false;
      if (this.clipYield) this.clipFeet.loosen();
      if (this.clipWalk && this.clipMove.planted) {
        const planted = this.clipMove.planted;
        this.drop += this.clipFeet.apply(this.object.parent, this.yaw, dt, move, onFloor && !this.clipYield ? planted : [false, false], !this.walkOn);
      }
      if (this.gait.active) {
        // ani_クリックで体を乗り出す分（poseTap）と、歩くときに体を寄せる分は、足に伝えない（足を床に残したまま、腰だけが出る）
        const shift = this.tapLean.shift + this.walkLean.shift;
        const slide = this.tapLean.slide + this.walkLean.slide;
        const c = Math.cos(this.yaw);
        const sn = Math.sin(this.yaw);
        this.drop += this.gait.solve(this.object.parent, feetYaw, dt, THREE.MathUtils.smoothstep(this.stepUpper, 0, UPPER_HOLD), 0,
          { x: shift * c + slide * sn, z: slide * c - shift * sn });
      }
      const up = m.lift + this.rise - this.drop;
      if (m.leap) this.drop += this.leapFeet.apply(this.object.parent, m.leap, up, this.leapFootPitch, this.turnFrom, backYaw, 1 - this.gait.hold);
      if (scrollFeet) {
        this.drop += this.leapFeet.applyTurn(this.object.parent, this.yaw, up, this.scrollFrom, screenYaw);
      }
      // 歩いてきた足の運び（gait）から引き継ぐあいだは、重みで混ぜる（足と腰が一瞬で動かないように）
      // gait がこのコマで終わったら、そのコマから引き継ぐ
      if (tap && (tapFeet || !this.gait.active)) this.drop += this.leapFeet.applyClick(this.object.parent, tapYaw, tap.turn, up, this.tapPitch, this.turnFrom, 1 - this.gait.hold);
    }
    if (this.hipsRest) {
      if (take > 0) {
        const { dance, at, upper } = m.groove!.dance!;
        // drop は上で (1 - take) を掛けてあるので、混ぜる前の分へ戻す
        const land = take < 1 && this.object.parent
          ? landing(this.rig, dance, at, take, this.hipsRest, this.leapFeet.feet(), (this.drop - this.rise) / (1 - take), upper)
          : null;
        applyTake(this.rig, dance, at, take, this.hipsRest, upper);
        if (land) this.leapFeet.putFeet(land.spots, this.yaw, this.object.parent!, land.weight);
      }
      else this.rig.bones.hips!.position.copy(this.hipsRest);
    }
    this.tappingHand = null;
    this.reachLow(m);
    this.reachCrouch(m);
    this.reachDoze(m);
    this.reachRest(m);
    this.reachGesture(m);
    this.reachScript(m);
    this.reachHeadphones(m);
    this.reachPalm(m);
    this.reachTap(m);
    this.reachPoke(m);
    if (m.cue) this.poseCue(m.cue, m.lift + this.rise + m.hop - this.drop);

    this.top = Math.max(this.height, this.leapHand,
      tap && m.tap ? this.shoulder + (Math.min(tap.above, this.reach) - this.shoulder) * m.tap.k : 0);
  }

  /** 脚と腰の高さを、ばねで追いかける（leg-spring.ts） */
  private springLegs(m: Motion, rate: number | null, offsetY: number) {
    const root = this.object.parent?.position.y ?? 0;
    // つかまれている・浮いている・寝そべっているあいだは、足が床にない
    const off = rate === null || m.held > 0 || m.floating > 0 || m.low?.kind === "edge";
    // 向きを変えながら踏みかえる動きは、足の運びをそのまま見せる（着く時刻と、体の向きがずれないように）
    const steps = m.tap || m.leap ? LEG_RATE_TOUCH : m.scroll || this.facingScreen > 0.0001 ? null : LEG_RATE;
    this.legSprings.apply(m.dt, m.cue ? Infinity : off ? null : LEG_RATE, root - offsetY + m.lift + m.hop, root, off ? null : steps, this.walkWeight);
  }

  /** 胴・頭・腕の関節を追いかけるばねの速さ（joint-spring.ts）。曲に乗っているあいだは null（だんだん速くして、そのまま見せる）、カンペは Infinity（すぐに、そのまま見せる） */
  private springRate(m: Motion): number | null {
    // カンペは、両手の場所が紙とずれないように、すぐ合わせる
    if (m.cue) return Infinity;
    if (grooveAmount(m.groove) > 0) return null;
    if (m.headBump) return m.headBump.flinch > 0.5 ? SPRING.hit : SPRING.touch;
    if (m.tap || m.low || m.leap || m.poke || m.scroll || m.typing || m.pocket || m.headphones) return SPRING.touch;
    return THREE.MathUtils.lerp(SPRING.free, SPRING.walk, this.walkWeight);
  }

  get crownHeight(): number {
    const { head } = this.rig.bones;
    if (!head) return this.height;
    const root = this.object.parent ?? this.object;
    const crown = this.model.crownOffset;
    if (crown) return root.worldToLocal(head.localToWorld(crown.clone())).y;
    const headY = root.worldToLocal(head.getWorldPosition(new THREE.Vector3())).y;
    return headY + this.crownToHead;
  }

  settle(m: Motion, dx: number, dy: number, offsetY: number) {
    this.poseHeadBump(m.headBump);
    // 動きの切りかえ（actor.ts の transition）も終えた、いちばん最後の角度を追いかける
    const rate = this.springRate(m);
    this.springs.apply(m.dt, rate);
    this.springLegs(m, rate, offsetY);
    // 手と腕が、体や反対の手と重なっていたら、表面で止める（カンペは、両手の場所を紙に合わせてある。ポケットには手を入れる）
    this.contact.apply(m.dt, !m.cue, !m.cue && !m.pocket);
    this.placePhone();
    this.cardTitle = m.pocket?.title ?? "";
    this.placeCard();
    const quick = Math.min(1, m.dt * EYE_RATE);
    this.eyeShownX += (this.eyeX - this.eyeShownX) * quick;
    this.eyeShownY += (this.eyeY - this.eyeShownY) * quick;
    this.model.eyes?.(this.eyeShownX, this.eyeShownY);
    this.model.settle?.(m, dx, dy, -offsetY);
  }

  /** 衝撃で首を曲げて肩をすくめ、指を丸めた両手で頭を抱える */
  private poseHeadBump(bump: Motion["headBump"]) {
    if (!bump) return;
    const { head, neck, leftShoulder, rightShoulder } = this.rig.bones;
    neck?.rotateX(0.22 * bump.flinch);
    head?.rotateX((neck ? 0.12 : 0.34) * bump.flinch);
    head?.rotateZ(-0.14 * bump.flinch);
    leftShoulder?.rotateZ(0.22 * bump.flinch);
    rightShoulder?.rotateZ(-0.26 * bump.flinch);
    if (!head || bump.hold <= 0) return;
    const root = this.object.parent ?? this.object;
    const at = root.worldToLocal(head.getWorldPosition(new THREE.Vector3()));
    const headRotation = root.getWorldQuaternion(new THREE.Quaternion()).invert()
      .multiply(head.getWorldQuaternion(new THREE.Quaternion()));
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(headRotation);
    const front = new THREE.Vector3(0, 0, 1).applyQuaternion(headRotation);
    const radius = this.head?.r ?? this.crownToHead / 2;
    for (const arm of ["left", "right"] as const) {
      const sign = arm === "left" ? 1 : -1;
      const wrist = this.rig.bones[`${arm}Hand`];
      const middle = this.rig.bones[`${arm}MiddleProximal`];
      const out = new THREE.Vector3(sign, 0, 0).applyQuaternion(headRotation);
      const direction = up.clone().addScaledVector(out, -0.3).normalize();
      const pole = out.clone().addScaledVector(up, -0.7).addScaledVector(front, 0.2);
      // 手のひらをこめかみの横に置き、指を頭の丸みに沿わせる。ひじは肩より外で少し下に向ける。
      const target = at.clone().addScaledVector(out, radius * 0.98)
        .addScaledVector(up, this.crownToHead * 0.66).addScaledVector(front, radius * 0.12);
      if (wrist && middle) {
        const palm = wrist.getWorldPosition(new THREE.Vector3()).distanceTo(middle.getWorldPosition(new THREE.Vector3()));
        target.addScaledVector(direction, -palm * 0.6);
      }
      this.reachArm(arm, target, pole, bump.hold, 0, wrist);
      if (wrist) this.orientHand(arm, wrist, new THREE.Vector3(sign, 0, 0), direction, out, bump.hold);
      FINGER_CHAINS.forEach((chain, finger) => {
        // 親指を向かい合わせ、残りの指は軽く開いたまま、付け根から指先まで丸める。
        const bend = finger === 0 ? [0.22, 0.35, 0.28] : [0.48, 0.62, 0.36];
        chain.forEach((name, joint) => {
          const bone = this.rig.bones[`${arm}${name}`];
          if (!bone) return;
          if (joint === 0) bone.rotateY(sign * (finger === 0 ? 0.38 : (2.5 - finger) * 0.10) * bump.hold);
          bone.rotateZ(-sign * bend[joint] * bump.hold);
        });
      });
    }
  }

  reset() {
    this.model.reset?.();
    this.springs.reset();
    this.legSprings.reset();
  }

  pointTapOffset(above: number): number | null {
    // 肩の高さのままで届かない分は、つま先立ちで体を上げる。上げても届かなければ、クリックでは押さない
    const toes = this.tapTiptoe(above);
    if (toes === null) return null;
    // 腕が背中に隠れないよう横に立つ。対象が高い・低いときは、腕が届く範囲まで寄る。
    const lateralSq = this.pointReach() ** 2 - (above - toes - this.shoulder) ** 2 - POINT_DEPTH ** 2;
    if (lateralSq <= 0) return null;
    const offset = Math.min(this.height * 0.29, Math.sqrt(lateralSq) + this.height * 0.035);
    return offset >= this.height * 0.2 ? offset : null;
  }

  /**
   * クリックで above（足もとからの高さ、メートル）を押すとき、つま先立ちで体を上げる高さ（メートル）。
   * かかとをつけたままで届けば 0。つま先立ちになっても届かなければ null
   */
  private tapTiptoe(above: number): number | null {
    // 横に 0.2 × 背の高さ（pointTapOffset のいちばん近い立ち位置）離れて、腕を斜め上へ伸ばしきったときの指先の高さ
    const top = this.shoulder +
      Math.sqrt(Math.max(0, this.pointReach() ** 2 - POINT_DEPTH ** 2 - (this.height * 0.165) ** 2));
    if (above <= top) return 0;
    const need = above - top + 0.002;
    return need <= this.tiptoeRise(TAP_TIPTOE) ? need : null;
  }

  /** かかとを angle ラジアン上げて、つま先立ちになったときに体が上がる高さ（メートル） */
  private tiptoeRise(angle: number): number {
    const { toe, ankle } = soleOf(this.rig);
    return toe * Math.sin(angle) - ankle * (1 - Math.cos(angle));
  }

  /** 体を rise メートル上げるには、かかとを何ラジアン上げればよいか（TAP_TIPTOE まで） */
  private tiptoeAngle(rise: number): number {
    let lo = 0;
    let hi = TAP_TIPTOE;
    for (let i = 0; i < 20; i++) {
      const mid = (lo + hi) / 2;
      if (this.tiptoeRise(mid) < rise) lo = mid;
      else hi = mid;
    }
    return hi;
  }

  /** 立ったまま人差し指で押せる長さ（肩から人差し指の先まで）。指の骨がなければ、腕の長さから見つもる */
  private pointReach(): number {
    const chain = ["UpperArm", "LowerArm", "Hand", "IndexProximal", "IndexIntermediate", "IndexDistal"].map(
      (name) => this.rig.bones[`right${name}` as BoneName],
    );
    if (chain.some((bone) => !bone)) return this.armLength * 0.94;
    const at = chain.map((bone) => bone!.getWorldPosition(new THREE.Vector3()));
    let length = at[4]!.distanceTo(at[5]!) * 0.8; // 最後の節の先（indexTip と同じ見つもり）
    for (let i = 1; i < at.length; i++) length += at[i - 1]!.distanceTo(at[i]!);
    return length * POINT_REACH;
  }

  /**
   * 右手の指先がいまある場所。前腕は T ポーズで -x（体の右）を向いている。ひじからその向きへ、腕の長さから上腕を引いた分だけ先を指先とする
   * （モデルを拡大・縮小していても合うよう、骨の中の長さではなく、置いたあとの長さで測る）
   */
  fingertip(side = this.tappingHand ?? "right"): THREE.Vector3 | null {
    if (this.tappingHand === side) {
      const indexTip = this.indexTip(side);
      if (indexTip) return indexTip;
    }
    const arm = this.rig.bones[`${side}LowerArm`];
    const upper = this.rig.bones[`${side}UpperArm`];
    if (!arm || !upper) return null;
    arm.updateWorldMatrix(true, false);
    const elbow = arm.getWorldPosition(new THREE.Vector3());
    const shoulder = upper.getWorldPosition(new THREE.Vector3());
    const along = arm.localToWorld(new THREE.Vector3(side === "left" ? 1 : -1, 0, 0)).sub(elbow).normalize();
    return elbow.addScaledVector(along, Math.max(0, this.armLength - elbow.distanceTo(shoulder)));
  }

  cueWrist(): THREE.Vector3 | null {
    const wrist = this.rig.bones.rightHand?.getWorldPosition(new THREE.Vector3()) ?? this.fingertip();
    return wrist ? (this.object.parent ?? this.object).worldToLocal(wrist) : null;
  }

  private poseCue(cue: CuePose, up: number) {
    const board = cueBoardLayout(this.height, cue);
    const reach = cueEase(cue.progress, CUE_REACH_START, CUE_PICKUP);
    if (reach <= 0) return;
    const rightGrip = cueGrip(board, -1, cue);
    const leftGrip = cueGrip(board, 1, cue);
    const center = new THREE.Vector3(board.x, board.y, board.z);
    this.fitCueToHands(center, leftGrip.offset, rightGrip.offset);
    // 両手を縁に伸ばし、板は右手を基準にして運ぶ。
    const outside = Math.sin(Math.PI * reach) * this.height * 0.11;
    const target = center.clone().add(rightGrip.offset);
    target.x -= outside;
    this.reachCueWrist("right", target, new THREE.Vector3(-0.9, -1, -0.2), reach, up, rightGrip.inward);

    const right = reach === 1 ? this.cueWrist() : target;
    if (right) {
      const left = right.sub(rightGrip.offset).add(leftGrip.offset);
      left.x += 2 * outside;
      this.reachCueWrist("left", left, new THREE.Vector3(0.7, -1, -0.2), reach, up, leftGrip.inward);
    }
  }

  /** 板を少し引き寄せ、両方の腕が同時に届く位置に置く。 */
  private fitCueToHands(center: THREE.Vector3, leftOffset: THREE.Vector3, rightOffset: THREE.Vector3) {
    const { bones } = this.rig;
    const root = this.object.parent ?? this.object;
    const limits: { center: THREE.Vector3; radius: number }[] = [];
    for (const [side, offset] of [["left", leftOffset], ["right", rightOffset]] as const) {
      const upper = bones[`${side}UpperArm`];
      const lower = bones[`${side}LowerArm`];
      const hand = bones[`${side}Hand`];
      if (!upper || !lower || !hand) return;
      const shoulder = root.worldToLocal(upper.getWorldPosition(new THREE.Vector3()));
      const elbow = root.worldToLocal(lower.getWorldPosition(new THREE.Vector3()));
      const wrist = root.worldToLocal(hand.getWorldPosition(new THREE.Vector3()));
      const radius = shoulder.distanceTo(elbow) + elbow.distanceTo(wrist) - 0.008;
      if (radius <= 0) return;
      limits.push({ center: shoulder.sub(offset), radius });
    }
    const delta = new THREE.Vector3();
    for (let i = 0; i < 12; i++) {
      let adjusted = false;
      for (const limit of limits) {
        delta.subVectors(center, limit.center);
        if (delta.lengthSq() <= limit.radius ** 2) continue;
        center.copy(limit.center).add(delta.setLength(limit.radius));
        adjusted = true;
      }
      if (!adjusted) break;
    }
  }

  private reachCueWrist(arm: "left" | "right", target: THREE.Vector3, pole: THREE.Vector3, weight: number, up: number, inward: THREE.Vector3) {
    const { bones } = this.rig;
    const upper = bones[`${arm}UpperArm`];
    const lower = bones[`${arm}LowerArm`];
    const hand = bones[`${arm}Hand`];
    if (!upper || !lower || !hand) {
      this.reachArm(arm, target.clone().add(new THREE.Vector3(0, up, 0)), pole, weight, up);
      return;
    }

    const root = this.object.parent ?? this.object;
    const shoulder = upper.getWorldPosition(new THREE.Vector3());
    const elbow = lower.getWorldPosition(new THREE.Vector3());
    const wrist = hand.getWorldPosition(new THREE.Vector3());
    const targetWorld = root.localToWorld(target.clone());
    const upperLength = shoulder.distanceTo(elbow);
    const lowerLength = elbow.distanceTo(wrist);
    if (upperLength < 1e-4 || lowerLength < 1e-4) return;

    const direction = targetWorld.clone().sub(shoulder);
    const distance = clamp(direction.length(), Math.abs(upperLength - lowerLength) + 1e-4, upperLength + lowerLength - 1e-4);
    direction.normalize();
    pole.applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
    pole.addScaledVector(direction, -pole.dot(direction)).normalize();
    const along = (upperLength ** 2 - lowerLength ** 2 + distance ** 2) / (2 * distance);
    const out = Math.sqrt(Math.max(0, upperLength ** 2 - along ** 2));
    const elbowTarget = shoulder.clone().addScaledVector(direction, along).addScaledVector(pole, out);
    const wristTarget = shoulder.clone().addScaledVector(direction, distance);

    this.rotateCueJoint(upper, elbow.sub(shoulder), elbowTarget.sub(shoulder), weight);
    lower.getWorldPosition(elbow);
    hand.getWorldPosition(wrist);
    this.rotateCueJoint(lower, wrist.sub(elbow), wristTarget.sub(elbow), weight);

    // 指を板の内側へ向け、縁に手をかける。
    const side = arm === "left" ? 1 : -1;
    const handWorld = hand.getWorldQuaternion(new THREE.Quaternion());
    const fingers = new THREE.Vector3(side, 0, 0).applyQuaternion(handWorld);
    inward.applyQuaternion(root.getWorldQuaternion(new THREE.Quaternion()));
    this.rotateCueJoint(hand, fingers, inward, weight);
  }

  private rotateCueJoint(joint: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3, weight: number) {
    if (!joint.parent || from.lengthSq() < 1e-8 || to.lengthSq() < 1e-8) return;
    const swing = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
    const world = swing.multiply(joint.getWorldQuaternion(new THREE.Quaternion()));
    const parent = joint.parent.getWorldQuaternion(new THREE.Quaternion());
    joint.quaternion.slerp(parent.invert().multiply(world), weight);
  }

  typingTip(side: "left" | "right") {
    const tip = this.rig.bones[`${side}MiddleDistal`];
    return tip?.getWorldPosition(new THREE.Vector3()) ?? this.fingertip(side);
  }

  /**
   * ani_たたんでしまう の紙を置く。両手の真ん中（手首の少し上・前）で持ち、ポーチへは右手で入れる。
   * 手もとまで飛んでくるあいだは pocket-view.ts が描くので、ここでは手に届いてから出す
   */
  private placeCard() {
    const card = this.cardState;
    const { rightHand, leftHand } = this.rig.bones;
    const none = new THREE.Vector3();
    if (!card || !rightHand || !leftHand) {
      this.card.place(null, "", none, none, none, new THREE.Vector2(1, 1));
      return;
    }
    this.object.updateWorldMatrix(true, false);
    const right = this.object.worldToLocal(rightHand.getWorldPosition(new THREE.Vector3()));
    const hold = this.holdLocal();
    // 紙に触れている手の指先。ポーチへ運ぶあいだは右手だけ
    const sides = card.toRight > 0.3 ? (["right"] as const) : (["right", "left"] as const);
    const tips = sides.flatMap((side) =>
      ["ThumbDistal", "IndexDistal", "MiddleDistal", "RingDistal", "LittleDistal"].flatMap((name) => {
        const bone = this.rig.bones[`${side}${name}` as BoneName];
        return bone ? [this.object.worldToLocal(bone.getWorldPosition(new THREE.Vector3()))] : [];
      }),
    );
    this.card.place(card, this.cardTitle, hold, right.add(new THREE.Vector3(0, 0.02, 0.04)), hold, new THREE.Vector2(1, 1), tips);
  }

  /** 両手首の真ん中から少し上・前（体の中の座標）。手首の骨がなければ null */
  private holdLocal(): THREE.Vector3 {
    const { rightHand, leftHand } = this.rig.bones;
    if (!rightHand || !leftHand) return new THREE.Vector3(0, this.handHeight, CARD_FRONT);
    this.object.updateWorldMatrix(true, false);
    const right = this.object.worldToLocal(rightHand.getWorldPosition(new THREE.Vector3()));
    const left = this.object.worldToLocal(leftHand.getWorldPosition(new THREE.Vector3()));
    return right.add(left).multiplyScalar(0.5).add(new THREE.Vector3(0, CARD_UP, CARD_FRONT));
  }

  holdSpot(): THREE.Vector3 | null {
    return this.object.localToWorld(this.holdLocal());
  }

  pouchSpot(): THREE.Vector3 | null {
    const leg = this.rig.bones.rightUpperLeg;
    if (!leg) return null;
    this.object.updateWorldMatrix(true, false);
    const at = this.object.worldToLocal(leg.getWorldPosition(new THREE.Vector3())).add(POUCH_AT);
    return this.object.localToWorld(at);
  }

  /** いまの体の向き（ラジアン。0 が正面、プラスで画面の右） */
  get facing(): number {
    return this.yaw;
  }

  /** 立つ向きを置き直す（出てきたときの向き。360° のどの向きでもよい） */
  setFacing(yaw: number) {
    this.yaw = this.restYaw = this.restTarget = this.stopYaw = this.walkFrom = this.turnFrom = this.turnWant = yaw;
    this.scrollFrom = this.lowFrom = yaw;
    this.gait.reset();
    this.clipFeet.reset();
  }

  dispose() {
    this.phone.dispose();
    this.card.dispose();
    this.model.dispose();
  }

  /**
   * 進む向きへ向いたときの体の向き（歩き出す前の向き walkFrom に、いちばん近い値）。
   * ほぼ真後ろへ向き直るときは、右回りと左回りのどちらにもなる（either が true のとき。使う人のほうを通って回るとは決めない）
   */
  private walkAim(either: boolean): number {
    // 歩いている途中で行き先が変わったときは、いまの体の向きから測る
    const from = this.walkWeight === 0 ? this.walkFrom : this.yaw;
    let turn = wrap(this.walkDir * WALK_TURN - from);
    if (either && Math.PI - Math.abs(turn) < ABOUT_FACE && Math.random() < 0.5) turn -= Math.sign(turn) * Math.PI * 2;
    return from + turn;
  }

  /**
   * 歩く動き：歩いている度合いと進む向きを決め、腕の振り・腰のひねり・前への傾きを足す。
   * 足の運びは gait が決める（脚の骨がそろっていない体は、歩く速さに合わせて walkPose で脚を振る）
   */
  private updateWalk(dt: number, m: Motion) {
    const pose = this.pose_;
    this.walkLean.shift = this.walkLean.slide = 0;
    const moved = m.stride;
    const speed = dt > 0 ? Math.abs(moved) / dt / PX_PER_METER : 0; // メートル/秒
    const hint = m.walk ?? null;
    if (hint) {
      const last = this.walkLeft;
      // 着く直前は、残りの距離が 0 になったり、丸めの誤差で符号が変わったりする。それは新しい行き先としない
      // （新しい行き先とすると、止まったあとに歩き出す前の向きへ戻ってしまう）
      const arriving = last !== null && Math.abs(hint.left) < WALK_SAME;
      if (last === null || (!arriving && (Math.sign(last) !== Math.sign(hint.left) || Math.abs(hint.left) > Math.abs(last) + 4))) {
        // 新しい行き先：近ければ向きを変えずに足を運び（横へ・後ろへ）、遠いか、もう進む向きを向いていれば、進む向きへ向いて歩く
        this.walkDir = Math.sign(hint.left) || this.walkDir;
        if (this.walkWeight === 0) this.walkFrom = this.restYaw;
        const along = Math.sin(this.walkFrom) * this.walkDir;
        this.walkFace = (hint.face ?? (along > SIDESTEP_ALONG || Math.abs(hint.left) / PX_PER_METER >= SIDESTEP)) ? 1 : 0;
        this.stopYaw = this.walkFace ? this.walkAim(true) : this.walkFrom;
        this.restPending = true;
      }
    } else if (Math.abs(moved) > 0.01) {
      // 行き先を決めずに動いている（マウスを追いかける、など）：進む向きへ向いて歩く
      if (this.walkWeight === 0) this.walkFrom = this.restYaw;
      this.walkDir = Math.sign(moved);
      this.walkFace = 1;
      this.stopYaw = this.walkAim(false);
      this.restPending = true;
    }
    this.walkLeft = hint ? hint.left : null;
    // 行き先が分かっているときは、動き出す前から進む向きへ向きはじめる
    this.walkOn = hint ? hint.eta > WALK_ARRIVE : speed > 0.15;
    const starting = this.walkWeight === 0;
    this.walkWeight = clamp(this.walkWeight + (this.walkOn ? dt / WALK_IN : -dt / WALK_OUT), 0, 1);
    // 向きを変えるときは、目と首が先に向く（行き先を見てから、体を向けて歩き出す）
    const ahead = this.turnWant - this.yaw;
    const lead = clamp(Math.abs(ahead) > Math.PI * 1.5 ? wrap(ahead) : ahead, -0.8, 0.8);
    if (this.walkWeight > 0 && !m.look && Math.abs(lead) > 0.02) {
      this.aimYaw += lead * 0.65;
      this.eyeX = clamp((lead * 0.8) / EYE_YAW, -1, 1);
    }
    // ani_歩く は、撮った歩き（walk-clip）で脚も腕も動かす。足の運びは進んだ距離で進める
    let clip = this.walkFace === 1 ? walkClip(this.ownWalk) : null;
    if (this.walkWeight === 0 && !this.walkOn) this.walkCut = false;
    // 着いたあとは、最後の足がそろうまで、gait の腕の振りを残す
    if (this.walkWeight === 0) {
      this.clipIn = 1;
      if (this.gait.stepping < 0.002) this.turnStart = false;
    }
    // 歩き出しは、足を 1 歩ずつ置く gait で歩く（周期のまま始めると、体が先に進み、足があとから大きくなる。向きを変えると、足が床をすべる）。
    // 腕と上半身は、はじめの 1 歩から計算した歩き（clip）の形にする。
    // 進む向きを向いたあと、足が着いたところで、脚も周期へ引き継ぐ。その前に着くなら、最後まで gait で歩く
    const own = clip;
    if (clip && this.gait.available && clipPhase(clip, 0) !== null) {
      const turnLeft = Math.abs(this.stopYaw - this.yaw);
      if (starting && this.walkWeight > 0) {
        // 歩いている途中で折り返すときの踏みかえは、Actor（つなぎの動き）が決める
        this.turnStart = !this.walkCut;
        this.aboutFace = turnLeft > ABOUT_ARMS;
        this.walkCut = false;
      }
      const landed = this.gait.landed;
      // 着いた足に、周期の進みを合わせる
      const phase = clipPhase(clip, landed / 2)!;
      if (this.turnStart && landed >= 0 && turnLeft < TURN_FACED && speed > TURN_SPEED && this.gait.spread > STEP_OPEN * clipStep(clip, this.rig) &&
        this.stepsFit(phase / Math.PI, hint ? Math.abs(hint.left) / PX_PER_METER / clipStep(clip, this.rig) : null)) {
        this.turnStart = false;
        this.clipIn = 0;
        this.stepPhase = phase;
        this.upperFrom = { k: this.stepUpper, phase: wrap(this.upperAt.phase - phase) };
        this.clipFeet.take(this.gait.put, this.gait.sunk);
        this.gait.reset();
      }
      if (this.turnStart) clip = null;
    }
    this.clipWalk = !!clip && this.walkWeight > 0;
    if (!this.gait.available || clip) {
      if (this.walkWeight === 0) {
        this.stepPhase = 0;
        return;
      }
      // 1歩進むごとに、足の運びを π 進める。止まりかけたら、足をそろえる位置へ
      if (speed > 0.15) {
        const step = clip ? clipStep(clip, this.rig) : STEP;
        // 行き先が分かっているときは、着いたところでちょうど足がそろうよう、残りの歩幅を少しずつ伸び縮みさせる
        const steps = clip?.contact && hint ? Math.abs(hint.left) / PX_PER_METER / step : 0;
        const done = this.stepPhase / Math.PI;
        const fit = steps > 0.2 ? clamp((Math.max(Math.floor(done) + 1, Math.round(done + steps)) - done) / steps, 1 - STEP_FIT, 1 + STEP_FIT) : 1;
        this.stepPhase += ((Math.PI * speed * dt) / step) * fit;
      } else {
        const rest = Math.round(this.stepPhase / Math.PI) * Math.PI;
        this.stepPhase += (rest - this.stepPhase) * Math.min(1, dt * 10);
      }
      if (clip && this.clipIn < 1) {
        this.clipIn = Math.min(1, this.clipIn + dt / TAKE_TIME);
      }
      if (clip) {
        // gait から引き継いだところでは、上半身をのせる度合いと進みを、周期のものへなめらかに移す
        const k = THREE.MathUtils.smoothstep(this.clipIn, 0, 1);
        const { planted } = clipPose(clip, pose, this.rig, this.stepPhase, this.walkWeight, 0);
        const body = clipPose(clip, pose, this.rig, this.stepPhase + this.upperFrom.phase * (1 - k), 0, this.walkWeight * (this.upperFrom.k + (1 - this.upperFrom.k) * k));
        this.upperIn.reset();
        this.stepUpper = 0;
        this.clipMove = { ...body, drop: body.drop * k, planted };
      }
      this.drop += clip ? this.clipMove.drop : walkPose(pose, this.stepPhase, this.walkWeight);
      return;
    }
    const g = this.gait;
    const w = g.stepping * this.walkFace;
    const phase = own && clipPhase(own, g.cycle);
    if (phase != null) {
      // 腕の振りは、はじめの 1 歩から出て、速さといっしょに大きくなる。止まるときは、速さといっしょに小さくなる
      const pace = THREE.MathUtils.smoothstep(g.speed / STEP_ARMS, 0, 1);
      // 後ろへ向き直るときは、足を踏みかえているあいだ、どちらの足が前か決まらないので、向き終わるころから振る
      const away = Math.abs(this.stopYaw - this.yaw);
      const faced = this.aboutFace ? 1 - THREE.MathUtils.smoothstep(away, 0.25, 0.6) : 1;
      const to = w * faced * Math.max(pace, this.walkOn ? FIRST_ARMS : 0);
      // 腕がまだ振れていなければ、進みが飛んでも見えないので、そのまま合わせる
      if (this.stepUpper < 0.02) {
        this.upperAt.cycle = g.cycle;
        this.upperAt.off.reset();
      }
      this.stepUpper = this.upperIn.update(to, UPPER_TIME, 10, dt);
      if (this.stepUpper < 0.001) return;
      const at = this.upperAt;
      const jump = wrap(2 * Math.PI * (g.cycle - at.cycle));
      if (Math.abs(jump) > PHASE_JUMP) at.off.value = wrap(at.off.value - jump);
      at.off.update(0, PHASE_TIME, 20, dt);
      at.cycle = g.cycle;
      at.phase = phase + at.off.value;
      const body = clipPose(own!, pose, this.rig, at.phase, 0, this.stepUpper);
      this.walkLean.shift += body.shift;
      this.walkLean.slide += body.slide;
      return;
    }
    if (w <= 0.001) return;
    this.poseStepArms(g.stride, Math.min(1, g.speed / 1.4), g.accel, w);
  }

  /** done 歩めまで進んだ周期から、残りの steps 歩で着くとき、残りが少なすぎず、歩幅を少し変えるだけで足がそろうか（行き先を決めていなければ steps は null） */
  private stepsFit(done: number, steps: number | null): boolean {
    if (steps === null) return true;
    return steps > 2.5 && Math.abs((Math.round(done + steps) - done) / steps - 1) <= STEP_CLOSE;
  }

  /** 歩き出すとき、体の向きを、床に残っている足からねじれすぎないところまでにとどめる（足を踏みかえてから、残りを回る） */
  private twistRoom(by: number, dt: number): number {
    if (!this.turnStart || !this.walkOn) {
      this.twistOpen = 1;
      return by;
    }
    let room = Infinity;
    for (const yaw of this.gait.plantedYaws) room = Math.min(room, TWIST_MAX - Math.sign(by) * (this.yaw - yaw));
    // 足を上げてねじれが解けたとき、急に回り出さない
    this.twistOpen = Math.min(THREE.MathUtils.clamp(room / TWIST_EASE, 0, 1), this.twistOpen + dt * TWIST_RATE);
    return by * this.twistOpen;
  }

  /** gait で歩くときの、腕の振り・腰のひねり・前への傾き。s は左足が右足より前にある度合い（腕は脚と逆に振る）、n は形の度合い */
  private poseStepArms(s: number, pace: number, accel: number, n: number) {
    const pose = this.pose_;
    const swing = (0.2 + 0.32 * pace) * s * n;
    addRotation(pose, "leftUpperArm", swing, 0, 0);
    addRotation(pose, "rightUpperArm", -swing, 0, 0);
    // ひじは、腕が前へ振れるときに曲がり、後ろへ振れるときに伸びる（右腕は y をプラス、左腕はマイナスに回すと前に曲がる）
    const bend = 0.16 + 0.2 * pace;
    addRotation(pose, "leftLowerArm", 0, -(bend + 0.3 * Math.max(0, -s) * pace) * n, 0);
    addRotation(pose, "rightLowerArm", 0, (bend + 0.3 * Math.max(0, s) * pace) * n, 0);
    // 骨盤は前に出した脚の側が前へ出て、胸は逆へひねる（y をプラスに回すと体の左へ向く）
    addRotation(pose, "hips", 0, -0.09 * s * n, 0);
    addRotation(pose, "spine", 0, 0.09 * s * n, 0);
    addRotation(pose, "chest", 0, 0.05 * s * n, 0);
    // 速いほど前へ傾く。速くなるときはさらに前へ、止まるときは体を起こす
    const lean = (0.075 * pace + 0.03 * clamp(accel / 2, -1, 1)) * n;
    addRotation(pose, "spine", lean, 0, 0);
    addRotation(pose, "head", -lean * 0.6, 0, 0);
  }

  /**
   * 体全体を、指先（leanPivot）を中心に傾け、腰を体の左へずらす（shift）。
   * 体の向き（y）を回したあと、画面から見た向きで傾けたいので、z を最後に回す
   */
  private applyLean() {
    const o = this.object;
    // クォータニオンで補間するとオイラー角の表現も変わるため、全軸を毎フレーム設定する。
    o.rotation.set(0, this.yaw, -this.lean, "ZYX");
    const { x, y } = this.leanPivot;
    const c = Math.cos(this.lean);
    const sn = Math.sin(this.lean);
    // 中心が動かないよう、傾けた分だけ足もとをずらす（時計回りに回すと (x, y) は (x cos + y sin, -x sin + y cos) へ行く）。
    // 体の左（+x）は、後ろを向くと画面の左になる
    o.position.set(
      x - (x * c + y * sn) + this.shift * Math.cos(this.yaw) + this.slide * Math.sin(this.yaw),
      y - (-x * sn + y * c),
      this.slide * Math.cos(this.yaw) - this.shift * Math.sin(this.yaw),
    );
  }

  /**
   * その場で向きを変えるときの足踏み。人は体だけをひねらず、足を交互に上げて少しずつ向きを変える。
   * turned はこのフレームで回った角度、still は歩いていない度合い（歩いているときは歩く足に任せる）、step は 1 歩で回る角度
   */
  private stepTurn(dt: number, turned: number, still: number, step: number) {
    const speed = dt > 0 ? Math.abs(turned) / dt : 0; // ラジアン/秒
    const target = speed > 0.6 ? still : 0;
    this.turnWeight += (target - this.turnWeight) * Math.min(1, dt * 12);
    if (this.turnWeight < 0.01) {
      this.turnWeight = 0;
      this.turnPhase = 0;
      return;
    }
    // step 回るごとに 1 歩。回り終わったら、足をそろえる位置へ
    if (target) this.turnPhase += (Math.PI * Math.abs(turned)) / step;
    else {
      const rest = Math.ceil(this.turnPhase / Math.PI) * Math.PI;
      this.turnPhase += (rest - this.turnPhase) * Math.min(1, dt * 10);
    }
    const s = Math.sin(this.turnPhase);
    const w = this.turnWeight;
    // 上げる足は、ももを少し前に上げて、ひざを曲げる（かかとが上がる）。もう片方の足で立つ
    const left = Math.max(0, s) * w;
    const right = Math.max(0, -s) * w;
    addRotation(this.pose_, "leftUpperLeg", -0.35 * left, 0, 0);
    addRotation(this.pose_, "leftLowerLeg", 0.75 * left, 0, 0);
    addRotation(this.pose_, "rightUpperLeg", -0.35 * right, 0, 0);
    addRotation(this.pose_, "rightLowerLeg", 0.75 * right, 0, 0);
    // 足を上げるたびに、体が少し上下する
    this.drop += 0.015 * Math.abs(s) * w;
  }

  /** つかまれているときのポーズ：両腕を上げ、足をぶらさげ、動かした向きと逆に体がゆれる */
  private poseHeld(m: Motion) {
    if (m.held < 0.01) return;
    const k = THREE.MathUtils.smoothstep(m.held, 0, 1);
    addRotation(this.pose_, "rightUpperArm", 0, 0, -1.5 * k);
    addRotation(this.pose_, "leftUpperArm", 0, 0, 1.5 * k);
    bendLegs(this.pose_, this.rig, 0.3 * k); // 宙に浮いているので、腰は下げない
    const speed = m.dt > 0 ? m.moved / m.dt / PX_PER_METER : 0;
    // ゆれるのは画面に沿った向き（動かされた向き）。体はどの向きを向いていてもよいので、体から見た軸に直す
    const sway = clamp(-speed * 0.08, -0.4, 0.4) * k;
    const facing = this.yaw + m.spin;
    addRotation(this.pose_, "hips", -sway * Math.sin(facing), 0, sway * Math.cos(facing));
  }

  /** はねる：かがみと着地はひざで受けとめ、宙ではひざの力が抜けて、つま先が下がる。腕は体に遅れて、ふわっと外へ浮く */
  private poseHop(m: Motion) {
    const h = m.hopShape;
    if (!h) return;
    // 腰かけているときは、脚はふちから下ろしたまま、腕だけ浮く
    if (!m.sit) this.drop += bendLegs(this.pose_, this.rig, h.bend, true);
    if (h.air > 0 && !m.sit) {
      // 片ひざを少し多めに曲げる（両脚がそろったままだと、棒のように見える）
      for (const [side, more] of [["right", 1], ["left", 0.6]] as const) {
        addRotation(this.pose_, `${side}UpperLeg`, -0.22 * more * h.air, 0, 0);
        addRotation(this.pose_, `${side}LowerLeg`, 0.5 * more * h.air, 0, 0);
        addRotation(this.pose_, `${side}Foot`, 0.3 * h.air, 0, 0);
      }
    }
    addRotation(this.pose_, "spine", -0.05 * h.air, 0, 0);
    for (const [side, more] of [["right", 1], ["left", 0.85]] as const) {
      const sign = side === "right" ? 1 : -1;
      addRotation(this.pose_, `${side}UpperArm`, 0, 0, -sign * 0.42 * more * h.arms);
      addRotation(this.pose_, `${side}LowerArm`, 0, sign * 0.35 * more * h.arms, 0);
    }
  }

  /** ジャンプ：かがんで腕を後ろに引く → 跳んで腕を上げ、少しひざをたたむ → 着地してひざで受けとめる */
  private poseJump(m: Motion) {
    const j = m.jump;
    if (!j) return;
    if (j.mocap) {
      this.drop += poseMocapJump(this.pose_, j);
      return;
    }
    let bend: number;
    let arms = 0; // 腕を上げる度合い（0〜1）
    let grounded = true; // 足が床についているか（ついていれば、ひざを曲げた分だけ腰を下げる）
    let ground = 0; // 跳びはじめに、まだ床をけっている度合い（腰を下げる分のうち、残す割合）
    if (j.phase === "crouch") {
      // 腰かけたところから跳ぶときは、腕はふちを押している（poseSit）
      // 床をける前にひざと腕を返し始め、足が離れても同じ振りを続ける
      const load = j.seated ? j.k : Math.sin(j.k * Math.PI * JUMP_TAKEOFF) ** 2;
      bend = 0.55 * load;
      if (!j.seated) {
        addRotation(this.pose_, "rightUpperArm", 0.6 * load, 0, 0);
        addRotation(this.pose_, "leftUpperArm", 0.6 * load, 0, 0);
      }
    } else if (j.phase === "air") {
      // 跳びはじめは、かがんだ形からひざと腕を伸ばしながら床をける（1 フレームで形が変わらないように）
      const release = Math.min(1, j.k / JUMP_PUSH);
      const push = j.seated ? 0 : Math.sin(Math.PI * THREE.MathUtils.lerp(JUMP_TAKEOFF, 1, release)) ** 2;
      // 腰かけたところからは、脚を伸ばしながら降りる
      const peakBend = j.seated ? 0.12 : j.opening ? 0.85 : 0.35;
      const wave = Math.sin(j.k * Math.PI);
      const ready = j.onward ? 0 : JUMP_READY; // 着いたコマで次の動きへ移るときは、まっすぐな脚で渡す
      bend = THREE.MathUtils.lerp(peakBend * wave + ready * THREE.MathUtils.smoothstep(j.k, 0.6, 1), 0.55, push);
      arms = j.seated ? 0.35 * wave : wave ** 2;
      if (j.seated) {
        // 落ちるあいだ、力を抜いて片ひざを多めに曲げ、つま先を下げる（両脚がそろってまっすぐだと、硬く見える）
        for (const [leg, thigh, shin] of [["left", 0.38, 0.7], ["right", 0.08, 0.32]] as const) {
          addRotation(this.pose_, `${leg}UpperLeg`, -thigh * wave, 0, 0);
          addRotation(this.pose_, `${leg}LowerLeg`, shin * wave, 0, 0);
          addRotation(this.pose_, `${leg}Foot`, 0.3 * wave, 0, 0);
        }
      }
      addRotation(this.pose_, "rightUpperArm", 0.6 * push, 0, 0);
      addRotation(this.pose_, "leftUpperArm", 0.6 * push, 0, 0);
      grounded = false;
      // 着く手前でゆるめたひざの分は、足が床へ届くように腰を下げておく
      ground = (j.seated ? 0 : 1 - THREE.MathUtils.smoothstep(release, 0, 1)) + THREE.MathUtils.smoothstep(j.k, 0.6, 1);
    } else {
      // 着地：伸びた足で床につき、すぐにひざで受けとめて、ゆっくり立つ
      const c = JUMP_CATCH;
      const catching = THREE.MathUtils.smoothstep(j.k, 0, c);
      bend = j.k < c ? JUMP_READY + (0.5 - JUMP_READY) * catching : 0.5 * (1 - THREE.MathUtils.smoothstep(j.k, c, 1));
    }
    if (j.opening) {
      let elbow: number;
      if (j.phase === "crouch") elbow = 0.75 * THREE.MathUtils.smoothstep(j.k, 0, 1);
      else if (j.phase === "air") elbow = 0.75 + 0.65 * arms;
      else elbow = 0.75 * (1 - THREE.MathUtils.smoothstep(j.k, 0, 1));
      addRotation(this.pose_, "rightLowerArm", 0, elbow, 0);
      addRotation(this.pose_, "leftLowerArm", 0, -elbow, 0);
      arms *= 0.55;
    }
    addRotation(this.pose_, "rightUpperArm", 0, 0, -2.2 * arms);
    addRotation(this.pose_, "leftUpperArm", 0, 0, 2.2 * arms);
    const drop = bendLegs(this.pose_, this.rig, bend);
    if (grounded) this.drop += drop;
    else this.drop += drop * ground;
  }

  /**
   * 後ろを向いてジャンプで押す（Motion.leap）。人の動きをまねる：
   * - stretch：右腕（後ろを向くと画面の右の肩）を、地面に対してまっすぐ上へ伸ばす。右肩が上がり、上半身は反対の左へ曲がる（poseSide）。
   *   その形でこらえながら、つま先立ちを 2〜3 回すばやくくり返す。届かないので、体をまっすぐに戻して腕を引っ込める →
   *   ひざを曲げてかがむ → 床をける → 跳び上がりながら腕を真上へ伸ばしきり、上半身も左へ傾けていって、伸びきった腕で頂点で押す → ひざを大きめに曲げて受けとめる
   * - leap：最初から腕を引っ込めて深くかがみ、大きく跳ぶ（かがんでからは stretch と同じ流れ）
   * 跳ぶあいだ、左腕はひじを曲げて前腕を左前へ向け（手首もほんの少し左前）、脚は内またにする（女の子らしく）。
   * 腕は、腕を真下に下ろしてから x で前へ振り上げる角度（θ。0 が真下、π が真上）で動かす（スクロールと同じ）。
   * 後ろを向いている度合い（0〜1）を返す
   */
  private poseLeap(m: Motion): number {
    const l = m.leap;
    this.leapHand = 0;
    this.lean = 0;
    this.shift = 0;
    if (!l) return 0;
    const pose = this.pose_;
    const L = this.armLength;
    const ease = (t: number) => t * t * (3 - 2 * t);
    // 腕は、体が後ろを向ききってから上げる（スクロールと同じ）。
    // はじめから後ろ寄りに立っていたときは、向きを変える動きの前半をかけて上げる（体の向きだけで決めると、腕がいきなり上がる）
    const turned = l.phase === "turn" ? ease(l.k) : l.phase === "turnBack" ? 1 - ease(l.k) : 1;
    const arms = ease(clamp((Math.abs(wrap(this.yaw)) / SCROLL_TURN - 0.6) / 0.38, 0, 1)) * ease(clamp(turned / 0.5, 0, 1));
    let press = 0; // 押す腕（右腕）の角度 θ
    let other = 0; // もう片方の腕（左腕）の角度 θ
    let otherOut = 0.25; // 左腕を横に開く角度（わきを少しあける）
    let otherCurl = GIRL_ELBOW; // 左ひじを曲げる角度
    let otherAim = GIRL_OUT; // 曲げた左の前腕を、真正面から外（左）へ向ける角度
    let bend = 0; // ひざを曲げる度合い
    let loose = 0; // そのうち、床を離れる前後と着く前にゆるめておく分
    let knock = 0.6; // 内またの度合い
    let air = false;
    let side = 0; // 片腕を高いところへ伸ばす体の形（poseSide）の度合い
    let knee = 0.65; // そのとき、右ひざを曲げる度合い
    let out = 0; // 押す腕を、poseSide の分よりさらに横へ開く
    let toes = 0; // つま先立ち（足首を伸ばす角度）
    let curl = -1; // 右ひじを前へ曲げる角度（マイナスなら、腕の角度に合わせて少しだけ曲げる）
    let curlAim = 0; // 曲げた右の前腕を、真正面から外（右）へ向ける角度
    let fold = 0; // 上げた右腕のひじを、頭のほうへたたむ角度（後ろから見て、ひじが横に張り出す）
    let spine = 0; // そる（マイナス）
    let back = 1;
    const deep = l.style === "leap" ? 0.9 : 0.65; // 跳ぶ前にかがむ深さ
    /**
     * 押す腕を、伸ばしきった形（c = 0）から引っ込めた形（c = 1）まで動かす。跳び上がりながら伸ばすときも、背伸びをやめて引っ込めるときも同じ道を通る：
     * 伸ばしきる手前では、ひじを横へ張って頭のほうへたたみ、下ろすにつれて、前への曲げに替える。上げ下ろしの途中の腕は、体の外を通る（後ろから見える）。
     * 引っ込めた形は左腕と同じ：わきを少しあけてひじを曲げ、前腕を体の右前へ向ける。up は伸ばしきったときの腕の角度
     */
    const coil = (c: number, up: number, lower = ease(clamp((c - 0.4) / 0.6, 0, 1)), span = 0.3) => {
      // lower は、上腕を下ろす度合い
      const swap = ease(clamp((1 - c) / span, 0, 1)); // 0 = 前への曲げ、1 = 頭のほうへたたむ曲げ
      const bentK = 1 - ease(1 - c); // ひじを曲げる度合い
      press = up + (SWING_AT_TAKEOFF - up) * lower;
      curl = ELBOW_BENT * bentK * (1 - swap);
      curlAim = GIRL_OUT;
      fold = ELBOW_BENT * bentK * swap;
      out = 0.6 * (fold / ELBOW_BENT) + 0.5 * Math.sin(Math.PI * lower) ** 2 + ELBOW_OUT * lower;
    };
    switch (l.phase) {
      case "turn":
        back = ease(l.k);
        break;
      case "reach": {
        // 手を前へ出してから、まっすぐ上へ伸ばしていく。伸ばすにつれて、右肩が上がり、上半身が左へ曲がる。
        // 上げる途中の腕は、体の外を通る（後ろから見える）
        const e = ease(l.k);
        press = REACH_UP * e;
        side = 0.85 * ease(clamp((l.k - 0.2) / 0.8, 0, 1));
        out = 0.3 * Math.sin(Math.PI * e);
        otherOut = 0.25 + 0.1 * e;
        spine = -0.05 * e;
        break;
      }
      case "tiptoe":
        // いちばん伸びた形でこらえる。つま先立ちのたびに、肩ごともうひと伸びする。左腕は少し開いてバランスをとる
        press = REACH_UP + (Math.PI - REACH_UP) * l.pop;
        side = 0.85 + 0.15 * l.pop;
        otherOut = 0.35 + 0.12 * l.pop;
        otherCurl = GIRL_ELBOW + 0.15 * l.pop;
        toes = 0.5 * l.pop;
        spine = -0.05 - 0.04 * l.pop;
        break;
      case "giveup": {
        // 届かない。体をまっすぐに戻して、伸ばした腕を引っ込める（ひじを曲げて、手を胸の前まで下ろす）。目は押す場所を見たまま
        const e = ease(l.k);
        side = 0.85 * (1 - ease(Math.min(1, l.k / 0.6)));
        coil(e, REACH_UP);
        press += (RETRACT_ARM - SWING_AT_TAKEOFF) * ease(clamp((e - 0.4) / 0.6, 0, 1));
        otherOut = 0.35 - 0.1 * e;
        spine = -0.05 * (1 - e);
        break;
      }
      case "crouch": {
        // ひざを曲げてかがむ。腕は引っ込めたまま、ひじを少し後ろへ引く（はずみをつける）。ひざは寄せる
        const e = ease(l.k);
        const from = l.style === "stretch" ? RETRACT_ARM : 0;
        bend = deep * e;
        press = from + (ELBOW_BACK - from) * e;
        curl = l.style === "stretch" ? ELBOW_BENT : ELBOW_BENT * e;
        curlAim = GIRL_OUT;
        out = l.style === "stretch" ? ELBOW_OUT : ELBOW_OUT * e;
        other = ELBOW_BACK * e;
        otherCurl = GIRL_ELBOW + 0.35 * e;
        otherOut = 0.25 - 0.1 * e;
        knock = 0.6 + 0.4 * e;
        break;
      }
      case "push": {
        // 曲げたひざを一気に伸ばして床をける（だんだん速く）。腕はひじを曲げたまま、前へ振り出す。最後につま先で押す
        const k = l.k;
        bend = deep - (deep - LEAP_READY) * (0.5 * k * k + 0.5 * ease(k));
        press = ELBOW_BACK + (SWING_AT_TAKEOFF - ELBOW_BACK) * k * k;
        curl = ELBOW_BENT;
        curlAim = GIRL_OUT;
        out = ELBOW_OUT;
        other = ELBOW_BACK + (0.15 - ELBOW_BACK) * ease(k);
        otherCurl = GIRL_ELBOW + 0.35;
        otherOut = 0.15 + 0.1 * k * k;
        knock = 1;
        toes = 0.5 * ease(k);
        break;
      }
      case "air": {
        // u：0（跳んだ）〜 0.5（いちばん上）〜 1（着地）
        const u = l.k;
        air = true;
        // ひざは伸びて床を離れる。空中では少したたみ、落ちながら着地に向けて伸ばす
        // 床を離れるときと着くときは、ひざを少しゆるめておく（伸びきった脚で着くと、着いた瞬間にひざがかくんと曲がる）
        loose = LEAP_READY * (1 - ease(Math.min(1, u / 0.3)) + ease(clamp((u - 0.6) / 0.4, 0, 1)));
        bend = 0.12 * Math.sin(Math.PI * u) + loose;
        knock = 1 - 0.2 * Math.sin(Math.PI * u);
        // 上がりながら、腕を伸ばしていき、上半身も左へ傾けていく。いちばん上で、背伸びと同じ「いちばん高く手が届く形」になる：
        // 右腕はまっすぐ上、右肩が上がり、上半身は左へ曲がる。体全体も少し左へ傾き、右手の指先がいちばん上、左足がいちばん下になる。
        // 左脚は伸ばし、右脚はひざから下を後ろへはね上げる
        const top = ease(Math.sin(Math.PI * clamp((u - 0.1) / 0.8, 0, 1)));
        side = top;
        knee = 1;
        this.lean = -LEAN * top * arms;
        this.leanPivot.copy(this.leapTip);
        // 押す腕：跳び上がりながら、引っ込めた形から一気に伸ばす。いちばん上の手前で真上へ伸びきり、押す前後は伸びきったまま保つ。
        // 落ちはじめてから下ろし、また少し曲げる。押す場所の高さは跳ぶ高さで合わせるので、腕はいつも真上へ伸ばす
        if (u < ARM_HELD) {
          // 床をけった勢いのまま振り上げ、真上で止まる（足が離れた瞬間に、腕が一度止まらないように）
          const s = Math.min(1, u / ARM_UP);
          const swing = ease(s) + (SWING_ON / (Math.PI - SWING_AT_TAKEOFF)) * s * (1 - s) ** 2;
          coil(1 - s, Math.PI, 1 - swing, 0.6);
        } else {
          const d = ease((u - ARM_HELD) / (1 - ARM_HELD));
          press = Math.PI + (2.2 - Math.PI) * d;
          curl = 0;
          fold = 0.5 * d;
          out = 0.6 * (fold / ELBOW_BENT);
        }
        // 左腕：ひじを曲げたまま、頂点へ向けて横へ開いていく（バランスをとる）。前腕は少し外へ
        other = 0.15;
        otherOut = 0.25 + 0.5 * top;
        otherCurl = GIRL_ELBOW + 0.35 * (1 - ease(Math.min(1, u / 0.3)));
        otherAim = GIRL_OUT + 0.25 * top;
        // 床をけったつま先は、空中でも伸びたまま。着地はつま先から下りる
        toes = u < 0.7 ? 0.5 : 0.5 - 0.2 * ((u - 0.7) / 0.3);
        spine = -0.1 * Math.sin(Math.PI * u);
        break;
      }
      case "land": {
        // つま先から下りて、ひざを大きめに曲げていって受けとめる（高く跳んだほど深く）→ ゆっくり立つ。ひざは寄せる。
        // 腕は少し前と横に出してバランスをとり、下ろす
        const depth = clamp(0.6 + 0.45 * l.height, 0.7, 1);
        const k = l.k;
        bend = k < 0.5 ? LEAP_READY + (depth - LEAP_READY) * ease(k / 0.5) : depth * (1 - ease((k - 0.5) / 0.5));
        knock = 1 - 0.4 * ease(clamp((k - 0.5) / 0.5, 0, 1));
        toes = 0.3 * (1 - Math.min(1, k / 0.2));
        press = 2.2 * (1 - ease(Math.min(1, k / 0.5))) + 0.35 * Math.sin(Math.PI * k);
        fold = 0.5 * (1 - ease(Math.min(1, k / 0.3)));
        out = 0.6 * (fold / ELBOW_BENT);
        other = 0.15 * (1 - ease(clamp((k - 0.6) / 0.4, 0, 1))) + 0.2 * Math.sin(Math.PI * k);
        otherOut = 0.25 + 0.25 * Math.sin(Math.PI * Math.min(1, k / 0.6));
        break;
      }
      case "turnBack":
        back = 1 - ease(l.k);
        break;
    }
    this.poseSide(pose, side * arms, air, knee);
    const down = Math.PI / 2 - ARM_DOWN; // 腕を真下にする z の量
    // 押す腕は右腕（後ろを向いたとき、画面の右の肩）
    addRotation(pose, "rightUpperArm", -press * arms, 0, (down - this.sideArmOut(side, air) - out) * arms);
    // 左腕は、上半身が左へ傾いても体に寄らないよう、傾いた分だけ開く
    addRotation(pose, "leftUpperArm", -other * arms, 0, (-down + otherOut + this.sideLean(side, air)) * arms);
    // 伸ばしきった腕は、ひじを伸ばす。曲げ伸ばしの途中は少し曲げる（右腕は y をプラス、左腕はマイナスに回すと前へ曲がる）。
    // 上げた腕のひじを頭のほうへたたむのは z（右腕はプラス）
    const bent = (curl >= 0 ? curl : 0.25 * (1 - Math.min(1, Math.abs(press) / 2.5))) * arms;
    addRotation(
      pose,
      "rightLowerArm",
      0,
      Math.atan2(Math.sin(bent) * Math.cos(curlAim), Math.cos(bent)),
      fold * arms - Math.asin(Math.sin(bent) * Math.sin(curlAim)),
    );
    // 左ひじは、前腕が体の左前（真正面から otherAim だけ外）を向くように曲げる（y で前へ、z で外へ）
    const c = otherCurl * arms;
    addRotation(
      pose,
      "leftLowerArm",
      0,
      -Math.atan2(Math.sin(c) * Math.cos(otherAim), Math.cos(c)),
      Math.asin(Math.sin(c) * Math.sin(otherAim)),
    );
    // 左の手首は、ほんの少し左前へ向ける
    addRotation(pose, "leftHand", 0, -GIRL_WRIST * 0.6 * arms, GIRL_WRIST * arms);
    const legs = bendLegs(pose, this.rig, bend, !air);
    // ゆるめたひざの分は、足が床へ届くように腰を下げておく
    this.drop += air ? legs * (loose / Math.max(bend, 1e-6)) : legs;
    this.poseKnock(pose, knock * arms);
    // 顔は、押す場所を見続ける（lookAtCursor）
    addRotation(pose, "spine", spine * arms, 0, 0);
    this.leapFootPitch = toes * arms;
    addRotation(pose, "leftFoot", this.leapFootPitch, 0, 0);
    addRotation(pose, "rightFoot", this.leapFootPitch, 0, 0);
    // つま先で床を押す分だけ、腰も上がる（足首だけ上げて、ひざが曲がらないように）。いちばん上では、跳ぶ高さだけにする
    const onToes = l.phase === "push" ? 1 : air ? 1 - ease(clamp(l.k / 0.45, 0, 1)) : 0;
    const { toe, ankle } = soleOf(this.rig);
    this.rise += onToes * (toe * Math.sin(this.leapFootPitch) - ankle * (1 - Math.cos(this.leapFootPitch)));
    // 押す腕の指先の高さ（足もとから。浮いた分を除く）
    this.leapHand = this.shoulder - L * Math.cos(press) * Math.cos(fold / 2);
    return back;
  }

  /** しゃがんで押すときの深さ（0〜1）：押す場所が低ければ深く、高めなら浅く */
  private squatDepth(above: number): number {
    const high = this.shoulder - this.armLength;
    const k = clamp((above - SQUAT_FULL_BELOW) / Math.max(0.01, high - SQUAT_FULL_BELOW), 0, 1);
    return 1 - (1 - SQUAT_SHALLOW) * k;
  }

  /** しゃがんで押すとき、前へかがむ度合い（0〜1）：押す場所が足もとに近いほど、足もとより下ほど深い */
  private squatBow(above: number): number {
    return clamp((SQUAT_BOW.from - above) / (SQUAT_BOW.from + SQUAT_BOW.depth), 0, 1);
  }

  /**
   * 低いところを押すときの、腕以外の体の形を pose に足す（しゃがむ → 腹ばい）。腕は、骨に当てたあと reachLow で決める。
   * 腰が下がる量（drop）、体を向いているほうへずらす長さ（slide）、体の向き（yaw）を返す
   */
  private lowShape(pose: Pose, l: Low, time: number): { drop: number; slide: number; yaw: number } {
    const rig = this.rig;
    const p = l.prone;
    const depth = l.kind === "squat" ? this.squatDepth(l.above) : l.kind === "drop" ? DROP_SQUAT_DEPTH : 1;
    // 脚：しゃがむときはたたみ、腹ばいになるにつれて後ろへ伸ばす
    const squat = l.squat * depth;
    const fold = squat * (1 - p);
    const legs = l.kind === "drop" ? null : squatLegs(pose, rig, SQUAT.thigh * fold, SQUAT.shin * fold);
    // 腹ばいにならなかったときの、しゃがんだ腰の下がり方（腹ばいへは、ここからなめらかに移る）
    const squatDrop =
      rig.thigh * (1 - Math.cos(SQUAT.thigh * squat)) + rig.shin * (1 - Math.cos(SQUAT.shin * squat));
    const squatBack = rig.thigh * Math.sin(SQUAT.thigh * squat) - rig.shin * Math.sin(SQUAT.shin * squat);
    // 背中を丸めて、顔は起こす。手をつくとき（edge）は、もう少し前へかがむ
    const curl = l.kind === "squat" ? 1 : 1.25;
    // 足もとのあたりを押すときは、手を出しながら前へかがむ
    const bow = l.kind === "squat" ? this.squatBow(l.above) * fold * (0.35 + 0.65 * l.reach) : 0;
    addRotation(pose, "spine", SQUAT.spine * curl * fold + SQUAT_BOW.spine * bow, 0, 0);
    addRotation(pose, "chest", SQUAT.chest * curl * fold + SQUAT_BOW.chest * bow, 0, 0);
    addRotation(pose, "head", SQUAT.head * fold + SQUAT_BOW.head * bow, 0, 0);
    let drop = legs?.drop ?? squatDrop;
    let slide = -(legs?.back ?? squatBack) - SQUAT_BOW.back * bow;
    if (p > 0) {
      // 腹ばい：腰の骨から体ごと前へ倒し、おなかを床につける。背中を少しそらし、ふちの下をのぞく。顔は使う人のほうへ少し向ける
      const lean = l.lean;
      addRotation(pose, "hips", (Math.PI / 2) * p, 0, 0);
      addRotation(pose, "spine", (PRONE.arch + PRONE.dip * 0.6 * lean) * p, 0, 0);
      addRotation(pose, "chest", (PRONE.arch + PRONE.dip * 0.4 * lean) * p, 0, 0);
      addRotation(pose, "head", (PRONE.head - 0.25 * lean) * p, -l.side * PRONE.face * p, 0);
      // とびおりる前は足を後ろに運んでから腰を下ろす
      const down = l.kind === "drop" ? p * p : p;
      drop = squatDrop * (1 - down) + (this.hipsY - PRONE.belly) * down;
      slide = -squatBack * (1 - p) + (-PRONE.back + PRONE.lean * lean) * p;
      if (l.kind !== "drop") {
        // 足の甲を床につけ、ひざから下をゆっくり交互に上げ下げする
        const sway = Math.sin(time * PRONE.swaySpeed);
        const amp = PRONE.sway * p * l.squat;
        addRotation(pose, "leftLowerLeg", amp * (1 + sway), 0, 0);
        addRotation(pose, "rightLowerLeg", amp * (1 - sway), 0, 0);
        addRotation(pose, "leftFoot", 0.6 * p, 0, 0);
        addRotation(pose, "rightFoot", 0.6 * p, 0, 0);
      }
    }
    if (l.kind === "drop") {
      // 腰の回転に引かれて足が床へ沈まないよう、先に足の行き先を決めてひざを曲げる
      const hipPitch = (Math.PI / 2) * p;
      const back = (rig.thigh + rig.shin) * p * (2 - p);
      const forward = -slide - back;
      const up = drop + this.tiptoeRise(hipPitch) + 0.025 * Math.sin(hipPitch);
      for (const side of ["left", "right"] as const) {
        moveFoot(pose, rig, side, forward, up, hipPitch, 0.05 * p);
        addRotation(pose, `${side}UpperLeg`, -hipPitch, 0, 0);
      }
    }
    // 届かない手の指先を、ぱたぱたさせる（押すほうの手首）
    if (l.flutter > 0) {
      const hand = l.side > 0 ? "rightHand" : "leftHand";
      addRotation(pose, hand, 0, 0, 0.55 * Math.sin(time * 38) * l.flutter);
    }
    // 押す場所のほうへ、まっすぐ向く（真横）。しゃがむ前の向き（lowFrom）から回り、立つときもその向きのまま。
    // 顔やひざを使う人に見せるために、正面寄りへ向き直ったりはしない
    this.lowTurn = Math.max(this.lowTurn, Math.min(1, l.squat * 1.6));
    const k = this.lowTurn;
    return { drop, slide, yaw: this.lowFrom + wrap(l.side * (Math.PI / 2) - this.lowFrom) * k };
  }

  /**
   * 低いところを押す（Motion.low）：
   * - squat：押す場所のほうを向いて、ちょこんとしゃがむ。奥の腕でひざを抱え、手前の腕の指先で、つんと押す
   * - edge：しゃがんで両手をつき、足を後ろへ出して腹ばいになる。ふちから下をのぞいて、手前の腕を押す場所へ伸ばす
   * - drop：腹ばいで一度押してから、とびおりる
   * 体の向き（ラジアン）を返す。していなければ null
   */
  private poseLow(m: Motion): number | null {
    const l = m.low;
    this.slide = 0;
    if (!l) {
      this.lowFrom = this.yaw;
      this.lowTurn = 0;
      return null;
    }
    const pose = this.pose_;
    const d = l.drop;
    if (d && d.phase !== "crouch") {
      // 宙に浮いているあいだと、着地
      const ease = (t: number) => t * t * (3 - 2 * t);
      if (d.phase === "air") {
        // 少しひざをたたみ、両腕を上げてバランスをとる。体の向きは、押した向きのまま
        const k = d.k;
        const push = 1 - ease(Math.min(1, k / 0.2));
        const shape = this.lowShape(pose, { ...l, squat: 0.5 * push }, m.time);
        this.drop += shape.drop;
        this.slide = shape.slide;
        bendLegs(pose, this.rig, (0.3 * Math.sin(Math.PI * Math.min(1, k * 1.6)) + 0.12) * (1 - push));
        const up = ease(Math.min(1, k / 0.25));
        addRotation(pose, "rightUpperArm", 0.6 * push, 0, -1.9 * up);
        addRotation(pose, "leftUpperArm", 0.6 * push, 0, 1.9 * up);
        addRotation(pose, "spine", -0.08 * up, 0, 0);
        return shape.yaw;
      }
      // 着地：ひざを大きめに曲げて受けとめ（高いところから落ちたほど深く）、ゆっくり立つ。腕は下ろす
      const k = d.k;
      const depth = clamp(0.55 + 0.25 * d.fall, 0.6, 1);
      const impact = Math.sin(Math.min(1, k / 0.35) * (Math.PI / 2));
      const bend = k < 0.35 ? 0.12 + (depth - 0.12) * impact : depth * (1 - ease((k - 0.35) / 0.65));
      this.drop += bendLegs(pose, this.rig, bend) * impact;
      const arms = 1 - ease(Math.min(1, k / 0.5));
      addRotation(pose, "rightUpperArm", 0, 0, -1.9 * arms);
      addRotation(pose, "leftUpperArm", 0, 0, 1.9 * arms);
      addRotation(pose, "spine", -0.08 * arms, 0, 0);
      return this.lowFrom + wrap(l.side * (Math.PI / 2) - this.lowFrom) * this.lowTurn;
    }
    const shape = this.lowShape(pose, l, m.time);
    if (l.kind === "drop" && l.reach > 0) {
      this.posePointingFingers(l.side > 0 ? "right" : "left", l.reach, 0);
    }
    if (d) {
      // ふちでかがむ：腕を後ろへ引いて、はずみをつける
      addRotation(pose, "rightUpperArm", 0.6 * d.k, 0, 0);
      addRotation(pose, "leftUpperArm", 0.6 * d.k, 0, 0);
    }
    this.drop += shape.drop;
    this.slide = shape.slide;
    return shape.yaw;
  }

  /**
   * 骨の場所を、足もとの真ん中を原点にした 3D の位置（メートル）で返す at と、足もとから見た体の入れ物の高さ up。
   * 骨にポーズを当てたあとに呼ぶ
   */
  private boneFinder(m: Motion) {
    const root = this.object.parent ?? this.object;
    this.object.updateWorldMatrix(true, true);
    // 足もとから見た、体の入れ物の高さ（アプリは、体を lift だけ上げ、drop だけ下げて置く）
    const up = m.lift + this.rise + m.hop - this.drop;
    const at = (name: BoneName): THREE.Vector3 | null => {
      const bone = this.rig.bones[name];
      if (!bone) return null;
      const v = root.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
      v.y += up;
      return v;
    };
    return { up, at };
  }

  /** しゃがむときの腕：両手を、ひざの前へだらんと下ろす（ひじは外へ少し張る）。骨にポーズを当てたあとに呼ぶ */
  private reachCrouch(m: Motion) {
    if (m.crouch <= 0 || m.low) return;
    const { up, at } = this.boneFinder(m);
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); // 体の正面
    for (const side of ["left", "right"] as const) {
      const knee = at(`${side}LowerLeg`);
      if (!knee) continue;
      const hand = knee.addScaledVector(front, CROUCH_HANDS.front);
      hand.y -= CROUCH_HANDS.down;
      const out = new THREE.Vector3(front.z, 0, -front.x).multiplyScalar(side === "left" ? 1 : -1); // 体の、その腕の側
      this.reachArm(side, hand, out.add(new THREE.Vector3(0, 0.6, 0)).addScaledVector(front, -0.3), m.crouch, up, undefined, 1);
    }
  }

  /** 居眠りでしゃがむときの腕：両手を、ひざの上にのせる（ひじは外へ少し張る）。骨にポーズを当てたあとに呼ぶ */
  private reachDoze(m: Motion) {
    const k = dozeHands(m);
    if (k <= 0) return;
    const { up, at } = this.boneFinder(m);
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); // 体の正面
    for (const side of ["left", "right"] as const) {
      const knee = at(`${side}LowerLeg`);
      if (!knee) continue;
      const out = new THREE.Vector3(front.z, 0, -front.x).multiplyScalar(side === "left" ? 1 : -1); // 体の、その腕の側
      const hand = knee.addScaledVector(front, DOZE_HANDS.front).addScaledVector(out, -DOZE_HANDS.in);
      hand.y += DOZE_HANDS.up;
      this.reachArm(side, hand, out.add(new THREE.Vector3(0, 0.6, 0)).addScaledVector(front, -0.3), k, up);
    }
  }

  /** 「ちょっと待って」（palmWait）：ひじを下げたまま、肩の前に手のひらを立てて見せる。骨にポーズを当てたあとに呼ぶ */
  private reachPalm(m: Motion) {
    const w = palmAmount(m);
    if (w <= 0 || !m.idle) return;
    const side = m.idle.side > 0 ? "right" : "left";
    const finder = this.boneFinder(m);
    const shoulder = finder.at(`${side}UpperArm`);
    const hand = this.rig.bones[`${side}Hand`];
    if (!shoulder || !hand) return;
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const out = new THREE.Vector3(front.z, 0, -front.x).multiplyScalar(side === "left" ? 1 : -1);
    const push = Math.sin(Math.PI * clamp((m.idle.t - 0.6) / 0.5, 0, 1)) * 0.03;
    const to = shoulder.clone().addScaledVector(front, 0.12 + push).addScaledVector(out, 0.1);
    to.y -= 0.02;
    this.reachArm(side, to, out.clone().multiplyScalar(0.5).add(new THREE.Vector3(0, -1, 0)), w, finder.up, hand);
    // 指を上、手のひらを前へ（右手は -x、左手は +x が指先、-y が手のひら）
    const sign = side === "left" ? 1 : -1;
    const ex = new THREE.Vector3(0, sign, 0);
    const ey = front.clone().multiplyScalar(-1);
    const ez = ex.clone().cross(ey);
    const root = this.object.parent ?? this.object;
    const world = root.getWorldQuaternion(new THREE.Quaternion()).multiply(
      new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ex, ey, ez)));
    const parent = hand.parent!.getWorldQuaternion(new THREE.Quaternion());
    hand.quaternion.slerp(parent.invert().multiply(world), w * 0.85);
  }

  /** 壁（画面の端）に寄りかかる（J1）：肩がちょうど端に触れる角度まで、足もとを中心に体を倒す */
  private leanOnWall(m: Motion) {
    const k = restState(m).body;
    if (!m.wall || k <= 0) return;
    this.leanPivot.set(0, 0);
    const shoulder = this.height * 0.66;
    const half = this.height * 0.08;
    const angle = Math.asin(clamp((m.wall.dist - half) / shoulder, 0, 0.26));
    this.lean += m.wall.side * angle * k;
    // 足の裏は床につけたまま、壁から遠い足へ体重を残す
    for (const side of ["left", "right"] as const) addRotation(this.pose_, `${side}Foot`, 0, 0, m.wall.side * angle * k * Math.cos(this.yaw));
    this.drop += this.hipHalf * Math.sin(angle) * k * 0.5;
  }

  /** 体重を預ける姿勢（J3）の手：後ろの座面に置く。骨にポーズを当てたあとに呼ぶ */
  private reachRest(m: Motion) {
    if (m.idle?.act !== "handsBack") return;
    const r = restState(m);
    const finder = this.boneFinder(m);
    const hips = finder.at("hips");
    if (!hips) return;
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const left = new THREE.Vector3(front.z, 0, -front.x);
    const L = this.armLength;
    for (const arm of ["left", "right"] as const) {
      const sign = arm === "left" ? 1 : -1;
      const out = left.clone().multiplyScalar(sign);
      const wrist = this.rig.bones[`${arm}Hand`];
      const w = arm === "left" ? r.left : r.right;
      const to = hips.clone().addScaledVector(out, 0.3 * L).addScaledVector(front, -0.62 * L);
      to.y = 0.04;
      this.reachArm(arm, to, front.clone().multiplyScalar(-1).addScaledVector(out, 0.4), w, finder.up, wrist);
      if (wrist) this.orientHand(arm, wrist, new THREE.Vector3(sign, 0, 0), front.clone().multiplyScalar(-0.8).addScaledVector(out, 0.6).normalize(), new THREE.Vector3(0, 1, 0), w);
    }
  }

  /** 用事の前後に出るしぐさの手。骨にポーズを当てたあとに呼ぶ */
  private reachGesture(m: Motion) {
    const i = m.idle;
    const g = gestureState(m);
    if (!i || !g) return;
    const finder = this.boneFinder(m);
    const head = finder.at("head");
    const ls = finder.at("leftUpperArm");
    const rs = finder.at("rightUpperArm");
    if (!head || !ls || !rs) return;
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const left = new THREE.Vector3(front.z, 0, -front.x);
    type Arm = "left" | "right";
    const main: Arm = i.side > 0 ? "right" : "left";
    const other: Arm = main === "right" ? "left" : "right";
    const out = (arm: Arm) => left.clone().multiplyScalar(arm === "left" ? 1 : -1);
    const reach = (arm: Arm, to: THREE.Vector3, k: number, pole?: THREE.Vector3, finger?: THREE.Vector3, back?: THREE.Vector3) => {
      const wrist = this.rig.bones[`${arm}Hand`];
      this.reachArm(arm, to, pole ?? new THREE.Vector3(0, -1, 0).addScaledVector(out(arm), 0.8), k, finder.up, wrist);
      if (wrist && finger && back) this.orientHand(arm, wrist, new THREE.Vector3(arm === "left" ? 1 : -1, 0, 0), finger.normalize(), back.normalize(), k);
    };
    switch (i.act) {
      case "kneeHug": {
        const knee = finder.at(`${main}LowerLeg`);
        if (!knee) break;
        for (const arm of [main, other] as const) {
          const at = knee.clone().addScaledVector(front, 0.09).addScaledVector(out(arm), 0.035);
          at.y -= 0.05;
          reach(arm, at, arm === main ? g.main : g.other, out(arm).add(new THREE.Vector3(0, -0.6, 0)), out(arm).multiplyScalar(-1).add(new THREE.Vector3(0, -0.2, 0)), front.clone());
        }
        break;
      }
    }
  }

  /** 頭の表面の形 */
  surface(): HeadSurface | null {
    const { head } = this.rig.bones;
    if (!head) return null;
    this.headSurface ??= HeadSurface.measure(this.object, head, this.crownToHead, this.rig.mouth);
    return this.headSurface;
  }

  /**
   * 台本で動かすしぐさの手（gesture/）。指先を、頭の表面の決めた場所へ持っていく。骨にポーズを当てたあとに呼ぶ。
   * 手は、下ろしている場所から触る場所まで、外と前へふくらんだ曲線を通る。頭が動いても、触っている場所は頭についていく
   */
  private reachScript(m: Motion) {
    const i = m.idle;
    if (!i?.take) return;
    const surface = this.surface();
    const { head } = this.rig.bones;
    const arm = i.side > 0 !== i.take.other ? "right" : "left";
    const wrist = this.rig.bones[`${arm}Hand`];
    const tipBone = this.rig.bones[`${arm}${i.take.hand?.part ?? "MiddleDistal"}`] ?? wrist;
    if (!surface || !head || !wrist || !tipBone) return;
    const { take } = i;
    const g = gestureAt(take, i.t);
    const w = g.hand;
    if (w <= 0 || i.w <= 0) return;
    const joints = [this.rig.bones[`${arm}UpperArm`], this.rig.bones[`${arm}LowerArm`], wrist].filter((o) => !!o);
    const plain = joints.map((o) => o.quaternion.clone());
    const finder = this.boneFinder(m);
    const root = this.object.parent ?? this.object;
    const from = finder.at(`${arm}Hand`)!;
    const sign = arm === "left" ? 1 : -1;
    // 触る場所：頭の真ん中から見た向き。ずれと、かく動きは、表面に沿った長さなので角度に直す
    const near = surface.distance(sign * take.touch.side, take.touch.up);
    const yaw = sign * (take.touch.side + (take.off[0] + g.rub[0]) / (near * Math.cos(take.touch.up)));
    const pitch = take.touch.up + (take.off[1] + g.rub[1]) / near;
    // 口をおさえる手は、その体の口から測った場所に置く（顔の作りが違っても、口に来るように）。口がわからない体では、touch の向きを使う
    const lips = take.mouth && surface.mouth;
    const spot = (lift: number) =>
      lips
        ? new THREE.Vector3(sign * (take.mouth![0] + take.off[0]), take.mouth![1] + take.off[1], take.mouth![2] + lift).add(lips)
        : surface.point(yaw, pitch, lift + take.gap, new THREE.Vector3());
    const place = (lift: number) => {
      const p = root.worldToLocal(HeadSurface.world(head, spot(lift)));
      p.y += finder.up;
      return p;
    };
    const tip = place(0.004 + 0.05 * g.lift);
    const skin = place(1).sub(place(0)).normalize();
    // 指は、頭の表面に沿って上へ向ける。手の甲は、頭の外側
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const out = new THREE.Vector3(front.z, 0, -front.x).multiplyScalar(sign);
    let normal = skin;
    let along = new THREE.Vector3(0, 1, 0).addScaledVector(front, -0.2).addScaledVector(skin, -0.6).normalize();
    if (take.hand) {
      // 顔の前に置く手は、顔の向きに合わせる（頭が動けば、手もいっしょに動く）
      const face = root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(head.getWorldQuaternion(new THREE.Quaternion()));
      const aim = ([o, u, f]: readonly [number, number, number]) => new THREE.Vector3(sign * o, u, f).normalize().applyQuaternion(face);
      along = aim(take.hand.fingers);
      normal = aim(take.hand.back);
    }
    // ひじは、下ろしているときは後ろ、手が上がるにつれて、この回の向き（外と下）へ回す
    const open = THREE.MathUtils.smoothstep(w, 0, 0.9);
    const pole = out.clone().multiplyScalar(0.25 + (Math.sin(take.elbow) - 0.25) * open).addScaledVector(front, -1 + 0.9 * open);
    pole.y = -Math.cos(take.elbow) * open;
    const bulge = 4 * w * (1 - w);
    const bend = (p: THREE.Vector3) => p
      .addScaledVector(out, bulge * (g.back ? take.backOut : take.out))
      .addScaledVector(front, bulge * (g.back ? take.backFront : take.front));
    // 手首の目標：触る場所での手の向きは決まっているので、指先から手首までを逆にたどる。
    // どの指も頭に深く埋まらないように、埋まる分だけ頭の外側へ寄せる
    const turn = handBasis(arm, along, normal);
    const root_ = root.getWorldQuaternion(new THREE.Quaternion());
    const back = wrist.getWorldQuaternion(new THREE.Quaternion()).invert();
    const base = wrist.getWorldPosition(new THREE.Vector3());
    const reach = (bone: THREE.Object3D) => bone.getWorldPosition(new THREE.Vector3()).sub(base).applyQuaternion(back).applyQuaternion(turn);
    const hand = tip.clone().sub(reach(tipBone));
    const parts = (["IndexDistal", "MiddleDistal", "RingDistal", "LittleDistal", "MiddleProximal"] as const)
      .map((n) => this.rig.bones[`${arm}${n}`]).filter((o) => !!o).map(reach);
    for (let n = 0; n < 3; n++) {
      let deep = Infinity;
      for (const p of parts) {
        const at = p.clone().add(hand);
        at.y -= finder.up;
        deep = Math.min(deep, surface.outside(HeadSurface.local(head, root.localToWorld(at))));
      }
      if (deep < TOUCH_DEEP) hand.addScaledVector(skin, TOUCH_DEEP - deep);
    }
    // 手を上げる途中で腕が伸びきると、曲げ始めるときに、ひじがかくんと動く。伸びきる手前で止める（soft）。
    // ひじの向きが少しずつ変わるので、いつも近い側へ回せばよい（前のコマの回り方は引き継がない）
    delete this.reached[arm];
    this.reachArm(arm, bend(from.clone().lerp(hand, w)), pole, THREE.MathUtils.smoothstep(w, 0, 0.8), finder.up, wrist, Math.sqrt(bulge));
    this.scriptTurn = this.turnScriptHand(arm, wrist, root_.clone().multiply(turn), along.clone().applyQuaternion(root_), THREE.MathUtils.smoothstep(w, 0, 0.9), m.time);
    // 途中でやめるとき（i.w が下がる）は、手を戻す道をたどらず、そのままの形から、ふだんの腕へなめらかに戻す
    if (i.w < 1) joints.forEach((o, n) => o.quaternion.copy(plain[n]!.slerp(o.quaternion, i.w)));
  }

  /**
   * 台本で動かすしぐさの手を、want（ワールドの向き。指は along を向く）へ回す。前腕の長軸まわりのひねりは、前腕が多く受け持つ。
   * ひねる角度と手首の回る側は前のコマから続ける（半回転の近くで、反対側へ飛ばないように）
   */
  private turnScriptHand(arm: "left" | "right", wrist: THREE.Object3D, want: THREE.Quaternion, along: THREE.Vector3, w: number, time: number) {
    const before = this.scriptTurn && this.scriptTurn.frame === this.frame - 1 ? this.scriptTurn : null;
    const forearm = this.rig.bones[`${arm}LowerArm`]!;
    forearm.updateWorldMatrix(true, false);
    const now = forearm.getWorldQuaternion(new THREE.Quaternion());
    const long = wrist.position.clone().normalize();
    // 前腕が指の向きと反対を向いているあいだ（手を上げ始めたところ）は、手首を回さない。どちら回りにもなれて、手が急に回るため
    const k = w * THREE.MathUtils.smoothstep(long.clone().applyQuaternion(now).dot(along), -0.85, 0.5);
    if (k <= 0) return null;
    const goal = now.invert().multiply(want);
    const twist = 2 * Math.atan2(long.x * goal.x + long.y * goal.y + long.z * goal.z, goal.w);
    const angle = closest(twist, before?.angle ?? 0);
    const hand = new THREE.Quaternion().setFromAxisAngle(long, -angle * POINT_FOREARM_TWIST).multiply(goal);
    // 前腕のひねりは、速さに上限をつけて追いかける（手を上げる途中で、前腕だけがくるっと回らないように）
    const step = SCRIPT_TWIST_SPEED * Math.max(0, time - (before?.time ?? time));
    const twisted = (before?.twisted ?? 0) + clamp(angle * POINT_FOREARM_TWIST * k - (before?.twisted ?? 0), -step, step);
    if (hand.dot(before?.hand ?? wrist.quaternion) < 0) negate(hand);
    forearm.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(long, twisted));
    turnToward(wrist.quaternion, hand, k);
    return { frame: this.frame, time, angle, hand, twisted };
  }

  /** 両手をヘッドホンのカップに添える。ヘッドホンを先に置いて、手をその外側へ合わせる（頭が動いても離れない） */
  private reachHeadphones(m: Motion) {
    const hp = m.headphones;
    const rig = this.rig.headphones;
    if (!hp || !rig || (hp.left < 0.005 && hp.right < 0.005)) return;
    const { up } = this.boneFinder(m);
    const root = this.object.parent ?? this.object;
    rig.place(hp.k, true);
    const turn = root.getWorldQuaternion(new THREE.Quaternion()).invert();
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    for (const arm of ["left", "right"] as const) {
      const w = hp[arm];
      if (w < 0.005) continue;
      const cup = rig.cup(arm);
      const out = cup.out.applyQuaternion(turn);
      const at = root.worldToLocal(cup.at);
      at.y += up;
      // 手のひらの真ん中がカップに当たるよう、手首は手の長さの半分だけ下、手の厚みだけ外
      at.addScaledVector(out, 0.02);
      at.y -= 0.16 * this.armLength;
      at.addScaledVector(front, -0.02);
      const side = new THREE.Vector3(front.z, 0, -front.x).multiplyScalar(arm === "left" ? 1 : -1);
      // ひじは外へ逃がす。押さえているあいだは、拍とは別のゆっくりした揺れで、少しだけ上下する
      const drift = Math.abs(hp.press) * (0.18 * Math.sin(m.time * 1.3) + 0.1 * Math.sin(m.time * 0.47 + 1));
      const pole = side.clone().add(new THREE.Vector3(0, -0.55 + drift, 0)).addScaledVector(front, 0.15);
      const wrist = this.rig.bones[`${arm}Hand`];
      this.reachArm(arm, at, pole, w, up, wrist);
      if (wrist) this.orientHand(arm, wrist, new THREE.Vector3(arm === "left" ? 1 : -1, 0, 0), new THREE.Vector3(0, 1, 0).addScaledVector(side, -0.15).normalize(), out, w);
    }
  }

  /** 脚の長さ（メートル）。またげる高さを決めるのに使う */
  get legLength(): number {
    return this.rig.thigh + this.rig.shin;
  }

  /**
   * 低いところを押すときの腕。骨にポーズを当てたあとに呼び、いまの肩の場所から、指先が決めた場所に来るように腕を向ける。
   * 場所は、足もとの真ん中を原点にした 3D の位置（メートル。x は画面の右、y は上、z は使う人のほう）で考える
   */
  private reachLow(m: Motion) {
    const l = m.low;
    if (!l || (l.drop && l.drop.phase !== "crouch")) return;
    const { up, at } = this.boneFinder(m);
    const near = l.side > 0 ? "right" : "left";
    const far = l.side > 0 ? "left" : "right";
    const sNear = at(`${near}UpperArm`);
    const sFar = at(`${far}UpperArm`);
    if (!sNear || !sFar) return;
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw)); // 体の正面
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
    const target = v(l.dx, l.above, sNear.z + 0.03);

    if (l.kind === "squat") {
      const kNear = at(`${near}LowerLeg`);
      const fFar = at(`${far}Foot`);
      if (!kNear || !fFar) return;
      // 奥の腕：奥の足の外側へ下ろして、指先を床につく（体の前へ回すと、そでが体に重なって見える）
      const out = v(front.z, 0, -front.x).multiplyScalar(far === "left" ? 1 : -1); // 体の、奥の腕の側
      const down = fFar.clone().addScaledVector(out, 0.1).addScaledVector(front, 0.04);
      down.y = 0.03;
      this.reachArm(far, down, out.clone().multiplyScalar(0.6).addScaledVector(front, -1), l.squat, up, undefined, 1);
      // 手前の腕：ひざの上に置いた手を、押す場所へ、つんと出す
      const rest = kNear.clone().add(v(0, 0.08, 0.07));
      // 前かがみでひざが肩の真下より後ろへ来ても、手は肩の前に置く（肩のすぐそばに置くと、手を出すときに上腕が 1 コマで大きく回る）
      const ahead = rest.clone().sub(sNear).dot(front);
      rest.addScaledVector(front, POKE_AHEAD.room * Math.log1p(Math.exp((POKE_AHEAD.front - ahead) / POKE_AHEAD.room)));
      const above = rest.y - sNear.y + POKE_AHEAD.below;
      rest.y -= POKE_AHEAD.room * Math.log1p(Math.exp(above / POKE_AHEAD.room));
      // 足もとのあたりを押すときは、指先を押す場所の上へ運んでから、下へ、つんと押す（横から突かない）
      const bow = this.squatBow(l.above);
      // 押す場所の少し上を制御点にした曲線を通り、手の進む向きを横から下へ連続して変える
      const arc = bow * l.reach * (1 - l.reach);
      const hand = rest.lerp(target, l.reach + arc);
      hand.y += 2 * POKE_HOVER * arc;
      // 押しに出すほど、指先が押す場所にちょうど届くようにする
      this.reachArm(near, hand, v(0, -0.5, 0.5).addScaledVector(front, -0.6), l.squat, up, undefined, 1 - l.reach ** 2);
      return;
    }
    // edge（と、とびおりる前にかがむところ）：両手を床につく。手前の手は、床から押す場所へ伸ばす
    const w = l.drop ? l.squat * (1 - l.drop.k) : l.squat;
    const ahead = 0.22 * (1 - l.prone) + 0.06 * l.prone; // 肩より前に手をつく長さ
    const ground = (s: THREE.Vector3, z: number) => v(s.x, 0.03, s.z + z).addScaledVector(front, ahead);
    this.reachArm(far, ground(sFar, -0.03), v(0, 0.8, -0.3).addScaledVector(front, -0.6), w, up, undefined, 1);
    if (l.kind === "drop") {
      const pole = v(0, 0.5, 0.8).addScaledVector(front, -0.6);
      this.reachArm(near, ground(sNear, 0.04), pole, w, up, undefined, 1);
      if (l.reach > 0) {
        this.tappingHand = near;
        const direction = target.clone().sub(sNear).normalize();
        this.aimIndex(near, target, direction, v(0, 0, 1), pole, 0.6, l.reach, up);
      }
      return;
    }
    const hand = ground(sNear, 0.04).lerp(target, l.reach);
    this.reachArm(near, hand, v(0, 0.5, 0.5).addScaledVector(front, -0.6).multiplyScalar(1 - l.reach).add(v(0, 0, 0.3)), w, up, undefined, 1 - l.reach ** 2);
  }

  /**
   * 腕（arm）の指先を target（足もとの真ん中を原点にした 3D の位置。メートル）へ持っていく。k は度合い（0 = いまのポーズのまま、1 = 届いている）。
   * ひじは pole の向きへ張る。届かない場所なら、そちらへ腕を伸ばしきる。up は、足もとから見た体の入れ物の高さ。
   * 肩とひじの 2 つの関節で届かせる：肩から target までの長さで、ひじの曲げが決まる
   */
  private reachArm(arm: "left" | "right", target: THREE.Vector3, pole: THREE.Vector3, k: number, up: number, wrist?: THREE.Object3D, soft = 0) {
    const upper = this.rig.bones[`${arm}UpperArm`];
    const lower = this.rig.bones[`${arm}LowerArm`];
    if (!upper || !lower || !upper.parent || k <= 0) return;
    const root = this.object.parent ?? this.object;
    const local = (bone: THREE.Object3D) => {
      bone.updateWorldMatrix(true, false);
      const p = root.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
      p.y += up;
      return p;
    };
    const shoulder = local(upper);
    const elbow = local(lower);
    const l1 = shoulder.distanceTo(elbow);
    const l2 = Math.max(0.01, wrist ? elbow.distanceTo(local(wrist)) : this.armLength - l1);
    const to = target.clone().sub(shoulder);
    const max = l1 + l2;
    // soft（0〜1）：伸びきる手前から、少しずつしか伸ばさない（腕が伸びきる瞬間に、ひじがかくんと動かないように。手は target に少し届かない）
    const far = to.length();
    const eased = far > max * 0.85 ? max * (1 - 0.15 * Math.exp(-(far / max - 0.85) / 0.15)) : far;
    const d = clamp(eased * soft + Math.min(far, max) * (1 - soft), Math.abs(l1 - l2) + 1e-3, max - 1e-4);
    const dir = to.normalize();
    // ひじの場所：肩から target へ a 進み、pole のほうへ h 出たところ
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const perp = pole.clone().addScaledVector(dir, -pole.dot(dir));
    if (perp.lengthSq() < 1e-8) perp.set(0, 0, 1).addScaledVector(dir, -dir.z);
    perp.normalize();
    // 上腕の向き：骨の軸（左腕は +x、右腕は -x）をひじへ向け、ひじが曲がる向き（+z）を pole の反対へ向ける
    const sign = arm === "left" ? 1 : -1;
    const ex = dir.clone().multiplyScalar(a / l1).addScaledVector(perp, h / l1).multiplyScalar(sign);
    const ez = dir.clone().multiplyScalar(h / l1).addScaledVector(perp, -a / l1);
    const ey = ez.clone().cross(ex);
    const world = root
      .getWorldQuaternion(new THREE.Quaternion())
      .multiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(ex, ey, ez)));
    const parent = upper.parent.getWorldQuaternion(new THREE.Quaternion());
    const goal = parent.invert().multiply(world);
    // 手を伸ばし始めたときに選んだ側から回り続ける（途中で近い回り道が反対側に変わっても、腕が飛ばないように）
    const last = this.reached[arm];
    let swap = last && last.frame >= this.frame - 1 ? Math.max(0, last.swap - (last.frame < this.frame ? 1 / REACH_SWAP : 0)) : 0;
    if (last && last.frame === this.frame - 1) {
      if (last.from.dot(upper.quaternion) < 0) negate(upper.quaternion);
      if (last.goal.dot(goal) < 0) negate(goal);
      if (upper.quaternion.dot(goal) < -0.5) {
        negate(goal);
        swap = 1;
      }
    } else if (upper.quaternion.dot(goal) < 0) negate(goal);
    if (last?.frame !== this.frame) this.reached[arm] = { frame: this.frame, from: upper.quaternion.clone(), goal: goal.clone(), swap };
    // 回る側を替えたときは、前の側の回り道から、少しずつ移す（1 コマで替えると、上腕が飛ぶ）
    const other = swap > 0 ? upper.quaternion.clone() : null;
    turnToward(upper.quaternion, goal, k);
    if (other) {
      turnToward(other, negate(goal.clone()), k);
      upper.quaternion.slerp(other, THREE.MathUtils.smoothstep(swap, 0, 1));
    }
    // ひじ：前へ曲げる（左腕は y をマイナス、右腕はプラス）
    const bend = Math.PI - Math.acos(clamp((l1 * l1 + l2 * l2 - d * d) / (2 * l1 * l2), -1, 1));
    lower.quaternion.slerp(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -sign * bend), k);
  }

  /** 低いところを押す動きの寸法を、骨にその形を当てて測る（モデルごとに体の比率が違うので、計算ではなく測る） */
  private measureLow(): LowReach {
    const L = this.armLength;
    const r = ARM_STRETCH * L;
    /** 画面の右の場所を押す形（side = 1）にしたときの、手前の肩（右肩）の場所（足もとの真ん中から。メートル） */
    const shoulderAt = (l: Partial<Low>): THREE.Vector3 => {
      const full: Low = {
        kind: "squat",
        side: 1,
        dx: 0,
        above: 0,
        squat: 1,
        prone: 0,
        reach: 0,
        lean: 0,
        flutter: 0,
        drop: null,
        ...l,
      };
      const pose: Pose = {};
      const shape = this.lowShape(pose, full, 0);
      const o = this.object;
      const before = { position: o.position.clone(), rotation: o.rotation.clone() };
      applyPose(this.rig, pose);
      o.rotation.set(0, shape.yaw, 0);
      o.position.set(shape.slide * Math.sin(shape.yaw), 0, shape.slide * Math.cos(shape.yaw));
      o.updateWorldMatrix(true, true);
      const bone = this.rig.bones.rightUpperArm;
      const s = bone ? bone.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(0, this.shoulder, 0);
      o.parent?.worldToLocal(s);
      s.y -= shape.drop;
      o.position.copy(before.position);
      o.rotation.copy(before.rotation);
      applyPose(this.rig, {});
      return s;
    };
    const squat = (above: number) => shoulderAt({ kind: "squat", above, reach: 1 });
    // しゃがんで押すときに立つところ：押す場所から、腕をほぼ伸ばしきった長さだけ横。ただし、つま先より前に押す場所が来るところより近くにはしない
    const squatAt = (above: number) => {
      const s = squat(above);
      const dy = above - s.y;
      return Math.max(SQUAT_CLEAR, s.x + Math.sqrt(Math.max(0.06 * 0.06, r * r - dy * dy - 0.03 * 0.03)));
    };
    // しゃがんで届くいちばん低いところ（足もとより下ならマイナス）。前へかがんで、ふちから下へ手を伸ばせる深さまで
    let squatMin = Math.max(0, squat(0).y - r * 0.98);
    if (squatMin === 0) {
      for (let d = 0.01; d < 0.6; d += 0.01) {
        const s = squat(-d);
        const dy = -d - s.y;
        if (r * r - dy * dy - 0.03 * 0.03 < 0.06 * 0.06 || Math.hypot(squatAt(-d) - s.x, dy) > r) break;
        squatMin = -d;
      }
    }
    const prone = shoulderAt({ kind: "edge", prone: 1 });
    const leaned = shoulderAt({ kind: "edge", prone: 1, lean: 1 });
    const edgeAt = prone.x + 0.05;
    const down = (s: THREE.Vector3) => Math.sqrt(Math.max(0, r * r - (edgeAt - s.x) ** 2)) - s.y;
    // 降りる途中で、押した場所の横を通りすぎる位置
    const dropSide = 0.85 * L;
    return {
      hand: this.shoulder - L,
      squatMin,
      squatAt,
      edgeAt,
      edgeReach: [down(prone), down(leaned)],
      dropAt: this.shoulderX + dropSide,
      dropHand: this.shoulder,
      dropMin: this.shoulder - 0.9 * Math.sqrt(L * L - dropSide * dropSide),
    };
  }

  /**
   * スクロール：後ろを向いて、シャッターを開け閉めするように全身を使う。
   * 下へは、両手を頭の上でつかんで、しゃがみながら引き下ろす。上へは、しゃがんでつかんで、立ち上がりながら押し上げる。
   * 後ろを向いている度合い（0〜1）を返す
   */
  private poseScroll(m: Motion): number {
    const s = m.scroll;
    if (!s) return 0;
    const k = s.k;
    const h = s.high * k + (1 - k) * 0.5;
    // 腕は、体が後ろを向ききってから上げる（回っているあいだに腕を前に出さない）。
    // 体の向き（yaw）は facingScreen を追いかけて遅れて回るので、実際の向きで見る
    const arms = k * THREE.MathUtils.smoothstep(Math.abs(wrap(this.yaw)) / SCROLL_TURN, 0.72, 0.98);
    // 両腕：手の間を肩幅のまま、体の前（画面のほう）をまっすぐ上下に動かす。
    // 腕を真下に下ろしてから、x で前へ振り上げる（低いときは腰の前、高いときは頭の上）
    const swing = -(0.75 + 2.35 * h);
    const down = Math.PI / 2 - ARM_DOWN;
    addRotation(this.pose_, "rightUpperArm", swing * arms, 0, down * arms);
    addRotation(this.pose_, "leftUpperArm", swing * arms, 0, -down * arms);
    // 手の高さに合わせて、ひざを曲げてしゃがむ（毎回同じ深さ）。高いときは背伸びして、少しそる
    this.drop += bendLegs(this.pose_, this.rig, 0.85 * (1 - h) * arms);
    this.rise += 0.03 * Math.max(0, h - 0.85) * arms;
    addRotation(this.pose_, "spine", -0.12 * h * arms, 0, 0);
    // 手もと（シャッター）を見る：高いときは見上げる
    addRotation(this.pose_, "head", (0.15 - 0.45 * h) * arms, 0, 0);
    return k;
  }

  /** ani_クリック。体の前で手を出しているなら、その度合い（0〜1）を返す（横を向くのに使う） */
  private poseTap(m: Motion): number {
    const p = m.tap;
    this.tapPitch = 0;
    this.tapLean.shift = this.tapLean.slide = 0;
    // 押しているあいだ（pressAt）は、腕をそちらに使っているので重ねない
    if (!p) return 0;
    const k = p.k;
    // 体を少し前に倒して、押す勢いを見せる
    addRotation(this.pose_, "spine", 0.08 * k, 0, 0);
    if (p.point) {
      const { side, turn, weight, finger: pointWeight, indexBend, walking } = p.point;
      // 手を伸ばすにつれて、届かない分だけつま先立ちになる（足の置き方は leapFeet.applyClick が tapPitch で決める）
      const toes = walking ? 0 : (this.tapTiptoe(p.point.above) ?? 0) * k;
      if (toes > 0) {
        this.rise += toes;
        this.tapPitch = this.tiptoeAngle(toes);
      }
      const arm = side === 1 ? "left" : "right";
      const sign = arm === "left" ? 1 : -1;
      // 腰が先に回り、肩は足を置くころに追いつく。腕を出すにつれて胸が対象へ近づく。
      // 回る角度が小さければ、ひねりと腰の揺れも小さい（もう押す側を向いているなら、しない）
      const far = Math.min(1, Math.abs(closest(side * Math.PI / 2, this.turnFrom) - this.turnFrom) / (Math.PI / 2));
      const twist = side * 0.14 * far * Math.sin(Math.PI * turn);
      this.tapLean.shift = -side * this.height * 0.017 * far * Math.sin(2 * Math.PI * turn);
      this.tapLean.slide = this.height * 0.035 * weight;
      this.shift += this.tapLean.shift;
      this.slide += this.tapLean.slide;
      addRotation(this.pose_, "hips", 0, twist, 0);
      addRotation(this.pose_, "spine", 0.11 * weight, -twist * 0.75, 0);
      addRotation(this.pose_, "chest", 0.035 * weight, side * 0.09 * weight - twist * 0.5, 0);
      addRotation(this.pose_, `${arm}Shoulder`, -0.07 * weight, -sign * 0.13 * weight, sign * 0.23 * weight);
      FINGER_CHAINS.forEach((chain, finger) => {
        const index = finger === 1;
        const curl = index
          ? 0.24 * k * (1 - pointWeight) + 0.62 * indexBend
          : k * (0.24 + 0.76 * pointWeight);
        chain.forEach((name, joint) => {
          const bend = finger === 0 ? [0.25, 0.65, 0.55][joint] : [0.95, 1.2, 0.72][joint];
          addRotation(this.pose_, `${arm}${name}`, 0, finger === 0 && joint === 0 ? sign * 0.45 * curl : 0,
            -sign * bend * curl);
        });
      });
      return 0;
    }
    return 0;
  }

  /**
   * 体の横を人差し指でつつく（Motion.poke）ときの、腕以外の形。上体をつつく側へ少しひねり、突くときは少し乗り出す。
   * 手は人差し指だけを出し、触れると指先が少したわむ。脚は動かさない（座っていても同じ形でつつける）。腕は reachPoke で決める
   */
  private posePoke(m: Motion) {
    const p = m.poke;
    if (!p || m.tap?.point) return;
    const k = p.ready;
    const lean = Math.max(0, p.push) * k;
    const back = Math.max(0, -p.push) * k;
    addRotation(this.pose_, "spine", 0.04 * k + 0.035 * lean - 0.02 * back, p.side * 0.14 * k, 0);
    addRotation(this.pose_, "chest", 0.02 * lean, p.side * (0.1 * k + 0.04 * lean), 0);
    const arm = p.side === 1 ? "left" : "right";
    const sign = arm === "left" ? 1 : -1;
    // 構えた腕の肩を少し上げ、突くときは肩ごと前へ出す
    addRotation(this.pose_, `${arm}Shoulder`, -0.05 * lean, -sign * 0.08 * lean, sign * (0.06 * k + 0.05 * lean));
    this.posePointingFingers(arm, k, 0.35 * p.bend * k);
  }

  private posePointingFingers(arm: "left" | "right", weight: number, indexCurl: number) {
    const sign = arm === "left" ? 1 : -1;
    FINGER_CHAINS.forEach((chain, finger) => {
      // 人差し指は伸ばし、触れたときだけ少し曲げる。ほかの指は軽くにぎる
      const curl = finger === 1 ? indexCurl : weight * (finger === 0 ? 0.8 : 1);
      chain.forEach((name, joint) => {
        const bend = finger === 0 ? [0.25, 0.65, 0.55][joint] : [0.95, 1.2, 0.72][joint];
        addRotation(this.pose_, `${arm}${name}`, 0, finger === 0 && joint === 0 ? sign * 0.45 * curl : 0,
          -sign * bend * curl);
      });
    });
  }

  /**
   * 体の横を人差し指でつつく腕。骨にポーズを当てたあとに呼ぶ。指先を、肩から見た構えの場所（POKE_READY）から、
   * 指の向きへ push だけ動かす。肩の場所から測るので、立っていても座っていても同じようにつつける
   */
  private reachPoke(m: Motion) {
    const p = m.poke;
    // 打ち始めたら、打つ構えに入るぶんだけ抜く（いきなり離すと、腕が 1 コマで飛ぶ）
    const ready = p ? p.ready * (1 - (m.typing?.k ?? 0)) : 0;
    if (!p || ready <= 0 || m.tap?.point || m.low) return;
    const arm = p.side === 1 ? "left" : "right";
    this.tappingHand = arm;
    const { up, at } = this.boneFinder(m);
    const s = at(`${arm}UpperArm`);
    if (!s) return;
    const L = this.armLength;
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const out = new THREE.Vector3(p.side * Math.cos(this.yaw), 0, -p.side * Math.sin(this.yaw));
    const direction = out.clone().addScaledVector(front, POKE_DIR.front);
    direction.y = -POKE_DIR.down;
    direction.normalize();
    const tip = s
      .addScaledVector(out, POKE_READY.out * L + p.aim.x)
      .addScaledVector(front, POKE_READY.front * L + p.aim.z);
    tip.y += -POKE_READY.down * L + p.aim.y;
    tip.addScaledVector(direction, POKE_READY.reach * L * p.push);
    // ひじは下へ、少し外と後ろへ張る
    const pole = new THREE.Vector3(0, -1, 0).addScaledVector(out, 0.35).addScaledVector(front, -0.3);
    this.aimIndex(arm, tip, direction, out, pole, POKE_ROLL, ready, up);
  }

  /** 正規化ボーンの最後の節から、人差し指の先端を求める。 */
  private indexTip(side: "left" | "right"): THREE.Vector3 | null {
    const middle = this.rig.bones[`${side}IndexIntermediate`];
    const end = this.rig.bones[`${side}IndexDistal`];
    if (!middle || !end) return null;
    const tip = end.getWorldPosition(new THREE.Vector3());
    const length = tip.distanceTo(middle.getWorldPosition(new THREE.Vector3())) * 0.8;
    const along = end.localToWorld(new THREE.Vector3(side === "left" ? 1 : -1, 0, 0)).sub(tip).normalize();
    return tip.addScaledVector(along, length);
  }

  /** 手首から見た、まっすぐ伸ばした人差し指の先の場所（手首の骨の中の座標。先の見つもりは indexTip と同じ） */
  private indexReach(side: "left" | "right"): THREE.Vector3 | null {
    const base = this.rig.bones[`${side}IndexProximal`];
    const middle = this.rig.bones[`${side}IndexIntermediate`];
    const end = this.rig.bones[`${side}IndexDistal`];
    if (!base || !middle || !end) return null;
    return base.position.clone().add(middle.position).addScaledVector(end.position, 1.8);
  }

  /**
   * クリックの腕。骨にポーズを当てたあとに呼ぶ。
   * 人差し指の先を、構えた場所（押す場所の手前）から押す場所へ動かす。指先の長さを引いた場所に手首が届くように肩とひじを動かし、
   * 手首と前腕で、人差し指の向きと手の甲の向きを合わせる
   */
  private reachTap(m: Motion) {
    const tap = m.tap;
    const point = tap?.point;
    if (!point || !tap) return;
    const arm = point.side === 1 ? "left" : "right";
    this.tappingHand = arm;
    if (tap.k <= 0) return;
    const shoulder = this.rig.bones[`${arm}UpperArm`];
    if (!shoulder) return;
    const root = this.object.parent ?? this.object;
    const wrist = this.rig.bones[`${arm}Hand`];
    const up = m.lift + this.rise + m.hop - this.drop;
    shoulder.updateWorldMatrix(true, false);
    const at = root.worldToLocal(shoulder.getWorldPosition(new THREE.Vector3()));
    at.y += up;
    // 体の正面と、押す腕の側の外（横を向ききると、画面の奥）
    const front = new THREE.Vector3(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    const out = new THREE.Vector3(point.side * Math.cos(this.yaw), 0, -point.side * Math.sin(this.yaw));
    // 押す場所と、そのときの人差し指の向き。袖より手が奥に隠れないよう、側面の手前から人差し指を画面へ向ける。
    const press = new THREE.Vector3(point.dx, point.above, at.z + POINT_DEPTH);
    const pressDir = new THREE.Vector3(point.side * 1.1, clamp((point.above - this.shoulder) * 0.65, -0.32, 0.32), -0.12).normalize();
    // 構え：押すときと同じ腕の向きのまま、ひじを外へ張って曲げ、手を手前へ引いておく。そこから、指の向きにそってまっすぐ押す
    const L = this.armLength;
    // 人差し指は、まっすぐ伸ばしたときの先で合わせる（指を曲げても、手首は動かさない）
    const finger = this.indexReach(arm);
    const length = finger && wrist ? wrist.localToWorld(finger.clone()).distanceTo(wrist.getWorldPosition(new THREE.Vector3())) : 0;
    const room = press.clone().sub(at).dot(front) - length - POINT_READY.near * L;
    const pull = clamp(room, 0, POINT_READY.pull * L);
    const target = press.clone().addScaledVector(pressDir, -pull).addScaledVector(out, POINT_READY.out * L);
    // extend は、伸ばす前に少しマイナスになる（押す前に手を引く）
    target.lerp(press, point.extend);
    if (point.tuck) {
      const chest = at.clone().addScaledVector(front, 0.42 * L);
      chest.y -= 0.38 * L;
      target.lerp(chest, point.tuck);
    }
    const pole = new THREE.Vector3(-point.side * 0.35, -1, -0.10);
    pole.addScaledVector(out, POINT_ELBOW.out * point.elbow).addScaledVector(front, -POINT_ELBOW.back * point.elbow);
    const roll = POINT_ROLL.ready + (POINT_ROLL.press - POINT_ROLL.ready) * point.roll;
    this.aimIndex(arm, target, pressDir, out, pole, roll, tap.k, up);
  }

  /**
   * 人差し指の先を tip（足もとの真ん中を原点にした 3D の位置。メートル）へ持っていき、指を direction へ向ける。
   * 指先の長さを引いた場所に手首が届くように肩とひじを動かし（ひじは pole の向きへ張る）、手首と前腕で、
   * 人差し指の向きと手の甲の向きを合わせる。手の甲は、out（腕の側の外）から上へ roll ラジアン回した向き。k は度合い
   */
  private aimIndex(
    arm: "left" | "right", tip: THREE.Vector3, direction: THREE.Vector3, out: THREE.Vector3, pole: THREE.Vector3,
    roll: number, k: number, up: number,
  ) {
    const wrist = this.rig.bones[`${arm}Hand`];
    // 人差し指は、まっすぐ伸ばしたときの先で合わせる（指を曲げても、手首は動かさない）
    const finger = this.indexReach(arm);
    const length = finger && wrist ? wrist.localToWorld(finger.clone()).distanceTo(wrist.getWorldPosition(new THREE.Vector3())) : 0;
    if (!wrist?.parent || !finger || length < 1e-4) {
      this.reachArm(arm, tip, pole, k, up);
      return;
    }
    this.reachArm(arm, tip.clone().addScaledVector(direction, -length), pole, k, up, wrist);
    const back = out.clone().multiplyScalar(Math.cos(roll));
    back.y = Math.sin(roll);
    this.orientHand(arm, wrist, finger.normalize(), direction, back, k);
  }

  /** 指を direction に、手の甲を back に向ける。axis は手首のローカル座標での指の向き */
  private orientHand(
    arm: "left" | "right", wrist: THREE.Object3D, axis: THREE.Vector3, direction: THREE.Vector3,
    back: THREE.Vector3, k: number,
  ) {
    const parent = wrist.parent;
    if (!parent) return;
    const root = this.object.parent ?? this.object;
    const backOfHand = new THREE.Vector3(0, 1, 0).addScaledVector(axis, -axis.y).normalize();
    back.addScaledVector(direction, -back.dot(direction)).normalize();
    const basis = (x: THREE.Vector3, y: THREE.Vector3) =>
      new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y)));
    const want = root
      .getWorldQuaternion(new THREE.Quaternion())
      .multiply(basis(direction, back))
      .multiply(basis(axis, backOfHand).invert());
    parent.updateWorldMatrix(true, false);
    const local = parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(want);
    const forearm = this.rig.bones[`${arm}LowerArm`];
    if (forearm && parent === forearm && wrist.position.lengthSq() > 1e-8) {
      // 手の向きのうち、前腕の長軸まわりの回転は、前腕を回して受け持つ（手首だけでねじらない）
      const along = wrist.position.clone().normalize();
      const d = along.x * local.x + along.y * local.y + along.z * local.z;
      const twist = new THREE.Quaternion(along.x * d, along.y * d, along.z * d, local.w);
      if (twist.lengthSq() > 1e-8) {
        twist.normalize();
        if (twist.w < 0) twist.set(-twist.x, -twist.y, -twist.z, -twist.w);
        const share = new THREE.Quaternion().slerp(twist, POINT_FOREARM_TWIST * k);
        forearm.quaternion.multiply(share);
        local.premultiply(share.invert());
      }
    }
    wrist.quaternion.slerp(local, k);
  }

  /** タイピング：両手を体の前に出し、ひじを曲げて、キーボードの上に置く。体の前で手を動かしている度合いを返す */
  private poseTyping(m: Motion): number {
    const p = m.typing;
    if (!p) return 0;
    const k = p.k;
    addRotation(this.pose_, "rightUpperArm", -0.45 * k, 0, 0.12 * k);
    addRotation(this.pose_, "leftUpperArm", -0.45 * k, 0, -0.12 * k);
    addRotation(this.pose_, "rightLowerArm", 0, 1.4 * k, 0);
    addRotation(this.pose_, "leftLowerArm", 0, -1.4 * k, 0);
    // 腕を前に出した姿勢で手の平を下へ返し、指先をキーの上に丸く構える。
    for (const side of ["left", "right"] as const) {
      const mirror = side === "right" ? 1 : -1;
      addRotation(this.pose_, `${side}Hand`, 1.3 * k, 0, 0);
      for (const [i, finger] of TYPING_FINGERS.entries()) {
        const spread = (1.2 - i) * 0.09;
        addRotation(this.pose_, `${side}${finger}Proximal`, 0, mirror * spread * k, mirror * 0.12 * k);
        addRotation(this.pose_, `${side}${finger}Intermediate`, 0, 0, mirror * 0.55 * k);
        addRotation(this.pose_, `${side}${finger}Distal`, 0, 0, mirror * 0.32 * k);
      }
    }
    // キーを打った直後に、打った手をはねさせる
    // （次のキーをもう片方の手で打っても、前の手は、はね終わるまで続ける）
    for (const [since, right] of [[p.sinceKey, !!p.hand], [p.sinceOther, !p.hand]] as const) {
      if (since >= KEY_BOUNCE) continue;
      const bounce = Math.sin((since / KEY_BOUNCE) * Math.PI) ** 2 * k;
      addRotation(this.pose_, right ? "rightLowerArm" : "leftLowerArm", -0.35 * bounce, 0, 0);
    }
    // 手もとを見る
    addRotation(this.pose_, "head", 0.3 * k, 0, 0);
    addRotation(this.pose_, "spine", 0.05 * k, 0, 0);
    return k;
  }

  /**
   * 動きが終わったら、終わったときの向きのまま立つ（始める前の向きへは戻らない。決定 027）。
   * 向きが決まっている動き（押す・跳んで押す・よじ上る・しゃがんで押す・スクロール・飛ぶ・腰かける・カンペ・カーソルになる）が
   * 終わったコマで、いまの体の向きを、立つ向きにする。そのあとしばらくは向きを変えない
   */
  private keepFacing(m: Motion) {
    const bound = !!((m.tap?.point && !m.tap.point.walking) || m.leap || m.low || m.scroll || m.sit || m.cue) || m.floating > 0.01;
    if (this.bound && !bound) {
      this.restYaw = this.restTarget = this.stopYaw = this.walkFrom = this.turnFrom = this.turnWant = this.yaw;
      this.scrollFrom = this.lowFrom = this.yaw;
      this.facingScreen = 0;
      this.screenTurn.reset();
      this.restSince = REST_LAG;
      this.wanderT = REST_AFTER[0] + Math.random() * (REST_AFTER[1] - REST_AFTER[0]);
    }
    this.bound = bound;
  }

  /**
   * 曲に乗っているあいだの立つ向き。使う人の側（正面から GROOVE_FACE まで）を向き、ときどき、正面とななめのあいだで向きを変える。
   * 横や後ろを向いていたら、すぐ向き直る
   */
  private faceUser(beat: number, set: (yaw: number, rate?: number) => void) {
    const front = closest(0, this.restTarget);
    const now = this.restTarget - front;
    if (Math.abs(now) <= GROOVE_FACE[1] + 0.05) {
      this.grooveTurnAt ??= beat + GROOVE_TURN[0] + Math.random() * (GROOVE_TURN[1] - GROOVE_TURN[0]);
      if (Math.abs(beat - this.grooveTurnAt) < GROOVE_TURN[1] && beat < this.grooveTurnAt) return;
    }
    const side = Math.random() < 0.6 ? -Math.sign(now) || 1 : Math.sign(now) || 1;
    const by = Math.random() < GROOVE_FRONT ? Math.random() * GROOVE_FACE[0] : GROOVE_FACE[0] + Math.random() * (GROOVE_FACE[1] - GROOVE_FACE[0]);
    set(front + side * by);
    this.grooveTurnAt = null;
  }

  /**
   * 立っているときの体の向き（restYaw）を決める。目と首は先に新しい向きへ向ける（体は REST_LAG 秒おくれる）
   */
  private updateRest(m: Motion, dt: number, still: number): number {
    const set = (yaw: number, rate = REST_RATE) => {
      if (Math.abs(yaw - this.restTarget) < 0.05) return;
      this.restTarget = yaw;
      this.restSince = 0;
      this.restRate = rate;
    };
    this.restSince += dt;
    if (m.jump?.side) {
      // 横へ跳ぶ：跳ぶ側へ向いて、着地したあともその向きのまま立つ（#532）
      this.restYaw = this.restTarget = closest(m.jump.side * JUMP_SIDE_TURN, this.yaw);
      return this.restYaw;
    }
    if (m.sit && m.sit.k >= 1) {
      // 腰かけた：立ち上がったあとも、腰かけた向きのまま立つ（腰かける前の向きへ戻らない）
      this.restYaw = this.restTarget = closest(SIT_YAW * m.sit.face, this.restYaw);
      this.restPending = false;
      return this.restYaw;
    }
    if (this.walkWeight > 0) {
      // 歩いているあいだ：止まったら、歩いてきた向きのまま立つ（進む向きへ向ききってから、立つ向きを入れ替える）
      if (this.restPending && (this.walkWeight >= 0.98 || !this.walkOn)) {
        this.restYaw = this.restTarget = this.stopYaw;
        this.restPending = false;
      }
      this.restSince = REST_LAG;
      this.attendT = 0;
      this.wanderT = REST_WANDER[0] + Math.random() * (REST_WANDER[1] - REST_WANDER[0]);
      return this.restYaw;
    }
    // 壁に寄りかかるときは、横や後ろを向いたままだと顔から倒れるので、先に正面を向く
    if (m.idle?.act === "wallLean") {
      this.restTarget = closest(0, this.restTarget);
      this.restSince = Math.max(this.restSince, REST_LAG + dt);
    }
    // 立つ向きを変えてよいのは、立ったまま、ほかの向きが決まっている動きをしていないとき。居眠り・その場で眺める動き（idle.ts の GAZING）のあいだも変えない
    const free = still > 0.9 && !m.sit && !m.pocket && !m.cue && m.floating < 0.01 &&
      this.handsFront < 0.05 && this.facingScreen < 0.05 && m.crouch === 0 && m.idle?.act !== "doze" && m.idle?.act !== "wallLean" &&
      !(m.idle && GAZING.includes(m.idle.act));
    const l = m.look;
    // 見ているものへ、体も向ける。向ける先（toward）、見えているか（seen）、見つづけてから体を向けるまでの時間（wait）、
    // 向ききらずに首に任せる角度（slack）は、見ているもので変わる
    let toward = 0;
    let seen = false;
    let wait = ATTEND_TIME;
    let slack = 0;
    if (l?.human) {
      // 人間は正面（モニター側）にいる。話しかけるときなどは、顔が見えるくらいまで体も向ける（真正面までは向ききらない）
      toward = closest(0, this.restTarget);
      seen = l.body !== undefined;
      wait = l.body ?? 0;
      slack = HEAD_EASY;
    } else if (l?.screen) {
      // 画面の中の場所（GUI の側）：体の後ろにあっても気づく。首で楽に見られるところまで、体を向ける
      // 背中ばかり見せないよう、体は SCREEN_FACE より奥へは向けない
      const at = screenYaw((l.x - l.feetX) / PX_PER_METER, this.restTarget);
      toward = closest(clamp(at, -SCREEN_FACE, SCREEN_FACE), this.restTarget);
      seen = l.body !== undefined;
      wait = l.body ?? 0;
      slack = HEAD_EASY * 0.5;
    } else if (l) {
      // カーソルは、NEMU. と同じ画面の上にある：横にあるほど、そちらへ真横に近く向く
      toward = closest(clamp(Math.atan2((l.x - l.feetX) / PX_PER_METER, 0.6), -1.4, 1.4), this.restTarget);
      // 後ろにあって見えていないものには、気づかない（体を向けない）
      seen = Math.abs(toward - this.restTarget) < LOOK_BEHIND;
    }
    // 曲に乗っているあいだは、カーソルへは顔だけを向け、体は使う人の側へ向けておく
    const grooving = !!m.groove && !(m.groove.dance && !m.groove.dance.stay) && !l?.human && !l?.screen;
    this.attendT = seen && !grooving ? this.attendT + dt : 0;
    if (free && seen && this.attendT > wait) {
      // 見つづけているものへ体も向ける。少し動いたくらいでは向き直さない
      const off = toward - this.restTarget;
      if (Math.abs(off) > slack + 0.3) set(toward - Math.sign(off) * slack, l?.human ? TALK_RATE : undefined);
      this.wanderT = Math.max(this.wanderT, REST_WANDER[0]);
    } else if (free && m.groove && !m.groove.notice && !(m.groove.dance && !m.groove.dance.stay)) {
      this.faceUser(m.groove.beat, set);
      // 乗っているあいだに決まった向き直りは、あとからしない
      this.restTurnId = m.restTurn?.id ?? this.restTurnId;
    } else if (free && m.restTurn !== undefined) {
      // 立つ向きをいつ・どれだけ変えるかは、中間アニメーションのルール（actor/links.ts）が決める。ゆっくり足を踏みかえて回る
      if (m.restTurn && m.restTurn.id !== this.restTurnId) {
        this.restTurnId = m.restTurn.id;
        set(this.restTarget + m.restTurn.by, m.restTurn.rate);
      }
    } else if (free) {
      this.wanderT -= dt;
      if (this.wanderT <= 0) {
        // 360° のどの向きにもなる：いまの向きから、右か左へ REST_SHIFT のあいだの角度だけ回る（半回りまで）
        const shift = REST_SHIFT[0] + Math.random() * (REST_SHIFT[1] - REST_SHIFT[0]);
        set(this.restTarget + (Math.random() < 0.5 ? -shift : shift));
        this.wanderT = REST_WANDER[0] + Math.random() * (REST_WANDER[1] - REST_WANDER[0]);
      }
    }
    // 目と首が先に向き、体はおくれて追いつく
    const lead = this.restTarget - this.restYaw;
    if (Math.abs(lead) > 0.02 && !seen) {
      this.aimYaw += clamp(lead, -0.6, 0.6) * 0.7 * still;
      this.eyeX = clamp((lead * 0.7) / EYE_YAW, -1, 1) * still;
    }
    if (this.restSince > REST_LAG) this.restYaw += (this.restTarget - this.restYaw) * Math.min(1, dt * this.restRate);
    return this.restYaw;
  }

  /**
   * 待機のあいだの目：しぐさで首を回すときは、目が先に行き先を向く（首と目が同時に動くと、人形のように見える）。
   * ただ立っている・腰かけているあいだは、見る場所を小さく替える。カーソルなど見るものがあれば、そちらに任せる
   */
  private livingEyes(m: Motion, dt: number) {
    const { yaw, pitch } = this.idleHead;
    const last = this.idleHeadLast;
    const turning = dt > 0 && m.idle ? { yaw: (yaw - last.yaw) / dt, pitch: (pitch - last.pitch) / dt } : { yaw: 0, pitch: 0 };
    this.idleHeadLast = { yaw, pitch };
    const free = 1 - clamp(m.look ? (m.look.weight ?? 1) : 0, 0, 1);
    if (free <= 0) return;
    const lead = (speed: number, full: number) => clamp((speed * EYE_LEAD) / full, -EYE_LEAD_MAX, EYE_LEAD_MAX);
    this.eyeX += lead(turning.yaw, EYE_YAW) * free;
    this.eyeY -= lead(turning.pitch, EYE_PITCH) * free;
    // 待機のしぐさをしていないときだけ（しぐさの最中は、手もとや行き先を見ている）
    const idle = (m.idle ? 1 - idleWeight(m) : 1) * Math.max(m.rest, m.sit?.k ?? 0) * (1 - grooveAmount(m.groove)) * free;
    if (idle <= 0) return;
    const glance = glanceAt(m.time);
    this.eyeX += glance.x * idle;
    this.eyeY += glance.y * idle;
  }

  /**
   * 追いかけているとき・近くのカーソルを見るときは、頭と目をカーソルのほうへ向ける。
   * turned は、ほかの動きがもう胸と頭を回した角度（腰かけて顔を使う人のほうへ戻した分）。その分は差し引く
   */
  private lookAtCursor(m: Motion, turned = 0) {
    const c = m.look;
    if (!c) return;
    if (c.human) {
      // 人間は正面（モニター側）にいる。体が横や斜め後ろを向いていても、首と目が届くかぎり、そちらを見る。
      // 真後ろを向いているときは見ない（体を向けるのは updateRest）
      const yaw = wrap(-this.yaw - m.spin - turned);
      // ただし話しかけるとき（体も向ける）は、先に顔から振り向く
      const speaking = c.body !== undefined;
      const w = (c.weight ?? 1) * (speaking ? 1 : clamp((HUMAN_BEHIND - Math.abs(yaw)) / 0.5, 0, 1));
      this.aimYaw += yaw * w;
      if (speaking) this.aimQuick = Math.max(this.aimQuick, 0.6);
      this.aimPitch -= HUMAN_UP * w;
      const eyes = (c.eyes ?? 1) * clamp((HUMAN_BEHIND - Math.abs(yaw)) / 0.5, 0, 1);
      this.eyeX = clamp(yaw / EYE_YAW, -1, 1) * eyes;
      this.eyeY = clamp(HUMAN_UP / EYE_PITCH, -1, 1) * eyes;
      return;
    }
    const headY = c.groundY - (this.height - this.drop + (m.lift + this.rise + m.hop)) * PX_PER_METER;
    const dx = (c.x - c.feetX) / PX_PER_METER;
    const dy = (headY - c.y) / PX_PER_METER + 40 / 220; // 頭よりカーソルが上ならプラス（40 / 220 は、大きさ 100% で 40 CSS ピクセル）
    if (c.screen) {
      // 画面の中の場所は、体の後ろ側（画面の奥）にあるとして、そちらへ顔を向ける。
      // 体が正面を向いていて首だけでは向けないあいだは、見上げるだけにする
      // 気づいたもの（turn がある）は、顔がモニター側から見えるところまでで止める
      const at = c.turn === undefined ? Math.atan2(dx, -GAZE_DEPTH) : clamp(screenYaw(dx, this.yaw + m.spin), -SCREEN_FACE, SCREEN_FACE);
      const want = at - this.yaw - m.spin;
      const yaw = Math.atan2(Math.sin(want), Math.cos(want)); // -π〜π
      const near = clamp((2.4 - Math.abs(yaw)) / 0.6, 0, 1);
      // 気づいたもの（turn がある）へは、真後ろにあっても、体を回すほうへ肩ごしに顔を向ける。
      // そのあいだは、まだ見えていないので、あまり見上げない
      const reachable = c.turn === undefined ? near : 1;
      const w = c.weight ?? 1;
      this.aimPitch -= clamp(Math.atan2(dy, GAZE_DEPTH), -0.3, 0.75) * w * (c.turn === undefined ? 1 : 0.35 + 0.65 * near);
      this.aimYaw += softLimit(yaw, c.turn ?? 0.5) * reachable * w;
      // 目は、首が向ける範囲にあるときだけ向ける（体の後ろにあるものは、目では追えない）
      const eyes = (c.eyes ?? 0) * reachable;
      this.eyeX = clamp(yaw / EYE_YAW, -1, 1) * eyes;
      this.eyeY = clamp(Math.atan2(dy, GAZE_DEPTH) / EYE_PITCH, -1, 1) * eyes;
      return;
    }
    // 体が回っている分（使う人が回した分も）は差し引く
    const yaw = wrap(clamp(Math.atan2(dx, 1.2), -0.9, 0.9) - this.yaw - m.spin - turned);
    // カーソルは画面の手前にある。体が後ろを向いていて首では向けないときは、見ない（振り向いて見ようとはしない）
    const w = (c.weight ?? 1) * clamp((LOOK_BEHIND - Math.abs(yaw)) / 0.5, 0, 1);
    const pitch = clamp(Math.atan2(dy, 1.5), -0.5, 0.6);
    // 顔のごく近くにカーソルが入ったときは、一度だけ顎を引く（tuck）
    this.aimPitch += CLOSE_TUCK * (c.tuck ?? 0) - pitch * w;
    this.aimYaw += softLimit(yaw, 1.05) * w;
    // 目は頭より小さい角度で向ききるので、先にカーソルへ向く。体が横や後ろを向いているときは、目は向けない
    const facing = clamp((1.3 - Math.abs(yaw)) / 0.4, 0, 1) * (c.eyes ?? 1);
    this.eyeX = clamp(yaw / EYE_YAW, -1, 1) * facing;
    this.eyeY = clamp(pitch / EYE_PITCH, -1, 1) * facing;
  }

  /**
   * 腕を、下ろした形から angle の向き（ラジアン。右が 0、上が π/2）へ、k の度合いだけ回す。
   * 画面の右（+x）なら左腕、左なら右腕を使う（体の前で腕が交差しないように）。
   * lift はいま浮いている高さ（跳んでいるときは、少しひざをたたむ）
   */
  private pointArm(angle: number, k: number, lift: number, arm?: "left" | "right", distance?: number) {
    if (k <= 0) return;
    // 右か左か：決まっていなければ、角度が -π/2〜π/2 なら画面の右
    const right = arm ? arm === "left" : Math.cos(angle) >= 0;
    const bone = right ? "leftUpperArm" : "rightUpperArm";
    // 左腕は T ポーズで +x を向くので、z の角度がそのまま向き。右腕は -x を向くので π ずらす
    let target = right ? angle : angle - Math.PI;
    if (target > Math.PI) target -= Math.PI * 2;
    if (target < -Math.PI) target += Math.PI * 2;
    const r = this.pose_[bone]!;
    // 腕を伸ばすあいだは、歩く・しゃがむで足した前後の振りを消す
    r.x *= 1 - k;
    r.y *= 1 - k;
    r.z += (target - r.z) * k;
    const lower = this.pose_[right ? "leftLowerArm" : "rightLowerArm"];
    if (lower) {
      lower.multiplyScalar(1 - k);
      // 押す場所が腕の長さより近ければ、ひじを前に曲げて、画面の上で指先がちょうどそこに来るようにする
      // （上腕と前腕は同じ長さとみなす。前腕を前に θ 曲げると、見かけの腕の長さは半分＋半分×cos θ）
      if (distance !== undefined && distance < this.armLength) {
        const half = this.armLength / 2;
        const bend = Math.acos(clamp((distance - half) / half, 0, 1));
        // 前に曲げるのは、左腕は y が負、右腕は正（walkPose と同じ）
        lower.y += (right ? -bend : bend) * k;
      }
    }
    // ジャンプして押すときは、少しひざをたたむ（宙に浮いているので、腰は下げない）
    const tuck = Math.min(1, lift / 0.3) * 0.3;
    if (tuck > 0) bendLegs(this.pose_, this.rig, tuck);
  }
}
