// Mixamo の動き（FBX）から、骨の角度と腰の高さだけを取り出して JSON にする（app/src/characters/clips/ に置く）。
// FBX そのものは Adobe の決まりで配れないのでリポジトリに入れず、取り出したデータだけをアプリに入れる。
// 骨の角度は VRM の正規化した骨（T ポーズで回転 0）に付けかえておく。付けかえ方は three-vrm の見本（loadMixamoAnimation）と同じ。
//
// 使い方（app/ の node_modules の three を使う）：
//   node tools/mixamo-json/convert.mjs <入力.fbx> <出力.json> [1 秒あたりのコマ数=15]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const three = await import(pathToFileURL(path.join(root, "app/node_modules/three/build/three.module.js")).href);
const { FBXLoader } = await import(pathToFileURL(path.join(root, "app/node_modules/three/examples/jsm/loaders/FBXLoader.js")).href);

const MIXAMO_TO_VRM = {
  mixamorigHips: "hips",
  mixamorigSpine: "spine",
  mixamorigSpine1: "chest",
  mixamorigSpine2: "upperChest",
  mixamorigNeck: "neck",
  mixamorigHead: "head",
  mixamorigLeftShoulder: "leftShoulder",
  mixamorigLeftArm: "leftUpperArm",
  mixamorigLeftForeArm: "leftLowerArm",
  mixamorigLeftHand: "leftHand",
  mixamorigRightShoulder: "rightShoulder",
  mixamorigRightArm: "rightUpperArm",
  mixamorigRightForeArm: "rightLowerArm",
  mixamorigRightHand: "rightHand",
  mixamorigLeftUpLeg: "leftUpperLeg",
  mixamorigLeftLeg: "leftLowerLeg",
  mixamorigLeftFoot: "leftFoot",
  mixamorigRightUpLeg: "rightUpperLeg",
  mixamorigRightLeg: "rightLowerLeg",
  mixamorigRightFoot: "rightFoot",
};

const [input, output, fpsArg] = process.argv.slice(2);
if (!input || !output) {
  console.error("使い方: node tools/mixamo-json/convert.mjs <入力.fbx> <出力.json> [fps]");
  process.exit(1);
}
const fps = Number(fpsArg ?? 15);
const buf = fs.readFileSync(input);
const asset = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "");
const clip = asset.animations[0];
asset.updateMatrixWorld(true);
const hipsNode = asset.getObjectByName("mixamorigHips");
const rest = hipsNode.getWorldPosition(new three.Vector3()).y;
const frames = Math.max(2, Math.round(clip.duration * fps) + 1);
const times = Array.from({ length: frames }, (_, i) => (clip.duration * i) / (frames - 1));
const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
const bones = {};
let hips = null;
const q = new three.Quaternion();
for (const track of clip.tracks) {
  const [rigName, prop] = track.name.split(".");
  const bone = MIXAMO_TO_VRM[rigName];
  const node = asset.getObjectByName(rigName);
  if (!bone || !node?.parent) continue;
  const interp = track.createInterpolant();
  if (prop === "quaternion") {
    const restInverse = node.getWorldQuaternion(new three.Quaternion()).invert();
    const parentRest = node.parent.getWorldQuaternion(new three.Quaternion());
    bones[bone] = times.flatMap((t) => {
      q.fromArray(interp.evaluate(t)).premultiply(parentRest).multiply(restInverse);
      return [q.x, q.y, q.z, q.w].map((v) => round(v, 4));
    });
  } else if (bone === "hips" && prop === "position") {
    // 腰の高さだけ（前後・左右に進む分は使わない）。親のスケールをかけて、床からの高さ（cm）にする
    const scale = node.parent.getWorldScale(new three.Vector3()).y;
    hips = times.map((t) => round(interp.evaluate(t)[1] * scale, 2));
  }
}
const data = {
  source: `Mixamo: ${path.basename(input, ".fbx")}`,
  duration: round(clip.duration, 4),
  // 立っているときの腰の高さ（cm）。キャラの腰の高さとの比で、長さをメートルに直す
  hipsRest: round(rest, 2),
  frames,
  hips,
  bones,
};
fs.writeFileSync(output, JSON.stringify(data));
console.log(`${output}: ${frames} コマ、${Object.keys(bones).length} 本の骨、${(fs.statSync(output).size / 1024).toFixed(0)} KB`);
