// 指示がない時間の散歩と観察（指示書 D）。見本は「展示物の前を通りかかり、気になって足を止める人」。
// 気づく（目が先）→ 近づく（対象の少し手前で止まる）→ 眺める（興味が続いた回だけ、横へずれてもう一度見る）→ 離れる（体が先、目は遅れて離れる）。
// 対象は、いま画面に見えている枠のあるもの（デスクトップのアイコン・ボタン・ウィンドウ。backend.findFrames）。
// 観察中はクリックもフォーカス移動もしない。つかまれた・指示が来たら、すぐやめて古い目的地へは戻らない。
// どの対象をどこで眺めるかは純粋な関数にして、app/tests/stroll.test.mjs で確かめる。

import type { FrameRect } from "./backend";

/** 設定（localStorage）。off・low・mid・high */
export const STROLL_KEY = "nemu.stroll";
export type StrollLevel = "off" | "low" | "mid" | "high";
/** 設定がないとき（初めて使う人）。ときどき散歩する */
export const STROLL_DEFAULT: StrollLevel = "low";

export function readStrollLevel(value: string | null): StrollLevel {
  return value === "off" || value === "low" || value === "mid" || value === "high" ? value : STROLL_DEFAULT;
}

/** 散歩を始めるまでに、何もしないで立っている時間（秒）と、前の散歩から次までの最短の間（秒） */
const LEVELS: Record<Exclude<StrollLevel, "off">, { idle: number; cooldown: number; chance: number }> = {
  low: { idle: 40, cooldown: 150, chance: 0.04 },
  mid: { idle: 25, cooldown: 80, chance: 0.08 },
  high: { idle: 15, cooldown: 40, chance: 0.15 },
};

export type StrollTarget = {
  /** 見る点（対象の真ん中。CSS ピクセル） */
  x: number;
  y: number;
  width: number;
  kind: string;
};

/** 近すぎる（行ったり来たりに見える）・遠すぎる対象は選ばない（CSS ピクセル。大きさの倍率をかける前） */
export const NEAR = 120;
export const FAR = 900;

/** 枠のあるものから、眺める対象の候補を作る。画面の外・小さすぎるもの・前に見たものの近くは外す */
export function strollTargets(
  frames: FrameRect[],
  here: number,
  stageWidth: number,
  last: StrollTarget | null,
  scale = 1,
): StrollTarget[] {
  const out: StrollTarget[] = [];
  for (const f of frames) {
    const width = f.right - f.left;
    const height = f.bottom - f.top;
    if (width < 12 || height < 12) continue;
    const x = (f.left + f.right) / 2;
    const y = (f.top + f.bottom) / 2;
    if (x < 40 || x > stageWidth - 40) continue;
    const d = Math.abs(x - here);
    if (d < NEAR * scale || d > FAR * scale) continue;
    // 同じ対象への往復を連発しない
    if (last && Math.hypot(last.x - x, last.y - y) < 60 * scale) continue;
    out.push({ x, y, width, kind: f.kind });
  }
  return out;
}

/** 候補から 1 つ選ぶ。アイコン・ボタンを少し選びやすくする（小さいもののほうが「気になる」に見える） */
export function pickTarget(targets: StrollTarget[], random: () => number): StrollTarget | null {
  if (targets.length === 0) return null;
  const weight = (t: StrollTarget) => (t.kind === "icon" || t.kind === "button" ? 2 : 1);
  const total = targets.reduce((sum, t) => sum + weight(t), 0);
  let r = random() * total;
  for (const t of targets) {
    r -= weight(t);
    if (r < 0) return t;
  }
  return targets[targets.length - 1];
}

/**
 * 眺めるために立つ場所（x）。対象へ来た側の、少し手前で止まる（顔と対象のあいだに眺める距離を残す）。
 * 画面の端でその側に立てなければ、反対側に回る
 */
