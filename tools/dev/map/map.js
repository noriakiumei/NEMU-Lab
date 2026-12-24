// Issue マップの画面。状態・待ちの理由・経路は、道具と同じ model.mjs の判定をサーバーが渡したものを出すだけ。
// ここでは ready・待ち・完了を決め直さない（並べ方と図の配置だけを計算する）。書き込みはしない。
import { STATUS, byTurn, cycles } from "/model.mjs";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const VIEWS = { overview: "全体", board: "ボード", deps: "依存の図", tree: "親子", plan: "予定", history: "完了", problems: "問題" };
const COLUMNS = { decision: "本人が決めると進む", ready: "上から順に始める", wip: "重ねて始めない", paused: "resume で続ける", wait: "先に終わらせるものがある" };
const PRIORITY = { high: "優先:高", normal: "ふつう", low: "優先:低" };
const READINESS = { ready: "前提はそろった", waiting: "前提を待つ", unknown: "情報が足りない", epic: "まとまり", decision: "本人が決める", closed: "閉じた" };
const WORK = { none: "予約なし", active: "作業中", paused: "中断" };
const QUALITY = { complete: "情報は完全", partial: "一部が取れていない", unknown: "取得が不完全" };
const CHECKS = { SUCCESS: "CI 成功", FAILURE: "CI 失敗", ERROR: "CI 失敗", PENDING: "CI 実行中", EXPECTED: "CI 待ち" };
const NO_AREA = { key: "none", name: "領域なし", color: "888888", docs: [] };
const STEP = 50, MAX_NODES = 80, STALE_MIN = 15;

let data = null, byN = new Map(), areas = [], after = new Map(), selected = null, focus = null, returnTo = null;
const shown = {}; // 列ごとに、いくつまで出しているか
const pick = { q: "", kind: "", priority: "", ai: "", status: "", done: false, parents: false, body: false, depth: "2", areas: new Set() };
let bodyHits = null; // 本文の検索に当たった番号（サーバーが絞り込む）

const inArea = (i, key) => (key === "none" ? !i.areas.length : i.areas.includes(key));
const match = (i) =>
  (!pick.kind || i.kind === pick.kind) && (!pick.priority || i.priority === pick.priority) &&
  (!pick.status || i.status === pick.status) &&
  (!pick.ai || i.claim?.ai === pick.ai || i.who.includes(pick.ai)) &&
  (!pick.areas.size || [...pick.areas].some((k) => inArea(i, k))) &&
  (!pick.q || pick.q.split(/\s+/).every((w) => i.text.includes(w)) || !!bodyHits?.has(i.n));
const hits = () => data.issues.filter(match);

/* ---------- 部品 ---------- */
const swatch = (a) => `<span class="tag"><i class="sw" style="--k:#${esc(a.color)}"></i>${esc(a.name)}</span>`;
const tags = (i) => areas.filter((a) => i.areas.includes(a.key)).map(swatch).join("");
const box = (title, note, body) => `<section class="box"><h2>${title}<small>${note}</small></h2>${body}</section>`;
const more = (key, rest) => (rest > 0 ? `<button type="button" class="plain more" data-more="${key}">ほか ${rest} 件を出す</button>` : "");
const limit = (key) => (shown[key] ??= STEP);
const checks = (p) => (p.checks ? `<span class="ck ck-${esc(p.checks.toLowerCase())}">${esc(CHECKS[p.checks] ?? p.checks)}</span>` : "");

