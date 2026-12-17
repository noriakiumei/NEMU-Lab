// 共通の部品（ui.css）のうち、少しだけコードが要るもの

/** スライダー（.slider）の、つまみより左を塗る。値をコードから変えたあとにも呼ぶ */
export function syncSlider(input: HTMLInputElement) {
  const min = Number(input.min || 0);
  const max = Number(input.max || 100);
  const pct = max > min ? (input.valueAsNumber - min) / (max - min) : 0;
  input.style.setProperty("--pct", String(Math.min(1, Math.max(0, pct))));
}

/** 画面のスライダーをまとめて用意する。動かすたびに塗り直す */
export function setupSliders(root: ParentNode = document) {
  for (const input of root.querySelectorAll<HTMLInputElement>("input.slider")) {
    syncSlider(input);
    input.addEventListener("input", () => syncSlider(input));
  }
}

/** 知らせ（.toast）：文字が入ったら出て、少ししたら消える。同じ文をもう一度入れても出る */
export function setupToast(element: HTMLElement, ms = 4000) {
  let timer = 0;
  new MutationObserver(() => {
    if (!element.textContent) return;
    window.clearTimeout(timer);
    // 出るときの動きを、文が入るたびにやり直す
    element.style.animation = "none";
    void element.offsetWidth;
    element.style.animation = "";
    timer = window.setTimeout(() => (element.textContent = ""), ms);
  }).observe(element, { childList: true, characterData: true, subtree: true });
}
