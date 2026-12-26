import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Quaternion, Scene, Vector3 } from "three";
import { createServer } from "vite";

// 覚えた踊り（Issue 101、決定 052）：動きから踊りを覚える・拍に合わせて踊る・ほかの動きが来たらやめる
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { applyTake, landing, takeAmount } = await vite.ssrLoadModule("/src/characters/dance-take.ts");
const { allDances, CHANNELS, danceAt, danceRate, faceAt, HANDS_TOUCH, heelBob, LEG_CHANNELS, MORE_CHANNELS, parseDance, parseSound, PER_BEAT, readStarts, TAKE_UNIT, TOE_CHANNELS, writeStarts } = await vite.ssrLoadModule("/src/dance/dance.ts");
const { beatOfMotion, beatOfSound, clapTrains, facesOf, findClaps, learnDance, shapeClaps, toChannels } = await vite.ssrLoadModule("/src/dance/learn.ts");
const { cutSound, learnWithSound } = await vite.ssrLoadModule("/src/dance/learn-file.ts");
const { mergeDance, mirrorRow, TRIPLES } = await vite.ssrLoadModule("/src/dance/merge.ts");
const { BEAT_SURE, spread } = await vite.ssrLoadModule("/src/dance/watch.ts");
const { packTake, parseNotes, resolveDance, solveTake, SOLVER } = await vite.ssrLoadModule("/src/dance/notes.ts");
const { readBvh } = await vite.ssrLoadModule("/src/dance/bvh.ts");
const { readVmd } = await vite.ssrLoadModule("/src/dance/vmd.ts");
const stock = (await vite.ssrLoadModule("/src/dance/stock-dances.json")).default;
const { dropSpikes, feetOnScreen, fillGaps, fromLandmarks, handsOnScreen, heelsUp, leaps, longestSeen, matchScreen, mixDown, onGrid, seenSkeleton, sinkOnScreen, standOnFloor, toesOut } = await vite.ssrLoadModule("/src/dance/video.ts");
const { fitArm, fitArmToBody } = await vite.ssrLoadModule("/src/characters/dance-pose.ts");
const { pushOut } = await vite.ssrLoadModule("/src/characters/body-shape.ts");
const { GrooveClock } = await vite.ssrLoadModule("/src/actor/groove.ts");
const { Actor } = await vite.ssrLoadModule("/src/actor.ts");
const { createPlaceholderBody } = await vite.ssrLoadModule("/src/characters/placeholder.ts");
const { PX_PER_METER } = await vite.ssrLoadModule("/src/stage.ts");
const first = (await vite.ssrLoadModule("/src/dance/first-dances.json")).default;
const { watchedDances } = await vite.ssrLoadModule("/src/dance/watched.ts");
const { builtInDances } = await vite.ssrLoadModule("/src/dance/built-in.ts");
const DT = 1 / 60;
const NAMES_ALL = [...CHANNELS, ...LEG_CHANNELS, ...MORE_CHANNELS, ...TOE_CHANNELS];

/** 2 拍で 1 往復、腰を左右に出して腕を振る人（y が上。脚の長さ 0.9 m）。拍ちょうどで動きが止まる */
function dancer({ bpm = 120, seconds = 20, fps = 60, turn = 0, walk = 0, size = 1 } = {}) {
  const frames = Array.from({ length: seconds * fps }, (_, i) => {
    const t = i / fps;
    const s = Math.cos((Math.PI * t * bpm) / 60);
    const a = turn * t;
    const at = (x, y, z) => [size * (x * Math.cos(a) + z * Math.sin(a) + walk * t), size * y, size * (-x * Math.sin(a) + z * Math.cos(a))];
    const hip = 0.09 * s;
    const swing = 0.6 * s;
    const arm = (side) => ({ shoulder: at(hip + side * 0.18, 1.4, 0), elbow: at(hip + side * 0.28, 1.4 - 0.28 * Math.cos(swing), 0.28 * Math.sin(swing)), wrist: at(hip + side * 0.32, 1.4 - 0.53 * Math.cos(swing), 0.53 * Math.sin(swing)) });
    const [l, r] = [arm(1), arm(-1)];
    return {
      head: at(hip, 1.65, 0),
      leftShoulder: l.shoulder, leftElbow: l.elbow, leftWrist: l.wrist, rightShoulder: r.shoulder, rightElbow: r.elbow, rightWrist: r.wrist,
      leftHip: at(hip + 0.09, 0.95, 0), leftKnee: at(0.09 + hip / 2, 0.5, 0.02), leftAnkle: at(0.09, 0.06, 0),
      rightHip: at(hip - 0.09, 0.95, 0), rightKnee: at(-0.09 + hip / 2, 0.5, 0.02), rightAnkle: at(-0.09, 0.06, 0),
    };
  });
  return { fps, frames };
}
const made = (learned, more = {}) => parseDance({ version: 1, id: "test", name: "試し", songs: [], source: "test", ...learned, ...more });
const span = (dance, channel) => {
  const v = dance.frames.map((f) => f[CHANNELS.indexOf(channel)]);
  return Math.max(...v) - Math.min(...v);
};

for (const bpm of [84, 100, 120, 138]) {
  test(`踊りの動きから、テンポと拍の位置を読む（${bpm} BPM）`, () => {
    const beat = beatOfMotion(dancer({ bpm }));
    assert.ok(Math.abs(beat.bpm - bpm) < 1, `${beat.bpm}`);
    const period = 60 / bpm;
    const off = Math.abs(beat.first - period * Math.round(beat.first / period));
    assert.ok(off < period * 0.1, `拍から ${off.toFixed(3)} 秒ずれた`);
  });
}

test("動画の音から、テンポと拍の位置を読む", () => {
  const rate = 16000;
  const samples = Float32Array.from({ length: rate * 16 }, (_, i) => {
    const t = i / rate - 0.2;
    const since = t < 0 ? 1 : t % (60 / 128);
    return 0.6 * Math.exp(-since / 0.05) * Math.sin(2 * Math.PI * 60 * since) + 0.02 * Math.sin(2 * Math.PI * 440 * t);
  });
  const beat = beatOfSound(samples, rate);
  assert.ok(Math.abs(beat.bpm - 128) < 1, `${beat.bpm}`);
  const period = 60 / 128;
  const off = beat.first - 0.2;
  assert.ok(Math.abs(off - period * Math.round(off / period)) < 0.05, `${off}`);
  assert.ok(beat.sure > 0.1);
});

test("踊りを覚える：腰と腕の動きが残り、終わりがはじめにつながる", () => {
  const dance = made(learnDance(dancer()));
  assert.ok(dance.beats >= 32);
  assert.ok(Math.abs(span(dance, "x") - 0.18 / 0.9) < 0.04, `腰の幅 ${span(dance, "x")}`);
  assert.ok(span(dance, "leftArmZ") > 0.8);
  // 継ぎ目の 1 区切りの動きが、途中の 1 区切りの動きより大きく飛ばない
  const jump = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  const inside = Math.max(...dance.frames.slice(1).map((f, i) => jump(f, dance.frames[i])));
  assert.ok(jump(dance.frames[0], dance.frames.at(-1)) < inside * 1.3);
});

test("歩き回る・回る・体の大きさ・長さの単位がちがっても、その場の同じ踊りになる", () => {
  const plain = made(learnDance(dancer()));
  const other = made(learnDance(dancer({ turn: 0.3, walk: 0.2, size: 39 })));
  for (const c of ["x", "leftArmY", "leftArmZ", "down"]) assert.ok(Math.abs(span(plain, c) - span(other, c)) < 0.06, c);
  assert.ok(span(other, "yaw") < 0.1);
});

test("短すぎる踊りは、分かることばで断る", () => {
  assert.throws(() => learnDance(dancer({ seconds: 3 })), /短すぎます/);
});

test("動きの記録（BVH）を読む。骨の名前のちがい・z が上のファイルも読める", () => {
  const bvh = (name, up) => {
    const v = (x, y, z) => (up === "y" ? `${x} ${y} ${z}` : `${x} ${-z} ${y}`);
    const joint = (n, at, inner) => `JOINT ${name(n)}\n{\nOFFSET ${at}\nCHANNELS 3 Zrotation Yrotation Xrotation\n${inner}\n}`;
    const end = (at) => `End Site\n{\nOFFSET ${at}\n}`;
    const leg = (s, x) => joint(`${s}UpLeg`, v(x, 0, 0), joint(`${s}Leg`, v(0, -4, 0), joint(`${s}Foot`, v(0, -4, 0), end(v(0, 0, 1)))));
    const arm = (s, x) => joint(`${s}Arm`, v(x, 5, 0), joint(`${s}ForeArm`, v(x, 0, 0), joint(`${s}Hand`, v(x, 0, 0), end(v(x / 4, 0, 0)))));
    const body = [leg("Left", 1), leg("Right", -1), joint("Spine", v(0, 1, 0), [arm("Left", 2), arm("Right", -2), joint("Head", v(0, 6, 0), end(v(0, 2, 0)))].join("\n"))].join("\n");
    const count = (body.match(/CHANNELS/g) ?? []).length * 3;
    return `HIERARCHY\nROOT ${name("Hips")}\n{\nOFFSET 0 0 0\nCHANNELS 6 Xposition Yposition Zposition Zrotation Yrotation Xrotation\n${body}\n}\nMOTION\nFrames: 2\nFrame Time: 0.033333\n${`${v(0, 8, 0)} ${Array(count + 3).fill(0).join(" ")}\n`.repeat(2)}`;
  };
  for (const name of [(n) => n, (n) => `mixamorig:${n}`]) {
    for (const up of ["y", "z"]) {
      const { fps, frames } = readBvh(bvh(name, up));
      assert.equal(Math.round(fps), 30);
      const near = (joint, want) => frames[0][joint].forEach((value, i) => assert.ok(Math.abs(value - want[i]) < 1e-6, `${up} ${joint} ${frames[0][joint]}`));
      near("leftWrist", [6, 14, 0]);
      near("rightAnkle", [-1, 0, 0]);
      near("head", [0, 17, 0]);
    }
  }
  assert.throws(() => readBvh("ただの文"), /読めません/);
});

test("動画から読んだ場所：沈んだ・横へ動いた腰を、床についた足から戻す", () => {
  const { frames } = dancer({ seconds: 4 });
  // MediaPipe と同じ形にする：腰がいつも原点
  const centered = frames.map((f, i) => {
    const sink = 0.1 * Math.sin(i / 20) ** 2;
    const hip = [(f.leftHip[0] + f.rightHip[0]) / 2, 0.95 - sink, 0];
    return Object.fromEntries(Object.entries(f).map(([j, p]) => [j, /Ankle/.test(j) ? p.map((v, k) => v - hip[k]) : p.map((v, k) => v - [hip[0], 0.95, 0][k])]));
  });
  const back = standOnFloor(centered);
  const hipX = back.map((f) => (f.leftHip[0] + f.rightHip[0]) / 2);
  assert.ok(Math.abs(Math.max(...hipX) - Math.min(...hipX) - 0.18) < 0.01);
  const hipY = back.map((f) => f.leftHip[1]);
  assert.ok(Math.abs(Math.max(...hipY) - Math.min(...hipY) - 0.1) < 0.01);
  for (const f of back) assert.ok(Math.abs(f.leftAnkle[1]) < 1e-9);
});

test("動画では、横を向いて踊り続けるところを横向きのまま覚え、ぐるりと回っても元の向きに戻る", () => {
  const { fps, frames } = dancer({ seconds: 16 });
  const turn = (f, a) => Object.fromEntries(Object.entries(f).map(([j, [x, y, z]]) => [j, [x * Math.cos(a) + z * Math.sin(a), y, -x * Math.sin(a) + z * Math.cos(a)]]));
  const yawAt = (angle, faced, s) => toChannels({ fps, faced, frames: frames.map((f, i) => turn(f, angle(i / fps))) }, 0.5)[Math.round(s * fps)].yaw;
  const side = (t) => (t > 5 && t < 11 ? 0.9 : 0);
  assert.ok(Math.abs(yawAt(side, true, 8) - 0.9) < 0.15);
  assert.ok(Math.abs(yawAt(side, false, 8)) < 0.15, "向きの分からない記録は、これまでどおり");
  const spin = (t) => 2 * Math.PI * Math.min(1, Math.max(0, t - 7));
  for (const s of [3, 13]) assert.ok(Math.abs(yawAt(spin, true, s)) < 0.15, `${s} 秒`);
});

test("動画では、画面の足の高さから跳んだ高さを読む。カメラのゆっくりした動き・片足を上げるのは、跳んだことにしない", () => {
  const seen = Array.from({ length: 96 }, (_, i) => ({ foot: 900 + i * 0.3 - (i >= 40 && i < 48 ? 120 : 0), leg: 400 }));
  const up = leaps(seen, 24);
  assert.ok(up[44] > 0.2 && up[44] < 0.3, `${up[44]}`);
  assert.ok(up.every((v, i) => (i >= 40 && i < 48 ? v > 0 : v === 0)));
  assert.equal(leaps([null, ...seen], 24)[0], 0);
  assert.equal(leaps([{ foot: 700, leg: 400 }, ...seen], 24)[0], 0, "はじめの 1 コマだけの読みちがい");
  const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  points[25] = points[26] = { x: 0.5, y: 0.7, z: 0 };
  points[27] = { x: 0.5, y: 0.6, z: 0 }; // 上げた足
  points[28] = { x: 0.5, y: 0.9, z: 0 };
  const { foot, leg } = feetOnScreen(points, 500, 1000);
  assert.ok(Math.abs(foot - 900) < 1e-6 && Math.abs(leg - 400) < 1e-6);
  const { frames } = dancer({ seconds: 4 });
  const air = standOnFloor(frames, frames.map((_, i) => (i === 30 ? 0.25 : 0)));
  assert.ok(Math.min(air[30].leftAnkle[1], air[30].rightAnkle[1]) > 0.1);
  assert.ok(Math.abs(Math.min(air[29].leftAnkle[1], air[29].rightAnkle[1])) < 1e-9);
});

test("動画のコマ：1 コマだけ飛んだ手を、前後から直す", () => {
  const { frames } = dancer({ seconds: 4 });
  const bad = frames.map((f, i) => (i === 30 ? { ...f, leftWrist: [9, 9, 9] } : f));
  assert.ok(dropSpikes(bad)[30].leftWrist.every((v, k) => Math.abs(v - frames[30].leftWrist[k]) < 0.2));
});

test("動画のコマ：左右と上下の向き、見つからなかったコマのつなぎ", () => {
  const points = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0 }));
  points[15] = { x: 0.4, y: -0.5, z: -0.2 }; // 正面を向いた人の左手：画面の右・上・手前
  const f = fromLandmarks(points);
  assert.deepEqual(f.leftWrist, [0.4, 0.5, 0.2]);
  const g = { ...f, leftWrist: [0.8, 0.5, 0.2] };
  const filled = fillGaps([null, f, null, g, g]);
  assert.ok(Math.abs(filled[2].leftWrist[0] - 0.6) < 1e-9);
  assert.equal(filled[0].leftWrist[0], 0.4);
  assert.throws(() => fillGaps([null, null, f]), /見つけられません/);
});

test("こわれた・知らない形の踊りは使わない。保存した踊りは、同じ id のはじめからの踊りより先", () => {
  const dance = first[0];
  assert.ok(parseDance(dance));
  for (const bad of [null, {}, { ...dance, version: 2 }, { ...dance, id: "../a" }, { ...dance, beats: 7 }, { ...dance, frames: dance.frames.slice(1) }, { ...dance, frames: dance.frames.map((f, i) => (i === 3 ? [...f.slice(1), NaN] : f)) }]) assert.equal(parseDance(bad), null);
  const all = allDances([{ ...dance, name: "替えた" }, { broken: true }], first);
  assert.equal(all.length, first.length);
  assert.equal(all.find((d) => d.id === dance.id).name, "替えた");
});

