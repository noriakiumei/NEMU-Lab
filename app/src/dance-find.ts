// 設定の「配布されている踊りを探す」：聞いた曲を選んで押すと、踊りのモーションの配布情報（題名・配布先・利用条件）を並べる（決定 056）。
// 探すのも、ページを開くのもバックエンド（src-tauri/src/dances/find.rs）。ダウンロードはしない。
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { DanceSong } from "./dance/dance";

interface Link {
  place: string;
  url: string;
}
interface Found {
  title: string;
  url: string;
  links: Link[];
  terms: string[];
}
interface Answer {
  found: Found[];
  pages: Link[];
}

const SAMPLE: Answer = {
  found: [{ title: "【MMD】見本の曲【モーション配布】", url: "https://www.nicovideo.jp/watch/sm9", links: [{ place: "BowlRoll", url: "https://bowlroll.net/file/1" }], terms: ["改変は自由です。商用利用は禁止です"] }],
  pages: [{ place: "BowlRoll", url: "https://bowlroll.net/" }, { place: "BOOTH", url: "https://booth.pm/ja" }],
};

export function setupDanceFind() {
  const select = document.querySelector<HTMLSelectElement>("#dance-find-song")!;
  const go = document.querySelector<HTMLButtonElement>("#dance-find-go")!;
  const status = document.querySelector<HTMLElement>("#dance-find-status")!;
  const list = document.querySelector<HTMLElement>("#dance-find-list")!;
  let songs: DanceSong[] = [];
  let busy = false;

  const load = async () => {
    try {
      const before = songs[Number(select.value)];
      songs = isTauri() ? await invoke<DanceSong[]>("dance_songs") : [{ title: "見本の曲", artist: "見本" }];
      select.replaceChildren(...songs.map((s, i) => new Option(s.artist ? `${s.title}（${s.artist}）` : s.title, String(i))));
      if (songs.length === 0) select.add(new Option("聞いた曲がまだありません", ""));
      const again = songs.findIndex((s) => s.title === before?.title && s.artist === before?.artist);
      if (again >= 0) select.value = String(again);
      select.disabled = songs.length === 0;
      go.disabled = busy || songs.length === 0;
    } catch (error) {
      console.error(error);
      status.textContent = "聞いた曲を読めませんでした";
    }
  };

  const open = (text: string, label: string, url: string) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "button is-text";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", () => {
      if (!isTauri()) return;
      void invoke("dance_find_open", { url }).catch((error) => {
        console.error(error);
        status.textContent = "ページを開けませんでした";
      });
    });
    return b;
  };
  const row = (title: string, notes: string[], buttons: HTMLElement[]) => {
    const box = document.createElement("div");
    box.className = "row";
    const words = document.createElement("span");
    words.className = "row-text";
    const head = document.createElement("span");
    head.className = "row-title";
    head.textContent = title;
    words.append(head);
    for (const text of notes) {
      const note = document.createElement("span");
      note.className = "row-note";
      note.textContent = text;
      words.append(note);
    }
    const acts = document.createElement("span");
    acts.className = "button-row";
    acts.append(...buttons);
    box.append(words, acts);
    return box;
  };
  const show = ({ found, pages }: Answer) => {
    list.replaceChildren(
      ...found.map((f) =>
        row(f.title, f.terms.length > 0 ? f.terms : ["利用条件は、説明文から見つけられませんでした。ページで確かめてください"], [
          open("動画のページ", `「${f.title}」の動画のページを開く`, f.url),
          ...f.links.map((l) => open(l.place, `「${f.title}」の ${l.place} を開く`, l.url)),
        ]),
      ),
      row("ほかの場所でも探す", ["検索のページを、ふだんのブラウザで開きます"], pages.map((p) => open(p.place, `${p.place} の検索のページを開く`, p.url))),
    );
  };

  go.addEventListener("click", async () => {
    const song = songs[Number(select.value)];
    if (!song || busy) return;
    busy = go.disabled = true;
    list.replaceChildren();
    status.textContent = "探しています…（10 秒ほどかかることがあります）";
    try {
      const answer = isTauri() ? await invoke<Answer>("dance_find", { title: song.title }) : SAMPLE;
      show(answer);
      status.textContent = answer.found.length > 0 ? `${answer.found.length} 件見つかりました` : "ニコニコ動画では見つかりませんでした";
    } catch (error) {
      console.error(error);
      status.textContent = typeof error === "string" ? error : "探せませんでした";
    } finally {
      busy = false;
      go.disabled = songs.length === 0;
    }
  });
  // 聞いた曲は、開いているあいだにも増える
  select.addEventListener("pointerenter", () => {
    if (document.activeElement !== select) void load();
  });
  return load();
}
