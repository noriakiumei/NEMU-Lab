// チャットの返事のリンク：どこまでが URL か、開いてよいリンクか。押したときに開くのは markdown.ts

import { Tokenizer, type MarkedExtension } from "marked";

/** 文の中にそのまま書いた URL の終わりとみなす、日本語の約物と全角の空白。漢字やかなは URL に入ることがあるので切らない */
const END = /[\u3000-\u3003\u3008-\u3011\u3014-\u301b！？，．：；（）［］｛｝｜～＜＞“”‘’…]/;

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