test("踊りは、最後まで行くとはじめに戻る。曲のテンポが離れていれば、半分か倍で進める", () => {
  const dance = parseDance(first[0]);
  assert.deepEqual(danceAt(dance, 0), danceAt(dance, dance.beats));
  const near = (at) => Object.values(danceAt(dance, at));
  assert.ok(near(-1 / PER_BEAT / 10).every((v, i) => Math.abs(v - near(0)[i]) < 0.1));
  assert.equal(danceRate({ bpm: 120 }, 126), 1);
  assert.equal(danceRate({ bpm: 80 }, 160), 0.5);
  assert.equal(danceRate({ bpm: 160 }, 75), 2);
});

/** 曲を流して、コマごとの様子を渡す */
function listen(clock, seconds, { bpm = 120, dance = null, confidence = 0.6, free = () => true, allowed = () => true } = {}, each) {
  let sent = -1;
  for (let t = 0; t < seconds; t += DT) {
    if (t - sent >= 0.1) {
      sent = t;
      clock.setMusic({ playing: true, song: 1, bpm, phase: ((t * bpm) / 60) % 1, confidence, energy: 1, dance });
    }
    each?.(t, clock.update(DT, allowed(t), free(t)), clock);
  }
}

test("その曲で踊ると決めてある踊りは、数拍で拍ちょうどから始まり、曲が終わるまで続き、自然に終わる", () => {
  const dance = made(learnDance(dancer()));
  const c = new GrooveClock();
  c.setDances([dance]);
  let since = null;
  let gap = false;
  listen(c, 120, { dance: "test" }, (t, g) => {
    const k = g?.dance?.k ?? 0;
    if (k > 0.9) since ??= t;
    if (since !== null && k < 0.9) gap = true;
    // 踊りの拍と、曲の拍がそろっている
    if (g?.dance) assert.ok(Math.abs(g.dance.at - g.beat - Math.round(g.dance.at - g.beat)) < 1e-6);
  });
  assert.ok(since !== null && since < 8, `踊り始め ${since} 秒`);
  assert.ok(!gap);
  c.setMusic({ playing: false, song: 1, bpm: 0, phase: 0, confidence: 0, energy: 0, dance: null });
  const ks = [];
  for (let t = 0; t < 5; t += DT) ks.push(c.update(DT, true)?.dance?.k ?? 0);
  assert.ok(ks.every((k, i) => i === 0 || ks[i - 1] - k < 0.05), "急に止まらない");
  assert.equal(ks.at(-1), 0);
});

test("曲名があとから分かったときも、踊りに移る", () => {
  const c = new GrooveClock();
  c.setDances([made(learnDance(dancer()))]);
  listen(c, 30);
  let k = 0;
  listen(c, 8, { dance: "test" }, (_t, g) => (k = g?.dance?.k ?? 0));
  assert.ok(k > 0.9);
});

test("話しているあいだは踊りをやめてうなずき、終わるとまた踊る。ほかの動きが来たら、0.5 秒以内にやめる", () => {
  const c = new GrooveClock();
  c.setDances([made(learnDance(dancer()))]);
  const at = {};
  listen(c, 50, { dance: "test", free: (t) => t < 20 || t > 26, allowed: (t) => t < 40 }, (t, g) => {
    for (const mark of [19, 25, 35, 40.5]) if (Math.abs(t - mark) < DT / 2) at[mark] = { k: g?.dance?.k ?? 0, nod: g?.nod ?? 0 };
  });
  assert.ok(at[19].k > 0.9 && at[35].k > 0.9);
  assert.ok(at[25].k === 0 && at[25].nod > 0.2);
  assert.equal(at[40.5].k, 0);
});

test("腕：手がコートの中に入らず、向きが急に飛ばない", () => {
  const body = { half: 0.05, front: 0, shoulder: 0.1, arm: 0.3 };
  for (const side of [1, -1]) {
    let last = null;
    for (let i = 0; i <= 400; i++) {
      const a = (i / 400) * Math.PI;
      // 下ろした腕の前腕が、体の前を、片側から反対の側まで回る
      const upper = new Vector3(side * 0.1, -1, 0.2 * Math.sin(a));
      const fore = new Vector3(Math.cos(a), -0.3, Math.sin(a));
      fitArm(upper, fore, side, body);
      assert.ok(Math.abs(upper.length() - 1) < 1e-6 && Math.abs(fore.length() - 1) < 1e-6);
      assert.ok(side * upper.x > 0.3, "下ろした腕は体から離す");
      const x = side * body.shoulder + (upper.x + fore.x) * 0.15;
      const z = (upper.z + fore.z) * 0.15;
      assert.ok(Math.hypot(x, z) > 0.05, `手が体の中にある（${x.toFixed(3)}, ${z.toFixed(3)}）`);
      if (last) assert.ok(last.distanceTo(fore) < 0.35, `前腕が飛んだ ${last.distanceTo(fore).toFixed(2)}`);
      last = fore.clone();
    }
  }
});

/** 肩より胴と服が広く、頭が大きく、腕が短い体（NEMU. に近い大きさ。メートル） */
const SHAPE = { top: 0.1, step: 0.03, slices: Array.from({ length: 22 }, (_, i) => ({ x: i < 3 ? 0.07 : 0.15 + i * 0.002, front: 0.11, back: 0.1 })), head: { y: 0.3, z: 0.01, r: 0.136 }, upper: 0.155, fore: 0.156, arm: 0.04 };
const WIDE = { half: 0.05, front: 0, shoulder: 0.089, arm: 0.36, shape: SHAPE };
/** 直したあとの腕の、ひじ・前腕の真ん中・手首の場所（両肩の真ん中から） */
function armPoints(upper, fore, side) {
  const elbow = new Vector3(side * WIDE.shoulder, 0, 0).addScaledVector(upper, SHAPE.upper);
  const wrist = elbow.clone().addScaledVector(fore, SHAPE.fore);
  return { elbow, middle: elbow.clone().lerp(wrist, 0.5), wrist };
}

test("腕：体の太さを測ってあるモデルでは、手・前腕・ひじが体と頭の外に出て、向きが急に飛ばない", () => {
  // 踊った人の腕の向き（胸から見て）：胸の前を横切る・顔に手をやる・腰に手をやる・ばんざい
  const paths = [
    (a) => [[0.1, -1, 0.2 * Math.sin(a)], [Math.cos(a), -0.3, Math.sin(a)]],
    (a) => [[0.2, -0.9, 0.4], [-0.6 * Math.sin(a), 0.9, 0.3 * Math.cos(a)]],
    (a) => [[0.7, -0.6, -0.2 * Math.sin(a)], [-0.9, -0.2 - 0.5 * Math.sin(a), 0.1]],
    (a) => [[0.3 * Math.cos(a), 1, 0.1], [-0.3, 1, 0.2 * Math.sin(a)]],
  ];
  for (const side of [1, -1]) {
    for (const path of paths) {
      let last = null;
      for (let i = 0; i <= 300; i++) {
        const [u, f] = path((i / 300) * Math.PI);
        const upper = new Vector3(side * u[0], u[1], u[2]);
        const fore = new Vector3(side * f[0], f[1], f[2]);
        fitArmToBody(upper, fore, side, WIDE, SHAPE);
        assert.ok(Math.abs(upper.length() - 1) < 1e-6 && Math.abs(fore.length() - 1) < 1e-6);
        const at = armPoints(upper, fore, side);
        for (const [name, point] of Object.entries(at)) {
          // ひじは、肩のすぐ下では胴の幅の中にしか置けないので、少し入るのは許す
          const deep = pushOut(SHAPE, point.clone(), 0, side);
          assert.ok(deep < (name === "elbow" ? 0.4 : 0.02), `${name} が体の中 ${deep.toFixed(2)}（${i}）`);
        }
        if (last) assert.ok(last.distanceTo(at.wrist) < 0.04, `手が 1 コマで ${last.distanceTo(at.wrist).toFixed(3)} m 飛んだ（${i}）`);
        last = at.wrist;
      }
    }
  }
});

test("腕：両手を同じ所へ持っていく振りでは、手と手を重ねない。体の真ん中で合わせた手は、真ん中に来る", () => {
  // 踊った人は、肩幅が広い（体の真ん中から肩までが、腕の長さの 0.36）。両手を胸の前の真ん中で合わせる
  const dirs = (side) => [new Vector3(side * 0.1, -0.6, 0.75), new Vector3(-side * 0.82, 0.3, 0.45)];
  const wrists = [1, -1].map((side) => {
    const [upper, fore] = dirs(side);
    fitArmToBody(upper, fore, side, WIDE, SHAPE, 0.36);
    const alone = armPoints(upper, fore, side).wrist;
    // 反対の手も、同じ所（左右を入れかえた場所）に来る
    const [upper2, fore2] = dirs(side);
    fitArmToBody(upper2, fore2, side, WIDE, SHAPE, 0.36, new Vector3(-alone.x, alone.y, alone.z));
    return { alone, apart: armPoints(upper2, fore2, side).wrist };
  });
  // 1 本ずつなら、どちらの手も真ん中の近く（肩幅と腕の長さの比が違っても）
  for (const w of wrists) assert.ok(Math.abs(w.alone.x) < 0.04, `真ん中から ${w.alone.x.toFixed(3)} m`);
  const gap = wrists[0].apart.distanceTo(wrists[1].apart);
  assert.ok(gap > SHAPE.arm * 1.5 && gap < SHAPE.arm * 4, `手と手のあいだ ${gap.toFixed(3)} m`);
  assert.ok(wrists[0].apart.x > 0 && wrists[1].apart.x < 0, "左手は左、右手は右");
});

test("体の太さ：中にある点だけを、いちばん近い外へ出す。頭の中も出す", () => {
  const out = new Vector3(0.3, -0.2, 0);
  assert.equal(pushOut(SHAPE, out, 0.04, 1), 0);
  assert.deepEqual(out.toArray(), [0.3, -0.2, 0]);
  const chest = new Vector3(0.05, -0.2, 0.05);
  assert.ok(pushOut(SHAPE, chest, 0.04, 1) > 0.3);
  assert.equal(pushOut(SHAPE, chest.clone(), 0, 1), 0, "出したあとは、外");
  assert.ok(chest.z > 0.1 && chest.x > 0.05, "胸の前の左寄りの点は、前の左へ出る");
  const face = new Vector3(-0.02, 0.3, 0.05);
  assert.ok(pushOut(SHAPE, face, 0.04, -1) > 0.3);
  assert.ok(face.distanceTo(new Vector3(0, SHAPE.head.y, SHAPE.head.z)) > SHAPE.head.r);
  // 体の真ん中をまたいでも、出る先が飛ばない
  let last = null;
  for (let i = 0; i <= 100; i++) {
    const p = new Vector3(-0.1 + i * 0.002, -0.2, 0.02);
    pushOut(SHAPE, p, 0.04, 1);
    if (last) assert.ok(last.distanceTo(p) < 0.03, `${i}：${last.distanceTo(p).toFixed(3)} m 飛んだ`);
    last = p;
  }
});

/** 4 拍に 1 回、左脚を横へけり上げる人。arms は、腕も振るか */
function kicker({ bpm = 120, seconds = 20, fps = 60, high = 0.8 } = {}) {
  const frames = Array.from({ length: seconds * fps }, (_, i) => {
    const beat = ((i / fps) * bpm) / 60;
    const up = Math.max(0, Math.sin((Math.PI * beat) / 2)) ** 2 * high;
    const swing = 0.5 * Math.cos(Math.PI * beat);
    const arm = (side) => ({ shoulder: [side * 0.18, 1.4, 0], elbow: [side * 0.28, 1.4 - 0.28 * Math.cos(swing), 0.28 * Math.sin(swing)], wrist: [side * 0.32, 1.4 - 0.53 * Math.cos(swing), 0.53 * Math.sin(swing)] });
    const [l, r] = [arm(1), arm(-1)];
    // けり上げる側の腰が上がる
    const tilt = up * 0.2;
    const hip = [0.09 * Math.cos(tilt), 0.95 + 0.09 * Math.sin(tilt), 0];
    const dir = [Math.sin(up), -Math.cos(up), 0];
    const knee = hip.map((v, k) => v + dir[k] * 0.45);
    return {
      head: [0, 1.65, 0],
      leftShoulder: l.shoulder, leftElbow: l.elbow, leftWrist: l.wrist, rightShoulder: r.shoulder, rightElbow: r.elbow, rightWrist: r.wrist,
      leftHip: hip, leftKnee: knee, leftAnkle: knee.map((v, k) => v + dir[k] * 0.44),
      rightHip: [-0.09 * Math.cos(tilt), 0.95 - 0.09 * Math.sin(tilt), 0], rightKnee: [-0.09, 0.5, 0.02], rightAnkle: [-0.09, 0.06, 0],
    };
  });
  return { fps, frames };
}

test("脚：もも・すねの向きも覚え、横へけり上げた足が、元の踊りと同じくらい上がる。立っている足は床につく", () => {
  const learned = learnDance(kicker(), { bpm: 120, first: 0, sure: 1 });
  assert.equal(learned.frames[0].length, CHANNELS.length + LEG_CHANNELS.length + MORE_CHANNELS.length);
  const dance = made(learned);
  const actor = stand();
  actor.setDances([dance]);
  const rig = actor.body.rig.bones;
  const at = (bone) => bone.getWorldPosition(new Vector3());
  actor.root.updateWorldMatrix(true, true);
  const floor = at(rig.leftFoot).y;
  const leg = at(rig.leftUpperLeg).y - floor;
  let [lift, wide, low, jump, last] = [0, 0, Infinity, 0, null];
  for (let t = 0; t < 8 + (dance.beats * 60) / dance.bpm; t += DT) {
    play(actor, t, dance.bpm, dance.id);
    actor.update(DT);
    actor.root.updateWorldMatrix(true, true);
    const now = [at(rig.leftFoot), at(rig.rightFoot)];
    if (actor.grooveClock.inDance && t > 4) {
      lift = Math.max(lift, now[0].y - now[1].y);
      wide = Math.max(wide, Math.abs(now[0].x - now[1].x));
      low = Math.min(low, Math.min(now[0].y, now[1].y) - floor);
      if (last) jump = Math.max(jump, now[0].distanceTo(last[0]), now[1].distanceTo(last[1]));
    }
    last = now;
  }
  // 元の踊り：足首が、脚の長さの 0.3 上がり、横へ 0.7 出る（0.8 ラジアン。腰も傾く）
  assert.ok(lift > leg * 0.25, `足の上がり ${(lift / leg).toFixed(2)}`);
  assert.ok(wide > leg * 0.6, `横への開き ${(wide / leg).toFixed(2)}`);
  assert.ok(low > -0.015 && low < 0.02, `低いほうの足が、床から ${low.toFixed(3)} m`);
  assert.ok(jump < 0.12, `1 コマで ${jump.toFixed(3)} m 飛んだ`);
  actor.dispose?.();
});

test("脚の向きのない踊り（1 コマ 27 個）も、ある踊り（40 個）も、両手の間とかかとのある踊り（45 個）も読む。半端な数は読まない", () => {
  const row = (n) => Array.from({ length: n }, () => 0);
  const dance = (n) => parseDance({ version: 1, id: "t", name: "試し", songs: [], source: "test", bpm: 120, beats: 8, frames: Array.from({ length: 64 }, () => row(n)) });
  assert.ok(dance(CHANNELS.length));
  assert.equal(danceAt(dance(CHANNELS.length), 1).leftThighY, undefined);
  assert.equal(danceAt(dance(CHANNELS.length + LEG_CHANNELS.length), 1).leftThighY, 0);
  assert.equal(danceAt(dance(CHANNELS.length + LEG_CHANNELS.length), 1).handsX, undefined);
  assert.equal(danceAt(dance(CHANNELS.length + LEG_CHANNELS.length + MORE_CHANNELS.length), 1).leftHeel, 0);
  assert.equal(dance(CHANNELS.length + 12), null);
  assert.equal(dance(CHANNELS.length - 1), null);
});

