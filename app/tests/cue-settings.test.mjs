import assert from "node:assert/strict";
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
const { GENERAL_TOPICS, makeCueTopics } = await vite.ssrLoadModule("/src/cue-topics.ts");
const { readPartners, savePartner } = await vite.ssrLoadModule("/src/cue-partners.ts");

test("matching notes keep their priority and leave two general topics between personal ones", () => {
  const topics = makeCueTopics("  音楽アプリの開発  \r\nコード\n\n料理が苦手\n趣味：陶芸");
  const personal = [
    "最近、作っていて一番面白かったものは？",
    "時間があったら次に何を作ってみたい？",
    "ご飯に行くなら、どんなお店だと選びやすい？",
    "注文するときに避けたいものってある？",
    "陶芸は、何がきっかけで興味を持ったの？",
    "陶芸の面白さを初めての人に伝えるなら？",
  ];
  personal.forEach((topic, index) => assert.equal(topics[index * 3], topic));
  assert.deepEqual(new Set(topics), new Set([...personal, ...GENERAL_TOPICS]));
  assert.equal(topics.length, personal.length + GENERAL_TOPICS.length);
});

test("saved partners support legacy entries, renames, and unnamed partners", t => {
  const key = "nemu.cuePartners";
  const values = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: k => values.get(k) ?? null,
    setItem: (k, v) => values.set(k, v),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });

  values.set(key, "{");
  assert.deepEqual(readPartners(), []);
  const old = { name: "", features: "将棋" };
  const keep = { name: "", features: "陶芸" };
  const renamed = { name: "葵", features: "旅行" };
  values.set(key, JSON.stringify([
    { name: "", interest: "将棋" }, keep, null, { name: "葵", features: "音楽", interest: "旧メモ" },
  ]));
  const partners = readPartners();
  assert.deepEqual(partners, [old, keep, { name: "葵", features: "音楽" }]);
  savePartner(partners, renamed, old);
  assert.deepEqual(JSON.parse(values.get(key)), [keep, renamed]);
});
