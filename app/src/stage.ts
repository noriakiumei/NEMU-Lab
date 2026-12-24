import * as THREE from "three";
import { scalePixels } from "./actor/timing";

/** 大きさ 100% のとき、1 メートルを何 CSS ピクセルで描くか */
const BASE_PX_PER_METER = 220;
/**
 * NEMU. の大きさの倍率（1 = 100%）。設定画面のスライダーで変える（Stage.setSize）。
 * 体（メートル）はそのままで、描くときの倍率だけを変える。髪や服のゆれ・動きの速さ（メートル/秒）は、大きさによらず同じに見える
 */
export let SIZE = 1;
/** 1 メートルを何 CSS ピクセルで描くか。NEMU. の大きさはここで決まる（BASE_PX_PER_METER × SIZE） */
export let PX_PER_METER = BASE_PX_PER_METER;
/** 設定画面で選べる大きさ（%）。いちばん大きくしても、体がウィンドウに収まるところで止める（Stage.fitSize） */
export const SIZE_MIN = 50;
export const SIZE_MAX = 300;
export const SIZE_DEFAULT = 100;
/** 体がウィンドウに収まるか見るときの、体の高さ（メートル。仮の体と VRM は 1.6 m。手を上げた分を足す） */
const FIT_HEIGHT = 1.9;

/** 大きさ 100% のとき、3D を描く範囲の大きさ（CSS ピクセル）。大きさに合わせて広げる。ウィンドウのほうが小さいときは、ウィンドウの大きさ */
const VIEW_WIDTH = 440;
const VIEW_HEIGHT = 560;
/** 描く範囲は、床のこれだけ下まで（CSS ピクセル） */
const BELOW_FLOOR = 20;
/** 高く跳んだとき、NEMU. のいちばん上からこれだけ上まで写す（CSS ピクセル） */
const TOP_MARGIN = 20;
/**
 * この濃さ（不透明度 0〜255）より濃いピクセルを「何か描かれている」とみなし、クリックを受け取る。
 * 影（shadow.ts）はこれより薄いので、影の上のクリックは下のアプリに通す
 */
const HIT_ALPHA = 100;

export function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

/**
 * NEMU. が動く舞台。舞台はウィンドウ全体で、3D を描くのは NEMU. のまわり（キャンバス）だけ。
 * キャンバスは follow() で NEMU. についていく。ウィンドウ全体を毎フレーム描くと、GPU を約 3 倍使う
 * （実測は docs/decisions/004-window-shape.md）。
 *
 * 画面の位置（CSS ピクセル。ウィンドウの左上が原点で y は下向き）と 3D の位置（メートル。ウィンドウの左下が原点で
 * y は上向き）を、平行投影のカメラでまっすぐ対応させる。画面のどこにいても、NEMU. の見え方と大きさは変わらない。
 */
