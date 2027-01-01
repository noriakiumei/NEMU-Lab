import type { Headphones } from "../character";
import { clamp } from "../stage";

// 首に掛けたヘッドホンを、着ける・外す・片耳を押さえる（指示書 G）の時間割。見せ方は characters/headphones.ts と humanoid.ts。
// - 着ける：目を下げる → 両手を左右のカップに添える → 持ち上げて耳に合わせる → 片手ずつ離す。手が触れるまで、ヘッドホンは動かない
// - 途中でつかまれたら：手を離し、近いほう（首か耳）へ収める。次は、その状態から始まる
// - 話しかけられたら（takeOff）：着けていれば外す。着けている途中なら、耳に近ければ着け終えてすぐ外し、首に近ければそのまま戻す

const ON = { touch: 0.6, lift: 0.85, set: 2.25, right: 2.55, left: 2.85, end: 3.3 };
const OFF = { touch: 0.5, lift: 0.7, set: 1.8, right: 2, left: 2.2, end: 2.6 };
/** つかまれたときに、ヘッドホンが収まる速さ・手が離れる速さ（1 秒あたり） */
const SETTLE = 5;
/** 話しかけられて外したあと、曲がこの秒数つづくまでは、自分から着け直さない */
const REWEAR = 30;

const smooth = (x: number) => {
  const u = clamp(x, 0, 1);
  return u * u * (3 - 2 * u);
};

export class HeadphoneClock {
  /** 耳に着けているか（着けている途中は、まだ false） */
  worn = false;
  /** 曲に乗って、手を使っている（手拍子など）。そのあいだは、自分から着けたり、片耳を押さえたりしない */
  handsFull = false;
  private action: "on" | "off" | null = null;
  private t = 0;
  private k = 0;
  private left = 0;
  private right = 0;
  private dip = 0;
  private pressK = 0;
  private pressFor = 0;
  private pressSide: 1 | -1 = 1;
  /** ふだんの発生で押さえている（頼まれて押さえているのではない） */
  private pressAuto = false;
  /** 着け終えたら片耳を押さえる */
  private pressNext = 0;
  private queueOff = false;
  // ふだんの発生：曲が流れて、しばらく乗っていたら着ける
  private song = 0;
  private quiet = 0;
  private wish = 6;
  private nextPress = 8;

  constructor(private readonly random: () => number = Math.random) {}

  /** 着けている・外している途中、片耳を押さえている途中（ほかの待機の動きを始めない） */
  get active(): boolean {
    return this.action !== null || this.pressFor > 0 || this.pressK > 0.02;
  }

  put(on: boolean) {
    if (this.action || on === this.worn) return;
    this.action = on ? "on" : "off";
    this.t = 0;
    this.pressFor = 0;
  }

  /**
   * 話しかけられたので外す。着けても着けかけてもいなければ、何もせず false。
   * 外したあとは、曲が rewear 秒つづくまで、自分からは着け直さない
   */
  takeOff(rewear = REWEAR): boolean {
    if (!this.worn && this.action !== "on") return false;
    this.pressFor = 0;
    this.pressNext = 0;
    this.wish = this.song + rewear;
    if (this.action === "on") {
      // 耳に近ければ、着け終えてからすぐ外す（途中で向きを変えると、ヘッドホンが跳ぶ）。首に近ければ、そのまま戻す
      if (this.k >= 0.5) this.queueOff = true;
      else this.action = null;
    } else if (!this.action) {
      this.action = "off";
      this.t = 0;
    }
    return true;
  }

  /** 片耳を押さえる（seconds 秒）。着けていなければ、着けてから */
  press(seconds: number, side: 1 | -1 = this.random() < 0.5 ? 1 : -1) {
    this.pressSide = side;
    this.pressAuto = false;
    if (this.worn && !this.action) this.pressFor = seconds;
    else {
      this.pressNext = seconds;
      this.put(true);
    }
  }

