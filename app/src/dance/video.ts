import { rank, type JointName, type Skeleton, type Vec } from "./learn";

// 踊っている人の動画から、関節の場所を読む。MediaPipe の Pose Landmarker（Apache-2.0）を、この PC の中（WebView）で動かす。
// 動画も、読み取った場所も、外へは送らない。部品とモデルはアプリに入っていて、覚えるときだけ読み込む。
//
// MediaPipe の「体の大きさでの場所」（worldLandmarks）は、いつも腰が原点なので、体が沈む・横へ動くのが分からない。
// 床についている足は動かない、とみなして、腰の動きを戻す（standOnFloor）。
// 跳んだ高さは、画面の中で両足が床の高さから上がったぶんから読む（leaps）。
//
// 腕と脚の向きは、画面の中の見え方に合わせて直す（matchScreen）。「体の大きさでの場所」は、上げた脚・前へ出した腕を控えめに読むことがあり、
// 画面の中の場所（2D）のほうが正確なので、画面での向きはそのまま使い、脚の奥行きは、骨が短く見えるぶんから決める。

/** 1 秒に見るコマ数と、覚えるのに使ういちばん長い時間（秒） */
const FPS = 24;
export const MAX_VIDEO_SECONDS = 60;
/** 人が見つからないコマが、この割合を超えたら覚えない */
const MISSING = 0.4;

/** 関節 → MediaPipe の番号（2 つあれば真ん中） */
const LANDMARKS: Record<JointName, number[]> = {
  head: [7, 8],
  leftShoulder: [11], leftElbow: [13], leftWrist: [15], rightShoulder: [12], rightElbow: [14], rightWrist: [16],
  leftHip: [23], leftKnee: [25], leftAnkle: [27], rightHip: [24], rightKnee: [26], rightAnkle: [28],
};
type Frame = Record<JointName, Vec>;
type Landmark = { x: number; y: number; z: number };
/** 1 コマで見つかった人：体の大きさでの場所と、画面の中の足（どちらの単位も、脚の長さで割れば比べられる） */
interface Found {
  frame: Frame;
  /** 画面の中の場所 */
  seen: Frame;
  /** 低いほうの足首の、画面での高さ（下が大きい）と、脚の長さ */
  foot: number;
  leg: number;
  /** 低いほうのつま先の、画面での高さ。あれば、跳んだ高さはこちらで見る（かかとを上げただけでは、つま先は床を離れない） */
  toe?: number;
  /** 左右の足の、かかとがつま先より上にある高さ（画面の中で）と、足首が低いほうの足首より上にある高さ */
  heel?: [number, number];
  lift?: [number, number];
  /** 左右の足の、つま先がかかとより右にある長さ（画面の中で） */
  turn?: [number, number];
}
type Feet = Pick<Found, "foot" | "leg" | "toe" | "heel" | "lift" | "turn">;

/** MediaPipe の座標（y は下、z は奥）を、y が上・z が手前の向きに直す */
export function fromLandmarks(points: readonly Landmark[]): Frame {
  return Object.fromEntries(
    Object.entries(LANDMARKS).map(([joint, at]) => {
      const mean = (axis: "x" | "y" | "z") => at.reduce((sum, i) => sum + points[i]![axis], 0) / at.length;
      return [joint, [mean("x"), -mean("y"), -mean("z")]];
    }),
  ) as Frame;
}

/** 画面の中の関節の場所（ピクセル。x は右、y は上。z は使わない） */
export function onScreen(points: readonly Landmark[], width: number, height: number): Frame {
  return Object.fromEntries(
    Object.entries(LANDMARKS).map(([joint, at]) => {
      const mean = (axis: "x" | "y") => at.reduce((sum, i) => sum + points[i]![axis], 0) / at.length;
      return [joint, [mean("x") * width, -mean("y") * height, 0]];
    }),
  ) as Frame;
}

