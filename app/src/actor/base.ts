import * as THREE from "three";
import { BehaviorRecord, linkNumber, SETTINGS, type Link } from "../behavior-record";
import type { CharacterBody, Sit, IdleMotion } from "../character";
import { IdleClock } from "../idle";
import { LipSync } from "../lip-sync";
import type { AgentState, Emotion, PressStyle } from "../messages";
import { clamp, PX_PER_METER, Stage } from "../stage";
import { EDGE, GRAVITY, TRANSITION_RISE, TRANSITION_TIME, WALK_ACCEL, WALK_DECEL, WALK_LEAD, WALK_SPEED, stepLead } from "./timing";
import { type LowPress, type WalkPlan, castShadow, planWalk } from "./curves";
import { PatClock } from "./pat";
import { type Ledge, SitClock } from "./sit";

/** walkTo の歩き方。"instructed"（指示で歩く）と "free"（指示なしで歩く）。どちらも ani_歩く で歩く */
export type WalkPace = "instructed" | "free";
import { ThinkClock } from "./think";

/** 関節が before から now へ 1 コマ（dt 秒）で回ったときの速さ（ラジアン/秒、回る軸の向き）。速すぎるものは抑える */
function spinOf(now: THREE.Quaternion, before: THREE.Quaternion | undefined, dt: number): THREE.Vector3 {
  if (!before || dt <= 0) return new THREE.Vector3();
  const d = now.clone().multiply(before.clone().invert());
  if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w);
  const axis = new THREE.Vector3(d.x, d.y, d.z);
  const sin = axis.length();
  if (sin < 1e-6) return new THREE.Vector3();
  return axis.multiplyScalar(Math.min(SETTINGS.switch.spin, (2 * Math.atan2(sin, d.w)) / dt) / sin);
}

/** 腹ばいで押す途中で、腰がこれより下がっていたら（メートル）、足は床から離れている */
const LYING = -0.1;

// Actor の土台：いまの状態（どこにいて何をしているか）と、動きを始める・割りこむときの共通の手順。
export class ActorBase {
  /** 足もとの位置（ウィンドウの左からの CSS ピクセル） */
  x = 0;

