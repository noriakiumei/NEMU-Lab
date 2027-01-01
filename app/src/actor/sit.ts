import type { Sit } from "../character";
import { clamp } from "../stage";
import { smooth } from "./curves";

// ふちに腰かける（`sit`）の時間割。ウィンドウの上のふちやタスクバーの上の端に、Desktop Mate のように腰かける。
// ここで決めるのは「いつ座り、いつ立つか」と、その途中の度合いだけ。見せ方（骨の角度）はキャラの体に任せる。
// 動きは、実際の人がふちに腰かける・立ち上がるときの順にする（タメ → 動く → はずみ）：
// - 座る：ひざを曲げて腰を落とす（ふちに手をつく）→ 脚をふちの前へ下ろして腰かける → 少し沈んで落ち着く
// - 落とされて座る（ドラッグで置かれた）：お尻からストンとのる → 脚が前へ振れてから下がる → 落ち着く
// - 立つ：はっと顔を上げる（タスクが来たとき）→ ふちに手をついて前へかがむ → 脚をふちの上へ引き上げる → 立ち上がる

/** 腰かけるふち。y はふちの高さ、left・right はふちの両端（ウィンドウの左上からの CSS ピクセル）。id は 0 なら床（タスクバーの上の端） */
export interface Ledge {
  id: number;
  left: number;
  right: number;
  y: number;
  /** ウィンドウの下の端（影をウィンドウの面に落とすのに使う）。床・宙の足場にはない */
  bottom?: number;
  /** ほかのウィンドウに隠れていない部分（[左, 右] の並び）。なければ、ふち全体が見えている */
  open?: readonly (readonly [number, number])[];
  /**
   * 地面認識モード（#332）の、ウィンドウの中の地面の種類（titlebar・tabs・toolbar・menubar・statusbar・header・panel・bar・field）。
   * ウィンドウの上のふち・床にはない
   */
  kind?: string;
  /** ウィンドウの中の地面の名前（ツールバーの名前など。ないときは空） */
  name?: string;
  /** ウィンドウの中の地面が入っているウィンドウ（画面の地図の DeskWindow の id） */
  window?: number;
}

/** 床（タスクバーの上の端）の id */
export const FLOOR_LEDGE = 0;
/** 立っている高さにある見えない足場（ドラッグで宙に置いた場所）の id。動かない */
export const AIR_LEDGE = -1;

/** 座る（ふちの上に立ったところから）・落とされて座る・はっと顔を上げる・立ち上がるの長さ（秒） */
export const SIT_DOWN = 1.35;
export const SIT_DROP = 0.75;
export const STAND_ALERT = 0.42;
export const STAND_UP = 1.2;

/** 座る・立つを途中で切り替えたとき、形を移す長さ（秒） */
const SHAPE_TIME = 0.3;
const rampK = (from: number, to: number, u: number) => smooth(clamp((u - from) / (to - from), 0, 1));
/** 腰かける・立ち上がる途中（u は 0〜1）の、腰かけている度合い */
const downK = (u: number) => rampK(0.08, 0.74, u);
const upK = (u: number) => 1 - rampK(0.32, 0.86, u);
/** 条件に合う、いちばん早い時刻（0〜1） */
const timeOf = (ok: (u: number) => boolean) => {
  for (let u = 0; u < 1; u += 0.01) if (ok(u)) return u;
  return 1;
};
type Shape = Omit<Sit, "face">;
const mix = (a: Shape, b: Shape, p: number, q: number): Shape => ({
  k: a.k * p + b.k * q, tuck: a.tuck * p + b.tuck * q, hands: a.hands * p + b.hands * q,
  lean: a.lean * p + b.lean * q, alert: a.alert * p + b.alert * q, settle: a.settle * p + b.settle * q,
});

/** 指示がないあいだに、自分から座る・立つまでの時間（秒。この範囲でばらつかせる）。立っているとき・座っているとき */
export const STAND_FOR: readonly [number, number] = [30, 75];
export const SIT_FOR: readonly [number, number] = [40, 100];
/** 指示・会話・撫でられるなどのあと、自分から座る・立つまで、少なくともあける時間（秒） */
export const TURN_AFTER = 8;

/**
 * 指示がないあいだに、自分から座る・立つ時間割。待機の動きの待ち時間（idle.ts の idleFor）とは別に数える：
 * あちらは、カーソルが NEMU. の近くで動くたびに 0 に戻るので、使う人がマウスを使っているあいだは進まない
 */
export class SeatTurns {
  private seated = false;
  private left: number;

  constructor(private readonly random: () => number = Math.random) {
    this.left = this.draw();
  }

