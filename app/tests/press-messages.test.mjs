import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

test("押す指示と体の返事が、Rust と共通の JSON でやりとりできる", () => {
  const examples = JSON.parse(readFileSync(new URL("./fixtures/press-messages.json", import.meta.url), "utf8"));
  // JSON をリテラルとして型検査し、type の綴りや余分な項目も確かめる。
  const source = [
    'import type { BodyCommand, BodyEvent } from "../src/messages";',
    'type Command = Extract<BodyCommand, { type: "pressAt" | "release" | "cancelPress" }>;',
    'type Event = Extract<BodyEvent, { type: "touched" | "done" }>;',
    `(${JSON.stringify(examples.commands, null, 2)}) satisfies Record<string, Command>;`,
    `(${JSON.stringify(examples.events, null, 2)}) satisfies Record<string, Event>;`,
    // TypeScript は adaptive を省いた指示も受け取れる。
    '({ type: "pressAt", x: 120.5, y: 64.25 }) satisfies Command;',
    '// @ts-expect-error pressAt には x と y の両方が必要',
    '({ type: "pressAt", x: 120.5 }) satisfies Command;',
    '// @ts-expect-error pressAt には x と y の両方が必要',
    '({ type: "pressAt", y: 64.25 }) satisfies Command;',
    '// @ts-expect-error release には元の指示の id が必要',
    '({ type: "release" }) satisfies Command;',
    '// @ts-expect-error cancelPress には元の指示の id が必要',
    '({ type: "cancelPress" }) satisfies Command;',
    ...Object.entries(examples.invalidEvents).flatMap(([name, event]) => [
      `// @ts-expect-error ${name}`,
      `(${JSON.stringify(event)}) satisfies Event;`,
    ]),
  ].join("\n");

  const app = fileURLToPath(new URL("../", import.meta.url));
  const configPath = path.join(app, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  const { options, errors } = ts.parseJsonConfigFileContent(config.config, ts.sys, app);
  // 本番と同じコンパイラ設定で、このテスト用ソースだけをメモリから読む。
  const file = path.join(app, "tests", "press-messages.contract.ts");
  const host = ts.createCompilerHost(options);
  const readFile = host.readFile;
  host.readFile = (name) => path.normalize(name) === file ? source : readFile(name);
  const program = ts.createProgram([file], options, host);
  const diagnostics = [config.error, ...errors, ...ts.getPreEmitDiagnostics(program)].filter(Boolean);
  assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => app,
    getNewLine: () => "\n",
  }));
});
