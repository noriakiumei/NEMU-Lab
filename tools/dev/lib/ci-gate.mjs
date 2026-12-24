// マージの前に、PR の先頭の SHA で要る CI がすべて通ったかを見る（INF-006、#38）。決まりは QUALITY.md の「マージの条件」。
// - 合否の根拠は、PR の先頭の SHA の結果だけ。古い SHA の合格は数えない
// - 何が要るかは、PR の CI ではなく、この道具（手元の ci-plan.mjs）が変わったファイルから選ぶ。PR がワークフローから検査を消しても、要るものは減らない
// - 採るのは、決まったワークフローの、この PR の pull_request の実行だけ（出所の分からないものは採らない）。ジョブの中のステップで動く検査は、ステップの結論も見る
// - CI のあとに main が進み、同じファイルか共通の境目が変わっていれば止める。PR に結びつく Issue の前提（judge の canMerge）が崩れていても止める
// - 結果を読めない・まだ動いている・取り消された・飛ばされたものは、合格にしない
import { classify } from "../ci-plan.mjs";
import * as local from "../local.mjs";
import { standing } from "./claims.mjs";
import { conflicts, contractName } from "./contracts.mjs";
import { sameRepo } from "./model.mjs";
import { issueOfBranch } from "./records.mjs";
import { git } from "./sh.mjs";

const { CHECK_NAMES, GATE_FILES } = local;
/** 検査 → それを動かすワークフロー（なければ check.yml）と、検査 → ジョブの中のステップの名前（ジョブが丸ごとその検査なら書かない）。違うリポジトリは local.mjs に書く */
const RULES = { names: CHECK_NAMES, workflows: local.CHECK_WORKFLOWS ?? {}, steps: local.CHECK_STEPS ?? {} };
const workflowOf = (rules, key) => rules.workflows[key] ?? ".github/workflows/check.yml";
/** ステップの結論まで見るジョブの名前 */
export const stepJobs = (rules = RULES) => new Set(Object.keys(rules.steps).map((k) => rules.names[k]));

export { CHECK_NAMES };

const FAILED = new Set(["failure", "timed_out", "action_required", "startup_failure", "stale"]);

/**
 * PR に結びつく Issue（ブランチの番号・閉じる参照）の判定。closing: [{ number, repo }]、data: load の結果。
 * 返すのは [{ n, state: "ok" | "done" | "none" | "stop", why }]
 */
export function linkedNumbers({ branch, closing = [], repo }) {
  return [...new Set([issueOfBranch(branch), ...closing.filter((c) => sameRepo(c.repo, repo)).map((c) => c.number)].filter(Boolean))];
}
export function linkedIssues(numbers, data) {
  return numbers.map((n) => {
    const i = data.issues.find((x) => x.n === n);
    if (!i) return data.quality?.status === "complete" ? { n, state: "none", why: "その番号の Issue はない" } : { n, state: "stop", why: "Issue を読めなかった" };
    if (i.lifecycle === "completed") return { n, state: "done", why: "もう完了で閉じている" };
    return i.canMerge ? { n, state: "ok", why: "" } : { n, state: "stop", why: standing(i).join("。") || "マージできる状態ではない" };
  });
}

/**
 * 時刻 at のあとに、ブランチ to へ入ったもの { commits, files }。分からなければ null。
 * activity：GitHub の push・マージの記録 [{ at, before, after }]（新しい順でなくてよい）。コミットの日時は、push より前のことがあるので使わない
 */
export function advanced({ at, activity, to, cwd }) {
  const time = Date.parse(at), rows = activity.map((r) => ({ ...r, time: Date.parse(r.at) })).sort((a, b) => a.time - b.time);
  if (!rows.length || !Number.isFinite(time) || rows.some((r) => !Number.isFinite(r.time))) return null;
  // at より前の最後の記録のあとの先頭が、CI の動いたときの先頭。記録がそこまでさかのぼれなければ分からない
  const from = rows.filter((r) => r.time <= time).at(-1)?.after;
  const files = from && git(["diff", "--name-only", "--no-renames", from, to, "--"], { cwd, quiet: true }), count = from && git(["rev-list", "--count", "--first-parent", `${from}..${to}`], { cwd, quiet: true });
  if (!from || files === null || count === null) return null;
  const list = files.split("\n").filter(Boolean);
  return { commits: Number(count) || (list.length ? 1 : 0), files: list }; // 巻き戻しでは件数が 0 でも、中身が違う
}

