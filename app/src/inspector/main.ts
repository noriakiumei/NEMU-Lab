import * as THREE from "three";
import "../fonts";
import { setupTheme } from "../theme";
import { BONES, type BoneName } from "../characters/motion";
import { loadVrmCharacter } from "../characters/vrm";
import { PX_PER_METER } from "../stage";
import { clips, previewActor, previewFloorY } from "./clips";
import { FPS, record } from "./timeline";
import { axes, createView, jointLabel } from "./view";

setupTheme();

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const motion = el<HTMLSelectElement>("motion");
const joint = el<HTMLSelectElement>("joint");
const time = el<HTMLInputElement>("time");
const play = el<HTMLButtonElement>("play");
const speed = el<HTMLSelectElement>("speed");
const loading = el("loading");
const status = el("status");
const report = el<HTMLTextAreaElement>("report");
const bookmarkKey = "nemu-motion-inspector";
type Bookmark = { blind?: boolean; motion?: string; frame?: number; joint?: BoneName };
function readBookmark(): Bookmark {
  try { return JSON.parse(localStorage.getItem(bookmarkKey) ?? "{}") ?? {}; } catch { return {}; }
}
const saved = readBookmark();
/** 動きの名前を伏せて見ている（提案6） */
let blind = saved.blind === true;
const clip = clips.find(c => c.id === saved.motion) ?? clips[0];
for (const c of clips) motion.add(new Option(c.label, c.id));
motion.value = clip.id;
function save(id: string, frame: number, bone: string) {
  localStorage.setItem(bookmarkKey, JSON.stringify({ motion: id, frame, joint: bone, blind }));
}
motion.disabled = false;
// ---- 名前を伏せて見る：初めて見る人に、名前を言わずに「何が起きたと思う？」と聞くため ----
function showBlind() {
  const name = document.createElement("option");
  name.id = "blind-name";
  name.textContent = "？（名前を伏せています）";
  if (blind) {
    motion.add(name, 0);
    motion.selectedIndex = 0;
  }
  motion.disabled = blind;
  el("blind").hidden = blind;
  for (const id of ["reveal", "blind-next", "blind-help"]) el(id).hidden = !blind;
}
function nextBlind() {
  const others = clips.filter(c => c.id !== clip.id && (c.id.startsWith("idle-") || c.id.startsWith("state-")));
  blind = true;
  // pagehide で今の動きに書きもどされないよう、選択も変えておく
  const next = others[Math.floor(Math.random() * others.length)];
  motion.value = next.id;
  save(next.id, 0, joint.value);
  location.reload();
}
el("blind").onclick = nextBlind;
el("blind-next").onclick = nextBlind;
el("reveal").onclick = () => {
  blind = false;
  el("blind-name")?.remove();
  motion.value = clip.id;
  showBlind();
  el("blind-next").hidden = false;
  save(clip.id, Number(time.value), joint.value);
};
motion.onchange = () => {
  save(motion.value, 0, joint.value);
  location.reload();
};