test("動画のコマ：上げた脚を控えめに読んでいても、画面での見え方に合わせて直す。まっすぐ立つ脚は、読み取りが揺れても変えない", () => {
  const fps = 24;
  // 画面には、左脚を横へ 45 度・手前へも出した形が映っている。「体の大きさでの場所」は、25 度としか読めていない
  const pose = (side, forward, t) => {
    const dir = [Math.sin(side) * Math.cos(forward), -Math.cos(side) * Math.cos(forward), Math.sin(forward)];
    const wobble = 1 + 0.03 * Math.sin(t * 7);
    const hip = [0.1, 0.9, 0];
    const knee = hip.map((v, k) => v + dir[k] * 0.4 * wobble);
    return {
      head: [0, 1.6, 0], leftShoulder: [0.18, 1.4, 0], leftElbow: [0.2, 1.15, 0], leftWrist: [0.2, 0.9, 0], rightShoulder: [-0.18, 1.4, 0], rightElbow: [-0.2, 1.15, 0], rightWrist: [-0.2, 0.9, 0],
      leftHip: hip, leftKnee: knee, leftAnkle: knee.map((v, k) => v + dir[k] * 0.4 / wobble),
      rightHip: [-0.1, 0.9, 0], rightKnee: [-0.1, 0.5 * wobble + 0.9 * (1 - wobble), 0], rightAnkle: [-0.1, 0.1, 0],
    };
  };
  const up = (i) => (i >= 60 && i < 90 ? 1 : 0);
  const real = Array.from({ length: 150 }, (_, i) => pose(up(i) * 0.785, up(i) * 0.5, i));
  const read = Array.from({ length: 150 }, (_, i) => pose(up(i) * 0.44, up(i) * 0.1, i));
  const seen = real.map((f) => Object.fromEntries(Object.entries(f).map(([j, p]) => [j, [p[0] * 500, p[1] * 500, 0]])));
  const out = matchScreen(read, seen, fps);
  const dir = (f, a, b) => { const d = f[b].map((v, k) => v - f[a][k]); const l = Math.hypot(...d); return d.map((v) => v / l); };
  const want = dir(real[75], "leftHip", "leftKnee");
  const before = dir(read[75], "leftHip", "leftKnee");
  const got = dir(out[75], "leftHip", "leftKnee");
  assert.ok(Math.abs(before[1] - want[1]) > 0.2, "直す前は、上がり方が足りない");
  assert.ok(Math.abs(got[1] - want[1]) < 0.08 && Math.abs(got[0] - want[0]) < 0.08 && got[2] > 0.2, `直したあと ${got.map((v) => v.toFixed(2))}（本当は ${want.map((v) => v.toFixed(2))}）`);
  // 立っているあいだ（ひざの読み取りが 3% 揺れる）は、脚をまっすぐのまま
  for (const i of [10, 30, 120]) for (const [a, b] of [["leftHip", "leftKnee"], ["rightHip", "rightKnee"], ["rightKnee", "rightAnkle"]]) assert.ok(Math.abs(dir(out[i], a, b)[2]) < 0.05, `${i} ${a}`);
  // 胴・頭は変えない。骨の長さも変えない
  assert.deepEqual(out[75].head, read[75].head);
  assert.deepEqual(out[75].leftHip, read[75].leftHip);
  const long = (f) => Math.hypot(...f.leftKnee.map((v, k) => v - f.leftHip[k]));
  assert.ok(Math.abs(long(out[75]) - long(read[75])) < 1e-9);
});

function stand() {
  const stage = { width: 1600, height: 900, floorY: 850, scene: new Scene(), clipInside() {}, toWorld: (x, y) => new Vector3(x / PX_PER_METER, (900 - y) / PX_PER_METER, 0) };
  const actor = new Actor(stage, createPlaceholderBody());
  for (let t = 0; t < 1; t += DT) actor.update(DT);
  return actor;
}
const play = (actor, t, bpm, dance) => actor.setMusic({ playing: true, song: 7, bpm, phase: ((t * bpm) / 60) % 1, confidence: 0.6, energy: 1, dance });

for (const raw of [...first, ...stock, ...watchedDances]) {
  test(`体で踊る（${raw.name}）：足が床に沈まず、形が飛ばない`, () => {
    const actor = stand();
    actor.setDances([parseDance(raw)]);
    const bones = actor.body.poseObjects.filter((o) => o.children.length > 0);
    const rig = actor.body.rig.bones;
    const at = (bone) => bone.getWorldPosition(new Vector3());
    actor.root.updateWorldMatrix(true, true);
    const floor = at(rig.leftFoot).y;
    let danced = 0;
    let last = null;
    let low = Infinity;
    let jump = 0;
    const total = 8 + (raw.beats * 60) / raw.bpm;
    for (let t = 0; t < total; t += DT) {
      play(actor, t, raw.bpm, raw.id);
      actor.update(DT);
      actor.root.updateWorldMatrix(true, true);
      const now = { left: at(rig.leftFoot), right: at(rig.rightFoot), bones: bones.map(at) };
      if (actor.grooveClock.inDance) danced += DT;
      if (last && t > 1) {
        for (const side of ["left", "right"]) {
          low = Math.min(low, now[side].y - floor);
        }
        jump = Math.max(jump, ...now.bones.map((p, i) => p.distanceTo(last.bones[i])));
      }
      last = now;
    }
    assert.ok(danced > (raw.beats * 60) / raw.bpm - 1);
    assert.ok(low > -0.015, `足が ${low.toFixed(3)} m 沈んだ`);
    assert.ok(jump < 0.12, `1 コマで ${jump.toFixed(3)} m 飛んだ`);
    actor.dispose?.();
  });
}

test("本物の曲が流れていても、「踊ってみる」で 1 回り踊り、終わったら曲に戻る", () => {
  const actor = stand();
  const dance = parseDance(first[0]);
  const length = ((dance.beats + 6) * 60) / dance.bpm;
  let danced = 0;
  let t = 0;
  for (; t < 5; t += DT) { play(actor, t, 100); actor.update(DT); }
  actor.sampleDance(dance);
  for (const end = t + length; t < end; t += DT) { play(actor, t, 100); actor.update(DT); if (actor.grooveClock.inDance) danced += DT; }
  assert.ok(danced > length * 0.6, `${danced.toFixed(1)} 秒しか踊らなかった`);
  for (const end = t + 3; t < end; t += DT) { play(actor, t, 100); actor.update(DT); }
  assert.ok(Math.abs(actor.grooveClock.bpm - 100) < 1);
});

test("見本の途中でやめると、鳴り始めた曲にすぐ合わせる。曲がなければ、曲のふりも終わる", () => {
  for (const music of [true, false]) {
    const actor = stand();
    actor.sampleDance(parseDance(first[0]));
    let t = 0;
    for (; t < 6; t += DT) actor.update(DT);
    assert.ok(actor.inMusic && !actor.hearsMusic);
    if (music) play(actor, t, 100);
    assert.equal(actor.hearsMusic, music);
    actor.leaveSample();
    for (const end = t + 4; t < end; t += DT) {
      if (music) play(actor, t, 100);
      actor.update(DT);
    }
    assert.equal(actor.inMusic, music);
    if (music) assert.ok(Math.abs(actor.grooveClock.bpm - 100) < 1);
  }
});

test("ヘッドホンを着けていなくても、踊っているときに話しかけられたら、踊りをやめて聞く", () => {
  const actor = stand();
  actor.setDances([parseDance(first[0])]);
  actor.headphoneClock.put(false);
  let t = 0;
  for (; t < 10; t += DT) { play(actor, t, 120, first[0].id); actor.update(DT); actor.headphoneClock.worn = false; }
  assert.ok(actor.grooveClock.inDance);
  actor.askBack();
  for (const end = t + 2; t < end; t += DT) { play(actor, t, 120, first[0].id); actor.update(DT); }
  assert.ok(!actor.grooveClock.inDance);
});

test("踊っているときにつかまれたら、すぐ踊りをやめて応じる", () => {
  const actor = stand();
  actor.setDances([parseDance(first[0])]);
  let t = 0;
  for (; t < 10; t += DT) { play(actor, t, 120, first[0].id); actor.update(DT); }
  assert.ok(actor.grooveClock.inDance);
  actor.grab(actor.x, (actor.groundY + actor.headY) / 2);
  actor.dragTo(actor.x + 40, actor.groundY - 150);
  for (let end = t + 0.6; t < end; t += DT) { play(actor, t, 120, first[0].id); actor.update(DT); }
  assert.ok(actor.holding);
  assert.ok(!actor.grooveClock.inDance);
});

const SJIS = {
  センター: [0x83, 0x5a, 0x83, 0x93, 0x83, 0x5e, 0x81, 0x5b],
  上半身: [0x8f, 0xe3, 0x94, 0xbc, 0x90, 0x67],
  左腕: [0x8d, 0xb6, 0x98, 0x72],
  右腕: [0x89, 0x45, 0x98, 0x72],
  "左足ＩＫ": [0x8d, 0xb6, 0x91, 0xab, 0x82, 0x68, 0x82, 0x6a],
  "右足ＩＫ": [0x89, 0x45, 0x91, 0xab, 0x82, 0x68, 0x82, 0x6a],
};
/** MMD のモーションを作る。keys は [骨, コマ, 動き, 回転] */
function vmd(keys) {
  const out = new Uint8Array(54 + keys.length * 111);
  const view = new DataView(out.buffer);
  out.set(new TextEncoder().encode("Vocaloid Motion Data 0002"));
  view.setUint32(50, keys.length, true);
  keys.forEach(([bone, frame, move = [0, 0, 0], turn = [0, 0, 0, 1]], i) => {
    const at = 54 + i * 111;
    out.set(SJIS[bone], at);
    view.setUint32(at + 15, frame, true);
    [...move, ...turn].forEach((v, k) => view.setFloat32(at + 19 + k * 4, v, true));
    // 補間：MMD のはじめの形（まっすぐ）と、ゆっくり動き出してゆっくり止まる形
    for (let row = 0; row < 4; row++) for (let k = 0; k < 16; k++) out[at + 47 + row * 16 + k] = k + row < 16 ? [50, 0, 77, 127][Math.floor((k + row) / 4)] : 0;
  });
  return out.buffer;
}
const spin = (angle) => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];

test("MMD のモーション（VMD）を読む：左右・前後・腕・足ＩＫ", () => {
  const s = readVmd(vmd([
    ["上半身", 0], ["上半身", 60],
    ["左腕", 0], ["左腕", 30, undefined, spin(0.7)], ["左腕", 60, undefined, spin(0.7)],
    ["左足ＩＫ", 0], ["左足ＩＫ", 30, [0, 3, 0]], ["左足ＩＫ", 60, [0, 3, 0]],
    ["右足ＩＫ", 0], ["右足ＩＫ", 60],
  ]));
  assert.equal(s.fps, 30);
  assert.equal(s.frames.length, 61);
  const [a, b] = [s.frames[0], s.frames[45]];
  assert.ok(a.leftShoulder[0] > a.rightShoulder[0], "体の左が +X");
  assert.ok(a.leftWrist[1] < a.leftShoulder[1] - 2, "立っているときの腕は、ななめ下");
  assert.ok(b.leftWrist[1] > a.leftWrist[1] + 2, "腕が上がる");
  assert.ok(Math.abs(b.rightWrist[1] - a.rightWrist[1]) < 1e-6);
  assert.ok(b.leftAnkle[1] > a.leftAnkle[1] + 2.9, "足が上がる");
  assert.ok(b.leftKnee[2] > b.leftHip[2] + 1.5, "膝は前へ曲がる");
  assert.ok(Math.abs(b.rightKnee[2] - b.rightHip[2]) < 0.6);
});

test("MMD のモーションから踊りを覚え、テンポも読む", () => {
  const keys = [];
  for (let beat = 0; beat <= 40; beat++) {
    const side = beat % 2 ? 1 : -1;
    const frame = beat * 15;
    keys.push(["センター", frame, [side * 0.8, 0, 0]], ["上半身", frame, undefined, spin(side * 0.1)], ["左腕", frame, undefined, spin(0.4 + side * 0.4)], ["右腕", frame, undefined, spin(-0.4 + side * 0.4)]);
    keys.push(["左足ＩＫ", frame], ["右足ＩＫ", frame]);
  }
  const learned = learnDance(readVmd(vmd(keys)));
  assert.ok(Math.abs(learned.bpm - 120) < 1, `${learned.bpm} BPM`);
  assert.ok(parseDance({ version: 1, id: "mmd", name: "MMD", songs: [], source: "", ...learned }));
  const x = learned.frames.map((f) => f[CHANNELS.indexOf("x")]);
  assert.ok(Math.max(...x) - Math.min(...x) > 0.1, "左右に動く");
});

test("カメラだけの VMD や、VMD でないファイルは、わけを言って断る", () => {
  assert.throws(() => readVmd(vmd([])), /体の動きが入っていない/);
  assert.throws(() => readVmd(new ArrayBuffer(10)), /読めませんでした/);
  assert.throws(() => readVmd(vmd([["センター", 0], ["センター", 90]])), /体の動きが入っていない/);
});

test("練習用の踊りは、どれも出どころを書いてあり、はじめからの踊りと id が重ならない", () => {
  assert.ok(stock.length >= 8);
  for (const raw of stock) {
    const dance = parseDance(raw);
    assert.ok(dance, raw.id);
    assert.match(dance.source, /CMU.*0196217/);
    assert.ok(!first.some((f) => f.id === raw.id));
  }
});

test("ネムが自分で選んだ曲のしるしは、読み直しても残る", () => {
  const dance = parseDance({ ...first[0], songs: [{ title: "a", artist: "", own: true }, { title: "b", artist: "" }] });
  assert.deepEqual(dance.songs, [{ title: "a", artist: "", own: true }, { title: "b", artist: "" }]);
});

/** 曲を流して、踊っていた割合を返す。energy は時刻から大きさを決める */
function danceFor(seconds, music, energy = () => 1) {
  const actor = stand();
  actor.setDances(first.map(parseDance));
  const danced = [];
  for (let t = 0; t < seconds; t += DT) {
    const bpm = first[0].bpm;
    actor.setMusic({ playing: true, song: 7, bpm, phase: ((t * bpm) / 60) % 1, confidence: 0.6, energy: energy(t), ...music });
    actor.update(DT);
    const names = actor.motionNames;
    const name = { hype: "ani_曲に合わせてサビだけ踊る", some: "ani_曲に合わせて一部だけ踊る" }[music.part] ?? "ani_曲に合わせてフルで踊る";
    assert.deepEqual(names.filter((n) => n.endsWith("踊る")), actor.grooveClock.inDance ? [name] : []);
    if (actor.grooveClock.inDance) {
      assert.ok(!names.includes("ani_曲に乗る"), "踊っているあいだは「曲にノル」ではない");
      danced.push(t);
    }
  }
  return danced;
}

test("踊りを覚えていない曲では踊らず、曲に乗るだけにする", () => {
  assert.equal(danceFor(150, {}).length, 0);
});

test("フル・サビだけ・一部だけ：踊るところが変わる", () => {
  const dance = first[0].id;
  const share = (danced, seconds) => (danced.length * DT) / seconds;
  assert.ok(share(danceFor(60, { dance }), 60) > 0.8);
  // サビだけ：盛り上がるまでは踊らず、サビのあいだは踊り続け、終わったらやめる。
  // 届く大きさは、ここ 12 秒の平均との比（src-tauri/src/music/beat.rs）なので、サビが続くと 1 に戻っていく
  for (const loud of [1.25, 1.5]) {
    let mean = 1;
    const energy = (t) => {
      const now = t > 60 && t < 90 ? loud : 1;
      mean += (now - mean) * (DT / 12);
      return now / mean;
    };
    const hype = danceFor(130, { dance, part: "hype" }, energy);
    assert.ok(hype[0] > 60 && hype[0] < 74, `${hype[0]} 秒から踊った`);
    assert.ok(share(hype.filter((t) => t > hype[0] && t < 90), 90 - hype[0]) > 0.95, "サビの途中でやめた");
    assert.ok(hype.at(-1) < 120, `${hype.at(-1)} 秒まで踊った`);
  }
  // 一部だけ：踊るところと、踊らないところがある
  const some = share(danceFor(400, { dance, part: "some" }), 400);
  assert.ok(some > 0.02 && some < 0.75, `${some.toFixed(2)}`);
});

