// 頼まれた作業が終わったあと、ふだんいる別の画面へ戻るのを、いつにするか（決定 050）。
// 結果を話しているあいだや、撫でられているあいだに消えないように、手が空いてから少し待つ。
// 使う人がつかんだら、置きたい場所があるとみなして、戻るのをやめる。

/** 手が空いてから、戻るまで（秒） */
export const HOME_AFTER = 6;

export class GoingHome {
  private wait: number | null = null;

  /** 戻ってよくなった */
  ask() {
    this.wait = HOME_AFTER;
  }

  /** 次の作業が始まった・設定を戻した */
  cancel() {
    this.wait = null;
  }

  /** 毎フレーム呼ぶ。free は、いま消えてよいか。戻るときに 1 回だけ true */
  tick(dt: number, free: boolean, held: boolean): boolean {
    if (this.wait === null) return false;
    if (held) {
      this.wait = null;
      return false;
    }
    this.wait = free ? this.wait - dt : HOME_AFTER;
    if (this.wait > 0) return false;
    this.wait = null;
    return true;
  }
}
