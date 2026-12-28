import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 気づいて選んだ反応の、体の側（src/heed.ts、決定 094）。何を選ぶかは Rust の試験（will/heed_tests.rs）で確かめる
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { Heeder } = await vite.ssrLoadModule("/src/heed.ts");
const { GrooveClock } = await vite.ssrLoadModule("/src/actor/groove.ts");
const { interruptForCommand } = await vite.ssrLoadModule("/src/command-interruptions.ts");

const answer = (react, over = {}) => ({ react, words: null, again: 100, ...over });
/** 体と、選ぶところ（answers を順に返す。なくなったら最後のもの）の代わり */
function stand(answers, over = {}) {
  const asked = [];
  const did = [];
  const stage = {
    ready: true, free: true, typing: false, before: [], rides: null,
    decides: (what) => !stage.before.includes(what),
    ride: (how) => (stage.rides = how),
    look: (head) => did.push(head ? "glance" : "eyes"),
    act: (act) => did.push(act),
    face: (emotion) => did.push(emotion),
    say: (words) => did.push(words),
    leave: () => did.push("leave"),
    halt: () => did.push("halt"),
    ...over,
  };
  const heed = new Heeder(async (seen) => {
    asked.push(seen);
    return answers.length > 1 ? answers.shift() : answers[0];
  }, stage, () => 0.5);
  return { heed, stage, asked, did };
}
async function pass(heed, seconds) {
  for (let t = 0; t < seconds; t += 0.5) {
    heed.tick(0.5);
    await new Promise(setImmediate);
  }
}

test("曲は、選ぶまで乗らず、選んだとおりに乗る。続いているあいだは 1 件", async () => {
  const { heed, stage, asked } = stand([answer("ignore"), answer("groove")]);
  heed.begin("music", { calm: false });
  assert.equal(stage.rides, "still");
  await pass(heed, 50);
  assert.equal(asked.length, 1);
  assert.equal(stage.rides, "still");
  await pass(heed, 60);
  assert.equal(asked.length, 2, "続いていれば、選び直す");
  assert.equal(asked[1].now, "ignore");
  assert.equal(stage.rides, "full");
  heed.end("music");
  await pass(heed, 200);
  assert.equal(asked.length, 2, "終わったら聞かない");
});

test("打っているあいだは、新しい反応を始めない。前からのノリは、小さく続ける", async () => {
  const { heed, stage, asked } = stand([answer("groove")]);
  heed.begin("music");
  await pass(heed, 2);
  assert.equal(stage.rides, "full");
  Object.assign(stage, { typing: true, ready: false });
  await pass(heed, 1);
  assert.equal(stage.rides, "faint");
  heed.begin("music");
  assert.equal(stage.rides, "faint", "曲が替わっても、小さいまま");
  heed.begin("call");
  await pass(heed, 300);
  assert.equal(asked.length, 1, "何も聞かない");
  Object.assign(stage, { typing: false, ready: true });
  await pass(heed, 2);
  assert.equal(stage.rides, "full");
  // 乗っていないときに打ち始めて、曲が鳴り始めても、乗らない
  const other = stand([answer("groove")], { typing: true, ready: false });
  other.heed.begin("music");
  await pass(other.heed, 60);
  assert.equal(other.stage.rides, "still");
});

test("聞いているあいだに打ち始めたら、見せずに、空いてから聞き直す", async () => {
  let reply;
  const { stage, did } = stand([]);
  const heed = new Heeder(() => new Promise((done) => (reply = done)), stage, () => 0.5);
  heed.begin("other");
  heed.tick(0.1);
  stage.ready = false;
  reply(answer("glance"));
  await new Promise(setImmediate);
  assert.deepEqual(did, []);
  stage.ready = true;
  heed.tick(0.1);
  reply(answer("glance"));
  await new Promise(setImmediate);
  assert.deepEqual(did, ["glance"]);
});

test("「前のまま」の種類は、聞かずに、必ず乗る動きへ戻す", async () => {
  const { heed, stage, asked } = stand([answer("ignore")]);
  heed.begin("music");
  await pass(heed, 1);
  assert.equal(stage.rides, "still");
  stage.before = ["music", "call"];
  heed.settings();
  assert.equal(stage.rides, null);
  heed.begin("music");
  heed.begin("call");
  await pass(heed, 200);
  assert.equal(stage.rides, null);
  assert.equal(asked.length, 1);
});