  /** 足もとの位置に置く入れ物。キャラの体（body.object）をこの中に入れる */
  protected readonly root = new THREE.Group();
  /** まだどこにも動かされていない（最初の場所にいる） */
  protected atHome = true;
  protected walk: {
    from: number;
    to: number;
    t: number;
    time: number;
    /** 速さの変わり方（歩き出してからの時間で、進んだ距離が決まる） */
    plan: WalkPlan;
    onArrive?: (interrupted: boolean) => void;
    /** よけるための歩き（ほかの指示の歩きではない） */
    dodge?: boolean;
    /** 着く lead 秒前に一度だけ呼ぶ（歩きの終わりに、次の動きを重ねて始めるため） */
    near?: { lead: number; start: () => void };
    /** 指示のない歩き（中間アニメーションのルールで、自分から歩いている。指示が来たら、そこでやめる） */
    own?: boolean;
    /** 待機中に自分から歩き始めたか（動的待機をオフにすると、その場で止める） */
    autonomous?: boolean;
    /** この歩きに選んだつなぎ方（行動記録ファイル）。face は、進む向きへ向いて歩くか（省くと、体が決める） */
    link?: Link | null;
    face?: boolean;
  } | null = null;
  /** 歩いて動いている速さ（CSS ピクセル/秒。プラスで右。歩いていなければ 0） */
  protected walkV = 0;
  /** ほかのアプリで何かをドラッグしている（NEMU. の外で押したボタンを押したまま） */
  protected outsideDrag = false;
  /** よける動き。notice はカーソルに気づいて見ている、walk は歩いてよけている、rest はよけ終わって一息 */
  protected dodge: { phase: "notice" | "walk" | "rest"; t: number; to: number } | null = null;
  protected hopT = -1; // -1 ははねていない
  /** この回にはねる高さの倍率 */
  protected hopSize = 1;
  /** いま何をしているか（#163）と、その状態になってからの時間、状態のゆれの強さ（0〜1） */
  protected state: AgentState = "idle";
  protected stateT = 0;
  protected stateAmount = 0;
  /** いまの状態のゆれ（傾きと、はねる高さ）と、状態が変わったときのゆれ */
  protected sway = { lean: 0, tilt: 0, bob: 0 };
  protected swayFrom = this.sway;
  /** ジャンプ。t はジャンプを始めてからの時間（秒） */
  protected jumping: {
    t: number;
    finishOnLanding?: boolean;
    /** 別の高さへ跳び移るとき：跳ぶ前と着く先の、足もとの高さ（CSS ピクセル）。跳んでいる時間（秒） */
    fromY?: number;
    toY?: number;
    /** 横へ跳ぶとき：跳ぶ前と着く先の、x（CSS ピクセル） */
    fromX?: number;
    toX?: number;
    /** 横へ跳ぶとき：跳ぶ側（1 = 画面の右、-1 = 左）と、腰かけたところから跳ぶなら、その姿勢 */
    side?: 1 | -1;
    sit?: Sit | null;
    air: number;
    opening?: boolean;
    mocap?: CharacterBody["mocapJump"];
    onDone?: (interrupted: boolean) => void;
  } | null = null;
  /**
   * よじ上って立っている枠の左右の端（CSS ピクセル）。この中なら、いまの高さのまま歩ける。
   * 枠の外へ行くときは、先に床へ下りる（宙を歩かない）。ほかの動きで高さが変わったら null
   */
  standOn: { left: number; right: number } | null = null;
  /** 立っている高さ（足もと。ウィンドウの上からの CSS ピクセル）。null なら床（タスクバーの上） */
  protected ground: number | null = null;
  /** つかまれている（ドラッグされている）とき：つかんだ場所と足もとの差（CSS ピクセル）と、動かした量 */
  protected drag: {
    offX: number;
    offY: number;
    moved: number;
    originalGround: number | null;
    /** 使う人が足もとを動かしたい高さ（床より下へも。CSS ピクセル）。床より下へ押しこんだら、タスクバーの上の端に腰かける */
    wantY: number;
    /**
     * 腰かけているところを押して、まだ動かしていないとき：押した場所（CSS ピクセル）。
     * このあいだは腰かけたまま（タップなら立たない）。押した場所から離れたら、立ってつかまれる
     */
    seatedPress?: { x: number; y: number };
    /** つかむ前の returnSeat。クリックしただけなら、はなしたときに戻す */
    returnSeat?: { ledge: Ledge; x: number } | null;
  } | null = null;
  /** 使う人が回した向き（ラジアン）。足もとの真ん中を通る縦の軸で、体の入れ物ごと回す */
  protected spin = 0;
  /** Ctrl＋ドラッグで回しているとき：前のカーソルの横の位置と、動かした量（CSS ピクセル） */
  protected spinDrag: { lastX: number; moved: number } | null = null;
  /** 正面へ戻している途中 */
  protected spinBack = false;
  /** つかまれている度合い（0〜1）。ぶらさがる形に使う */
  protected held = 0;
  /** しゃがむ。t はしゃがみ始めてからの時間、hold はしゃがんでいる長さ（秒） */
  protected crouching: { t: number; hold: number; onDone?: (interrupted: boolean) => void } | null = null;
  /** ani_クリック。画面上の対象か、手もとに出しているパネルを押す */
  protected tapping: {
    t: number;
    target?: { x: number; y: number; side: 1 | -1 };
    action?: { id?: number; released: boolean };
    /** 歩きながら手を伸ばしはじめている。着いたら false */
    walking?: boolean;
    /** 体を押す側へ向ける動きの、始まり（t の値）と長さ（秒）。向きの差から決める */
    turn?: { at: number; time: number };
    touched: boolean;
    onTouch?: () => void;
    onDone?: (interrupted: boolean) => void;
  } | null = null;
  /** 見本の ani_クリック で、次に押す側（交互に替える） */
  protected tapSide: 1 | -1 = 1;
  /** スクロール。down が true なら下へ（手を下へなでる） */
  protected scrolling: {
    t: number;
    time: number;
    down: boolean;
    onDone?: (interrupted: boolean) => void;
  } | null = null;
  /** タイピング。shown はもう打った文字数、next は次の文字を打つ時刻（秒） */
  protected typing: {
    t: number;
    text: string;
    shown: number;
    next: number;
    /** 左右どちらの手で打っているか（1 文字ごとに替える） */
    hand: number;
    /** 最後に文字を打った時刻（秒） */
    lastKey: number;
    /** もう片方の手で、最後にキーを打った時刻 */
    otherKey: number;
    onKey?: (typed: string) => void;
    onDone?: (interrupted: boolean) => void;
  } | null = null;
  /**
   * ani_ポケットにしまう（pocket）：閉じたタブ・ウィンドウを、ぽんっと小さくして腰のポーチにしまう。
   * from は閉じたものがあった場所と大きさ（ウィンドウの左上からの CSS ピクセル。x・y は真ん中）。なければ頭の上の少し横に出る
   */
  protected pocketing: {
    /** pop：ani_ポケットにしまう（ぽんっと小さくして飛ばす）。fold：ani_たたんでしまう（両手でたたんで入れる） */
    style: "pop" | "fold" | "out";
    t: number;
    from: { x: number; y: number; width: number; height: number } | null;
    title: string;
    /** 手もとの紙の枚数（続けて閉じた分を重ねた束） */
    count: number;
    /** 束の端をそろえている時間（秒。たたむ版で 2 枚以上のとき） */
    align?: number;
    /** 閉じたタブが戻った：手を止めて（wait 秒）から、紙を開き直して返す（提案1） */
    back?: { wait: number; onBack: () => void } | null;
    /** 紙が縮みはじめてから届いた分。しまい終えたら、まとめてもう 1 回だけしまう。止められたら捨てる（あとから最初から演じない） */
    later: { count: number; from: { x: number; y: number; width: number; height: number } | null; title: string } | null;
    onDone?: (interrupted: boolean) => void;
  } | null = null;
  /** 体の前の透明なパネルを出しているか（裏操作モード、#187）。shown は見えている度合い、next は次に押すまでの秒 */
  protected panelOn = false;
  protected panelShown = 0;
  protected panelNext = 0;
  protected onPanelPoke?: () => void;
  /**
   * 体の横を人差し指でつつく（パネル・物理キー）。ready は腕を構えている度合い（0〜1）、push は指を出している度合い
   * （0 = 構え、1 = 触れたところ。マイナスは引いている）、bend は触れて指がたわむ度合い、aim はつつく場所のずれ（メートル）、
   * side はつつく手の側（1 = 画面の右）、quick は続けてつついている、ended は前につつき終わってからの秒
   */
  protected pokeReady = 0;
  protected pokePush = 0;
  protected pokeBend = 0;
  protected pokeAim = { x: 0, y: 0, z: 0 };
  protected pokeFrom = { x: 0, y: 0, z: 0 };
  protected pokeTo = { x: 0, y: 0, z: 0 };
  protected pokeSide: 1 | -1 = -1;
  protected pokeQuick = false;
  protected pokeEnded = 10;
  /** マウスカーソルとのかかわり方。chase は追いかける、become はカーソルになる（指先がカーソルにつく） */
  protected follow: "chase" | "become" | null = null;
  /** 後ろを向いて跳んで押すとき、近づくところから見続ける押す場所（CSS ピクセル） */
  protected gaze: { x: number; y: number; weight?: number; eyes?: number } | null = null;
  /** マウスカーソルの位置（ウィンドウの左上からの CSS ピクセル）。ウィンドウの外なら null */
  protected cursor: { x: number; y: number } | null = null;
  /**
   * 追いかける動き。idle は止まっている、approach は大きく近づく、pause は手前で立ち止まる、creep はゆっくり寄る。
   * v は横の速さ（CSS ピクセル/秒。プラスで右）、t は立ち止まってからの時間（秒）
   */
  protected chase: { phase: "idle" | "approach" | "pause" | "creep"; v: number; t: number } = {
    phase: "idle",
    v: 0,
    t: 0,
  };
  /** カーソルになって浮いている度合い（0〜1）と、床から浮いている高さ（メートル） */
  protected floating = 0;
  protected floatLift = 0;
  /** しゃがんでいる度合い（0〜1）。しゃがむときにだんだん変わる */
  protected crouchAmount = 0;
  /**
   * 押す動き。phase は rise（手を伸ばす・跳ぶ）→ hold（押したまま）→ land（戻る）。
   * style があれば、後ろを向いてジャンプで押す（phase は使わず、t の時間割で進む。updateLeap）
   */
  protected press: {
    x: number;
    y: number;
    id?: number;
    style?: PressStyle;
    /** 後ろを向いて跳ぶ前に、歩いてきた足をそろえて正面を向くまで待つ残りの時間（秒） */
    settle?: number;
    phase: "rise" | "hold" | "land";
    t: number;
    released: boolean;
    /** style の動き・低いところを押す動きで、もう onTouch を呼んだか */
    touched?: boolean;
    /** 低いところを押す動き（updateLow）。あれば phase は使わない */
    low?: LowPress;
    onTouch?: () => void;
    onDone?: (interrupted: boolean) => void;
  } | null = null;
  /** 押す動きの進み（0 = 立っている、1 = 手が押す場所に届いている） */
  protected reach = 0;
  protected lift = 0; // 床からの高さ（メートル）
  protected emotion: Emotion = "neutral";
  protected time = 0;
  /** 頭を抱える動き（ani_画面上端に頭をぶつける）の、いまの度合い。つなぎは、抱えた形も含めて覚える */
  protected bumpNow: { flinch: number; hold: number } | null = null;
  protected transition: {
    /** 始めたときの、頭を抱える度合い（覚えたポーズに、もう入っている分） */
    bump: { flinch: number; hold: number } | null;
    elapsed: number;
    /** 切り替える前の歩行方向。歩いていなければ null */
    walkDirection: number | null;
    offsetY: number;
    heightTime: number;
    /** 切り替える前の足首の位置（床の真ん中の足もと（ワールド座標）から見て。左・右の順） */
    feet: THREE.Vector3[] | null;
    /** 足を踏みかえる秒（0 なら踏みかえない）。最初のフレームで、足がどれだけ離れているかから決める */
    stepTime?: number;
    /** 切り返しで脚が届くように腰を下げた量（メートル）と、その時点の elapsed */
    turnDrop?: { depth: number; at: number };
    /** 歩き出すとき、先に下ろす足が切り替え前から浮いていた度合い */
    raised?: number;
    /** ポーズを切り替える秒。次のポーズが分かった最初のフレームで、向きの変わり方から決める */
    time?: number;
    pose: {
      object: THREE.Object3D;
      position: THREE.Vector3;
      rotation: THREE.Quaternion;
      scale: THREE.Vector3;
      /** 切り替える前の回る速さ（ラジアン/秒、回る軸の向き）。切り替えても、腕などの勢いが急に止まらないように */
      spin: THREE.Vector3;
      /** ひとつ前のコマの、次のポーズの向き */
      goal?: THREE.Quaternion;
      /** この関節を切り替える秒。次のポーズが分かった最初のフレームで、変わる角度から決める */
      time?: number;
    }[];
  } | null = null;
  /** ひとつ前のコマの関節の向き（動きを切り替えるときの勢いを出すのに使う） */
  protected readonly lastTurns = new Map<THREE.Object3D, THREE.Quaternion>();
  protected lastDt = 0;
  /** 待機の動き（何も指示がないあいだ）の時間割 */
  protected readonly idleClock: IdleClock;
  protected idle: IdleMotion | null = null;
  /** 何もしないで立っている度合い（0〜1。Motion.rest） */
  protected rest = 0;
  /** 頭を撫でられる（`pat`）の時間割 */
  protected readonly patClock = new PatClock();
  /** 考え中（ani_考え中）の時間割 */
  protected readonly thinkClock: ThinkClock;
  /** カーソルが頭の上にあって、撫でられる */
  protected overHead = false;
  /** 吹き出しでしゃべっているあいだ。待機の動きをしない */
  talking = false;
  /** 声に合わせて口を動かす（リップシンク）。声のワーカーの知らせを main.ts が渡す */
  readonly lipSync = new LipSync();
  /** ふちに腰かける（`sit`）の時間割 */
  protected readonly sitClock = new SitClock();
  /** 腰かけているあいだに来た指示：立ち上がってから始めるので、それまで終わりを知らせずに持っておく */
  protected pendingDone?: (interrupted: boolean) => void;
  /**
   * タスク（AI に任せる）のために立ち上がったときの、もとのふちと腰かけていた場所（x）。
   * タスクが終わったら、ここへ戻って座り直す。使う人が動かしたら忘れる
   */
  protected returnSeat: { ledge: Ledge; x: number } | null = null;

