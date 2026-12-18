import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

// Tauri の中で動いているか。ブラウザ（npm run dev を Chrome で開く）でも 3D だけは確かめられる
const inTauri = "__TAURI_INTERNALS__" in window;

const canvas = document.querySelector<HTMLCanvasElement>("#stage")!;
const bubble = document.querySelector<HTMLDivElement>("#bubble")!;
const statusEl = document.querySelector<HTMLDivElement>("#status")!;

// ---- 3D の準備 ----
// preserveDrawingBuffer: マウスの下のピクセルが透明かどうかを、描いたあとに読むため
const renderer = new THREE.WebGLRenderer({
  canvas,
  alpha: true,
  antialias: true,
  preserveDrawingBuffer: true,
});
renderer.setClearColor(0x000000, 0);
renderer.setPixelRatio(window.devicePixelRatio);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 20);
camera.position.set(0, 1.0, 4.2);
camera.lookAt(0, 0.85, 0);

scene.add(new THREE.AmbientLight(0xffffff, 1.2));
const light = new THREE.DirectionalLight(0xffffff, 1.6);
light.position.set(1, 2, 2);
scene.add(light);

const root = new THREE.Group();
scene.add(root);

let vrm: VRM | null = null;
let placeholder: THREE.Group | null = null;

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener("resize", resize);
resize();

// ---- モデル ----
// VRM がないときの仮の体（クリック透過を試すだけならこれで足りる）
function makePlaceholder(): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x8fb8ff, roughness: 0.6 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 0.6, 8, 16), mat);
  body.position.y = 0.6;
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.26, 24, 16),
    new THREE.MeshStandardMaterial({ color: 0xffe0c8, roughness: 0.7 }),
  );
  head.position.y = 1.32;
  g.add(body, head);
  return g;
}

function clearModel() {
  if (vrm) {
    root.remove(vrm.scene);
    VRMUtils.deepDispose(vrm.scene);
    vrm = null;
  }
  if (placeholder) {
    root.remove(placeholder);
    placeholder = null;
  }
}

function usePlaceholder() {
  clearModel();
  placeholder = makePlaceholder();
  root.add(placeholder);
}

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

function setVrm(gltf: { userData: { vrm?: VRM } }) {
  const loaded = gltf.userData.vrm;
  if (!loaded) throw new Error("VRM ではないファイルです");
  clearModel();
  VRMUtils.removeUnnecessaryVertices(loaded.scene);
  VRMUtils.combineSkeletons(loaded.scene);
  VRMUtils.rotateVRM0(loaded); // VRM 0.x は向きが逆なので合わせる
  // 腕を下ろす（初期の T ポーズのままだと横に広がってウィンドウからはみ出る）
  const h = loaded.humanoid;
  h.getNormalizedBoneNode("leftUpperArm")?.rotation.set(0, 0, -1.2);
  h.getNormalizedBoneNode("rightUpperArm")?.rotation.set(0, 0, 1.2);
  vrm = loaded;
  root.add(loaded.scene);
}

async function loadDefaultModel() {
  // public/models/nemu.vrm を置けばそれを出す（リポジトリには入れない）
  try {
    const gltf = await loader.loadAsync("/models/nemu.vrm");
    setVrm(gltf);
  } catch {
    usePlaceholder();
  }
}

// VRM ファイルをウィンドウ（NEMU. の上）にドラッグ＆ドロップすると差し替える
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (!file) return;
  try {
    const gltf = await loader.parseAsync(await file.arrayBuffer(), "");
    setVrm(gltf);
  } catch (err) {
    console.error(err);
  }
});

// ---- 動き ----
const timer = new THREE.Timer();
let jumpT = -1; // クリックで跳ねる。-1 は跳ねていない
let nextBlink = 2;
let bubbleTimer = 0;

function react() {
  jumpT = 0;
  bubble.hidden = false;
  window.clearTimeout(bubbleTimer);
  bubbleTimer = window.setTimeout(() => (bubble.hidden = true), 1200);
}

