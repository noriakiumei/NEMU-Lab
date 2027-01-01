import type { Leap, Low, LowReach, Motion } from "../character";
import type { LowSample, PressStyle } from "../messages";
import { clamp, PX_PER_METER, SIZE } from "../stage";
import {
  DROP_DRIFT,
  DROP_GETUP,
  DROP_GETUP_START,
  DROP_LAND,
  DROP_LOWER,
  DROP_MIN,
  DROP_PASS_BELOW,
  DROP_PRESS_BACK,
  DROP_PRESS_OUT,
  DROP_PRONE_LEAN,
  DROP_PRONE_SETTLE,
  DROP_PRONE_START,
  DROP_READY,
  EDGE_BACK,
  EDGE_FLOP,
  EDGE_GETUP,
  EDGE_KNEEL,
  EDGE_LEAN,
  EDGE_REACH,
  EDGE_WAVE,
  GRAVITY,
  LEAN_EASY,
  LEAP_CROUCH,
  LEAP_GIVEUP,
  LEAP_LAND,
  HOP_MIN,
  LEAP_MIN,
  LEAP_PUSH,
  LEAP_REACH,
  LEAP_SETTLE,
  LEAP_TURN,
  POKE_BACK,
  POKE_OUT,
  POP_COUNT,
  POP_RISE,
  POP_TIME,
  PRESS_HOLD_MAX,
  PRESS_HOLD_MIN,
  SAMPLE_ABOVE,
  SAMPLE_DROP_BELOW,
  SAMPLE_LOW_AWAY,
  SQUAT_DOWN,
  SQUAT_POP,
  SQUAT_UP,
  STRAIN_COUNT,
  STRAIN_TIME,
} from "./timing";
import { type LowPress, fallCurve, smooth } from "./curves";
import { ActorBase } from "./base";

// Actor のうち、押す動き（ふつうに押す・後ろを向いて跳んで押す・低いところを押す）。
export class PressActor extends ActorBase {
  /** しゃがんで押す見本を出した回数（足もとと、足もとの少し下を、かわるがわる出す） */
  private squatSamples = 0;

  protected startPress(
    x: number, y: number, onTouch?: () => void, onDone?: (interrupted: boolean) => void, style?: PressStyle, id?: number,
    jump = false,
  ) {
    // 跳んで押す押し方を選んでいても、手が届く高さで、手を下ろした高さより低ければ、しゃがむ・腹ばいになる
    if (style && !jump && this.leapNeed(y) < LEAP_MIN) style = undefined;
    // 手を下ろした高さより低い場所は、しゃがむ・腹ばいになる・とびおりる（体がその動きを持っていれば）
    const reach = this.body.low;
    if (!style && reach && (this.groundY - y) / PX_PER_METER < reach.hand) {
      this.pressLow(reach, x, y, onTouch, onDone, id);
      return;
    }
    // 立ったまま正面で腕を上げて押す動きはないので、手が届く高さでも、背伸びジャンプで押す
    style ??= "stretch";
    const start = (walked = false) => {
      // 歩いてきて後ろを向いて跳ぶときは、足をそろえて正面を向いてから跳ぶ（歩く形から 1 フレームで切り替わらないように）
      const settle = style && walked ? LEAP_SETTLE : 0;
      this.press = { x, y, id, style, phase: "rise", t: 0, released: false, onTouch, onDone, settle };
    };
    this.gaze = { x, y };
    // 押す部分（人型なら左腕。画面の右の肩）が押す場所の真下に来るところまで歩く。
    // 後ろを向いて跳んで押すときは、斜めに伸ばした指先が押す場所に来るところまで
    const to = this.pressStandX(x, style);
    if (Math.abs(this.clampX(to) - this.x) > 4) {
      // 跳んで押すときは、着く前から手を出しはじめない：歩きながら後ろを向くと、体の向きと足が 1 フレームで切り替わる
      this.startWalk(to, (interrupted) => {
        if (interrupted) onDone?.(true);
        else start(true);
      });
    } else {
      start();
    }
  }

