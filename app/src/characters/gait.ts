import * as THREE from "three";
import { Spring } from "./gaze";
import { Leg, legsOf } from "./leap-feet";
import { soleOf, type Rig } from "./motion";

// 歩く・立ったまま向きを変えるときの足の運び。
//
// 人の足は、床に置いたら、次に上げるまで床の同じ場所に残る（滑らない）。体はその上を通りすぎていく。
// ここでは、足ごとに「床に置いた場所と向き」を覚えておき、体（足もと）が進んだ分だけ、足もとから見た場所を後ろへずらす。
// 足が体から遅れすぎたら上げて、体の進む先へ振り出し、かかとから置く。止まるときは、立つ形の場所へ足を置いてそろえる。
// 脚の形（ももとすねの角度）は、足首の場所から解く（leap-feet.ts の Leg）。
//
// 立っているときのポーズ（待機の動きなど）は、いままでどおり骨の角度で作る。ここで動かすのは、
// 「立っているときの足の場所」からのずれだけなので、ずれがなければ、もとのポーズと同じになる（つなぎ目ができない）。
//
// 長さはメートル、角度はラジアン。場所は、足もと（体を入れる入れ物。root）から見た x（画面の右）と z（手前）。

const G = 9.81;
/** 床についているあいだの足の場所（1 歩の長さとの比）：立つ場所の LAND 前に着き、LIFT 後ろで離れる（合わせて 1.2 = 両足がついている時間が 2 割）。LIFT のほうを大きくして、後ろの足で蹴って体を前へ送り、前の足に乗る */
const LAND = 0.42;
const LIFT = 0.78;
/** 1 歩の長さ = STEP_K × 脚のつけ根の高さ × (速さ² / (重力 × つけ根の高さ))^0.3。人の歩幅と速さの関係に合わせた */
const STEP_K = 1.085;
/** 1 歩の長さの上限（脚の長さとの比） */
const STEP_MAX = 0.95;
/** 足を振り出している時間（秒）の範囲 */
const SWING_MIN = 0.24;
const SWING_MAX = 0.4;
/** これより遅ければ、止まっているとみなす（メートル/秒） */
const V_MIN = 0.08;
/** 両足が床についている時間の下限（秒）。これより短い間隔で次の足を上げない */
const DOUBLE_MIN = 0.03;
/** 振り出した足首を上げる高さ：BASE ＋ 歩幅に合わせて PER_STEP まで（メートル） */
const LIFT_BASE = 0.035;
const LIFT_PER_STEP = 0.02;
/** 足の向きを変えながら置くときに、さらに上げる高さ（メートル。足先が床をこすらないように） */
const LIFT_TURN = 0.04;
/** 離れる前に、つま先を床に残して上げるかかとの角度（いちばん大きいとき）と、遅れがこの範囲で上がりきる（メートル） */
const HEEL_OFF = 0.62;
/** 歩いているあいだは、床を蹴って体を前へ送るぶん、かかとをさらにこれだけ高く上げる */
const PUSH_OFF = 0.13;
const HEEL_OFF_LAG = [0.07, 0.3] as const;
/** かかとから着くときの、つま先を上げている角度（1 歩が STRIKE_STEP メートルのとき）と、足の裏全体がつくまでの時間（秒） */
const HEEL_STRIKE = 0.3;
const STRIKE_STEP = 0.5;
const STRIKE_TIME = 0.13;
/**
 * 止まる場所の足の位置まで、ふつうの 1 歩からこれだけ（1 歩の長さとの比）足りないだけなら、そこへ直接置く。
 * 大きくすると、止まる前の 1 歩が大股になって腰が沈む。足りない分は、次の小さい 1 歩で埋める
 */
const SNAP = 0.1;
/** 止まっているとき、足が立つ形からこれだけずれていたら踏み直す（メートル・ラジアン） */
const SETTLE_POS = 0.025;
const SETTLE_YAW = 0.2;
/** 片足を踏み直したあと、もう片方もこれだけずれていたら踏み直す。これより小さいずれは、踏まずに少しずつ寄せる */
const FOLLOW_POS = 0.012;
const FOLLOW_YAW = 0.08;
/** 体の向きを変えはじめてから、足を踏みかえはじめるまでに体が回る角度 */
const TURN_START = 0.05;
/**
 * 立ったまま大きく向きを変えるとき（半回りまで）、1 歩で向き終わりの向きへ足を置くと、脚がねじれて交差する。
 * 人が振り向くときのように、何歩かに分けて回る：
 * - 1 歩で開くのは、床に残っているほうの足から TURN_OPEN まで、いまの体の向きから TURN_AHEAD まで
 * - 2 歩め からは、体がその足より TURN_LAG だけ先へ回ってから上げる（体がほぼ向き終わったら、残りをそろえる）
 */
const TURN_OPEN = 1.6;
const TURN_AHEAD = 1.3;
const TURN_LAG = 0.3;
const TURN_DONE = 0.25;
/** 歩き出す 1 歩めを、足もとが動き出す前に踏み出す長さ（メートル） */
const FIRST_STEP = 0.14;
/** 足を上げるときの進み（着くところが 1）。両足が WIDE（メートル）開いていれば LIFTED、そろって立っているところからなら、足が体の横を通るところ PASSING から始める */
const LIFTED = 0.6;
const PASSING = 0.8;
const WIDE = 0.4;
/** これより遅いあいだは、進みを振り出している足に合わせる（メートル/秒） */
const CYCLE_SPEED = 1;
/** 歩き出す前に踏みかえた足は、これだけのあいだ、もう一度は踏み直さない（秒） */
const OPENED = 0.6;
/** 歩き出すとき、体重をかける足のほうへ体を寄せる割合と上限（メートル）、寄せるばねの時間（秒）、これより速くなったら寄せない速さ（メートル/秒） */
const BEAR = 0.45;
const BEAR_MAX = 0.05;
const BEAR_TIME = 0.09;
const BEAR_SPEED = 0.7;
/** 脚が伸びきって、腰をこれより下げないと届かなくなった足は、早めに上げる（メートル） */
const STRETCH = 0.03;
/** 足がそろった（ずれがない）とみなす大きさ */
const EPS_POS = 0.004;
const EPS_YAW = 0.012;
/** 歩いているあいだ、伸びきる長さの手前のこの割合から、なめらかに頭打ちにする（ひざは、伸びきる前後で角度が急に変わる） */
const SOFT_REACH = 0.025;
/** 脚が届かなくなる分だけ腰を下げる速さ（1/秒） */
const HARD_RATE = 30;
/** ひざを伸ばしきらない高さへ、腰を寄せるばねの時間（秒） */
const DROP_TIME = 0.1;
/** 歩いているあいだ、ひざを伸ばしきらない（脚の長さのこの割合までで届くよう、腰を下げる） */
const SOFT_KNEE = 0.99;
/** ほかの動きに切り替わったとき、足の場所をもとのポーズへ戻す時間（秒） */
const FADE = 0.12;

