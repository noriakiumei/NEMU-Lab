// 受け入れ試験のための、模擬の `gh`。`node --import` で dev.mjs より先に読み込み、gh の呼び出しだけを横取りする。
// - Issue・PR・CI の結果は、一時フォルダの JSON（NEMU_FAKE_STATE）から答える（答え方は ../fake-github.mjs と同じもの）
// - 着手の予約（refs/claims/）は、一時的な裸のリポジトリ（NEMU_FAKE_BARE）の本物の ref に書く。
//   別々のプロセスの同時の書き込みは、Git の update-ref の比較と更新で 1 つだけが通る（GitHub と同じ決まり）
// - 本物の gh は呼ばない。模擬にないものは失敗にする
// - NEMU_FAKE_FAULT：down（読めない）、lost-request（予約の書き込みが届かない）、lost-response（書けたが応答が届かない）、die-after-claim（書いた直後に落ちる）
import childProcess from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const real = childProcess.spawnSync;
const { NEMU_FAKE_STATE: STATE, NEMU_FAKE_BARE: BARE, NEMU_FAKE_FAULT: FAULT = "" } = process.env;
const ME = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid" };
const ok = (stdout) => ({ status: 0, stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout), stderr: "" });
const bad = (stderr) => ({ status: 1, stdout: "", stderr });
const git = (args, input) => real("git", ["-C", BARE, ...args], { encoding: "utf8", input, windowsHide: true, env: { ...process.env, ...ME } });
const out = (r) => r.stdout.trim();
const state = () => JSON.parse(readFileSync(STATE, "utf8"));
const refsUnder = (prefix) => out(git(["for-each-ref", "--format=%(refname) %(objectname)"])).split("\n").filter((l) => l.startsWith(prefix)).map((l) => { const [ref, sha] = l.split(" "); return { ref, object: { sha } }; });
const message = (sha) => out(git(["log", "-1", "--format=%B", sha]));
const NETWORK = "dial tcp: connection reset";

function rest(method, path, body) {
  if (FAULT === "down") return bad(NETWORK);
  if (method === "GET" && path.startsWith("git/matching-refs/")) return ok(refsUnder(`refs/${path.slice("git/matching-refs/".length)}`));
  if (method === "GET" && path.startsWith("git/commits/")) return ok({ message: message(path.slice("git/commits/".length)) });
  if (method === "POST" && path === "git/commits") return ok({ sha: out(git(["commit-tree", body.tree, ...body.parents.flatMap((p) => ["-p", p])], body.message)) });
  if (method === "POST" && /^issues\/\d+\/comments$/.test(path)) {
    appendFileSync(`${STATE}.comments`, `${JSON.stringify({ n: Number(path.split("/")[1]), body: body.body })}\n`);
    return ok({});
  }
  // ここから、予約の書き込み
  if (!path.startsWith("git/refs")) return bad(`模擬にない API：${method} ${path}`);
  if (FAULT === "lost-request") return bad(NETWORK);
  const ref = `refs/${path.slice("git/refs/".length)}`;
  if (method === "POST") {
    if (git(["update-ref", body.ref, body.sha, "0".repeat(40)]).status) return bad("HTTP 422: Reference already exists");
  } else if (method === "PATCH") {
    const now = out(git(["rev-parse", "--verify", "-q", ref]));
    if (!now) return bad("HTTP 422: Reference does not exist");
    if (git(["merge-base", "--is-ancestor", now, body.sha]).status || git(["update-ref", ref, body.sha, now]).status) return bad("HTTP 422: Update is not a fast forward");
  } else if (method === "DELETE") git(["update-ref", "-d", ref]);
  if (FAULT === "lost-response") return bad(NETWORK);
  if (FAULT === "die-after-claim") process.kill(process.pid, "SIGKILL");
  return ok({});
}

function graphql(fakeGitHub, { query, variables }) {
  if (/:object\(oid:/.test(query)) {
    const found = [...query.matchAll(/c(\d+):object\(oid:"([^"]+)"\)/g)];
    return { data: { repository: Object.fromEntries(found.map(([, k, sha]) => [`c${k}`, { message: message(sha) }])) } };
  }
  return fakeGitHub({ ...state(), heads: refsUnder("refs/heads/").map((r) => r.ref.slice("refs/heads/".length)) }).query(query, variables);
}

function gh(fakeGitHub, args, opt = {}) {
  const [a, b, c, d] = args;
  if (a === "api" && b === "graphql") {
    if (FAULT === "down") return bad(NETWORK);
    const r = graphql(fakeGitHub, JSON.parse(opt.input));
    return { ...ok(r), status: r.errors ? 1 : 0 };
  }
  if (a === "api" && b === "--method") return rest(c, d.split("/").slice(3).join("/"), opt.input && JSON.parse(opt.input));
  if (a === "api" && b === "--paginate" && c === "--slurp") return FAULT === "down" ? bad(NETWORK) : ok([refsUnder("refs/claims/")]);
  if (a === "pr" && b === "view") {
    const p = state().pulls[c];
    return p ? ok({ headRefOid: p.sha, headRefName: p.branch, baseRefName: "main", closingIssuesReferences: [], isDraft: false, state: "OPEN", changedFiles: p.files.length }) : bad("not found");
  }
  const files = /pulls\/(\d+)\/files$/.exec(c ?? ""), checks = /commits\/(\w+)\/check-runs$/.exec(c ?? "");
  if (files) return ok(state().pulls[files[1]].files.map((f) => JSON.stringify([f])).join("\n"));
  const lines = (rows) => ok(rows.map((x) => JSON.stringify(x)).join("\n"));
  const flows = /actions\/runs\?head_sha=(\w+)&/.exec(c ?? ""), job = /actions\/jobs\/(\d+)$/.exec(b ?? "");
  if (flows) return lines(state().flows[flows[1]] ?? []);
  if (job) return lines(state().steps[job[1]] ?? []);
  // main は、CI のあとに進んでいない
  if (/\/activity\?ref=refs\/heads\/main&/.test(b ?? "")) return lines([{ at: "2026-01-01T00:00:00Z", before: "0".repeat(40), after: out(git(["rev-parse", "refs/heads/main"])) }]);
  if (checks) return ok((state().checks[checks[1]] ?? []).map((x) => JSON.stringify(x)).join("\n"));
  return bad(`模擬にない gh：${args.slice(0, 4).join(" ")}`);
}

const { fakeGitHub } = await import("../fake-github.mjs");
childProcess.spawnSync = (file, args, opt) => (file === "gh" ? gh(fakeGitHub, args, opt) : real(file, args, opt));
syncBuiltinESMExports();
