// 外から取るものと、Git LFS のモデルを確かめる（INF-006、#38）。期待する値は supply.json と、Git に入った LFS のポインター。
// 取ったその場のファイルから計算した値を、期待値にしない。合わなければ、展開・ビルドの前に止める。
//
//   node tools/dev/supply.mjs pointers                 2 つのモデルが LFS のポインターとして Git に入っているか（LFS を取らずに見る。軽いチェック）
//   node tools/dev/supply.mjs models [--dir 置き場所]   モデルの実体が、ポインターの OID・大きさ・VRM（glTF 2.0）の形に合うか
//   node tools/dev/supply.mjs fetch <名前> --to 置き場所 [--dlls 置き場所] [--env]   取って、大きさと SHA-256 を確かめてから展開する
//   node tools/dev/supply.mjs embedded --target target/release --installer 置き場所   アプリに埋め込まれたモデルと、インストーラーの大きさ
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { brotliDecompressSync } from "node:zlib";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
export const top = resolve(here, "../..");
export const spec = JSON.parse(readFileSync(join(here, "supply.json"), "utf8"));

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** Git LFS のポインター（v1）を読む。ポインターでなければ null */
export function parsePointer(text) {
  if (typeof text !== "string" || text.length > 1024) return null;
  const lines = text.replace(/\r\n/g, "\n").trimEnd().split("\n");
  if (lines[0] !== "version https://git-lfs.github.com/spec/v1") return null;
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1], size = /^size (\d+)$/m.exec(text)?.[1];
  return oid && size ? { oid, size: Number(size) } : null;
}

function gitBlob(rev, path, cwd) {
  const r = spawnSync("git", ["cat-file", "blob", `${rev}:${path}`], { cwd, maxBuffer: 1 << 20, windowsHide: true });
  if (r.error) throw new Error(`git を動かせない：${r.error.message}`);
  return r.status === 0 ? r.stdout : null;
}

/** 決まったモデルが、すべて LFS のポインターとして Git に入っているか。{ pointers, errors } */
export function checkPointers({ cwd = top, rev = "HEAD", required = spec.models.required, read = (p) => gitBlob(rev, p, cwd) } = {}) {
  const pointers = {}, errors = [];
  for (const path of required) {
    const blob = read(path);
    if (blob === null) { errors.push(`${path} が ${rev} にない（2 つのモデルはどちらも要る）`); continue; }
    const p = blob.length <= 1024 ? parsePointer(blob.toString("utf8")) : null;
    if (!p) { errors.push(`${path} が Git LFS のポインターではない（.gitattributes の LFS を通さずに入れた）`); continue; }
    pointers[path] = p;
  }
  return { pointers, errors };
}

/** VRM 1 つ（glb）の頭を見る。合わなければ理由 */
export function glbProblem(bytes) {
  if (bytes.length < 12) return "小さすぎる（LFS のポインターか、壊れている）";
  if (bytes.subarray(0, 4).toString("latin1") !== "glTF") return bytes.subarray(0, 7).toString("latin1") === "version" ? "LFS のポインターのまま（実体を取れていない）" : "glTF（VRM）ではない";
  if (bytes.readUInt32LE(4) !== 2) return `glTF の版が 2 ではない（${bytes.readUInt32LE(4)}）`;
  if (bytes.readUInt32LE(8) !== bytes.length) return `頭に書かれた長さ（${bytes.readUInt32LE(8)}）と、ファイルの大きさ（${bytes.length}）が違う（途中で切れている）`;
  return null;
}

/** モデルの実体を、ポインターの OID と大きさで確かめる。dir を渡すと、そこにある同じ名前のファイル（ビルドの出力など）を見る */
export function checkModels({ pointers, dir = null, cwd = top } = {}) {
  const errors = [];
  for (const [path, p] of Object.entries(pointers)) {
    const file = dir ? join(dir, basename(path)) : join(cwd, path), label = dir ? `${basename(path)}（${dir}）` : path;
    if (!existsSync(file)) { errors.push(`${label} がない`); continue; }
    const bytes = readFileSync(file), bad = glbProblem(bytes);
    if (bad) errors.push(`${label}：${bad}`);
    else if (bytes.length !== p.size) errors.push(`${label}：大きさ ${bytes.length} がポインターの ${p.size} と違う`);
    else if (sha256(bytes) !== p.oid) errors.push(`${label}：SHA-256 がポインターの OID（${p.oid.slice(0, 12)}…）と違う`);
  }
  return errors;
}

