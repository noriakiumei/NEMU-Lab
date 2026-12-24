import assert from "node:assert/strict";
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
const { GrooveClock } = await vite.ssrLoadModule("/src/actor/groove.ts");
const { planBeatWalk } = await vite.ssrLoadModule("/src/actor/curves.ts");
const DT = 1 / 60;

/** 曲を流し続けて、コマごとの揺れを渡す。energy は時刻（秒）から決める */
function listen(seconds, { bpm = 120, confidence = 0.6, energy = () => 1 } = {}, each) {
  const c = new GrooveClock();
  let sent = 0;
  for (let t = 0; t < seconds; t += DT) {
    if (t - sent >= 0.1 || t === 0) {
      sent = t;
      c.setMusic({ playing: true, song: 1, bpm, phase: (t * bpm) / 60, confidence, energy: energy(t) });
    }
    each(t, c.update(DT, true), c);
  }
}
const size = (g) => (g ? Math.max(g.nod, g.bounce, g.sway, g.drift, g.twist, g.swing, g.march) : 0);

test("曲が流れているあいだは、途中で止まらない（10 分。乗り方が変わるところでも揺れ続ける）", () => {
  let still = 0;
  let longest = 0;
  listen(600, {}, (t, g) => {
    if (t < 6) return;
    still = size(g) < 0.2 ? still + DT : 0;
    longest = Math.max(longest, still);
  });
  assert.ok(longest < 0.5, `止まっていた長さ ${longest.toFixed(2)} 秒`);
});

test("曲が静かになっても、うなずきは続く（止まらない）。待機の動きにはゆずる", () => {
  let least = 1;
  let yielded = false;
  listen(240, { energy: (t) => (t > 30 ? 0.5 : 1) }, (t, g, c) => {
    if (t < 60) return;
    least = Math.min(least, g ? g.nod : 0);
    yielded ||= c.yields;
  });
  assert.ok(least > 0.1, `うなずきの小ささ ${least.toFixed(2)}`);
  assert.ok(yielded);
});

test("人の動きから取った乗り方（腰をひねる・両腕を振る・足踏み）も出る。1 度に出るのは 1 つ", () => {
  const seen = new Set();
  listen(1800, {}, (_t, g) => {
    if (!g) return;
    const on = ["twist", "swing", "march"].filter((k) => g[k] > 0.6);
    assert.ok(on.length <= 1);
    for (const k of on) seen.add(k);
  });
  assert.deepEqual([...seen].sort(), ["march", "swing", "twist"]);
});

test("拍が分からないときは、人の動きから取った乗り方をせず、横にゆったり揺れる", () => {
  listen(300, { bpm: 0, confidence: 0 }, (_t, g) => {
    if (g) assert.ok(g.twist + g.swing + g.march < 0.01);
  });
});

test("拍に合わせて進む：歩の区切りが、進み始めから 0.5・1.5… 拍に来て、歩数ちょうどで止まる", () => {
  const step = 12;
  const beat = 0.5;
  const plan = planBeatWalk(6, step, beat);
  assert.equal(plan.time, 7 * beat);
  assert.equal(plan.at(0), 0);
  assert.ok(Math.abs(plan.at(plan.time) - 6 * step) < 1e-9);
  for (let n = 1; n <= 5; n++) assert.ok(Math.abs(plan.at((n + 0.5) * beat) - n * step) < 1e-9);
  // 速さは急に変わらない（1 コマで、1 拍の速さの 1 割より大きくは変わらない）
  let v = 0;
  for (let t = DT; t <= plan.time; t += DT) {
    const now = (plan.at(t) - plan.at(t - DT)) / DT;
    assert.ok(Math.abs(now - v) < (step / beat) * 0.1);
    assert.ok(now >= -1e-9);
    v = now;
  }
});

/** 乗り方ごとの、出ていた長さの割合 */
function share(feel, seconds = 1800, bpm = 120) {
  const c = new GrooveClock();
  const sum = { drift: 0, human: 0, nod: 0 };
  let sent = -1;
  for (let t = 0; t < seconds; t += DT) {
    if (t - sent >= 0.1) {
      sent = t;
      c.setMusic({ playing: true, song: 1, bpm, phase: (t * bpm) / 60, confidence: 0.6, energy: 1, feel });
    }
    const g = c.update(DT, true);
    if (!g || t < 20) continue;
    sum.drift += g.drift > 0.4 ? 1 : 0;
    sum.human += g.twist + g.swing + g.march > 0.4 ? 1 : 0;
    sum.nod = Math.max(sum.nod, g.nod);
  }
  const all = (seconds - 20) / DT;
  return { drift: sum.drift / all, human: sum.human / all, nod: sum.nod };
}

test("雰囲気が分かっている曲では、合う乗り方が多くなる", () => {
  const usual = share(null, 7200);
  const gentle = share("gentle", 7200);
  const bouncy = share("bouncy", 7200);
  assert.ok(gentle.drift > usual.drift * 1.5, `ゆったり ${gentle.drift.toFixed(2)}・ふだん ${usual.drift.toFixed(2)}`);
  assert.ok(bouncy.human > usual.human * 1.2, `はねる ${bouncy.human.toFixed(2)}・ふだん ${usual.human.toFixed(2)}`);
  assert.ok(share("intense").nod <= 1.11, "激しくても、体の動ける大きさを越えない");
});

test("場面の雰囲気が変わったら、8 拍の区切りまでに乗り方を選び直す", () => {
  let changed = 0;
  for (let n = 0; n < 40; n++) {
    const c = new GrooveClock();
    let drifting = false;
    for (let t = 0, sent = -1; t < 60; t += DT) {
      if (t - sent >= 0.1) {
        sent = t;
        c.setMusic({ playing: true, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: 1, feel: t < 40 ? "intense" : "gentle" });
      }
      const g = c.update(DT, true);
      if (t > 40 && t < 48) drifting ||= g.drift > 0.4;
    }
    changed += drifting ? 1 : 0;
  }
  assert.ok(changed > 20, `40 回のうち ${changed} 回`);
});
