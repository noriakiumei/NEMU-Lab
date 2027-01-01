import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// どの場面でどの顔をするか（src/characters/face.ts）と、返事のことばから読む気持ち（src/characters/feelings.ts）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { FaceClock, FEELING_FACES, isLateNight } = await vite.ssrLoadModule("/src/characters/face.ts");
const { FEELING_RULES, FEELING_EMOTION, asFeeling, readFeelings } = await vite.ssrLoadModule("/src/characters/feelings.ts");

const DT = 1 / 60;
const still = {
  dt: DT, time: 1, stride: 0, moved: 0, lift: 0, hop: 0, floating: 0, floatLift: 0, held: 0, crouch: 0, jump: null, leap: null, low: null,
  tap: null, poke: null, typing: null, pocket: null, scroll: null, cue: null, look: null, emotion: "neutral", idle: null, pat: null,
  headBump: null, groove: null, sit: null, think: null, rest: 0, spin: 0,
};
/** seconds 秒動かして、最後の顔の名前を返す。each は毎フレームの様子（t は始めてからの秒） */
function run(clock, seconds, each) {
  let name = null;
  const seen = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    name = clock.update({ ...still, ...(typeof each === "function" ? each(i * DT) : each) }).face?.expression ?? null;
    if (seen[seen.length - 1] !== name) seen.push(name);
  }
  return { name, seen };
}
const feelings = (text, mood) => readFeelings(text, mood).map((line) => line.feeling);

test("ことばの決まりが、声の話し方（delivery.py）と同じ", () => {
  const python = readFileSync(new URL("../src-tauri/voice/delivery.py", import.meta.url), "utf8");
  const rules = python.slice(python.indexOf("RULES = ["), python.indexOf("RULES = [(feeling"));
  const theirs = [...rules.matchAll(/\("(\w+)", r"(.*)"\)/g)].map((m) => [m[1], m[2]]);
  assert.ok(theirs.length >= 10);
  assert.deepEqual(FEELING_RULES, theirs);
  const rust = readFileSync(new URL("../src-tauri/src/voice.rs", import.meta.url), "utf8");
  assert.equal(Number(rust.match(/SLEEPY: f32 = ([\d.]+)/)[1]), Number(python.match(/^SLEEPY = ([\d.]+)/m)[1]));
  const names = [...python.slice(python.indexOf("FEELINGS = {"), python.indexOf("# The first that fits")).matchAll(/^ {4}"(\w+)":/gm)].map((m) => m[1]);
  assert.deepEqual(Object.keys(FEELING_EMOTION).sort(), names.sort());
  assert.deepEqual(Object.keys(FEELING_FACES).sort(), names.sort());
});

test("返事の文ごとに気持ちが変わり、ふつうの話は笑いつづけない", () => {
  assert.deepEqual(feelings("明日は晴れだよ。洗濯物は外で平気そう"), ["neutral", "cheer"]);
  assert.deepEqual(feelings("えっ、ほんと？ やった、うれしい！"), ["surprise", "joy"]);
  assert.deepEqual(feelings("それは悲しいね。無理しないで。"), ["sad", "worry"]);
  assert.notEqual(FEELING_FACES.neutral.expression, "happy");
  // 同じ気持ちが続けば 1 つにまとめる
  assert.equal(readFeelings("明日は晴れだよ。あさっては雨だよ。").length, 1);
  assert.deepEqual(readFeelings(""), []);
  // 改行だけで区切った返事も、文ごとに読む
  assert.deepEqual(feelings("えへへ\nそれは悲しいね"), ["laugh", "neutral"]);
  // どの文の顔も、吹き出しが出ているあいだに見せる
  const short = readFeelings("えっ。うん。そうだね。やったね！", "neutral", 2.8);
  assert.equal(short.at(-1).feeling, "joy");
  assert.ok(Math.abs(short.reduce((sum, line) => sum + line.seconds, 0) - 2.8) < 1e-9);
  assert.ok(short.at(-1).seconds > 0.6);
});

test("1 つの返事で、明るい気持ちと沈んだ気持ちを行き来しない。ことばになければ、いまの気分のまま", () => {
  assert.deepEqual(feelings("悲しいね。やった！"), ["sad", "neutral"]);
  assert.deepEqual(feelings("明日は晴れだよ。", "sad"), ["sad"]);
  assert.deepEqual(feelings("やった！", "sad"), ["neutral"]);
  assert.equal(asFeeling("joy"), "joy");
  for (const unknown of ["toString", "平常", "", null, undefined]) assert.equal(asFeeling(unknown), null);
});