export class Stage {
  readonly scene = new THREE.Scene();
  readonly renderer: THREE.WebGLRenderer;
  private readonly camera = new THREE.OrthographicCamera(0, 1, 1, 0, 0.1, 100);
  private readonly pixel = new Uint8Array(4);
  private floor: number | null = null;
  /** 設定画面で選んだ大きさの倍率。ウィンドウが小さいと、これより小さく描く（fitSize） */
  private wanted = SIZE_DEFAULT / 100;
  /** キャンバスがいまある場所（ウィンドウの左上からの CSS ピクセル） */
  private readonly view = { left: 0, top: 0, width: 0, height: 0 };
  /** キャンバスが追いかけている x と、写す上の端（CSS ピクセル） */
  private target = 0;
  private targetTop = Infinity;
  private targetBottom = -Infinity;
  /**
   * 見えない足場の中を描かないための面（cut で動かす）。体のマテリアルに付けて（clipInside）、2 つの面の両方の外にあるところだけを消す：
   * 1 つめは足場の上の面（これより下が外）、2 つめは足場のふちの面（これより足場の側が外）
   */
  private readonly cuts = [new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e9), new THREE.Plane(new THREE.Vector3(1, 0, 0), 0)];

  /** antialias はふちのギザギザを消すか。three.js では描き始めるときにしか決められない（graphics.ts） */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    antialias = true,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias, stencil: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.localClippingEnabled = true;
    this.camera.position.z = 10;

    this.scene.add(new THREE.AmbientLight(0xffffff, 1.2));
    const light = new THREE.DirectionalLight(0xffffff, 1.6);
    light.position.set(1, 2, 2);
    this.scene.add(light);

    window.addEventListener("resize", () => this.resize());
    this.resize();
  }

  /** NEMU. の大きさを変える（percent は %）。ウィンドウに体が収まらないほど大きくはしない（fitSize） */
  setSize(percent: number) {
    this.wanted = clamp(percent, SIZE_MIN, SIZE_MAX) / 100;
    this.resize();
  }

  get width(): number {
    return window.innerWidth;
  }

  get height(): number {
    return window.innerHeight;
  }

  /** 床の高さ（ウィンドウの上からの CSS ピクセル）。NEMU. はここに立つ */
  get floorY(): number {
    return Math.min(this.floor ?? this.height, this.height);
  }

  /** 床の高さを決める。null ならウィンドウの下の端 */
  setFloor(y: number | null) {
    this.floor = y;
    this.resize(); // 床が上がると、収まる大きさも変わる
  }

  /** 画面の位置（CSS ピクセル）を 3D の位置（メートル）にする */
  toWorld(x: number, y: number): THREE.Vector3 {
    return new THREE.Vector3(x / PX_PER_METER, (this.height - y) / PX_PER_METER, 0);
  }

  /**
   * キャンバスを、x（CSS ピクセル）に立つ NEMU. のまわりに合わせる。毎フレーム、描く前に呼ぶ。
   * top は NEMU. のいちばん上（ジャンプや伸ばした手を含む）。床の近くでは床に合わせ、高く跳んだときだけ上へついていく。
   * bottom は、床より下へ伸ばした手のいちばん下（タスクバーの中を押すときなど）。あれば、そこまで写す
   */
  follow(x: number, top = Infinity, bottom = -Infinity) {
    if (x === this.target && top === this.targetTop && bottom === this.targetBottom) return;
    this.target = x;
    this.targetTop = top;
    this.targetBottom = bottom;
    this.place();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * モデルの絵を GPU に送り、ページの側に残る控えを手放す（NEMU-Lab #166）。
   * three.js は、送ったあとも元の絵（ImageBitmap）を持ちつづける。NEMU. では約 150 MB あり、描くのには使わない。
   * 使うのは、GPU の中身が失われて送り直すときだけなので、そのときはページを読み直す（下の webglcontextlost）
   */
  releaseImages(object: THREE.Object3D) {
    const textures = new Set<THREE.Texture>();
    object.traverse((o) => {
      const material = (o as THREE.Mesh).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) {
        const uniforms = (m as THREE.ShaderMaterial).uniforms ?? {};
        for (const v of [...Object.values(m), ...Object.values(uniforms).map((u) => u.value)]) {
          if (v instanceof THREE.Texture && v.source.data instanceof ImageBitmap) textures.add(v);
        }
      }
    });
    if (textures.size === 0) return;
    // 見えていない部品の絵も、いま送っておく（あとで送ろうとすると、手放した絵は送れない）
    for (const texture of textures) this.renderer.initTexture(texture);
    for (const texture of textures) (texture.source.data as ImageBitmap).close();
    if (!this.reloadsOnLoss) {
      this.reloadsOnLoss = true;
      this.renderer.domElement.addEventListener("webglcontextlost", () => location.reload());
    }
  }
  private reloadsOnLoss = false;

  /** 描いた絵を消す（透明にする）。隠れているあいだ描くのをやめる前に呼ぶ */
  clear() {
    this.renderer.clear();
  }

  /** 体（object）が、見えない足場の中に入ったところを描かないようにする。体を舞台に入れたときに 1 回呼ぶ */
  clipInside(object: THREE.Object3D) {
    object.traverse((o) => {
      const material = (o as THREE.Mesh).material;
      for (const m of Array.isArray(material) ? material : material ? [material] : []) {
        m.clippingPlanes = this.cuts;
        m.clipIntersection = true;
      }
    });
  }

  /**
   * 見えない足場を置く。しゃがむ・腹ばいになると、長いコートのすそや体が足もとより下へ出る。床にたまって見えるよう、足場の中は描かない。
   * floor は足場の上の高さ、edge は足場のふちの横の位置（CSS ピクセル。なければ、足場はどこまでも続く）、
   * side は足場のないほう（1 = ふちより画面の右には足場がない、-1 = 左）。null なら足場を置かない（全部描く）
   */
  cut(at: { floor: number; edge?: number; side?: 1 | -1 } | null) {
    const [top, wall] = this.cuts as [THREE.Plane, THREE.Plane];
    if (!at) {
      top.constant = 1e9; // 何も外にならない
      return;
    }
    top.constant = -(this.height - at.floor) / PX_PER_METER;
    if (at.edge === undefined) {
      wall.constant = -1e9; // ぜんぶ外（上の面だけで決まる）
    } else {
      const side = at.side ?? 1;
      wall.normal.set(side, 0, 0);
      wall.constant = (-side * at.edge) / PX_PER_METER;
    }
  }

  /**
   * 画面の位置に何か描かれているか（透明でないか）。キャンバスの外は、いつも透明。影は描かれていないとみなす。
   * 描いた絵はフレームが終わると消えるので、render() の直後に呼ぶ。
   */
  isOpaqueAt(x: number, y: number): boolean {
    const gl = this.renderer.getContext();
    const ratio = this.renderer.getPixelRatio();
    const px = Math.floor((x - this.view.left) * ratio);
    const py = gl.drawingBufferHeight - Math.floor((y - this.view.top) * ratio) - 1;
    if (px < 0 || py < 0 || px >= gl.drawingBufferWidth || py >= gl.drawingBufferHeight) {
      return false;
    }
    gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
    return this.pixel[3] > HIT_ALPHA;
  }

  private resize() {
    this.fitSize();
    const v = this.view;
    v.width = Math.min(Math.round(VIEW_WIDTH * SIZE), this.width);
    v.height = Math.min(Math.round(VIEW_HEIGHT * SIZE), this.height);
    // 拡大率が高い画面でも重くなりすぎないよう、2 倍で止める
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(v.width, v.height);
    this.place();
  }

  /**
   * 選んだ大きさ（wanted）を、床からウィンドウの上の端までに体が収まる大きさで止めて、SIZE と PX_PER_METER を決める。
   * CSS ピクセルで決めている動きの長さ・速さ（actor/timing.ts）も、同じ倍率に合わせる
   */
  private fitSize() {
    const fit = (this.floorY - TOP_MARGIN) / (FIT_HEIGHT * BASE_PX_PER_METER);
    const size = Math.min(this.wanted, Math.max(1, fit)); // 100% までは、収まらなくても小さくしない（前と同じ）
    if (size === SIZE) return;
    SIZE = size;
    PX_PER_METER = BASE_PX_PER_METER * size;
    scalePixels(size);
  }

  /** キャンバスを置き、カメラが写す範囲をそこに合わせる */
  private place() {
    const v = this.view;
    // 画面のピクセルの境目に合わせる（半端な位置に置くと、絵がぼやける）
    const ratio = window.devicePixelRatio;
    const snap = (n: number) => Math.round(n * ratio) / ratio;
    v.left = snap(clamp(this.target - v.width / 2, 0, this.width - v.width));
    const top = Math.min(Math.max(this.floorY + BELOW_FLOOR, this.targetBottom) - v.height, this.targetTop - TOP_MARGIN);
    v.top = snap(clamp(top, 0, this.height - v.height));
    this.canvas.style.transform = `translate(${v.left}px, ${v.top}px)`;

    this.camera.left = v.left / PX_PER_METER;
    this.camera.right = (v.left + v.width) / PX_PER_METER;
    this.camera.top = (this.height - v.top) / PX_PER_METER;
    this.camera.bottom = (this.height - v.top - v.height) / PX_PER_METER;
    this.camera.updateProjectionMatrix();
  }
}
