// Issue の状態・依存・問題を計算する。GitHub にも画面にも触れない。
// 道具（dev.mjs）と Issue マップ（ブラウザ）が同じものを使うので、Node だけの機能を import しない。
// 状態の決まりは docs/development/ISSUES.md の「状態」、判定の出力は同じ文書の「判定の出力」。

/** 判定の出力の形の版。形を変えたら 1 増やし、ISSUES.md を直す */
export const SCHEMA = 2;
export const STATUS = { done: "完了", dropped: "見送り", decision: "決めること", paused: "中断", wip: "作業中", epic: "まとまり", wait: "待ち", ready: "着手できる" };
const KINDS = ["機能", "不具合", "作業", "調査", "要相談", "用語"];
const FOR_HUMAN = ["要相談", "用語"];
const DAY = 864e5;
const PATH_LIMIT = 50;
/** 取り切れていないと、依存の判定ができない欄 */
const DEEP = ["record", "blockedBy", "parent"];

/** 判定の理由。reasonCodes に入る。block は着手を止めるもの、auto は自律の着手だけを止めるもの */
export const REASONS = {
  closed: ["block", "閉じている"],
  decision: ["block", "本人が決めるのを待っている"],
  claimed: ["block", "ほかの作業が着手している"],
  paused: ["block", "中断した作業がある。resume で続ける"],
  epic: ["block", "まとまりなので、子から選ぶ"],
  "dependency-open": ["block", "依存先が終わっていない"],
  "dependency-behind-closed": ["block", "閉じた依存先の、さらに先の前提が終わっていない"],
  "dependency-dropped": ["block", "依存先が「対応しない」か「重複」で閉じている"],
  "dependency-unconfirmed": ["block", "依存先が、完了の理由が分からないまま閉じている"],
  "dependency-missing": ["block", "依存先が存在しない"],
  "dependency-unknown": ["block", "依存先の状態が取れていない"],
  "dependency-inconsistent": ["block", "依存先の状態が、読んだ途中で変わった"],
  "dependency-pr": ["block", "依存先の PR がマージされていない"],
  "dependency-self": ["block", "自分自身に依存している"],
  "dependency-inherited": ["block", "親が待っている前提が終わっていない"],
  "external-dependency": ["block", "外のリポジトリへの依存がある。人が確かめる"],
  cycle: ["block", "循環依存の中にある"],
  "parent-unavailable": ["block", "親の Issue が取れていない"],
  "parent-other-repo": ["block", "親が別のリポジトリにあり、その前提を見ていない"],
  "parent-partial": ["block", "親の Issue の情報が取り切れていない"],
  "parent-cycle": ["block", "親子のつながりが輪になっている"],
  "record-partial": ["block", "この Issue の情報が上限で切れている"],
  "fetch-incomplete": ["block", "GitHub からの取得が不完全"],
  "no-done-when": ["auto", "完了条件（- [ ] の行）がない"],
  "no-kind": ["auto", "種類のラベルがない"],
  "body-dependency": ["auto", "本文の Depends on が GitHub の依存にない（要確認）"],
  "for-human": ["auto", "本人が決める種類（要相談・用語）"],
  "no-area": ["note", "領域のラベルがない"],
};
const WHY = { open: "dependency-open", dropped: "dependency-dropped", duplicate: "dependency-dropped", unconfirmed: "dependency-unconfirmed", missing: "dependency-missing", unknown: "dependency-unknown", inconsistent: "dependency-inconsistent", "pr-open": "dependency-pr", "pr-closed": "dependency-pr", self: "dependency-self" };
const WHY_TEXT = { open: "開いている", dropped: "対応しないで閉じた", duplicate: "重複で閉じた", unconfirmed: "完了の理由が不明", missing: "存在しない", unknown: "取れていない", inconsistent: "読む途中で変わった", "pr-open": "PR がマージされていない", "pr-closed": "PR がマージされずに閉じた", self: "自分自身" };

export const sameRepo = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();

