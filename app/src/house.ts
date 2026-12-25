// ---- 箱庭：ネムとネルカの家（#383、親 #337） ----
// 2LDK のマンションの 1 戸を、アイソメトリックのイラストで見せる。左奥がネムの部屋、右奥がネルカの部屋、手前が LDK と玄関、左がベランダ。
// 家の絵（昼・夜）は GPT Image、キャラの歩きのコマと手前の壁・家具のマスクは Nano Banana 3 で作った（public/house/、作り方は docs/house-art.md）。
// 座る・寝るところは、家の絵のその場所に Nano Banana 3 でキャラを椅子・布団ごと描き込んだ部分（scene）を重ねる。
// 歩いているキャラは、夜は昼と夜の家の絵の明るさの比（lightmap）を掛けて暗くし、足もとに影を置く。
// ネムとネルカは、バックエンドの生活シミュレーション（src-tauri/src/life/）の `life_now` と "life" のイベントに合わせて、
// 家の中の場所へ歩いていく。学校・お出かけのあいだは玄関から出ていく。昼と夜の絵は PC の時計で切り替える（夕方は混ぜる）。
import { SMOOTHNESS, smoothness } from "./smoothness";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Effects, type EffectKind } from "./effects";
import { createHouseCamera } from "./house-camera";
import { icon } from "./icons";
import { improved, watchImprovements } from "./improvements";
import { daylight, glow, setThemeHour } from "./theme";

/** ネムがしていること（src-tauri/src/life/sim.rs の Act と同じ名前） */
export type Act = "sleep" | "shorts" | "gacha" | "fight" | "dev" | "anime" | "eat" | "laze" | "outing";
/** `life_now` の返り値（src-tauri/src/life/sim.rs の View） */
export type LifeView = {
  act: Act;
  label: string;
  /** 寝てる・家にいる・学校・出かけてる */
  nelka: string;
  since: string;
  until: string;
  waiting: string | null;
};

// ---- 絵のデータ（public/house/house.json） ----
type Rect = { x: number; y: number; w: number; h: number };
type AtlasPart = Rect & { ax: number; ay: number };
type FrontPart = AtlasPart & { id: string; baseY: number };
/** 座る・寝るところ。baseY はこれより手前に描く家具のかたまりの y（0 ならキャラの足もとの y）。
 *  frames は動きのコマ：元の絵との差分だけを切り抜いたもので、元の絵の上に重ねる */
type Scene = AtlasPart & { baseY: number; frames: AtlasPart[] };
type HouseData = {
  /** 家の絵の大きさ。座標はすべてこの大きさの px で書く */
  size: [number, number];
  /** 絵（house-*.webp と各アトラス）が、座標の何倍の画素で描いてあるか。ないときは 1 */
  res?: number;
  front: FrontPart[];
  /** 歩きのコマと、つままれた絵（pinch-0・pinch-1）。つままれた絵は、つまむ点（コマの中の px・py）を持つ */
  sprites: Record<Who, Record<string, Rect & { px?: number; py?: number }>>;
  scenes: Record<string, Scene>;
};
export type Who = "nemu" | "nelka";

// ---- キャラが行く場所。x・y は家の絵（1536x1024）の中の、足もと（座る・寝るときは体の下）の点 ----
type Spot = { x: number; y: number; frame: string; flip?: boolean; node: string; room: string };
const SPOTS = {
  nemuDesk: { x: 398, y: 428, frame: "desk", node: "nemuRoom", room: "nemu" },
  nemuBed: { x: 690, y: 382, frame: "sleep", node: "nemuRoom", room: "nemu" },
  nemuBedPhone: { x: 700, y: 378, frame: "phone", node: "nemuRoom", room: "nemu" },
  nemuBeanbag: { x: 515, y: 404, frame: "beanbag", node: "nemuRoom", room: "nemu" },
  sofa: { x: 565, y: 832, frame: "sofa", node: "ldk", room: "ldk" },
  diningNemu: { x: 722, y: 708, frame: "eat", node: "ldk", room: "ldk" },
  diningNelka: { x: 872, y: 662, frame: "eat", node: "kitchen", room: "ldk" },
  kitchen: { x: 908, y: 612, frame: "cook", node: "kitchen", room: "ldk" },
  nelkaDesk: { x: 962, y: 392, frame: "desk", node: "nelkaRoom", room: "nelka" },
  nelkaBed: { x: 1240, y: 388, frame: "sleep", node: "nelkaRoom", room: "nelka" },
  door: { x: 1420, y: 735, frame: "walk-fr-0", node: "entrance", room: "entrance" },
} satisfies Record<string, Spot>;

/** 歩ける床の点と、そのあいだの通り道（家の絵を見て置いた） */
const NODES: Record<string, [number, number]> = {
  nemuRoom: [520, 458],
  nemuDoor: [642, 528],
  ldk: [640, 722],
  kitchen: [880, 548],
  nelkaDoor: [1062, 502],
  nelkaRoom: [1050, 410],
  hall: [1192, 652],
  entrance: [1330, 732],
};
const EDGES: [string, string][] = [
  ["nemuRoom", "nemuDoor"],
  ["nemuDoor", "ldk"],
  ["nemuDoor", "kitchen"],
  ["ldk", "kitchen"],
  ["kitchen", "nelkaDoor"],
  ["nelkaDoor", "nelkaRoom"],
  ["nelkaDoor", "hall"],
  ["hall", "entrance"],
];

/** 点から点への通り道（幅優先でいちばん少ない点を通る） */
function nodePath(from: string, to: string): string[] {
  const prev = new Map<string, string | null>([[from, null]]);
  const queue = [from];
  while (queue.length) {
    const here = queue.shift()!;
    if (here === to) break;
    for (const [a, b] of EDGES) {
      const next = a === here ? b : b === here ? a : null;
      if (next && !prev.has(next)) {
        prev.set(next, here);
        queue.push(next);
      }
    }
  }
  const path: string[] = [];
  for (let at: string | null | undefined = to; at; at = prev.get(at)) path.unshift(at);
  return path;
}

/** ネムの行動 → 家の中の場所。null は家にいない */
function nemuSpot(act: Act): Spot | null {
  switch (act) {
    case "sleep":
      return SPOTS.nemuBed;
    case "shorts":
      return SPOTS.nemuBedPhone;
    case "gacha":
    case "fight":
    case "dev":
      return SPOTS.nemuDesk;
    case "anime":
      return SPOTS.sofa;
    case "eat":
      return SPOTS.diningNemu;
    case "laze":
      return SPOTS.nemuBeanbag;
    case "outing":
      return null;
  }
}

/** ネルカのいるところ → 家の中の場所。ネムがごはんなら向かいに座る。夕方は台所に立つ（家事をこなす兄） */
function nelkaSpot(view: LifeView, hour: number): Spot | null {
  if (view.act === "outing") return null;
  switch (view.nelka) {
    case "寝てる":
      return SPOTS.nelkaBed;
    case "学校":
    case "出かけてる":
      return null;
  }
  if (view.act === "eat") return SPOTS.diningNelka;
  if (hour >= 17.5 && hour < 19) return SPOTS.kitchen;
  return SPOTS.nelkaDesk;
}

const NELKA_LABELS = new Map<Spot | null, string>([
  [SPOTS.kitchen, "ごはんを作ってる"],
  [SPOTS.nelkaDesk, "勉強してる"],
  [SPOTS.diningNelka, "ごはんを食べてる"],
]);

