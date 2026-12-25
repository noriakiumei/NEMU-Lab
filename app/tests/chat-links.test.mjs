import assert from "node:assert/strict";
import { test } from "node:test";
import { Marked } from "marked";
import { bareLinks, webAddress, wireLink } from "../src/chat-links.ts";

const marked = new Marked({ gfm: true, breaks: true }, bareLinks);
const links = (text) => [...marked.parse(text).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

test("URL のすぐあとの日本語の約物は、リンクに入れない", () => {
  for (const text of ["出典（https://example.com/a）です", "https://example.com/a。次の文", "「https://example.com/a」を見た", "https://example.com/a、ほか", "https://example.com/a　次", "https://example.com/a〜", "｢https://example.com/a｣｡", "https://example.com/a※1"]) {
    assert.deepEqual(links(text), ["https://example.com/a"], text);
  }
  assert.deepEqual(links("（https://example.com/a）と（https://example.com/b）"), ["https://example.com/a", "https://example.com/b"]);
  assert.match(marked.parse("（https://example.com/a）です"), /<\/a>）です/);
});

test("ふつうのリンクと、漢字の入った URL はそのまま", () => {
  assert.deepEqual(links("[例](https://example.com/a) と <https://example.com/b>"), ["https://example.com/a", "https://example.com/b"]);
  assert.deepEqual(links("https://ja.wikipedia.org/wiki/東京 を見て"), [encodeURI("https://ja.wikipedia.org/wiki/東京")]);
  assert.deepEqual(links("`https://example.com/a`"), []);
});

test("開くのはウェブページだけ", () => {
  assert.equal(webAddress("https://example.com/a?b=1&c=2#d"), "https://example.com/a?b=1&c=2#d");
  assert.equal(webAddress("http://example.com"), "http://example.com/");
  assert.equal(webAddress("https://medium.com/@someone/a"), "https://medium.com/@someone/a");
  for (const bad of [null, "", "example.com", "/a", "#a", "file:///C:/a.exe", "javascript:alert(1)", "mailto:a@example.com", "https://", "https://bank.example@evil.example/"]) {
    assert.equal(webAddress(bad), null, String(bad));
  }
});

/** a の代わり。押す（press）と、画面が移動しようとするのを止めたかを返す */
function fakeLink(href) {
  const heard = {};
  const after = [];
  return {
    href, title: "", after: (note) => after.includes(note) || after.push(note), notes: after,
    getAttribute() { return this.href; },
    removeAttribute() { this.href = null; },
    addEventListener: (type, listener) => { heard[type] = listener; },
    ownerDocument: { createElement: () => { const note = { setAttribute() {}, remove: () => after.splice(after.indexOf(note), 1) }; return note; } },
    press(type = "click", button = 0) {
      let stopped = false;
      heard[type]({ button, preventDefault: () => { stopped = true; } });
      return stopped;
    },
  };
}
const settle = () => new Promise((done) => setTimeout(done));

test("リンクを押すと開き、チャットの画面は移動しない", async () => {
  const link = fakeLink("https://example.com/a");
  const opened = [];
  wireLink(link, async (url) => { opened.push(url); });
  assert.ok(link.press());
  assert.ok(link.press("auxclick", 1));
  assert.ok(link.press("auxclick", 2));
  await settle();
  assert.deepEqual(opened, ["https://example.com/a", "https://example.com/a"]);
  assert.equal(link.notes.length, 0);
});

test("開けないアドレスは、押せるように見せず、押しても何も起きない", () => {
  const link = fakeLink("file:///C:/a.exe");
  wireLink(link, async () => assert.fail("開いた"));
  assert.equal(link.href, null);
  assert.ok(link.press());
});

test("開けなかったら 1 回だけ書き、開けたら消す", async (t) => {
  t.mock.method(console, "error", () => {});
  const link = fakeLink("https://example.com/a");
  let fail = true;
  wireLink(link, async () => { if (fail) throw new Error("だめ"); });
  link.press();
  link.press();
  await settle();
  assert.equal(link.notes.length, 1);
  assert.match(link.notes[0].textContent, /開けませんでした/);
  fail = false;
  link.press();
  await settle();
  assert.equal(link.notes.length, 0);
});
