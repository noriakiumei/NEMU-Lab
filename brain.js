// リポジトリ図鑑の「ネムの脳」：脳の絵、部品の中のしくみ、動かせる計算。
// 説明の文は brain.json、数・一覧・昔の話は NEMU-Lab のコードから brain.mjs が読む。計算の式だけをここに写す（元が変わったら brain.mjs が知らせる）。
const makeBrain = (root, D, say) => {
const $ = (id) => document.getElementById(id), N = D.nums, P = D.parts, clamp = (x, a, b) => Math.max(a, Math.min(b, x)), pct = (x) => `${clamp(100 * x, 0, 100)}%`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const seg = (el, list, on, set) => { el.innerHTML = list.map(([k, n]) => `<button type="button" data-k="${k}" aria-pressed="${String(k) === String(on)}">${n}</button>`).join(""); for (const b of el.children) b.onclick = () => { set(b.dataset.k); el.querySelector(`[data-k="${b.dataset.k}"]`)?.focus(); }; };
const color = (k) => `var(--${P[k].color ?? "line"})`, code = (f) => `${D.url}/blob/main/${f.startsWith("app/") ? f : `app/src-tauri/src/${f}`}`, link = (f) => `<a href="${code(f)}" target="_blank" rel="noopener">${esc(f.split("/").slice(-2).join("/"))}</a>`;
const st = { scene: "parts", voids: true, sel: null, step: 0, inside: null };

/* ---------- 脳の絵。at は脳の中の場所（0〜100） ---------- */
const OUT = [[6, 45], [6, 34], [11, 22], [20, 12], [33, 5], [47, 2], [61, 3], [74, 8], [86, 17], [94, 29], [97, 42], [94, 53], [88, 59], [87, 67], [80, 74], [70, 74], [64, 70], [61, 78], [54, 78], [52, 70], [44, 69], [33, 69], [23, 65], [17, 59], [10, 54]];
const TWO = { diary: ["日記と", "長期記憶"], life: ["箱庭の", "暮らし"], hub: ["いまの", "まとめ"], see: ["作業の", "ようす"], ai: ["返事を", "書く AI"], voice: ["声と", "吹き出し"] };
const curve = (p) => p.map((_, i) => { const a = p.at(i - 1), b = p[i], c = p[(i + 1) % p.length], d = p[(i + 2) % p.length]; return `${i ? "" : `M${b}`}C${b[0] + (c[0] - a[0]) / 6} ${b[1] + (c[1] - a[1]) / 6} ${c[0] - (d[0] - b[0]) / 6} ${c[1] - (d[1] - b[1]) / 6} ${c}`; }).join("") + "Z";
/** 境目を、脳のしわのように曲げる。同じ点は同じだけ動くので、となりとずれない */
const bend = ([x, y]) => [x + 1.5 * Math.sin(y * 0.42 + 1) + 0.7 * Math.sin(x * 0.7 + y), y + 1.5 * Math.sin(x * 0.4) + 0.7 * Math.cos(y * 0.8 - x)];
/** いちばん近い部品で区切った、部品ごとの形 */
function cells(keys) {
  const out = {};
  for (const k of keys) {
    let poly = [[-20, -20], [120, -20], [120, 100], [-20, 100]]; const a = P[k].at;
    for (const j of keys) {
      if (j === k) continue; const b = P[j].at, m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], side = (p) => (p[0] - m[0]) * (b[0] - a[0]) + (p[1] - m[1]) * (b[1] - a[1]), next = [];
      poly.forEach((p, i) => { const q = poly[(i + 1) % poly.length], s = side(p), t = side(q); if (s <= 0) next.push(p); if (s * t < 0) next.push([p[0] + ((q[0] - p[0]) * s) / (s - t), p[1] + ((q[1] - p[1]) * s) / (s - t)]); });
      poly = next;
    }
    out[k] = poly.flatMap((p, i) => { const q = poly[(i + 1) % poly.length], n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 1.5); return Array.from({ length: n }, (_, t) => bend([p[0] + ((q[0] - p[0]) * t) / n, p[1] + ((q[1] - p[1]) * t) / n])); });
  }
  return out;
}
function draw() {
  const fig = $("bfig"); if (!fig?.clientWidth) return;
  const thin = fig.clientWidth < 560, k = thin ? 3.95 : 7.9, ox = thin ? -13 : 196, oy = thin ? 0 : 6, W = thin ? 380 : 980, H = thin ? 386 : 640, at = {}, inside = Object.keys(P).filter((x) => P[x].at && (st.voids || !P[x].missing));
  for (const x of inside) at[x] = [ox + P[x].at[0] * k, oy + P[x].at[1] * k];
  const outs = ["body", "voice", "ai", "you"], bw = thin ? 88 : 172, bh = thin ? 48 : 70;
  outs.forEach((x, i) => { at[x] = thin ? [48 + i * 94.6, 356] : [bw / 2 + 4, 76 + i * 150]; });
  const shape = cells(inside), map = (p) => [ox + p[0] * k, oy + p[1] * k].map((v) => +v.toFixed(1)), line = curve(OUT.map(map)), path = (x) => `M${shape[x].map(map).join("L")}Z`;
  const folds = Array.from({ length: 13 }, (_, i) => `M${Array.from({ length: 40 }, (_, j) => map([j * 2.7 - 3, i * 6.6 - 1 + 2.6 * Math.sin(j * 0.75 + i * 1.7) + 1.2 * Math.sin(j * 1.9 + i)])).join("L")}`).join("");
  const label = (x) => { const p = P[x], [a0, b] = at[x], a = a0 + (p.shift ?? 0) * k, two = TWO[x] ?? [p.name]; return thin ? two.map((t, i) => `<text x="${a}" y="${b + (i - (two.length - 1) / 2) * 15}" font-size="12">${t}</text>`).join("") : `<text x="${a}" y="${b - 11}" font-size="19">${p.name}</text><text class="small" x="${a}" y="${b + 13}" font-size="13.5">${p.short}</text>`; };
  const node = (x, body, cls) => `<g class="c ${cls}" data-k="${x}" tabindex="0" role="button" aria-label="${p2(x)}" style="--h:${P[x].color ? color(x) : "transparent"}">${body}${label(x)}</g>`, p2 = (x) => `${P[x].name}：${P[x].short}`;
  const scene = D.scenes[st.scene], hops = scene ? scene.steps.flatMap((s, i) => s.flows.map(([a, b]) => [a, b, i])) : st.sel ? D.edges.filter((e) => e[0] === st.sel || e[1] === st.sel).map(([a, b]) => [a, b, 0]) : [];
  const near = new Set(scene ? [...scene.steps[st.step].flows.flat(), scene.steps[st.step].at] : st.sel ? [st.sel, ...hops.flatMap((h) => [h[0], h[1]])] : []);
  const wire = ([a, b, i]) => {
    const A = at[a], B = at[b], d = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, u = [(B[0] - A[0]) / d, (B[1] - A[1]) / d], gap = (x) => (P[x].out ? Math.min(bw / 2 / Math.abs(u[0] || 1e-6), bh / 2 / Math.abs(u[1] || 1e-6)) + 4 : Math.min((thin ? 25 : 58) / Math.abs(u[0] || 1e-6), (thin ? 15 : 27) / Math.abs(u[1] || 1e-6))), g1 = Math.min(gap(a), d * 0.42), g2 = Math.min(gap(b) + (thin ? 3 : 6), d * 0.42);
    const p = [A[0] + u[0] * g1, A[1] + u[1] * g1], q = [B[0] - u[0] * g2, B[1] - u[1] * g2], c = Math.min(d * 0.13, thin ? 14 : 34), m = [(p[0] + q[0]) / 2 - u[1] * c, (p[1] + q[1]) / 2 + u[0] * c], t = (Math.atan2(q[1] - m[1], q[0] - m[0]) * 180) / Math.PI, s = `M${p}Q${m} ${q}`;
    return `<g class="w${!scene || i === st.step ? "" : " off"}"><path class="b" d="${s}"/><path class="l" d="${s}"/><path class="f" d="${s}"/><path d="M8 0L-6 7L-6 -7Z" transform="translate(${q}) rotate(${t}) scale(${thin ? 0.75 : 1.2})" style="fill:var(--ink)"/></g>`;
  };
  fig.setAttribute("viewBox", `0 0 ${W} ${H}`);
  fig.innerHTML = `<defs><clipPath id="bclip"><path d="${line}"/></clipPath></defs><path d="${line}" transform="translate(0 ${thin ? 5 : 10})" fill="var(--on)" opacity=".22"/><g clip-path="url(#bclip)">${inside.map((x) => `<g class="c ${P[x].missing ? "void" : ""}" data-k="${x}"><path class="edge" d="${path(x)}" fill="${P[x].missing ? "var(--card)" : color(x)}" stroke="var(--halo)" stroke-width="${thin ? 3 : 6}" stroke-linejoin="round"/></g>`).join("")}<path d="${folds}" fill="none" stroke="#fff" stroke-width="${thin ? 2 : 4}" stroke-linecap="round" stroke-linejoin="round" opacity=".17" pointer-events="none"/>${inside.filter((x) => P[x].missing).map((x) => `<path d="M${shape[x].map(([a, b]) => [P[x].at[0] + (a - P[x].at[0]) * 0.86, P[x].at[1] + (b - P[x].at[1]) * 0.86]).map(map).join("L")}Z" fill="none" stroke="var(--sub)" stroke-width="${thin ? 1.5 : 2.5}" stroke-dasharray="${thin ? "4 4" : "8 7"}" pointer-events="none"/>`).join("")}</g><path d="${line}" fill="none" stroke="var(--ink)" stroke-width="${thin ? 2.5 : 4}" pointer-events="none"/>${outs.map((x) => node(x, `<rect x="${at[x][0] - bw / 2}" y="${at[x][1] - bh / 2}" width="${bw}" height="${bh}" rx="${thin ? 11 : 18}"/>`, "out")).join("")}${hops.sort((a, b) => (a[2] === st.step) - (b[2] === st.step)).map(wire).join("")}${inside.map((x) => node(x, "", P[x].missing ? "void" : "")).join("")}`;
  for (const g of fig.querySelectorAll(".c")) {
    const x = g.dataset.k; g.classList.toggle("sel", st.sel === x); g.classList.toggle("dim", near.size > 0 && !near.has(x));
    g.onclick = () => pick(x); g.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(x, true); } };
  }
}
const deep = (x) => !!P[x]?.steps || !!P[x]?.missing;
/** 1 回押すと説明、もう 1 回押すと中のしくみ */
function pick(x, key) {
  if (st.sel === x && deep(x)) return dive(x);
  st.sel = st.sel === x ? null : x; st.scene = "parts"; top();
  if (key) $("bfig").querySelector(`[tabindex][data-k="${x}"]`)?.focus();
  if (st.sel && getComputedStyle($("bpanel")).position === "fixed") scrollTo({ top: $("bfig").getBoundingClientRect().top + scrollY - 8, behavior: "smooth" });
}
function dive(x) { st.inside = x; st.sel = x; show(); say(); scrollTo({ top: 0 }); }

