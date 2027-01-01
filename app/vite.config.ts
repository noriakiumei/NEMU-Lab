import { defineConfig, type Plugin } from "vite";

// @fontsource の CSS は woff2 と woff の両方を書いている。アプリの WebView2 は woff2 が読めるので、
// woff をアプリに入れないように消す（インストーラーが約 14MB 小さくなる）
const woff2Only: Plugin = {
  name: "woff2-only",
  enforce: "pre",
  transform(code, id) {
    if (!id.includes("@fontsource/")) return;
    return code.replace(/,\s*url\([^)]*\.woff\) format\('woff'\)/g, "");
  },
};

export default defineConfig({
  clearScreen: false,
  plugins: [woff2Only],
  server: {
    // Tauri の dev サーバーは固定ポートで待つので、ポートを固定する
    port: 1420,
    strictPort: true,
    // Rust のビルドで書き換わるファイルまで見張ると、エラーが出て重くなる
    watch: { ignored: ["**/src-tauri/**"] },
  },
  // 別のスレッドで動かすファイル（dance/video-worker.ts）も、部品を後から読み込めるようにする
  worker: { format: "es" },
  build: {
    target: "es2022",
    rolldownOptions: { input: ["index.html", "settings.html", "preview.html", "dance-video.html", "motion-inspector.html"] },
  },
});
