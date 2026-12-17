// Issue マップの画面。状態や依存は、道具と同じ model.mjs が計算したものを受け取る。書き込みはしない。
import { STATUS, byTurn, cycles } from "/model.mjs";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const VIEWS = { overview: "全体", board: "ボード", deps: "依存の図", tree: "親子", plan: "予定", history: "完了", problems: "問題" };
const COLUMNS = { decision: "本人が決めると進む", ready: "上から順に始める", wip: "重ねて始めない", paused: "resume で続ける", wait: "先に終わらせるものがある" };
const PRIORITY = { high: "優先:高", normal: "ふつう", low: "優先:低" };
const NO_AREA = { key: "none", name: "領域なし", color: "888888", docs: [] };
const STEP = 50, MAX_NODES = 80;

let data = null, byN = new Map(), areas = [], after = new Map(), selected = null, focus = null;
const shown = {}; // 列ごとに、いくつまで出しているか
const pick = { q: "", kind: "", priority: "", ai: "", areas: new Set() };

const inArea = (i, key) => (key === "none" ? !i.areas.length : i.areas.includes(key));
const match = (i) =>
  (!pick.kind || i.kind === pick.kind) && (!pick.priority || i.priority === pick.priority) &&
  (!pick.ai || i.claim?.ai === pick.ai || i.who.includes(pick.ai)) &&
  (!pick.areas.size || [...pick.areas].some((k) => inArea(i, k))) &&
  (!pick.q || pick.q.split(/\s+/).every((w) => i.text.includes(w)));
const hits = () => data.issues.filter(match);

/* ---------- 部品 ---------- */
const swatch = (a) => `<span class="tag"><i class="sw" style="--k:#${esc(a.color)}"></i>${esc(a.name)}</span>`;
const tags = (i) => areas.filter((a) => i.areas.includes(a.key)).map(swatch).join("");
const box = (title, note, body) => `<section class="box"><h2>${title}<small>${note}</small></h2>${body}</section>`;
const more = (key, rest) => (rest > 0 ? `<button type="button" class="plain more" data-more="${key}">ほか ${rest} 件を出す</button>` : "");
const limit = (key) => (shown[key] ??= STEP);

function card(i) {
  const waits = [...i.waitingFor.map((d) => `#${d}`), ...i.waitingOutside].join("・");
  return `<button type="button" class="card ${i.status}" data-n="${i.n}">
    <span class="r"><span class="n">#${i.n}</span>${i.open ? "" : `<span>${STATUS[i.status]}</span>`}${i.priority === "high" ? '<span class="mark prio">優先</span>' : ""}${i.kind === "不具合" ? '<span class="mark bad">不具合</span>' : ""}${i.inCycle ? '<span class="mark bad">循環</span>' : ""}${i.impact ? `<span>${i.impact} 件が待つ</span>` : ""}</span>
    <span class="t">${esc(i.title)}</span>
    <span class="r">${tags(i)}${i.claim && i.open ? `<span>${esc(i.claim.ai)}${i.staleDays ? `・${i.staleDays} 日動きなし` : ""}</span>` : ""}${i.status === "wait" ? `<span>← ${esc(waits)}</span>` : ""}${i.prs.some((p) => p.state === "OPEN") ? "<span>PR あり</span>" : ""}</span></button>`;
}
const cards = (key, list) => `<div class="list">${list.slice(0, limit(key)).map(card).join("") || '<span class="none">ない</span>'}${more(key, list.length - limit(key))}</div>`;
const problems = (key, list) => `<div class="list">${list.slice(0, limit(key)).map((p) => `<button type="button" class="prob p-${p.level}" data-n="${p.n}">${esc(p.text)}</button>`).join("") || '<span class="none">ない</span>'}${more(key, list.length - limit(key))}</div>`;
const myProblems = () => { const mine = new Set(hits().map((i) => i.n)); return data.problems.filter((p) => mine.has(p.n)); };

