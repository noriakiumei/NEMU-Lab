import type { CharacterDef, IdleAct } from "./character";
import type { AgentState, BodyCommand } from "./messages";
import { toggleDummyWindows } from "./dummy-windows";
import type { Stage } from "./stage";

/**
 * 動きを1つずつ出すデモの入口（ブラウザで開いたとき：npm run dev）。
 * ボタンかキー（W：歩く、J：ジャンプ、C：しゃがむ、N：はねる、P：クリック、U：背伸びジャンプで押す、L：大ジャンプで押す、Z：しゃがんで押す、X：腹ばいで押す、V：飛び降りて押す、B：つかまれる、R：回される、D：撫でられる、0：曲に乗る、9：ゆっくりの曲で曲に乗る、E：登場、Q：退場、S：スクロール、T：タイピング、O：透明なパネルを押す、F：マウスを追いかける、M：カーソルになる、K：状態を順に出す）で、バックエンドと同じ指示を体に送る。
 * ふちに腰かける・立つは「,」のキーかボタン。ダミーのウィンドウ（腰かけるふち）は「/」のキーかボタンで出す・しまう。
 * ani_ポケットにしまう は「.」、ani_たたんでしまう は「;」のキーかボタンで仮のウィンドウを出し、その × で閉じると見られる。
 * 影は H のキーかボタンでつける・消す。動きの名前の札は Y のキーかボタンで出す・消す。
 * 待機の動きは、I のキーかボタンで待ち時間を次の段階まで飛ばす。動きごとのボタンで、その動きを今すぐ見せる。
 * キャラは、数字のキー（1：NEMU.、2：仮の体、3：スライム。並びは characters/index.ts の一覧）かボタンで替える。
 * Tauri のアプリでは、ウィンドウがキーもクリックも受け取らないので、タスクトレイのメニュー「動きを見る」から出す（src-tauri/src/tray.rs）
 */