/** 振り出した足の高さの形 k³(1-k)⁴ のいちばん大きい値（k = 3/7 のとき）。これで割って 0〜1 にする */
const SWING_PEAK = Math.pow(3 / 7, 3) * Math.pow(4 / 7, 4);

const UP = new THREE.Vector3(0, 1, 0);
const X = new THREE.Vector3(1, 0, 0);
const smooth = (x: number) => {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
};
const smoother = (k: number) => k * k * k * (10 + k * (6 * k - 15));
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
/**
 * 向きの差。体の向きは -π〜π に丸めずに続けて渡されるので、そのままの差を使う（半回りより大きく回るときも、体と同じ回り方をする）。
 * 1 回り近くずれているとき（向きを置き直したあとなど）だけ、-π〜π に直す
 */
const turnBy = (d: number) => (Math.abs(d) > Math.PI * 1.5 ? wrap(d) : d);

interface Swing {
  /** 上げたときの場所・向き・足の傾き */
  fromX: number;
  fromZ: number;
  fromYaw: number;
  fromPitch: number;
  /** 置く場所・向き */
  toX: number;
  toZ: number;
  toYaw: number;
  /** 進み（0〜1）と、置くまでの残りの時間（秒） */
  k: number;
  left: number;
  /** 足首を上げる高さと、かかとから着くときにつま先を上げる角度 */
  lift: number;
  strike: number;
  /** 上げたときの、歩きの周期の進み（着くところが 1） */
  base: number;
  /** 止まる場所（立つ形）へ置く 1 歩 */
  final: boolean;
}

interface Foot {
  /** 床に置いた場所と、つま先の向き */
  x: number;
  z: number;
  yaw: number;
  /** 床に置いてからの時間（秒）と、置いたときにつま先を上げていた角度 */
  age: number;
  strike: number;
  /** 立つ形の場所に置いてある */
  final: boolean;
  swing: Swing | null;
}

export interface GaitInput {
  dt: number;
  /** このフレームで、足もとが動いた量 */
  moveX: number;
  moveZ: number;
  /** 立っているときの足の向き（体の向きから、待機の動きで上半身だけひねっている分を除いたもの）。-π〜π に丸めない */
  yaw: number;
  /** 歩いて向かっている先が分かっているとき：残りの距離（足もとから見たベクトル）、着くまでの時間、着いたあとの足の向き */
  stop: { x: number; z: number; eta: number; yaw: number } | null;
  /** 立ったまま向きを変えているとき：向き終わったあとの足の向き。していなければ null */
  turnTo: number | null;
  /** 歩く・立って向きを変える以外の脚の動き（ジャンプ、しゃがむ、腰かけるなど）をしているあいだは false */
  enabled: boolean;
  /** 同じ速さの歩きに対する歩幅の比（なければ 1） */
  strideScale?: number;
}

/** 足首の場所と、足の向き（どちらも足もとから見た値） */
export interface AnklePut {
  at: THREE.Vector3;
  turn: THREE.Quaternion;
}

export class Gait {
  private readonly legs: Leg[];
  private readonly sole: NonNullable<Rig["sole"]>;
  private readonly feet: Foot[];
  /** 脚のつけ根の高さと、脚の長さ */
  private readonly hipHeight: number;
  private readonly legLength: number;
  private engaged = false;
  /** 引き継いだばかりで、足の場所に、もとのポーズのずれ（solve の dev）が入ったままになっている */
  private adopting = false;
  private weight = 0;
  /** 前のコマで、足を運べる形で立っていた */
  private stood = false;
  private velX = 0;
  private velZ = 0;
  private dirX = 1;
  private dirZ = 0;
  private stillT = 0;
  private readonly bearX = new Spring();
  private readonly bearZ = new Spring();
  private readonly dropSoft = new Spring();
  private dropHard = 0;
  /** 前のコマで、その足に届かせるために腰を下げる必要があった量 */
  private readonly stretch = [0, 0];
  private input: GaitInput | null = null;
  /** 足が着いたときの、cycle の合わせ残し */
  private cycleError = 0;
  /** 腕を振る大きさ（0〜1） */
  private swinging = 0;
  /** 足の運びの進み（1 で左右 1 歩ずつ。0 で左足が、0.5 で右足が床に着く） */
  cycle = 0;
  /** 進む速さ（メートル/秒）と、速さの変わり方（メートル/秒²。プラスで加速） */
  speed = 0;
  accel = 0;
  /** 左足が右足よりどれだけ前にあるか（-1〜1。腕の振りと腰のひねりに使う） */
  stride = 0;
  /** 足を運んでいる度合い（0〜1。歩く・踏み直すあいだ 1） */
  stepping = 0;
  /** 最後に置いた足首の場所と向き（左・右の順。足もとから見た値）と、そのために腰を下げた量。ほかの歩き方へ引き継ぐのに使う */
  put: AnklePut[] = [];
  sunk = 0;

