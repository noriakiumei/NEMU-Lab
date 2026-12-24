// 指示・ひな形・設定が、決まりからずれていないかを見る。
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { allLabels, config } from "../lib/config.mjs";

const top = fileURLToPath(new URL("../../../", import.meta.url)), read = (f) => readFileSync(join(top, f), "utf8").replace(/\r\n/g, "\n");

test("AGENTS.md は 8 KB まで。CLAUDE.md は読み込むだけ", () => {
  const size = Buffer.byteLength(read("AGENTS.md").replace(/\r\n/g, "\n"));
  assert.ok(size <= 8192, `${size} バイト。詳しいことは docs/development/ に移す`);
  assert.equal(read("CLAUDE.md").trim(), "@AGENTS.md");
});
test("ひな形のラベルは、すべて areas.json にある", () => {
  const names = new Set(allLabels().map((l) => l.name)), dir = ".github/ISSUE_TEMPLATE";
  for (const f of readdirSync(join(top, dir))) for (const [, list] of read(`${dir}/${f}`).matchAll(/^labels: \[(.*)\]/gm)) for (const l of JSON.parse(`[${list}]`)) assert.ok(names.has(l), `${f}: ${l}`);
});
test("領域の文書とパスが、すべてある", () => {
  for (const a of config.areas) {
    for (const d of a.docs) assert.ok(existsSync(join(top, d)), `${a.name}: ${d}`);
    for (const p of a.paths) {
      const cut = p.lastIndexOf("/") + 1, dir = join(top, p.slice(0, cut)), head = p.slice(cut);
      assert.ok(existsSync(dir) && (!head || readdirSync(dir).some((f) => f.startsWith(head))), `${a.name}: ${p}`);
    }
  }
});
test("Claude Code と Codex のフックは、同じ場面で同じものを動かす", () => {
  const shape = (f) => Object.entries(JSON.parse(read(f)).hooks).map(([event, groups]) => `${event}:${groups.flatMap((g) => g.hooks.map((h) => /hook\.mjs"? (\w+)/.exec(h.command)[1]))}`).sort();
  assert.deepEqual(shape(".codex/hooks.json"), shape(".claude/settings.json"));
});
test("自動化に、公開・通知・書き込みの広い権限がない", () => {
  const dir = ".github/workflows";
  for (const f of readdirSync(join(top, dir))) {
    const text = read(`${dir}/${f}`).replace(/^\s*#.*$/gm, "");
    // Discord だけは、手で動かす discord.yml に閉じ込める
    const discord = f === "discord.yml";
    if (discord) {
      const on = /\non:\n([\s\S]*?)\n(?=\S)/.exec(text)[1];
      assert.deepEqual([...on.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ["workflow_dispatch"]);
      assert.deepEqual([...text.matchAll(/secrets\.(\w+)/g)].map((m) => m[1]), ["DISCORD_BOT_TOKEN"]);
      assert.deepEqual([...text.matchAll(/^\s*permissions:.*\n(.*)$/gm)].map((m) => m[1].trim()), ["contents: read"]);
      assert.match(text, /\n    environment: discord\s/);
    }
    for (const bad of [/pull_request_target/, /secrets\./, /pages:\s*write/, /contents:\s*write/, /deploy-pages/, /discord/i, /gh release/]) {
      if (discord && /secrets|discord/i.test(bad.source)) continue;
      assert.ok(!bad.test(text), `${f}: ${bad}`);
    }
  }
});
test("PR の自動化は、ラベルで動かさない（スキップの結果が重なって、動いているものが済んだように見える）", () => {
  for (const f of readdirSync(join(top, ".github/workflows"))) assert.doesNotMatch(read(`.github/workflows/${f}`), /pull_request:\s+types: \[[^\]]*labeled/, f);
});
test("GitHub 以外の Action は、コミットの SHA で固定する（タグは差し替えられる）", () => {
  for (const f of readdirSync(join(top, ".github/workflows"))) {
    for (const [, use] of read(`.github/workflows/${f}`).matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)) {
      if (!use.startsWith("actions/")) assert.match(use, /@[0-9a-f]{40}$/, `${f}: ${use}`);
    }
  }
});
test("PR のタイトル・本文・ブランチ名を、シェルに直接埋め込まない（env で渡す）", () => {
  for (const f of readdirSync(join(top, ".github/workflows"))) {
    for (const [, script] of read(`.github/workflows/${f}`).matchAll(/run: \|?\n?([\s\S]*?)(?=\n\s*- |\n\S|$)/g)) {
      assert.doesNotMatch(script, /\$\{\{\s*github\.(event\.(pull_request|issue)\.(title|body|head\.ref)|head_ref)/, f);
    }
  }
});
