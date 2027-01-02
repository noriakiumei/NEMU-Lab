// アプリのアイコン（DESIGN.md の Shapes）。24x24 の線のアイコンで、線の太さは 1.8。色は文字の色（currentColor）になる。
// 絵文字や記号の文字（⚙ ➤ など）をアイコンの代わりにしない。足すときは、ここに同じ太さ・同じ大きさで足す。
// - HTML：<span class="icon" data-icon="settings" aria-hidden="true"></span> と書くと、hydrateIcons() が絵を入れる
// - TypeScript：icon("settings") で <span class="icon"> を作る

/** 中身は <svg viewBox="0 0 24 24"> の中に入れる要素。fill のあるものだけ fill を書く */
const ICONS = {
  back: '<path d="M19 12H5m6.5-6.5L5 12l6.5 6.5"/>',
  close: '<path d="M6.5 6.5l11 11m0-11-11 11"/>',
  send: '<path d="M12 19V5.5m-6 6 6-6 6 6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" stroke="none"/>',
  home: '<path d="M4 11.2 12 4.5l8 6.7M6.5 9.6V19h4.2v-5h2.6v5h4.2V9.6"/>',
  chat: '<path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-8l-4.5 3.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5Z"/>',
  settings:
    '<path d="M9.93 5.31 10.44 2.93h3.12l.51 2.38 1.2.5 2.04-1.32 2.2 2.2-1.32 2.04.5 1.2 2.38.51v3.12l-2.38.51-.5 1.2 1.32 2.04-2.2 2.2-2.04-1.32-1.2.5-.51 2.38h-3.12l-.51-2.38-1.2-.5-2.04 1.32-2.2-2.2 1.32-2.04-.5-1.2-2.38-.51v-3.12l2.38-.51.5-1.2-1.32-2.04 2.2-2.2 2.04 1.32Z"/><circle cx="12" cy="12" r="3"/>',
  chevron: '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  trash: '<path d="M5 7.5h14M10 7.5V5h4v2.5M7 7.5l.9 11.5h8.2L17 7.5M10.2 11v5m3.6-5v5"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>',
  file: '<path d="M13.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8.5Zm0 0v5h5"/>',
  clip: '<path d="m19 11.5-7.2 7.2a4.4 4.4 0 0 1-6.2-6.2l7.6-7.6a2.9 2.9 0 0 1 4.1 4.1l-7.5 7.5a1.4 1.4 0 0 1-2-2l6.8-6.8"/>',
  desktop: '<rect x="3.5" y="5" width="17" height="11.5" rx="2"/><path d="M9 20h6m-3-3.5V20"/>',
  camera: '<path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.5-2h5l1.5 2h2a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="12.5" r="3.5"/>',
  look: '<path d="M11 4c.9 4.6 2.9 6.6 7.5 7.5-4.6.9-6.6 2.9-7.5 7.5-.9-4.6-2.9-6.6-7.5-7.5C8.1 10.6 10.1 8.6 11 4Z"/><path d="M18.5 3.5v3m-1.5-1.5h3"/>',
  brain:
    '<rect x="7" y="7" width="10" height="10" rx="2"/><rect x="10.2" y="10.2" width="3.6" height="3.6" rx=".8"/><path d="M9.5 4v3m5-3v3m-5 10v3m5-3v3M4 9.5h3m-3 5h3m10-5h3m-3 5h3"/>',
  memory: '<path d="M6 4.5h11.5a1 1 0 0 1 1 1v14H7.5A1.5 1.5 0 0 1 6 18Zm0 13.5a1.5 1.5 0 0 1 1.5-1.5h11M9.5 8.5h5.5"/>',
  hand: '<path d="m6 4.5 12.5 6.8-5.4 1.5 3.1 5.5-2.3 1.3-3.1-5.5-3.8 4Z"/>',
  bell: '<path d="M6.5 16V11a5.5 5.5 0 0 1 11 0v5l1.5 1.8h-14Z"/><path d="M10.2 20.5h3.6"/>',
  routine: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  voice: '<path d="M4.5 9.5v5h3.2l4.3 3.8V5.7L7.7 9.5Zm11 -.5a4.2 4.2 0 0 1 0 6m2.5-8.5a7.8 7.8 0 0 1 0 11"/>',
  cue: '<rect x="9.5" y="3.5" width="5" height="10" rx="2.5"/><path d="M6.5 11.5a5.5 5.5 0 0 0 11 0M12 17v3.5M9 20.5h6"/>',
  debug: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="m7.5 9.5 3 2.5-3 2.5m5 .5h4"/>',
  sun: '<circle cx="12" cy="12" r="3.5"/><path d="M18.3 12h2.3m-4.15 4.45 1.63 1.63M12 18.3v2.3m-4.45-4.15-1.63 1.63M5.7 12H3.4m4.15-4.45L5.92 5.92M12 5.7V3.4m4.45 4.15 1.63-1.63"/>',
  moon: '<path d="M19.5 14.2A7.8 7.8 0 0 1 9.8 4.5a7.8 7.8 0 1 0 9.7 9.7Z"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 17.5 5-5 3.5 3.5 2.5-2.5 4 4"/>',
  cloud: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96A6 6 0 0 1 17.9 8.6 5 5 0 0 1 17 18.5Z"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m15.5 15.5 4.5 4.5"/>',
  next: '<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>',
  previous: '<path d="M14.5 6.5 9 12l5.5 5.5"/>',
  expand: '<path d="M14 5h5v5m0-5-5.5 5.5M10 19H5v-5m0 5 5.5-5.5"/>',
  again: '<path d="M5 11a7 7 0 0 1 12.3-3.6L19 9.5m0-4.5v4.5h-4.5M19 13a7 7 0 0 1-12.3 3.6L5 14.5m0 4.5v-4.5h4.5"/>',
} as const;

export type IconName = keyof typeof ICONS;

function svg(name: IconName) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}

/** アイコンの入った <span class="icon"> を作る */
export function icon(name: IconName): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "icon";
  span.dataset.icon = name;
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = svg(name);
  return span;
}

/** HTML に書いた <span data-icon="…"> に絵を入れる。画面を開いたときに 1 回呼ぶ */
export function hydrateIcons(root: ParentNode = document) {
  for (const span of root.querySelectorAll<HTMLElement>("[data-icon]")) {
    const name = span.dataset.icon as IconName;
    if (!(name in ICONS)) {
      console.error(`アイコン ${name} が app/src/icons.ts にない`);
      continue;
    }
    span.classList.add("icon");
    span.setAttribute("aria-hidden", "true");
    span.innerHTML = svg(name);
  }
}
