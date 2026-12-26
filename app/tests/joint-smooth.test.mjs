import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Quaternion, Scene } from "three";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/joint-smooth.test.mjs`
// ひざ・ひじ・つけ根の角度の変わり方が、1 コマで急に変わらない（カクッと動かない）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { clips, previewActor } = await vite.ssrLoadModule("/src/inspector/clips.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");

const DT = 1 / 60;
const BONES = ["left", "right"].flatMap((side) => ["UpperArm", "LowerArm", "UpperLeg", "LowerLeg"].map((bone) => side + bone));
const half = () => 0.5;

/** 前のコマから今のコマへの回り方（回る軸 × 角度。度） */
function turned(from, to) {
  const d = to.clone().multiply(from.clone().invert());
  const sign = d.w < 0 ? -1 : 1;
  return [d.x, d.y, d.z].map((v) => (sign * v * 2 * 180) / Math.PI);
}

/** 動きの見本を始めから seconds 秒動かして、骨の回り方が 1 コマで変わった量のいちばん大きいところ（度/コマ²） */
function worst(id, seconds) {
  const random = Math.random;
  Math.random = half;
  try {
    const body = createPlaceholderBody();
    const actor = previewActor(new Scene(), body, half);
    for (let i = 0; i < 60; i++) actor.update(DT);
    clips.find((clip) => clip.id === id).start(actor);
    const history = BONES.map(() => []);
    let most = { value: 0 };
    for (let i = 0; i < seconds * 60; i++) {
      actor.update(DT);
      BONES.forEach((bone, index) => {
        const poses = history[index];
        poses.push(new Quaternion().copy(body.rig.bones[bone].quaternion));
        if (poses.length < 3) return;
        const [a, b, c] = poses.slice(-3);
        const before = turned(a, b);
        const now = turned(b, c);
        const value = Math.hypot(...now.map((v, axis) => v - before[axis]));
        if (value > most.value) most = { value, bone, frame: i };
      });
    }
    return most;
  } finally {
    Math.random = random;
  }
}

// 上限は、直したあとの値に少し余裕を足したもの
for (const [id, seconds, limit] of [
  ["motion-prone-press", 3.5, 8],
  ["motion-squat-press", 2.5, 20],
  ["motion-crouch", 4, 8],
  ["motion-sit", 2, 8],
  ["motion-type", 2, 8],
  ["idle-toeTap", 4.4, 8],
  ["idle-heelTap", 3.2, 8],
  ["idle-footTest", 4, 8],
]) {
  test(`${id}: no joint snaps from one frame to the next`, () => {
    const { value, bone, frame } = worst(id, seconds);
    if (process.env.SHOW) console.log(id, value.toFixed(1), bone, frame);
    assert.ok(value < limit, `${bone} changed its turn by ${value.toFixed(1)} deg/frame² at frame ${frame}`);
  });
}
