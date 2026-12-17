// Issue の状態・依存・問題を計算する。GitHub にも画面にも触れない。
// 道具（dev.mjs）と Issue マップ（ブラウザ）が同じものを使うので、Node だけの機能を import しない。
// 状態の決まりは docs/development/ISSUES.md の「状態」。

export const STATUS = { done: "完了", dropped: "見送り", decision: "決めること", paused: "中断", wip: "作業中", epic: "まとまり", wait: "待ち", ready: "着手できる" };
const KINDS = ["機能", "不具合", "作業", "調査", "要相談", "用語"];
const DAY = 864e5;

/** 本文の「Depends on #5、#6」「Depends on 持ち主/名前#7」「Depends on URL」を読む。コードとコメントの中は見ない */
export function bodyDeps(body, repo) {
  const text = (body ?? "").replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const numbers = new Set(), external = new Set();
  const ref = String.raw`(?:https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+|[\w.-]+\/[\w.-]+#\d+|#\d+)`;
  for (const m of text.matchAll(new RegExp(String.raw`Depends on[:：]?\s*(${ref}(?:\s*(?:,|、|と|and)\s*${ref})*)`, "gi"))) {
    for (const [r] of m[1].matchAll(new RegExp(ref, "g"))) {
      if (r[0] === "#") { numbers.add(+r.slice(1)); continue; }
      const [, name, n] = /^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+?)(?:#|\/(?:issues|pull)\/)(\d+)$/.exec(r);
      if (name.toLowerCase() === repo.toLowerCase()) numbers.add(+n);
      else external.add(`${name}#${n}`);
    }
  }
  return { numbers: [...numbers], external: [...external] };
}

/** 強連結成分（循環）を探す。件数が多くても積み上げがあふれないよう、再帰を使わない */
export function cycles(nodes, next) {
  const index = new Map(), low = new Map(), on = new Set(), stack = [], found = [];
  let count = 0;
  for (const root of nodes) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const top = work[work.length - 1], [v, i] = top;
      if (i === 0) { index.set(v, count); low.set(v, count++); stack.push(v); on.add(v); }
      const w = next(v)[i];
      if (w !== undefined) {
        top[1]++;
        if (!index.has(w)) work.push([w, 0]);
        else if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        continue;
      }
      work.pop();
      if (work.length) { const p = work[work.length - 1][0]; low.set(p, Math.min(low.get(p), low.get(v))); }
      if (low.get(v) === index.get(v)) {
        const group = [];
        let w2;
        do { w2 = stack.pop(); on.delete(w2); group.push(w2); } while (w2 !== v);
        if (group.length > 1 || next(v).includes(v)) found.push(group.reverse());
      }
    }
  }
  return found;
}

/**
 * raw: { issues, claims, others }
 *   issues: { number, title, state, stateReason, body, labels[], assignees[], parent, blockedBy[{number, repo}], prs[], milestone, createdAt, updatedAt, closedAt }
 *   claims: { [番号]: { ai, branch, state, since, at, next, reason, lastCommit } }
 *   others: { [番号]: { type: "PullRequest", state } }（Issue ではない番号の正体）
 */