// 時刻の明るさ（daylight）と空の色は theme.ts。ウィンドウの背景とシートの明るさも、同じ時刻で決まる
type Rgb = [number, number, number];
const mix = (a: Rgb, b: Rgb, t: number): Rgb => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t) as Rgb;
const css = (c: Rgb) => `rgb(${c.map(Math.round).join(",")})`;

// ---- 歩かせる ----
type Walker = {
  who: Who;
  name: string;
  x: number;
  y: number;
  visible: boolean;
  spot: Spot | null;
  /** 残りの通り道 */
  path: [number, number][];
  arrive: Spot | null;
  leaving: boolean;
  t: number;
  /** 歩いている向き（コマと左右の反転を決める） */
  dir: { back: boolean; flip: boolean };
  tag: HTMLElement;
  label: string;
  /** 頭の上のエフェクト（漫符）と、次にひとりでに出すまでの秒 */
  fx: Effects;
  nextFx: number;
};
const SPEED = 170; // 家の絵の px / 秒
/** これだけ動かしたらドラッグ（それより小さければクリック）。CSS ピクセル */
const DRAG_START = 6;
/** つままれて揺れる振り子：重さ（px/秒²）、つまんだところから重心までの長さ、揺れのおさまりやすさ、いちばん大きく振れる角度、じたばたし始める回る速さ */
const SWING_GRAVITY = 2200;
const SWING_LENGTH = 90;
const SWING_DAMP = 1.8;
const SWING_MAX = 1.1;
const FLAIL_SPIN = 5;
/** 家の絵の不透明度（0〜255）がこれより低いところを空とみなす（ふちの半透明は家に入れる） */
const SKY_ALPHA = 32;
/** 宙につまみ上げたときは、まわりが暗くてもこれより暗くしない（夜でも見えるように） */
const HELD_LIGHT = 0.6;
/**
 * ネルカが机で勉強しているあいだ、暗い時間は机の電気をつける（家の絵の px）。
 * 描いた絵（夜の家とネルカ）の色に電球の色を掛けて、明るさの分だけ足す。明るさは電気からはなれるほど弱く、
 * 部屋のかたち（room、ふちはぼかす）の外には足さない。peak + base が 2 まで（2 回分を 1 回で足すため）
 */
const DESK_LAMP = {
  x: 905,
  y: 250,
  /** 光が届くはんい。縦は stretch 倍に縮める（見下ろしの床に合わせて楕円にする） */
  r: 380,
  stretch: 1.25,
  peak: 1.5,
  base: 0.22,
  /** 電球の位置と、まわりのにじみの大きさ */
  bulb: [888, 226, 26] as const,
  color: [255, 199, 133] as const,
  room: [
    [815, 40],
    [1256, 40],
    [1380, 245],
    [1380, 405],
    [1110, 440],
    [965, 450],
    [905, 405],
    [860, 360],
    [835, 230],
  ] as const,
  feather: 8,
  /** 座っているネルカの顔のまわりは、もう少し明るく（顔の位置と、明るくする広さ・強さ） */
  face: { x: 950, y: 236, r: 46, gain: 0.85 },
};

function placeAt(w: Walker, spot: Spot) {
  w.visible = true;
  w.x = spot.x;
  w.y = spot.y;
  w.spot = spot;
}

/** いる場所から、つながっている点を通って行き先まで */
function route(w: Walker, spot: Spot) {
  const from = w.spot?.node ?? "entrance";
  const nodes = nodePath(from, spot.node).map((n) => NODES[n]);
  return [...nodes, [spot.x, spot.y] as [number, number]];
}

function goTo(w: Walker, spot: Spot | null) {
  if (spot && w.spot === spot) {
    if (!w.path.length) placeAt(w, spot);
    return;
  }
  if (!spot) {
    if (!w.visible) return;
    w.path = route(w, SPOTS.door);
    w.arrive = null;
    w.leaving = true;
    w.spot = null;
    return;
  }
  if (!w.visible) {
    // 玄関から帰ってくる
    placeAt(w, SPOTS.door);
  }
  w.path = route(w, spot);
  w.arrive = spot;
  w.leaving = false;
  w.spot = spot;
}

function stepWalker(w: Walker, dt: number) {
  w.t += dt;
  if (!w.path.length) return;
  const [tx, ty] = w.path[0];
  const dx = tx - w.x;
  const dy = ty - w.y;
  const dist = Math.hypot(dx, dy);
  const step = SPEED * dt;
  if (dist > 1) w.dir = { back: dy < 0, flip: dy < 0 ? dx > 0 : dx < 0 };
  if (dist <= step) {
    w.x = tx;
    w.y = ty;
    w.path.shift();
    if (!w.path.length) {
      if (w.leaving) w.visible = false;
      else if (w.arrive) placeAt(w, w.arrive);
    }
  } else {
    w.x += (dx / dist) * step;
    w.y += (dy / dist) * step;
  }
}

/** いま描くコマの名前と、左右を反転するか */
/** 座る・寝るところのコマの速さ（1 秒あたり）。寝ているときはゆっくり、手を動かすところは速め */
const SCENE_FPS: Record<string, number> = { sleep: 0.6, eat: 2.5, cook: 3, desk: 4, phone: 3, beanbag: 1.5, sofa: 1.5 };

/** いま出すコマ（0 は元の絵）。0→1→…→n→…→1 と往復させ、場所ごとに始まりをずらす */
function sceneFrame(name: string, n: number, sec: number): number {
  if (n === 0) return 0;
  const fps = SCENE_FPS[name.split("-")[1]] ?? 2;
  let seed = 0;
  for (const c of name) seed = (seed * 31 + c.charCodeAt(0)) % 997;
  const cycle = 2 * n;
  const i = Math.floor(sec * fps + seed) % cycle;
  return i <= n ? i : cycle - i;
}

function frameOf(w: Walker): { frame: string; flip: boolean } {
  if (w.path.length) {
    const k = Math.floor(w.t * 7) % 4;
    return { frame: `${w.dir.back ? "walk-bl" : "walk-fr"}-${k}`, flip: w.dir.flip };
  }
  return { frame: w.spot?.frame ?? "walk-fr-0", flip: w.spot?.flip ?? false };
}

// ---- ブラウザだけで開いたとき（npm run dev）のダミーの状態 ----
const MOCK_LABELS: Record<Act, string> = {
  sleep: "寝てる",
  shorts: "ショートを見てる",
  gacha: "ガチャを回してる",
  fight: "X でレスバしてる",
  dev: "個人開発してる",
  anime: "ソファでアニメを見てる",
  eat: "ごはんを食べてる",
  laze: "ゴロゴロしてる",
  outing: "ネルカと出かけてる",
};
function mockView(act: Act, nelka: string): LifeView {
  const now = new Date();
  const later = new Date(now.getTime() + 45 * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return { act, label: MOCK_LABELS[act], nelka: act === "outing" ? "出かけてる" : nelka, since: iso(now), until: iso(later), waiting: null };
}

const hhmm = (iso: string) => iso.slice(11, 16).replace(/^0/, "");

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`${src} を読めない`));
    image.src = src;
  });
}

// ---- 画面に置く ----
export type HouseOptions = {
  chatPlaceButton: HTMLButtonElement;
  /** チャットの「呼び出す・部屋に戻す」の相手（いま開いている部屋の相手）。null なら、出ているほう（いなければネム） */
  chatPlaceWho: () => Who | null;
  /** ネムを押したとき（チャットの入力欄へ） */
  onNemuClick: () => void;
};

/** ネムとネルカがいるところ（place.rs）：家か、デスクトップか */
type Place = "room" | "desktop";
const NAMES: Record<Who, string> = { nemu: "ネム", nelka: "ネルカ" };

