import * as THREE from "three";

// 腰から下がる服（コートのすそ）を、1 枚の布として動かす。
//
// モデルのすそには、腰のまわりに縦の骨の列が並んでいる。VRM のゆれ（spring bone）は、列を 1 本ずつ別々に動かし、
// 骨の先の点だけを当てるので、列と列のあいだから脚が出たり、となりの列が離れて布がゴムのように伸びたりする。
// ここでは、列どうしを横につなぎ、骨と骨のあいだの面にも点を置いて、脚・腰・腕・手に当てる。
// 最後に、点の場所に合わせて骨を回す（骨の長さは変えない）。

/** 棒（両端の丸い円柱）か球の当たり判定。three-vrm の VRMSpringBoneCollider がそのまま使える */
export interface ClothLimb {
  readonly colliderMatrix: THREE.Matrix4;
  /** offset・tail は、付いている骨から見た両端。球なら tail はない。radius はワールドの長さ */
  readonly shape: { offset: THREE.Vector3; tail?: THREE.Vector3; radius: number };
}
/** 床や腰かけたふちのように、向きの決まった大きな面の当たり判定 */
export interface ClothGround {
  readonly colliderMatrix: THREE.Matrix4;
  readonly shape: {
    calculateCollision(matrix: THREE.Matrix4, at: THREE.Vector3, radius: number, normal: THREE.Vector3): number;
  };
}
export interface ClothBody {
  /** 内側から布を押すもの（脚・足・腰） */
  inner: ClothLimb[];
  /** 外側から布を押すもの（腕・手） */
  outer: ClothLimb[];
  ground: ClothGround[];
  /** 太もも：付け根とひざ。腰かけたとき、前と横の布がこれに沿う */
  thighs: [THREE.Object3D, THREE.Object3D][];
  /** 当たった向きのまま布を押すもの（袖に当たる体や頭） */
  free?: ClothLimb[];
}
export interface ClothOptions {
  /** 最後の列と最初の列もつながっているか（袖）。つながっていなければ、あいだは開いている（コートの前） */
  closed?: boolean;
  /** 元の形に戻ろうとする速さ（Hz。上の段・下の段） */
  shapeHz?: Range;
}

/** 場面で変える性質 */
export interface ClothMood {
  /** 0：形を保って立つ 〜 1：形を保つ力をゆるめ、重さでものにかかる（腰かけたとき） */
  drape: number;
}

/** 計算の刻みの上限（秒）と、1 コマで進める回数の上限。コマが長く空いたら、残りの時間は捨てる */
const STEP = 1 / 120;
const MAX_STEPS = 6;
/** 1 刻みの中で、つなぎと当たりを直す回数 */
const ITERATIONS = 3;
/** 元の形に戻ろうとする速さ（Hz。上の段・下の段）。下ほどやわらかく、遅れてついてくる */
const SHAPE_HZ: Range = [3, 1.9];
type Range = readonly [number, number];
/** 腰かけたときに残す、形を保つ力の割合 */
const DRAPE_SHAPE = 0.06;
/** 腰かけたとき、前と横の布を太ももに沿わせる力（立っているときの形を保つ力との比） */
const LAP_SHAPE = 0.5;
/** 揺れの収まりやすさ（1 秒あたり）。小さいと、歩くたびにすそが暴れる */
const DAMPING = 14;
/** 重力（メートル/秒²。画面の上の大きさにそろえる前の、モデルの長さで） */
const GRAVITY = 9.8;
/** 形の目標に、上の骨の曲がりを伝える割合。残りは腰の向きだけで決める */
const FOLLOW_PARENT = 0.3;
/** もとの姿勢で布に当たらないように、脚の当たり判定を細くするときの下限（もとの太さとの比） */
const RADIUS_MIN = 0.6;
/** となり合う上下の骨が折れてよい角度の上限（骨の長さ 1 メートルあたりの度と、1 か所での上限の度）。すそがめくれて丸まらないようにする */
const BEND_PER_METER = 500;
const BEND_MAX = 55;
/** となりの列との間隔。もとの長さとの比で、これより縮まない・伸びない（縮むほうは、しわになるのでゆるい） */
const SIDE_MIN = 0.7;
const SIDE_MAX = 1.06;
/** 面に置く点の間隔の目安（メートル。横・縦）。骨の細かいモデルでは、骨の先だけで足りる */
const SAMPLE_ACROSS = 0.03;
const SAMPLE_ALONG = 0.055;
/** 腕が布を押す強さ（1 回に、入った深さのどれだけを直すか）。脚とのあいだにはさまれた布が、横へはじけないように弱くする */
const ARM_PUSH = 0.15;
/** 床・ふちが布を押し出す速さの上限（メートル/秒。モデルの長さ）。腰かけた瞬間に台の中へ入った布が、一気に跳ね上がらないようにする */
const GROUND_SPEED = 1.5;
/** 押し出したときに、速さとして残す割合（大きいと、脚に当たるたびに跳ねる） */
const BOUNCE = 0.15;
/** 点の速さの上限（1 秒に、すその長さの何倍か） */
const SPEED_MAX = 14;