/** 腕と脚の骨（つけ根から先へ）と、反対側の同じ骨 */
const LIMBS: [JointName, JointName, number][] = [
  ["leftHip", "leftKnee", 2], ["leftKnee", "leftAnkle", 3], ["rightHip", "rightKnee", 0], ["rightKnee", "rightAnkle", 1],
  ["leftShoulder", "leftElbow", 6], ["leftElbow", "leftWrist", 7], ["rightShoulder", "rightElbow", 4], ["rightElbow", "rightWrist", 5],
];
/**
 * 脚の骨がまっすぐ画面に映っているときの長さ：その骨の長さを並べた、この順位の長さ。立っていれば、脚はたいていまっすぐ映る。
 * 腕は、上げると肩ごと動いて長く映り、まっすぐの長さが決まらないので、奥行きは「体の大きさでの場所」のままにする
 */
const FLAT = 0.75;
/** 短く見える度合い（1 −（見えた長さ ÷ まっすぐの長さ）²）が、ここから奥行きを見え方で決めはじめ、ここで決めきる。読み取りの揺れは、これより小さい */
const SHORT = [0.12, 0.3];

/**
 * 腕と脚の向きを、画面の中の見え方に合わせる。seen は、同じコマの画面の中の場所（onScreen）。
 * 画面での向きは見えたとおりにし、脚の奥行きは、骨が短く見えるぶんから決める（手前か奥かは、体の大きさでの場所から取る）。
 * 胴（腰・肩・頭）は変えない
 */
export function matchScreen(frames: readonly Frame[], seen: readonly Frame[], fps: number): Frame[] {
  const long = (f: Frame, a: JointName, b: JointName) => Math.hypot(f[a][0] - f[b][0], f[a][1] - f[b][1], f[a][2] - f[b][2]);
  // 人の映っている大きさ：前後 1 秒で、長いほうの脚が長く映ったときの長さ（近づく・離れるのを追う）
  const legs = seen.map((s) => Math.max(long(s, "leftHip", "leftKnee") + long(s, "leftKnee", "leftAnkle"), long(s, "rightHip", "rightKnee") + long(s, "rightKnee", "rightAnkle")));
  const span = Math.round(fps);
  const size = legs.map((_, i) => rank(legs.slice(Math.max(0, i - span), i + span + 1), 0.8));
  if (!(Math.min(...size) > 0)) return [...frames];
  const own = LIMBS.map(([a, b]) => rank(seen.map((s, i) => long(s, a, b) / size[i]!), FLAT));
  const flat = own.map((v, k) => Math.max(v, own[LIMBS[k]![2]]!));
  // 手前か奥か：前後 2 コマの平均で決める（真横に近いときに、1 コマごとに入れかわらないように）
  const depth = LIMBS.map(([a, b]) => frames.map((f) => f[b][2] - f[a][2]));
  return frames.map((f, i) => {
    const out = { ...f };
    LIMBS.forEach(([a, b], k) => {
      const s = seen[i]!;
      const [dx, dy] = [s[b][0] - s[a][0], s[b][1] - s[a][1]];
      const shown = Math.hypot(dx, dy);
      const length = long(f, a, b);
      if (!(shown > 1e-6) || !(length > 0)) return;
      const short = 1 - (shown / (flat[k]! * size[i]!)) ** 2;
      const u = k < 4 ? Math.min(1, Math.max(0, (short - SHORT[0]!) / (SHORT[1]! - SHORT[0]!))) : 0;
      const near = depth[k]!.slice(Math.max(0, i - 2), i + 3).reduce((sum, v) => sum + v, 0);
      const world = (f[b][2] - f[a][2]) / length;
      const z = Math.min(0.98, Math.max(-0.98, world + ((near < 0 ? -1 : 1) * Math.sqrt(Math.max(0, short)) - world) * u * u * (3 - 2 * u)));
      const across = Math.sqrt(1 - z * z) / shown;
      out[b] = [out[a][0] + dx * across * length, out[a][1] + dy * across * length, out[a][2] + z * length];
    });
    return out;
  });
}