/* ---------- 見かた ---------- */
const draw = {
  overview() {
    const all = hits(), of = (...s) => all.filter((i) => s.includes(i.status));
    const to = { done: "history", epic: "tree" };
    const tiles = ["ready", "wip", "paused", "wait", "decision", "epic", "done"].map((s) => `<button type="button" class="tile" data-go="${to[s] ?? "board"}"><b>${of(s).length}</b>${STATUS[s]}</button>`).join("");
    const top = all.filter((i) => i.impact).sort((a, b) => b.impact - a.impact || a.n - b.n);
    const rows = [...areas, NO_AREA].map((a) => {
      const mine = all.filter((i) => inArea(i, a.key)), c = (...s) => mine.filter((i) => s.includes(i.status)).length;
      return mine.length ? `<tr><td>${swatch(a)}</td><td>${c("ready")}</td><td>${c("wip", "paused")}</td><td>${c("wait", "decision")}</td><td>${c("done")}</td></tr>` : "";
    }).join("");
    return `<div class="tiles">${tiles}</div><div class="grid">
      ${box("次にやるとよい", "優先度、待たせている数、古さの順", cards("o-ready", of("ready").sort(byTurn).slice(0, 8)))}
      ${box("作業中・中断", "重ねて始めない", cards("o-wip", of("wip", "paused")))}
      ${box("ボトルネック", "終わらないと、ほかが始められない", cards("o-top", top.slice(0, 8)))}
      ${box("問題", "循環・存在しない依存先など", problems("o-bad", myProblems().filter((p) => p.level !== "note").slice(0, 8)))}
      ${box("本人が決めること", "", cards("o-dec", of("decision")))}
      ${box("領域", "", `<div class="scroll"><table><tr><th>領域</th><th>着手できる</th><th>作業中</th><th>待ち</th><th>完了</th></tr>${rows}</table></div>`)}</div>`;
  },
  board() {
    const all = hits();
    return `<div class="board">${Object.entries(COLUMNS).map(([s, note]) => { const l = all.filter((i) => i.status === s).sort(byTurn); return box(`${STATUS[s]} ${l.length}`, note, cards(`b-${s}`, l)); }).join("")}</div>`;
  },
  deps() {
    const linked = hits().filter((i) => i.open && (i.allDeps.length || i.blocks.length));
    const center = byN.get(focus) ?? (linked.length > MAX_NODES ? linked.reduce((a, b) => (b.impact > a.impact ? b : a)) : null);
    const nodes = center ? around(center.n) : new Set(linked.flatMap((i) => [i.n, ...i.waitingFor.filter((d) => byN.has(d))]));
    if (!nodes.size) return '<p class="none">依存のある、開いている Issue はない</p>';
    const note = center ? `#${center.n} の前と後ろ（近いものから ${MAX_NODES} 件まで）。箱を押すと、詳細から中心を替えられる` : "依存のある、開いている Issue のすべて。左が終わると、右が始められる";
    return `<p class="none">${note}。赤い線は循環。${byN.has(focus) ? ' <button type="button" class="plain" data-unfocus>中心を外す</button>' : ""}</p><div class="graph">${graph(nodes)}</div>`;
  },
  tree() {
    // 絞り込みに当たるものの先祖を集め、いちばん上の親だけを並べる
    const keep = new Set();
    for (let i of hits()) while (i && !keep.has(i.n)) { keep.add(i.n); i = byN.get(i.parent); }
    const roots = data.issues.filter((i) => keep.has(i.n) && i.children.length && !byN.has(i.parent)).sort((a, b) => b.open - a.open || a.n - b.n);
    return roots.length ? `<div class="list">${roots.slice(0, limit("tree")).map((r) => branch(r, r.open && roots.length < 8)).join("")}${more("tree", roots.length - limit("tree"))}</div>` : '<p class="none">親子になっている Issue はない</p>';
  },
  plan() {
    const all = hits(), stage = stages(), names = ["いま", "次", "そのあと", "さらに先"], groups = names.map(() => []);
    for (const i of all) if (i.open && i.status !== "epic") groups[Math.min(stage.get(i.n), 3)].push(i);
    const marks = new Map();
    for (const i of all) if (i.milestone) {
      const m = marks.get(i.milestone.title) ?? { due: i.milestone.dueOn, all: 0, done: 0 };
      m.all++;
      if (!i.open) m.done++;
      marks.set(i.milestone.title, m);
    }
    const miles = [...marks].sort((a, b) => (a[1].due ?? "9").localeCompare(b[1].due ?? "9")).map(([t, m]) => `<div>${esc(t)}　${m.due ? esc(m.due.slice(0, 10)) : "期限なし"}　${m.done}/${m.all}<div class="bar"><i style="width:${(m.done / m.all) * 100}%"></i></div></div>`).join("");
    return `${miles ? `${box("マイルストーン", "", `<div class="list">${miles}</div>`)}<br>` : ""}<div class="grid">${groups.map((g, k) => box(`${names[k]} ${g.length}`, k ? `依存が ${k} 段${k === 3 ? "以上" : ""}残る` : "Issue の依存では待たない", cards(`p-${k}`, g.sort(byTurn)))).join("")}</div>`;
  },
  history() {
    const done = hits().filter((i) => i.status === "done" && i.closedAt).sort((a, b) => b.closedAt.localeCompare(a.closedAt));
    const monday = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; };
    const weeks = Array.from({ length: 12 }, (_, k) => { const d = monday(Date.now()); d.setDate(d.getDate() - 7 * (11 - k)); return d; });
    const count = new Map();
    for (const i of done) for (const a of i.areas.length ? i.areas : ["none"]) { const k = `${a}:${+monday(i.closedAt)}`; count.set(k, (count.get(k) ?? 0) + 1); }
    const max = Math.max(1, ...count.values());
    const cell = (a, w) => { const v = count.get(`${a.key}:${+w}`) ?? 0, p = v ? 15 + (v / max) * 85 : 0; return `<td class="h${p > 55 ? " strong" : ""}" style="--v:${p}">${v || ""}</td>`; };
    const rows = [...areas, NO_AREA].filter((a) => weeks.some((w) => count.has(`${a.key}:${+w}`))).map((a) => `<tr><td>${swatch(a)}</td>${weeks.map((w) => cell(a, w)).join("")}</tr>`).join("");
    const table = `<div class="scroll"><table><tr><th>領域</th>${weeks.map((w) => `<th>${w.getMonth() + 1}/${w.getDate()}</th>`).join("")}</tr>${rows}</table></div>`;
    return `${box("終わった数", "月曜からの 1 週間ごと。2 つの領域にまたがるものは両方に数える", rows ? table : '<span class="none">まだない</span>')}<br>${box(`完了 ${done.length}`, "新しい順", cards("h", done))}`;
  },
  problems() {
    const list = myProblems();
    return box(`問題 ${list.length}`, "赤は直すもの、色付きは気をつけるもの、ほかはお知らせ", problems("problems", list));
  },
};

