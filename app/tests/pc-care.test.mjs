import assert from "node:assert/strict";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const vite = await createServer({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  server: { middlewareMode: true, ws: false },
  appType: "custom",
});
after(() => vite.close());
const { formatSize, lastCleanText, usageRows } = await vite.ssrLoadModule("/src/pc-care-view.ts");
const GB = 1024 ** 3;

test("sizes are written in units that are easy to read", () => {
  assert.deepEqual([235 * GB, 6.54 * GB, 0.5 * GB].map(formatSize), ["235 GB", "6.5 GB", "512 MB"]);
});

test("the usage table adds up to the whole drive", () => {
  const drive = { path: "C:\\", total: 100 * GB, free: 10 * GB };
  const folder = (name, size, children = []) => ({ name, path: `C:\\${name}`, size, children });
  const rows = usageRows({ drive, folders: [folder("Users", 50 * GB, [folder("me", 40 * GB)]), folder("Windows", 25 * GB)] });
  assert.deepEqual(rows.map((r) => r.size / GB), [50, 25, 15, 10]);
  assert.equal(rows[0].children[0].share, 0.4);
  // 同じ中身を共有するファイルを重ねて数えて、使っている量を超えても、マイナスにしない
  assert.equal(usageRows({ drive, folders: [folder("Users", 95 * GB)] })[1].size, 0);
});

test("the last automatic cleaning is told in words", () => {
  assert.match(lastCleanText(null), /まだ/);
  assert.match(lastCleanText({ at: 0, count: 2, bytes: 17 * GB }), /2 個を消して、17\.0 GB/);
  assert.match(lastCleanText({ at: 0, count: 0, bytes: 0 }), /消すものがありません/);
});