export function standPoint(target: StrollTarget, here: number, stageWidth: number, room: number): number {
  const from = here < target.x ? -1 : 1;
  const away = target.width / 2 + room;
  const want = target.x + from * away;
  const edge = room;
  if (want >= edge && want <= stageWidth - edge) return want;
  return target.x - from * away;
}

/** 散歩を始めるか（毎秒 1 回呼ぶ） */
export function shouldStart(level: StrollLevel, idleSeconds: number, sinceLast: number, random: () => number): boolean {
  if (level === "off") return false;
  const l = LEVELS[level];
  return idleSeconds >= l.idle && sinceLast >= l.cooldown && random() < l.chance;
}

/** 散歩で体に頼むこと（Actor のうち使うところ） */
export interface StrollBody {
  readonly x: number;
  readonly holding: boolean;
  /** 散歩を始めてよい（何もしていない・座っていない・つかまれていない・作業中でない） */
  readonly canStroll: boolean;
  readonly idleSeconds: number;
  /** 曲に乗っている。散歩の途中でも、そこでやめて、その場で乗る */
  readonly inMusic?: boolean;
  /** pace は歩き方。散歩は指示のない移動なので "free" */
  walkTo(x: number, onArrive?: (interrupted: boolean) => void, pace?: "free"): void;
  lookAt(point: { x: number; y: number } | null): void;
  wake(): void;
  /** 自分から x へ歩いてよいか（使う人が作業している場所へは行かない・横切らない。keep-clear.ts） */
  clearWay?(x: number): boolean;
}

/** となりのモニターへ歩いて行く（要望33） */
export interface StrollScreens {
  /** 歩いて行ける画面が [左, 右] にあるか */
  neighbors(): Promise<[boolean, boolean]>;
  /** 画面の端に着いた体を、となりの画面の反対の端へ移す。移せたら true */
  over(dir: 1 | -1): Promise<boolean>;
}
/** 散歩のうち、となりの画面へ行く割合 */
const CROSS_CHANCE = 0.2;
/** 離れたあと、一度振り返る割合 */
const LOOK_BACK = 0.3;

type Phase = "off" | "notice" | "approach" | "watch" | "shift" | "leave" | "cross";

/** 散歩の進み具合。main.ts が毎フレーム tick を呼ぶ */
export class StrollDirector {
  phase: Phase = "off";
  /** 最後の散歩を、おしまいまでしたか（途中でやめた・始まらなかったなら false） */
  completed = false;
  target: StrollTarget | null = null;
  /** デバッグの表示用：最後に何をしたか */
  log: string[] = [];
  private last: StrollTarget | null = null;
  private t = 0;
  private wait = 0;
  private sinceLast = Infinity;
  private secondTimer = 0;
  private refreshTimer = 0;
  private token = 0;
  private lookBack = false;
  /** デバッグの「今すぐ」：作業している場所でも行く */
  private forced = false;

  constructor(
    private readonly body: StrollBody,
    private readonly findFrames: () => Promise<FrameRect[]>,
    private readonly stageWidth: () => number,
    private readonly scale: () => number,
    private readonly level: () => StrollLevel,
    private readonly random: () => number = Math.random,
    private readonly screens?: StrollScreens,
  ) {}

  /** となりの画面へ歩いて行く。行ける画面がなければ false */
  private async cross(token: number): Promise<boolean> {
    const s = this.screens;
    if (!s) return false;
    const [left, right] = await s.neighbors();
    if (token !== this.token) return true;
    if (!left && !right) return false;
    const dir = right && (!left || this.random() < 0.5) ? 1 : -1;
    if (!this.mayWalk(dir > 0 ? this.stageWidth() : 0)) return false;
    this.phase = "cross";
    this.body.wake();
    this.note(`となりの画面へ行く（${dir > 0 ? "右" : "左"}）`);
    this.walk(dir > 0 ? this.stageWidth() : 0, async () => {
      const moved = await s.over(dir).catch(() => false);
      if (token !== this.token) return;
      if (!moved) {
        this.cancel("となりの画面へ行けなかった");
        return;
      }
      const arrived = () => {
        this.phase = "off";
        this.completed = true;
        this.sinceLast = 0;
        this.note("となりの画面に着いた");
      };
      const to = (dir > 0 ? 0 : this.stageWidth()) + dir * (220 + 240 * this.random()) * this.scale();
      // 使う人が作業しているところなら、中へは進まず、端で止まる
      if (this.mayWalk(to)) this.walk(to, arrived);
      else arrived();
    });
    return true;
  }

