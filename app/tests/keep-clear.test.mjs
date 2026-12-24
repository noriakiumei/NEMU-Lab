import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// 使う人が作業している場所に、自分からは近づかない（src/keep-clear.ts、docs/decisions/049）
const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());

const { WorkPlace, StepAside, clearWay, quietSpot, ACTIVE_FOR, CLICK_FOR } = await vite.ssrLoadModule("/src/keep-clear.ts");

const body = { half: 60, top: 500, bottom: 850, lo: 60, hi: 1540 };
const win = (left, right, more = {}) => ({ id: 1, left, right, top: 100, bottom: 840, title: "a", topmost: false, taskbar: false, ...more });
const zone = (left, right, near = false) => ({ left, right, near });

test("いちばん前のウィンドウだけを避ける。手を動かしていなければ避けない", () => {
  const place = new WorkPlace();
  place.setWindows([win(0, 1600, { taskbar: true }), win(0, 300, { topmost: true }), win(500, 900), win(1000, 1400)]);
  assert.deepEqual(place.zones(0, body, 1), []);
  place.typed(0);
  assert.deepEqual(place.zones(0, body, 1), [zone(500, 900)]);
  assert.deepEqual(place.zones(ACTIVE_FOR, body, 1), []);
});

test("画面いっぱいのウィンドウでも、両端に立つところが残る", () => {
  const place = new WorkPlace();
  place.setWindows([win(-8, 1608)]);
  place.typed(0);
  const zones = place.zones(0, body, 1);
  assert.equal(quietSpot(500, body, zones), body.lo);
  assert.equal(quietSpot(1200, body, zones), body.hi);
});

test("カーソル・文字を入れている場所・クリックした場所は、体の高さにかかるときだけ避ける", () => {
  const place = new WorkPlace();
  place.pointer(700, 700, true, false, false, 0);
  place.setCaret({ left: 300, right: 302, top: 100, bottom: 120 }); // 頭よりずっと上
  assert.equal(place.zones(0, body, 1).length, 1);
  place.setCaret({ left: 300, right: 302, top: 600, bottom: 620 });
  assert.equal(place.zones(0, body, 1).length, 2);
  place.setWindows([win(0, 10, { id: 7, top: 0, bottom: 10 })]); // 別のウィンドウに移ったら忘れる
  place.pointer(700, 700, true, true, false, 1);
  assert.ok(place.clickedNear(2, 700, body, 1));
  place.pointer(1200, 200, true, false, false, 3); // カーソルは離れたが、クリックした場所はしばらく残る
  assert.equal(place.zones(4, body, 1).length, 1);
  assert.equal(place.zones(1 + CLICK_FOR, body, 1).length, 0);
});

test("NEMU. の上のカーソルとクリックは、作業とみなさない（撫でる・つかむときに逃げない）", () => {
  const place = new WorkPlace();
  place.pointer(700, 700, true, true, true, 0);
  assert.deepEqual(place.zones(0, body, 1), []);
  assert.ok(!place.clickedNear(0, 700, body, 1));
});

test("避けるところへは歩かず、横切らない。いま重なっているところからは出てよい", () => {
  const zones = [zone(500, 900)];
  assert.ok(!clearWay(200, 600, 60, zones));
  assert.ok(!clearWay(200, 1200, 60, zones));
  assert.ok(clearWay(200, 440, 60, zones));
  assert.ok(clearWay(600, 300, 60, zones));
  assert.ok(clearWay(200, 1200, 60, []));
});

test("よける先は、空いていて近いところ。ほかの避けるところを横切る先は後回し", () => {
  assert.equal(quietSpot(550, body, [zone(500, 900)]), 440);
  assert.equal(quietSpot(850, body, [zone(500, 900)]), 960);
  // 左のほうが近いが、カーソルを横切る
  assert.equal(quietSpot(650, body, [zone(500, 900), zone(430, 480, true)]), 960);
  // ウィンドウですべてふさがっていれば、カーソルだけを避ける
  assert.equal(quietSpot(700, body, [zone(0, 1600), zone(650, 800, true)]), 590);
  assert.equal(quietSpot(700, body, [zone(0, 1600, true)]), null);
});

test("しばらく重なっていたら 1 回だけよけ、すぐにはまたよけない", () => {
  const aside = new StepAside();
  const run = (seconds, may = true) => {
    const out = [];
    for (let i = 0; i < seconds * 10; i++) {
      const to = aside.tick(0.1, may, 550, body, () => [zone(500, 900)]);
      if (to !== null) out.push(to);
    }
    return out;
  };
  assert.deepEqual(run(1), []);
  assert.deepEqual(run(0.2, false), []); // 途中でやめたら、数え直す
  assert.deepEqual(run(1), []);
  assert.deepEqual(run(5), [440]);
  assert.deepEqual(run(10), [440]);
});

test("遠くのクリックではよけない。体が重なっているウィンドウの中なら、よける", () => {
  const place = new WorkPlace();
  place.setWindows([win(500, 900)]);
  place.pointer(1300, 700, true, true, false, 0);
  assert.ok(!place.clickedNear(0, 700, body, 1));
  place.pointer(1300, 700, true, false, false, 1);
  place.pointer(880, 150, true, true, false, 2);
  assert.ok(place.clickedNear(2, 600, body, 1));
  assert.ok(!place.clickedNear(2, 300, body, 1));
});

test("カーソルか前のウィンドウがとなりの画面にあれば、使う人はそこで作業している", () => {
  const place = new WorkPlace();
  place.setWindows([win(500, 900)]);
  place.pointer(700, 300, true, false, false, 0);
  assert.ok(!place.elsewhere(0, 1600));
  place.pointer(1700, 300, false, false, false, 0);
  assert.ok(place.elsewhere(0, 1600));
  assert.ok(!place.elsewhere(ACTIVE_FOR, 1600));
  place.pointer(700, 300, true, false, false, 0);
  place.setWindows([win(1600, 2400)]);
  assert.ok(place.elsewhere(0, 1600));
});
