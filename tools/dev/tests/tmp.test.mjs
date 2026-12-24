// 試験が、作った一時フォルダを残さないこと（#149）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { home, sweep } from "./tmp.mjs";

const here = fileURLToPath(new URL("./", import.meta.url)), helper = pathToFileURL(join(here, "tmp.mjs")).href;

test("通っても落ちても、自分の一時フォルダだけを消す", () => {
  const top = mkdtempSync(join(tmpdir(), "sweep-")), other = join(top, "nemu-t-other");
  mkdirSync(other); // 同時に動いている、ほかの試験のもの
  for (const end of ["", "process.exitCode = 1;", "throw new Error('落ちた');", "process.exit(3);"]) {
    const code = `import ${JSON.stringify(helper)}; import { mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
      const d = mkdtempSync(join(tmpdir(), "nemu-x-")); writeFileSync(join(d, "a.txt"), "a", { mode: 0o444 }); console.log(d); ${end}`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", windowsHide: true, env: { ...process.env, TMPDIR: top, TEMP: top, TMP: top } });
    assert.match(r.stdout, /nemu-t-.+nemu-x-/, r.stderr);
    assert.equal(r.status === 0, end === "", end);
    assert.deepEqual(readdirSync(top), ["nemu-t-other"], end);
  }
});

test("使用中で消せなくても、試験の合否は変えない", () => {
  assert.equal(sweep(join(home, "x"), () => { throw Object.assign(new Error("使用中"), { code: "EBUSY" }); }), false);
  const d = join(home, "y"); mkdirSync(d); writeFileSync(join(d, "a.txt"), "a");
  assert.equal(sweep(d), true);
  assert.equal(existsSync(d), false);
});

test("一時フォルダを使う試験は、どれも tmp.mjs を読み込む", () => {
  const bad = readdirSync(here).filter((f) => f.endsWith(".test.mjs")).filter((f) => {
    const t = readFileSync(join(here, f), "utf8");
    return /mkdtemp|tmpdir\(|treeId\(|saveFacts\(|syncRecord\(/.test(t) && !/from "\.\/tmp\.mjs"|^import "\.\/tmp\.mjs";/m.test(t);
  });
  assert.deepEqual(bad, []);
});
