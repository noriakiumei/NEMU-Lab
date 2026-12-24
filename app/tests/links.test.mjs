import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 中間アニメーションのルール（src/actor/links.ts）と、行動記録ファイル（src/behavior-record/）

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
const { BehaviorRecord } = await vite.ssrLoadModule("/src/behavior-record.ts");
const { newcomer } = await vite.ssrLoadModule("/src/actor/links.ts");

const DT = 1 / 60;
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stand(facing = 0, seed = 5, rows) {
  const stage = {
    width: 1600, height: 900, floorY: 850, scene: new Scene(), clipInside() {},
    toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0),
  };
  const body = createPlaceholderBody();
  body.setFacing(facing);
  const actor = new Actor(stage, body, seeded(seed));
  if (rows) actor.record = new BehaviorRecord(rows);
  actor.update(DT);
  return { actor, body };
}
const step = (s, seconds, each = () => {}) => {
  for (let i = 0; i < seconds / DT; i++) {
    s.actor.update(DT);
    each(i * DT);
  }
};
const free = (...links) => [{ situation: "free", turn: [0, 3.15], distance: [0, null], links }];

test("the behavior record covers every situation, facing and distance", () => {
  const record = new BehaviorRecord();
  for (const situation of ["command", "purpose", "free"]) {
    for (let turn = 0; turn <= Math.PI; turn += 0.05) {
      for (const distance of [0, 0.03, 0.1, 0.4, 0.5, 1, 1.5, 2, 3, 10]) {
        const rows = record.rows.filter((r) => r.situation === situation);
        assert.ok(record.pick(situation, turn, distance, () => 0.5), `${situation} ${turn.toFixed(2)} ${distance} (${rows.length} rows)`);
      }
    }
  }
});

test("without instructions: the facing a motion ended with stays at least six seconds", () => {
  const s = stand(0, 5, free({ id: "slow-turn", weight: 1, by: 1.2, rate: 1.2, front: 1, for: 3 }));
  let done;
  s.actor.tap(s.actor.x + 90, s.actor.groundY - PX_PER_METER, undefined, (interrupted) => { done = interrupted; });
  for (let i = 0; i < 600 && done === undefined; i++) s.actor.update(DT);
  assert.equal(done, false);
  const end = s.body.facing;
  step(s, 5.5, () => assert.ok(Math.abs(s.body.facing - end) < 0.4, `turned to ${s.body.facing.toFixed(2)} too soon`));
  step(s, 25);
  assert.ok(Math.abs(s.body.facing - end) > 0.5, "never turned afterwards");
});

test("something new on the screen: eyes first, then the head, then the body, then walks there", () => {
  const s = stand(0, 5, [
    ...free({ id: "hold", weight: 1, for: 100 }),
    { situation: "purpose", turn: [0, 3.15], distance: [0, null], links: [{ id: "look-turn-walk", weight: 1, head: 0.14, body: 0.45, walk: 1.3, near: 0.5, watch: 1 }] },
  ]);
  step(s, 2);
  s.actor.noticeAt(500, 300);
  const at = {};
  const fromX = s.actor.x;
  const fromYaw = s.body.facing;
  step(s, 8, (t) => {
    if (at.head === undefined && Math.abs(s.body.headAim?.yaw ?? 0) > 0.1) at.head = t;
    if (at.body === undefined && Math.abs(s.body.facing - fromYaw) > 0.1) at.body = t;
    if (at.walk === undefined && Math.abs(s.actor.x - fromX) > 2) {
      at.walk = t;
      assert.ok(s.actor.walk.own, "walked as if instructed");
    }
  });
  assert.ok(at.body > 0.4 && at.walk > at.body, JSON.stringify(at));
  if (at.head !== undefined) assert.ok(at.head < at.body, JSON.stringify(at));
  assert.ok(Math.abs(s.actor.x - (500 + 0.5 * PX_PER_METER)) < 3, `stopped at ${s.actor.x}`);
  assert.ok(Math.abs(wrap(s.body.facing)) > 1.2, "came back to the front");
});

test("an instruction stops a walk of its own at once and walks at the normal pace", () => {
  const s = stand(0, 5, [...free({ id: "stroll", weight: 1, far: 1.4, lead: 0.35, for: 5 }), { situation: "command", turn: [0, 3.15], distance: [0, null], links: [{ id: "turn-walk", weight: 1, lead: 0 }] }]);
  for (let i = 0; i < 60 * 60 && !s.actor.walk; i++) s.actor.update(DT);
  assert.ok(s.actor.walk?.own);
  step(s, 0.8);
  let done;
  s.actor.walkTo(300, (interrupted) => { done = interrupted; });
  assert.ok(!s.actor.walk.own);
  for (let i = 0; i < 900 && done === undefined; i++) s.actor.update(DT);
  assert.equal(done, false);
});

