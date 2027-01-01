import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../lib/config.mjs";
import { build } from "../lib/model.mjs";
import { brief } from "../lib/report.mjs";

const issue = (number) => ({ number, title: `作業 ${number}`, body: "- [ ] 確かめる", state: "OPEN", stateReason: null, labels: ["機能"], assignees: [], milestone: null, prs: [], parent: null, blockedBy: [], createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z", closedAt: null });
const claim = (n, more) => ({ issue: n, ai: "codex", branch: `feature/${n}`, state: "active", at: new Date().toISOString(), next: "", reason: "", ...more });
test("PR を待っている作業と、止めた理由が分かる", () => {
  const claims = { 1: claim(1), 2: claim(2, { state: "paused", next: "本人に見てもらう", reason: "返事待ち" }), 3: claim(3) };
  const data = { ...build({ issues: [1, 2, 3].map(issue), claims }, config), claims, prs: [{ number: 9, title: "x", headRefName: "feature/1", isDraft: false }, { number: 8, title: "y", headRefName: "feature/3", isDraft: true }] };
  const text = brief(data);
  assert.match(text, /#1 .*PR #9 が確認とマージを待っている/);
  assert.match(text, /#2 .*次：本人に見てもらう（止めた理由：返事待ち）/);
  assert.match(text, /#3 .*PR #8 は下書き/);
});
