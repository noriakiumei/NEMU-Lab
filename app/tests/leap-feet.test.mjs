import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");

function measure(body, style) {
  const stage = {
    width: 1200,
    height: 900,
    floorY: 850,
    scene: new Scene(),
    clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const actor = new Actor(stage, body);
  const pose = body.pose.bind(body);
  let motion;
  body.pose = (value) => {
    motion = value;
    pose(value);
  };
  const feet = ["leftFoot", "rightFoot"].map((name) => body.rig.bones[name]);
  actor.update(0.02);
  const floor = stage.toWorld(0, stage.floorY).y;
  const rest = feet.map((foot) => foot.getWorldPosition(new Vector3()).y - floor);
  const at = actor.samplePress(style);
  const results = {};
  const stance = {};
  let touch = 0;
  let done;
  actor.pressAt(at.x, at.y, () => touch++, (interrupted) => { done = interrupted; }, style);
  for (let i = 0; i < 500 && done === undefined; i++) {
    actor.update(0.02);
    if (!motion?.leap) continue;
    const { phase, k } = motion.leap;
    const points = feet.map((foot) => foot.getWorldPosition(new Vector3()));
    const entry = results[phase] ??= points.map((point) => ({ min: point.x, max: point.x, peak: 0, firstY: point.y }));
    points.forEach((point, index) => {
      entry[index].min = Math.min(point.x, entry[index].min);
      entry[index].max = Math.max(point.x, entry[index].max);
      entry[index].peak = Math.max(point.y - floor - rest[index], entry[index].peak);
      const step = Math.floor((phase === "turn" ? k : 1 - k) * 4);
      if ((phase === "turn" || phase === "turnBack") && step % 2 !== index) {
        const key = [phase, step, index].join("/");
        const anchor = stance[key] ??= { point, drift: 0 };
        anchor.drift = Math.max(anchor.drift, point.distanceTo(anchor.point));
      }
    });
  }
  return {
    phases: Object.fromEntries(Object.entries(results).map(([phase, measurements]) => [
      phase,
      measurements.map(({ min, max, peak, firstY }, index) => ({
        x: max - min, peak, first: firstY - floor - rest[index],
      })),
    ])),
    supportDrift: Math.max(...Object.values(stance).map(({ drift }) => drift)),
    touch,
    done,
  };
}

for (const style of ["stretch", "leap"]) {
  test(`${style}: planted feet stay in place through the jump press`, () => {
    const body = createPlaceholderBody();
    try {
      const { phases, supportDrift, touch, done } = measure(body, style);
      assert.equal(touch, 1);
      assert.equal(done, false);
      for (const phase of ["crouch", "push", "land"]) {
        assert.ok(phases[phase], `expected ${phase}`);
        for (const { x } of phases[phase]) {
          assert.ok(x < 0.01, `${phase} moved ${x * 100} cm`);
        }
      }
      assert.ok(phases.crouch.every(({ peak, first }) => peak < 0.01 && Math.abs(first) < 0.01), "both feet should be down while crouching");
      assert.ok(supportDrift < 0.01, `support foot moved ${supportDrift * 100} cm during turn`);
    } finally {
      body.dispose();
    }
  });
}

for (const down of [true, false]) {
  test(`scroll ${down ? "down" : "up"}: support foot stays planted through the turn and strokes`, () => {
    const body = createPlaceholderBody();
    const stage = {
      width: 1200, height: 900, floorY: 850, scene: new Scene(), clipInside() {},
      toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
    };
    try {
      const actor = new Actor(stage, body);
      actor.update(1 / 60);
      actor.scroll(down, 3);
      const anchors = new Map();
      let maxDrift = 0;
      for (let frame = 0; frame < 180; frame++) {
        actor.update(1 / 60);
        const step = Math.min(3, Math.floor(Math.max(0, body.yaw) * 4 / Math.PI));
        const side = step % 2 === 0 ? "right" : "left";
        const foot = body.rig.bones[`${side}Foot`];
        const point = foot.getWorldPosition(new Vector3());
        // 終わったあとも、後ろを向いたまま立っている
        const key = `out/${step}`;
        const anchor = anchors.get(key) ?? point;
        anchors.set(key, anchor);
        maxDrift = Math.max(maxDrift, point.distanceTo(anchor));
      }
      assert.equal(anchors.size, 4);
      assert.ok(Math.abs(body.yaw) > Math.PI - 0.5);
      assert.ok(maxDrift < 0.005, `support foot moved ${maxDrift * 100} cm`);
    } finally {
      body.dispose();
    }
  });
}
