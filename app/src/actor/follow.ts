import { clamp, PX_PER_METER, SIZE } from "../stage";
import {
  HELD_RELEASE,
  CHASE_ACCEL,
  CHASE_CREEP,
  CHASE_DECEL,
  CHASE_PAUSE,
  CHASE_PAUSE_TIME,
  CHASE_START,
  CHASE_STOP,
  DODGE_ABOVE,
  DODGE_ACCEL,
  DODGE_DECEL,
  DODGE_CLEAR,
  DODGE_NEAR,
  DODGE_NOTICE,
  DODGE_REST,
  DODGE_SPEED,
  DRAG_START,
  FLOAT_FOLLOW,
  SPIN_PER_PX,
  SPIN_RETURN,
  WALK_SPEED,
} from "./timing";
import { planWalk } from "./curves";
import { PressActor } from "./press";

// Actor のうち、マウスカーソルとのかかわり（追いかける・カーソルになる・ドラッグをよける）と、回す向き。
export class FollowActor extends PressActor {
  /** Ctrl＋ドラッグで回しているか。このあいだも、NEMU. の外でクリックを受け取る（回し続けるため） */
  get spinning(): boolean {
    return this.spinDrag !== null;
  }

  /** 回し始める。x はカーソルの横の位置（CSS ピクセル） */
  startSpin(x: number) {
    this.spinDrag = { lastX: x, moved: 0 };
    this.spinBack = false;
  }

  /** 回しているあいだ、カーソルの横の位置に合わせて回す（右へ動かすと、体の正面が右へ回る） */
  spinTo(x: number) {
    const d = this.spinDrag;
    if (!d) return;
    const dx = x - d.lastX;
    d.lastX = x;
    d.moved += Math.abs(dx);
    this.spin += dx * SPIN_PER_PX;
  }

  /** 回すのをやめる。動かしていなければ（Ctrl＋クリック）正面へ戻し、false を返す */
  endSpin(): boolean {
    const d = this.spinDrag;
    this.spinDrag = null;
    const spun = d !== null && d.moved >= DRAG_START;
    if (d && !spun) this.resetSpin();
    return spun;
  }

  /** 回した向きを、近いほうから回って正面へゆっくり戻す */
  resetSpin() {
    this.spin = Math.atan2(Math.sin(this.spin), Math.cos(this.spin));
    this.spinBack = true;
  }

  /**
   * 使う人が回した向きを戻すか決める。Ctrl＋クリックのほか、NEMU. が自分で動き出したら（歩く・押す・跳ぶなど）正面へ戻す。
   * 回したまま歩くと横歩きに見えるのと、押す場所に手が届かなくなるため。つかんで動かすだけなら、回したままにする
   */
  protected updateSpin(dt: number) {
    if (this.spinDrag) return;
    const busy =
      this.walk ||
      this.jumping ||
      this.press ||
      this.tapping ||
      this.scrolling ||
      this.typing ||
      this.crouching ||
      this.dodge ||
      this.chase.phase !== "idle" ||
      this.floating > 0.01;
    if (busy && this.spin !== 0 && !this.spinBack) this.resetSpin();
    if (!this.spinBack) return;
    this.spin += (0 - this.spin) * Math.min(1, dt * SPIN_RETURN);
    if (Math.abs(this.spin) < 0.002) {
      this.spin = 0;
      this.spinBack = false;
    }
  }

  /** マウスカーソルを追いかける・カーソルになる。動く場所を決める（見せ方はキャラの体） */
  protected updateFollow(dt: number) {
    // つかまれているときは、ほかのことをしない
    // 離したときは、同じ速さでゆっくり下げる（腕のポーズ側でなめらかにするので、離した直後に腕がカクッと下がらない）
    this.held = this.dragging
      ? this.held + (1 - this.held) * Math.min(1, dt * 10)
      : Math.max(0, this.held - dt / HELD_RELEASE);
    if (this.drag) return;
    const c = this.cursor;
    // 腰かけているあいだ（立ち上がる途中も）は、浮かばない・追いかけない
    const become = this.follow === "become" && c !== null && !this.commandActive && !this.sitClock.active;
    this.floating += ((become ? 1 : 0) - this.floating) * Math.min(1, dt * 6);
    if (this.floating < 0.01) this.floating = 0;

    if (become) {
      // キャラの体の pointer（人型なら、右腕を左上へ伸ばした指先）がカーソルにくる場所へ、浮かんでいく
      const tx = c.x - this.body.pointer.x * PX_PER_METER;
      const feetY = c.y + this.body.pointer.y * PX_PER_METER;
      const lift = Math.max(0, (this.groundY - feetY) / PX_PER_METER);
      const k = Math.min(1, dt * FLOAT_FOLLOW);
      this.x += (tx - this.x) * k;
      this.floatLift += (lift - this.floatLift) * k;
      return;
    }
    // 下りる
    this.floatLift += (0 - this.floatLift) * Math.min(1, dt * 4);

    // ドラッグしているあいだは、追いかけない（よけるほうを優先する）
    if (this.follow === "chase" && c && !this.commandActive && !this.outsideDrag && !this.dodge && !this.sitClock.active) {
      this.updateChase(c.x, dt);
    } else {
      this.chase = { phase: "idle", v: 0, t: 0 };
    }
  }