function branch(i, open) {
  const done = i.children.filter((c) => !byN.get(c).open).length;
  // 子は、開いたときに作る。大きな親がいくつあっても重くならない
  return `<details class="tree" data-tree="${i.n}"${open ? " open" : ""}><summary>#${i.n} ${esc(i.title)}　<span class="none">${STATUS[i.status]}・${done}/${i.children.length}</span><div class="bar"><i style="width:${(done / i.children.length) * 100}%"></i></div></summary><div class="kids">${open ? inside(i) : ""}</div></details>`;
}
const inside = (i) => `<button type="button" class="plain" data-n="${i.n}">この Issue を見る</button>${i.children.map((c) => byN.get(c)).map((k) => (k.children.length ? branch(k, false) : card(k))).join("")}`;

/* ---------- 依存の図 ---------- */
const needs = (n) => byN.get(n).allDeps.filter((d) => byN.has(d));
function around(center) {
  const seen = new Set([center]);
  for (const n of seen) for (const m of [...needs(n), ...(after.get(n) ?? [])]) if (seen.size < MAX_NODES) seen.add(m);
  return seen;
}
/** 左からの段。循環は 1 つのかたまりとして同じ段に置く。1 つずつ片づけるので、長い鎖でも速い */
function layers(all, next) {
  const group = new Map(), depth = new Map(), waits = new Map(), left = new Map();
  for (const g of cycles(all, next)) for (const n of g) group.set(n, `c${g[0]}`);
  const id = (n) => group.get(n) ?? n;
  for (const n of all) { depth.set(id(n), 0); left.set(id(n), 0); waits.set(id(n), []); }
  for (const n of all) for (const d of next(n)) if (id(d) !== id(n)) { waits.get(id(d)).push(id(n)); left.set(id(n), left.get(id(n)) + 1); }
  const queue = [...left.keys()].filter((g) => !left.get(g));
  for (const g of queue) for (const w of waits.get(g)) {
    depth.set(w, Math.max(depth.get(w), depth.get(g) + 1));
    left.set(w, left.get(w) - 1);
    if (!left.get(w)) queue.push(w);
  }
  return new Map(all.map((n) => [n, depth.get(id(n))]));
}
const stages = () => layers(data.issues.filter((i) => i.open).map((i) => i.n), (n) => byN.get(n).waitingFor.filter((d) => byN.get(d)?.open));