interface Particle {
  bone: THREE.Object3D;
  /** 骨の先（次の骨）。このものの場所が、点の場所 */
  tip: THREE.Object3D;
  /** もとの向き（回していないときの、親から見た回転） */
  rest: THREE.Quaternion;
  /** 骨から見た、先の場所 */
  offset: THREE.Vector3;
  /** 腰から見た、もとの骨の向き */
  direction: THREE.Vector3;
  length: number;
  /** 上の骨と折れてよい角度の余弦と正弦 */
  bendCos: number;
  bendSin: number;
  at: THREE.Vector3;
  before: THREE.Vector3;
}

/** いまのワールドでの、棒の両端と太さ */
interface Capsule {
  a: THREE.Vector3;
  ab: THREE.Vector3;
  square: number;
  radius: number;
}

/** 面の上の点：4 つの角の点（なければ、いちばん上の動かない場所）と重み */
interface Sample {
  corners: { column: number; row: number; weight: number }[];
  /** 動かせる角の重みの 2 乗の和 */
  square: number;
  /** 腰から見た、布の外の向き */
  out: THREE.Vector3;
}

const UP = new THREE.Vector3(0, 1, 0);

export class Cloth {
  /** 列ごとの、上からの点（腰の布なら hips、袖なら前腕の骨から下がる） */
  private readonly grid: Particle[][];
  private readonly samples: Sample[] = [];
  /** となりの列とのつなぎ：[列, 段, もとの間隔] */
  private readonly sides: { column: number; next: number; row: number; rest: number }[] = [];
  private readonly roots: THREE.Vector3[];
  /** 列ごとの、沿う太ももと、沿う度合い（前と横は 1、後ろは 0） */
  private readonly laps: { thigh: [THREE.Object3D, THREE.Object3D] | undefined; amount: number; along: THREE.Vector3 }[];
  private readonly inner: Capsule[];
  private readonly outer: Capsule[];
  private readonly free: Capsule[];
  private readonly shapeHz: Range;
  private readonly total: number;
  /** 腰から見た、もとの姿勢での真上 */
  private readonly up: THREE.Vector3;
  /** モデルの長さ 1 メートルが、いまのワールドで何メートルか */
  private scale = 1;
  /** 前の刻みの長さ（秒） */
  private last = STEP;
  private started = false;

  private readonly v1 = new THREE.Vector3();
  private readonly v2 = new THREE.Vector3();
  private readonly v3 = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly normal = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly bend = new THREE.Quaternion();
  private readonly hipsTurn = new THREE.Quaternion();
  private readonly m1 = new THREE.Matrix4();

  /**
   * columns は、縦の骨の列を、体のまわりの順に並べたもの（前の開いているところで始まり、反対の側で終わる）。
   * 列の最後の骨は先の場所を示すだけで、回さない。どの列も同じ数。もとの姿勢（T ポーズ）で作る
   */
  constructor(
    private readonly hips: THREE.Object3D,
    columns: THREE.Object3D[][],
    /** 布の厚み（半分。モデルの長さ） */
    private readonly thickness: number,
    private readonly body: ClothBody,
    { closed = false, shapeHz = SHAPE_HZ }: ClothOptions = {},
  ) {
    this.shapeHz = shapeHz;
    hips.updateWorldMatrix(true, true);
    this.up = UP.clone().applyQuaternion(hips.getWorldQuaternion(new THREE.Quaternion()).invert());
    const toHips = this.m1.copy(hips.matrixWorld).invert().clone();
    const local = (o: THREE.Object3D) => new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).applyMatrix4(toHips);
    this.grid = columns.map((bones) =>
      bones.slice(0, -1).map((bone, row) => {
        const tip = bones[row + 1]!;
        const direction = local(tip).sub(local(bone));
        const at = new THREE.Vector3().setFromMatrixPosition(tip.matrixWorld);
        const long = direction.length();
        const bend = THREE.MathUtils.degToRad(Math.min(BEND_MAX, BEND_PER_METER * long));
        return {
          bendCos: Math.cos(bend), bendSin: Math.sin(bend),
          bone, tip, rest: bone.quaternion.clone(), offset: tip.position.clone(),
          length: long, direction: direction.normalize(), at, before: at.clone(),
        };
      }),
    );
    this.roots = columns.map(() => new THREE.Vector3());
    const capsules = (limbs: ClothLimb[]) => limbs.map(() => ({ a: new THREE.Vector3(), ab: new THREE.Vector3(), square: 0, radius: 0 }));
    this.inner = capsules(body.inner);
    this.outer = capsules(body.outer);
    this.free = capsules(body.free ?? []);
    this.total = Math.max(...this.grid.map((c) => c.reduce((sum, p) => sum + p.length, 0)));

