import * as THREE from "three";
import type { CharacterBody, IdleAct, IdleMotion, Low, Motion, Sit } from "./character";
import { CueBoard, cueFacing, type CuePose } from "./cue-board";
import type { AgentState, Emotion, PressStyle, Reaction } from "./messages";
import { isLateNight } from "./characters/face";
import { FEELING_EMOTION, readFeelings, type Feeling, type FeelingLine } from "./characters/feelings";
import { clamp, PX_PER_METER, SIZE } from "./stage";
import {
  CROUCH_DOWN,
  CROUCH_HOLD,
  CROUCH_UP,
  DRAG_START,
  EDGE_LIP,
  HOP_TIME,
  HOP_VARY,
  JUMP_AIR,
  JUMP_CROUCH,
  JUMP_HEIGHT,
  JUMP_LAND,
  KEY_INTERVAL,
  LEAP_MIN,
  LOW_MARGIN,
  PANEL_READY,
  PRESS_CLICK_RADIUS,
  REST_DELAY,
  REST_IN,
  REST_OUT,
  SCROLL_STROKE,
  SCROLL_TIME,
  SCROLL_TURN_TIME,
  POINT_CONTACT,
  POINT_ELBOW_KEEP,
  POINT_REACH,
  POINT_RETURN_TIME_SCALE,
  POINT_SNAP,
  POINT_STAGES,
  POINT_TURN,
  POINT_WALK_LEAD,
  WALK_LEAD,
  POINT_WINDUP,
  POINT_WITHDRAW,
  POKE,
  POKE_AGAIN,
  POKE_COCK,
  POKE_OVERSHOOT,
  TAP_HOLD,
  TRANSITION_TIME,
  TRANSITION_TURN,
  TYPE_READY,
} from "./actor/timing";
import { type HopShape, hopAt, castShadow, easeClick, smooth } from "./actor/curves";
import { turnToward } from "./characters/motion";
import { POCKET_FOLD_TIME, FOLD_FLY, FOLD_JOIN_UNTIL, FOLD_STORED } from "./characters/pocket-fold-pose";
import { OPEN_TIME, openTabTimeline, type OpenTabPop } from "./characters/open-tab-pose";
import { POCKET_TIME, POCKET_JOIN_UNTIL, POCKET_STORED, popTimeline, type PocketPop } from "./characters/pocket-pose";
import { FollowActor } from "./actor/follow";
import type { WalkPace } from "./actor/base";
import { CursorWatch } from "./actor/watch";
import type { GroovePart } from "./actor/groove-parts";
import { GrooveClock, type GrooveKind, type GrooveMix, type Ride, type SongChoice } from "./actor/groove";
import { Links } from "./actor/links";
import { linkNumber, SETTINGS } from "./behavior-record";
import type { DeskWindow } from "./desk";
import { HeadphoneClock } from "./actor/headphones";
import type { Music } from "./backend";
import type { Dance, DancePart } from "./dance/dance";
import type { PatEvent } from "./actor/pat";
import { type Scene, SceneClock } from "./actor/scene";
import { AIR_LEDGE, FLOOR_LEDGE, type Ledge, SeatTurns } from "./actor/sit";

// アプリ側の共通の口。指示（歩く・押す・しゃべる・表情など）を受け取り、いつ・どこへ・何をしているかを決める。
// 見せ方（骨を回す・形を変える）は、キャラの体（character.ts の CharacterBody）に任せる。
// 決めた理由は docs/decisions/010-characters.md。

// 動きごとの中身は actor/ に分けてある（base.ts 土台、press.ts 押す、follow.ts カーソルとのかかわり、timing.ts 時間、curves.ts 曲線）。

/** デスクトップの上のキャラ。舞台の床の上に立ち、指示された動きをする。見た目はキャラの体（body）が決める */
/** いまの動きの名前（motionNames）。用語辞書の ani_ に合わせる */
const PRESS_NAMES: Record<PressStyle, string> = { stretch: "ani_背伸びジャンプで押す", leap: "ani_大ジャンプで押す" };
const LOW_NAMES: Record<Low["kind"], string> = {
  squat: "ani_しゃがんで押す",
  edge: "ani_腹ばいで押す",
  drop: "ani_飛び降りて押す",
};
/** ポーチの動き */
const POCKET_NAMES = { pop: "ani_ポケットにしまう", fold: "ani_たたんでしまう", out: "ani_タブを開く" } as const;
const IDLE_NAMES: Record<IdleAct, string> = {
  look: "ani_きょろきょろ",
  shift: "ani_体重移動",
  yawn: "ani_あくび",
  stretch: "ani_のび",
  neck: "ani_首回し",
  toeTap: "ani_つま先トントン",
  scratch: "ani_頭かき",
  phone: "ani_スマホ",
  doze: "ani_居眠り",
  startle: "ani_はっと気づく",
  swing: "ani_足ぶらぶら",
  // 名前がまだないので、コードでの名前で出す（docs/motions.md の「名前のない動き」）
  reachFront: "reachFront",
  sigh: "sigh",
  deepBreath: "deepBreath",
  heelTap: "heelTap",
  cough: "cough",
  fingerPlay: "fingerPlay",
  wallLean: "wallLean",
  handsBack: "handsBack",
  kneeHug: "kneeHug",
  compare: "compare",
  footTest: "footTest",
  palmWait: "palmWait",
  findLine: "findLine",
  nodOff: "nodOff",
  sitSwingBack: "ani_後ろに手をついてぶらぶら",
  claspBehind: "ani_手を後ろで組んで立つ",
  gazeUp: "ani_ぼんやり見上げる",
  peekDown: "ani_かがんでのぞきこむ",
  lookUpHigh: "ani_上を見上げる",
  crossLookUp: "ani_腕を組んで見上げる",
};
/**
 * 腰かけているあいだに見せる待機の動き（上半身だけの動きと、座り専用の動き）。脚で立つ動き（体重移動・つま先トントン・かかとトントン）と、
 * ふちについた手を離して体の前で組む立ったしぐさは外す
 */
const SEATED_IDLE: ReadonlySet<IdleAct> = new Set<IdleAct>([
  "look", "yawn", "stretch", "neck", "scratch", "phone", "doze", "startle", "swing", "sigh", "deepBreath", "nodOff",
  "fingerPlay", "palmWait", "findLine",
  "handsBack", "kneeHug", "compare", "sitSwingBack",
]);
/**
 * AI に任せた操作のあとの動き（#171）で見せる待機の動き。専用の動きはまだないので、近い待機の動きで見せる。
 * うまくいった（success）は ani_はねる（hop）
 */
const REACTION_ACTS: Record<Exclude<Reaction, "success">, IdleAct> = {
  failure: "scratch",
  waiting: "toeTap",
  search: "look",
};
/** 座り専用の待機の動き。立っているときは選ばない */
const SIT_ONLY_IDLE: ReadonlySet<IdleAct> = new Set<IdleAct>(["swing", "nodOff", "handsBack", "kneeHug", "sitSwingBack"]);
/** 画面の端からこれより近ければ、寄りかかれる（メートル） */
const WALL_NEAR = 0.36;
/** 待ち時間を飛ばして確かめるとき、マウスが動いても、いないときの動きを見せる長さ（秒） */
const SKIP_ALONE = 20;
/** 話していないときに、表情を残しておく長さ（秒） */
const EMOTION_LINGER = 4;
/** チャットの返事のあと、その気分が顔に残る長さ（秒） */
const MOOD_LINGER = 40;
/** 声の調子に合わせた顔を、返事を待つあいだ残す長さ（秒） */
const FEEL_LINGER = 12;
/** 返事で大げさな顔（大はしゃぎ・ハートの目など）をしたら、次にするまで空ける長さ（秒）。続くと落ち着かない */
const BURST_GAP = 120;
/** 曲の途中で話しかけられて、返事を待って聞いている長さの上限（秒）。返事が来なくても、ここで曲に戻る */
const LISTEN_LIMIT = 45;
/** 返事を話し終えてから、曲に戻るまで（秒） */
const LISTEN_AFTER = 3;
/** 名前を呼ばれて、聞く体勢でいる長さ（秒）。hear/hail.rs の ATTEND と同じ */
const ATTEND_SECONDS = 12;
/** 束の端をそろえ始めるとき（たたむ版の時刻）と、その長さ（秒） */
const ALIGN_AT = 0.8;
const ALIGN_TIME = 0.6;
/** 状態（考え中・確認待ちなど）が変わったとき、前の状態の体の傾きから移る時間（秒） */
const SWAY_SWITCH = 0.4;
/** 閉じたタブが戻ったとき、手を止める長さ（秒）と、紙を開き直し終えるとき（たたむ版の時刻） */
const BACK_PAUSE = 0.4;
const BACK_AT = 0.72;
/** ドラッグで離したとき、腰（お尻）がふちからこれだけの範囲（メートル。上・下）にあれば、そのふちに腰かける */
const SIT_SNAP_ABOVE = 0.3;
const SIT_SNAP_BELOW = 0.2;
/** ふちの両端から、これだけ内側に腰かける（メートル） */
const SIT_MARGIN = 0.18;
/** 地面認識モードで、乗っているウィンドウがこれだけ（CSS ピクセル）動いたら、使う人が動かしはじめたとみて飛び降りる（#451） */
const MOVED = 3;
/** 飛び降りるとき、横へ跳ぶ距離（NEMU. の横幅の何倍か） */
const JUMP_OFF_DISTANCE = 0.8;
/** 腰かけたところから飛び降りるとき、上へはずむ高さ（メートル）と、跳んでいるあいだのどこまでで脚を伸ばしきるか（0〜1） */
const SEAT_JUMP_HEIGHT = 0.17;
const SEAT_JUMP_RELEASE = 0.36;
/** 体が正面・真後ろから、これだけ横（向きの x）を向いていたら、その側を向いているとみなす */
const FACING_SIDE_MIN = 0.2;
/** 地面が入っているウィンドウ（ウィンドウの中の地面は window、ウィンドウの上のふちは id がウィンドウのハンドル） */
const windowOf = (l: Ledge): number => l.window ?? l.id;
/** タスクが終わってから、もとのふちへ戻って座り直すまで（秒） */
const RETURN_DELAY = 1.6;
/** 手が届く前と、クリックを送ったあとに、クリックを下のアプリに通しておく時間（秒） */
const CLICK_BEFORE = 0.3;
const CLICK_AFTER = 0.2;
/** 指示なしで歩くとき、これより近ければ歩かない（メートル） */
const STROLL_MIN = 0.12;
/** 頭をぶつけた反応の時間割（秒） */
const HEAD_BUMP = { flinch: 0.06, reach: 0.32, release: 1.25, end: 2.05 };
/** 踊るところごとの名前 */
const DANCE_NAMES: Record<DancePart, string> = { full: "ani_曲に合わせてフルで踊る", hype: "ani_曲に合わせてサビだけ踊る", some: "ani_曲に合わせて一部だけ踊る" };
/** 状態ごとの体のゆれ。できたは ani_はねる で見せるので、ここには入れない */
const STATE_NAMES: Partial<Record<AgentState, string>> = {
  thinking: "ani_考え中",
  working: "ani_作業中",
  waiting: "ani_確認待ち",
  trouble: "ani_困った",
};

/** 動きを切り替えるとき、足の置き場所がこれ（メートル）より変わるなら、滑らせずに踏みかえる */
const STEP_FAR = 0.06;
/** 切り返しで下げた腰を元の高さへ戻す時間（秒） */
const TURN_RISE_TIME = 0.2;
const NO_LEGS: ReadonlySet<THREE.Object3D> = new Set();

export class Actor extends FollowActor {
  private readonly cueBoard = new CueBoard();
  /** 近くのカーソルを見る度合い */
  private readonly watch = new CursorWatch();
  /** 曲に合わせて揺れる（groove）の時間割 */
  private readonly grooveClock = new GrooveClock();
  /** 曲に乗るのに脚と腕を使うか（1）、腰かけて上半身だけか（0） */
  private grooveLegs: 0 | 1 = 1;
  private grooveWasOk = false;
  /** 中間アニメーションのルール（指示のないあいだに、何を気にして、次に何をするか） */
  readonly links: Links;
  /**
   * 地面認識モード（#332）。オンのあいだは宙に立たない：宙で離された・宙へ移動した・乗っている地面がなくなった・地面の端から外へ出たら、
   * 真下のいちばん近い地面（ウィンドウのふち・ウィンドウの中の地面・床）へ落ちる。乗っている地面が動いたら、いっしょに動く
   */
  groundMode = false;
  /**
   * 地面認識モードで、ウィンドウの中の地面を 1 回は読み終えたか（main.ts が入れる）。
   * 読み終える前に落とすと、途中のツールバーなどを素通りして床まで落ちるので、それまでは落とさない
   */
  groundReady = false;
  /** 地面認識モードで、いま立っている地面（床・よじ上った枠の上では null） */
  private foot: Ledge | null = null;
  private readonly headphoneClock = new HeadphoneClock();

  constructor(...args: ConstructorParameters<typeof FollowActor>) {
    super(...args);
    this.links = new Links(this.linkBody(), this.random);
    this.root.add(this.cueBoard.object);
    // 曲が鳴り始めたら、待機の動きをやめる（スマホ・居眠り中なら、はっと気づく）
    this.grooveClock.onSongStart = () => this.idleClock.wake(true);
  }

  private dynamicIdle = true;

  setDynamicIdle(enabled: boolean) {
    if (this.dynamicIdle === enabled) return;
    this.dynamicIdle = enabled;
    if (enabled) return;
    if (this.walk?.autonomous) this.interruptMotion()();
  }

  /** デバッグ用：待機の動きが出る頻度（倍率。src/idle.ts の IDLE_FREQUENCY） */
  setIdleFrequency(frequency: number) {
    this.idleClock.frequency = frequency;
  }

  /** 中間アニメーションのルール（links）から見た、この体 */
  private linkBody(): ConstructorParameters<typeof Links>[0] {
    const actor = this;
    return {
      get x() { return actor.x; },
      get facing() { return actor.body.facing; },
      get record() { return actor.record; },
      room: () => actor.room(),
      stroll: (x, lead, onArrive) => actor.stroll(x, lead, onArrive),
    };
  }

  /** 自分から x へ歩いてよいか：使う人が作業している場所へは行かない・横切らない（main.ts が入れる。keep-clear.ts） */
  clearWay: (x: number) => boolean = () => true;

  /** いまの高さのまま歩いて行ける範囲（CSS ピクセル）。宙に立っているときは、歩かない */
  room(): { left: number; right: number } {
    if (this.groundY >= this.stage.floorY - 1) return { left: this.clampX(-Infinity), right: this.clampX(Infinity) };
    const margin = SIT_MARGIN * PX_PER_METER;
    const foot = this.foot?.open?.find(([a, b]) => this.x >= a && this.x <= b) ?? (this.foot && [this.foot.left, this.foot.right]);
    const [left, right] = foot ?? (this.standOn ? [this.standOn.left, this.standOn.right] : [this.x, this.x]);
    if (right - left < margin * 2) return { left: this.x, right: this.x };
    return { left: this.clampX(left + margin), right: this.clampX(right - margin) };
  }

  /** 指示なしで、少し歩く（自分から少し歩く・気になったものへ近づく）。歩けなければ false */
  private stroll(x: number, lead: number, onArrive: (interrupted: boolean) => void): boolean {
    const to = this.clampX(x);
    if (this.busy || this.dodge || this.sitClock.active || Math.abs(to - this.x) < STROLL_MIN * PX_PER_METER) return false;
    if (!this.clearWay(to)) return false;
    this.startWalk(to, onArrive, "free", { lead });
    return true;
  }

  /** 新しく開いたウィンドウに気づく（指示なしで目的あり）。居眠り中は気づかない */
  noticeWindow(w: DeskWindow) {
    this.notice(() => this.links.noticeWindow(w));
  }

  /** 画面の中の (x, y)（CSS ピクセル）に気づく（確かめるため） */
  noticeAt(x: number, y: number) {
    this.notice(() => this.links.notice({ x, y }));
  }

  /** 眠っていない・ほかの動きをしていない */
  private get mayNotice(): boolean {
    const act = this.idle?.act;
    return act !== "doze" && act !== "nodOff" && !this.busy && !this.dragging;
  }

  /** 新しく開いたウィンドウに気づけるか（heed.ts） */
  get canNotice(): boolean {
    return this.mayNotice && this.links.ready;
  }

  private notice(start: () => boolean) {
    const act = this.idle?.act;
    if (!this.mayNotice || !start()) return;
    // していた待機の動きは、そこでやめる
    if (act) this.idleClock.drop(act);
  }

  /** 使う人が聞いている曲の様子（#204）。Rust から 0.1 秒ごとに届く */
  setMusic(music: Music) {
    this.liveMusic = music;
    // 別の曲になったら、前の曲で決めたことは忘れる（同じ曲を止めて戻したときは、続ける）
    if (music.playing && this.songChoice && music.round !== this.songChoice.round) this.songChoice = null;
    // 見本を踊っているあいだは、本物の曲と入れかわり続けないよう、最後の様子だけ持っておく
    if (!this.grooveSample) this.grooveClock.setMusic(music);
  }