  /**
   * 後ろを向いてジャンプで押す動きを、時間割で進める。跳ぶ高さは、いちばん高いところで指先が押す場所に届く高さ。
   * 跳ぶ・落ちるは重力のとおり（上がるほど遅くなり、いちばん上で一瞬止まって見える）。いちばん高いところで onTouch
   */
  protected updateLeap(dt: number): Motion["leap"] {
    const p = this.press!;
    const style = p.style!;
    if (p.settle && p.settle > 0) {
      p.settle -= dt;
      return null;
    }
    p.t += dt;
    // いちばん高いところで、まっすぐ上へ伸ばした指先が、押す場所にちょうど届く高さだけ跳ぶ
    const height = Math.max(HOP_MIN, this.leapNeed(p.y));
    const rise = Math.sqrt((2 * height) / GRAVITY); // 跳び上がってから、いちばん上までの時間
    // 時間割：後ろを向く → （背伸び）→ かがむ → 床をける → 跳ぶ（上がって落ちる）→ 着地（後ろを向いたまま終わる。元の向きへは戻らない）
    const plan: [Leap["phase"], number][] = [
      ["turn", LEAP_TURN],
      ...(style === "stretch"
        ? ([
            ["reach", LEAP_REACH],
            ["tiptoe", POP_COUNT * POP_TIME],
            ["giveup", LEAP_GIVEUP],
          ] as [Leap["phase"], number][])
        : []),
      ["crouch", LEAP_CROUCH[style]],
      ["push", LEAP_PUSH[style]],
      ["air", rise * 2],
      ["land", LEAP_LAND[style]],
    ];
    let t = p.t;
    for (const [phase, time] of plan) {
      if (t < time) {
        const k = t / time;
        let pop = 0;
        if (phase === "tiptoe") {
          // 1 回のつま先立ち：はじめの 2 割ですばやく上がり、少しこらえてから下りて、ひと息つく
          const u = (t % POP_TIME) / POP_TIME;
          pop =
            u < 0.2
              ? Math.sin((u / 0.2) * (Math.PI / 2))
              : u < 0.5
                ? 1
                : u < 0.8
                  ? Math.cos(((u - 0.5) / 0.3) * (Math.PI / 2))
                  : 0;
          this.lift += POP_RISE * pop;
        }
        if (phase === "air") {
          // 放物線：u は 0（跳んだ）〜 0.5（いちばん上）〜 1（着地）
          const u = k;
          this.lift += height * 4 * u * (1 - u);
          if (u >= 0.5 && !p.touched) {
            p.touched = true;
            p.onTouch?.();
          }
        }
        this.reach = 1;
        this.airborne = phase === "air" && !!p.touched;
        return { style, phase, k, pop, height };
      }
      t -= time;
    }
    // 終わった
    if (!p.touched) p.onTouch?.();
    // 着地したときの腕の形から、立つ形へなめらかにつなぐ
    if (this.transition?.elapsed !== 0) this.beginTransition();
    this.airborne = false;
    this.press = null;
    this.gaze = null;
    this.reach = 0;
    p.onDone?.(false);
    return null;
  }

  /** 押す部分（人型なら左腕）が押す場所 x に来るように立つ場所（CSS ピクセル）。跳んで押すときは、斜めに伸ばした指先が来るところ */
  protected pressStandX(x: number, style?: PressStyle): number {
    const offset = style ? (this.body.leapOffset ?? this.body.pressOffset) : this.body.pressOffset;
    return x - offset * PX_PER_METER;
  }

  /** 腕をまっすぐ上へ伸ばしたまま、y（CSS ピクセル）に指先が届くために、いま立っているところから跳ぶ高さ（メートル。マイナスなら跳ばなくても届く） */
  protected leapNeed(y: number): number {
    return (this.groundY - y) / PX_PER_METER - (this.body.leapReach ?? this.body.reach);
  }

  /**
   * 見本で押す場所（CSS ピクセル）：画面のまん中の、いま立っているところから手が届かない高さ。
   * 床からではなく足もとから測るので、高いところに立っているときは、画面の上の外になることがある
   */
  samplePress(style: PressStyle): { x: number; y: number } {
    const reach = this.body.leapReach ?? this.body.reach;
    return { x: this.stage.width / 2, y: this.groundY - (reach + SAMPLE_ABOVE[style]) * PX_PER_METER };
  }