/* ---------- 絵のとなりの説明 ---------- */
function panel() {
  const x = st.sel, p = P[x], s = D.scenes[st.scene], box = $("bpanel"), go = p && deep(x) ? `<button type="button" class="go" id="bgo">${p.missing ? "どう作るかを見る" : "中でどう動くかを見る"}</button>` : ""; let h;
  if (s) h = `<h2>${s.title}</h2><ol class="tour">${s.steps.map((t, i) => `<li><button type="button" data-i="${i}" aria-current="${i === st.step}"><i>${i + 1}</i><span><b>${t.title}</b><small>${t.text}</small></span></button></li>`).join("")}</ol><div class="turn"><button type="button" id="bprev">前へ</button><button type="button" id="bnext">次へ</button></div>`;
  else if (!p) h = `<h2>脳の中身</h2><p class="role">いま動いている部品は ${Object.values(P).filter((q) => q.at && !q.missing).length} 個。ほとんどを、文を書く外の AI に頼まず、この PC の中で計算する。頼むのは、夜に書く夢の日記と、箱庭で 1 日 1 回の特別な出来事だけ。</p><p>部品を押すと説明が出る。もう 1 回押すと、中でどう動くかが見られる。</p><h3>まず見るなら</h3><ul>${[["old", "どの話を思い出すかの決め方"], ["will", "ネムが自分から動く理由"], ["hear", "答えるか、待つかの決め方"]].map(([k, t]) => `<li><button type="button" class="plain" style="width:100%;text-align:left" data-dive="${k}">${P[k].name}：${t}</button></li>`).join("")}</ul>`;
  else if (p.missing) { const m = D.missing[x]; h = `<h2>${m.name}</h2><p class="role">まだない</p>${go}<h3>いま</h3><p>${m.now}</p><h3>作ると</h3><p>${m.plan}</p>`; }
  else h = `<h2>${p.name}</h2><p class="role">${p.role}</p>${go}${p.example ? `<h3>たとえば</h3><p>${p.example}</p>` : ""}${p.likeness ? `<h3>人の脳でいうと（たとえ）</h3><p>${p.likeness}</p>` : ""}<h3>つながり</h3><ul>${D.edges.filter((e) => e[0] === x || e[1] === x).map(([a, b, t]) => `<li>${a === x ? `${P[b].name}へ` : `${P[a].name}から`}：${t}</li>`).join("")}</ul>`;
  box.innerHTML = `<button type="button" class="bclose">閉じる</button>${h}`; box.classList.toggle("open", !!p); $("bstage").classList.toggle("scene", !!s); box.scrollTop = 0;
  box.querySelector(".bclose").onclick = () => { st.sel = null; top(); };
  if (go) $("bgo").onclick = () => dive(x);
  for (const b of box.querySelectorAll("[data-dive]")) b.onclick = () => dive(b.dataset.dive);
  if (s) { const to = (i, id) => { st.step = (i + s.steps.length) % s.steps.length; draw(); panel(); if (id) $(id).focus(); }; for (const b of box.querySelectorAll("[data-i]")) b.onclick = () => to(+b.dataset.i); $("bprev").onclick = () => to(st.step - 1, "bprev"); $("bnext").onclick = () => to(st.step + 1, "bnext"); }
}
function top() {
  seg($("bscenes"), [["parts", "部品を見る"], ...Object.entries(D.scenes).map(([k, s]) => [k, s.name])], st.scene, (k) => { st.scene = k; st.sel = null; st.step = 0; top(); });
  seg($("bvoids"), [["1", "点線で見せる"], ["", "いまあるものだけ"]], st.voids ? "1" : "", (k) => { st.voids = !!k; if (P[st.sel]?.missing) st.sel = null; top(); });
  draw(); panel();
}

/* ---------- 部品の中 ---------- */
const chip = (k, t) => (deep(k) ? `<button type="button" data-dive="${k}" ${P[k].color ? `style="--c:${color(k)}"` : 'class="out"'}><b>${P[k].name}</b>${t}</button>` : `<button type="button" class="out" data-out="${k}"><b>${P[k].name}</b>${t}</button>`);
function inside() {
  const x = st.inside, p = P[x], m = D.missing[x], c = p?.missing || !p ? "var(--sub)" : p.color ? color(x) : "var(--self)", io = (i) => D.edges.filter((e) => e[i] === x).map((e) => chip(e[1 - i], e[2])).join("");
  const tabs = Object.keys(P).filter(deep).map((k) => `<button type="button" data-dive="${k}" class="${P[k].missing ? "void" : ""}" style="--c:${color(k)}" aria-pressed="${k === x}">${P[k].name}</button>`).join("");
  root.innerHTML = `<div class="back"><button type="button" class="plain" id="bback">← 脳の絵にもどる</button></div><div class="tabs" role="group" aria-label="部品">${tabs}</div><div style="--c:${c};margin-top:26px"><h2>${p.missing ? m.name : p.name}</h2>${p.missing ? voidView(m) : `<p class="inrole">${p.role}</p>
    <div class="flow"><div class="port"><h3>入ってくるもの</h3>${io(1) || "<p>なし</p>"}</div><ol class="steps">${p.steps.map((s, i) => `<li><i>${i + 1}</i><div><b>${s.title}</b><p>${s.text}</p>${s.ok ? link(s.file) : `<span class="lost">もとのコードが変わった。説明が古いかもしれない</span>`}</div></li>`).join("")}</ol><div class="port o"><h3>出ていくもの</h3>${io(0) || "<p>なし</p>"}</div></div>
    ${W[x] ? `<div class="try"><h2>${W[x].title}</h2><p>${W[x].lead}</p><div class="box" id="btry"></div></div>` : ""}<div id="bmore"></div>
    <div class="foot">${p.limit ? `<h3>限界と約束</h3><p>${p.limit}</p>` : ""}<h3>ファイル</h3><ul>${(p.files ?? []).map((f) => `<li>${link(f)}</li>`).join("")}</ul></div>`}</div>`;
  $("bback").onclick = () => { st.inside = null; st.sel = null; show(); say(); };
  for (const b of root.querySelectorAll("[data-dive]")) b.onclick = () => dive(b.dataset.dive);
  for (const b of root.querySelectorAll("[data-out]")) b.onclick = () => { st.inside = null; st.sel = b.dataset.out; st.scene = "parts"; show(); say(); };
  // コードから数を読めなかったときも、説明と、図鑑のほかの所は見られるようにする
  if (!p.missing) try { W[x]?.run($("btry"), $("bmore")); if (D.broken && /NaN|undefined/.test($("btry")?.innerHTML + $("bmore").innerHTML)) throw new Error("読めない数がある"); } catch (e) { console.error(e); $("btry").innerHTML = "<p>NEMU-Lab のコードから数を読み取れなかったので、動かす図は出せない。</p>"; $("bmore").replaceChildren(); }
}
const voidView = (m) => `<p class="inrole">まだない部分。</p><div class="plans"><div class="box"><h3>いま</h3><p>${m.now}</p></div><div class="box"><h3>作ると</h3><p>${m.plan}</p></div></div><h3 style="margin:26px 0 10px">中でこう動かす予定</h3><ol class="steps plan">${m.does.map((t, i) => `<li><i>${i + 1}</i><div><b>${t}</b></div></li>`).join("")}</ol>${D.design ? `<p class="note">くわしい理由と研究は <a href="${D.design}" target="_blank" rel="noopener">ネムの脳 v2</a> にある。</p>` : ""}`;