/** GitHub の state と stateReason から、閉じ方を分ける。理由のない CLOSED は「完了」にしない */
export function lifecycleOf(state, reason) {
  if (state === "OPEN") return "open";
  return { COMPLETED: "completed", NOT_PLANNED: "not-planned", DUPLICATE: "duplicate" }[reason] ?? "closed-unknown";
}

/** 本文の「Depends on #5、#6」「Depends on 持ち主/名前#7」「Depends on URL」を読む。コードとコメントの中は見ない。
 *  同じリポジトリの番号は、GitHub の依存へ移す候補として知らせるだけで、判定には使わない */
export function bodyDeps(body, repo) {
  const text = (body ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const numbers = new Set(), external = new Set();
  const ref = String.raw`(?:https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+|[\w.-]+\/[\w.-]+#\d+|#\d+)`;
  for (const m of text.matchAll(new RegExp(String.raw`Depends on[:：]?\s*(${ref}(?:\s*(?:,|、|と|and)\s*${ref})*)`, "gi"))) {
    for (const [r] of m[1].matchAll(new RegExp(ref, "g"))) {
      if (r[0] === "#") { numbers.add(+r.slice(1)); continue; }
      const [, name, n] = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:#|\/(?:issues|pull)\/)(\d+)$/.exec(r);
      if (sameRepo(name, repo)) numbers.add(+n);
      else external.add(`${name}#${n}`);
    }
  }
  return { numbers: [...numbers], external: [...external] };
}

/** 強連結成分をすべて返す（Tarjan）。行き止まりの側から順に出る。積み上げがあふれないよう、再帰を使わない */
export function components(nodes, next) {
  const index = new Map(), low = new Map(), on = new Set(), stack = [], found = [];
  let count = 0;
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work = [[root, 0, next(root)]];
    while (work.length) {
      const top = work[work.length - 1], [v, i, out] = top;
      if (i === 0 && !index.has(v)) { index.set(v, count); low.set(v, count++); stack.push(v); on.add(v); }
      const w = out[i];
      if (w !== undefined) {
        top[1]++;
        if (!index.has(w)) work.push([w, 0, next(w)]);
        else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        continue;
      }
      work.pop();
      if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(v))); }
      if (low.get(v) === index.get(v)) {
        const group = [];
        let w2;
        do { w2 = stack.pop(); on.delete(w2); group.push(w2); } while (w2 !== v);
        found.push(group.reverse());
      }
    }
  }
  return found;
}

/** 循環（2 件以上の強連結成分と、自分を指すもの） */
export const cycles = (nodes, next) => components(nodes, next).filter((g) => g.length > 1 || next(g[0]).includes(g[0]));

/**
 * raw: { issues, claims, others, quality, migrated }
 *   issues: { number, title, state, stateReason, body, labels[], assignees[], parent: 番号 | { number, repo },
 *             blockedBy[{ number, repo, state?, stateReason? }], prs[], milestone, createdAt, updatedAt, closedAt, partial?: [欄の名前] }
 *   claims: { [番号]: { ai, branch, state, since, at, next, reason, lastCommit } }
 *   others: { [番号]: { type: "PullRequest", state } | { type: "Missing" } | { type: "Unknown", why } }（一覧にない番号の正体）
 *   quality: { status, gaps: [{ what, kind, n?, blocksAll? }], fetchedAt, basis }（取得の完全さ）
 *   migrated: { [番号]: ["#5"] }（本文の Depends on のうち、照合済みのもの）
 */