  constructor(rig: Rig, body: THREE.Object3D) {
    this.legs = legsOf(rig, body);
    this.sole = soleOf(rig);
    this.feet = this.legs.map((leg) => ({ x: leg.rest.x, z: leg.rest.z, yaw: 0, age: 1, strike: 0, final: true, swing: null }));
    const leg = this.legs[0];
    this.legLength = leg ? leg.thigh + leg.shin : 1;
    this.hipHeight = leg ? this.legLength + leg.rest.y : 1;
  }

  /** 両脚がそろっていて、足の運びを解ける体 */
  get available(): boolean {
    return this.legs.length === 2;
  }

  /** 足を床に残している（もとのポーズに上書きしている） */
  get active(): boolean {
    return this.engaged && this.weight > 0;
  }

  /** 足を床に残している重み（0〜1）。ほかの脚の動きへ引き継ぐあいだ、1 から 0 へ下がる */
  get hold(): number {
    return this.active ? this.weight : 0;
  }

  /** 進む向きへ踏み出した足が、いま床に着いたところ（両足が床についている）なら、その足（0 が左、1 が右）。ほかのときは -1 */
  get landed(): number {
    if (!this.active || this.speed < V_MIN || this.feet.some((foot) => foot.swing || foot.final)) return -1;
    return this.feet.findIndex((foot) => foot.age < 0.02);
  }

  /** 歩き出すとき、体重をかける足のほうへ体を寄せている量（足もとから見た値） */
  get bear(): { x: number; z: number } {
    return { x: this.bearX.value, z: this.bearZ.value };
  }

  /** 床についている足の向き（足の運びに任せていないとき・両足とも浮いているときは空） */
  get plantedYaws(): number[] {
    return this.active ? this.feet.filter((foot) => !foot.swing).map((foot) => foot.yaw) : [];
  }

  /** 両足の、進む向きにそった開き（メートル） */
  get spread(): number {
    const [a, b] = this.feet;
    return a && b ? Math.abs((a.x - b.x) * this.dirX + (a.z - b.z) * this.dirZ) : 0;
  }

  /** 足のずれを消して、もとのポーズに戻す（動きを途中で作り直すとき） */
  reset() {
    this.engaged = false;
    this.adopting = false;
    this.weight = 0;
    this.velX = this.velZ = 0;
    this.speed = this.accel = this.stride = this.stepping = this.dropHard = this.swinging = 0;
    this.dropSoft.reset();
    this.bearX.reset();
    this.bearZ.reset();
    this.input = null;
  }

  /** ほかの歩き方から引き継ぐ：足首が ankles（左・右の順。足もとから見た場所）にあり、腰を drop だけ下げているところから、足をそろえる */
  take(ankles: readonly { x: number; z: number }[], yaw: number, drop = 0) {
    if (!this.available) return;
    this.reset();
    this.plantHome(yaw);
    this.feet.forEach((foot, index) => {
      foot.x = ankles[index].x;
      foot.z = ankles[index].z;
      foot.final = false;
    });
    this.dropSoft.reset(drop);
    this.adopting = true;
    this.engaged = true;
    this.weight = 1;
    this.stillT = 0;
  }

  /** 立っているときの足首の場所（体の向きが yaw のとき） */
  private home(index: number, yaw: number, out: { x: number; z: number }) {
    const rest = this.legs[index].rest;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    out.x = rest.x * c + rest.z * s;
    out.z = -rest.x * s + rest.z * c;
    return out;
  }

  /** その速さで歩くときの 1 歩の長さ */
  private stepLength(speed: number): number {
    if (speed <= 0) return 0;
    const froude = (speed * speed) / (G * this.hipHeight);
    const scale = this.input?.strideScale ?? 1;
    return Math.min(STEP_K * this.hipHeight * Math.pow(froude, 0.3) * scale, STEP_MAX * this.legLength);
  }