/* ---------- 動かす図の部品 ---------- */
/** つまみと切り替え。defs は { k, name, min, max, step, text }（つまみ）・{ k, name, list }（1 つ選ぶ）・{ name, on: { キー: 名前 } }（いくつでも） */
function controls(el, defs, s, draw) {
  el.classList.add("ctl"); el.innerHTML = defs.map((d, i) => (d.max !== undefined ? `<div class="sl"><label for="ct-${el.id}-${i}"></label><input type="range" id="ct-${el.id}-${i}" min="${d.min ?? 0}" max="${d.max}" step="${d.step ?? 1}"></div>` : `<div role="group" aria-label="${d.name}"><b>${d.name}</b><div class="seg"></div></div>`)).join("");
  const paint = () => { defs.forEach((d, i) => {
    const box = el.children[i];
    if (d.max !== undefined) { const r = box.lastChild; r.value = s[d.k]; r.style.setProperty("--v", pct((s[d.k] - (d.min ?? 0)) / (d.max - (d.min ?? 0)))); box.firstChild.textContent = d.text ? d.text(s[d.k]) : d.name; }
    else if (d.on) { box.lastChild.innerHTML = Object.entries(d.on).map(([k, n]) => `<button type="button" data-k="${k}" aria-pressed="${!!s[k]}">${n}</button>`).join(""); for (const b of box.lastChild.children) b.onclick = () => { s[b.dataset.k] = !s[b.dataset.k]; go(); box.lastChild.querySelector(`[data-k="${b.dataset.k}"]`).focus(); }; }
    else seg(box.lastChild, d.list, s[d.k], (v) => { s[d.k] = v; go(); });
  }); };
  const go = () => { paint(); draw(); };
  defs.forEach((d, i) => { if (d.max !== undefined) el.children[i].lastChild.oninput = (e) => { s[d.k] = +e.target.value; go(); }; });
  go(); return go;
}
/** 棒の 1 行。parts は [左, 幅, 印] の並び（0〜1） */
const row = (name, small, parts, mark, num, attrs = "") => `<${attrs ? "button type=\"button\"" : "div"} class="row" ${attrs}><span>${name}${small ? `<small>${small}</small>` : ""}</span><span class="tr" style="display:block">${parts.map(([a, w, cls = ""]) => `<i class="${cls}" style="left:${pct(a)};width:${pct(w)}"></i>`).join("")}${mark === null ? "" : `<u style="left:${pct(mark)}"></u>`}</span><output>${num}</output></${attrs ? "button" : "div"}>`;
const buttons = (el, list, on) => { el.innerHTML = list.map(([k, n]) => `<button type="button" data-k="${k}">${n}</button>`).join(""); for (const b of el.children) b.onclick = () => on(b.dataset.k); };
const bars = (list, w) => `<div class="bars">${list.map(([n, v, t, c, fade]) => `<div><span>${n}</span><p class="${fade ? "fade" : ""}" style="width:${w(v)}%;background:var(--${c})">${t}</p></div>`).join("")}</div>`;
const kindName = (id) => D.kinds.find((k) => k.id === id)?.name ?? id;
const TONE = { Happy: ["機嫌がいい", "#ffcf5c"], Calm: ["おだやか", "#86dfa8"], Low: ["少し沈んでいる", "#7cc8ff"], Prickly: ["少し気が立っている", "#ff9fb5"], Dull: ["だるい", "#b8bfd9"], Usual: ["ふだんどおり", "#eadffc"] };
/** その時刻のふだんの元気 */
const home = (h) => { const T = N.mood.STIR, i = T.findIndex((x) => h <= x[0]), b = T[i], a = T[Math.max(i - 1, 0)]; return a === b ? b[1] : a[1] + ((b[1] - a[1]) * (h - a[0])) / (b[0] - a[0]); };
const toneOf = (good, moved, h) => (good >= 0.25 ? (moved >= 0.05 ? "Happy" : "Calm") : good <= -0.25 ? (moved >= 0.05 ? "Prickly" : "Low") : home(h) + moved <= -0.3 ? "Dull" : "Usual");

/* ---------- 部品ごとの、動かす図 ---------- */
const W = {};

/* 意思（core.rs の wanting・think） */
const PRE = { room: ["ひまな午後", [0.3, 0.3, 0.45, 0.3, 0.2, 0.3, 0.65, 0.3, 0.75, 0.2], 15, 0.4, 0.25, 0], work: ["作業のとなり", [0.45, 0.3, 0.4, 0.2, 0.3, 0.3, 0.45, 0.7, 0.35, 0.4], 14, 0.1, 0, 1], late: ["夜ふけ", [0.35, 0.4, 0.45, 0.4, 0.3, 0.8, 0.3, 0.3, 0.3, 0.2], 1, 0.1, 0.1, 0], down: ["いやなことの後", [0.35, 0.3, 0.4, 0.3, 0.3, 0.2, 0.3, 0.3, 0.3, 0.7], 19, -0.6, -0.2, 0], sleepy: ["眠い朝", [0.85, 0.3, 0.3, 0.2, 0.1, 0.2, 0.4, 0.2, 0.2, 0.4], 8, 0, -0.15, 0] };
const strain = (l) => Math.sqrt(l.reduce((s, x) => s + x ** 4, 0));
function think({ l, h, g, m, b }) {
  const t = toneOf(g, m, h), stir = clamp(home(h) + m, -1, 1), whens = new Set([`Mood(${t})`]);
  if (h >= 22 || h < 4) whens.add("Late"); if (h >= 5 && h < 12) whens.add("Morning"); if (b) { whens.add("Beside"); if (l[7] >= N.core.NEAR) whens.add("Near"); }
  const ways = D.ways.filter((w) => whens.has(w.when));
  const list = D.kinds.filter((k) => k.id !== "remember" && k.pose !== "Sitting" && (k.id !== "call" || b)).map((k) => {
    const after = [...l]; for (const [n, x] of k.eases) after[n] = Math.max(after[n] - x, 0);
    const relief = strain(l) - strain(after), by = []; if (k.big && b) by.push(["となりで作業中", 0.35]); if (k.big && h >= 1 && h < 8) by.push(["夜中", 0.6]); if (k.no) by.push(["まだ動きがない", 0.7]);
    for (const w of ways) if (w.tilt[k.id]) by.push([w.a, 1 + w.tilt[k.id]]);
    const lean = 1 + clamp(ways.reduce((s, w) => s + (w.tilt[k.id] ?? 0), 0), -N.core.TILT_MAX, N.core.TILT_MAX), cut = (k.big && b ? 0.35 : 1) * (k.big && h >= 1 && h < 8 ? 0.6 : 1) * (k.no ? 0.7 : 1), cost = 0.08 * k.effort * (1 + l[0]) * (1 - 0.4 * stir);
    return { k, relief, by, cost, w: Math.max(relief * cut * lean - cost, 0) };
  }).sort((a, c) => c.w - a.w);
  return { t, stir, ways, list };
}
W.will = { title: "足りなさを動かして、したいことを変える", lead: "つまみを動かすと、したさの順番が変わる。棒を押すと、その点の計算が出る。式と数字は、いまのコードと同じもの。", run(el) {
  const s = { open: null }, BAR = N.core.THRESHOLD / (N.core.PUSH * N.core.LEAK), load = (p) => { const [, l, h, g, m, b] = PRE[p]; Object.assign(s, { p, l: [...l], h, g, m, b, open: null }); paint(); };
  el.innerHTML = `<div class="set" role="group" aria-label="例"><b>例</b><div class="seg" id="wp"></div></div><div class="cols three" style="margin-top:20px"><div><h3>足りなさ</h3>${D.needs.map((n, i) => `<div class="sl"><label for="wn${i}">${n.name}</label><input type="range" id="wn${i}" min="0" max="1" step="0.05"></div>`).join("")}</div><div><h3>気分（点を動かせる）</h3><svg id="bmood" viewBox="0 0 300 260" role="img" aria-label="気分の地図。横がよさ、縦が元気"></svg><div class="sl" style="margin-top:12px"><label for="wh"></label><input type="range" id="wh" min="0" max="23"></div><div class="seg" id="ww" role="group" aria-label="使う人" style="margin-top:8px"></div></div><div><div class="say"><b id="wsay"></b><span id="wwhy"></span></div><h3>したさ（縦の線をこえると、意思になる）</h3><div class="rows" id="wrows"></div><p class="sum" id="wsum"></p><ul class="rules" id="wrules"></ul></div></div><p class="note">本物では、このほかに昔の記憶・癖・好み・飽き・少しのゆらぎも足す。ここでは立っているときとして計算し、眠さと空腹が気分を引く分は省いた。</p>`;
  const slide = (e, v, c) => { e.value = v; e.style.setProperty("--v", pct((v - e.min) / (e.max - e.min))); e.style.setProperty("--c", c); };
  function paint() {
    const { t, stir, ways, list } = think(s), { k, w } = list[0], ok = w > BAR, gain = ([n, x]) => s.l[n] ** 4 - Math.max(s.l[n] - x, 0) ** 4, n = [...k.eases].sort((a, b) => gain(b) - gain(a))[0][0], much = s.l[n] + 0.1 * stir, lv = much >= N.core.STRONG ? 2 : much >= N.core.USUAL ? 1 : 0;
    const line = D.lines.find((x) => x[0] === k.id && x[1] === t && x[2] === ["Maybe", "Want", "Go"][lv])?.[3] ?? k.say[lv][0], more = ways.filter((x) => x.because && (x.tilt[k.id] ?? 0) >= 0.15).sort((a, b) => b.tilt[k.id] - a.tilt[k.id])[0]?.because;
    $("wsay").textContent = ok ? `「${line}」` : "……（まだ、何かしたいほどではない）"; $("wwhy").textContent = ok ? `理由：${D.needs[n].why}${more ? `。${more}` : ""}${k.no ? "（まだ動きがないので、思うだけ）" : ""}` : "足りなさが小さいと、意思にならない";
    const max = Math.max(w, BAR * 1.6), on = list.find((x) => x.k.id === s.open) ?? list[0];
    $("wrows").innerHTML = list.slice(0, 7).map((x) => row(x.k.name, x.k.no ? "まだできない" : "", [[0, x.w / max, x.w > BAR ? "" : "un"]], BAR / max, x.w.toFixed(2), `data-k="${x.k.id}" aria-pressed="${x === on}"`)).join("");
    for (const b of $("wrows").children) b.onclick = () => { s.open = b.dataset.k; paint(); $("wrows").querySelector(`[data-k="${s.open}"]`)?.focus(); };
    const wait = on.w > BAR ? -N.core.LEAK * Math.log(1 - BAR / on.w) : 0;
    $("wsum").innerHTML = `<b>${on.k.name}</b>：楽になる分 ${on.relief.toFixed(2)}${on.by.map(([a, x]) => `、${a} ×${x.toFixed(2)}`).join("")}、めんどうさで −${on.cost.toFixed(2)}。<br>答えは ${on.w.toFixed(2)}。${on.w > BAR ? `このまま続くと、約 ${Math.max(1, Math.round(wait))} 秒でたまって意思になる。` : "線に届かないので、いつまでもたまらない。"}`;
    $("wrules").innerHTML = ways.map((x) => `<li>${x.a}、${x.b}${x.because ? "" : "<em>（自分では気づいていない）</em>"}</li>`).join("");
    root.querySelector("label[for=wh]").textContent = `${s.h} 時`; slide($("wh"), s.h, "var(--hear)"); s.l.forEach((v, i) => slide($(`wn${i}`), v, "var(--feel)"));
    // 気分の地図。だるいの境は、時刻で動く
    const X = (v) => 150 + v * 150, Y = (v) => 130 - v * 130, dull = clamp(-0.3 - home(s.h), -1, 1), r = (a, b, c, d, name) => `<rect x="${X(a)}" y="${Y(d)}" width="${X(b) - X(a)}" height="${Y(c) - Y(d)}" fill="${TONE[name][1]}" stroke="var(--card)" stroke-width="3"/>`, lab = (x, y, ...a) => a.map((z, i) => `<text x="${x}" y="${y + i * 19}">${z}</text>`).join("");
    $("bmood").innerHTML = r(0.25, 1, 0.05, 1, "Happy") + r(0.25, 1, -1, 0.05, "Calm") + r(-1, -0.25, 0.05, 1, "Prickly") + r(-1, -0.25, -1, 0.05, "Low") + r(-0.25, 0.25, dull, 1, "Usual") + r(-0.25, 0.25, -1, dull, "Dull") + lab(243, 30, "機嫌がいい") + lab(243, 230, "おだやか") + lab(56, 24, "少し気が", "立っている") + lab(56, 214, "少し", "沈んでいる") + lab(150, 24, "ふだん", "どおり") + lab(150, 230, "だるい") + `<circle cx="${X(s.g)}" cy="${Y(s.m)}" r="13" fill="#1d1838" stroke="#fff" stroke-width="4"/>`;
    seg($("wp"), Object.entries(PRE).map(([a, b]) => [a, b[0]]), s.p, load); seg($("ww"), [["0", "だれもいない"], ["1", "となりで作業中"]], s.b, (v) => { s.b = +v; s.p = ""; paint(); });
  }
  D.needs.forEach((_, i) => { $(`wn${i}`).oninput = (e) => { s.l[i] = +e.target.value; s.p = ""; paint(); }; }); $("wh").oninput = (e) => { s.h = +e.target.value; s.p = ""; paint(); };
  const drag = (e) => { const r = $("bmood").getBoundingClientRect(); s.g = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -0.95, 0.95); s.m = clamp(1 - ((e.clientY - r.top) / r.height) * 2, -0.95, 0.95); s.p = ""; paint(); };
  $("bmood").onpointerdown = (e) => { $("bmood").setPointerCapture(e.pointerId); drag(e); }; $("bmood").onpointermove = (e) => { if (e.buttons) drag(e); };
  load("room");
} };