// 体ごと動かすと、たまたま腰かけていて、立つのを待つあいだ踊りが遅れる。ここは、拍と踊りの時計だけで確かめる
test("サビの始まりが分かっている曲：サビの頭が踊りのはじめの拍になり、1 回り踊ったら曲に乗るへ戻る", () => {
  for (const raw of [first[0], stock[0]]) {
    const g = new GrooveClock();
    g.setDances([parseDance({ ...raw, id: "a" })]);
    const { bpm, beats } = raw;
    const long = (beats * 60) / bpm;
    // 2 回目のサビは、1 回目のすぐあとに続く。3 回目は離れている
    const starts = [30, 30 + long, 30 + long * 2 + 25];
    // 曲の拍は、サビの頭でちょうどになる
    const beat = (t) => ((t - 30) * bpm) / 60;
    const at = (t) => t - (starts.findLast((s) => s <= t + 1) ?? starts[0]);
    const end = starts[2] + long;
    let worst = 0;
    for (let t = 0; t < end + 12; t += DT) {
      g.setMusic({ playing: true, song: 7, bpm, phase: ((beat(t) % 1) + 1) % 1, confidence: 0.6, energy: 1, dance: "a", part: "hype", chorus: at(t) });
      g.update(DT, true);
      const inside = starts.some((s) => t > s + 1.5 && t < s + long - 1.5);
      const outside = t < starts[0] - 1.2 || (t > starts[1] + long + 2 && t < starts[2] - 1.2) || t > end + 2;
      if (inside) {
        assert.ok(g.inDance, `${raw.id}：${t.toFixed(1)} 秒で踊っていない`);
        const off = (g.beat - g.dancing.from) * g.dancing.rate - ((at(t) * bpm) / 60);
        worst = Math.max(worst, Math.abs(off - Math.round(off / beats) * beats));
      }
      if (outside) assert.ok(!g.inDance, `${raw.id}：${t.toFixed(1)} 秒で踊った`);
    }
    assert.ok(worst < 0.75, `${raw.id}：${worst.toFixed(2)} 拍ずれた`);
  }
});

test("サビの途中へ早送りしても、その場所の振り付けから踊る", () => {
  const g = new GrooveClock();
  g.setDances([parseDance({ ...first[0], id: "a" })]);
  const { bpm, beats } = first[0];
  const run = (seconds, from) => {
    for (let t = 0; t < seconds; t += DT) {
      g.setMusic({ playing: true, song: 7, bpm, phase: ((((from + t) * bpm) / 60) % 1 + 1) % 1, confidence: 0.6, energy: 1, dance: "a", part: "hype", chorus: from + t });
      g.update(DT, true);
    }
    return ((from + seconds) * bpm) / 60;
  };
  run(20, -40);
  assert.ok(!g.inDance);
  const want = run(4, 2);
  assert.ok(g.inDance);
  const off = (g.beat - g.dancing.from) * g.dancing.rate - want;
  assert.ok(Math.abs(off - Math.round(off / beats) * beats) < 0.75, `${off.toFixed(2)} 拍ずれた`);
});

/** サビの頭が 0 秒の曲を from 秒目から流し、踊りに入った回数・最後のずれ（拍）・最後に踊っていた時刻を返す */
function chorusRun(raw, { bpm = raw.bpm, from = -20, seconds = 60, known = () => true, tempo = () => bpm, change = {}, shift = 0, heard = () => false }) {
  const g = new GrooveClock();
  g.setDances([parseDance({ ...raw, id: "a" })]);
  let [ins, was, off, last, next] = [0, false, 0, null, 0];
  for (let t = 0; t < seconds; t += DT) {
    const now = from + t;
    if (t >= next) {
      next += 0.1;
      g.setMusic({ playing: true, song: 1, bpm: known(t) ? tempo(t) : 0, phase: ((((now * bpm) / 60) % 1) + 1) % 1, confidence: known(t) ? 0.6 : 0, energy: 1, dance: "a", part: "hype", chorus: now + shift, chorusHeard: heard(t), ...(t >= (change.at ?? Infinity) ? change.music : {}) });
    }
    g.update(DT, true);
    if (g.inDance && !was) ins++;
    was = g.inDance;
    if (!was) continue;
    last = now;
    const at = ((now + shift) * bpm * danceRate(raw, bpm)) / 60;
    const d = (g.beat - g.dancing.from) * g.dancing.rate - at;
    if (at < raw.beats - 1) off = d - Math.round(d / raw.beats) * raw.beats;
  }
  return { ins, off, last };
}

test("踊っている途中で、曲の何秒目か分からなくなった・踊るところを変えたときも、踊り終わる", () => {
  for (const music of [{ chorus: null }, { chorus: null, part: "some", dance: null }]) {
    const { last } = chorusRun(first[0], { seconds: 90, change: { at: 25, music } });
    assert.ok(last > 0 && last < 20, `${last} 秒まで踊った`);
  }
});

test("サビの途中から聞き始めても、拍があとから分かっても、1 回だけ入って、ずれずに踊る", () => {
  for (const raw of [first[0], first[1], stock[0]]) {
    for (const [from, late] of [[2, 0], [3, 0], [2, 3]]) {
      const long = (raw.beats * 60) / raw.bpm;
      if (from + late + 4 > long * 0.7) continue;
      const { ins, off } = chorusRun(raw, { from, seconds: long + 5, known: (t) => t >= late });
      assert.equal(ins, 1, `${raw.id} ${from}+${late}`);
      assert.ok(Math.abs(off) < 0.75, `${raw.id} ${from}+${late}：${off.toFixed(2)} 拍ずれた`);
    }
  }
});

test("サビのどこかを音で聞き分けた曲では、拍に丸めず、聞き分けたとおりに踊る。途中で聞き分けられたら、踊りをやめずに寄せる", () => {
  const raw = first[0];
  // 聞き分けたサビの時刻が、拍の数え方と 0.3 拍ずれている
  const shift = (0.3 * 60) / raw.bpm;
  const long = (raw.beats * 60) / raw.bpm;
  const rounded = chorusRun(raw, { seconds: 20 + long - 3, shift });
  assert.ok(Math.abs(rounded.off) > 0.2, `聞き分けていなければ、拍に丸める（${rounded.off.toFixed(2)} 拍）`);
  const heard = chorusRun(raw, { seconds: 20 + long - 3, shift, heard: () => true });
  assert.equal(heard.ins, 1);
  assert.ok(Math.abs(heard.off) < 0.08, `${heard.off.toFixed(2)} 拍ずれた`);
  // サビに入って 3 秒たってから聞き分けられた
  const late = chorusRun(raw, { seconds: 20 + long - 3, shift, heard: (t) => t > 23 });
  assert.equal(late.ins, 1, "踊りをやめて入り直さない");
  assert.ok(Math.abs(late.off) < 0.08, `${late.off.toFixed(2)} 拍ずれた`);
  // 曲のテンポを 1.5% 速く測り違えていても、聞き分けた時刻は踊りの元のテンポで拍に直すので、サビの終わりまでずれない
  const fast = (t) => raw.bpm * 1.015;
  const byTempo = chorusRun(raw, { seconds: 20 + long - 3, tempo: fast });
  assert.ok(Math.abs(byTempo.off) > 0.06, `聞き分けていなければ、測ったテンポで数える（${byTempo.off.toFixed(2)} 拍）`);
  const sure = chorusRun(raw, { seconds: 20 + long - 3, tempo: fast, heard: () => true });
  assert.equal(sure.ins, 1);
  assert.ok(Math.abs(sure.off) < 0.08, `${sure.off.toFixed(3)} 拍ずれた`);
  // 聞き分けるのを待っているあいだ（サビは「まだ」と届く）は、音が大きくても踊り出さない。届かなければ、これまでどおり大きさで踊る
  const loud = (chorus) => chorusRun(raw, { seconds: 30, change: { at: 0, music: { chorus, energy: 1.6 } } }).ins;
  assert.equal(loud(-3600), 0);
  assert.ok(loud(null) >= 1);
});

test("サビの音の特徴：形の合うものだけを踊りに残す。覚えた踊りは、元の記録の何秒目から始まるかを返す", () => {
  const frames = Array.from({ length: 80 }, (_, i) => (i === 3 ? [] : Array.from({ length: 16 }, (_, b) => ((i * 7 + b * 3) % 40) - 20)));
  const sound = { version: 1, start: 0.28, frames };
  assert.deepEqual(parseDance({ ...first[0], sound }).sound, sound);
  assert.deepEqual(parseSound({ ...sound, extra: 1 }), sound);
  for (const broken of [null, { ...sound, version: 2 }, { ...sound, start: "0" }, { ...sound, frames: frames.slice(0, 10) }, { ...sound, frames: frames.map((f) => f.slice(0, 5)) }, { ...sound, frames: frames.map((f) => f.map((v) => v + 0.5)) }]) {
    assert.equal(parseSound(broken), null);
    assert.equal(parseDance({ ...first[0], sound: broken }).sound, undefined);
  }
  // はじめの拍が 0.5 秒目の記録：踊りは、その拍から数えて区切りのよい所から始まる
  const learned = learnDance(dancer({ seconds: 20 }), { bpm: 120, first: 0.5, sure: 1 });
  assert.ok(learned.from >= 0.5 && Math.abs(((learned.from - 0.5) / 0.5) % 1) < 1e-9, `${learned.from}`);
  // 音は、踊りの 4 秒前から、踊り終わりの 0.5 秒後までを切り出す
  const rate = 100;
  const cut = cutSound(new Float32Array(60 * rate), rate, { ...learned, from: 10, bpm: 120, beats: 16 });
  assert.equal(cut.samples.length, (4 + 8 + 0.5) * rate);
  assert.equal(cut.start, 4);
  const early = cutSound(new Float32Array(5 * rate), rate, { ...learned, from: 1, bpm: 120, beats: 16 });
  assert.equal(early.samples.length, 5 * rate);
  assert.equal(early.start, 1);
  // 左右の音は、平均して 1 本にする（NEMU. が聞く PC の音と同じ）
  assert.deepEqual([...mixDown([new Float32Array([1, 0, 0.5, 9]), new Float32Array([0, 0, 0.5, 9])], 3)], [0.5, 0, 0.5]);
  assert.deepEqual([...mixDown([new Float32Array([0.25, -0.5])], 10)], [0.25, -0.5]);
});

test("踊りの速さを選び分ける境目のテンポが揺れても、入りと抜けをくり返さない", () => {
  for (const edge of [2 ** -0.55, 2 ** 0.55]) {
    const bpm = first[0].bpm * edge;
    const { ins } = chorusRun(first[0], { bpm, seconds: 70, tempo: (t) => bpm * (1 + 0.012 * Math.sin(t * 2)) });
    assert.equal(ins, 1, edge.toFixed(2));
  }
});

test("サビの始まりは「1:02、2:45」のように書く。読めないものは受け取らない", () => {
  assert.deepEqual(readStarts("2:45、1:02.5"), [62.5, 165]);
  assert.deepEqual(readStarts("１：０２, 90"), [62, 90]);
  assert.deepEqual(readStarts(" "), []);
  assert.equal(readStarts("サビ"), null);
  assert.equal(writeStarts([62.5, 165, 5]), "1:02.5、2:45、0:05");
  assert.deepEqual(readStarts(writeStarts([62.5, 165])), [62.5, 165]);
  const dance = parseDance({ ...first[0], songs: [{ title: "a", artist: "", part: "hype", at: [90, "x", -1, 60] }, { title: "b", artist: "", at: [] }] });
  assert.deepEqual(dance.songs, [{ title: "a", artist: "", part: "hype", at: [60, 90] }, { title: "b", artist: "" }]);
});

test("サビだけ・一部だけの見本は、踊るところと曲に乗るところの両方を見せ、終わるとふつうに戻る", () => {
  for (const [part, name] of [["hype", "ani_曲に合わせてサビだけ踊る"], ["some", "ani_曲に合わせて一部だけ踊る"]]) {
    for (const raw of first) {
      const actor = stand();
      actor.sampleDancePart(parseDance(raw), part);
      const seen = { [name]: 0, "ani_曲に乗る": 0 };
      for (let t = 0; t < 40; t += DT) {
        actor.update(DT);
        for (const n of actor.motionNames) if (n in seen) seen[n] += DT;
      }
      for (const [n, time] of Object.entries(seen)) assert.ok(time > 4, `${raw.id} ${part}：${n} が ${time.toFixed(1)} 秒`);
    }
  }
});

test("サビだけの見本は、サビのあとで曲に乗るへ戻り、終わると見本の跡が残らない", () => {
  for (const raw of first) {
    const actor = stand();
    actor.sampleDancePart(parseDance(raw), "hype");
    const seen = [];
    let t = 0;
    for (; actor.grooveClock.trial && t < 90; t += DT) {
      const now = actor.grooveClock.dancePart ?? "groove";
      if (seen.at(-1)?.now !== now) seen.push({ now, t });
      actor.update(DT);
    }
    assert.deepEqual(seen.map((s) => s.now), ["groove", "hype", "groove"], raw.id);
    assert.ok(seen[1].t > 14 && t - seen[2].t > 2 && t < 90, `${raw.id}：${seen.map((s) => s.t.toFixed(1))} / ${t.toFixed(1)}`);
  }
});

test("踊りの見本の途中で別の見本を押すと、すぐに新しい見本に替わる", () => {
  const dance = parseDance(first[0]);
  const starts = [(a) => a.sampleDance(dance), (a) => a.sampleDancePart(dance, "hype"), (a) => a.sampleDancePart(dance, "some")];
  for (const start of starts) {
    const actor = stand();
    const run = (seconds) => { for (let t = 0; t < seconds; t += DT) actor.update(DT); };
    start(actor);
    for (let t = 0; t < 40 && !actor.grooveClock.inDance; t += DT) actor.update(DT);
    run(1);
    actor.sampleGroove("twist", 150);
    run(3);
    assert.ok(!actor.grooveClock.inDance && actor.motionNames.includes("ani_曲に乗る"));
    start(actor);
    run(3);
    actor.sampleDancePart(dance, "hype");
    run(3);
    assert.ok(!actor.grooveClock.inDance, "サビの前から踊った");
  }
});

test("踊るところ・テンポがはっきり読めなかったしるしは、読み直しても残る。知らない値は捨てる", () => {
  const dance = parseDance({ ...first[0], unsure: true, songs: [{ title: "a", artist: "", part: "hype" }, { title: "b", artist: "", part: "x" }] });
  assert.equal(dance.unsure, true);
  assert.deepEqual(dance.songs, [{ title: "a", artist: "", part: "hype" }, { title: "b", artist: "" }]);
});

test("踊っている途中で曲から外されたら、早めにやめて曲に乗る", () => {
  const actor = stand();
  actor.setDances(first.map(parseDance));
  let t = 0;
  for (; t < 20; t += DT) { play(actor, t, first[0].bpm, first[0].id); actor.update(DT); }
  assert.ok(actor.grooveClock.inDance);
  for (const end = t + 6; t < end; t += DT) { play(actor, t, first[0].bpm); actor.update(DT); }
  assert.ok(!actor.grooveClock.inDance);
});

test("踊っているあいだは、自分からヘッドホンに手をやらない（片手が踊りから外れない）", () => {
  const actor = stand();
  actor.setDances([parseDance(first[0])]);
  actor.wearHeadphones();
  let danced = 0;
  for (let t = 0; t < 90; t += DT) {
    play(actor, t, first[0].bpm, first[0].id);
    actor.update(DT);
    if (!actor.grooveClock.inDance || (danced += DT) < 3) continue;
    assert.ok(!actor.headphoneClock.active, `${t.toFixed(1)} 秒に手をやった`);
  }
  assert.ok(danced > 60);
});

test("動画を見て作った踊りは、2 本の曲で別々にあり、出どころを書いてあり、曲は使う人が決めるまで空", () => {
  assert.equal(allDances([], builtInDances).length, first.length + watchedDances.length, "読めない踊り・重なった id がある");
  const from = (name) => watchedDances.filter((d) => d.source.includes(name));
  assert.ok(from("心予報").length >= 4 && from("快晴").length >= 4);
  assert.equal(from("心予報").length + from("快晴").length, watchedDances.length);
  assert.ok(watchedDances.every((d) => d.songs.length === 0));
  // 腕の向きは、いつも長さ 1（手が届かない場所を書いても、腕が伸び縮みしない）
  for (const d of watchedDances) for (const f of d.frames) for (const bone of ["leftArm", "leftFore", "rightArm", "rightFore"]) {
    const size = Math.hypot(...["X", "Y", "Z"].map((axis) => f[CHANNELS.indexOf(bone + axis)]));
    assert.ok(Math.abs(size - 1) < 0.01, `${d.id} の ${bone} が ${size.toFixed(3)}`);
  }
});