/** 画面の中の、低いほうの足首・つま先の高さと、脚の長さ、左右のかかとの上がり方 */
export function feetOnScreen(points: readonly Landmark[], width: number, height: number): Feet {
  const long = (a: number, b: number) => Math.hypot((points[a]!.x - points[b]!.x) * width, (points[a]!.y - points[b]!.y) * height);
  const y = (i: number) => points[i]!.y * height;
  const feet: Feet = { foot: Math.max(y(27), y(28)), leg: Math.max(long(23, 25) + long(25, 27), long(24, 26) + long(26, 28)) };
  // かかと（29・30）とつま先（31・32）が読めていれば、それも
  if (points.length > 32) Object.assign(feet, { toe: Math.max(y(31), y(32)), heel: [y(31) - y(29), y(32) - y(30)], lift: [feet.foot - y(27), feet.foot - y(28)], turn: [(points[31]!.x - points[29]!.x) * width, (points[32]!.x - points[30]!.x) * width] });
  return feet;
}

/** 人が見つからなかったコマを、前後のコマからつなぐ */
export function fillGaps(found: readonly (Frame | null)[]): Frame[] {
  const seen = found.flatMap((f, i) => (f ? [i] : []));
  if (seen.length < found.length * (1 - MISSING)) throw new Error("踊っている人を、動画の中で見つけられませんでした。1 人だけが、全身で映っている動画を選んでください");
  return found.map((frame, i) => {
    if (frame) return frame;
    const after = seen.find((k) => k > i);
    const before = seen.filter((k) => k < i).at(-1);
    const a = found[before ?? after!]!;
    const b = found[after ?? before!]!;
    const u = before === undefined || after === undefined ? 0 : (i - before) / (after - before);
    return Object.fromEntries(Object.keys(a).map((j) => [j, a[j as JointName].map((v, k) => v + (b[j as JointName][k]! - v) * u)])) as Frame;
  });
}

/** 1〜2 コマだけの読みちがい（手足が一瞬飛ぶ）を、前後 2 コマずつの真ん中の値で消す */
export function dropSpikes(frames: readonly Frame[]): Frame[] {
  return frames.map((f, i) => {
    const near = [-2, -1, 0, 1, 2].map((k) => frames[Math.min(frames.length - 1, Math.max(0, i + k))]!);
    return Object.fromEntries(Object.keys(f).map((j) => [j, [0, 1, 2].map((a) => rank(near.map((n) => n[j as JointName][a]!), 0.5))])) as Frame;
  });
}

/** 床の高さを見る長さ（前後の秒）。カメラが動く・近づくのは、これよりゆっくりとみなす */
const FLOOR_SPAN = 1;
/** 跳んだとみなす高さ（脚の長さに対する割合）。かかとが上がる・読み取りの揺れは、これより小さい */
const LEAP = 0.06;
/** つま先で見るときの、跳んだとみなす高さ。つま先はかかとを上げても床を離れないので、読み取りの揺れのぶんだけ */
const LEAP_TOE = 0.015;
/** 人が跳べる高さ。これより高く出たら、カメラの切りかわりなど */
const LEAP_MAX = 0.6;

/**
 * 両足が床から離れた高さ（脚の長さに対する割合）。画面の中の低いほうの足が、前後 1 秒の床の高さからどれだけ上がったか。
 * つま先が読めていれば、つま先で見る（踏み切りでかかとが上がるぶんを、跳んだ高さから引かなくてよい）
 */
export function leaps(seen: readonly (Feet | null)[], fps: number): number[] {
  const span = Math.round(FLOOR_SPAN * fps);
  const byToe = seen.every((n) => !n || n.toe !== undefined);
  const low = (n: Feet) => (byToe ? n.toe! : n.foot);
  return seen.map((now, i) => {
    if (!now) return 0;
    const near = seen.slice(Math.max(0, i - span), i + span + 1).filter((n) => n !== null);
    const leg = rank(near.map((n) => n.leg), 0.8);
    const foot = rank(seen.slice(Math.max(0, i - 2), i + 3).flatMap((n) => (n ? [low(n)] : [])), 0.5);
    const up = (rank(near.map(low), 0.8) - foot) / leg - (byToe ? LEAP_TOE : LEAP);
    return up > 0 && up < LEAP_MAX ? up : 0;
  });
}