/* 昔の記憶（past.rs の wander） */
const KEPT = { Clear: ["覚えている", "そのまま話せる。"], Patchy: ["ところどころ", "残っている部分だけ話す。"], Mistaken: ["思い違い", "まちがったまま、本当だと思って話す。"], Record: ["記録だけ", "自分からは浮かばない。見せられれば認める。"], Lost: ["忘れた", "話せない。でも、好き嫌いだけは少し残っている。"] };
const CUE = { // [当てはまるか, 名前]
  Did: [(m, k) => m.did === k, (k) => `${kindName(k)}`], Hours: [(m, a, b) => m.hour >= a && m.hour < b, (a, b) => `${a}〜${b} 時`], Afternoon: [(m) => m.hour >= 13 && m.hour < 17, () => "昼すぎ"], Evening: [(m) => m.hour >= 17 && m.hour < 21, () => "夕方"], Night: [(m) => m.hour < 4 || m.hour >= 21, () => "夜"],
  Months: [(m, a) => a.includes(m.month), (a) => `${a.join("・")} 月`], Day: [() => false, (a, b) => `${a} 月 ${b} 日`], Friday: [(m) => m.week === "fri", () => "金曜"], Sunday: [(m) => m.week === "sun", () => "日曜"], Rain: [(m) => m.sky === "rain", () => "雨"], Snow: [(m) => m.sky === "snow", () => "雪"],
  Beside: [(m) => m.who === "beside", () => "となりに人"], Alone: [(m) => m.who === "alone", () => "ひとり"], Cared: [(m) => m.cared, () => "かまわれた"], Unanswered: [(m) => m.unanswered, () => "返事がない"], CutShort: [(m) => m.cut, () => "途中で止まった"], Sleepy: [(m) => m.sleepy, () => "眠い"], Hungry: [(m) => m.hungry, () => "空腹"], WantsGacha: [(m) => m.gacha, () => "ガチャしたい"],
};
const fan = (c) => { const k = JSON.stringify(c); return D.episodes.filter((e) => e.cues.some((g) => g.some((x) => JSON.stringify(x) === k))).length; };
const cueName = ([k, ...a]) => CUE[k]?.[1](...a) ?? k, power = (c) => Math.max(2 - Math.log(Math.max(fan(c), 1)), 0);
/** 当てはまる組のうち、いちばん強いもの：[強さ, 組] */
const pull = (m, cues) => cues.filter((g) => g.every(([k, ...a]) => CUE[k]?.[0](m, ...a))).map((g) => [Math.min(g.reduce((s, c) => s + power(c), 0), N.past.CUE_MAX), g]).sort((a, b) => b[0] - a[0])[0];
W.old = { title: "きっかけを変えて、何を思い出すかを見る", lead: "時刻や天気を変えると、合う話だけが並ぶ。縦の線をこえた話から、くじで 1 つ浮かぶ。", run(el, more) {
  const s = { hour: 18, month: 12, sky: "rain", who: "alone", did: "code", week: "", day: 0, uses: {}, last: null, pickNo: null }, did = [...new Set(D.episodes.flatMap((e) => e.cues.flat()).filter((c) => c[0] === "Did").map((c) => c[1]))];
  el.innerHTML = `<div class="cols"><div id="octl"></div><div><div class="say" aria-live="polite"><b id="osay"></b><span id="owhy"></span></div><div class="turn" style="margin:0 0 16px"><button type="button" id="ogo">1 つ思い出す</button><button type="button" id="oday">次の日にする</button><button type="button" id="ozero">はじめから</button></div><h3>いまのきっかけに合う話（縦の線が、浮かぶ境）</h3><div class="rows" id="orows"></div><p class="sum" id="osum"></p></div></div><p class="note">特定の日付（7 月 7 日など）のきっかけと、毎日の出来事は、ここでは省いた。本物では、次に浮かぶまで ${N.past.GAP} 分以上あける。</p>`;
  more.innerHTML = `<div class="try"><h2>${D.episodes.length} 話の棚</h2><p>太い枠が、いまのきっかけに合う話。押すと、何の話で、何がきっかけかが出る。</p><div class="box"><ul class="kept">${Object.entries(KEPT).map(([k, v]) => `<li><i class="${k}"></i><b>${D.episodes.filter((e) => e.kept === k).length}</b>${v[0]}</li>`).join("")}</ul><div class="shelf" id="oshelf">${D.episodes.map((e) => `<button type="button" class="${e.kept}" aria-label="${e.no} 話：${KEPT[e.kept][0]}">${e.no}</button>`).join("")}</div><div class="tale" id="otale" aria-live="polite"></div></div></div>`;
  const title = (e) => esc(e.about || (e.kept === "Lost" ? "ネムには思い出せない話" : "記録にだけ残っている話"));
  const tale = (i) => { const e = D.episodes[i]; [...$("oshelf").children].forEach((b, j) => b.setAttribute("aria-pressed", i === j)); $("otale").innerHTML = `<b>${e.no}. ${title(e)}</b>${KEPT[e.kept][0]}。${KEPT[e.kept][1]}<br>きっかけ：${e.cues.length ? e.cues.map((g) => g.map(cueName).join("＋")).join("、または ") : "なし"}${e.tilt.length ? `<br>浮かぶと：${e.tilt.map(([k, x]) => `${kindName(k)} ${x > 0 ? "＋" : "−"}${Math.round(Math.abs(x) * 100)}%`).join("、")}` : ""}`; };
  const score = (e, hit) => { const uses = s.uses[e.no] ?? [], ago = uses.map((d) => s.day - d), start = e.kept === "Patchy" ? N.past.PATCHY : N.past.START, base = Math.log(Math.exp(start) + ago.reduce((a, d) => a + Math.max(d, 1) ** -0.5, 0)), had = uses.length ? N.past.JUST_HAD * Math.exp(-ago.at(-1) / N.past.JUST_HAD_FOR) : 0; return { e, group: hit[1], base, cue: hit[0], had, fresh: ago.at(-1) === 0, total: base + hit[0] - had }; };
  let list = [];
  function paint() {
    const hits = new Map(D.episodes.map((e) => [e.no, pull(s, e.cues)]).filter(([, h]) => h));
    list = D.episodes.filter((e) => hits.has(e.no) && !["Record", "Lost"].includes(e.kept)).map((e) => score(e, hits.get(e.no))).sort((a, b) => b.total - a.total);
    const live = list.filter((x) => !x.fresh && x.total > N.past.PAST_BAR), may = list.some((x) => !x.fresh && x.total + N.past.NOISE > N.past.PAST_BAR), top = live[0]?.total ?? 0, all = live.reduce((a, x) => a + Math.exp((x.total - top) / N.past.SPREAD), 0), chance = (x) => (live.includes(x) ? Math.exp((x.total - top) / N.past.SPREAD) / all : 0), at = (v) => (v + 3.5) / 5.5;
    const on = list.find((x) => x.e.no === s.pickNo) ?? list[0];
    $("orows").innerHTML = list.slice(0, 8).map((x) => row(title(x.e), x.group.map(cueName).join("＋"), [[0, at(x.total), chance(x) ? "" : "un"]], at(N.past.PAST_BAR), chance(x) ? `${Math.round(100 * chance(x))}%` : x.fresh ? "休み" : "—", `data-no="${x.e.no}" aria-pressed="${x === on}"`)).join("") || "<p>合う話がない。ここでは何も思い出さない。</p>";
    for (const b of $("orows").querySelectorAll("button")) b.onclick = () => { s.pickNo = +b.dataset.no; paint(); $("orows").querySelector(`[data-no="${s.pickNo}"]`)?.focus(); };
    $("osum").hidden = !on; if (on) $("osum").innerHTML = `<b>${title(on.e)}</b>：思い出しやすさ ${on.base.toFixed(2)}、きっかけ ＋${on.cue.toFixed(2)}${on.had > 0.01 ? `、浮かんだばかり −${on.had.toFixed(2)}` : ""}。<br>合わせて ${on.total.toFixed(2)}（境は ${N.past.PAST_BAR}）。${on.fresh ? `${N.past.AGAIN} 時間たつまで、また浮かばない。` : `本物では、ここに ±${N.past.NOISE} のゆらぎが付く。`}<br>${on.group.map((c) => `「${cueName(c)}」は ${fan(c)} 話が使うきっかけなので、強さ ${power(c).toFixed(2)}`).join("。")}。`;
    [...$("oshelf").children].forEach((b, i) => b.classList.toggle("hit", hits.has(D.episodes[i].no)));
    $("osay").textContent = s.last ? s.last[0] : may ? "……（まだ思い出していない）" : "……（何も浮かばない）"; $("owhy").textContent = s.last?.[1] ?? "「1 つ思い出す」を押すと、くじを引く";
    $("ogo").disabled = !may;
  }
  const months = (v) => `${v} 月`, fresh = () => { s.last = null; s.pickNo = null; paint(); };
  controls($("octl"), [{ k: "hour", max: 23, text: (v) => `${v} 時` }, { k: "month", min: 1, max: 12, text: months }, { k: "sky", name: "箱庭の天気", list: [["clear", "はれ"], ["rain", "雨"], ["snow", "雪"]] }, { k: "who", name: "使う人", list: [["alone", "いない"], ["beside", "となりで作業中"]] }, { k: "did", name: "ネムが直前にしたこと", list: [["", "とくにない"], ...did.map((k) => [k, kindName(k)])] }, { k: "week", name: "曜日", list: [["", "ふつうの日"], ["fri", "金曜"], ["sun", "日曜"]] }, { name: "いまのようす", on: { sleepy: "眠い", hungry: "空腹", gacha: "ガチャしたい", cared: "かまわれた", unanswered: "返事がない", cut: "途中で止まった" } }], s, fresh);
  $("ogo").onclick = () => {
    const live = list.filter((x) => !x.fresh).map((x) => ({ ...x, total: x.total + N.past.NOISE * (2 * Math.random() - 1) })).filter((x) => x.total > N.past.PAST_BAR); if (!live.length) { s.last = ["……（ゆらぎで、どれも境に届かなかった）", "もう 1 回引ける"]; return paint(); }
    const top = Math.max(...live.map((x) => x.total)), w = live.map((x) => Math.exp((x.total - top) / N.past.SPREAD)); let r = Math.random() * w.reduce((a, b) => a + b, 0); const e = live[Math.max(w.findIndex((x) => (r -= x) <= 0), 0)].e, quiet = Math.random() < N.past.KEPT_IN || !e.lines.length;
    s.uses[e.no] = [...(s.uses[e.no] ?? []), s.day].slice(-N.past.USES_KEEP); s.pickNo = e.no; s.last = [quiet ? "……（思うだけで、口には出さない）" : `「${e.lines[Math.floor(Math.random() * e.lines.length)]}」`, `「${e.about}」を思い出した。${e.tilt.length ? `${N.past.STAYS} 分のあいだ、${e.tilt.map(([k, x]) => `${kindName(k)}を${x > 0 ? "したく" : "したくなく"}なる`).join("、")}。` : ""}`]; tale(D.episodes.indexOf(e)); paint();
  };
  $("oday").onclick = () => { s.day++; s.last = null; paint(); }; $("ozero").onclick = () => { s.uses = {}; s.day = 0; fresh(); };
  [...$("oshelf").children].forEach((b, i) => { b.onclick = () => tale(i); }); tale(1);
} };

