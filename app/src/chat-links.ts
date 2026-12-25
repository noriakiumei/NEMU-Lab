// チャットの返事のリンク：どこまでが URL か、開いてよいリンクか。押したらどうするか。使うのは markdown.ts

import { Tokenizer, type MarkedExtension } from "marked";

/** 文の中にそのまま書いた URL の終わりとみなす、日本語の約物と全角の空白。漢字・かな・「・」は URL に入ることがある（百科事典の人名など）ので切らない */
const END = /[\u3000-\u3003\u3008-\u3011\u3014-\u301f\uff61-\uff64！？，．：；（）［］｛｝｜～＜＞“”‘’…※―—]/;

/** 「（https://example.com/a）。」の「）。」まで URL にしない（marked は空白まで URL とみなす） */
export const bareLinks: MarkedExtension = {
  tokenizer: {
    url(src) {
      const end = src.search(END);
      return Tokenizer.prototype.url.call(this, end < 0 ? src : src.slice(0, end));
    },
  },
};

/** リンクに書いてあるアドレスが、ブラウザで開いてよいウェブページならその URL。ほか（ファイル・相対の場所など）は null */
export function webAddress(href: string | null): string | null {
  if (!href || !/^https?:\/\//i.test(href)) return null;
  try {
    const url = new URL(href);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

/**
 * リンクを押すと open で開く（真ん中のボタンも）。チャットの画面は移動させない。
 * 開けないアドレスは、押せるように見せない。open が失敗したら、リンクのすぐあとに書く
 */
export function wireLink(link: HTMLAnchorElement, open: (url: string) => Promise<void>) {
  const url = webAddress(link.getAttribute("href"));
  if (url) link.title = url;
  else link.removeAttribute("href");
  let problem: HTMLElement | null = null;
  const press = (event: MouseEvent) => {
    event.preventDefault();
    // 右クリックでは開かない
    if (!url || event.button > 1) return;
    problem?.remove();
    open(url).catch((error) => {
      console.error(error);
      problem ??= link.ownerDocument.createElement("small");
      problem.setAttribute("role", "status");
      problem.textContent = "（ページを開けませんでした）";
      link.after(problem);
    });
  };
  link.addEventListener("click", press);
  link.addEventListener("auxclick", press);
}