/** 2 拍に 1 回、胸の前で手を打つ人。その場で立っている。hands は、画面の中の両手の間も渡すか */
function clapper({ bpm = 120, seconds = 20, fps = 60, hands = true } = {}) {
  const gap = (i) => 0.03 + 0.3 * (0.5 - 0.5 * Math.cos((Math.PI * (i / fps) * bpm) / 60));
  const frames = Array.from({ length: seconds * fps }, (_, i) => {
    const arm = (side) => ({ shoulder: [side * 0.18, 1.4, 0], elbow: [side * 0.27, 1.18, 0.12], wrist: [(side * gap(i)) / 2, 1.25, 0.32] });
    const [l, r] = [arm(1), arm(-1)];
    return {
      head: [0, 1.65, 0],
      leftShoulder: l.shoulder, leftElbow: l.elbow, leftWrist: l.wrist, rightShoulder: r.shoulder, rightElbow: r.elbow, rightWrist: r.wrist,
      leftHip: [0.09, 0.95, 0], leftKnee: [0.09, 0.5, 0.02], leftAnkle: [0.09, 0.06, 0],
      rightHip: [-0.09, 0.95, 0], rightKnee: [-0.09, 0.5, 0.02], rightAnkle: [-0.09, 0.06, 0],
    };
  });
  return { fps, frames, faced: true, ...(hands ? { hands: frames.map((_, i) => [gap(i) / 0.53, 0]) } : {}) };
}

test("手拍子：開いてから閉じきったところを、手を打ったところとして見つける。近いだけ・開かないままは、手拍子にしない", () => {
  const wave = (k) => 0.05 + 0.5 * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / 16));
  assert.deepEqual(findClaps(Array.from({ length: 49 }, (_, k) => wave(k))), [16, 32, 48]);
  assert.deepEqual(findClaps(Array.from({ length: 48 }, (_, k) => 0.1 + 0.02 * Math.sin(k))), [], "合わせたままの手");
  assert.deepEqual(findClaps(Array.from({ length: 48 }, (_, k) => 0.6 + 0.3 * Math.sin(k / 3))), [], "離れたままの手");
  // 形：ゆっくり開いて、速く打つ。打ったところは、手のひらが当たる長さ
  const at = 2;
  const rows = Array.from({ length: 49 }, (_, k) => [0, 0, wave(k), 0, 0]);
  assert.deepEqual(shapeClaps(rows, at), [16, 32, 48]);
  const size = (k) => Math.hypot(rows[k][at], rows[k][at + 1], rows[k][at + 2]);
  for (const k of [16, 32, 48]) {
    assert.ok(Math.abs(size(k) - HANDS_TOUCH) < 0.002, `打ったところ ${size(k)}`);
    assert.ok(size(k - 2) > 0.4, `打つ 2 区切り前は、まだ開いている（${size(k - 2).toFixed(2)}）`);
    assert.ok(size(k - 1) < size(k - 2) && size(k - 1) > HANDS_TOUCH);
  }
  assert.ok(size(17) < 0.2 && size(17) > HANDS_TOUCH, "打ったあとは、ゆっくり開く");
});

test("手拍子：続けて打っている所は、見落とした手拍子も、同じ間隔で並べ直す。手を合わせたままの所・1 回だけの手拍子は、そのまま", () => {
  // 1 拍おきに打つ人。読み取りでは、半分ほどが閉じきらず、時刻も 1 区切りずれる
  const read = (k) => {
    const beat = Math.floor((k + 4) / PER_BEAT);
    const u = (((k + 4) % PER_BEAT) - 4) / 4;
    const closed = beat % 2 === 0 ? 0.03 : 0.3;
    return closed + (0.4 - closed) * Math.abs(u) + (beat % 3 === 0 && k % PER_BEAT === 1 ? -0.05 : 0);
  };
  const gap = Array.from({ length: 10 * PER_BEAT + 1 }, (_, k) => (k < PER_BEAT || k > 9 * PER_BEAT ? 0.9 : read(k)));
  const alone = findClaps(gap);
  assert.ok(alone.length < 6, `1 つずつ見つけると、見落とす（${alone}）`);
  const train = clapTrains(gap, alone);
  assert.ok(train.length >= 7, `並べ直すと、ほぼ全部（${train}）`);
  train.slice(1).forEach((k, i) => assert.equal(k - train[i], PER_BEAT, "1 拍おき"));
  assert.ok(train.every((k) => k % PER_BEAT === 0), `打つ所は、拍の上（${train}）`);
  // 2 拍おきに打つ人は、2 拍おきのまま（あいだの拍で、手は開いている）
  const slow = Array.from({ length: 81 }, (_, k) => 0.05 + 0.45 * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / 16)));
  assert.deepEqual(clapTrains(slow, findClaps(slow)), [16, 32, 48, 64, 80]);
  // 手を合わせたまま（打っていない）・離れたまま
  const held = Array.from({ length: 64 }, (_, k) => 0.1 + 0.02 * Math.sin(k));
  assert.deepEqual(clapTrains(held, findClaps(held)), []);
  // 1 回だけの手拍子は、増やさない
  const once = Array.from({ length: 64 }, (_, k) => (Math.abs(k - 30) < 6 ? 0.03 + 0.07 * Math.abs(k - 30) : 0.45 + 0.02 * Math.sin(k)));
  assert.deepEqual(clapTrains(once, findClaps(once)), findClaps(once));
});

test("つま先の向き：画面の中で、つま先がかかとから横へ離れているほど、外へ開く。上げている足は、前後の床についていたときの向きでつなぐ", () => {
  const leg = 400;
  // 左足は 30 度開いたまま。右足は、はじめまっすぐ、いちど上げて、20 度内へ向けて下ろす
  const seen = Array.from({ length: 48 }, (_, i) => {
    const up = i >= 20 && i < 28;
    const right = i < 20 ? 0 : -20;
    const noise = (i % 3) - 1;
    return { foot: 900, leg, lift: [0, up ? 60 : 0], turn: [Math.sin((30 * Math.PI) / 180) * 0.27 * leg + noise, up ? 90 : Math.sin((right * Math.PI) / 180) * 0.27 * leg + noise] };
  });
  const toes = toesOut(seen, 24);
  assert.equal(toes.length, 48);
  const deg = (v) => (v * 180) / Math.PI;
  for (const [l] of toes) assert.ok(Math.abs(deg(l) - 30) < 1.5, `左 ${deg(l)}`);
  assert.ok(Math.abs(deg(toes[5][1])) < 1.5 && Math.abs(deg(toes[40][1]) + 20) < 1.5);
  // 上げているあいだは、読んだ値（90）を使わず、0 から −20 へなめらかに移る
  for (let i = 20; i < 28; i++) assert.ok(deg(toes[i][1]) <= 1.5 && deg(toes[i][1]) >= -21.5 && deg(toes[i][1]) <= deg(toes[i - 1][1]) + 0.01, `${i}: ${deg(toes[i][1])}`);
  assert.deepEqual(toesOut(seen.map(({ foot, leg }) => ({ foot, leg })), 24), [], "足先が読めない動画");
});

test("つま先の向き：覚えた踊りに入り（47 個）、腰が回っても、足先は覚えた向きのまま。読めなかった踊りは、これまでの 45 個", () => {
  const base = clapper();
  const turned = { ...base, toes: base.frames.map(() => [0.5, -0.2]) };
  const learned = learnDance(turned, { bpm: 120, first: 0, sure: 1 });
  const at = CHANNELS.length + LEG_CHANNELS.length + MORE_CHANNELS.length;
  assert.equal(learned.frames[0].length, at + TOE_CHANNELS.length);
  for (const f of learned.frames) assert.ok(Math.abs(f[at] - 0.5) < 0.01 && Math.abs(f[at + 1] + 0.2) < 0.01);
  assert.equal(learnDance(base, { bpm: 120, first: 0, sure: 1 }).frames[0].length, at);
  const dance = parseDance({ version: 1, id: "toes", name: "t", songs: [], bpm: learned.bpm, beats: learned.beats, source: "", frames: learned.frames });
  assert.ok(dance, "47 個の踊りも読める");
  assert.ok(Math.abs(danceAt(dance, 1.3).leftToe - 0.5) < 0.01);
});

test("表情：動画から覚えた踊りに、動きの大きさで決めた表情が付く。替えるのは 8 拍に 2 回まで", () => {
  const row = (v) => Array.from({ length: CHANNELS.length }, (_, c) => (c >= CHANNELS.indexOf("leftArmX") ? v : 0));
  // 8 拍ごとに、静か・よく動く・静か・よく動く
  const frames = Array.from({ length: 32 * PER_BEAT }, (_, k) => row(Math.floor(k / (8 * PER_BEAT)) % 2 === 1 ? Math.sin(k) : 0.01 * Math.sin(k)));
  const faces = facesOf(frames);
  assert.deepEqual(faces.map((f) => [f.at, f.expression]), [[0, ""], [10, "happy"], [16, ""], [26, "happy"], [29, "laugh"]]);
  assert.ok(faces.every((f, i) => i === 0 || f.at > faces[i - 1].at));
  for (let p = 0; p < 4; p++) assert.ok(faces.filter((f) => f.at >= p * 8 && f.at < p * 8 + 8).length <= 2);
  // 短い踊りは、ふだんの顔だけ
  assert.deepEqual(facesOf(frames.slice(0, 8 * PER_BEAT)).map((f) => f.expression), [""]);
  const learned = learnDance(clapper(), { bpm: 120, first: 0, sure: 1 });
  assert.ok(learned.faces.length >= 1 && parseDance({ version: 1, id: "f", name: "f", songs: [], bpm: 120, beats: learned.beats, source: "", frames: learned.frames, faces: learned.faces }).faces.length === learned.faces.length);
});

test("手拍子：覚えた踊りに、両手の間（45 個のうちの 3 個）が入り、手を打つ区切りで手のひらが当たる長さになる", () => {
  const learned = learnDance(clapper(), { bpm: 120, first: 0, sure: 1 });
  const at = CHANNELS.length + LEG_CHANNELS.length;
  assert.equal(learned.frames[0].length, at + MORE_CHANNELS.length);
  const gap = learned.frames.map((f) => Math.hypot(f[at], f[at + 1], f[at + 2]));
  const strikes = gap.flatMap((g, k) => (Math.abs(g - HANDS_TOUCH) < 0.002 ? [k] : []));
  assert.equal(strikes.length, learned.beats / 2, "2 拍に 1 回");
  strikes.slice(1).forEach((k, i) => assert.equal(k - strikes[i], 2 * PER_BEAT));
  for (const k of strikes.slice(1)) {
    assert.ok(gap[k - 2] > 0.4, `打つ前の開き ${gap[k - 2].toFixed(2)}`);
    // 開ききるまで、いちど開いた手を閉じない
    for (let j = k - 2 * PER_BEAT + 2; j <= k - 3; j++) assert.ok(gap[j] >= gap[j - 1] - 0.03, `${j} で閉じた（${gap[j - 1]} → ${gap[j]}）`);
  }
  // 右手を手前にした、ななめ（動画では奥行きが読めないので、足す）
  assert.ok(learned.frames[strikes[1] - 3][at + 2] < -0.05, `${learned.frames[strikes[1] - 3][at + 2]}`);
});

test("手拍子：両手は、打つところで当たり、その前に開く。手が体の中に入らない", () => {
  const dance = made(learnDance(clapper(), { bpm: 120, first: 0, sure: 1 }));
  const actor = stand();
  actor.body.bodyShape = { ...SHAPE, upper: 0.26, fore: 0.26 };
  actor.setDances([dance]);
  const rig = actor.body.rig.bones;
  const at = (bone) => bone.getWorldPosition(new Vector3());
  const seen = [];
  for (let t = 0; t < 8 + (2 * dance.beats * 60) / dance.bpm; t += DT) {
    play(actor, t, dance.bpm, dance.id);
    actor.update(DT);
    const clock = actor.grooveClock;
    if (!clock.inDance || clock.danceK < 1) continue;
    actor.root.updateWorldMatrix(true, true);
    const beat = (((clock.beat - clock.dancing.from) * clock.dancing.rate) % dance.beats + dance.beats) % dance.beats;
    seen.push({ beat, gap: at(rig.leftHand).distanceTo(at(rig.rightHand)), front: at(rig.leftHand).z - at(rig.leftUpperArm).z });
  }
  assert.ok(seen.length > 200);
  const col = CHANNELS.length + LEG_CHANNELS.length;
  const strike = dance.frames.findIndex((f) => Math.abs(Math.hypot(f[col], f[col + 1], f[col + 2]) - HANDS_TOUCH) < 0.002) / PER_BEAT;
  const near = (b, wide) => seen.filter((s) => Math.abs(((s.beat - strike - b + 1) % 2 + 2) % 2 - 1) < wide);
  const struck = Math.min(...near(0, 0.1).map((s) => s.gap));
  const open = Math.max(...near(-0.4, 0.15).map((s) => s.gap));
  assert.ok(struck < 0.06, `打ったときの手首の間 ${struck.toFixed(3)} m`);
  assert.ok(open > struck + 0.2, `打つ前の開き ${open.toFixed(3)} m`);
  assert.ok(Math.min(...seen.map((s) => s.front)) > 0.1, "手は、いつも胸の前");
  actor.dispose?.();
});

/** その場で、1 拍ごとに腰を左右へ動かす人（足は床の同じ所）を、腰を原点にして渡す。跳ぶ人は hop（m） */
function swayer({ bpm = 120, seconds = 20, fps = 60, hop = 0 } = {}) {
  const { frames } = dancer({ bpm, seconds, fps });
  const up = frames.map((_, i) => hop * Math.max(0, Math.sin((Math.PI * (i / fps) * bpm) / 60)) ** 2);
  const centered = frames.map((f) => {
    const hip = [(f.leftHip[0] + f.rightHip[0]) / 2, 0.95, 0];
    return Object.fromEntries(Object.entries(f).map(([j, p]) => [j, p.map((v, k) => v - hip[k])]));
  });
  return { fps, frames: standOnFloor(centered, up.map((v) => v / 0.9)), faced: true, up };
}

/** 踊らせて、踊りきっているあいだの、足・腰の場所を集める */
function feetOf(dance, turns = 2) {
  const actor = stand();
  actor.setDances([dance]);
  const rig = actor.body.rig.bones;
  const at = (bone) => bone.getWorldPosition(new Vector3());
  actor.root.updateWorldMatrix(true, true);
  const floor = at(rig.leftFoot).y;
  const seen = [];
  for (let t = 0; t < 8 + (turns * dance.beats * 60) / dance.bpm; t += DT) {
    play(actor, t, dance.bpm, dance.id);
    actor.update(DT);
    const clock = actor.grooveClock;
    if (!clock.inDance || clock.danceK < 1) continue;
    actor.root.updateWorldMatrix(true, true);
    const beat = (((clock.beat - clock.dancing.from) * clock.dancing.rate) % dance.beats + dance.beats) % dance.beats;
    seen.push({ beat, left: at(rig.leftFoot), right: at(rig.rightFoot), hips: at(rig.hips), pitch: [rig.leftFoot, rig.rightFoot].map((b) => new Vector3(0, 0, 1).applyQuaternion(b.getWorldQuaternion(new Quaternion())).y) });
  }
  actor.dispose?.();
  return { floor, seen };
}

test("足：腰を左右に動かしても、床についている足は、その場から動かない", () => {
  const learned = learnDance(swayer(), { bpm: 120, first: 0, sure: 1 });
  const { seen } = feetOf(made(learned));
  const range = (pick) => Math.max(...seen.map(pick)) - Math.min(...seen.map(pick));
  assert.ok(seen.length > 1000);
  assert.ok(range((s) => s.hips.x) > 0.08, `腰の動き ${range((s) => s.hips.x).toFixed(3)} m`);
  for (const foot of ["left", "right"]) {
    assert.ok(range((s) => s[foot].x) < 0.008, `${foot} の足が、横へ ${range((s) => s[foot].x).toFixed(4)} m 動いた`);
    // 足首は、かかとを上下させるぶんだけ前後に動く（つま先は動かない）
    assert.ok(range((s) => s[foot].z) < 0.02, `${foot} の足が、前後へ ${range((s) => s[foot].z).toFixed(4)} m 動いた`);
  }
});

