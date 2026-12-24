// アプリのソース（src/）を、ブラウザなしの Node で動かせる 1 つの部品にまとめる（測るのに使う）。
// 出力は node_modules/.nemu-links/（git には入らない）。
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const APP = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const OUT = join(APP, "node_modules", ".nemu-links");
export const BUNDLE = pathToFileURL(join(OUT, "app.mjs")).href;

export async function bundle() {
  const { rolldown } = await import("rolldown");
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  const entry = join(OUT, "entry.ts");
  const from = (p) => JSON.stringify(join(APP, "src", p).replaceAll("\\", "/"));
  writeFileSync(
    entry,
    `export { Actor } from ${from("actor.ts")};
export { createPlaceholderBody } from ${from("characters/placeholder.ts")};
export { PX_PER_METER } from ${from("stage.ts")};
export { BehaviorRecord } from ${from("behavior-record.ts")};
`,
  );
  const b = await rolldown({
    input: entry,
    external: [/^three/, /^@pixiv/, /^@tauri/],
    platform: "node",
    transform: { define: { "import.meta.env.BASE_URL": '"/"', "import.meta.env.DEV": "false" } },
  });
  await b.write({ file: join(OUT, "app.mjs"), format: "esm", codeSplitting: false });
  await b.close();
}
