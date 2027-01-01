import * as THREE from "three";

// 待機の動き（ani_スマホ）で持つスマホの見た目。置く場所と出し入れは humanoid.ts の placePhone。
// 画面に出ている大きさは縦 30 ピクセルくらいなので、細かい絵は描かず、色のかたまりで「SNS を見ている」と分かる画面にする。

/** 本体の幅・高さ・厚さと、角の丸み（メートル） */
const WIDTH = 0.07;
const HEIGHT = 0.14;
const DEPTH = 0.009;
const CORNER = 0.01;
/** 画面のふち（黒いところ）の幅（メートル） */
const BEZEL = 0.003;
/** 輪郭線の太さ（メートル。NEMU. の輪郭線と同じくらいに見える太さ） */
const OUTLINE = 0.0016;
/** ケースの色（NEMU. の服のしまの薄い紫。濃い紫のコートの前でも見分けられる色）、ふちの色、輪郭線の色 */
const CASE_COLOR = 0xc9b6f2;
const GLASS_COLOR = 0x15121f;
const OUTLINE_COLOR = 0x2a1830;
/** 画面に貼る絵の大きさ（ピクセル）と、そのうち一度に見えている割合（縦）。残りはスクロールで出てくる */
const FEED_W = 128;
const FEED_H = 768;
const FEED_VIEW = 0.34;

/** 角の丸い四角の形（真ん中が原点） */
function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const x = -w / 2;
  const y = -h / 2;
  const s = new THREE.Shape();
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** 形を平らな面にして、テクスチャの座標を 0〜1 に合わせる */
function flat(shape: THREE.Shape, w: number, h: number): THREE.ShapeGeometry {
  const geo = new THREE.ShapeGeometry(shape, 6);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  return geo;
}

/** SNS のタイムラインのような絵。縦につなげても切れ目が出ないよう、上と下をそろえて描く。
 * Node（app/tests/ のテスト）には document がないので、そのときは作らず絵なしにする */
function drawFeed(): HTMLCanvasElement | undefined {
  if (typeof document === "undefined") return undefined;
  const canvas = document.createElement("canvas");
  canvas.width = FEED_W;
  canvas.height = FEED_H;
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#f6f3ff";
  g.fillRect(0, 0, FEED_W, FEED_H);
  const round = (x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient) => {
    g.fillStyle = fill;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  };
  // 投稿 1 つ：アイコン、名前の線、写真、文の線
  const photos: [string, string, string][] = [
    ["#ffb37a", "#ff6f91", "#fff3a0"], // 夕焼け
    ["#7fd4ff", "#5b7cfa", "#ffffff"], // 青空
    ["#b6f08a", "#3fb68b", "#fff8c2"], // 草原
    ["#d9b8ff", "#8a5cf6", "#e7ff4f"], // 紫（NEMU. の色）
  ];
  const step = FEED_H / photos.length;
  photos.forEach(([top, bottom, sun], i) => {
    const y = i * step + 8;
    round(8, y, 18, 18, 9, i % 2 ? "#ffcf5c" : "#9b7bff");
    round(32, y + 3, 56, 6, 3, "#3b3552");
    round(32, y + 12, 36, 5, 2.5, "#b9b2cc");
    const sky = g.createLinearGradient(0, y + 30, 0, y + 30 + 112);
    sky.addColorStop(0, top);
    sky.addColorStop(1, bottom);
    round(8, y + 30, FEED_W - 16, 112, 10, sky);
    g.fillStyle = sun;
    g.beginPath();
    g.arc(FEED_W - 40, y + 66, 16, 0, Math.PI * 2);
    g.fill();
    // 写真の下の山
    g.fillStyle = "rgba(40, 20, 60, 0.35)";
    g.beginPath();
    g.moveTo(8, y + 142);
    g.lineTo(44, y + 100);
    g.lineTo(70, y + 122);
    g.lineTo(92, y + 106);
    g.lineTo(FEED_W - 8, y + 142);
    g.fill();
    round(8, y + 150, FEED_W - 16, 6, 3, "#8c86a3");
    round(8, y + 162, FEED_W - 40, 6, 3, "#8c86a3");
    // いいね
    g.fillStyle = "#ff5c8a";
    g.beginPath();
    g.arc(14, y + 178, 4, 0, Math.PI * 2);
    g.fill();
  });
  return canvas;
}

/** ani_スマホで持つスマホ。紫のケースに入っていて、画面にはタイムラインが出る */
export class Phone {
  readonly object = new THREE.Group();
  private readonly feed: THREE.CanvasTexture;
  private readonly disposables: { dispose(): void }[] = [];

