import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createChatIme } from "../src/chat-ime.ts";

// Windows の応答と WebView2 のフォーカス移動を別々に再現する。
function setup(t, ...answers) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const calls = [];
  let focused = true;
  const ime = createChatIme(async (action) => {
    calls.push(action);
    return answers.shift();
  }, () => focused);
  async function tick(ms) {
    await setImmediate();
    t.mock.timers.tick(ms);
    await setImmediate();
  }
  return { ime, calls, tick, blur: () => { focused = false; } };
}

test("初回は WebView2 を待ち、オフなら一度だけ再試行する。次のフォーカスでは変更しない", async (t) => {
  const { ime, calls, tick } = setup(t, "pending", "off", "on");
  ime.focus();
  await tick(80);
  await tick(500);
  ime.cancel();
  ime.focus();
  assert.deepEqual(calls, ["enable", "enable", "retry"]);
});

test("日本語で送信したときだけ、直後と少し遅れてオフに戻る場合に対応する", async (t) => {
  const { ime, calls, tick } = setup(t, "on", "off", "on", "on", "on", "off");
  const first = await ime.beforeSend();
  void first();
  await tick(40);
  await tick(500);
  const second = await ime.beforeSend();
  void second();
  await tick(40);
  await tick(500);
  assert.deepEqual(calls, ["read", "enable", "retry", "read", "enable", "enable"]);
});

test("英数での送信、対象外のキーボード、状態不明では何も変更しない", async (t) => {
  const { ime, calls } = setup(t, "off", "skip", "pending");
  for (let i = 0; i < 3; i++) assert.equal(await ime.beforeSend(), undefined);
  assert.deepEqual(calls, ["read", "read", "read"]);
});

test("手動で切り替えたり、別の欄へ移ったりした後は復元しない", async (t) => {
  const { ime, calls, tick, blur } = setup(t, "on", "off", "on", "on");
  const first = await ime.beforeSend();
  void first();
  await tick(40);
  ime.interact();
  await tick(500);
  const second = await ime.beforeSend();
  ime.cancel();
  void second();
  await tick(40);
  const third = await ime.beforeSend();
  void third();
  blur();
  await tick(40);
  assert.deepEqual(calls, ["read", "enable", "read", "read"]);
});

test("IME の取得中に次の操作があった場合は古い結果を使わない", async (t) => {
  const { ime } = setup(t, "on");
  const pending = ime.beforeSend();
  ime.interact();
  assert.equal(await pending, undefined);
});

test("IME が応答しなくても送信処理を止めない", async (t) => {
  const { ime, tick } = setup(t, new Promise(() => {}));
  const pending = ime.beforeSend();
  await tick(120);
  assert.equal(await pending, undefined);
});
