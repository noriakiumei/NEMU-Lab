import assert from "node:assert/strict";
import { test } from "node:test";
import { GoingHome, HOME_AFTER } from "../src/going-home.ts";

const run = (home, seconds, free = true, held = false) => {
  let times = 0;
  for (let t = 0; t < seconds; t += 0.1) if (home.tick(0.1, free, held)) times++;
  return times;
};

test("頼まれていなければ、戻らない", () => {
  assert.equal(run(new GoingHome(), 60), 0);
});

test("手が空いてから少し待って、1 回だけ戻る", () => {
  const home = new GoingHome();
  home.ask();
  assert.equal(run(home, HOME_AFTER - 1), 0);
  assert.equal(run(home, 60), 1);
});

test("話しているあいだは戻らず、話し終わってから数えなおす", () => {
  const home = new GoingHome();
  home.ask();
  run(home, HOME_AFTER - 1);
  assert.equal(run(home, 60, false), 0);
  assert.equal(run(home, HOME_AFTER - 1), 0);
  assert.equal(run(home, 2), 1);
});

test("使う人がつかんだら、戻るのをやめる。次の作業が終わればまた戻る", () => {
  const home = new GoingHome();
  home.ask();
  run(home, 0.1, true, true);
  assert.equal(run(home, 60), 0);
  home.ask();
  assert.equal(run(home, 60), 1);
});

test("待っているあいだに次の作業が始まったら、戻らない", () => {
  const home = new GoingHome();
  home.ask();
  run(home, HOME_AFTER - 1);
  home.cancel();
  assert.equal(run(home, 60), 0);
});
