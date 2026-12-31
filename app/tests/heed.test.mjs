import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Scene, Vector3 } from "three";
import { createServer } from "vite";

// 気づいて選んだ反応の、体の側（src/heed.ts、決定 098）。何を選ぶかは Rust の試験（will/heed_tests.rs）で確かめる
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { Heeder, HeedEars, HeedWork, HOURS } = await vite.ssrLoadModule("/src/heed.ts");
const { GrooveClock } = await vite.ssrLoadModule("/src/actor/groove.ts");
const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");
const { interruptForCommand } = await vite.ssrLoadModule("/src/command-interruptions.ts");

const answer = (react, over = {}) => ({ react, words: null, again: 100, ...over });
/** 体と、選ぶところ（answers を順に返す。なくなったら最後のもの）の代わり */
function stand(answers, over = {}) {
  const asked = [];
  const did = [];
  const missed = [];
  const stage = {
    ready: true, free: true, typing: false, before: [], rides: null,
    decides: (what) => !stage.before.includes(what),
    ride: (how) => (stage.rides = how),
    look: (head) => did.push(head ? "glance" : "eyes"),
    nod: () => !!did.push("nod"),
    act: (act) => did.push(act),
    face: (emotion) => did.push(emotion),
    say: (words) => did.push(words),
    leave: () => did.push("leave"),
    halt: () => did.push("halt"),
    missed: (answer) => missed.push(answer.id),
    ...over,
  };
  const heed = new Heeder(async (seen) => {
    asked.push(seen);
    return answers.length > 1 ? answers.shift() : answers[0];
  }, stage, () => 0.5);
  return { heed, stage, asked, did, missed };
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
  heed.end("call");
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

test("「やめて」で反応も、曲に乗るのも止まり、しばらく聞かない", async () => {
  const { heed, stage, asked, did } = stand([answer("groove", { again: 5 })]);
  heed.begin("music");
  await pass(heed, 1);
  heed.stop();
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
  later.heed.stop();
  await pass(later.heed, 30);
  assert.deepEqual(later.did, ["halt"]);
});

test("止めたあとに届いた答えは、使わない", async () => {
  let reply;
  const { stage, did } = stand([]);
  const heed = new Heeder(() => new Promise((done) => (reply = done)), stage);
  heed.begin("music");
  heed.tick(0.1);
  heed.stop();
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

test("聞こえた声には、黙ってうなずくだけ（決定 100）", async () => {
  const { heed, did, asked } = stand([answer("nod")]);
  heed.once("voice", 4);
  await pass(heed, 2);
  assert.deepEqual([asked[0].what, did], ["voice", ["nod"]]);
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

test("通話が始まったら、すぐ小さくして、選び直す", async () => {
  const { heed, stage, asked } = stand([answer("groove"), answer("faint")]);
  heed.begin("music");
  await pass(heed, 2);
  assert.equal(stage.rides, "full");
  heed.begin("call");
  heed.tick(0.1);
  assert.equal(stage.rides, "faint");
  await pass(heed, 3);
  assert.deepEqual(asked.map((a) => a.what).sort(), ["call", "music", "music"]);
});

/** 曲と通話の知らせを渡して、Heeder に伝わったことを残す */
function ears() {
  const log = [];
  const to = (name) => (what) => log.push(`${name} ${what}`);
  const all = new HeedEars({ begin: to("begin"), change: () => {}, end: to("end") });
  return { all, log, song: (song, round, playing = true) => all.music({ playing, song, round, feel: null }) };
}

test("曲の替わり目は、曲名が遅れて届いても、1 回だけ気づく", () => {
  const { log, song } = ears();
  song(1, 1);
  song(1, 1);
  assert.deepEqual(log, ["begin music"]);
  // 無音のあと、先に song、あとから round が変わる
  song(2, 1);
  song(2, 2);
  song(2, 2);
  assert.deepEqual(log, ["begin music", "begin music"]);
  // 1 曲リピートで頭に戻る（round だけ変わる）
  song(2, 3);
  assert.equal(log.length, 3);
  song(2, 3, false);
  song(2, 3, false);
  song(3, 3);
  assert.deepEqual(log.slice(3), ["end music", "begin music"], "止めて戻したときも、また気づく");
});

test("設定やキャラが変わっても、通話の状態がずれたままにならない", () => {
  const { all, log } = ears();
  all.call(true);
  all.call(true);
  all.again("call");
  all.call(false); // 次に見る前に、通話が終わった
  assert.deepEqual(log, ["begin call", "end call"]);
  all.call(true);
  assert.equal(log.at(-1), "begin call");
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

test("曲に決めた踊りの知らせが遅れて届いたら、待機の動きを起こして、踊る", () => {
  const clock = new GrooveClock();
  clock.setDances([DANCE]);
  clock.ride = "still";
  play(clock, 5);
  assert.equal(clock.starts ?? 0, 0);
  play(clock, 20, { dance: "d" });
  assert.equal(clock.starts, 1);
  assert.equal(clock.inDance, true);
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

test("「やめて」で、自分からの歩きは止まり、指示された歩きは続く", () => {
  const walker = (pace) => {
    const stage = { width: 1200, height: 900, floorY: 850, scene: new Scene(), clipInside() {}, toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0) };
    const actor = new Actor(stage, createPlaceholderBody());
    actor.update(DT);
    actor.placeAt(200);
    actor.walkTo(1000, undefined, pace);
    for (let t = 0; t < 1; t += DT) actor.update(DT);
    actor.halt();
    const at = actor.x;
    for (let t = 0; t < 1; t += DT) actor.update(DT);
    return Math.abs(actor.x - at);
  };
  assert.ok(walker("free") < 1);
  assert.ok(walker("instructed") > 20);
});

const sound = (what, over = {}) => ({ what, sure: "clear", from: "pc", seconds: 6, going: true, cues: { sudden: false }, ...over });

test("まわりの音は、「はっきり」した PC の話し声・ほかの音だけに気づく。短く入れかわっても 1 件", () => {
  let now = 0;
  const said = [];
  const ears = new HeedEars({ begin: (what) => said.push(`+${what}`), end: (what) => said.push(`-${what}`), change() {} }, () => now);
  ears.sounds([sound("talk", { sure: "maybe" })]);
  ears.sounds([sound("unknown", { sure: "unknown" })]);
  ears.sounds([sound("someone", { from: "mic" }), sound("talk", { from: "mic" })]);
  ears.sounds([sound("music")]);
  assert.deepEqual(said, []);
  assert.ok(ears.sounding);
  ears.sounds([sound("talk")]);
  now = 20;
  ears.sounds([sound("music"), sound("talk", { going: false })]);
  now = 40;
  ears.sounds([sound("talk")]);
  assert.deepEqual(said, ["+talk", "-talk"], "続きとみて、気づき直さない");
  now = 60;
  ears.sounds([]);
  assert.ok(!ears.sounding);
  now = 200;
  ears.sounds([sound("talk")]);
  assert.equal(said.at(-1), "+talk");
  ears.again("call");
  assert.deepEqual(said.slice(-2), ["-talk", "+talk"], "設定を戻したら、いま鳴っているものに気づく");
});

test("10 分使っていなければ戻ってきたとみる。動画を見ている・打ち続けているあいだは、離れていない", () => {
  const said = [];
  let sounding = false;
  const work = new HeedWork({ once: (what) => said.push(what) }, () => sounding);
  const wait = (from, to) => { for (let t = from; t <= to; t += 1) work.tick(t, 10); };
  work.use(0);
  wait(0, 590);
  work.use(590);
  assert.deepEqual(said, []);
  wait(590, 1300);
  work.use(1300);
  work.use(1301);
  assert.deepEqual(said, ["back"]);
  sounding = true;
  wait(1301, 3000);
  sounding = false;
  work.use(3001);
  assert.deepEqual(said, ["back"], "動画を見ていた");
  work.type(true, 3010);
  wait(3010, 4000);
  work.type(false, 4000);
  assert.deepEqual(said, ["back"], "打ち続けていた");
  wait(4000, 4040);
  assert.deepEqual(said, ["back", "typed"]);
});

test("短く打っただけ・少し手を止めただけでは、打ち終えたことにしない", () => {
  const said = [];
  const work = new HeedWork({ once: (what) => said.push(what) }, () => false);
  const wait = (from, to) => { for (let t = from; t <= to; t += 1) work.tick(t, 10); };
  work.type(true, 0);
  work.type(false, 60);
  wait(60, 100);
  for (let t = 200; t < 500; t += 40) {
    work.type(true, t);
    work.type(false, t + 20);
    wait(t + 20, t + 39);
  }
  assert.deepEqual(said, []);
  wait(500, 540);
  assert.deepEqual(said, ["typed"]);
});

test("離れているあいだ・スリープのあとは、時刻にもウィンドウにも気づかない。題名が変わり続けても、間をあける", () => {
  const said = [];
  const work = new HeedWork({ once: (what) => said.push(what) }, () => false);
  for (let t = 0; t <= 300; t++) {
    work.tick(t, 10);
    work.opened(t, () => {});
  }
  assert.equal(said.length, 6);
  said.length = 0;
  for (let t = 301; t <= 1000; t++) work.tick(t, 11);
  work.tick(1001, 12);
  work.opened(1001, () => {});
  assert.deepEqual(said, []);
  work.use(1002);
  work.tick(20000, 15);
  assert.deepEqual(said, ["back"]);
});

test("区切りの時刻に、1 回だけ気づく。開いた時刻には気づかない", () => {
  const said = [];
  const work = new HeedWork({ once: (what) => said.push(what) }, () => false);
  for (const hour of [12, 12, 13, 14, 15, 15, 16, 17, 18, 23, 0, 0, 1]) work.tick(0, hour);
  assert.deepEqual(said, ["hour", "hour", "hour"]);
  assert.deepEqual(HOURS, [0, 12, 15, 18]);
});

test("1 回だけのことは、空くのを待って 1 回だけ選ぶ。空かなければやめる。前のままなら、前の反応", async () => {
  const { heed, stage, asked, did } = stand([answer("usual"), answer("glance")]);
  const usual = () => did.push("window");
  heed.once("window", 8, usual);
  await pass(heed, 200);
  assert.deepEqual([asked.length, did], [1, ["window"]]);
  heed.once("window", 8, usual);
  await pass(heed, 200);
  assert.deepEqual(did, ["window", "glance"]);
  stage.ready = false;
  heed.once("window", 8, usual);
  await pass(heed, 10);
  stage.ready = true;
  await pass(heed, 10);
  assert.equal(asked.length, 2);
  heed.once("back", 20);
  heed.stop();
  await pass(heed, 100);
  assert.equal(asked.length, 2, "やめてと言われたら、返さない");
  stage.before = ["window", "back"];
  heed.once("window", 8, usual);
  heed.once("back", 20);
  await pass(heed, 5);
  assert.deepEqual([asked.length, did.at(-1)], [2, "window"]);
  const lost = stand([null]);
  lost.heed.once("window", 8, () => lost.did.push("window"));
  await pass(lost.heed, 30);
  assert.deepEqual(lost.did, ["window"], "選べなければ、前の反応");
});

test("設定を「ネムが決める」に戻したら、いま鳴っている話し声に気づく", async () => {
  const { heed, stage, asked } = stand([answer("glance")]);
  const ears = new HeedEars(heed);
  stage.before = ["talk"];
  ears.sounds([sound("talk")]);
  await pass(heed, 3);
  assert.equal(asked.length, 0);
  stage.before = [];
  ears.again("call");
  await pass(heed, 3);
  assert.equal(asked[0].what, "talk");
});

test("知らせは、忙しくてもすぐ選ぶ。選べなければ、いつもの反応", async () => {
  const { heed, stage, did } = stand([answer("glance"), answer("usual"), null]);
  stage.ready = false;
  const hop = () => did.push("hop");
  await heed.news("task", hop);
  assert.deepEqual(did, ["glance"]);
  await heed.news("task", hop);
  await heed.news("task", hop);
  stage.before = ["task"];
  await heed.news("task", hop);
  assert.deepEqual(did, ["glance", "hop", "hop", "hop"]);
  stage.before = [];
  stage.typing = true;
  await heed.news("task", hop);
  assert.equal(did.at(-1), "glance", "打っているあいだは、選べなくても跳ねない");
  stage.typing = false;
  const waiting = heed.news("task", hop);
  heed.stop();
  await waiting;
  assert.equal(did.filter((d) => d === "hop").length, 3, "待っているあいだに止められたら、動かない");
});

test("選んだのに見せられなかった反応は、そう知らせる", async () => {
  const shown = stand([answer("glance", { id: 1 })]);
  shown.heed.once("window", 30);
  await pass(shown.heed, 1);
  assert.deepEqual([shown.did, shown.missed], [["glance"], []]);

  // 体が、ほかのことをしていた
  const busy = stand([answer("tilt", { id: 2 })], { free: false });
  busy.heed.once("window", 30);
  await pass(busy.heed, 1);
  assert.deepEqual([busy.did, busy.missed], [[], [2]]);

  // 選んでいるあいだに「やめて」と言われた
  const hushed = stand([answer("glance", { id: 3 })]);
  hushed.heed.once("window", 30);
  hushed.heed.tick(0.5);
  hushed.heed.stop();
  await pass(hushed.heed, 1);
  assert.deepEqual(hushed.missed, [3]);
});