/** かかとからつま先のつけ根までの長さ（脚の長さに対する割合）。かかとの上がった高さを、角度に直すのに使う */
const FOOT = 0.22;
/** かかとを上げている角度の上限（ラジアン） */
const HEEL_MAX = 0.8;
/** 足首が、低いほうの足首よりこれだけ（脚の長さに対する割合）上にあれば、上げはじめ・上げている足 */
const LIFTED = [0.05, 0.15] as const;

/** 画面の中の 2 つの関節のあいだの長さ */
const across = (f: Frame, a: JointName, b: JointName) => Math.hypot(f[a][0] - f[b][0], f[a][1] - f[b][1]);

/** 画面の中の脚の長さ（コマごと。前後 1 秒の、長いほうから 2 割の順位。脚がまっすぐ映ったときの長さ） */
function legOnScreen(seen: readonly Frame[], fps: number): number[] {
  const legs = seen.map((s) => Math.max(across(s, "leftHip", "leftKnee") + across(s, "leftKnee", "leftAnkle"), across(s, "rightHip", "rightKnee") + across(s, "rightKnee", "rightAnkle")));
  const span = Math.round(fps);
  return legs.map((_, i) => rank(legs.slice(Math.max(0, i - span), i + span + 1), 0.8));
}

/**
 * 腰の沈み（脚の長さに対する割合）：画面の中の、低いほうの足首から腰までの高さが、まっすぐ立っているとき（高いほうから 5% の順位）よりどれだけ低いか。
 * 正面からの動画では、ひざが前へ曲がっても脚の骨はほとんど短く映らないので、骨の向きには出ない。腰の高さには出る
 */
export function sinkOnScreen(seen: readonly Frame[], fps: number): number[] {
  const size = legOnScreen(seen, fps);
  if (!(Math.min(...size) > 0)) return [];
  const tall = seen.map((s, i) => ((s.leftHip[1] + s.rightHip[1]) / 2 - Math.min(s.leftAnkle[1], s.rightAnkle[1])) / size[i]!);
  const stand = rank(tall, 0.95);
  return tall.map((v) => Math.max(0, stand - v));
}

/**
 * 画面の中の、右の手首から左の手首まで（腕がまっすぐ映ったときの長さ = 1。x は右、y は上）。
 * 両手を合わせる・手を打つ所は、関節を 1 つずつ体の大きさに直した場所より、画面の中の間のほうが正しい
 */
export function handsOnScreen(seen: readonly Frame[], fps: number): [number, number][] {
  const size = legOnScreen(seen, fps);
  if (!(Math.min(...size) > 0)) return [];
  const arm = rank(seen.map((s, i) => Math.max(across(s, "leftShoulder", "leftElbow") + across(s, "leftElbow", "leftWrist"), across(s, "rightShoulder", "rightElbow") + across(s, "rightElbow", "rightWrist")) / size[i]!), 0.9);
  return seen.map((s, i) => [(s.leftWrist[0] - s.rightWrist[0]) / (arm * size[i]!), (s.leftWrist[1] - s.rightWrist[1]) / (arm * size[i]!)]);
}

/**
 * 左右の足の、かかとを上げている角度（ラジアン）。正面から撮ると、足の裏を床につけていても、つま先はかかとより下に映る。
 * そのふだんの差（床についているコマの、前後 1 秒でいちばん小さい側）より、かかとがどれだけ上に来たかで見る。
 * 上げている足は、足の向きが変わって読めないので 0（上げた足の形は、当てはめる側で決める）。読めない動画は、空の並び
 */
