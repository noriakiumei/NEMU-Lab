import * as THREE from "three";
import type { Ledge } from "./actor/sit";
import { clamp, PX_PER_METER, SIZE, type Stage } from "./stage";

// NEMU. の影。Desktop Mate のように、キャラの形の影がうしろのデスクトップに落ちる。
// 光を左上の手前から当て、キャラのうしろ（奥）にある見えない壁に影だけを描く。
// 影は体の形から作るので、人型でもスライムでも、ポーズや動きに合わせて形が変わる。
// ウィンドウのふちに腰かけているあいだは、そのウィンドウがデスクトップより手前にあり、その前の面が
// 太ももの中ほど（お尻と太ももの奥半分が上の面にのる）にあるとして、前の面に影を落とす。
// 面の前に垂れたひざから下の影が、脚のすぐそばに落ちる。
// 座る・立つのに合わせて、ウィンドウの面をデスクトップの奥から手前へ動かすので、影はなめらかに移る。

/** 光が進む向き（右へ・下へ・奥へ）。影は体から、この向きにずれて落ちる */
const LIGHT_DIR = new THREE.Vector3(0.55, -0.22, -1).normalize();
/** 影が落ちる壁（デスクトップ）が、体の真ん中からどれだけ奥にあるか（メートル）。大きいほど影が体から離れる */
const WALL_DEPTH = 0.3;
/** 腰かけたウィンドウの面の影を、デスクトップの影よりどれだけ濃くするか（近い面ほど影ははっきりする） */
const SEAT_WALL_DARKER = 1.25;
/** ウィンドウの面がデスクトップの奥から手前へ動く速さ（秒。だいたいこの時間で 2/3 動く） */
const SEAT_WALL_EASE = 0.22;
/** 影の濃さ（0〜1）。クリックを受け取るか決める濃さ（stage.ts の HIT_ALPHA）より薄くして、影の上のクリックは下に通す */
const SHADOW_OPACITY = 0.3;
/** 影のふちのぼかし（影を作る絵のピクセル数） */
const SHADOW_BLUR = 2;
/** 影を作る範囲（足もとの真ん中から、メートル）。跳んだときや手を伸ばしたときもはみ出さない広さ */
const RANGE_SIDE = 1.2;
const RANGE_UP = 2.6;
const RANGE_DOWN = 0.6;
/**
 * 影を作る絵を描き直す間隔（ミリ秒）。1 秒に 30 回まで。体を 1 秒に 60 回描いているあいだは、影の形だけ 1 つおきに描き直す
 * （落ちる場所は毎回体に合わせるので、歩いても影は遅れない）。影はぼかしてあって薄いので、形が 1 コマ遅れても見分けがつかない
 */
const SHADOW_FRAME = 1000 / 30 - 4;

/**
 * 体の影。enabled でつける・消す。消しているあいだは影を作らないので、描く負荷は影をつける前と同じ。
 * 体のメッシュは castShadow にしておく（actor.ts の setBody でしている）。
 */