  /** 別の場所へ行くように指示された：タスクの途中でなければ、もとの席（タスクバーが前に出て立ったときのもの）へは戻らない */
  protected forgetSeat() {
    if (this.state === "idle" || this.state === "done") this.returnSeat = null;
  }

  constructor(
    protected readonly stage: Pick<Stage, "scene" | "width" | "height" | "floorY" | "toWorld" | "clipInside">,
    protected body: CharacterBody,
    protected readonly random = Math.random,
  ) {
    this.idleClock = new IdleClock(random);
    this.thinkClock = new ThinkClock(random);
    stage.scene.add(this.root);
    this.root.add(body.object);
    castShadow(body.object);
    stage.clipInside(body.object);
  }

  /** 頭の上の高さ（ウィンドウの上からの CSS ピクセル） */
  get headY(): number {
    return this.groundY - (this.body.height - this.body.drop + this.lift) * PX_PER_METER;
  }

  protected beginTransition() {
    if (this.time === 0) return;
    const offsetY = this.root.position.y - this.stage.toWorld(this.x, this.groundY).y;
    this.transition = {
      elapsed: 0,
      walkDirection: this.walk ? Math.sign(this.walk.to - this.walk.from) : null,
      offsetY,
      // 高いところで止めたときは、ポーズを切り替えながら元の高さへゆっくり下りる。
      // しゃがんだところから立つ（いまより上へ戻る）ときも、一瞬で伸び上がらないよう、高さに合わせてゆっくり
      heightTime: Math.max(TRANSITION_TIME, Math.sqrt((2 * Math.max(0, offsetY)) / GRAVITY), Math.max(0, -offsetY) / TRANSITION_RISE),
      // 腹ばいのときは、足が床にない。踏みかえようとすると、低い腰の下に足を押しこんで、ひざが裏返る
      feet: this.press?.low?.kind === "edge" && offsetY < LYING ? null : this.body.feet?.() ?? null,
      bump: this.bumpNow ? { ...this.bumpNow } : null,
      pose: (this.body.poseObjects ?? [this.body.object]).map((object) => ({
        object,
        position: object.position.clone(),
        rotation: object.quaternion.clone(),
        scale: object.scale.clone(),
        spin: spinOf(object.quaternion, this.lastTurns.get(object), this.lastDt),
      })),
    };
    this.body.resetMotion?.();
  }

