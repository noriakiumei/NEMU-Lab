// 完了の判定（PR を出す前）。AI の「終わりました」ではなく、Git・記録・試験の事実から決める。
// 機械に分からないこと（受け入れ条件を本当に満たすか・見た目・音）は「通った」と言わず、人か AI が確かめるものとして分けて出す。
// マージの前の確認は別（dev.mjs ci。PR の先頭の SHA の CI を見る）。
const CI_JOBS = new Set(["core", "windows"]); // 手元では重いので、動かしていなければ CI に任せる

/** Issue の本文の「受け入れ条件」か「完了条件」の行 */
export function criteria(body = "") {
  const text = String(body ?? "").replace(/\r\n/g, "\n");
  for (const name of ["受け入れ条件", "完了条件"]) {
    const m = new RegExp(`^#+\\s*${name}[^\\n]*$([\\s\\S]*?)(?=^#+\\s|(?![\\s\\S]))`, "m").exec(text);
    const list = [...(m?.[1] ?? "").matchAll(/^\s*- \[[ xX]\]\s*(.+)$/gm)].map((x) => x[1].trim());
    if (list.length) return list;
  }
  return [];
}
/** 記録に書いた「受け入れ条件：5/6」 */
export function claimed(text = "") {
  const m = /^[-\s]*受け入れ条件\s*[：:]\s*(\d+)\s*\/\s*(\d+)/m.exec(text);
  return m ? { met: Number(m[1]), of: Number(m[2]) } : null;
}
export const reviewed = (text = "") => /^[-\s]*独立レビュー\s*[：:]\s*\S/m.test(text);

/**
 * f：{ branch, key, dirty, changed }、level：levelOf の結果、want：選んだ検査、jobs：検査の一覧
 * tests：[{ job, result, changed: そのあとに変わったファイル | null }]、recordErrors、recordText（この作業の記録。なければ ""）
 * review：{ changed: レビューのあとに変わったファイル | null } | null
 * issue：{ n, criteria } | null（Issue のない作業）、issueError：読めなかった理由
 */
export function judgeDone({ f, level, want, jobs, tests, recordErrors, recordText, review, issue, issueError }) {
  const rows = [], human = [];
  const row = (name, state, detail = "") => rows.push({ name, state, detail });
  if (!f.key) row("作業のブランチ", "no", "main か、切り離された HEAD にいる");
  if (!f.changed.length) row("変更", "no", "main からの変更がない");
  row("コミット", f.dirty.length ? "no" : "ok", f.dirty.length ? `コミットしていない変更 ${f.dirty.length} 件：${f.dirty.slice(0, 3).join("、")}` : "");
  row("開発記録", recordErrors.length ? "no" : "ok", recordErrors.join(" / "));
  for (const k of Object.keys(jobs).filter((k) => want[k])) {
    const t = tests.find((t) => t.job === k) ?? tests.find((t) => t.job === "all");
    const name = `試験：${jobs[k].name}`;
    if (t?.result === "failed") row(name, "no", "落ちた");
    else if (t?.result === "passed" && t.changed?.length === 0) row(name, "ok");
    else {
      const why = !t ? "動かしていない" : t.result === "passed" ? (t.changed === null ? "そのあとの変化が分からない" : `通ったあとに変わった：${t.changed.slice(0, 3).join("、")}`) : { partial: "一部だけ動かした", skipped: "動かしていない", unknown: "動かすあいだに中身が変わった" }[t.result] ?? t.result;
      row(name, CI_JOBS.has(k) ? "ci" : "no", `${why}${CI_JOBS.has(k) ? "。CI で確かめる（記録の「未検証」に書く）" : "。dev.mjs test を動かす"}`);
    }
  }
  if (level.review) {
    if (!review) row("独立レビュー", "no", "重い作業。dev.mjs review で差分を作り、書いた本人でない AI に見せる");
    else if (!reviewed(recordText)) row("独立レビュー", "no", "記録の「確かめたこと」に「独立レビュー：（誰が・指摘・どう直したか）」を書く");
    else row("独立レビュー", "ok", review.changed === null ? "レビューのあとの変化は分からない" : review.changed.length ? `レビューのあとに ${review.changed.length} 件変わった。指摘の直しのほかを変えたなら、もう一度見せる` : "");
  }
  if (issueError) row("受け入れ条件", "no", `Issue を読めない（${issueError}）`);
  else if (issue?.criteria.length) {
    const c = claimed(recordText), n = issue.criteria.length;
    if (!c) row("受け入れ条件", "no", `記録に「受け入れ条件：<満たした数>/${n}」を書く（残りは「未検証」に）`);
    else if (c.of !== n) row("受け入れ条件", "no", `記録は ${c.met}/${c.of}、Issue は ${n} 件。数え直す`);
    else if (c.met > n) row("受け入れ条件", "no", `記録の数（${c.met}/${c.of}）がおかしい`);
    else row("受け入れ条件", c.met === n ? "ok" : "no", c.met === n ? "記録での申告。中身は下を 1 つずつ確かめる" : `${c.met}/${n}。残りを直すか、完了と言わずに pause する`);
    human.push(...issue.criteria);
  }
  return { ok: rows.every((r) => r.state !== "no"), rows, human };
}
