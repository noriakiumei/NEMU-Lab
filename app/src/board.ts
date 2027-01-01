// 黒板：ネムとネルカが問題を解説するときに、チャットの発言の中に描く図・グラフと板書。
// 命令を読むのは board-script.ts。ここでは SVG と板書の行にする。文字は textContent で入れるので、返事の中の HTML は動かない。
// チャットの画面は返事が届くたびに描き直される（chat.ts の render）ので、いつ描きはじめたか・何段目を見ているかは、
// 部品ではなくここで黒板の中身ごとに覚える。

import "./board.css";
import { icon, type IconName } from "./icons";
import { parseBoard, sample, ticks, type Board, type Point, type Shape } from "./board-script";

/** SVG の中の幅。せまいウィンドウでは小さくして、15 の文字が 12px より小さくならないようにする */
const WIDE = 360;
const NARROW = 270;
const FONT = 15;
const MARGIN = 26;
/** 1 つ描くのにかける時間と、次を描きはじめるまでの間（ミリ秒） */
const DRAW = 600;
const GAP = 260;

type Drawing = { lines: string[]; born: number[] };
/** いま届いている（届いたばかりの）返事の黒板の、行ごとの描きはじめた時刻。返事の中の何枚目かの順 */
const drawings: Drawing[] = [];
/** 見ている段（選んでいなければ最後まで） */
const chosen = new Map<string, number>();

/**
 * 行ごとの描きはじめる時刻。live（返事の途中）なら、新しい行を今から順に描く。
 * 届き終わった黒板は、いま描いていたものと同じときだけ続きを描き、前からあるものは動きなしで出す
 */
function schedule(source: string, index: number, live: boolean): number[] {
  if (!source.trim()) return [];
  const lines = source.trimEnd().split(/\r?\n/);
  let drawing: Drawing | undefined = drawings[index];
  const continues = drawing?.lines.every((line, i) => line === lines[i]) ?? false;
  if (!live) return continues && drawing.lines.length === lines.length ? drawing.born : [];
  if (!continues) drawing = drawings[index] = { lines: [], born: [] };
  const now = performance.now();
  for (let i = drawing.lines.length; i < lines.length; i++) {
    drawing.born.push(Math.max(now, (drawing.born.at(-1) ?? -Infinity) + GAP));
  }
  drawing.lines = lines;
  return drawing.born;
}

/** source の黒板を作る。index は返事の中の何枚目か（0 から）、live は返事がまだ届いている途中か、closed は黒板の終わりの ``` まで届いたか */
export function createBoard(
  source: string,
  index: number,
  live: boolean,
  closed: boolean,
  renderText: (element: HTMLElement, text: string) => void,
): HTMLElement {
  // まだ書きかけの最後の行は、行が終わってから描く
  const ready = live && !closed && !source.endsWith("\n") ? source.slice(0, source.lastIndexOf("\n") + 1) : source;
  const board = parseBoard(ready);
  const born = schedule(ready, index, live);
  const key = ready.trimEnd();
  const figure = document.createElement("figure");
  figure.className = "board";
  const redraw = () => fill(figure, board, born, key, renderText, redraw);
  redraw();
  return figure;
}

