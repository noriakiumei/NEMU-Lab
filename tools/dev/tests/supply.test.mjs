// 外から取るものと、2 つのモデル（Git LFS）の確かめ方（INF-006、#38）。ネットワークと LFS の実体は使わない
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { brotliCompressSync } from "node:zlib";
import { archiveProblem, checkEmbedded, checkModels, checkPointers, dllProblems, fetchArchive, glbProblem, parsePointer, sha256, spec, top } from "../supply.mjs";
import "./tmp.mjs";

const glb = (body = "x".repeat(40)) => {
  const b = Buffer.alloc(12 + body.length);
  b.write("glTF", 0, "latin1"); b.writeUInt32LE(2, 4); b.writeUInt32LE(b.length, 8); b.write(body, 12, "latin1");
  return b;
};
const pointerOf = (bytes) => `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256(bytes)}\nsize ${bytes.length}\n`;
const tmp = () => mkdtempSync(join(tmpdir(), "nemu-supply-"));
const NEMU = "app/public/models/nemu.vrm", NELKA = "app/public/models/nelka.vrm";

test("決まったモデルは、ネムとネルカの 2 つ", () => {
  assert.deepEqual(spec.models.required, [NEMU, NELKA]);
});

test("いまの main の 2 つのモデルは、LFS のポインターとして入っている", () => {
  const { pointers, errors } = checkPointers();
  assert.deepEqual(errors, []);
  assert.deepEqual(Object.keys(pointers), [NEMU, NELKA]);
});

test("ポインターでないもの・片方だけ欠けたものは止める", () => {
  const a = glb(), files = { [NEMU]: Buffer.from(pointerOf(a)) };
  let r = checkPointers({ read: (p) => files[p] ?? null });
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /nelka\.vrm が HEAD にない/);
  files[NELKA] = a; // LFS を通さずに実体を入れた
  r = checkPointers({ read: (p) => files[p] ?? null });
  assert.match(r.errors[0], /nelka\.vrm が Git LFS のポインターではない/);
  assert.equal(parsePointer("version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 1\n"), null);
});

