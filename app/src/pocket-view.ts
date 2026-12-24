import type { Actor } from "./actor";
import type { OpenTabPop } from "./characters/open-tab-pose";
import { CARD_H, CARD_W } from "./characters/pocket-card";
import { PX_PER_METER } from "./stage";

// ani_ポケットにしまう の紙ときらきら。閉じたウィンドウの場所は NEMU. から遠いことが多く、
// 体を描くキャンバス（NEMU. のまわりだけ）には入らないので、画面の上に HTML で重ねて描く。
// 紙は閉じたウィンドウの大きさで出て、ふくらんでから、ぽんっと粒になり、弧を描いてポーチへ飛びこむ。
// 続けて閉じた分は、紙の後ろに重ねた束で見せ、飛んでいくうちに端をそろえる（#51）。
// 途中で止められたら（ドラッグ・ほかの指示・閉じたタブが戻った）、紙はその場から消える（最初からやり直さない）。

/** 粒の大きさ（CSS ピクセル） */
const SPECK = 24;
/** 粒が飛ぶ弧の高さ（CSS ピクセル） */
const ARC = 140;
/** きらきらの数と、広がる半径（CSS ピクセル） */
const STARS = 10;
const RADIUS = 70;
const POUCH_STARS = 7;
const POUCH_RADIUS = 40;
/** 束で後ろに見せる紙の数の上限と、1 枚ごとのずれ（CSS ピクセル。紙の大きさに対して） */
const STACK_MAX = 3;
const STACK_STEP = 7;
/** 途中で止められた紙が消えるまで（ミリ秒）。戻ったタブの紙は、元の場所へ戻りながら消える */
const FADE_MS = 260;
const GIVE_BACK_MS = 380;

/** 紙をいま置いている場所（止められたとき、ここから消す） */
interface Placed {
  x: number;
  y: number;
  w: number;
  h: number;
  sw: number;
  sh: number;
  turn: number;
  opacity: number;
  from: { x: number; y: number; width: number; height: number };
}

export class PocketView {
  private readonly root = document.createElement("div");
  private readonly card = document.createElement("div");
  private readonly title = document.createElement("span");
  private readonly burst: HTMLDivElement;
  private readonly pouchBurst: HTMLDivElement;
  /** 最後に見せた紙（見えていなければ null） */
  private placed: Placed | null = null;
  /** 止められた紙を消しているところ（始めた時刻と、元の場所へ戻すか） */
  private leaving: { start: number; back: boolean; at: Placed } | null = null;
  /** 次に止められたら、元の場所へ戻す（giveBack） */
  private backNext = false;

  constructor(parent: HTMLElement) {
    this.root.className = "pocket-view";
    this.card.className = "pocket-card";
    const bar = document.createElement("div");
    bar.className = "pocket-card__bar";
    this.title.className = "pocket-card__title";
    const close = document.createElement("span");
    close.className = "pocket-card__close";
    close.textContent = "×";
    bar.append(this.title, close);
    const body = document.createElement("div");
    body.className = "pocket-card__body";
    body.innerHTML = '<i class="pocket-card__head"></i><i></i><i></i><i></i>';
    this.card.append(bar, body);
    this.burst = this.makeBurst(STARS);
    this.pouchBurst = this.makeBurst(POUCH_STARS);
    this.root.append(this.card, this.burst, this.pouchBurst);
    this.root.hidden = true;
    parent.append(this.root);
  }

