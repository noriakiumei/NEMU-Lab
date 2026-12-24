import type { Backend } from "./backend";
import type { Actor } from "./actor";
import { staleHit, wantsClicks } from "./click-rules";
import type { Stage } from "./stage";

/** 描画が止まったとみなすまでの時間（ミリ秒）。ふつうは 1 フレーム 16ms ごとに判定する */
const STALE_MS = 250;

/**
 * マウスが NEMU. の上にあるときだけ、NEMU. がクリックを受け取る。それ以外は下のアプリに通す。
 *
 * Tauri には Electron の setIgnoreMouseEvents(true, { forward: true }) にあたる機能がなく、
 * クリックを下に通しているあいだは WebView にマウスの動きが届かない。
 * そこで Rust（src-tauri/src/cursor.rs）がマウスの位置を送り、ここでその位置のピクセルが
 * 透明かどうかを見て切り替える。決まりそのものは click-rules.ts（テストあり）。
 */
export class ClickThrough {
  /** いまマウスが NEMU. の上にあるか */
  hit = false;
  /** デバッグ用の「クリックを試す」で、押す場所を選んでもらっているあいだ true。画面のどこでもクリックを受け取る */
  picking = false;
  /** 切り替えた回数（確かめるときの表示用） */
  toggles = 0;

  private cursor: { x: number; y: number } | null = null;
  private candidate = false;
  private streak = 0;
  private lastUpdate = performance.now();

  constructor(
    private readonly stage: Stage,
    private readonly nemu: Actor,
    private readonly backend: Backend,
  ) {}

  async start() {
    await this.backend.setClickThrough(true);
    await this.backend.onCursor((x, y, inside) => {
      this.cursor = inside ? { x, y } : null;
      this.checkStale();
    });
    // カーソルが動かなくても、フレームが止まっていないかを見る
    window.setInterval(() => this.checkStale(), STALE_MS);
  }

  /** フレームが止まっているのに「受け取る」のままなら、下に通す側へ戻す（#34） */
  private checkStale() {
    const dragging = this.nemu.holding || this.nemu.spinning;
    if (!staleHit(this.hit, this.lastUpdate, performance.now(), STALE_MS, dragging)) return;
    this.set(false);
    this.candidate = false;
    this.streak = 0;
  }

  private set(hit: boolean) {
    this.hit = hit;
    this.toggles++;
    void this.backend.setClickThrough(!hit);
  }

  /** 毎フレーム、描いた直後に呼ぶ（描いた直後でないとピクセルを読めない） */
  update(active: boolean, ...notices: HTMLElement[]) {
    this.lastUpdate = performance.now();
    const c = this.cursor;
    const overButton = c !== null && notices.some((notice) => {
      // 「！」は吹き出しが出ているあいだ visibility で隠す。隠れているところは、下のアプリに通す
      if (notice.hidden || notice.style.visibility === "hidden") return false;
      const bounds = notice.getBoundingClientRect();
      return c.x >= bounds.left && c.x < bounds.right && c.y >= bounds.top && c.y < bounds.bottom;
    });
    // 押す場所の近くは、NEMU. の手が重なっても下のアプリに通す。それ以外では NEMU. をつかめる
    const overBody = c !== null && this.nemu.isNear(c.x, c.y) && this.stage.isOpaqueAt(c.x, c.y);
    const hit = wantsClicks({
      active,
      cursorInside: c !== null,
      clicking: this.nemu.clicking,
      picking: this.picking,
      dragging: this.nemu.holding || this.nemu.spinning,
      patted: this.nemu.patted,
      overButton,
      overBody,
      passThroughHere: c !== null && this.nemu.passesClicksAt(c.x, c.y),
    });

    // 切り替えすぎると Windows 10 で透明な部分が黒くなる報告（tauri#15947）があるので、
    // 同じ判定が 2 回続いたときだけ切り替える
    if (hit === this.candidate) {
      this.streak++;
    } else {
      this.candidate = hit;
      this.streak = 1;
    }
    if (this.streak < 2 || hit === this.hit) return;
    this.set(hit);
  }
}