  /** 足の運びを 1 フレーム進める（足をいつ上げて、どこへ置くかを決める）。骨は動かさない */
  advance(f: GaitInput) {
    if (!this.available || f.dt <= 0) return;
    const dt = f.dt;
    // 足もとが一度に大きく動いた（場所を置きかえた）ときは、歩いたことにしない
    if (Math.hypot(f.moveX, f.moveZ) > Math.max(0.2, 8 * dt)) {
      this.reset();
      return;
    }
    this.input = f;
    const before = this.speed;
    this.velX += (f.moveX / dt - this.velX) * Math.min(1, dt * 25);
    this.velZ += (f.moveZ / dt - this.velZ) * Math.min(1, dt * 25);
    this.speed = Math.hypot(this.velX, this.velZ);
    this.accel += ((this.speed - before) / dt - this.accel) * Math.min(1, dt * 10);
    if (this.speed > 0.03) {
      this.dirX = this.velX / this.speed;
      this.dirZ = this.velZ / this.speed;
    }
    const moving = this.speed >= V_MIN;
    const leaving = f.stop !== null && Math.hypot(f.stop.x, f.stop.z) > 0.01;
    if (leaving && !moving) {
      // 歩き出す前から、向かう先の向きは分かっている
      const d = Math.hypot(f.stop!.x, f.stop!.z);
      this.dirX = f.stop!.x / d;
      this.dirZ = f.stop!.z / d;
    }

    if (!f.enabled) {
      // ほかの脚の動きが始まった：足の場所をもとのポーズへ戻して、任せる
      // 足がもうそろっていて、残りが腰の沈みのわずかな分だけなら、すぐ任せる（混ぜているあいだ、支えている足が床をすべる）
      const done = this.settled(f.yaw) && this.dropSoft.value < 0.002;
      this.weight = done ? 0 : Math.max(0, this.weight - dt / FADE);
      if (this.weight === 0) this.reset();
    } else if (!this.engaged) {
      this.plantHome(f.yaw);
      const turning = f.turnTo !== null && Math.abs(turnBy(f.turnTo - f.yaw)) > FOLLOW_YAW;
      if (moving || leaving || turning || Math.abs(f.moveX) + Math.abs(f.moveZ) > 1e-7) {
        this.engaged = true;
        // 立っていた足から始めるなら、足はもう床にあるので、はじめのコマから残す（ほかの脚の動きのあとだけ、なめらかに混ぜる）
        if (this.stood) this.weight = 1;
        this.stillT = 0;
      }
    }
    this.stood = f.enabled;
    if (!this.engaged) {
      this.stepping += (0 - this.stepping) * Math.min(1, dt * 10);
      this.swinging = 0;
      this.stride += (0 - this.stride) * Math.min(1, dt * 10);
      return;
    }
    if (f.enabled) this.weight = Math.min(1, this.weight + dt / FADE);

    // 床に置いた足は、床の同じ場所に残る：足もとが進んだ分だけ、足もとから見た場所が後ろへずれる
    for (const foot of this.feet) {
      foot.x -= f.moveX;
      foot.z -= f.moveZ;
      foot.age += dt;
      const sw = foot.swing;
      if (!sw) continue;
      sw.fromX -= f.moveX;
      sw.fromZ -= f.moveZ;
      sw.toX -= f.moveX;
      sw.toZ -= f.moveZ;
    }
    const step = this.stepLength(this.speed);
    const lifted = this.feet.findIndex((foot) => foot.swing);
    const swing = this.feet[lifted]?.swing;
    if (swing && this.speed < CYCLE_SPEED) {
      // 歩き出しと止まるところは、進んだ距離が歩幅に合わないので、振り出している足の進みに合わせる（腕が足と逆に出るように）
      const off = lifted / 2 + swing.base + (1 - swing.base) * swing.k - this.cycle;
      this.cycle = (this.cycle + (off - Math.round(off)) * Math.min(1, dt * 12) + 1) % 1;
      this.cycleError = 0;
    } else if (moving) {
      const fix = this.cycleError * Math.min(1, dt * 8);
      this.cycleError -= fix;
      this.cycle = (this.cycle + (this.speed * dt) / (2 * Math.max(step, 0.1)) + fix + 1) % 1;
    }
    this.stillT = moving ? 0 : this.stillT + dt;

    // 振り出している足：置く場所を、いまの速さに合わせて直す（着く直前は変えない）。時間が来たら置く
    this.feet.forEach((foot, index) => {
      const sw = foot.swing;
      if (!sw) return;
      if (moving) {
        // 床についているほうの足が遅れすぎる前に置く（歩き出しで歩幅が合っていないときは、少し急いで運ぶ）
        const other = this.feet[1 - index];
        const at = this.home(1 - index, f.yaw, tmp_);
        const lag = (at.x - other.x) * this.dirX + (at.z - other.z) * this.dirZ;
        sw.left = Math.min(sw.left, Math.max(0.05, (LIFT * step * 1.06 - lag) / this.speed));
      }
      sw.k = sw.left <= dt ? 1 : sw.k + (dt * (1 - sw.k)) / sw.left;
      sw.left = Math.max(0, sw.left - dt);
      if (sw.k < 0.85) this.aim(index, sw, sw.left, step, f, Math.min(1, dt * 14));
      if (sw.k >= 1) {
        foot.x = sw.toX;
        foot.z = sw.toZ;
        foot.yaw = sw.toYaw;
        foot.age = 0;
        foot.strike = sw.strike;
        foot.final = sw.final;
        foot.swing = null;
        // 着いた足に、進みを合わせる（急に変えない）
        const off = index / 2 - this.cycle;
        this.cycleError = off - Math.round(off);
      }
    });

    // 次に上げる足を決める（歩いているときは、片足が床についているあいだだけ、もう片方を上げる）
    if (f.enabled && !this.feet.some((foot) => foot.swing)) {
      const index = this.pick(step, moving, leaving, f);
      if (index >= 0) this.lift(index, step, moving, f);
    }

    // 止まっていて、踏み直すほどでない小さなずれは、少しずつ寄せる
    if (f.enabled && !moving && !leaving && f.turnTo === null && !this.feet.some((foot) => foot.swing)) {
      this.feet.forEach((foot, index) => {
        const at = this.home(index, f.yaw, tmp_);
        const k = Math.min(1, dt * 6);
        foot.x += (at.x - foot.x) * k;
        foot.z += (at.z - foot.z) * k;
        foot.yaw += turnBy(f.yaw - foot.yaw) * k;
      });
      // そろって（どの足もずれていない）、歩きの腰の沈みも抜けたら、もとのポーズに任せる
      if (this.settled(f.yaw) && this.dropSoft.value < 0.001 && this.stepping < 0.02) {
        this.engaged = false;
        this.weight = 0;
      }
    }

    this.shiftWeight(f, moving, leaving);

    // 腕の振りに使う：左足が右足よりどれだけ前にあるか
    // （進む向きではなく、体の向きで測る。向きを変えながら歩き出すとき、進む向きで測ると左右が入れ替わる）
    const frontX = Math.sin(f.yaw);
    const frontZ = Math.cos(f.yaw);
    const ahead = this.feet.map((_, index) => {
      const at = this.place(index);
      return (at.x - this.homeX(index, f.yaw)) * frontX + (at.z - this.homeZ(index, f.yaw)) * frontZ;
    });
    // 遅らせると、腕が足に遅れて同じ側の手と足がいっしょに前へ出るので、なめらかにするのは歩き出しと止まるところの大きさだけ
    const busy = moving || this.feet.some((foot) => foot.swing) ? 1 : 0;
    this.swinging += (busy - this.swinging) * Math.min(1, dt * 12);
    this.stride = this.swinging * Math.min(1, Math.max(-1, (ahead[0] - ahead[1]) / Math.max(step, 0.3)));
    this.stepping += (busy - this.stepping) * Math.min(1, dt * 10);
  }

