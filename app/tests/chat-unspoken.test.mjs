import assert from "node:assert/strict";
import { test } from "node:test";
import { Unspoken } from "../src/chat-unspoken.ts";

const BUSY = "声を出せませんでした（PC が混んでいます）";

test("声を出せなかった印は、番号の合う返事にだけ付く", () => {
  const unspoken = new Unspoken();
  unspoken.answered("a", 1);
  unspoken.answered("b", 2);
  unspoken.answered("c", 3);
  unspoken.skipped({ answer: 2, reason: "busy" });
  assert.deepEqual(["a", "b", "c", "x", undefined].map((id) => unspoken.note(id)), [null, BUSY, null, null, null]);
});

test("混んでいないときは、PC のせいにしない", () => {
  const unspoken = new Unspoken();
  unspoken.answered("a", 1);
  unspoken.skipped({ answer: 1, reason: "failed" });
  assert.equal(unspoken.note("a"), "声を出せませんでした");
});

test("返事を書いている途中で声が飛んだら、その返事が届いたときに付く", () => {
  const unspoken = new Unspoken();
  unspoken.answered("before", 1);
  unspoken.skipped({ answer: 2, reason: "busy" });
  assert.equal(unspoken.note("before"), null);
  unspoken.answered("new", 2);
  assert.equal(unspoken.note("new"), BUSY);
});

test("届かなかった返事（失敗・止めた・PASS）の印は、次の返事に付かない", () => {
  const unspoken = new Unspoken();
  unspoken.skipped({ answer: 1, reason: "busy" });
  unspoken.answered("next", 2);
  assert.equal(unspoken.note("next"), null);
});

test("続けて送る返事では、最後の発言にだけ付く", () => {
  const unspoken = new Unspoken();
  unspoken.answered("first", 1);
  unspoken.skipped({ answer: 1, reason: "busy" });
  unspoken.answered("second", 1);
  assert.equal(unspoken.note("first"), null);
  assert.equal(unspoken.note("second"), BUSY);
});
