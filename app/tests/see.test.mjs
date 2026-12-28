import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { CONTENTS, SIGNS, lookText, mark, sentText, stateText } = await vite.ssrLoadModule("/src/see-view.ts");
const rust = (file) => readFileSync(new URL(`../src-tauri/src/see/${file}`, import.meta.url), "utf8");
/** Rust の enum の項目を、画面に渡る名前（camelCase）で */
const variants = (text, name) =>
  [...text.split(`pub enum ${name} {`)[1].split("\n}")[0].matchAll(/^ {4}([A-Z]\w*)/gm)].map(([, v]) => v[0].toLowerCase() + v.slice(1));

test("every kind the app knows has a switch", () => {
  assert.deepEqual([...CONTENTS, ...SIGNS].map(([kind]) => kind).sort(), variants(rust("mod.rs"), "Kind").sort());
});

test("every reason has words of its own", () => {
  for (const why of variants(rust("except.rs"), "Hide")) {
    assert.doesNotMatch(lookText({ app: "a.exe", seen: { seen: "hidden", why } }), /見分けられなかった/, why);
  }
  assert.match(lookText({ app: "", seen: { seen: "talking" } }), /だれかと話している/);
  for (const why of variants(rust("mod.rs"), "Why")) {
    assert.doesNotMatch(sentText({ at: 0, kind: "pc", why }), new RegExp(why));
  }
});

test("the mark shows only while something is on, and one press stops it", () => {
  assert.equal(mark({ on: [], pausedUntil: null }), null);
  assert.equal(mark({ on: [], pausedUntil: 100 }), null);
  const on = mark({ on: ["screen", "pc"], pausedUntil: null });
  assert.match(on.title, /1 時間止める/);
  assert.match(on.title, /画面・PC の様子/);
  assert.match(mark({ on: ["screen"], pausedUntil: 100 }).title, /また見せる/);
  assert.match(stateText({ on: ["screen"], pausedUntil: 100 }), /何も見せません/);
});

test("what cannot be prevented is written next to the switch", () => {
  const text = Object.fromEntries(CONTENTS);
  assert.ok(text.screen.leaks && text.titles.leaks);
});

test("the extension answers only for one normal page in use", async () => {
  const tab = (more) => ({ id: 3, windowId: 1, title: "作ったページ", url: "https://example.com/", active: true, ...more });
  /** 拡張に「いま使っているタブは」と聞いたときの答え */
  const focused = async (windows) => {
    const answers = [];
    const event = { addListener() {} };
    class Socket {
      static OPEN = 1;
      static CONNECTING = 0;
      readyState = 1;
      constructor() {
        Socket.last = this;
      }
      send(text) {
        answers.push(JSON.parse(text));
      }
      close() {}
    }
    const events = new Proxy({}, { get: (_, name) => (String(name).startsWith("on") ? event : async () => []) });
    const chrome = new Proxy(
      { windows: new Proxy({ getAll: async (filter) => windows.filter((w) => !filter?.windowTypes || filter.windowTypes.includes(w.type)) }, { get: (own, name) => own[name] ?? events[name] }) },
      { get: (own, name) => own[name] ?? (name === "runtime" ? { ...{ getManifest: () => ({ version: "0" }) }, onInstalled: event, onStartup: event, onMessage: event } : events) },
    );
    const context = createContext({ chrome, WebSocket: Socket, navigator: { userAgent: "" }, console, setTimeout: () => 0, setInterval: () => 0, clearInterval() {}, clearTimeout() {}, URL });
    runInContext(readFileSync(new URL("../chrome-extension/background.js", import.meta.url), "utf8"), context);
    await Socket.last.onmessage({ data: JSON.stringify({ id: 9, cmd: "focused" }) });
    for (let i = 0; i < 20 && !answers.some((a) => a.id === 9); i++) {
      await new Promise((done) => setImmediate(done));
    }
    const answer = answers.find((a) => a.id === 9);
    assert.equal(answer?.ok, true, JSON.stringify(answers));
    return answer.result;
  };
  const win = (more) => ({ type: "normal", focused: true, incognito: false, tabs: [tab({ id: 2, active: false }), tab()], ...more });
  assert.equal((await focused([win()])).id, 3);
  assert.equal((await focused([win({ tabs: [tab({ splitViewId: -1 })] })])).id, 3);
  assert.equal(await focused([win({ incognito: true })]), null);
  assert.equal(await focused([win({ focused: false })]), null);
  assert.equal(await focused([win({ type: "popup" })]), null);
  assert.equal(await focused([win({ tabs: [tab({ splitViewId: 7 })] })]), null);
});