function graph(nodes) {
  const all = [...nodes].sort((a, b) => a - b), next = (n) => needs(n).filter((d) => nodes.has(d)), depth = layers(all, next), cols = [];
  for (const n of all) (cols[depth.get(n)] ??= []).push(n);
  const W = 230, H = 52, GX = 70, GY = 16, at = new Map();
  cols.forEach((col, x) => {
    // 線が交わりにくいように、前の段の真ん中に近い順に並べる
    const mid = (n) => { const d = next(n).filter((m) => at.has(m)); return d.length ? d.reduce((s, m) => s + at.get(m).y, 0) / d.length : 1e9; };
    col.map((n) => [n, mid(n)]).sort((a, b) => a[1] - b[1] || a[0] - b[0]).forEach(([n], y) => at.set(n, { x: 40 + x * (W + GX), y: 16 + y * (H + GY) }));
  });
  const width = 56 + cols.length * (W + GX) - GX, height = 32 + Math.max(...cols.map((c) => c.length)) * (H + GY) - GY;
  const lines = all.flatMap((n) => next(n).map((d) => {
    const a = at.get(d), b = at.get(n), y1 = a.y + H / 2, y2 = b.y + H / 2, loop = depth.get(d) === depth.get(n);
    const path = loop ? `M${a.x} ${y1 - 8} C${a.x - 34} ${y1 - 8} ${b.x - 34} ${y2 + 8} ${b.x} ${y2 + 8}` : `M${a.x + W} ${y1} C${a.x + W + GX / 2} ${y1} ${b.x - GX / 2} ${y2} ${b.x} ${y2}`;
    return `<path class="edge${loop ? " cycle" : byN.get(d).open ? "" : " met"}" d="${path}" marker-end="url(#tip)"/>`;
  })).join("");
  const cut = (s) => ([...s].length > 16 ? `${[...s].slice(0, 15).join("")}…` : s);
  const boxes = all.map((n) => {
    const i = byN.get(n), p = at.get(n);
    return `<g class="node ${i.status}" data-n="${n}" tabindex="0" role="button" aria-label="#${n} ${esc(i.title)}、${STATUS[i.status]}" transform="translate(${p.x} ${p.y})"><title>#${n} ${esc(i.title)}</title><rect width="${W}" height="${H}" rx="10"/><text x="11" y="21">${esc(cut(i.title))}</text><text class="s" x="11" y="40">#${n}・${STATUS[i.status]}${i.impact ? `・${i.impact} 件が待つ` : ""}</text></g>`;
  }).join("");
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--muted)"/></marker></defs>${lines}${boxes}</svg>`;
}

