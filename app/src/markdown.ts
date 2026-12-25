// チャットの NEMU. の返事を、Markdown と数式（TeX）で表示する。
// 数式は $…$・\(…\)（文中）と $$…$$・\[…\]（1行に独立）を KaTeX で描く。コードの中の $ は数式にしない。
// 返事は AI が書いたものなので、Markdown から作った HTML は DOMPurify で危ないもの（script・onclick・画像など）を消してから入れる。
// ```board の囲みは、黒板の図にする（board.ts）。
// リンクを押すと、チャットの画面は移動させず、ふだんのブラウザで開く（URL はマウスを乗せると出る。chat-links.ts）。

import { invoke, isTauri } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import katex from "katex";
import "katex/dist/katex.min.css";
import { marked } from "marked";
import { createBoard } from "./board";
import { splitBoards } from "./board-script";
import { bareLinks, webAddress } from "./chat-links";
import "./markdown.css";

marked.use({ gfm: true, breaks: true }, bareLinks);

/** コード（``` で囲んだところと `…`）と、それ以外に分ける。数式に変えるのはコードの外だけ */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;
/** 数式。長い区切り（$$）を先に見る */
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?!\s)((?:\\\$|[^$\n])+?)(?<!\s)\$/g;

function renderMath(tex: string, display: boolean): string {
  return katex.renderToString(tex.trim(), { displayMode: display, throwOnError: false, output: "htmlAndMathml" });
}

/** リンクを押したら、ふだんのブラウザで開く。真ん中のボタンでも同じ */
function openInBrowser(link: HTMLAnchorElement, url: string) {
  link.title = url;
  const open = (event: MouseEvent) => {
    if (event.button > 1) return;
    event.preventDefault();
    if (!isTauri()) {
      window.open(url, "_blank", "noopener");
      return;
    }
    const before = link.nextElementSibling;
    if (before?.classList.contains("link-problem")) before.remove();
    void invoke("chat_open_link", { url }).catch((error) => {
      console.error(error);
      const note = document.createElement("small");
      note.className = "link-problem";
      note.setAttribute("role", "status");
      note.textContent = "（ページを開けませんでした）";
      link.after(note);
    });
  };
  link.addEventListener("click", open);
  link.addEventListener("auxclick", open);
}

/** text を Markdown と数式として、element の中身にする。live は、返事がまだ届いている途中か（黒板を届いた順に描く） */
export function renderMarkdown(element: HTMLElement, text: string, live = false) {
  const formulas: string[] = [];
  const boards: HTMLElement[] = [];
  // 黒板も目印に置きかえ、HTML にしたあとで入れる
  const written = splitBoards(text)
    .map((part) => {
      if (!part.board) return part.text;
      boards.push(createBoard(part.text, boards.length, live, part.closed, renderMarkdown));
      return `\n\nNEMUBOARD${boards.length - 1}X\n\n`;
    })
    .join("");
  // 数式は Markdown に崩されないよう、いったん目印に置きかえ、HTML にしたあとで戻す
  const source = written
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
    const url = webAddress(link.getAttribute("href"));
    if (url) openInBrowser(link, url);
    // 開けないもの（ファイル・相対の場所など）は、押せるように見せない
    else link.removeAttribute("href");
  }
  if (boards.length === 0) return;
  for (const mark of element.querySelectorAll("p")) {
    const board = boards[Number(/^NEMUBOARD(\d+)X$/.exec(mark.textContent ?? "")?.[1])];
    if (board) mark.replaceWith(board);
  }
}
