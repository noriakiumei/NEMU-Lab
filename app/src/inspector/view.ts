import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import type { BoneName } from "../characters/motion";

const parts: Record<string, string> = {
  hips: "腰", spine: "背骨", chest: "胸", neck: "首", head: "頭",
  Shoulder: "肩", UpperArm: "上腕", LowerArm: "前腕", Hand: "手首",
  UpperLeg: "太もも", LowerLeg: "すね", Foot: "足首",
  Thumb: "親指", Index: "人差し指", Middle: "中指", Ring: "薬指", Little: "小指",
  Metacarpal: "中手骨", Proximal: "基節", Intermediate: "中節", Distal: "末節",
};
export function jointLabel(name: BoneName) {
  const side = name.startsWith("left") ? "左" : name.startsWith("right") ? "右" : "";
  const words = name.match(/[A-Z][a-z]*/g) ?? [];
  const part = parts[words.join("")] ?? words.map(word => parts[word]).join("");
  return (side ? side + part : parts[name]) + " (" + name + ")";
}

export const axes = ["x", "y", "z"] as const;
const colors = ["#ff8d85", "#9de5a8", "#75b9ff"];
export function createView(scene: THREE.Scene, root: THREE.Object3D, joints: Map<BoneName, THREE.Object3D>,
  onSelect: (name: BoneName) => void) {
  const canvas = document.querySelector("canvas")!;
  const overlay = document.querySelector<HTMLElement>("#markers")!;
  const tip = document.querySelector<HTMLElement>("#tip")!;
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, stencil: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  scene.add(new THREE.AmbientLight(0xffffff, 1.2));
  const key = new THREE.DirectionalLight(0xffffff, 1.6);
  key.position.set(-2, 4, 3);
  scene.add(key);
  const camera = new THREE.PerspectiveCamera(34, 1, 0.01, 100);
  const controls = new OrbitControls(camera, canvas);
  controls.minDistance = 0.045;
  controls.maxDistance = 8;

  function marker(label: string, className: string) {
    const button = document.createElement("button");
    button.className = className;
    button.type = "button";
    button.tabIndex = -1; // キーボードでは同じ関節を一覧から選べる
    button.setAttribute("aria-label", label);
    button.title = label;
    button.onpointerenter = () => { tip.textContent = label; tip.hidden = false; };
    button.onpointerleave = () => { tip.hidden = true; };
    overlay.append(button);
    return button;
  }
  const points = Array.from(joints, ([name, bone]) => {
    const button = marker(jointLabel(name), /Proximal|Intermediate|Distal|Metacarpal/.test(name) ? "marker finger" : "marker");
    button.onclick = () => onSelect(name);
    return { name, bone, button };
  });
  const lines = axes.map((axis, i) => {
    const line = marker("ローカル " + axis.toUpperCase() + " 軸", "axis");
    line.style.setProperty("--axis", colors[i]);
    const label = document.createElement("span");
    label.textContent = axis.toUpperCase();
    line.append(label);
    return line;
  });
  let selected: BoneName = "hips";
  let width = 1, height = 1;
  const lastRoot = root.position.clone();
  const world = new THREE.Vector3(), screen = new THREE.Vector3(), delta = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  function project(v: THREE.Vector3) {
    v.project(camera);
    v.set((v.x + 1) * width / 2, (1 - v.y) * height / 2, v.z);
    return v;
  }
  function draw() {
    controls.target.add(delta.subVectors(root.position, lastRoot));
    camera.position.add(delta);
    lastRoot.copy(root.position);
    controls.update();
    render();
  }
  function render() {
    renderer.render(scene, camera);
    for (const { bone, button } of points) {
      project(bone.getWorldPosition(screen));
      button.hidden = Math.abs(screen.z) > 1;
      button.style.transform = `translate(${screen.x}px,${screen.y}px) translate(-50%,-50%)`;
    }
    const bone = joints.get(selected)!;
    bone.getWorldPosition(world);
    bone.getWorldQuaternion(rotation);
    const origin = project(screen.copy(world));
    const length = camera.position.distanceTo(world) * .11;
    lines.forEach((line, i) => {
      delta.set(0, 0, 0).setComponent(i, length).applyQuaternion(rotation).add(world);
      project(delta);
      const x = delta.x - origin.x, y = delta.y - origin.y;
      line.hidden = Math.abs(origin.z) > 1;
      line.style.width = Math.hypot(x, y) + "px";
      const angle = Math.atan2(y, x);
      line.style.transform = `translate(${origin.x}px,${origin.y - 6}px) rotate(${angle}rad)`;
      line.style.setProperty("--unrotate", -angle + "rad");
    });
  }
  function fit() {
    controls.target.copy(root.position).y += .8;
    camera.position.copy(controls.target).add(new THREE.Vector3(.95, .33, 3.25));
    draw();
  }
  fit();
  // レンダラーのループを常時回さず、カメラ・ポーズ・表示サイズが変わったときだけ描く。
  controls.addEventListener("change", render);
  new ResizeObserver(() => {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    draw();
  }).observe(canvas);
  return {
    draw, fit,
    select(name: BoneName) {
      selected = name;
      for (const point of points) point.button.setAttribute("aria-pressed", String(point.name === name));
      draw();
    },
    focus() {
      const direction = camera.position.clone().sub(controls.target).normalize();
      joints.get(selected)!.getWorldPosition(controls.target);
      camera.position.copy(controls.target).addScaledVector(direction, .36);
      draw();
    },
  };
}