  /** 歩き出すとき、体重を移す：残る足へ寄ってから進む側の足を上げ、その足が着いたら、そちらへ乗りかえて進む */
  private shiftWeight(f: GaitInput, moving: boolean, leaving: boolean) {
    let x = 0;
    let z = 0;
    if (f.enabled && leaving && this.speed < BEAR_SPEED) {
      const swinging = this.feet.findIndex((foot) => foot.swing);
      const leading = this.leading(f.yaw);
      const on = swinging >= 0 ? 1 - swinging : moving || this.feet[leading].age < OPENED ? leading : 1 - leading;
      const foot = this.feet[on];
      const fade = BEAR * (1 - smooth(this.speed / BEAR_SPEED));
      const over = Math.min(1, BEAR_MAX / Math.max(1e-6, Math.hypot(foot.x, foot.z) * BEAR));
      x = foot.x * fade * over;
      z = foot.z * fade * over;
    }
    this.bearX.update(x, BEAR_TIME, 1, f.dt);
    this.bearZ.update(z, BEAR_TIME, 1, f.dt);
  }

  /** 進む側の足（歩き出すとき、こちらから出す。反対の足から出すと、脚が交差する） */
  private leading(yaw: number): number {
    const ahead = this.feet.map((_, index) => this.homeX(index, yaw) * this.dirX + this.homeZ(index, yaw) * this.dirZ);
    return ahead[0] >= ahead[1] ? 0 : 1;
  }

  private homeX(index: number, yaw: number) {
    return this.home(index, yaw, tmp_).x;
  }

  private homeZ(index: number, yaw: number) {
    return this.home(index, yaw, tmp_).z;
  }

  /** 両足を、立っている場所に置く（足を運んでいないあいだ） */
  private plantHome(yaw: number) {
    this.feet.forEach((foot, index) => {
      const at = this.home(index, yaw, tmp_);
      foot.x = at.x;
      foot.z = at.z;
      foot.yaw = yaw;
      foot.age = 1;
      foot.strike = 0;
      foot.final = true;
      foot.swing = null;
    });
  }

  /** どの足も、立っている場所からずれていない */
  private settled(yaw: number): boolean {
    return this.feet.every((foot, index) => {
      if (foot.swing) return false;
      const at = this.home(index, yaw, tmp_);
      return Math.hypot(at.x - foot.x, at.z - foot.z) < EPS_POS && Math.abs(wrap(yaw - foot.yaw)) < EPS_YAW;
    });
  }

  /** 次に上げる足（なければ -1） */
  private pick(step: number, moving: boolean, leaving: boolean, f: GaitInput): number {
    const feet = this.feet;
    if (feet.some((foot) => foot.age < DOUBLE_MIN)) return -1;
    const leading = this.leading(f.yaw);
    if (moving) {
      // 体から遅れている長さ（進む向きにそって）
      const lag = feet.map((foot, index) => {
        const at = this.home(index, f.yaw, tmp_);
        return (at.x - foot.x) * this.dirX + (at.z - foot.z) * this.dirZ;
      });
      // 歩き出し（両足とも、まだ体の下にある）：進む側の足から、すぐに出す
      if (Math.abs(lag[0]) < 0.06 && Math.abs(lag[1]) < 0.06 && lag[leading] > -0.02) return leading;
      // 踏みかえた足に体重が乗ったら、残っていた足を、すぐ前へ出す（向きを変えて歩き出す 1 歩め。待つと、体だけが先へ流れる）
      const other = 1 - leading;
      if (leaving && feet[leading].age < OPENED && feet[other].age >= OPENED && feet[other].final && lag[other] > -0.02) return other;
      const index = lag[0] >= lag[1] ? 0 : 1;
      if (lag[index] >= LIFT * step) return index;
      // 前の足が体の下へ戻ってきたら、後ろの足を上げる（速くなっていく途中は、歩幅が伸びる前に次の 1 歩を出す）
      if (lag[index] > 0.03 && lag[1 - index] >= -(1 - LIFT) * step) return index;
      // 脚が伸びきる前に上げる（足が進む向きを向いていないと、かかとを上げて伸ばせない）
      if (lag[index] > 0.05 && this.stretch[index] > STRETCH) return index;
      // 止まる場所に片足を置いたら、もう片方は着くのに間に合うように寄せる
      if (f.stop && feet[1 - index].final && !feet[index].final && f.stop.eta <= SWING_MAX) return index;
      return -1;
    }
    // 止まっている：立つ形（向きを変えているなら、向き終わった形）からずれている足を踏み直す
    const yaw = f.turnTo ?? f.yaw;
    const off = feet.map((foot, index) => {
      const at = this.home(index, yaw, tmp_);
      return { pos: Math.hypot(at.x - foot.x, at.z - foot.z), yaw: turnBy(yaw - foot.yaw) };
    });
    if (f.turnTo !== null) {
      // 体が回りはじめてから、足を踏みかえる
      const started = feet.some((foot) => Math.abs(turnBy(f.yaw - foot.yaw)) > TURN_START);
      const need = off.map((o) => o.pos > FOLLOW_POS || Math.abs(o.yaw) > FOLLOW_YAW);
      if (!started || (!need[0] && !need[1])) return -1;
      if (need[0] && need[1] && Math.abs(off[0].yaw - off[1].yaw) < 0.05) {
        // 1 歩め：これから歩き出すなら進む側の足、その場で向きを変えるなら回る側の足を先に開く
        if (leaving) return leading;
        const way = Math.sign(off[0].yaw);
        return way * this.legs[0].rest.x >= way * this.legs[1].rest.x ? 0 : 1;
      }
      // これから歩き出すときは、進む側の足だけ先に向ける（もう片方は、歩き出す 1 歩で前へ出す）
      if (leaving && (!need[leading] || feet[leading].age < OPENED)) return -1;
      const index = !need[1] || (need[0] && Math.abs(off[0].yaw) + off[0].pos * 4 >= Math.abs(off[1].yaw) + off[1].pos * 4) ? 0 : 1;
      if (!leaving) {
        // 2 歩め から：体がその足より先へ回ってから上げる（足だけ先に回りきらない）。体がほぼ向き終わったら、残りをそろえる
        const way = Math.sign(off[index].yaw) || 1;
        const behind = way * turnBy(f.yaw - feet[index].yaw);
        if (behind < TURN_LAG && Math.abs(turnBy(f.turnTo - f.yaw)) > TURN_DONE) return -1;
      }
      return index;
    }
    if (leaving) return -1; // これから歩き出す：動きはじめるのを待つ
    if (this.stillT < 0.05) return -1;
    const need = off.map((o) => o.pos > SETTLE_POS || Math.abs(o.yaw) > SETTLE_YAW);
    // 片足を踏み直したら、もう片方も小さいずれまでそろえる
    const follow = off.map((o, index) => feet[1 - index].age < 0.5 && (o.pos > FOLLOW_POS || Math.abs(o.yaw) > FOLLOW_YAW));
    const score = off.map((o, index) => (need[index] || follow[index] ? o.pos + 0.15 * Math.abs(o.yaw) : -1));
    if (score[0] < 0 && score[1] < 0) return -1;
    return score[0] >= score[1] ? 0 : 1;
  }

