import assert from "node:assert/strict";
import { test } from "node:test";
import { addFiles, FILE_MAX, FILES_MAX, sortPicked } from "../src/chat-files.ts";

const file = (name, type = "", size = 1) => ({ name, type, size });

test("写真は 1 枚だけ写真として渡し、ほかはファイルとして渡す", () => {
  const [a, b, doc, svg] = [file("a.png", "image/png"), file("b.jpg", "image/jpeg"), file("c.docx"), file("d.svg", "image/svg+xml")];
  assert.deepEqual(sortPicked([doc, a, b, svg], false), { photo: a, files: [doc, b, svg] });
  assert.deepEqual(sortPicked([a], true), { photo: null, files: [a] });
  assert.deepEqual(sortPicked([doc], false), { photo: null, files: [doc] });
});

test("大きすぎるもの・多すぎるものは足さず、理由を返す", () => {
  const small = file("a.txt");
  const edge = file("edge.zip", "", FILE_MAX);
  assert.deepEqual(addFiles([small], [edge]), { files: [small, edge], problem: null });
  const big = addFiles([small], [file("big.zip", "", FILE_MAX + 1), edge]);
  assert.deepEqual(big.files, [small, edge]);
  assert.match(big.problem, /big\.zip/);
  const many = addFiles([], Array.from({ length: FILES_MAX + 1 }, (_, i) => file(`${i}`)));
  assert.equal(many.files.length, FILES_MAX);
  assert.match(many.problem, /10 個/);
});
