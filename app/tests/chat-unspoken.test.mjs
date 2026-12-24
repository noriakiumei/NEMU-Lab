import assert from "node:assert/strict";
import { test } from "node:test";
import { Unspoken } from "../src/chat-unspoken.ts";

const said = [
  { id: "a", from: "nemu", at: 1 },
  { id: "b", from: "user", at: 2 },
  { id: "c", from: "nemu", at: 3 },
  { id: "d", from: "nelka", at: 4 },
  { id: "e", from: "nemu", at: 5, failed: true },
];

test("声を出せなかった印は、ネムの最後の返事にだけ付く", () => {
  const unspoken = new Unspoken();
  unspoken.skipped("busy", false, said);
  assert.equal(unspoken.note("c"), "声を出せませんでした（PC が混んでいます）");
  for (const id of ["a", "b", "d", "e", undefined]) assert.equal(unspoken.note(id), null);
});

test("混んでいないときは、PC のせいにしない", () => {
  const unspoken = new Unspoken();
  unspoken.skipped("failed", false, said);
  assert.equal(unspoken.note("c"), "声を出せませんでした");
});

test("返事の途中で声が飛んだら、書き終わった返事に付く（前の返事には付けない）", () => {
  const unspoken = new Unspoken();
  unspoken.skipped("busy", true, said);
  assert.equal(unspoken.note("c"), null);
  unspoken.answered("new");
  unspoken.answered("next");
  assert.ok(unspoken.note("new"));
  assert.equal(unspoken.note("next"), null);
});

test("次に話しかけたら、待っていた印は消える", () => {
  const unspoken = new Unspoken();
  unspoken.skipped("busy", true, said);
  unspoken.start();
  unspoken.answered("new");
  assert.equal(unspoken.note("new"), null);
});

test("発言がないときは、何も起きない", () => {
  new Unspoken().skipped("failed", false, []);
});