const DRAFT = "下書き（Draft）の PR。Windows の検査はまだ動いていない（利用枠を使うので、マージの直前に 1 回だけ動かす）";

/** 1 つの check run の状態を、合否の言葉にする */
export function stateOf(run) {
  if (!run) return "missing";
  if (run.status !== "completed") return "pending";
  if (run.conclusion === "success") return "passed";
  if (run.conclusion === "skipped" || run.conclusion === "neutral") return "skipped";
  if (run.conclusion === "cancelled") return "cancelled";
  return FAILED.has(run.conclusion) ? "failed" : "unknown";
}

const SAY = { passed: "通った", pending: "まだ動いている・待ち", skipped: "飛ばされた", cancelled: "取り消された", failed: "落ちた", missing: "結果がない", unknown: "状態が分からない" };

/**
 * pr: { number, headSha, isDraft, files: [変わったファイル（rename は前と後）] | null, count: 読めた件数, changedFiles: GitHub の言う件数 }
 * runs: GitHub の check run（name・status・conclusion・head_sha・app・id・html_url・suite）。読めなければ null
 * workflows: その SHA のワークフローの実行（suite・path・event・prs：PR の番号・createdAt）。読めなければ null
 * steps: { [check run の id]: [{ name, conclusion }] }（stepJobs のジョブだけ）
 * moved(時刻): その時刻のあとに main へ入ったもの { commits: 件数, files }。分からなければ null
 * issues: linkedIssues の結果。読めなければ null
 * localHead: 手元で確かめた SHA（あれば。PR の先頭と違えば止める）
 * 返す ready：下書きで、残りが Windows の検査（と、本人の明示）だけ。下書きを外して、最後の検査を動かしてよい。マージしてよいという意味ではない
 */
