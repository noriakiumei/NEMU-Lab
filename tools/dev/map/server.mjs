// Issue マップを、この PC だけに出す。GitHub の鍵は gh の中にあり、ここにもブラウザにも渡らない。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { keep, serveLocal } from "../lib/local-server.mjs";

const file = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)));
const FILES = { "/": ["index.html", "text/html"], "/map.js": ["map.js", "text/javascript"], "/map.css": ["map.css", "text/css"], "/model.mjs": ["../lib/model.mjs", "text/javascript"] };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export async function serve({ port, open = true, read }) {
  if (!read) {
    const [{ load }, { latest }, { root }] = await Promise.all([import("../lib/github.mjs"), import("../lib/records.mjs"), import("../lib/sh.mjs")]);
    read = async (o) => ({ ...load(o), records: latest(root(), 500) });
  }
  const data = keep(async (fresh) => JSON.stringify({ ...(await read({ fresh })), config: { areas: config.areas, repo: config.repo } }));
  return serveLocal({
    port, open, csp: CSP,
    respond: async (url) => {
      if (url.pathname === "/data.json") return { type: "application/json", body: await data(url.searchParams.has("fresh")) };
      const hit = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
      return hit && { type: hit[1], body: file(hit[0]) };
    },
  });
}