  private songChoice: { what: SongChoice; round: number | undefined } | null = null;
  /** ネムが、いま流れている曲をどうするか決めた（dance-choice.ts）。その曲が終わるまで続く。null で、曲の設定のとおりに戻す */
  chooseSong(what: SongChoice | null) {
    this.songChoice = what && this.liveMusic ? { what, round: this.liveMusic.round } : null;
  }
  /** いまの曲で決めてあること */
  get chosenSong(): SongChoice | null {
    return this.songChoice?.what ?? null;
  }
  /** 流れている曲が、何回めに聞く曲か（曲が替わったかを見る） */
  get songRound(): number | undefined {
    return this.liveMusic?.round;
  }
  /** 流れている曲に、覚えている踊りがあるか */
  get knowsSongDance(): boolean {
    return this.hearsMusic && this.grooveClock.find(this.liveMusic?.dance) !== null;
  }
  /** 流れている曲に、どれだけ乗るか（heed.ts）。null で、必ず乗る（前のまま） */
  rideMusic(how: Ride | null) {
    this.grooveClock.ride = how;
  }
  /** 曲に合わせて、いま何をしているか */
  get musicMove(): "dance" | "groove" | null {
    return this.grooveClock.inDance ? "dance" : this.grooveClock.moving ? "groove" : null;
  }

  /** 覚えた踊り（設定の「ネムの踊り」） */
  setDances(dances: readonly Dance[]) {
    this.grooveClock.setDances(dances);
  }
  /** 腰かけられるウィンドウの上のふち（バックエンドが知らせる。setLedges）。床（タスクバーの上の端）は入れない */
  private ledges: readonly Ledge[] = [];
  /** 前のコマの、腰かけている様子 */
  private sitMotion: Sit | null = null;
  /** 最後に向いた側（1 = 画面の右、-1 = 左）。まだ横を向いていなければ null */
  private facingSide: 1 | -1 | null = null;
  private readonly facingVector = new THREE.Vector3();
  /** タスクが終わって、もとのふちへ戻るまで待っている時間（秒） */
  private returnQuiet = 0;
  /** 腰かけきったら見せる待機の動き（座り専用の動きを、立っているときに頼まれた） */
  private idleAfterSit: IdleAct | null = null;
  /** 待機の場面（使う人が、かまっている・となりで PC を使っている・いない） */
  private readonly sceneClock = new SceneClock();
  /** 指示がないあいだに、自分から座る・立つ */
  private readonly seatTurns = new SeatTurns(this.random);
  /** 自分から座った（使う人が座らせた・置いたのではない）。自分から立ち上がる途中も */
  private seatOwn = false;
  /** タスクバーが体より前に出ているか（スタートを開いているあいだなど）。床に腰かけると、下ろした脚が隠れる */
  private taskbarOver = false;
  /** AI に任せた操作のあとの動き（#171）として見せている待機の動き。終わったら null */
  private reaction: IdleAct | null = null;
  private headBumpTime: number | null = null;
  private headAtCeiling = false;
  /** 頭頂が新しく画面上端に触れたコマで呼ぶ */
  onHeadBump?: () => void;

  /** キャラの体を替える。前の体は捨てる。動きの途中でも、そのまま新しい体で続ける */
  setBody(body: CharacterBody) {
    this.transition = null;
    this.headBumpTime = null;
    this.headAtCeiling = false;
    this.root.remove(this.body.object);
    this.body.dispose();
    this.body = body;
    this.root.add(body.object);
    castShadow(body.object);
    this.stage.clipInside(body.object);
    this.root.updateMatrixWorld(true);
    body.reset?.();
  }

  /** 床から浮いている高さ（メートル。ジャンプ・カーソルになって浮く分・体の動きで浮いた分の合計）。影を落とすのに使う */
  get liftHeight(): number {
    return this.lift;
  }

  /** ani_クリック で押すところ（人型なら右手の指先）がいまある場所（ウィンドウの左上からの CSS ピクセル）。なければ null */
  get typedThisFrame(): boolean {
    const p = this.typing;
    return p !== null && p.shown > 0 && p.t === p.lastKey;
  }

  /** 最後の文字まで打ち終わって、手を戻しはじめたか（検索欄をその場に残すのに使う） */
  get typingFinished(): boolean {
    const p = this.typing;
    return p !== null && p.shown >= [...p.text].length;
  }

  typingTip(side: "left" | "right") {
    const tip = this.body.typingTip?.(side);
    return tip ? { x: tip.x * PX_PER_METER, y: this.stage.height - tip.y * PX_PER_METER } : null;
  }

  /**
   * ani_ポケットにしまう で、画面の上に重ねて描く紙ときらきら（pocket-view.ts）。していなければ null。
   * from は紙が出る場所（閉じたものがなければ、頭の上の少し横）、pouch は飛びこむポーチの口（どれも CSS ピクセル）
   */
  get pocketView(): {
    pop: PocketPop | null;
    /** ani_たたんでしまう：紙が手もとへ飛ぶ進み（0〜1。1 で 3D の紙に替わる）と、受け取る両手のあいだ */
    fold: { fly: number; hands: { x: number; y: number } } | null;
    /** openTab（#344）：ポーチから出した粒が、from（投げる先）へ飛んで紙に広がる様子 */
    out: OpenTabPop | null;
    title: string;
    /** 手もとの紙の枚数（続けて閉じた分を重ねた束） */
    count: number;
    from: { x: number; y: number; width: number; height: number };
    pouch: { x: number; y: number };
  } | null {
    const p = this.pocketing;
    if (!p) return null;
    const toScreen = (v: THREE.Vector3) => ({ x: v.x * PX_PER_METER, y: this.stage.height - v.y * PX_PER_METER });
    const spot = this.body.pouchSpot?.();
    const pouch = spot ? toScreen(spot) : { x: this.x, y: this.groundY - this.body.height * 0.45 * PX_PER_METER };
    const from = p.from ?? { x: this.x - 90 * SIZE, y: this.headY - 110 * SIZE, width: 220 * SIZE, height: 150 * SIZE };
    if (p.style === "fold") {
      const hands = this.body.holdSpot?.();
      const fly = clamp((p.t - FOLD_FLY[0]) / (FOLD_FLY[1] - FOLD_FLY[0]), 0, 1);
      return { pop: null, fold: { fly, hands: hands ? toScreen(hands) : pouch }, out: null, title: p.title, count: p.count, from, pouch };
    }
    if (p.style === "out") return { pop: null, fold: null, out: openTabTimeline(p.t), title: p.title, count: p.count, from, pouch };
    return { pop: popTimeline(p.t), fold: null, out: null, title: p.title, count: p.count, from, pouch };
  }

  get fingertip(): { x: number; y: number } | null {
    const tip = this.body.fingertip();
    return tip ? { x: tip.x * PX_PER_METER, y: this.stage.height - tip.y * PX_PER_METER } : null;
  }

  /** 体と伸ばした手のいちばん上（ウィンドウの上からの CSS ピクセル）。キャンバスをここまで写す */
  get topY(): number {
    return this.groundY - (this.body.top + this.lift) * PX_PER_METER;
  }

  /** 体の前の手より少し下の高さ（ウィンドウの上からの CSS ピクセル）。打った文字などを手もとに出すのに使う */
  get handY(): number {
    return this.groundY - (this.body.handHeight - this.body.drop + this.lift) * PX_PER_METER;
  }

  get cueBounds() {
    return this.cueBoard.bounds(this.stage.height);
  }

  /**
   * 足もとより下へ伸ばした手のいちばん下（ウィンドウの上からの CSS ピクセル）。キャンバスをここまで写す。
   * 腹ばいで手を下へ伸ばしているあいだと、しゃがんで足もとより下へ手を伸ばしているあいだだけ。伸ばしていなければ -Infinity
   */
  get bottomY(): number {
    const p = this.press;
    const low = p?.low && (p.low.kind === "edge" || p.y > this.groundY) ? p.y + LOW_MARGIN : -Infinity;
    // 腰かけているときは、ふちの下へ下ろした脚の先まで
    return Math.max(low, this.sitAmount > 0 ? this.feetY + LOW_MARGIN : -Infinity);
  }

  /**
   * 体のいちばん下（ウィンドウの上からの CSS ピクセル）。ふつうは足もと（groundY）。
   * 腰かけているときは、ふちの下へ下ろした足の先
   */
  get feetY(): number {
    return this.groundY + this.sitAmount * this.seatHang * PX_PER_METER;
  }

  // ---- ふちに腰かける（sit） ----

  /** 床かウィンドウのふちに腰かけていて、眠れる（宙の見えない足場では眠らない） */
  private get canSleep(): boolean {
    return this.sitClock.seated && this.sitClock.ledge !== null && this.sitClock.ledge.id !== AIR_LEDGE;
  }

  /** 腰を下ろしている度合い（0〜1） */
  private get sitAmount(): number {
    return this.sitMotion?.k ?? 0;
  }

  /** 腰かけたとき、体が下がる長さ（メートル） */
  protected get seatHeight(): number {
    return this.body.seatHeight ?? this.body.height * 0.45;
  }

  /** 腰かけたとき、ふちより下に下がる脚の長さ（メートル） */
  private get seatHang(): number {
    return this.body.seatHang ?? this.body.height * 0.3;
  }

  /** 腰かけたとき、ふちの前の面が腰の真ん中からどれだけ手前にあるか（メートル） */
  get seatDepth(): number {
    return this.body.seatDepth ?? this.body.height * 0.1;
  }

  /** 腰かけている（腰かける途中・立ち上がる途中も含む） */
  get sitting(): boolean {
    return this.sitClock.active;
  }

  /** 腰かけている・腰かける途中（立ち上がる途中は入れない） */
  get seated(): boolean {
    return this.sitClock.active && !this.sitClock.rising;
  }

  /** 腰かけているウィンドウ（影をその面に落とす）。床・宙の足場に座っている・立ち上がる途中・座っていないなら null */
  get seatWindow(): Ledge | null {
    const ledge = this.sitClock.ledge;
    return ledge && ledge.id > 0 && ledge.bottom !== undefined && !this.sitClock.rising ? ledge : null;
  }

  /**
   * タスクバーが体より前に出た・もとに戻ったのを知らせる。出ているあいだは、タスクバーに腰かけると脚が隠れるので、
   * 立って待ち、戻ったら座り直す（updateTaskbarOver）
   */
  setTaskbarOver(over: boolean) {
    this.taskbarOver = over;
  }

  /** 床（タスクバーの上の端）のふち */
  private get floorLedge(): Ledge {
    return { id: FLOOR_LEDGE, left: 0, right: this.stage.width, y: this.stage.floorY };
  }

  /**
   * 腰かけられるウィンドウの上のふちを知らせる（ウィンドウを動かした・閉じたときも）。
   * 腰かけているウィンドウが動いたら、いっしょに動く。なくなったら（閉じた・最小化した）、床へ落ちる
   */
  setLedges(ledges: readonly Ledge[]) {
    this.ledges = ledges;
    this.followFoot(ledges);
    const r = this.returnSeat;
    if (r && r.ledge.id > 0) {
      const now = ledges.find((l) => l.id === r.ledge.id);
      if (now) this.returnSeat = { ledge: now, x: r.x + now.left - r.ledge.left };
    }
    const seat = this.sitClock.ledge;
    if (!seat || seat.id <= 0 || this.dragging) return;
    const now = ledges.find((l) => l.id === seat.id);
    if (!now) {
      this.fallOff();
      return;
    }
    if (this.groundMode && Math.abs(now.left - seat.left) + Math.abs(now.y - seat.y) >= MOVED) {
      // 地面認識モードでは、腰かけているウィンドウが動きはじめたら、立って飛び降りる（#451）
      this.sitClock.stop();
      this.returnSeat = null;
      this.jumpOff(windowOf(now), ledges);
      return;
    }
    this.sitClock.ledge = now;
    if (now.left !== seat.left || now.y !== seat.y) {
      this.x += now.left - seat.left;
      this.ground = now.y;
    }
    if (this.x < now.left - 4 || this.x > now.right + 4) this.fallOff();
    // 腰かけているところが前のウィンドウに隠れたら、閉じたときと同じく床へ落ちる（宙に座って見えないように）
    else if (!this.sitClock.rising && !(now.open ?? [[now.left, now.right]]).some(([a, b]) => this.x >= a - 2 && this.x <= b + 2)) {
      this.fallOff();
    }
  }

  /** 地面認識モードで、立っている地面が動いたら、いっしょに動く（なくなったら、次のフレームの keepGrounded が落とす） */
  private followFoot(ledges: readonly Ledge[]) {
    const foot = this.foot;
    if (!foot) return;
    const now = ledges.find((l) => l.id === foot.id);
    this.foot = now ?? null;
    if (!now || this.drag || this.sitClock.active || this.jumping) return;
    if (this.ground === null || Math.abs(this.ground - foot.y) > 6) return;
    const dx = now.left - foot.left;
    if (dx === 0 && now.y === foot.y) return;
    // 使う人がウィンドウを動かしはじめたら、いっしょに動かずに飛び降りる（#451）。AI が押しているあいだは、ついていく
    if (!this.press && Math.abs(dx) + Math.abs(now.y - foot.y) >= MOVED) {
      this.jumpOff(windowOf(now), ledges);
      return;
    }
    this.x += dx;
    this.ground = now.y;
    if (this.walk) {
      this.walk.from += dx;
      this.walk.to += dx;
    }
  }

  /**
   * 地面認識モード：乗っているウィンドウ（win）が動きはじめた。向いている側の横へ跳んで、
   * そのウィンドウ以外の、真下のいちばん近い地面（なければ床）に着地する（#451）
   */
  private jumpOff(win: number, ledges: readonly Ledge[]) {
    const from = this.groundY;
    // 向いている側（正面のときは最後に向いた側）へ、NEMU. の横幅の 80% だけ跳ぶ。画面の端では、画面の中に収める（#532）
    const side = this.facingSide ?? this.sitClock.face;
    const toX = this.clampX(this.x + side * JUMP_OFF_DISTANCE * this.body.width * PX_PER_METER);
    const below = this.landingLedge(ledges, toX, from, win);
    const toY = below ? below.y : this.stage.floorY;
    const notify = this.interruptMotion(true);
    const seat = this.sitMotion && this.sitMotion.k > 0 ? { ...this.sitMotion } : null;
    if (seat && this.transition) this.transition.heightTime = JUMP_CROUCH;
    this.standOn = null;
    this.foot = below;
    this.atHome = false;
    const meters = Math.max(0, toY - from) / PX_PER_METER;
    this.jumping = { t: 0, fromY: from, toY, fromX: this.x, toX, side, sit: seat, air: JUMP_AIR + 0.2 * Math.sqrt(meters) };
    notify();
  }

  /** 地面認識モードで、いま立っている地面の id。床なら 0（FLOOR_LEDGE）、よじ上った枠の上など分からないときは null */
  get footId(): number | null {
    if (this.groundY >= this.stage.floorY - 1) return FLOOR_LEDGE;
    return this.foot?.id ?? null;
  }

  /** 足もと（x, y）を支えている地面（ウィンドウのふち・ウィンドウの中の地面）。なければ null */
  private supportAt(x: number, y: number): Ledge | null {
    return (
      this.ledges.find(
        (l) => Math.abs(l.y - y) <= 6 && (l.open ?? [[l.left, l.right]]).some(([a, b]) => x >= a - 2 && x <= b + 2),
      ) ?? null
    );
  }

  /**
   * 地面認識モード：宙に立っていたら、真下のいちばん近い地面へ落ちる。毎フレーム呼ぶ。
   * つかまれている・跳んでいる・よじ上っている・飛んでいる・押している・腰かけているあいだは見ない（その動きが終わってから見る）
   */
  private keepGrounded() {
    if (!this.groundMode) {
      this.foot = null;
      return;
    }
    if (!this.groundReady) return;
    if (this.drag || this.spinDrag || this.jumping || this.press || this.sitClock.active) return;
    const y = this.groundY;
    if (y >= this.stage.floorY - 1) {
      this.foot = null;
      return;
    }
    const on = this.supportAt(this.x, y);
    if (on) {
      this.foot = on;
      return;
    }
    // よじ上った枠（アイコン・ボタンなど）の上は、その枠の中なら立っていてよい
    const s = this.standOn;
    if (s && this.x >= s.left - 2 && this.x <= s.right + 2) return;
    this.dropToGround();
  }

  /** 指定した x の真下で着地できる、いちばん近い足場。飛び降りでは元のウィンドウを除く。 */
  private landingLedge(ledges: readonly Ledge[], x: number, fromY: number, excludedWindow?: number): Ledge | null {
    const headroom = (this.body.height - this.seatHeight) * PX_PER_METER;
    let below: Ledge | null = null;
    for (const ledge of ledges) {
      if (excludedWindow !== undefined && windowOf(ledge) === excludedWindow) continue;
      if (ledge.y <= fromY + 2 || ledge.y >= this.stage.floorY - 4 || ledge.y < headroom) continue;
      const open = ledge.open ?? [[ledge.left, ledge.right]];
      if (!open.some(([left, right]) => x >= left && x <= right)) continue;
      if (!below || ledge.y < below.y) below = ledge;
    }
    return below;
  }

  /** 真下のいちばん近い地面へ落ちる（着地して、ひざで受けとめる）。なければ床へ */
  private dropToGround() {
    const from = this.groundY;
    const below = this.landingLedge(this.ledges, this.x, from);
    const to = below ? below.y : this.stage.floorY;
    const notify = this.interruptMotion(true);
    this.standOn = null;
    this.foot = below;
    const air = JUMP_AIR + 0.2 * Math.sqrt(Math.max(0, to - from) / PX_PER_METER);
    this.jumping = { t: JUMP_CROUCH, fromY: from, toY: to, air };
    notify();
  }

