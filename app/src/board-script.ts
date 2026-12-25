// 黒板（```board の囲み）に書かれた命令を読む。描くのは board.ts。
// 1 行が 1 つの命令（チョークのひと書き）。返事が少しずつ届くので、届いた行から順に描けるように JSON にしていない。
// 頭脳への書き方の説明は src-tauri/src/chat/board.rs の GUIDE。命令を足す・変えるときは、両方を合わせる。
// 読めない行は飛ばす（1 行まちがえても、残りの図は出す）。式は eval を使わず、ここで計算する。

export type Color = "white" | "yellow" | "pink" | "blue" | "green";
type Look = { color: Color; dashed: boolean; label: string };
export type Point = [number, number];
/** step は、その図形が何番目の段で出るか（0 は最初から） */
export type Shape = { step: number; line: number } & (
  | ({ kind: "plot"; f: (x: number) => number; from: number; to: number } & Look)
  | ({ kind: "path"; points: Point[]; closed: boolean; arrow: boolean; fill: boolean } & Look)
  | ({ kind: "circle"; at: Point; r: number } & Look)
  | ({ kind: "angle"; at: Point; from: Point; to: Point } & Look)
  | ({ kind: "box"; at: Point; w: number; h: number } & Look)
  | ({ kind: "bar"; at: number; value: number } & Look)
  | ({ kind: "point"; at: Point } & Look)
  | ({ kind: "text"; at: Point } & Look)
);
/** 図の下に書くことば。段（step）の説明なら number に番号が入る */
export type Note = { step: number; line: number; text: string; number: number | null };
export type Range = { x: Point; y: Point };
export type Board = {
  title: string;
  shapes: Shape[];
  notes: Note[];
  /** 段の数 */
  steps: number;
  axes: boolean;
  xName: string;
  yName: string;
  range: Range;
  /** 縦と横を同じ縮尺で描く（円や角がゆがまないように） */
  square: boolean;
};

const COLORS: Color[] = ["white", "yellow", "pink", "blue", "green"];
/** 1 枚に描ける行の数 */
const MAX_LINES = 150;
const MAX_NUMBER = 1e9;

/** 図にできる幅のある範囲か（値に対してせますぎると、目盛りや位置を計算できない） */
function wide([low, high]: Point): boolean {
  return high - low > 1e-6 * Math.max(Math.abs(low), Math.abs(high));
}

/** 返事を分けたもの。黒板なら board が true で、text は中身。closed は、閉じる ``` まであるか */
export type Part = { board: boolean; text: string; closed: boolean };

/**
 * 返事を、黒板（```board の囲み）とそれ以外に分ける。閉じる ``` がまだ（または、ずっと）なくてもよい。
 * ほかのコードの囲みの中にある ```board は、黒板にしない。読み上げなどのために、chat/board.rs の parts も同じ分け方をする
 */
export function splitBoards(text: string): Part[] {
  const parts: Part[] = [];
  let now: Part = { board: false, text: "", closed: false };
  /** いま中にいる、ほかのコードの囲み（``` か ~~~ の並び） */
  let code = "";
  const next = (board: boolean) => {
    parts.push(now);
    now = { board, text: "", closed: false };
  };
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const word = line.trim();
    if (now.board) {
      if (word === "```") {
        now.closed = true;
        next(false);
        continue;
      }
    } else if (code) {
      if (word.startsWith(code) && word === code[0].repeat(word.length)) code = "";
    } else if (word === "```board" && line.endsWith("\n")) {
      next(true);
      continue;
    } else {
      code = /^(`{3,}(?=[^`]*$)|~{3,})/.exec(word)?.[1] ?? "";
    }
    now.text += line;
  }
  parts.push(now);
  return parts;
}

const FUNCTIONS: Record<string, (x: number) => number> = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, log: Math.log, ln: Math.log, log10: Math.log10, log2: Math.log2,
  floor: Math.floor, ceil: Math.ceil,
};