export function setupMotionDemo(
  el: HTMLElement,
  send: (command: BodyCommand) => void,
  nemuX: () => number,
  shadowOn: () => boolean,
  stage: Stage,
  characters: CharacterDef[],
) {
  let scrollDown = false;
  let panelOn = false;
  /** マウスとのかかわり方。同じボタンをもう一度押すとやめる */
  let follow: "chase" | "become" | "off" = "off";
  const words = ["明日の天気", "NEMU.", "おいしいプリン 近く"];
  let word = 0;
  const states: AgentState[] = ["thinking", "working", "waiting", "done", "trouble", "idle"];
  let state = 0;
  const taskSteps = [
    "AI に任せた作業：明日の天気を調べて、いちばん上に出た天気予報のサイトを開いて",
    "Chrome で、明日の天気を検索してる",
    "天気のサイトで、明日の天気を探してる",
    null,
  ];
  let taskStep = 0;
  const motions: { key: string; label: string; command: () => BodyCommand }[] = [
    {
      key: "w",
      label: "歩く",
      // 画面の右半分にいれば左へ、左半分にいれば右へ
      command: () => {
        const x = nemuX() > stage.width / 2 ? stage.width * 0.3 : stage.width - 200;
        return { type: "walkTo", x, y: 0 };
      },
    },
    { key: "j", label: "ジャンプ", command: () => ({ type: "jump" }) },
    { key: "c", label: "しゃがむ", command: () => ({ type: "crouch" }) },
    { key: "p", label: "クリック", command: () => ({ type: "tap" }) },
    // 裏操作モードのパネル（#187）。もう一度押すとしまう
    { key: "o", label: "パネル", command: () => ({ type: "panel", on: (panelOn = !panelOn) }) },
    // デバッグ用の画面の「クリックを試す」と同じ。画面を押すと、NEMU. がそこまで行って押す（右クリックで終わる）
    { key: "d", label: "クリックを試す", command: () => ({ type: "pickPoint", on: true }) },
    // 画面のまん中の、いま立っているところから手が届かない高さを、跳んで押す（タスクトレイのメニューと同じ見本）
    { key: "u", label: "背伸びジャンプで押す", command: () => ({ type: "pressSample", style: "stretch" }) },
    { key: "l", label: "大ジャンプで押す", command: () => ({ type: "pressSample", style: "leap" }) },
    // いま立っているところの横の、低いところを押す（タスクトレイのメニューと同じ見本）
    { key: "z", label: "しゃがんで押す", command: () => ({ type: "pressLowSample", how: "squat" }) },
    { key: "x", label: "腹ばいで押す", command: () => ({ type: "pressLowSample", how: "prone" }) },
    { key: "v", label: "飛び降りて押す", command: () => ({ type: "pressLowSample", how: "drop" }) },
    // ふだんは決まった場面でしか出ない動きの見本（設定の画面・タスクトレイと同じ）
    { key: "n", label: "はねる", command: () => ({ type: "sample", motion: "hop" }) },
    { key: "b", label: "つかまれる", command: () => ({ type: "sample", motion: "grab" }) },
    { key: "r", label: "回される", command: () => ({ type: "sample", motion: "spin" }) },
    { key: "d", label: "撫でられる", command: () => ({ type: "sample", motion: "pat" }) },
    { key: "0", label: "曲に乗る", command: () => ({ type: "sample", motion: "groove" }) },
    { key: "9", label: "曲に乗る（ゆっくり）", command: () => ({ type: "sample", motion: "grooveSlow" }) },
    { key: "e", label: "登場", command: () => ({ type: "sample", motion: "enter" }) },
    { key: "q", label: "退場", command: () => ({ type: "sample", motion: "exit" }) },
    {
      key: "s",
      label: "スクロール",
      // 押すたびに下・上を交互に
      command: () => ({ type: "scroll", direction: (scrollDown = !scrollDown) ? "down" : "up" }),
    },
    {
      key: "f",
      label: "追いかける",
      command: () => ({ type: "followCursor", mode: (follow = follow === "chase" ? "off" : "chase") }),
    },
    {
      key: "m",
      label: "カーソルになる",
      command: () => ({ type: "followCursor", mode: (follow = follow === "become" ? "off" : "become") }),
    },
    { key: "t", label: "タイピング", command: () => ({ type: "typeText", text: words[word++ % words.length] }) },
    { key: "i", label: "待機を進める", command: () => ({ type: "idle" }) },
    { key: "h", label: "影", command: () => ({ type: "setShadow", on: !shadowOn() }) },
    { key: "y", label: "動きの名前", command: () => ({ type: "motionLabel" }) },
    // 状態（#163）：押すたびに 考え中 → 作業中 → 確認待ち → できた → 困った → なし の順に
    {
      key: "k",
      label: "状態",
      command: () => ({ type: "status", state: states[state++ % states.length] }),
    },
    // AI に任せた作業のそばの札（#434）：押すたびに、いまやっていることが進み、最後に消える。「止める」を押しても消える
    {
      key: "[",
      label: "作業の札",
      command: () => ({ type: "task", doing: taskSteps[taskStep++ % taskSteps.length] }),
    },
    // ふちに腰かける・立つ（sit）。ダミーのウィンドウを出してから、NEMU. をつかんでふちの近くで離しても座る
    { key: ",", label: "座る・立つ", command: () => ({ type: "sit" }) },
    ...characters.map((c, i) => ({
      key: String(i + 1),
      label: c.name,
      command: (): BodyCommand => ({ type: "setCharacter", character: c.id }),
    })),
  ];

  for (const m of motions) {
    const button = document.createElement("button");
    button.textContent = `${m.label}（${m.key.toUpperCase()}）`;
    button.addEventListener("click", () => send(m.command()));
    el.append(button);
  }
  const headBump = document.createElement("button");
  headBump.textContent = "画面上端に頭をぶつける";
  headBump.addEventListener("click", () => send({ type: "sample", motion: "headBump" }));
  el.append(headBump);

  // ani_ポケットにしまう：仮のウィンドウを出し、その × を押すと、NEMU. がしまう（Tauri のアプリでは、AI に任せた作業のあいだにふだんの Chrome を閉じると出る）
  const pocket = document.createElement("button");
  pocket.textContent = "ポケットにしまう（.）";
  pocket.addEventListener("click", () => openFakeTab(send, nemuX, stage, "pop"));
  el.append(pocket);
  const fold = document.createElement("button");
  fold.textContent = "たたんでしまう（;）";
  fold.addEventListener("click", () => openFakeTab(send, nemuX, stage, "fold"));
  el.append(fold);
  // openTab（#344。名前はまだない）：NEMU. のいないほうの上に、新しいタブを投げて開く（Tauri のアプリでは、AI がタブを開くときに出る）
  const openTab = document.createElement("button");
  openTab.textContent = "openTab（タブを開く）";
  openTab.addEventListener("click", () => {
    document.querySelector(".fake-tab")?.remove();
    send({ type: "openTab", ...fakeTabSpot(nemuX, stage), title: FAKE_TITLES[fakeTitle++ % FAKE_TITLES.length] });
  });
  el.append(openTab);
  // ダミーのウィンドウ（腰かけるふちを確かめる）。体への指示ではないので、ここで出し入れする
  const dummy = document.createElement("button");
  dummy.textContent = "ダミーのウィンドウ（/）";
  dummy.addEventListener("click", () => toggleDummyWindows());
  el.append(dummy);
  // 待機の動きを1つずつ見せる
  for (const [act, label] of IDLE_LABELS) {
    const button = document.createElement("button");
    button.textContent = `待機：${label}`;
    button.addEventListener("click", () => send({ type: "idle", act }));
    el.append(button);
  }
  window.addEventListener("keydown", (e) => {
    if (e.key === "/" && !e.repeat) toggleDummyWindows();
    if (e.key === "." && !e.repeat) openFakeTab(send, nemuX, stage, "pop");
    if (e.key === ";" && !e.repeat) openFakeTab(send, nemuX, stage, "fold");
    const m = motions.find((m) => m.key === e.key.toLowerCase());
    if (m && !e.repeat) send(m.command());
  });
}