export function heelsUp(seen: readonly (Feet | null)[], fps: number): [number, number][] {
  if (!seen.some((n) => n?.heel)) return [];
  const span = Math.round(FLOOR_SPAN * fps);
  const side = (k: 0 | 1) => {
    const up = seen.map((n) => (n?.heel ? n.heel[k] / n.leg : null));
    const lift = seen.map((n) => (n?.lift ? n.lift[k] / n.leg : 1));
    const all = up.filter((v, i) => v !== null && lift[i]! < LIFTED[0]) as number[];
    return up.map((_, i) => {
      const near = up.slice(Math.max(0, i - span), i + span + 1).filter((v, j) => v !== null && lift[Math.max(0, i - span) + j]! < LIFTED[0]) as number[];
      const now = up.slice(Math.max(0, i - 1), i + 2).filter((v) => v !== null);
      if (all.length === 0 || now.length === 0) return 0;
      const over = rank(now, 0.5) - rank(near.length >= span / 2 ? near : all, 0.1);
      const down = 1 - Math.min(1, Math.max(0, (lift[i]! - LIFTED[0]) / (LIFTED[1] - LIFTED[0])));
      return Math.min(HEEL_MAX, Math.asin(Math.min(1, Math.max(0, over / FOOT)))) * down;
    });
  };
  const [left, right] = [side(0), side(1)];
  return left.map((v, i) => [v, right[i]!]);
}

/** かかとからつま先の先までの長さ（脚の長さに対する割合）。つま先が横へ出ている長さを、向きに直すのに使う */
const FOOT_LONG = 0.27;
/** つま先の向きの上限（ラジアン） */
const TOE_MAX = 1;
/** つま先の向きをならす幅（秒）。床についているあいだ、足先は回らない */
const TOE_HOLD = 0.25;

/**
 * 左右の足の、つま先の向き（ラジアン。プラスで、踊る人の左へ）。こちらを向いて踊る人は、つま先が横へ開くほど、画面の中でかかとから横へ離れて映る。
 * 上げている足は読めないので、前後の、床についていたときの向きでつなぐ。読めない動画は、空の並び
 */
export function toesOut(seen: readonly (Feet | null)[], fps: number): [number, number][] {
  if (!seen.some((n) => n?.turn)) return [];
  const span = Math.round(TOE_HOLD * fps);
  const side = (k: 0 | 1) => {
    const down = seen.map((n) => (n?.turn && (n.lift?.[k] ?? 0) / n.leg < LIFTED[0] ? Math.asin(Math.min(1, Math.max(-1, n.turn[k] / n.leg / FOOT_LONG))) : null));
    const at = down.flatMap((v, i) => (v === null ? [] : [i]));
    if (at.length === 0) return seen.map(() => 0);
    // 床についているコマは、前後のまん中の値。ついていないコマは、前後のついていたコマのあいだ
    const held = down.map((v, i) => (v === null ? null : rank(down.slice(Math.max(0, i - span), i + span + 1).filter((x) => x !== null) as number[], 0.5)));
    let next = 0;
    return held.map((v, i) => {
      if (v !== null) return Math.min(TOE_MAX, Math.max(-TOE_MAX, v));
      while (next < at.length && at[next]! < i) next++;
      const [a, b] = [at[next - 1], at[next]];
      if (a === undefined) return held[b!]!;
      if (b === undefined) return held[a]!;
      const u = (i - a) / (b - a);
      return held[a]! + (held[b]! - held[a]!) * u * u * (3 - 2 * u);
    });
  };
  const [left, right] = [side(0), side(1)];
  return left.map((v, i) => [v, right[i]!]);
}

/** 画面の中で、足首がこれより速く動いていたら（脚の長さに対する割合。1 秒あたり）、その足は床の上で止まっていない */
const STILL = 0.36;

/**
 * 腰が原点のままの場所を、床に立っている場所に直す：低いほうの足は床につき、動かない。up は、跳んでいる高さ（脚の長さに対する割合）。
 * seen（画面の中の場所）があれば、同じ高さの両足のうち、画面の中で止まっているほうを、床についている足とみなす（片足を横へ踏み出すとき）
 */