export function build(raw, config, now = Date.now()) {
  const repo = config.repo, byNumber = new Map(), problems = [], seen = new Map();
  const say = (level, n, code, text) => problems.push({ level, n, code, text });
  const areaOf = new Map(config.areas.map((a) => [a.label, a.key]));
  const gaps = raw.quality?.gaps ?? [];
  const everywhere = gaps.filter((g) => g.blocksAll);
  // 同じ番号が 2 回来たら（読む途中で開閉が変わった）、新しいほうを使う
  const rows = new Map();
  for (const r of raw.issues ?? []) { const old = rows.get(r.number); if (!old || (r.updatedAt ?? "") >= (old.updatedAt ?? "")) rows.set(r.number, r); }
  for (const r of rows.values()) {
    const body = bodyDeps(r.body, repo);
    const native = (r.blockedBy ?? []).filter((b) => sameRepo(b.repo ?? repo, repo));
    const deps = [...new Set(native.map((b) => b.number))];
    seen.set(r.number, new Map(native.filter((b) => b.state).map((b) => [b.number, lifecycleOf(b.state, b.stateReason)])));
    const p = r.parent && typeof r.parent === "object" ? r.parent : r.parent ? { number: r.parent, repo } : null;
    const here = p && sameRepo(p.repo ?? repo, repo);
    const ack = new Set((raw.migrated?.[r.number] ?? []).map(String));
    const lifecycle = lifecycleOf(r.state, r.stateReason);
    byNumber.set(r.number, {
      n: r.number, title: r.title, open: lifecycle === "open", reason: r.stateReason ?? null, lifecycle, body: r.body ?? "",
      labels: r.labels ?? [], areas: (r.labels ?? []).map((l) => areaOf.get(l)).filter(Boolean),
      kind: (r.labels ?? []).find((l) => KINDS.includes(l)) ?? null,
      priority: r.labels?.includes("優先:高") ? "high" : r.labels?.includes("優先:低") ? "low" : "normal",
      who: r.assignees ?? [], parent: here ? p.number : null, parentRef: p && !here ? `${p.repo}#${p.number}` : null, children: [], blocks: [],
      deps,
      bodyDeps: body.numbers.filter((n) => !deps.includes(n) && !ack.has(`#${n}`)),
      external: [...new Set([...body.external, ...(r.blockedBy ?? []).filter((b) => b.repo && !sameRepo(b.repo, repo)).map((b) => `${b.repo}#${b.number}`)])],
      prs: r.prs ?? [], milestone: r.milestone ?? null, claim: raw.claims?.[r.number] ?? null, partial: r.partial ?? [],
      createdAt: r.createdAt, updatedAt: r.updatedAt, closedAt: r.closedAt ?? null,
    });
  }
  const all = [...byNumber.values()];
  for (const i of all) {
    if (i.parent && byNumber.has(i.parent) && i.parent !== i.n) byNumber.get(i.parent).children.push(i.n);
    for (const d of i.deps) byNumber.get(d)?.blocks.push(i.n);
  }

  // 祖先。取れない親・別のリポジトリの親・輪になった親子も返す
  const lineage = new Map();
  const ancestors = (i) => {
    if (lineage.has(i.n)) return lineage.get(i.n);
    const list = [], at = new Set([i.n]);
    let missing = null, foreign = i.parentRef, loop = false;
    for (let pn = i.parent; pn; ) {
      if (at.has(pn)) { loop = true; break; }
      const p = byNumber.get(pn);
      if (!p) { missing = pn; break; }
      at.add(pn); list.push(p);
      if (p.parentRef) { foreign = p.parentRef; break; }
      pn = p.parent;
    }
    const r = { list, missing, foreign, loop };
    lineage.set(i.n, r);
    return r;
  };
  const cut = new Set(gaps.filter((g) => g.n && (!g.field || DEEP.includes(g.field))).map((g) => g.n));
  const partial = (t) => cut.has(t.n) || t.partial.some((f) => DEEP.includes(f));
  // 受け継ぐ前提が分からないか（親・祖先が取れない、情報が足りない）。親ごとに 1 回だけ数える
  const unsure = new Map();
  const inheritsUnknown = (t) => {
    if (!unsure.has(t.n)) { const a = ancestors(t); unsure.set(t.n, !!(a.missing || a.foreign || a.loop || a.list.some(partial))); }
    return unsure.get(t.n);
  };
  for (const i of all) {
    const up = ancestors(i).list;
    const family = new Set(up.map((p) => p.n));
    // 親の依存は子も待つ。ただし、その親の下にあるもの（兄弟・子孫）と自分は除く。親が子孫を待っても、子に自己依存は生まれない
    const inherited = up.flatMap((p) => p.deps.filter((d) => {
      const t = byNumber.get(d);
      return d !== i.n && !(t && (t.n === p.n || ancestors(t).list.some((a) => a.n === p.n)));
    }));
    i.inheritedDeps = [...new Set(inherited)].filter((d) => !i.deps.includes(d));
    i.allDeps = [...new Set([...i.deps, ...inherited])].filter((d) => !family.has(d) || i.deps.includes(d));
  }

  // 依存先 1 件の見え方。via は「完了で閉じた中間」で、その先の前提をたどる
  const classify = (d) => {
    const t = byNumber.get(d);
    if (t) {
      if (t.open) return "open";
      if (t.lifecycle === "completed") return partial(t) || inheritsUnknown(t) ? "unknown" : "via";
      return { "not-planned": "dropped", duplicate: "duplicate" }[t.lifecycle] ?? "unconfirmed";
    }
    const o = raw.others?.[d];
    if (o?.type === "PullRequest") return o.state === "MERGED" ? "ok" : o.state === "OPEN" ? "pr-open" : "pr-closed";
    if (o?.type === "Unknown") return "unknown";
    return o ? "missing" : seenAny.has(d) ? "unknown" : "missing";
  };
  const seenAny = new Set([...seen.values()].flatMap((m) => [...m.keys()]));
  const edge = (i, d) => {
    if (d === i.n) return "self";
    const s = seen.get(i.n)?.get(d), t = byNumber.get(d);
    if (s && t && (s === "open") !== t.open) return "inconsistent";
    return classify(d);
  };

  // 完了で閉じた中間の先にある、終わっていない前提。閉じたもの同士の強連結成分ごとに、行き止まりの側から 1 回ずつ計算する（O(V+E)・前提の数）
  const under = new Map();
  const through = all.filter((i) => classify(i.n) === "via").map((i) => i.n);
  for (const group of components(through, (n) => byNumber.get(n).allDeps.filter((d) => d !== n && classify(d) === "via"))) {
    const acc = new Map(), inGroup = new Set(group);
    for (const m of group) for (const d of byNumber.get(m).allDeps) {
      const why = d === m ? "ok" : edge(byNumber.get(m), d);
      if (why === "ok") continue;
      if (why === "via") { if (!inGroup.has(d)) for (const [leaf, e] of under.get(d)) if (!acc.has(leaf)) acc.set(leaf, { why: e.why, from: m, next: d }); }
      else if (!acc.has(d)) acc.set(d, { why, from: m, next: null });
    }
    for (const m of group) under.set(m, acc);
  }
  const pathFrom = (d, leaf) => {
    const path = [d];
    for (let cur = d, e = under.get(d)?.get(leaf); e && path.length < PATH_LIMIT; cur = e.next, e = under.get(cur)?.get(leaf)) {
      if (e.from !== cur) path.push(e.from);
      path.push(e.next ?? leaf);
      if (e.next === null) break;
    }
    return path;
  };

  for (const i of all) {
    const leaves = new Map();
    if (i.open) for (const d of i.allDeps) {
      const why = edge(i, d), inherited = !i.deps.includes(d);
      if (why === "ok") continue;
      if (why === "via") { for (const [leaf, e] of under.get(d)) if (!leaves.has(leaf)) leaves.set(leaf, { why: e.why, path: [i.n, ...pathFrom(d, leaf)], inherited }); }
      else if (!leaves.has(d)) leaves.set(d, { why, path: [i.n, d], inherited });
    }
    i.blockingIssues = [...leaves].map(([n, e]) => ({ n, ref: `#${n}`, why: e.why, path: e.path, inherited: e.inherited }));
    i.blockingPaths = i.blockingIssues.map((b) => b.path);
    i.waitingFor = [...leaves.keys()];
    const anc = ancestors(i);
    i.waitingOutside = [...new Set([...i.external, ...anc.list.flatMap((p) => p.external)])];
    i.openChildren = i.children.filter((c) => byNumber.get(c).open);
    const at = i.claim && Math.max(...[i.claim.at, i.claim.lastCommit].filter(Boolean).map(Date.parse));
    i.staleDays = i.open && i.claim?.state === "active" ? Math.floor((now - at) / DAY) : 0;
    i.ancestry = anc;
  }

  // 終わらせるのに要るもの：依存先と、子 Issue
  const open = all.filter((i) => i.open);
  const needs = new Map(open.map((i) => [i.n, [...new Set([...i.allDeps, ...i.children])].filter((d) => byNumber.get(d)?.open)]));
  const cycleOf = new Map();
  for (const group of cycles(open.map((i) => i.n), (n) => needs.get(n))) {
    const members = [...group].sort((a, b) => a - b);
    for (const n of members) { byNumber.get(n).inCycle = true; cycleOf.set(n, members); }
    say("error", members[0], "cycle", members.length > 1 ? `循環依存：${members.map((n) => `#${n}`).join("・")} が互いを待っていて、どれも終われない` : `#${members[0]} が自分自身に依存している`);
  }
  // その Issue が終わらないと始められないものの数（間接も数える）
  const waiters = new Map(open.map((i) => [i.n, []]));
  for (const i of open) for (const d of i.waitingFor) if (d !== i.n) waiters.get(d)?.push(i.n);
  for (const i of open) {
    const reach = new Set([i.n]), queue = [i.n];
    while (queue.length) for (const w of waiters.get(queue.pop()) ?? []) if (!reach.has(w)) { reach.add(w); queue.push(w); }
    i.impact = reach.size - 1;
  }

  // 判定
  for (const i of all) {
    const codes = new Set(), anc = i.ancestry;
    delete i.ancestry;
    const hasDoneWhen = /- \[[ x]\]\s*\S/.test(i.body);
    if (!i.open) codes.add("closed");
    if (i.open) {
      if (i.labels.includes("要相談")) codes.add("decision");
      if (i.claim) codes.add(i.claim.state === "paused" ? "paused" : "claimed");
      if (i.openChildren.length) codes.add("epic");
      for (const b of i.blockingIssues) {
        codes.add(WHY[b.why]);
        if (b.path.length > 2) codes.add("dependency-behind-closed");
        if (b.inherited) codes.add("dependency-inherited");
      }
      if (i.waitingOutside.length) codes.add("external-dependency");
      if (i.inCycle) codes.add("cycle");
      if (anc.missing) codes.add("parent-unavailable");
      if (anc.foreign) codes.add("parent-other-repo");
      if (anc.loop) codes.add("parent-cycle");
      if (anc.list.some(partial)) codes.add("parent-partial");
      if (i.partial.length || gaps.some((g) => g.n === i.n)) codes.add("record-partial");
      if (everywhere.length) codes.add("fetch-incomplete");
      if (!hasDoneWhen && !FOR_HUMAN.some((l) => i.labels.includes(l))) codes.add("no-done-when");
      if (!i.kind) codes.add("no-kind");
      if (!i.areas.length) codes.add("no-area");
      if (i.bodyDeps.length) codes.add("body-dependency");
      if (FOR_HUMAN.some((l) => i.labels.includes(l))) codes.add("for-human");
    }
    i.reasonCodes = [...codes];
    const unknownData = ["dependency-unknown", "dependency-inconsistent", "parent-unavailable", "parent-other-repo", "parent-cycle", "parent-partial", "record-partial", "fetch-incomplete"].filter((c) => codes.has(c));
    i.dataQuality = !unknownData.length ? "complete" : codes.has("fetch-incomplete") || (codes.has("record-partial") && i.partial.includes("record")) ? "unknown" : "partial";
    i.work = !i.open || !i.claim ? "none" : i.claim.state === "paused" ? "paused" : "active";
    const blocked = i.blockingIssues.length || i.waitingOutside.length || i.inCycle;
    i.readiness = !i.open ? "closed" : codes.has("decision") ? "decision" : i.openChildren.length ? "epic" : blocked ? "waiting" : i.dataQuality !== "complete" ? "unknown" : "ready";
    i.status = !i.open ? (i.lifecycle === "not-planned" || i.lifecycle === "duplicate" ? "dropped" : "done")
      : codes.has("decision") ? "decision"
      : i.claim ? (i.claim.state === "paused" ? "paused" : "wip")
      : i.openChildren.length ? "epic"
      : i.readiness === "ready" ? "ready" : "wait";
    i.conflicts = [
      ...(i.open && i.claim ? [{ kind: "claim", ai: i.claim.ai, branch: i.claim.branch, state: i.claim.state }] : []),
      ...(cycleOf.has(i.n) ? [{ kind: "cycle", members: cycleOf.get(i.n) }] : []),
    ];
    i.holds = i.reasonCodes.filter((c) => REASONS[c]?.[0] === "block");
    i.canStart = i.open && i.readiness === "ready" && !i.claim && !i.holds.length;
    i.canAutoStart = i.canStart && !i.reasonCodes.some((c) => REASONS[c]?.[0] === "auto");
    // マージの前：前提がそろい、情報が完全で、子が残っていない。着手の予約は見ない（自分の作業のため）
    i.canMerge = i.open && !i.holds.some((c) => !["claimed", "paused", "epic", "decision"].includes(c)) && !i.openChildren.length && !codes.has("decision");
  }

  // 問題
  for (const g of gaps) say(g.blocksAll ? "error" : "warn", g.n ?? 0, "fetch", `取得が不完全：${g.what}（${g.kind}）${g.blocksAll ? "。着手できるとは言わない" : ""}`);
  const closedBehind = new Map();
  for (const i of all) {
    if (i.claim && !i.open) say("note", i.n, "claim-closed", `#${i.n} は閉じているのに、着手の予約が残っている（finish ${i.n} で外す）`);
    if (!i.open) {
      if (i.status === "done" && i.openChildren.length) say("warn", i.n, "open-children", `#${i.n} は閉じているのに、子の ${i.openChildren.map((c) => `#${c}`).join("・")} が開いている`);
      continue;
    }
    for (const b of i.blockingIssues) {
      const d = b.n, direct = b.path.length === 2 && !b.inherited;
      if (b.path.length > 2) closedBehind.set(b.path[1], [...(closedBehind.get(b.path[1]) ?? []), b]);
      if (b.why === "missing" && direct) say("error", i.n, "missing", `#${i.n} の依存先 #${d} は存在しない`);
      else if (b.why === "pr-closed" && direct) say("error", i.n, "dead", `#${i.n} の依存先 PR #${d} は、マージされずに閉じている`);
      else if ((b.why === "dropped" || b.why === "duplicate") && direct) say("error", i.n, "dead", `#${i.n} の依存先 #${d} は「${b.why === "dropped" ? "対応しない" : "重複"}」で閉じている。依存を外すか、別の Issue に替える`);
      else if (b.why === "unconfirmed" && direct) say("warn", i.n, "unconfirmed", `#${i.n} の依存先 #${d} は、完了の理由が分からないまま閉じている。完了か確かめ、「完了」で閉じ直す`);
      else if (b.why === "unknown") say("warn", i.n, "unknown", `#${i.n} の依存先 #${d} の状態が取れていない。着手できるとは言わない`);
      else if (b.why === "inconsistent") say("warn", i.n, "inconsistent", `#${i.n} の依存先 #${d} の状態が、読む途中で変わった。読み直す`);
      else if (b.path.length > 2) say("warn", i.n, "behind-closed", `#${i.n} は閉じた ${b.path.slice(1, -1).map((n) => `#${n}`).join(" → ")} の先で、#${d}（${WHY_TEXT[b.why]}）を待っている`);
    }
    const anc = lineage.get(i.n);
    if (anc.missing) say("warn", i.n, "parent-missing", `#${i.n} の親 #${anc.missing} が取れていない。親の前提を確かめられないので、着手できるとは言わない`);
    if (anc.foreign) say("warn", i.n, "parent-other-repo", `#${i.n} の親 ${anc.foreign} は別のリポジトリにあり、その前提を見ていない`);
    if (anc.loop) say("error", i.n, "parent-cycle", `#${i.n} の親子のつながりが輪になっている`);
    if (i.reasonCodes.includes("parent-partial")) say("warn", i.n, "parent-partial", `#${i.n} の親（${anc.list.filter(partial).map((p) => `#${p.n}`).join("・")}）の情報が取り切れていない。親の前提を確かめられないので、着手できるとは言わない`);
    if (i.partial.length) say("warn", i.n, "partial", `#${i.n} の ${i.partial.join("・")} が取り切れていない`);
    if (i.bodyDeps.length) say("warn", i.n, "body-deps", `#${i.n} の本文の Depends on ${i.bodyDeps.map((d) => `#${d}`).join("・")} が GitHub の依存にない。依存なら Blocked by に付け、違えば本文を直すか照合済みにする（判定には使っていない）`);
    for (const e of i.external) say("note", i.n, "external", `#${i.n} は外の ${e} を待っている。終わったか人が確かめ、終わったら行を消す`);
    if (i.staleDays >= config.staleDays) say("warn", i.n, "stale", `#${i.n} の着手（${i.claim.ai}）が ${i.staleDays} 日動いていない。続けるか、中断か、引き取る`);
    if (i.children.length && !i.openChildren.length) say("note", i.n, "close-parent", `#${i.n} の子がすべて閉じた。完了条件を確かめて閉じる`);
    if (i.claim && i.waitingFor.length) say("warn", i.n, "early", `#${i.n} は${i.claim.state === "paused" ? "中断中" : "着手中"}だが、${i.waitingFor.map((d) => `#${d}`).join("・")} が終わっていない`);
    if (!i.kind || !i.areas.length) say("note", i.n, "labels", `#${i.n} に${[!i.kind && "種類", !i.areas.length && "領域"].filter(Boolean).join("と")}のラベルがない`);
    if (i.reasonCodes.includes("no-done-when") && i.readiness === "ready") say("note", i.n, "done-when", `#${i.n} に完了条件がない（自律では着手しない）`);
  }
  for (const [n, list] of closedBehind) {
    const t = byNumber.get(n);
    if (t && !t.open) say("warn", n, "reopened", `#${n} は完了で閉じているが、その前提 ${[...new Set(list.map((b) => `#${b.n}`))].join("・")} が終わっていない（開き直された・閉じ方が違う）`);
  }
  const order = { error: 0, warn: 1, note: 2 };
  const once = new Set();
  const unique = problems.filter((p) => { const k = `${p.code}:${p.n}:${p.text}`; return !once.has(k) && once.add(k); });
  unique.sort((a, b) => order[a.level] - order[b.level] || a.n - b.n);
  return { schema: SCHEMA, issues: all.sort((a, b) => a.n - b.n), problems: unique, quality: { status: raw.quality?.status ?? (gaps.length ? "partial" : "complete"), gaps } };
}

/** 1 件の判定だけを、ほかの道具（start・check・マップ）に渡す形で返す */
export function judge(data, n) {
  const i = data.issues.find((x) => x.n === n);
  if (!i) return null;
  const pick = ["n", "title", "status", "lifecycle", "work", "readiness", "dataQuality", "blockingIssues", "blockingPaths", "conflicts", "canStart", "canAutoStart", "canMerge", "reasonCodes"];
  return { schema: data.schema ?? SCHEMA, at: data.at ?? null, basis: data.basis ?? null, ...Object.fromEntries(pick.map((k) => [k, i[k]])) };
}

/** 理由を人の言葉にする。blockingIssues があれば番号と道筋も添える */
export function explain(i, { only } = {}) {
  const codes = i.reasonCodes.filter((c) => !only || REASONS[c]?.[0] === only);
  const out = codes.map((c) => REASONS[c]?.[1] ?? c);
  if (i.blockingIssues.length && (!only || only === "block")) out.push(`待っているもの：${i.blockingIssues.map((b) => `#${b.n}（${WHY_TEXT[b.why]}${b.path.length > 2 ? `、${b.path.map((n) => `#${n}`).join(" → ")}` : ""}）`).join("・")}`);
  if (i.waitingOutside.length && (!only || only === "block")) out.push(`外の依存：${i.waitingOutside.join("・")}`);
  return [...new Set(out)];
}

/** 着手する順：優先度 → 多く止めているもの → 古いもの */
const RANK = { high: 0, normal: 1, low: 2 };
export const byTurn = (a, b) => RANK[a.priority] - RANK[b.priority] || (b.impact ?? 0) - (a.impact ?? 0) || a.n - b.n;