  private mayWalk(x: number): boolean {
    return this.body.clearWay?.(x) ?? true;
  }

  private note(text: string) {
    this.log.push(text);
    if (this.log.length > 20) this.log.shift();
  }

  /** 指示が来た・つかまれた：すぐやめる。古い目的地へは戻らない */
  cancel(reason = "やめた") {
    // 行き先を調べているあいだも phase は off なので、先に結果を無効にする
    this.token++;
    if (this.phase === "off") return;
    this.phase = "off";
    this.target = null;
    this.sinceLast = 0;
    this.body.lookAt(null);
    this.note(reason);
  }

  /** デバッグ：待たずに今すぐ散歩する */
  startNow() {
    this.cancel("やり直す");
    void this.begin(true);
  }

  /** ネムの意思（will.ts）：待たずに散歩する。作業している場所へは行かない */
  startSelf() {
    this.cancel("やり直す");
    void this.begin(false);
  }

  private async begin(force: boolean) {
    const token = ++this.token;
    this.forced = force;
    this.completed = false;
    if (this.screens && this.random() < CROSS_CHANCE && (await this.cross(token).catch(() => false))) return;
    if (token !== this.token) return;
    const frames = await this.findFrames().catch(() => [] as FrameRect[]);
    if (token !== this.token || (!force && !this.body.canStroll)) return;
    const targets = strollTargets(frames, this.body.x, this.stageWidth(), this.last, this.scale())
      .filter((t) => force || this.mayWalk(this.standFor(t)));
    const target = pickTarget(targets, this.random);
    if (!target) {
      this.note("眺めるものが見つからなかった");
      this.sinceLast = 0;
      return;
    }
    this.target = target;
    this.last = target;
    // 気づく：まだ動かず、目だけ先に向ける
    this.phase = "notice";
    this.t = 0;
    this.wait = 0.45 + 0.25 * this.random();
    this.body.wake();
    this.body.lookAt({ x: target.x, y: target.y });
    this.note(`気づいた（${target.kind}、x ${Math.round(target.x)}）`);
  }

  private standFor(target: StrollTarget): number {
    return standPoint(target, this.body.x, this.stageWidth(), 70 * this.scale());
  }

  private walk(x: number, then: () => void) {
    const token = this.token;
    const target = this.target;
    this.body.walkTo(x, (interrupted) => {
      if (token !== this.token) return;
      if (interrupted) {
        this.cancel("歩く途中で止められた");
        return;
      }
      then();
    }, "free");
    // 歩き出すと見る先が消える（startMotion）ので、歩きながらも対象を見る
    if (target) this.body.lookAt({ x: target.x, y: target.y });
  }