  /** 腰かけているふちがなくなった：床へ落ちる（着地して、ひざで受けとめる） */
  private fallOff() {
    this.sitClock.stop();
    this.returnSeat = null;
    const notify = this.interruptMotion(true);
    if (this.groundMode) {
      // 地面認識モードでは、真下のいちばん近い地面へ落とす（keepGrounded が、地面を読み直してから落とす）。
      // ここで床へ落とすと、途中にあるステータスバーなどを素通りする
      this.standOn = null;
      this.foot = null;
      notify();
      return;
    }
    const from = this.groundY;
    const to = this.stage.floorY;
    if (to - from > 4) {
      const air = JUMP_AIR + 0.2 * Math.sqrt((to - from) / PX_PER_METER);
      this.jumping = { t: JUMP_CROUCH, fromY: from, toY: to, air };
    } else {
      this.ground = null;
    }
    notify();
  }

  /**
   * 足もとを feetY（CSS ピクセル。床より下へ押しこんだ高さも）に置いたとき、お尻のあたりにあるふち。なければ null。
   * ウィンドウの上のふちは、お尻がふちの少し上から足もとの少し下までにあれば。
   * 床（タスクバーの上の端）は、足もとを床より下へ、腰かける高さの半分より深く押しこんだとき
   */
  private ledgeNear(x: number, feetY: number): Ledge | null {
    const seat = this.seatHeight * PX_PER_METER;
    const hips = feetY - seat;
    // 腰かけても頭が画面の上に出ないふちだけ
    const headroom = (this.body.height - this.seatHeight) * PX_PER_METER;
    let best: Ledge | null = null;
    for (const l of this.ledges) {
      const open = (l.open ?? [[l.left, l.right]]).some(([a, b]) => x >= a && x <= b);
      if (!open || l.y - headroom < 0 || l.y >= this.stage.floorY - 4) continue;
      if (l.y < hips - SIT_SNAP_BELOW * PX_PER_METER || l.y > Math.min(feetY, this.stage.floorY) + SIT_SNAP_BELOW * PX_PER_METER) continue;
      if (!best || Math.abs(l.y - hips) < Math.abs(best.y - hips)) best = l;
    }
    if (best) return best;
    return feetY - this.stage.floorY >= seat * 0.5 ? this.floorLedge : null;
  }

  /** (x, y) に立っているときの足もとのふち。ウィンドウの上のふち、床、それ以外（宙に置いた見えない足場）の順に探す */
  private ledgeAt(x: number, y: number): Ledge {
    const on = this.ledges.find((l) => Math.abs(l.y - y) < 6 && x >= l.left && x <= l.right);
    if (on) return on;
    if (y >= this.stage.floorY - 1) return this.floorLedge;
    return { id: AIR_LEDGE, left: x - 1, right: x + 1, y };
  }

  /**
   * いま立っているところに腰かける（on が false なら立ち上がる。省くと切り替える）。
   * 床ならタスクバーの上の端、ウィンドウの上に立っていればそのふち、宙に置かれていればその高さに腰かける
   */
  sit(on = !this.sitClock.active || this.sitClock.rising) {
    if (this.drag) return;
    this.returnSeat = null;
    this.seatOwn = false;
    if (!on) {
      this.sitClock.stand(false);
      return;
    }
    if (this.sitClock.active && !this.sitClock.rising) return;
    const ledge = this.ledgeAt(this.x, this.groundY);
    const notify = this.interruptMotion();
    this.setFollow(null);
    // いま腰かけると脚がタスクバーに隠れる：タスクバーが戻ってから座る（updateReturn）
    if (this.taskbarOver && ledge.id === FLOOR_LEDGE) this.returnSeat = { ledge, x: this.x };
    else this.sitClock.sit(ledge, false);
    notify();
  }

  /**
   * 指示がないあいだに、自分から座る・立つ。カーソルが近くで動いていても、する。
   * free は、指示・会話・曲・考え中などがないか。宙に置かれているとき（支えがない）と、眠い・眠っているあいだはしない
   */
  private updateSeatTurns(dt: number, free: boolean) {
    const seated = this.sitClock.active;
    const ledge = this.sitClock.ledge ?? this.ledgeAt(this.x, this.groundY);
    const ok = free && this.scene !== "together" && this.dynamicIdle && this.body.idleActs.includes("swing") && ledge.id !== AIR_LEDGE &&
      (this.state === "idle" || this.state === "done") && !this.follow && !this.gaze && !this.spinDrag &&
      !this.inMusic && !this.returnSeat && !this.idleAfterSit && this.leanSoon === 0;
    const ready = !this.idle && !this.links.attending && !this.idleClock.sleepy;
    if (!this.seatTurns.update(dt, seated, ok, ready)) return;
    this.sit(!seated);
    this.seatOwn = true;
  }

  /** タスクバーに腰かけているときに、タスクバーが前に出てきたら、脚が隠れないように立ち上がる。座り直すのは updateReturn */
  private updateTaskbarOver() {
    const ledge = this.sitClock.ledge;
    if (!this.taskbarOver || ledge?.id !== FLOOR_LEDGE || this.sitClock.rising || this.drag || this.busy) return;
    this.returnSeat = { ledge, x: this.x };
    this.sitClock.stand(true);
  }

  /**
   * タスクのために立ち上がったあと、タスクが終わって落ち着いたら（状態が「なし」か「できた」で、何も指示がない）、
   * もとのふちへ歩いて（跳び移って）戻り、座り直す
   */
  private updateReturn(dt: number) {
    const r = this.returnSeat;
    if (!r || this.drag || this.follow || this.busy || this.dodge || this.sitClock.active ||
      (this.taskbarOver && r.ledge.id === FLOOR_LEDGE) || (this.state !== "idle" && this.state !== "done")) {
      this.returnQuiet = 0;
      return;
    }
    this.returnQuiet += dt;
    if (this.returnQuiet < RETURN_DELAY) return;
    this.returnSeat = null;
    this.returnQuiet = 0;
    const ledge = r.ledge.id === FLOOR_LEDGE ? this.floorLedge : r.ledge.id === AIR_LEDGE
      ? r.ledge
      : this.ledges.find((l) => l.id === r.ledge.id);
    if (!ledge) return;
    const margin = SIT_MARGIN * PX_PER_METER;
    const x = clamp(r.x, ledge.left + margin, ledge.right - margin);
    // 前のウィンドウに隠れていたら、戻らない
    if (!(ledge.open ?? [[ledge.left, ledge.right]]).some(([a, b]) => x >= a && x <= b)) return;
    this.moveTo(x, ledge.y, (interrupted) => {
      if (interrupted || Math.abs(this.groundY - Math.min(ledge.y, this.stage.floorY)) > 4) return;
      this.sitClock.sit(ledge, false);
    }, this.body.height - this.seatHeight);
  }

  /**
   * 見えない足場（Stage.cut に渡す）。しゃがむ・腹ばいになっているあいだだけ、足もとの高さに置く。
   * 腹ばいで手を下へ伸ばすときと、しゃがんで足もとより下へ手を伸ばすときは、押す場所の手前をふちにして、その先は足場がないことにする
   */
  get footing(): { floor: number; edge?: number; side?: 1 | -1 } | null {
    const p = this.press;
    const low = p?.low;
    if (!p || !low) return null;
    // 空中に置いた見本の足場は、ウィンドウのように体を隠すものではない
    if (low.kind === "drop" && !this.standOn) return null;
    const step = low.steps[low.at]?.[0];
    if (step === "air" || step === "land") return null;
    if (low.kind === "squat" && p.y <= this.groundY) return { floor: this.groundY };
    return { floor: this.groundY, edge: p.x - low.side * EDGE_LIP * PX_PER_METER, side: low.side };
  }

  /**
   * クリックを下のアプリに通すか。押す場所の近くと、カーソルになっているあいだ、ほかのアプリで何かをドラッグしているあいだ
   * （NEMU. の上で離しても、下のアプリに落とせるように）は、NEMU. の上でもクリックを通す
   */
  passesClicksAt(x: number, y: number): boolean {
    // 横を向いて指で押す（tapping）ときも同じ。指先が押す場所に重なるので、通さないと NEMU. が自分で受け取ってしまう
    const press = this.press ?? (this.tapping?.action ? this.tapping.target ?? null : null);
    return this.outsideDrag || (this.follow === "become" && !this.commandActive) ||
      (press !== null && Math.hypot(x - press.x, y - press.y) <= PRESS_CLICK_RADIUS);
  }

  /**
   * AI の操作で、もうすぐ本当のクリックを送る・いま送っているか。このあいだは、カーソルが NEMU. の体の上にあっても、
   * 画面のどこでもクリックを下のアプリに通す（受け取る側のままだと、別の場所を押すクリックまで NEMU. が受け取ってしまう）。
   * ウィンドウの切り替えが間に合うよう、手が届く少し前（CLICK_BEFORE 秒）から、押して手を戻しはじめるまで
   */
  get clicking(): boolean {
    const p = this.tapping;
    if (p?.target && p.action) return p.t >= POINT_CONTACT - CLICK_BEFORE && p.t <= POINT_CONTACT + CLICK_AFTER;
    return this.press !== null && !this.press.released;
  }

  /** マウスカーソルの位置を知らせる。ウィンドウの外なら null */
  setCursor(p: { x: number; y: number } | null) {
    // しばらくいなかったあと・眠っているときに、カーソルが NEMU. の近くで動いたら、待つのをやめる（スマホ中・居眠り中なら、はっと気づく）。
    // となりで PC を使っているあいだは、近くを通るたびに動きを止めない
    const before = this.cursor;
    if (p && before && Math.hypot(p.x - before.x, p.y - before.y) > 2) {
      const act = this.idleClock.playing;
      if (this.isNear(p.x, p.y) && (this.scene === "alone" || act === "doze" || act === "nodOff")) this.idleClock.wake(true);
      this.sceneClock.use();
    }
    this.cursor = p;
  }

  /**
   * ほかのアプリで何かをドラッグしているかを知らせる。ドラッグしているカーソルが近づいたら、NEMU. は横へよける。
   * 止まっているカーソルや、ボタンを押していないカーソルではよけない（迷っている・読んでいるだけかもしれない）
   */
  setOutsideDrag(active: boolean) {
    this.outsideDrag = active;
  }

  /**
   * マウスカーソルとのかかわり方を決める。"chase" はカーソルの下へ歩いて追いかけ、カーソルを見る。
   * "become" はカーソルのところへ浮かんでいき、指先をカーソルにつけて、いっしょに動く。null でやめる（その場に下りる）
   */
  setFollow(mode: "chase" | "become" | null) {
    if (this.follow === mode) return;
    if (this.follow === "become" && this.floating > 0) {
      this.beginTransition();
      this.floatLift = this.floating = 0;
    }
    this.follow = mode;
    this.atHome = false;
    this.returnSeat = null;
    // 腰かけていたら、立ち上がってから追いかける・浮かぶ（立ち上がるあいだは追いかけない）
    if (mode) this.sitClock.stand(false);
    if (mode === "become") {
      this.interruptMotion()();
    }
  }

  /**
   * 画面の位置が NEMU. の近くか。動きではみ出す分の余白を含む。
   * 当たり判定でピクセルを読む前の下調べに使う（遠いところでは読まずに済む）。
   */
  isNear(x: number, y: number): boolean {
    const h = this.body.height * PX_PER_METER;
    return Math.abs(x - this.x) < h * 0.6 && y > this.headY - h * 0.3 && y < this.feetY + 10;
  }

  /**
   * x の真下まで床の上を移動する。pace の意味は WalkPace（ふつうは指示で歩く "instructed"。指示のない移動は "free"）。着いたら onArrive(false) を呼ぶ。
   * 着く前に次の walkTo が来たら、前の移動は onArrive(true)（途中で止められた）で終わる。
   * 歩くあいだは、進む向きへ体を回し、足を運ぶ。いま立っている高さのまま歩く（高さを変えるのは moveTo）
   */
  walkTo(x: number, onArrive?: (interrupted: boolean) => void, pace: WalkPace = "instructed") {
    this.startMotion(onArrive, () => this.startWalk(x, onArrive, pace));
  }

  /**
   * (x, y)（CSS ピクセル）に手を伸ばして押す。真下にいなければ、先に歩いていく。
   * 手が届かない高さならジャンプする。手が届いたら onTouch を呼び、release() まで押したまま待つ。
   * 着地したら onDone(false) を呼ぶ。
   * 終わる前に次の pressAt が来たら、前の押す動きは onDone(true) で終わる
   */
  pressAt(
    x: number,
    y: number,
    onTouch?: () => void,
    onDone?: (interrupted: boolean) => void,
    style?: PressStyle,
    id?: number,
  ) {
    this.startMotion(onDone, () => this.startPress(x, y, onTouch, onDone, style, id));
  }

  /**
   * 実操作では、足場の高さと指先の届く範囲に合わせて、人がするように押し方を選ぶ：
   * 手を下ろした高さより低ければ、しゃがむか腹ばい（pressLow）。それより上は、横を向いて人差し指で押す（ani_クリック。
   * 届かなければつま先立ち）。つま先立ちでも届かなければ跳ぶ（ani_背伸びジャンプで押す・ani_大ジャンプで押す）。
   * クリックできない体（pointTapOffset がない）は、ani_背伸びジャンプで押す
   */
  pressForAction(x: number, y: number, onTouch: () => void, onDone: (interrupted: boolean) => void, id?: number) {
    const press = () => {
      const above = (this.groundY - y) / PX_PER_METER;
      const low = above < (this.body.low?.hand ?? 0);
      const offset = low ? null : this.body.pointTapOffset?.(above);
      if (offset != null) {
        const preferred = x < this.x ? -1 : 1;
        // 画面端で押す位置の片側に立てないなら、反対側に回る。
        const desired = x - preferred * offset * PX_PER_METER;
        const side = Math.abs(this.clampX(desired) - desired) < 4 ? preferred : preferred === 1 ? -1 : 1;
        const to = x - side * offset * PX_PER_METER;
        this.startMotion(onDone, () => {
          const start = () => {
            // 歩きながら手を伸ばしはじめていたら、そのまま続ける
            if (this.tapping) {
              this.tapping.walking = false;
              return;
            }
            this.tapping = { t: 0, target: { x, y, side }, action: { id, released: false }, touched: false, onTouch, onDone };
          };
          if (Math.abs(this.clampX(to) - this.x) > 4) {
            this.startWalk(to, (interrupted) => interrupted ? onDone(true) : start());
            // 押す側へ向かって歩いているなら、着く少し前から手を伸ばしはじめる（歩き終わってから腕を上げるのを待たない）
            const walk = this.walk;
            if (walk && Math.sign(to - this.x) === side) {
              walk.near = { lead: linkNumber(walk.link, "reach", POINT_WALK_LEAD), start: () => {
                start();
                if (this.tapping) {
                  this.tapping.walking = true;
                  this.tapping.t = POINT_REACH;
                }
              } };
            }
          } else {
            start();
          }
        });
        return;
      }
      const rise = this.leapNeed(y);
      const style = rise <= this.body.height / 2 ? "stretch" : "leap";
      // クリックできる体は、クリックで届かない高い場所なら、少しだけ上でも跳ぶ
      const jump = !low && !!this.body.pointTapOffset && above > this.body.height / 2;
      if (jump) {
        this.startMotion(onDone, () => this.startPress(x, y, onTouch, onDone, style, id, true));
      } else {
        this.pressAt(x, y, onTouch, onDone, rise < LEAP_MIN ? undefined : style, id);
      }
    };
    if (y > this.groundY && y < this.stage.floorY && this.stage.floorY - this.groundY >= 4) {
      const landing = Math.min(this.stage.floorY, y + this.body.height * PX_PER_METER * 0.45);
      // 下りたところから、もう一度歩き直さないように、押すときに立つ場所の上から跳び下りる
      const fromLanding = (landing - y) / PX_PER_METER;
      // press() と同じ選び方を、下りたあとの高さで先に決める
      const tap = fromLanding < (this.body.low?.hand ?? 0) ? null : this.body.pointTapOffset?.(fromLanding);
      const rise = this.leapNeed(y) + (landing - this.groundY) / PX_PER_METER;
      const style = rise <= this.body.height / 2 ? "stretch" : "leap";
      const jump = tap == null && !!this.body.pointTapOffset && fromLanding > this.body.height / 2;
      const standX = tap != null
        ? x - (x < this.x ? -1 : 1) * tap * PX_PER_METER
        : this.pressStandX(x, jump || rise >= LEAP_MIN ? style : undefined);
      this.moveTo(standX, landing, (interrupted) => interrupted ? onDone(true) : press());
    } else {
      press();
    }
  }

  /**
   * 押す相手が消えた・止められたので、押す指示 id をやめる。手を引く専用の動きはないので、ほかの指示が来たときと同じつなぎで立つ形へ戻す。
   * もう指が届いた（touched）あとなら、ふつうの release と同じ（押したかどうかはバックエンドが決めている）。
   * 違う id・押していないときは何もしない（遅れて届いた古い取り消しで、新しい腕を下ろさない）
   */
  cancelPress(id: number) {
    const p = this.tapping;
    if (p?.target && p.action?.id === id) {
      if (p.touched) {
        p.action.released = true;
        return;
      }
      // 歩きながら手を伸ばしていたなら、着いたあとにもう一度押しはじめない
      if (p.walking && this.walk) this.walk.onArrive = undefined;
      this.beginTransition();
      this.tapping = null;
      p.onDone?.(true);
      return;
    }
    // 跳んで押す・しゃがんで押すは、手が届いたらすぐ戻す
    this.release(id);
  }

