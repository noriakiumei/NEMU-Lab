// チャットの NEMU. の返事を、Markdown と数式（TeX）で表示する。
// 数式は $…$・\(…\)（文中）と $$…$$・\[…\]（1行に独立）を KaTeX で描く。コードの中の $ は数式にしない。
// 返事は AI が書いたものなので、Markdown から作った HTML は DOMPurify で危ないもの（script・onclick・画像など）を消してから入れる。
// リンクを押してもチャットの画面が移動しないよう、押したときは何もしない（URL はマウスを乗せると出る）。

import DOMPurify from "dompurify";
import katex from "katex";
import "katex/dist/katex.min.css";
import { marked } from "marked";
import "./markdown.css";

marked.setOptions({ gfm: true, breaks: true });

/** コード（``` で囲んだところと `…`）と、それ以外に分ける。数式に変えるのはコードの外だけ */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;
/** 数式。長い区切り（$$）を先に見る */
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)\$/g;

function renderMath(tex: string, display: boolean): string {
  return katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false, output: "htmlAndMathml" });
}

/** text を Markdown と数式として、element の中身にする */
export function renderMarkdown(element: HTMLElement, text: string) {
  const formulas: string[] = [];
  // 数式は Markdown に崩されないよう、いったん目印に置きかえ、HTML にしたあとで戻す
  const source = text
    .split(CODE)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(MATH, (_all, block, bracket, paren, inline) => {
            const display = block !== undefined || bracket !== undefined;
            formulas.push(renderMath(block ?? bracket ?? paren ?? inline, display));
            return `NEMUMATH${formulas.length - 1}X`;
          }),
    )
    .join("");
  // 画像やフォームは出さない（外のサーバーに勝手に読みに行かないように）
  const html = DOMPurify.sanitize(marked.parse(source, { async: false }), {
    FORBID_TAGS: ["img", "form", "input", "button", "textarea", "select", "style"],
  });
  element.innerHTML = html.replace(/NEMUMATH(\d+)X/g, (_all, n) => formulas[Number(n)] ?? "");
  for (const link of element.querySelectorAll("a")) {
    link.title = link.href;
    link.addEventListener("click", (event) => event.preventDefault());
  }
}