export function standOnFloor(frames: readonly Frame[], up: readonly number[] = [], seen?: readonly Frame[], fps = FPS): Frame[] {
  const long = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const leg = rank(frames.map((f) => long(f.leftHip, f.leftKnee) + long(f.leftKnee, f.leftAnkle)), 0.5);
  const hip = [0, 0];
  return frames.map((f, i) => {
    const floor = Math.min(f.leftAnkle[1], f.rightAnkle[1]) - (up[i] ?? 0) * leg;
    const before = frames[i - 1];
    if (before) {
      // どちらの足に乗っているか（0 = 左、1 = 右）。同じ高さなら半分ずつ
      const gap = (f.leftAnkle[1] - f.rightAnkle[1]) / 0.06;
      let right = Math.min(1, Math.max(0, 0.5 + gap / 2));
      const [now, old] = [seen?.[i], seen?.[i - 1]];
      if (now && old) {
        const far = (a: JointName, b: JointName) => Math.hypot(now[a][0] - now[b][0], now[a][1] - now[b][1]);
        const size = Math.max(far("leftHip", "leftKnee") + far("leftKnee", "leftAnkle"), far("rightHip", "rightKnee") + far("rightKnee", "rightAnkle")) || 1;
        const still = (joint: JointName) => Math.exp(-((((Math.hypot(now[joint][0] - old[joint][0], now[joint][1] - old[joint][1]) / size) * fps) / STILL) ** 2)) + 0.02;
        const [wl, wr] = [(1 - right) * still("leftAnkle"), right * still("rightAnkle")];
        right = wr / (wl + wr);
      }
      [0, 2].forEach((axis, k) => {
        const moved = (joint: "leftAnkle" | "rightAnkle") => f[joint][axis]! - before[joint][axis]!;
        hip[k]! -= moved("leftAnkle") * (1 - right) + moved("rightAnkle") * right;
      });
    }
    return Object.fromEntries(Object.entries(f).map(([j, p]) => [j, [p[0] + hip[0]!, p[1] - floor, p[2] + hip[1]!]])) as Frame;
  });
}

const waitFor = (target: HTMLVideoElement, event: "loadeddata" | "seeked") =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => done(() => reject(new Error("動画の途中が読めませんでした"))), 15000);
    const ok = () => done(resolve);
    const bad = () => done(() => reject(new Error("この動画は読めませんでした。MP4 か WebM を選んでください")));
    const done = (then: () => void) => {
      clearTimeout(timer);
      target.removeEventListener(event, ok);
      target.removeEventListener("error", bad);
      then();
    };
    target.addEventListener(event, ok);
    target.addEventListener("error", bad);
  });

async function openLandmarker() {
  const [{ PoseLandmarker }, loader, binary] = await Promise.all([
    import("@mediapipe/tasks-vision"),
    import("@mediapipe/tasks-vision/vision_wasm_internal.js?url"),
    import("@mediapipe/tasks-vision/vision_wasm_internal.wasm?url"),
  ]);
  const files = { wasmLoaderPath: loader.default, wasmBinaryPath: binary.default };
  const open = (delegate: "GPU" | "CPU") =>
    PoseLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: "/models/pose_landmarker_full.task", delegate },
      runningMode: "VIDEO",
      numPoses: 1,
    });
  // GPU が使えない PC では、CPU で動かす
  return open("GPU").catch(() => open("CPU"));
}

/** コマごとに見つかった人（`FPS` の間隔）から、関節の動きを作る */
function skeletonOf(found: readonly (Found | null)[]): Skeleton {
  const read = (key: "frame" | "seen") => dropSpikes(fillGaps(found.map((f) => f && f[key])));
  const heels = heelsUp(found, FPS);
  const hands = handsOnScreen(read("seen"), FPS);
  const sink = sinkOnScreen(read("seen"), FPS);
  const toes = toesOut(found, FPS);
  return { fps: FPS, frames: standOnFloor(matchScreen(read("frame"), read("seen"), FPS), leaps(found, FPS), read("seen")), faced: true, ...(heels.length > 0 ? { heels } : {}), ...(hands.length > 0 ? { hands } : {}), ...(sink.length > 0 ? { sink } : {}), ...(toes.length > 0 ? { toes } : {}) };
}

