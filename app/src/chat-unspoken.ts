// 声を出せなかった返事の印（NEMU-Lab #75、chat.ts から使う）。
// 出すのはこの画面を開いているあいだだけ。記録には残さない（ほかの PC に同期すると、そこでは鳴ったかが分からないため）。

/** 声のワーカーが知らせる、声を出せなかった文のある返事（voice.rs の Skipped）。answer は読み上げた返事の番号 */
export type Skipped = { answer: number; reason: "busy" | "failed" };

export class Unspoken {
  /** 返事の番号 → 理由。返事の本文より先に届くこともある */
  private readonly reasons = new Map<number, Skipped["reason"]>();
  /** 発言 → 返事の番号 */
  private readonly answers = new Map<string, number>();
  /** 返事の番号 → その返事の最後の発言（続けて送る返事は、発言がいくつかに分かれる） */
  private readonly last = new Map<number, string>();

  skipped({ answer, reason }: Skipped) {
    this.reasons.set(answer, reason);
  }

  /** 読み上げた返事が、発言として画面に出た。止めた・失敗した返事では呼ばない */
  answered(id: string, answer: number) {
    this.answers.set(id, answer);
    this.last.set(answer, id);
  }

  /** 返事の下に出すことば。声が出ていれば null */
  note(id: string | undefined): string | null {
    const answer = id ? this.answers.get(id) : undefined;
    if (answer === undefined || this.last.get(answer) !== id) return null;
    const reason = this.reasons.get(answer);
    if (!reason) return null;
    return reason === "busy" ? "声を出せませんでした（PC が混んでいます）" : "声を出せませんでした";
  }
}
