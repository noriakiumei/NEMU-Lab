// 書きかけの文と、前に送った文（改善の切り替えの drafts・recall）。chat.ts から使う。

/** 書きかけの文を、部屋ごとに残す */
export class Drafts {
  private texts: Record<string, string>;
  /** 書きかけを、開いているあいだだけ覚える部屋（見たものの話が入っている。決定 095） */
  private readonly held = new Set<string>();

  constructor(
    private readonly key: string,
    private readonly store: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  ) {
    this.texts = {};
    try {
      const saved: unknown = JSON.parse(store.getItem(key) ?? "{}");
      if (saved && typeof saved === "object") {
        for (const [room, text] of Object.entries(saved)) if (typeof text === "string") this.texts[room] = text;
      }
    } catch {
      // 壊れていたら、書きかけはないものとして始める
    }
  }

  get(room: string): string {
    return this.texts[room] ?? "";
  }

  set(room: string, text: string) {
    if (text) this.texts[room] = text;
    else {
      delete this.texts[room];
      this.held.delete(room);
    }
    this.store.setItem(this.key, JSON.stringify(Object.fromEntries(Object.entries(this.texts).filter(([name]) => !this.held.has(name)))));
  }

  /** この部屋の書きかけを、空になるまで、ファイルに残さない */
  hold(room: string) {
    this.held.add(room);
    this.set(room, this.get(room) || " ");
  }

  clear() {
    this.texts = {};
    this.held.clear();
    this.store.removeItem(this.key);
  }
}

/** 前に送った文をたどる位置。0 が、まだ呼び出していないとき */
export class Recall {
  private back = 0;

  /** sent は送った文（古い順）。いまの入力 now が、呼び出した文か空のときだけ動く。動かないときは null */
  move(sent: readonly string[], now: string, step: 1 | -1): string | null {
    // 呼び出したあとに書きかえていたら、書きかけとして扱う
    if (now !== (this.back === 0 ? "" : sent.at(-this.back))) {
      this.back = 0;
      if (now !== "") return null;
    }
    const next = this.back + step;
    if (next < 0 || next > sent.length) return null;
    this.back = next;
    return next === 0 ? "" : sent.at(-next)!;
  }

  reset() {
    this.back = 0;
  }
}