  /**
   * ドラッグしているカーソルが近づいたら、気づいて（そちらを見て）から、カーソルと反対の横へ歩いてよける。
   * 反対側に場所がなければ、カーソルの向こう側へ回る。ほかの動きをしているあいだはよけない
   */
  protected updateDodge(dt: number) {
    const d = this.dodge;
    if (d) {
      d.t += dt;
      if (d.phase === "notice" && d.t >= DODGE_NOTICE) {
        d.phase = "walk";
        d.t = 0;
        // よけるときは、すぐ動き出して、すぐ止まる
        const plan = planWalk(Math.abs(d.to - this.x), DODGE_SPEED, 0, DODGE_ACCEL, DODGE_DECEL);
        this.walk = {
          from: this.x,
          to: d.to,
          t: 0,
          time: plan.time,
          plan,
          dodge: true,
          onArrive: (interrupted) => {
            if (this.dodge !== d) return;
            this.dodge = interrupted ? null : { phase: "rest", t: 0, to: d.to };
          },
        };
      } else if (d.phase === "rest" && d.t >= DODGE_REST) {
        this.dodge = null;
      }
      return;
    }
    const c = this.cursor;
    // 腰かけているときは、よけない（見るだけ）
    if (!this.outsideDrag || !c || this.busy || this.sitClock.active) return;
    const near =
      Math.abs(c.x - this.x) < DODGE_NEAR && c.y > this.headY - DODGE_ABOVE && c.y < this.groundY + 20 * SIZE;
    if (!near) return;
    // カーソルと反対の横へ。場所が足りなければ、カーソルの向こう側へ
    const side = c.x > this.x ? -1 : 1;
    let to = this.clampX(c.x + side * DODGE_CLEAR);
    if (Math.abs(to - c.x) < DODGE_CLEAR * 0.7) to = this.clampX(c.x - side * DODGE_CLEAR);
    this.atHome = false;
    this.chase = { phase: "idle", v: 0, t: 0 };
    this.dodge = { phase: "notice", t: 0, to };
  }

  /**
   * カーソルを追いかける。速さを持って動かし、加速 → 上限の速さ → 減速 → 手前で立ち止まる → ゆっくり寄る、の順に近づく。
   * カーソルが途中で動いても、いまの速さを引き継いで行き先を変える
   */
  protected updateChase(cx: number, dt: number) {
    const ch = this.chase;
    const dist = Math.abs(cx - this.x);
    // 立ち止まる場所より十分遠くへカーソルが離れたら、もう一度大きく近づく
    const far = dist > CHASE_PAUSE + 60 * SIZE;
    switch (ch.phase) {
      case "idle":
        if (dist > CHASE_START) ch.phase = far ? "approach" : "creep";
        break;
      case "pause":
        ch.t += dt;
        if (far) ch.phase = "approach";
        else if (ch.t >= CHASE_PAUSE_TIME) ch.phase = dist > CHASE_STOP + 4 ? "creep" : "idle";
        break;
      case "creep":
        if (far) ch.phase = "approach";
        break;
    }
    if (ch.phase === "idle" || ch.phase === "pause") {
      this.chaseStep(this.x, 0, dt);
      return;
    }
    const gap = ch.phase === "approach" ? CHASE_PAUSE : CHASE_STOP;
    // カーソルのほうから近づいてきて、もう止まる距離より近いなら、後ずさりせずにその場で止まる
    const to = dist <= gap ? this.x : this.clampX(cx - Math.sign(cx - this.x) * gap);
    const left = this.chaseStep(to, ch.phase === "approach" ? WALK_SPEED : CHASE_CREEP, dt);
    if (left < 2 && Math.abs(ch.v) < 40) {
      ch.v = 0;
      if (ch.phase === "approach") {
        ch.phase = "pause";
        ch.t = 0;
      } else {
        ch.phase = "idle";
      }
    }
  }

  /**
   * to へ向けて、上限 max の速さで1コマ動く。止まるまでに要る距離を見て、行きすぎないように早めに減速する。
   * 残りの距離（CSS ピクセル）を返す
   */
  protected chaseStep(to: number, max: number, dt: number): number {
    const ch = this.chase;
    const d = to - this.x;
    // 残りの距離で止まれる速さ（v² = 2 a d）より速くならないようにする
    const want = Math.sign(d) * Math.min(max, Math.sqrt(2 * CHASE_DECEL * Math.abs(d)));
    const speedUp = Math.abs(want) > Math.abs(ch.v) && Math.sign(want) === Math.sign(ch.v || want);
    const rate = (speedUp ? CHASE_ACCEL : CHASE_DECEL) * dt;
    ch.v += clamp(want - ch.v, -rate, rate);
    let step = ch.v * dt;
    // 近いときは、行きすぎないように残りの距離で止める
    if (Math.sign(step) === Math.sign(d) && Math.abs(step) > Math.abs(d)) {
      step = d;
      ch.v = 0;
    }
    this.x = this.clampX(this.x + step);
    if (ch.v !== 0 && this.clampX(this.x + Math.sign(ch.v)) === this.x) ch.v = 0; // 画面の端で止まった
    this.atHome = false;
    return Math.abs(to - this.x);
  }
}