function card(i) {
  const waits = [...i.waitingFor.map((d) => `#${d}`), ...i.waitingOutside].join("・");
  const pr = i.prs.find((p) => p.state === "OPEN");
  return `<button type="button" class="card ${i.status}" data-n="${i.n}">
    <span class="r"><span class="n">#${i.n}</span>${i.open ? "" : `<span>${STATUS[i.status]}</span>`}${i.priority === "high" ? '<span class="mark prio">優先</span>' : ""}${i.kind === "不具合" ? '<span class="mark bad">不具合</span>' : ""}${i.labels.includes("技術的負債") ? '<span class="mark debt">負債</span>' : ""}${i.inCycle ? '<span class="mark bad">循環</span>' : ""}${i.drifted ? '<span class="mark warn">前提が欠けた</span>' : ""}${i.open && i.dataQuality !== "complete" ? '<span class="mark warn">情報不足</span>' : ""}${i.impact ? `<span>${i.impact} 件が待つ</span>` : ""}</span>
    <span class="t">${esc(i.title)}</span>
    <span class="r">${tags(i)}${i.claim && i.open ? `<span>${esc(i.claim.ai)}${i.staleDays ? `・${i.staleDays} 日動きなし` : ""}</span>` : ""}${i.who.length ? `<span>担当 ${esc(i.who.join("・"))}</span>` : ""}${i.status === "wait" && waits ? `<span>← ${esc(waits)}</span>` : ""}${pr ? `<span>PR #${pr.number}${pr.checks ? `・${esc(CHECKS[pr.checks] ?? pr.checks)}` : ""}</span>` : ""}</span></button>`;
}
const cards = (key, list) => `<div class="list">${list.slice(0, limit(key)).map(card).join("") || '<span class="none">ない</span>'}${more(key, list.length - limit(key))}</div>`;
const problems = (key, list) => `<div class="list">${list.slice(0, limit(key)).map((p) => `<button type="button" class="prob p-${p.level}" data-n="${p.n}">${esc(p.text)}</button>`).join("") || '<span class="none">ない</span>'}${more(key, list.length - limit(key))}</div>`;
/** 全体の見かたの箱は 8 件まで（全部は絞り込みで見る）。数は見出しに出す */
const few = (title, note, key, list) => box(`${title} ${list.length}`, note, cards(key, list.slice(0, 8)));
const myProblems = () => { const mine = new Set(hits().map((i) => i.n)); return data.problems.filter((p) => mine.has(p.n) || !p.n); };