/** していることごとに、ときどき出すエフェクト（同じ重みで選ぶ。2 回書けば 2 倍出やすい） */
const FX_BY_SCENE: Record<string, EffectKind[]> = {
  "nemu-desk": ["burst", "sweat", "exclaim", "sweat", "note"],
  "nemu-gacha": ["gloom", "gloom", "gloom", "sparkle", "shock"],
  "nemu-fight": ["anger", "anger", "sweat", "exclaim"],
  "nemu-phone": ["burst", "burst", "note", "heart"],
  "nemu-sofa": ["heart", "sparkle", "burst", "shock"],
  "nemu-eat": ["heart", "note", "sparkle"],
  "nemu-beanbag": ["note", "zzz", "heart"],
  "nemu-sleep": ["zzz"],
  "nelka-desk": ["question", "burst", "sweat", "note"],
  "nelka-cook": ["note", "sparkle", "note"],
  "nelka-eat": ["heart", "note", "sweat"],
  "nelka-sleep": ["zzz"],
};
/** 頭の半径（家の絵の px） */
const HEAD_R = 24;
/** エフェクトの大きさ（頭の半径の何倍で描くか）。家全体を見ているときに小さすぎないように */
const FX_SCALE = 1.5;

export type House = {
  /** 家のネム・ネルカの頭の上にエフェクトを出す */
  play: (who: Who, kind: EffectKind) => void;
};