/** 片足ずつ、かかとを上げて床のすぐ上を横へ踏み出して戻す人。2 拍ごとに、踏み出す足が入れかわる（動画と同じ 1 秒 24 コマ） */
function stepper({ bpm = 120, seconds = 20, fps = 24 } = {}) {
  const { frames } = dancer({ bpm, seconds, fps });
  const heels = [];
  const out = frames.map((f, i) => {
    const beat = ((i / fps) * bpm) / 60;
    const [side, sign] = beat % 4 < 2 ? ["right", -1] : ["left", 1];
    const far = 0.25 * Math.sin((Math.PI * (beat % 2)) / 2) ** 2;
    const move = (p, k) => [p[0] + sign * far * k, p[1] + 0.02 * k, p[2]];
    heels.push(side === "right" ? [0, 0.3] : [0.3, 0]);
    return { ...f, [`${side}Knee`]: move(f[`${side}Knee`], 0.5), [`${side}Ankle`]: move(f[`${side}Ankle`], 1) };
  });
  return { fps, frames: out, faced: true, heels };
}

test("足：止まっている足は、もう片方がかかとを上げて踏み出しても、乗る足が入れかわっても、床についたまま動かない", () => {
  const learned = learnDance(stepper(), { bpm: 120, first: 0, sure: 1 });
  const [ly, ry] = [NAMES_ALL.indexOf("leftFootY"), NAMES_ALL.indexOf("rightFootY")];
  // 乗る足が入れかわる所で、両足が浮かない（浮くと、跳んだとみなされて腰が止まる）
  const lifted = Math.max(...learned.frames.map((row) => Math.min(row[ly], row[ry])));
  assert.ok(lifted < 1e-3, `両足が ${lifted} 浮いた`);
  const { seen } = feetOf(made(learned));
  for (const [foot, from] of [["left", 0], ["right", 2]]) {
    const still = seen.filter((s) => s.beat % 4 > from + 0.3 && s.beat % 4 < from + 1.7);
    assert.ok(still.length > 300);
    const range = Math.max(...still.map((s) => s[foot].x)) - Math.min(...still.map((s) => s[foot].x));
    assert.ok(range < 0.015, `${foot} の足が、止まっているはずのあいだに、横へ ${range.toFixed(3)} m 動いた`);
  }
});

test("足：跳ぶと、両足が床を離れ、腰が上がる。踏み切りと着地では、かかとが上がる", () => {
  const learned = learnDance(swayer({ hop: 0.12 }), { bpm: 120, first: 0, sure: 1 });
  const { floor, seen } = feetOf(made(learned));
  const low = seen.map((s) => Math.min(s.left.y, s.right.y) - floor);
  assert.ok(Math.max(...low) > 0.1, `いちばん高いときの、低いほうの足首 ${Math.max(...low).toFixed(3)} m`);
  assert.ok(Math.min(...low) < 0.03, "着地する");
  const hips = seen.map((s) => s.hips.y);
  assert.ok(Math.max(...hips) - Math.min(...hips) > 0.09, `腰の上下 ${(Math.max(...hips) - Math.min(...hips)).toFixed(3)} m`);
  // つま先が下を向く（かかとが上がる）。足の裏を床につけたままにはしない
  const pitch = seen.map((s) => s.pitch[0]);
  assert.ok(Math.max(...pitch) < -0.05 && Math.min(...pitch) < -0.25, `足の向き ${Math.min(...pitch).toFixed(2)}〜${Math.max(...pitch).toFixed(2)}`);
  // 1 コマで飛ばない
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].hips.distanceTo(seen[i - 1].hips) < 0.03, `${seen[i].beat.toFixed(2)} 拍で腰が飛んだ`);
});

test("足：かかとの上がり方を読めなかった踊りは、拍に合わせてかかとを上下させる。脚の向きのない踊り（27 個）も同じ", () => {
  assert.equal(heelBob(0), 0);
  assert.ok(heelBob(0.5) > 0.15 && Math.abs(heelBob(3.5) - heelBob(0.5)) < 1e-9);
  const learned = learnDance(swayer(), { bpm: 120, first: 0, sure: 1 });
  const heel = CHANNELS.length + LEG_CHANNELS.length + MORE_CHANNELS.indexOf("leftHeel");
  learned.frames.forEach((f, k) => assert.ok(Math.abs(f[heel] - heelBob(k / PER_BEAT)) < 0.001));
  for (const width of [CHANNELS.length, CHANNELS.length + LEG_CHANNELS.length + MORE_CHANNELS.length]) {
    const { floor, seen } = feetOf(made({ ...learned, frames: learned.frames.map((f) => f.slice(0, width)) }), 1);
    const onBeat = seen.filter((s) => Math.abs(s.beat - Math.round(s.beat)) < 0.06);
    const off = seen.filter((s) => Math.abs(s.beat - Math.floor(s.beat) - 0.5) < 0.06);
    const mean = (list, pick) => list.reduce((sum, s) => sum + pick(s), 0) / list.length;
    const [down, up] = [mean(onBeat, (s) => s.left.y - floor), mean(off, (s) => s.left.y - floor)];
    assert.ok(down > 0.005 && up > down + 0.015, `${width} 個：足首の高さ 拍の頭 ${down.toFixed(3)} m、拍のあいだ ${up.toFixed(3)} m`);
    assert.ok(mean(off, (s) => s.pitch[0]) < mean(onBeat, (s) => s.pitch[0]) - 0.1, `${width} 個：つま先が下を向く`);
  }
});

test("動画：かかとの上がり方は、ふだんの見え方との差から読む。上げている足は読まない", () => {
  // 正面からは、足の裏を床につけていても、つま先がかかとより 20 px 下に映る。40〜48 コマめに、左のかかとを 40 px 上げる
  const seen = Array.from({ length: 96 }, (_, i) => ({ foot: 900, leg: 400, toe: 920, heel: [20 + (i >= 40 && i < 48 ? 40 : 0), 20 + (i >= 70 ? 60 : 0)], lift: [0, i >= 70 ? 100 : 0] }));
  const up = heelsUp(seen, 24);
  assert.ok(Math.abs(up[44][0] - Math.asin(40 / 400 / 0.22)) < 0.02, `${up[44][0]}`);
  assert.equal(up[20][0], 0);
  assert.equal(up[44][1], 0);
  assert.equal(up[80][1], 0, "上げている足");
  assert.deepEqual(heelsUp(seen.map(({ foot, leg }) => ({ foot, leg })), 24), [], "かかとが読めない動画");
});

test("動画：両手の間と腰の沈みは、画面の中の長さから読む（腕・脚がまっすぐ映った長さとの比）", () => {
  const frame = (gap, sink) => ({
    head: [0, 800, 0],
    leftShoulder: [40, 700, 0], leftElbow: [40, 600, 0], leftWrist: [gap / 2, 500, 0],
    rightShoulder: [-40, 700, 0], rightElbow: [-40, 600, 0], rightWrist: [-gap / 2, 500, 0],
    leftHip: [20, 400 - sink, 0], leftKnee: [20, 200 - sink / 2, 0], leftAnkle: [20, 0, 0],
    rightHip: [-20, 400 - sink, 0], rightKnee: [-20, 200 - sink / 2, 0], rightAnkle: [-20, 0, 0],
  });
  // 腕を下ろして立ち、とちゅうで少しのあいだ、手を近づけて沈む（脚は 400 px、腕は 200 px）
  const seen = Array.from({ length: 96 }, (_, i) => (i >= 40 && i < 52 ? { ...frame(80, 40), leftWrist: [10, 520, 0], rightWrist: [-10, 500, 0] } : frame(80, 0)));
  const hands = handsOnScreen(seen, 24);
  assert.ok(Math.abs(hands[10][0] - 80 / 200) < 0.01 && Math.abs(hands[10][1]) < 1e-9, `${hands[10]}`);
  assert.ok(Math.abs(hands[45][0] - 20 / 200) < 0.01 && Math.abs(hands[45][1] - 20 / 200) < 0.01, `${hands[45]}`);
  const sink = sinkOnScreen(seen, 24);
  assert.ok(sink[10] < 0.005 && Math.abs(sink[45] - 0.1) < 0.01, `${sink[10]}、${sink[45]}`);
});

test("動画：同じ高さの両足のうち、画面の中で止まっている足を、床についている足とみなす", () => {
  // 右足は止まったまま、左足を横へ出していく（腰が原点。足の高さは同じ）
  const at = (i) => 0.09 + 0.03 * i;
  const frames = Array.from({ length: 9 }, (_, i) => ({
    head: [0, 0.7, 0], leftShoulder: [0.18, 0.45, 0], leftElbow: [0.2, 0.2, 0], leftWrist: [0.2, 0, 0], rightShoulder: [-0.18, 0.45, 0], rightElbow: [-0.2, 0.2, 0], rightWrist: [-0.2, 0, 0],
    leftHip: [0.09, 0, 0], leftKnee: [(0.09 + at(i)) / 2, -0.45, 0], leftAnkle: [at(i), -0.89, 0],
    rightHip: [-0.09, 0, 0], rightKnee: [-0.09, -0.45, 0], rightAnkle: [-0.09, -0.89, 0],
  }));
  const seen = frames.map((f) => Object.fromEntries(Object.entries(f).map(([j, p]) => [j, [p[0] * 500, p[1] * 500, 0]])));
  const right = (out) => Math.abs(out.at(-1).rightAnkle[0] - out[0].rightAnkle[0]);
  assert.ok(right(standOnFloor(frames, [], seen, 24)) < 0.02, `止まっている右足が ${right(standOnFloor(frames, [], seen, 24)).toFixed(3)} m 動いた`);
  // 画面の中の場所がなければ、半分ずつ（これまでどおり）
  assert.ok(Math.abs(right(standOnFloor(frames)) - (0.03 * 8) / 2) < 0.01);
});

/** 骨ごとの動きのある踊り。腰を左右に出し、左の上腕を上げ下げするだけの、試験用の動き（1 拍 12.5 コマ。踊りの 0.5 拍前から、終わりの 0.3 拍前まで） */
function withTake(size, change = {}) {
  const learned = learnDance(dancer());
  const [perBeat, first] = [12.5, -0.5];
  const frames = Array.from({ length: Math.round((learned.beats - 0.3 - first) * perBeat) }, (_, i) => {
    const s = Math.sin((Math.PI * (first + i / perBeat)) / 2);
    const half = 0.4 + 0.3 * s;
    return [0.1 * s, -0.05, 0, 0, 0, 0, 1, 0, 0, Math.sin(half), Math.cos(half)].map((v) => Math.round(v * TAKE_UNIT));
  });
  return { version: 1, id: "test", name: "試し", songs: [], source: "test", ...learned, take: { size, bones: ["hips", "leftUpperArm"], perBeat, first, frames, ...change } };
}

test("1 曲まるごとの踊り：速い曲の 624 拍・5 分の音の特徴も読める。長すぎるものは読まない", () => {
  const row = first[0].frames[0];
  const whole = (beats) => ({ ...first[0], id: "whole", bpm: 170, beats, frames: Array.from({ length: beats * PER_BEAT }, () => row) });
  const sound = (n) => ({ version: 1, start: 0.24, frames: Array.from({ length: n }, (_, i) => Array.from({ length: 16 }, (_, b) => ((i * 7 + b * 3) % 40) - 20)) });
  const read = parseDance({ ...whole(624), sound: sound(6000) });
  assert.equal(read?.beats, 624);
  assert.equal(read.sound?.frames.length, 6000);
  assert.equal(parseDance(whole(1032)), null, "長すぎる踊り");
  assert.equal(parseSound(sound(7241)), null, "長すぎる音の特徴");
  // 動画から覚える踊りの長さは、これまでどおり 64 拍まで
  assert.ok(learnDance(dancer({ seconds: 90 })).beats <= 64);
});

test("骨ごとの動きと表情：形の合うものだけを残し、合わなければ、これまでの動きで踊れる", () => {
  const raw = withTake([1, 0.5]);
  const read = JSON.parse(JSON.stringify(parseDance(raw)));
  assert.deepEqual(read.take, raw.take);
  assert.deepEqual(parseDance(read), read, "保存して読み直しても同じ");
  const short = raw.take.frames.slice(0, -40);
  const flat = raw.take.frames.map((f) => f.with(6, 0));
  for (const change of [{ frames: short }, { frames: flat }, { bones: ["leftUpperArm", "hips", "head"] }, { bones: ["head", "leftUpperArm"] }, { bones: ["hips", "hips"] }, { perBeat: 0 }, { perBeat: NaN }, { first: 3 }, { size: [] }, { frames: raw.take.frames.map((f) => f.with(0, 0.5)) }]) {
    const dance = parseDance(withTake([1, 0.5], change));
    assert.ok(dance && dance.take === undefined, JSON.stringify(Object.keys(change)));
  }
  const faces = parseDance({ ...raw, faces: [{ at: 4, expression: "laugh" }, { at: 0, expression: "", mouth: { vowel: "a", level: 2, more: 1 } }, { at: 2, expression: "../x" }, { at: -1, expression: "cat" }, { at: 6, expression: "cat", mouth: { vowel: "x", level: 1 } }, null] }).faces;
  assert.deepEqual(faces, [{ at: 0, expression: "", mouth: { vowel: "a", level: 2 } }, { at: 4, expression: "laugh" }, { at: 6, expression: "cat" }]);
  const dance = { ...read, faces };
  assert.deepEqual([-1, 0, 3.9, 4, 100 * read.beats + 4.5].map((at) => faceAt(dance, at).expression), ["", "", "", "laugh", "laugh"]);
  assert.equal(faceAt({ ...read, faces: undefined }, 1), null);
});

test("骨ごとの動き：体つきの同じモデルでは、その形のとおりに踊り、終わりの形から自然に抜けて、腰が元の場所へ戻る", () => {
  const actor = stand();
  const { rig, danceSize } = actor.body;
  assert.ok(danceSize.length > 0);
  const raw = withTake(danceSize);
  const dance = parseDance(raw);
  actor.setDances([dance]);
  const { hips, leftUpperArm } = rig.bones;
  // 立っているあいだは、体の揺れを腰が少し遅れて追いかける（leg-spring.ts）ので、骨の元の場所で測る
  const home = actor.body.hipsRest.clone();
  const leg = rig.bones.leftLowerLeg.position.length() + rig.bones.leftFoot.position.length();
  const seconds = (dance.beats * 60) / dance.bpm;
  let [seen, jump, last, end] = [0, 0, null, 0];
  for (let t = -4; t < seconds + 4; t += DT) {
    actor.setMusic({ playing: true, song: 7, bpm: dance.bpm, phase: ((((t * dance.bpm) / 60) % 1) + 1) % 1, confidence: 0.6, energy: 1, dance: "test", part: "hype", chorus: t });
    actor.update(DT);
    // サビのあとに出ることのある、踊りから切り出した乗り方（part）は数えない
    const now = actor.grooveClock.dancing?.part ? null : actor.grooveClock.dancing;
    if (last) jump = Math.max(jump, hips.position.distanceTo(last));
    last = hips.position.clone();
    if (!now || actor.grooveClock.danceK < 1) {
      if (now && actor.grooveClock.danceK > 0 && t > 4) end = Math.max(end, t);
      continue;
    }
    seen++;
    const at = actor.grooveClock.danceAt;
    const x = 0.1 * Math.sin((Math.PI * Math.min(at, dance.beats - 0.3)) / 2);
    assert.ok(Math.abs((hips.position.x - home.x) / leg - x) < 0.003, `${at.toFixed(2)} 拍め：腰 ${((hips.position.x - home.x) / leg).toFixed(3)}（${x.toFixed(3)}）`);
    assert.ok(Math.abs(2 * Math.asin(leftUpperArm.quaternion.z) - (0.8 + 6 * x)) < 0.02, `${at.toFixed(2)} 拍め：腕`);
  }
  assert.ok(seen > (seconds - 3) / DT, `踊っていたのは ${(seen * DT).toFixed(1)} 秒`);
  assert.ok(end > seconds - 1 && end < seconds + 1.5, `抜け終わり ${end.toFixed(1)} 秒`);
  assert.ok(jump < leg * 0.03, `腰が 1 コマで ${jump.toFixed(3)} m 飛んだ`);
  assert.ok(hips.position.distanceTo(home) < 1e-9);
  actor.dispose?.();
});

