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

for (const motion of ["jump"]) {
  test(`opening the panel during ${motion} lets the motion finish before the first poke`, () => {
    const stage = {
      width: 3000, height: 1000, floorY: 950, scene: new Scene(), clipInside() {},
      toWorld: (x, y) => new Vector3(x / PX_PER_METER, (1000 - y) / PX_PER_METER, 0),
    };
    const body = createPlaceholderBody();
    try {
      const actor = new Actor(stage, body, () => 0.5);
      actor.x = 1500;
      actor.update(1 / 60);
      const events = [];
      const done = (interrupted) => events.push(interrupted ? "interrupted" : "finished");
      actor.jump(done);
      actor.panel(true, () => events.push("poke"));
      for (let i = 0; i < 600 && !events.includes("poke"); i++) actor.update(1 / 60);
      assert.deepEqual(events, ["finished", "poke"]);
    } finally {
      body.dispose();
    }
  });
}
