import { improved } from "./improvements";

/** そのセリフの吹き出しを出しておく長さ（ミリ秒）。long は、長いセリフを読み終わるまで出すか（改善の切り替え） */
export function bubbleMs(text: string, long = improved("long-bubble")): number {
  return Math.min(1200 + text.length * 120, long ? 15000 : 6000);
}

/** カーソルを重ねていても、吹き出しを出しておくのはここまで（ミリ秒。出してから数える） */
export const HOLD_MS = 30_000;

/** NEMU. の頭の上に出る吹き出し */
export class Bubble {
  private timer = 0;
  private onHide: ((interrupted: boolean) => void) | undefined;

  /** いまのセリフを、時間がきても残してよい時刻（performance.now）の終わり */
  private holdUntil = 0;

  /** held は、時間がきたときに、まだ消さずにおくか（カーソルを重ねて読んでいるあいだ） */
  constructor(
    private readonly el: HTMLElement,
    private readonly held: () => boolean = () => false,
  ) {}

  /**
   * セリフを出す。長さに合わせた時間がたつと消え、onHide(false) を呼ぶ。
   * 消える前に次のセリフが来たら、前のセリフは onHide(true)（途中で止められた）で終わる。
   * extra は、いつもより長く出しておく時間（ミリ秒）
   */
  show(text: string, onHide?: (interrupted: boolean) => void, extra = 0) {
    this.finish(true);
    this.el.textContent = text;
    this.el.hidden = false;
    this.onHide = onHide;
    const ms = bubbleMs(text) + extra;
    this.holdUntil = performance.now() + Math.max(ms, HOLD_MS);
    this.timer = window.setTimeout(() => this.expire(), ms);
  }

  /** 時間がきた。読んでいるあいだは、離すまで待つ（待つのは HOLD_MS まで） */
  private expire() {
    if (this.held() && performance.now() < this.holdUntil) this.timer = window.setTimeout(() => this.expire(), 300);
    else this.finish(false);
  }

  /** このセリフが出ていれば、消す */
  cut(text: string) {
    if (this.shown && this.el.textContent === text) this.finish(true);
  }

  /** 頭の上に出す。上に収まらず横に clearance の余白を取れるときは、顔を隠さないよう横に出す */
  place(x: number, y: number, clearance = 0) {
    if (this.el.hidden) return;

    const margin = 8;
    const width = this.el.offsetWidth;
    const height = this.el.offsetHeight;
    const above = y - height;
    const below = above < margin;
    const spaceLeft = x - margin;
    const spaceRight = window.innerWidth - x - margin;
    const side = below && clearance > 0 && Math.max(spaceLeft, spaceRight) >= width + clearance
      ? (spaceRight > spaceLeft ? 1 : -1)
      : 0;
    const desiredLeft = side > 0 ? x + clearance : side < 0 ? x - clearance - width : x - width / 2;
    const left = Math.max(margin, Math.min(desiredLeft, window.innerWidth - width - margin));
    const preferredTop = below ? y + 24 : above;
    const top = Math.max(margin, Math.min(preferredTop, window.innerHeight - height - margin));
    const tail = Math.max(14, Math.min(x - left, width - 14));
    this.el.classList.toggle("below", below && side === 0);
    this.el.classList.toggle("beside-left", side < 0);
    this.el.classList.toggle("beside-right", side > 0);
    this.el.style.setProperty("--bubble-tail-x", `${tail}px`);
    this.el.style.transform = `translate(${left}px, ${top}px)`;
  }

  /** いま出ているか */
  get shown() {
    return !this.el.hidden;
  }

  /** 出ている吹き出しをすぐ消す（途中で止めた扱い） */
  clear() {
    this.finish(true);
  }

  /** 途中でやめて消す（相手に話を譲るとき） */
  hush() {
    if (this.shown) this.finish(true);
  }

  private finish(interrupted: boolean) {
    window.clearTimeout(this.timer);
    this.el.hidden = true;
    const done = this.onHide;
    this.onHide = undefined;
    done?.(interrupted);
  }
}

/**
 * 頭の上の「！」（ルーティン #162）。NEMU. が話したいことがあるとき、クリックされるまで出しておく。
 * 2 件以上たまっていたら、アプリの通知のように右上に赤丸で件数を出す（#418）。
 * 吹き出しが出ているあいだは、重ならないように隠しておく（吹き出しが消えたら、また出る）
 */
export class Notice {
  private readonly badge: HTMLElement;

  constructor(private readonly el: HTMLElement) {
    this.badge = el.querySelector<HTMLElement>(".notice-count")!;
  }

  get shown() {
    return !this.el.hidden;
  }

  /** 読んでいない知らせの数。0 で消える */
  setCount(count: number) {
    this.el.hidden = count <= 0;
    this.badge.hidden = count < 2;
    this.badge.textContent = count > 99 ? "99+" : String(count);
  }

  /** (x, y) は頭の上 */
  place(x: number, y: number, bubbleShown: boolean) {
    if (this.el.hidden) return;
    this.el.style.visibility = bubbleShown ? "hidden" : "";
    const width = this.el.offsetWidth;
    const height = this.el.offsetHeight;
    const left = Math.max(4, Math.min(x - width / 2, window.innerWidth - width - 4));
    const top = Math.max(4, y - height);
    this.el.style.transform = `translate(${left}px, ${top}px)`;
  }
}

/** 検索欄を画面の端から離す量（CSS ピクセル） */
const EDGE = 4;

/** タイピングのとき、NEMU. の手もと（体の手前）に出る検索欄。打った文字が1文字ずつ出る */
export class Typed {
  private timer = 0;
  /** 打っているあいだだけ手について動く。打ち終わって消えるまでは、その場に残す（手を下ろすのについていかない） */
  private typing = false;

  constructor(private readonly el: HTMLElement) {}

  show(text: string) {
    window.clearTimeout(this.timer);
    this.el.textContent = text;
    this.el.hidden = false;
    this.typing = true;
  }

  /** 最後の文字まで打ったら、手を戻すのについていかずに、その場に残す */
  hold() {
    this.typing = false;
  }

  /** 打ち終わったら、少し見せてから消す */
  hide() {
    window.clearTimeout(this.timer);
    this.typing = false;
    this.timer = window.setTimeout(() => (this.el.hidden = true), 1200);
  }

  /**
   * 上の端の真ん中を、画面の位置（CSS ピクセル）に合わせる。scale は NEMU. の大きさに合わせた倍率。
   * 画面の端で打っても文字が読めるように、欄は画面の中に収める（左上のアドレスバーで打つことが多い）
   */
  place(x: number, y: number, scale: number) {
    if (!this.typing && !this.el.hidden) return;
    const half = (this.el.offsetWidth * scale) / 2;
    const height = this.el.offsetHeight * scale;
    const left = Math.max(half + EDGE, Math.min(x, window.innerWidth - half - EDGE));
    const top = Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE));
    this.el.style.left = `${left}px`;
    this.el.style.top = `${top}px`;
    this.el.style.setProperty("--typed-scale", String(scale));
  }
}
