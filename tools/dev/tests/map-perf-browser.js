// Issue マップの画面の速さを、ブラウザで測る。前の版と今の版で同じものを使えるように、ページのコードには頼らない。
// 使い方：架空のデータでマップを開き（node tools/dev/tests/demo.mjs 5000 4176 dense）、開発者ツールのコンソールにこのファイルの中身を貼る。
// 出すもの：初画面（LCP）、data.json の取得、見かたの切り替え、領域の絞り込み（p50・p95、ms）
(async () => {
  const p = (l, q) => { const s = [...l].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]); };
  const settle = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  const lcp = await new Promise((r) => { let last = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) last = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true }); setTimeout(() => r(Math.round(last)), 300); });
  const res = performance.getEntriesByType("resource").find((e) => e.name.includes("/data.json"));
  const out = { lcp, dataJson: res && Math.round(res.responseEnd - res.startTime), dataKB: res && Math.round(res.encodedBodySize / 1024), views: {}, filter: {} };
  const tab = (name) => [...document.querySelectorAll("#tabs button")].find((b) => b.textContent === name);
  for (const name of ["全体", "ボード", "依存の図", "親子", "予定", "完了", "問題"]) {
    const l = [];
    for (let k = 0; k < 7; k++) {
      const other = name === "全体" ? "ボード" : "全体";
      if (tab(other).getAttribute("aria-current") !== "page") { tab(other).click(); await new Promise((r) => addEventListener("hashchange", r, { once: true })); }
      await settle();
      const t = performance.now();
      tab(name).click();
      await new Promise((r) => addEventListener("hashchange", r, { once: true }));
      void document.body.offsetHeight;
      l.push(performance.now() - t);
      await settle();
    }
    out.views[name] = { p50: p(l.slice(2), 0.5), p95: p(l.slice(2), 0.95) };
  }
  for (const name of ["全体", "ボード"]) {
    tab(name).click(); await settle(); await settle();
    const chip = document.querySelector("#areas .chip"), l = [];
    for (let k = 0; k < 24; k++) {
      const t = performance.now();
      document.querySelector("#areas .chip")?.click();
      void document.body.offsetHeight;
      l.push(performance.now() - t);
      await settle();
    }
    out.filter[name] = { p50: p(l.slice(4), 0.5), p95: p(l.slice(4), 0.95), chip: !!chip };
  }
  return out;
})();