  private draw(): number {
    const [min, max] = this.seated ? SIT_FOR : STAND_FOR;
    return min + this.random() * (max - min);
  }

  /**
   * 1 コマ進める。seated は、いま腰かけているか（途中も）。free は、指示・会話・曲などがないか（待機の動きをしているあいだは free）。
   * ready は、いま座る・立つを始めてよいか（待機の動きの切れ目）。始めるときに true を返す
   */
  update(dt: number, seated: boolean, free: boolean, ready: boolean): boolean {
    if (seated !== this.seated) {
      // 指示・ドラッグで座った・立ったときも、そこから数え直す
      this.seated = seated;
      this.left = this.draw();
    }
    if (!free) {
      this.left = Math.max(this.left, TURN_AFTER);
      return false;
    }
    this.left -= dt;
    return this.left <= 0 && ready;
  }
}

type Phase = "down" | "drop" | "sat" | "alert" | "up";

export class SitClock {
  /** 腰かけている（腰かける途中・立ち上がる途中も含む）ふち。座っていなければ null */
  ledge: Ledge | null = null;
  private phase: Phase | null = null;
  private t = 0;
  /** いま見せている形と、座る・立つを途中で切り替えたときに残っている、前の形とのずれ */
  private shown: Shape | null = null;
  private gap: Shape | null = null;
  private gapT = 0;
  private gapTime = SHAPE_TIME;
  /** いまの形の変わる速さ（1 秒あたり）と、切り替えた瞬間の速さの差。切り替えても、沈む勢いなどが急に逆へ変わらないように */
  private rate: Shape | null = null;
  private kick: Shape | null = null;
  /** 切り替えた直後の、次の形（次のコマとの差から、次の動きの速さを測る） */
  private start: Shape | null = null;
  /** 立ち上がったら呼ぶ */
  private onUp?: () => void;
  /** 斜めに向く側（Sit.face） */
  face: 1 | -1 = -1;

  /** 腰かけている（腰かける途中・立ち上がる途中も含む） */
  get active(): boolean {
    return this.phase !== null;
  }

  /** 腰かけきって、じっとしている */
  get seated(): boolean {
    return this.phase === "sat" || this.phase === "drop";
  }

  /** 立ち上がる途中（顔を上げる・立ち上がる） */
  get rising(): boolean {
    return this.phase === "alert" || this.phase === "up";
  }

  /** いまの段階の名前（足もとの札に出す）。座る途中は sit、立ち上がる途中は standUp */
  get motionName(): "sit" | "standUp" | null {
    if (!this.phase) return null;
    return this.rising ? "standUp" : "sit";
  }

  /**
   * ledge に腰かける。dropped は、ドラッグで置かれた（お尻がもうふちの高さにある）とき。
   * そうでなければ、ふちの上に立ったところから腰を下ろす
   */
  sit(ledge: Ledge, dropped: boolean) {
    const k = this.phase ? this.shown?.k ?? 0 : 0;
    this.ledge = ledge;
    this.phase = dropped ? "drop" : "down";
    // 立ち上がる途中なら、その高さから座り直す
    this.t = dropped ? 0 : SIT_DOWN * timeOf((u) => downK(u) >= k);
    this.onUp = undefined;
    if (!dropped) this.keepShape();
  }

  /**
   * 立ち上がる。立ったら onUp を呼ぶ。alert なら、先にはっと顔を上げる（タスクが来たとき）。
   * 立ち上がる途中にもう一度呼ばれたら、立ったあとにすることだけを替える（前の onUp は呼ばない）
   */
  stand(alert: boolean, onUp?: () => void) {
    if (!this.phase) {
      onUp?.();
      return;
    }
    this.onUp = onUp;
    if (this.rising) return;
    // 座る途中なら、その場から立ち上がる（時間を、いまの形に近いところから始める）
    const sat = this.phase === "sat";
    const k = this.shown?.k ?? 0;
    this.phase = alert && sat ? "alert" : "up";
    this.t = sat ? 0 : STAND_UP * timeOf((u) => upK(u) <= k);
    this.keepShape();
  }

  /** すぐやめる（つかまれた・ふちがなくなった）。立ったあとにすることは呼ばない */
  stop() {
    this.phase = null;
    this.ledge = null;
    this.onUp = undefined;
    this.shown = this.gap = this.rate = this.kick = this.start = null;
  }