/** 見て覚える（決定 062）：撮った画像は間隔がそろっていないので、時刻つきで扱う */
export interface Shot {
  /** 見始めてからの秒数 */
  at: number;
  image: Blob;
}
/** 見て覚えるのに要る長さ（秒）と、人が映っていないとみなす間（秒）、となりの画像を使ってよい間（秒） */
export const MIN_SEEN_SECONDS = 8;
const SEEN_BREAK = 2;
const SEEN_NEAR = 0.2;

/** 人が映っていたいちばん長い区間（秒）。`SEEN_BREAK` より長く見えなかったら、そこで切る。なければ null */
export function longestSeen(times: readonly number[], seen: readonly boolean[]): [number, number] | null {
  let best: [number, number] | null = null;
  let from: number | null = null;
  let last = 0;
  const close = () => {
    if (from !== null && (!best || last - from > best[1] - best[0])) best = [from, last];
  };
  times.forEach((t, i) => {
    if (!seen[i]) return;
    if (from === null || t - last > SEEN_BREAK) {
      close();
      from = t;
    }
    last = t;
  });
  close();
  return best;
}

const mix = (a: number, b: number, u: number) => a + (b - a) * u;
const mixFrame = (a: Frame, b: Frame, u: number) => Object.fromEntries(Object.keys(a).map((j) => [j, a[j as JointName].map((v, k) => mix(v, b[j as JointName][k]!, u))])) as Frame;
const mixPair = (a: [number, number], b: [number, number], u: number): [number, number] => [mix(a[0], b[0], u), mix(a[1], b[1], u)];
/** 2 枚のあいだの人 */
function between(a: Found, b: Found, u: number): Found {
  return {
    frame: mixFrame(a.frame, b.frame, u),
    seen: mixFrame(a.seen, b.seen, u),
    foot: mix(a.foot, b.foot, u),
    leg: mix(a.leg, b.leg, u),
    ...(a.toe !== undefined && b.toe !== undefined ? { toe: mix(a.toe, b.toe, u) } : {}),
    ...(a.heel && b.heel ? { heel: mixPair(a.heel, b.heel, u) } : {}),
    ...(a.lift && b.lift ? { lift: mixPair(a.lift, b.lift, u) } : {}),
    ...(a.turn && b.turn ? { turn: mixPair(a.turn, b.turn, u) } : {}),
  };
}

/** 時刻つきで見つかった人を、`from` 秒目から `FPS` の間隔に並べ直す。前後の画像が近ければ、そのあいだを取る。遠ければ、見つからなかったコマ */
export function onGrid<T extends Found>(times: readonly number[], found: readonly (T | null)[], from: number, to: number): (Found | null)[] {
  const out: (Found | null)[] = [];
  let k = 0;
  for (let i = 0; i < Math.floor((to - from) * FPS); i++) {
    const t = from + (i + 0.5) / FPS;
    while (k + 1 < times.length && times[k + 1]! <= t) k++;
    const [a, b] = [found[k], found[k + 1]];
    const [ta, tb] = [times[k]!, times[k + 1]];
    if (a && b && tb !== undefined && ta <= t && tb - ta <= SEEN_NEAR) out.push(between(a, b, (t - ta) / (tb - ta || 1)));
    else if (a && Math.abs(t - ta) <= SEEN_NEAR / 2) out.push(a);
    else if (b && tb !== undefined && Math.abs(tb - t) <= SEEN_NEAR / 2) out.push(b);
    else out.push(null);
  }
  return out;
}