/* 人柄と仲（experience/src/personality.rs） */
const FEEL = ["喜び", "怒り", "悲しみ", "不安", "驚き", "照れ", "達成感", "退屈"], TIE = ["信頼", "親密さ", "尊敬", "安心感", "警戒心", "張り合い", "距離", "冗談の通じやすさ"];
const SAID = [["praise", "「すごい」"], ["solved", "「一緒に調べたら直った」"], ["promise", "「約束を守ってくれた」"], ["broken_promise", "「約束を破った」"], ["distance", "「少し距離を置きたい」"], ["no_humor", "「冗談はやめて」"], ["humor", "「冗談言っていいよ」"], ["contest", "「勝負しよう」"], ["respect", "「気持ちをわかってくれてありがとう」"]];
/** 言われたことで動いたあとの気持ちと、機嫌（pleasure） */
const feelNext = ({ feel, joy }, k) => { const g = +(k === "solved"), p = +(k === "praise"), q = [0.65 * g + 0.2 * p, 0, 0, 0, 0, 0.1 * p, 0.8 * g, 0], next = feel.map((x, i) => x + (1 - x) * q[i]); return { feel: next, joy: clamp(joy + 0.18 * (next[0] - feel[0]) + 0.12 * (next[6] - feel[6]), -1, 1) }; };
const feelPass = ({ feel, joy }, min) => ({ feel: feel.map((x, i) => (min >= 1440 ? 0 : x * 2 ** (-min / N.persona.HALVES[i]))), joy: joy * 2 ** (-min / (18 * 60)) });
W.persona = { title: "ことばをかけて、気持ちと関係の動きを見る", lead: "押したことばを、ネムが経験として受け取る。気持ちはすぐ薄れ、関係はほんの少しだけ残る。", run(el) {
  const zero = () => ({ feel: Array(8).fill(0), joy: 0, tie: [...N.persona.INITIAL], base: [...N.persona.INITIAL], last: "まだ何も言っていない" }); let s = zero();
  el.innerHTML = `<h3>言ってみる</h3><div class="seg" id="ps"></div><div class="turn" style="max-width:34em;margin:12px 0 22px"><button type="button" id="p30">30 分たつ</button><button type="button" id="p1d">次の日になる</button><button type="button" id="p0">はじめから</button></div><div class="cols"><div><h3>8 つの気持ち（線をこえると名前が付く）</h3><div class="rows" id="pf"></div></div><div><h3>8 つの関係（線が、はじめの値）</h3><div class="rows" id="pt"></div></div></div><p class="sum" id="psum" aria-live="polite"></p><p class="note">「一緒に調べたら直った」は、本物では 2 つの経験（一緒に調べた・うまくいった）を、確かめてから受け取る。ここではすぐ足している。</p>`;
  const change = (i, k) => { const x = s.tie[i], d = k > 0 ? k * (1 - x) : k * x; s.tie[i] = Math.round(clamp(x + d, s.base[i] - 0.1, s.base[i] + 0.1) * 1000) / 1000; };
  function paint() {
    $("pf").innerHTML = FEEL.map((n, i) => row(n, `${N.persona.HALVES[i]} 分で半分`, [[0, s.feel[i], s.feel[i] >= 0.25 ? "" : "un"]], 0.25, s.feel[i].toFixed(2))).join("");
    $("pt").innerHTML = TIE.map((n, i) => { const a = N.persona.INITIAL[i], b = s.tie[i]; return row(n, "", [[0, Math.min(a, b), "more"], [Math.min(a, b), Math.abs(b - a)]], a, b.toFixed(2)); }).join("");
    const top = s.feel.indexOf(Math.max(...s.feel)), notes = [...(s.feel[top] >= 0.25 ? [`気分：${FEEL[top]}が${s.feel[top] >= 0.5 ? "強い" : "少しある"}`] : s.joy >= 0.03 ? ["気分：なんとなく機嫌がいい"] : []), ...D.says.flatMap((x, i) => { const d = s.tie[i] - N.persona.INITIAL[i]; return d >= 0.03 ? [x[0]] : d <= -0.03 ? [x[1]] : []; })];
    $("psum").innerHTML = `${s.last}。<br><b>返事を書く AI に渡るメモ</b>：${notes.length ? notes.join("。") : "なし（ふだんどおりなので渡さない）"}`;
  }
  buttons($("ps"), SAID, (k) => {
    Object.assign(s, feelNext(s, k));
    for (const [i, x] of D.ties[k === "solved" ? "pair" : k] ?? []) change(i, x); s.last = `${SAID.find((x) => x[0] === k)[1]}と言った`; paint();
  });
  const pass = (min, t) => { Object.assign(s, feelPass(s, min)); s.last = t; };
  $("p30").onclick = () => { pass(30, "30 分たった"); paint(); }; $("p1d").onclick = () => { pass(1440, "次の日になった。8 つの気持ちは消え、関係と、少しの機嫌は残る"); s.base = [...s.tie]; paint(); }; $("p0").onclick = () => { s = zero(); paint(); }; $("ps").querySelector("[data-k=solved]").click();
} };