export async function setupHouse(container: HTMLElement, options: HouseOptions): Promise<House> {
  const desktop = isTauri();
  const canvas = container.querySelector<HTMLCanvasElement>(".house-canvas")!;
  const tags = container.querySelector<HTMLElement>(".house-tags")!;
  const status = container.querySelector<HTMLElement>(".house-status")!;
  const g = canvas.getContext("2d")!;

  const base = "house/";
  const [data, dayImg, nightImg, frontDay, frontNight, nemuImg, nelkaImg, sceneDay, sceneNight, lightImg] = await Promise.all([
    fetch(base + "house.json").then((r) => r.json() as Promise<HouseData>),
    loadImage(base + "house-day.webp"),
    loadImage(base + "house-night.webp"),
    loadImage(base + "front-day.webp"),
    loadImage(base + "front-night.webp"),
    loadImage(base + "nemu.webp"),
    loadImage(base + "nelka.webp"),
    loadImage(base + "scene-day.webp"),
    loadImage(base + "scene-night.webp"),
    loadImage(base + "lightmap.webp"),
  ]);
  const [W, H] = data.size;
  /** 絵の画素 ÷ 座標。アトラスから切り出すときは座標にこれを掛ける */
  const R = data.res ?? 1;
  const atlas: Record<Who, HTMLImageElement> = { nemu: nemuImg, nelka: nelkaImg };
  // 夜と昼の明るさの比（家の絵の 1/8）。歩いているキャラの色に掛ける
  const light = (() => {
    const c = document.createElement("canvas");
    c.width = lightImg.width;
    c.height = lightImg.height;
    const lg = c.getContext("2d", { willReadFrequently: true })!;
    lg.drawImage(lightImg, 0, 0);
    return { data: lg.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, k: c.width / W };
  })();
  /** 家の絵の点の、夜の明るさの比（0〜1、RGB） */
  function lightAt(x: number, y: number): Rgb {
    const ix = Math.min(light.w - 1, Math.max(0, Math.round(x * light.k)));
    const iy = Math.min(light.h - 1, Math.max(0, Math.round(y * light.k)));
    const i = (iy * light.w + ix) * 4;
    return [light.data[i] / 255, light.data[i + 1] / 255, light.data[i + 2] / 255];
  }
  // 空（家の絵の透明なところ）。ここでキャラを離すと、家の外＝デスクトップに出る。家の絵の 1/4 の大きさで持つ
  const sky = (() => {
    const c = document.createElement("canvas");
    c.width = Math.round(W / 4);
    c.height = Math.round(H / 4);
    const sg = c.getContext("2d", { willReadFrequently: true })!;
    sg.drawImage(dayImg, 0, 0, c.width, c.height);
    return { data: sg.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, k: c.width / W };
  })();
  /** 家の絵の点が空（家の外）か。絵の外（ウィンドウの余白）も空 */
  function isSky(x: number, y: number) {
    if (x < 0 || y < 0 || x >= W || y >= H) return true;
    const ix = Math.min(sky.w - 1, Math.floor(x * sky.k));
    const iy = Math.min(sky.h - 1, Math.floor(y * sky.k));
    return sky.data[(iy * sky.w + ix) * 4 + 3] < SKY_ALPHA;
  }
  const tint = document.createElement("canvas");
  const tg = tint.getContext("2d")!;

  const makeTag = (cls: string) => {
    const tag = document.createElement("div");
    tag.className = `house-tag chip ${cls}`;
    tag.hidden = true;
    tags.append(tag);
    return tag;
  };
  const makeWalker = (who: Who, name: string): Walker => ({
    who,
    name,
    x: 0,
    y: 0,
    visible: false,
    spot: null,
    path: [],
    arrive: null,
    leaving: false,
    t: who === "nelka" ? 0.3 : 0,
    dir: { back: false, flip: false },
    tag: makeTag(`is-${who}`),
    label: "",
    fx: new Effects(),
    nextFx: 3 + Math.random() * 4,
  });
  const nemu = makeWalker("nemu", "ネム");
  const nelka = makeWalker("nelka", "ネルカ");

  /** 着いて座っている・寝ているなら、描き込んだ絵の名前（2 人とも食卓なら 1 枚の both-eat） */
  function sceneName(w: Walker): string | null {
    const at = (v: Walker) => (v.visible && !v.path.length && v.spot ? `${v.who}-${v.spot.frame}` : null);
    const key = at(w);
    if (!key || !data.scenes[key]) return null;
    if (at(nemu) === "nemu-eat" && at(nelka) === "nelka-eat") return "both-eat";
    return key;
  }

  /** 頭のてっぺん（家の絵の px）。座っている・寝ているところは描き込んだ絵の上の端 */
  function headTop(w: Walker): [number, number] {
    // つままれているあいだは、つまんだ指（カーソル）を避けて少し横に
    if (held?.w === w && pinchTarget) return [held.px + HEAD_R * 1.4, held.py + HEAD_R * 0.8];
    const name = sceneName(w);
    if (name) {
      const sc = data.scenes[name];
      return [w.x, sc.y + HEAD_R * 0.6];
    }
    const f = data.sprites[w.who][frameOf(w).frame] ?? data.sprites[w.who]["walk-fr-0"];
    return [w.x, w.y - (f?.h ?? 150) + HEAD_R * 0.5];
  }

  /** ネムがいなくなった・現れたところに出す、ぽんっのけむり */
  const puffs: { x: number; y: number; fx: Effects }[] = [];
  function puffAt(w: Walker) {
    const [x, y] = headTop(w);
    const fx = new Effects();
    fx.play("puff");
    puffs.push({ x, y, fx });
  }

  /** していること（act）を、エフェクトの表の名前にする。ガチャ・レスバは机でも別にする */
  function fxKey(w: Walker): string | null {
    if (!w.visible || w.path.length || !w.spot) return null;
    if (w.who === "nemu" && view && (view.act === "gacha" || view.act === "fight")) return `nemu-${view.act}`;
    return `${w.who}-${w.spot.frame}`;
  }

  function stepFx(w: Walker, dt: number) {
    w.fx.update(dt);
    const key = fxKey(w);
    if (!key) return;
    const list = FX_BY_SCENE[key];
    if (!list) return;
    // 寝ているあいだは Zzz を出しつづける
    if (list.length === 1 && list[0] === "zzz") {
      if (!w.fx.has("zzz")) w.fx.play("zzz");
      return;
    }
    w.nextFx -= dt;
    if (w.nextFx > 0) return;
    w.nextFx = 6 + Math.random() * 8;
    w.fx.play(list[Math.floor(Math.random() * list.length)]);
  }

  /** デスクトップに出ているキャラ（place.rs）。デスクトップの体は 1 つなので、出られるのはどちらか一方だけ。null ならふたりとも家 */
  let out: Who | null = null;
  /** 家での居場所。デスクトップに出ているキャラは null（家にいない） */
  const spotFor = (w: Walker, v: LifeView): Spot | null =>
    out === w.who ? null : w === nemu ? nemuSpot(v.act) : nelkaSpot(v, hourNow());
  /** ネムをつかんで動かしているあいだ（家の絵の px のずれ） */
  /**
   * つまんでいるキャラ。頭のてっぺん（pivot）をつまみ、体はそこからぶら下がる振り子（angle：真下から右回りのラジアン）。
   * マウスを速く振ると、つまんだところの加速度で揺れる
   */
  let held: {
    w: Walker;
    moved: number;
    sx: number;
    sy: number;
    /** つまんだところ（家の絵の px）と、その速さ */
    px: number;
    py: number;
    vx: number;
    vy: number;
    angle: number;
    spin: number;
    /** じたばたを見せる残り秒 */
    flail: number;
    /** いま空（家の外）の上にいる。離すとデスクトップに出る */
    sky: boolean;
  } | null = null;

  let view: LifeView | null = null;
  let started = false;
  /** ブラウザでは、ダミーの操作で時刻を変えられる */
  let hourOverride: number | null = null;
  const hourNow = () => hourOverride ?? new Date().getHours() + new Date().getMinutes() / 60;

  function apply(next: LifeView) {
    view = next;
    const nemuTo = spotFor(nemu, next);
    const nelkaTo = spotFor(nelka, next);
    if (!started) {
      // 開いたときは、歩かずにその場所にいる
      started = true;
      for (const [w, s] of [
        [nemu, nemuTo],
        [nelka, nelkaTo],
      ] as const) {
        if (s) placeAt(w, s);
      }
    } else {
      for (const [w, s] of [
        [nemu, nemuTo],
        [nelka, nelkaTo],
      ] as const) {
        if (out === w.who) leaveHouse(w);
        else if (held?.w !== w) goTo(w, s);
      }
    }
    nemu.label = next.label;
    nelka.label = NELKA_LABELS.get(nelkaTo) ?? (out === "nelka" ? "デスクトップに出てる" : next.nelka);
    showStatus();
  }

  function showStatus() {
    if (!view) {
      status.textContent = "";
      return;
    }
    const h = hourNow();
    const parts = [`${Math.floor(h)}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`];
    if (out) parts.push(`${NAMES[out]}はデスクトップに出てる`);
    if (view.act === "outing") parts.push(`ネムとネルカはお出かけ中（${hhmm(view.until)} ごろ帰る）`);
    else if (view.nelka === "学校") parts.push("ネルカは学校");
    else if (view.nelka === "出かけてる") parts.push("ネルカは出かけてる");
    if (view.waiting) parts.push(`${view.waiting} を Uber で待ってる`);
    // 1 つずつ分けて置く。家の幅に入りきらないときは、切れ目で次の行に折り返す（右端で切れない）
    status.replaceChildren(
      ...parts.map((part) => {
        const item = document.createElement("span");
        item.textContent = part;
        return item;
      }),
    );
  }

  // ---- 表示範囲：ホイールを回した場所に寄る。引くと家全体に戻る ----
  const camera = createHouseCamera(W, H);
  let scale = 1;
  let offX = 0;
  let offY = 0;
  const toHouse = (event: { clientX: number; clientY: number }): [number, number] => {
    const rect = canvas.getBoundingClientRect();
    return [((event.clientX - rect.left) * devicePixelRatio - offX) / scale, ((event.clientY - rect.top) * devicePixelRatio - offY) / scale];
  };
  let zoomCursor: [number, number] | null = null;
  canvas.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      if (event.deltaY === 0 || activePointer !== null) return;
      const width = container.clientWidth;
      const height = container.clientHeight;
      if (!width || !height) return;
      const zoomIn = event.deltaY < 0;
      // 同じ位置で続けて回しても、拡大途中の絵を拾って寄る場所がずれないようにする。
      if (zoomIn && zoomCursor && zoomCursor[0] === event.clientX && zoomCursor[1] === event.clientY) return;
      zoomCursor = zoomIn ? [event.clientX, event.clientY] : null;
      camera.zoom(width, height, zoomIn ? toHouse(event) : null);
      canvas.classList.toggle("is-zoomed", zoomIn);
      showZoom();
    },
    { passive: false },
  );
  // 寄るボタン（改善の切り替え house-zoom）。ホイールのないタッチパッドとキーボードでも寄れるようにする
  const zoomButton = document.createElement("button");
  zoomButton.type = "button";
  zoomButton.className = "icon-button is-tonal house-zoom";
  zoomButton.append(icon("search"));
  container.append(zoomButton);
  const showZoom = () => {
    const near = canvas.classList.contains("is-zoomed");
    zoomButton.hidden = !improved("house-zoom");
    zoomButton.title = near ? "家全体を見る（矢印キーで動かす）" : "ネムに寄る";
    zoomButton.setAttribute("aria-label", near ? "家全体を見る" : "ネムに寄る");
    zoomButton.setAttribute("aria-pressed", String(near));
  };
  zoomButton.addEventListener("click", () => {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height || activePointer !== null) return;
    const near = !canvas.classList.contains("is-zoomed");
    zoomCursor = null;
    // ネムが家にいなければネルカ、どちらもいなければ家のまん中に寄る
    const who = nemu.visible ? nemu : nelka.visible ? nelka : null;
    camera.zoom(width, height, near ? (who ? [who.x, who.y - 60] : [W / 2, H / 2]) : null);
    canvas.classList.toggle("is-zoomed", near);
    showZoom();
  });
  zoomButton.addEventListener("keydown", (event) => {
    const step = 60;
    const move = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[event.key];
    if (!move || !camera.canPan || activePointer !== null) return;
    event.preventDefault();
    zoomCursor = null;
    camera.pan(move[0], move[1]);
  });
  watchImprovements(showZoom);
  /** 前に描いた絵を決めていたもの（pictureKey）。空にすると、次のフレームで必ず描く */
  let drawnKey = "";
  function frame(dt: number) {
    ({ scale, offX, offY } = camera.frame(dt, canvas, devicePixelRatio));
  }

  function resize() {
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    if (!cw || !ch) return;
    canvas.width = Math.round(cw * devicePixelRatio);
    canvas.height = Math.round(ch * devicePixelRatio);
    // 大きさを入れ直すと canvas の絵が消えるので、次のフレームで必ず描く。
    drawnKey = "";
    zoomCursor = null;
    camera.resize(cw, ch);
    frame(0);
  }
  new ResizeObserver(resize).observe(container);

  // ---- 描く ----
  /** 歩いているキャラ：足もとの影と、夜はその場所の明るさを掛けたコマ */
  function drawWalker(w: Walker, day: number) {
    const { frame: name, flip } = frameOf(w);
    const f = data.sprites[w.who][name] ?? data.sprites[w.who]["walk-fr-0"];
    if (!f) return;
    const shadow = g.createRadialGradient(w.x, w.y, 0, w.x, w.y, 28);
    shadow.addColorStop(0, "rgba(20,12,32,0.32)");
    shadow.addColorStop(1, "rgba(20,12,32,0)");
    g.save();
    g.translate(w.x, w.y);
    g.scale(1, 0.32);
    g.translate(-w.x, -w.y);
    g.fillStyle = shadow;
    g.fillRect(w.x - 28, w.y - 28, 56, 56);
    g.restore();
    const [src, sx, sy] = lit(w, f, day, w.x, w.y - f.h * 0.45);
    g.save();
    g.translate(w.x, w.y);
    if (flip) g.scale(-1, 1);
    g.drawImage(src, sx, sy, f.w * R, f.h * R, -f.w / 2, -f.h, f.w, f.h);
    g.restore();
  }

  /** つままれているキャラ：つまんだところ（頭のてっぺん）からぶら下げて、揺れの角度だけ回す。宙にいるので足もとの影はなし */
  function drawHeld(w: Walker, h: NonNullable<typeof held>, day: number) {
    const f = pinchFrame(w, h);
    if (!f) return;
    const [src, sx, sy] = lit(w, f, day, w.x, w.y, HELD_LIGHT);
    g.save();
    g.translate(h.px, h.py);
    g.rotate(-h.angle);
    g.drawImage(src, sx, sy, f.w * R, f.h * R, -(f.px ?? f.w / 2), -(f.py ?? f.h * 0.04), f.w, f.h);
    g.restore();
  }

  /** コマに、その場所の明るさを掛けたもの（昼はアトラスのまま）。返す切り出し位置は絵の画素（座標の R 倍） */
  function lit(w: Walker, f: Rect, day: number, lx: number, ly: number, floor = 0): [CanvasImageSource, number, number] {
    let src: CanvasImageSource = atlas[w.who];
    let [sx, sy] = [f.x * R, f.y * R];
    if (day < 1) {
      // その場所の明るさを、昼の 1 から夜の比へ混ぜて掛ける（multiply のあと、コマの形で切り抜く）
      const c = mix([1, 1, 1], lightAt(lx, ly), 1 - day).map((v) => Math.max(floor, v) * 255) as Rgb;
      const [fw, fh] = [f.w * R, f.h * R];
      if (tint.width < fw || tint.height < fh) {
        tint.width = Math.max(tint.width, fw);
        tint.height = Math.max(tint.height, fh);
      }
      tg.clearRect(0, 0, tint.width, tint.height);
      tg.globalCompositeOperation = "source-over";
      tg.drawImage(atlas[w.who], f.x * R, f.y * R, fw, fh, 0, 0, fw, fh);
      tg.globalCompositeOperation = "multiply";
      tg.fillStyle = css(c);
      tg.fillRect(0, 0, fw, fh);
      tg.globalCompositeOperation = "destination-in";
      tg.drawImage(atlas[w.who], f.x * R, f.y * R, fw, fh, 0, 0, fw, fh);
      tg.globalCompositeOperation = "source-over";
      src = tint;
      [sx, sy] = [0, 0];
    }
    return [src, sx, sy];
  }

  // 朝夕は各パーツの合成結果を再利用する。家具・場面・差分コマのキーは読み込んだ定義そのもの。
  const litParts = new Map<AtlasPart, { ctx: CanvasRenderingContext2D; day: number }>();
  function drawPair(night: HTMLImageElement, dayAtlas: HTMLImageElement, p: AtlasPart, day: number) {
    const sx = p.ax * R;
    const sy = p.ay * R;
    const sw = p.w * R;
    const sh = p.h * R;
    if (day <= 0 || day >= 1) {
      g.drawImage(day >= 1 ? dayAtlas : night, sx, sy, sw, sh, p.x, p.y, p.w, p.h);
      return;
    }
    let part = litParts.get(p);
    if (!part) {
      // 拡大・縮小しても隣の絵を拾わないよう、各パーツの周囲に透明な 2px を残す。
      const tile = document.createElement("canvas");
      tile.width = sw + 4;
      tile.height = sh + 4;
      const ctx = tile.getContext("2d")!;
      ctx.globalCompositeOperation = "lighter";
      part = { ctx, day: -1 };
      litParts.set(p, part);
    }
    const { ctx } = part;
    if (day !== part.day) {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      // 半透明のふちも元の濃さを保つよう、昼と夜を明るさの割合で足す。
      ctx.globalAlpha = 1 - day;
      ctx.drawImage(night, sx, sy, sw, sh, 2, 2, sw, sh);
      ctx.globalAlpha = day;
      ctx.drawImage(dayAtlas, sx, sy, sw, sh, 2, 2, sw, sh);
      part.day = day;
    }
    g.drawImage(ctx.canvas, 2, 2, sw, sh, p.x, p.y, p.w, p.h);
  }

  function draw() {
    const hour = hourNow();
    const day = daylight(hour);
    // 空は描かない。うしろのウィンドウの背景（ui.css の body。色は theme.ts）が、そのまま空として見える
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);
    g.setTransform(scale, 0, 0, scale, offX, offY);
    g.imageSmoothingQuality = "high";
    // 夜の絵の上に、昼の絵を明るさの分だけ重ねる
    g.drawImage(nightImg, 0, 0, W, H);
    if (day > 0) {
      g.globalAlpha = day;
      g.drawImage(dayImg, 0, 0, W, H);
      g.globalAlpha = 1;
    }
    // 奥から順に：手前の家具のかたまりとキャラを、床の y（下のほうが手前）で並べて描く
    type Item = { y: number; draw: () => void };
    const items: Item[] = data.front.map((p) => ({ y: p.baseY, draw: () => drawPair(frontNight, frontDay, p, day) }));
    // 座っている・寝ているところは、描き込んだ絵を重なる家具より手前に。2 人で 1 枚のときは 1 回だけ
    const drawn = new Set<string>();
    for (const w of [nemu, nelka]) {
      if (!w.visible) continue;
      const h = held;
      if (h?.w === w && pinchTarget) {
        // つまみ上げているあいだは、家具より手前に
        items.push({ y: Infinity, draw: () => drawHeld(w, h, day) });
        continue;
      }
      const name = sceneName(w);
      if (!name) {
        items.push({ y: w.y, draw: () => drawWalker(w, day) });
        continue;
      }
      if (drawn.has(name)) continue;
      drawn.add(name);
      const sc = data.scenes[name];
      const k = sceneFrame(name, sc.frames.length, performance.now() / 1000);
      items.push({
        y: Math.max(w.y, sc.baseY),
        draw: () => {
          drawPair(sceneNight, sceneDay, sc, day);
          if (k > 0) drawPair(sceneNight, sceneDay, sc.frames[k - 1], day);
        },
      });
    }
    items.sort((a, b) => a.y - b.y);
    for (const item of items) item.draw();
    // 朝焼け・夕焼けの色を少し
    const warm = glow(hour);
    if (warm > 0) {
      // 描いた絵の上だけに色をのせる（空は透明のままにして、うしろの空とつながるように）
      g.globalCompositeOperation = "source-atop";
      g.fillStyle = `rgba(255,150,90,${warm * 0.2})`;
      g.fillRect(0, 0, W, H);
      g.globalCompositeOperation = "source-over";
    }
    drawDeskLamp(day);
    // エフェクト（漫符）は、明るさを掛けずにいちばん上に
    for (const w of [nemu, nelka]) {
      if (!w.visible || !w.fx.active) continue;
      const [x, y] = headTop(w);
      w.fx.draw(g, x, y, HEAD_R * FX_SCALE);
    }
    for (const p of puffs) p.fx.draw(g, p.x, p.y, HEAD_R * FX_SCALE);
  }

  /** ネルカが机に座っているか（暗い時間は机の電気をつける） */
  const deskLampOn = () => held?.w !== nelka && sceneName(nelka) === "nelka-desk";
  const lampc = document.createElement("canvas");
  const lc = lampc.getContext("2d")!;
  function drawDeskLamp(day: number) {
    const k = 1 - day;
    if (k <= 0.01 || !deskLampOn()) return;
    const L = DESK_LAMP;
    const toX = (x: number) => x * scale + offX;
    const toY = (y: number) => y * scale + offY;
    const xs = L.room.map((p) => p[0]);
    const ys = L.room.map((p) => p[1]);
    const x0 = Math.max(0, Math.floor(toX(Math.min(...xs))));
    const y0 = Math.max(0, Math.floor(toY(Math.min(...ys))));
    const x1 = Math.min(canvas.width, Math.ceil(toX(Math.max(...xs))));
    const y1 = Math.min(canvas.height, Math.ceil(toY(Math.max(...ys))));
    if (x1 <= x0 || y1 <= y0) return;
    const [sw, sh] = [x1 - x0, y1 - y0];
    if (lampc.width !== sw || lampc.height !== sh) {
      lampc.width = sw;
      lampc.height = sh;
    }
    // 描いた絵を 2 倍の明るさで写し、電球の色を掛ける。掛けると透明なところも塗られるので、元の透明さに戻す
    lc.setTransform(1, 0, 0, 1, 0, 0);
    lc.filter = "none";
    lc.globalAlpha = 1;
    lc.globalCompositeOperation = "copy";
    lc.drawImage(canvas, x0, y0, sw, sh, 0, 0, sw, sh);
    lc.globalCompositeOperation = "lighter";
    lc.drawImage(canvas, x0, y0, sw, sh, 0, 0, sw, sh);
    lc.globalCompositeOperation = "multiply";
    lc.fillStyle = `rgb(${L.color.join(",")})`;
    lc.fillRect(0, 0, sw, sh);
    lc.globalCompositeOperation = "destination-in";
    lc.drawImage(canvas, x0, y0, sw, sh, 0, 0, sw, sh);
    // 電気からはなれるほど弱く（2 倍で写したので、半分の濃さ）
    lc.setTransform(1, 0, 0, 1 / L.stretch, toX(L.x) - x0, toY(L.y) - y0);
    const fall = lc.createRadialGradient(0, 0, 0, 0, 0, L.r * scale);
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      fall.addColorStop(t, `rgba(0,0,0,${((1 - t) ** 1.6 * L.peak + L.base) / 2})`);
    }
    fall.addColorStop(1, `rgba(0,0,0,${L.base / 2})`);
    lc.fillStyle = fall;
    lc.fillRect(-sw * 4, -sh * 4, sw * 8, sh * 8);
    // 部屋の外には足さない（ふちはぼかす）
    lc.setTransform(scale, 0, 0, scale, offX - x0, offY - y0);
    lc.filter = `blur(${L.feather * scale}px)`;
    lc.beginPath();
    for (const [x, y] of L.room) lc.lineTo(x, y);
    lc.closePath();
    lc.fillStyle = "#000";
    lc.fill();
    lc.filter = "none";
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = "lighter";
    g.globalAlpha = k;
    g.drawImage(lampc, x0, y0);
    // 顔のまわり：明かりを足した絵をもう一度写して、顔からはなれるほど弱く足す
    const f = L.face;
    const fx0 = Math.max(0, Math.floor(toX(f.x - f.r)));
    const fy0 = Math.max(0, Math.floor(toY(f.y - f.r)));
    const fw = Math.min(canvas.width, Math.ceil(toX(f.x + f.r))) - fx0;
    const fh = Math.min(canvas.height, Math.ceil(toY(f.y + f.r))) - fy0;
    if (fw > 0 && fh > 0) {
      lc.setTransform(1, 0, 0, 1, 0, 0);
      lc.globalCompositeOperation = "copy";
      lc.drawImage(canvas, fx0, fy0, fw, fh, 0, 0, fw, fh);
      lc.globalCompositeOperation = "multiply";
      lc.fillStyle = `rgb(${L.color.join(",")})`;
      lc.fillRect(0, 0, fw, fh);
      lc.globalCompositeOperation = "destination-in";
      lc.drawImage(canvas, fx0, fy0, fw, fh, 0, 0, fw, fh);
      const spot = lc.createRadialGradient(toX(f.x) - fx0, toY(f.y) - fy0, 0, toX(f.x) - fx0, toY(f.y) - fy0, f.r * scale);
      spot.addColorStop(0, `rgba(0,0,0,${f.gain})`);
      spot.addColorStop(0.5, `rgba(0,0,0,${f.gain * 0.6})`);
      spot.addColorStop(1, "rgba(0,0,0,0)");
      lc.fillStyle = spot;
      lc.fillRect(0, 0, fw, fh);
      g.drawImage(lampc, 0, 0, fw, fh, fx0, fy0, fw, fh);
    }
    // 電球のまわりのにじみ
    g.setTransform(scale, 0, 0, scale, offX, offY);
    const [bx, by, br] = L.bulb;
    const bulb = g.createRadialGradient(bx, by, 0, bx, by, br);
    bulb.addColorStop(0, `rgba(${L.color.join(",")},0.8)`);
    bulb.addColorStop(1, `rgba(${L.color.join(",")},0)`);
    g.fillStyle = bulb;
    g.fillRect(bx - br, by - br, br * 2, br * 2);
    g.restore();
  }

  // ---- 名前と、していることの札 ----
  function placeTags() {
    const placed: { x: number; y: number; w: number }[] = [];
    for (const w of [nemu, nelka]) {
      w.tag.hidden = !w.visible;
      if (!w.visible) continue;
      const name = sceneName(w);
      const top = held?.w === w && pinchTarget ? held.py : name ? data.scenes[name].y : w.y - (data.sprites[w.who][frameOf(w).frame]?.h ?? 150);
      const x = (w.x * scale + offX) / devicePixelRatio;
      // 頭の上はエフェクト（漫符）のために空けておく
      let y = ((top - HEAD_R * FX_SCALE * 1.4) * scale + offY) / devicePixelRatio;
      const text = held?.w === w && held.sky ? `${w.name}：離すとデスクトップへ` : `${w.name}${w.path.length ? "" : `：${w.label}`}`;
      if (w.tag.textContent !== text) w.tag.textContent = text;
      // 2 人が近いときは、札が重ならないように後の札を上にずらす
      const width = w.tag.offsetWidth;
      for (const p of placed) if (Math.abs(p.x - x) < (p.w + width) / 2 + 4 && Math.abs(p.y - y) < 26) y = p.y - 28;
      placed.push({ x, y, w: width });
      w.tag.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
    }
  }

  // ---- ネム・ネルカに当たったか（ネムを押すとチャットへ） ----
  function hitWalker(w: Walker, event: MouseEvent) {
    if (!w.visible) return false;
    const [hx, hy] = toHouse(event);
    const name = sceneName(w);
    if (name) {
      // 描き込んだ絵の四角。2 人で 1 枚のときは、ネムは左・ネルカは右の半分
      const sc = data.scenes[name];
      let [left, right] = [sc.x, sc.x + sc.w];
      if (name === "both-eat") {
        const mid = (nemu.x + nelka.x) / 2;
        if (w === nemu) right = mid;
        else left = mid;
      }
      return hx > left && hx < right && hy > sc.y && hy < sc.y + sc.h;
    }
    const f = data.sprites[w.who][frameOf(w).frame] ?? data.sprites[w.who]["walk-fr-0"];
    if (!f) return false;
    return Math.abs(hx - w.x) < f.w / 2 && hy < w.y && hy > w.y - f.h;
  }
  // ---- ネム・ネルカをつまんで動かす。家のまわりの空かウィンドウの外で離すとデスクトップへ。家の中で離すと元の場所へ ----
  /** カーソルの位置（つまんだところが向かう先）。動かすのは毎フレームの stepHeld */
  let pinchTarget: [number, number] | null = null;
  const walkerAt = (event: MouseEvent) => (hitWalker(nemu, event) ? nemu : hitWalker(nelka, event) ? nelka : null);
  // 押したときにキャラと背景のどちらをつかむか決め、離すまで切り替えない。
  let activePointer: number | null = null;
  let panFrom: { x: number; y: number } | null = null;
  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || activePointer !== null) return;
    const w = walkerAt(event);
    if (!w && !camera.canPan) return;
    canvas.setPointerCapture(event.pointerId);
    activePointer = event.pointerId;
    if (!w) {
      panFrom = { x: event.clientX, y: event.clientY };
      canvas.style.cursor = "grabbing";
      return;
    }
    held = { w, moved: 0, sx: event.clientX, sy: event.clientY, px: 0, py: 0, vx: 0, vy: 0, angle: 0, spin: 0, flail: 0, sky: false };
  });
  canvas.addEventListener("pointermove", (event) => {
    if (activePointer !== null && event.pointerId !== activePointer) return;
    if (panFrom) {
      camera.pan(event.clientX - panFrom.x, event.clientY - panFrom.y);
      panFrom.x = event.clientX;
      panFrom.y = event.clientY;
      zoomCursor = null;
      return;
    }
    if (!held) {
      canvas.style.cursor = walkerAt(event) ? "grab" : "";
      return;
    }
    const w = held.w;
    held.moved = Math.max(held.moved, Math.hypot(event.clientX - held.sx, event.clientY - held.sy));
    if (held.moved < DRAG_START) return;
    canvas.style.cursor = "grabbing";
    const [hx, hy] = toHouse(event);
    if (!pinchTarget) {
      // つまみ上げた：座っていた絵・歩きから、つままれた絵に替える
      w.spot = null;
      w.path = [];
      held.px = hx;
      held.py = hy;
      w.fx.play("sweat");
    }
    pinchTarget = [hx, hy];
    held.sky = isSky(hx, hy);
  });
  const letGo = (event: PointerEvent) => {
    if (event.pointerId !== activePointer) return;
    activePointer = null;
    panFrom = null;
    const h = held;
    held = null;
    pinchTarget = null;
    canvas.style.cursor = "";
    if (!h) return;
    const w = h.w;
    if (h.moved < DRAG_START) {
      if (event.type === "pointerup") {
        w.fx.play("exclaim");
        if (w === nemu) options.onNemuClick();
      }
      return;
    }
    const outside = event.clientX < 0 || event.clientY < 0 || event.clientX >= innerWidth || event.clientY >= innerHeight;
    if ((outside || isSky(...toHouse(event))) && event.type === "pointerup") {
      // 家の外（まわりの空か、ウィンドウの外）で離した：デスクトップに出る（もう一方が出ていたら、入れ替わる）
      void setPlace("desktop", w.who, event.screenX, event.screenY);
      return;
    }
    // 家の中で離した：ぽんっと元の場所へ
    puffAt(w);
    const spot = view ? spotFor(w, view) : null;
    if (spot) placeAt(w, spot);
    else w.visible = false;
    if (w.visible) puffAt(w);
  };
  canvas.addEventListener("pointerup", letGo);
  canvas.addEventListener("pointercancel", letGo);
  canvas.addEventListener("lostpointercapture", letGo);

  /** つまんでいるあいだ：つまんだところをカーソルへ寄せ、その加速度で体を振り子のように揺らす */
  function stepHeld(dt: number) {
    if (!held || !pinchTarget || dt <= 0) return;
    const h = held;
    const [tx, ty] = pinchTarget;
    const vx = (tx - h.px) / dt;
    const vy = (ty - h.py) / dt;
    // 加速度はカーソルのがたつきで暴れないよう、少しならす
    const ax = ((vx - h.vx) / dt) * 0.5;
    const ay = ((vy - h.vy) / dt) * 0.5;
    h.vx += (vx - h.vx) * 0.5;
    h.vy += (vy - h.vy) * 0.5;
    h.px = tx;
    h.py = ty;
    // 振り子：重さで真下へ戻り、つまんだところが加速すると反対へふられる
    const g = SWING_GRAVITY + ay;
    const acc = (-g * Math.sin(h.angle) - ax * Math.cos(h.angle)) / SWING_LENGTH - SWING_DAMP * h.spin;
    h.spin += acc * dt;
    h.angle = Math.max(-SWING_MAX, Math.min(SWING_MAX, h.angle + h.spin * dt));
    if (Math.abs(h.angle) >= SWING_MAX) h.spin *= -0.3;
    // 大きく揺れたら、しばらくじたばた
    h.flail = Math.abs(h.spin) > FLAIL_SPIN ? 0.6 : Math.max(0, h.flail - dt);
    if (h.flail > 0 && !h.w.fx.has("sweat") && Math.random() < dt * 1.5) h.w.fx.play("sweat");
    const w = h.w;
    w.visible = true;
    // 足もと（重なりの順と札に使う）：つまんだところから体の長さぶん下、揺れの向きへ
    const f = pinchFrame(w, h);
    w.x = h.px + Math.sin(h.angle) * f.h * 0.9;
    w.y = h.py + Math.cos(h.angle) * f.h;
  }

  /** つままれた絵（なければ歩きの正面のコマ）。じたばた中は 2 枚目 */
  function pinchFrame(w: Walker, h: { flail: number }): Rect & { px?: number; py?: number } {
    const sprites = data.sprites[w.who];
    return (h.flail > 0 ? sprites["pinch-1"] : undefined) ?? sprites["pinch-0"] ?? sprites["walk-fr-0"];
  }

  // ---- ネム・ネルカを出す・戻す（デスクトップに出られるのはどちらか一方だけ） ----
  const { chatPlaceButton } = options;
  const chatPlaceWho = (): Who => options.chatPlaceWho() ?? out ?? "nemu";
  chatPlaceButton.addEventListener("click", () => {
    const who = chatPlaceWho();
    void setPlace(out === who ? "room" : "desktop", who);
  });
  /** 家からいなくなる（デスクトップに出た） */
  function leaveHouse(w: Walker) {
    if (w.visible) puffAt(w);
    w.visible = false;
    w.path = [];
    w.spot = null;
  }
  /** チャットの「呼び出す・部屋に戻す」を、いま開いている部屋の相手に合わせる */
  function showPlaceButton() {
    const who = chatPlaceWho();
    const name = NAMES[who];
    const other = out && out !== who ? NAMES[out] : null;
    chatPlaceButton.title =
      out === who
        ? `${name}を部屋に戻す（デスクトップの${name}を表示中の家へドラッグしても戻せる）`
        : `${name}をデスクトップに出す（${name}を家の外の空へドラッグしても出せる）` +
          (other ? `。デスクトップの${other}は部屋に戻る` : "");
    chatPlaceButton.textContent = out === who ? "部屋に戻す" : "呼び出す";
    chatPlaceButton.hidden = false;
  }
  function showOut(next: Who | null) {
    const prev = out;
    out = next;
    showPlaceButton();
    if (prev === next) return;
    for (const w of [nemu, nelka]) {
      if (next === w.who) {
        leaveHouse(w);
      } else if (prev === w.who) {
        // 家に戻ってきた
        const spot = view ? spotFor(w, view) : null;
        if (spot) {
          placeAt(w, spot);
          puffAt(w);
          w.fx.play("sparkle");
        }
      }
    }
    if (view) nelka.label = NELKA_LABELS.get(spotFor(nelka, view)) ?? (out === "nelka" ? "デスクトップに出てる" : view.nelka);
    showStatus();
  }
  async function setPlace(next: Place, who: Who, screenX?: number, screenY?: number) {
    if (desktop) {
      // 結果は desktop-character の知らせで受け取る
      await invoke("set_nemu_place", { place: next, who, screenX: screenX ?? null, screenY: screenY ?? null }).catch(console.error);
    } else {
      showOut(next === "desktop" ? who : out === who ? null : out);
    }
  }
  showOut(null);
  // チャットの部屋を替えたら、ボタンの相手も替える
  addEventListener("chat-room", showPlaceButton);
  if (desktop) {
    void invoke<Who | null>("desktop_character").then(showOut).catch(console.error);
    void listen<Who | null>("desktop-character", (event) => showOut(event.payload));
    // 家が表示されていて、離した位置が家（の絵）の上にあるときだけ戻す。まわりの空は家の外なので戻さない
    void listen<[number, number]>("nemu-drop", ({ payload: [x, y] }) => {
      if (out && !document.hidden && container.contains(document.elementFromPoint(x, y)) && !isSky(...toHouse({ clientX: x, clientY: y }))) {
        void setPlace("room", out);
      }
    }).catch(console.error);
  }

  // ---- 毎フレーム。見えていないあいだは描かない。絵が変わらないあいだも描かない ----
  // 座っている・寝ているコマが変わるのは 1 秒に 0.6〜4 回（SCENE_FPS）。毎フレーム家全体を描き直すと、
  // 同じ絵のために GPU を使いつづける（実測は docs/decisions/029-draw-only-when-needed.md）
  /** いま描く絵を決めるもの全部（エフェクトを除く）。前に描いたときと同じなら、描き直さない */
  function pictureKey(): string {
    const hour = hourNow();
    const parts: (string | number | boolean)[] = [
      canvas.width,
      canvas.height,
      scale.toFixed(4),
      offX.toFixed(1),
      offY.toFixed(1),
      daylight(hour).toFixed(3),
      glow(hour).toFixed(3),
    ];
    const sec = performance.now() / 1000;
    for (const w of [nemu, nelka]) {
      if (!w.visible) {
        parts.push("-");
        continue;
      }
      const name = sceneName(w);
      const { frame: f, flip } = frameOf(w);
      parts.push(w.x.toFixed(1), w.y.toFixed(1), f, flip, name ?? "", name ? sceneFrame(name, data.scenes[name].frames.length, sec) : 0, w.label, w.path.length > 0);
      if (held?.w === w && pinchTarget) parts.push(held.px.toFixed(1), held.py.toFixed(1), held.angle.toFixed(3), held.flail > 0, held.sky);
    }
    return parts.join("|");
  }
  /** エフェクト（漫符・ぽんっ）だけが動いているあいだの描く間隔（ミリ秒）。1 秒に 30 回 */
  const FX_FRAME = 1000 / 30 - 2;
  let last = performance.now();
  let lastMinute = -1;
  let drawnAt = 0;
  /** 前に描いたとき、エフェクトが出ていたか（消えたあと、もう 1 回描いて消す） */
  let fxDrawn = false;
  function loop(now: number) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (!container.offsetParent || document.hidden) return;
    if (held?.w !== nemu) stepWalker(nemu, dt);
    if (held?.w !== nelka) stepWalker(nelka, dt);
    stepHeld(dt);
    stepFx(nemu, dt);
    stepFx(nelka, dt);
    for (const p of puffs) p.fx.update(dt);
    for (let i = puffs.length - 1; i >= 0; i--) if (!puffs[i].fx.active) puffs.splice(i, 1);
    frame(dt);
    const key = pictureKey();
    const fxActive = nemu.fx.active || nelka.fx.active || puffs.length > 0;
    // 歩いているあいだは、絵が毎フレーム変わる。設定の「動きのなめらかさ」を下げてあれば、描き直す回数もそれに合わせる（NEMU-Lab #160）
    const walkFrame = 1000 / SMOOTHNESS[smoothness()].busy - 2;
    if ((key !== drawnKey && now - drawnAt >= walkFrame) || ((fxActive || fxDrawn) && now - drawnAt >= FX_FRAME)) {
      drawnKey = key;
      drawnAt = now;
      fxDrawn = fxActive;
      draw();
      placeTags();
    }
    const minute = new Date().getMinutes();
    if (minute !== lastMinute) {
      lastMinute = minute;
      showStatus();
    }
  }
  resize();
  requestAnimationFrame(loop);

  // ---- 状態を受け取る ----
  if (desktop) {
    const load = () =>
      invoke<LifeView | null>("life_now")
        .then((v) => {
          if (v) apply(v);
          else setTimeout(load, 3000);
        })
        .catch((error) => {
          console.error(error);
          setTimeout(load, 5000);
        });
    void load();
    void listen<LifeView>("life", (event) => apply(event.payload));
  } else {
    setupMock(container, apply, (h) => {
      hourOverride = h;
      setThemeHour(h);
      showStatus();
    });
  }
  return { play: (who, kind) => (who === "nemu" ? nemu : nelka).fx.play(kind) };
}

