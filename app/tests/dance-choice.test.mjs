import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { DanceChoice } = await vite.ssrLoadModule("/src/dance-choice.ts");

/** 体の代わり。曲・踊り・話しているかを、試験から決める */
function stand(over = {}) {
  const stage = {
    music: true, round: 1, songDance: true, dances: 3, song: null, doing: "stand", talking: false, dancingAlone: false, canStart: true,
    chooseSong(what) { stage.song = what; },
    alone() { if (stage.canStart) stage.dancingAlone = true; return stage.canStart; },
    endAlone() { stage.dancingAlone = false; },
    humWhy: null, humEnough: false, humming: false, own: null,
    hum(own) { stage.humming = true; stage.own = own; return true; },
    endHum() { stage.humming = false; },
    ...over,
  };
  return { stage, choice: new DanceChoice(stage) };
}
const pass = (choice, seconds) => { for (let t = 0; t < seconds; t += 0.1) choice.tick(0.1); };

test("踊ると決めても、返事を言い終えてから始める", () => {
  const { stage, choice } = stand();
  choice.spokenTo();
  assert.equal(choice.choose("dance"), "danceSong");
  pass(choice, 5);
  assert.equal(stage.song, null, "返事を待っている");
  choice.replied();
  stage.talking = true;
  pass(choice, 5);
  assert.equal(stage.song, null, "話している");
  stage.talking = false;
  pass(choice, 2);
  assert.equal(stage.song, "dance");
});

test("使う人の「やめて」は、決めたことにも、意思にも勝つ", () => {
  const { stage, choice } = stand();
  choice.choose("dance");
  assert.equal(choice.choose("stop"), "stopped");
  assert.equal(stage.song, "still", "待たずに止まる");
  pass(choice, 5);
  assert.equal(stage.song, "still", "待っていた踊りも始めない");
  assert.equal(choice.mayDance, false, "意思でも踊らない");
  pass(choice, 121 * 60);
  assert.equal(choice.mayDance, true);
  // 曲なしの踊りも止まる
  const alone = stand({ music: false, dancingAlone: true });
  alone.choice.choose("stop");
  assert.equal(alone.stage.dancingAlone, false);
  // やめたあとで、また頼まれて踊ると決めたら踊る
  choice.choose("dance");
  pass(choice, 2);
  assert.equal(stage.song, "dance");
});

test("断ったら、その曲では踊らずに乗る。止まっていれば止まったまま", () => {
  const { stage, choice } = stand();
  assert.equal(choice.choose("decline"), "declined");
  assert.equal(stage.song, "groove");
  choice.choose("stop");
  choice.choose("decline");
  assert.equal(stage.song, "still");
});

test("できないときは、理由が返る", () => {
  const { stage, choice } = stand({ songDance: false });
  assert.equal(choice.choose("dance"), "grooveInstead");
  assert.equal(stage.song, "groove");
  assert.equal(stand({ music: false }).choice.choose("groove"), "noMusic");
  assert.equal(stand({ music: false, dances: 0 }).choice.choose("dance"), "noDance");
  assert.equal(stand({ doing: "held" }).choice.choose("dance"), "held");
});

test("曲がなければ、覚えている踊りを踊る。待つあいだに曲が替わったら、踊らない", () => {
  const { stage, choice } = stand({ music: false });
  assert.equal(choice.choose("dance"), "danceAlone");
  pass(choice, 2);
  assert.equal(stage.dancingAlone, true);
  const changed = stand();
  changed.choice.choose("dance");
  changed.stage.round = 2;
  pass(changed.choice, 2);
  assert.equal(changed.stage.song, null);
  // 始められないままなら、あきらめる
  const stuck = stand({ music: false, canStart: false });
  stuck.choice.choose("dance");
  pass(stuck.choice, 25);
  stuck.stage.canStart = true;
  pass(stuck.choice, 5);
  assert.equal(stuck.stage.dancingAlone, false);
});

test("返事が来なければ、あとから急に踊り出さない", () => {
  const { stage, choice } = stand();
  choice.spokenTo();
  choice.choose("dance");
  pass(choice, 181);
  choice.replied();
  pass(choice, 5);
  assert.equal(stage.song, null);
});

test("返事を止めた・失敗したら、次の話のあとで踊り出さない。通話が始まったら、途中でもやめる", () => {
  const { stage, choice } = stand();
  choice.spokenTo();
  choice.choose("dance");
  assert.equal(choice.now().pending, true);
  choice.settle(false);
  choice.spokenTo();
  choice.replied();
  pass(choice, 5);
  assert.equal(stage.song, null);
  choice.choose("dance");
  pass(choice, 2);
  assert.equal(stage.song, "dance");
  choice.settle(true);
  assert.equal(stage.song, "groove");
  const alone = stand({ music: false, dancingAlone: true });
  alone.choice.settle(true);
  assert.equal(alone.stage.dancingAlone, false);
});

test("口ずさむのも、返事を言い終えてから。「やめて」と通話で止まり、できないときは理由が返る", () => {
  const { stage, choice } = stand({ music: false });
  choice.spokenTo();
  assert.equal(choice.choose("hum"), "hum");
  pass(choice, 3);
  assert.equal(stage.humming, false);
  choice.replied();
  pass(choice, 2);
  assert.equal(stage.humming, true);
  choice.choose("stop");
  assert.equal(stage.humming, false);
  stage.humming = true;
  choice.settle(true);
  assert.equal(stage.humming, false);
  assert.equal(stand({ humWhy: "humOff" }).choice.choose("hum"), "humOff");
  // 頼まれずに口ずさむのは、1 日の数まで。頼まれたら、そのあとでもできる
  const enough = stand({ music: false, humEnough: true });
  assert.equal(enough.choice.choose("hum", true), "humEnough");
  assert.equal(enough.choice.choose("hum"), "hum");
  pass(enough.choice, 2);
  assert.equal(enough.stage.own, false);
  const own = stand({ music: false });
  own.choice.choose("hum", true);
  pass(own.choice, 2);
  assert.equal(own.stage.own, true);
  // 踊ると決め直したら、口ずさまない
  choice.choose("hum");
  choice.choose("dance");
  pass(choice, 2);
  assert.deepEqual([stage.humming, stage.dancingAlone], [false, true]);
});

test("話しかけられて止まっても、していたことを伝える", () => {
  const { stage, choice } = stand({ doing: "dance" });
  assert.deepEqual(choice.now(), { doing: "dance", paused: false, music: true, round: 1, songDance: true, dances: 3, canHum: true, choice: null, pending: false });
  choice.spokenTo();
  stage.doing = "stand";
  assert.equal(choice.now().doing, "dance");
  assert.equal(choice.now().paused, true);
  choice.replied();
  assert.equal(choice.now().doing, "stand");
});

test("頭脳の側（body.rs）と、ことばの一覧がそろっている", () => {
  const rust = readFileSync(new URL("../src-tauri/src/will/body.rs", import.meta.url), "utf8");
  const ts = readFileSync(new URL("../src/dance-choice.ts", import.meta.url), "utf8");
  for (const [ours, theirs] of [["DanceWhat", "What"], ["DanceAnswer", "Answer"], ["Doing", "Doing"]]) {
    const words = [...ts.match(new RegExp(`export type ${ours} = (.+);`))[1].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    const names = [...rust.match(new RegExp(`pub enum ${theirs} \\{([^}]+)\\}`))[1].matchAll(/^ +([A-Z]\w+),$/gm)].map((m) => m[1][0].toLowerCase() + m[1].slice(1));
    assert.ok(words.length > 3);
    assert.deepEqual(names, words);
  }
});