/* ---------- 詳細 ---------- */
function openPanel(n) {
  const i = byN.get(n);
  if (!i) return;
  selected = n;
  const url = `https://github.com/${data.config.repo}`;
  const link = (m) => { const t = byN.get(m); return t ? `<button type="button" class="lnk" data-n="${m}">#${m} ${esc(t.title)}<br><span class="none">${STATUS[t.status]}</span></button>` : `<span class="lnk">#${m}（Issue ではないか、存在しない）</span>`; };
  const out = (href, text) => `<a class="lnk" href="${url}/${href}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
  const part = (title, list) => (list.length ? `<div><div class="k">${title}</div>${list.join("")}</div>` : "");
  const docs = new Set([...[...i.body.matchAll(/(?:docs|app|server|tools)\/[\w./-]+\.md\b/g)].map((m) => m[0]), ...areas.filter((a) => i.areas.includes(a.key)).flatMap((a) => a.docs)]);
  for (const r of data.records) if (r.issue === n) docs.add(r.path);
  const command = { ready: `start ${n} --ai claude`, paused: `resume ${n} --ai claude`, wip: `pause ${n} --next "…"` }[i.status];
  $("panel").innerHTML = `<div class="ph"><b>#${n}</b><span>${STATUS[i.status]}</span><button type="button" class="plain close" data-close>閉じる</button></div>
    <h3>${esc(i.title)}</h3>
    <div class="r">${esc(i.kind ?? "種類なし")}・${PRIORITY[i.priority]}${tags(i)}${i.milestone ? `<span>${esc(i.milestone.title)}</span>` : ""}</div>
    ${part("問題", data.problems.filter((p) => p.n === n).map((p) => `<div class="p-${p.level}">${esc(p.text)}</div>`))}
    ${i.claim ? part("着手", [`<div>${esc(i.claim.ai)}、<code>${esc(i.claim.branch)}</code>${i.claim.next ? `<br>次：${esc(i.claim.next)}` : ""}${i.claim.reason ? `<br>理由：${esc(i.claim.reason)}` : ""}</div>`]) : ""}
    ${part("先に終わらせるもの", [...i.allDeps.map(link), ...i.waitingOutside.map((e) => `<span class="lnk">${esc(e)}（外のリポジトリ。人が確かめる）</span>`)])}
    ${part("これが終わると進むもの", i.blocks.map(link))}
    ${part("親", i.parent ? [link(i.parent)] : [])}
    ${part("子", i.children.map(link))}
    ${part("PR", i.prs.map((p) => out(`pull/${+p.number}`, `#${p.number} ${p.title}（${{ OPEN: "開いている", MERGED: "マージ済み", CLOSED: "閉じた" }[p.state] ?? ""}）`)))}
    ${part("文書と記録", [...docs].map((d) => out(`blob/main/${esc(encodeURI(d))}`, d)))}
    ${command ? `<div><div class="k">コマンド</div><code>node tools/dev/dev.mjs ${esc(command)}</code></div>` : ""}
    <div><button type="button" class="plain" data-focus="${n}">依存の図の中心にする</button> <a href="${url}/issues/${n}" target="_blank" rel="noopener noreferrer">GitHub で開く</a></div>`;
  $("panel").hidden = false;
  $("panel").scrollTop = 0;
  mark();
}
const closePanel = () => { selected = null; $("panel").hidden = true; mark(); };
const mark = () => document.querySelectorAll("main [data-n]").forEach((e) => e.classList.toggle("sel", +e.dataset.n === selected));

/* ---------- 全体 ---------- */
const view = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : "overview");
function render() {
  if (!data) return;
  $("tabs").innerHTML = Object.entries(VIEWS).map(([k, t]) => `<button type="button" data-go="${k}"${k === view() ? ' aria-current="page"' : ""}>${t}</button>`).join("");
  $("view").innerHTML = draw[view()]();
  mark();
}
function filters() {
  const open = data.issues.filter((i) => i.open), count = (k) => open.filter((i) => inArea(i, k)).length;
  $("areas").innerHTML = [...areas, ...(count("none") ? [NO_AREA] : [])].map((a) => `<button type="button" class="chip" data-area="${esc(a.key)}" aria-pressed="${pick.areas.has(a.key)}"><i class="sw" style="--k:#${esc(a.color)}"></i>${esc(a.name)} <b>${count(a.key)}</b></button>`).join("");
  const unique = (list) => [...new Set(list.filter(Boolean))].map((v) => [v, v]);
  const fill = (id, first, options) => { $(id).innerHTML = `<option value="">${first}</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}`; $(id).value = pick[id]; };
  fill("kind", "種類すべて", unique(data.issues.map((i) => i.kind)));
  fill("priority", "優先度すべて", Object.entries(PRIORITY));
  fill("ai", "担当すべて", unique(data.issues.flatMap((i) => [i.claim?.ai, ...i.who])));
}
async function load(fresh) {
  const src = $("src");
  try {
    const r = await fetch(`/data.json${fresh ? "?fresh" : ""}`), d = await r.json();
    if (!r.ok) throw new Error(d.error);
    data = d;
    areas = d.config.areas;
    byN = new Map(d.issues.map((i) => [i.n, i]));
    after = new Map();
    for (const i of d.issues) {
      i.text = `#${i.n} ${i.title} ${i.body} ${i.labels.join(" ")}`.toLowerCase();
      for (const x of i.allDeps) after.set(x, [...(after.get(x) ?? []), i.n]);
    }
    src.className = "src live";
    src.lastElementChild.textContent = `${d.repo}・${d.issues.length} 件・${new Date(d.at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} の状態`;
    filters();
    render();
    if (selected) openPanel(selected);
  } catch (e) {
    src.className = "src err";
    src.lastElementChild.textContent = `読めなかった：${e.message}${data ? "（前に読んだものを出している）" : ""}`;
  }
}

