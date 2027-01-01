// 試験の一時フォルダを片づける（#149）。一時フォルダを使う *.test.mjs は、これを読み込む：import "./tmp.mjs";
// node --test は試験のファイルごとに別のプロセスを使う。プロセスごとに 1 つのフォルダを作って「一時フォルダ」をそこへ向け、終わりに丸ごと消す。
// 試験が作るもの・道具の中の一時ファイル・子のプロセスの分も入り、落ちた試験の分も消える。消すのは自分のフォルダだけなので、同時に動くほかの試験には触らない。
// プロセスが強制終了されたときだけは残る。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const home = mkdtempSync(join(tmpdir(), "nemu-t-"));
for (const k of ["TMPDIR", "TEMP", "TMP"]) process.env[k] = home;

/** 消す。Windows では、使用中で消せないことがある。残っても、試験の合否は変えない */
export function sweep(dir = home, rm = rmSync) {
  try { rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); return true; }
  catch { return false; }
}
process.on("exit", () => sweep());