/** x の式を関数にする。読めなければ null。2x・x(x-1)・2sin(x) のような、かけ算の省略もよい */
export function compile(source: string): ((x: number) => number) | null {
  const text = source
    .replace(/^\s*(?:y|f\s*\(\s*x\s*\))\s*=/, "")
    .replace(/\*\*/g, "^").replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/[−–]/g, "-")
    .replace(/π/g, "pi").replace(/²/g, "^2").replace(/³/g, "^3");
  if (text.length > 200) return null;
  const tokens = text.match(/\d+(?:\.\d+)?|\.\d+|[a-z]+\d*|[-+*/^()]|\S/gi) ?? [];
  let at = 0;
  type F = (x: number) => number;
  const fail = (): never => {
    throw new Error(source);
  };
  const sum = (): F => {
    let left = product();
    while (tokens[at] === "+" || tokens[at] === "-") {
      const [a, plus] = [left, tokens[at++] === "+"];
      const b = product();
      left = plus ? (x) => a(x) + b(x) : (x) => a(x) - b(x);
    }
    return left;
  };
  const product = (): F => {
    let left = signed();
    for (;;) {
      const next = tokens[at];
      const divide = next === "/";
      if (next === "*" || divide) at++;
      else if (next === undefined || !/^[\da-z.(]/i.test(next)) return left;
      const a = left;
      const b = signed();
      left = divide ? (x) => a(x) / b(x) : (x) => a(x) * b(x);
    }
  };
  const signed = (): F => {
    if (tokens[at] === "+") return at++, signed();
    if (tokens[at] !== "-") return power();
    at++;
    const a = signed();
    return (x) => -a(x);
  };
  const power = (): F => {
    const a = atom();
    if (tokens[at] !== "^") return a;
    at++;
    const b = signed();
    return (x) => a(x) ** b(x);
  };
  const group = (): F => {
    if (tokens[at++] !== "(") fail();
    const a = sum();
    if (tokens[at++] !== ")") fail();
    return a;
  };
  const atom = (): F => {
    const token = tokens[at];
    if (token === "(") return group();
    at++;
    if (token === undefined) return fail();
    if (/^[\d.]/.test(token)) {
      const n = Number(token);
      return Number.isFinite(n) ? () => n : fail();
    }
    const name = token.toLowerCase();
    if (name === "x") return (x) => x;
    if (name === "pi") return () => Math.PI;
    if (name === "e") return () => Math.E;
    const f = Object.hasOwn(FUNCTIONS, name) ? FUNCTIONS[name] : fail();
    const a = group();
    return (x) => f(a(x));
  };
  try {
    const f = sum();
    return at === tokens.length ? f : null;
  } catch {
    return null;
  }
}

/** 数。1/2・pi/3・sqrt(3) のような、x のない式でもよい */
function number(word: string | undefined): number {
  if (!word || /x/i.test(word.replace(/exp/gi, ""))) return NaN;
  const n = compile(word)?.(0) ?? NaN;
  return Math.abs(n) <= MAX_NUMBER ? n : NaN;
}

/** 行を、"…" のことばと、空白やコンマで区切った語に分ける */
function words(line: string): { text: string; quoted: boolean }[] {
  return [...line.matchAll(/["“”]([^"“”]*)["“”]|[^\s"“”]+/g)].map((m) => ({ text: m[1] ?? m[0], quoted: m[1] !== undefined }));
}