export function verdict({ pr, runs, workflows = null, steps = {}, moved = () => null, issues = [], localHead = null, rules = RULES }) {
  const problems = [], notes = [], rows = [];
  if (!pr?.headSha) return { ok: false, sha: null, rows, problems: ["PR の先頭の SHA を読めなかった（読めないものは合格にしない）"], notes, gate: [] };
  // 一覧が読めない・空・GitHub の言う件数と合わないなら、何が変わったか分からない。全部を要るものとし、合格にしない
  const short = pr.files?.length && pr.changedFiles != null && (pr.count ?? pr.files.length) !== pr.changedFiles;
  if (!pr.files?.length) problems.push("変わったファイルの一覧を読めなかった（検査や権限を変える PR かが分からない）");
  else if (short) problems.push(`変わったファイルの一覧が足りない（読めたのは ${pr.count ?? pr.files.length} 件、GitHub では ${pr.changedFiles} 件）`);
  const c = classify(pr.files?.length && !short ? pr.files : null), need = { plan: true, ...c.want };
  if (c.reason) notes.push(`要る検査を全部にした：${c.reason}`);
  if (localHead && localHead !== pr.headSha) problems.push(`手元で確かめた SHA（${localHead.slice(0, 12)}）が、PR の先頭（${pr.headSha.slice(0, 12)}）と違う`);
  if (pr.isDraft) problems.push(DRAFT);
  if (runs === null || workflows === null) problems.push("CI の結果か、その出所（ワークフローの実行）を読めなかった（読めないものは合格にしない）");
  // GitHub Actions のもので、PR の先頭の SHA の、この PR の pull_request の、決まったワークフローのものだけ。
  // 同じ名前が何回もあれば、いちばん新しいもの（あとで動いたもの）
  const latest = new Map(), bySuite = new Map((workflows ?? []).map((w) => [w.suite, w])), dropped = new Set(), used = [];
  for (const r of runs ?? []) {
    if (r.head_sha !== pr.headSha) continue;
    const w = bySuite.get(r.suite), expected = Object.keys(rules.names).filter((k) => rules.names[k] === r.name).map((k) => workflowOf(rules, k));
    if (!expected.length) continue;
    if (r.app?.slug !== "github-actions" || w?.event !== "pull_request" || !w.prs?.includes(pr.number) || !expected.includes(w.path)) { dropped.add(r.name); continue; }
    const prev = latest.get(r.name);
    if (!prev || Number(r.id) > Number(prev.id)) latest.set(r.name, r);
  }
  for (const name of [...new Set(Object.values(rules.names))]) {
    const keys = Object.keys(rules.names).filter((k) => rules.names[k] === name), required = keys.some((k) => need[k]);
    const run = latest.get(name), state = runs === null ? "unknown" : stateOf(run);
    rows.push({ name, required, state, say: SAY[state], url: run?.html_url ?? null });
    if (required && state !== "passed") problems.push(`${name}：${SAY[state]}${run?.html_url ? `（${run.html_url}）` : ""}${!run && dropped.has(name) ? "（同じ名前の結果はあるが、この PR の pull_request の、決まったワークフローのものではない）" : ""}`);
    if (!required || state !== "passed") continue;
    used.push(bySuite.get(run.suite).createdAt);
    // ジョブが通っていても、中の検査のステップが飛んでいれば合格にしない
    for (const k of keys.filter((x) => need[x] && rules.steps[x])) {
      const c = steps?.[run.id]?.find((s) => s.name === rules.steps[k])?.conclusion;
      if (c !== "success") problems.push(`${name} の「${rules.steps[k]}」：${c === "skipped" ? "飛ばされた" : c ? `通っていない（${c}）` : "結果を読めない"}`);
    }
  }
  if (used.length) {
    // CI は、そのときの main と合わせた中身で動く。やり直し（re-run）も同じ中身なので、実行が作られた時刻で比べる
    const m = used.every(Boolean) ? moved(used.sort((a, b) => Date.parse(a) - Date.parse(b))[0]) : null;
    if (!m) problems.push("CI のあとに main が進んだかを確かめられなかった");
    else if (m.commits) {
      const [hit] = conflicts({ files: pr.files ?? [] }, [{ name: "main", files: m.files }]);
      if (hit) problems.push(`CI のあとに main が進み（${m.commits} 件）、この PR と${[hit.files.length ? `同じファイル（${hit.files.slice(0, 5).join("、")}）` : "", hit.contracts.length ? `共通の境目（${hit.contracts.map(contractName).join("・")}）` : ""].filter(Boolean).join("・")}が変わった。main を取り込み、CI をやり直す`);
      else notes.push(`CI のあとに main が ${m.commits} 件進んだ（この PR とファイルも共通の境目も重ならないので、止めない）`);
    }
  }
  if (issues === null) problems.push("PR に結びつく Issue を読めなかった");
  for (const i of issues ?? []) {
    if (i.state === "stop") problems.push(`結びつく Issue #${i.n}：${i.why}`);
    else if (i.state !== "ok") notes.push(`結びつく Issue #${i.n}：${i.why}`);
  }
  const gate = (pr.files ?? []).filter((f) => GATE_FILES.some((r) => r.test(f)));
  if (gate.length) problems.push(`検査そのものを変える PR（検査か、AI の権限を決めるファイル：${gate.slice(0, 5).join("、")}）。CI が通っても、本人がこの PR のマージを明示するまで AI はマージしない`);
  const windows = rows.find((r) => r.name === rules.names.windows), held = windows?.required && windows.state === "skipped" ? `${windows.name}：` : null;
  const rest = problems.filter((x) => x !== DRAFT && !x.startsWith("検査そのものを変える PR") && !(held && x.startsWith(held)));
  return { ok: problems.length === 0, ready: !!pr.isDraft && rest.length === 0, sha: pr.headSha, need, rows, problems, notes, gate };
}
