// 動き A の途中で動き B を始めて、つなぎ目で体が飛んで見えるところを探す。すべての組み合わせを、止める時刻・体の向き・乱数を変えながら測りつづける。
// 使い方（app/ で）：
//   node scripts/links/fuzz.mjs --out <フォルダ> [--until 2026-12-13T23:59:00+09:00] [--threads 6] [--round 1] [--max <回数>]
// --write を付けると、最後に、つなぎ目の点を行動記録ファイル（src/behavior-record/switches.jsonl）に書く。
// --until を省くと 1 周だけ。1 周ごとに <フォルダ>/round-<番号>.json（その周）と total.json（これまでの合計。悪い順）を書く。
// 測るもの（1 コマは 1/60 秒）：
// - pop：関節の速さが、1 コマで変わった大きさ（cm。体の中心から見た位置で測る）
// - hips：腰の速さが、1 コマで変わった大きさ（cm）
// - yaw：体の向きの変わり方が、1 コマで変わった大きさ（ラジアン）
// - slide：床についている足が滑った長さ（cm。A から B に変わってから 1.2 秒間）
// - sink：足が床より下にもぐった深さ（cm）
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { Quaternion, Scene, Vector3 } from "three";
import { BUNDLE, bundle } from "./bundle.mjs";
import { readSwitches, writeSwitches } from "./record.mjs";
import { seeded } from "./sim.mjs";

const DT = 1 / 60;
/** これより大きいと、飛んで見えるとみなす */
const BAD = { pop: 5, hips: 2.5, yaw: 0.06, slide: 12, sink: 3 };
/** AI の点を出すときに、その測り方でどれだけ飛んだら点が半分になるか */
const PAIR_COST = { pop: 40, hips: 20, yaw: 0.6, slide: 50, sink: 20 };
/** つなぎ目とみなす長さ（秒） */
const JOINT = 1.2;

/** 座ってもできる待機の動き */
const SEATED = ["swing", "sitSwingBack", "kneeHug", "look", "yawn", "phone", "doze", "startle", "stretch", "handsBack"];
const STANDING = [
  "look", "shift", "yawn", "stretch", "neck", "toeTap", "scratch", "phone", "doze", "startle", "reachFront",
  "sigh", "deepBreath", "heelTap", "cough", "fingerPlay", "wallLean", "handsBack",
  "compare", "footTest", "palmWait", "findLine", "nodOff",
  "claspBehind", "gazeUp", "peekDown", "lookUpHigh", "crossLookUp",
];
const COMMANDS = {
  walkLeft: (a) => a.walkTo(a.x - 450),
  walkRight: (a) => a.walkTo(a.x + 450),
  strollRight: (a) => a.walkTo(a.x + 300, undefined, "free"),
  turn: (a) => { a.links.turn = { id: 1, by: 1.4, rate: 1.2 }; },
  pressNear: (a) => a.pressForAction(a.x + 90, a.groundY - 170, () => a.release(1), () => {}, 1),
  pressFarLeft: (a) => a.pressForAction(a.x - 500, a.groundY - 170, () => a.release(1), () => {}, 1),
  pressLow: (a) => a.pressForAction(a.x + 60, a.groundY - 12, () => a.release(1), () => {}, 1),
  pressHigh: (a) => a.pressForAction(a.x + 60, a.groundY - 420, () => a.release(1), () => {}, 1),
  pressCancel: (a, at) => { a.pressForAction(a.x + 300, a.groundY - 170, () => {}, () => {}, 2); at(0.7, () => a.cancelPress(2)); },

  scroll: (a) => a.scroll(true),
  jump: (a) => a.jump(),
  hop: (a) => a.hop(),
  moveUp: (a) => a.moveTo(a.x + 200, a.groundY - 250),
  crouch: (a) => a.crouch(),
  sit: (a) => a.sit(true),
  sitStand: (a, at) => { a.sit(true); at(2, () => a.sit(false)); },
  // つかんだ所から、ポインターを少しずつ持ち上げる（毎回いまの足もとから測ると、はじめに 150px 飛んでしまうことがある）
  grabDrop: (a, at) => { const x = a.x, y = a.groundY - 150; a.grab(x, y); for (let i = 1; i <= 30; i++) at(i * DT * 2, () => a.dragTo(x + 3 * i, y - 2 * i)); at(1.2, () => a.letGo()); },
  headphones: (a) => a.wearHeadphones(),
  panel: (a, at) => { a.panel(true); at(2, () => a.panel(false)); },
  talk: (a, at) => { a.talking = true; at(2, () => { a.talking = false; }); },
  thinking: (a, at) => { a.setState("thinking"); at(2.5, () => a.setState("idle")); },
  working: (a, at) => { a.setState("working"); at(2.5, () => a.setState("idle")); },
  done: (a) => a.setState("done"),
  trouble: (a, at) => { a.setState("trouble"); at(2.5, () => a.setState("idle")); },
  waiting: (a, at) => { a.setState("waiting"); at(2.5, () => a.setState("idle")); },
  reactSuccess: (a) => a.react("success"),
  reactFailure: (a) => a.react("failure"),
  notice: (a) => a.links.notice({ x: a.x - 700, y: 300 }),
  wake: (a) => a.wake(),
};
export const NAMES = [...Object.keys(COMMANDS), ...STANDING.map((n) => `idle:${n}`), ...SEATED.map((n) => `sit:${n}`)];

