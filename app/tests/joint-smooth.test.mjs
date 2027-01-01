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
const { MIXES } = await vite.ssrLoadModule("/src/actor/groove.ts");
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

/** 動きを始めから seconds 秒動かして、骨の回り方が 1 コマで変わった量のいちばん大きいところ（度/コマ²） */
function worst(start, seconds, settle = 0, change = null) {
  const random = Math.random;
  Math.random = half;
  try {
    const body = createPlaceholderBody();
    const actor = previewActor(new Scene(), body, half);
    for (let i = 0; i < 60; i++) actor.update(DT);
    start(actor);
    const history = BONES.map(() => []);
    let most = { value: 0 };
    for (let i = 0; i < seconds * 60; i++) {
      if (change && i === change.at) change.to(actor);
      actor.update(DT);
      BONES.forEach((bone, index) => {
        const poses = history[index];
        poses.push(new Quaternion().copy(body.rig.bones[bone].quaternion));
        if (poses.length < 3 || i < settle * 60) return;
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
  ["motion-prone-press", 3.5, 7],
  ["motion-squat-press", 2.5, 8],
  ["motion-crouch", 4, 3],
  ["motion-sit", 2, 4],
  ["motion-type", 2, 5],
  ["idle-toeTap", 4.4, 6],
  ["idle-heelTap", 3.2, 6],
  ["idle-footTest", 4, 4],
  ["motion-walk", 3, 8],
  ["motion-hop", 1, 8],
  ["motion-jump", 2, 8],
  ["motion-leap", 5, 11],
  ["motion-scroll", 3, 11],
]) {
  test(`${id}: no joint snaps from one frame to the next`, () => {
    const { value, bone, frame } = worst((actor) => clips.find((clip) => clip.id === id).start(actor), seconds);
    if (process.env.SHOW) console.log(id, value.toFixed(1), bone, frame);
    assert.ok(value < limit, `${bone} changed its turn by ${value.toFixed(1)} deg/frame² at frame ${frame}`);
  });
}

// 「曲にノル」：乗り始めを除いて、拍のたびにカクッとならない（手拍子は、手が当たって止まるので大きめ）
for (const [kind, bpm, limit] of [
  ["sway", 150, 3],
  ["swing", 150, 3],
  ["march", 150, 4],
  ["jump", 120, 8],
  ["snap", 120, 4],
  ["akimbo", 120, 4],
  ["clap", 120, 13],
]) {
  test(`groove ${kind}: no joint snaps on the beat`, () => {
    const { value, bone, frame } = worst((actor) => actor.sampleGroove(kind, bpm, 40), 16, 1);
    if (process.env.SHOW) console.log(kind, value.toFixed(1), bone, frame);
    assert.ok(value < limit, `${bone} changed its turn by ${value.toFixed(1)} deg/frame² at frame ${frame}`);
  });
}

test("groove mixes: no joint snaps on the beat", () => {
  for (const mix of MIXES) {
    const { value, bone, frame } = worst((actor) => actor.sampleGroove(mix, 120, 40), 16, 1);
    assert.ok(value < 13, `${mix.name}: ${bone} changed its turn by ${value.toFixed(1)} deg/frame² at frame ${frame}`);
  }
});

// 押している途中で別の動きに切りかえても、遅れていた分や足の置き直しで、関節が飛ばない
const hop = (actor) => actor.hop();
const jump = (actor) => actor.jump();
const walk = (actor) => actor.walkTo(actor.x - 300, undefined, "instructed");
for (const [how, at, name, to] of [
  ["drop", 7, "hop", hop], // 台へ跳んでいるところ
  ["drop", 115, "hop", hop], // 高いところではねて、画面の上に頭をぶつける
  ["drop", 115, "jump", jump],
  ["prone", 79, "hop", hop], // 脚を後ろへ投げ出したところ
  ["prone", 79, "walk", walk],
]) {
  test(`${how} press interrupted by ${name} at frame ${at}: no joint snaps`, () => {
    const start = clips.find((clip) => clip.id === `motion-${how}-press`).start;
    const { value, bone, frame } = worst(start, 3.5, 0, { at, to });
    if (process.env.SHOW) console.log(how, at, name, value.toFixed(1), bone, frame);
    assert.ok(value < 16, `${bone} changed its turn by ${value.toFixed(1)} deg/frame² at frame ${frame}`);
  });
}

// 裏操作のパネルをつついている途中で打ち始めても、つつく腕がいきなり離れない
test("panel to typing: the poking arm eases into the keyboard pose", () => {
  const { value, bone, frame } = worst((actor) => {
    actor.panel(true);
    for (let i = 0; i < 78; i++) actor.update(DT);
    actor.typeText("NEMU.");
  }, 2);
  if (process.env.SHOW) console.log("panel>type", value.toFixed(1), bone, frame);
  assert.ok(value < 6, `${bone} changed its turn by ${value.toFixed(1)} deg/frame² at frame ${frame}`);
});
