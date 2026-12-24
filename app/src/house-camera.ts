/** 家の絵の座標で見る場所を決め、描画と当たり判定に共通の変換を返す。 */
export function createHouseCamera(w: number, h: number) {
  const wholeScale = (width: number, height: number) => Math.min(width / w, height / h) / 1.02;
  let scale = 0;
  let targetScale = 0;
  let x = w / 2;
  let y = h / 2;
  let focus: [number, number] | null = null;
  // 今描いている範囲の幅と高さ（家の絵の px）。
  let viewW = w;
  let viewH = h;

  return {
    // 最初から細い箱庭が開いても家全体を詰め込まない。その後のリサイズでは倍率を保つ。
    resize(width: number, height: number) {
      if (!targetScale) scale = targetScale = wholeScale(Math.max(width, 640), height);
    },

    /** 寄るときはカーソルの下の点、引くときは家全体。 */
    zoom(width: number, height: number, point: [number, number] | null) {
      focus = point;
      targetScale = point
        ? Math.max(targetScale, Math.min(width / 560, height / 420))
        : wholeScale(width, height);
    },

    get canPan() {
      return focus !== null && (viewW < w || viewH < h);
    },

    /** ドラッグした分（CSS px）だけ絵を動かす。途中でつかんだときも、離したあとに流れないようにする。 */
    pan(dx: number, dy: number) {
      if (!this.canPan || (!dx && !dy)) return;
      targetScale = scale;
      x = limitCenter(x - dx / scale, w, viewW);
      y = limitCenter(y - dy / scale, h, viewH);
      focus = [x, y];
    },

    frame(dt: number, canvas: { width: number; height: number }, pixelRatio: number) {
      const k = Math.min(1, dt * 3);
      scale += (targetScale - scale) * k;
      const pixels = scale * pixelRatio;
      viewW = pixels ? canvas.width / pixels : w;
      viewH = pixels ? canvas.height / pixels : h;
      x = limitCenter(x + ((focus?.[0] ?? w / 2) - x) * k, w, viewW);
      y = limitCenter(y + ((focus?.[1] ?? h / 2) - y) * k, h, viewH);
      return {
        scale: pixels,
        offX: canvas.width / 2 - x * pixels,
        offY: canvas.height / 2 - y * pixels,
      };
    },
  };
}

// 端で折り返すとすぐ動くよう、絵を描く位置だけでなく、見る中心そのものを範囲内に保つ。
function limitCenter(center: number, size: number, view: number) {
  const half = Math.min(size, view) / 2;
  return Math.max(half, Math.min(size - half, center));
}
