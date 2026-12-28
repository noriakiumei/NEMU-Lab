// NEMU. の Chrome 拡張：ふだんの Chrome（使う人がログインしている Chrome）に入れておくと、
// デスクトップの NEMU.（アプリ）と WebSocket（127.0.0.1 だけ）でつながり、NEMU. に頼まれたタブを
// chrome.debugger（Chrome DevTools Protocol）で読む・押す・打つ。ログインしたままのサイトを、そのまま操作できる。
// タブやウィンドウを閉じたときは、その名前と場所を NEMU. に知らせる（AI に任せた作業のあいだなら、NEMU. がポケットにしまう動きをする）。
// 閉じたタブが戻ったときも知らせる（しまいかけていたら、NEMU. がしまうのをやめる）。
//
// つなぐ先は NEMU. の `app/src-tauri/src/extension.rs`（ポートは同じ番号にする）。
// NEMU. が起動していないあいだは、30 秒ごとにつなぎ直す（chrome.alarms で Service Worker を起こす）。
// つながっているあいだは 20 秒ごとに ping を送る（Service Worker が止まらないように。Chrome 116 から、WebSocket のやりとりで止まらなくなった）。

const PORT = 47615;
const PING_EVERY = 20_000;
const RETRY_EVERY = 3_000;

/** @type {WebSocket | null} */
let socket = null;
/** debugger をつけているタブ */
const attached = new Set();

function connect() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  let ws;
  try {
    ws = new WebSocket(`ws://127.0.0.1:${PORT}/`);
  } catch {
    return;
  }
  socket = ws;
  ws.onopen = () => {
    send({ type: "hello", version: chrome.runtime.getManifest().version, userAgent: navigator.userAgent });
    rememberAll();
    badge(true);
  };
  ws.onmessage = (event) => {
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    handle(message);
  };
  ws.onclose = () => {
    if (socket === ws) {
      socket = null;
    }
    badge(false);
    // NEMU. が終わったら、つけていた debugger を外す（「デバッグを開始しました」の帯を消す）
    releaseAll();
  };
  ws.onerror = () => {};
}

function send(message) {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(message));
  }
}

function badge(on) {
  chrome.action.setBadgeText({ text: on ? "ON" : "" }).catch(() => {});
  chrome.action.setBadgeBackgroundColor({ color: "#3cc8e6" }).catch(() => {});
}

async function handle(message) {
  if (message.id === undefined) {
    return;
  }
  try {
    const result = await run(message);
    send({ id: message.id, ok: true, result: result ?? null });
  } catch (error) {
    send({ id: message.id, ok: false, error: String((error && error.message) || error) });
  }
}