/* 気分（mood.rs の feel・pass） */
W.mood = { title: "同じことをくり返すと、慣れていく", lead: "ボタンを続けて押すと、揺れがだんだん小さくなる。しばらくあけると、また新しく感じる。", run(el) {
  const ev = { win: ["ガチャに勝った", 0.4, 0.2], lose: ["レスバに負けた", -0.4, 0.3], cared: ["撫でてもらった", 0.25, 0.15], danced: ["踊った", ...D.feels.danced], cut: ["途中で止められた", ...D.feels["cut-short"]], back: ["久しぶりに会えた", ...D.feels.back] }, M = N.mood, zero = () => ({ good: 0, stir: 0, exp: {}, log: [], hour: 16 }); let s = zero();
  el.innerHTML = `<div class="cols"><div><h3>あったこと</h3><div class="seg" id="me"></div><div class="turn" style="margin:14px 0 20px"><button type="button" id="m1h">1 時間たつ</button><button type="button" id="m3d">3 日たつ</button><button type="button" id="m0">はじめから</button></div><div class="say" aria-live="polite"><b id="mt"></b><span id="ms"></span></div></div><div><h3>1 回ごとの、よさの揺れ（上がよい、下がいや）</h3><div class="jumps" id="mj"></div><div class="rows" id="mr"></div></div></div>`;
  const push = (x, by) => clamp(x + by * (x * by > 0 ? 1 - Math.abs(x) : 1), -1, 1);
  const pass = (min) => { s.good *= 0.5 ** (min / M.GOOD_HALF); s.stir *= 0.5 ** (min / M.STIR_HALF); for (const k in s.exp) s.exp[k] *= 0.5 ** (min / M.EXPECT_HALF); s.hour = (s.hour + min / 60) % 24; };
  const both = (x) => [[x < 0 ? 0.5 + x / 2 : 0.5, Math.abs(x) / 2]], num = (x) => `${x < -0.004 ? "−" : ""}${Math.abs(x).toFixed(2)}`;
  function paint(text) {
    $("mt").textContent = TONE[toneOf(s.good, s.stir, s.hour)][0]; $("ms").textContent = text;
    $("mj").innerHTML = s.log.slice(-12).map((x) => `<i class="${x < 0 ? "neg" : ""}" style="--h:${Math.abs(x) * 170}px"></i>`).join("");
    $("mr").innerHTML = row("いまのよさ", "", both(s.good), 0.5, num(s.good)) + row("いまの元気", `${Math.floor(s.hour)} 時のふだん ${num(home(s.hour))}`, both(clamp(home(s.hour) + s.stir, -1, 1)), 0.5, num(home(s.hour) + s.stir)) + Object.entries(s.exp).filter(([, v]) => Math.abs(v) > 0.005).map(([k, v]) => row(`予想：${ev[k][0]}`, "", both(v), 0.5, num(v))).join("");
  }
  buttons($("me"), Object.entries(ev).map(([k, v]) => [k, v[0]]), (k) => {
    const [name, good, stir] = ev[k], old = s.exp[k] ?? 0, felt = good + M.COLOUR * s.good * Math.abs(good); let gap = M.ALWAYS * felt + (1 - M.ALWAYS) * (felt - old); gap = good >= 0 ? Math.max(gap, 0) : Math.min(gap, 0);
    s.exp[k] = old + M.LEARN * (good - old); s.good = push(s.good, gap); s.stir = push(s.stir, stir * clamp(gap / good, 0, 1)); s.log.push(gap); paint(`${name}。予想 ${num(old)} との差で、${num(gap)} 揺れた`);
  });
  $("m1h").onclick = () => { pass(60); paint("1 時間たった。元気は半分、よさは少し戻った"); }; $("m3d").onclick = () => { pass(4320); paint("3 日たった。気分は戻り、予想も薄れた"); }; $("m0").onclick = () => { s = zero(); paint("まだ何も起きていない"); }; for (let i = 0; i < 5; i++) $("me").querySelector("[data-k=win]").click();
} };

/* 足りなさ（core.rs の lacks・pass） */
W.need = { title: "したあと、足りなさがもどるまで", lead: "することを選んで、時間を進める。減った分が、それぞれの速さで戻ってくる。", run(el) {
  const s = { kind: "walk", min: 0 }, BASE = { Body: 0.7, Company: 0.6, Curiosity: 0.65 }; el.innerHTML = `<div class="cols"><div id="nc"></div><div><h3>足りなさ（縦の線が、する前）</h3><div class="rows" id="nr"></div></div></div><p class="note">箱庭からもらう 6 つは、本当は暮らしに合わせて増え続ける。ここでは、する前を 0.5 にそろえた。「静かにしたい」は、ふだんは 0 で、かまわれすぎたときや沈んだときに増える。ここでは 0.3 とした。</p>`;
  controls($("nc"), [{ k: "min", max: 180, step: 5, text: (v) => (v ? `${v} 分あと` : "したすぐあと") }, { k: "kind", name: "したこと", list: D.kinds.filter((k) => k.id !== "remember").map((k) => [k.id, k.id === "call" ? "声をかけて、応えてもらう" : k.name]) }], s, () => {
    const k = D.kinds.find((x) => x.id === s.kind); $("nr").innerHTML = D.needs.map((n, i) => { const base = BASE[n.key] ?? (n.key === "Quiet" ? 0.3 : 0.5), cut = (k.eases.find((e) => e[0] === i)?.[1] ?? 0) * (k.no ? N.core.ONLY_SAID : 1), v = Math.max(base - cut * Math.exp(-s.min / n.back), 0); return row(n.name, i < 6 ? "箱庭から" : `${n.back} 分で 6 割もどる`, [[0, v, cut ? "" : "un"]], base, v.toFixed(2)); }).join("");
  });
} };

/* 無意識と癖（hidden.rs） */
W.habit = { title: "くり返すと、何日で癖になるか", lead: "夜にしたことのうち、同じことがどれだけ多いかで、癖の付き方が変わる。", run(el) {
  const s = { share: 60, times: 5, days: 21 }, H = N.hidden; el.innerHTML = `<div class="cols"><div><div id="hc"></div><p class="sum" id="hs" aria-live="polite"></p></div><svg class="chart" id="hg" viewBox="0 0 560 300" role="img" aria-label="日数と、したさの増え方"></svg></div>`;
  const run = (days) => { const out = [0]; let x = 0; for (let d = 1; d <= days; d++) { for (let i = 0; i < s.times; i++) x += H.LEARN * (s.share / 100 - x); x *= 0.5 ** (1 / H.FADES); out.push(clamp(H.PULL * (x - H.USUAL_SHARE), 0, H.MAX)); } return out; };
  controls($("hc"), [{ k: "share", max: 100, step: 5, text: (v) => `ショートの割合 ${v}%` }, { k: "times", min: 1, max: 12, text: (v) => `夜にすること ${v} 回` }, { k: "days", max: 60, text: (v) => `${v} 日目` }], s, () => {
    const all = run(60), X = (d) => 46 + d * 8.4, Y = (v) => 262 - (v / 0.32) * 240, v = all[s.days], first = all.findIndex((x) => x >= H.NAMED);
    $("hg").innerHTML = `${[0, 0.1, 0.2, 0.3].map((y) => `<path d="M46 ${Y(y)}H552" stroke="var(--line)" ${y === 0.1 ? 'stroke-dasharray="6 5"' : ""}/><text x="0" y="${Y(y)}">＋${y * 100}%</text>`).join("")}${[0, 20, 40, 60].map((d) => `<text x="${X(d) - (d === 60 ? 34 : 14)}" y="286">${d} 日</text>`).join("")}<path d="M${all.map((y, d) => `${X(d)} ${Y(y)}`).join("L")}" fill="none" stroke="var(--self)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${X(s.days)}" cy="${Y(v)}" r="10" fill="var(--ink)" stroke="var(--card)" stroke-width="4"/>`;
    $("hs").innerHTML = `<b>${s.days} 日目：夜は、ショートを見たさが ＋${Math.round(v * 100)}%</b><br>${first > 0 ? `${first} 日目から、設定の画面に「夜は、ついショートを見る」と出る。ネムが自分で気づくのは、それが ${N.grow.HABIT_FOR} 晩続いてから。` : "この割合だと、名前の付く癖にはならない。"}`;
  });
} };

/* 夜の整理（recall.rs の rank） */
W.grow = { title: "日記の 1 行が、長期記憶に残るか", lead: `日記の 1 行について、思い出され方を変える。合計が線をこえ、3 回以上・3 つ以上のことばで思い出されていれば残る。`, run(el) {
  const s = { n: 5, words: 4, days: 3, span: 4, ago: 1, avg: 0.7, tags: 3 }; el.innerHTML = `<div class="cols"><div id="gc"></div><div><div class="say" aria-live="polite"><b id="gt"></b><span id="gw"></span></div><h3>点の内訳</h3><div class="rows" id="gr"></div></div></div><p class="note">本物では、くり返し出てくる話題の行に、最大 ${(N.recall.LIGHT_BOOST_MAX + N.recall.REM_BOOST_MAX).toFixed(2)} 点が足される。</p>`;
  controls($("gc"), [{ k: "n", min: 1, max: 12, text: (v) => `思い出された ${v} 回` }, { k: "words", min: 1, max: 8, text: (v) => `別々のことば ${v} つ` }, { k: "days", min: 1, max: 8, text: (v) => `思い出された日 ${v} 日` }, { k: "span", max: 14, text: (v) => `最初から最後まで ${v} 日` }, { k: "ago", max: 30, text: (v) => `最後は ${v} 日前` }, { k: "avg", max: 1, step: 0.05, text: (v) => `関連の強さ ${v}` }, { k: "tags", max: 6, text: (v) => `話題のことば ${v} つ` }], s, () => {
    const div = Math.max(s.words, s.days), spread = s.days === 1 ? 0.2 : clamp(0.55 * clamp(Math.log1p(s.days - 1) / Math.log1p(4), 0, 1) + 0.45 * clamp(Math.max(s.span, s.days - 1) / 7, 0, 1), 0, 1), parts = [["回数", 0.24, clamp(Math.log1p(s.n) / Math.log1p(10), 0, 1)], ["関連の強さ", 0.3, s.avg], ["ことばの多さ", 0.15, clamp(div / 5, 0, 1)], ["新しさ", 0.15, 0.5 ** (s.ago / 14)], ["何日にもわたるか", 0.1, spread], ["話題の多さ", 0.06, s.tags / 6]], total = parts.reduce((a, [, w, x]) => a + w * x, 0), why = s.n < 3 ? "思い出された回数が 3 回より少ない" : div < 3 ? "いつも同じことばでしか思い出されていない" : total < 0.8 ? "点が 0.8 に届かない" : "";
    $("gt").textContent = why ? "日記のまま（長期記憶には移らない）" : "長期記憶に残る"; $("gw").textContent = why || "この夜の 3 時に、長期記憶のファイルへ書き足す（1 晩に 10 行まで）";
    $("gr").innerHTML = row("<b>合計</b>", "", [[0, total, why ? "un" : ""]], 0.8, total.toFixed(2)) + parts.map(([n, w, x]) => row(n, `いちばん多くて ${w}`, [[0, w, "un"], [0, w * x]], null, (w * x).toFixed(2))).join("");
  });
} };