    const rows = this.grid[0]!.length;
    const center = columns.reduce((sum, c) => sum.add(local(c[0]!)), new THREE.Vector3()).divideScalar(columns.length);
    const outward = (at: THREE.Vector3) => at.sub(center).projectOnPlane(this.up).normalize();
    // 布の開いているところ（最初と最後の列のあいだ）が、体の前
    const front = outward(local(columns[0]![0]!)).add(outward(local(columns[columns.length - 1]![0]!))).normalize();
    this.laps = columns.map((bones) => {
      const at = local(bones[0]!);
      const thigh = [...body.thighs].sort((p, q) => local(p[0]).distanceTo(at) - local(q[0]).distanceTo(at))[0];
      return { thigh, amount: THREE.MathUtils.smoothstep(outward(at).dot(front), -0.75, 0), along: new THREE.Vector3() };
    });
    const position = (column: number, row: number) => local(columns[column]![row + 1]!);
    for (let c = 0; c < columns.length; c++) {
      const next = closed ? (c + 1) % columns.length : Math.min(c + 1, columns.length - 1);
      for (let row = 0; row < rows; row++) {
        const wide = position(c, row).distanceTo(position(next, row));
        if (next !== c) this.sides.push({ column: c, next, row, rest: wide });
        const across = Math.max(1, Math.round(wide / SAMPLE_ACROSS));
        const down = Math.max(1, Math.round(this.grid[c]![row]!.length / SAMPLE_ALONG));
        for (let i = 0; i < across; i++) {
          for (let k = 1; k <= down; k++) {
            const s = i / across;
            const t = k / down;
            const corners = [
              { column: c, row, weight: (1 - s) * t },
              { column: c, row: row - 1, weight: (1 - s) * (1 - t) },
              { column: next, row, weight: s * t },
              { column: next, row: row - 1, weight: s * (1 - t) },
            ].filter((q) => q.weight > 0);
            const out = corners.reduce((sum, q) => sum.addScaledVector(position(q.column, q.row), q.weight), new THREE.Vector3());
            const square = corners.reduce((sum, q) => sum + (q.row < 0 ? 0 : q.weight ** 2), 0);
            this.samples.push({ corners, square, out: outward(out) });
          }
        }
      }
    }
    this.fitInner();
  }

  /** もとの姿勢で布に当たる脚・腰は、触れるだけの太さに細くする。ただ立っているだけで、すそが押されて形がくずれないように */
  private fitInner() {
    this.hips.matrixWorld.decompose(this.v1, this.hipsTurn, this.v2);
    this.scale = this.v2.x;
    this.grid.forEach((column, c) => this.roots[c]!.setFromMatrixPosition(column[0]!.bone.matrixWorld));
    this.body.inner.forEach((limb, i) => {
      const capsule = this.inner[i]!;
      this.place(limb, capsule);
      let nearest = Infinity;
      for (const sample of this.samples) nearest = Math.min(nearest, this.reach(sample, capsule));
      limb.shape.radius = THREE.MathUtils.clamp(nearest - this.thickness * this.scale, limb.shape.radius * RADIUS_MIN, limb.shape.radius);
    });
  }

  /** 点を、いまの体に合わせたもとの形に戻す（体を遠くへ動かしたとき） */
  reset() {
    this.started = false;
  }

  /**
   * 毎フレーム、体の骨と当たり判定の場所を決めたあとで呼ぶ。
   * shift は、この 1 コマで、体といっしょに動かしてよい分（ゆれに伝えない分。ワールドの長さ）
   */
  update(dt: number, shift: THREE.Vector3, mood: ClothMood) {
    if (dt <= 0) return;
    this.hips.matrixWorld.decompose(this.v1, this.hipsTurn, this.v2);
    this.scale = this.v2.x;
    this.grid.forEach((column, c) => this.roots[c]!.setFromMatrixPosition(column[0]!.bone.matrixWorld));
    if (!this.started) {
      this.settleToShape();
      this.started = true;
    } else {
      for (const column of this.grid) {
        for (const p of column) {
          p.at.add(shift);
          p.before.add(shift);
        }
      }
    }
    this.body.inner.forEach((limb, i) => this.place(limb, this.inner[i]!));
    this.body.outer.forEach((limb, i) => this.place(limb, this.outer[i]!));
    this.body.free?.forEach((limb, i) => this.place(limb, this.free[i]!));
    for (const { thigh, along } of this.laps) {
      if (thigh) along.setFromMatrixPosition(thigh[1].matrixWorld).sub(this.v1.setFromMatrixPosition(thigh[0].matrixWorld)).normalize();
    }
    // 1 コマの時間を、ちょうど割り切れる刻みに分ける。余りを次のコマへ回すと、布が体から遅れたり追いついたりしてふるえる
    const steps = Math.min(MAX_STEPS, Math.ceil(dt / STEP - 1e-6));
    const step = Math.min(dt / steps, STEP);
    for (let n = 0; n < steps; n++) {
      this.integrate(step, mood.drape);
      for (let i = 0; i < ITERATIONS; i++) {
        this.keepSides();
        this.keepLengths();
        this.collide(step);
      }
    }
    this.pose();
  }

  private place({ colliderMatrix, shape }: ClothLimb, to: Capsule) {
    to.a.setFromMatrixPosition(colliderMatrix);
    if (shape.tail) to.ab.subVectors(shape.tail, shape.offset).applyMatrix4(colliderMatrix).sub(to.a);
    to.square = to.ab.lengthSq();
    to.radius = shape.radius + this.thickness * this.scale;
  }

  private settleToShape() {
    this.grid.forEach((column, c) => {
      let from = this.roots[c]!;
      for (const p of column) {
        p.at.copy(p.direction).applyQuaternion(this.hipsTurn).multiplyScalar(p.length * this.scale).add(from);
        p.before.copy(p.at);
        from = p.at;
      }
    });
  }

  /** 1 刻み進める：いままでの勢い・形を保つ力・重力 */
  private integrate(step: number, drape: number) {
    const keep = (step / this.last) * Math.exp(-step * DAMPING);
    const limit = SPEED_MAX * this.total * this.scale * step;
    this.last = step;
    // 形は、重さがかかった姿として作ってある。立っているときは重力とつり合い、体を傾けた分だけ、下へ垂れる
    const pull = this.v3.copy(this.up).applyQuaternion(this.hipsTurn).multiplyScalar(1 - drape).sub(UP);
    pull.multiplyScalar(GRAVITY * this.scale * step * step);
    this.grid.forEach((column, c) => {
      let from = this.roots[c]!;
      const lap = this.laps[c]!;
      this.bend.identity();
      column.forEach((p, row) => {
        const hz = THREE.MathUtils.lerp(this.shapeHz[0], this.shapeHz[1], column.length > 1 ? row / (column.length - 1) : 0);
        const force = (2 * Math.PI * hz * step) ** 2 * THREE.MathUtils.lerp(1, THREE.MathUtils.lerp(DRAPE_SHAPE, LAP_SHAPE, lap.amount), drape);
        const straight = this.v1.copy(p.direction).applyQuaternion(this.hipsTurn);
        if (lap.thigh) straight.lerp(lap.along, lap.amount * drape).normalize();
        const goal = this.v2.copy(straight).applyQuaternion(this.bend).multiplyScalar(p.length * this.scale).add(from);
        const speed = this.point.subVectors(p.at, p.before).multiplyScalar(keep).clampLength(0, limit);
        p.before.copy(p.at);
        goal.sub(p.at).multiplyScalar(force);
        p.at.add(speed).add(goal).add(pull);
        // 次の段の目標は、この段の曲がりを少し受けつぐ
        const now = this.point.subVectors(p.at, from).normalize();
        this.bend.identity().slerp(this.turn.setFromUnitVectors(straight, now), FOLLOW_PARENT);
        from = p.at;
      });
    });
  }

  /** となりの列と、離れすぎ・寄りすぎないようにする */
  private keepSides() {
    for (const { column, next, row, rest } of this.sides) {
      const a = this.grid[column]![row]!.at;
      const b = this.grid[next]![row]!.at;
      const d = this.v1.subVectors(b, a);
      const length = d.length();
      if (length < 1e-6) continue;
      const want = THREE.MathUtils.clamp(length, rest * this.scale * SIDE_MIN, rest * this.scale * SIDE_MAX);
      d.multiplyScalar(((length - want) / length) * 0.5);
      a.add(d);
      b.sub(d);
    }
  }

  /** 骨の長さを保ち、上下の骨を折りすぎない（上から順に） */
  private keepLengths() {
    this.grid.forEach((column, c) => {
      let from = this.roots[c]!;
      column.forEach((p, row) => {
        const d = this.v1.subVectors(p.at, from).normalize();
        if (row > 0) {
          const above = this.v2.subVectors(from, row > 1 ? column[row - 2]!.at : this.roots[c]!).normalize();
          const cos = d.dot(above);
          if (cos < p.bendCos) {
            // 折れた向きはそのままで、角度だけ上限まで戻す
            d.addScaledVector(above, -cos);
            if (d.lengthSq() > 1e-8) d.normalize().multiplyScalar(p.bendSin).addScaledVector(above, p.bendCos);
            else d.copy(above);
          }
        }
        p.at.copy(from).addScaledVector(d, p.length * this.scale);
        from = p.at;
      });
    });
  }

  /** 面の上の点を、当たったものの外へ出す。脚を最後にして、腕と脚にはさまれたら脚の外に残す */
  private collide(step: number) {
    const groundMax = (GROUND_SPEED * this.scale * step) / ITERATIONS;
    for (const column of this.grid) {
      for (const p of column) {
        for (const { colliderMatrix, shape } of this.body.ground) {
          const depth = -shape.calculateCollision(colliderMatrix, p.at, this.thickness * this.scale, this.normal);
          if (depth > 0) this.shift(p, Math.min(depth, groundMax));
        }
      }
    }
    for (const sample of this.samples) {
      const out = this.v3.copy(sample.out).applyQuaternion(this.hipsTurn);
      for (const limb of this.outer) this.push(sample, limb, out, -1);
      for (const limb of this.free) this.push(sample, limb, out, 0);
      for (const limb of this.inner) this.push(sample, limb, out, 1);
    }
  }

  /** 棒の芯から、面の上の点までの長さ。normal に、芯から点への向き（長さつき）を入れる */
  private reach({ corners }: Sample, limb: Capsule) {
    const at = this.point.set(0, 0, 0);
    for (const k of corners) at.addScaledVector(k.row < 0 ? this.roots[k.column]! : this.grid[k.column]![k.row]!.at, k.weight);
    const n = this.normal.subVectors(at, limb.a);
    if (limb.square > 0) n.addScaledVector(limb.ab, -THREE.MathUtils.clamp(n.dot(limb.ab) / limb.square, 0, 1));
    return n.length();
  }

  /** side は、布があるはずの側。1：当たるものの外の側（体から遠いほう）、-1：体の側、0：当たった向きのまま */
  private push(sample: Sample, limb: Capsule, out: THREE.Vector3, side: 1 | 0 | -1) {
    const length = this.reach(sample, limb);
    if (length >= limb.radius) return;
    const n = this.normal;
    let depth = limb.radius - length;
    const facing = n.dot(out);
    if (side === 1) {
      // 速い動きで、布が脚の芯を越えて反対の側へ抜けかけたら、もとの側へ押し戻す
      if (length < limb.radius * 0.5 && facing < 0) n.addScaledVector(out, -facing).addScaledVector(out, limb.radius);
    } else if (side === -1) {
      // 腕より外にある布（袖に乗ったすそなど）は、腕で押さない
      if (facing >= 0) return;
      depth *= ARM_PUSH;
    }
    if (n.lengthSq() < 1e-12) n.copy(out);
    n.normalize();
    for (const k of sample.corners) if (k.row >= 0) this.shift(this.grid[k.column]![k.row]!, (depth * k.weight) / sample.square);
  }

  /** 点を、押し出す向き（normal）へ動かす */
  private shift(p: Particle, move: number) {
    p.at.addScaledVector(this.normal, move);
    p.before.addScaledVector(this.normal, move * (1 - BOUNCE));
  }

  /** 点の場所に合わせて、骨を回す */
  private pose() {
    for (const column of this.grid) {
      for (const p of column) {
        const parent = p.bone.parent!;
        // 親から見た、もとの向きと、向けたい向き
        this.m1.copy(parent.matrixWorld).invert();
        const want = this.v1.copy(p.at).applyMatrix4(this.m1).sub(p.bone.position).normalize();
        const from = this.v2.copy(p.offset).applyQuaternion(p.rest).normalize();
        p.bone.quaternion.setFromUnitVectors(from, want).multiply(p.rest);
        p.bone.updateMatrix();
        p.bone.matrixWorld.multiplyMatrices(parent.matrixWorld, p.bone.matrix);
        p.tip.updateWorldMatrix(false, true);
      }
    }
  }
}
