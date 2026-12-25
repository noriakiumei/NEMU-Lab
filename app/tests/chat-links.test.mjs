import assert from "node:assert/strict";
import { test } from "node:test";
import { Marked } from "marked";
import { bareLinks, webAddress } from "../src/chat-links.ts";

const marked = new Marked({ gfm: true, breaks: true }, bareLinks);
const links = (text) => [...marked.parse(text).matchAll(/href="([^"]*)"/g)].map((m) => m[1]);

test("URL のすぐあとの日本語の約物は、リンクに入れない", () => {
  for (const text of ["出典（https://example.com/a）です", "https://example.com/a。次の文", "「https://example.com/a」を見た", "https://example.com/a、ほか", "https://example.com/a　次"]) {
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
