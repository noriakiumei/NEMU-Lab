// カメラで顔の動きを見つづける（決定 110）。「表情と顔の向き」がオンのあいだだけカメラを開き、
// この PC の中で顔の目印を読んで、決まった出来事だけを Rust に渡す。画像は残さず、送らない。
import { invoke } from "@tauri-apps/api/core";
import { cameraSession, problemText } from "./camera";
import { improved } from "./improvements";
import { angles, faceWatcher, type Reading } from "./face";

/** 読む間隔（ミリ秒）。1 秒に約 7 回 */
const EVERY = 150;
/** 開いてよいかを聞き直す間隔（ミリ秒） */
const CHECK = 5000;
/** 開けなかったとき、もう一度試すまで（ミリ秒） */
const RETRY = 30_000;

/** 間隔を刻む。画面のタイマーは、ウィンドウを小さくすると間引かれる（通話で閉じるのが遅れる）ので、別のスレッドで刻む */
function ticker(every: number, tick: () => void): () => void {
  const source = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${every})`], { type: "text/javascript" }));
  const worker = new Worker(source);
  worker.onmessage = tick;
  return () => {
    worker.terminate();
    URL.revokeObjectURL(source);
  };
}

export async function openFaceLandmarker(model: Uint8Array) {
  const [{ FaceLandmarker }, loader, binary] = await Promise.all([
    import("@mediapipe/tasks-vision"),
    import("@mediapipe/tasks-vision/vision_wasm_internal.js?url"),
    import("@mediapipe/tasks-vision/vision_wasm_internal.wasm?url"),
  ]);
  const at = (path: string) => new URL(path, self.location.origin).href;
  const files = { wasmLoaderPath: at(loader.default), wasmBinaryPath: at(binary.default) };
  const open = (delegate: "GPU" | "CPU") =>
    FaceLandmarker.createFromOptions(files, {
      // 2 人まで数える（本人のほかの顔があるときは、何も読まない）
      baseOptions: { modelAssetBuffer: model.slice(), delegate },
      runningMode: "VIDEO",
      numFaces: 2,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    });
  return open("GPU").catch(() => open("CPU"));
}

type Landmarker = Awaited<ReturnType<typeof openFaceLandmarker>>;

export function readingOf(found: ReturnType<Landmarker["detectForVideo"]>, at: number): Reading {
  const scores = new Map(found.faceBlendshapes?.[0]?.categories.map((c) => [c.categoryName, c.score]));
  const both = (name: string) => ((scores.get(`${name}Left`) ?? 0) + (scores.get(`${name}Right`) ?? 0)) / 2;
  const matrix = found.facialTransformationMatrixes?.[0]?.data;
  return { at, faces: found.faceLandmarks.length, smile: both("mouthSmile"), jaw: scores.get("jawOpen") ?? 0, blink: both("eyeBlink"), ...(matrix ? angles(matrix) : { yaw: 0, pitch: 0 }) };
}

/** 映りの明るさ（0〜255）。黒い映りで見失ったのかを、あとで見分ける */
function brightness(video: HTMLVideoElement): number | null {
  const canvas = Object.assign(document.createElement("canvas"), { width: 32, height: 24 });
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(video, 0, 0, 32, 24);
  const data = context.getImageData(0, 0, 32, 24).data;
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum += (data[i] + data[i + 1] + data[i + 2]) / 3;
  return Math.round(sum / (data.length / 4));
}

export function setupFaceWatch(options: { status: (text: string) => void; open: (open: boolean) => void }) {
  const session = cameraSession(() => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 10 } }, audio: false }));
  const video = Object.assign(document.createElement("video"), { muted: true, playsInline: true });
  let wanted = false;
  let turn = 0;
  let stopTicking: (() => void) | null = null;
  let landmarker: Landmarker | null = null;
  let stream: MediaStream | null = null;
  /** 「撮って見せる」の映りを出しているあいだは、カメラを譲る（同じカメラを開くと、写真が小さくなることがある） */
  let lent = false;

  const release = () => {
    session.stop();
    stream = null;
    video.srcObject = null;
    options.open(false);
  };
  const close = () => {
    turn++;
    stopTicking?.();
    stopTicking = null;
    release();
  };
  document.addEventListener("camera-preview", (event) => {
    lent = (event as CustomEvent<boolean>).detail;
    if (lent) release();
  });

  const run = (mine: number) => {
    let watcher = faceWatcher();
    let checked = -CHECK;
    let waitUntil = 0;
    let working = false;
    let many = false;
    const step = async () => {
      const now = performance.now();
      if (mine !== turn || working || lent || now < waitUntil) return;
      working = true;
      try {
        if (now - checked >= CHECK) {
          checked = now;
          // 通話中・オフ・止めているあいだは、Rust が断る。カメラを閉じて、あとで聞き直す
          const why = await invoke("see_face").then(() => "", String);
          if (mine !== turn) return;
          if (why) {
            release();
            options.status(why);
            waitUntil = performance.now() + CHECK;
            checked = -CHECK;
            return;
          }
        }
        if (!landmarker) {
          options.status("顔を読むしくみを用意しています（はじめは約 4 MB を取ります）");
          const model = await invoke<ArrayBuffer>("see_face_model");
          if (mine !== turn) return;
          landmarker = await openFaceLandmarker(new Uint8Array(model));
        }
        // 抜けた・止まったカメラは、開き直す
        if (stream?.getVideoTracks().some((track) => track.readyState === "ended")) release();
        if (!stream) {
          const opened = await session.start();
          if (!opened || mine !== turn || lent) return void (opened && release());
          stream = opened;
          video.srcObject = stream;
          await video.play();
          if (mine !== turn || lent) return;
          watcher = faceWatcher();
          options.open(true);
          options.status("カメラで見ています。はじめの数秒は、あなたのふだんの顔を覚えます");
        }
        if (video.videoWidth) {
          const reading = readingOf(landmarker.detectForVideo(video, performance.now()), performance.now());
          if (reading.faces > 1) {
            // ほかの人が映った：読んだ分を捨てる
            if (!many) void invoke("see_faces", { faces: [], others: true });
            if (improved("face-address")) void invoke("see_facing", { aside: null });
            many = true;
            watcher = faceWatcher();
          } else {
            many = false;
            const faces = watcher.read(reading);
            if (improved("face-address")) void invoke("see_facing", { aside: watcher.aside(reading) });
            if (faces.length > 0) {
              // 「見えなくなった」が多いわけを調べる：そのときの画面の出し方と、映りの明るさ（数だけ）
              const seen = faces.includes("gone") || faces.includes("back") ? { hidden: document.hidden, light: brightness(video) } : null;
              void invoke("see_faces", { faces, others: false, seen });
            }
          }
        }
      } catch (error) {
        if (mine !== turn || lent) return;
        release();
        options.status(problemText(error));
        waitUntil = performance.now() + RETRY;
      } finally {
        working = false;
      }
    };
    stopTicking = ticker(EVERY, () => void step());
    void step();
  };

  return (on: boolean) => {
    if (on === wanted) return;
    wanted = on;
    close();
    options.status("");
    if (on) run(turn);
  };
}