  /** ヘッドホンを着ける・外す・片耳を押さえる（指示書 G） */
  headphones(action: "on" | "off" | "press") {
    this.idleClock.wake(true);
    if (action === "press") this.headphoneClock.press(6);
    else this.headphoneClock.put(action === "on");
  }
  /**
   * 曲を聞いている途中で話しかけられた：ヘッドホンを外して、返事をし終えるまで曲に乗るのをやめる。
   * ヘッドホンを着けても着けかけてもいなければ、false（聞き返さない）。そのときも、覚えた踊りの途中なら、踊りはやめて聞く
   */
  askBack(): boolean {
    const asks = this.headphoneClock.takeOff();
    if (!asks && !this.grooveClock.inDance) return false;
    this.idleClock.wake(true);
    this.listening = LISTEN_LIMIT;
    this.listenReplied = false;
    return asks;
  }
  /** 名前を呼ばれた：していたことをやめて、こちらを向いて少しのあいだ聞く。何も言われなければ、静かに戻る（決定 108） */
  attend() {
    this.askBack();
    this.halt();
    this.wake();
    this.lookAt(null);
    this.listening = ATTEND_SECONDS;
    this.listenReplied = false;
    this.attention = ATTEND_SECONDS;
  }
  /** 呼ばれて耳を傾けている残りの秒数 */
  private attention = 0;
  /** 使う人の話の途中の間で、1 回うなずく（声は出さない）。体がほかのことをしていれば、体の側がうなずかない */
  nodAlong() {
    this.nods++;
    this.nodding = 0.6;
  }
  private nods = 0;
  /** うなずいている残りの秒数（描く回数を減らさない） */
  private nodding = 0;
  /** 話しかけられて、曲に乗るのをやめて聞いている残りの秒数（0 なら、ふだんどおり） */
  private listening = 0;
  /** 聞いているあいだに、返事を話しはじめた（話し終えたら、少しして曲に戻る） */
  private listenReplied = false;
  /** 返事をしないことにした：少しして曲に戻る */
  stopListening() {
    this.listening = Math.min(this.listening, LISTEN_AFTER);
  }
  private updateListening(dt: number) {
    this.attention = this.talking ? 0 : Math.max(0, this.attention - dt);
    if (this.listening <= 0) return;
    this.listening = Math.max(0, this.listening - dt);
    if (this.listenReplied && !this.talking) {
      this.listening = Math.min(this.listening, LISTEN_AFTER);
      this.listenReplied = false;
    }
  }

  /** もう着けた状態にして、外す（検証画面） */
  wearHeadphones() {
    this.headphoneClock.worn = true;
    this.headphones("off");
  }

  /** 本物の曲の、最後に届いた様子 */
  private liveMusic: Music | null = null;
  private sampleSong = -1000;
  private grooveSample: { t: number; song: number; time: number; bpm: number; part?: "hype" | "some" } | null = null;
  /** 乗り方 1 つの見本：曲が流れているふりをして、その乗り方だけをする（「動きを見る」・検証画面） */
  sampleGroove(kind: GrooveKind | GroovePart | GrooveMix | "mixes", bpm = 120, time = 14) {
    this.startGrooveSample({ time, bpm }, kind);
  }
  /** 覚えた踊りの見本：元のテンポの曲が流れているふりをして、1 回り踊る（設定の「踊ってみる」・検証画面） */
  sampleDance(dance: Dance) {
    this.startGrooveSample({ time: ((dance.beats + 6) * 60) / dance.bpm, bpm: dance.bpm }, dance);
  }
  /** サビだけ・一部だけで踊る見本：静か → サビ → 静か、の曲が流れているふりをする */
  sampleDancePart(dance: Dance, part: "hype" | "some") {
    // サビ（14〜24 秒）で踊り始めた踊りが終わって、曲に乗るへ戻るところまで見せる。踊りは 32 拍か 1 回りは続く
    this.startGrooveSample({ time: 30 + (Math.max(32, dance.beats) * 60) / dance.bpm, bpm: dance.bpm, part }, null, dance);
  }
  /** 見本ごとに別の曲とみなす。前の見本の踊りを引きずらず、鳴り始めからやり直す */
  private startGrooveSample(sample: { time: number; bpm: number; part?: "hype" | "some" }, only: GrooveClock["only"], trial: Dance | null = null) {
    this.grooveSample = { t: 0, song: --this.sampleSong, ...sample };
    this.grooveClock.only = only;
    this.grooveClock.trial = trial;
  }
  /** 見本を踊っている（曲が流れているふりをしている）途中か */
  get sampling(): boolean {
    return this.grooveSample !== null;
  }
  /** 本物の曲が流れているか（見本を踊っているあいだに鳴り始めたものも） */
  get hearsMusic(): boolean {
    return this.liveMusic?.playing ?? false;
  }
  /** 見本を途中でやめて、本物の曲（流れていなければ、静か）に戻る */
  leaveSample() {
    if (!this.grooveSample) return;
    const { song } = this.grooveSample;
    this.endGrooveSample();
    this.grooveClock.setMusic(this.liveMusic ?? { playing: false, song, bpm: 0, phase: 0, confidence: 0, energy: 0 });
  }
  /** 見本をやめる（曲が流れているふりを、ほかから届けるとき） */
  endGrooveSample() {
    this.grooveSample = null;
    this.grooveClock.only = this.grooveClock.trial = null;
  }
  private feedGrooveSample(dt: number) {
    const s = this.grooveSample;
    if (!s) return;
    s.t += dt;
    const playing = s.t < s.time;
    this.grooveClock.setMusic({ playing, song: s.song, bpm: playing ? s.bpm : 0, phase: ((s.t * s.bpm) / 60) % 1, confidence: playing ? 0.6 : 0, energy: !playing ? 0 : !s.part ? 1 : s.t > 14 && s.t < 24 ? 1.3 : 0.88, ...(s.part && { part: s.part }) });
    if (playing) return;
    this.endGrooveSample();
    if (this.liveMusic) this.grooveClock.setMusic(this.liveMusic);
  }

  /** 体をこの場所へ移す（となりの画面へ歩いて移ったとき） */
  placeAt(x: number) {
    this.x = this.clampX(x);
  }

  /** 起動したとき、決まった最初の場所のかわりに、ここから始める */
  startAt(x: number) {
    this.atHome = false;
    this.placeAt(x);
  }

  private wasTucked = false;
  private backOffWait = 0;
  /** 顔の真正面までカーソルが来たとき、ときどき、空いている側へ半歩よける（指示書 C）。一度よけたら、しばらくしない */
  private maybeBackOff(dt: number, watch: { x: number; tuck: number } | null) {
    this.backOffWait = Math.max(0, this.backOffWait - dt);
    const tucked = (watch?.tuck ?? 0) > 0.8;
    const first = tucked && !this.wasTucked;
    this.wasTucked = tucked;
    if (!first || this.backOffWait > 0 || !this.canStroll || this.idle || this.random() > 0.4) return;
    this.backOffWait = 10;
    this.stepFrom(watch!.x, 0.16);
  }

  /** x と反対の側（狭ければ、空いている側）へ、meters だけ歩く。作業の場所にかかるなら動かない */
  private stepFrom(x: number, meters: number) {
    const step = meters * PX_PER_METER;
    let dir = x > this.x ? -1 : 1;
    if (Math.abs(this.clampX(this.x + dir * step) - this.x) < step * 0.9) dir = -dir;
    if (!this.clearWay(this.x + dir * step)) return;
    this.walkTo(this.x + dir * step, undefined, "free");
  }

  /** マウスカーソルから、少し離れる（heed.ts・touch.ts）。かまわれてすぐでも歩く */
  stepAway() {
    if (this.canReact && !this.sitClock.active && this.onFloor) this.stepFrom(this.cursor?.x ?? this.stage.width / 2, 0.45);
  }

  private emotionAge = 0;
  /** 返事を話しているときの、文ごとの気持ちと、いまの文の残り（秒） */
  private lines: FeelingLine[] = [];
  /** 次に大げさな顔をしてよくなるまで（秒） */
  private burstWait = 0;
  /** 話のあとに残る気分と、残りの長さ（秒） */
  private mood: Feeling | null = null;
  private moodLeft = 0;
  /** 使う人の声の調子に合わせた気持ちと、残りの長さ（秒）。返事を待つあいだだけで、話のあとには残さない */
  private felt: Feeling | null = null;
  private feltLeft = 0;

  /** チャットの返事を話しはじめる。文ごとの気持ちに合わせて顔を変え、話し終わったら、その気分をしばらく残す。mood は人格の気分、seconds は吹き出しを出しておく長さ。felt は、mood が使う人の声の調子から来たもの（話し終わったあとに残さない） */
  sayReply(text: string, mood: Feeling | null, seconds: number, felt = false) {
    this.sceneClock.care();
    this.lines = readFeelings(text, mood ?? "neutral", seconds);
    if (this.burstWait > 0) for (const line of this.lines) delete line.burst;
    else if (this.lines.some((line) => line.burst)) this.burstWait = BURST_GAP;
    // 話のあとには、声の調子を除いた、ことばの気持ちだけを残す
    const own = felt ? readFeelings(text, "neutral", seconds) : this.lines;
    const last = own.filter((line) => line.feeling !== "neutral").pop()?.feeling;
    this.mood = (felt ? null : mood) ?? last ?? null;
    this.felt = null;
    this.moodLeft = MOOD_LINGER;
    if (this.listening > 0) this.listenReplied = true;
    this.showLine();
  }

  /** 使う人の声の調子に合わせた顔で、返事を待つ。前の返事を話している途中なら、話し終わってから。null でやめる */
  feelAlong(mood: Feeling | null) {
    this.felt = mood;
    this.feltLeft = FEEL_LINGER;
  }

  private showLine() {
    if (this.lines.length > 0) this.emotion = FEELING_EMOTION[this.lines[0].feeling];
    this.emotionAge = 0;
  }

  /** 話している文を進める。最後の文の顔は、話し終わる（setEmotion が呼ばれる）まで続ける */
  private updateLines(dt: number) {
    this.burstWait -= dt;
    if (this.lines.length > 0) {
      this.lines[0].seconds -= dt;
      if (this.lines.length > 1 && this.lines[0].seconds <= 0) {
        this.lines.shift();
        this.showLine();
      }
      return;
    }
    if (this.mood && (this.moodLeft -= dt) <= 0) this.mood = null;
    if (this.felt && (this.feltLeft -= dt) <= 0) this.felt = null;
  }

  /** 吹き出しもないのに表情だけ残っていたら、ふだんの顔へ戻す（要望49。できたあとに、ずっと笑ったままになっていた） */
  private fadeEmotion(dt: number) {
    if (this.emotion === "neutral" || this.talking) {
      this.emotionAge = 0;
      return;
    }
    this.emotionAge += dt;
    if (this.emotionAge > EMOTION_LINGER) this.emotion = "neutral";
  }


  /** 散歩（stroll.ts）を始めてよいか：何もしていない・曲に乗っていない・座っていない・つかまれていない・作業中でない・マウスとあそんでいない */
  get canStroll(): boolean {
    return !this.sitClock.active && this.canLeave && this.scene !== "together" && !this.inMusic;
  }

  /** 曲に乗っている（乗ろうとしている・曲が静かで、待機の動きにゆずっているときも）。そのあいだは、その場で乗り、自分からは歩き出さない（本人の指定、2026-12-25） */
  get inMusic(): boolean {
    return this.grooveClock.wants || this.grooveClock.yields || this.grooveClock.moving;
  }

  /** 使う人が作業しているところから、よけてよいか：散歩と同じ。自分から座ったところなら、立ってよける（使う人が座らせたところからは、よけない） */
  get canStepAside(): boolean {
    return (!this.sitClock.active || (this.seatOwn && this.sitClock.seated)) && this.canLeave;
  }

  /** 自分の意思で何かしてよいか（will.ts）。座っていてもよいが、立ち座りの途中・待機の動きの途中・曲に乗っているあいだは待つ */
  get canChoose(): boolean {
    return (!this.sitClock.active || this.sitClock.seated) && this.canLeave && !this.idle && !this.gaze && !this.inMusic && this.scene !== "together";
  }

  /** 指示された動き・考え中などでなく、顔と目を自由にしてよいか（heed.ts） */
  get atEase(): boolean {
    return !this.commandActive && !this.dragging && (this.state === "idle" || this.state === "done") && !this.follow && !this.patted;
  }

  /** 撫でられるのは、もういい（touch.ts）：顔と余韻を変える。false なら、元に戻す */
  patEnough(on = true) {
    this.patClock.enough(on);
  }

  /** 使う人に「やめて」と言われた：指示されたのではない歩き（散歩・ふらっと歩く）と、待機の動きをやめる */
  halt() {
    if (this.walk && !this.walk.dodge && (this.walk.own || this.walk.autonomous)) this.interruptMotion()();
    if (this.idle) this.wake();
  }

  /** まわりのことに気づいて、待機の動きで反応してよいか（heed.ts）。していた待機の動きは、そこでやめてよい */
  get canReact(): boolean {
    return (!this.sitClock.active || this.sitClock.seated) && this.canLeave && !this.grooveClock.moving && !this.walk;
  }

  /** いまのところに座れるか（足場のない宙では座らない） */
  get canSitHere(): boolean {
    return this.ledgeAt(this.x, this.groundY).id !== AIR_LEDGE;
  }

  /** 自分から立ってよいか（使う人が座らせたところからは、立たない） */
  get mayStandUp(): boolean {
    return this.seatOwn && this.sitClock.seated;
  }

  /** 自分の意思で座る・立つ */
  seatSelf(on: boolean) {
    this.sit(on);
    this.seatOwn = true;
  }

  /** 自分の意思で待機の動きをする。座ってする動きなら、先に自分から座る */
  chooseIdle(act: IdleAct) {
    const seated = this.sitClock.active;
    this.playIdle(this.body.idleActs.includes(act) && (!seated || SEATED_IDLE.has(act)) ? act : "look");
    if (!seated && this.sitClock.active) this.seatOwn = true;
  }

  private get canLeave(): boolean {
    return this.dynamicIdle && !this.busy && !this.links.attending && this.held <= 0.01 && this.state === "idle" && !this.follow && !this.patted;
  }

  /** 床に立っているか（ウィンドウの上や宙ではない） */
  get onFloor(): boolean {
    return this.groundY >= this.stage.floorY - 1;
  }

  /** 何も指示がないまま待っている時間（秒） */
  get idleSeconds(): number {
    return this.idleClock.idleFor;
  }

  /** 画面の (x, y) を見る（散歩で眺める）。weight は頭を向ける度合い（0 なら目だけ。省くと 1）。null で見るのをやめる。ほかの動きが始まると消える */
  lookAt(point: { x: number; y: number; weight?: number } | null) {
    this.gaze = point;
  }

  /** 実際のクリックが終わったら、押した手を戻す（pressAt なら着地する） */
  release(id?: number) {
    if (this.press && this.press.id === id) this.press.released = true;
    const tap = this.tapping?.action;
    if (tap && tap.id === id) tap.released = true;
  }

  /**
   * ani_クリック の見本：押す場所のほうへ片足ずつ踏み替えて横を向き、その側の人差し指で押して、手を戻す（向きはそのまま。本当にはクリックしない）。
   * 場所の指定がなければ、体の横の手が届く場所を、押す側を交互に変えて押す。指先が届いたら onTouch、戻ったら onDone(false)。
   * 終わる前に次の tap が来たら、前は onDone(true)
   */
  tap(x?: number, y?: number, onTouch?: () => void, onDone?: (interrupted: boolean) => void) {
    this.startMotion(onDone, () => {
      const side: 1 | -1 = x === undefined ? this.tapSide : x < this.x ? -1 : 1;
      const target = x !== undefined && y !== undefined
        ? { x, y, side }
        : { x: this.x + side * this.body.height * PX_PER_METER * 0.29,
            y: this.groundY - this.body.height * PX_PER_METER * 0.65, side };
      this.tapSide = target.side === 1 ? -1 : 1;
      this.tapping = { t: 0, target, touched: false, onTouch, onDone };
    });
  }

  /** パネルや物理キーのために、今の位置で体の横を人差し指でつつく（構えていなければ、先に腕を構える） */
  tapInFront(onTouch?: () => void, onDone?: (interrupted: boolean) => void) {
    // 腰かけているときは、座ったまま押す（裏操作モードのパネル・キーを押す）
    this.startMotion(onDone, () => {
      this.tapping = { t: 0, touched: false, onTouch, onDone };
    }, true);
  }

  /**
   * seconds 秒（省くと 1.8 秒）、後ろを向いて、シャッターを開け閉めするように全身を使って、スクロールしているように見せる。
   * down が true なら下へ、false なら上へ。終わったら onDone(false)。終わる前に次の scroll が来たら、前は onDone(true)
   */
  scroll(down: boolean, seconds = SCROLL_TIME, onDone?: (interrupted: boolean) => void) {
    this.startMotion(onDone, () => {
      this.scrolling = { t: 0, time: Math.max(SCROLL_STROKE, seconds), down, onDone };
    });
  }