test("a newly opened window or tab is looked at from where she stands, without walking to it", () => {
  const s = stand(0, 5, [
    ...free({ id: "hold", weight: 1, for: 100 }),
    { situation: "purpose", turn: [0, 3.15], distance: [0, null], links: [{ id: "look-turn-walk", weight: 1, head: 0.14, body: 0.45, walk: 1.3, near: 0.5, watch: 1 }] },
  ]);
  step(s, 2);
  const x = s.actor.x;
  const yaw = s.body.facing;
  s.actor.noticeWindow({ id: 1, left: 100, top: 100, right: 700, bottom: 700, title: "a", topmost: false, taskbar: false });
  let turned = 0;
  step(s, 8, () => { turned = Math.max(turned, Math.abs(s.body.facing - yaw)); });
  assert.equal(s.actor.x, x);
  assert.ok(turned > 0.1, "did not look");
});

test("she does not walk on her own to where the user works, but an instruction still goes there", () => {
  const s = stand(0, 5, free({ id: "stroll", weight: 1, far: 1.4, lead: 0.35, for: 5 }));
  s.actor.clearWay = () => false;
  const x = s.actor.x;
  step(s, 60, () => assert.ok(!s.actor.walk));
  assert.equal(s.actor.x, x);
  s.actor.walkTo(300);
  // 自分から座っていたら、立ってから歩く
  let walked = false;
  step(s, 3, () => { walked ||= !!s.actor.walk; });
  assert.ok(walked);
});

test("only a window that was not there before is new", () => {
  const w = (id, title = "a", more = {}) => ({ id, left: 100, top: 100, right: 900, bottom: 700, title, topmost: false, taskbar: false, ...more });
  assert.equal(newcomer([w(1)], [w(1)]), null);
  assert.equal(newcomer([w(1)], [w(2), w(1)]).id, 2);
  assert.equal(newcomer([w(1)], [w(2, "a", { taskbar: true }), w(1)]), null);
  assert.equal(newcomer([w(1, "a - Google Chrome")], [w(1, "b - Google Chrome")]).id, 1);
  assert.equal(newcomer([w(1, "a.txt - メモ帳")], [w(1, "*a.txt - メモ帳")]), null);
});

test("speaking turns the face to the viewer quickly even from behind, and holds a little after", () => {
  for (const from of [Math.PI, 2.6, -2.2]) {
    const s = stand(from);
    step(s, 1);
    s.actor.talking = true;
    let seen = null;
    let t0 = 0;
    step(s, 2, () => { t0 += DT; if (seen === null && Math.abs(wrap(s.body.facing)) < 1.2) seen = t0; });
    assert.ok(seen !== null && seen < 1.3, `from ${from}: ${seen}`);
  }
});

test("looking at something on the screen does not turn the back to the viewer", () => {
  for (const [from, dx] of [[0, 100], [0.8, -250], [-1, 0], [3, 100]]) {
    const s = stand(from);
    step(s, 1);
    s.actor.links.notice({ x: s.actor.x + dx, y: 300 }, { id: "look-turn", weight: 1, head: 0.1, body: 0.4, watch: 4 });
    step(s, 3);
    assert.ok(Math.abs(wrap(s.body.facing)) < 2.4, `from ${from}, dx ${dx}: ${wrap(s.body.facing)}`);
  }
});

test("while the real click is sent, the window lets clicks through", () => {
  const s = stand(0);
  const at = { x: s.actor.x + 500, y: s.actor.groundY - PX_PER_METER };
  let touched = false;
  let done = false;
  s.actor.atHome = false;
  s.actor.pressForAction(at.x, at.y, () => { touched = true; }, () => { done = true; }, 7);
  assert.equal(s.actor.clicking, false);
  for (let i = 0; i < 1200 && !touched; i++) s.actor.update(DT);
  assert.ok(touched && s.actor.clicking);
  step(s, 1);
  assert.ok(s.actor.clicking && s.actor.passesClicksAt(at.x, at.y));
  s.actor.release(7);
  step(s, 0.1);
  assert.ok(s.actor.clicking);
  for (let i = 0; i < 600 && !done; i++) s.actor.update(DT);
  assert.ok(done && !s.actor.clicking);
});

test("the behavior record files follow their schema", async () => {
  const { check } = await import(new URL("scripts/links/record.mjs", `file:///${process.cwd().replaceAll("\\", "/")}/`));
  assert.deepEqual(check(), []);
  assert.deepEqual(check([{ id: "fix-x", type: "fix" }]).length > 0, true);
});
