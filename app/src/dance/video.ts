import type { JointName, Skeleton, Vec } from "./learn";

// 踊っている人の動画から、関節の場所を読む。MediaPipe の Pose Landmarker（Apache-2.0）を、この PC の中（WebView）で動かす。
// 動画も、読み取った場所も、外へは送らない。部品とモデルはアプリに入っていて、覚えるときだけ読み込む。
//
// MediaPipe の「体の大きさでの場所」（worldLandmarks）は、いつも腰が原点なので、体が沈む・横へ動くのが分からない。
// 床についている足は動かない、とみなして、腰の動きを戻す（standOnFloor）。跳んだ高さは分からない（足が床についているものとして読む）。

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

/** MediaPipe の座標（y は下、z は奥）を、y が上・z が手前の向きに直す */
export function fromLandmarks(points: readonly Landmark[]): Frame {
  return Object.fromEntries(
    Object.entries(LANDMARKS).map(([joint, at]) => {
      const mean = (axis: "x" | "y" | "z") => at.reduce((sum, i) => sum + points[i]![axis], 0) / at.length;
      return [joint, [mean("x"), -mean("y"), -mean("z")]];
    }),
  ) as Frame;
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

/** 腰が原点のままの場所を、床に立っている場所に直す：低いほうの足は床につき、動かない */
export function standOnFloor(frames: readonly Frame[]): Frame[] {
  const hip = [0, 0];
  return frames.map((f, i) => {
    const floor = Math.min(f.leftAnkle[1], f.rightAnkle[1]);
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
    const found: (Frame | null)[] = [];
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const at = (i + 0.5) / FPS;
      const seeked = waitFor(video, "seeked");
      video.currentTime = at;
      await seeked;
      const points = landmarker.detectForVideo(video, Math.round(at * 1000)).worldLandmarks[0];
      found.push(points ? fromLandmarks(points) : null);
      if (i % 5 === 0) progress(i / count);
    }
    return { fps: FPS, frames: standOnFloor(fillGaps(found)) };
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