/** 仮のウィンドウの名前（出すたびに替える） */
const FAKE_TITLES = ["明日の天気", "おいしいプリン 近く", "NEMU. のヘルプ"];
let fakeTitle = 0;

/** 仮のウィンドウを出す場所（真ん中）と大きさ。NEMU. のいないほうの上 */
function fakeTabSpot(nemuX: () => number, stage: Stage) {
  const width = Math.min(460, stage.width * 0.4);
  const height = width * 0.65;
  const x = nemuX() > stage.width / 2 ? nemuX() - width * 1.1 : nemuX() + width * 1.1;
  const y = Math.max(height / 2 + 20, stage.floorY - height * 1.4);
  return { x, y, width, height };
}

/**
 * ani_ポケットにしまう（style が pop）・ani_たたんでしまう（fold）を試す仮のウィンドウを、NEMU. のいないほうの上に出す。
 * × を押すと閉じて、NEMU. がしまう
 */
function openFakeTab(send: (command: BodyCommand) => void, nemuX: () => number, stage: Stage, style: "pop" | "fold") {
  document.querySelector(".fake-tab")?.remove();
  const title = FAKE_TITLES[fakeTitle++ % FAKE_TITLES.length];
  const { x, y, width, height } = fakeTabSpot(nemuX, stage);
  const win = document.createElement("div");
  win.className = "fake-tab";
  win.style.left = `${x - width / 2}px`;
  win.style.top = `${y - height / 2}px`;
  win.style.width = `${width}px`;
  win.style.height = `${height}px`;
  const bar = document.createElement("div");
  bar.className = "fake-tab__bar";
  const name = document.createElement("b");
  name.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "×";
  close.setAttribute("aria-label", "閉じる");
  bar.append(name, close);
  win.append(bar);
  document.body.append(win);
  close.addEventListener("click", () => {
    win.remove();
    send({ type: "pocket", x, y, width, height, title, style });
  });
}

/** 待機の動きの、ボタンに出す名前 */
const IDLE_LABELS: [IdleAct, string][] = [
  ["look", "きょろきょろ"],
  ["shift", "体重移動"],
  ["yawn", "あくび"],
  ["stretch", "のび"],
  ["neck", "首回し"],
  ["toeTap", "つま先トントン"],
  ["scratch", "頭かき"],
  ["phone", "スマホ"],
  ["doze", "居眠り"],
  ["startle", "はっと気づく"],
  ["swing", "足ぶらぶら（座る）"],
  ["sitSwingBack", "後ろに手をついてぶらぶら"],
  ["claspBehind", "手を後ろで組んで立つ"],
  ["gazeUp", "ぼんやり見上げる"],
  ["peekDown", "かがんでのぞきこむ"],
  ["lookUpHigh", "上を見上げる"],
  ["crossLookUp", "腕を組んで見上げる"],
];
