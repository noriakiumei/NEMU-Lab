// 使う人が作業している場所（いちばん前のウィンドウ・カーソル・文字を入れている場所・いまクリックした場所）に、
// NEMU. が自分からは近づかないようにする。決めた理由は docs/decisions/049-keep-clear-of-work.md。
// - 自分から歩く（散歩・見に行く・曲に乗って進む）ときは、そこへ行かず、横切りもしない（Actor.clearWay）
// - 文字を打つ・すぐそばをクリックするときに、もうそこに立っていたら、空いているところへ 1 回よける（StepAside）
// 使う人が置いた場所（ふちに腰かけた・つかんでいる）と、頼まれた動きは変えない。
// ウィンドウの中は読まない（読むと、打っているアプリが止まる）。決まりは純粋な形にして、app/tests/keep-clear.test.mjs で確かめる。

import type { DeskWindow } from "./desk";

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 横の範囲（CSS ピクセル）。near は、カーソル・文字を入れている場所・クリックした場所（ウィンドウより先に守る） */
export interface Zone {
  left: number;
  right: number;
  near: boolean;
}

/** 体の横幅の半分と、縦の範囲、歩いて行ける範囲（CSS ピクセル） */
export interface BodySpan {
  half: number;
  top: number;
  bottom: number;
  lo: number;
  hi: number;
}

/** 最後に手を動かしてから、作業中とみなす時間（ミリ秒）。動画を見ているだけなら、いつもどおり歩いてよい */
export const ACTIVE_FOR = 60_000;
/** クリックした場所を避ける時間と、クリックしたすぐあととみなす時間（ミリ秒） */
export const CLICK_FOR = 10_000;
const CLICK_NOW = 3_000;
/** カーソル・文字を入れている場所・クリックした場所の、まわりの広さ（CSS ピクセル。大きさの倍率をかける前） */
const PAD = { cursor: 90, caret: 110, click: 90 };

/** 作業している（いちばん前の）ウィンドウ */
const frontOf = (windows: readonly DeskWindow[]) => windows.find((w) => !w.taskbar && !w.topmost);

export class WorkPlace {
  private windows: readonly DeskWindow[] = [];
  private cursor: { x: number; y: number } | null = null;
  private caret: Box | null = null;
  private click: { x: number; y: number; at: number } | null = null;
  private pressed = false;
  /** カーソルが、この画面の外にある */
  private outside = false;
  private lastActive = -Infinity;
  private frontId: number | null = null;

  setWindows(windows: readonly DeskWindow[]) {
    this.windows = windows;
    // 別のウィンドウに移ったら、前に文字を入れていた場所は忘れる
    const id = frontOf(windows)?.id ?? null;
    if (id !== this.frontId) this.caret = null;
    this.frontId = id;
  }

  /** カーソルが動いた・ボタンを押した。onNemu は、NEMU. の上にあるか（撫でる・つかむのは作業ではない） */
  pointer(x: number, y: number, inside: boolean, button: boolean, onNemu: boolean, now: number) {
    this.lastActive = now;
    this.outside = !inside;
    this.cursor = inside && !onNemu ? { x, y } : null;
    if (button && !this.pressed && inside && !onNemu) this.click = { x, y, at: now };
    this.pressed = button;
  }

  typed(now: number) {
    this.lastActive = now;
  }

  /** 文字を入れている場所。打つ手を休めているあいだも（作業中のあいだは）覚えておく */
  setCaret(caret: Box) {
    this.caret = caret;
  }

  /** NEMU. のすぐそば（クリックした場所の範囲か、クリックしたウィンドウに体が重なるところ）を、いまクリックしたか */
  clickedNear(now: number, here: number, body: BodySpan, scale: number): boolean {
    const c = this.click;
    if (!c || now - c.at >= CLICK_NOW) return false;
    const pad = PAD.click * scale;
    const over = (box: Box) => box.left < here + body.half && box.right > here - body.half && box.top < body.bottom && box.bottom > body.top;
    if (over({ left: c.x - pad, right: c.x + pad, top: c.y - pad, bottom: c.y + pad })) return true;
    const front = frontOf(this.windows);
    return front !== undefined && c.x >= front.left && c.x < front.right && c.y >= front.top && c.y < front.bottom && over(front);
  }

