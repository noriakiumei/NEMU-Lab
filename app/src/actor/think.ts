import type { Think } from "../character";

// 考え中（状態が thinking のあいだ。ani_考え中）の時間割。いつ考えるポーズに入り、いつ首をかしげ直し、どこへ目を泳がせるかだけを決める。
// 見せ方（骨・顔・形）はキャラの体に任せる（人型は characters/think-pose.ts）。
//
// 人が考えるときの動きをもとにした（ディズニーのアニメーション12原則で言うと）：
// - タメ（anticipation）：手をあごへ上げる前に、ふっと息を吸って少し沈む（ready）
// - ゆっくり入ってゆっくり止まる（slow in / slow out）：入るのは約 0.9 秒でゆっくり、抜けるのは少し速く
// - 重なり・あと追い（overlapping / follow through）：首をかしげ直すと、ばねで少し行きすぎてから止まる（tilt）。
//   頭が先に動き、腕はあとから追いかける（体の側で時間をずらす）
// - 副次的な動き（secondary action）：あごに当てた指で、ときどきとんとんする（tap）。目が上や横へ泳ぐ（gaze）
// - 抜けるとき：考えがまとまったように、ぱっと顔を上げる（release）

/** 状態が thinking になってから、考えるポーズに入りはじめるまで（秒）。AI が道具を続けて呼ぶとき、ポーズが細かく出入りしないように */
const ENTER_DELAY = 0.25;
/** 入りきるまでと、抜けきるまでの時間（秒） */
const IN_TIME = 0.9;
const OUT_TIME = 0.55;
/** タメ（息を吸って沈む）の長さ。入りはじめの、この割合のあいだ */
const READY = 0.35;
/** 首をかしげ直すあいだ（秒。この範囲でばらつかせる） */
const BEAT_MIN = 3.2;
const BEAT_MAX = 5.5;
/** 首のかしげのばね：かたさと、ゆれの止まりやすさ（1 で行きすぎない。小さいほど行きすぎる） */
const TILT_STIFF = 26;
const TILT_DAMP = 0.42;
/** 指でとんとんする回数と、1回の長さ（秒） */
const TAPS = 3;
const TAP_TIME = 0.3;
/** ぱっと顔を上げる余韻の長さ（秒）。これより短く考えただけなら出さない */
const RELEASE_TIME = 0.6;
const RELEASE_MIN = 1.2;

/** 考える1拍：首をかしげる向き（1 で手の側、マイナスで反対）と、目を向ける先（x：手と反対の横がプラス、y：上がプラス） */
interface Beat {
  tilt: number;
  gaze: { x: number; y: number };
  /** この拍で指をとんとんするか */
  tap: boolean;
}

/** 拍の並び。人は考えるとき、上のほう・横を見て、ときどき反対へかしげ直したり、少し下を見て考えをまとめたりする */
const BEATS: readonly Beat[] = [
  { tilt: 1, gaze: { x: 0.55, y: 0.75 }, tap: false },
  { tilt: 0.7, gaze: { x: 0.2, y: 0.9 }, tap: true },
  { tilt: -0.55, gaze: { x: -0.6, y: 0.6 }, tap: false },
  { tilt: 0.85, gaze: { x: 0.35, y: -0.15 }, tap: true },
];

export class ThinkClock {
  constructor(private readonly random = Math.random) {}

  private think: Think | null = null;
  /** 状態が thinking になってからの時間（秒） */
  private asked = 0;
  /** 入っている度合い（時間に比例して進む。k はこれをなめらかに曲げたもの） */
  private u = 0;
  /** 入りはじめたところから、タメを出しているか */
  private entering = false;
  private beat = 0;
  private beatLeft = 0;
  private tiltV = 0;
  /** 指でとんとんしはじめてからの時間（秒。マイナスは始めるまでの待ち）。とんとんしていなければ null */
  private tapT: number | null = null;
  private releaseT = -1;
  private side: 1 | -1 = 1;

  /** いまの考え中の様子。考えていなければ null */
  get motion(): Think | null {
    return this.think;
  }

  /** 入っている度合い（0〜1） */
  get amount(): number {
    return this.think?.k ?? 0;
  }