test("つかまれると驚き、離してもらえないとふくれる", () => {
  assert.deepEqual(run(new FaceClock(), 7, { held: 1 }).seen, ["surprised", null, "pout"]);
});

test("とくに強いことばの文だけ、大げさな顔をする。1 つの返事に 1 回まで、沈んだ話では出さない", () => {
  const bursts = (text, mood) => readFeelings(text, mood).map((line) => line.burst ?? null);
  assert.deepEqual(bursts("やったー！ 明日は晴れだよ。"), ["hyper", null]);
  assert.deepEqual(bursts("プリン、大好き。"), ["heart"]);
  assert.deepEqual(bursts("え……？"), ["blank"]);
  assert.deepEqual(bursts("やったー！ プリン、大好き！"), ["hyper", null]);
  for (const plain of ["うれしい！", "やったことあるよ！", "べつに、大好きじゃないけど。", "……。", "えっ、ほんと？"]) {
    assert.ok(bursts(plain).every((b) => b === null), plain);
  }
  assert.deepEqual(bursts("やったー！", "sad"), [null]);
  // 大げさな顔は、続く同じ気持ちの文まで伸びない
  assert.equal(readFeelings("最高！うれしいな。").length, 2);
});

test("大げさな顔は、話している気持ちの顔の代わりに出す。曲に乗っているあいだは出さない", () => {
  const show = (m) => run(new FaceClock(), 0.1, m).name;
  const joy = { feeling: "joy", emotion: "happy" };
  assert.deepEqual(["hyper", "heart", "blank"].map((burst) => show({ ...joy, burst })), ["hyper", "heart", "blank"]);
  const groove = { notice: 0, face: null, dance: null };
  assert.equal(show({ ...joy, burst: "hyper", groove }), "happy");
  const pat = { k: 1, t: 5, sway: 0, stroke: 0, ruffle: 0, melt: 0.5, mood: "melty", after: 0, hand: null };
  assert.equal(show({ pat }), "heart");
  assert.equal(show({ pat, groove }), "relaxed");
});

test("居眠りから、はっと起きたあと、少しだけぽかんとする", () => {
  const seen = run(new FaceClock(), 9, (t) => ({ sit: { alert: 0 }, idle: { act: "nodOff", t, time: 9.6, w: 1, side: 1 } })).seen;
  assert.deepEqual(seen, ["drowsy", null, "surprised", "blank", null]);
});

test("何度も回される・左右に振り回されると目が回り、しばらくすると戻る。ゆっくり 1 周では回らない", () => {
  const spun = new FaceClock();
  assert.ok(run(spun, 2, (t) => ({ spin: t * 9 })).seen.includes("dizzy"));
  assert.equal(run(spun, 4, { spin: 18 }).name, null);
  assert.ok(!run(new FaceClock(), 3, (t) => ({ spin: t * 2.1 })).seen.includes("dizzy"));
  assert.ok(run(new FaceClock(), 3, (t) => ({ held: 1, moved: Math.sin(t * 20) * 25 })).seen.includes("dizzy"));
  // 正面へ戻すときに 1 周分を数え直しても、回ったことにしない
  const clock = new FaceClock();
  run(clock, 0.1, { spin: 12 });
  assert.equal(run(clock, 0.1, { spin: 12 - 4 * Math.PI }).name, null);
});

test("背伸びして届かないと、力んでからふくれる", () => {
  const leap = (phase, k = 0.5, pop = 0) => ({ leap: { style: "stretch", phase, k, pop, height: 0.3 } });
  const clock = new FaceClock();
  assert.equal(run(clock, 0.1, leap("reach")).name, null);
  assert.equal(run(clock, 0.1, leap("tiptoe", 0.5, 1)).name, "squeeze");
  assert.equal(run(clock, 0.1, leap("giveup")).name, "pout");
  assert.equal(run(clock, 0.1, leap("land")).name, "relaxed");
});