/** NEMU. からの頼みを1つ行う */
async function run(m) {
  switch (m.cmd) {
    case "tabs": {
      const tabs = await chrome.tabs.query({});
      return tabs.filter((t) => t.id !== undefined && t.id >= 0).map(info);
    }
    case "tab":
      return info(await chrome.tabs.get(m.tabId));
    case "new_tab":
      return info(await newTab(m.url || "about:blank"));
    case "cdp":
      return await cdp(m.tabId, m.method, m.params || {});
    case "front": {
      const tab = await chrome.tabs.update(m.tabId, { active: true });
      const win = await chrome.windows.get(tab.windowId);
      await chrome.windows.update(tab.windowId, {
        focused: true,
        ...(win.state === "minimized" ? { state: "normal" } : {}),
      });
      return info(tab);
    }
    case "release":
      await release(m.tabId);
      return null;
    case "close_tab":
      // AI がタブを閉じる（#573）。閉じたことは onRemoved から "closed" として知らせる（AI の作業中なら ani_ポケットにしまう が出る）
      await release(m.tabId);
      await chrome.tabs.remove(m.tabId);
      return null;
    case "navigate":
      // アドレスバーに入れたのと同じに、ブラウザのほうで開く（描かれていないタブでも、DevTools の Page.navigate より確か）
      return info(await chrome.tabs.update(m.tabId, { url: m.url }));
    case "focused": {
      // 使う人がいま使っている、ふつうのウィンドウの選ばれているタブ（NEMU. が、見せてよい画面かを見分けるのに使う）。
      // ほかのアプリ・シークレットウィンドウ・ポップアップを使っているときは null
      const win = (await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] })).find((w) => w.focused);
      const tab = win && !win.incognito && win.tabs.find((t) => t.active);
      // 2 つのページを並べているとき（分割表示）は、もう 1 つのページが分からないので null
      const split = tab && tab.splitViewId !== undefined && tab.splitViewId !== -1;
      return tab && !split ? info(tab) : null;
    }
    case "shown_tab": {
      // 前に「focused」で答えたタブが、いまも、最小化していないふつうのウィンドウに出ているか（ほかのアプリの後ろにあってもよい）。違えば null
      const tab = await chrome.tabs.get(m.tabId);
      const win = await chrome.windows.get(tab.windowId);
      const split = tab.splitViewId !== undefined && tab.splitViewId !== -1;
      return tab.active && !win.incognito && win.type === "normal" && win.state !== "minimized" && !split ? info(tab) : null;
    }
    case "sounds": {
      // 開いているウィンドウ全部の選ばれているタブの題名と、音を出しているタブ（消音は除く）。
      // NEMU. が、動画の話し声だけを聞けるときかを見分けるのに使う（拡張に見えないシークレットウィンドウが開いていないかも、題名の数で確かめる）
      const wins = await chrome.windows.getAll({ populate: true, windowTypes: ["normal", "popup", "panel", "app", "devtools"] });
      return {
        windows: wins.map((w) => ({ title: (w.tabs || []).find((t) => t.active)?.title ?? "", type: w.type, incognito: !!w.incognito })),
        tabs: wins.flatMap((w) => w.tabs || []).filter((t) => t.audible && !t.mutedInfo?.muted).map(info),
      };
    }
    case "download_start":
      return await downloadStart(m.url, m.tabId);
    case "download_state":
      return await downloadState(m.downloadId);
    case "version":
      // NEMU. が、入っている拡張が古くないかを見る（古ければ「再読み込みしてね」と言う）
      return chrome.runtime.getManifest().version;
    case "nemu_window": {
      // NEMU. 用のウィンドウの場所（新しいタブがそこに出る。#344 で、NEMU. がそこをめがけて投げる）。ない・最小化しているなら null
      const { nemuWindow } = await chrome.storage.session.get("nemuWindow");
      if (nemuWindow === undefined) {
        return null;
      }
      try {
        const win = await chrome.windows.get(nemuWindow);
        return win.state === "minimized" ? null : { left: win.left, top: win.top, width: win.width, height: win.height };
      } catch {
        return null;
      }
    }
    default:
      throw new Error(`知らない頼み「${m.cmd}」`);
  }
}

function info(t) {
  return {
    id: t.id,
    windowId: t.windowId,
    title: t.title || "",
    url: t.url || t.pendingUrl || "",
    active: !!t.active,
    audible: !!t.audible,
    incognito: !!t.incognito,
    // 眠っているタブ（メモリの節約で中身を捨てた・止めた）は、そのままでは DevTools の命令に答えない
    discarded: !!t.discarded,
    frozen: !!t.frozen,
  };
}

/** 1つの命令の答えを待つ長さ。NEMU. の待つ長さ（`extension.rs` の ANSWER_LIMIT、20 秒）より短くして、どこで止まったかを返す */
const STEP_LIMIT = 8_000;

