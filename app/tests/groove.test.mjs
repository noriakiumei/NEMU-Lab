import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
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
const { GrooveClock, MIXES, MIXES_BPM, MIXES_SECONDS, choices } = await vite.ssrLoadModule("/src/actor/groove.ts");
const { PARTS, part: cut } = await vite.ssrLoadModule("/src/actor/groove-parts.ts");
/** 踊りから切り出した乗り方の見本（いまの PARTS は空なので、しくみはこれで確かめる） */
const PART = cut("watched-palms", "見本", 0, 2, 1, 1, ["bouncy"]);
const { HeadphoneClock } = await vite.ssrLoadModule("/src/actor/headphones.ts");
const { StrollDirector } = await vite.ssrLoadModule("/src/stroll.ts");
const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { soleOf } = await vite.ssrLoadModule("/src/characters/motion.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");
const DT = 1 / 60;
const { random } = Math;
afterEach(() => { Math.random = random; });
/** 乱数の種を決めて、毎回同じ結果にする（その試験が終わるまで） */
function seedRandom(seed) {
  Math.random = () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}
/** 1 度に 1 つだけ出る乗り方（人の動きから取ったものと、手で作ったもの） */
const KINDS = ["twist", "swing", "march", "clap", "jump", "rock", "lull", "snap", "akimbo", "heart"];
/** 乗り方の名前（踊りから切り出した乗り方は、踊りの名前） */
const nameOf = (kind) => kind.dance?.name ?? kind.name ?? kind;

/** 曲の大きさ loud（時刻 → 0〜1）から、Rust が送ってくる energy（ここ十数秒の平均の何倍か。beat.rs）を作る */
function heardAs(loud) {
  let slow = 0;
  let fast = 0;
  let last = 0;
  return (t) => {
    for (; last <= t; last += 0.01) {
      fast += (loud(last) - fast) * (0.01 / 0.4);
      slow += (loud(last) - slow) * (0.01 / 12);
    }
    return slow < 1e-4 ? 0 : Math.min(3, fast / slow);
  };
}
/** J-POP のような曲：前奏 → A メロ（静か）→ B メロ → サビ → 間奏 → A メロ → B メロ → サビ（長い） */
const SONG = [[0, 0.5], [15, 0.36], [40, 0.5], [60, 0.68], [90, 0.5], [100, 0.36], [125, 0.5], [145, 0.68], [205, 0.36]];
const songLoud = (t) => SONG.findLast(([from]) => t >= from)[1] * (1 + 0.04 * Math.sin(t * 5.1));

/** 曲を流し続けて、コマごとの揺れを渡す。energy は時刻（秒）から決める */
function listen(seconds, { bpm = 120, confidence = 0.6, energy = () => 1, feel = null, near = null, wide = () => null, claps = () => null, left = () => null, song = () => 1, plan = () => null } = {}, each) {
  const c = new GrooveClock();
  let sent = 0;
  for (let t = 0; t < seconds; t += DT) {
    if (t - sent >= 0.1 || t === 0) {
      sent = t;
      c.setMusic({ playing: true, song: song(t), bpm, phase: (t * bpm) / 60, confidence, energy: energy(t), feel, near, wide: wide(t), claps: claps(t), left: left(t), plan: plan(t) });
    }
    each(t, c.update(DT, true), c);
  }
}
const size = (g) => (g ? Math.max(g.nod, g.bounce, g.sway, g.drift, ...KINDS.map((k) => g[k]), g.dance?.k ?? 0) : 0);

test("テンションのどの高さにも、合う乗り方がある（どの雰囲気でも 2 つ以上、雰囲気が分からなければ 3 つ以上）", () => {
  const thin = [];
  // サビのほかは 20〜66、サビは 80・88・96
  const heights = [20, 25, 30, 35, 40, 45, 50, 55, 60, 66, 80, 88, 96];
  for (const feel of [null, "bouncy", "gentle", "sad", "intense", "cool"]) {
    for (const slow of feel ? [feel === "gentle" || feel === "sad"] : [false, true]) {
      const counts = heights.map((h) => choices({ height: h / 100, slow, feel, near: null, claps: false }).length);
      if (process.env.TABLE) console.log(feel ?? (slow ? "ゆっくり" : "ふつう"), counts.join(" "));
      heights.forEach((h, i) => counts[i] < (feel ? 2 : 3) && thin.push(`${feel}${slow ? "（ゆっくり）" : ""} ${h}：${counts[i]}`));
    }
  }
  assert.deepEqual(thin, []);
});

test("ラスサビでしか出さない乗り方と、静かなところでしか出さない乗り方がある", () => {
  const at = (height, slow) => new Set(choices({ height, slow, feel: null, near: null, claps: false }).map(([s]) => s));
  const [first, last, calm, verse] = [at(0.8, false), at(0.96, false), at(0.25, false), at(0.6, false)];
  assert.ok([...last].filter((s) => !first.has(s)).length >= 3, "ラスサビだけ");
  assert.ok([...calm].filter((s) => !verse.has(s)).length >= 3, "静かなところだけ");
  assert.equal([...calm].filter((s) => first.has(s)).length, 0);
});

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

