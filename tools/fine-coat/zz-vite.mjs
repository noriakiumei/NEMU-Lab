import fs from "node:fs"; import { createServer } from "vite";
const v = await createServer({ configFile: false, root: ".", cacheDir: "node_modules/.vite-zz", server: { port: 5393, host: "127.0.0.1", strictPort: true, hmr: false }, plugins: [{ name: "save", configureServer(s) { s.middlewares.use("/zz-save", (q, r) => { const b = []; q.on("data", (d) => b.push(d)); q.on("end", () => { fs.writeFileSync("zz-" + q.url.split("?")[1], Buffer.concat(b)); r.end("ok"); }); }); } }] });
await v.listen(); console.log("ready");
