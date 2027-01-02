import type { Motion } from "../character";
import type { Feeling } from "./feelings";
import { Spring } from "./gaze";
import { chance } from "./human-beat";
import { type ArmShape, poseArmTo, swingOut } from "./idle-pose";
import { addRotation, FINGER_CHAINS, type Pose, type Rig } from "./motion";

// 返事を話しているあいだの、人型の体の動き。人は、口だけを動かして話さない：
// - 息をついで話し出すところと、声の大きいところで、小さくうなずく（うなずきは速く下がり、ゆっくり戻る）
// - ひと区切りごとに、首のかしげ・顔の向き・体の傾きを替える。頭が先に動き、体はあとからついてくる
// - ときどき、片手が前へ出て、話の区切りで下りる
// 話していないときは、使う人の話の途中の間で、1 回うなずく（Motion.nods）。
// 区切りは、声に合わせた口の形（Motion.lip）の、閉じているところで分ける。声がない（文字だけの）ときは、決まった範囲の間隔で分ける。

/** 口がこれより長く閉じていたら（秒）、次に開いたところを、新しい区切りとみなす */
const PAUSE = 0.16;
/** 区切りの、いちばん短い長さ（秒）と、声がないときの長さ（短いほう・長いほう） */
const PHRASE_MIN = 0.9;
const PHRASE = [1.3, 2.6] as const;
/** 声の大きいところでうなずくときに、前のうなずきからあける時間（秒） */
const NOD_GAP = 0.75;
/** うなずき 1 回：下がる・戻る時間（秒）と、下がる角度（ラジアン） */
const NOD = { down: 0.13, up: 0.34, angle: 0.075 };
/** 相手の話を聞いていて、うなずく大きさ（話しているときのうなずきの何倍か） */
const AGREE = 1.5;
/** 名前を呼ばれて耳を傾けるときの、首のかしげと体の前への傾き（ラジアン） */
const LEND = { tilt: 0.16, lean: 0.06 };
/** 区切りごとに替える、首のかしげ・顔の向き・体の傾き（ラジアン）と、追いかける時間（秒。頭より体が遅い） */
const POSE = { tilt: 0.1, turn: 0.09, lean: 0.03, head: 0.22, body: 0.42 };
/** 手を出す区切りの割合と、手の追いかける時間（秒） */
const HAND = { chance: 0.42, time: 0.24 };
/** 手を前へ出した形（並びは idle-pose.ts の ArmShape）。ひじを体のそばに置いたまま、前腕を前へ上げて、手のひらを少し上へ向ける */
const TALK_ARM: ArmShape = [-0.12, -0.08, 1.12, 0.12, 0.12, -0.35, 0.1, 0.1];
/** 気持ちごとの、動きの大きさ。書いていない気持ちは 1 */
const SIZE: Partial<Record<Feeling, number>> = { joy: 1.35, laugh: 1.35, surprise: 1.25, cheer: 1.25, sad: 0.55, worry: 0.7, drowsy: 0.45, shy: 0.75 };

/** ほかの動きが体を使っていて、話すしぐさをしないとき */
function occupied(m: Motion): boolean {
  return !!(m.tap || m.poke || m.low || m.leap || m.jump || m.scroll || m.cue || m.groove || m.idle || m.pocket || m.typing || m.headBump) || m.held > 0.01 || m.floating > 0.01;
}

export class TalkBody {
  /** 話している度合い（0〜1）と、手を使える度合い（0〜1） */
  private readonly on = new Spring();
  private readonly free = new Spring();
  private readonly tilt = new Spring();
  private readonly turn = new Spring();
  private readonly lean = new Spring();
  private readonly hand = new Spring();
  private readonly ear = new Spring();
  private phrase = 0;
  private side: "left" | "right" = "right";
  private want = { tilt: 0, turn: 0, lean: 0, hand: 0 };
  /** いまの区切り・口を閉じてから・うなずき始めてからの時間（秒） */
  private since = 0;
  private quiet = 1;
  private nod = 9;
  private nodSize = 1;
  private wide = false;
  /** 聞いているときのうなずき：これまでの回数と、始めてからの時間（秒） */
  private heard = 0;
  private agree = 9;