  /**
   * text をキーボードで打っているように手を動かす（本当には打たない）。1文字打つたびに onKey(それまでに打った文字) を呼ぶ。
   * x があれば、先にその真下まで歩く（検索欄の下へ行って打つ）。打ち終わったら onDone(false)。
   * 終わる前に次の typeText が来たら、前は onDone(true)
   */
  typeText(
    text: string,
    x?: number,
    onKey?: (typed: string) => void,
    onDone?: (interrupted: boolean) => void,
  ) {
    const start = () => {
      this.typing = { t: 0, text, shown: 0, next: TYPE_READY, hand: 0, lastKey: -1, otherKey: -1, onKey, onDone };
    };
    this.startMotion(onDone, () => {
      if (x !== undefined && Math.abs(this.clampX(x) - this.x) > 4) {
        this.startWalk(x, (interrupted) => (interrupted ? onDone?.(true) : start()));
      } else {
        start();
      }
    });
  }

  /**
   * ani_ポケットにしまう：閉じたタブ・ウィンドウを、ぽんっと小さくして腰のポーチへ飛ばす。from は閉じたものがあった場所と大きさ
   * （ウィンドウの左上からの CSS ピクセル。x・y は真ん中）。省くと、頭の上の少し横に出る。title は紙のタブに書く名前。
   * ポーチをぽんとたたいて立ち直ったら onDone(false)。count は紙の枚数（束）
   */
  pocket(
    from: { x: number; y: number; width: number; height: number } | null,
    title = "",
    onDone?: (interrupted: boolean) => void,
    style: "pop" | "fold" | "out" = "pop",
    count = 1,
  ) {
    this.startMotion(onDone, () => {
      this.pocketing = { style, t: 0, from, title, count: Math.max(1, count), later: null, onDone };
    });
  }

  /**
   * しまっている途中に、また閉じた（#51）。最初からやり直さない。紙が縮みはじめる前なら、手もとの紙に重ねて束にする。
   * それより後なら、しまい終えてから 1 回だけまとめてしまう。しまっていなければ false（呼んだ側が pocket で始める）
   */
  pocketMore(from: { x: number; y: number; width: number; height: number } | null, title = "", count = 1): boolean {
    const p = this.pocketing;
    // タブを開く動き（out）は別の動きなので、まとめない
    if (!p || p.style === "out") return false;
    const n = Math.max(1, count);
    // 返そうとしていたところへ、また閉じた：返すのをやめて、そのまましまう
    if (p.back) {
      p.back = null;
      if (title) p.title = title;
      return true;
    }
    if (p.t < (p.style === "fold" ? FOLD_JOIN_UNTIL : POCKET_JOIN_UNTIL)) {
      p.count += n;
      if (title) p.title = title;
      console.debug(`[pocket] 「${title}」を手もとの紙に重ねた（${p.count} 枚、${p.t.toFixed(2)} 秒）`);
      return true;
    }
    const later = p.later;
    p.later = { count: (later?.count ?? 0) + n, from: from ?? later?.from ?? null, title: title || later?.title || "" };
    console.debug(`[pocket] 「${title}」は、しまい終えてからまとめてしまう（${p.later.count} 枚、${p.t.toFixed(2)} 秒）`);
    return true;
  }

  /**
   * 閉じたタブが戻った（#51）。紙がまだ手もとなら 1 枚減らし（あとでまとめる分から先に）、なくなったら今の姿勢からしまうのをやめる。
   * やめたら true。しまい終えていた（またはしまっていない）なら何もせず false
   */
  stopPocket(onBack: () => void = () => {}): boolean {
    const p = this.pocketing;
    if (!p || p.style === "out") return false;
    if (p.later) {
      p.later.count -= 1;
      if (p.later.count <= 0) p.later = null;
      console.debug("[pocket] 戻ったので、あとでまとめてしまう分を 1 枚減らした");
      return false;
    }
    if (p.t >= (p.style === "fold" ? FOLD_STORED : POCKET_STORED)) {
      console.debug("[pocket] 戻ったけれど、もうしまい終えている");
      return false;
    }
    if (p.count > 1) {
      p.count -= 1;
      console.debug(`[pocket] 戻ったので、手もとの紙を 1 枚減らした（${p.count} 枚）`);
      return false;
    }
    console.debug(`[pocket] 戻ったので、しまうのをやめた（${p.t.toFixed(2)} 秒）`);
    // 手を止めて、顔を上げる。たたみかけなら紙を開き直してから返す（updatePocket）。紙は pocket-view.ts が元の場所へ戻す
    if (!p.back) p.back = { wait: BACK_PAUSE, onBack };
    return true;
  }

  /**
   * 体の前に透明なパネルを出して、指でちょんちょん押しつづける（on が false でしまう）。裏操作モードで AI に任せているあいだ（#187）。
   * 指がパネルに届くたびに onPoke を呼ぶ
   */
  panel(on: boolean, onPoke?: () => void) {
    this.panelOn = on;
    this.onPanelPoke = onPoke;
    this.panelNext = on ? PANEL_READY : 0;
  }

  /** パネルが見えている度合い（0〜1） */
  get panelAmount(): number {
    return this.panelShown;
  }

  /** その場で小さくはねる */
  hop() {
    // 腰かけているときは、座ったまま小さくはずむ
    this.startMotion(undefined, () => {
      this.hopT = 0;
      this.hopSize = 1 + HOP_VARY * (Math.random() + Math.random() - 1);
    }, true);
  }

  /**
   * その場でジャンプする（かがむ → 跳ぶ → 着地してひざを曲げる → 立つ）。立ったら onDone(false) を呼ぶ。
   * 終わる前に次の jump が来たら、前のジャンプは onDone(true) で終わる
   */
  jump(onDone?: (interrupted: boolean) => void, style: "normal" | "opening" = "normal") {
    this.startMotion(onDone, () => {
      const mocap = style === "normal" ? this.body.mocapJump : undefined;
      this.jumping = { t: 0, air: mocap?.air ?? JUMP_AIR, opening: style === "opening", mocap, onDone };
    });
  }

  /**
   * 画面の中の (x, y) へ移動する：いまの高さのまま x の真下（真上）まで歩き、y の高さへ跳び移る（上へも下へも）。
   * y は足もとの高さ（ウィンドウの上からの CSS ピクセル）。床より下なら床に下りる。着いて立ったら onDone(false)。
   * 着く前に次の moveTo・walkTo・jump が来たら、onDone(true)
   * headroom は、着いたところで頭が画面の上に出ないかを見る背の高さ（メートル。省くと背の高さ）
   * finishOnLanding は、次の動きでひざを曲げる場合に、足が着いた時点で移動を終える
   */
  moveTo(x: number, y: number, onDone?: (interrupted: boolean) => void, headroom = this.body.height, finishOnLanding = false) {
    const leap = () => {
      this.standOn = null;
      const from = this.groundY;
      // 頭が画面の上に出ない高さまで（腰かけに戻るときは、腰かけたときの頭の高さで見る）
      const to = clamp(y, headroom * PX_PER_METER + 10, this.stage.floorY);
      if (Math.abs(to - from) < 4) {
        onDone?.(false);
        return;
      }
      const meters = Math.abs(to - from) / PX_PER_METER;
      this.jumping = { t: 0, fromY: from, toY: to, air: JUMP_AIR + 0.2 * Math.sqrt(meters), finishOnLanding, onDone };
    };
    if (finishOnLanding && this.clampX(x) === this.x) {
      this.startMotion(onDone, () => {
        this.atHome = false;
        this.forgetSeat();
        leap();
      });
    } else {
      this.walkTo(x, (interrupted) => (interrupted ? onDone?.(true) : leap()));
    }
  }

  /** 体の背の高さ（メートル） */
  get height(): number {
    return this.body.height;
  }

  /** 床（タスクバーの上の端）の高さ（ウィンドウの上からの CSS ピクセル） */
  get floorY(): number {
    return this.stage.floorY;
  }

  /** つかまれているか。このあいだは、NEMU. の外でもクリックを受け取る（つかんだまま動かすため） */
  get holding(): boolean {
    return this.drag !== null;
  }

  /** 呼吸くらいしか動いていない。カーソルが近くにあるあいだは false（クリックの受け取りを遅らせない） */
  get calm(): boolean {
    return this.still && !(this.cursor && this.isNear(this.cursor.x, this.cursor.y));
  }
  private still = false;
  /** 前のコマの体の向き */
  private lastFacing = 0;

  /** AI の状態（考え中・作業中など） */
  get agentState(): AgentState {
    return this.state;
  }

  /** (x, y)（CSS ピクセル）で NEMU. をつかむ。空中なら、表示されている高さで受け止める */
  grab(x: number, y: number) {
    if (this.drag) return;
    this.sceneClock.care();
    this.idleClock.wake(true);
    // 腰かけているときは、押しただけでは立たない（タップしても腰かけたまま）。動かしはじめたら、立ってつかまれる
    if (this.sitClock.active && !this.sitClock.rising) {
      this.drag = { offX: x - this.x, offY: y - this.groundY, moved: 0, originalGround: this.ground, wantY: this.groundY,
        seatedPress: { x, y } };
      return;
    }
    this.drag = { offX: x - this.x, offY: y - this.groundY, moved: 0, originalGround: this.ground, wantY: this.groundY };
    const seat = this.returnSeat;
    this.takeHold();
    this.drag.returnSeat = seat;
  }

  /** つかまれる：腰かけていたらやめ、していた動きを止める */
  private takeHold() {
    const d = this.drag;
    if (!d) return;
    // 腰かけていたら、お尻の高さのままつかむ（脚はふちの下にぶらさがっていたので、足もとをそこまで下げる）
    const seat = this.sitClock.active ? this.seatHeight * (this.sitAmount) * PX_PER_METER : 0;
    const pointerY = d.seatedPress?.y ?? d.offY + this.groundY;
    this.ground = this.groundY - Math.max(0, this.lift) * PX_PER_METER + seat;
    d.offY = pointerY - this.groundY;
    d.seatedPress = undefined;
    d.wantY = this.groundY;
    this.sitClock.stop();
    this.returnSeat = null;
    const pointerX = d.offX + this.x;
    const notify = this.interruptMotion(true);
    // 止めた動きで足もとが動いていたら、カーソルとの間隔はいまの場所から測る（動かしたとたんに体が横へ飛ばないように）
    d.offX = pointerX - this.x;
    this.atHome = false;
    notify();
  }

  /** つかんだまま (x, y) へ動かす。動かした量（CSS ピクセル）を返す */
  dragTo(x: number, y: number): number {
    const d = this.drag;
    if (!d) return 0;
    if (d.seatedPress) {
      if (Math.hypot(x - d.seatedPress.x, y - d.seatedPress.y) < DRAG_START) return 0;
      this.takeHold();
    }
    const nx = this.clampX(x - d.offX);
    // 床（タスクバーの上の端）より下へは動かさない。どこまで下へ押しこんだか（wantY）は、腰かけるかどうかに使う
    d.wantY = y - d.offY;
    const crown = this.body.crownHeight ?? this.body.height;
    const ny = clamp(d.wantY, crown * PX_PER_METER, this.stage.floorY);
    d.moved += Math.hypot(nx - this.x, ny - this.groundY);
    this.x = nx;
    this.ground = ny;
    return d.moved;
  }

  /** はなす。はなした高さに立つ（床の近くなら床に下りる）。動かしていなければ false（クリックだった） */
  letGo(): boolean {
    const d = this.drag;
    if (!d) return false;
    this.drag = null;
    // 腰かけたまま押して離した（タップ）：腰かけたまま
    if (d.seatedPress) return false;
    // つかまれていた度合い（held）は、すぐ 0 にせず、ゆっくり下げて腕を下ろす（updateFollow が下げる）
    if (d.moved < DRAG_START) {
      this.ground = d.originalGround;
      // クリックしただけなら、戻る席を忘れない
      this.returnSeat = d.returnSeat ?? null;
      this.beginTransition();
      return false;
    }
    // お尻のあたりにふち（ウィンドウの上のふち・タスクバーの上の端）があれば、そこに腰かける
    const ledge = this.ledgeNear(this.x, d.wantY);
    if (ledge) {
      this.x = this.clampX(clamp(this.x, ledge.left + SIT_MARGIN * PX_PER_METER, ledge.right - SIT_MARGIN * PX_PER_METER));
      this.ground = ledge.id === FLOOR_LEDGE ? null : ledge.y;
      this.beginTransition();
      this.seatOwn = false;
      this.sitClock.sit(ledge, true);
      return true;
    }
    if (this.stage.floorY - this.groundY < 12) this.ground = null;
    // はなした場所は、よじ上った枠の上とはかぎらない
    this.standOn = null;
    this.beginTransition();
    // 着地して、ひざで受けとめる
    this.jumping = { t: JUMP_CROUCH + JUMP_AIR, air: JUMP_AIR };
    return true;
  }

  /**
   * seconds 秒しゃがんで、立ち上がる。立ったら onDone(false) を呼ぶ。
   * 終わる前に次の crouch が来たら、前のしゃがむは onDone(true) で終わり、しゃがんだまま次の長さだけ続ける
   */
  crouch(seconds = CROUCH_HOLD, onDone?: (interrupted: boolean) => void) {
    const c = this.crouching;
    // しゃがんでいる途中なら、下がる動きをやり直さない
    const t = c ? Math.min(c.t, CROUCH_DOWN) : 0;
    this.startMotion(onDone, () => {
      this.crouching = { t, hold: Math.max(0, seconds), onDone };
    });
  }

  setEmotion(emotion: Emotion) {
    this.emotion = emotion;
    this.emotionAge = 0;
    this.lines = [];
  }

  /** 指示が来た。待機の動きをすぐやめ、待ち時間を 0 に戻す */
  wake() {
    this.idleClock.wake();
  }

  /** 確かめるため：待機の動き act を今すぐ見せる。省くと、待ち時間を次の段階まで飛ばす */
  playIdle(act?: IdleAct) {
    // 座り専用の動き（足ぶらぶら・座って居眠りして起きる）は、立っていたら先に腰かけてから
    // 居眠りも、立ったままはしない（要望40）。先に腰かけてから眠る
    if (act && (SIT_ONLY_IDLE.has(act) || act === "doze") && !this.sitClock.seated) {
      this.sit(true);
      this.idleAfterSit = act;
      return;
    }
    if (act === "wallLean" && !this.wall) {
      this.walkTo(this.x > this.stage.width / 2 ? this.stage.width : 0, (interrupted) => {
        if (!interrupted) this.leanSoon = 0.35;
      });
      return;
    }
    if (!act) this.sceneClock.pretendAlone(SKIP_ALONE);
    this.idleClock.play(act);
  }

  /** いまの待機の場面 */
  get scene(): Scene {
    return this.sceneClock.now;
  }

  /** 使う人が PC を使っている（マウス・ウィンドウ・キーボードが動いた）ことを知らせる */
  userActive() {
    this.sceneClock.use();
  }

  /**
   * AI に任せた操作のあとに、操作の中身と結果に合わせた動きをする（#171）。
   * ほかの動きをしているあいだは、重ねずにしない（#146）。その動きのない体・腰かけていてできない動きも、しない
   */
  react(kind: Reaction) {
    if (this.busy || this.dragging) return;
    if (kind === "success") {
      this.hop();
      return;
    }
    const act = REACTION_ACTS[kind];
    if (!this.body.idleActs.includes(act) || (this.sitClock.active && !SEATED_IDLE.has(act))) return;
    this.reaction = act;
    this.idleClock.play(act);
  }

  /** 見えているウィンドウのある向き（-1〜1。画面の右がプラス）。左から順 */
  private get sights(): number[] {
    return this.ledges
      .filter((l) => l.id > 0)
      .map((l) => clamp(((l.left + l.right) / 2 - this.x) / (this.stage.width / 2), -1, 1))
      .filter((v) => Math.abs(v) > 0.12)
      .sort((a, b) => a - b);
  }
  /** 見比べる 2 つの向き。1 つしかなければ、その反対側 */
  private get sightPair(): [number, number] {
    const s = this.sights;
    if (!s.length) return [-0.5, 0.5];
    return s.length === 1 ? [s[0], -s[0]] : [s[0], s[s.length - 1]];
  }
  /** 足場（ウィンドウの上のふち）の端の近くに立っている */
  private get nearLedgeEnd(): boolean {
    const on = this.ledges.find((l) => Math.abs(l.y - this.groundY) < 6 && this.x >= l.left && this.x <= l.right);
    return !!on && Math.min(this.x - on.left, on.right - this.x) < 0.5 * PX_PER_METER;
  }

  /** 壁ぎわに着いて、寄りかかるまでの間（秒）。0 なら待っていない */
  private leanSoon = 0;
  /** 寄りかかれる壁（画面の左右の端）。遠ければ null */
  private get wall(): { side: 1 | -1; dist: number } | null {
    const side = this.x > this.stage.width / 2 ? 1 : -1;
    const dist = (side > 0 ? this.stage.width - this.x : this.x) / PX_PER_METER;
    return dist <= WALL_NEAR ? { side, dist } : null;
  }

  /** 頭を撫でられているあいだに起きたこと（撫ではじめた・手が往復した・気分が変わった・手が離れた）を受け取る */
  set onPat(handler: ((event: PatEvent) => void) | undefined) {
    this.patClock.onEvent = handler;
  }

  /** いま頭を撫でられているか（手が頭にのっている） */
  get patted(): boolean {
    return this.patClock.active;
  }

