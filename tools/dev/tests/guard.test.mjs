import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, judge } from "../lib/guard.mjs";

const no = (command, branch = "fix/1") => assert.ok(judge({ command, branch }), `止めるはず：${command}`);
const ok = (command, branch = "fix/1") => assert.equal(judge({ command, branch }), null, `通すはず：${command}`);

test("チーム版・大会版への書き込みを止める", () => {
  no("git push upstream fix/1");
  no("cd app && git push https://github.com/OyasumiDopaTec/NEMU.git HEAD");
  no("git -C . push git@github.com:p2hacks2026/pre-06.git main");
  no("git remote set-url --push upstream https://github.com/OyasumiDopaTec/NEMU.git");
  no("gh issue create -R p2hacks2026/pre-06 --title x");
  no("gh pr comment 3 --repo=OyasumiDopaTec/NEMU --body x");
  no("gh issue comment https://github.com/p2hacks2026/pre-06/issues/1 --body x");
  no("gh api -X POST repos/p2hacks2026/pre-06/issues -f title=x");
  no("gh api repos/OyasumiDopaTec/NEMU/issues -f title=x");
  no("gh api -XPOST repos/OyasumiDopaTec/NEMU/issues");
  no("gh api --method=POST repos/OyasumiDopaTec/NEMU/issues");
});
test("読むだけ・NEMU-Lab への書き込みは通す", () => {
  ok("git fetch upstream && git merge upstream/main");
  ok("gh issue view 1 -R p2hacks2026/pre-06");
  ok("gh api repos/OyasumiDopaTec/NEMU/issues");
  ok("gh api -X GET repos/OyasumiDopaTec/NEMU/issues -f state=all");
  ok("git push -u origin fix/1");
  ok("git remote set-url --push upstream DISABLED_NO_PUSH");
  ok("gh pr create -R noriakiumei/NEMU-Lab --body 'p2hacks2026/pre-06 と OyasumiDopaTec/NEMU には書き込まない'");
});
test("書き先を名指ししない gh の書き込みを止める（upstream があると gh はチーム版を既定に選ぶ）", () => {
  no("gh pr merge 49 --merge --match-head-commit abc");
  no("gh issue create --title x --label 機能");
  no("gh issue edit 20 --add-blocked-by 15");
  no("gh workflow run app-build.yml --ref fix/1");
  no("gh pr create --fill");
  no("gh api -X POST repos/{owner}/{repo}/issues -f title=x");
  ok("gh pr merge 49 -R noriakiumei/NEMU-Lab --merge --match-head-commit abc");
  ok("gh issue comment https://github.com/noriakiumei/NEMU-Lab/issues/1 --body x");
  ok("gh pr view 49");
  ok("gh issue list --state all");
  ok("gh pr checkout 49");
  ok("gh repo set-default noriakiumei/NEMU-Lab");
  ok("gh api repos/{owner}/{repo}/issues");
});
test("GitHub のルールを API から変えるのを止める。読むのは通す", () => {
  no("gh api -X DELETE repos/noriakiumei/NEMU-Lab/rulesets/1");
  no("gh api --method=PUT repos/noriakiumei/NEMU-Lab/rulesets/1 --input x.json");
  no("gh api -X DELETE repos/noriakiumei/NEMU-Lab/branches/main/protection");
  ok("gh api repos/noriakiumei/NEMU-Lab/rulesets/1");
  ok("gh api -XPOST repos/noriakiumei/NEMU-Lab/issues/1/comments -f body=x");
});
test("文章・ヒアドキュメントの中の言葉では止めない", () => {
  ok("gh pr create -R noriakiumei/NEMU-Lab --body-file - <<'EOF'\ngit push origin main\ngh release create v1\nEOF");
  ok("git commit -m 'git push upstream をやめる; gh release create も'");
  ok("gh pr create -R noriakiumei/NEMU-Lab --body @'\ngit push origin main\n'@");
  assert.deepEqual(commands("A=1 git push origin 'a b' && ls"), [["git", "push", "origin", "a b"], ["ls"]]);
});
test("main への直接の push・まとめての push・公開・デプロイを止める", () => {
  no("git push origin main");
  no("git push origin HEAD:main");
  no("git push origin +fix/1:refs/heads/main");
  no("git push", "main");
  no("git push --mirror origin");
  ok("git push");
  ok("git push origin fix/main-window");
  no("gh release create v1 a.exe");
  no("gh repo edit --visibility public");
  no("cd server && npx wrangler deploy");
  no("npm run deploy");
});
test("Discord に知らせる道具と Webhook を止める", () => {
  assert.ok(judge({ tool: "mcp__0760bc94__request_review" }));
  assert.ok(judge({ tool: "mcp__nemu__post_to_thread" }));
  assert.equal(judge({ tool: "mcp__0760bc94__inbox" }), null);
  no(`curl -d x https://discord.com/api/${"webhooks"}/1/abc`);
});