export function build(raw, config, now = Date.now()) {
  const byNumber = new Map(), problems = [];
  const say = (level, n, code, text) => problems.push({ level, n, code, text });
  const areaOf = new Map(config.areas.map((a) => [a.label, a.key]));
  for (const r of raw.issues) {
    const body = bodyDeps(r.body, config.repo);
    const native = (r.blockedBy ?? []).filter((b) => b.repo === config.repo).map((b) => b.number);
    byNumber.set(r.number, {
      n: r.number, title: r.title, open: r.state === "OPEN", reason: r.stateReason ?? null, body: r.body ?? "",
      labels: r.labels ?? [], areas: (r.labels ?? []).map((l) => areaOf.get(l)).filter(Boolean),
      kind: (r.labels ?? []).find((l) => KINDS.includes(l)) ?? null,
      priority: r.labels?.includes("優先:高") ? "high" : r.labels?.includes("優先:低") ? "low" : "normal",
      who: r.assignees ?? [], parent: r.parent ?? null, children: [], blocks: [],
      deps: [...new Set([...native, ...body.numbers])],
      external: [...new Set([...body.external, ...(r.blockedBy ?? []).filter((b) => b.repo !== config.repo).map((b) => `${b.repo}#${b.number}`)])],
      prs: r.prs ?? [], milestone: r.milestone ?? null, claim: raw.claims?.[r.number] ?? null,
      createdAt: r.createdAt, updatedAt: r.updatedAt, closedAt: r.closedAt ?? null,
    });
  }
  const all = [...byNumber.values()];
  for (const i of all) {
    if (i.parent && byNumber.has(i.parent)) byNumber.get(i.parent).children.push(i.n);
    for (const d of i.deps) byNumber.get(d)?.blocks.push(i.n);
  }

  const ancestors = (i) => {
    const list = [], seen = new Set([i.n]);
    for (let p = byNumber.get(i.parent); p && !seen.has(p.n); p = byNumber.get(p.parent)) { seen.add(p.n); list.push(p); }
    return list;
  };
  // 依存先が終わっているか。「対応しない」で閉じたものは、終わったことにしない
  const settled = (d) => {
    const i = byNumber.get(d);
    if (i) return !i.open && i.reason !== "NOT_PLANNED" && i.reason !== "DUPLICATE";
    return raw.others?.[d]?.state === "MERGED";
  };
  for (const i of all) {
    const up = ancestors(i);
    const family = new Set(up.map((p) => p.n));
    // 親の依存は子も待つ。ただし、兄弟（その親の下にあるもの）と自分は除く
    const inherited = up.flatMap((p) => p.deps.filter((d) => {
      const t = byNumber.get(d);
      return d !== i.n && !(t && ancestors(t).some((a) => a.n === p.n));
    }));
    i.allDeps = [...new Set([...i.deps, ...inherited])].filter((d) => !family.has(d) || i.deps.includes(d));
    i.waitingFor = i.allDeps.filter((d) => !settled(d));
    i.waitingOutside = [...new Set([...i.external, ...up.flatMap((p) => p.external)])];
    i.openChildren = i.children.filter((c) => byNumber.get(c).open);
    const at = i.claim && Math.max(...[i.claim.at, i.claim.lastCommit].filter(Boolean).map(Date.parse));
    i.staleDays = i.open && i.claim?.state === "active" ? Math.floor((now - at) / DAY) : 0;
    i.status = !i.open ? (i.reason === "NOT_PLANNED" || i.reason === "DUPLICATE" ? "dropped" : "done")
      : i.labels.includes("要相談") ? "decision"
      : i.claim ? (i.claim.state === "paused" ? "paused" : "wip")
      : i.openChildren.length ? "epic"
      : i.waitingFor.length || i.waitingOutside.length ? "wait" : "ready";
  }

  // 終わらせるのに要るもの：依存先と、子 Issue
  const open = all.filter((i) => i.open);
  const needs = new Map(open.map((i) => [i.n, [...new Set([...i.allDeps, ...i.children])].filter((d) => byNumber.get(d)?.open)]));
  for (const group of cycles(open.map((i) => i.n), (n) => needs.get(n))) {
    const members = [...group].sort((a, b) => a - b);
    for (const n of members) byNumber.get(n).inCycle = true;
    say("error", members[0], "cycle", `循環依存：${members.map((n) => `#${n}`).join("・")} が互いを待っていて、どれも終われない`);
  }
  // その Issue が終わらないと始められないものの数（間接も数える）
  const waiters = new Map(open.map((i) => [i.n, []]));
  for (const i of open) for (const d of i.waitingFor) waiters.get(d)?.push(i.n);
  for (const i of open) {
    const seen = new Set([i.n]), queue = [i.n];
    while (queue.length) for (const w of waiters.get(queue.pop()) ?? []) if (!seen.has(w)) { seen.add(w); queue.push(w); }
    i.impact = seen.size - 1;
  }

  for (const i of all) {
    if (i.claim && !i.open) say("note", i.n, "claim-closed", `#${i.n} は閉じているのに、着手の予約が残っている（finish ${i.n} で外す）`);
    if (!i.open) {
      if (i.status === "done" && i.openChildren.length) say("warn", i.n, "open-children", `#${i.n} は閉じているのに、子の ${i.openChildren.map((c) => `#${c}`).join("・")} が開いている`);
      continue;
    }
    for (const d of i.deps) {
      const t = byNumber.get(d), o = raw.others?.[d];
      if (!t && !o) say("error", i.n, "missing", `#${i.n} の依存先 #${d} は存在しない`);
      else if (!t && o.state === "CLOSED") say("error", i.n, "dead", `#${i.n} の依存先 PR #${d} は、マージされずに閉じている`);
      else if (t && !t.open && !settled(d)) say("error", i.n, "dead", `#${i.n} の依存先 #${d} は「対応しない」で閉じている。依存を外すか、別の Issue に替える`);
    }
    for (const e of i.external) say("note", i.n, "external", `#${i.n} は外の ${e} を待っている。終わったか人が確かめ、終わったら行を消す`);
    if (i.staleDays >= config.staleDays) say("warn", i.n, "stale", `#${i.n} の着手（${i.claim.ai}）が ${i.staleDays} 日動いていない。続けるか、中断か、引き取る`);
    if (i.children.length && !i.openChildren.length) say("note", i.n, "close-parent", `#${i.n} の子がすべて閉じた。完了条件を確かめて閉じる`);
    if (i.claim && i.waitingFor.length) say("warn", i.n, "early", `#${i.n} は着手中だが、${i.waitingFor.map((d) => `#${d}`).join("・")} が終わっていない`);
    if (!i.kind || !i.areas.length) say("note", i.n, "labels", `#${i.n} に${[!i.kind && "種類", !i.areas.length && "領域"].filter(Boolean).join("と")}のラベルがない`);
    if (i.status === "ready" && !/- \[[ x]\]\s*\S/.test(i.body)) say("note", i.n, "done-when", `#${i.n} に完了条件がない`);
  }
  const order = { error: 0, warn: 1, note: 2 };
  problems.sort((a, b) => order[a.level] - order[b.level] || a.n - b.n);
  return { issues: all.sort((a, b) => a.n - b.n), problems };
}

/** 着手する順：優先度 → 多く止めているもの → 古いもの */
const RANK = { high: 0, normal: 1, low: 2 };
export const byTurn = (a, b) => RANK[a.priority] - RANK[b.priority] || (b.impact ?? 0) - (a.impact ?? 0) || a.n - b.n;
