// 声を出せなかった返事の印（NEMU-Lab #75、chat.ts から使う）。
// 出すのはこの画面を開いているあいだだけ。記録には残さない（ほかの PC に同期すると、そこでは鳴ったかが分からないため）。

/** 声のワーカーが知らせる理由（voice.rs の skipped_report） */
export type SkipReason = "busy" | "failed";
type Said = { id?: string; from: string; at?: number; failed?: boolean };

export class Unspoken {
  private readonly turns = new Map<string, SkipReason>();
  /** まだ書き終わっていない返事の分 */
  private pending: SkipReason | null = null;

  /** 使う人が次に話しかけた。前の返事の声はもう読まれない */
  start() {
    this.pending = null;
  }

  /** 声を出せなかった。ネムが返事を書いている途中（writing）なら、その返事が届くまで待つ */
  skipped(reason: SkipReason, writing: boolean, said: Said[]) {
    if (writing) {
      this.pending = reason;
      return;
    }
    const last = said
      .filter((turn) => turn.from === "nemu" && turn.id && !turn.failed)
      .reduce<Said | null>((found, turn) => (found && (found.at ?? 0) > (turn.at ?? 0) ? found : turn), null);
    if (last?.id) this.turns.set(last.id, reason);
  }

  /** ネムの返事が届いた */
  answered(id: string) {
    if (this.pending) this.turns.set(id, this.pending);
    this.pending = null;
  }

  /** 返事の下に出すことば。声が出ていれば null */
  note(id: string | undefined): string | null {
    const reason = id ? this.turns.get(id) : undefined;
    if (!reason) return null;
    return reason === "busy" ? "声を出せませんでした（PC が混んでいます）" : "声を出せませんでした";
  }
}