document.addEventListener("click", (e) => {
  const at = (s) => e.target.closest(s);
  let t;
  if (at("[data-close]")) closePanel();
  else if ((t = at("[data-focus]"))) { focus = +t.dataset.focus; if (view() === "deps") render(); else location.hash = "deps"; }
  else if (at("[data-unfocus]")) { focus = null; render(); }
  else if ((t = at("[data-go]"))) location.hash = t.dataset.go;
  else if ((t = at("[data-more]"))) { const y = scrollY; shown[t.dataset.more] += STEP; render(); scrollTo(0, y); }
  else if ((t = at("[data-area]"))) { const k = t.dataset.area; if (!pick.areas.delete(k)) pick.areas.add(k); filters(); render(); }
  else if ((t = at("[data-n]"))) openPanel(+t.dataset.n);
});
document.addEventListener("toggle", (e) => {
  const kids = e.target.matches?.("details.tree") && e.target.open && e.target.querySelector(":scope > .kids");
  if (kids && !kids.childElementCount) kids.innerHTML = inside(byN.get(+e.target.dataset.tree));
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePanel();
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".node")) { e.preventDefault(); openPanel(+e.target.dataset.n); }
});
let wait;
$("q").addEventListener("input", () => { clearTimeout(wait); wait = setTimeout(() => { pick.q = $("q").value.trim().toLowerCase(); render(); }, 150); });
for (const id of ["kind", "priority", "ai"]) $(id).addEventListener("change", () => { pick[id] = $(id).value; render(); });
$("reload").addEventListener("click", () => load(true));
addEventListener("hashchange", () => { render(); scrollTo(0, 0); });
load(false);