  /**
   * 見本で低いところを押す場所（CSS ピクセル）：いま立っているところの横（画面のまん中の側）の、how の動きになる高さ。
   * 足もとから測る。腹ばいの見本は、足もとの下に画面がなければ（床にいて、タスクバーが低いとき）、画面の下の端まで
   */
  sampleLow(how: LowSample): { x: number; y: number } {
    const reach = this.body.low;
    const side = this.x < this.stage.width / 2 ? 1 : -1;
    // とびおりる見本では、上の足場に着いた場所からそのまま手をつける
    const away = how === "drop" && reach ? reach.edgeAt * PX_PER_METER : SAMPLE_LOW_AWAY;
    const x = this.x + side * away;
    const [near, far] = reach?.edgeReach ?? [0.2, 0.3];
    if (how === "squat") {
      // 足もとのボタンと、足もとの少し下（しゃがんで届くところ）を、かわるがわる押す
      const [min, hand] = reach ? [reach.squatMin, reach.hand] : [0.2, 0.7];
      this.squatSamples++;
      const room = this.stage.height - this.groundY - 8;
      if (min < 0 && this.squatSamples % 2 === 0 && room > 4) {
        return { x, y: this.groundY + Math.min(-min * 0.7 * PX_PER_METER, room) };
      }
      const low = Math.max(0, min);
      return { x, y: this.groundY - (low + 0.16 * (hand - low)) * PX_PER_METER };
    }
    if (how === "prone") {
      const room = this.stage.height - this.groundY - 8;
      return { x, y: this.groundY + clamp(((near + far) / 2) * PX_PER_METER, 2, Math.max(2, room)) };
    }
    return { x, y: this.groundY + (far + SAMPLE_DROP_BELOW) * PX_PER_METER };
  }

  /**
   * とびおりる見本の前に、先に移る場所（CSS ピクセル。moveTo に渡す）。降りる高さが十分なら null。
   */
  sampleLowStart(how: LowSample): { x: number; y: number } | null {
    if (how !== "drop") return null;
    const reach = this.body.low;
    const need = ((reach?.edgeReach[1] ?? 0.3) + (reach?.dropMin ?? 0.9) + 0.45) * PX_PER_METER;
    return this.stage.floorY - this.groundY >= need ? null : { x: this.x, y: this.stage.floorY - need - 40 * SIZE };
  }

  /**
   * 低いところを押す。押す場所の高さで、動きを選ぶ：
   * - しゃがんで指先が届く高さ：押す場所の横にしゃがんで、指先で押す
   * - それより低い（足もとより下など）：腹ばいになって、手を下へ伸ばす。低い場所では、手を伸ばして一度押したあとに降りる
   *   （床に立っていて、とびおりる先がないときは、いっぱいにのりだして押す）
   * 押す瞬間に onTouch、release まで押したまま（押したあとに降りるときは待たない）、立ったら onDone(false)
   */
  protected pressLow(
    reach: LowReach,
    x: number,
    y: number,
    onTouch?: () => void,
    onDone?: (interrupted: boolean) => void,
    id?: number,
  ) {
    const above = (this.groundY - y) / PX_PER_METER;
    const kind = above >= reach.squatMin ? "squat" : "edge";
    const [near, far] = reach.edgeReach;
    // 腹ばいで届くまでに、のりだす度合い。いっぱいにのりだしても届かなければ、とびおりる
    const lean = clamp((-above - near) / Math.max(0.01, far - near), 0, 1);
    const reachable = -above <= far;
    const canDrop = (this.stage.floorY - this.groundY) / PX_PER_METER >= DROP_MIN;
    const drops = kind === "edge" && !reachable && canDrop;
    const away = (kind === "squat" ? reach.squatAt(above) : reach.edgeAt) * PX_PER_METER;
    // 押す場所の、いまいる側に立つ。画面の端で立てなければ（とびおりる先がなければ）、反対側
    const fits = (s: number) =>
      this.clampX(x - s * away) === x - s * away &&
      (!drops || this.clampX(x + s * (reach.dropAt * PX_PER_METER + 90 * SIZE)) === x + s * (reach.dropAt * PX_PER_METER + 90 * SIZE));
    let side: 1 | -1 = this.x <= x ? 1 : -1;
    if (!fits(side) && fits(-side)) side = -side as 1 | -1;

    let steps: LowPress["steps"];
    if (kind === "squat") {
      steps = [
        ["down", SQUAT_DOWN],
        ["poke", POKE_OUT],
        ["hold", null],
        ["back", POKE_BACK],
        ["up", SQUAT_UP],
      ];
    } else if (drops) {
      steps = [
        ["dropLower", DROP_LOWER],
        ["dropSettle", DROP_PRONE_SETTLE],
        ["dropTap", DROP_PRESS_OUT],
        ["dropTapBack", DROP_PRESS_BACK],
        ["getup", DROP_GETUP],
        ["ready", DROP_READY],
        ["air", 0],
        ["land", DROP_LAND],
      ];
    } else {
      const press: LowPress["steps"] = [
        ["hold", null],
        ["unreach", EDGE_BACK],
        ["getup", EDGE_GETUP],
        ["up", SQUAT_UP],
      ];
      steps = [
        ["kneel", EDGE_KNEEL],
        ["flop", EDGE_FLOP],
        ["reach", EDGE_REACH],
        ...(reachable
          ? lean <= LEAN_EASY
            ? press
            : ([["wave", EDGE_WAVE], ["lean", EDGE_LEAN], ...press] as LowPress["steps"])
          : ([["strain", STRAIN_COUNT * STRAIN_TIME], ["lean", EDGE_LEAN], ...press] as LowPress["steps"])),
      ];
    }
    const start = () => {
      this.press = {
        x,
        y,
        id,
        phase: "rise",
        t: 0,
        released: false,
        onTouch,
        onDone,
        low: { kind: drops ? "drop" : kind, side, steps, at: 0, t: 0, lean: reachable ? lean : 1 },
      };
    };
    this.gaze = null;
    const to = x - side * away;
    if (Math.abs(this.clampX(to) - this.x) > 4) {
      this.startWalk(to, (interrupted) => (interrupted ? onDone?.(true) : start()));
    } else {
      start();
    }
  }

