// Issue マップを、この PC だけに出す。GitHub の鍵は gh の中にあり、ここにもブラウザにも渡らない。
// 渡すのは判定の出力のうち画面に要る欄だけ（data.mjs）。本文の検索はここで絞り込み、番号だけを返す。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { config } from "../lib/config.mjs";
import { keep, serveLocal } from "../lib/local-server.mjs";
import { searcher, shape } from "./data.mjs";

const file = (name) => readFileSync(fileURLToPath(new URL(name, import.meta.url)));
const FILES = { "/": ["index.html", "text/html"], "/map.js": ["map.js", "text/javascript"], "/map.css": ["map.css", "text/css"], "/model.mjs": ["../lib/model.mjs", "text/javascript"] };
// 色の見本など、要素の style 属性だけを許す（<style> と外の CSS は許さない）
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export async function serve({ port, open = true, read }) {
  if (!read) {
    const [{ load }, { recordIndex }, { root }] = await Promise.all([import("../lib/github.mjs"), import("./data.mjs"), import("../lib/sh.mjs")]);
    read = async (o) => ({ ...load(o), records: recordIndex(root()) });
  }
  const data = keep(async (fresh) => {
    const d = await read({ fresh });
    return { json: JSON.stringify(shape(d, config)), find: searcher(d) };
  });
  return serveLocal({
    port, open, csp: CSP,
    respond: async (url) => {
      if (url.pathname === "/data.json") return { type: "application/json", body: (await data(url.searchParams.has("fresh"))).json };
      if (url.pathname === "/search") return { type: "application/json", body: JSON.stringify({ ns: (await data(false)).find(url.searchParams.get("q")) }) };
      const hit = Object.hasOwn(FILES, url.pathname) && FILES[url.pathname];
      return hit && { type: hit[1], body: file(hit[0]) };
    },
  });
}