  /** 状態を先に片づけ、次の動きを設定してから中断を通知する。 */
  protected interruptMotion(forceTransition = false): () => void {
    if (forceTransition || this.busy || this.dodge || this.chase.phase !== "idle" ||
      this.floating > 0 || this.held > 0 || this.idle || this.rest > 0 || this.patClock.motion || this.thinkClock.motion) {
      this.beginTransition();
    }
    this.patClock.stop();
    this.thinkClock.stop();
    const done = this.walk?.onArrive ?? this.press?.onDone ?? this.jumping?.onDone ?? this.crouching?.onDone ??
      this.scrolling?.onDone ?? this.tapping?.onDone ?? this.typing?.onDone ?? this.pocketing?.onDone;
    this.walk = null;
    this.press = null;
    this.jumping = null;
    this.crouching = null;
    this.scrolling = null;
    this.tapping = null;
    this.typing = null;
    this.pocketing = null;
    this.dodge = null;
    this.gaze = null;
    this.chase = { phase: "idle", v: 0, t: 0 };
    this.hopT = -1;
    this.crouchAmount = this.floatLift = this.floating = 0;
    this.rest = 0;
    // 腰かけていて、立ち上がるのを待っていた指示も、ここで止められたことにする
    const pending = this.pendingDone;
    this.pendingDone = undefined;
    const waiting = this.afterLanding;
    this.afterLanding = null;
    this.airborne = false;
    return () => {
      done?.(true);
      pending?.(true);
      waiting?.onDone?.(true);
    };
  }