  tick(dt: number) {
    this.sinceLast += dt;
    if (this.phase !== "off" && this.body.holding) {
      this.cancel("つかまれた");
      return;
    }
    // となりの画面へ移る途中は、画面の端に残らないように、着くまで続ける
    if (this.body.inMusic && !this.forced && this.phase !== "off" && this.phase !== "cross") {
      this.cancel("曲に乗り始めた");
      return;
    }
    if (this.phase === "off") {
      this.secondTimer += dt;
      if (this.secondTimer < 1) return;
      this.secondTimer = 0;
      if (this.body.canStroll && shouldStart(this.level(), this.body.idleSeconds, this.sinceLast, this.random)) {
        void this.begin(false);
      }
      return;
    }
    const target = this.target;
    if (!target) return;
    this.t += dt;
    if (this.phase === "leave" && this.lookBack && this.t > this.wait + 0.9) {
      // 少し離れてから、一度だけ振り返る
      this.body.lookAt(this.t < this.wait + 1.7 ? { x: target.x, y: target.y } : null);
      if (this.t >= this.wait + 1.7) this.lookBack = false;
      return;
    }
    switch (this.phase) {
      case "notice":
        if (this.t >= this.wait) {
          // 気づいているあいだに、使う人がそこで作業を始めていたら、行かずに見るだけにする
          if (!this.forced && !this.mayWalk(this.standFor(target))) {
            this.startWatch(1.2 + this.random());
            break;
          }
          this.phase = "approach";
          this.walk(this.standFor(target), () => this.startWatch(2.2 + 1.6 * this.random()));
        }
        break;
      case "watch":
        this.refreshTimer += dt;
        if (this.refreshTimer >= 1.5) {
          this.refreshTimer = 0;
          void this.recheck(target);
        }
        if (this.t >= this.wait) {
          // 興味が続いた回だけ、横へ一歩ずれてもう一度見る
          const step = (this.body.x < target.x ? -1 : 1) * 40 * this.scale();
          if (this.random() < 0.35 && this.mayWalk(this.body.x + step)) {
            this.phase = "shift";
            this.walk(this.body.x + step, () => this.startWatch(1.2 + this.random()));
            this.note("横へずれてもう一度見る");
          } else {
            this.leave();
          }
        }
        break;
      case "shift":
      case "approach":
        break;
      case "leave":
        // 体が先に帰る方向へ向かい、目は少し遅れて離す
        if (this.t >= this.wait) this.body.lookAt(null);
        break;
    }
  }

  private startWatch(seconds: number) {
    if (!this.target) return;
    this.phase = "watch";
    this.t = 0;
    this.wait = seconds;
    this.refreshTimer = 0;
    this.body.lookAt({ x: this.target.x, y: this.target.y });
    this.note(`眺める（${seconds.toFixed(1)} 秒）`);
  }

  /** 眺めているあいだに対象が動いた・消えたら、見直すか、眺めるのをやめる */
  private async recheck(target: StrollTarget) {
    const token = this.token;
    const frames = await this.findFrames().catch(() => null);
    if (token !== this.token || this.phase !== "watch" || !frames) return;
    const found = frames
      .filter((f) => f.kind === target.kind)
      .map((f) => ({ x: (f.left + f.right) / 2, y: (f.top + f.bottom) / 2, width: f.right - f.left, kind: f.kind }))
      .find((f) => Math.hypot(f.x - target.x, f.y - target.y) < 48 * this.scale());
    if (!found) {
      this.note("対象が見えなくなった");
      this.leave();
      return;
    }
    this.target = found;
    this.body.lookAt({ x: found.x, y: found.y });
  }

  private leave() {
    const target = this.target;
    if (!target) return;
    this.phase = "leave";
    this.lookBack = this.random() < LOOK_BACK;
    this.t = 0;
    this.wait = 0.5 + 0.3 * this.random();
    const away = this.body.x < target.x ? -1 : 1;
    const dist = (120 + 160 * this.random()) * this.scale();
    const token = this.token;
    const end = () => {
      if (token !== this.token) return;
      this.phase = "off";
      this.completed = true;
      this.target = null;
      this.sinceLast = 0;
      this.body.lookAt(null);
      this.note("離れた");
    };
    // 離れる先で使う人が作業していたら、反対側へ。どちらも空いていなければ、その場で見るのをやめる
    const to = [away, -away].map((side) => this.body.x + side * dist).find((x) => this.mayWalk(x));
    if (to === undefined) {
      end();
      return;
    }
    this.body.walkTo(to, end, "free");
    // 歩き出しで見る先が消えるので、離れはじめは対象を見たまま（目が遅れて離れる）
    this.body.lookAt({ x: target.x, y: target.y });
    this.note("離れる");
  }
}