test("サビごとの踊り方：上半身だけの動きは、そのサビに入るときに選び、踊り終わるまで替えない", () => {
  const actor = stand();
  const { rig, danceSize } = actor.body;
  const raw = withTake(danceSize);
  // 上半身だけのほうは、腰を横へ動かさない
  const upper = { ...raw.take, frames: raw.take.frames.map((f) => f.with(0, 0)) };
  const songs = [{ title: "a", artist: "", part: "hype", at: [10, 90], each: ["upper", "full"] }];
  const dance = parseDance({ ...raw, songs, upper });
  assert.deepEqual(dance.upper, upper);
  assert.deepEqual(dance.songs[0].each, ["upper", "full"]);
  assert.equal(parseDance({ ...raw, songs: [{ ...songs[0], each: ["upper", "x"] }] }).songs[0].each, undefined);
  assert.equal(parseDance({ ...raw, upper: { ...upper, perBeat: 0 } }).upper, undefined);
  assert.equal(parseDance({ ...raw, upper: { ...upper, size: upper.size.map((v) => v * 2) } }).upper, undefined, "体つきが take と違う");
  assert.equal(parseDance({ ...raw, take: undefined, upper }).upper, undefined, "全身の動きがなければ、上半身だけの動きも使わない");
  const home = rig.bones.hips.position.clone();
  const moved = (d, isUpper) => {
    applyTake(rig, d, 1, 1, home, isUpper);
    return Math.abs(rig.bones.hips.position.x - home.x);
  };
  assert.ok(moved(dance, false) > 0.01);
  assert.ok(moved(dance, true) < 1e-6);
  assert.ok(moved(parseDance(raw), true) > 0.01, "上半身だけの動きがなければ、全身で踊る");
  for (const first of [true, false]) {
    const g = new GrooveClock();
    g.setDances([dance]);
    const seen = new Set();
    for (let t = -4; t < (dance.beats * 60) / dance.bpm; t += DT) {
      // 途中で届く値が変わっても、踊り方は変わらない
      g.setMusic({ playing: true, song: 1, bpm: dance.bpm, phase: ((((t * dance.bpm) / 60) % 1) + 1) % 1, confidence: 0.6, energy: 1, dance: "test", part: "hype", chorus: t, upper: t < 3 ? first : !first });
      g.update(DT, true);
      if (g.dancing && !g.dancing.part) seen.add(g.dancing.upper);
    }
    assert.deepEqual([...seen], [first]);
  }
  actor.dispose?.();
});

test("骨ごとの動き：コマとコマのあいだで、骨と腰の速さが急に変わらない", () => {
  const { rig, danceSize } = stand().body;
  const raw = withTake(danceSize);
  // 1 コマおきに符号を裏返しても、同じ向きとして混ざる
  const frames = raw.take.frames.map((f, i) => (i % 2 ? f.map((v, k) => (k < 3 ? v : -v)) : f));
  const dance = parseDance(withTake(danceSize, { frames }));
  const { hips, leftUpperArm } = rig.bones;
  const home = hips.position.clone();
  const at = (beat) => {
    applyTake(rig, dance, beat, 1, home);
    return { x: hips.position.x, arm: 2 * Math.asin(leftUpperArm.quaternion.z * Math.sign(leftUpperArm.quaternion.w)) };
  };
  // コマの前と後の速さの差。直線でつなぐと、この差がコマのたびに出る
  const [e, kinks] = [1e-3, { x: 0, arm: 0 }];
  for (let i = 10; i < 30; i++) {
    const beat = raw.take.first + i / raw.take.perBeat;
    const [a, b, c] = [at(beat - e), at(beat), at(beat + e)];
    for (const key of ["x", "arm"]) kinks[key] = Math.max(kinks[key], Math.abs(c[key] - 2 * b[key] + a[key]) / e);
  }
  assert.ok(kinks.arm < 0.02, `腕 ${kinks.arm.toFixed(3)} rad/拍`);
  assert.ok(kinks.x < 0.005, `腰 ${kinks.x.toFixed(4)} m/拍`);
});

test("骨ごとの動き：体つきの違うモデル・踊りから切り出した乗り方・座っているときは使わない", () => {
  const { danceSize } = stand().body;
  const dance = parseDance(withTake(danceSize));
  const groove = (more = {}, legs = 1) => ({ legs, dance: { dance, k: 0.6, at: 1, ...more } });
  assert.equal(takeAmount(groove(), danceSize), 0.6);
  assert.equal(takeAmount(groove({ stay: true }), danceSize), 0);
  assert.equal(takeAmount(groove({}, 0), danceSize), 0);
  assert.equal(takeAmount(groove(), danceSize.map((v, i) => (i === 3 ? v + 0.1 : v))), 0);
  assert.equal(takeAmount(groove(), []), 0);
  assert.equal(takeAmount(null, danceSize), 0);
});

test("骨ごとの動き：続けてもう 1 回りするとき、終わりの形からはじめの形へなめらかに移る", () => {
  const { rig, danceSize } = stand().body;
  const dance = parseDance(withTake(danceSize));
  const home = rig.bones.hips.position.clone();
  let [last, jump] = [null, 0];
  for (let at = dance.beats - 1; at < dance.beats + 2; at += 1 / 30) {
    applyTake(rig, dance, at, 1, home);
    if (last) jump = Math.max(jump, rig.bones.hips.position.distanceTo(last));
    last = rig.bones.hips.position.clone();
  }
  assert.ok(jump < 0.02, `${jump.toFixed(3)} m`);
});

test("骨ごとの動き：上げた足は、抜けるとき、横を先に寄せてから真上から下ろす。床についている足は、そのままにする", () => {
  const { rig, danceSize } = stand().body;
  const raw = withTake(danceSize);
  // 左のももを横へ 0.9 rad 上げたままの動き
  const half = 0.45;
  const frames = raw.take.frames.map(() => [0, 0, 0, 0, 0, 0, 1, 0, 0, Math.sin(half), Math.cos(half)].map((v) => Math.round(v * TAKE_UNIT)));
  const dance = parseDance(withTake(danceSize, { bones: ["hips", "leftUpperLeg"], frames }));
  const { hips, leftFoot, rightFoot, leftUpperLeg } = rig.bones;
  const home = hips.position.clone();
  const spot = (bone) => bone.getWorldPosition(new Vector3());
  const from = [spot(leftFoot), spot(rightFoot)];
  const before = leftUpperLeg.quaternion.clone();
  const at = (k) => landing(rig, dance, 4, k, home, from, 0);
  const full = at(1).spots[0];
  assert.ok(full.y - from[0].y > 0.1, `${(full.y - from[0].y).toFixed(3)} m`);
  assert.equal(at(1).weight, 0);
  assert.equal(at(0.5).weight, 1);
  assert.equal(at(0.5).spots[1], null);
  const part = (k, axis) => (at(k).spots[0][axis] - from[0][axis]) / (full[axis] - from[0][axis]);
  assert.ok(Math.abs(part(0.2, "y") - 0.2) < 1e-6);
  assert.ok(Math.abs(part(0.2, "x") - 0.04) < 1e-6);
  assert.ok(leftUpperLeg.quaternion.angleTo(before) < 1e-6 && hips.position.distanceTo(home) < 1e-9, "骨は動かさない");
});

// 見て覚える（決定 062）：間隔のそろっていない画像から、人が映っていた区間の踊りを作る
{
  const JOINT_NAMES = ["head", "leftShoulder", "leftElbow", "leftWrist", "rightShoulder", "rightElbow", "rightWrist", "leftHip", "leftKnee", "leftAnkle", "rightHip", "rightKnee", "rightAnkle"];
  /** t 秒目の人：2 Hz（120 BPM）で両腕を上下に振る。画面の中の場所も、同じ形で作る */
  const person = (t) => {
    const swing = Math.sin(Math.PI * 2 * 2 * t) * 0.3;
    const at = { head: [0, 1.6, 0], leftShoulder: [0.2, 1.4, 0], leftElbow: [0.45, 1.4 + swing * 0.5, 0], leftWrist: [0.7, 1.4 + swing, 0], rightShoulder: [-0.2, 1.4, 0], rightElbow: [-0.45, 1.4 + swing * 0.5, 0], rightWrist: [-0.7, 1.4 + swing, 0], leftHip: [0.1, 0.9, 0], leftKnee: [0.1, 0.5, 0], leftAnkle: [0.1, 0.1, 0], rightHip: [-0.1, 0.9, 0], rightKnee: [-0.1, 0.5, 0], rightAnkle: [-0.1, 0.1, 0] };
    const seen = Object.fromEntries(JOINT_NAMES.map((j) => [j, [at[j][0] * 300 + 480, at[j][1] * 300 - 600, 0]]));
    return { frame: at, seen, foot: 570, leg: 240 };
  };

  test("人が映っていたいちばん長い区間を選ぶ。2 秒より長く見えなければ、そこで切る", () => {
    const times = Array.from({ length: 300 }, (_, i) => i * 0.1);
    // 0〜5 秒は映っている、5〜9 秒はいない、9〜25 秒は映っている（途中で 1 秒だけ見失う）、25 秒からいない
    const seen = times.map((t) => t < 5 || (t >= 9 && t < 25 && !(t >= 15 && t < 16)));
    const [from, to] = longestSeen(times, seen);
    assert.ok(Math.abs(from - 9) < 0.11 && Math.abs(to - 24.9) < 0.11, `${from}〜${to}`);
    assert.equal(longestSeen(times, times.map(() => false)), null);
  });

  test("間隔のそろっていない画像を、決まった間隔に並べ直す。遠い画像はつながない", () => {
    // 0.05〜0.09 秒おきに撮れた（ばらばら）。3 秒目から 0.5 秒、撮れなかった
    const times = [];
    for (let t = 0, i = 0; t < 6; t += 0.05 + ((i++ * 7) % 5) * 0.01) if (t < 3 || t > 3.5) times.push(t);
    const found = times.map((t) => person(t));
    const grid = onGrid(times, found, 0.5, 5.5);
    assert.equal(grid.length, 120);
    let worst = 0;
    grid.forEach((g, i) => {
      const t = 0.5 + (i + 0.5) / 24;
      if (t > 3.12 && t < 3.38) return assert.equal(g, null, `${t} 秒目は撮れていない`);
      // 撮れなかった所のすぐ前後は、近いほうの画像をそのまま使う
      if (!g || (t > 2.9 && t < 3.6)) return;
      worst = Math.max(worst, Math.abs(g.frame.leftWrist[1] - person(t).frame.leftWrist[1]));
    });
    assert.ok(grid.filter(Boolean).length > 105);
    // あいだを取るので、時刻のずれが動きのずれにならない（となりの画像をそのまま使うと、0.1 ほどずれる）
    assert.ok(worst < 0.05, `いちばんずれた所: ${worst}`);
  });

  test("見た画像と、そのとき鳴っていた音から、踊りとサビの音の特徴のもとを作る", async () => {
    // 3 秒目から 23 秒目まで人が映っている。1 秒に 15 枚ほど
    const times = Array.from({ length: 400 }, (_, i) => i * 0.066 + (i % 3) * 0.004);
    const found = times.map((t) => (t >= 3 && t <= 23 ? person(t) : null));
    const made = seenSkeleton(times, found);
    assert.ok(made && Math.abs(made.from - 3) < 0.1 && Math.abs(made.to - 23) < 0.1, JSON.stringify(made && [made.from, made.to]));
    assert.equal(made.skeleton.frames.length, Math.floor((made.to - made.from) * 24));
    // 音：120 BPM で打つ。はじめの拍は、区間のはじめから 0.2 秒
    const rate = 16000;
    const samples = new Float32Array(rate * 20);
    for (let beat = 0; beat * 0.5 + 0.2 < 20; beat++) {
      const start = Math.round((beat * 0.5 + 0.2) * rate);
      for (let n = 0; n < 800 && start + n < samples.length; n++) samples[start + n] = Math.sin(n * 0.5) * Math.exp(-n / 200) * 0.8;
    }
    const { learned, unsure, soundSure } = await learnWithSound(made.skeleton, { rate, samples });
    assert.equal(unsure, false);
    assert.ok(soundSure >= BEAT_SURE, `拍のはっきりさ: ${soundSure}`);
    // 話し声に似せた音（長さも間もふぞろいな、短い音の並び）では、拍がはっきりしない（見て覚えるは、これを踊りにしない）
    const talk = new Float32Array(rate * 20);
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let t = 0; t < 20; ) {
      const [len, gap, f, a] = [0.08 + rnd() * 0.25, rnd() < 0.15 ? 0.3 + rnd() * 0.6 : rnd() * 0.08, 120 + rnd() * 200, 0.2 + rnd() * 0.5];
      for (let i = Math.round(t * rate); i < Math.min(talk.length, Math.round((t + len) * rate)); i++) talk[i] = Math.sin((i * f * 6.283) / rate) * a * Math.sin((Math.PI * (i / rate - t)) / len);
      t += len + gap;
    }
    const spoken = (await learnWithSound(made.skeleton, { rate, samples: talk })).soundSure;
    assert.ok(spoken < BEAT_SURE, `話し声の拍のはっきりさ: ${spoken}`);
    assert.ok(Math.abs(learned.bpm - 120) < 1.5, `テンポ: ${learned.bpm}`);
    assert.ok(learned.beats >= 8 && learned.frames.length === learned.beats * PER_BEAT);
    // 短すぎれば覚えない
    assert.equal(seenSkeleton(times, times.map((t) => (t >= 3 && t <= 9 ? person(t) : null))), null);
  });

  test("読み取った関節の点を残しておけば、あとで同じ踊りを解き直せる", async () => {
    const times = Array.from({ length: 400 }, (_, i) => i * 0.066 + (i % 3) * 0.004);
    const found = times.map((t) => (t >= 3 && t <= 23 ? person(t) : null));
    const made = seenSkeleton(times, found);
    const rate = 16000;
    const samples = new Float32Array(rate * 20);
    for (let beat = 0; beat * 0.5 + 0.2 < 20; beat++) {
      const start = Math.round((beat * 0.5 + 0.2) * rate);
      for (let n = 0; n < 800 && start + n < samples.length; n++) samples[start + n] = Math.sin(n * 0.5) * Math.exp(-n / 200) * 0.8;
    }
    // 見た直後：下書きの踊りと、残す点（拍も一緒に残す。音は残さない）
    const { learned, beat } = await learnWithSound(made.skeleton, { rate, samples });
    assert.ok(beat && Math.abs(beat.bpm - 120) < 1.5);
    const take = packTake(times, found, beat, learned.from);
    const kept = { version: 1, id: "watch-a", name: "見て覚えた踊り", songs: [{ title: "曲", artist: "" }], bpm: learned.bpm, beats: learned.beats, source: "", frames: learned.frames, faces: learned.faces, sound: { version: 1, start: 1, frames: [] } };
    // ファイルに書いて読み直しても、同じ点（数を丸めるので、もとの 1 万分の 1 まで）
    const notes = parseNotes(JSON.parse(JSON.stringify({ version: 1, solver: SOLVER, takes: [take] })));
    assert.ok(notes && notes.takes[0].found.length === 400 && notes.takes[0].found[0] === null);
    const size = JSON.stringify(notes).length;
    assert.ok(size < 1.5e6, `点の大きさ: ${size} バイト（26 秒・400 枚）`);
    // 解き直すと、下書きとほぼ同じ動きになる（丸めのぶんだけ違う）。名前・曲・音の特徴は、そのまま
    const again = resolveDance(kept, notes);
    assert.ok(again);
    assert.equal(again.frames.length, kept.frames.length);
    let worst = 0;
    again.frames.forEach((row, k) => row.forEach((v, c) => (worst = Math.max(worst, Math.abs(v - kept.frames[k][c])))));
    assert.ok(worst < 0.02, `下書きとの違い: ${worst}`);
    assert.deepEqual([again.id, again.name, again.songs, again.sound, again.bpm], [kept.id, kept.name, kept.songs, kept.sound, kept.bpm]);
    // 2 本めの点（同じ踊りを、0.5 秒あとから撮った）も、見たときと同じように混ぜる
    const second = times.map((t) => (t >= 3 && t <= 23 ? person(t + 0.5) : null));
    const two = resolveDance(kept, { ...notes, takes: [take, { ...packTake(times, second, beat, learned.from), shift: 0.5 }] });
    assert.equal(two.seen, 2);
    // 違う長さに解けた・点が短すぎる・読めない点では、解き直さない（踊りは、そのまま）
    assert.equal(resolveDance({ ...kept, beats: kept.beats * 2 }, notes), null);
    assert.equal(solveTake({ ...take, found: take.found.map((f, i) => (times[i] < 9 ? f : null)) }), null);
    assert.equal(resolveDance(kept, { ...notes, takes: [{ ...take, from: take.from + 1 }] }), null, "前と違う所から始まるなら、音の特徴と合わない");
    for (const bad of [null, {}, { version: 2, solver: 1, takes: [take] }, { version: 1, solver: 1, takes: [] }, { version: 1, solver: 1, takes: [{ ...take, at: take.at.slice(1) }] }, { version: 1, solver: 1, takes: [{ ...take, found: [{ frame: {} }, ...take.found.slice(1)] }] }, { version: 1, solver: 1, takes: [{ ...take, beat: { bpm: 0, first: 0, sure: 1 } }] }]) {
      assert.equal(parseNotes(bad), null, JSON.stringify(bad)?.slice(0, 60));
    }
  });

  test("確かめる画像は、全体から間をそろえて選ぶ", () => {
    const items = Array.from({ length: 60 }, (_, i) => i);
    assert.deepEqual(spread(items, 6), [5, 15, 25, 35, 45, 55]);
    assert.deepEqual(spread([1, 2], 6), [1, 2]);
  });
}