  /** カーソルが頭の上にあって、撫でられるか（カーソルを手の形にするのに使う） */
  get pattable(): boolean {
    return this.overHead;
  }

  /** 撫でられる頭の真ん中と半径（ウィンドウの左上からの CSS ピクセル）。体が決めていなければ、体のいちばん上のあたり */
  get headSpot(): { x: number; y: number; r: number } {
    const head = this.body.head ?? { y: this.body.height * 0.86, r: this.body.height * 0.14 };
    return {
      x: this.x,
      y: this.groundY - (head.y - this.body.drop + this.lift) * PX_PER_METER,
      r: head.r * PX_PER_METER,
    };
  }

  /** 頭頂の画面上の高さ。アホ毛などモデルのいちばん上とは別に、衝突の見本で使う */
  get crownY(): number {
    const crown = this.body.crownHeight ?? this.body.height;
    return this.groundY - (crown + this.lift - this.body.drop) * PX_PER_METER;
  }

  /** いまの待機の動き（居眠りの「Zzz」を出すのに使う） */
  get idleMotion(): IdleMotion | null {
    return this.idle;
  }

  /**
   * いま動いているアニメーションの名前（足もとの札に出す。#241）。重なっていれば全部。
   * 名前は用語辞書の ani_ に合わせる。名前のないものは docs/motions.md の「今ある名前で書くもの」の書き方にする
   */
  get motionNames(): string[] {
    const names = new Set<string>();
    const p = this.press;
    if (this.dragging) names.add("ani_つかまれる");
    if (this.spinDrag || this.spinBack) names.add("ani_回される");
    if (this.follow === "become") names.add("ani_カーソルになる");
    // マウスを追いかける・よけるは、ani_歩く で書く
    if (this.walk || this.dodge?.phase === "walk" || (this.follow === "chase" && this.chase.phase !== "idle")) {
      names.add("ani_歩く");
    }
    if (this.jumping) names.add("ani_ジャンプ");
    if (this.headBumpTime !== null) names.add("ani_画面上端に頭をぶつける");
    if (this.crouching) names.add("ani_しゃがむ");
    if (this.hopT >= 0) names.add("ani_はねる");
    // 透明なパネルを押すのは、ani_クリック のくり返し
    if (this.tapping || this.panelOn) names.add("ani_クリック");
    if (p) names.add(p.low ? LOW_NAMES[p.low.kind] : PRESS_NAMES[p.style ?? "stretch"]);
    if (this.typing) names.add("ani_タイピング");
    if (this.pocketing) names.add(POCKET_NAMES[this.pocketing.style]);
    if (this.scrolling) names.add("ani_スクロール");
    if (this.idle) names.add(IDLE_NAMES[this.idle.act]);
    const sitName = this.sitClock.motionName;
    if (sitName) names.add(sitName === "standUp" ? "ani_立ち上がる" : "ani_座る");
    if (this.patClock.motion) names.add("ani_撫でられる");
    // 「踊る」は「曲にノル」とは別のもの（用語辞書）
    if (this.grooveClock.dancePart) names.add(DANCE_NAMES[this.grooveClock.dancePart]);
    if (this.grooveClock.moving && !this.grooveClock.inDance) names.add("ani_曲に乗る");
    // 考え中は、体のゆれではなく考えるポーズ（thinkClock）で見せる
    const state = STATE_NAMES[this.state];
    const shown = this.state === "thinking" ? this.thinkClock.amount : this.stateAmount;
    if (state && shown > 0.05) names.add(state);
    // 何もしないで立っているときの小さい体重移動
    if (this.rest > 0) names.add("ani_体重移動");
    return [...names];
  }

  /** いま何をしているか（#163）。体ぜんたいのゆれで見せる（キャラによらない）。頭の上の印は main.ts の StateMark */
  setState(state: AgentState) {
    if (state === this.state) return;
    this.state = state;
    this.stateT = 0;
    this.swayFrom = this.sway;
    if (state === "done" && !this.busy) this.hop();
  }

  /**
   * 状態ごとの、体ぜんたいのゆれ（足もとを軸に傾ける・小さくはねる）。
   * ほかの動きをしているあいだは、押す場所がずれないように、ゆれを止める
   */
  private updateState(dt: number, busy: boolean) {
    this.stateT += dt;
    const target = busy || this.state === "idle" ? 0 : 1;
    this.stateAmount += (target - this.stateAmount) * Math.min(1, dt * 4);
    const a = this.stateAmount;
    const t = this.stateT;
    // 状態が変わったときは、前の状態の傾きからなめらかに移る（体が 1 コマで起き上がらないように）
    const from = this.swayFrom;
    const k = 1 - smooth(Math.min(1, t / SWAY_SWITCH));
    let lean = 0; // 前（画面のこちら）へ傾ける。マイナスでうしろへ
    let tilt = 0; // 横へ傾ける
    let bob = 0; // はねる高さ（メートル）
    switch (this.state) {
      case "thinking": // 体ぜんたいはゆらさない。考えるポーズ（Motion.think）を体が見せる
        break;
      case "working": // せかせかと小さくはねる
        bob = Math.abs(Math.sin(t * 7)) * 0.025;
        tilt = Math.sin(t * 3.5) * 0.015;
        break;
      case "waiting": // こちらをのぞきこむように前へ。ときどき左右に
        lean = 0.1 + Math.sin(t * 2) * 0.02;
        tilt = Math.sin(t * 0.9) * 0.03;
        break;
      case "trouble": // しょんぼりうしろへ、小さくふるえる
        lean = -0.06;
        tilt = Math.sin(t * 22) * 0.01;
        break;
      case "done":
      case "idle":
        break;
    }
    const mix = (to: number, was: number) => to * a * (1 - k) + was * k;
    this.sway = { lean: mix(lean, from.lean), tilt: mix(tilt, from.tilt), bob: mix(bob, from.bob) };
    this.root.rotation.set(this.sway.lean, 0, this.sway.tilt);
    return this.sway.bob;
  }

