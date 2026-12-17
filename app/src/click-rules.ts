// NEMU. のウィンドウがクリックを受け取るか（true）、下のアプリに通すか（false）の決まり（#34）。
// ウィンドウは画面全体を覆うので、受け取っているあいだは画面のどこを押しても下のアプリに届かない。
// だから「受け取る」は、NEMU. の体・操作できる部品の上か、つかんでいる最中だけにする。
// 純粋な関数にして、app/tests/click-rules.test.mjs で確かめる。

export type HitInput = {
  /** 登場が終わり、終了の途中でもない */
  active: boolean;
  /** マウスがこのウィンドウの中にあるか（別のモニターや画面の外なら false） */
  cursorInside: boolean;
  /** AI の操作で、いまクリックを下のアプリへ送るところ（カーソルがどこにあっても通す） */
  clicking: boolean;
  /** デバッグ用の「クリックを試す」で、押す場所を選んでもらっている */
  picking: boolean;
  /** NEMU. をつかんでいる・回している（マウスが体から外れても受け取り続ける） */
  dragging: boolean;
  /** 頭を撫でられている */
  patted: boolean;
  /** カーソルの下に、押せる部品（「！」・カンペのカード）がある */
  overButton: boolean;
  /** カーソルの下の NEMU. の絵が透明でない（体の上） */
  overBody: boolean;
  /** 押しに行く場所のそばなど、体の上でもクリックを通す場所 */
  passThroughHere: boolean;
};

export function wantsClicks(s: HitInput): boolean {
  if (!s.active) return false;
  // つかんでいるあいだは、ウィンドウの外へ出ても離すまで受け取る（ドラッグを続ける・別のモニターへ運ぶため）
  if (s.dragging) return true;
  // NEMU. が押すクリックを、NEMU. が受け取ってしまわないように
  if (s.clicking) return false;
  if (s.picking) return true;
  // カーソルがウィンドウの外なら、撫でる・ボタンの判定は残さない（外へ出たのに画面を吸い続けない）
  if (!s.cursorInside) return false;
  if (s.overButton || s.patted) return true;
  return s.overBody && !s.passThroughHere;
}

/**
 * 判定は毎フレーム描いた直後に行う。フレームが止まる（ウィンドウが隠れて描かれない・重くて止まる）と、
 * 「受け取る」のまま残って画面全体が押せなくなる。最後の判定から staleMs たったら、下に通す側へ戻す
 */
export function staleHit(hit: boolean, lastUpdateMs: number, nowMs: number, staleMs: number, dragging: boolean): boolean {
  return hit && !dragging && nowMs - lastUpdateMs > staleMs;
}