function animate() {
  timer.update();
  const dt = timer.getDelta();
  const t = timer.getElapsed();

  // 呼吸のようにゆっくり上下
  let y = Math.sin(t * 2) * 0.01;
  if (jumpT >= 0) {
    jumpT += dt;
    y += Math.max(0, Math.sin((jumpT / 0.45) * Math.PI)) * 0.18;
    if (jumpT > 0.45) jumpT = -1;
  }
  root.position.y = y;

  if (vrm) {
    const em = vrm.expressionManager;
    if (em) {
      // まばたき
      if (t > nextBlink) {
        const k = t - nextBlink;
        em.setValue("blink", k < 0.08 ? k / 0.08 : Math.max(0, 1 - (k - 0.08) / 0.08));
        if (k > 0.16) nextBlink = t + 2 + Math.random() * 3;
      }
      em.setValue("happy", jumpT >= 0 ? 1 : 0);
    }
    vrm.update(dt);
  } else if (placeholder) {
    placeholder.rotation.y = Math.sin(t * 0.7) * 0.15;
  }

  renderer.render(scene, camera);
  requestAnimationFrame(animate);
}

// ---- 当たり判定：マウスの下のピクセルが透明でなければ NEMU. の上 ----
const pixel = new Uint8Array(4);
function isOnNemu(x: number, y: number): boolean {
  const gl = renderer.getContext();
  const dpr = renderer.getPixelRatio();
  const px = Math.floor(x * dpr);
  const py = Math.floor(gl.drawingBufferHeight - y * dpr - 1);
  if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) {
    return false;
  }
  gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
  return pixel[3] > 10;
}

// ---- 状態の表示（試すとき用） ----
let showStatus = true;
let toggles = 0;
let lastHit = false;
function renderStatus(mode: string) {
  if (!showStatus) {
    statusEl.textContent = "";
    return;
  }
  statusEl.textContent =
    `${mode}\n` +
    `${lastHit ? "NEMU. の上：クリックを受け取る" : "NEMU. の外：クリックを下に通す"}\n` +
    `切り替え ${toggles} 回 / 拡大率 ${window.devicePixelRatio * 100}%`;
}

// ---- クリック・ドラッグ・右クリック ----
let downAt: { x: number; y: number } | null = null;

canvas.addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || !isOnNemu(e.clientX, e.clientY)) return;
  downAt = { x: e.clientX, y: e.clientY };
});

canvas.addEventListener("pointermove", async (e) => {
  if (!inTauri) {
    const hit = isOnNemu(e.clientX, e.clientY);
    if (hit !== lastHit) {
      lastHit = hit;
      toggles++;
    }
    renderStatus("ブラウザで表示中（クリック透過は Tauri のときだけ）");
  }
  if (!downAt) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  if (moved > 4 && inTauri) {
    downAt = null;
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().startDragging(); // NEMU. をつかんでウィンドウごと動かす
  }
});

canvas.addEventListener("pointerup", () => {
  if (downAt) react();
  downAt = null;
});

// 右クリックで終了（試作なのでメニューは作らない）
window.addEventListener("contextmenu", async (e) => {
  e.preventDefault();
  if (!inTauri || !isOnNemu(e.clientX, e.clientY)) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  await getCurrentWindow().close();
});

// D キーで状態の表示を消す・出す（NEMU. をクリックしたあと、ウィンドウにフォーカスがあるとき）
window.addEventListener("keydown", (e) => {
  if (e.key === "d" || e.key === "D") {
    showStatus = !showStatus;
    renderStatus(inTauri ? "Tauri" : "ブラウザ");
  }
});

// ---- Tauri：Rust から届くマウスの位置で、クリック透過を切り替える ----
async function setupClickThrough() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const { listen } = await import("@tauri-apps/api/event");
  const win = getCurrentWindow();

  await win.setIgnoreCursorEvents(true);
  lastHit = false;
  renderStatus("Tauri");

  // 切り替えすぎると Windows 10 で透明な部分が黒くなる報告があるので、
  // 同じ判定が 2 回続いたときだけ切り替える
  let candidate = false;
  let streak = 0;

  await listen<{ x: number; y: number; inside: boolean }>("cursor", async ({ payload }) => {
    const hit = payload.inside && isOnNemu(payload.x, payload.y);
    if (hit === candidate) streak++;
    else {
      candidate = hit;
      streak = 1;
    }
    if (streak < 2 || hit === lastHit) return;
    lastHit = hit;
    toggles++;
    await win.setIgnoreCursorEvents(!hit);
    renderStatus("Tauri");
  });
}

await loadDefaultModel();
requestAnimationFrame(animate);
if (inTauri) {
  await setupClickThrough();
} else {
  renderStatus("ブラウザで表示中（クリック透過は Tauri のときだけ）");
}
