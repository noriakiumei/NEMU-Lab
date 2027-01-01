import * as THREE from "three";
import type { PocketCard } from "./pocket-fold-pose";

// ani_ポケットにしまう で、NEMU. がたたむ紙（閉じたタブ・ウィンドウ）。
// 4 枚の四角を蝶番でつなぎ、上を下へ、右を左へと 2 回折れるようにしてある。
//
//   root ─┬─ 左の列：左下、蝶番（横）─ 左上
//         └─ 蝶番（縦）─ 右の列：右下、蝶番（横）─ 右上

/** 手に持っているときの大きさ（メートル） */
export const CARD_W = 0.36;
export const CARD_H = 0.25;
const WIDTH = CARD_W;
const HEIGHT = CARD_H;
/** 折ったとき、重なった紙どうしが同じ面に入らないよう、手前へずらす長さ（メートル） */
const GAP = 0.0025;
/** 指先を、紙の裏からこの長さだけ離す（メートル）。紙の端からこの長さまでの指先も見る */
const TIP_MARGIN = 0.008;
const TIP_NEAR = 0.03;
/** 折りきった角度（π より少し開けて、厚みに見せる） */
const FOLDED = Math.PI * 0.96;
/** 途中で止められた紙が消えるまで（ミリ秒） */
const FADE_MS = 260;

const smooth = THREE.MathUtils.smoothstep;

export class PocketCardProp {
  readonly object = new THREE.Group();
  private readonly paper: THREE.Group;
  private readonly hingeV = new THREE.Group();
  private readonly hingeH: THREE.Group[] = [];
  private readonly texture: THREE.CanvasTexture;
  /** 紙の絵。Node（app/tests/ のテスト）には document がないので、そのときは作らず絵なしにする */
  private readonly canvas = typeof document === "undefined" ? null : document.createElement("canvas");
  private readonly materials: THREE.Material[] = [];
  private readonly geometries: THREE.BufferGeometry[] = [];
  private title: string | null = null;
  /** 最後に置いたときの見えている度合いと、止められて消しはじめた時刻（ミリ秒） */
  private shown = 0;
  private fadeStart: number | null = null;

  constructor() {
    if (this.canvas) {
      this.canvas.width = 384;
      this.canvas.height = 270;
    }
    this.texture = new THREE.CanvasTexture(this.canvas ?? undefined);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    const front = new THREE.MeshBasicMaterial({ map: this.texture, side: THREE.FrontSide, transparent: true });
    const back = new THREE.MeshBasicMaterial({ color: 0xe4e2ec, side: THREE.BackSide, transparent: true });
    this.materials.push(front, back);
    this.paper = new THREE.Group();
    this.object.add(this.paper);
    // 列ごとに、下の四角と、横の蝶番の先の上の四角を作る
    const column = (u0: number) => {
      const col = new THREE.Group();
      col.add(this.quad(u0, 0, front, back, -HEIGHT / 4));
      const hinge = new THREE.Group();
      hinge.add(this.quad(u0, 0.5, front, back, HEIGHT / 4));
      col.add(hinge);
      this.hingeH.push(hinge);
      return col;
    };
    const left = column(0);
    left.position.x = -WIDTH / 4;
    this.paper.add(left);
    const right = column(0.5);
    right.position.x = WIDTH / 4;
    this.hingeV.add(right);
    this.paper.add(this.hingeV);
    this.object.visible = false;
  }