  /** 足を上げて、振り出しはじめる */
  private lift(index: number, step: number, moving: boolean, f: GaitInput) {
    const foot = this.feet[index];
    let time = 0.3;
    if (moving) {
      // 床に残るほうの足が、立つ場所の (1 - LAND) 歩ぶん後ろへ来たときに置く（左右の足の間隔がそろう）
      const other = this.feet[1 - index];
      const at = this.home(1 - index, f.yaw, tmp_);
      const lag = (at.x - other.x) * this.dirX + (at.z - other.z) * this.dirZ;
      time = Math.min(((1 - LAND) * step - lag) / Math.max(this.speed, 0.3), this.speed < 0.5 ? 0.34 : SWING_MAX);
    }
    const sw: Swing = {
      fromX: foot.x,
      fromZ: foot.z,
      fromYaw: foot.yaw,
      fromPitch: this.pitchOf(index, f.yaw),
      toX: foot.x,
      toZ: foot.z,
      toYaw: foot.yaw,
      k: 0,
      left: Math.min(SWING_MAX, Math.max(SWING_MIN, time)),
      lift: 0,
      strike: 0,
      base: LIFTED + (PASSING - LIFTED) * (1 - Math.min(1, this.spread / WIDE)),
      final: false,
    };
    this.aim(index, sw, sw.left, step, f);
    // 止まる場所へ置く最後の 1 歩は、体が止まるのに合わせる
    if (sw.final && f.stop && moving) sw.left = Math.min(SWING_MAX, Math.max(SWING_MIN, Math.min(sw.left, f.stop.eta)));
    foot.swing = sw;
    foot.final = false;
    // 歩き出す 1 歩めから、振り出した足に進みを合わせる
    if (this.stepping < 0.3) {
      this.cycle = (index / 2 + sw.base) % 1;
      this.cycleError = 0;
    }
  }

  /** 振り出した足を置く場所を決める。left は着くまでの時間（秒）、blend は置く場所を新しい見積もりへ寄せる割合（急に変えない） */
  private aim(index: number, sw: Swing, left: number, step: number, f: GaitInput, blend = 1) {
    const moving = this.speed >= V_MIN;
    let x: number;
    let z: number;
    let yaw: number;
    let final = false;
    if (moving) {
      // 着くときに体があるところの、LAND 歩ぶん前（速さや向きが変わっている途中なら、着くときの速さ・向きで見積もる）
      const at = this.home(index, f.turnTo ?? f.yaw, tmp_);
      const then = Math.max(0, this.speed + this.accel * left);
      const ahead = ((this.speed + then) / 2) * left + LAND * this.stepLength(then);
      x = at.x + this.dirX * ahead;
      z = at.z + this.dirZ * ahead;
      // 体が向きを変えている途中なら、向き終わったときの向きに置く
      yaw = f.turnTo ?? f.yaw;
      if (f.stop) {
        // 止まる場所の足の位置は越えない。あと少しで届くなら、そこへ直接置く
        const end = this.home(index, f.stop.yaw, tmp2_);
        const ex = f.stop.x + end.x;
        const ez = f.stop.z + end.z;
        const short = (ex - x) * this.dirX + (ez - z) * this.dirZ;
        if (short < SNAP * step + 0.02) {
          x = ex;
          z = ez;
          yaw = f.stop.yaw;
          final = true;
        }
      }
    } else {
      // その場で踏み直す：立つ形（向きを変えているなら、向き終わった形）の場所へ
      yaw = f.turnTo ?? f.yaw;
      if (f.turnTo !== null) {
        // 大きく回るときは、1 歩で開きすぎない（床に残っている足と、いまの体の向きから測る）
        const other = this.feet[1 - index];
        yaw = other.yaw + clamp(turnBy(yaw - other.yaw), -TURN_OPEN, TURN_OPEN);
        yaw = f.yaw + clamp(turnBy(yaw - f.yaw), -TURN_AHEAD, TURN_AHEAD);
      }
      const at = this.home(index, yaw, tmp_);
      x = at.x;
      z = at.z;
      final = true;
      const far = f.stop ? Math.hypot(f.stop.x, f.stop.z) : 0;
      if (f.stop && far > 0.01) {
        // これから歩き出す 1 歩め：足もとが動き出す前でも、行き先のほうへ踏み出す（近ければ、止まる場所へ置く）
        const ahead = Math.min(FIRST_STEP, far);
        if (far - ahead < 0.05) {
          const end = this.home(index, f.stop.yaw, tmp2_);
          x = f.stop.x + end.x;
          z = f.stop.z + end.z;
          yaw = f.stop.yaw;
        } else {
          x += this.dirX * ahead;
          z += this.dirZ * ahead;
          final = false;
        }
      }
    }
    sw.toX += (x - sw.toX) * blend;
    sw.toZ += (z - sw.toZ) * blend;
    sw.toYaw += (sw.fromYaw + turnBy(yaw - sw.fromYaw) - sw.toYaw) * blend;
    sw.final = final;
    x = sw.toX;
    z = sw.toZ;
    const length = Math.hypot(x - sw.fromX, z - sw.fromZ);
    const turn = Math.abs(sw.toYaw - sw.fromYaw);
    // 小さく置き直すだけなら、少ししか上げない
    sw.lift = (LIFT_BASE + LIFT_PER_STEP * Math.min(1, length / 0.8) + LIFT_TURN * Math.min(1, turn / 1.2)) * Math.min(1, 0.25 + length / 0.08 + turn / 0.6);
    // かかとから着くのは、前へ踏み出すときだけ（その場でそろえる・向きを変える 1 歩は、足の裏全体で置く）
    const forward = (x - sw.fromX) * Math.sin(sw.toYaw) + (z - sw.fromZ) * Math.cos(sw.toYaw);
    sw.strike = final ? 0 : HEEL_STRIKE * Math.min(1, Math.max(0, forward) / (2 * STRIKE_STEP));
  }

