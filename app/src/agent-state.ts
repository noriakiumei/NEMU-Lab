import type { AgentState } from "./messages";

/** カーソルを重ねたときの決まり文句（バックエンドが text を付けなかったとき） */
const LABELS: Record<AgentState, string> = {
  idle: "",
  thinking: "考え中…",
  working: "作業中",
  waiting: "確認を待ってるよ",
  done: "できた！",
  trouble: "困った…",
};

/** 頭の上の印 */
const MARKS: Record<AgentState, string> = {
  idle: "",
  thinking: "…",
  working: "⚙",
  waiting: "？",
  done: "✓",
  trouble: "💦",
};

/** done・trouble が自分で消えるまで（ミリ秒） */
const FADE_MS: Partial<Record<AgentState, number>> = { done: 4000, trouble: 7000 };

/**
 * NEMU. がいま何をしているか（#163）を、頭の上の印で見せる。NEMU. にカーソルを重ねると、ひとことも出す。
 * 吹き出しが出ているあいだは、重ならないように隠す。体のゆれは actor.ts の setState
 */
export class StateMark {
  private state: AgentState = "idle";
  private text = "";
  private timer = 0;
  private readonly mark: HTMLElement;
  private readonly label: HTMLElement;

  /** onIdle は done・trouble が時間で消えたときに呼ぶ（体のゆれと表情を戻すため） */
  constructor(
    private readonly el: HTMLElement,
    private readonly onIdle: () => void,
  ) {
    this.mark = el.querySelector(".mark")!;
    this.label = el.querySelector(".label")!;
  }

  get current() {
    return this.state;
  }

  set(state: AgentState, text?: string) {
    window.clearTimeout(this.timer);
    this.state = state;
    this.text = text?.trim() || LABELS[state];
    this.el.dataset.state = state;
    this.mark.textContent = MARKS[state];
    this.label.textContent = this.text;
    this.el.hidden = state === "idle";
    const fade = FADE_MS[state];
    if (fade) {
      this.timer = window.setTimeout(() => {
        this.set("idle");
        this.onIdle();
      }, fade);
    }
  }

  /** (x, y) は頭の上。hover は、カーソルが NEMU. の上にあるか */
  place(x: number, y: number, bubbleShown: boolean, hover: boolean) {
    if (this.el.hidden) return;
    this.el.style.visibility = bubbleShown ? "hidden" : "";
    this.el.classList.toggle("hover", hover);
    const width = this.el.offsetWidth;
    const height = this.el.offsetHeight;
    // 印の真ん中を頭の上に合わせる（ひとことは印の右に出る）
    const markWidth = this.mark.offsetWidth;
    const left = Math.max(4, Math.min(x - markWidth / 2, window.innerWidth - width - 4));
    const top = Math.max(4, y - height);
    this.el.style.transform = `translate(${left}px, ${top}px)`;
  }
}