/** `promise` が `ms` までに終わらなければ、`what` で止まったとことわる */
function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}で Chrome が ${ms / 1000} 秒答えなかった`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * タブに DevTools Protocol の命令を送る。
 * 後ろのタブは、Chrome がメモリの節約で眠らせていることがある（中身を捨てた discarded・止めた frozen）。
 * そのままでは命令が返ってこないので、前に出さずに起こしてから送る（捨てたタブは読み込み直す）
 */
async function cdp(tabId, method, params) {
  let tab = await chrome.tabs.get(tabId);
  if (tab.discarded) {
    await within(reloadQuietly(tabId), STEP_LIMIT, "眠っていたタブの読み込み直し");
    tab = await chrome.tabs.get(tabId);
  }
  await within(attach(tabId), STEP_LIMIT, "タブへのつなぎ（debugger）");
  if (tab.frozen) {
    await within(
      chrome.debugger.sendCommand({ tabId }, "Page.setWebLifecycleState", { state: "active" }),
      STEP_LIMIT,
      "止まっていたタブの起こし",
    ).catch(() => {});
  }
  if (!sized.has(tabId)) {
    sized.add(tabId);
    await within(giveSize(tab), STEP_LIMIT, "後ろのタブの大きさ決め").catch(() => {});
  }
  // 見えていないタブは Chrome が描いていないので、撮ろうとしても答えが返ってこない。待たずにそう返す
  if (method === "Page.captureScreenshot" && (await hidden(tabId))) {
    throw new Error("後ろのタブは画面を撮れない（Chrome が描いていない）。read_screen の一覧で進めるか、ファイルは download で取る");
  }
  if (method === "Input.dispatchMouseEvent" && (await hidden(tabId))) {
    return await within(mouseInPage(tabId, params), STEP_LIMIT, `「${method}」（後ろのタブ）`);
  }
  return await within(chrome.debugger.sendCommand({ tabId }, method, params), STEP_LIMIT, `「${method}」`);
}

/** タブが見えていない（後ろのタブ・ほかのタブの裏）か */
async function hidden(tabId) {
  const { result } = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
    expression: "document.visibilityState",
    returnByValue: true,
  });
  return result && result.value === "hidden";
}

/**
 * 見えていないタブには、Chrome がマウスの命令（Input.dispatchMouseEvent）を届けない（キーと文字は届く）。
 * そのときは、ページの中で同じ場所のものに、押す・離す・クリック・ホイールの出来事を起こす
 */
async function mouseInPage(tabId, params) {
  const { exceptionDetails } = await chrome.debugger.sendCommand({ tabId }, "Runtime.evaluate", {
    expression: `(${pageMouse.toString()})(${JSON.stringify(params)})`,
    returnByValue: true,
  });
  if (exceptionDetails) {
    throw new Error(`後ろのタブで押せなかった：${exceptionDetails.text || ""}`);
  }
  return {};
}

/** ページの中で動かす（`mouseInPage`）。(x, y) は CSS ピクセル。同じオリジンの iframe の中まで探す */
function pageMouse(p) {
  let doc = document;
  let x = p.x;
  let y = p.y;
  let el = doc.elementFromPoint(x, y);
  while (el && el.tagName === "IFRAME") {
    let inner;
    try {
      inner = el.contentDocument;
    } catch {
      break;
    }
    if (!inner) break;
    const r = el.getBoundingClientRect();
    x -= r.left + el.clientLeft;
    y -= r.top + el.clientTop;
    doc = inner;
    el = doc.elementFromPoint(x, y);
  }
  if (!el) return false;
  const view = doc.defaultView;
  const button = { left: 0, middle: 1, right: 2 }[p.button] ?? 0;
  const base = { bubbles: true, cancelable: true, composed: true, view, clientX: x, clientY: y, button, detail: p.clickCount || 1 };
  const fire = (Kind, type, extra = {}) => el.dispatchEvent(new Kind(type, { ...base, ...extra }));
  switch (p.type) {
    case "mouseMoved":
      fire(view.PointerEvent, "pointermove");
      fire(view.MouseEvent, "mousemove");
      fire(view.MouseEvent, "mouseover");
      return true;
    case "mousePressed": {
      fire(view.PointerEvent, "pointerdown", { buttons: 1 << button });
      if (fire(view.MouseEvent, "mousedown", { buttons: 1 << button })) {
        const focusable = el.closest("input, textarea, select, button, a[href], [tabindex], [contenteditable='true'], [contenteditable='']");
        if (focusable) focusable.focus();
      }
      return true;
    }
    case "mouseReleased":
      fire(view.PointerEvent, "pointerup");
      fire(view.MouseEvent, "mouseup");
      if (button === 2) {
        fire(view.MouseEvent, "contextmenu");
      } else if (button === 0) {
        // click() は、リンクを開く・チェックを入れるなど、本物のクリックと同じことをする
        if ((p.clickCount || 1) === 1) el.click();
        else fire(view.MouseEvent, "dblclick");
      }
      return true;
    case "mouseWheel": {
      if (!fire(view.WheelEvent, "wheel", { deltaX: p.deltaX || 0, deltaY: p.deltaY || 0 })) return true;
      // ホイールで動く、いちばん近いスクロールできるもの（なければページ）を動かす
      let box = el;
      while (box && box !== doc.documentElement) {
        const style = view.getComputedStyle(box);
        if (/(auto|scroll)/.test(style.overflowY + style.overflowX) && box.scrollHeight > box.clientHeight) break;
        box = box.parentElement;
      }
      (box && box !== doc.documentElement ? box : view).scrollBy(p.deltaX || 0, p.deltaY || 0);
      return true;
    }
    default:
      return false;
  }
}

/**
 * ふだんの Chrome（ログインしたまま）で、URL のファイルをダウンロードし始める（#391）。
 * URL がなければ、タブ `tabId` で開いているページ（Chrome で表示している PDF など）を落とす。
 * 保存の画面は出さない（「保存する前に場所を確認する」がオンでも）。保存先は Chrome のダウンロードのフォルダ
 */
async function downloadStart(url, tabId) {
  if (!url && tabId !== undefined) {
    const tab = await chrome.tabs.get(tabId);
    url = tab.url || tab.pendingUrl || "";
  }
  if (!/^https?:/.test(url || "")) {
    throw new Error(`落とせる URL ではない：${url || "（空）"}`);
  }
  const downloadId = await chrome.downloads.download({ url, saveAs: false, conflictAction: "uniquify" });
  return { downloadId, url };
}

/** ダウンロードのいまの様子（state は in_progress・complete・interrupted） */
async function downloadState(downloadId) {
  const [item] = await chrome.downloads.search({ id: downloadId });
  if (!item) {
    throw new Error("ダウンロードが見つからない（消された？）");
  }
  return {
    state: item.state,
    filename: item.filename || "",
    mime: item.mime || "",
    bytes: item.bytesReceived || 0,
    total: item.totalBytes || 0,
    error: item.error || "",
  };
}

/** 大きさを決めたタブ（つなぐたびに 1 回だけ調べる） */
const sized = new Set();

/**
 * 一度も前に出ていない後ろのタブ（眠っていて読み込み直したタブなど）は、表示の大きさが 0 で、中のものの場所が決まらない。
 * そのときは、ウィンドウと同じくらいの大きさで描かせる（debugger を外すと元に戻る）
 */
async function giveSize(tab) {
  const target = { tabId: tab.id };
  const { result } = await chrome.debugger.sendCommand(target, "Runtime.evaluate", {
    expression: "innerWidth * innerHeight",
    returnByValue: true,
  });
  if (result && result.value > 0) {
    return;
  }
  const win = await chrome.windows.get(tab.windowId);
  await chrome.debugger.sendCommand(target, "Emulation.setDeviceMetricsOverride", {
    width: Math.max(800, win.width || 0),
    // タブの並びとツールバーのぶんを引く
    height: Math.max(600, (win.height || 0) - 90),
    deviceScaleFactor: 0,
    mobile: false,
  });
}

/** 捨てられたタブを、前に出さずに読み込み直して、読み終わるまで待つ */
async function reloadQuietly(tabId) {
  const loaded = new Promise((resolve) => {
    const listener = (id, change) => {
      if (id === tabId && change.status === "complete") {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
  await chrome.tabs.reload(tabId);
  await loaded;
}

/**
 * NEMU. 用の新しいタブを開く。使う人の作業のじゃまをしないよう、NEMU. 用のウィンドウ（フォーカスを取らない）に開く。
 * NEMU. 用のウィンドウがまだなければ（閉じられていれば）作る
 */
async function newTab(url) {
  const { nemuWindow } = await chrome.storage.session.get("nemuWindow");
  let tab = null;
  if (nemuWindow !== undefined) {
    try {
      await chrome.windows.get(nemuWindow);
      tab = await chrome.tabs.create({ windowId: nemuWindow, url, active: true });
    } catch {
      tab = null;
    }
  }
  if (!tab) {
    const win = await chrome.windows.create({ url, focused: false, state: "normal" });
    await chrome.storage.session.set({ nemuWindow: win.id });
    tab = win.tabs && win.tabs[0] ? win.tabs[0] : (await chrome.tabs.query({ windowId: win.id }))[0];
  }
  try {
    const group = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
    await chrome.tabGroups.update(group, { title: "NEMU.", color: "cyan" });
  } catch {
    // グループにできなくても、タブは使える
  }
  return await chrome.tabs.get(tab.id);
}

async function attach(tabId) {
  if (attached.has(tabId)) {
    return;
  }
  try {
    await chrome.debugger.attach({ tabId }, "1.3");
  } catch (error) {
    // Service Worker が止まって起き直したときは、前の debugger がついたまま（覚えていたことだけ消えている）
    if (!String(error && error.message).includes("Another debugger is already attached")) {
      throw error;
    }
  }
  attached.add(tabId);
}

async function release(tabId) {
  attached.delete(tabId);
  sized.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch {
    // もう外れている
  }
}

function releaseAll() {
  for (const tabId of [...attached]) {
    release(tabId);
  }
}

// ---- タブ・ウィンドウを閉じた・戻したことを NEMU. に知らせる（ani_ポケットにしまう） ----
// 閉じたあとは、タブの名前もウィンドウの場所も聞けないので、前もって覚えておく。
// ウィンドウごと閉じたときは、タブの数だけではなく 1 回だけ、そのウィンドウのタブの数（tabs）を付けて知らせる。
// onRemoved は、実際に閉じたあとにだけ来る（「このサイトを離れますか？」で取り消したら来ない）。
// 閉じたタブが戻った（Ctrl+Shift+T や「最近閉じたタブ」で開き直した）ときは restored を知らせる。
// sessions の権限は使わず、少し前に閉じた URL と同じ URL の新しいタブができたら「戻った」とみなす（見積もり。手で同じ URL を開いても戻ったことになる）

/** 覚えているタブ（タブの id → { title, url, windowId }） */
const known = new Map();
/** ウィンドウの場所と大きさ（画面の CSS ピクセル。ウィンドウの id → { left, top, width, height }） */
const windows = new Map();
/** もう知らせた、閉じたウィンドウ */
const closedWindows = new Set();
/** 少し前に閉じたタブ（新しいものが後ろ。{ url, title, at }） */
const recentlyClosed = [];
/** 閉じてからこの長さのうちに同じ URL のタブができたら「戻った」とみなす（ミリ秒） */
const RESTORE_WITHIN = 10_000;
/** できたばかりのタブ（タブの id → できた時刻）。URL があとから決まるタブも、この長さのうちは「戻った」かを見る */
const fresh = new Map();
const FRESH_FOR = 3_000;

function remember(tab) {
  if (tab.id !== undefined && tab.id >= 0 && !tab.incognito) {
    known.set(tab.id, { title: tab.title || "", url: tab.url || tab.pendingUrl || "", windowId: tab.windowId });
  }
}

/** 戻ったとみなさない URL（新しいタブのページなど。閉じたあとに新しいタブを開いただけで「戻った」にしない） */
function blankUrl(url) {
  return !url || url === "about:blank" || url.startsWith("chrome://newtab") || url.startsWith("chrome-search://");
}

/** できたばかりのタブが、少し前に閉じたタブと同じ URL なら、NEMU. に「戻った」と知らせる（1 つのタブにつき 1 回） */
function checkRestored(tab) {
  const born = fresh.get(tab.id);
  if (born === undefined || tab.incognito) {
    return;
  }
  const now = Date.now();
  if (now - born > FRESH_FOR) {
    fresh.delete(tab.id);
    return;
  }
  const url = tab.url || tab.pendingUrl || "";
  if (blankUrl(url)) {
    return;
  }
  fresh.delete(tab.id);
  while (recentlyClosed.length && now - recentlyClosed[0].at > RESTORE_WITHIN) {
    recentlyClosed.shift();
  }
  // 新しく閉じたものから探す（Ctrl+Shift+T は最後に閉じたものから戻す）
  for (let i = recentlyClosed.length - 1; i >= 0; i--) {
    if (recentlyClosed[i].url === url) {
      const [closed] = recentlyClosed.splice(i, 1);
      send({ type: "restored", title: tab.title || closed.title, url });
      return;
    }
  }
}

function rememberWindow(win) {
  if (win.id !== undefined && win.state !== "minimized") {
    windows.set(win.id, { left: win.left, top: win.top, width: win.width, height: win.height });
  }
}

async function rememberAll() {
  for (const tab of await chrome.tabs.query({})) {
    remember(tab);
  }
  for (const win of await chrome.windows.getAll()) {
    rememberWindow(win);
  }
}

chrome.tabs.onCreated.addListener((tab) => {
  remember(tab);
  if (tab.id !== undefined && tab.id >= 0) {
    fresh.set(tab.id, Date.now());
    checkRestored(tab);
  }
});
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  remember(tab);
  if (change.url) {
    checkRestored(tab);
  }
});
chrome.tabs.onAttached.addListener((tabId, { newWindowId }) => {
  const tab = known.get(tabId);
  if (tab) {
    tab.windowId = newWindowId;
  }
});
chrome.windows.onCreated.addListener(rememberWindow);
chrome.windows.onBoundsChanged.addListener(rememberWindow);
chrome.tabs.onRemoved.addListener(async (tabId, { windowId, isWindowClosing }) => {
  const tab = known.get(tabId);
  known.delete(tabId);
  fresh.delete(tabId);
  // シークレットのタブ（名前を覚えていない）は知らせない
  if (tab === undefined) {
    return;
  }
  const title = tab.title;
  if (!blankUrl(tab.url)) {
    recentlyClosed.push({ url: tab.url, title, at: Date.now() });
    if (recentlyClosed.length > 50) {
      recentlyClosed.shift();
    }
  }
  // 閉じたタブの数。ウィンドウごと閉じたときは、そのウィンドウに残っていると覚えているタブも数える（あとから来る onRemoved は知らせない）
  let tabs = 1;
  if (isWindowClosing) {
    if (closedWindows.has(windowId)) {
      return;
    }
    closedWindows.add(windowId);
    for (const other of known.values()) {
      if (other.windowId === windowId) {
        tabs += 1;
      }
    }
  }
  let bounds = windows.get(windowId) ?? null;
  if (!isWindowClosing) {
    try {
      const win = await chrome.windows.get(windowId);
      rememberWindow(win);
      bounds = windows.get(windowId) ?? bounds;
    } catch {
      // もうない
    }
  }
  send({ type: "closed", title, window: isWindowClosing, tabs, bounds });
});
chrome.windows.onRemoved.addListener((windowId) => {
  windows.delete(windowId);
  setTimeout(() => closedWindows.delete(windowId), 5000);
});
rememberAll();

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) {
    attached.delete(source.tabId);
    sized.delete(source.tabId);
  }
});

// NEMU. が起動していないあいだも、30 秒ごとに Service Worker を起こしてつなぎ直す
chrome.alarms.create("nemu-connect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);

setInterval(() => {
  if (socket && socket.readyState === WebSocket.OPEN) {
    send({ type: "ping" });
  }
}, PING_EVERY);
setInterval(connect, RETRY_EVERY);
badge(false);
connect();
