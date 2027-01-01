import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 実行：app/ で `node --test tests/stroll.test.mjs`
// 指示がない時間の散歩と観察（指示書 D、src/stroll.ts）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { strollTargets, pickTarget, standPoint, shouldStart, readStrollLevel, StrollDirector, NEAR, FAR } =
  await vite.ssrLoadModule("/src/stroll.ts");

const frame = (x, y, kind = "icon", size = 40) => ({ left: x - size / 2, right: x + size / 2, top: y - size / 2, bottom: y + size / 2, kind });

test("近すぎる・遠すぎる・画面の外・前に見たものの近くは選ばない", () => {
  const here = 600;
  const frames = [
    frame(here + NEAR / 2, 300), // 近すぎる（その場で旋回に見える）
    frame(here + FAR + 50, 300), // 遠すぎる
    frame(10, 300), // 画面の端の外
    frame(here + 300, 300, "icon", 6), // 小さすぎる
    frame(here + 300, 500),
    frame(here - 250, 400, "button"),
  ];
  const last = { x: here - 250, y: 400, width: 40, kind: "button" };
  const targets = strollTargets(frames, here, 1920, last);
  assert.deepEqual(targets.map((t) => t.x), [here + 300]);
});

test("眺める場所は、来た側の少し手前。画面の端なら反対側へ回る", () => {
  const target = { x: 1000, y: 300, width: 40, kind: "icon" };
  assert.equal(standPoint(target, 400, 1920, 70), 1000 - 20 - 70);
  assert.equal(standPoint(target, 1500, 1920, 70), 1000 + 20 + 70);
  // 左の端のアイコンへ、さらに左から来た：手前（左）には立てないので、右に回る
  const atEdge = { x: 60, y: 300, width: 40, kind: "icon" };
  assert.equal(standPoint(atEdge, 20, 1920, 70), 60 + 20 + 70);
});

test("候補がなければ選ばない。アイコン・ボタンは選ばれやすい", () => {
  assert.equal(pickTarget([], Math.random), null);
  const a = { x: 0, y: 0, width: 40, kind: "window" };
  const b = { x: 1, y: 0, width: 40, kind: "icon" };
  // 重み 1 と 2：0〜1/3 が window、それより上が icon
  assert.equal(pickTarget([a, b], () => 0.2), a);
  assert.equal(pickTarget([a, b], () => 0.5), b);
});

test("しないにしたら始めない。待ち時間と前の散歩からの間が足りなければ始めない", () => {
  assert.equal(shouldStart("off", 1e9, 1e9, () => 0), false);
  assert.equal(shouldStart("mid", 5, 1e9, () => 0), false);
  assert.equal(shouldStart("mid", 1e9, 5, () => 0), false);
  assert.equal(shouldStart("mid", 1e9, 1e9, () => 0), true);
  assert.equal(readStrollLevel("bogus"), "low");
  assert.equal(readStrollLevel("off"), "off");
});

/** 偽の体：歩く指示と見る先を残す。歩き終わりは arrive() で呼ぶ */
function fakeBody() {
  const body = {
    x: 600,
    holding: false,
    canStroll: true,
    idleSeconds: 1e9,
    walks: [],
    looks: [],
    pending: null,
    walkTo(x, onArrive) {
      if (body.pending) {
        const p = body.pending;
        body.pending = null;
        p(true);
      }
      body.walks.push(x);
      body.pending = (interrupted) => {
        if (!interrupted) body.x = x;
        onArrive?.(interrupted);
      };
    },
    arrive() {
      const p = body.pending;
      body.pending = null;
      p?.(false);
    },
    lookAt(p) {
      body.looks.push(p);
    },
    wake() {},
  };
  return body;
}

async function settle() {
  await new Promise((r) => setTimeout(r, 0));
}

test("行き先を検索中に散歩を止めたら、結果が届いても出発しない", async () => {
  const body = fakeBody();
  let found;
  const frames = new Promise((resolve) => { found = resolve; });
  const director = new StrollDirector(body, () => frames, () => 1920, () => 1, () => "mid", () => 0.99);

  director.startNow();
  director.cancel();
  found([frame(1000, 300)]);
  await settle();
  assert.equal(director.phase, "off");
  assert.equal(body.looks.length, 0);
  assert.equal(body.walks.length, 0);
});