/** 取ったアーカイブを、展開の前に確かめる。合わなければ理由 */
export function archiveProblem(bytes, a) {
  if (!/^[0-9a-f]{64}$/.test(a.sha256 ?? "")) return "期待する SHA-256 が supply.json にない（未検証のものは使わない）";
  if (a.size && bytes.length !== a.size) return `大きさ ${bytes.length} が期待の ${a.size} と違う`;
  const got = sha256(bytes);
  return got === a.sha256 ? null : `SHA-256 が期待と違う（期待 ${a.sha256}、取れたもの ${got}）`;
}

/** 展開した DLL が、supply.json の dlls（名前 → SHA-256）と合うか。合わないものの名前と理由。手元のビルドでは build.rs が同じことをする */
export function dllProblems(dir, dlls = {}) {
  return Object.entries(dlls).flatMap(([d, want]) => {
    const file = join(dir, d);
    if (!existsSync(file)) return [`${d} がない`];
    return sha256(readFileSync(file)) === want ? [] : [`${d} の中身が違う`];
  });
}

/** 取る → 確かめる → 展開する。確かめる前は、展開もファイルの書き出しもしない。返り値はライブラリの置き場所 */
export async function fetchArchive(name, { to, dlls = null, fetchImpl = fetch, archives = spec.archives, untar = untarBz2 } = {}) {
  const a = archives[name];
  if (!a) throw new Error(`${name} は supply.json にない`);
  if (!/^https:\/\//.test(a.url)) throw new Error(`${name} の取得先が https ではない`);
  const res = await fetchImpl(a.url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${name} を取れなかった（${res.status}）`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const bad = archiveProblem(bytes, a);
  if (bad) throw new Error(`${name}：${bad}。展開しないで止めた`);
  mkdirSync(to, { recursive: true });
  const file = join(to, basename(new URL(a.url).pathname));
  writeFileSync(file, bytes);
  untar(file, to);
  const lib = join(to, a.lib);
  const wrong = dllProblems(lib, a.dlls);
  if (wrong.length) throw new Error(`${name}：展開したものが期待と違う（${wrong.join("、")}）`);
  if (dlls) { mkdirSync(dlls, { recursive: true }); for (const d of Object.keys(a.dlls)) copyFileSync(join(lib, d), join(dlls, d)); }
  return lib;
}

function untarBz2(file, cwd) {
  // Windows の C:\… を GNU tar が「別の PC」と読まないよう、置き場所に移って名前だけを渡す
  const r = spawnSync("tar", ["-xjf", basename(file)], { cwd, stdio: "inherit", windowsHide: true });
  if (r.status !== 0) throw new Error(`展開できなかった（tar ${r.status ?? r.error?.message}）`);
}

/** ビルドで埋め込まれたモデル（tauri-codegen-assets の *.vrm）が、2 つのポインターの OID と合うか。インストーラーの大きさも見る */
/** Tauri が埋め込む資産を置く場所（tauri-codegen の OUT_DIR/tauri-codegen-assets）。ふつうは target/release/build/nemu-（ハッシュ）/out の下 */
export function codegenDirs(target, depth = 4) {
  const out = [], walk = (dir, d) => {
    let names;
    try { names = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of names) if (e.isDirectory()) {
      if (e.name === "tauri-codegen-assets") out.push(join(dir, e.name));
      else if (d > 0 && !["deps", "incremental", "bundle", ".fingerprint"].includes(e.name)) walk(join(dir, e.name), d - 1);
    }
  };
  walk(target, depth);
  return out;
}

export function checkEmbedded({ pointers, target, installerDir }) {
  const errors = [], found = new Map(), build = join(target, "build");
  const dirs = codegenDirs(target);
  if (!dirs.length) {
    const seen = existsSync(build) ? readdirSync(build).filter((d) => /^nemu/.test(d)).map((d) => `${d}[${(() => { try { return readdirSync(join(build, d)).join(","); } catch { return ""; } })()}]`) : [];
    errors.push(`${target} の下に tauri-codegen-assets がない（埋め込まれたものを確かめられない。build/ の nemu：${seen.join(" ") || "なし"}）`);
  }
  let packed = 0;
  for (const d of dirs) for (const f of readdirSync(d).filter((f) => f.endsWith(".vrm"))) {
    const raw = readFileSync(join(d, f));
    let bytes = raw;
    if (raw.subarray(0, 4).toString("latin1") !== "glTF") { try { bytes = brotliDecompressSync(raw); } catch { continue; } }
    found.set(sha256(bytes), raw.length);
  }
  for (const [path, p] of Object.entries(pointers)) {
    if (!found.has(p.oid)) errors.push(`${basename(path)} がアプリに埋め込まれていない（OID ${p.oid.slice(0, 12)}… が見つからない）`);
    else packed += found.get(p.oid);
  }
  const setups = existsSync(installerDir) ? readdirSync(installerDir).filter((f) => /-setup\.exe$/.test(f)) : [];
  if (setups.length !== 1) errors.push(`${installerDir} のインストーラーが 1 つではない（${setups.length}）`);
  // インストーラーは本体（モデルを圧縮して埋め込んだもの）をさらに圧縮する。モデルはほとんど縮まないので、少なくともその大きさはある
  else if (packed && statSync(join(installerDir, setups[0])).size < packed * 0.9) errors.push(`インストーラー（${statSync(join(installerDir, setups[0])).size} バイト）が、埋め込んだモデルの合計（${packed}）より小さい`);
  return { errors, packed, installer: setups[0] ?? null };
}

/** ビルドの前に、前回のビルドで残った埋め込みのモデルを消す（キャッシュの古いものを「入った」と数えない） */
export function clearEmbedded(target) {
  let n = 0;
  for (const dir of codegenDirs(target)) for (const f of readdirSync(dir).filter((f) => f.endsWith(".vrm"))) { rmSync(join(dir, f)); n++; }
  return n;
}

if (process.argv[1] && fileURLToPath(import.meta.url).toLowerCase() === resolve(process.argv[1]).toLowerCase()) {
  const [cmd, ...rest] = process.argv.slice(2), opt = (k) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : null);
  const fail = (errors) => { for (const e of errors) console.error(`::error::${e}`); process.exitCode = 1; };
  try {
    if (cmd === "pointers") {
      const { pointers, errors } = checkPointers();
      if (errors.length) fail(errors); else for (const [p, v] of Object.entries(pointers)) console.log(`${p}：LFS のポインター（${v.oid.slice(0, 12)}…、${v.size} バイト）`);
    } else if (cmd === "models") {
      const { pointers, errors } = checkPointers(), more = errors.length ? [] : checkModels({ pointers, dir: opt("--dir") });
      if (errors.length || more.length) fail([...errors, ...more]); else console.log(`2 つのモデルが、ポインターの OID と合った${opt("--dir") ? `（${opt("--dir")}）` : ""}`);
    } else if (cmd === "fetch") {
      const name = rest[0], to = opt("--to");
      if (!name || !to) throw new Error("fetch <名前> --to <置き場所>");
      const lib = await fetchArchive(name, { to: resolve(to), dlls: opt("--dlls") && resolve(opt("--dlls")) });
      console.log(`${name}：期待の SHA-256 と合った。${lib}`);
      if (rest.includes("--env") && process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `SHERPA_ONNX_LIB_DIR=${lib}\n`);
    } else if (cmd === "clear-embedded") {
      console.log(`前のビルドの埋め込みモデルを ${clearEmbedded(resolve(opt("--target")))} 個消した`);
    } else if (cmd === "embedded") {
      const { pointers, errors } = checkPointers(), r = errors.length ? { errors: [] } : checkEmbedded({ pointers, target: resolve(opt("--target")), installerDir: resolve(opt("--installer")) });
      if (errors.length || r.errors.length) fail([...errors, ...r.errors]); else console.log(`2 つのモデルがアプリに埋め込まれ、インストーラー ${r.installer} に入った（埋め込み ${r.packed} バイト）`);
    } else throw new Error("pointers・models・fetch・clear-embedded・embedded のどれか");
  } catch (e) { fail([e.message]); }
}
