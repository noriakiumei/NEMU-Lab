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
}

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

/** 画面の中の、低いほうの足首の高さと、脚の長さ */
export function feetOnScreen(points: readonly Landmark[], width: number, height: number): Pick<Found, "foot" | "leg"> {
  const long = (a: number, b: number) => Math.hypot((points[a]!.x - points[b]!.x) * width, (points[a]!.y - points[b]!.y) * height);
  return { foot: Math.max(points[27]!.y, points[28]!.y) * height, leg: Math.max(long(23, 25) + long(25, 27), long(24, 26) + long(26, 28)) };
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
/** 人が跳べる高さ。これより高く出たら、カメラの切りかわりなど */
const LEAP_MAX = 0.6;

/** 両足が床から離れた高さ（脚の長さに対する割合）。画面の中の低いほうの足が、前後 1 秒の床の高さからどれだけ上がったか */
export function leaps(seen: readonly (Pick<Found, "foot" | "leg"> | null)[], fps: number): number[] {
  const span = Math.round(FLOOR_SPAN * fps);
  return seen.map((now, i) => {
    if (!now) return 0;
    const near = seen.slice(Math.max(0, i - span), i + span + 1).filter((n) => n !== null);
    const leg = rank(near.map((n) => n.leg), 0.8);
    const foot = rank(seen.slice(Math.max(0, i - 2), i + 3).flatMap((n) => (n ? [n.foot] : [])), 0.5);
    const up = (rank(near.map((n) => n.foot), 0.8) - foot) / leg - LEAP;
    return up > 0 && up < LEAP_MAX ? up : 0;
  });
}

/** 腰が原点のままの場所を、床に立っている場所に直す：低いほうの足は床につき、動かない。up は、跳んでいる高さ（脚の長さに対する割合） */
export function standOnFloor(frames: readonly Frame[], up: readonly number[] = []): Frame[] {
  const long = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const leg = rank(frames.map((f) => long(f.leftHip, f.leftKnee) + long(f.leftKnee, f.leftAnkle)), 0.5);
  const hip = [0, 0];
  return frames.map((f, i) => {
    const floor = Math.min(f.leftAnkle[1], f.rightAnkle[1]) - (up[i] ?? 0) * leg;
    const before = frames[i - 1];
    if (before) {
      // どちらの足に乗っているか（0 = 左、1 = 右）。同じ高さなら半分ずつ
      const gap = (f.leftAnkle[1] - f.rightAnkle[1]) / 0.06;
      const right = Math.min(1, Math.max(0, 0.5 + gap / 2));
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
    const read = (key: "frame" | "seen") => dropSpikes(fillGaps(found.map((f) => f && f[key])));
    return { fps: FPS, frames: standOnFloor(matchScreen(read("frame"), read("seen"), FPS), leaps(found, FPS)), faced: true };
  } finally {
    landmarker?.close();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** 動画の音（モノラル）。音がない・読めないときは null */
export async function readSound(file: File): Promise<{ rate: number; samples: Float32Array } | null> {
  const rate = 16000;
  try {
    const context = new OfflineAudioContext(1, rate, rate);
    const buffer = await context.decodeAudioData(await file.arrayBuffer());
    const samples = buffer.getChannelData(0).slice(0, rate * MAX_VIDEO_SECONDS);
    return samples.some((v) => Math.abs(v) > 0.01) ? { rate, samples } : null;
  } catch {
    return null;
  }
}