test("同じ曲の途中で、話し声になって止まり、また音楽に戻ったら、また乗る", () => {
  const c = new GrooveClock();
  const at = (from, to, playing) => {
    let moving = 0;
    for (let t = from; t < to; t += DT) {
      c.setMusic({ playing, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: 1 });
      moving = size(c.update(DT, true));
    }
    return moving;
  };
  assert.ok(at(0, 12, true) > 0.1);
  assert.ok(at(12, 16, false) < 0.01, "話し声のあいだは乗らない");
  assert.ok(at(16, 28, true) > 0.1, "音楽に戻ったら、また乗る");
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

test("どの乗り方も、どこかの高さで選ばれる", () => {
  const seen = new Set();
  for (let height = 0.2; height <= 1; height += 0.02) for (const slow of [false, true]) choices({ height, slow, feel: null, near: null, claps: false }).forEach(([s]) => seen.add(s));
  assert.deepEqual(MIXES.filter((m) => !seen.has(m.style)).map(nameOf), []);
  const single = [...seen].filter((s) => !MIXES.some((m) => m.style === s));
  assert.deepEqual(KINDS.filter((kind) => !single.some((s) => s[kind] === 1)), []);
  assert.equal(PARTS.filter((part) => !single.some((s) => s.part === part)).length, 0);
});

test("見本「組み合わせを順に」は、時間のうちに全部出る", () => {
  const seen = new Set();
  listen(MIXES_SECONDS, { bpm: MIXES_BPM }, (t, g, c) => {
    c.only = "mixes";
    if (g) seen.add(c.style);
  });
  assert.deepEqual(MIXES.filter((m) => !seen.has(m.style)).map(nameOf), []);
});

test("高さが一瞬だけ外れて戻ったときは、いまの乗り方を続ける。外れたままなら、早く替える", () => {
  const run = (back) => {
    let from = null, at = null, end = null, aim = 0;
    listen(120, { bpm: 120 }, (t, g, c) => {
      if (from === null) {
        // 区切りのすぐあと、まだ 14 拍より長く続くところで外す
        if (t > 20 && c.phase === "groove" && c.left > 14 && c.beat % 4 < 0.3) {
          [from, at] = [c.style, t];
          aim = (from.tension[0] + from.tension[1]) / 200;
          const far = from.tension[1] < 90 ? 1 : 0.2;
          Object.defineProperty(c.songLevel, "aim", { get: () => aim, set() {} });
          Object.defineProperty(c.songLevel, "sudden", { get: () => true, set() {} });
          run.back = aim;
          aim = far;
        }
      } else {
        if (back && t - at > 0.5) aim = run.back;
        if (end === null && c.style !== from) end = t - at;
      }
    });
    assert.ok(from, "試せるところがなかった");
    return end;
  };
  assert.ok(run(true) > 6, "戻ったのに、早く替わった");
  assert.ok(run(false) < 2.5, "外れたのに、替わらない");
});

test("1 度に出るのは、1 つか、決めた組み合わせ。決めていない曲では、踊らない", () => {
  let style = null;
  let since = 0;
  for (const bpm of [120, 76]) listen(3600, { bpm, song: (t) => 1 + Math.floor(t / 440), energy: heardAs((t) => songLoud(t % 220)) }, (t, g, c) => {
    if (!g) return;
    const on = KINDS.filter((k) => g[k] > 0.7);
    if (c.style !== style) [style, since] = [c.style, t];
    // 2 つ出てよいのは、組み合わせた乗り方と、そこから移る途中だけ
    if (on.length > 1 && t - since > 2) assert.ok(MIXES.some((m) => on.every((k) => m.style[k] > 0.7)), on.join("・"));
    if (g.dance?.k > 0.6) {
      assert.equal(on.length, 0);
      assert.ok(g.dance.stay, "決めていない曲では、踊らない");
    }
  });
});

test("拍が分からないときは、拍に合わせる乗り方をせず、横にゆったり揺れる", () => {
  listen(300, { bpm: 0, confidence: 0 }, (_t, g) => {
    if (g) assert.ok(KINDS.every((k) => g[k] < 0.01) && !g.dance);
  });
});

/** 雰囲気ごとの、合う乗り方（actor/groove.ts の SUITS）が出ているか */
const SUITING = {
  gentle: (g, part) => g.drift > 0.3 || g.lull > 0.4 || g.heart > 0.4 || (g.sway > 0.3 && g.bounce < 0.3 && g.nod < 0.6) || part?.feels.includes("gentle"),
  bouncy: (g, part) => ["twist", "swing", "march", "clap", "jump"].some((k) => g[k] > 0.4) || g.sway > 0.9 || part?.feels.includes("bouncy"),
  sad: (g) => g.lull > 0.4 || g.heart > 0.4 || g.drift > 0.4,
  cool: (g) => g.nod > 0.8 || ["march", "rock", "snap", "akimbo"].some((k) => g[k] > 0.4),
  intense: (g, part) => ["march", "jump", "rock"].some((k) => g[k] > 0.4) || g.nod > 0.8 || part?.feels.includes("intense"),
};
/** J-POP のような曲を流して、盛り上がりが level のあいだに、雰囲気 kind に合う乗り方が出ていた長さの割合。feel は曲に付いている雰囲気 */
function share(kind, level, feel) {
  let on = 0;
  let all = 0;
  let nod = 0;
  listen(3600, { energy: heardAs((t) => songLoud(t % 220)), feel }, (_t, g, c) => {
    if (!g) return;
    nod = Math.max(nod, g.nod);
    if (c.level !== level) return;
    all++;
    // 踊りから切り出した乗り方は、合う雰囲気のほうに数える
    if (SUITING[kind](g, g.dance?.k > 0.4 ? PARTS.find((p) => p.dance === g.dance.dance) : null)) on++;
  });
  return { on: on / all, nod };
}

// 乗り方の候補は盛り上がりで変わるので、合うものと合わないものの両方がある段階で比べる（そこそこの段階は、はじめからほとんどが「はねる」に合う）
test("雰囲気が分かっている曲では、合う乗り方が多くなる", () => {
  // 「激しい」の、雰囲気が分からないときの割合は 0.76〜0.87 で揺れ、たまに条件（分かっているときの 0.99 ÷ 1.15 = 0.86）を越える
  seedRandom(1);
  for (const [kind, level] of [["gentle", 0], ["gentle", 2], ["sad", 1], ["sad", 2], ["bouncy", 2], ["intense", 2], ["cool", 1]]) {
    const usual = share(kind, level, null);
    const known = share(kind, level, kind);
    assert.ok(known.on > usual.on * 1.15, `${kind}：分かっている ${known.on.toFixed(2)}・ふだん ${usual.on.toFixed(2)}`);
    assert.ok(known.nod <= 1.11, "激しくても、体の動ける大きさを越えない");
  }
});

test("場面の雰囲気が変わったら、8 拍の区切りまでに乗り方を選び直す", () => {
  let changed = 0;
  // 選び方は乱数なので、まれに合わないものばかり続く。毎回同じ結果になるようにする
  seedRandom(1);
  for (let n = 0; n < 40; n++) {
    const c = new GrooveClock();
    let gentle = false;
    for (let t = 0, sent = -1; t < 60; t += DT) {
      if (t - sent >= 0.1) {
        sent = t;
        c.setMusic({ playing: true, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: 1, feel: t < 40 ? "intense" : "gentle" });
      }
      const g = c.update(DT, true);
      if (t > 40 && t < 50) gentle ||= SUITING.gentle(g, g.dance?.k > 0.4 ? PARTS.find((p) => p.dance === g.dance.dance) : null);
    }
    changed += gentle ? 1 : 0;
  }
  assert.ok(changed > 36, `40 回のうち ${changed} 回`);
});

test("話しているあいだは、手を大きく使う乗り方をやめて、軽くうなずく", () => {
  for (const kind of ["clap", "jump", "lull", "snap", "akimbo", "heart", PART]) {
    const amount = (g) => (kind.dance ? g.dance?.k ?? 0 : g[kind]);
    const c = new GrooveClock();
    c.only = kind;
    let g = null;
    for (let t = 0; t < 14; t += DT) {
      c.setMusic({ playing: true, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: 1 });
      g = c.update(DT, true, t < 10);
      if (Math.abs(t - 9.9) < DT / 2) assert.ok(amount(g) > 0.8, nameOf(kind));
    }
    assert.ok(amount(g) < 0.1 && g.nod > 0.2, nameOf(kind));
  }
});

test("手を使って乗っているあいだは、ふだんの発生でヘッドホンを押さえない。やめたら、また押さえる", () => {
  const c = new HeadphoneClock(() => 0.3);
  c.worn = true;
  c.handsFull = true;
  for (let t = 0; t < 60; t += DT) assert.ok(!(c.update(DT, true, true, true)?.press ?? 0));
  c.handsFull = false;
  let pressed = 0;
  for (let t = 0; t < 60; t += DT) pressed = Math.max(pressed, Math.abs(c.update(DT, true, true, true)?.press ?? 0));
  assert.ok(pressed > 0.9);
});

function stand() {
  const stage = { width: 1600, height: 900, floorY: 850, scene: new Scene(), clipInside() {}, toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0) };
  const actor = new Actor(stage, createPlaceholderBody());
  for (let t = 0; t < 1; t += DT) actor.update(DT);
  actor.root.updateWorldMatrix(true, true);
  return actor;
}
/** 靴の裏の、つま先とかかとの端の場所 */
function soles(rig) {
  const s = soleOf(rig);
  return ["left", "right"].map((side) => ["toe", "heel"].map((end) => rig.bones[`${side}Foot`].localToWorld(new Vector3(0, -s.ankle, end === "toe" ? s.toe : -s.heel))));
}

for (const kind of ["sway", "drift", ...KINDS, ...MIXES, PART]) {
  test(`体で乗る（${nameOf(kind)}）：足が床の上を滑らず、床に沈まず、形が飛ばない`, () => {
    const actor = stand();
    const rig = actor.body.rig;
    const bones = Object.values(rig.bones);
    const floor = soles(rig)[0][0].y;
    actor.sampleGroove(kind, 128);
    let home = null;
    let last = null;
    let slip = 0;
    let low = 0;
    let high = 0;
    let uneven = 0;
    let jump = 0;
    for (let t = 0; t < 15.5; t += DT) {
      actor.update(DT);
      actor.root.updateWorldMatrix(true, true);
      const feet = soles(rig);
      const now = bones.map((b) => b.getWorldPosition(new Vector3()));
      if (last) jump = Math.max(jump, ...now.map((p, i) => p.distanceTo(last[i])));
      last = now;
      const up = feet.map((f) => Math.min(f[0].y, f[1].y) - floor);
      low = Math.min(low, ...up);
      // 仮の体は、乗っていないとき体ごとゆっくり回っているので、乗りきってから測る
      if (t < 6 || t > 13) continue;
      high = Math.max(high, ...up);
      uneven = Math.max(uneven, Math.abs(up[0] - up[1]));
      if (Math.max(...up) > 0.001) continue;
      home ??= feet.map((f) => f[0]);
      feet.forEach((f, i) => { slip = Math.max(slip, Math.hypot(f[0].x - home[i].x, f[0].z - home[i].z)); });
    }
    assert.ok(home, "足が床につくときがある");
    assert.ok(slip < 0.005, `つま先が ${(slip * 1000).toFixed(1)} mm 滑った`);
    assert.ok(low > -0.002, `足が ${(low * 1000).toFixed(1)} mm 沈んだ`);
    const hops = kind === "jump" ? 1 : kind.style?.jump ?? 0;
    assert.ok(hops > 0 ? high > 0.04 * hops : high < 0.002, `足の高さ ${(high * 1000).toFixed(1)} mm`);
    assert.ok(uneven < 0.002, "両足がいっしょに床を離れて、いっしょに着く");
    assert.ok(jump < 0.12, `1 コマで ${jump.toFixed(3)} m 飛んだ`);
    actor.dispose?.();
  });
}

for (const [from, to] of [["akimbo", "march"], ["akimbo", "sway"], ["akimbo", "snap"], ["snap", "akimbo"], ["lull", "march"], ["heart", "clap"]]) {
  test(`乗り方が替わるとき（${from} → ${to}）、かかとが一瞬で飛ばない`, () => {
    let most = 0;
    for (const start of [6, 7.1, 8.2]) {
      const actor = stand();
      const rig = actor.body.rig;
      actor.sampleGroove(from, 100, 40);
      let last = null;
      for (let t = 0; t < 18; t += DT) {
        if (t >= start && actor.grooveClock.only === from) {
          actor.grooveClock.only = to;
          actor.grooveClock.left = 0;
        }
        actor.update(DT);
        actor.root.updateWorldMatrix(true, true);
        const heels = soles(rig).map((f) => f[1].y);
        if (last && t > start) most = Math.max(most, ...heels.map((y, i) => Math.abs(y - last[i])));
        last = heels;
      }
      actor.dispose?.();
    }
    assert.ok(most < 0.011, `1 コマで ${(most * 1000).toFixed(1)} mm`);
  });
}

test("手拍子：拍ちょうどで両手が合い、拍と拍のあいだで開く", () => {
  const actor = stand();
  const { leftHand, rightHand } = actor.body.rig.bones;
  actor.sampleGroove("clap", 120);
  const gap = { on: 0, off: Infinity };
  for (let t = 0; t < 13; t += DT) {
    actor.update(DT);
    if (t < 6) continue;
    actor.root.updateWorldMatrix(true, true);
    const d = leftHand.getWorldPosition(new Vector3()).distanceTo(rightHand.getWorldPosition(new Vector3()));
    const b = actor.grooveClock.beatNow;
    const from = Math.abs(b - Math.round(b));
    if (from < 0.02) gap.on = Math.max(gap.on, d);
    if (from > 0.45) gap.off = Math.min(gap.off, d);
  }
  assert.ok(gap.on < 0.12 && gap.off > gap.on * 2.5, `拍で ${gap.on.toFixed(2)} m・あいだで ${gap.off.toFixed(2)} m`);
});

/** 8 秒乗ってから act をして、そのあと 1 コマで動いたいちばん長い距離 */
function leapAfter(kind, act, { seat = false, ready = () => true } = {}) {
  const actor = stand();
  if (seat) actor.sit(true);
  for (let t = 0; t < 4; t += DT) actor.update(DT);
  actor.sampleGroove(kind, 120, 60);
  let t = 0;
  while (t < 8 || !ready(actor)) { actor.update(DT); t += DT; assert.ok(t < 12); }
  const bones = Object.values(actor.body.rig.bones);
  const at = () => { actor.root.updateWorldMatrix(true, true); return bones.map((b) => b.getWorldPosition(new Vector3())); };
  let last = at();
  let most = 0;
  let hips = 0;
  act(actor);
  for (let u = 0; u < 1; u += DT) {
    actor.update(DT);
    const now = at();
    most = Math.max(most, ...now.map((p, i) => p.distanceTo(last[i])));
    if (u < 0.1) hips = Math.max(hips, Math.abs(last[bones.indexOf(actor.body.rig.bones.hips)].y - now[bones.indexOf(actor.body.rig.bones.hips)].y));
    last = now;
  }
  actor.dispose?.();
  return { most, hips };
}

for (const kind of [...KINDS, ...MIXES, PART]) {
  test(`座って乗っている途中で立ち上がっても、手が一瞬で飛ばない（${nameOf(kind)}）`, () => {
    const { most } = leapAfter(kind, (a) => a.sit(false), { seat: true });
    assert.ok(most < 0.12, `1 コマで ${most.toFixed(2)} m`);
  });
}

const airborne = (a) => { const b = a.grooveClock.beatNow; return Math.abs(b - Math.floor(b) - 0.545) < 0.03; };
for (const [name, act] of [["クリック", (a) => a.tap()], ["スクロール", (a) => a.scroll(true)], ["つかむ", (a) => a.grab(a.x, (a.groundY + a.headY) / 2)]]) {
  test(`ジャンプで宙にいるときに${name}が始まっても、体が一瞬で上下しない`, () => {
    const { hips } = leapAfter("jump", act, { ready: airborne });
    assert.ok(hips < 0.035, `1 コマで ${(hips * 100).toFixed(1)} cm`);
  });
}

for (const part of [PART]) {
  test(`踊りから切り出した乗り方は、どのテンポの曲でも急ぎすぎない（${part.dance.name}）`, () => {
    for (const bpm of [70, 85, 100, 110, 115, 128, 150]) {
      const actor = stand();
      actor.sampleGroove(part, bpm);
      const bones = Object.values(actor.body.rig.bones);
      let last = null;
      let most = 0;
      for (let t = 0; t < 12; t += DT) {
        actor.update(DT);
        actor.root.updateWorldMatrix(true, true);
        const now = bones.map((b) => b.getWorldPosition(new Vector3()));
        if (last) most = Math.max(most, ...now.map((p, i) => p.distanceTo(last[i])));
        last = now;
      }
      assert.ok(most < 0.12, `${bpm} BPM で、1 コマに ${most.toFixed(3)} m`);
      actor.dispose?.();
    }
  });
}

/** 乗りきってから 16 拍分の、拍と両手首の場所（胸から見て。左手は左右を裏返す）・右手首の曲がり */
function hands(kind, bpm = 120) {
  const actor = stand();
  actor.sampleGroove(kind, bpm, 40);
  const { spine, leftHand, rightHand } = actor.body.rig.bones;
  const rows = [];
  for (let t = 0; t < 7 + (17 * 60) / bpm; t += DT) {
    actor.update(DT);
    if (t < 7) continue;
    actor.root.updateWorldMatrix(true, true);
    const [l, r] = [leftHand, rightHand].map((b) => spine.worldToLocal(b.getWorldPosition(new Vector3())));
    l.x *= -1;
    rows.push({ b: actor.grooveClock.beatNow, l, r, bend: rightHand.quaternion.clone() });
  }
  actor.dispose?.();
  return rows;
}

for (const kind of [...KINDS, ...MIXES]) {
  test(`腕が機械のように動かない（${nameOf(kind)}）：左右が同じ形にならず、手首も動く`, () => {
    const rows = hands(kind);
    const apart = rows.reduce((sum, p) => sum + p.l.distanceTo(p.r), 0) / rows.length;
    assert.ok(apart > 0.01, `左右のちがい ${(apart * 1000).toFixed(1)} mm`);
    const bend = Math.max(...rows.map((p) => p.bend.angleTo(rows[0].bend)));
    assert.ok(bend > 0.1, `手首の動き ${bend.toFixed(2)} rad`);
  });
}

test("同じ乗り方のまま、8 拍の区切りで手の場所と大きさが替わる。手拍子は、どの場所でも両手が合う", () => {
  const actor = stand();
  const { leftHand, rightHand, spine } = actor.body.rig.bones;
  actor.sampleGroove("clap", 120, 60);
  const at = [];
  const grows = new Set();
  for (let t = 0; t < 40; t += DT) {
    actor.update(DT);
    const b = actor.grooveClock.beatNow;
    if (t < 6 || ((b % 8) + 8) % 8 < 7 || Math.abs(b - Math.round(b)) > 0.02) continue;
    actor.root.updateWorldMatrix(true, true);
    const [l, r] = [leftHand, rightHand].map((h) => spine.worldToLocal(h.getWorldPosition(new Vector3())));
    assert.ok(l.distanceTo(r) < 0.13, `${JSON.stringify(actor.grooveClock.placeTo)} ${l.distanceTo(r).toFixed(2)} m あいている`);
    at.push(l.add(r).multiplyScalar(0.5));
    grows.add(actor.grooveClock.growTo);
  }
  const span = (axis) => Math.max(...at.map((p) => p[axis])) - Math.min(...at.map((p) => p[axis]));
  assert.ok(span("x") > 0.08 && span("y") > 0.08, `横 ${span("x").toFixed(2)} m・高さ ${span("y").toFixed(2)} m`);
  assert.equal(grows.size, 3);
  actor.dispose?.();
});

test("手拍子：毎回、開く大きさが少しずつ違う。開くほうより、打つほうが速い", () => {
  const rows = hands("clap");
  const wide = new Map();
  let out = 0;
  let shut = 0;
  rows.slice(1).forEach((p, i) => {
    const n = Math.floor(p.b);
    const now = p.l.x + p.r.x;
    const v = Math.abs(now) - Math.abs(rows[i].l.x + rows[i].r.x);
    out = Math.max(out, v);
    shut = Math.max(shut, -v);
    wide.set(n, Math.max(wide.get(n) ?? 0, Math.abs(now)));
  });
  const all = [...wide.values()].slice(1, -1);
  const spread = (Math.max(...all) - Math.min(...all)) / Math.max(...all);
  assert.ok(spread > 0.04 && spread < 0.5, `開く大きさのちがい ${(spread * 100).toFixed(0)}%`);
  assert.ok(shut > out * 1.2, `打つ速さ ${shut.toFixed(3)}・開く速さ ${out.toFixed(3)}`);
});

test("動きの大きさは、曲の盛り上がりで 3 段階に変わる。長いサビでも、終わりまでいちばん大きい", () => {
  const at = { small: [25, 39], middle: [130, 143], chorus: [67, 89], long: [152, 204] };
  let style = null;
  let since = 0;
  const got = Object.fromEntries(Object.keys(at).map((k) => [k, { n: 0, big: 0, small: 0 }]));
  for (let n = 0; n < 20; n++) {
    listen(210, { energy: heardAs(songLoud) }, (t, g, c) => {
      for (const [k, [from, to]] of Object.entries(at)) {
        if (t < from || t > to || !g) continue;
        if (c.style !== style) [style, since] = [c.style, t];
        got[k].n++;
        got[k].big += c.level === 2 ? 1 : 0;
        got[k].small += c.level === 0 ? 1 : 0;
        // いちばん大きい乗り方だけが出る。静かなところ（高さ 36 くらい）では、幅の下の端が 40 までの乗り方は続けてよい（TENSION_SLACK）
        if (k === "small") assert.ok(["clap", "jump", "rock", "snap", "swing", "march"].every((kind) => g[kind] < 0.7) || c.style.tension[0] <= 40, "静かなところで、大きな乗り方をしない");
        // 替わってすぐは、前の乗り方が残っている
        if ((k === "chorus" || k === "long") && t - since > 2) assert.ok(Math.max(g.clap, g.snap, g.akimbo) > 0.4 || (c.style.tension?.[1] >= 84 && MIXES.some((m) => m.style === c.style)) || (g.twist < 0.6 && g.swing < 0.6 && g.march < 0.6 && g.drift < 0.6), "サビでは、いちばん大きい乗り方だけ");
      }
    });
  }
  const show = JSON.stringify(got);
  assert.ok(got.small.small / got.small.n > 0.9, show);
  assert.ok((got.middle.small + got.middle.big) / got.middle.n < 0.1, show);
  assert.ok(got.chorus.big / got.chorus.n > 0.95 && got.long.big / got.long.n > 0.95, show);
});

/** 大きさは同じで、左右の広がりだけが変わる曲（対数）：前奏（広い） → A メロ → B メロ → サビ（途中で一瞬静か） → 間奏 → サビ → 終わり */
const WIDE = [[0, -3.6], [28, -4.5], [45, -4.15], [58, -3.8], [75, -4.5], [76.5, -3.8], [100, -5.2], [112, -3.8], [170, -4.8]];
const wideAt = (t) => WIDE.findLast(([from]) => t >= from)[1] + 0.05 * Math.sin(t * 3.7);

test("大きさをそろえて詰めた曲でも、左右の広がりから区切りを見分ける。始まりは控えめで、サビの途中では落ち着かない", () => {
  const seen = [];
  const heights = [];
  listen(190, { wide: wideAt }, (t, _g, c) => {
    seen.push([t, c.level]);
    heights.push([t, c.songLevel.height]);
  });
  const share = (from, to, ok) => {
    const part = seen.filter(([t]) => t > from && t < to);
    return part.filter(([, level]) => ok(level)).length / part.length;
  };
  assert.equal(share(0, 45, (l) => l < 2), 1, "前奏は、音が広くてもサビとみなさない");
  assert.ok(share(34, 45, (l) => l === 0) > 0.9, "A メロ");
  assert.ok(share(62, 99, (l) => l === 2) > 0.99, `サビ ${share(62, 99, (l) => l === 2)}`);
  assert.ok(share(104, 112, (l) => l === 0) > 0.8, "間奏");
  assert.ok(share(118, 169, (l) => l === 2) > 0.99, "2 回めのサビ");
  assert.equal(share(178, 190, (l) => l === 2), 0, "終わり");
  // サビは、ほかのどの場面より高い。あとのサビほど高い
  const height = (from, to, pick) => pick(...heights.filter(([t]) => t > from && t < to).map(([, h]) => h));
  const [first, second] = [height(64, 74, Math.min), height(118, 169, Math.min)];
  assert.ok(second > first + 0.05, `${first} → ${second}`);
  for (const [from, to] of [[0, 57], [104, 112], [178, 190]]) assert.ok(height(from, to, Math.max) < first - 0.05, `${from}〜${to} 秒の高さ ${height(from, to, Math.max)}・サビ ${first}`);
});

test("ラスサビの終わりのほうは、だんだん盛り下がる。サビは、激しい曲でも、あとのサビほど大きく動く", () => {
  const heights = [];
  const nods = { 1: 0, 2: 0, 3: 0 };
  let style = null;
  let since = 0;
  // 前奏 → A メロとサビを 3 回。最後のサビのまま終わる
  const loud = (t) => t < 20 || (t - 20) % 60 >= 30;
  listen(200, { feel: "intense", wide: (t) => (loud(t) ? -3.8 : -4.7), left: (t) => 200 - t }, (t, g, c) => {
    heights.push([t, c.songLevel.height]);
    if (c.style !== style) [style, since] = [c.style, t];
    // 乗り方が替わってすぐは、前の乗り方が残っている。うなずきの大きさは乗り方ごとに違うので、割って比べる
    if (c.level === 2 && t < 160 && t - since > 5 && style.nod >= 0.3) nods[c.songLevel.chorus] = Math.max(nods[c.songLevel.chorus], g.nod / style.nod);
  });
  const at = (from) => heights.find(([t]) => t >= from)[1];
  assert.ok(at(60) < at(120) && at(120) < at(180) + 0.2, "サビの順番");
  const end = [180, 184, 188, 192, 196].map(at);
  end.slice(1).forEach((h, i) => assert.ok(h < end[i] - 0.03 && h > end[i] - 0.25, `だんだん：${end.map((v) => v.toFixed(2))}`));
  assert.ok(nods[2] > nods[1] + 0.01, JSON.stringify(nods));
});

/** 覚えている曲の区切り（始まり・高さ・何番めのサビか・一気に変わるか）と、それを Rust と同じ形で渡すもの */
const PARTS_KNOWN = [[0, 0.3, 0, false], [20, 0.5, 0, false], [40, 0.3, 0, true], [47, 0.8, 1, true], [70, 0.35, 0, true], [90, 0.88, 2, true], [115, 0.3, 0, true], [130, 0.96, 3, true]];
const knownAt = (t) => {
  const i = PARTS_KNOWN.findLastIndex(([at]) => t >= at);
  const [at, height, chorus, sudden] = PARTS_KNOWN[i];
  const next = PARTS_KNOWN[i + 1];
  return { height, chorus, since: t - at, sudden, next: next ? { height: next[1], chorus: next[2], wait: next[0] - t, sudden: next[3] } : null };
};

test("覚えている曲では、サビの手前で間違えず、サビちょうどで大きい乗り方に替わる", () => {
  const seen = [];
  // 音は、サビのほかの所（20〜40 秒）がいちばん強い
  for (let n = 0; n < 5; n++) listen(150, { wide: (t) => (t > 20 && t < 40 ? -3.5 : -4.5), plan: knownAt, left: (t) => 200 - t }, (t, g, c) => seen.push([t, c.level, c.songLevel.height, c.phase === "groove" ? c.style.tension : null, c.songLevel.chorus]));
  const between = (from, to) => seen.filter(([t]) => t > from && t < to);
  assert.ok(between(20, 46.5).every(([, level]) => level < 2), "サビの手前");
  for (const [from, to, k] of [[48, 69, 1], [91, 114, 2], [131, 150, 3]]) {
    assert.ok(between(from, to).every(([, level, , , chorus]) => level === 2 && chorus === k), `${k} 番めのサビ`);
    // 区切りから 1 拍（0.5 秒）あとには、サビに合う乗り方になっている
    const height = PARTS_KNOWN.find((p) => p[2] === k)[1] * 100;
    assert.ok(between(from - 0.3, to).every(([, , , tension]) => tension && tension[0] - 4 <= height && tension[1] + 4 >= height), `${k} 番めのサビの乗り方`);
  }
  const mid = (t) => between(t - 0.1, t + 0.1)[0][2];
  assert.ok(mid(17) > 0.3 && mid(17) < 0.45, `だんだん変わる所は、手前から ${mid(17)}`);
  assert.ok(mid(60) < mid(110) && mid(110) < mid(148));
});

test("覚えていた区切りが届かなくなったら、聞きながら見分けるのに戻る", () => {
  let end = null;
  listen(150, { wide: wideAt, plan: (t) => (t < 50 ? knownAt(t) : null) }, (t, _g, c) => (end = [c.songLevel.turn, c.level]));
  assert.deepEqual(end, [false, 2]);
});

test("サビの途中で止まって戻っても、波形を読めなくなっても、サビを数え違えない", () => {
  for (const broken of ["stop", "resumed", "wave", "mono"]) {
    const c = new GrooveClock();
    const loud = (t) => t < 20 || (t > 50 && t < 90) || t > 120;
    for (let t = 0, sent = -1; t < 140; t += DT) {
      if (t - sent >= 0.1) {
        sent = t;
        const off = broken === "wave" ? t > 105 && t < 110 : t > 65 && t < 70;
        c.setMusic({ playing: broken === "wave" || !off, song: broken === "resumed" && t >= 70 ? 2 : 1, round: 1, loud: loud(t) ? -1.5 : -2.6, bpm: 120, phase: t * 2, confidence: 0.6, energy: t < 5 || (t > 70 && t < 75) ? 3 : 1, wide: off || broken === "mono" ? null : loud(t) ? -3.8 : -4.7 });
      }
      c.update(DT, true);
      if (Math.abs(t - 85) < DT) assert.equal(c.songLevel.chorus, 1, `${broken}：1 番のサビ`);
      if (Math.abs(t - 115) < DT) assert.equal(c.level === 2, false, `${broken}：静かな所`);
    }
    assert.equal(c.songLevel.chorus, 2, `${broken}：2 番のサビ`);
  }
});

test("盛り上がりの高さは、曲が急に変わった所では一気に、だんだん変わる所ではだんだん変わる", () => {
  /** A メロから、rise 秒かけて広がりが大きくなるとき、高さが行き先まで変わるのにかかる長さ（秒） */
  const takes = (rise) => {
    const heights = [];
    listen(80, { wide: (t) => (t < 25 ? -3.8 : -4.7 + 0.45 * Math.min(1, Math.max(0, t - 45) / rise)) }, (t, _g, c) => heights.push([t, c.songLevel.height]));
    const at = (from) => heights.find(([t]) => t >= from)[1];
    const [low, high] = [at(44), at(79)];
    assert.ok(high > low + 0.1, `${low} → ${high}`);
    const when = (k) => heights.find(([t, h]) => t > 45 && h > low + (high - low) * k)[0];
    return when(0.8) - 45;
  };
  assert.ok(takes(0.1) < 2, `急に：${takes(0.1).toFixed(1)} 秒`);
  assert.ok(takes(10) > 6, `だんだん：${takes(10).toFixed(1)} 秒`);
});

test("曲の中の手拍子が聞こえるときは、同じ拍で手をたたく。左右の揺れは、サビの前では小さい", () => {
  for (const odd of [0, 1]) {
    let n = 0;
    listen(400, { energy: heardAs((t) => songLoud(t % 220)), claps: (t) => (((t * 2 - odd) % 2) + 2) % 2 }, (t, g) => {
      if (!g || t < 20 || g.clap < 0.1) return;
      n++;
      assert.equal(g.clapEvery, 2);
      // 拍の数は 0 から進むので、曲の拍と偶数・奇数がずれることがある。打つ拍の、曲での位置を見る
      const hit = t * 2 + (g.clapOn - g.beat);
      assert.ok(Math.abs(((hit - odd + 1) % 2 + 2) % 2 - 1) < 0.2, `曲の ${hit.toFixed(2)} 拍で打つ`);
    });
    assert.ok(n > 0);
  }
  const most = [0, 0, 0];
  for (let i = 0; i < 6; i++) {
    let last = 0;
    let since = 0;
    listen(210, { energy: heardAs(songLoud) }, (t, g, c) => {
      if (c.level !== last) [last, since] = [c.level, t];
      // 段階が変わった直後は、前の乗り方から移る途中
      if (g && t - since > 8) most[c.level] = Math.max(most[c.level], g.sway);
    });
  }
  assert.ok(most[0] < 0.4 && most[0] < most[2], JSON.stringify(most));
});

test("打っているあいだに、曲の中の手拍子が反対の拍だと分かったら、少しずつ合わせ直す", () => {
  const c = new GrooveClock();
  c.only = "clap";
  let last = null;
  const on = [];
  for (let t = 0, sent = -1; t < 40; t += DT) {
    if (t - sent >= 0.1) {
      sent = t;
      c.setMusic({ playing: true, song: 1, bpm: 150, phase: t * 2.5, confidence: 0.6, energy: 1, claps: (((t * 2.5 - (t < 20 ? 0 : 1)) % 2) + 2) % 2 });
    }
    const g = c.update(DT, true);
    if (!g || g.clap < 0.5) continue;
    const at = (g.beat - g.clapOn) / 2;
    if (last !== null) assert.ok(at - last >= 0 && at - last < 0.04, `${t.toFixed(2)} 秒で手が飛ぶ（${(at - last).toFixed(3)}）`);
    last = at;
    if (t > 17 && t < 20) on[0] = g.clapOn;
    if (t > 35) on[1] = g.clapOn;
  }
  assert.ok(Math.abs(on[0] - on[1]) === 1, on.join(" → "));
});

test("曲の途中で止まって、また鳴り始めたときは、曲の始まりの控えめな乗り方に戻さない", () => {
  const c = new GrooveClock();
  for (let t = 0; t < 70; t += DT) {
    const playing = t < 50 || t > 55;
    c.setMusic({ playing, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: 1 });
    c.update(DT, true);
    if (t > 56) assert.equal(c.level, 1);
  }
});

test("ずっと同じ大きさの曲では、段階が行ったり来たりしない", () => {
  let changes = 0;
  let last = null;
  listen(300, { energy: heardAs((t) => 0.5 * (1 + 0.05 * Math.sin(t * 1.3))) }, (t, _g, c) => {
    if (t < 20) return; // 曲の始まりは、控えめに乗ってから、そこそこへ上がる
    if (last !== null && c.level !== last) changes++;
    last = c.level;
  });
  assert.equal(changes, 0);
});

test("顔は、盛り上がりに合わせて変わる。替えるのは拍の区切りで、1 つの顔を 1.5 秒より長く続ける。踊りのあいだは出さない", () => {
  const faces = { 0: new Set(), 1: new Set(), 2: new Set() };
  for (const bpm of [80, 120, 160]) {
    let last;
    let since = 0;
    let changes = 0;
    let level = 0;
    let from = 0;
    listen(210, { bpm, energy: heardAs(songLoud) }, (t, g, c) => {
      if (!g || t < 8) return;
      if (c.level !== level) [level, from] = [c.level, g.beat];
      // 顔は次の 4 拍の区切りで替わる（替えたばかりなら、その次）。それまでは、前の場面の顔のまま
      if (g.beat - from > 8) faces[c.level].add(g.face);
      if (last !== undefined && g.face !== last) {
        assert.ok(t - since > 1.4, `${bpm} BPM で ${(t - since).toFixed(2)} 秒しか続かない`);
        since = t;
        changes++;
      }
      last = g.face;
    });
    assert.ok(changes > 5 && changes < 50, `${bpm} BPM で ${changes} 回`);
  }
  assert.ok(faces[0].has("cat") && faces[2].has("sparkle") && faces[2].has("laugh"));
  assert.ok(!faces[0].has("laugh"));
});

test("速い曲の手拍子は 2 拍に 1 回。打つたびに体重を左右へ乗せかえ、体全体で乗る", () => {
  for (const [bpm, every] of [[120, 1], [150, 2]]) {
    const actor = stand();
    const { leftHand, rightHand, hips } = actor.body.rig.bones;
    actor.sampleGroove("clap", bpm, 40);
    const x = [];
    let hits = 0;
    let beats = 0;
    let shut = false;
    for (let t = 0; t < 16; t += DT) {
      const before = actor.grooveClock.beatNow;
      actor.update(DT);
      if (t < 7) continue;
      actor.root.updateWorldMatrix(true, true);
      beats += actor.grooveClock.beatNow - before;
      const d = leftHand.getWorldPosition(new Vector3()).distanceTo(rightHand.getWorldPosition(new Vector3()));
      if (d < 0.12 && !shut) hits++;
      shut = d < 0.12;
      x.push(hips.getWorldPosition(new Vector3()).x);
    }
    assert.ok(Math.abs(hits - beats / every) <= 1.5, `${bpm} BPM：${beats.toFixed(1)} 拍で ${hits} 回`);
    assert.ok(Math.max(...x) - Math.min(...x) > 0.03, "腰が左右へ動く");
    actor.dispose?.();
  }
});

test("曲に乗っているあいだは、使う人の側を向く。正面にもななめにもなる", () => {
  const actor = stand();
  const body = actor.body;
  body.restYaw = body.restTarget = body.yaw = 2.6;
  actor.sampleGroove("sway", 120, 1300);
  const seen = [];
  for (let t = 0; t < 1200; t += DT) {
    actor.update(DT);
    if (t > 8 && Math.round(t / DT) % 60 === 0) seen.push(Math.atan2(Math.sin(body.facing), Math.cos(body.facing)));
  }
  assert.ok(seen.every((v) => Math.abs(v) < 0.75), `いちばん横 ${Math.max(...seen.map(Math.abs)).toFixed(2)}`);
  assert.ok(seen.some((v) => Math.abs(v) < 0.16) && seen.some((v) => v > 0.25) && seen.some((v) => v < -0.25), "正面・右・左のどれも");
});

test("曲全体に雰囲気が付いていても、静かなところとサビは分かれる", () => {
  for (const feel of ["gentle", "intense", "bouncy"]) {
    const n = { small: 0, chorus: 0 };
    listen(210, { energy: heardAs(songLoud), feel }, (t, _g, c) => {
      if (t > 105 && t < 124 && c.level === 0) n.small += DT;
      if (t > 152 && t < 204 && c.level === 2) n.chorus += DT;
    });
    assert.ok(n.small > 17 && n.chorus > 48, `${feel}：静か ${n.small.toFixed(1)} / 19 秒・サビ ${n.chorus.toFixed(1)} / 52 秒`);
  }
});

test("話しているあいだは、曲の顔を出さない", () => {
  const c = new GrooveClock();
  let g = null;
  for (let t = 0; t < 14; t += DT) {
    c.setMusic({ playing: true, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: 1, feel: "bouncy" });
    g = c.update(DT, true, t < 10);
    if (Math.abs(t - 9.9) < DT / 2) assert.ok(g.face);
  }
  assert.equal(g.face, null);
});

test("「一部だけ」踊る曲で、盛り上がりが変わっても、踊り始める間が短くなりすぎない", () => {
  const dance = { version: 1, id: "d", name: "d", songs: [], bpm: 120, beats: 16, source: "", frames: PART.dance.frames };
  const starts = (energy) => {
    const c = new GrooveClock();
    c.setDances([dance]);
    let n = 0;
    let was = false;
    for (let t = 0, sent = -1; t < 14400; t += DT * 2) {
      if (t - sent >= 0.1) {
        sent = t;
        c.setMusic({ playing: true, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: energy(t), dance: "d", part: "some" });
      }
      c.update(DT * 2, true);
      if (c.inDance && !was) n++;
      was = c.inDance;
    }
    return n;
  };
  const flat = starts(() => 1);
  const song = starts(heardAs((t) => songLoud(t % 220)));
  assert.ok(song < flat * 1.25 && song > flat * 0.75, `変わらない曲 ${flat} 回・盛り上がりのある曲 ${song} 回`);
});

test("曲が流れているあいだは、静かなところでも、自分からは歩き出さない（散歩・気になったものを見に行く・カーソルから半歩よける）", () => {
  const actor = stand();
  const director = new StrollDirector(actor, async () => [], () => 1200, () => 1, () => "high");
  const loud = heardAs((t) => (t % 60 < 30 ? 0.5 : 0.12));
  const from = actor.x;
  let could = 0;
  let far = 0;
  for (let t = 0, sent = -1; t < 900; t += DT * 2) {
    if (t - sent >= 0.1) {
      sent = t;
      actor.setMusic({ playing: true, song: 1, bpm: 120, phase: t * 2, confidence: 0.6, energy: loud(t) });
    }
    if (t > 60 && Math.round(t / DT) % 2400 === 0) actor.noticeAt(from + 500, 500);
    actor.update(DT * 2);
    director.tick(DT * 2);
    if (t > 8) {
      could += actor.canStroll ? 1 : 0;
      far = Math.max(far, Math.abs(actor.x - from));
    }
  }
  assert.equal(could, 0);
  assert.ok(far < 1, `動いた ${far.toFixed(0)} px`);
});

test("悲しい曲では、2 番めの雰囲気が何でも、手をたたいたり指を鳴らしたりしない", () => {
  for (const near of [null, "gentle", "cool", "bouncy"]) {
    listen(1200, { bpm: 80, energy: heardAs((t) => songLoud(t % 220)), feel: "sad", near }, (_t, g) => {
      if (g) assert.ok(g.clap + g.snap < 0.02, `near ${near}`);
    });
  }
});

/** 曲を流して、体を揺らす速さ（拍/秒）を、コマごとに渡す。heard(t) は、その時刻に送られてくるテンポと拍の位置 */
function speeds(seconds, heard, each) {
  const c = new GrooveClock();
  let sent = -1;
  for (let t = 0; t < seconds; t += DT) {
    if (t - sent >= 0.1) {
      sent = t;
      c.setMusic({ playing: true, song: 1, confidence: 0.6, energy: 1, ...heard(t) });
    }
    const before = c.beatNow;
    c.update(DT, true);
    each(t, (c.beatNow - before) / DT, c);
  }
}

test("途中で拍の位置が半拍ずれて送られてきても、急に速くならない。5 秒ほどで拍に合う", () => {
  let off = 0;
  speeds(60, (t) => ({ bpm: 120, phase: t * 2 + (t > 30 ? 0.45 : 0) }), (t, v, c) => {
    if (t > 20) assert.ok(v > 1.75 && v < 2.25, `${t.toFixed(1)} 秒で ${(v * 60).toFixed(0)} BPM`);
    const d = c.beatNow - (t * 2 + 0.45 + 0.04);
    if (t > 40) off = Math.max(off, Math.abs(d - Math.round(d)));
  });
  assert.ok(off < 0.06, `ずれ ${off.toFixed(2)} 拍`);
});

test("倍・半分に数え直されても、揺れる速さは変わらない。境目のテンポでも行ったり来たりしない", () => {
  for (const [a, b] of [[80, 160], [160, 80], [164, 168], [120, 60]]) {
    speeds(60, (t) => {
      const bpm = t > 30 ? b : a;
      return { bpm, phase: (t * bpm) / 60 };
    }, (t, v) => {
      if (t > 20) assert.ok(Math.abs((v * 60) / a - 1) < 0.15, `${a}→${b}：${t.toFixed(1)} 秒で ${(v * 60).toFixed(0)} BPM`);
    });
  }
});

test("少しのあいだ違うテンポに数え間違えられても、今の速さのまま進む。続いたら、ゆっくり移る", () => {
  const at = (t, bpm, from) => ({ bpm, phase: ((t - from) * bpm) / 60 });
  speeds(60, (t) => (t > 30 && t < 36 ? at(t, 160, 30) : at(t, 120, 0)), (t, v) => {
    if (t > 20) assert.ok(v > 1.75 && v < 2.25, `${t.toFixed(1)} 秒で ${(v * 60).toFixed(0)} BPM`);
  });
  // 3 分の 2・2 分の 3 に数え直されたときも、送られてきたテンポへ移る（倍や半分にならない）
  for (const [a, b] of [[120, 80], [80, 120]]) {
    speeds(70, (t) => (t > 30 ? at(t, b, 30) : at(t, a, 0)), (t, v, c) => {
      if (t > 20) assert.ok(v * 60 > 70 && v * 60 < 135, `${a}→${b}：${t.toFixed(1)} 秒で ${(v * 60).toFixed(0)} BPM`);
      if (t > 60) assert.ok(Math.abs(c.bpm - b) < 2, `${a}→${b}：${c.bpm.toFixed(0)}`);
    });
  }
  let last = null;
  let most = 0;
  speeds(70, (t) => (t > 30 ? at(t, 160, 30) : at(t, 120, 0)), (t, v, c) => {
    if (t > 20 && last !== null) most = Math.max(most, Math.abs(v - last));
    last = v;
    if (t > 55) assert.ok(Math.abs(c.bpm - 160) < 2);
  });
  assert.ok(most < 0.45, `1 コマでの速さの変わり方 ${most.toFixed(2)} 拍/秒`);
});

test("鳴り始めの数え間違いは直る。直るとき・曲が替わるときも、速さは少しずつ変わる", () => {
  const fastest = (heard, from = 0) => {
    const v = [];
    let end = 0;
    speeds(40, heard, (t, now, c) => {
      v.push(c.moving && t > from ? now : null);
      end = c.bpm;
    });
    const second = Math.round(1 / DT);
    return { most: Math.max(...v.map((now, i) => (now && v[i - second] ? now / v[i - second] : 1))), end };
  };
  const wrong = fastest((t) => ({ bpm: t < 10 ? 75 : 150, phase: (t * (t < 10 ? 75 : 150)) / 60 }));
  assert.ok(Math.abs(wrong.end - 150) < 2 && wrong.most < 1.4, JSON.stringify(wrong));
  const late = fastest((t) => (t < 5 ? { bpm: 0, phase: 0, confidence: 0 } : { bpm: 160, phase: (t * 160) / 60 }));
  assert.ok(Math.abs(late.end - 160) < 2 && late.most < 1.4, JSON.stringify(late));
  const next = fastest((t) => (t < 20 ? { bpm: 80, phase: (t * 80) / 60 } : { song: 2, bpm: 160, phase: (t * 160) / 60 }), 10);
  assert.ok(Math.abs(next.end - 160) < 2 && next.most < 1.4, JSON.stringify(next));
});

test("サビだけ踊る曲でも、サビのあとで拍の位置がずれたとき、急に速くならない", () => {
  const c = new GrooveClock();
  c.setDances([{ id: "d", name: "d", bpm: 120, beats: 32, songs: [], poses: [] }]);
  for (let t = 0; t < 70; t += DT) {
    const phase = t * 2 + (t > 50 ? 0.45 : 0);
    // サビは 10〜26 秒。過ぎたあとも、過ぎたサビから数え続ける
    c.setMusic({ playing: true, song: 1, bpm: 120, phase, confidence: 0.6, energy: 1, dance: "d", part: "hype", chorus: t - 10 });
    const before = c.beatNow;
    c.update(DT, true);
    if (t > 45) assert.ok((c.beatNow - before) / DT < 2.3, `${t.toFixed(1)} 秒`);
  }
});

test("曲に乗っているあいだの顔に、半目（ジト目）を使わない", () => {
  for (const feel of [null, "bouncy", "gentle", "sad", "intense", "cool"]) {
    listen(230, { energy: heardAs(songLoud), feel }, (_t, g) => {
      assert.ok(!g || g.face === null || ["cat", "happy", "sparkle", "laugh", "squeeze"].includes(g.face), `${feel}：${g?.face}`);
    });
  }
});

test("ネムが会話で決めたことは、曲に決めた踊りより強く、その曲が終わるまで続く", () => {
  const actor = stand();
  actor.setDances([{ version: 1, id: "d", name: "d", songs: [], bpm: 120, beats: 16, source: "", frames: PART.dance.frames }]);
  let clock = 0;
  /** seconds 秒聞かせて、終わりの 4 秒の「踊った・乗った」の割合を返す */
  const hear = (seconds, music) => {
    let danced = 0;
    let moved = 0;
    let n = 0;
    for (let t = 0, sent = -1; t < seconds; t += DT, clock += DT) {
      if (t - sent >= 0.1) {
        sent = t;
        actor.setMusic({ playing: true, song: 1, round: 1, bpm: 120, phase: clock * 2, confidence: 0.6, energy: 1, ...music });
      }
      actor.update(DT);
      if (t < seconds - 4) continue;
      n++;
      danced += actor.musicMove === "dance" ? 1 : 0;
      moved += actor.musicMove !== null ? 1 : 0;
    }
    return { danced: danced / n, moved: moved / n };
  };
  const song = { dance: "d", part: null };
  assert.equal(hear(25, song).danced, 1, "曲に決めた踊りを踊る");
  assert.equal(actor.knowsSongDance, true);
  actor.chooseSong("groove");
  assert.deepEqual(hear(12, song), { danced: 0, moved: 1 }, "断ったら、踊らずに乗る");
  actor.chooseSong("still");
  assert.deepEqual(hear(12, song), { danced: 0, moved: 0 }, "やめたら、乗りもしない");
  // 別の曲になったら、前の曲で決めたことは忘れる
  assert.equal(hear(25, { ...song, song: 2, round: 2 }).danced, 1);
  assert.equal(actor.chosenSong, null);
  // サビだけ踊る曲で、サビでなくても、踊ると決めたら踊る
  const chorus = { ...song, song: 3, round: 3, part: "hype", chorus: -100 };
  assert.equal(hear(15, chorus).danced, 0);
  actor.chooseSong("dance");
  assert.equal(hear(15, chorus).danced, 1);
});