/** 撮った画像から人を読む（見つからなければ null）。画像は、読んだらすぐ手放す */
export async function readShots(shots: readonly Shot[], signal?: AbortSignal): Promise<(Found | null)[]> {
  const landmarker = await openLandmarker();
  try {
    const found: (Found | null)[] = [];
    let stamp = 0;
    for (const shot of shots) {
      signal?.throwIfAborted();
      const image = await createImageBitmap(shot.image);
      try {
        // 時刻は、前より大きくなければいけない
        stamp = Math.max(stamp + 1, Math.round(shot.at * 1000));
        const { worldLandmarks, landmarks } = landmarker.detectForVideo(image, stamp);
        const [points, seen] = [worldLandmarks[0], landmarks[0]];
        found.push(points && seen ? { frame: fromLandmarks(points), seen: onScreen(seen, image.width, image.height), ...feetOnScreen(seen, image.width, image.height) } : null);
      } finally {
        image.close();
      }
      // NEMU. の動きを止めないように、1 枚ごとに間を空ける
      await new Promise((done) => setTimeout(done, 0));
    }
    return found;
  } finally {
    landmarker.close();
  }
}

/** 読んだ人から、いちばん長く映っていた区間の関節の動きを作る。from・to は、その区間（見始めてからの秒）。短すぎれば null */
export function seenSkeleton(times: readonly number[], found: readonly (Found | null)[]): { skeleton: Skeleton; from: number; to: number } | null {
  const span = longestSeen(times, found.map((f) => f !== null));
  if (!span || span[1] - span[0] < MIN_SEEN_SECONDS) return null;
  const [from, to] = [span[0], Math.min(span[1], span[0] + MAX_VIDEO_SECONDS)];
  try {
    return { skeleton: skeletonOf(onGrid(times, found, from, to)), from, to };
  } catch {
    // 区間の中でも、人が見えないコマが多すぎた
    return null;
  }
}

/** 動画を読む。progress は 0〜1。signal で途中でやめられる */
export async function readVideo(file: File, progress: (done: number) => void, signal: AbortSignal): Promise<Skeleton> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  let landmarker: Awaited<ReturnType<typeof openLandmarker>> | null = null;
  try {
    video.muted = true;
    video.preload = "auto";
    const loaded = waitFor(video, "loadeddata");
    video.src = url;
    await loaded;
    // 録画したままの WebM は、長さが書かれていない。終わりまで送ると、長さが分かる
    if (!Number.isFinite(video.duration)) {
      const end = waitFor(video, "seeked");
      video.currentTime = 1e7;
      await end;
    }
    if (!Number.isFinite(video.duration)) throw new Error("この動画は、長さが分からないので読めませんでした");
    landmarker = await openLandmarker();
    const seconds = Math.min(MAX_VIDEO_SECONDS, video.duration);
    const count = Math.floor(seconds * FPS);
    const found: (Found | null)[] = [];
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const at = (i + 0.5) / FPS;
      const seeked = waitFor(video, "seeked");
      video.currentTime = at;
      await seeked;
      const { worldLandmarks, landmarks } = landmarker.detectForVideo(video, Math.round(at * 1000));
      const [points, seen] = [worldLandmarks[0], landmarks[0]];
      found.push(points && seen ? { frame: fromLandmarks(points), seen: onScreen(seen, video.videoWidth, video.videoHeight), ...feetOnScreen(seen, video.videoWidth, video.videoHeight) } : null);
      if (i % 5 === 0) progress(i / count);
    }
    return skeletonOf(found);
  } finally {
    landmarker?.close();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** 左右の音を平均して 1 本にする（NEMU. が聞く PC の音も、左右の平均。片方だけだと、サビの音の特徴が合わない） */
export function mixDown(channels: Float32Array[], max: number): Float32Array {
  const mixed = new Float32Array(Math.min(max, ...channels.map((c) => c.length)));
  for (const channel of channels) for (let i = 0; i < mixed.length; i++) mixed[i]! += channel[i]! / channels.length;
  return mixed;
}

/** 動画の音（モノラル）。音がない・読めないときは null */
export async function readSound(file: File): Promise<{ rate: number; samples: Float32Array } | null> {
  const rate = 16000;
  try {
    const context = new OfflineAudioContext(1, rate, rate);
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const samples = mixDown(Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c)), rate * MAX_VIDEO_SECONDS);
    return samples.some((v) => Math.abs(v) > 0.01) ? { rate, samples } : null;
  } catch {
    return null;
  }
}