  update(dt: number, cue: CuePose | null = null) {
    this.time += dt;
    this.startAfterLanding();
    this.keepGrounded();
    const before = this.x;
    // 頭の場所は、前のコマで描いた高さで測る
    const headSpot = this.headSpot;
    this.updateSpin(dt);

    const ownWalk = !!this.walk?.own;
    if (this.walk) {
      const w = this.walk;
      w.t += dt;
      // だんだん速くなって歩き、だんだん遅くなって止まる
      this.x = w.t >= w.time ? w.to : w.from + Math.sign(w.to - w.from) * w.plan.at(w.t);
      if (w.near && w.time - w.t <= w.near.lead) {
        const near = w.near;
        w.near = undefined;
        near.start();
      }
      if (w.t >= w.time) {
        this.walk = null;
        w.onArrive?.(false);
      }
    } else if (this.atHome) {
      this.x = Math.max(this.stage.width - 200 * SIZE, this.stage.width / 2);
    }
    this.updateFollow(dt);
    this.updateDodge(dt);
    this.x = this.clampX(this.x);

    // ---- いま何をしているかを決めて、キャラの体に見せ方を任せる ----
    const moved = this.x - before;
    this.walkV = this.walk && dt > 0 ? moved / dt : 0;
    this.lift = 0;
    // カーソルになって浮く
    this.lift += this.floatLift;
    this.updateCrouch(dt);
    const jump = this.updateJump(dt);
    const leap = this.press?.style ? this.updateLeap(dt) : null;
    const low = this.press?.low ? this.updateLow(dt) : null;
    const scroll = this.updateScroll(dt);
    this.updatePanel(dt);
    const tap = this.updateTap(dt);
    const poke = this.updatePoke(dt);
    const typing = this.updateTyping(dt);
    const pocket = this.updatePocket(dt);
    let hopShape: HopShape | null = null;
    if (this.hopT >= 0) {
      this.hopT += dt;
      if (this.hopT > HOP_TIME) this.hopT = -1;
      else hopShape = hopAt(this.hopT, this.hopSize);
    }
    const hop = hopShape?.lift ?? 0;
    const activeCue = this.headBumpTime !== null || this.dragging || this.held > 0.15 || this.floating > 0.15 ||
      jump || low || leap || tap || poke || typing || pocket || scroll ? null : cue;
    // 頭を撫でられる。ほかの動きをしているあいだは始めない（つかむ・回す・押すなどが先）
    const c = this.cursor;
    const patOk =
      this.headBumpTime === null && !activeCue && !this.busy && !this.dodge && !this.outsideDrag && !this.spinDrag &&
      this.chase.phase === "idle" && this.floating <= 0.01 && this.held <= 0.01;
    if (!patOk) this.patClock.stop();
    // 腰かける・立ち上がる途中は、撫でられない（腰かけきったら、座ったまま撫でられる）
    // 腰かけたら、いま向いている側（後ろ向きなら、回るのが近い側）へ少し斜めに向く（反対側へ向き直らない。決定 027）。正面を向いていたら、画面の真ん中のほうへ
    if (!this.sitClock.active) {
      const facing = this.body.facing ?? 0;
      const side = Math.atan2(Math.sin(facing), Math.cos(facing));
      this.sitClock.face = Math.abs(side) >= FACING_SIDE_MIN ? (side > 0 ? 1 : -1) : this.x > this.stage.width / 2 ? -1 : 1;
    }
    const sit = this.sitClock.update(dt) ?? this.seatJumpSit(jump);
    this.sitMotion = sit;
    const sitMoving = this.sitClock.active && !this.sitClock.seated;
    const pat = this.patClock.update(dt, c, headSpot, { x: this.x, y: this.groundY }, PX_PER_METER, patOk && !sitMoving);
    // 考え中（状態が thinking のあいだ）。ほかの動きをしているあいだは、考えるポーズから抜けて、そちらをする。
    // 腰かけているあいだは、手をふちについているので、考えるポーズはしない
    // 操作のあとの動き（#171）を見せているあいだは、考え中・話している途中でも、その動きを続ける（考えるポーズはしない）
    if (this.reaction && this.idleClock.playing !== this.reaction) this.reaction = null;
    const reacting = this.reaction !== null;
    const thinkOk =
      !reacting && patOk && pat === null && !this.tapping && !this.typing && !this.scrolling && !this.dragging && this.hopT < 0 &&
      this.crouchAmount <= 0.01 && !this.jumping && !this.sitClock.active;
    const think = this.thinkClock.update(dt, this.state === "thinking", thinkOk);
    this.overHead = patOk && c !== null && Math.hypot(c.x - headSpot.x, c.y - headSpot.y) <= headSpot.r;
    // 曲に合わせて揺れる（#204）。ほかの動き・撫でられているあいだ・AI の状態の動きのあいだ・腰かける／立つ途中は揺れない。
    // 待機の動き（座っているときの足ぶらぶらも）をしているときは、終わるのを待ってから揺れ始める
    const grooveOk =
      patOk && !pat && !this.busy && !this.dodge && this.hopT < 0 && this.crouchAmount <= 0.01 &&
      (this.state === "idle" || this.state === "done") && !this.idle && !sitMoving &&
      // 話しかけられて聞いているあいだ（askBack）は、曲に乗らない
      this.listening <= 0;
    this.updateListening(dt);
    this.feedGrooveSample(dt);
    // 跳んでいる途中で別の動きが始まったら、宙の高さと形からなめらかにつなぐ（一瞬で床へ落ちないように）
    if (this.grooveWasOk && !grooveOk && this.grooveClock.hopping) this.beginTransition();
    this.grooveWasOk = grooveOk;
    // 見本（曲なしの踊り）には、曲で決めたことを当てはめない
    this.grooveClock.choice = this.grooveSample ? null : this.chosenSong;
    const groove = this.grooveClock.update(dt, grooveOk, !this.talking);
    // 腰かけきっているときは、脚を使わずに上半身だけで揺れる（腰かける・立つ途中は揺れない）。
    // 立ち上がるときは、揺れが収まりきるまで上半身だけのままにする（手が、ふちから乗り方の形へ一瞬で飛ばないように）
    if (this.sitClock.seated) this.grooveLegs = 0;
    else if (!groove || (!this.sitClock.active && grooveOk)) this.grooveLegs = 1;
    if (groove) groove.legs = this.grooveLegs;
    // ほかの動きをしていなければ、待機の動きをする。何か始まったら、すぐやめる（重ねない。#146）
    const idleBusy =
      activeCue !== null ||
      this.headphoneClock.active ||
      this.busy ||
      this.headBumpTime !== null ||
      pat !== null ||
      // 揺れているあいだと、揺れ始めるのを待っているあいだは、待機の動きを始めない
      // （曲が静かで、控えめにうなずいているだけのときは、待機の動きにゆずる）
      (this.grooveClock.moving && !this.grooveClock.yields) ||
      (this.grooveClock.wants && !this.idle) ||
      (this.talking && !reacting) ||
      this.hopT >= 0 ||
      this.dodge !== null ||
      this.floating > 0.01 ||
      this.chase.phase !== "idle" ||
      sitMoving ||
      Math.abs(moved) > 0.01;
    // 近くで動いているカーソルに気を取られているあいだは、きょろきょろしない（見るものがあるので）
    const attending = this.watch.attending;
    if (attending) this.idleClock.drop("look");
    // 腰かけているあいだは、座ってできる動きだけ。立っているあいだは、座り専用の動きを選ばない
    const seatedIdle = this.sitClock.active;
    const idleActs = this.body.idleActs.filter((act) =>
      (seatedIdle ? SEATED_IDLE.has(act) : !SIT_ONLY_IDLE.has(act)) && !(attending && act === "look") &&
      // 居眠りは、床かウィンドウのふちに腰かけて、体を支えているときだけ（要望40）
      !((act === "doze" || act === "nodOff") && !this.canSleep) &&
      !(act === "wallLean" && !this.wall) &&
      !(act === "compare" && this.sights.length < 2) &&
      !(act === "footTest" && !this.nearLedgeEnd) &&
      // 気になるものを見ているあいだは、新しい待機の動きを始めない
      !this.links.attending);
    // 考え中・作業中は、待機の動き（あくび・スマホなど）をしない。立って待つ体重の乗せかえだけは続ける
    // 話しかけられて聞いているあいだも、待機の動きをしないで聞く
    const quiet = !reacting && (this.state === "thinking" || this.state === "working" || think !== null || this.listening > 0);
    // 指示なしで歩いている・自分から座る（立つ）だけなら、待ち時間は数えつづける
    const own = (ownWalk || (sitMoving && this.seatOwn)) && !this.commandActive && !this.dragging && pat === null && !this.talking;
    // 待機の場面：触っている・チャットで話しているあいだは、かまっている（NEMU. が自分から話すひとことは入れない）
    this.sceneClock.update(dt);
    if (pat !== null || this.dragging || this.spinDrag || this.listening > 0 || (this.talking && this.lines.length > 0)) this.sceneClock.care();
    this.idleClock.scene = this.scene;
    const idlePose = this.idleClock.update(dt, idleBusy, idleActs, quiet, own);
    const idleBefore = this.idle;
    const idleHidden = this.commandActive || this.dragging || activeCue !== null;
    // 指示・ドラッグ・合図で隠れているあいだに消えかけていた待機の動きは、そこで終える
    // （消えるのに時間をかける動きが、はねるなどの短い動きのあとで、消えかけのポーズのまま一瞬戻って見えないように）
    if (idleHidden && idlePose && idlePose.w < 1) this.idleClock.cut();
    this.idle = idleHidden ? null : idlePose;
    // 待機の動きの途中で、別の待機の動き（AI の操作のあとの動きなど）に変わったら、ポーズをなめらかにつなぐ
    if (idleBefore && this.idle && this.idle !== idleBefore && this.idle.prev?.act !== "doze" && idleBefore.w > 0 && idleBefore.time - idleBefore.t > 0.05 && this.transition?.elapsed !== 0) {
      this.beginTransition();
    }
    // 立って待っている度合い。止まって少ししてからゆっくり上がり、何か始まったらすぐ下がる
    // 腰かけているあいだは、足に体重を乗せかえない
    if (idleBusy || seatedIdle) this.rest = Math.max(0, this.rest - dt / REST_OUT);
    else if (this.idleClock.idleFor > REST_DELAY) this.rest = Math.min(1, this.rest + dt / REST_IN);
    const idle = this.idle;
    // 近くにカーソルがあれば、そちらを見る（#274）。ほかの動き・大きな待機の動きのあいだは見ない。
    // 撫でられているあいだは、撫でられる動きを先にする。手が離れたあとは、また見る（撫でる前は、近づく手を見上げる）
    const calm = !idle || idle.act === "shift" || idle.act === "toeTap" || (idle.act === "look" && attending);
    const watchOk =
      calm && !think && !this.busy && !this.dodge && !this.spinDrag && !this.follow && !this.gaze && this.attention <= 0 &&
      (!pat || pat.after > 0.05) &&
      this.floating <= 0.01 && this.held <= 0.01 && this.crouchAmount <= 0.01;
    const bodyHeight = this.body.height * PX_PER_METER;
    const watch = this.watch.update(
      dt,
      c,
      // 体の真ん中より少し上。腰かけている・しゃがんでいるあいだは、体が下がった分だけ下
      { x: this.x, y: this.groundY - (this.lift - this.body.drop) * PX_PER_METER - bodyHeight * 0.6 },
      bodyHeight,
      watchOk,
    );
    this.maybeBackOff(dt, watch);
    this.fadeEmotion(dt);
    this.updateLines(dt);
    // 話しかけられて外すあいだは、聞き返すひとことを話していても、手を止めない
    const takingOff = this.listening > 0 && patOk && !pat && !this.busy && !this.dodge && !sitMoving;
    this.headphoneClock.handsFull = this.grooveClock.usesHands;
    const headphones = this.headphoneClock.update(dt, (grooveOk && !this.talking) || takingOff, groove !== null, this.grooveClock.wants, this.grooveClock.inDance);
    const calmState = this.state === "idle" || this.state === "done";
    const canLook =
      !this.commandActive && !this.dragging && !this.spinDrag && !this.follow && !this.gaze && !think && !pat && activeCue === null &&
      this.headBumpTime === null && idle?.act !== "doze" && idle?.act !== "nodOff" && this.held <= 0.01 && this.floating <= 0.01 && this.crouchAmount <= 0.01 &&
      this.dodge === null && !sitMoving;
    const link = this.links.update(dt, {
      free: !idleBusy && calmState && canLook && !seatedIdle,
      acting: !!idle && !calm,
      canLook,
      canMove: this.dynamicIdle && this.scene !== "together" && calmState && !seatedIdle && !this.inMusic,
      canTurn: this.dynamicIdle,
      talking: this.talking,
      // かまわれているあいだは、返事を待つときと同じように、使う人のほうへ体と顔を向ける
      waiting: this.state === "waiting" || this.scene === "together",
    });
    // 気になるもの・話している相手（人間）が先。ちらっと人間を見るのは、近くのカーソルを見ていないときだけ
    const linkFirst = link && (link.screen || this.talking || this.state === "waiting" || !watch);
    const lip = this.lipSync.update(dt);
    const m: Motion = {
      headphones,
      lip,
      dt,
      time: this.time,
      // 浮いて動くとき・つかまれているとき・とびおりているときは、足を運ばない
      sights: this.idle?.act === "compare" ? this.sightPair : undefined,
      wall: this.idle?.act === "wallLean" ? this.wall : null,
      stride: this.floating > 0.3 || this.dragging || low?.drop ? 0 : moved,
      moved,
      walk: this.walk ? { left: this.walk.to - this.x, eta: Math.max(0, this.walk.time - this.walk.t), face: this.walk.face } : null,
      restTurn: this.links.turn,
      lift: this.lift,
      hop,
      hopShape,
      floating: this.floating,
      floatLift: this.floatLift,
      held: this.held,
      crouch: this.crouchAmount,
      jump,
      leap,
      low,
      tap,
      poke,
      typing,
      pocket,
      scroll,
      cue: activeCue,
      look: jump?.side
        ? null
        : c && !this.dragging && !this.commandActive &&
          // 撫でる手が離れたあとは、手を目で追う
          (this.follow === "chase" || (this.dodge && this.dodge.phase !== "rest") || (pat && pat.after > 0.05))
          ? { x: c.x, y: c.y, feetX: this.x, groundY: this.groundY }
          : this.gaze
            ? { ...this.gaze, feetX: this.x, groundY: this.groundY, screen: true }
            : linkFirst
              ? { ...link, feetX: this.x, groundY: this.groundY }
              : watch
                ? { ...watch, feetX: this.x, groundY: this.groundY }
                : null,
      emotion: this.emotion,
      feeling: this.lines[0]?.feeling ?? null,
      burst: this.lines[0]?.burst ?? null,
      mood: this.lines.length > 0 ? null : (this.felt ?? this.mood),
      lateNight: isLateNight(new Date().getHours()),
      idle,
      pat,
      headBump: null,
      groove,
      sit,
      think,
      rest: this.rest,
      spin: this.spin,
      talking: this.talking,
      nods: this.nods,
      attending: this.attention > 0,
    };
    this.nodding = Math.max(0, this.nodding - dt);
    const busy =
      !!(activeCue || this.walk || jump || leap || low || tap || typing || pocket || scroll || hopShape || pat || (this.press?.settle ?? 0) > 0) ||
      this.held > 0.01 ||
      this.floating > 0.01 ||
      this.crouchAmount > 0.01;
    // 立ったまま向きを変えている
    const standing = this.body.facing ?? 0;
    const turning = Math.abs(standing - this.lastFacing) > 0.0005;
    this.lastFacing = standing;
    // 呼吸と体重移動くらいしか動いていない（描く回数を減らしてよい。要望35）
    this.still = !busy && this.nodding === 0 && !this.transition && !this.drag && !this.spinDrag && !this.talking && !lip && !groove && !this.headphoneClock.active && !think && !pat &&
      !sitMoving && !poke && !link && !turning && this.headBumpTime === null && !this.gaze && (this.state === "idle" || this.state === "done") &&
      (!idle || idle.act === "shift" || idle.act === "doze");
    const stateBob = this.updateState(dt, busy) * (this.sitClock.active ? 0 : 1);
    this.root.rotation.y = this.spin + cueFacing(activeCue);
    const body = this.body;
    for (const object of body.poseObjects ?? []) {
      const turn = this.lastTurns.get(object);
      if (turn) turn.copy(object.quaternion);
      else this.lastTurns.set(object, object.quaternion.clone());
    }
    this.lastDt = dt;
    body.pose(m);
    this.lift = this.lift + body.rise + hop + stateBob;

    const feet = this.stage.toWorld(this.x, this.groundY);
    const { x: lastX, y: lastY } = this.root.position;
    let offsetY = this.lift - body.drop;
    const transition = this.transition;
    if (transition) {
      transition.elapsed += dt;
      // 体の向きが大きく変わるとき（後ろ向きのスクロールから前向きの動きへなど）は、ゆっくり向き直る
      // しゃがんだところから立つときは、脚の形も腰を上げるのと同じ時間をかけて変える
      transition.time ??= Math.max(
        TRANSITION_TIME + TRANSITION_TURN * transition.pose[0].rotation.angleTo(transition.pose[0].object.quaternion) / Math.PI,
        transition.offsetY < 0 ? transition.heightTime : 0,
      );
      const k = smooth(Math.min(1, transition.elapsed / transition.time));
      const heightK = smooth(transition.elapsed / transition.heightTime);
      offsetY = THREE.MathUtils.lerp(transition.offsetY, offsetY, heightK);
      // 跳ぶ前に大きく向き直ると脚の形はゆっくり変わる。腰も実際にひざが曲がった分だけ下げる
      if (jump && heightK > k) offsetY += body.drop * (heightK - k);
      const blend = SETTINGS.switch;
      const legs = this.body.legObjects ?? NO_LEGS;
      const coast = blend.coast * (1 - Math.exp(-transition.elapsed / blend.coast));
      let done = heightK === 1 && k === 1;
      const goal = (transition.feet && body.feet?.()) || [];
      const goalY = this.lift - body.drop;
      const wasWalking = transition.walkDirection !== null;
      transition.pose.forEach((p, i) => {
        const { object, position, scale, spin } = p;
        // 大きく変わる関節ほど、時間をかけて変える（体全体の向きと位置は、いっしょに動かす）
        // 脚は、床についた足が滑って見えないよう、体全体と同じ速さで変える
        p.time ??= i === 0 || wasWalking || legs.has(object) ? transition.time! : Math.max(transition.time!, Math.min(blend.max, TRANSITION_TIME + blend.joint * Math.max(0, p.rotation.angleTo(object.quaternion) - blend.from)));
        const own = smooth(Math.min(1, transition.elapsed / p.time));
        if (own < 1) done = false;
        const speed = spin.length();
        const rotation = i > 0 && speed > 0.01 && !wasWalking && !legs.has(object)
          ? new THREE.Quaternion().setFromAxisAngle(spin.clone().divideScalar(speed), speed * coast).multiply(p.rotation)
          : p.rotation;
        object.position.lerp(position, 1 - own);
        // 次のポーズが動いて、近い回り道が反対側に変わっても、始めた側から回りつづける（途中で腕が反対へ飛ばないように）
        if (p.goal && p.goal.dot(object.quaternion) < 0) object.quaternion.set(-object.quaternion.x, -object.quaternion.y, -object.quaternion.z, -object.quaternion.w);
        else if (!p.goal && rotation.dot(object.quaternion) < 0) object.quaternion.set(-object.quaternion.x, -object.quaternion.y, -object.quaternion.z, -object.quaternion.w);
        p.goal = (p.goal ?? new THREE.Quaternion()).copy(object.quaternion);
        turnToward(object.quaternion, rotation, 1 - own);
        object.scale.lerp(scale, 1 - own);
      });
      // 歩いている途中などで切り替えて、足の置き場所が大きく変わるときは、両足を滑らせず、片足ずつ踏みかえる
      if (transition.feet?.length === 2 && goal.length === 2) {
        const base = this.root.position;
        const from = transition.feet.map((p) => p.clone().sub(feet));
        const to = goal.map((p) => p.clone().sub(base).setY(p.y - base.y + goalY));
        const far = from.map((p, i) => Math.hypot(p.x - to[i].x, p.z - to[i].z));
        if (transition.stepTime === undefined) {
          const floor = (list: THREE.Vector3[]) => Math.min(...list.map((p) => p.y)) - body.ankle!;
          // 腰を落とす前なら、腰かけるときも立っている足から片足ずつ置き直せる
          const standing = !sit || (sit.k === 0 && sit.tuck === 0);
          const grounded = !jump && !leap && standing && !low && !hop && !this.dragging && Math.abs(floor(from)) < 0.03 && Math.abs(floor(to)) < 0.03;
          transition.stepTime = grounded && Math.max(...far) > STEP_FAR ? Math.min(0.45, 0.2 + Math.max(...far)) : 0;
          transition.raised = wasWalking && this.walk && moved !== 0 ? smooth(Math.abs(from[0].y - from[1].y) / 0.06) : 0;
        }
        const time = transition.stepTime;
        const u = time > 0 ? transition.elapsed / time : 1;
        const lastDrop = transition.turnDrop;
        const remaining = lastDrop ? lastDrop.depth * (1 - smooth((transition.elapsed - lastDrop.at) / TURN_RISE_TIME)) : 0;
        offsetY -= remaining;
        if (remaining > 0) done = false;
        if (u < 1) {
          done = false;
          // 上がっているほう（前へ出していた足）から
          const first = from[0].y >= from[1].y ? 0 : 1;
          // 歩き出すとき、すでに浮いている足は先に下ろし、床に残った足を振り出す時間をとる
          const raised = transition.raised ?? 0;
          const landing = 0.5 - 0.25 * raised;
          const targets = from.map((p, i) => {
            const step = THREE.MathUtils.clamp(i === first ? u / landing : (u - landing) / (1 - landing), 0, 1);
            const alreadyRaised = i === first ? raised : 0;
            const travel = THREE.MathUtils.lerp(smooth(step), THREE.MathUtils.smootherstep(step, 0, 1), alreadyRaised);
            const at = p.clone().lerp(to[i], travel);
            const lift = Math.min(0.06, far[i] * 0.3) * (1 - alreadyRaised);
            at.y += lift * Math.sin(Math.PI * step) ** 2;
            return at.add(base).setY(at.y - offsetY);
          });
          const reversing = this.walk != null && this.walk.face !== false &&
            (transition.walkDirection ?? 0) * (this.walk.to - this.walk.from) < 0;
          const weight = smooth(u / 0.2) * (1 - smooth((u - 0.8) / 0.2));
          // 残っている下げ幅を織り込んだ足の位置で解き、まだ届かない分だけ腰を下げ足す。
          const extra = body.putFeet?.(targets, weight, reversing) ?? 0;
          if (extra > 0) transition.turnDrop = { depth: remaining + extra, at: transition.elapsed };
          offsetY -= extra;
        }
      }
      if (done) this.transition = null;
    }
    // いま描くポーズの頭頂で判定する。
    const approachesCeiling = !!(this.dragging || jump || hop);
    if (approachesCeiling || this.headAtCeiling) {
      const crown = body.crownHeight ?? body.height;
      // ドラッグでは上端で止める前の希望位置を使い、前のコマの反応で頭が下がっても衝突を繰り返さない。
      const wantedY = Math.min(this.drag?.wantY ?? this.groundY, this.stage.floorY);
      const gap = wantedY - (offsetY + crown) * PX_PER_METER;
      if (gap > 12 * SIZE) this.headAtCeiling = false;
      if (approachesCeiling && gap <= 0) {
        if (!this.headAtCeiling) {
          // まだ頭を抱えているあいだにもう一度ぶつけたら、抱えたところから（手を一瞬で下ろさない）
          this.headBumpTime = this.headBumpTime === null ? 0 : Math.min(this.headBumpTime, HEAD_BUMP.reach);
          this.onHeadBump?.();
        }
        this.headAtCeiling = true;
        offsetY = this.groundY / PX_PER_METER - crown;
      } else if (this.dragging) {
        offsetY += (this.groundY - wantedY) / PX_PER_METER;
      }
    }
    const t = this.headBumpTime;
    this.bumpNow = null;
    if (t !== null) {
      // 押す・文字を打つなどの指示が来たら、手が目標からずれないようにそちらへ譲る。
      if (leap || low || tap || poke || typing || pocket || scroll || this.follow === "become") {
        this.headBumpTime = null;
      } else {
        const recovery = 1 - smooth((t - HEAD_BUMP.release) / (HEAD_BUMP.end - HEAD_BUMP.release));
        const recoil = 1 - smooth((t - HEAD_BUMP.flinch) / 0.22);
        const hold = smooth((t - HEAD_BUMP.flinch) / (HEAD_BUMP.reach - HEAD_BUMP.flinch)) * recovery;
        const flinch = 0.8 * recoil + 0.2 * hold;
        this.bumpNow = { flinch, hold };
        // つなぎの途中は、覚えたポーズに抱えた形が入っているので、足りない分だけ足す（2 回かけて、手が飛ばないように）
        const past = transition?.bump;
        const left = past ? 1 - smooth(Math.min(1, transition.elapsed / transition.time!)) : 0;
        const held = past ? past.hold * left : 0;
        m.headBump = {
          flinch: flinch - (past ? past.flinch * left : 0),
          hold: held < 1 ? Math.max(0, (hold - held) / (1 - held)) : 0,
          pain: recovery,
        };
        this.headBumpTime = t + dt < HEAD_BUMP.end ? t + dt : null;
      }
    }
    this.lift = offsetY + body.drop;
    this.root.position.set(feet.x, feet.y + offsetY, 0);
    body.settle(m, this.root.position.x - lastX, this.root.position.y - lastY, offsetY);
    const facing = body.object.getWorldDirection(this.facingVector).x;
    if (Math.abs(facing) >= FACING_SIDE_MIN) this.facingSide = facing > 0 ? 1 : -1;
    this.cueBoard.update(m.cue, body.height, m.cue ? body.cueWrist?.() : undefined);
    // 指さしが完成したフレームを描いてから、指先が届いたと知らせる
    const pointing = this.tapping;
    if (pointing?.target && !pointing.touched && pointing.t >= POINT_CONTACT) {
      pointing.touched = true;
      pointing.onTouch?.();
    }
    if (this.leanSoon > 0) {
      this.leanSoon = idleBusy && this.leanSoon < 0.3 ? 0 : Math.max(0, this.leanSoon - dt);
      if (this.leanSoon === 0 && !idleBusy) this.idleClock.play("wallLean");
    }
    this.updateTaskbarOver();
    this.updateReturn(dt);
    this.updateSeatTurns(dt, !idleBusy && !quiet);
    // 眠くなった：立ったままでは眠らず、まず腰を下ろす（要望40）。宙に置かれているときは支えがないので眠らない
    if (this.dynamicIdle && this.idleClock.sleepy && !idleBusy && !quiet && !this.idle && !this.sitClock.active && !this.returnSeat &&
      this.ledgeAt(this.x, this.groundY).id !== AIR_LEDGE && this.body.idleActs.includes("nodOff")) {
      this.sit(true);
      this.idleAfterSit = "nodOff";
    }
    if (this.idleAfterSit) {
      if (this.sitClock.seated) this.idleClock.play(this.idleAfterSit);
      if (this.sitClock.seated || !(this.sitClock.active || this.returnSeat || this.busy)) this.idleAfterSit = null;
    }
  }

