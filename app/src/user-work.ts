// 使う人が、ほかのアプリで文字を打っているあいだは、PC を使う量を減らして、打つのを待たせない。
// 打っているかは、バックエンドが `typing` で知らせる（src-tauri/src/typing.rs。どのキーかは見ない）。
// 決まりは純粋な形にして、app/tests/user-work.test.mjs で確かめる。

/** 打っているあいだの、1 秒に描く回数の上限。動いているとき・ほとんど動いていないとき */
export const TYPING_BUSY_FPS = 30;
export const TYPING_CALM_FPS = 15;
/**
 * 打ち終えてから、画面の中のものを読み始めるまで（ミリ秒）。ウィンドウの中を UI Automation で読むと、読まれたアプリの画面が
 * 数十〜百ミリ秒ほど止まる（2026-12-24 に実機で測った）ので、打つ手が少し止まったくらいでは読まない
 */
export const READ_AFTER = 10_000;

export class UserWork {
  typing = false;
  private until = -Infinity;

  setTyping(on: boolean, now: number) {
    if (this.typing && !on) this.until = now;
    this.typing = on;
  }

  /** 打っているか、打ち終えてから ms たっていない */
  typedWithin(ms: number, now: number): boolean {
    return this.typing || now - this.until < ms;
  }

  /** 1 秒に描く回数。calm は、呼吸くらいしか動いていないときの回数 */
  fps(usual: number, calm: number): number {
    if (!this.typing) return usual;
    return Math.min(usual, usual <= calm ? TYPING_CALM_FPS : TYPING_BUSY_FPS);
  }
}