  /** 低いところを押す動きを進める。段（steps）ごとに、体へ渡す度合いを決める。届いたら onTouch */
  protected updateLow(dt: number): Motion["low"] {
    const p = this.press!;
    const lp = p.low!;
    const reach = this.body.low;
    if (!reach) {
      // 動きの途中で、この動きを持たない体に替わった：押したことにして終える
      if (!p.touched) p.onTouch?.();
      this.press = null;
      p.onDone?.(false);
      return null;
    }
    const touch = () => {
      if (p.touched) return;
      p.touched = true;
      p.onTouch?.();
    };
    lp.t += dt;
    const dropTarget = (this.stage.floorY - p.y) / PX_PER_METER;
    // 段を進める。押したまま待つ段（hold）は、release が来るまで
    for (;;) {
      const step = lp.steps[lp.at];
      if (!step) break;
      const [name, time] = step;
      const done =
        time === null
          ? (p.released && lp.t >= PRESS_HOLD_MIN) || lp.t >= PRESS_HOLD_MAX
          : lp.t >= (name === "air" ? (lp.fall?.air ?? 0) : time);
      if (name === "air" && !lp.fall) break; // 落ちる時間は跳ぶときに決める
      if (!done) break;
      // 手が届く段の終わりで押す
      const next = lp.steps[lp.at + 1]?.[0];
      if (next === "hold") touch();
      if (name === "dropTap") {
        // 押す瞬間を1フレーム描いてから、手を戻す
        lp.at++;
        lp.t = 0;
        touch();
        break;
      }
      if (time !== null) lp.t -= name === "air" ? (lp.fall?.air ?? 0) : time;
      else lp.t = 0;
      lp.at++;
    }
    const step = lp.steps[lp.at];
    this.airborne = step?.[0] === "air" && !!p.touched;
    if (!step) {
      this.press = null;
      p.onDone?.(false);
      return null;
    }
    const [name, time] = step;
    const k = time ? Math.min(1, lp.t / time) : 0;
    const low: Low = {
      kind: lp.kind,
      side: lp.side,
      dx: 0,
      above: 0,
      squat: 1,
      prone: lp.kind === "squat" ? 0 : 1,
      reach: 0,
      lean: 0,
      flutter: 0,
      drop: null,
    };
    switch (name) {
      case "down":
      case "kneel":
        low.squat = smooth(k);
        low.prone = 0;
        break;
      case "flop":
        low.prone = smooth(k);
        break;
      case "dropLower":
        low.squat = smooth(lp.t / EDGE_KNEEL);
        low.prone = smooth((lp.t - DROP_PRONE_START) / (DROP_LOWER - DROP_PRONE_START));
        break;
      case "dropSettle":
        // 腹ばいになってから手を出すまで、支える手に体重を移す
        low.lean = DROP_PRONE_LEAN * smooth(k);
        break;
      case "dropTap":
        low.reach = smooth(k);
        low.lean = DROP_PRONE_LEAN + (1 - DROP_PRONE_LEAN) * low.reach;
        break;
      case "dropTapBack":
        low.lean = low.reach = 1 - smooth(k);
        low.prone = 1 - DROP_GETUP_START * smooth((k - 0.5) * 2);
        break;
      case "poke":
        // つんと出す。出だしの 1 コマで手が飛ばないよう、動き出しだけ少しゆっくりにする
        low.reach = 1 - (1 - k ** 1.7) ** 2;
        break;
      case "reach":
        low.reach = smooth(k);
        // 少しのりだせば届くときは、手を伸ばしながらのりだす
        if (lp.steps[lp.at + 1]?.[0] === "hold") low.lean = lp.lean * smooth(k);
        break;
      case "wave":
        low.reach = 1;
        low.flutter = Math.min(1, k * 5, (1 - k) * 5);
        break;
      case "lean":
        low.reach = 1;
        low.lean = lp.lean * (1 - (1 - k) ** 2);
        break;
      case "hold":
        low.reach = 1;
        low.lean = lp.kind === "edge" ? lp.lean : 0;
        break;
      case "strain": {
        // ぐっとのりだす：はじめの 2 割ですばやく伸び、少しこらえてから戻って、ひと息つく（背伸びのつま先立ちと同じ間）
        const u = (lp.t % STRAIN_TIME) / STRAIN_TIME;
        low.reach = 1;
        low.flutter = 1;
        low.lean =
          u < 0.2
            ? Math.sin((u / 0.2) * (Math.PI / 2))
            : u < 0.5
              ? 1
              : u < 0.8
                ? Math.cos(((u - 0.5) / 0.3) * (Math.PI / 2))
                : 0;
        break;
      }
      case "back":
        low.reach = 1 - smooth(k);
        break;
      case "unreach":
        low.reach = 1 - smooth(k);
        low.lean = p.touched ? lp.lean * (1 - smooth(k)) : 0;
        break;
      case "getup":
        low.prone = (1 - smooth(k)) * (lp.kind === "drop" ? 1 - DROP_GETUP_START : 1);
        break;
      case "up":
        // ぴょこんと立つ：立ち上がるはずみで、少し浮く
        low.squat = 1 - smooth(k);
        low.prone = 0;
        this.lift += SQUAT_POP * Math.sin(Math.PI * clamp((k - 0.5) / 0.5, 0, 1));
        break;
      case "ready":
        // ふちでかがむ：しゃがんだところから少し腰を上げて、跳ぶかまえ
        low.prone = 0;
        low.squat = 1 - 0.5 * smooth(k);
        low.drop = { phase: "crouch", k, fall: 0 };
        break;
      case "air": {
        low.prone = 0;
        low.squat = 0;
        const passAt = Math.min(-DROP_PASS_BELOW, dropTarget - reach.dropHand - 0.02);
        if (!lp.fall) {
          // 跳ぶ瞬間に、押した場所の横を通りすぎるまでの速さを決める
          const height = (this.stage.floorY - this.groundY) / PX_PER_METER;
          const curve = fallCurve(height);
          const beside = p.x + lp.side * reach.dropAt * PX_PER_METER;
          let pass = 0;
          while (pass < curve.air && dropTarget - curve.lift(pass) - reach.dropHand < passAt) pass += 0.005;
          lp.fall = { fromX: this.x, toX: beside, pass: Math.max(0.05, pass), height, ...curve };
          lp.t = 0;
          this.ground = null;
        }
        const f = lp.fall;
        const t = Math.min(lp.t, f.air);
        const airLift = f.lift(t);
        this.lift += airLift;
        // 横へは、押した場所の横を通りすぎるまで同じ速さで進み、そのあとはゆるむ
        const speed = (f.toX - f.fromX) / f.pass;
        this.x = this.clampX(
          t <= f.pass
            ? f.fromX + speed * t
            : f.toX + speed * DROP_DRIFT * (1 - Math.exp(-(t - f.pass) / DROP_DRIFT)),
        );
        low.drop = { phase: "air", k: f.air > 0 ? t / f.air : 1, fall: f.height };
        break;
      }
      case "land":
        low.prone = 0;
        low.squat = 0;
        low.drop = { phase: "land", k, fall: lp.fall?.height ?? 0 };
        break;
    }
    low.dx = (p.x - this.x) / PX_PER_METER;
    // 足場からの高さ（落ちているあいだの足場は床。体は lift のぶん、その上にいる）
    low.above = (this.groundY - p.y) / PX_PER_METER;
    return low;
  }
}