  /** 床についている足の傾き（プラスでかかとが上がる）：着いた直後はつま先が上がっていて、体から遅れるとかかとが上がる */
  private pitchOf(index: number, yaw: number): number {
    const foot = this.feet[index];
    const strike = foot.strike * (1 - smooth(foot.age / STRIKE_TIME));
    return this.heelOff(index, yaw, foot.x, foot.z, foot.yaw) - strike;
  }

  /** (x, z) に footYaw 向きで置いた足の、かかとを上げる角度：足が向いているほうへ体が先に行くほど、かかとが上がる */
  private heelOff(index: number, yaw: number, x: number, z: number, footYaw: number): number {
    const at = this.home(index, yaw, tmp_);
    const lag = (at.x - x) * Math.sin(footYaw) + (at.z - z) * Math.cos(footYaw);
    return (HEEL_OFF + PUSH_OFF * smooth(this.speed / 0.8)) * smooth((lag - HEEL_OFF_LAG[0]) / (HEEL_OFF_LAG[1] - HEEL_OFF_LAG[0]));
  }

  /** 足を p だけ傾けたとき（プラスでかかとが上がる）、床に残す点を動かさないための、足首の前後（足の向き）と上下のずれ */
  private tilt(p: number): { along: number; up: number } {
    const { toe, heel, ankle } = this.sole;
    const pivot = p >= 0 ? toe : -heel;
    return { along: pivot * (1 - Math.cos(p)) + ankle * Math.sin(p), up: pivot * Math.sin(p) - ankle * (1 - Math.cos(p)) };
  }

  /** いまの足の場所（床に置いたときの足首の場所。振り出している足は、その途中） */
  private place(index: number): { x: number; z: number; yaw: number; pitch: number; up: number } {
    const foot = this.feet[index];
    const sw = foot.swing;
    const out = place_;
    if (!sw) {
      out.x = foot.x;
      out.z = foot.z;
      out.yaw = foot.yaw;
      out.pitch = this.input ? this.pitchOf(index, this.input.yaw) : 0;
      out.up = 0;
      return out;
    }
    const k = sw.k;
    // 動き出しと止まりぎわを、向きを変えるより少しゆるめる
    const h = smooth(k) * 0.7 + smoother(k) * 0.3;
    out.x = sw.fromX + (sw.toX - sw.fromX) * h;
    out.z = sw.fromZ + (sw.toZ - sw.fromZ) * h;
    out.yaw = sw.fromYaw + (sw.toYaw - sw.fromYaw) * h;
    // 上げた直後（かかとが上がるところ）がいちばん高く、体の下を通るときは低く、置く前は床すれすれに運ぶ
    out.up = sw.lift * (0.65 * (k ** 3 * Math.pow(1 - k, 4)) / SWING_PEAK + 0.35 * Math.sin(Math.PI * k) ** 2);
    // 置くときの足の傾き：前へ踏み出すときは、つま先を上げてかかとから。後ろへ下がるときは、かかとを上げてつま先から
    // （置いたあとの傾き pitchOf と同じ決め方にして、置いた瞬間に傾きが変わらないようにする）
    const end = (this.input ? this.heelOff(index, this.input.yaw, sw.toX, sw.toZ, sw.toYaw) : 0) - sw.strike;
    out.pitch = sw.fromPitch + (end - sw.fromPitch) * smooth((k - 0.1) / 0.75);
    return out;
  }

