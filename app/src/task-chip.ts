import { icon } from "./icons";
import { SIZE } from "./stage";

/** 体の真ん中から、札の近いほうのふちまでの横の長さ（CSS ピクセル。NEMU. の大きさ 100% のとき） */
const SIDE_GAP = 70;
/** 押す場所のまわりで、札を重ねない半径（CSS ピクセル） */
const PRESS_CLEAR = 40;
/** 画面のふちからあける長さ（CSS ピクセル） */
const MARGIN = 8;

type Rect = { left: number; top: number; right: number; bottom: number };

/** 札を置く場所の、NEMU. から見た位置（横は、手もとの高さから 0：そのまま・1：1 段上・2：1 段下） */
type Spot = `${"right" | "left"}${number}` | "below" | "above";

/** 札を置くときに知っておくこと（どれも、ウィンドウの左上からの CSS ピクセル） */
export interface TaskChipPlace {
  /** NEMU. の真ん中 */
  x: number;
  /** 頭のてっぺんの少し上。札を頭の上に置くときは、札の下の端をここに合わせる */
  headY: number;
  /** 手もとの高さ */
  handY: number;
  /** 足もと */
  groundY: number;
  /** 重ねたくないもの（裏操作モードのパネルなど。吹き出し・頭の上の印は札の上に積むので入れない） */
  avoid: Rect[];
  /** 押しに行く場所（裏操作モード オフで、NEMU. が本物のマウスで押すところ）。なければ null */
  press: { x: number; y: number } | null;
}

/**
 * AI に任せた作業のあいだ（#434）、NEMU. のそばに出す札。「いまやっていること」のひとことと「止める」のボタン。
 * ふだんは頭のすぐ上に出し、吹き出し・頭の上の印・「！」はその上に積む（place が返す高さだけ、main.ts が上へずらす）。
 * 頭の上が押す場所・裏操作モードのパネルに重なる・画面に入らないときは、体の横（手もとの高さ → 1 段上 → 1 段下、広いほうの横から）・足もとの順に移す。
 * 押す場所には、画面のふちにかかっても重ねない（クリックを下に通すところに札があると、押せなくなるため）。
 * 「止める」は 1 回押せば止まる（タスクトレイの「AI を止める」と同じ）。位置は毎フレーム main.ts が NEMU. に合わせて動かす
 */
export class TaskChip {
  private readonly text: HTMLElement;
  private readonly stop: HTMLButtonElement;
  /** いま置いている場所。重ならないあいだは同じ場所に置き続ける（行ったり来たりしないように） */
  private spot: Spot | null = null;

  constructor(
    readonly el: HTMLElement,
    onStop: () => void,
  ) {
    this.text = el.querySelector<HTMLElement>(".task-text")!;
    this.stop = el.querySelector<HTMLButtonElement>(".task-stop")!;
    this.stop.prepend(icon("stop"));
    this.stop.addEventListener("click", () => {
      if (this.stop.disabled) return;
      this.stop.disabled = true;
      this.text.textContent = "止めています…";
      onStop();
    });
  }

  get shown() {
    return !this.el.hidden;
  }

  /** いまやっていることを出す。null なら消す（作業が終わった・止めた） */
  set(doing: string | null) {
    if (doing === null) {
      this.el.hidden = true;
      this.spot = null;
      this.stop.disabled = false;
      return;
    }
    // 「止める」を押したあとは、止まるまで「止めています…」のまま
    if (!this.stop.disabled) this.text.textContent = doing;
    this.el.title = doing;
    this.el.hidden = false;
  }

  /** 札を置き、頭の上に置いたなら、その上に積むものをずらす高さを返す（頭の上でなければ 0） */
  place(at: TaskChipPlace): number {
    if (this.el.hidden) return 0;
    const width = this.el.offsetWidth;
    const height = this.el.offsetHeight;
    const gap = SIDE_GAP * SIZE;
    // 横は、手もとの高さ → それより 1 段上 → 1 段下（押す場所が手もとの高さにあるときに、よけられるように）
    const step = height + 2 * PRESS_CLEAR;
    const rows = [at.handY - height / 2, at.handY - height / 2 - step, at.handY - height / 2 + step];
    const boxes = new Map<Spot, Rect>();
    for (const [i, top] of rows.entries()) {
      boxes.set(`right${i}`, box(at.x + gap, top, width, height));
      boxes.set(`left${i}`, box(at.x - gap - width, top, width, height));
    }
    boxes.set("below", box(at.x - width / 2, at.groundY + MARGIN, width, height));
    // 頭の上は、画面の横のふちにかかるなら横だけ内へ寄せる（真ん中からずれても頭の上に見える）
    const aboveLeft = Math.max(MARGIN, Math.min(at.x - width / 2, window.innerWidth - width - MARGIN));
    boxes.set("above", box(aboveLeft, at.headY - height - MARGIN, width, height));
    // 広いほうの横を先に。裏操作モードのパネルは画面のまん中の側に出るので、パネルがあれば自然と反対の横になる
    const wider = at.x < window.innerWidth / 2 ? "right" : "left";
    const other = wider === "right" ? "left" : "right";
    const order: Spot[] = ["above", ...[...rows.keys()].flatMap((i): Spot[] => [`${wider}${i}`, `${other}${i}`]), "below"];
    const pressBox = at.press && box(at.press.x - PRESS_CLEAR, at.press.y - PRESS_CLEAR, PRESS_CLEAR * 2, PRESS_CLEAR * 2);
    const fits = (spot: Spot) => inside(boxes.get(spot)!);
    const clear = (spot: Spot) =>
      fits(spot) && !at.avoid.some((r) => overlaps(boxes.get(spot)!, r)) && !(pressBox && overlaps(boxes.get(spot)!, pressBox));
    // 押す場所だけはどうしても重ねない（ほかのもの・画面のふちより先に）
    const notOnPress = (spot: Spot) => !(pressBox && overlaps(boxes.get(spot)!, pressBox));
    // 頭の上が空いたらすぐ戻る。横に出ているあいだは、重ならないかぎり同じ横に置き続ける（行ったり来たりしないように）
    const keep = clear("above") ? "above" : this.spot && boxes.has(this.spot) && clear(this.spot) ? this.spot : null;
    this.spot = keep ?? order.find(clear) ?? order.find((s) => fits(s) && notOnPress(s)) ?? order.find(notOnPress) ?? order[0];
    const r = boxes.get(this.spot)!;
    const left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - width - MARGIN));
    let top = Math.max(MARGIN, Math.min(r.top, window.innerHeight - height - MARGIN));
    // 画面のふちに寄せたら押す場所にかかった：押す場所の上か下の、入るほうへずらす
    if (pressBox && overlaps(box(left, top, width, height), pressBox)) {
      const up = pressBox.top - height;
      top = up >= MARGIN ? up : pressBox.bottom;
    }
    this.el.style.transform = `translate(${left}px, ${top}px)`;
    return this.spot === "above" ? Math.max(0, at.headY - top) : 0;
  }
}

function box(left: number, top: number, width: number, height: number): Rect {
  return { left, top, right: left + width, bottom: top + height };
}

function overlaps(a: Rect, b: Rect) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function inside(r: Rect) {
  return r.left >= MARGIN && r.top >= MARGIN && r.right <= window.innerWidth - MARGIN && r.bottom <= window.innerHeight - MARGIN;
}
