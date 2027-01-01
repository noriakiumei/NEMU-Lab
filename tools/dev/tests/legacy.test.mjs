// 旧運用からの移行を守る（INF-008）。古い指示が現役の文書に戻らないこと、過去の資料が過去の資料と分かること、
// 現役の文書が書くファイルの場所がまだあることを、文字で見る（静的な検査）。
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const top = fileURLToPath(new URL("../../../", import.meta.url));
const read = (f) => readFileSync(join(top, f), "utf8").replace(/\r\n/g, "\n");

/** 過去の資料。作業の決まりとして読まないもの。冒頭（はじめの 8 行）に、そう分かる印がある */
const HISTORY = {
  "docs/development/CURRENT_STATE.md": /あとから直さない/,
  "docs/development/FOUNDATION.md": /設計の控え.*作業の決まりとして読まない/,
  "docs/development/ISSUE-PLAN.md": /終わった計画の控え/,
  "docs/architecture-v2/PROGRESS.md": /ここには足さない/,
  "docs/architecture-v2/DEBUG_LOG.md": /ここには足さない/,
  "docs/architecture-v2/KNOWN_ISSUES.md": /ここには足さない/,
  "docs/architecture-v2/IMPROVEMENTS.md": /ここには足さない/,
  "docs/architecture-v2/IMPLEMENTATION_STATUS.md": /ここには足さない/,
};

/** 現役の文書：毎回読む決まり・開発の進め方・ひな形・旧資料の入口 */
const CURRENT = [
  "AGENTS.md", "CLAUDE.md", "docs/README.md", "docs/personal-development.md", "docs/setup.md",
  "docs/architecture-v2/README.md", "docs/architecture-v2/AGENTS.md", ".github/pull_request_template.md",
  ...readdirSync(join(top, "docs/development")).filter((f) => f.endsWith(".md")).map((f) => `docs/development/${f}`),
  ...readdirSync(join(top, ".github/ISSUE_TEMPLATE")).map((f) => `.github/ISSUE_TEMPLATE/${f}`),
].filter((f) => !(f in HISTORY));

test("過去の資料は、冒頭で過去の資料と分かる", () => {
  for (const [f, mark] of Object.entries(HISTORY)) {
    assert.ok(existsSync(join(top, f)), `${f} を消さない（履歴として残す）`);
    assert.match(read(f).split("\n").slice(0, 8).join("\n"), mark, `${f} の冒頭に、過去の資料という印がない`);
  }
  // 旧資料の途中から読んでも、古い規則が今の規則に見えない
  assert.match(read("docs/architecture-v2/MIGRATION.md"), /ここから下は、NEMU-Lab に移る前の記録.*手順として使わない/);
  assert.match(read("docs/architecture-v2/README.md"), /古い記録の読み替え/);
});

test("古い運用の指示が、現役の文書に戻っていない", () => {
  // 旧 PROGRESS への追記・旧フォルダへの書き足し・消した道具とワークフロー・チームのボット
  const OLD = /PROGRESS(\.md)?|NEMU-Architecture-V2|tools\/dev-record|glossary-patrol|issue-canvas|nemu\.yml|NEMU\.ボット/;
  // 出てきてよいのは、やめた・移した・残すだけ、と書いた行
  const PAST = /足さない|戻さない|消した|外した|移した|移ってい|控え|更新しない|書かない|過去の記録|記録として残し|使わない|全員が同じ|の記録/;
  for (const f of CURRENT) {
    for (const line of read(f).split("\n").filter((l) => OLD.test(l))) assert.match(line, PAST, `${f}: 古い運用を指示している：${line.trim()}`);
  }
});

test("本文の Depends on を、新しい依存の書き方として案内しない", () => {
  for (const f of CURRENT) {
    for (const line of read(f).split("\n").filter((l) => /Depends on/.test(l) && !l.startsWith("#"))) {
      assert.match(line, /依存にならない|正本ではない|判定に使わない|移行|URL|外のリポジトリ|書かない|読むだけ/, `${f}: ${line.trim()}`);
    }
  }
});

test("現役の文書が書くファイル・フォルダの場所が、今もある", () => {
  const missing = [];
  for (const f of CURRENT) {
    // 消した・外したと書いた行は、なくなったものを指してよい
    for (const [, p] of read(f).split("\n").filter((l) => !/消した|外した/.test(l)).join("\n").matchAll(/`((?:tools|docs|app|server|\.github|\.claude|\.codex)\/[^`\s]+)`/g)) {
      if (/[<>{}*…]/.test(p)) continue; // ひな形・例（<年> など）
      if (!existsSync(join(top, p.replace(/[#:].*$/, "")))) missing.push(`${f}: ${p}`);
    }
  }
  assert.deepEqual(missing, [], "消した・名前を変えたファイルを指している");
});