function begin(actor, name, at) {
  if (name.startsWith("idle:")) return void actor.playIdle(name.slice(5));
  if (name.startsWith("sit:")) {
    if (!actor.sitting) actor.sit(true);
    return void at(actor.seated ? 0 : 1.6, () => actor.playIdle(name.slice(4)));
  }
  COMMANDS[name](actor, at);
}

export function run(app, job) {
  const { Actor, createPlaceholderBody, PX_PER_METER } = app;
  const random = seeded(job.seed);
  const real = Math.random;
  Math.random = random;
  try {
    const stage = {
      width: 3000, height: 1000, floorY: 950, scene: new Scene(), clipInside() {},
      toWorld: (x, y) => new Vector3(x / PX_PER_METER, (1000 - y) / PX_PER_METER, 0),
    };
    const body = createPlaceholderBody();
    const actor = new Actor(stage, body, random);
    actor.x = 1500;
    actor.atHome = false;
    body.setFacing(job.facing);
    let t = 0;
    const timers = [];
    const at = (s, f) => timers.push({ t: t + s, f });
    const step = () => {
      for (let i = timers.length - 1; i >= 0; i--) if (timers[i].t <= t) timers.splice(i, 1)[0].f();
      actor.update(DT);
      t += DT;
    };
    for (let i = 0; i < 40; i++) step();
    // 目につくところだけを見る（頭・ひじ・手・ひざ・足）
    const bones = ["head", "leftLowerArm", "rightLowerArm", "leftHand", "rightHand", "leftLowerLeg", "rightLowerLeg", "leftFoot", "rightFoot"].map((n) => [n, body.rig.bones[n]]);
    const feet = [body.rig.bones.leftFoot, body.rig.bones.rightFoot];
    const pos = (o) => o.getWorldPosition(new Vector3());
    const rest = feet.map((f) => pos(f).y);
    let prev = null;
    const events = [];
    const peak = (kind, phase, v, what, names) => {
      if (v < BAD[kind]) return;
      const e = events.find((x) => x.kind === kind && x.phase === phase && x.what === what);
      if (!e) events.push({ kind, phase, v, what, t: t - 40 * DT, names });
      else if (v > e.v) Object.assign(e, { v, t: t - 40 * DT, names });
    };
    const names = () => actor.motionNames?.join("+") ?? "";
    let was = names();
    let slide = 0;
    const measure = (phase) => {
      const cur = { joints: bones.map(([, b]) => pos(b).sub(pos(body.rig.bones.hips))), hip: pos(body.rig.bones.hips), feet: feet.map(pos), yaw: 0 };
      const front = new Vector3(0, 0, 1).applyQuaternion(body.rig.bones.hips.getWorldQuaternion(new Quaternion()));
      // 腰の向き。倒れている・寝ているあいだは、向きが決まらないので測らない
      cur.yaw = Math.hypot(front.x, front.z) > 0.5 ? Math.atan2(front.x, front.z) : null;
      if (prev) {
        cur.step = cur.joints.map((p, i) => p.clone().sub(prev.joints[i]));
        cur.v = cur.hip.clone().sub(prev.hip);
        cur.w = cur.yaw === null || prev.yaw === null ? null : Math.atan2(Math.sin(cur.yaw - prev.yaw), Math.cos(cur.yaw - prev.yaw));
        if (prev.step) {
          const label = `${was}→${names()}`;
          cur.step.forEach((s, i) => peak("pop", phase, s.clone().sub(prev.step[i]).length() * 100, bones[i][0], label));
          peak("hips", phase, cur.v.clone().sub(prev.v).length() * 100, "hips", label);
          if (cur.w !== null && prev.w !== null) peak("yaw", phase, Math.abs(cur.w - prev.w), "yaw", label);
        }
        cur.feet.forEach((p, k) => {
          const low = actor.groundY >= stage.floorY - 1;
          if (low && phase === "joint" && Math.abs(p.y - rest[k]) < 0.004 && Math.abs(prev.feet[k].y - rest[k]) < 0.004) {
            const d = Math.hypot(p.x - prev.feet[k].x, p.z - prev.feet[k].z) * 100;
            if (d > 0.03) slide += d;
          }
          if (low && !actor.sitting && !actor.dragging) peak("sink", phase, (rest[k] - p.y) * 100, "foot", `${was}→${names()}`);
        });
      }
      job.trace?.({ t: t - 40 * DT, cur, actor, body, names: names() });
      prev = cur;
      was = names();
    };
    begin(actor, job.a, at);
    for (let i = 0; i < job.cut / DT; i++) {
      step();
      measure("a");
    }
    timers.length = 0;
    begin(actor, job.b, at);
    for (let i = 0; i < 4 / DT; i++) {
      step();
      measure(i * DT < JOINT ? "joint" : "b");
    }
    peak("slide", "joint", slide, "feet", "");
    body.dispose?.();
    return events;
  } finally {
    Math.random = real;
  }
}

