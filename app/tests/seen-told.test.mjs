import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const { dropTold, loadTold, shownText } = await vite.ssrLoadModule("/src/seen-told.ts");

test("what NEMU. said about the screen is shown but never put in the turn", async () => {
  const turn = { text: "（見たものの話）", seen: "1" };
  let asked = 0;
  const read = async (id) => (asked++, id === "1" ? "めじるし-9731" : null);
  await loadTold([turn, { text: "ふつう" }, { text: "（見たものの話）", seen: "gone" }], read);
  await loadTold([turn], read);
  assert.equal(asked, 2, "読むのは、番号ごとに 1 回");
  assert.equal(shownText(turn), "めじるし-9731");
  assert.equal(shownText({ text: "（見たものの話）", seen: "gone" }), "（見たものの話）");
  assert.equal(shownText({ text: "ふつう" }), "ふつう");
  assert.doesNotMatch(JSON.stringify(turn), /めじるし/);
  dropTold(["めじるし"]);
  await loadTold([turn], read);
  assert.equal(shownText(turn), "（見たものの話）", "忘れたものは、もう出さない");
  const late = { text: "（見たものの話）", seen: "2" };
  await loadTold([late], async () => (dropTold(), "めじるし-9731"));
  assert.equal(shownText(late), "（見たものの話）", "読んでいるあいだに消したら、出さない");
});

test("the words left in the history are the same on both sides", async () => {
  const rust = readFileSync(new URL("../src-tauri/src/see/told.rs", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../src/seen-told.ts", import.meta.url), "utf8");
  assert.equal(chat.match(/KEPT = "([^"]+)"/)[1], rust.match(/KEPT: &str = "([^"]+)"/)[1]);
});

test("the chat history copies only the number", () => {
  // 記録に入る発言（push）に、返事そのものを足していないか
  const chat = readFileSync(new URL("../src/chat.ts", import.meta.url), "utf8");
  assert.match(chat, /seen: answer\.seen \?\? undefined/);
  assert.ok(chat.indexOf("  save();\n  await readTold();") > 0, "届いた返事は、読むのを待たずに記録に残す");
  assert.equal(chat.match(/shownText\(/g).length, 1, "返事そのものを使うのは、画面に出すところだけ");
});
