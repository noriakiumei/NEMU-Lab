// ファイルの発言のカード。渡したファイルと、NEMU. の返事に場所が書いてあるファイルを、同じ形で出す。

import type { FileCard } from "./chat-files";
import { icon } from "./icons";

/** ファイルの発言の中身：押すと開き、右のボタンでフォルダを開く。open は、開けなかったときに理由を投げる */
export function fileCards(files: readonly FileCard[], open: (file: FileCard, folder: boolean) => Promise<void>): HTMLElement {
  const list = document.createElement("div");
  list.className = "files";
  for (const file of files) {
    const card = document.createElement("div");
    card.className = "file-card";
    const problem = document.createElement("small");
    problem.className = "file-problem";
    problem.setAttribute("role", "status");
    problem.hidden = true;
    const run = (folder: boolean) => {
      problem.hidden = true;
      open(file, folder).catch((error) => {
        problem.textContent = error instanceof Error ? error.message : String(error);
        problem.hidden = false;
      });
    };
    const name = document.createElement("button");
    name.type = "button";
    name.className = "file-open";
    name.title = file.path;
    name.setAttribute("aria-label", `${file.name} を開く`);
    const label = document.createElement("span");
    label.textContent = file.name;
    name.append(icon("file"), label);
    name.addEventListener("click", () => run(false));
    const folder = document.createElement("button");
    folder.type = "button";
    folder.className = "icon-button";
    folder.title = "フォルダで見る";
    folder.setAttribute("aria-label", `${file.name} をフォルダで見る`);
    folder.append(icon("folder"));
    folder.addEventListener("click", () => run(true));
    card.append(name, folder, problem);
    list.append(card);
  }
  return list;
}
