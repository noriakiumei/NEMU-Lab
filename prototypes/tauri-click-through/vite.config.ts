import { defineConfig } from "vite";

// Tauri の dev サーバーは固定ポートで待つので、ポートを固定する
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: "es2022" },
});