export function parseBoard(source: string): Board {
  const shapes: Shape[] = [];
  const notes: Note[] = [];
  let title = "";
  let steps = 0;
  let fixed: Range | null = null;
  let axes = false;
  let names: string[] = [];
  let bars = 0;
  source.split(/\r?\n/).slice(0, MAX_LINES).forEach((raw, line) => {
    const [, command = "", rest = ""] = /^\s*([a-z]+)\s*(.*)$/i.exec(raw) ?? [];
    const kind = command.toLowerCase();
    const plain = rest.trim().replace(/^"([^"]*)"$/, "$1");
    if (kind === "title") return void (title = plain);
    if (kind === "step") {
      steps++;
      return void notes.push({ step: steps, line, text: plain, number: steps });
    }
    if (kind === "write") return void (plain && notes.push({ step: steps, line, text: plain, number: null }));

    const all = words(rest);
    const quoted = all.filter((w) => w.quoted).map((w) => w.text);
    const look: Look = { color: "white", dashed: false, label: quoted[0] ?? "" };
    let fill = false;
    const args: string[] = [];
    for (const { text, quoted: isText } of all) {
      if (isText) continue;
      const word = text.toLowerCase();
      if (COLORS.includes(word as Color)) look.color = word as Color;
      else if (word === "dashed") look.dashed = true;
      else if (word === "fill") fill = true;
      else args.push(text);
    }
    if (kind === "plot") {
      const span = /^(.*?)(?:\s+from\s+(\S+)\s+to\s+(\S+))?$/i.exec(args.join(" "))!;
      const f = compile(span[1]);
      const [from, to] = span[2] ? [number(span[2]), number(span[3])] : [-Infinity, Infinity];
      if (f && from < to) shapes.push({ kind, step: steps, line, f, from, to, ...look });
      return;
    }
    if (kind === "bar") {
      const value = number(args[0]);
      if (Number.isFinite(value)) shapes.push({ kind, step: steps, line, at: ++bars, value, ...look });
      return;
    }
    // 残りは、数を並べる命令。(1, 2) のようなかっことコンマも読む
    const n = args.flatMap((a) => a.split(",")).filter(Boolean).map((a) => {
      const bare = number(a);
      return Number.isNaN(bare) ? number(a.replace(/^\(|\)$/g, "")) : bare;
    });
    if (n.length === 0 || n.some(Number.isNaN)) return;
    const at: Point = [n[0], n[1]];
    if (kind === "axes" || kind === "area") {
      if (n.length < 4 || !wide([n[0], n[1]]) || !wide([n[2], n[3]])) return;
      fixed = { x: [n[0], n[1]], y: [n[2], n[3]] };
      axes ||= kind === "axes";
      if (kind === "axes") names = quoted;
    } else if (kind === "line" || kind === "arrow" || kind === "polygon") {
      const points: Point[] = [];
      for (let i = 0; i + 1 < n.length; i += 2) points.push([n[i], n[i + 1]]);
      const closed = kind === "polygon";
      if (points.length < (closed ? 3 : 2)) return;
      shapes.push({ kind: "path", step: steps, line, points, closed, arrow: kind === "arrow", fill: closed && fill, ...look });
    } else if (kind === "circle" && n.length >= 3 && n[2] > 0) {
      shapes.push({ kind, step: steps, line, at, r: n[2], ...look });
    } else if (kind === "angle" && n.length >= 6) {
      shapes.push({ kind, step: steps, line, at, from: [n[2], n[3]], to: [n[4], n[5]], ...look });
    } else if (kind === "box" && n.length >= 4 && n[2] > 0 && n[3] > 0) {
      shapes.push({ kind, step: steps, line, at, w: n[2], h: n[3], ...look });
    } else if ((kind === "point" || (kind === "text" && look.label)) && n.length >= 2) {
      shapes.push({ kind, step: steps, line, at, ...look });
    }
  });
  if (shapes.some((s) => s.kind === "plot")) axes = true;
  const square = shapes.some((s) => s.kind === "circle" || s.kind === "angle" || (s.kind === "path" && s.closed));
  return {
    title, shapes, notes, steps, axes, square,
    xName: names[0] ?? (axes ? "x" : ""),
    yName: names[1] ?? (axes ? "y" : ""),
    range: fixed ?? fit(shapes, axes),
  };
}

