// 顔の向き（首と頭）を、1 か所でまとめて決める。
// いろいろな動きが「あちらを見たい」と出した角度を足し合わせて、首が回る範囲におさめ、ばねで追いかける。
// - 限界の近くでは、だんだんゆっくりになる（限界でぴたっと止まらない）
// - 急に向いたり、急に戻ったりしない（見るものが出た・消えた瞬間に、顔が飛ばない）
// - 首だけでは足りない分は、体を向けて補う（humanoid.ts の updateRest）
// 決めた理由は docs/decisions/027-foot-planted-gait.md。

/** 首と頭で向ける角度の限界（ラジアン。体の正面から測る。up は見上げる側、down は見下ろす側） */
export const HEAD_RANGE = { yaw: 1.15, up: 0.8, down: 0.7 };
/** 首と頭だけで楽に向ける角度（ラジアン）。これより先を見つづけるときは、体も向ける */
export const HEAD_EASY = 0.6;
/** 限界のこの割合までは、そのまま向く。そこから先は、限界に近づくほど進みが小さくなる */
const KNEE = 0.55;
/** 顔を向けるばねの時間（秒。小さいほど速い）。quick は、指示された動きで、押す場所などをすぐ見るとき */
const HEAD_TIME = { calm: 0.16, quick: 0.13 };
/** 顔を向ける速さの上限（ラジアン/秒） */
const HEAD_SPEED = 5.5;

/** x を -limit〜limit におさめる。限界の近くでは、進みがだんだん小さくなる */
export function softLimit(x: number, limit: number, knee = KNEE): number {
  const k = limit * knee;
  const a = Math.abs(x);
  if (a <= k) return x;
  return Math.sign(x) * (k + (limit - k) * Math.tanh((a - k) / (limit - k)));
}

/** ばねで target を追いかける値（行きすぎない。臨界減衰のばね） */
export class Spring {
  value = 0;
  private velocity = 0;

  update(target: number, time: number, maxSpeed: number, dt: number): number {
    if (dt <= 0) return this.value;
    const omega = 2 / Math.max(1e-4, time);
    const x = omega * dt;
    const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
    const most = maxSpeed * time;
    const change = Math.min(most, Math.max(-most, this.value - target));
    const goal = this.value - change;
    const temp = (this.velocity + omega * change) * dt;
    this.velocity = (this.velocity - omega * temp) * decay;
    let next = goal + (change + temp) * decay;
    // 行きすぎたら、そこで止める
    if (target - this.value > 0 === next > target) {
      next = target;
      this.velocity = 0;
    }
    this.value = next;
    return next;
  }

  reset(value = 0) {
    this.value = value;
    this.velocity = 0;
  }
}

/** 見たいものへ向けるために、首と頭に足す角度（yaw はプラスで体の左、pitch はプラスで下。頭の骨の y・x と同じ向き） */
export class HeadAim {
  private readonly yaw = new Spring();
  private readonly pitch = new Spring();

  /**
   * base は、ほかの動きがもう頭に足してある角度。want は、見たいものへ向けるために足したい角度（どちらもラジアン）。
   * 足し合わせた角度を首が回る範囲におさめ、足す分をばねで追いかける。quick は、すぐ見る度合い（0〜1）。
   * lag は、まだ向ききれていない角度（目を先に向けるのに使う）
   */
  update(dt: number, base: { yaw: number; pitch: number }, want: { yaw: number; pitch: number }, quick = 0) {
    const yawGoal = softLimit(base.yaw + want.yaw, HEAD_RANGE.yaw) - base.yaw;
    const pitchAll = base.pitch + want.pitch;
    const pitchGoal = softLimit(pitchAll, pitchAll < 0 ? HEAD_RANGE.up : HEAD_RANGE.down) - base.pitch;
    const time = HEAD_TIME.calm + (HEAD_TIME.quick - HEAD_TIME.calm) * Math.min(1, Math.max(0, quick));
    const yaw = this.yaw.update(yawGoal, time, HEAD_SPEED, dt);
    const pitch = this.pitch.update(pitchGoal, time, HEAD_SPEED, dt);
    return { yaw, pitch, lagYaw: yawGoal - yaw, lagPitch: pitchGoal - pitch };
  }

  reset() {
    this.yaw.reset();
    this.pitch.reset();
  }
}