// 同じモーションを開き直すたびに、待機のしぐさの左右やタイピングの間隔までそろえる。
function seededRandom() {
  let seed = 365;
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
showBlind();
type Angles = [number, number, number];
type Change = { before: Angles; after: Angles };
const degrees = THREE.MathUtils.radToDeg;
const radians = THREE.MathUtils.degToRad;
const format = (a: Angles) => a.map((v, i) => axes[i].toUpperCase() + "=" + v.toFixed(2) + "°").join(", ");

async function openInspector() {
  const { body, vrm } = await loadVrmCharacter(import.meta.env.BASE_URL + "models/nemu.vrm", seededRandom());
  const scene = new THREE.Scene();
  const actor = previewActor(scene, body, seededRandom());
  // 足の滑り・床へのめりこみが見えるように、床に目盛りを置く（1 目 10cm）
  const floor = new THREE.GridHelper(4, 40, 0x9a86d8, 0x4a4468);
  floor.position.set(actor.x / PX_PER_METER, previewFloorY, 0);
  scene.add(floor);
  actor.update(0);
  clip.start(actor);
  const root = body.object.parent!;
  loading.textContent = "モーションを準備中…";
  const restore = await record(actor, root, vrm, clip.seconds);
  const joints = new Map<BoneName, THREE.Object3D>();
  for (const name of BONES) {
    const bone = vrm.humanoid.getNormalizedBoneNode(name);
    if (!bone) continue;
    joints.set(name, bone);
    joint.add(new Option(jointLabel(name), name));
  }

  const last = Math.round(clip.seconds * FPS);
  let frame = THREE.MathUtils.clamp(Number.isInteger(saved.frame) ? saved.frame! : 0, 0, last);
  let selected = saved.joint && joints.has(saved.joint) ? saved.joint : "hips" as BoneName;
  const edits = new Map<number, Map<BoneName, Change>>();
  let base: Angles = [0, 0, 0];
  let playing = false, tick = 0, fraction = 0;
  let previousTime: number | undefined;
  restore(frame);
  const view = createView(scene, root, joints, select);
  const controls = axes.map((axis, index) => {
    const row = document.createElement("label");
    row.className = "angle";
    row.textContent = axis.toUpperCase();
    const input = document.createElement("input");
    input.type = "range";
    input.min = "-180";
    input.max = "180";
    input.step = "0.1";
    input.setAttribute("aria-label", "ローカル " + axis.toUpperCase() + " 回転");
    const output = document.createElement("output");
    row.append(input, output);
    el("angles").append(row);
    input.oninput = () => {
      pause();
      const changes = edits.get(frame) ?? new Map<BoneName, Change>();
      const change = changes.get(selected) ?? { before: base, after: [...base] as Angles };
      change.after[index] = Number(input.value);
      if (change.after.every((n, i) => Math.abs(n - change.before[i]) < .05)) changes.delete(selected);
      else changes.set(selected, change);
      edits.set(frame, changes);
      show(frame);
    };
    return { input, output };
  });

  function select(name: BoneName) {
    pause();
    selected = name;
    joint.value = name;
    view.select(name);
    show(frame);
  }
  function show(next: number) {
    frame = next;
    restore(frame);
    const bone = joints.get(selected)!;
    base = axes.map(axis => degrees(bone.rotation[axis])) as Angles;
    const changes = edits.get(frame);
    changes?.forEach(({ after }, name) => {
      joints.get(name)!.rotation.set(radians(after[0]), radians(after[1]), radians(after[2]), "XYZ");
    });
    if (changes?.size) vrm.humanoid.update();
    view.draw();
    const angles = changes?.get(selected)?.after ?? base;
    controls.forEach(({ input, output }, i) => {
      input.value = String(angles[i]);
      output.value = angles[i].toFixed(1) + "°";
    });
    time.value = String(frame);
    el("clock").textContent = (frame / FPS).toFixed(3) + " 秒 · " + frame + " / " + last + " コマ";
    el<HTMLButtonElement>("prev").disabled = frame === 0;
    el<HTMLButtonElement>("next").disabled = frame === last;
    el<HTMLButtonElement>("reset").disabled = !changes?.size;
    status.textContent = changes?.size ? "このコマで調整した関節 " + changes.size + " 件" : "";
    report.hidden = true;
    if (!playing) save(clip.id, frame, selected);
  }
  function pause() {
    playing = false;
    cancelAnimationFrame(tick);
    play.textContent = "再生";
    save(clip.id, frame, selected);
  }
  function advance(now: number) {
    // 最初の描画時刻はクリック時刻より早いことがある。描画時刻どうしの差だけを使う。
    const elapsed = previousTime === undefined ? 0 : now - previousTime;
    previousTime = now;
    fraction += elapsed * FPS * Number(speed.value) / 1000;
    const steps = Math.floor(fraction);
    fraction -= steps;
    if (steps) show(Math.min(last, frame + steps));
    if (frame === last) pause();
    else tick = requestAnimationFrame(advance);
  }
  play.onclick = () => {
    if (playing) return pause();
    if (frame === last) show(0);
    playing = true;
    fraction = 0;
    previousTime = undefined;
    play.textContent = "一時停止";
    tick = requestAnimationFrame(advance);
  };
  time.max = String(last);
  time.oninput = () => { pause(); show(Number(time.value)); };
  el("prev").onclick = () => { pause(); show(Math.max(0, frame - 1)); };
  el("next").onclick = () => { pause(); show(Math.min(last, frame + 1)); };
  joint.onchange = () => select(joint.value as BoneName);
  el("focus").onclick = view.focus;
  el("fit").onclick = view.fit;
  el("reset").onclick = () => { pause(); edits.delete(frame); show(frame); };
  el("copy").onclick = async () => {
    pause();
    const lines = [
      "NEMU. モーション検証",
      "モーション: " + (clip.ani ?? clip.label) + " (" + clip.id + ")",
      "停止時刻: " + (frame / FPS).toFixed(3) + " 秒 (" + frame + " コマ / " + FPS + " fps)",
      "座標系: VRM 正規化ボーンの親に対するローカル回転、T ポーズ基準、Euler XYZ、単位は度 (°)。",
      "検証条件: 1280 × 800、床 y=760、サイズ 100%、乱数シード 365",
    ];
    const changes = edits.get(frame);
    if (changes?.size) {
      lines.push("指定時刻で次の変更後の角度になるようにモーションのコードを修正してください。");
      for (const [name, change] of changes) {
        lines.push(jointLabel(name) + "  変更前 [" + format(change.before) + "] → 変更後 [" + format(change.after) + "]");
      }
    } else lines.push("このコマで調整した関節はありません。");
    report.value = lines.join("\n");
    try {
      await navigator.clipboard.writeText(report.value);
      status.textContent = "パラメータをコピーしました。";
    } catch {
      report.hidden = false;
      report.select();
      status.textContent = "選択したテキストを Ctrl+C でコピーできます。";
    }
  };
  // モーション切り替えで保存した新しい選択を、ページ離脱時に上書きしない。
  window.addEventListener("pagehide", () => {
    if (motion.value === clip.id) save(clip.id, frame, selected);
  });
  el<HTMLFieldSetElement>("tools").disabled = false;
  loading.hidden = true;
  select(selected);
}
void openInspector().catch(error => {
  loading.textContent = "検証画面を開けませんでした。 " + String(error);
});
