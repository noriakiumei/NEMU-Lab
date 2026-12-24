// リアクションのエフェクト（漫符）：汗・！・？・がっくりの縦線・きらきら・ハート・怒りのマーク・Zzz・音符・ぱっと光る線・ぽんっ（けむり）・ガーン。
// 箱庭の SD（house.ts）とデスクトップの 3D のネム（main.ts）の両方で使う。どちらも 2D の canvas に、頭のてっぺんを基準に描く。
// 絵は画像を使わず、ここで線と面で描く（大きさを変えてもにじまない・色をそろえやすい）。

export type EffectKind =
  | "sweat"
  | "exclaim"
  | "question"
  | "gloom"
  | "sparkle"
  | "heart"
  | "anger"
  | "zzz"
  | "note"
  | "burst"
  | "puff"
  | "shock";

/** 設定画面のデバッグ用の一覧に出す名前 */
export const EFFECT_LABELS: Record<EffectKind, string> = {
  sweat: "あせる（汗）",
  exclaim: "びっくり（！）",
  question: "はてな（？）",
  gloom: "がっくり（縦線）",
  sparkle: "きらきら",
  heart: "ハート",
  anger: "おこる（怒りのマーク）",
  zzz: "ねむい（Zzz）",
  note: "ごきげん（音符）",
  burst: "ひらめき・わらう（ぱっと光る線）",
  puff: "ぽんっ（けむり）",
  shock: "ガーン",
};

export const EFFECT_KINDS = Object.keys(EFFECT_LABELS) as EffectKind[];

/** 1 回の長さ（秒） */
const DURATION: Record<EffectKind, number> = {
  sweat: 1.8,
  exclaim: 1.3,
  question: 1.6,
  gloom: 2.4,
  sparkle: 1.6,
  heart: 2,
  anger: 1.8,
  zzz: 3,
  note: 2.2,
  burst: 1.1,
  puff: 0.7,
  shock: 1.4,
};

/** ふちの線。真っ黒にせず、半分すけた濃い紫で、細めに引く（ふちを柔らかく見せる） */
const OUTLINE = "rgba(58,40,92,0.5)";
/** ふちの線の太さにかける数 */
const EDGE = 0.6;

type Live = { kind: EffectKind; t: number; seed: number };

/** 1 人ぶんのエフェクト。いくつか同時に出せる */
export class Effects {
  private live: Live[] = [];

  play(kind: EffectKind) {
    if (!(kind in DURATION)) return; // バックエンドから知らない名前が来たとき
    // 同じものが出ている途中なら、はじめからにする
    this.live = this.live.filter((l) => l.kind !== kind);
    this.live.push({ kind, t: 0, seed: Math.random() });
  }

  get active(): boolean {
    return this.live.length > 0;
  }

  has(kind: EffectKind): boolean {
    return this.live.some((l) => l.kind === kind);
  }

  clear() {
    this.live = [];
  }

  update(dt: number) {
    for (const l of this.live) l.t += dt;
    this.live = this.live.filter((l) => l.t < DURATION[l.kind]);
  }

  /** (x, y) は頭のてっぺんのまん中、s は頭の半径（どちらも g の座標で） */
  draw(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
    for (const l of this.live) {
      g.save();
      // まわりに白いぼかしを薄くかけて、背景から浮かせつつ、ふちを柔らかくする
      g.shadowColor = "rgba(255,255,255,0.55)";
      g.shadowBlur = s * 0.35;
      DRAW[l.kind](g, x, y, s, l.t, l.t / DURATION[l.kind], l.seed);
      g.restore();
    }
  }
}

// ---- 動きの形 ----
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** ぽんっと出る大きさ（少し大きくなってから落ち着く） */
function pop(t: number, len = 0.25) {
  const k = clamp01(t / len);
  return k < 1 ? Math.sin(k * Math.PI * 0.5) * (1 + 0.25 * Math.sin(k * Math.PI)) : 1;
}
/** 終わりの fade 秒で消える */
function fadeOut(p: number, from = 0.75) {
  return 1 - clamp01((p - from) / (1 - from));
}

function outlined(g: CanvasRenderingContext2D, fill: string, width: number) {
  g.lineJoin = "round";
  g.lineCap = "round";
  g.strokeStyle = OUTLINE;
  g.lineWidth = width * EDGE;
  g.stroke();
  g.fillStyle = fill;
  g.fill();
}