function fill(
  figure: HTMLElement,
  board: Board,
  born: number[],
  key: string,
  renderText: (element: HTMLElement, text: string) => void,
  redraw: () => void,
) {
  const step = Math.min(chosen.get(key) ?? board.steps, board.steps);
  const appear = (element: HTMLElement | SVGElement, line: number) => {
    const wait = (born[line] ?? -Infinity) - performance.now();
    if (wait < -DRAW) return;
    element.classList.add("is-drawn");
    // 描き直されても続きから動くように、始まりの時刻からのずれで渡す
    element.style.animationDelay = `${Math.round(wait)}ms`;
  };

  const head = document.createElement("figcaption");
  head.className = "board-head";
  const title = document.createElement("span");
  title.className = "board-title";
  title.textContent = board.title || "黒板";
  head.append(title);
  // 大きく見ているときは、閉じるボタンになる
  const large = figure.parentElement instanceof HTMLDialogElement;
  head.append(
    large
      ? button("close", "黒板を閉じる", () => (figure.parentElement as HTMLDialogElement).close())
      : button("expand", "黒板を大きく見る", () => enlarge(figure, board, key, renderText, redraw)),
  );
  const parts: HTMLElement[] = [head];
  if (board.shapes.length > 0 || board.axes) {
    const picture = document.createElement("div");
    picture.className = "board-picture";
    picture.append(draw(board, step, appear));
    parts.push(picture);
  }

  const notes = board.notes.filter((note) => note.step <= step);
  if (notes.length > 0) {
    const list = document.createElement("div");
    list.className = "board-notes";
    for (const note of notes) {
      const row = document.createElement("div");
      row.className = "board-note";
      if (board.steps > 1 && note.step === step) row.classList.add("is-now");
      if (note.number !== null) {
        const number = document.createElement("span");
        number.className = "board-number";
        number.textContent = String(note.number);
        row.append(number);
      }
      const text = document.createElement("div");
      renderText(text, note.text);
      row.append(text);
      appear(row, note.line);
      list.append(row);
    }
    parts.push(list);
  }

  if (board.steps > 1) {
    const bar = document.createElement("div");
    bar.className = "board-steps";
    const go = (next: number) => {
      chosen.set(key, next);
      redraw();
      // 描き直したあとも、同じボタンを続けて押せるように
      const buttons = figure.querySelectorAll<HTMLButtonElement>(".board-steps button");
      const wanted = buttons[next > step ? 1 : 0];
      (wanted.disabled ? buttons[next > step ? 0 : 1] : wanted).focus({ preventScroll: true });
    };
    const back = button("previous", "前へ", () => go(step - 1));
    const forward = button("next", "次へ", () => go(step + 1));
    back.disabled = step <= 1;
    forward.disabled = step >= board.steps;
    const count = document.createElement("span");
    count.textContent = `${step} / ${board.steps}`;
    bar.append(back, count, forward);
    parts.push(bar);
  }
  figure.replaceChildren(...parts);
}

function button(name: IconName, label: string, press: () => void): HTMLButtonElement {
  const element = document.createElement("button");
  element.type = "button";
  element.className = "icon-button";
  element.title = label;
  element.setAttribute("aria-label", label);
  element.append(icon(name));
  element.addEventListener("click", press);
  return element;
}

/** ウィンドウいっぱいに大きく出す（Esc か、外を押すと閉じる） */
function enlarge(
  opener: HTMLElement,
  board: Board,
  key: string,
  renderText: (element: HTMLElement, text: string) => void,
  redrawSmall: () => void,
) {
  const dialog = document.createElement("dialog");
  dialog.className = "board-dialog";
  dialog.setAttribute("aria-label", board.title || "黒板");
  const figure = document.createElement("figure");
  figure.className = "board";
  dialog.append(figure);
  const redraw = () => fill(figure, board, [], key, renderText, redraw);
  redraw();
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    // 見ていた段を、チャットの中の黒板にも合わせる
    redrawSmall();
    opener.querySelector<HTMLButtonElement>(".board-head button")?.focus({ preventScroll: true });
  });
  document.body.append(dialog);
  dialog.showModal();
}

const NS = "http://www.w3.org/2000/svg";

