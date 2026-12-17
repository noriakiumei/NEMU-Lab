// NEMU. 図鑑を、この PC だけに出す（node tools/dev/dev.mjs zukan）。外に公開せず、ブラウザは外と通信しない。
// - /play/：ブラウザ版の NEMU.（app/ のフロントエンド）。開くたびに、今のフォルダの中身から作り直す
// - /zukan/：図鑑。動きと機能は build.mjs、Issue と PR は gh のログインで読む
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { keep, serveLocal } from "../dev/lib/local-server.mjs";
import { config } from "../dev/lib/config.mjs";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".wasm": "application/wasm", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg" };
// 3D のモデルは、読み込んだ中身を blob: の絵にして使う
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; frame-ancestors 'self'; base-uri 'self'; form-action 'none'";

/** Issue と PR を、図鑑が使う項目だけにする */
async function progress() {
  const [{ gh }, { load }, { byTurn }] = await Promise.all([import("../dev/lib/sh.mjs"), import("../dev/lib/github.mjs"), import("../dev/lib/model.mjs")]);
  const all = (p) => JSON.parse(gh(["api", "--paginate", "--slurp", `repos/${config.repo}/${p}`])).flat();
  const slim = (x) => ({ number: x.number, title: x.title, state: x.state, reason: x.state_reason, url: x.html_url, created_at: x.created_at, updated_at: x.updated_at, merged_at: x.merged_at, draft: x.draft, body: (x.body ?? "").slice(0, 1000), labels: x.labels.map((l) => l.name) });
  const pulls = all("pulls?state=all&per_page=100").map(slim), { issues } = load();
  return JSON.stringify({
    repo: config.repo,
    issues: all("issues?state=all&per_page=100").filter((x) => !x.pull_request).map(slim),
    closed: pulls.filter((p) => p.state === "closed"), open: pulls.filter((p) => p.state === "open"),
    ready: issues.filter((i) => i.status === "ready").sort(byTurn).map((i) => i.n), doing: issues.filter((i) => i.open && i.claim).map((i) => i.n),
  });
}

export function handler({ top, out, read = progress }) {
  const play = resolve(out, "play"), data = keep(read);
  return async (url) => {
    if (url.pathname === "/" || url.pathname === "/zukan/") return { type: "text/html", body: readFileSync(fileURLToPath(new URL("index.html", import.meta.url))) };
    if (url.pathname === "/zukan/data.json") return { type: "application/json", body: readFileSync(join(out, "data.json")) };
    if (url.pathname === "/zukan/progress.json") return { type: "application/json", body: await data() };
    if (url.pathname === "/zukan/README.md") return { type: "text/plain", body: readFileSync(join(top, "README.md")) };
    if (!url.pathname.startsWith("/play/")) return null;
    const path = resolve(play, `.${decodeURIComponent(url.pathname.slice(5))}`), file = path === play ? join(play, "index.html") : path;
    if (file !== join(play, "index.html") && !path.startsWith(play + sep)) return null;
    return existsSync(file) && statSync(file).isFile() ? { type: TYPES[extname(file)] ?? "application/octet-stream", body: readFileSync(file) } : null;
  };
}

export async function serveZukan({ top, out, port, open }) {
  const app = join(top, "app"), run = (line, cwd) => { if (spawnSync(line, { cwd, shell: true, stdio: ["ignore", "ignore", "inherit"] }).status) throw new Error(`「${line}」が失敗した`); };
  if (!existsSync(join(app, "node_modules"))) run("npm ci --no-audit --no-fund", app);
  run(`npx vite build --base /play/ --emptyOutDir --logLevel error --outDir "${join(out, "play")}"`, app);
  run(`node tools/nemu-zukan/build.mjs "${join(out, "data.json")}"`, top);
  return serveLocal({ port, open, path: "/zukan/", csp: CSP, respond: handler({ top, out }) });
}