  constructor() {
    const body = new THREE.ExtrudeGeometry(roundedRect(WIDTH, HEIGHT, CORNER), {
      depth: DEPTH - 0.002,
      bevelEnabled: true,
      bevelThickness: 0.001,
      bevelSize: 0.001,
      bevelSegments: 2,
      curveSegments: 6,
    });
    body.translate(0, 0, -(DEPTH - 0.002) / 2);
    const caseMat = new THREE.MeshStandardMaterial({ color: CASE_COLOR, roughness: 0.6 });
    this.object.add(new THREE.Mesh(body, caseMat));

    // 輪郭線：少し大きくした本体の裏側だけを描く（NEMU. の輪郭線に合わせる）
    const outlineGeo = new THREE.ExtrudeGeometry(roundedRect(WIDTH + OUTLINE * 2, HEIGHT + OUTLINE * 2, CORNER + OUTLINE), {
      depth: DEPTH + OUTLINE * 2,
      bevelEnabled: false,
      curveSegments: 6,
    });
    outlineGeo.translate(0, 0, -(DEPTH + OUTLINE * 2) / 2);
    const outlineMat = new THREE.MeshBasicMaterial({ color: OUTLINE_COLOR, side: THREE.BackSide });
    this.object.add(new THREE.Mesh(outlineGeo, outlineMat));

    // 表：黒いふち、その上に画面
    const front = DEPTH / 2;
    const glassW = WIDTH - 0.002;
    const glassH = HEIGHT - 0.002;
    const glass = flat(roundedRect(glassW, glassH, CORNER - 0.001), glassW, glassH);
    glass.translate(0, 0, front + 0.0002);
    const glassMat = new THREE.MeshStandardMaterial({ color: GLASS_COLOR, roughness: 0.2 });
    this.object.add(new THREE.Mesh(glass, glassMat));

    const screenW = glassW - BEZEL * 2;
    const screenH = glassH - BEZEL * 2;
    const screen = flat(roundedRect(screenW, screenH, CORNER - 0.002), screenW, screenH);
    screen.translate(0, 0, front + 0.0004);
    this.feed = new THREE.CanvasTexture(drawFeed());
    this.feed.colorSpace = THREE.SRGBColorSpace;
    this.feed.wrapT = THREE.RepeatWrapping;
    this.feed.repeat.set(1, FEED_VIEW);
    // 画面は光っているので、明かりの向きで暗くならないようにする
    const screenMat = new THREE.MeshBasicMaterial({ map: this.feed });
    this.object.add(new THREE.Mesh(screen, screenMat));

    // 画面の上のカメラ（黒い点）
    const notchGeo = new THREE.CircleGeometry(0.0022, 12);
    notchGeo.translate(0, screenH / 2 - 0.005, front + 0.0006);
    const notchMat = new THREE.MeshBasicMaterial({ color: GLASS_COLOR });
    this.object.add(new THREE.Mesh(notchGeo, notchMat));

    // 裏のカメラ（左上の黒い四角に、レンズが 2 つ）
    const back = -front;
    const bumpGeo = new THREE.ExtrudeGeometry(roundedRect(0.026, 0.026, 0.007), { depth: 0.0015, bevelEnabled: false });
    bumpGeo.rotateY(Math.PI);
    bumpGeo.translate(WIDTH / 2 - 0.019, HEIGHT / 2 - 0.019, back);
    const bumpMat = new THREE.MeshStandardMaterial({ color: GLASS_COLOR, roughness: 0.3 });
    this.object.add(new THREE.Mesh(bumpGeo, bumpMat));
    const lensGeo = new THREE.CircleGeometry(0.0045, 16);
    lensGeo.rotateY(Math.PI);
    const lensMat = new THREE.MeshBasicMaterial({ color: 0x3a3a52 });
    for (const dy of [0.006, -0.006]) {
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.set(WIDTH / 2 - 0.019, HEIGHT / 2 - 0.019 + dy, back - 0.0016);
      this.object.add(lens);
    }

    this.disposables.push(body, caseMat, outlineGeo, outlineMat, glass, glassMat, screen, this.feed, screenMat);
    this.disposables.push(notchGeo, notchMat, bumpGeo, bumpMat, lensGeo, lensMat);
    this.object.visible = false;
  }

  /** タイムラインを送る位置（画面の高さを 1 とする。ふえると下の投稿が出てくる） */
  set scroll(value: number) {
    this.feed.offset.y = 1 - FEED_VIEW - ((value * FEED_VIEW) % 1);
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
  }
}
