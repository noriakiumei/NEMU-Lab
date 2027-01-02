// カメラで顔の動きを見つづける（決定 109）。「表情と顔の向き」がオンのあいだだけカメラを開き、
// この PC の中で顔の目印を読んで、決まった出来事だけを Rust に渡す。画像は残さず、送らない。
import { invoke } from "@tauri-apps/api/core";
import { cameraSession, problemText } from "./camera";
import { angles, faceWatcher, type Reading } from "./face";

/** 読む間隔（ミリ秒）。1 秒に約 7 回 */
const EVERY = 150;
/** 開いてよいかを聞き直す間隔（ミリ秒） */
const CHECK = 5000;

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

export function setupFaceWatch(options: { status: (text: string) => void; open: (open: boolean) => void }) {
  const session = cameraSession(() => navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { ideal: 10 } }, audio: false }));
  const video = Object.assign(document.createElement("video"), { muted: true, playsInline: true });
  let wanted = false;
  let turn = 0;
  let timer = 0;
  let landmarker: Landmarker | null = null;

  const close = () => {
    turn++;
    session.stop();
    video.srcObject = null;
    window.clearTimeout(timer);
    options.open(false);
  };

  const run = async (mine: number) => {
    let watcher = faceWatcher();
    let checked = -CHECK;
    let stream: MediaStream | null = null;
    let many = false;
    const step = async () => {
      if (mine !== turn) return;
      try {
        if (performance.now() - checked >= CHECK) {
          checked = performance.now();
          // 通話中・オフ・止めているあいだは、Rust が断る。カメラを閉じて、あとで聞き直す
          const why = await invoke("see_face").then(() => "", String);
          if (mine !== turn) return;
          if (why) {
            session.stop();
            stream = null;
            options.open(false);
            options.status(why);
            timer = window.setTimeout(step, CHECK);
            return;
          }
        }
        if (!landmarker) {
          options.status("顔を読むしくみを用意しています（はじめは約 4 MB を取ります）");
          const model = await invoke<ArrayBuffer>("see_face_model");
          if (mine !== turn) return;
          landmarker = await openFaceLandmarker(new Uint8Array(model));
        }
        if (!stream) {
          stream = await session.start();
          if (!stream || mine !== turn) return;
          video.srcObject = stream;
          await video.play();
          watcher = faceWatcher();
          options.open(true);
          options.status("カメラで見ています。はじめの数秒は、あなたのふだんの顔を覚えます");
        }
        if (video.videoWidth) {
          const reading = readingOf(landmarker.detectForVideo(video, performance.now()), performance.now());
          if (reading.faces > 1) {
            // ほかの人が映った：読んだ分を捨てる
            if (!many) void invoke("see_faces", { faces: [], others: true });
            many = true;
            watcher = faceWatcher();
          } else {
            many = false;
            const faces = watcher.read(reading);
            if (faces.length > 0) void invoke("see_faces", { faces, others: false });
          }
        }
        timer = window.setTimeout(step, EVERY);
      } catch (error) {
        if (mine !== turn) return;
        close();
        options.status(problemText(error));
      }
    };
    await step();
  };

  return (on: boolean) => {
    if (on === wanted) return;
    wanted = on;
    close();
    options.status("");
    if (on) void run(turn);
  };
}