if (!isMainThread && parentPort) {
  const app = await import(BUNDLE);
  parentPort.on("message", (batch) => parentPort.postMessage(batch.map((job) => {
    try {
      return { job, events: run(app, job) };
    } catch (e) {
      return { job, error: String(e?.stack ?? e).split("\n").slice(0, 3).join(" | ") };
    }
  })));
  parentPort.postMessage([]);
}

/** 行動記録ファイル（switches.jsonl）に、動き A → 動き B の点を書く。飛んで見えるところがなかった組は書かない。人の点は残す */
function writePairs(found) {
  const cost = {};
  for (const [key, { worst }] of Object.entries(found)) {
    const m = key.match(/^(\S+) \S+ (.*)$/);
    if (m[2].includes(" → ")) cost[m[2]] = (cost[m[2]] ?? 0) + worst / PAIR_COST[m[1]];
  }
  const human = Object.fromEntries(readSwitches().map((x) => [`${x.from} → ${x.to}`, x.human]));
  writeSwitches(NAMES.flatMap((from) => NAMES.map((to) => {
    const key = `${from} → ${to}`;
    return { from, to, ai: round2(1 / (1 + (cost[key] ?? 0))), human: human[key] ?? null };
  })).filter((x) => x.ai < 1 || x.human !== null));
}

const round2 = (x) => +x.toFixed(2);

async function main() {
  const args = process.argv.slice(2);
  const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const out = opt("--out", join("node_modules", ".nemu-links-fuzz"));
  const until = opt("--until") ? Date.parse(opt("--until")) : 0;
  const threads = Number(opt("--threads")) || availableParallelism();
  const max = Number(opt("--max")) || Infinity;
  mkdirSync(out, { recursive: true });
  await bundle();
  const totalFile = join(out, "total.json");
  const total = existsSync(totalFile) ? JSON.parse(readFileSync(totalFile, "utf8")) : { rounds: 0, sims: 0, errors: {}, found: {} };
  let no = Number(opt("--round")) || total.rounds + 1;
  do {
    const began = Date.now();
    const random = seeded(no * 7919);
    let jobs = NAMES.flatMap((a) => NAMES.map((b) => ({ a, b, cut: round2(0.15 + random() * random() * 6), facing: round2((random() * 2 - 1) * Math.PI), seed: Math.floor(random() * 1e9) })));
    if (max < jobs.length) jobs = jobs.sort(() => random() - 0.5).slice(0, max);
    const found = {};
    const errors = {};
    let next = 0;
    const take = ({ job, events, error }) => {
      const add = (bag, key, v, example) => {
        const x = (bag[key] ??= { n: 0, worst: 0 });
        x.n += 1;
        if (v >= x.worst) Object.assign(x, { worst: round2(v), example });
      };
      if (error) return [errors, total.errors].forEach((bag) => add(bag, error.slice(0, 160), 1, job));
      for (const e of events) {
        // 動きの中で飛ぶものは、その動きの名前だけでまとめる。つなぎ目で飛ぶものは、A と B の組でまとめる
        const key = `${e.kind} ${e.what} ${e.phase === "joint" ? `${job.a} → ${job.b}` : e.phase === "a" ? `(${job.a})` : `(${job.b})`}`;
        for (const bag of [found, total.found]) add(bag, key, e.v, { ...job, at: round2(e.t), names: e.names });
      }
    };
    await Promise.all(Array.from({ length: Math.min(threads, Math.ceil(jobs.length / 10)) }, () => new Promise((resolve, reject) => {
      const w = new Worker(new URL(import.meta.url));
      w.on("error", reject);
      w.on("message", (results) => {
        results.forEach(take);
        if (next >= jobs.length) return void w.terminate().then(resolve);
        w.postMessage(jobs.slice(next, (next += 10)));
      });
    })));
    total.rounds = no;
    total.sims += jobs.length;
    const sorted = (bag) => Object.fromEntries(Object.entries(bag).sort(([, a], [, b]) => b.n * b.worst - a.n * a.worst));
    total.found = sorted(total.found);
    writeFileSync(join(out, `round-${no}.json`), JSON.stringify({ round: no, sims: jobs.length, seconds: Math.round((Date.now() - began) / 1000), errors, found: Object.fromEntries(Object.entries(sorted(found)).slice(0, 300)) }, null, 1));
    writeFileSync(totalFile, JSON.stringify(total, null, 1));
    console.log(`${new Date().toISOString()} ${no} 周目：${jobs.length} 回、${Math.round((Date.now() - began) / 1000)} 秒、見つかった ${Object.keys(found).length}、失敗 ${Object.values(errors).reduce((s, x) => s + x.n, 0)}`);
    no += 1;
  } while (Date.now() < until);
  if (args.includes("--write")) writePairs(total.found);
}

if (isMainThread && process.argv[1]?.replaceAll("\\", "/").endsWith("scripts/links/fuzz.mjs")) await main();