/* 耳（gate.rs の points・pause.rs） */
W.hear = { title: "話しかけられたと思うかの点数", lead: "いまの様子と、聞こえたことばの形を選ぶ。合計が 0.5 以上なら答える。", run(el, more) {
  const s = { since: "none", ask: true, voice: "mine" }, G = N.gate; el.innerHTML = `<div class="cols"><div id="ec"></div><div><div class="say" aria-live="polite"><b id="et"></b><span id="ew"></span></div><div class="rows" id="er"></div></div></div><p class="note">点数の境は、設定から変えられる。</p>`;
  controls($("ec"), [{ k: "voice", name: "声", list: [["mine", "あなたの声"], ["other", "ほかの人の声"]] }, { k: "since", name: "ネムが話し終えてから", list: [["asked", `たずねた直後（${G.ASKED} 秒まで）`], ["soon", `${G.SOON} 秒以内`], ["later", `${G.LATER} 秒以内`], ["none", "もっと前"]] }, { name: "まわり", on: { call: "友達と通話中" } }, { name: "ことばの形", on: { called: "「ネム、」と呼ぶ", ask: "頼み・質問・あいさつ", job: "天気・タイマーなどの用事", answer: "「うん」「もっと」など返事", topic: "いまの話のことばが入る", name: "「ネムがさ」と話に出す", someone: "ほかの人を呼ぶ", cry: "「やば」「うわ」で始まる" } }], s, () => {
    const live = s.since !== "none", rows = [["はじめの点", s.call ? 0 : 0.2], ["会話の続き", { asked: 0.5, soon: 0.35, later: s.call ? 0.15 : 0.25, none: 0 }[s.since]], ["頼み・質問", s.ask ? (s.call ? 0.2 : 0.3) : 0], ["用事のことば", s.job && s.ask ? 0.2 : 0], ["返事らしさ", s.answer && live ? 0.2 : 0], ["同じ話題", s.topic && live ? 0.2 : 0], ["名前が話に出た", s.name ? 0.3 : 0], ["ほかの人あて", s.someone ? -0.5 : 0], ["ひとりごと", s.cry ? -0.3 : 0]].filter((r) => r[1] || r[0] === "はじめの点"), sum = s.called ? 1 : rows.reduce((a, r) => a + r[1], 0), pass = s.voice === "mine" && sum >= 0.4999;
    $("et").textContent = pass ? "答える" : "答えない"; $("ew").textContent = s.voice === "other" ? "登録した声と違うので、ことばは見ない" : s.called ? "名前を呼ばれたので、ほかの点は見ない" : pass ? "自分に話しかけられたと思った" : "自分あてではなさそう";
    $("er").innerHTML = s.voice === "other" ? "" : row("<b>合計</b>", "", [[0, Math.max(sum, 0) / 1.2, pass ? "" : "un"]], 0.5 / 1.2, sum.toFixed(2)) + (s.called ? "" : rows.map(([n, x]) => row(n, "", [[0, Math.abs(x) / 1.2, x < 0 ? "un" : ""]], null, `${x < 0 ? "−" : "＋"}${Math.abs(x)}`)).join(""));
  });
  const sec = (x) => `${x.toFixed(1)} 秒`, T = N.pause; more.innerHTML = `<div class="try"><h2>話し終わったかは、ことばの終わり方で決める</h2><p>声が止まってから、ネムが待つ長さ。言い終えた形なら短く、まだ続きそうなら長く待つ。</p><div class="box">${bars([["返事を考え始める", T.PAUSE, sec(T.PAUSE), "grow"], ["言い終えた形「教えて」", T.DONE, sec(T.DONE), "hear"], ["どちらとも言えない", T.WAIT, sec(T.WAIT), "hear"], ["まだ続きそう「明日の」", T.OPEN, sec(T.OPEN), "hear"]], (v) => (100 * v) / T.OPEN)}</div></div>`;
} };

/* 会話のメモ（talk/mod.rs の Question） */
/** 返事のあとの、質問の状態（talk/mod.rs の answer）。答えてもらったことは戻さず、待っていないときの相づちは数えない */
const talkNext = (state, k) => (k === "yes" ? "Yes" : k === "no" ? "Refused" : k === "later" ? (state === "Yes" ? state : "Later") : k === "out" ? (state === "Yes" ? state : "Open") : k === "how" && state === "Waiting" ? "Partly" : state);
W.talk = { title: "聞いたことが、どう片づくか", lead: "ネムが「発表、どうだった？」と聞いたあとの返事を選ぶ。返事で、質問の状態と、次に聞いてよいときが変わる。", run(el) {
  const S = { Waiting: ["答えを待つ", "12 時間は聞き直さない"], Partly: ["少し聞けた", "6 時間は聞かない"], Later: ["まだ分からない", "6 時間は聞かない"], Yes: ["答えてもらった", "7 日は聞かない"], Refused: ["話したくない", "最大 60 日、自分から出さない"], Open: ["また聞ける", "いつ聞いてもよい"] }, R = { yes: ["「うまくいった」", "Yes"], how: ["「いろいろあったよ」", "Partly"], later: ["「まだ結果出てない」", "Later"], no: ["「その話はしたくない」", "Refused"], other: ["「それよりラーメン食べたい」", "Waiting"], out: ["「結果出たよ」", "Open"], none: ["何も言わない", "Waiting"] }; let s = { state: "Waiting", times: 1, text: "ネムがたずねたところ" };
  el.innerHTML = `<div class="states" id="ts"></div><div class="cols"><div><h3>あなたの返事</h3><div class="seg" id="tr"></div></div><div><p class="say" aria-live="polite" style="margin:0"><b id="tt"></b><span id="tw"></span></p></div></div><p class="note">返事は、決まったことばの一覧と見比べて分ける。ここの返事は、それぞれの例。答えてもらった記録は 7 日で消える。食事のことは 4 時間、体調や予定は次の日になれば、また聞ける。</p>`;
  const paint = () => { $("ts").innerHTML = Object.entries(S).map(([k, v]) => `<div class="${k === s.state ? "now" : ""}"><b>${v[0]}</b>${k === "Waiting" && s.times > 1 ? "3 日は聞き直さない" : v[1]}</div>`).join(""); $("tt").textContent = S[s.state][0]; $("tw").textContent = s.text; };
  buttons($("tr"), [...Object.entries(R).map(([k, v]) => [k, v[0]]), ["again", "（時間がたって、もう 1 回聞く）"]], (k) => { if (k === "again") s = ["Yes", "Refused"].includes(s.state) ? { ...s, text: "この話は、しばらく自分からは聞かない" } : { state: "Waiting", times: s.state === "Waiting" ? s.times + 1 : 1, text: s.state === "Waiting" ? "2 回続けて返事がないので、次は 3 日あける" : "もう一度たずねたところ" }; else if (talkNext(s.state, k) === s.state && k !== "none" && R[k][1] !== s.state) s = { ...s, text: "いまの状態は変わらない" }; else if (k === "none" && s.state !== "Waiting") s = { ...s, text: "何も言わないので、変わらない" }; else s = { state: talkNext(s.state, k), times: s.times, text: { yes: "答えてもらったので、質問を閉じる", how: "結果までは分からなかったので、少し待つ", later: "まだ分からないと言われたので、時間をあける", no: "あなたが自分でこの話を出すまで、触れない", other: "ほかの話が返ってきたので、答えとは数えない", out: "分かるようになったので、聞いてよい", none: "追いかけずに待つ" }[k] }; paint(); }); paint();
} };