/* ---------- 見かた ---------- */
const draw = {
  overview() {
    const all = hits(), of = (...s) => all.filter((i) => s.includes(i.status)), open = all.filter((i) => i.open);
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
      ${few("前提が欠けた作業", "着手のあとで依存が増えた・開き直された", "o-drift", all.filter((i) => i.drifted))}
      ${box("ボトルネック", "終わらないと、ほかが始められない", cards("o-top", top.slice(0, 8)))}
      ${box("問題", "循環・存在しない依存先など", problems("o-bad", myProblems().filter((p) => p.level !== "note").slice(0, 8)))}
      ${box("本人が決めること", "", cards("o-dec", of("decision")))}
      ${few("未解決の不具合", "「不具合」で開いている", "o-bug", open.filter((i) => i.kind === "不具合").sort(byTurn))}
      ${few("技術的負債", "「技術的負債」で開いている", "o-debt", open.filter((i) => i.labels.includes("技術的負債")).sort(byTurn))}
      ${box("領域", "", `<div class="scroll"><table><tr><th>領域</th><th>着手できる</th><th>作業中</th><th>待ち</th><th>完了</th></tr>${rows}</table></div>`)}</div>`;
  },
  board() {
    const all = hits();
    return `<div class="board">${Object.entries(COLUMNS).map(([s, note]) => { const l = all.filter((i) => i.status === s).sort(byTurn); return box(`${STATUS[s]} ${l.length}`, note, cards(`b-${s}`, l)); }).join("")}</div>`;
  },
  deps() {
    const linked = hits().filter((i) => (i.open || pick.done) && (i.allDeps.length || i.blocks.length));
    const center = byN.get(focus) ?? (linked.length > MAX_NODES ? linked.reduce((a, b) => (b.impact > a.impact ? b : a)) : null);
    const nodes = center ? around(center.n) : new Set(linked.flatMap((i) => [i.n, ...i.waitingFor.filter((d) => byN.has(d))]));
    if (!nodes.size) return '<p class="none">依存のある、開いている Issue はない</p>';
    const note = center ? `#${center.n} の前と後ろ（${pick.depth === "all" ? "" : `${pick.depth} 段・`}近いものから ${MAX_NODES} 件まで）` : "依存のある、開いている Issue のすべて。左が終わると、右が始められる";
    const legend = `<span class="legend"><i class="lg req"></i>必須の依存 <i class="lg inh"></i>親から受け継いだ依存 <i class="lg body"></i>推奨順（本文の Depends on・判定に使わない） ${pick.parents ? '<i class="lg par"></i>親子 ' : ""}<i class="lg cyc"></i>循環 <i class="lg path"></i>選んだ Issue が待つ経路</span>`;
    const controls = `<label><input type="checkbox" data-opt="parents"${pick.parents ? " checked" : ""}> 親子の線</label> <label><input type="checkbox" data-opt="body"${pick.body ? " checked" : ""}> 推奨順の線</label> <label>周り <select data-opt="depth" aria-label="周りの段数">${["1", "2", "3", "all"].map((d) => `<option value="${d}"${pick.depth === d ? " selected" : ""}>${d === "all" ? "すべて" : `${d} 段`}</option>`).join("")}</select></label>`;
    return `<p class="none">${note}。${byN.has(focus) ? '<button type="button" class="plain" data-unfocus>中心を外す</button>' : ""} ${controls}</p><p class="none">${legend}</p><div class="graph">${graph(nodes, center?.n)}</div>`;
  },
  tree() {
    // 絞り込みに当たるものの先祖を集め、いちばん上の親だけを並べる
    const keep = new Set();
    for (let i of hits()) while (i && !keep.has(i.n)) { keep.add(i.n); i = byN.get(i.parent); }
    const roots = data.issues.filter((i) => keep.has(i.n) && i.children.length && !byN.has(i.parent) && (pick.done || i.open || pick.status === i.status)).sort((a, b) => b.open - a.open || a.n - b.n);
    const tools = '<p class="none"><button type="button" class="plain" data-fold="open">すべて開く</button> <button type="button" class="plain" data-fold="close">すべて閉じる</button>　閉じた親は「完了も出す」で出る</p>';
    return roots.length ? `${tools}<div class="list">${roots.slice(0, limit("tree")).map((r) => branch(r, r.open && roots.length < 8)).join("")}${more("tree", roots.length - limit("tree"))}</div>` : '<p class="none">親子になっている Issue はない</p>';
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
  const kids = i.children.map((c) => byN.get(c)).filter((k) => k && (pick.done || k.open || k.children.length));
  const done = i.children.length - i.openChildren.length;
  // 子は、開いたときに作る。大きな親がいくつあっても重くならない
  return `<details class="tree" data-tree="${i.n}"${open ? " open" : ""}><summary>#${i.n} ${esc(i.title)}　<span class="none">${STATUS[i.status]}・${done}/${i.children.length}${kids.length < i.children.length ? `（完了 ${i.children.length - kids.length} 件は隠している）` : ""}</span><div class="bar"><i style="width:${(done / i.children.length) * 100}%"></i></div></summary><div class="kids">${open ? inside(i) : ""}</div></details>`;
}
const inside = (i) => `<button type="button" class="plain" data-n="${i.n}">この Issue を見る</button>${i.children.map((c) => byN.get(c)).filter((k) => k && (pick.done || k.open || k.children.length)).map((k) => (k.children.length ? branch(k, false) : card(k))).join("")}`;

/* ---------- 依存の図 ---------- */
const needs = (n) => byN.get(n).allDeps.filter((d) => byN.has(d));
const visible = (n) => pick.done || byN.get(n).open;
/** 中心から、依存の前と後ろを近い順に集める。閉じたものは「完了も出す」か、選んだ Issue の経路の上にあるときだけ */
function around(center) {
  const onPath = new Set((byN.get(selected)?.blockingIssues.map((b) => b.path) ?? []).flat());
  const max = pick.depth === "all" ? Infinity : +pick.depth, dist = new Map([[center, 0]]), seen = [center];
  for (const n of seen) {
    if (dist.get(n) >= max) continue;
    for (const m of [...needs(n), ...(after.get(n) ?? [])]) {
      if (seen.length >= MAX_NODES) break;
      if (!dist.has(m) && (visible(m) || onPath.has(m))) { dist.set(m, dist.get(n) + 1); seen.push(m); }
    }
  }
  for (const m of onPath) if (byN.has(m) && seen.length < MAX_NODES * 1.5) seen.includes(m) || seen.push(m);
  return new Set(seen);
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

function graph(nodes, center) {
  const all = [...nodes].sort((a, b) => a - b), next = (n) => needs(n).filter((d) => nodes.has(d)), depth = layers(all, next), cols = [];
  for (const n of all) (cols[depth.get(n)] ??= []).push(n);
  const W = 230, H = 52, GX = 70, GY = 16, at = new Map();
  cols.forEach((col, x) => {
    // 線が交わりにくいように、前の段の真ん中に近い順に並べる
    const mid = (n) => { const d = next(n).filter((m) => at.has(m)); return d.length ? d.reduce((s, m) => s + at.get(m).y, 0) / d.length : 1e9; };
    col.map((n) => [n, mid(n)]).sort((a, b) => a[1] - b[1] || a[0] - b[0]).forEach(([n], y) => at.set(n, { x: 40 + x * (W + GX), y: 16 + y * (H + GY) }));
  });
  const width = 56 + cols.length * (W + GX) - GX, height = 32 + Math.max(...cols.map((c) => c.length)) * (H + GY) - GY;
  // 選んだ Issue が待っている経路（判定の blockingPaths）。[自分, 依存先, その先…] を、右から左への線にする
  const path = new Set();
  for (const p of byN.get(selected)?.blockingIssues.map((b) => b.path) ?? []) for (let k = 0; k + 1 < p.length; k++) path.add(`${p[k + 1]}>${p[k]}`);
  const cyc = new Set();
  for (const i of all.map((n) => byN.get(n))) if (i.cyclePath) for (let k = 0; k + 1 < i.cyclePath.length; k++) cyc.add(`${i.cyclePath[k + 1]}>${i.cyclePath[k]}`);
  const curve = (d, n, cls) => {
    const a = at.get(d), b = at.get(n), y1 = a.y + H / 2, y2 = b.y + H / 2, back = a.x >= b.x;
    const dpath = back ? `M${a.x} ${y1 - 8} C${a.x - 34} ${y1 - 8} ${b.x - 34} ${y2 + 8} ${b.x} ${y2 + 8}` : `M${a.x + W} ${y1} C${a.x + W + GX / 2} ${y1} ${b.x - GX / 2} ${y2} ${b.x} ${y2}`;
    return `<path class="edge ${cls}" d="${dpath}"${cls.includes("par") ? "" : ' marker-end="url(#tip)"'}/>`;
  };
  const lines = all.flatMap((n) => {
    const i = byN.get(n);
    const dep = next(n).map((d) => curve(d, n, [i.deps.includes(d) ? "req" : "inh", cyc.has(`${d}>${n}`) ? "cycle" : byN.get(d).open ? "" : "met", path.has(`${d}>${n}`) ? "path" : ""].join(" ")));
    const body = pick.body ? i.bodyDeps.filter((d) => nodes.has(d)).map((d) => curve(d, n, "body")) : [];
    const par = pick.parents && nodes.has(i.parent) ? [curve(i.parent, n, "par")] : [];
    return [...par, ...body, ...dep];
  }).join("");
  const cut = (s) => ([...s].length > 16 ? `${[...s].slice(0, 15).join("")}…` : s);
  const boxes = all.map((n) => {
    const i = byN.get(n), p = at.get(n);
    return `<g class="node ${i.status}${n === center ? " center" : ""}" data-n="${n}" tabindex="0" role="button" aria-label="#${n} ${esc(i.title)}、${STATUS[i.status]}" transform="translate(${p.x} ${p.y})"><title>#${n} ${esc(i.title)}</title><rect width="${W}" height="${H}" rx="10"/><text x="11" y="21">${esc(cut(i.title))}</text><text class="s" x="11" y="40">#${n}・${STATUS[i.status]}${i.impact ? `・${i.impact} 件が待つ` : ""}</text></g>`;
  }).join("");
  return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="依存の図"><defs><marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L8 4L0 8z" fill="var(--muted)"/></marker></defs>${lines}${boxes}</svg>`;
}

/* ---------- 詳細 ---------- */
const ago = (iso) => { const m = Math.round((Date.now() - Date.parse(iso)) / 6e4); return m < 1 ? "いま" : m < 60 ? `${m} 分前` : m < 2880 ? `${Math.round(m / 60)} 時間前` : `${Math.round(m / 1440)} 日前`; };
function openPanel(n, from) {
  const i = byN.get(n);
  if (!i) return;
  if (from) returnTo = from;
  selected = n;
  const url = `https://github.com/${data.config.repo}`;
  const link = (m) => { const t = byN.get(m); return t ? `<button type="button" class="lnk" data-n="${m}">#${m} ${esc(t.title)}<br><span class="none">${STATUS[t.status]}</span></button>` : `<span class="lnk">#${m}（Issue ではないか、存在しない）</span>`; };
  const chip = (m) => { const t = byN.get(m); return t ? `<button type="button" class="step ${t.status}" data-n="${m}" title="${esc(t.title)}">#${m}<small>${STATUS[t.status]}</small></button>` : `<span class="step">#${m}<small>不明</small></span>`; };
  const out = (href, text) => `<a class="lnk" href="${url}/${href}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
  const part = (title, list) => (list.length ? `<div><div class="k">${title}</div>${list.join("")}</div>` : "");
  const yes = (v) => (v ? "できる" : "できない");
  const block = i.reasons.filter((r) => r.kind !== "note" && r.code !== "closed");
  const command = { ready: `start ${n} --ai claude`, paused: `resume ${n} --ai claude`, wip: `pause ${n} --next "…"` }[i.status];
  const c = i.claim;
  $("panel").innerHTML = `<div class="ph"><b>#${n}</b><span>${STATUS[i.status]}</span><button type="button" class="plain close" data-close>閉じる</button></div>
    <h3 tabindex="-1" id="ptitle">${esc(i.title)}</h3>
    <div class="r">${esc(i.kind ?? "種類なし")}・${PRIORITY[i.priority]}${tags(i)}${i.milestone ? `<span>${esc(i.milestone.title)}</span>` : ""}</div>
    ${i.open ? `<div class="facts"><span>${READINESS[i.readiness] ?? esc(i.readiness)}</span><span>${WORK[i.work] ?? esc(i.work)}</span><span class="${i.dataQuality === "complete" ? "" : "warn"}">${QUALITY[i.dataQuality] ?? esc(i.dataQuality)}</span><span>着手 ${yes(i.canStart)}・自律 ${yes(i.canAutoStart)}・マージ ${yes(i.canMerge)}</span></div>` : ""}
    ${i.drifted ? '<div class="p-warn">作業中だが、前提が欠けている。待っているものが終わるまでマージしない</div>' : ""}
    ${part("止めている理由と、解除の条件", block.map((r) => `<div class="why ${r.kind}"><b>${esc(r.text)}</b><br><span class="none">解除：${esc(r.fix)}</span></div>`))}
    ${part("待っている経路（閉じた中間を含む）", i.blockingIssues.map((b) => `<div class="path">${b.path.map(chip).join('<span class="arrow">←</span>')}${b.inherited ? '<span class="none">親から</span>' : ""}</div>`))}
    ${i.cyclePath ? part("循環の経路", [`<div class="path">${i.cyclePath.map(chip).join('<span class="arrow">→</span>')}</div>`]) : ""}
    ${part("問題", data.problems.filter((p) => p.n === n).map((p) => `<div class="p-${p.level}">${esc(p.text)}</div>`))}
    ${c ? part("予約・引き継ぎ", [`<div>${esc(c.ai)}・${c.state === "paused" ? "中断" : "作業中"}${c.generation ? `・${c.generation} 代目` : ""}、<code>${esc(c.branch)}</code>${c.legacy ? "<br>前の形の予約" : ""}${c.unreadable ? "<br>中身が読めない予約" : ""}${c.at ? `<br>更新：${esc(ago(c.lastCommit && c.lastCommit > c.at ? c.lastCommit : c.at))}${i.staleDays ? `（${i.staleDays} 日動きなし）` : ""}` : ""}${c.next ? `<br>次：${esc(c.next)}` : ""}${c.reason ? `<br>理由：${esc(c.reason)}` : ""}</div>`]) : ""}
    ${part("担当者", i.who.length ? [`<div>${i.who.map(esc).join("・")}</div>`] : [])}
    ${part("先に終わらせるもの（直接の依存）", [...i.deps.map(link), ...i.waitingOutside.map((e) => `<span class="lnk">${esc(e)}（外のリポジトリ。人が確かめる）</span>`)])}
    ${part("親から受け継いだ依存", i.inheritedDeps.map(link))}
    ${part("推奨順（本文の Depends on。判定には使わない）", i.bodyDeps.map(link))}
    ${part("これが終わると進むもの（逆依存）", i.blocks.map(link))}
    ${part("親", i.parent ? [link(i.parent)] : i.parentRef ? [`<span class="lnk">${esc(i.parentRef)}（別のリポジトリ）</span>`] : [])}
    ${part("子", i.children.map(link))}
    ${part("PR と検証", i.prs.map((p) => `<div class="prrow">${out(`pull/${+p.number}`, `#${p.number} ${p.title}（${{ OPEN: p.isDraft ? "下書き" : "開いている", MERGED: "マージ済み", CLOSED: "閉じた" }[p.state] ?? ""}）`)}${checks(p)}</div>`))}
    ${part("設計の文書", i.docs.map((d) => out(`blob/main/${esc(encodeURI(d))}`, d)))}
    ${part("開発記録", i.records.map((r) => out(`blob/main/${esc(encodeURI(r.path))}`, r.title)))}
    ${command ? `<div><div class="k">コマンド</div><code>node tools/dev/dev.mjs ${esc(command)}</code></div>` : ""}
    <div><button type="button" class="plain" data-focus="${n}">依存の図の中心にする</button> <a href="${url}/issues/${n}" target="_blank" rel="noopener noreferrer">GitHub で開く</a></div>`;
  $("panel").hidden = false;
  $("panel").scrollTop = 0;
  $("ptitle").focus({ preventScroll: true });
  if (view() === "deps") render(); else mark();
}
const closePanel = () => {
  if ($("panel").hidden) return;
  selected = null; $("panel").hidden = true;
  if (view() === "deps") render(); else mark();
  const back = returnTo && document.querySelector(`main [data-n="${returnTo}"]`);
  (back ?? $("view")).focus({ preventScroll: true });
};
const mark = () => document.querySelectorAll("main [data-n]").forEach((e) => e.classList.toggle("sel", +e.dataset.n === selected));

/* ---------- 全体 ---------- */
const view = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : "overview");
function render() {
  if (!data) return;
  const t = performance.now();
  $("tabs").innerHTML = Object.entries(VIEWS).map(([k, t]) => `<button type="button" data-go="${k}"${k === view() ? ' aria-current="page"' : ""}>${t}</button>`).join("");
  $("view").innerHTML = draw[view()]();
  mark();
  performance.measure("map-render", { start: t, end: performance.now() });
}
function notice() {
  const gaps = data.quality?.gaps ?? [], at = data.at ? Date.parse(data.at) : 0, old = at && Date.now() - at > STALE_MIN * 6e4;
  const lines = [
    ...gaps.map((g) => `<li class="${g.blocksAll ? "p-error" : ""}">取れなかった：${esc(g.what)}（${esc(g.kind)}）${g.blocksAll ? "。どの Issue も着手できるとは言わない" : ""}</li>`),
    ...(data.claimHold ? ["<li>新しい予約を止めている（refs/claims/hold）</li>"] : []),
    ...(old ? [`<li>${esc(ago(data.at))}に読んだ状態。「読み直す」で新しくする</li>`] : []),
  ];
  $("notice").innerHTML = lines.length ? `<b>${gaps.length ? `取得が不完全（${esc(data.quality.status)}）` : "気をつけること"}</b><ul>${lines.join("")}</ul>` : "";
  $("notice").hidden = !lines.length;
  $("notice").className = `wrap notice ${gaps.some((g) => g.blocksAll) ? "bad" : ""}`;
}
function filters() {
  const open = data.issues.filter((i) => i.open), count = (k) => open.filter((i) => inArea(i, k)).length;
  $("areas").innerHTML = [...areas, ...(count("none") ? [NO_AREA] : [])].map((a) => `<button type="button" class="chip" data-area="${esc(a.key)}" aria-pressed="${pick.areas.has(a.key)}"><i class="sw" style="--k:#${esc(a.color)}"></i>${esc(a.name)} <b>${count(a.key)}</b></button>`).join("");
  const unique = (list) => [...new Set(list.filter(Boolean))].map((v) => [v, v]);
  const fill = (id, first, options) => { $(id).innerHTML = `<option value="">${first}</option>${options.map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("")}`; $(id).value = pick[id]; };
  fill("kind", "種類すべて", unique(data.issues.map((i) => i.kind)));
  fill("priority", "優先度すべて", Object.entries(PRIORITY));
  fill("status", "状態すべて", Object.entries(STATUS));
  fill("ai", "担当すべて", unique(data.issues.flatMap((i) => [i.claim?.ai, ...i.who])));
  $("done").checked = pick.done;
}
async function load(fresh) {
  const src = $("src");
  try {
    const r = await fetch(`/data.json${fresh ? "?fresh" : ""}`), d = await r.json();
    if (!r.ok) throw new Error(d.error);
    const t = performance.now();
    data = d;
    areas = d.config.areas;
    byN = new Map(d.issues.map((i) => [i.n, i]));
    after = new Map();
    for (const i of d.issues) {
      i.text = `#${i.n} ${i.title} ${i.labels.join(" ")}`.toLowerCase();
      for (const x of i.allDeps) after.set(x, [...(after.get(x) ?? []), i.n]);
    }
    src.className = `src ${d.quality?.status === "complete" ? "live" : "part"}`;
    src.lastElementChild.textContent = `${d.repo}・${d.issues.length} 件・${new Date(d.at).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" })} に取得${d.quality?.status === "complete" ? "" : "（一部）"}`;
    src.title = d.basis ? `取得：${d.basis.fetchedAt ?? ""}／閉じた Issue の控え：${d.basis.closedCacheAt ?? ""}／いちばん新しい更新：${d.basis.newestUpdate ?? ""}` : "";
    notice();
    filters();
    if (pick.q) await searchBody();
    render();
    if (selected && byN.has(selected)) openPanel(selected); else if (selected) closePanel();
    performance.measure("map-load", { start: t, end: performance.now() });
  } catch (e) {
    src.className = "src err";
    src.lastElementChild.textContent = `読めなかった：${e.message}${data ? "（前に読んだものを出している）" : "。node tools/dev/dev.mjs status で読める"}`;
  }
}
/** 本文の検索はサーバーで絞り込む（本文は画面に渡していない） */
async function searchBody() {
  bodyHits = null;
  if (!pick.q) return;
  const q = pick.q;
  try {
    const r = await fetch(`/search?q=${encodeURIComponent(q)}`);
    if (r.ok && q === pick.q) bodyHits = new Set((await r.json()).ns);
  } catch {}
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
  else if ((t = at("[data-fold]"))) document.querySelectorAll("details.tree").forEach((d) => (d.open = t.dataset.fold === "open"));
  else if ((t = at("[data-n]"))) openPanel(+t.dataset.n, at("main") ? +t.dataset.n : null);
});
document.addEventListener("change", (e) => {
  const o = e.target.dataset?.opt;
  if (!o) return;
  pick[o] = e.target.type === "checkbox" ? e.target.checked : e.target.value;
  render();
});
document.addEventListener("toggle", (e) => {
  const kids = e.target.matches?.("details.tree") && e.target.open && e.target.querySelector(":scope > .kids");
  if (kids && !kids.childElementCount) kids.innerHTML = inside(byN.get(+e.target.dataset.tree));
}, true);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closePanel();
  if (e.key === "/" && !e.target.matches?.("input, select, textarea")) { e.preventDefault(); $("q").focus(); }
  if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".node")) { e.preventDefault(); openPanel(+e.target.dataset.n, +e.target.dataset.n); }
});
let wait;
$("q").addEventListener("input", () => { clearTimeout(wait); wait = setTimeout(async () => { pick.q = $("q").value.trim().toLowerCase(); bodyHits = null; render(); await searchBody(); if (bodyHits?.size) render(); }, 150); });
for (const id of ["kind", "priority", "ai", "status"]) $(id).addEventListener("change", () => { pick[id] = $(id).value; render(); });
$("done").addEventListener("change", () => { pick.done = $("done").checked; render(); });
$("reload").addEventListener("click", () => load(true));
addEventListener("hashchange", () => { render(); scrollTo(0, 0); });
load(false);