/** 描く範囲が書かれていないとき、図形が全部入る範囲を決める */
function fit(shapes: Shape[], axes: boolean): Range {
  const points: Point[] = [];
  for (const s of shapes) {
    if (s.kind === "path") points.push(...s.points);
    else if (s.kind === "angle") points.push(s.at, s.from, s.to);
    else if (s.kind === "circle") points.push([s.at[0] - s.r, s.at[1] - s.r], [s.at[0] + s.r, s.at[1] + s.r]);
    else if (s.kind === "box") points.push([s.at[0] - s.w / 2, s.at[1] - s.h / 2], [s.at[0] + s.w / 2, s.at[1] + s.h / 2]);
    else if (s.kind === "bar") points.push([s.at - 0.6, 0], [s.at + 0.6, s.value]);
    else if (s.kind !== "plot") points.push(s.at);
  }
  const plots = shapes.filter((s) => s.kind === "plot");
  if (plots.length > 0) {
    const ends = [...points.map((p) => p[0]), ...plots.flatMap((p) => [p.from, p.to])].filter(Number.isFinite);
    const [a, b] = ends.length > 1 ? [Math.min(...ends), Math.max(...ends)] : [-5, 5];
    const heights: number[] = [];
    for (const p of plots) {
      for (let i = 0; i <= 60; i++) {
        const y = p.f(a + ((b - a) * i) / 60);
        if (Math.abs(y) <= MAX_NUMBER) heights.push(y);
      }
    }
    // tan や 1/x のように飛び抜けるところは、端の 5% を外して決める
    heights.sort((p, q) => p - q);
    const cut = Math.floor(heights.length * 0.05);
    if (heights.length > 0) points.push([a, heights[cut]], [b, heights[heights.length - 1 - cut]]);
  }
  if (axes) points.push([0, 0]);
  const span = (values: number[], pad: number): Point => {
    if (values.length === 0) return [0, 10];
    const [low, high] = [Math.min(...values), Math.max(...values)];
    const room = (wide([low, high]) ? high - low : Math.max(2, Math.abs(high) * 0.01)) * pad;
    return [low - room, high + room];
  };
  const bars = shapes.some((s) => s.kind === "bar");
  const y = span(points.map((p) => p[1]), 0.12);
  // 棒グラフは、0 の線を下（全部マイナスなら上）の端に置く
  if (bars && !points.some((p) => p[1] < 0)) y[0] = 0;
  return { x: span(points.map((p) => p[0]), bars ? 0 : 0.08), y };
}

/** 目盛りの間隔：1・2・5 の倍数で、count 個くらいになるように */
export function tickStep(length: number, count: number): number {
  const rough = length / count;
  const unit = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5].find((m) => m * unit >= rough * 0.999) ?? 10) * unit;
}

/** 範囲の中の目盛り */
export function ticks([low, high]: Point, count: number): number[] {
  const step = tickStep(high - low, count);
  const out: number[] = [];
  for (let i = Math.ceil(low / step - 1e-9); i * step <= high + step * 1e-9 && out.length < 50; i++) out.push(Number((i * step).toPrecision(12)));
  return out;
}

/** 関数のグラフを、つながっているところごとの点の列にする（1/x や tan の切れ目では線をつながない） */
export function sample(f: (x: number) => number, from: number, to: number, y: Point, count = 300): Point[][] {
  const runs: Point[][] = [];
  let run: Point[] = [];
  const height = y[1] - y[0];
  const [floor, ceiling] = [y[0] - height, y[1] + height];
  const end = () => {
    if (run.length > 1) runs.push(run);
    run = [];
  };
  for (let i = 0; i <= count; i++) {
    const x = from + ((to - from) * i) / count;
    const value = f(x);
    if (!Number.isFinite(value)) {
      end();
      continue;
    }
    const previous = run.at(-1)?.[1];
    // 上の外から下の外へ（または逆に）1 歩で飛んだら、切れ目
    if (previous !== undefined && ((previous > y[1] && value < y[0]) || (previous < y[0] && value > y[1]))) end();
    run.push([x, Math.min(ceiling, Math.max(floor, value))]);
  }
  end();
  return runs;
}
