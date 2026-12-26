import type { Ledge } from "./actor/sit";
import type { DeskMap } from "./desk";
import type { BodyCommand, BodyEvent } from "./messages";

/** 舞台の情報 */
export interface StageInfo {
  /** 床（タスクバーの上の端）の高さ。ウィンドウの上からの CSS ピクセル。null ならウィンドウの下の端 */
  floorY: number | null;
}

/** 枠のあるもの（ウィンドウの左上からの CSS ピクセル）と種類（icon・button・label など） */
export interface FrameRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind: string;
  /** 名前（ボタンの文字・アイコンの名前など）。ないときは空か、なし */
  name?: string;
}

/** 使う人が聞いている曲の様子（src-tauri/src/music/ の MusicPayload と同じ形） */
export type SongFeel = "bouncy" | "gentle" | "sad" | "intense" | "cool";

export interface Music {
  /** 曲を聞いているか */
  playing: boolean;
  /** 曲の番号。曲が鳴り始めるたびに 1 増える */
  song: number;
  /** テンポ。まだ分からなければ 0 */
  bpm: number;
  /** 送ったときに、拍のどこか（0 で拍ちょうど、0.5 で拍と拍のまん中） */
  phase: number;
  /** 拍がどれくらいはっきりしているか（0〜1） */
  confidence: number;
  /** いまの大きさが、ここ十数秒の平均の何倍か（サビで 1 を超える） */
  energy: number;
  /** 左右で違う成分の大きさ（対数）。サビで大きくなる。左右に分かれていない音・分からないときは null */
  wide?: number | null;
  /** 何回めに聞く曲か。同じ曲を止めて戻したときは変わらない（song は、鳴り直すたびに増える） */
  round?: number;
  /** 音の大きさ（対数）。音が出ていなければ null */
  loud?: number | null;
  /** 曲の終わりまでの長さ（秒）。分からなければ null */
  left?: number | null;
  /** 低音の大きさと、明るさ（高い音の割合）。どちらも対数。分からないときは null */
  low?: number | null;
  bright?: number | null;
  /** 曲の中の手拍子・スネア（2 拍に 1 回）から何拍たったか（0〜2）。はっきりしなければ null */
  claps?: number | null;
  /** この曲で踊ると決めてある踊りの id（設定の「ネムの踊り」）。決めていなければ null。曲名は届かない */
  dance?: string | null;
  /** その踊りを踊るところ（dance/dance.ts の DancePart）。フルなら null */
  part?: "hype" | "some" | null;
  /** サビの始まりから何秒たったか（始まる前は負）。サビの始まりを書いていない・何秒目か分からないときは null で、音の大きさで見分ける */
  chorus?: number | null;
  /** chorus を、流れている音を聞き分けて決めたか（踊りに置いてあるサビの音の特徴と照らし合わせた。拍までちょうど合っている） */
  chorusHeard?: boolean;
  /** いまの（まだなら次の）サビは、上半身だけで踊るか */
  upper?: boolean;
  /** いまの場面の雰囲気（はねる・ゆったり・しっとり・激しい・かっこいい。流れている音か、設定の「曲の雰囲気」に貼ったコメントから読む）。分からなければ null */
  feel?: SongFeel | null;
  /** 音から読んだ雰囲気がはっきり分けられないときの、もう 1 つの雰囲気 */
  near?: SongFeel | null;
  /** 前に通して聞いて覚えた、曲の区切り（いまの区切りと、次の区切り。決定 070）。覚えていない曲・何秒目か分からないときは null */
  plan?: SongPlan | null;
}

/** 覚えている曲の、いまの区切り。height は盛り上がりの高さ（0〜1）、chorus は何番めのサビか（サビでなければ 0）、sudden は始まりで一気に変わるか */
export interface SongPlan {
  height: number;
  chorus: number;
  /** いまの区切りに入ってからの長さ（秒） */
  since: number;
  sudden: boolean;
  /** 次の区切り。wait は、そこまでの長さ（秒） */
  next: { height: number; chorus: number; wait: number; sudden: boolean } | null;
}

/**
 * 体から見たバックエンド。Tauri の中では Rust（backend-tauri.ts）、
 * ブラウザだけで開いたときはダミー（backend-mock.ts）につながる。
 */