  /**
   * つかまれている間は手動操作を優先する。追従は、指示された動きが終わってから再開する。
   * 腰かけているときは、はっと顔を上げて立ち上がってから始める（seated の動きは、座ったまま始める）
   */
  /** 跳んで押し終えて、まだ宙にいる */
  protected airborne = false;
  private afterLanding: { onDone?: (interrupted: boolean) => void; start: () => void; seated: boolean } | null = null;

  /** 足が着いたら、宙にいるあいだに来ていた指示を始める（毎フレーム、押す動きを進める前に呼ぶ） */
  protected startAfterLanding() {
    const next = this.afterLanding;
    if (this.airborne || !next) return;
    this.afterLanding = null;
    this.startMotion(next.onDone, next.start, next.seated);
  }

  protected startMotion(
    onDone: ((interrupted: boolean) => void) | undefined,
    start: () => void,
    seated = false,
  ) {
    if (this.dragging) {
      onDone?.(true);
      return;
    }
    // 跳んで押したあとの宙にいるあいだに来た指示は、足が着いてから始める（空中で次のポーズへ切り替わらないように）
    if (this.airborne) {
      const before = this.afterLanding;
      this.afterLanding = { onDone, start, seated };
      before?.onDone?.(true);
      return;
    }
    const notify = this.interruptMotion();
    if (this.sitClock.active && !seated) {
      // タスクの途中で立ち上がるなら、終わったら戻って座り直せるよう、腰かけていた場所を覚えておく
      const ledge = this.sitClock.ledge;
      if (ledge && !this.sitClock.rising && this.state !== "idle" && this.state !== "done") {
        this.returnSeat = { ledge, x: this.x };
      }
      this.pendingDone = onDone;
      this.sitClock.stand(true, () => {
        this.pendingDone = undefined;
        start();
      });
    } else {
      start();
    }
    notify();
  }

