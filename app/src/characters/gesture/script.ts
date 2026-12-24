// しぐさの「台本」と、1 回ごとの「ずれ」。
//
// 台本（GestureScript）は、骨の角度ではなく「どこへ・いつ・どんなふうに」を幅で書く。
// 1 回の再生（GestureTake）は、始めるときに幅の中から値を選び、その回のあいだは変えない（コマごとに震わせない）。
// 手を実際に届かせるのは play.ts と humanoid.ts（IK）。いまは試作で、頭かきだけ。

/** [小さいほう, 大きいほう] */
export type Range = readonly [number, number];

export interface GestureScript {
  /**
   * 触る場所。頭の真ん中から見た向き（ラジアン）：side は顔の正面から手の側へ、up は上へ。
   * spread は、触る場所をずらしてよい半径（メートル。頭の表面に沿って）
   */
  touch: { side: number; up: number; spread: number };
  /** 時刻（秒）：頭と目が手より先に動く時間、手を上げる・触ってからかき始める・かき終わってから離す・下ろす時間 */
  time: { lead: Range; raise: Range; before: Range; after: Range; lower: Range };
  /** くり返し：回数、1 往復の時間（秒）、指先が動く長さ（メートル）、動かす向き（ラジアン。0 で上下） */
  rub: { count: Range; beat: Range; reach: Range; angle: Range };
  /** 手の通り道：まっすぐな線から、外と前へふくらませる長さ（メートル） */
  path: { out: Range; front: Range };
  /** ひじの向き（ラジアン。0 で真下、大きいほど外へ張る） */
  elbow: Range;
  /** 頭をかたむける・うつむく角度と、上体を手の側へ倒す角度（ラジアン）、体重を乗せる度合い（マイナスで反対の足） */
  body: { tilt: Range; nod: Range; turn: Range; lean: Range; weight: Range };
}

/** 1 回の再生で選んだ値 */
export interface GestureTake {
  touch: { side: number; up: number };
  /** 触る場所のずれ（メートル。頭の表面に沿って、横・縦） */
  off: readonly [number, number];
  lead: number;
  raise: number;
  before: number;
  after: number;
  lower: number;
  /** 1 往復ずつの時間（秒）と長さ（メートル）。同じ回の中でも、少しずつ違う */
  strokes: readonly { time: number; reach: number }[];
  angle: number;
  out: number;
  front: number;
  /** 下ろすときの、通り道のふくらみ（上げるときと同じ道を戻らない） */
  backOut: number;
  backFront: number;
  elbow: number;
  tilt: number;
  nod: number;
  turn: number;
  lean: number;
  weight: number;
  /** 全体の長さ（秒） */
  total: number;
}

function pickTake(s: GestureScript, random: () => number): GestureTake {
  // 真ん中が出やすく、端はたまに（乱数 2 つの平均）
  const pick = ([a, b]: Range) => a + (b - a) * (random() + random()) * 0.5;
  const count = Math.round(s.rub.count[0] + (s.rub.count[1] - s.rub.count[0]) * random());
  const beat = pick(s.rub.beat);
  const reach = pick(s.rub.reach);
  const strokes = Array.from({ length: count }, (_, i) => ({
    time: beat * (0.88 + 0.24 * random()),
    // 終わりに近いほど、少し小さくなる
    reach: reach * (0.82 + 0.36 * random()) * (1 - 0.25 * (i / Math.max(1, count - 1))),
  }));
  const angle = Math.PI * 2 * random();
  const far = s.touch.spread * Math.sqrt(random());
  const take = {
    touch: { side: s.touch.side, up: s.touch.up },
    off: [Math.cos(angle) * far, Math.sin(angle) * far] as const,
    lead: pick(s.time.lead),
    raise: pick(s.time.raise),
    before: pick(s.time.before),
    after: pick(s.time.after),
    lower: pick(s.time.lower),
    strokes,
    angle: pick(s.rub.angle),
    out: pick(s.path.out),
    front: pick(s.path.front),
    backOut: pick(s.path.out),
    backFront: pick(s.path.front),
    elbow: pick(s.elbow),
    tilt: pick(s.body.tilt),
    nod: pick(s.body.nod),
    turn: pick(s.body.turn),
    lean: pick(s.body.lean),
    weight: pick(s.body.weight),
  };
  const rub = strokes.reduce((sum, r) => sum + r.time, 0);
  return { ...take, total: take.lead + take.raise + take.before + rub + take.after + take.lower + 0.15 };
}

/** 2 回の再生が、どれくらい違って見えるか（場所・長さ・回数・通り道） */
function apart(a: GestureTake, b: GestureTake): number {
  return (
    Math.hypot(a.off[0] - b.off[0], a.off[1] - b.off[1]) / 0.02 +
    Math.abs(a.total - b.total) / 0.6 +
    Math.abs(a.strokes.length - b.strokes.length) / 2 +
    Math.hypot(a.out - b.out, a.front - b.front) / 0.05 +
    Math.abs(a.elbow - b.elbow) / 0.3
  );
}

/** 台本から 1 回分を選ぶ。3 つ引いて、前の回といちばん違うものにする（続けて出ても、同じに見えないように） */
export function takeOf(script: GestureScript, random: () => number, last?: GestureTake | null): GestureTake {
  const takes = [pickTake(script, random), pickTake(script, random), pickTake(script, random)];
  if (!last) return takes[0]!;
  return takes.reduce((best, t) => (apart(t, last) > apart(best, last) ? t : best));
}