export class Shadow {
  private readonly light = new THREE.DirectionalLight(0xffffff, 0);
  private readonly wall = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ color: 0x000000, opacity: SHADOW_OPACITY, depthWrite: false }),
  );

  /**
   * 腰かけたウィンドウの前の面。ここに落ちた影だけを描く。奥行きを書きこむので、
   * うしろのデスクトップの壁のうち、ウィンドウに隠れるところには影を描かない
   */
  private readonly seatWall = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShadowMaterial({ color: 0x000000, opacity: SHADOW_OPACITY, depthWrite: true }),
  );
  /** ウィンドウの面がどれだけ手前に来たか（0 = デスクトップの奥、1 = 前の面の場所） */
  private seatAmount = 0;
  /** 影を落としている（落としていた）ウィンドウ。立ち上がって面が奥へ戻るあいだも、この形に落とす */
  private seat: Ledge | null = null;
  /** 腰かけたウィンドウの前の面が、体の真ん中からどれだけ手前にあるか（メートル） */
  private seatFront = 0;
  /** 影を作る絵を前に描き直した時刻（performance.now()） */
  private drawnAt = -Infinity;

  constructor(private readonly stage: Stage) {
    const map = stage.renderer.shadowMap;
    map.enabled = true;
    map.type = THREE.PCFShadowMap;

    // 光の強さは 0：体の色（明るさ）は変えず、影を作るだけに使う
    const shadow = this.light.shadow;
    shadow.mapSize.set(1024, 1024);
    shadow.radius = SHADOW_BLUR;
    // 影を作る絵は、update() が決めた回だけ描き直す
    shadow.autoUpdate = false;
    shadow.bias = -0.002;
    const cam = shadow.camera;
    cam.left = -RANGE_SIDE;
    cam.right = RANGE_SIDE;
    cam.top = RANGE_UP;
    cam.bottom = -RANGE_DOWN;
    cam.near = 0.1;
    cam.far = 10;
    cam.updateProjectionMatrix();
    this.light.castShadow = false;

    this.wall.receiveShadow = true;
    this.wall.visible = false;
    // 体より奥に描くので、体と重なったところは体が前に出る
    this.wall.renderOrder = -1;
    this.seatWall.receiveShadow = true;
    this.seatWall.visible = false;
    // デスクトップの壁より先に描いて、ウィンドウに隠れたところの壁の影を消す
    this.seatWall.renderOrder = -2;
    stage.scene.add(this.light, this.light.target, this.wall, this.seatWall);
  }

  get enabled(): boolean {
    return this.light.castShadow;
  }

  set enabled(on: boolean) {
    this.light.castShadow = on;
    this.drawnAt = -Infinity;
    this.wall.visible = on;
    if (!on) this.seatWall.visible = false;
  }

  /**
   * 毎フレーム、描く前に呼ぶ。x・groundY は足もと（CSS ピクセル）、lift は浮いている高さ（メートル）。
   * seat は腰かけているウィンドウ（なければ null）、front はその前の面が体の真ん中からどれだけ手前にあるか（メートル）、
   * dt は前のコマからの秒
   */
  update(x: number, groundY: number, lift: number, seat: Ledge | null = null, front = 0, dt = 0) {
    this.easeSeat(seat, dt);
    this.seatFront = front;
    if (!this.enabled) return;
    const stage = this.stage;
    // 影を作る絵の細かさ。NEMU. を大きくしたときは細かくして、影のふちがぼやけすぎないようにする
    const mapSize = SIZE > 1.5 ? 2048 : 1024;
    const shadow = this.light.shadow;
    if (shadow.mapSize.x !== mapSize) {
      shadow.mapSize.set(mapSize, mapSize);
      shadow.map?.dispose();
      shadow.map = null;
      this.drawnAt = -Infinity;
    }
    const feet = stage.toWorld(x, groundY);
    feet.y += lift;
    this.light.target.position.copy(feet);
    this.light.position.copy(feet).addScaledVector(LIGHT_DIR, -5);
    this.light.target.updateMatrixWorld();
    const now = performance.now();
    if (now - this.drawnAt >= SHADOW_FRAME) {
      this.drawnAt = now;
      shadow.needsUpdate = true;
    } else {
      // 絵は前のまま使い、落ちる場所だけ、いまの体に合わせる（three.js は描き直さない回、ここを合わせない）
      this.light.updateMatrixWorld();
      shadow.updateMatrices(this.light);
    }

    // 壁はウィンドウの横いっぱい、床（タスクバーの上の端）から上。タスクバーには影を落とさない
    const width = stage.width / PX_PER_METER;
    const top = stage.height / PX_PER_METER;
    const floor = (stage.height - stage.floorY) / PX_PER_METER;
    this.wall.scale.set(width, top - floor, 1);
    this.wall.position.set(width / 2, (top + floor) / 2, -WALL_DEPTH);
    this.placeSeatWall();
  }

  /** ウィンドウの面を、腰かけているなら手前へ、いなければ奥へ、なめらかに動かす */
  private easeSeat(seat: Ledge | null, dt: number) {
    if (seat) this.seat = seat;
    const target = seat ? 1 : 0;
    this.seatAmount += (target - this.seatAmount) * (1 - Math.exp(-dt / SEAT_WALL_EASE));
    if (!seat && this.seatAmount < 0.002) {
      this.seatAmount = 0;
      this.seat = null;
    }
  }

  /** ウィンドウの面を、ウィンドウの形・奥行きに置く */
  private placeSeatWall() {
    const seat = this.seat;
    const wall = this.seatWall;
    wall.visible = seat !== null && seat.bottom !== undefined;
    if (!seat || seat.bottom === undefined) return;
    const stage = this.stage;
    const left = clamp(seat.left, 0, stage.width);
    const right = clamp(seat.right, 0, stage.width);
    const top = clamp(seat.y, 0, stage.floorY);
    const bottom = clamp(seat.bottom, top, stage.floorY);
    if (right - left < 1 || bottom - top < 1) {
      wall.visible = false;
      return;
    }
    // 奥にあるときも、デスクトップの壁のほんの少し手前に置く（同じ影に見え、壁の影とちらつかない）
    const u = this.seatAmount * this.seatAmount * (3 - 2 * this.seatAmount);
    const depth = WALL_DEPTH - 0.002 + (-this.seatFront - WALL_DEPTH + 0.002) * u;
    wall.scale.set((right - left) / PX_PER_METER, (bottom - top) / PX_PER_METER, 1);
    const center = stage.toWorld((left + right) / 2, (top + bottom) / 2);
    wall.position.set(center.x, center.y, -depth);
    (wall.material as THREE.ShadowMaterial).opacity = SHADOW_OPACITY * (1 + (SEAT_WALL_DARKER - 1) * u);
  }
}