test("気づく（目が先）→ 近づく → 眺める → 離れる。つかまれたらすぐやめ、古い目的地へは戻らない", async () => {
  const body = fakeBody();
  let frames = [frame(1000, 300)];
  const director = new StrollDirector(body, async () => frames, () => 1920, () => 1, () => "mid", () => 0.99);
  director.startNow();
  await settle();
  assert.equal(director.phase, "notice");
  assert.equal(body.walks.length, 0, "気づいた瞬間には、まだ歩き出さない");
  assert.deepEqual(body.looks.at(-1), { x: 1000, y: 300 });
  director.tick(1);
  assert.equal(director.phase, "approach");
  assert.ok(body.walks[0] < 1000, "対象の少し手前で止まる");
  body.arrive();
  assert.equal(director.phase, "watch");
  // 眺め終わる（random 0.99 なので、横へずれずに離れる）
  director.tick(10);
  assert.equal(director.phase, "leave");
  assert.ok(body.walks.at(-1) < body.x, "来た側へ離れる");
  body.arrive();
  assert.equal(director.phase, "off");
  assert.equal(body.looks.at(-1), null);

  // もう一度（同じ対象への往復はしないので、別の対象を置く）。近づく途中でつかまれる
  frames = [frame(1000, 300), frame(200, 300)];
  director.startNow();
  await settle();
  director.tick(1);
  assert.equal(director.phase, "approach");
  const walksBefore = body.walks.length;
  body.holding = true;
  director.tick(1 / 60);
  assert.equal(director.phase, "off");
  assert.equal(body.looks.at(-1), null);
  body.holding = false;
  // 離したあと、古い目的地へ歩き直さない
  for (let i = 0; i < 120; i++) director.tick(1 / 60);
  body.arrive();
  assert.equal(body.walks.length, walksBefore);
});

test("眺めているあいだに対象が消えたら、眺めるのをやめて離れる", async () => {
  const body = fakeBody();
  let frames = [frame(1000, 300)];
  const director = new StrollDirector(body, async () => frames, () => 1920, () => 1, () => "mid", () => 0.99);
  director.startNow();
  await settle();
  director.tick(1);
  body.arrive();
  assert.equal(director.phase, "watch");
  frames = [];
  director.tick(1.6);
  await settle();
  assert.equal(director.phase, "leave");
});

test("使う人が作業している場所にあるものは、見に行かない。離れる先もふさがっていれば、その場で終わる", async () => {
  const body = fakeBody();
  body.clearWay = (x) => x < 800;
  const director = new StrollDirector(body, async () => [frame(1000, 300)], () => 1920, () => 1, () => "high", () => 0);
  body.canStroll = true;
  body.idleSeconds = 100;
  director.tick(1);
  await settle();
  assert.equal(director.phase, "off");
  assert.equal(body.walks.length, 0);

  director.startNow(); // デバッグの「今すぐ」は、作業の場所でも試せる
  await settle();
  director.tick(1);
  body.arrive();
  assert.equal(director.phase, "watch");
  body.clearWay = () => false;
  director.tick(10);
  assert.equal(director.phase, "off");
  assert.equal(body.walks.length, 1);
});

test("気づいたあとに使う人がそこで作業を始めたら、近づかずに見るだけにする", async () => {
  const body = fakeBody();
  const director = new StrollDirector(body, async () => [frame(1000, 300)], () => 1920, () => 1, () => "high", () => 0);
  director.tick(1);
  await settle();
  assert.equal(director.phase, "notice");
  body.clearWay = () => false;
  director.tick(1);
  assert.equal(director.phase, "watch");
  assert.equal(body.walks.length, 0);
});

test("となりの画面に移っても、使う人が作業しているところへは入らず、端で止まる", async () => {
  const body = fakeBody();
  let crossed = false;
  body.clearWay = () => !crossed;
  const screens = { neighbors: async () => [false, true], over: async () => (crossed = true) };
  const director = new StrollDirector(body, async () => [], () => 1920, () => 1, () => "high", () => 0, screens);
  director.tick(1);
  await settle();
  assert.deepEqual(body.walks, [1920]);
  body.arrive();
  await settle();
  assert.equal(director.phase, "off");
  assert.equal(body.walks.length, 1);
});

test("眺めている途中で曲に乗り始めたら、歩き出さずにやめる", async () => {
  const body = fakeBody();
  const director = new StrollDirector(body, async () => [frame(1000, 300)], () => 1920, () => 1, () => "high", () => 0);
  director.tick(1);
  await settle();
  director.tick(1);
  body.arrive();
  assert.equal(director.phase, "watch");
  body.inMusic = true;
  body.canStroll = false;
  for (let i = 0; i < 20; i++) director.tick(1);
  await settle();
  assert.equal(director.phase, "off");
  assert.equal(body.walks.length, 1);
});