test("「やめて」で反応が止まり、しばらく聞かない。「静かに」は、曲に乗るのもやめる", async () => {
  const { heed, stage, asked, did } = stand([answer("groove", { again: 5 })]);
  heed.begin("music");
  await pass(heed, 1);
  heed.stop(true);
  assert.equal(stage.rides, "still");
  assert.deepEqual(did, ["halt"]);
  await pass(heed, 55);
  assert.equal(asked.length, 1);
  await pass(heed, 6);
  assert.equal(asked.length, 2);
  // 知らんぷりの途中でも、あとで見ない
  const later = stand([answer("later")]);
  later.heed.begin("other");
  await pass(later.heed, 2);
  later.heed.stop(false);
  await pass(later.heed, 30);
  assert.deepEqual(later.did, ["halt"]);
});

test("止めたあとに届いた答えは、使わない", async () => {
  let reply;
  const { stage, did } = stand([]);
  const heed = new Heeder(() => new Promise((done) => (reply = done)), stage);
  heed.begin("music");
  heed.tick(0.1);
  heed.stop(false);
  reply(answer("groove"));
  await new Promise(setImmediate);
  assert.equal(stage.rides, "still");
  assert.deepEqual(did, ["halt"]);
});

test("知らんぷりは、少したってから、ちらっと見る。体がふさがっていれば、待機の動きはしない", async () => {
  const { heed, did } = stand([answer("later")]);
  heed.begin("other");
  await pass(heed, 5);
  assert.deepEqual(did, []);
  await pass(heed, 10);
  assert.deepEqual(did, ["glance"]);
  const busy = stand([answer("listen")], { free: false });
  busy.heed.begin("music");
  await pass(busy.heed, 2);
  assert.deepEqual(busy.did, []);
});

test("選べなかったら、曲は前のままに乗る", async () => {
  const { heed, stage } = stand([null]);
  heed.begin("music");
  await pass(heed, 1);
  assert.equal(stage.rides, null);
});

test("「やめて」の知らせは、作業の動きを止めない", () => {
  const calls = [];
  const stop = () => calls.push(1);
  interruptForCommand({ type: "hush", quiet: true }, { stopScript: stop, nemu: { wake: stop }, stroll: { cancel: stop }, will: { stop } });
  assert.deepEqual(calls, []);
});

// ---- 曲に乗る強さ（actor/groove.ts の ride） ----
const DT = 1 / 30;
const DANCE = { id: "d", name: "d", bpm: 120, beats: 32, songs: [] };
/** 曲を流して、いちばん大きく動いた量と、乗りはじめの知らせの数を返す */
function play(clock, seconds, music = {}) {
  let most = 0;
  let bounce = 0;
  clock.onSongStart = () => (clock.starts = (clock.starts ?? 0) + 1);
  for (let t = 0; t < seconds; t += DT) {
    clock.clockT = (clock.clockT ?? 0) + DT;
    clock.setMusic({ playing: true, song: 1, round: 1, bpm: 120, phase: (clock.clockT * 2) % 1, confidence: 0.8, energy: 1, ...music });
    const g = clock.update(DT, true);
    if (!g) continue;
    most = Math.max(most, g.nod, g.bounce, g.sway, g.drift, g.twist, g.swing, g.march, g.clap, g.jump, g.rock, g.lull, g.snap, g.akimbo, g.heart, g.dance ? 1 : 0);
    bounce = Math.max(bounce, g.sway, g.drift, g.twist, g.swing, g.march, g.clap, g.jump, g.rock);
  }
  return { most, bounce };
}

test("乗らないと選んだ曲では、少しも動かず、待機の動きも起こさない。途中で乗ると選べば、気づいてから乗る", () => {
  const clock = new GrooveClock();
  clock.ride = "still";
  assert.equal(play(clock, 40).most, 0);
  assert.equal(clock.starts ?? 0, 0);
  assert.equal(clock.wants || clock.yields || clock.moving, false, "歩く・待機の動きをしてよい");
  clock.ride = "full";
  assert.ok(play(clock, 15).most > 0.3);
  assert.equal(clock.starts, 1);
});

test("小さく乗るときは、うなずくだけ", () => {
  const clock = new GrooveClock();
  clock.ride = "faint";
  const { most, bounce } = play(clock, 60);
  assert.ok(most > 0.1 && most < 0.75, `${most}`);
  assert.ok(bounce < 0.01, `${bounce}`);
});

test("会話の中で決めたこと・曲に決めた踊りは、気づいて選んだことに勝つ", () => {
  const talked = new GrooveClock();
  talked.ride = "still";
  talked.choice = "groove";
  assert.ok(play(talked, 15).most > 0.3);
  const danced = new GrooveClock();
  danced.setDances([DANCE]);
  danced.ride = "still";
  play(danced, 20, { dance: "d" });
  assert.equal(danced.inDance, true);
  // 会話で「やめて」なら、大きく乗ると選んでいても、乗らない
  const stopped = new GrooveClock();
  stopped.ride = "full";
  stopped.choice = "still";
  play(stopped, 3);
  assert.equal(stopped.wants, false);
});