export interface Backend {
  readonly name: "tauri" | "browser";
  stageInfo(): Promise<StageInfo>;
  /**
   * マウスが別のモニターにあれば、NEMU. のウィンドウをそのモニターへ移し、移った先でのマウスの位置（CSS ピクセル）を返す。
   * 移らなかった（同じモニター・モニターが1枚・ブラウザ）ときは null（#33）
   */
  followCursor(): Promise<{ x: number; y: number } | null>;
  /** 歩いて行けるとなりのモニターがあるか（[左, 右]。要望33） */
  neighbors(): Promise<[boolean, boolean]>;
  /** 画面の端から、となりのモニターへ移る。移したら true */
  walkOver(dir: 1 | -1): Promise<boolean>;
  /** ふだんいる別の画面へ戻る（設定の「ふだんいる画面」）。移ったら true */
  goHome(): Promise<boolean>;
  /** 別の画面へ戻ってよくなった（頼まれた作業が終わった・別の画面がつながった・設定を替えた）ときに true、取り消す（次の作業が始まった）ときに false で呼ばれる */
  onGoHome(handler: (go: boolean) => void): Promise<void>;
  /** いま別の画面へ戻れるか（作業中・もう別の画面にいるなら false） */
  mayGoHome(): Promise<boolean>;
  /** モニターを外したなどで、ウィンドウが別のモニターへ移されたときに呼ばれる */
  onStageMoved(handler: () => void): Promise<void>;
  /**
   * NEMU. が腰かけられるウィンドウの上のふち（ウィンドウの左上からの CSS ピクセル）。前にあるウィンドウから順に。
   * 調べられないとき（Windows でない・バックエンドがまだ知らない）は空
   */
  ledges(): Promise<Ledge[]>;
  /**
   * 画面の地図（ウィンドウの見えている枠と重なりの順、腰かけられるふち）を受け取る。ウィンドウが動いた・前に出た・閉じたなどのたびに届く。
   * 届かないあいだ（古い版のバックエンド）は ledges() で聞き直す
   */
  onDesk(handler: (map: DeskMap) => void): Promise<void>;
  /** タスクバーが NEMU. の体より前に出た（スタートを開いたなど。true）・もとに戻った（false）ときに呼ばれる */
  onTaskbarOver(handler: (over: boolean) => void): Promise<void>;
  /** バックエンドからの指示を受け取る */
  onCommand(handler: (command: BodyCommand) => void): Promise<void>;
  /** 体で起きたことをバックエンドに知らせる */
  send(event: BodyEvent): Promise<void>;
  /**
   * マウスの位置（ウィンドウの左上からの CSS ピクセル）を受け取る。inside はウィンドウの中にあるか。
   * button はマウスのボタンを押しているか（ほかのアプリの上でも。何かをドラッグしているか見るのに使う）
   */
  onCursor(handler: (x: number, y: number, inside: boolean, button: boolean) => void): Promise<void>;
  /**
   * 画面に見えている枠のあるもの（デスクトップのアイコン、アプリや Web の中のボタン・アイコン・ラベルなど）。
   * ウィンドウの左上からの CSS ピクセル。よじ上る先を選ぶのに使う
   */
  findFrames(): Promise<FrameRect[]>;
  /**
   * 地面認識モード（#332）の、ウィンドウの中の地面（タイトルバー・タブの列・ツールバーなどの上の端）。腰かけるふちと同じ形で、kind と name がある。
   * 調べられないときは空
   */
  findGrounds(): Promise<Ledge[]>;
  /** 使う人が聞いている曲の様子を受け取る（#204）。曲を聞いているあいだは 0.1 秒ごと、止まったときに 1 回届く */
  onMusic(handler: (music: Music) => void): Promise<void>;
  /** 覚えた踊り。はじめに 1 回と、覚えた・忘れた・選んだ曲を変えたときに届く（中身は dance/dance.ts の parseDance で確かめる） */
  onDances(handler: (dances: unknown[]) => void): Promise<void>;
  /** true でクリックを下のアプリに通し、false で NEMU. が受け取る */
  setClickThrough(through: boolean): Promise<void>;
  /**
   * ネムがいるところ（家の中か、デスクトップか。src-tauri/src/place.rs）を受け取る。つないだときに 1 回と、変わるたびに届く。
   * 家にいるあいだは体のウィンドウが隠れているので、体を動かさない・描かない（main.ts）
   */
  onPlace(handler: (place: Place) => void): Promise<void>;
}

/** ネムがいるところ（src-tauri/src/place.rs の Place と同じ） */
export type Place = "room" | "desktop";

export async function connectBackend(): Promise<Backend> {
  if ("__TAURI_INTERNALS__" in window) {
    return (await import("./backend-tauri")).connect();
  }
  return (await import("./backend-mock")).connect();
}