  /** 行動記録ファイル（動きとつなぎ方の組み合わせと、その重み）。測るときは、試す表に差しかえる */
  record = new BehaviorRecord();

  /** 指示された歩きのつなぎ方を、行動記録ファイルから選ぶ（指示あり：いまの向きと歩く向きの差 × 距離）。向きを持たない体は null */
  protected commandLink(to: number): Link | null {
    const facing = this.body.facing;
    if (facing === undefined) return null;
    const off = Math.sign(to - this.x) * (Math.PI / 2) - facing;
    return this.record.pick("command", Math.abs(Math.atan2(Math.sin(off), Math.cos(off))), Math.abs(to - this.x) / PX_PER_METER, this.random);
  }

  /** pace は WalkPace。own は、指示のない歩き（自分から歩く）で、lead は歩き出す前に行き先を見る時間（秒。省くと、つなぎ方から決める） */
  protected startWalk(x: number, onArrive?: (interrupted: boolean) => void, pace: WalkPace = "instructed", own?: { lead: number }) {
    this.atHome = false;
    if (!own && pace !== "free") this.forgetSeat();
    const to = this.clampX(x);
    // 同じ向きへ歩いている途中なら、いまの速さのまま続ける（いったん止まらない）
    const going = Math.sign(this.walkV) === Math.sign(to - this.x) ? Math.abs(this.walkV) : 0;
    const plan = planWalk(Math.abs(to - this.x), WALK_SPEED, going, WALK_ACCEL, WALK_DECEL);
    // しゃがんだところから歩き出すときは、立ち上がってから歩く（立ちながら足がすべらないように）
    const rise = this.transition ? Math.max(0, this.transition.heightTime - TRANSITION_TIME) : 0;
    // 立っているところから歩き出すときは、先に行き先を見て、体を向けはじめる
    const link = own ? null : this.commandLink(to);
    // 進む向きへ向いて歩くときは、残る足へ体重を移して、進む側の足を踏みかえるまで、足もとを動かさない（体だけが先にすべって見えないように）
    const wanted = own ? own.lead : linkNumber(link, "lead", WALK_LEAD);
    const facing = this.body.facing;
    const off = facing === undefined || link?.id === "side-step" ? null : Math.sign(to - this.x) * (Math.PI / 2) - facing;
    const lead = going > 0 ? 0 : off === null ? wanted : Math.max(wanted, stepLead(Math.abs(Math.atan2(Math.sin(off), Math.cos(off)))));
    this.walk = { from: this.x, to, t: -rise - lead, time: plan.time, plan, onArrive, own: !!own, autonomous: pace === "free", link,
      face: link?.id === "side-step" ? false : link?.id === "turn-walk" ? true : undefined };
  }

  /** 立っている高さ（足もと。ウィンドウの上からの CSS ピクセル）。床より下にはならない */
  get groundY(): number {
    return Math.min(this.ground ?? this.stage.floorY, this.stage.floorY);
  }

  /** つかまれて動かされているか（腰かけたまま押しているだけのあいだは入れない） */
  protected get dragging(): boolean {
    return this.drag !== null && !this.drag.seatedPress;
  }

  /** ほかの指示の動きをしているか。このあいだは、よけない */
  protected get busy(): boolean {
    return this.dragging || this.follow === "become" || this.walk !== null || this.commandActive;
  }

  protected get commandActive(): boolean {
    return (
      (this.walk !== null && !this.walk.dodge && !this.walk.own) ||
      this.press !== null ||
      this.typing !== null ||
      this.pocketing !== null ||
      this.scrolling !== null ||
      this.tapping !== null ||
      this.jumping !== null ||
      this.crouching !== null ||
      this.hopT >= 0
    );
  }

  protected clampX(x: number): number {
    const w = this.stage.width;
    return clamp(x, Math.min(EDGE, w / 2), Math.max(w - EDGE, w / 2));
  }
}