test("一瞬の動きの顔は少し残り、話している気持ちは動きより先、撫でられる・ぶつけるはもっと先", () => {
  const clock = new FaceClock();
  assert.equal(run(clock, 0.05, { hop: 0.05 }).name, "happy");
  assert.equal(run(clock, 0.2, {}).name, "happy");
  assert.equal(run(clock, 0.6, {}).name, null);
  assert.equal(run(clock, 0.1, { held: 1, feeling: "sad", emotion: "sad" }).name, "sad");
  const pat = { k: 1, t: 1, sway: 0, stroke: 0, ruffle: 0, melt: 0, mood: "smile", after: 0, hand: null };
  assert.equal(run(clock, 0.1, { feeling: "sad", emotion: "sad", pat }).name, "happy");
  assert.equal(run(clock, 0.1, { pat, headBump: { flinch: 0, hold: 1, pain: 1 } }).name, "teary");
});

test("話のあとは気分が顔に残り、夜ふけは、ときどきまぶたが下がる。待機の動きの顔が先", () => {
  assert.equal(run(new FaceClock(), 0.1, { mood: "sad" }).name, "sad");
  assert.equal(run(new FaceClock(), 0.1, { mood: "surprise" }).name, null);
  const night = run(new FaceClock(), 60, (t) => ({ time: t, lateNight: true })).seen;
  assert.ok(night.includes("sleepy") && night.includes(null));
  assert.deepEqual(run(new FaceClock(), 60, (t) => ({ time: t })).seen, [null]);
  const yawn = { act: "yawn", t: 2, time: 4, w: 1, side: 1 };
  assert.equal(run(new FaceClock(), 0.1, { mood: "sad", idle: yawn }).name, "yawn");
  assert.deepEqual([22, 23, 0, 6, 7].map(isLateNight), [false, true, true, true, false]);
});

test("曲に乗っているあいだは、夜ふけでも、片耳を押さえても、待機の動きが重なっても、半目（ジト目）にしない", () => {
  const groove = { notice: 0, face: null };
  const half = ["relaxed", "sleepy", "drowsy"];
  const yawning = (t) => ({ act: "yawn", t: t % 6, time: 6, w: 1, side: 1 });
  for (const more of [() => ({ lateNight: true }), () => ({ mood: "drowsy" }), () => ({ headphones: { press: 1 } }), (t) => ({ idle: yawning(t) })]) {
    const { seen } = run(new FaceClock(), 60, (t) => ({ time: t, groove, ...more(t) }));
    assert.ok(!seen.some((name) => half.includes(name)), String(seen));
  }
  assert.equal(run(new FaceClock(), 0.1, { headphones: { press: 1 } }).name, "relaxed");
  assert.equal(run(new FaceClock(), 0.1, { groove, feeling: "drowsy" }).name, "sleepy");
});

test("踊りに表情が付いていれば、その拍の表情と口にする。話しているあいだは話す顔を先にし、抜けるときは、ふだんの顔へ戻す", () => {
  const faces = [{ at: 0, expression: "", mouth: { vowel: "i", level: 2 } }, { at: 4, expression: "laugh" }];
  const groove = (at, k = 1, more = {}) => ({ groove: { notice: 0, face: null, dance: { dance: { beats: 8, faces }, at, k, ...more } } });
  const show = (m) => new FaceClock().update({ ...still, ...m }).face;
  assert.deepEqual([show(groove(1)).expression, show(groove(1)).mouth], ["", { vowel: "i", level: 2 }]);
  assert.deepEqual([show(groove(5)).expression, show(groove(5)).mouth], ["laugh", undefined]);
  assert.equal(show({ ...groove(5), feeling: "sad" }).expression, "sad");
  assert.notEqual(show(groove(5, 0.4))?.expression, "laugh");
  assert.notEqual(show(groove(5, 1, { stay: true }))?.expression, "laugh");
  // 表情のない踊りは、これまでどおり目を輝かせる
  const plain = groove(5);
  delete plain.groove.dance.dance.faces;
  assert.equal(show(plain).expression, "sparkle");
});

test("声の調子に合わせる気持ちは、声にも顔にもある名前", () => {
  const feel = readFileSync(new URL("../src-tauri/src/hear/feel.rs", import.meta.url), "utf8");
  const names = [...feel.slice(feel.indexOf("fn answer"), feel.indexOf("/// ふだんの値からの離れ方")).matchAll(/=> "(\w+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 2);
  for (const name of names) {
    assert.equal(asFeeling(name), name);
    // 返事を待つあいだの顔が、ふだんと違う
    assert.ok(run(new FaceClock(), 1, { mood: name }).name);
  }
});