/** ブラウザだけで開いたとき：ネム・ネルカの状態と時刻を手で変えられるようにする（デバッグ用。アプリには出ない） */
function setupMock(container: HTMLElement, apply: (v: LifeView) => void, setHour: (h: number | null) => void) {
  const panel = document.createElement("div");
  panel.className = "house-debug";
  const actSelect = document.createElement("select");
  actSelect.className = "select is-small";
  actSelect.setAttribute("aria-label", "ネムがしていること（ダミー）");
  for (const act of Object.keys(MOCK_LABELS) as Act[]) actSelect.add(new Option(MOCK_LABELS[act], act));
  const nelkaSelect = document.createElement("select");
  nelkaSelect.className = "select is-small";
  nelkaSelect.setAttribute("aria-label", "ネルカのいるところ（ダミー）");
  for (const n of ["家にいる", "寝てる", "学校", "出かけてる"]) nelkaSelect.add(new Option(`ネルカ：${n}`, n));
  const hour = document.createElement("input");
  hour.type = "range";
  hour.min = "0";
  hour.max = "24";
  hour.step = "0.25";
  hour.value = String(new Date().getHours() + new Date().getMinutes() / 60);
  hour.setAttribute("aria-label", "時刻（ダミー）");
  const auto = document.createElement("label");
  auto.className = "check";
  const autoBox = document.createElement("input");
  autoBox.type = "checkbox";
  auto.append(autoBox, "自動で変える");
  panel.append(actSelect, nelkaSelect, hour, auto);
  container.append(panel);

  const push = () => apply(mockView(actSelect.value as Act, nelkaSelect.value));
  actSelect.addEventListener("change", push);
  nelkaSelect.addEventListener("change", push);
  hour.addEventListener("input", () => setHour(Number(hour.value)));
  setHour(Number(hour.value));
  // 自動：6 秒ごとに行動を順に変える（歩くのを見るため）
  const order: Act[] = ["dev", "anime", "eat", "shorts", "gacha", "laze", "sleep", "outing", "fight"];
  let i = 0;
  setInterval(() => {
    if (!autoBox.checked) return;
    i = (i + 1) % order.length;
    actSelect.value = order[i];
    push();
  }, 6000);
  // 最初は「個人開発してる」、ネルカは家
  actSelect.value = "dev";
  push();
}