  /** 座る・立つを途中で切り替えた：いまの形から、次の形へなめらかに移る */
  private keepShape() {
    const from = this.shown;
    const to = from && this.step(0);
    this.gap = from && to ? mix(from, to, 1, -1) : null;
    this.gapT = 0;
    // 浅く腰を落としたところから立ち直すときも、立ちきるまでに前の形とのずれを解消する
    this.gapTime = this.phase === "up" ? Math.min(SHAPE_TIME, STAND_UP - this.t) : SHAPE_TIME;
    this.start = this.rate && to;
    this.kick = null;
  }

  /** 1 コマ進めて、いまの様子を返す。座っていなければ null */
  update(dt: number): Sit | null {
    let sit = this.step(dt);
    if (sit && this.start && this.rate && dt > 0) this.kick = mix(this.rate, mix(sit, this.start, 1, -1), 1, -1 / dt);
    this.start = null;
    if (sit && this.gap) {
      this.gapT += dt;
      const u = Math.min(1, this.gapT / this.gapTime);
      const left = 1 - smooth(u);
      sit = mix(sit, this.gap, 1, left);
      if (this.kick) {
        sit = mix(sit, this.kick, 1, this.gapT * (1 - u) ** 2);
        sit.k = clamp(sit.k, 0, 1);
      }
      if (left === 0) this.gap = this.kick = null;
    }
    this.rate = sit && this.shown && dt > 0 ? mix(sit, this.shown, 1 / dt, -1 / dt) : null;
    this.shown = sit;
    return sit && { ...sit, face: this.face };
  }

  private step(dt: number): Shape | null {
    if (!this.phase) return null;
    this.t += dt;
    const t = this.t;
    const ramp = (from: number, to: number, u: number) => smooth(clamp((u - from) / (to - from), 0, 1));
    switch (this.phase) {
      case "down": {
        const u = t / SIT_DOWN;
        if (u >= 1) {
          this.phase = "sat";
          this.t = 0;
          return SAT;
        }
        // 先にふちへ手を伸ばし（タメ）、ひざを曲げて腰を落とし、脚をふちの前へ下ろす。最後に少し沈んで落ち着く
        return {
          k: downK(u),
          tuck: Math.sin(Math.PI * clamp((u - 0.04) / 0.72, 0, 1)) * 0.85,
          hands: ramp(0.02, 0.38, u),
          lean: Math.sin(Math.PI * smooth(clamp(u / 0.7, 0, 1))) * 0.55,
          alert: 0,
          settle: u > 0.7 ? Math.sin(Math.PI * 2 * (u - 0.7) / 0.3) * (1 - (u - 0.7) / 0.3) * 0.7 : 0,
        };
      }
      case "drop": {
        const u = t / SIT_DROP;
        if (u >= 1) {
          this.phase = "sat";
          this.t = 0;
          return SAT;
        }
        // お尻がふちにのった勢いで、脚が前へ振れてから下がり、体が少し沈んではね返る。手はあとからふちにつく
        return {
          k: 1,
          tuck: Math.max(0, Math.sin(Math.PI * clamp(u / 0.55, 0, 1))) * 0.5,
          hands: ramp(0.15, 0.6, u),
          lean: 0,
          alert: 0,
          settle: Math.sin(Math.PI * 2 * u * 1.2) * (1 - u) * (1 - u),
        };
      }
      case "sat":
        return SAT;
      case "alert": {
        const u = t / STAND_ALERT;
        if (u >= 1) {
          this.phase = "up";
          this.t = 0;
          return this.step(0);
        }
        // ぴくっと顔を上げ（すばやく）、そのまま少し止まる
        return { ...SAT, alert: u < 0.25 ? smooth(u / 0.25) : 1 - 0.35 * smooth((u - 0.25) / 0.75) };
      }
      case "up": {
        const u = t / STAND_UP;
        if (u >= 1) {
          const done = this.onUp;
          this.stop();
          done?.();
          return null;
        }
        // ふちに手をついて前へかがみ（タメ）、脚をふちの上へ引き上げ、手で押して立ち上がる。立ちきる前に少し伸び上がる
        return {
          k: upK(u),
          tuck: Math.min(ramp(0.04, 0.36, u), 1 - ramp(0.5, 0.92, u)),
          hands: 1 - ramp(0.5, 0.78, u),
          lean: Math.min(ramp(0, 0.3, u), 1 - ramp(0.45, 0.9, u)) * 0.75,
          alert: 0.65 * (1 - ramp(0, 0.3, u)),
          settle: u > 0.86 ? -Math.sin(Math.PI * (u - 0.86) / 0.14) * 0.35 : 0,
        };
      }
    }
  }
}

/** 腰かけきって、じっとしているとき */
const SAT: Shape = { k: 1, tuck: 0, hands: 1, lean: 0, alert: 0, settle: 0 };
