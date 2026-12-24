import type { Ledge } from "./actor/sit";

// 地面認識モード（#332）の「認識した地面を見せる」。NEMU. が地面としている線（床・ウィンドウの上のふち・ウィンドウの中の地面）を、
// 種類と名前の札と一緒に画面に重ねる。見せるだけで、クリックは下のアプリに通す（pointer-events: none）。

/** 種類の札（Rust の grounds.rs の種類） */
const KIND_NAMES: Record<string, string> = {
  titlebar: "タイトルバー",
  tabs: "タブの列",
  toolbar: "ツールバー",
  menubar: "メニューバー",
  statusbar: "ステータスバー",
  header: "見出しの列",
  panel: "パネルの境目",
  bar: "帯",
  field: "入力欄",
};

export class GroundView {
  private readonly root: HTMLDivElement;
  private key = "";

  constructor(parent: HTMLElement) {
    this.root = document.createElement("div");
    this.root.id = "ground-view";
    this.root.hidden = true;
    parent.append(this.root);
  }

  /** 見せる・しまう */
  set shown(on: boolean) {
    this.root.hidden = !on;
    if (!on) this.key = "";
  }

  get shown(): boolean {
    return !this.root.hidden;
  }

  /** 地面を描き直す。floorY は床（タスクバーの上の端）、width は舞台の幅、foot は NEMU. がいま立っている地面の id（床は 0、分からないときは null） */
  draw(ledges: readonly Ledge[], floorY: number, width: number, foot: number | null) {
    if (!this.shown) return;
    const key = JSON.stringify([ledges, floorY, width, foot]);
    if (key === this.key) return;
    this.key = key;
    const lines: HTMLElement[] = [this.line(0, width, floorY, "床", "floor", foot === 0)];
    for (const l of ledges) {
      const label = l.kind ? `${KIND_NAMES[l.kind] ?? l.kind}${l.name ? `「${l.name}」` : ""}` : "ウィンドウのふち";
      const spans = l.open ?? [[l.left, l.right] as const];
      spans.forEach(([a, b], i) => lines.push(this.line(a, b, l.y, i === 0 ? label : "", l.kind ? "part" : "edge", l.id === foot)));
    }
    this.root.replaceChildren(...lines);
  }

  private line(left: number, right: number, y: number, label: string, kind: string, here: boolean): HTMLElement {
    const el = document.createElement("div");
    el.className = `ground-line ground-${kind}${here ? " ground-here" : ""}`;
    el.style.left = `${left}px`;
    el.style.top = `${y}px`;
    el.style.width = `${Math.max(0, right - left)}px`;
    if (label) {
      const tag = document.createElement("span");
      tag.textContent = label;
      el.append(tag);
    }
    return el;
  }
}