  /** 使う人が、いま、この画面（幅 width）の外で作業しているか */
  elsewhere(now: number, width: number): boolean {
    if (now - this.lastActive >= ACTIVE_FOR) return false;
    const front = frontOf(this.windows);
    return this.outside || (front !== undefined && (front.right <= 0 || front.left >= width));
  }

  /** いま避けるところ。体の高さにかからないものは、横に重なっていても邪魔にならないので入れない */
  zones(now: number, body: BodySpan, scale: number): Zone[] {
    if (now - this.lastActive >= ACTIVE_FOR) return [];
    const out: Zone[] = [];
    const add = (box: Box, pad: number, near: boolean) => {
      if (box.bottom + pad <= body.top || box.top - pad >= body.bottom) return;
      out.push({ left: box.left - pad, right: box.right + pad, near });
    };
    const point = (p: { x: number; y: number }) => ({ left: p.x, right: p.x, top: p.y, bottom: p.y });
    if (this.cursor) add(point(this.cursor), PAD.cursor * scale, true);
    if (this.caret) add(this.caret, PAD.caret * scale, true);
    if (this.click && now - this.click.at < CLICK_FOR) add(point(this.click), PAD.click * scale, true);
    const front = frontOf(this.windows);
    if (front) {
      // 画面いっぱいのウィンドウでは、よける先がなくなるので、画面の両端に体 1 つ分ずつ残す
      const left = Math.max(front.left, body.lo + body.half);
      const right = Math.min(front.right, body.hi - body.half);
      if (left < right) add({ left, right, top: front.top, bottom: front.bottom }, 0, false);
    }
    return out;
  }
}

function hits(x: number, half: number, zone: Zone): boolean {
  return x + half > zone.left && x - half < zone.right;
}

/** here から to へ歩いてよいか：着いた場所が空いていて、途中でも横切らない（いま重なっているところからは、出てよい） */
export function clearWay(here: number, to: number, half: number, zones: readonly Zone[]): boolean {
  const from = Math.min(here, to) - half;
  const until = Math.max(here, to) + half;
  return zones.every((z) => !hits(to, half, z) && (hits(here, half, z) || until <= z.left || from >= z.right));
}

/**
 * よける先：画面の端か、避けるところのすぐ横のうち、空いていていちばん近いところ。ほかの避けるところを横切る先は後回し。
 * どこも空いていなければ、カーソル・文字を入れている場所・クリックした場所だけを避ける。それもなければ null
 */
export function quietSpot(here: number, body: BodySpan, zones: readonly Zone[]): number | null {
  const { half, lo, hi } = body;
  const cost = (x: number) => Math.abs(x - here) + (clearWay(here, x, half, zones) ? 0 : hi - lo);
  const spots = [lo, hi, ...zones.flatMap((z) => [z.left - half, z.right + half])]
    .filter((x) => x >= lo && x <= hi && !zones.some((z) => hits(x, half, z)))
    .sort((a, b) => cost(a) - cost(b));
  if (spots.length > 0) return spots[0];
  const near = zones.filter((z) => z.near);
  return near.length < zones.length ? quietSpot(here, body, near) : null;
}

/** 重なってから、よけはじめるまで（秒）と、一度よけてから、次によけるまで（秒）。カーソルに追われて歩き回らないように */
const STEP_AFTER = 1.5;
const STEP_GAP = 10;

/** もう作業の場所に立っているときに、よけるか */
export class StepAside {
  private over = 0;
  private wait = 0;

  /** 毎フレーム呼ぶ。may は、いまよけてよいか（手を動かしていて、NEMU. が床で何もしていない）。よける先を 1 回だけ返す */
  tick(dt: number, may: boolean, here: number, body: BodySpan, zones: () => readonly Zone[]): number | null {
    this.wait = Math.max(0, this.wait - dt);
    if (!may || this.wait > 0) {
      this.over = 0;
      return null;
    }
    const now = zones();
    if (!now.some((z) => hits(here, body.half, z))) {
      this.over = 0;
      return null;
    }
    this.over += dt;
    if (this.over < STEP_AFTER) return null;
    this.over = 0;
    this.wait = STEP_GAP;
    const to = quietSpot(here, body, now);
    return to !== null && Math.abs(to - here) >= 1 ? to : null;
  }
}