/* 日記と長期記憶（memory/search.rs） */
W.diary = { title: "ことばで日記を探す", lead: "探すことばを打つと、2 文字ずつに切って、日記の行と重なりを比べる。日記は見本。", run(el, more) {
  const rows = ["使う人が、発表の資料を夜中まで直していた", "ネルカがプリンを買ってきた。半分もらった", "ガチャで天井まで回した。もう回さない", "発表がうまくいったと聞いた。よかった", "Uber でカレーを頼んだら 40 分遅れて来た", "ひと晩で新しい踊りを覚えた", "プリンの容器をコップにした"];
  const cut = (t) => { const out = []; for (const w of t.toLowerCase().match(/[\u3040-\u30ff\u3400-\u9fff]+|[a-z0-9_]+/g) ?? []) if (/[a-z0-9_]/.test(w[0]) || w.length === 1) out.push(w); else for (let i = 0; i + 1 < w.length; i++) out.push(w.slice(i, i + 2)); return out; }, docs = rows.map(cut), avg = docs.reduce((a, d) => a + d.length, 0) / docs.length, { K1, B } = N.search;
  el.innerHTML = `<div class="cols"><div><label for="dq"><b>探すことば</b></label><input type="text" id="dq" value="発表どうだった" maxlength="30" autocomplete="off"><div class="seg" id="dx" style="margin-top:10px"></div><p class="sum" id="ds"></p></div><ol class="found" id="df"></ol></div>`;
  const paint = () => {
    const q = [...new Set(cut($("dq").value))], hit = rows.map((t, i) => { const d = docs[i], used = q.filter((w) => d.includes(w)), bm = used.reduce((a, w) => { const n = docs.filter((x) => x.includes(w)).length, f = d.filter((x) => x === w).length; return a + (Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * f * (K1 + 1)) / (f + K1 * (1 - B + (B * d.length) / avg)); }, 0); return { t, used, score: bm / (1 + bm) }; }).sort((a, b) => b.score - a.score);
    const mark = (t, words) => { const on = Array(t.length).fill(false), low = t.toLowerCase(); for (const w of words) for (let i = low.indexOf(w); i >= 0; i = low.indexOf(w, i + 1)) on.fill(true, i, i + w.length); return [...t].map((c, i) => `${on[i] && !on[i - 1] ? "<mark>" : ""}${esc(c)}${on[i] && !on[i + 1] ? "</mark>" : ""}`).join(""); };
    $("df").innerHTML = hit.map((h) => `<li class="${h.score ? "" : "no"}"><span>${mark(h.t, h.used)}</span><output>${h.score ? h.score.toFixed(2) : "—"}</output></li>`).join(""); $("ds").textContent = q.length ? `切ったことば：${q.join("・")}。${hit[0].score ? "" : "同じことばの行がないので、見つからない。"}` : "ことばを打つ";
  };
  $("dq").oninput = paint; buttons($("dx"), [["プリン", "プリン"], ["甘いもの", "甘いもの（見つからない例）"], ["Uber カレー", "Uber カレー"]], (k) => { $("dq").value = k; paint(); }); paint();
  const day = 1440, keeps = [["高まり（したさ）", N.core.LEAK / 60, `${N.core.LEAK} 秒`, "feel", 1], ["浮かんだ記憶の影響", N.past.STAYS, `${N.past.STAYS} 分`, "mem"], ["気分の元気", N.mood.STIR_HALF, "1 時間", "feel", 1], ["気分のよさ", N.mood.GOOD_HALF, "2.5 時間", "feel", 1], [`会話の ${N.talk.LINES} 行`, N.talk.LINES_KEEP * 60, "1 日", "mem"], ["話題・聞いたこと", N.talk.STATE_KEEP * 60, "7 日", "mem"], ["癖", N.hidden.FADES * day, `${N.hidden.FADES} 日`, "self", 1], ["話したくないと言われたこと", N.talk.REFUSAL_KEEP * 60, "60 日まで", "mem"], ["育った好み", N.grow.FADES * day, `${N.grow.FADES} 日`, "grow", 1], ["日記・長期記憶・昔の話", 1500 * day, "消えない", "mem"]];
  more.innerHTML = `<div class="try"><h2>覚えている長さは、部品ごとに違う</h2><p>右へ行くほど長い。目盛りは、右ほど詰めてある。</p><div class="box">${bars(keeps, (v) => 24 + (76 * Math.log(v / 1.5)) / Math.log((1500 * day) / 1.5))}<p class="note">はしがぼやけた棒は、消えるのでなく、その長さで半分に薄れる（「高まり」は約 3 分の 1）。</p></div></div>`;
} };

/* 箱庭の暮らし（life/sim.rs の choose） */
W.life = { title: "次に何をするかの選び方", lead: "欲求を動かすと、次にすることの点が変わる。うすい部分は、さいころで足される分（最大 15 点）。", run(el) {
  const s = { d: 60, h: 40, z: 45, a: 40, g: 55, v: 50, hour: 23, now: "shorts" }, A = [["sleep", "寝る"], ["shorts", "ショートを見る"], ["gacha", "ガチャを回す"], ["fight", "レスバする"], ["dev", "開発する"], ["anime", "アニメを見る"], ["laze", "だらだらする"]]; el.innerHTML = `<div class="cols"><div id="lc"></div><div><h3>点数</h3><div class="rows" id="lr"></div><p class="sum" id="ls" aria-live="polite"></p></div></div>`;
  controls($("lc"), [{ k: "hour", max: 23, text: (v) => `${v} 時` }, ...[["z", "眠気"], ["d", "刺激がほしい"], ["g", "ガチャ"], ["a", "認められたい"], ["v", "作りたい"], ["h", "空腹"]].map(([k, n]) => ({ k, max: 100, text: (v) => `${n} ${v}` })), { k: "now", name: "いましていること", list: A }], s, () => {
    const h = s.hour, night = h >= 1 && h <= 2 ? 0.9 : h >= 3 && h <= 9 ? 1.6 : h >= 10 && h <= 13 ? 1 : h >= 14 ? 0.2 : 0.6, raw = { sleep: s.z > (h >= 1 && h < 10 ? 55 : 75) ? s.z * night : 0, shorts: s.d * 1.3, gacha: s.g > 50 ? s.g : 0, fight: s.a, dev: s.v * 1.1 * (h >= 4 && h < 22 ? 1 : 1.3), anime: s.d * 0.8, laze: 25 }, list = A.map(([k, n]) => ({ k, n, v: raw[k] * (k === s.now ? 0.5 : 1) })).sort((a, b) => b.v - a.v), can = list.filter((x) => x.v + 15 >= list[0].v);
    $("lr").innerHTML = list.map((x) => row(x.n, x.k === s.now ? "いまの続きなので半分" : "", [[0, x.v / 170], [x.v / 170, 15 / 170, "more"]], null, Math.round(x.v))).join(""); $("ls").innerHTML = `<b>${can.length === 1 ? `次は「${can[0].n}」` : `次は${can.map((x) => `「${x.n}」`).join("か")}`}</b>${s.h > 65 && s.now !== "sleep" ? "<br>空腹が 65 をこえているので、並行して Uber を頼む。" : ""}`;
  });
} };

/* 返事を書く AI（chat/mod.rs の compose） */
W.ai = { title: "返事を書く AI に渡る紙", lead: "それぞれの部品が別々に書いたメモを、上から順につないで、最後にあなたのことばを置く。", run(el) {
  el.innerHTML = `<div class="cols" style="grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))"><ol class="paper">${[["self", "ネムはどんな子か・長期記憶", "会話を始めるときに 1 回だけ"], ["mem", "日記、または部屋であったこと", "はじめは今日と昨日の日記。続きなら、前に話してからの分"], ["hear", "ネムから話しかけたこと", "別の軽い AI が言ったことを伝える"], ["hear", "部屋が替わった知らせ", "2 人のチャットからグループへ、など"], ["self", "気持ち・関係・思い出した好み", "ふだんどおりなら空"], ["mem", "いまの会話", "聞いたこと・断られたこと"], ["hear", "聞いている曲", ""], ["self", "性格のつまみ", "動かしたものだけ"], ["feel", "自分からしたこと・気分・昔の話", "30 分以内にしたことと、話に出た昔のこと"], ["", "あなたのことば", ""]].map(([c, a, b]) => `<li style="background:color-mix(in srgb,var(--${c || "ink"}) 88%,#fff)"><b>${a}</b><span>${b}</span></li>`).join("")}</ol><div><h3>ここが、いまの脳の弱いところ</h3><p style="margin:0">メモを 1 つにまとめる係がいない。部品どうしの言うことがずれても、どれが大事かも、AI が返事を書きながら自分で決めている。</p><p>使っているアプリの種類は、設定の「見せるもの」でオンにしたときだけ、この紙に載る。</p><button type="button" class="plain" id="ahub">足りない部分「${P.hub.name}」を見る</button></div></div>`; $("ahub").onclick = () => dive("hub");
} };

/* ---------- 出し入れ ---------- */
function show() {
  if (st.inside) return inside();
  root.innerHTML = `<p class="lead">${D.about}</p><div class="bar"><div class="set" role="group" aria-label="見かた"><b>見かた</b><div class="seg" id="bscenes"></div></div><div class="set" role="group" aria-label="まだない部分"><b>まだない部分</b><div class="seg" id="bvoids"></div></div></div><div class="stage" id="bstage"><figure><svg id="bfig" role="group" aria-label="ネムの脳の絵。部品ごとに色が分かれている"></svg><ul class="bkey">${[["hear", "聞く・話す"], ["mem", "覚える"], ["feel", "感じる・したがる"], ["self", "自分らしさ"], ["grow", "暮らす・育つ"]].map(([k, n]) => `<li><i style="background:var(--${k})"></i>${n}</li>`).join("")}<li><i class="void"></i>まだない</li></ul><p class="note">場所は見やすさで決めた。本物の脳の位置とは、ぴったりは合わない。</p></figure><aside id="bpanel" aria-live="polite"></aside></div><div class="try"><h2>足りない部分</h2><p>「ネムの脳 v2」の案で足すもの。</p><div class="tabs">${Object.entries(D.missing).map(([k, m]) => `<button type="button" class="void" data-miss="${k}">${m.name}</button>`).join("")}</div><div id="bmiss" aria-live="polite"></div></div>${D.broken ? `<p class="note" style="color:var(--warn)">NEMU-Lab のコードが変わり、画面の計算と合わないところがある。</p>` : ""}`;
  for (const b of root.querySelectorAll("[data-miss]")) b.onclick = () => { for (const o of root.querySelectorAll("[data-miss]")) o.setAttribute("aria-pressed", o === b); const m = D.missing[b.dataset.miss]; $("bmiss").innerHTML = voidView(m).replace(/^<p.*?<\/p>/, ""); };
  top();
}
return {
  get part() { return st.inside ?? ""; }, calc: { home, toneOf, strain, power, feelNext, feelPass, talkNext }, get name() { return st.inside ? P[st.inside].name : ""; },
  open(part = "") { st.inside = deep(part) ? part : null; st.sel = null; show(); }, resize: () => { if (!st.inside) draw(); },
};
};