  /**
   * しゃがむ動き：しゃがむ → しゃがんだまま待つ → 立ち上がる。そのときの向きのまましゃがむ（向きは変えない）。
   * しゃがんでいる度合い（crouchAmount）を進める
   */
  private updateCrouch(dt: number) {
    const c = this.crouching;
    if (!c) return;
    c.t += dt;
    const up = c.t - CROUCH_DOWN - c.hold; // 立ち上がり始めてからの時間
    let amount: number;
    if (up < 0) {
      amount = clamp(c.t / CROUCH_DOWN, 0, 1);
    } else if (up < CROUCH_UP) {
      amount = 1 - up / CROUCH_UP;
    } else {
      amount = 0;
      this.crouching = null;
      c.onDone?.(false);
    }
    // 下がる・立ち上がるときの速さは、0 からだんだん速くなり、途中でいちばん速く、また 0 へ落ちる（なめらかに止まる）
    const inOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - 4 * (1 - x) ** 3);
    this.crouchAmount = inOut(amount);
  }

  /** ジャンプ：かがむ → 跳ぶ → 着地してひざで受けとめる → 立つ。跳んでいる高さと、別の高さへ跳び移るときの足もとを進める */
  private updateJump(dt: number): Motion["jump"] {
    const j = this.jumping;
    if (!j) return null;
    const crouch = j.mocap?.crouch ?? JUMP_CROUCH;
    const land = j.mocap?.land ?? JUMP_LAND;
    const style = { opening: j.opening, mocap: !!j.mocap, side: j.side, seated: !!j.sit, onward: !!j.finishOnLanding };
    j.t += dt;
    if (j.t < crouch) return { phase: "crouch", ...style, k: j.t / crouch };
    if (j.t < crouch + j.air) {
      // 跳ぶ。放物線で上がって下りる。別の高さへ跳び移るときは、足もとの高さも移していく
      const k = (j.t - crouch) / j.air;
      if (j.fromY !== undefined && j.toY !== undefined) {
        const e = k * k * (3 - 2 * k);
        // 腰かけたところからは、脚を伸ばしたぶん足もとを下げる（腰がふちから急に跳ね上がらないように）
        const seat = j.sit ? Math.min(j.sit.k * this.seatHeight * PX_PER_METER, Math.max(0, j.toY - j.fromY)) : 0;
        const start = j.fromY + seat * smooth(Math.min(1, k / SEAT_JUMP_RELEASE));
        this.ground = start + (j.toY - start) * e;
        // 横へ跳ぶときは、横へはほぼ同じ速さで進む（放物線に見えるように）
        if (j.fromX !== undefined && j.toX !== undefined) this.x = j.fromX + (j.toX - j.fromX) * k;
        this.lift += 4 * (j.sit ? SEAT_JUMP_HEIGHT : JUMP_HEIGHT * 0.6) * k * (1 - k);
      } else {
        this.lift += 4 * JUMP_HEIGHT * k * (1 - k);
      }
      return { phase: "air", ...style, k };
    }
    // 着地して、ひざで受けとめてから立つ
    if (j.toY !== undefined) {
      this.ground = j.toY >= this.stage.floorY - 1 ? null : j.toY;
      j.fromY = j.toY = undefined;
    }
    if (j.toX !== undefined) {
      this.x = j.toX;
      j.fromX = j.toX = undefined;
    }
    const k = Math.min(1, (j.t - crouch - j.air) / land);
    if (j.finishOnLanding || k >= 1) {
      this.jumping = null;
      j.onDone?.(false);
      return null;
    }
    return { phase: "land", ...style, k };
  }

  /** 腰かけたところから飛び降りる（#532）：ふちに手をついて押し、跳んだら手を離して脚を伸ばしていく */
  private seatJumpSit(jump: Motion["jump"]): Sit | null {
    const j = this.jumping;
    if (!j?.sit || !j.side || !jump || jump.phase === "land") return null;
    const sit = { ...j.sit, face: j.side };
    if (jump.phase === "crouch") {
      const push = smooth(jump.k);
      return { ...sit, hands: sit.hands + (1 - sit.hands) * push, lean: sit.lean + (0.55 - sit.lean) * push };
    }
    const left = 1 - smooth(Math.min(1, jump.k / SEAT_JUMP_RELEASE));
    if (left <= 0) return null;
    return {
      ...sit,
      k: sit.k * left,
      tuck: sit.tuck * left,
      hands: 1 - smooth(Math.min(1, jump.k / 0.14)),
      lean: 0.55 * left,
      settle: sit.settle * left,
      alert: sit.alert * left,
    };
  }

  /** ani_クリック の動きを進める。手がいちばん出たときに onTouch を呼ぶ */
  private updateTap(dt: number): Motion["tap"] {
    const p = this.tapping;
    if (!p) return null;
    p.t += dt;
    if (p.target) {
      // 体を押す側へ向ける。もうそちらを向いているほど、早く向き終わり、早く手を伸ばしはじめる
      if (!p.walking && !p.turn) {
        const off = p.target.side * Math.PI / 2 - (this.body.facing ?? 0);
        const far = Math.min(1, Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) / (Math.PI / 2));
        p.t = Math.max(p.t, POINT_REACH * (1 - far));
        const link = this.record.pick("command", Math.abs(Math.atan2(Math.sin(off), Math.cos(off))), 0, this.random);
        p.turn = { at: p.t, time: POINT_TURN * Math.max(0.25, far) * linkNumber(link, "turn", 1) };
      }
      if (p.walking) p.t = Math.min(p.t, POINT_CONTACT - dt);
      // 必ず指さしが完成したフレームを描いてから通知し、実クリックは release まで待つ。
      if (!p.touched || (p.action && !p.action.released)) p.t = Math.min(p.t, POINT_CONTACT);
      const withdraw = (p.t - POINT_CONTACT - TAP_HOLD) / POINT_RETURN_TIME_SCALE;
      // 手を戻したら終わり。体は押した側を向いたまま（元の向きへは戻らない。決定 027）
      if (withdraw >= POINT_WITHDRAW) {
        this.tapping = null;
        p.onDone?.(false);
        return null;
      }
      const returning = 1 - easeClick(withdraw / POINT_WITHDRAW);
      const progress = (p.t - POINT_REACH) / (POINT_CONTACT - POINT_REACH);
      const turn = p.turn ? easeClick((p.t - p.turn.at) / p.turn.time) : 0;
      const S = POINT_STAGES;
      const stage = ([from, to]: readonly [number, number]) => easeClick((progress - from) / (to - from));
      return {
        k: stage(S.raise) * returning,
        point: {
          dx: (p.target.x - this.x) / PX_PER_METER,
          above: (this.groundY - p.target.y) / PX_PER_METER,
          side: p.target.side,
          turn,
          walking: p.walking,
          weight: stage([0.2, 1]) * returning,
          finger: stage(S.shape) * returning,
          elbow: stage(S.raise) * (1 - (1 - POINT_ELBOW_KEEP) * stage(S.tuck)) * returning,
          indexBend: stage(S.hook) * (1 - stage(S.poke)) * returning,
          // 人差し指を曲げてから、右腕は NEMU. から指先を見て反時計回りに回し、そのあと伸ばして押す。
          roll: stage(S.roll),
          // 人差し指を曲げて前腕を回すあいだ、手を少し引いてから伸ばす
          // 押す場所へは、終わりぎわまで速さを残して届かせる（そっと置かず、ポチッと押す）
          extend: easeClick(clamp((progress - S.extend[0]) / (S.extend[1] - S.extend[0]), 0, 1) ** POINT_SNAP) -
            POINT_WINDUP * Math.sin(Math.PI * clamp((progress - S.hook[0]) / (S.extend[0] + 0.12 - S.hook[0]), 0, 1)),
        },
      };
    }
    return this.updatePokeTap(dt, p);
  }

  /**
   * 体の横を人差し指でつつく（ani_クリック のうち、押す場所を決めないもの）。構えるのを待ってから、
   * ためる → 突く → 触れる（onTouch）→ はね返る → 落ち着く の順に進める。終わったら onDone(false)。
   * 腕の構え（pokeReady）は updatePoke が上げ下げするので、ここでは null を返す
   */
  private updatePokeTap(dt: number, p: NonNullable<typeof this.tapping>): Motion["tap"] {
    if (this.pokeReady < 0.98) {
      // 構えができるまで待つ（時計を進めない）
      p.t = 0;
      return null;
    }
    if (p.t <= dt) this.startPoke(); // 構えができて最初のフレーム
    const a = this.pokeQuick ? POKE.quick : 1;
    const T = { cock: POKE.cock * a, strike: POKE.strike, contact: POKE.contact, recoil: POKE.recoil, settle: POKE.settle };
    let t = p.t;
    const cock = POKE_COCK * (this.pokeQuick ? 0.5 : 1);
    if (t < T.cock) {
      // ためる：指を少し引き、次につつく場所へ弧を描いて動く
      const u = t / T.cock;
      this.pokePush = -cock * smooth(u);
      this.pokeAimAt(smooth(u) * 0.8);
    } else if ((t -= T.cock) < T.strike) {
      // 突く：ゆっくり出て、だんだん速く。届くときも速さを少し残す（u²(2−u)。届くときの速さは u² の半分）
      const u = t / T.strike;
      this.pokePush = -cock + (1 + cock) * u * u * (2 - u);
      this.pokeAimAt(0.8 + 0.2 * u);
    } else if ((t -= T.strike) < T.contact) {
      // 触れて止まる。指先が少したわむ
      this.pokePush = 1;
      this.pokeAimAt(1);
      this.pokeBend = Math.sin(Math.PI * (t / T.contact));
      if (!p.touched) {
        p.touched = true;
        p.onTouch?.();
      }
    } else if ((t -= T.contact) < T.recoil) {
      // 戻る：構えより少し手前まで、なめらかに戻る（ゆっくり離れて、途中が速く、着く前にゆっくり）
      const u = t / T.recoil;
      this.pokeBend = 0;
      this.pokePush = 1 - (1 + POKE_OVERSHOOT) * smooth(u);
    } else if ((t -= T.recoil) < T.settle) {
      this.pokePush = -POKE_OVERSHOOT * (1 - smooth(t / T.settle));
    } else {
      this.pokePush = 0;
      this.pokeBend = 0;
      this.pokeEnded = 0;
      this.tapping = null;
      p.onDone?.(false);
    }
    return null;
  }

  /** つつく場所を決める。続けてつつくなら、前と同じあたり */
  private startPoke() {
    this.pokeQuick = this.pokeEnded < POKE_AGAIN;
    this.pokeFrom = { ...this.pokeAim };
    const spread = this.pokeQuick ? 0.25 : 1;
    const base = this.pokeQuick ? this.pokeAim : { x: 0, y: 0, z: 0 };
    this.pokeTo = {
      x: base.x * (1 - spread) + (this.random() - 0.5) * 0.03 * spread,
      y: base.y * (1 - spread) + (this.random() - 0.5) * 0.15 * spread,
      z: base.z * (1 - spread) + (this.random() - 0.5) * 0.1 * spread,
    };
  }

  /** つつく場所を、前の場所から次の場所へ u（0〜1）だけ動かす。途中は少し上へふくらませる（弧） */
  private pokeAimAt(u: number) {
    const f = this.pokeFrom;
    const to = this.pokeTo;
    const k = smooth(clamp(u, 0, 1));
    const travel = Math.hypot(to.y - f.y, to.z - f.z);
    this.pokeAim = {
      x: f.x + (to.x - f.x) * k,
      y: f.y + (to.y - f.y) * k + Math.sin(Math.PI * k) * Math.min(0.03, travel * 0.5),
      z: f.z + (to.z - f.z) * k,
    };
  }

  /**
   * つつく腕の構えを上げ下げし、体に渡す形を作る。パネルを出しているあいだと、つついているあいだは構える。
   * 構えは、ゆっくり上げてゆっくり下ろす。手は、つついていないあいだも少しだけ浮き沈みさせる（止まって見えないように）
   */
  private updatePoke(dt: number): Motion["poke"] {
    const poking = this.tapping !== null && !this.tapping.target;
    // どこかを指して押しているあいだは、構えを下ろす（押し終わった瞬間に、構えた腕が急に出ないように）
    const want = poking || (this.panelOn && this.panelShown > 0.3 && !this.busy) ? 1 : 0;
    if (want > 0 && this.pokeReady === 0) {
      // 構え始め：画面のまん中の側の手でつつく（パネルが画面の外に出ないように）
      this.pokeSide = this.x < this.stage.width / 2 ? 1 : -1;
      this.pokeAim = { x: 0, y: 0, z: 0 };
    }
    this.pokeReady = clamp(this.pokeReady + (want ? 1 : -1) * dt / POKE.ready, 0, 1);
    this.pokeEnded += dt;
    if (this.pokeReady <= 0) return null;
    const hover = poking ? 0 : 0.006 * Math.sin(this.time * 2.3);
    return {
      ready: smooth(this.pokeReady),
      push: this.pokePush,
      bend: this.pokeBend,
      aim: { x: this.pokeAim.x, y: this.pokeAim.y + hover, z: this.pokeAim.z },
      side: this.pokeSide,
    };
  }

  /**
   * パネルを出す・しまう。出しているあいだは、ほかのことをしていなければ、ときどき指でつつく（2回続けてつつくこともある）。
   * つつくのは、体の横を人差し指でつつく ani_クリック（tapInFront）と同じ動き
   */
  private updatePanel(dt: number) {
    const want = this.panelOn && !this.walk && !this.press && !this.dragging && !this.scrolling ? 1 : 0;
    this.panelShown += (want - this.panelShown) * Math.min(1, dt * 6);
    // 撫でられているあいだと、考え中（手をあごから下ろしきるまで）は、手を止める
    // 自動でつつくのは、のぼる・跳ぶなどの指示を終えてから。途中で tapInFront を呼ぶとその指示が中断される
    if (want === 0 || this.busy || this.patClock.active) return;
    if (this.state === "thinking" || this.thinkClock.amount > 0.05) {
      this.panelNext = Math.max(this.panelNext, 0.15);
      return;
    }
    this.panelNext -= dt;
    if (this.panelNext > 0) return;
    this.panelNext = this.random() < 0.35 ? 0.04 : 0.35 + this.random() * 0.8;
    this.tapInFront(() => this.onPanelPoke?.());
  }

  /** タイピングを進める。1文字打つたびに onKey を呼ぶ */
  private updateTyping(dt: number): Motion["typing"] {
    const p = this.typing;
    if (!p) return null;
    p.t += dt;
    const chars = [...p.text];
    if (p.shown < chars.length && p.t >= p.next) {
      p.shown++;
      p.hand = 1 - p.hand;
      p.otherKey = p.lastKey;
      p.lastKey = p.t;
      p.next = p.t + KEY_INTERVAL * (0.7 + this.random() * 0.6);
      p.onKey?.(chars.slice(0, p.shown).join(""));
    }
    // 打ち終わったら（最後の文字から1文字分たったら）、手を戻す
    const back = p.shown >= chars.length ? (p.t - p.next) / TYPE_READY : 0;
    if (back >= 1) {
      this.typing = null;
      p.onDone?.(false);
      return null;
    }
    const k = Math.min(1, p.t / TYPE_READY, 1 - Math.max(0, back));
    return { k, hand: p.hand, sinceKey: p.t - p.lastKey, sinceOther: p.t - p.otherKey };
  }

  /** ポケットにしまう動きを進める。閉じたものの場所は、足もとからの長さ（メートル）にして体に渡す */
  private updatePocket(dt: number): Motion["pocket"] {
    const p = this.pocketing;
    if (!p) return null;
    if (p.back) {
      // 閉じたタブが戻った：手を止め、顔を上げてから、たたみかけた紙を開き直して返す
      p.back.wait -= dt;
      if (p.back.wait <= 0) p.t -= dt * 1.8;
      if (p.style === "pop" || p.t <= BACK_AT) {
        if (p.back.wait <= 0) {
          const { onBack } = p.back;
          this.interruptMotion(true)();
          onBack();
          return null;
        }
      }
    } else if (p.style === "fold" && p.count > 1 && p.t >= ALIGN_AT && (p.align ?? 0) < ALIGN_TIME) {
      // 2 枚以上を受け取ったら、たたむ前に端を軽くそろえる（提案3）。つぎの紙は待たない
      p.align = (p.align ?? 0) + dt;
    } else p.t += dt;
    if (p.t >= (p.style === "fold" ? POCKET_FOLD_TIME : p.style === "out" ? OPEN_TIME : POCKET_TIME)) {
      this.pocketing = null;
      p.onDone?.(false);
      // しまっているあいだに閉じた分を、まとめてもう 1 回だけしまう（立ち姿に戻ったところから始めるので、姿勢は飛ばない）
      const later = p.later;
      if (later && !this.pocketing && !this.drag && !this.commandActive) {
        console.debug(`[pocket] あとから閉じた ${later.count} 枚を、まとめてしまう`);
        this.pocketing = { style: p.style, t: 0, from: later.from, title: later.title, count: later.count, later: null };
        return this.updatePocket(0);
      }
      return null;
    }
    const f = p.from;
    return {
      style: p.style,
      t: p.t,
      align: Math.min(1, (p.align ?? 0) / ALIGN_TIME),
      back: !!p.back,
      title: p.title,
      from: f
        ? {
            dx: (f.x - this.x) / PX_PER_METER,
            above: (this.groundY - f.y) / PX_PER_METER,
            width: f.width / PX_PER_METER,
            height: f.height / PX_PER_METER,
          }
        : null,
    };
  }

  /**
   * スクロールを進める。1回のあいだ：はじめの 6 割で力をこめて動かし（だんだん速く、最後はゆっくり）、残りでつかみ直しに戻る。
   * 後ろを向くあいだ（SCROLL_TURN_TIME）は、つかむ前の構えのまま
   */
  private updateScroll(dt: number): Motion["scroll"] {
    const s = this.scrolling;
    if (!s) return null;
    s.t += dt;
    if (s.t >= s.time) {
      this.scrolling = null;
      s.onDone?.(false);
      return null;
    }
    // 始めと終わりは、構える・戻る
    const k = Math.min(1, s.t / 0.25, (s.time - s.t) / 0.3);
    const u = (Math.max(0, s.t - SCROLL_TURN_TIME) % SCROLL_STROKE) / SCROLL_STROKE;
    const move = u < 0.6 ? smooth(u / 0.6) : 1 - smooth((u - 0.6) / 0.4);
    // 手の高さ（0 = ひざの前、1 = 頭の上）。下へは高いところから、上へは低いところから動かす
    return { k: smooth(k), high: s.down ? 1 - move : move };
  }
}