  /** 1 コマ進めて、ポーズに足す */
  pose(pose: Pose, rig: Rig, m: Motion) {
    const dt = m.dt;
    const talking = !!m.talking && !occupied(m);
    this.agree += dt;
    if ((m.nods ?? 0) !== this.heard) {
      this.heard = m.nods ?? 0;
      // 体重の乗せかえなどの待機の動きには、重ねてよい。うとうとしているあいだは、うなずかない
      const free = m.idle && m.idle.act !== "doze" && m.idle.act !== "nodOff" ? { ...m, idle: null } : m;
      if (!talking && !occupied(free)) this.agree = 0;
    }
    const yes = NOD.angle * AGREE * dipAt(this.agree);
    if (yes > 0) {
      addRotation(pose, "head", yes, 0, 0);
      addRotation(pose, "spine", 0.18 * yes, 0, 0);
    }
    const ear = this.ear.update(m.attending && !talking && !occupied({ ...m, idle: null }) ? 1 : 0, 0.15, 10, dt);
    if (ear > 0.002) {
      addRotation(pose, "head", 0, 0, LEND.tilt * ear);
      addRotation(pose, "spine", LEND.lean * ear, 0, 0);
    }
    const on = this.on.update(talking ? 1 : 0, 0.18, 20, dt);
    if (!talking && on < 0.002) {
      this.since = PHRASE_MIN;
      this.quiet = 1;
      this.nod = 9;
      this.want.hand = 0;
      this.hand.reset();
      return;
    }
    this.since += dt;
    this.nod += dt;
    if (talking) this.listen(m, dt);
    // 腰かけて手をついている・考えている・歩いている・撫でられているあいだは、手を出さない
    const handsFree = talking && !m.sit && !m.think && !m.pat && !m.headphones && !m.walk && m.crouch < 0.01 && m.hop === 0;
    const free = this.free.update(handsFree ? 1 : 0, 0.12, 20, dt);
    const size = (m.feeling && SIZE[m.feeling]) ?? 1;
    const { want } = this;
    const tilt = this.tilt.update(want.tilt * size, POSE.head, 3, dt) * on;
    const turn = this.turn.update(want.turn * size, POSE.head, 3, dt) * on;
    const lean = this.lean.update(want.lean * size, POSE.body, 2, dt) * on;
    const dip = dipAt(this.nod);
    const nod = NOD.angle * this.nodSize * size * dip * on;
    addRotation(pose, "head", nod, turn, tilt);
    addRotation(pose, "spine", 0.18 * nod + Math.abs(lean) * 0.4, 0.3 * turn, lean);

    // 手は、話しやめたら下ろす
    const hand = this.hand.update(talking ? want.hand : 0, HAND.time, 6, dt) * free;
    if (hand < 0.001 && want.hand === 0) return;
    // うなずきに合わせて、前腕も小さく下がる（手で拍をとる）
    const beat = 0.16 * dip * hand * size;
    const sign = this.side === "right" ? 1 : -1;
    poseArmTo(pose, this.side, TALK_ARM, hand);
    swingOut(pose, this.side, hand, 0.16);
    addRotation(pose, `${this.side}LowerArm`, 0, -sign * beat, 0);
    addRotation(pose, `${this.side}Shoulder`, 0, 0, -sign * 0.03 * hand);
    for (const [finger, chain] of FINGER_CHAINS.entries()) {
      if (finger === 0) continue;
      chain.forEach((name) => rig.bones[`${this.side}${name}`] && addRotation(pose, `${this.side}${name}`, 0, 0, -sign * 0.2 * hand));
    }
  }

  /** 声の区切りと、大きいところを聞き分けて、次の形とうなずきを決める */
  private listen(m: Motion, dt: number) {
    const lip = m.lip;
    const open = !!lip && lip.level > 0;
    const wide = !!lip && lip.level === 2;
    const started = lip
      ? open && this.quiet > PAUSE && this.since >= PHRASE_MIN
      : this.since > PHRASE[0] + (PHRASE[1] - PHRASE[0]) * (0.5 + 0.5 * chance(this.phrase, 41)) || this.phrase === 0;
    if (started) this.next();
    else if (wide && !this.wide && this.nod > NOD_GAP) this.dip(0.7);
    this.wide = wide;
    this.quiet = open ? 0 : this.quiet + dt;
  }

  /** 次の区切り：首・顔・体の向きを替え、ときどき手を出す */
  private next() {
    const n = ++this.phrase;
    this.since = 0;
    this.want.tilt = POSE.tilt * chance(n, 42);
    this.want.turn = POSE.turn * chance(n, 43);
    this.want.lean = POSE.lean * chance(n, 44);
    const raise = (1 + chance(n, 45)) / 2 < HAND.chance;
    // 手を替えるのは、前の手が下りてから（途中で左右が入れかわると、手が飛ぶ）
    if (raise && this.hand.value < 0.02) this.side = chance(n, 46) > -0.15 ? "right" : "left";
    this.want.hand = raise ? 0.8 + 0.2 * chance(n, 47) : 0;
    if (this.nod > NOD.down + NOD.up) this.dip(1);
  }

  private dip(size: number) {
    this.nod = 0;
    this.nodSize = size * (0.85 + 0.3 * chance(this.phrase, 48));
  }
}

/** うなずき始めてから t 秒の、下がっている度合い（0〜1） */
function dipAt(t: number): number {
  return t < NOD.down ? ease(t / NOD.down) : 1 - ease((t - NOD.down) / NOD.up);
}

function ease(t: number): number {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
}