test("モデルの実体：ポインターのまま・壊れた・すり替わったものは止め、合うものだけ通す", () => {
  const dir = tmp();
  try {
    const nemu = glb("nemu".repeat(20)), nelka = glb("nelka".repeat(20));
    const pointers = { [NEMU]: parsePointer(pointerOf(nemu)), [NELKA]: parsePointer(pointerOf(nelka)) };
    writeFileSync(join(dir, "nemu.vrm"), nemu); writeFileSync(join(dir, "nelka.vrm"), nelka);
    assert.deepEqual(checkModels({ pointers, dir }), []);
    writeFileSync(join(dir, "nelka.vrm"), pointerOf(nelka)); // LFS を取れていない
    assert.match(checkModels({ pointers, dir }).join(), /nelka\.vrm.*ポインターのまま/);
    writeFileSync(join(dir, "nelka.vrm"), nelka.subarray(0, 40)); // 途中で切れた
    assert.match(checkModels({ pointers, dir }).join(), /nelka\.vrm.*長さ/);
    writeFileSync(join(dir, "nelka.vrm"), glb("NELKA".repeat(20))); // 形は正しいが別物
    assert.match(checkModels({ pointers, dir }).join(), /nelka\.vrm.*SHA-256/);
    rmSync(join(dir, "nemu.vrm"));
    assert.match(checkModels({ pointers, dir }).join(), /nemu\.vrm.*がない/);
    assert.match(glbProblem(Buffer.from("PK\x03\x04zipzipzipzip")), /glTF/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("アーカイブは、期待の大きさと SHA-256 に合わなければ展開しない", async () => {
  const good = Buffer.from("archive-bytes"), a = { url: "https://example.invalid/x.tar.bz2", size: good.length, sha256: sha256(good), lib: "lib", dlls: {} };
  assert.equal(archiveProblem(good, a), null);
  assert.match(archiveProblem(Buffer.from("archive-bytez"), a), /SHA-256 が期待と違う/);
  assert.match(archiveProblem(Buffer.from("short"), a), /大きさ/);
  assert.match(archiveProblem(good, { ...a, sha256: "" }), /未検証/);
  const dir = tmp();
  try {
    let untarred = false;
    const fetchImpl = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from("archive-bytez") });
    await assert.rejects(fetchArchive("x", { to: join(dir, "out"), archives: { x: a }, fetchImpl, untar: () => { untarred = true; } }), /展開しないで止めた/);
    assert.equal(untarred, false);
    assert.equal(existsSync(join(dir, "out")), false, "確かめる前に何も書かない");
    await assert.rejects(fetchArchive("x", { to: dir, archives: { x: { ...a, url: "http://example.invalid/x" } }, fetchImpl }), /https/);
    await assert.rejects(fetchArchive("x", { to: dir, archives: { x: a }, fetchImpl: async () => ({ ok: false, status: 404 }) }), /404/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("埋め込みの確かめ：2 つとも入っていれば通り、片方が欠けたら止める", () => {
  const dir = tmp();
  try {
    const nemu = glb("n".repeat(4000)), nelka = glb("k".repeat(4000));
    const pointers = { [NEMU]: parsePointer(pointerOf(nemu)), [NELKA]: parsePointer(pointerOf(nelka)) };
    const assets = join(dir, "build", "nemu-abc", "out", "tauri-codegen-assets"), nsis = join(dir, "nsis");
    mkdirSync(assets, { recursive: true }); mkdirSync(nsis);
    writeFileSync(join(assets, "aaa.vrm"), brotliCompressSync(nemu));
    writeFileSync(join(nsis, "NEMU_0.1.0_x64-setup.exe"), Buffer.alloc(100000));
    let r = checkEmbedded({ pointers, target: dir, installerDir: nsis });
    assert.match(r.errors.join(), /nelka\.vrm がアプリに埋め込まれていない/);
    writeFileSync(join(assets, "bbb.vrm"), nelka); // 圧縮しない形でも読める
    r = checkEmbedded({ pointers, target: dir, installerDir: nsis });
    assert.deepEqual(r.errors, []);
    writeFileSync(join(nsis, "NEMU_0.1.0_x64-setup.exe"), Buffer.alloc(10));
    assert.match(checkEmbedded({ pointers, target: dir, installerDir: nsis }).errors.join(), /小さい/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("展開した DLL は、中身が supply.json と違えば止める（古い版・壊れたもの・欠けたもの）", async () => {
  const dir = tmp();
  try {
    const good = Buffer.from("archive-bytes"), dll = Buffer.from("dll-v2"), dlls = { "a.dll": sha256(dll) };
    assert.deepEqual(dllProblems(dir, dlls), ["a.dll がない"]);
    writeFileSync(join(dir, "a.dll"), "dll-v1");
    assert.deepEqual(dllProblems(dir, dlls), ["a.dll の中身が違う"]);
    writeFileSync(join(dir, "a.dll"), dll);
    assert.deepEqual(dllProblems(dir, dlls), []);
    const x = { url: "https://example.invalid/x.tar.bz2", size: good.length, sha256: sha256(good), lib: "lib", dlls };
    const run = (body) => fetchArchive("x", {
      to: join(dir, "out"), dlls: join(dir, "placed"), archives: { x },
      fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => good }),
      untar: (_, to) => { mkdirSync(join(to, "lib"), { recursive: true }); writeFileSync(join(to, "lib", "a.dll"), body); },
    });
    await assert.rejects(run("dll-v1"), /a\.dll の中身が違う/);
    assert.equal(existsSync(join(dir, "placed")), false, "違う DLL は置かない");
    await run(dll);
    assert.deepEqual(dllProblems(join(dir, "placed"), dlls), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("build.rs は、期待値を書き写さずに supply.json から読む", () => {
  const rs = readFileSync(join(top, "app/src-tauri/build.rs"), "utf8"), a = spec.archives["sherpa-onnx"];
  assert.match(rs, /const SUPPLY: &str = "\.\.\/\.\.\/tools\/dev\/supply\.json";/);
  assert.match(rs, /rerun-if-changed=\{SUPPLY\}/);
  assert.doesNotMatch(rs, /[0-9a-f]{64}/, "期待値は supply.json の 1 か所だけに書く");
  assert.ok(Object.keys(a.dlls).length === 4 && Object.values(a.dlls).every((h) => /^[0-9a-f]{64}$/.test(h)));
  assert.match(a.url, new RegExp(`/v${a.version}/sherpa-onnx-v${a.version}-`));
  // sherpa-onnx の crate の版とも同じ（違うと、Rust が別の版を読む）
  assert.match(readFileSync(join(top, "app/src-tauri/Cargo.toml"), "utf8"), new RegExp(`sherpa-onnx = \\{ version = "=${a.version.replace(/\./g, "\\.")}"`));
  assert.match(a.trust, /digest/);
});

test("ワークフローは、確かめずに外から取らない。2 つのモデルの実体と埋め込みを見る", () => {
  const wf = readFileSync(join(top, ".github/workflows/app-build.yml"), "utf8").replace(/\r\n/g, "\n").replace(/^\s*#.*$/gm, "");
  assert.doesNotMatch(wf, /\bcurl\b|\bwget\b|Invoke-WebRequest/, "取るときは supply.mjs fetch を通す");
  assert.match(wf, /supply\.mjs fetch sherpa-onnx .*--dlls app\/src-tauri\/sherpa-dlls --env/);
  assert.match(wf, /supply\.mjs models\n/);
  assert.match(wf, /supply\.mjs clear-embedded[\s\S]*npm run tauri build[\s\S]*supply\.mjs models --dir app\/dist\/models[\s\S]*supply\.mjs embedded/);
  assert.match(readFileSync(join(top, ".github/workflows/check.yml"), "utf8"), /supply\.mjs pointers/);
});

test("GitHub 公式でない Actions の部品は、SHA で固定する", () => {
  const dir = join(top, ".github/workflows");
  for (const f of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
    for (const [, use, rest] of readFileSync(join(dir, f), "utf8").matchAll(/^\s*(?:-\s*)?uses:\s*["']?([^\s"'#]+)["']?(.*)$/gm)) {
      if (/^(actions\/|\.\/)/.test(use)) continue;
      assert.match(use, /@[0-9a-f]{40}$/, `${f}：${use}`);
      assert.match(rest, /#\s*v\d/, `${f}：${use} の版をコメントに書く`);
    }
  }
});
