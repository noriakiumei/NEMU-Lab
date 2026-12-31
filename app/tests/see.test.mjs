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
const { AGREE, CONTENTS, SIGNS, callersText, canShow, lookText, mark, sentText, stateText } = await vite.ssrLoadModule("/src/see-view.ts");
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
  assert.equal(mark({ on: ["song"], pausedUntil: null }), null, "はじめからオンの「曲の名前」だけでは、印を出さない");
  assert.doesNotMatch(mark({ on: ["pc", "song"], pausedUntil: null }).title, /曲の名前/);
  const on = mark({ on: ["screen", "pc"], pausedUntil: null });
  assert.match(on.title, /1 時間止める/);
  assert.match(on.title, /画面・PC の様子/);
  assert.match(mark({ on: ["screen"], pausedUntil: 100 }).title, /また見せる/);
  assert.match(stateText({ on: ["screen"], pausedUntil: 100 }), /何も見せません/);
});

test("others' voices need their own yes and show their own mark", () => {
  assert.match(mark({ on: ["screen", "others"], pausedUntil: null, listening: true }).text, /通話を聞いている/);
  assert.doesNotMatch(mark({ on: ["others"], pausedUntil: null, listening: false }).text, /通話を聞いている/);
  assert.equal(AGREE.replaceAll(" ", ""), "相手のことばが、文字になって外のAIの会社へ送られます。相手に了解を取ってから使ってください");
  assert.match(callersText([]), /見つかりません/);
  assert.match(callersText([{ key: "a", name: "A" }]), /選んだ通話だけ/);
  // 断りの文を通らずにオンにできるところがない
  assert.match(rust("mod.rs"), /if on && kind == Kind::Others \{\s+return Err/);
});

test("the button to show appears only while a window may be shown", () => {
  assert.equal(canShow({ on: ["pc", "voice"], pausedUntil: null }), false);
  assert.equal(canShow({ on: ["titles"], pausedUntil: null }), true);
  assert.equal(canShow({ on: ["video"], pausedUntil: null }), true);
  assert.equal(canShow({ on: ["screen"], pausedUntil: 100 }), false);
  assert.match(sentText({ at: 0, kind: "screen", why: "asked", took: [4.23, 150_000] }), /4\.2 秒・146 KB/);
});

test("what cannot be prevented is written next to the switch", () => {
  const text = Object.fromEntries(CONTENTS);
  assert.ok(text.screen.leaks && text.titles.leaks && text.video.leaks && text.others.leaks);
});

test("the extension answers only for one normal page in use", async () => {
  const tab = (more) => ({ id: 3, windowId: 1, title: "作ったページ", url: "https://example.com/", active: true, ...more });
  /** 拡張に「いま使っているタブは」と聞いたときの答え */
  const focused = async (windows, ask = { cmd: "focused" }) => {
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
      { tabs: new Proxy({ get: async (id) => windows.flatMap((w) => w.tabs).find((t) => t.id === id) }, { get: (own, name) => own[name] ?? events[name] }), windows: new Proxy({ get: async (id) => windows.find((w) => w.id === id), getAll: async (filter) => windows.filter((w) => !filter?.windowTypes || filter.windowTypes.includes(w.type)) }, { get: (own, name) => own[name] ?? events[name] }) },
      { get: (own, name) => own[name] ?? (name === "runtime" ? { ...{ getManifest: () => ({ version: "0" }) }, onInstalled: event, onStartup: event, onMessage: event } : events) },
    );
    const context = createContext({ chrome, WebSocket: Socket, navigator: { userAgent: "" }, console, setTimeout: () => 0, setInterval: () => 0, clearInterval() {}, clearTimeout() {}, URL });
    runInContext(readFileSync(new URL("../chrome-extension/background.js", import.meta.url), "utf8"), context);
    await Socket.last.onmessage({ data: JSON.stringify({ id: 9, ...ask }) });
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

  // チャットを開いているあいだ：前に答えたタブが、いまも出ているか
  const still = (more, tabId = 3) => focused([win({ id: 1, state: "normal", focused: false, ...more })], { cmd: "shown_tab", tabId });
  assert.equal((await still({})).id, 3);
  assert.equal(await still({}, 2), null, "選ばれていないタブ");
  assert.equal(await still({ state: "minimized" }), null);
  assert.equal(await still({ incognito: true }), null);
  assert.equal(await still({ type: "popup" }), null);
  assert.equal(await still({ tabs: [tab({ splitViewId: 7 })] }), null);

  // 動画の話し声：開いているウィンドウ全部の題名と、音を出しているタブ
  const sounds = await focused(
    [
      win({ focused: false, tabs: [tab({ audible: true }), tab({ id: 4, active: false, audible: true, mutedInfo: { muted: true } }), tab({ id: 5, active: false })] }),
      win({ type: "popup", incognito: true, tabs: [tab({ title: "小さいページ" })] }),
    ],
    { cmd: "sounds" },
  );
  assert.deepEqual(sounds.windows, [{ title: "作ったページ", type: "normal", incognito: false }, { title: "小さいページ", type: "popup", incognito: true }]);
  assert.deepEqual(sounds.tabs.map((t) => t.id), [3], "消音のタブ・鳴っていないタブは入らない");
});