  /** 紙の 1/4。u0・v0 はテクスチャの左下。y は列の中での高さ（下の四角は下へ、上の四角は上へ） */
  private quad(u0: number, v0: number, front: THREE.Material, back: THREE.Material, y: number): THREE.Group {
    const geo = new THREE.PlaneGeometry(WIDTH / 2, HEIGHT / 2);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * 0.5, v0 + uv.getY(i) * 0.5);
    this.geometries.push(geo);
    const g = new THREE.Group();
    g.add(new THREE.Mesh(geo, front), new THREE.Mesh(geo, back));
    g.position.y = y;
    // 横の蝶番は、列の真ん中（y = 0）にある。上の四角は蝶番の中に入れるので、蝶番から上へずらす
    return g;
  }

  /** ブラウザのウィンドウに見える絵を描く。title はタブに書く名前 */
  private draw(title: string) {
    const g = this.canvas?.getContext("2d");
    if (!this.canvas || !g) return;
    const { width: w, height: h } = this.canvas;
    g.clearRect(0, 0, w, h);
    const r = 16;
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.roundRect(2, 2, w - 4, h - 4, r);
    g.fill();
    // タブの帯
    g.fillStyle = "#e7e3f3";
    g.beginPath();
    g.roundRect(2, 2, w - 4, 52, [r, r, 0, 0]);
    g.fill();
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.roundRect(18, 12, 200, 42, [10, 10, 0, 0]);
    g.fill();
    g.fillStyle = "#5b4b8a";
    g.font = "bold 20px sans-serif";
    g.textBaseline = "middle";
    const text = title.length > 11 ? `${title.slice(0, 10)}…` : title || "タブ";
    g.fillText(text, 32, 34);
    // ×
    g.strokeStyle = "#8a7fb0";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(w - 36, 20);
    g.lineTo(w - 20, 36);
    g.moveTo(w - 20, 20);
    g.lineTo(w - 36, 36);
    g.stroke();
    // 中身（見出しと文の線）
    g.fillStyle = "#b8f03c";
    g.fillRect(28, 80, 150, 22);
    g.fillStyle = "#cfcadf";
    for (let i = 0; i < 5; i++) g.fillRect(28, 120 + i * 26, i === 4 ? 180 : 320, 12);
    g.strokeStyle = "#8a7fb0";
    g.lineWidth = 4;
    g.beginPath();
    g.roundRect(2, 2, w - 4, h - 4, r);
    g.stroke();
    this.texture.needsUpdate = true;
  }

  /**
   * 紙を置く。hold は両手の真ん中、right は右手、from は閉じたものがあった場所（どれも親の中の座標）。
   * fromScale は閉じたものの大きさを、手に持つ大きさで割ったもの（横・縦）
   */
  place(
    card: PocketCard | null,
    title: string,
    hold: THREE.Vector3,
    right: THREE.Vector3,
    from: THREE.Vector3,
    fromScale: THREE.Vector2,
    tips: THREE.Vector3[] = [],
  ) {
    if (!card) {
      this.fadeOut();
      return;
    }
    this.fadeStart = null;
    this.shown = card.show;
    this.object.visible = card.show > 0.001;
    if (!this.object.visible) return;
    if (title !== this.title) {
      this.title = title;
      this.draw(title);
    }
    for (const m of this.materials) (m as THREE.MeshBasicMaterial).opacity = card.show;

    // 折る：上を手前に倒して下へ、それから右を手前に倒して左へ
    for (const hinge of this.hingeH) hinge.rotation.x = FOLDED * smooth(card.fold1, 0, 1);
    for (const hinge of this.hingeH) hinge.position.z = GAP * card.fold1;
    this.hingeV.rotation.y = -FOLDED * smooth(card.fold2, 0, 1);
    this.hingeV.position.z = 2 * GAP * card.fold2;
    // 折ったぶん、残った 1/4 が手の真ん中に来るようにずらす
    this.paper.position.set((WIDTH / 4) * card.fold2, (HEIGHT / 4) * card.fold1, 0);

    // 手もと：両手の真ん中 → 右手へ。ポーチへ入るときは縦に立てて、少し下へ沈める
    const inHand = hold.clone().lerp(right, card.toRight);
    inHand.y -= 0.06 * card.sink;
    // 飛んでくる：閉じた場所から、手前へふくらむ弧を描いて手もとへ
    const k = smooth(card.fly, 0, 1);
    const at = from.clone().lerp(inHand, k);
    at.z += Math.sin(Math.PI * k) * 0.25;
    this.object.position.copy(at);
    const sx = THREE.MathUtils.lerp(fromScale.x, 1, k);
    const sy = THREE.MathUtils.lerp(fromScale.y, 1, k);
    const small = 1 - 0.35 * card.toRight - 0.65 * card.sink;
    this.object.scale.set(sx * small, sy * small, 1);
    // 持っているあいだは、使う人に見えるよう少し上を向ける。飛んでくるあいだは少しひねる
    this.object.rotation.set(-0.25 * k + 0.9 * card.toRight, Math.sin(Math.PI * k) * 0.25, 0.6 * card.toRight);
    // 指先が紙を突き抜けないよう、紙に重なる指先より手前（紙の表の向き）へ出す
    const normal = new THREE.Vector3(0, 0, 1).applyEuler(this.object.rotation);
    const reach = Math.hypot(WIDTH, HEIGHT) * 0.5 * Math.max(sx, sy) * small + TIP_NEAR;
    let need = 0;
    for (const tip of tips) {
      const d = tip.clone().sub(at);
      const depth = d.dot(normal);
      if (d.addScaledVector(normal, -depth).length() > reach) continue;
      need = Math.max(need, depth + TIP_MARGIN + 3 * GAP);
    }
    this.object.position.addScaledVector(normal, need * k * (1 - card.sink));
  }

  /**
   * 持っている途中で止められた（ドラッグ・ほかの指示・閉じたタブが戻った。#51）。紙を最初からやり直さず、
   * 止められたときの場所・折り方のまま、少し沈めながら薄くして消す。しまい終えた（見えていない）なら何もしない
   */
  private fadeOut() {
    if (!this.object.visible || this.shown <= 0.001) {
      this.object.visible = false;
      this.shown = 0;
      this.fadeStart = null;
      return;
    }
    const now = performance.now();
    this.fadeStart ??= now;
    const u = (now - this.fadeStart) / FADE_MS;
    if (u >= 1) {
      this.object.visible = false;
      this.shown = 0;
      this.fadeStart = null;
      return;
    }
    for (const m of this.materials) (m as THREE.MeshBasicMaterial).opacity = this.shown * (1 - u);
    this.object.position.y -= 0.0015;
  }

  dispose() {
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    this.texture.dispose();
  }
}