  private makeBurst(count: number): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "pocket-burst";
    for (let i = 0; i < count; i++) {
      const star = document.createElement("i");
      const a = (i / count) * Math.PI * 2 + (i % 2) * 0.3;
      const r = i % 2 ? 0.7 : 1;
      star.style.setProperty("--dx", `${Math.cos(a) * r}`);
      star.style.setProperty("--dy", `${Math.sin(a) * r}`);
      star.style.setProperty("--spin", `${(i % 2 ? 1 : -1) * (180 + i * 20)}deg`);
      star.dataset.color = String(i % 3);
      el.append(star);
    }
    return el;
  }

  private setBurst(el: HTMLDivElement, u: number, x: number, y: number, radius: number) {
    el.hidden = u <= 0 || u >= 1;
    if (el.hidden) return;
    const out = 1 - (1 - u) ** 3; // はじめに速く広がる
    el.style.transform = `translate(${x}px, ${y}px)`;
    el.style.setProperty("--r", `${radius * out}px`);
    el.style.setProperty("--u", `${u}`);
    el.style.setProperty("--size", `${Math.sin(Math.PI * Math.min(1, u * 1.6))}`);
    el.style.opacity = `${1 - u * u}`;
  }

  /** 紙を置く。止められたときのために、置いた場所を覚えておく */
  private put(at: Placed) {
    this.card.style.width = `${at.w}px`;
    this.card.style.height = `${at.h}px`;
    this.card.style.transform =
      `translate(${at.x - at.w / 2}px, ${at.y - at.h / 2}px) rotate(${at.turn}deg) scale(${at.sw / at.w}, ${at.sh / at.h})`;
    this.card.style.opacity = `${at.opacity}`;
    this.placed = at;
  }

  /**
   * 束（count 枚）を、紙の後ろに少しずつずらして重ねて見せる。spread は、ずれの大きさ（1 = ばらばら、0 = 端がそろった）。
   * ずれは紙の拡大・縮小のあとの大きさで見えるので、scale で割っておく
   */
  private setStack(count: number, spread: number, scale: number) {
    const sheets = Math.min(STACK_MAX, count - 1);
    if (sheets <= 0) {
      this.card.style.boxShadow = "";
      return;
    }
    const layers: string[] = [];
    for (let i = 1; i <= sheets; i++) {
      const d = (STACK_STEP * i * (0.25 + 0.75 * spread)) / Math.max(0.05, scale);
      const tilt = (i % 2 ? 1 : -1) * 2 * spread;
      layers.push(`${d + tilt}px ${-d}px 0 -2px #fff`, `${d + tilt}px ${-d}px 0 0 #8a7fb0`);
    }
    // style.css の .pocket-card の影（下の影と、粒になったときの光）も残す
    layers.push(
      "0 6px 18px rgb(40 20 80 / calc((1 - var(--speck)) * 22%))",
      "0 0 calc(var(--speck) * 40px) calc(var(--speck) * 12px) rgb(200 255 60 / calc(var(--speck) * 90%))",
    );
    this.card.style.boxShadow = layers.join(", ");
  }

  private setTitle(title: string, count: number) {
    const name = title || "タブ";
    this.title.textContent = count > 1 ? `${name}（ほか ${count - 1} 枚）` : name;
  }

  /**
   * ani_たたんでしまう：閉じた場所の紙が、手に持つ大きさまで縮みながら、両手のあいだへ弧を描いて飛ぶ。
   * 届いたら（fly が 1）消して、体が 3D の紙を持つ
   */
  private flyToHands(
    fly: number,
    from: { x: number; y: number; width: number; height: number },
    hands: { x: number; y: number },
    count: number,
  ) {
    this.burst.hidden = this.pouchBurst.hidden = true;
    this.card.hidden = fly >= 1;
    if (this.card.hidden) {
      this.placed = null;
      return;
    }
    const k = fly * fly * (3 - 2 * fly);
    const w = Math.max(1, from.width);
    const h = Math.max(1, from.height);
    const sw = w + (CARD_W * PX_PER_METER - w) * k;
    const sh = h + (CARD_H * PX_PER_METER - h) * k;
    const x = from.x + (hands.x - from.x) * k;
    const y = from.y + (hands.y - from.y) * k - Math.sin(Math.PI * k) * ARC * 0.5;
    this.card.style.setProperty("--speck", "0");
    this.card.style.borderRadius = "12px";
    this.put({ x, y, w, h, sw, sh, turn: Math.sin(Math.PI * k) * 12, opacity: 1, from });
    // 手もとへ来るうちに、束の端をそろえる
    this.setStack(count, 1 - k, sw / w);
  }

  /** 閉じたタブが戻ったので、しまうのをやめた。いま見えている紙は、元のウィンドウの場所へ戻りながら消える */
  giveBack() {
    this.backNext = true;
  }

  /** 止められた紙を、止められたときの場所から消す。消し終えたら false */
  private fadeOut(now: number): boolean {
    const l = this.leaving;
    if (!l) return false;
    const u = (now - l.start) / (l.back ? GIVE_BACK_MS : FADE_MS);
    if (u >= 1) {
      this.leaving = null;
      this.placed = null;
      this.card.style.boxShadow = "";
      return false;
    }
    const a = l.at;
    this.burst.hidden = this.pouchBurst.hidden = true;
    this.card.hidden = false;
    if (l.back) {
      // 元の場所・大きさへ戻りながら薄くなる
      const k = u * u * (3 - 2 * u);
      const f = a.from;
      this.put({
        ...a,
        x: a.x + (f.x - a.x) * k,
        y: a.y + (f.y - a.y) * k,
        sw: a.sw + (Math.max(1, f.width) - a.sw) * k,
        sh: a.sh + (Math.max(1, f.height) - a.sh) * k,
        turn: a.turn * (1 - k),
        opacity: a.opacity * (1 - u),
      });
    } else {
      // その場で、少し沈みながら薄くなる
      this.put({ ...a, y: a.y + 12 * u, opacity: a.opacity * (1 - u) });
    }
    this.placed = a;
    return true;
  }

  /**
   * openTab（#344）：ポーチから出た光る粒が、弧を描いて新しいタブの場所（to）へ飛び、着いたらぽんっとはじけて紙のタブに広がる。
   * ani_ポケットにしまう の逆の向き
   */
  private throwOut(out: OpenTabPop, to: { x: number; y: number; width: number; height: number }, pouch: { x: number; y: number }) {
    this.setBurst(this.pouchBurst, out.pouchBurst, pouch.x, pouch.y, POUCH_RADIUS);
    this.setBurst(this.burst, out.burst, to.x, to.y, RADIUS);
    this.card.hidden = out.show <= 0;
    if (this.card.hidden) return;
    const w = Math.max(1, to.width);
    const h = Math.max(1, to.height);
    const k = out.speck;
    // 広がった紙は、一度少し大きくなってから落ち着く
    const grow = 1 + 0.1 * out.squash;
    const sw = w * (1 - k) * grow + SPECK * k;
    const sh = h * (1 - k) * grow + SPECK * k;
    const x = pouch.x + (to.x - pouch.x) * out.fly;
    const y = pouch.y + (to.y - pouch.y) * out.fly - Math.sin(Math.PI * out.fly) * ARC;
    const turn = (1 - out.fly) * -360 + k * 90 * out.fly;
    this.card.style.width = `${w}px`;
    this.card.style.height = `${h}px`;
    this.card.style.transform =
      `translate(${x - w / 2}px, ${y - h / 2}px) rotate(${turn}deg) scale(${sw / w}, ${sh / h})`;
    this.card.style.opacity = `${out.show}`;
    this.card.style.setProperty("--speck", `${k}`);
    this.card.style.borderRadius = `calc(${12 * (1 - k)}px + ${50 * k * k}%)`;
  }

  update(nemu: Actor) {
    const v = nemu.pocketView;
    const now = performance.now();
    if (!v) {
      // 紙が見えているうちに止められた：いまの場所から消す（最初からやり直さない）
      if (this.placed && !this.leaving) this.leaving = { start: now, back: this.backNext, at: this.placed };
      this.backNext = false;
      this.root.hidden = !this.fadeOut(now);
      return;
    }
    this.leaving = null;
    this.backNext = false;
    this.root.hidden = false;
    const { pop, fold, out, from, pouch, count } = v;
    this.setTitle(v.title, count);
    if (fold) {
      this.flyToHands(fold.fly, from, fold.hands, count);
      return;
    }
    if (out) {
      this.throwOut(out, from, pouch);
      return;
    }
    if (!pop) return;
    this.setBurst(this.burst, pop.burst, from.x, from.y, RADIUS);
    this.setBurst(this.pouchBurst, pop.pouchBurst, pouch.x, pouch.y, POUCH_RADIUS);
    this.card.hidden = pop.show <= 0;
    if (this.card.hidden) {
      this.placed = null;
      return;
    }
    // ふくらむ（横に広がって縦につぶれる）→ 縮んで丸い粒になる → 弧を描いてポーチへ
    const w = Math.max(1, from.width);
    const h = Math.max(1, from.height);
    const k = pop.shrink;
    const sw = w * (1 + 0.14 * pop.squash) * (1 - k) + SPECK * k;
    const sh = h * (1 - 0.12 * pop.squash) * (1 - k) + SPECK * k;
    const x = from.x + (pouch.x - from.x) * pop.fly;
    const y = from.y + (pouch.y - from.y) * pop.fly - Math.sin(Math.PI * pop.fly) * ARC;
    // 縮むほど中身を消して、光る粒にする
    this.card.style.setProperty("--speck", `${k}`);
    this.card.style.borderRadius = `calc(${12 * (1 - k)}px + ${50 * k * k}%)`;
    this.put({ x, y, w, h, sw, sh, turn: k * 270 + pop.fly * 360, opacity: pop.show, from });
    // 束は、ふくらむまでに端がそろい、粒になるころには 1 つに重なる
    this.setStack(k < 0.5 ? count : 1, 1 - pop.align, sw / w);
  }
}
