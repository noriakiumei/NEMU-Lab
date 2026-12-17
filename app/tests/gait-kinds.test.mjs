import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/gait.test.mjs`
// 5 つの歩き方（指示書 H）：置いた足が床の上で滑らない・飛ばない・最後にそろう
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { GaitWalker, GAITS, GAIT_SETTLE } = await vite.ssrLoadModule("/src/characters/gait-kinds.ts");

const HALF = 0.06;
const TOTAL = 2.4;
const world = (g, side, dir, dist) => {
  const f = g.feet[side];
  const left = f.left + (side === "left" ? HALF : -HALF);
  return {
    x: dir * dist + left * Math.cos(g.yaw) + f.forward * Math.sin(g.yaw),
    z: -left * Math.sin(g.yaw) + f.forward * Math.cos(g.yaw),
  };
};

for (const kind of Object.keys(GAITS)) {
  for (const dir of [1, -1]) {
    test(`${kind}（${dir > 0 ? "右" : "左"}へ）：床につけた足は滑らず、止まると足がそろう`, () => {
      const walker = new GaitWalker(HALF);
      const dt = 1 / 60;
      let yaw = 0;
      let dist = 0;
      let last = null;
      let planted = 0;
      while (dist < TOTAL) {
        dist = Math.min(TOTAL, dist + GAITS[kind].speed * dt);
        const g = walker.update(dt, { kind, dir, dist, total: TOTAL }, yaw);
        yaw = g.yaw; // この試験では、体の向きが目標に追いついているとする
        const h = walker.update(0, { kind, dir, dist, total: TOTAL }, yaw);
        for (const side of ["left", "right"]) {
          const now = world({ ...h, yaw }, side, dir, dist);
          const on = h.swing !== side || h.u <= 0 || h.u >= 1;
          if (last?.[side]?.on && on) {
            const slip = Math.hypot(now.x - last[side].x, now.z - last[side].z);
            assert.ok(slip < 1e-6, `${side} が ${slip} 滑った`);
            assert.ok(Math.abs(h.feet[side].up) < 1e-9, "床につけた足が浮いている");
            planted++;
          } else if (last?.[side]) {
            assert.ok(Math.hypot(now.x - last[side].x, now.z - last[side].z) < 0.06, "足が飛んだ");
          }
          (last ??= {})[side] = { ...now, on };
        }
      }
      assert.ok(planted > 100);
      let g = null;
      for (let t = 0; t < GAIT_SETTLE - dt; t += dt) g = walker.update(dt, null, yaw) ?? g;
      assert.ok(Math.hypot(g.feet.left.forward, g.feet.left.left) < 0.02);
      assert.equal(walker.update(1, null, yaw), null);
    });
  }
}
