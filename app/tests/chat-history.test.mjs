import assert from "node:assert/strict";
import { test } from "node:test";
import { rebase, same } from "../src/chat-history.ts";

const t = (id, at, text = id, from = "user") => ({ id, from, text, at });

test("ほかの PC から届いた発言は、時刻の順に入る", () => {
  const sent = [t("a", 1), t("b", 3)];
  const merged = [t("a", 1), t("x", 2, "ノートから", "nemu"), t("b", 3)];
  const { next, arrived } = rebase(sent.map((x) => ({ ...x })), sent, merged, 100);
  assert.deepEqual(next.map((x) => x.id), ["a", "x", "b"]);
  assert.deepEqual(arrived.map((x) => x.id), ["x"]);
});

test("送ってから返ってくるまでに足した発言と付けたリアクションは残る", () => {
  const sent = [t("a", 1)];
  const now = [{ ...t("a", 1), reactions: [{ from: "nemu", emoji: "👍" }] }, t("c", 5)];
  const merged = [t("a", 1), t("x", 2)];
  const { next } = rebase(now, sent, merged, 100);
  assert.deepEqual(next.map((x) => x.id), ["a", "x", "c"]);
  assert.equal(next[0].reactions.length, 1);
});

test("ほかの PC で消した発言は消え、こちらで消した発言は戻らない", () => {
  const sent = [t("a", 1), t("b", 2)];
  const { next } = rebase([t("a", 1), t("b", 2)], sent, [t("b", 2)], 100);
  assert.deepEqual(next.map((x) => x.id), ["b"]);
  const gone = rebase([t("b", 2)], sent, [t("a", 1), t("b", 2)], 100);
  assert.deepEqual(gone.next.map((x) => x.id), ["b"]);
});

test("ファイルが付けた時刻は、そのまま受け取る", () => {
  const sent = [{ id: "a", from: "user", text: "前の記録" }];
  const { next } = rebase(sent.map((x) => ({ ...x })), sent, [{ at: 0, from: "user", id: "a", text: "前の記録" }], 100);
  assert.equal(next[0].at, 0);
  assert.ok(same({ a: 1, b: [2, { c: 3, d: 4 }] }, { b: [2, { d: 4, c: 3 }], a: 1 }));
});

test("新しい keep 件だけ残す", () => {
  const sent = [t("a", 1)];
  const { next } = rebase(sent, sent, [t("a", 1), t("b", 2), t("c", 3)], 2);
  assert.deepEqual(next.map((x) => x.id), ["b", "c"]);
});