  /**
   * 足首を置く場所を解いて、脚の形を決める（骨の角度を当てたあとに呼ぶ）。
   * root は体を入れる入れ物、yaw は advance に渡した足の向き。腰をさらに下げる量（メートル）を返す。
   * hold（0〜1）は、腰の傾きや揺れが足に伝わらないようにする度合い。sink は、足が届く高さよりさらに腰を下げる量（メートル）
   */
  solve(root: THREE.Object3D, yaw: number, dt: number, hold = 0, sink = 0, carry: { x: number; z: number } = ZERO): number {
    if (!this.active) return 0;
    const rootFacing = root.getWorldQuaternion(rootQ_);
    const rootInverse = rootInverse_.copy(rootFacing).invert();
    const walking = Math.max(Math.min(1, this.speed / 0.5), this.stepping);
    const soft = this.legLength * (1 - (1 - SOFT_KNEE) * walking);
    const hard = this.legLength - 0.0005;
    let needSoft = 0;
    let needHard = 0;
    if (this.adopting) {
      // 引き継いだ足首の場所から、下で足すもとのポーズのずれを引いておく（足が飛ばないように）
      this.adopting = false;
      this.legs.forEach((leg, index) => {
        const fk = root.worldToLocal(leg.foot.getWorldPosition(new THREE.Vector3()));
        const home = this.home(index, yaw, tmp_);
        this.feet[index].x -= fk.x - home.x - carry.x;
        this.feet[index].z -= fk.z - home.z - carry.z;
      });
    }
    const targets = this.legs.map((leg, index) => {
      const at = this.place(index);
      const home = this.home(index, yaw, tmp_);
      // もとのポーズで、足首が立っている場所からどれだけ動いているか（待機の動きでかかとを浮かせる、など）。それは残す
      const fk = root.worldToLocal(leg.foot.getWorldPosition(new THREE.Vector3()));
      const turn = at.yaw - yaw;
      const dev = dev_.set(fk.x - home.x - carry.x, 0, fk.z - home.z - carry.z).applyAxisAngle(UP, turn).multiplyScalar(1 - hold);
      const target = new THREE.Vector3(at.x + dev.x, fk.y + clamp(leg.rest.y - fk.y, -HOLD_UP, HOLD_UP) * hold + at.up, at.z + dev.z);
      // 足を傾けるとき：かかとを上げるならつま先を、つま先を上げるならかかとを、床の同じ場所に残す
      const p = at.pitch;
      const { along, up } = this.tilt(p);
      target.y += up;
      target.x += Math.sin(at.yaw) * along;
      target.z += Math.cos(at.yaw) * along;
      const facing = new THREE.Quaternion()
        .setFromAxisAngle(UP, turn)
        .multiply(
          rootInverse.clone().multiply(leg.foot.getWorldQuaternion(new THREE.Quaternion()))
            .slerp(new THREE.Quaternion().setFromAxisAngle(UP, yaw), hold),
        )
        .multiply(new THREE.Quaternion().setFromAxisAngle(X, p));
      const hip = root.worldToLocal(leg.upper.getWorldPosition(new THREE.Vector3()));
      const flat = (hip.x - target.x) ** 2 + (hip.z - target.z) ** 2;
      const down = hip.y - target.y;
      needSoft = Math.max(needSoft, down - Math.sqrt(Math.max(0, soft * soft - flat)));
      this.stretch[index] = down - Math.sqrt(Math.max(0, hard * hard - flat));
      needHard = Math.max(needHard, this.stretch[index]);
      // 踏み出した足が着く前から腰を下げはじめる（着く直前に、脚が伸びきって棒のようになったり、着いた瞬間に腰ががくんと下がったりしないように）
      const sw = this.feet[index].swing;
      if (sw && this.speed >= V_MIN) {
        // 着くまでに体が進む長さは、置く場所の見積もり（aim）と同じく、速くなる・遅くなる分も入れる。入れないと、歩き出しで腰を下げすぎる
        const run = ((this.speed + Math.max(0, this.speed + this.accel * sw.left)) / 2) * sw.left;
        // かかとから着くときは、足首が、足の裏全体で置いたときより少し後ろ・上にある
        const tip = this.tilt(-sw.strike);
        const far = (hip.x + this.dirX * run - sw.toX - Math.sin(sw.toYaw) * tip.along) ** 2 + (hip.z + this.dirZ * run - sw.toZ - Math.cos(sw.toYaw) * tip.along) ** 2;
        needSoft = Math.max(needSoft, (hip.y - leg.rest.y - tip.up - Math.sqrt(Math.max(0, soft * soft - far))) * smooth(sw.k / 0.5));
      }
      // ひざは、体の向きと足の向きのあいだへ曲げる
      const mid = yaw + turn / 2;
      const forward = new THREE.Vector3(Math.sin(mid), 0, Math.cos(mid)).applyQuaternion(rootFacing);
      return { leg, target, facing, forward };
    });
    // 腰の上下は、ひざを伸ばしきらない高さへなめらかに寄せる。脚が届かなくなる分は、もっと早く下げる（1 コマで下げきると、着いた瞬間に体ががくんとする）
    this.dropSoft.update(Math.max(0, needSoft), DROP_TIME, 2, dt);
    this.dropHard += (Math.max(0, needHard) - this.dropHard) * Math.min(1, dt * HARD_RATE);
    const drop = Math.max(this.dropSoft.value, this.dropHard) + sink;
    this.put = targets.map(({ target, facing }) => ({ at: target.clone(), turn: facing.clone() }));
    this.sunk = drop;
    for (const { leg, target, facing, forward } of targets) {
      // Actor があとで腰を下げる分を、いま解く足首の座標に織り込む
      target.y += drop;
      const hip = root.worldToLocal(leg.upper.getWorldPosition(new THREE.Vector3()));
      const far = hip.distanceTo(target);
      const room = this.legLength * SOFT_REACH * Math.min(1, walking);
      const near = hard - room;
      if (room > 1e-5 && far > near) target.sub(hip).multiplyScalar((near + room * (1 - Math.exp((near - far) / room))) / far).add(hip);
      leg.solve(root.localToWorld(target), facing.premultiply(rootFacing), forward, this.weight);
    }
    return drop * this.weight;
  }
}

/** 腰の傾きや揺れで動いた足首の高さを、床の高さへ戻す量の上限（メートル）。しゃがんで大きく上がった足首まで戻すと、足が床の下へもぐる */
const HOLD_UP = 0.05;
const ZERO = { x: 0, z: 0 };
const tmp_ = { x: 0, z: 0 };
const tmp2_ = { x: 0, z: 0 };
const place_ = { x: 0, z: 0, yaw: 0, pitch: 0, up: 0 };
const dev_ = new THREE.Vector3();
const rootQ_ = new THREE.Quaternion();
const rootInverse_ = new THREE.Quaternion();