function star4(g: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  g.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4 - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.32;
    g.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr);
  }
  g.closePath();
}

function heartPath(g: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  g.beginPath();
  g.moveTo(cx, cy + r * 0.9);
  g.bezierCurveTo(cx - r * 1.4, cy - r * 0.1, cx - r * 0.7, cy - r * 1.1, cx, cy - r * 0.45);
  g.bezierCurveTo(cx + r * 0.7, cy - r * 1.1, cx + r * 1.4, cy - r * 0.1, cx, cy + r * 0.9);
  g.closePath();
}

function notePath(g: CanvasRenderingContext2D, cx: number, cy: number, r: number) {
  g.beginPath();
  g.ellipse(cx, cy, r * 0.55, r * 0.4, -0.4, 0, Math.PI * 2);
  g.moveTo(cx + r * 0.45, cy - r * 0.15);
  g.lineTo(cx + r * 0.45, cy - r * 1.6);
  g.quadraticCurveTo(cx + r * 1.2, cy - r * 1.2, cx + r * 1.05, cy - r * 0.6);
}

type Draw = (g: CanvasRenderingContext2D, x: number, y: number, s: number, t: number, p: number, seed: number) => void;

const DRAW: Record<EffectKind, Draw> = {
  sweat(g, x, y, s, t, p) {
    // 頭の右上に、しずくが 1 つ。少しすべり落ちる
    g.globalAlpha = fadeOut(p, 0.7);
    const k = pop(t, 0.2);
    const cx = x + s * 1.15;
    const cy = y + s * 0.3 + s * 0.25 * clamp01((t - 0.2) / 1.2);
    const r = s * 0.28 * k;
    g.beginPath();
    g.moveTo(cx, cy - r * 1.7);
    g.bezierCurveTo(cx + r * 1.1, cy - r * 0.4, cx + r, cy + r, cx, cy + r);
    g.bezierCurveTo(cx - r, cy + r, cx - r * 1.1, cy - r * 0.4, cx, cy - r * 1.7);
    outlined(g, "#9fdcff", s * 0.07);
    g.beginPath();
    g.ellipse(cx - r * 0.35, cy + r * 0.1, r * 0.18, r * 0.32, 0.3, 0, Math.PI * 2);
    g.fillStyle = "rgba(255,255,255,0.85)";
    g.fill();
  },

  exclaim(g, x, y, s, t, p) {
    g.globalAlpha = fadeOut(p, 0.8);
    const k = pop(t, 0.22);
    const cx = x + s * 0.9;
    const cy = y - s * 0.55;
    g.translate(cx, cy);
    g.rotate(0.12 + Math.sin(t * 18) * 0.06 * (1 - clamp01(t / 0.5)));
    g.scale(k, k);
    g.beginPath();
    g.moveTo(-s * 0.2, -s * 0.85);
    g.lineTo(s * 0.2, -s * 0.85);
    g.lineTo(s * 0.09, s * 0.2);
    g.lineTo(-s * 0.09, s * 0.2);
    g.closePath();
    outlined(g, "#ff5b6e", s * 0.08);
    g.beginPath();
    g.arc(0, s * 0.45, s * 0.13, 0, Math.PI * 2);
    outlined(g, "#ff5b6e", s * 0.08);
  },

  question(g, x, y, s, t, p) {
    g.globalAlpha = fadeOut(p, 0.8);
    const k = pop(t, 0.25);
    g.translate(x + s * 0.95, y - s * 0.5);
    g.rotate(Math.sin(t * 3) * 0.15);
    g.scale(k, k);
    g.beginPath();
    g.arc(0, -s * 0.38, s * 0.33, Math.PI * 1.05, Math.PI * 2.3);
    g.quadraticCurveTo(0, -s * 0.05, 0, s * 0.18);
    g.strokeStyle = OUTLINE;
    g.lineWidth = s * 0.19;
    g.lineCap = "round";
    g.stroke();
    g.strokeStyle = "#8f7bff";
    g.lineWidth = s * 0.12;
    g.stroke();
    g.beginPath();
    g.arc(0, s * 0.48, s * 0.11, 0, Math.PI * 2);
    outlined(g, "#8f7bff", s * 0.07);
  },

  gloom(g, x, y, s, t, p) {
    // 頭の上からおでこへ、たての線が下りてくる
    const a = clamp01(t / 0.5) * fadeOut(p, 0.8);
    for (let i = 0; i < 6; i++) {
      const lx = x + (i - 2.5) * s * 0.3;
      const grow = clamp01((t - i * 0.05) / 0.45);
      const top = y - s * 0.35;
      const bottom = top + s * (1.05 + (i % 2) * 0.3) * grow;
      // 暗い壁の前でも見えるように、ふちの線の上に明るい紫を重ねる
      for (const [color, width] of [
        ["58,40,92", 0.12],
        ["176,156,255", 0.08],
      ] as const) {
        const grad = g.createLinearGradient(0, top, 0, bottom);
        grad.addColorStop(0, `rgba(${color},${(color === "58,40,92" ? 0.5 : 0.95) * a})`);
        grad.addColorStop(1, `rgba(${color},0)`);
        g.strokeStyle = grad;
        g.lineWidth = s * width;
        g.lineCap = "round";
        g.beginPath();
        g.moveTo(lx, top);
        g.lineTo(lx, bottom);
        g.stroke();
      }
    }
  },

  sparkle(g, x, y, s, t, p, seed) {
    g.globalAlpha = fadeOut(p, 0.7);
    const spots = [
      [-1.1, -0.2, 0.32, 0],
      [1.05, -0.55, 0.42, 0.15],
      [0.2, -1.05, 0.26, 0.3],
      [1.3, 0.35, 0.22, 0.45],
    ];
    for (const [dx, dy, r, delay] of spots) {
      const tt = t - delay - seed * 0.1;
      if (tt < 0) continue;
      const k = pop(tt, 0.2) * (0.75 + 0.25 * Math.sin(tt * 12));
      star4(g, x + dx * s, y + dy * s, r * s * k);
      outlined(g, "#ffe06b", s * 0.05);
      star4(g, x + dx * s, y + dy * s, r * s * k * 0.45);
      g.fillStyle = "#fffbe8";
      g.fill();
    }
  },

  heart(g, x, y, s, t, p) {
    for (const [i, dx, delay] of [
      [0, 0.85, 0],
      [1, 1.3, 0.35],
    ] as const) {
      const tt = t - delay;
      if (tt < 0) continue;
      const q = clamp01(tt / (2 - delay));
      g.globalAlpha = fadeOut(q, 0.6);
      const k = pop(tt, 0.25);
      const cx = x + dx * s + Math.sin(tt * 4 + i) * s * 0.12;
      const cy = y - s * 0.1 - q * s * 1.1;
      heartPath(g, cx, cy, s * (i === 0 ? 0.36 : 0.26) * k);
      outlined(g, "#ff7fae", s * 0.06);
    }
    void p;
  },

  anger(g, x, y, s, t, p) {
    g.globalAlpha = fadeOut(p, 0.8);
    const k = pop(t, 0.2) * (1 + 0.12 * Math.sin(t * 14));
    g.translate(x + s * 0.85, y - s * 0.25);
    g.scale(k, k);
    // まん中へ向かってたわんだ 4 本の線が、十字に向かい合う怒りのマーク
    for (let i = 0; i < 4; i++) {
      g.save();
      g.rotate((i * Math.PI) / 2);
      g.beginPath();
      g.moveTo(s * 0.1, -s * 0.48);
      g.quadraticCurveTo(s * 0.1, -s * 0.1, s * 0.48, -s * 0.1);
      g.strokeStyle = OUTLINE;
      g.lineWidth = s * 0.16;
      g.lineCap = "round";
      g.stroke();
      g.strokeStyle = "#ff4b5c";
      g.lineWidth = s * 0.11;
      g.stroke();
      g.restore();
    }
  },

  zzz(g, x, y, s, t) {
    g.font = `900 ${s * 0.6}px "LINE Seed JP", system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.lineJoin = "round";
    for (let i = 0; i < 3; i++) {
      const q = ((t / 3 + i / 3) % 1);
      const size = 0.6 + q * 0.7;
      g.globalAlpha = Math.min(1, q * 4) * (1 - clamp01((q - 0.7) / 0.3));
      g.save();
      g.translate(x + s * (0.8 + q * 0.9), y - s * (0.1 + q * 1.3));
      g.rotate(-0.2);
      g.scale(size, size);
      g.strokeStyle = OUTLINE;
      g.lineWidth = s * 0.1;
      g.strokeText("Z", 0, 0);
      g.fillStyle = "#a9b8ff";
      g.fillText("Z", 0, 0);
      g.restore();
    }
  },

  note(g, x, y, s, t) {
    for (const [i, dx, delay, color] of [
      [0, 0.9, 0, "#7fe0b0"],
      [1, 1.35, 0.45, "#ffb870"],
    ] as const) {
      const tt = t - delay;
      if (tt < 0) continue;
      const q = clamp01(tt / (2.2 - delay));
      g.globalAlpha = Math.min(1, tt * 5) * fadeOut(q, 0.6);
      const cx = x + dx * s + Math.sin(tt * 5 + i * 2) * s * 0.15;
      const cy = y + s * 0.1 - q * s * 1.2;
      notePath(g, cx, cy, s * 0.32);
      g.lineWidth = s * 0.07;
      g.strokeStyle = OUTLINE;
      g.lineCap = "round";
      g.stroke();
      g.beginPath();
      g.ellipse(cx, cy, s * 0.32 * 0.55, s * 0.32 * 0.4, -0.4, 0, Math.PI * 2);
      g.fillStyle = color;
      g.fill();
    }
  },

  burst(g, x, y, s, t, p) {
    // 頭のまわりに、黄色い短い線がぱっ、ぱっと 2 回出る
    const beat = (t % 0.55) / 0.55;
    g.globalAlpha = (1 - beat) * fadeOut(p, 0.85);
    const reach = 0.85 + beat * 0.35;
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI / 2 + (i - 2.5) * 0.42;
      const r0 = s * reach;
      const r1 = s * (reach + 0.38);
      g.beginPath();
      g.moveTo(x + Math.cos(a) * r0, y + s * 0.7 + Math.sin(a) * r0);
      g.lineTo(x + Math.cos(a) * r1, y + s * 0.7 + Math.sin(a) * r1);
      g.strokeStyle = OUTLINE;
      g.lineWidth = s * 0.13;
      g.lineCap = "round";
      g.stroke();
      g.strokeStyle = "#ffd84a";
      g.lineWidth = s * 0.09;
      g.stroke();
    }
  },

  puff(g, x, y, s, t, p, seed) {
    // 体のまん中あたりに、白いけむりの玉が広がって消える
    const cy = y + s * 1.6;
    g.globalAlpha = 1 - p;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + seed * 6;
      const d = s * (0.4 + p * 1.5);
      const r = s * (0.45 - p * 0.25) * (0.8 + ((i * 37) % 10) / 25);
      g.beginPath();
      g.arc(x + Math.cos(a) * d, cy + Math.sin(a) * d * 0.8, Math.max(0.5, r), 0, Math.PI * 2);
      g.fillStyle = "#ffffff";
      g.strokeStyle = "rgba(43,33,64,0.35)";
      g.lineWidth = s * 0.05;
      g.stroke();
      g.fill();
    }
    void t;
  },

  shock(g, x, y, s, t, p) {
    // ガーン：頭のまわりにギザギザの線が震える
    g.globalAlpha = clamp01(t / 0.1) * fadeOut(p, 0.75);
    const jitter = Math.sin(t * 60) * s * 0.04;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.2;
      const cx = x + jitter;
      const cy = y + s * 0.7;
      const r0 = s * 1.15;
      const r1 = s * 1.6;
      const mid = (r0 + r1) / 2;
      const side = s * 0.12;
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * mid + Math.cos(a + Math.PI / 2) * side, cy + Math.sin(a) * mid + Math.sin(a + Math.PI / 2) * side);
      g.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
      g.strokeStyle = OUTLINE;
      g.lineWidth = s * 0.11;
      g.lineJoin = "round";
      g.lineCap = "round";
      g.stroke();
      g.strokeStyle = "#7ec8ff";
      g.lineWidth = s * 0.07;
      g.stroke();
    }
  },
};

/** 体を包むけむりの玉の並び（体の縦横を 1 とした位置と、大きさの倍率）。決まった形にして、毎回同じ雲になるようにする */
const BODY_SMOKE: { x: number; y: number; r: number }[] = [
  { x: 0, y: -0.38, r: 1.0 },
  { x: -0.55, y: -0.25, r: 0.85 },
  { x: 0.55, y: -0.22, r: 0.9 },
  { x: -0.2, y: -0.05, r: 1.15 },
  { x: 0.3, y: 0.02, r: 1.05 },
  { x: -0.7, y: 0.12, r: 0.8 },
  { x: 0.75, y: 0.15, r: 0.8 },
  { x: 0, y: 0.25, r: 1.1 },
  { x: -0.45, y: 0.38, r: 0.95 },
  { x: 0.45, y: 0.4, r: 0.95 },
  { x: -0.15, y: 0.55, r: 0.85 },
  { x: 0.25, y: 0.6, r: 0.8 },
];

/** 体を包むけむりが出て晴れるまで（秒） */
export const BODY_SMOKE_SECONDS = 0.9;

/**
 * ボフッ：体ぜんぶを包む白いけむり（家のウィンドウの × で終了するとき）。
 * x は体の真ん中、top と bottom は体のいちばん上と下（g の座標）、t は出てからの秒。
 * はじめの 0.15 秒で玉がふくらんで体を隠し、そのあと外へ広がりながら薄くなって消える
 */
export function drawBodySmoke(g: CanvasRenderingContext2D, x: number, top: number, bottom: number, t: number) {
  const p = clamp01(t / BODY_SMOKE_SECONDS);
  if (p >= 1) return;
  const h = bottom - top;
  const cy = (top + bottom) / 2;
  const grow = 1 - (1 - clamp01(t / 0.15)) ** 3;
  const spread = 1 + p * 0.7;
  const rise = -p * h * 0.12;
  const shrink = 1 - 0.45 * clamp01((p - 0.35) / 0.65);
  const balls = BODY_SMOKE.map((b) => ({
    x: x + b.x * h * 0.26 * spread,
    y: cy + b.y * h * 0.62 * spread + rise,
    r: Math.max(0.5, b.r * h * 0.17 * grow * shrink),
  }));
  // 小さな玉がまわりへ飛び散る
  const bits = Array.from({ length: 8 }, (_, i) => {
    const a = (i / 8) * Math.PI * 2 + 0.3;
    const d = h * (0.3 + p * 0.55);
    return { x: x + Math.cos(a) * d * 0.75, y: cy + Math.sin(a) * d + rise, r: Math.max(0.5, h * 0.05 * grow * (1 - p)) };
  });
  // 薄くなるときに玉の重なりの線が透けないよう、別のキャンバスに濃く描いてから、まとめて薄くして重ねる
  const layer = smokeLayer(g);
  const s = layer.getContext("2d")!;
  s.setTransform(1, 0, 0, 1, 0, 0);
  s.clearRect(0, 0, layer.width, layer.height);
  s.setTransform(g.getTransform());
  s.shadowColor = "rgba(255,255,255,0.55)";
  s.shadowBlur = h * 0.04;
  // ふちの線を先に全部引き、上から白で塗る。重なったところの線は消え、雲の外側にだけ線が残る
  s.strokeStyle = "rgba(43,33,64,0.35)";
  s.lineWidth = Math.max(1.5, h * 0.012) * 2;
  for (const b of [...balls, ...bits]) {
    s.beginPath();
    s.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    s.stroke();
  }
  s.shadowBlur = 0;
  s.fillStyle = "#ffffff";
  for (const b of [...balls, ...bits]) {
    s.beginPath();
    s.arc(b.x, b.y, b.r, 0, Math.PI * 2);
    s.fill();
  }
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = fadeOut(p, 0.45);
  g.drawImage(layer, 0, 0);
  g.restore();
}

let layerCanvas: HTMLCanvasElement | undefined;
/** g と同じ大きさの、けむりを描くための下書き用キャンバス */
function smokeLayer(g: CanvasRenderingContext2D): HTMLCanvasElement {
  layerCanvas ??= document.createElement("canvas");
  if (layerCanvas.width !== g.canvas.width || layerCanvas.height !== g.canvas.height) {
    layerCanvas.width = g.canvas.width;
    layerCanvas.height = g.canvas.height;
  }
  return layerCanvas;
}