test("関節の速さが、急に変わらない：はじめから入っている踊りの腕と脚", () => {
  const bones = ["leftUpperArm", "leftLowerArm", "rightUpperArm", "rightLowerArm", "leftUpperLeg", "leftLowerLeg", "leftFoot", "rightUpperLeg", "rightLowerLeg", "rightFoot"];
  const rough = [];
  for (const raw of [...first, ...stock]) {
    const actor = stand();
    actor.body.bodyShape = { ...SHAPE, upper: 0.26, fore: 0.26 };
    actor.setDances([parseDance(raw)]);
    const was = {};
    const worst = { arm: 0, leg: 0 };
    let danced = 0;
    for (let t = 0; t < 8 + (raw.beats * 60) / raw.bpm; t += DT) {
      play(actor, t, raw.bpm, raw.id);
      actor.update(DT);
      const { inDance, danceK } = actor.grooveClock;
      danced = inDance && danceK === 1 ? danced + 1 : 0;
      for (const name of bones) {
        const q = actor.body.rig.bones[name].quaternion.clone();
        const before = was[name];
        // 1 コマでの回り方（度）を、向きつきで
        const turn = before && q.clone().multiply(before.q.clone().invert());
        const v = turn ? new Vector3(turn.x, turn.y, turn.z).multiplyScalar((Math.sign(turn.w) || 1) * 2 * (180 / Math.PI)) : null;
        const part = name.includes("Arm") ? "arm" : "leg";
        if (danced > 3 && before?.v) worst[part] = Math.max(worst[part], v.distanceTo(before.v) * (DT * 60) ** -2);
        was[name] = { q, v };
      }
    }
    if (worst.arm > 6 || worst.leg > 2.5) rough.push(`${raw.id}：腕 ${worst.arm.toFixed(1)}、脚 ${worst.leg.toFixed(1)}`);
    actor.dispose?.();
  }
  assert.deepEqual(rough, [], "1 コマ（1/60 秒）での速さの変わり方（度）");
});

// ---- 同じ曲の動画を何本か見て、1 つの踊りの精度を上げる（決定 062 の追記） ----

const ALL = [...CHANNELS, ...LEG_CHANNELS, ...MORE_CHANNELS, ...TOE_CHANNELS];
/** 左腕を 4 拍で上げ下げし、右腕は横で小さく揺らす踊りの、beat 拍めの形（左右で違うので、反転すると別の動きになる） */
function trueRow(beat, other = false) {
  const row = Object.fromEntries(ALL.map((name) => [name, 0]));
  const turn = 2 * Math.PI * beat;
  const up = (other ? 0.5 : 0.9) * Math.sin(turn / (other ? 3 : 4));
  Object.assign(row, { leftArmX: Math.cos(up), leftArmY: Math.sin(up), leftForeX: Math.cos(up * 1.2), leftForeY: Math.sin(up * 1.2) });
  const out = 0.25 * Math.sin(turn / 8);
  Object.assign(row, { rightArmX: -Math.cos(out), rightArmZ: Math.sin(out), rightForeX: -Math.cos(out), rightForeZ: Math.sin(out) });
  Object.assign(row, { x: 0.1 * Math.sin(turn / 2), roll: 0.08 * Math.sin(turn / 4 + 1), leftFootX: 0.15 * Math.max(0, Math.sin(turn / 4)), yaw: 0.2 * Math.sin(turn / 8), leftToe: 0.3, rightToe: -0.2 });
  // 両手は開いたまま（手拍子はない）
  Object.assign(row, { handsX: 0.9, handsY: 0.1 * Math.sin(turn / 4), handsZ: 0, leftThighY: -1, leftShinY: -1, rightThighY: -1, rightShinY: -1 });
  return ALL.map((name) => row[name]);
}
/** 読み違いを足した踊り。from 拍めから beats 拍ぶん。late は、読んだ時刻の遅れ（区切り） */
function readDance(id, seed, { from = 0, beats = 32, noise = 0.06, late = 0, other = false } = {}) {
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const frames = Array.from({ length: beats * PER_BEAT }, (_, i) => trueRow(from + (i - late) / PER_BEAT, other).map((v) => Math.round((v + (rnd() - 0.5) * 2 * noise) * 1000) / 1000));
  return parseDance({ version: 1, id, name: id, songs: [{ title: "あの曲", artist: "" }], bpm: 120, beats, source: "", frames, sound: { version: 1, start: 0, frames: Array.from({ length: 80 }, () => Array(16).fill(1)) } });
}
/** 腕の向きの、正しい形からのずれ（2 乗平均の平方根） */
function armError(dance, from = 0) {
  const at = ALL.flatMap((name, i) => (/Arm|Fore/.test(name) ? [i] : []));
  const sum = dance.frames.reduce((total, row, k) => total + at.reduce((s, i) => s + (row[i] - trueRow(from + k / PER_BEAT)[i]) ** 2, 0), 0);
  return Math.sqrt(sum / dance.frames.length / at.length);
}
const spreadOf = (dance, name) => {
  const v = dance.frames.map((row) => row[ALL.indexOf(name)]);
  const mean = v.reduce((s, x) => s + x, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - mean) ** 2, 0) / v.length);
};
const BEAT = 60 / 120;

test("同じ振り付けの 2 本めは、前に覚えた踊りに混ぜる：読み違いが減り、動きは小さくならず、長さ・曲・音の特徴は前のまま", () => {
  const kept = readDance("watch-a", 1);
  // 2 本めは、4 拍前から映っていて、音でそろえた時刻が 1 区切りずれている
  const fresh = readDance("watch-b", 2, { from: -4, beats: 40 });
  const merged = mergeDance(kept, fresh, -4 * BEAT + BEAT / PER_BEAT);
  assert.ok(merged, "混ぜる");
  assert.equal(merged.mirrored, false);
  assert.ok(Math.abs(merged.lag + BEAT / PER_BEAT) <= BEAT / PER_BEAT / 2, `動きで合わせ直す：${merged.lag}`);
  const { dance } = merged;
  assert.deepEqual([dance.id, dance.bpm, dance.beats, dance.songs, dance.sound, dance.seen], [kept.id, kept.bpm, kept.beats, kept.songs, kept.sound, 2]);
  assert.ok(parseDance(dance), "そのまま読める踊り");
  assert.equal(parseDance(dance).seen, 2);
  assert.ok(armError(dance) < 0.8 * Math.min(armError(kept), armError(fresh, -4)), `${armError(dance)}（前 ${armError(kept)}・あと ${armError(fresh, -4)}）`);
  const truth = readDance("watch-t", 1, { noise: 0 });
  for (const name of ["x", "roll", "leftFootX", "yaw"]) assert.ok(spreadOf(dance, name) > 0.98 * spreadOf(truth, name), `${name} の動きが小さくなった`);
  const arm = (row) => Math.hypot(row[ALL.indexOf("leftArmX")], row[ALL.indexOf("leftArmY")], row[ALL.indexOf("leftArmZ")]);
  const mean = (d) => d.frames.reduce((s, row) => s + arm(row), 0) / d.frames.length;
  assert.ok(Math.abs(mean(dance) - mean(kept)) < 0.01, "腕の向きの長さは、縮まない");
  // 3 本めは、3 分の 1 だけ効く
  const third = mergeDance(dance, readDance("watch-c", 3), 0);
  assert.equal(third.dance.seen, 3);
  assert.ok(armError(third.dance) < armError(dance));
  assert.equal(parseDance({ ...kept, seen: 1 }).seen, undefined);
  assert.equal(parseDance({ ...kept, seen: 2.5 }).seen, undefined);
});

test("時刻がずれて混ざっても、動きは小さくならない（ずれを直せないほど離れた読み違いがあっても）", () => {
  const kept = readDance("watch-a", 1);
  // 読んだ時刻が 1.4 区切り遅れている（きざみの 0.5 では、ぴったりには合わない）
  const merged = mergeDance(kept, readDance("watch-b", 2, { late: 1.4 }), 0);
  assert.ok(merged);
  // 読み違いのない形の大きさと比べる（読み違いが減るぶん、揺れは前より小さくなってよい）
  const clean = readDance("watch-t", 1, { noise: 0 });
  for (const name of ["x", "roll", "leftFootX", "yaw"]) assert.ok(spreadOf(merged.dance, name) > 0.98 * spreadOf(clean, name), `${name}：${spreadOf(merged.dance, name) / spreadOf(clean, name)}`);
});

test("左右が反転した動画は、直してから混ぜる。別の振り付け・別の所・重なりの短い動画は、混ぜない", () => {
  const kept = readDance("watch-a", 1);
  const fresh = readDance("watch-b", 2);
  const flipped = { ...fresh, frames: fresh.frames.map(mirrorRow) };
  assert.deepEqual(flipped.frames.map(mirrorRow), fresh.frames, "2 回入れ替えると、もとに戻る");
  const merged = mergeDance(kept, flipped, 0);
  assert.equal(merged?.mirrored, true);
  assert.deepEqual(merged.dance.frames, mergeDance(kept, fresh, 0).dance.frames);
  assert.equal(mergeDance(kept, readDance("watch-c", 3, { other: true }), 0), null, "別の振り付け");
  assert.equal(mergeDance(kept, fresh, 2 * BEAT), null, "同じ踊りの、2 拍ずれた所");
  assert.equal(mergeDance(kept, readDance("watch-d", 4, { beats: 8 }), -27 * BEAT), null, "重なりが 5 拍しかない");
  // つま先の向きのない、古い読み方の踊りは、混ぜない（前の踊りの値を削らない）
  assert.equal(mergeDance(kept, { ...fresh, frames: fresh.frames.map((row) => row.slice(0, 45)) }, 0), null);
  assert.equal(mergeDance({ ...kept, frames: kept.frames.map((row) => row.slice(0, 45)) }, fresh, 0).dance.frames[0].length, 45);
  assert.deepEqual(TRIPLES.map((i) => ALL[i]), ["leftArmX", "leftForeX", "rightArmX", "rightForeX", "leftThighX", "leftShinX", "rightThighX", "rightShinX", "handsX"], "足の場所は、向きの 3 つ組ではない");
});

test("一部だけ重なる動画は、重なった所だけを変え、つなぎ目で形が飛ばない", () => {
  const kept = readDance("watch-a", 1, { noise: 0.01 });
  // 8〜24 拍めだけが映っていて、腰がいつも 0.2 だけ左に読まれている
  const part = readDance("watch-b", 2, { from: 8, beats: 16, noise: 0.01 });
  const x = ALL.indexOf("x");
  const fresh = { ...part, frames: part.frames.map((row) => row.map((v, i) => (i === x ? v + 0.2 : v))) };
  const merged = mergeDance(kept, fresh, 8 * BEAT);
  assert.ok(merged);
  assert.ok(Math.abs(merged.beats - 16) < 0.5);
  const { frames } = merged.dance;
  frames.forEach((row, k) => (k < 8 * PER_BEAT || k >= 24 * PER_BEAT) && assert.deepEqual(row, kept.frames[k], `${k} 番めは、重なっていない`));
  assert.ok(Math.abs(frames[16 * PER_BEAT][x] - kept.frames[16 * PER_BEAT][x] - 0.1) < 0.03, "まん中では、半分ずつ");
  const jump = (rows) => Math.max(...rows.map((row, k) => Math.abs(row[x] - rows.at(k - 1)[x])));
  assert.ok(jump(frames) < jump(kept.frames) + 0.02, `つなぎ目：${jump(frames)}（前は ${jump(kept.frames)}）`);
  // 終わりまで重なり、はじめは重ならない動画：踊りの終わりからはじめへ戻る所でも、形が飛ばない
  const tail = readDance("watch-c", 3, { from: 16, beats: 16, noise: 0.01 });
  const late = mergeDance(kept, { ...tail, frames: tail.frames.map((row) => row.map((v, i) => (i === x ? v + 0.2 : v))) }, 16 * BEAT);
  assert.ok(jump(late.dance.frames) < jump(kept.frames) + 0.02, `終わりからはじめ：${jump(late.dance.frames)}`);
  // 動いていない所の読み違いも、混ぜると小さくなる
  const still = ALL.indexOf("rightFootX");
  const noisy = mergeDance(readDance("watch-a", 1), readDance("watch-b", 2), 0).dance;
  assert.ok(spreadOf(noisy, "rightFootX") < 0.8 * spreadOf(readDance("watch-a", 1), "rightFootX"), `${still}：${spreadOf(noisy, "rightFootX")}`);
});

test("上半身だけで踊る：骨ごとの動きのない踊り（見て覚えた踊りなど）でも、足と腰を動かさずに、腕は踊る", () => {
  const made = readDance("watch-a", 1, { noise: 0 });
  // 足を大きく横へ出す踊りにする
  const dance = { ...made, frames: made.frames.map((row) => row.map((v, i) => (ALL[i] === "leftFootX" ? v * 3 : v))) };
  const run = (upper) => {
    const actor = stand();
    actor.setDances([dance]);
    const { rig } = actor.body;
    const at = (name) => rig.bones[name].getWorldPosition(new Vector3());
    const [foot, hips, hand] = [at("leftFoot"), at("hips"), at("leftHand")];
    const far = { foot: 0, hips: 0, hand: 0 };
    for (let t = -2; t < 10; t += DT) {
      actor.setMusic({ playing: true, song: 7, bpm: dance.bpm, phase: ((((t * dance.bpm) / 60) % 1) + 1) % 1, confidence: 0.6, energy: 1, dance: dance.id, part: "hype", chorus: t, upper });
      actor.update(DT);
      far.foot = Math.max(far.foot, at("leftFoot").distanceTo(foot));
      far.hips = Math.max(far.hips, Math.hypot(at("hips").x - hips.x, at("hips").z - hips.z));
      far.hand = Math.max(far.hand, at("leftHand").distanceTo(hand));
    }
    actor.dispose?.();
    return far;
  };
  const [full, upper] = [run(false), run(true)];
  assert.ok(full.foot > 0.02 && full.hand > 0.2, `全身：足 ${full.foot}・手 ${full.hand}`);
  assert.ok(upper.foot < 0.6 * full.foot && upper.hips < 0.01, `上半身だけ：足 ${upper.foot}・腰 ${upper.hips}`);
  assert.ok(upper.hand > 0.2, `上半身だけ：手 ${upper.hand}`);
});