  /** 音楽が流れているあいだの、ふだんの発生（grooving は、いま乗っているか。wants は曲が流れているか。踊っているあいだは手を使うので、始めない） */
  private live(dt: number, grooving: boolean, wants: boolean, dancing: boolean) {
    if (wants || grooving) {
      this.quiet = 0;
      this.song += dt;
    } else {
      this.song = 0;
      if (this.auto && this.worn && !this.action && (this.quiet += dt) > 4) this.put(false);
      return;
    }
    if (!grooving || this.action || dancing || this.handsFull) return;
    if (!this.worn && this.song > this.wish) {
      // 着けない曲もある。次の曲か、1 分後にまた考える
      this.wish = this.song + 60;
      if (this.random() < 0.6) {
        this.auto = true;
        this.put(true);
      }
    } else if (this.worn && (this.nextPress -= dt) < 0) {
      this.nextPress = 14 + this.random() * 20;
      this.press(5 + this.random() * 4);
      this.pressAuto = true;
    }
    if (!wants) this.wish = 6;
  }
  private auto = false;
  private danced = false;

  /** 1 コマ進める。allowed は、手が空いているか（つかまれた・ほかの動きが始まったら false） */
  update(dt: number, allowed: boolean, grooving: boolean, wants: boolean, dancing = false): Headphones | null {
    if (allowed) this.live(dt, grooving, wants, dancing);
    // 片耳を押さえているときに踊り始めたら、手を離して踊る
    if (dancing && !this.danced) this.pressFor = 0;
    this.danced = dancing;
    if (!allowed) {
      if (this.action) {
        // 途中でやめる：近いほうへ収める
        this.worn = this.k >= 0.5;
        this.action = null;
        this.pressNext = 0;
        this.queueOff = false;
      }
      this.pressFor = 0;
    }
    if (this.handsFull && this.pressAuto) this.pressFor = 0;
    if (this.action) {
      const on = this.action === "on";
      const T = on ? ON : OFF;
      this.t += dt;
      const t = this.t;
      const reach = smooth((t - (on ? 0.15 : 0)) / (T.touch - (on ? 0.15 : 0)));
      this.right = Math.min(reach, 1 - smooth((t - T.right) / 0.45));
      this.left = Math.min(reach, 1 - smooth((t - T.left) / 0.45));
      const move = smooth((t - T.lift) / (T.set - T.lift));
      this.k = on ? move : 1 - move;
      this.dip = Math.min(smooth(t / 0.5), 1 - smooth((t - T.set + 0.25) / 0.6));
      if (t >= T.end) {
        this.worn = on;
        this.action = null;
        this.k = on ? 1 : 0;
        if (!on) this.auto = false;
        if (on && this.pressNext > 0) this.pressFor = this.pressNext;
        this.pressNext = 0;
        if (on && this.queueOff) {
          this.action = "off";
          this.t = 0;
          this.pressFor = 0;
        }
        this.queueOff = false;
      }
    } else {
      const away = Math.min(1, dt * SETTLE * 2);
      const to = this.worn ? 1 : 0;
      this.k += clamp(to - this.k, -dt * SETTLE, dt * SETTLE);
      this.left += -this.left * away;
      this.right += -this.right * away;
      this.dip += -this.dip * away;
    }
    this.pressFor = Math.max(0, this.pressFor - dt);
    const want = this.pressFor > 0 ? 1 : 0;
    this.pressK += clamp(want - this.pressK, -dt * (allowed ? 2 : 6), dt * 1.8);
    const press = smooth(this.pressK);
    const left = Math.max(this.left, this.pressSide > 0 ? press : 0);
    const right = Math.max(this.right, this.pressSide < 0 ? press : 0);
    if (this.k <= 0 && left < 0.005 && right < 0.005 && this.dip < 0.005) return null;
    return { k: this.k, left, right, dip: this.dip, press: press * this.pressSide };
  }
}
