import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/will.test.mjs`
// ネムの意思を体で見せるところ（決定 073、src/will.ts）。何をしたいかの決め方は src-tauri/src/will/ のテスト

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { mockWillMind, readWillLevel, WillRunner } = await vite.ssrLoadModule("/src/will.ts");

const settle = () => new Promise((resolve) => setImmediate(resolve));

function make(act, { say = true, level = "mid" } = {}) {
  const log = [];
  const stage = {
    free: true,
    ready: true,
    walked: true,
    wake: () => (log.push("wake"), (stage.idling = null)),
    endWalk: () => (log.push("endWalk"), (stage.walking = false)),
    blocked: false,
    music: false,
    idling: null,
    walking: false,
    dancing: false,
    humming: false,
    senses: { scene: "alone", sitting: false, canSit: true, standUp: false, walk: true, dance: true, hum: true },
    say: (words) => log.push(`say:${words}`),
    idle: (name) => (log.push(`idle:${name}`), (stage.idling = name)),
    walk: () => (log.push("walk"), (stage.walking = true)),
    seat: (on) => log.push(`seat:${on}`),
    dance: () => (log.push("dance"), (stage.dancing = true)),
    endDance: () => (log.push("endDance"), (stage.dancing = false)),
    hum: () => (log.push("hum"), (stage.humming = true)),
    endHum: () => (log.push("endHum"), (stage.humming = false)),
  };
  let asked = 0;
  const mind = {
    think: async (senses, kind) => (asked++, (mind.senses = senses), kind || act ? { id: asked, words: "したい", say, act } : null),
    finished: (id, how) => log.push(`${how}:${id}`),
    cared: (much) => log.push(`cared:${much}`),
  };
  const now = { level };
  const runner = new WillRunner(mind, stage, () => now.level);
  const run = async (seconds) => {
    for (let t = 0; t < seconds; t += 0.1) {
      runner.tick(0.1);
      await settle();
    }
  };
  return { runner, stage, mind, log, run, now, asked: () => asked };
}

test("つぶやいてから、少し間をおいて動き、終わったら知らせる", async () => {
  const w = make({ do: "idle", with: "stretch" });
  await w.run(5.2);
  assert.deepEqual(w.log, ["say:したい"]);
  await w.run(4);
  assert.deepEqual(w.log, ["say:したい", "idle:stretch"]);
  w.stage.idling = null;
  await w.run(0.3);
  assert.deepEqual(w.log.slice(2), ["done:1"]);
  assert.equal(w.runner.active, false);
  assert.equal(w.mind.senses.pace, "mid");
});

test("体がふさがっている・設定が「しない」なら、考えない", async () => {
  const w = make({ do: "walk" });
  w.stage.free = false;
  await w.run(12);
  w.stage.free = true;
  w.now.level = "off";
  await w.run(12);
  assert.equal(w.asked(), 0);
});

test("指示が来たら、すぐやめて、途中で止まったと知らせる", async () => {
  const w = make({ do: "dance" }, { say: false });
  await w.run(5.5);
  assert.deepEqual(w.log, ["dance"]);
  w.runner.stop();
  assert.deepEqual(w.log, ["dance", "endDance", "stopped:1"]);
  w.runner.stop();
  assert.equal(w.log.length, 3);
});

test("つかまれたら、やめる", async () => {
  const w = make({ do: "walk" }, { say: false });
  await w.run(5.5);
  w.stage.blocked = true;
  await w.run(0.2);
  assert.deepEqual(w.log, ["walk", "endWalk", "stopped:1"]);
});

test("考えているあいだに指示が来たら、答えが来ても動かず、つぶやかない", async () => {
  const w = make(null);
  let answer;
  w.mind.think = () => new Promise((resolve) => (answer = resolve));
  await w.run(5.2);
  w.runner.stop();
  answer({ id: 7, words: "したい", say: true, act: { do: "walk" } });
  await settle();
  assert.deepEqual(w.log, ["stopped:7"]);
  // そのあとも、また考えられる
  w.mind.think = async () => ({ id: 8, words: "したい", say: true, act: { do: "sit" } });
  await w.run(6);
  assert.ok(w.log.includes("say:したい") && w.log.includes("seat:true"));
});

test("始まらなかった・途中で切れたことを、したとは言わない", async () => {
  const w = make({ do: "walk" }, { say: false });
  w.stage.walk = () => w.log.push("walk");
  await w.run(21.5);
  assert.deepEqual(w.log, ["walk", "never:1"]);
  const cut = make({ do: "walk" }, { say: false });
  await cut.run(8);
  cut.stage.walked = cut.stage.walking = false;
  await cut.run(0.2);
  assert.deepEqual(cut.log, ["walk", "stopped:1"]);
  const idle = make({ do: "idle", with: "stretch" }, { say: false });
  await idle.run(5.8);
  idle.stage.idling = null;
  await idle.run(0.2);
  assert.deepEqual(idle.log, ["idle:stretch", "stopped:1"]);
});

test("居眠りは、しばらくしたら起きる", async () => {
  const w = make({ do: "idle", with: "doze" }, { say: false });
  await w.run(100);
  assert.deepEqual(w.log, ["idle:doze"]);
  await w.run(27);
  assert.deepEqual(w.log, ["idle:doze", "wake", "done:1"]);
});

test("つぶやいてから動くまでに打ち始めたら、動かない", async () => {
  const w = make({ do: "idle", with: "stretch" });
  await w.run(5.2);
  w.stage.ready = false;
  await w.run(1.5);
  assert.deepEqual(w.log, ["say:したい", "stopped:1"]);
});

test("考えているあいだに指示が来て、答えが「なし」でも、また考えられる", async () => {
  for (const reply of ["null", "error"]) {
    const w = make(null);
    let end;
    w.mind.think = () => new Promise((resolve, reject) => (end = reply === "null" ? () => resolve(null) : () => reject(new Error("こわれた"))));
    const error = console.error;
    console.error = () => {};
    await w.run(5.2);
    w.runner.stop();
    end();
    await settle();
    console.error = error;
    let again = 0;
    w.mind.think = async () => (again++, null);
    await w.run(11);
    assert.equal(again, 2, reply);
  }
});

test("動きのない意思は、つぶやくだけ。答えられないときも、止まらない", async () => {
  const w = make({ do: "notYet" });
  await w.run(5.5);
  assert.deepEqual(w.log, ["say:したい"]);
  assert.equal(w.runner.active, false);
  const error = console.error;
  console.error = () => {};
  w.mind.think = () => Promise.reject(new Error("こわれた"));
  await w.run(5.5);
  console.error = error;
  assert.equal(w.runner.active, false);
});

test("かまわれたことは、続けて何度も知らせない", async () => {
  const w = make(null);
  w.runner.cared(0.4);
  w.runner.cared(0.4);
  await w.run(3.2);
  w.runner.cared(0.3);
  assert.deepEqual(w.log, ["cared:0.4", "cared:0.3"]);
});

test("設定の読み方と、ブラウザの見本", async () => {
  assert.equal(readWillLevel(null), "low");
  assert.equal(readWillLevel("off"), "off");
  assert.equal(readWillLevel("なにか"), "low");
  const mind = mockWillMind();
  assert.equal(await mind.think({}), null);
  assert.equal((await mind.think({}, "stretch")).act.with, "stretch");
});

test("座ってもできる意思には、座ってできる動きがある", () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const seated = new Set([...read("../src/actor.ts").split("const SEATED_IDLE")[1].split("]);")[0].matchAll(/"(\w+)"/g)].map((m) => m[1]));
  const kinds = read("../src-tauri/src/will/kinds.rs");
  const acts = [/REMEMBER_SEATED: Act = Act::Idle\("(\w+)"\)/.exec(kinds)[1]];
  // 「昔のことを思い出す」は、座っているときだけ REMEMBER_SEATED に替わる
  for (const kind of kinds.split("Kind {\n        id:").slice(1).filter((k) => !k.includes("Pose::Standing") && !k.startsWith(" REMEMBER"))) {
    const act = /act: Act::Idle\("(\w+)"\)/.exec(kind);
    if (act) acts.push(act[1]);
  }
  assert.ok(acts.length >= 6);
  assert.deepEqual(acts.filter((a) => !seated.has(a)), []);
});

test("意思で踊っているあいだに本物の曲が鳴り始めたら、踊りをやめて曲に譲る", async () => {
  const w = make({ do: "dance" }, { say: false });
  await w.run(7);
  w.stage.music = true;
  await w.run(0.2);
  assert.deepEqual(w.log, ["dance", "endDance", "stopped:1"]);
  // ほかの動きは、曲が鳴り始めても続ける（体が、終わってから乗る）
  const idle = make({ do: "idle", with: "stretch" }, { say: false });
  await idle.run(5.8);
  idle.stage.music = true;
  await idle.run(0.2);
  assert.deepEqual(idle.log, ["idle:stretch"]);
});

test("口ずさみ終わったら知らせる。話しかけられた・曲が鳴り始めたら、やめる", async () => {
  const w = make({ do: "hum" }, { say: false });
  await w.run(8);
  assert.deepEqual(w.log, ["hum"]);
  w.stage.humming = false;
  await w.run(0.3);
  assert.deepEqual(w.log, ["hum", "done:1"]);
  for (const cut of [(m) => m.runner.stop(), (m) => (m.stage.music = true)]) {
    const m = make({ do: "hum" }, { say: false });
    await m.run(5.5);
    cut(m);
    await m.run(0.2);
    assert.deepEqual(m.log, ["hum", "endHum", "stopped:1"]);
  }
});
