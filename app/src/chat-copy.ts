// 返事とコードの「コピー」のボタン（改善の切り替えの copy）。chat.ts と、クラウドのコード（cloud-view.ts）で使う。

/** 押すと text をコピーするボタン。コピーできたかどうかを、少しのあいだ名前で見せる */
export function copyButton(label: string, text: () => string, className = "copy-button"): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = "コピー";
  button.setAttribute("aria-label", label);
  button.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text());
      button.textContent = "コピーしました";
    } catch (error) {
      console.error(error);
      button.textContent = "コピーできませんでした";
    }
    window.setTimeout(() => (button.textContent = "コピー"), 1500);
  });
  return button;
}

/** 返事 body（中身は source）と、その中のコードに、コピーのボタンを付ける */
export function addCopyButtons(body: HTMLElement, source: string) {
  for (const code of body.querySelectorAll<HTMLElement>("pre")) {
    const frame = document.createElement("div");
    frame.className = "copy-code";
    code.replaceWith(frame);
    frame.append(code, copyButton("コードをコピー", () => code.textContent ?? ""));
  }
  body.append(copyButton("返事をコピー", () => source));
}