  /**
   * 1 コマ進める。thinking は状態が考え中か、ok はほかの動きをしていなくて考えるポーズを出せるか。
   * ほかの動き（押す・歩く・撫でられるなど）が来たら、抜けてから、そちらをさせる
   */
  update(dt: number, thinking: boolean, ok: boolean): Think | null {
    this.asked = thinking ? this.asked + dt : 0;
    const want = thinking && ok && this.asked >= ENTER_DELAY;
    const before = this.u;
    if (want) {
      if (before === 0) this.begin();
      this.u = Math.min(1, this.u + dt / IN_TIME);
    } else {
      this.u = Math.max(0, this.u - dt / OUT_TIME);
      this.entering = false;
      // 考えていた途中で抜けたら、ぱっと顔を上げる（すぐ別の動きが来たときや、ほんの少しだけ考えたときは出さない）
      if (before >= 1 && ok && this.think && this.think.t > RELEASE_MIN) this.releaseT = 0;
    }
    const th = this.think;
    if (!th) return null;
    if (this.u <= 0 && this.releaseT < 0) {
      this.think = null;
      return null;
    }
    th.t += dt;
    th.k = this.u * this.u * (3 - 2 * this.u);
    // タメ：入りはじめに、ふっと息を吸って少し沈み、それから手を上げる
    th.ready = this.entering && this.u < READY ? Math.sin((Math.PI * this.u) / READY) : 0;
    if (this.u >= READY) this.entering = false;

    // 拍を進める：首をかしげ直し、目の向きを変える
    this.beatLeft -= dt;
    if (this.beatLeft <= 0 && th.k >= 1) this.nextBeat();
    const b = BEATS[this.beat];
    // 首のかしげは、ばねで追いかける（少し行きすぎてから止まる）
    const w = TILT_STIFF;
    const accel = w * (b.tilt - th.tilt) - 2 * TILT_DAMP * Math.sqrt(w) * this.tiltV;
    this.tiltV += accel * dt;
    th.tilt += this.tiltV * dt;
    // 目は、ぱっと動いて止まる（体の側で追いかける）。体の右手は画面の左にあるので、手と反対の横は画面の右
    th.gaze = { x: b.gaze.x * this.side, y: b.gaze.y };
    // 指でとんとん：拍のはじめから少しして、何回か
    if (this.tapT !== null) {
      this.tapT += dt;
      const n = Math.max(0, this.tapT) / TAP_TIME;
      th.tap = n < TAPS ? Math.sin(Math.PI * (n % 1)) : 0;
      if (n >= TAPS) this.tapT = null;
    } else {
      th.tap = 0;
    }
    // 抜けたあとの余韻
    if (this.releaseT >= 0) {
      this.releaseT += dt;
      th.release = Math.sin(Math.PI * Math.min(1, this.releaseT / RELEASE_TIME));
      if (this.releaseT >= RELEASE_TIME) this.releaseT = -1;
    } else {
      th.release = 0;
    }
    if (!want) th.tap = 0;
    return th;
  }

  /** やめる（つかまれた・登場や退場など、すぐ別の動きにするとき）。余韻も出さない */
  stop() {
    this.think = null;
    this.u = 0;
    this.releaseT = -1;
    this.tapT = null;
    this.entering = false;
  }

  private begin() {
    if (!this.think) {
      // 手をあごに当てる側は、毎回少し変える（右手が多め）
      this.side = this.random() < 0.7 ? 1 : -1;
      this.think = { k: 0, t: 0, side: this.side, tilt: 0, gaze: { x: 0, y: 0 }, tap: 0, ready: 0, release: 0 };
      this.tiltV = 0;
      this.beat = 0;
    }
    this.entering = true;
    this.releaseT = -1;
    this.beatLeft = BEAT_MIN + this.random() * (BEAT_MAX - BEAT_MIN);
  }

  private nextBeat() {
    this.beat = (this.beat + 1) % BEATS.length;
    this.beatLeft = BEAT_MIN + this.random() * (BEAT_MAX - BEAT_MIN);
    // 拍のはじめから少しして、とんとんする
    if (BEATS[this.beat].tap) this.tapT = -0.6;
  }
}