function svg<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number>): SVGElementTagNameMap[K] {
  const element = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

/** 図の中の文字。TeX は使えないので、$ を外して x^2 を x² にするだけ */
function label(text: string): string {
  return text.replace(/\$/g, "").replace(/\^\{?(\d)\}?/g, (_all, n) => "⁰¹²³⁴⁵⁶⁷⁸⁹"[Number(n)]);
}

/** 文字のだいたいの幅（全角は 1 文字ぶん、半角は 0.6 文字ぶん） */
function width(text: string): number {
  return [...text].reduce((sum, c) => sum + (c.charCodeAt(0) < 0x2e80 ? 0.6 : 1), 0) * FONT;
}

let clips = 0;

function draw(board: Board, step: number, appear: (element: SVGElement, line: number) => void): SVGSVGElement {
  const WIDTH = matchMedia("(max-width: 480px)").matches ? NARROW : WIDE;
  let { x: xs, y: ys } = board.range;
  const inner = WIDTH - MARGIN * 2;
  let height = 250;
  if (board.square) {
    height = Math.min(330, Math.max(170, (inner * (ys[1] - ys[0])) / (xs[1] - xs[0]) + MARGIN * 2));
    // 縦と横のせまいほうを広げて、同じ縮尺にそろえる
    const unit = Math.max((xs[1] - xs[0]) / inner, (ys[1] - ys[0]) / (height - MARGIN * 2));
    const widen = ([low, high]: Point, pixels: number): Point => {
      const extra = (unit * pixels - (high - low)) / 2;
      return [low - extra, high + extra];
    };
    xs = widen(xs, inner);
    ys = widen(ys, height - MARGIN * 2);
  }
  const px = (x: number) => MARGIN + ((x - xs[0]) / (xs[1] - xs[0])) * inner;
  const py = (y: number) => height - MARGIN - ((y - ys[0]) / (ys[1] - ys[0])) * (height - MARGIN * 2);
  const at = ([x, y]: Point): Point => [px(x), py(y)];
  const path = (points: Point[], closed = false) =>
    points.map((p, i) => `${i ? "L" : "M"}${at(p).map((v) => v.toFixed(1)).join(" ")}`).join("") + (closed ? "Z" : "");

  const root = svg("svg", { viewBox: `0 0 ${WIDTH} ${height.toFixed(1)}`, role: "img" });
  const names = board.shapes.filter((s) => s.step <= step && s.label).map((s) => label(s.label));
  root.setAttribute("aria-label", `${board.title || "図"}${names.length ? `（${names.join("、")}）` : ""}`);
  const clip = `board-clip-${++clips}`;
  const clipPath = svg("clipPath", { id: clip });
  clipPath.append(svg("rect", { x: MARGIN, y: MARGIN, width: inner, height: height - MARGIN * 2 }));
  root.append(clipPath);

  /** 文字を置く。黒板からはみ出すときは、中に寄せる */
  const write = (parent: SVGElement, text: string, x: number, y: number, anchor: "start" | "middle" | "end" = "middle") => {
    const shown = label(text);
    const w = width(shown);
    const left = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
    const shift = Math.max(4 - left, Math.min(0, WIDTH - 4 - w - left));
    const element = svg("text", { x: (x + shift).toFixed(1), y: Math.min(height - 5, Math.max(FONT, y)).toFixed(1), "text-anchor": anchor });
    element.textContent = shown;
    parent.append(element);
  };
  /** 矢印の先 */
  const head = (parent: SVGElement, from: Point, to: Point) => {
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    const wing = (turn: number) => `${(to[0] - 9 * Math.cos(angle + turn)).toFixed(1)} ${(to[1] - 9 * Math.sin(angle + turn)).toFixed(1)}`;
    parent.append(svg("path", { d: `M${wing(0.45)}L${to[0].toFixed(1)} ${to[1].toFixed(1)}L${wing(-0.45)}` }));
  };

  // 文字は、あとから描く線に隠れないように、いちばん上にまとめる
  const words = svg("g", {});
  let axisY: number | null = null;
  if (board.axes) {
    const axes = svg("g", { class: "board-axes" });
    const numbers = svg("g", { class: "board-axes" });
    words.append(numbers);
    // 0 が範囲の外なら、端に軸を置く
    const zeroX = px(Math.min(xs[1], Math.max(xs[0], 0)));
    const zeroY = py(Math.min(ys[1], Math.max(ys[0], 0)));
    axisY = zeroY;
    const right = WIDTH - MARGIN + 10;
    const top = MARGIN - 10;
    axes.append(svg("path", { d: `M${MARGIN - 8} ${zeroY}H${right}M${zeroX} ${height - MARGIN + 8}V${top}` }));
    head(axes, [0, zeroY], [right, zeroY]);
    head(axes, [zeroX, height], [zeroX, top]);
    const number = (n: number) => String(n).replace("-", "−");
    for (const x of ticks(xs, 7)) {
      if (x === 0 || px(x) > right - 14) continue;
      axes.append(svg("path", { d: `M${px(x)} ${zeroY - 3}v6` }));
      write(numbers, number(x), px(x), zeroY + 17);
    }
    for (const y of ticks(ys, 5)) {
      if (y === 0 || py(y) < top + 12) continue;
      axes.append(svg("path", { d: `M${zeroX - 3} ${py(y)}h6` }));
      write(numbers, number(y), zeroX - 6, py(y) + 5, "end");
    }
    write(numbers, board.xName, right, zeroY - 9, "end");
    write(numbers, board.yName, zeroX + 9, top + 6, "start");
    root.append(axes);
  }

  const bars = board.shapes.filter((s) => s.kind === "bar");
  if (bars.length > 0) {
    const ground = svg("g", { class: "board-axes" });
    ground.append(svg("path", { d: `M${MARGIN} ${py(0)}H${WIDTH - MARGIN}` }));
    root.append(ground);
  }

  for (const shape of board.shapes) {
    if (shape.step > step) continue;
    const look = { class: `chalk-${shape.color}${shape.dashed ? " is-dashed" : ""}` };
    const group = svg("g", look);
    const text = svg("g", look);
    drawShape(shape, group, text);
    appear(group, shape.line);
    appear(text, shape.line);
    root.append(group);
    words.append(text);
  }
  root.append(words);
  return root;

  function drawShape(shape: Shape, group: SVGElement, text: SVGElement) {
    if (shape.kind === "plot") {
      const from = Math.max(xs[0], shape.from);
      const to = Math.min(xs[1], shape.to);
      const runs = from < to ? sample(shape.f, from, to, ys) : [];
      group.setAttribute("clip-path", `url(#${clip})`);
      for (const run of runs) group.append(svg("path", { d: path(run) }));
      // 名前は、黒板の中に見えている右の端に置く
      const end = runs.flat().filter(([, y]) => y >= ys[0] && y <= ys[1]).at(-1);
      if (shape.label && end) write(text, shape.label, px(end[0]) - 6, py(end[1]) - 8, "end");
    } else if (shape.kind === "path") {
      const line = svg("path", { d: path(shape.points, shape.closed) });
      if (shape.fill) line.classList.add("is-filled");
      group.append(line);
      const points = shape.points.map(at);
      if (shape.arrow) head(group, points[points.length - 2], points[points.length - 1]);
      if (!shape.label) return;
      if (shape.closed) {
        const middle = [0, 1].map((i) => points.reduce((sum, p) => sum + p[i], 0) / points.length);
        write(text, shape.label, middle[0], middle[1] + 5);
      } else {
        // まん中の線分の横に、線から少し離して置く
        const i = Math.floor((points.length - 1) / 2);
        const [a, b] = [points[i], points[i + 1]];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const side = b[0] >= a[0] ? 1 : -1;
        const [nx, ny] = [((b[1] - a[1]) / length) * side, (-(b[0] - a[0]) / length) * side];
        const flat = Math.abs(ny) > 0.5;
        write(text, shape.label, (a[0] + b[0]) / 2 + nx * 10, (a[1] + b[1]) / 2 + ny * 10 + (flat ? 0 : 5), flat ? "middle" : nx >= 0 ? "start" : "end");
      }
    } else if (shape.kind === "circle") {
      const [x, y] = at(shape.at);
      group.append(svg("circle", { cx: x, cy: y, r: px(shape.at[0] + shape.r) - x }));
      if (shape.label) write(text, shape.label, x, y + 5);
    } else if (shape.kind === "angle") {
      const [x, y] = at(shape.at);
      const turn = (p: Point) => Math.atan2(py(p[1]) - y, px(p[0]) - x);
      const start = turn(shape.from);
      let sweep = turn(shape.to) - start;
      if (sweep > Math.PI) sweep -= 2 * Math.PI;
      if (sweep <= -Math.PI) sweep += 2 * Math.PI;
      const r = 20;
      const on = (angle: number, far: number) => `${(x + far * Math.cos(angle)).toFixed(1)} ${(y + far * Math.sin(angle)).toFixed(1)}`;
      // 直角は、四角の印
      const right = Math.abs(Math.abs(sweep) - Math.PI / 2) < 0.01;
      const d = right
        ? `M${on(start, 13)}L${on(start + sweep / 2, 13 * Math.SQRT2)}L${on(start + sweep, 13)}`
        : `M${on(start, r)}A${r} ${r} 0 0 ${sweep > 0 ? 1 : 0} ${on(start + sweep, r)}`;
      group.append(svg("path", { d }));
      const middle = start + sweep / 2;
      if (shape.label) write(text, shape.label, x + 36 * Math.cos(middle), y + 36 * Math.sin(middle) + 5);
    } else if (shape.kind === "box") {
      const [x, y] = at(shape.at);
      const w = px(shape.at[0] + shape.w) - x;
      const h = y - py(shape.at[1] + shape.h);
      group.append(svg("rect", { x: x - w / 2, y: y - h / 2, width: w, height: h, rx: 6 }));
      if (shape.label) write(text, shape.label, x, y + 5);
    } else if (shape.kind === "bar") {
      const [left, right] = [px(shape.at - 0.3), px(shape.at + 0.3)];
      const [y, zero] = [py(shape.value), py(0)];
      group.append(svg("rect", { class: "is-filled", x: left, y: Math.min(y, zero), width: right - left, height: Math.abs(zero - y) }));
      const up = shape.value >= 0;
      write(text, String(shape.value), (left + right) / 2, up ? y - 6 : y + 17);
      if (shape.label) write(text, shape.label, (left + right) / 2, up ? zero + 18 : zero - 6);
    } else {
      const [x, y] = at(shape.at);
      if (shape.kind === "text") return write(text, shape.label, x, y + 5);
      group.append(svg("circle", { class: "is-dot", cx: x, cy: y, r: 4 }));
      // ふだんは右上。横の軸の目盛りの数字に重なるときは、右下
      const crowded = axisY !== null && y - 8 > axisY && y - 8 - FONT < axisY + 20;
      if (shape.label) write(text, shape.label, x + 8, crowded ? y + 20 : y - 8, "start");
    }
  }
}
