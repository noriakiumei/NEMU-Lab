import { JOINTS, type JointName, type Skeleton, type Vec } from "./learn";

// MMD の踊り（VMD）から、関節の場所を読む。VMD には骨の回転だけが入っていて、体の形は入っていない。
// ふつうの MMD のモデルに近い体つきを決めておき、その体で踊らせて、関節の場所にする。
// 足は「足ＩＫ」（足首を置く場所）で動くものが多いので、足首の場所から膝の曲がりを求める。

type Quat = [number, number, number, number];
interface Key {
  frame: number;
  move: Vec;
  turn: Quat;
  /** 前のキーからこのキーまでの進み方（X・Y・Z・回転の順に、曲線の 2 点） */
  curve: [number, number, number, number][];
}

const FPS = 30;
/** 読むいちばん長い時間（秒） */
const MAX_SECONDS = 180;
/** キーの数の上限（壊れたファイルで止まらないように） */
const MAX_KEYS = 2_000_000;

const mul = (a: Quat, b: Quat): Quat => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const turned = (q: Quat, v: Vec): Vec => {
  const [x, y, z, w] = q;
  const t: Vec = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]];
};
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: Vec, k: number): Vec => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const STILL: Quat = [0, 0, 0, 1];

/** 体つき：骨 → 親と、立っているときの場所（MMD の長さ。モデルは -Z を向き、体の左が +X） */
const BODY: Record<string, [parent: string, at: Vec]> = {
  全ての親: ["", [0, 0, 0]],
  センター: ["全ての親", [0, 8, 0]],
  グルーブ: ["センター", [0, 8.2, 0]],
  腰: ["グルーブ", [0, 11.6, 0]],
  下半身: ["腰", [0, 12.2, 0]],
  上半身: ["腰", [0, 12.2, 0]],
  上半身2: ["上半身", [0, 13.4, 0]],
  首: ["上半身2", [0, 16.2, 0.1]],
  頭: ["首", [0, 17, 0]],
};
for (const [side, x] of [["左", 1], ["右", -1]] as const) {
  Object.assign(BODY, {
    [`${side}肩`]: ["上半身2", [0.35 * x, 15.8, 0]],
    [`${side}腕`]: [`${side}肩`, [1.3 * x, 15.6, 0]],
    [`${side}腕捩`]: [`${side}腕`, [2.3 * x, 14.75, 0]],
    [`${side}ひじ`]: [`${side}腕捩`, [3.3 * x, 13.9, 0]],
    [`${side}手捩`]: [`${side}ひじ`, [4.2 * x, 13.15, -0.05]],
    [`${side}手首`]: [`${side}手捩`, [5.1 * x, 12.4, -0.1]],
    [`${side}足`]: ["下半身", [0.95 * x, 11, 0]],
    [`${side}ひざ`]: [`${side}足`, [0.95 * x, 6.2, -0.1]],
    [`${side}足首`]: [`${side}ひざ`, [0.95 * x, 1.4, 0.2]],
    [`${side}足IK親`]: ["全ての親", [0.95 * x, 0, 0.2]],
    [`${side}足IK`]: [`${side}足IK親`, [0.95 * x, 1.4, 0.2]],
  });
}
const ORDER = Object.keys(BODY);
/** 骨の名前の書き方のちがい（全角・半角）をそろえる */
const plain = (name: string) => name.normalize("NFKC").replace(/\s/g, "");

/** 曲線（0〜1）。x1・y1・x2・y2 は、MMD の補間の 2 点 */
function ease([x1, y1, x2, y2]: [number, number, number, number], t: number): number {
  if (x1 === y1 && x2 === y2) return t;
  let low = 0;
  let high = 1;
  let s = t;
  for (let i = 0; i < 14; i++) {
    const x = 3 * (1 - s) ** 2 * s * x1 + 3 * (1 - s) * s * s * x2 + s ** 3;
    if (x < t) low = s;
    else high = s;
    s = (low + high) / 2;
  }
  return 3 * (1 - s) ** 2 * s * y1 + 3 * (1 - s) * s * s * y2 + s ** 3;
}

function slerp(a: Quat, b: Quat, t: number): Quat {
  let cos = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
  const sign = cos < 0 ? -1 : 1;
  cos = Math.min(1, cos * sign);
  const angle = Math.acos(cos);
  const [p, q] = angle < 1e-4 ? [1 - t, t] : [Math.sin((1 - t) * angle) / Math.sin(angle), Math.sin(t * angle) / Math.sin(angle)];
  const out = a.map((v, i) => v * p + b[i]! * q * sign) as Quat;
  const n = Math.hypot(...out) || 1;
  return out.map((v) => v / n) as Quat;
}

/** キーの並びの、frame での動きと回転 */
function sample(keys: Key[] | undefined, frame: number, hint: { at: number }): { move: Vec; turn: Quat } {
  if (!keys?.length) return { move: [0, 0, 0], turn: STILL };
  while (hint.at + 1 < keys.length && keys[hint.at + 1]!.frame <= frame) hint.at++;
  const a = keys[hint.at]!;
  const b = keys[hint.at + 1];
  if (!b || frame <= a.frame) return a;
  const t = (frame - a.frame) / (b.frame - a.frame);
  return { move: a.move.map((v, i) => v + (b.move[i]! - v) * ease(b.curve[i]!, t)) as Vec, turn: slerp(a.turn, b.turn, ease(b.curve[3]!, t)) };
}

/** 膝の場所。hip から ankle へ届くように、forward の側へ曲げる */
function kneeOf(hip: Vec, ankle: Vec, thigh: number, shin: number, forward: Vec): { knee: Vec; ankle: Vec } {
  const line = sub(ankle, hip);
  const far = Math.hypot(...line) || 1e-6;
  const along = times(line, 1 / far);
  const reach = Math.min(far, (thigh + shin) * 0.9999);
  const down = (thigh ** 2 - shin ** 2 + reach ** 2) / (2 * reach);
  const out = Math.sqrt(Math.max(0, thigh ** 2 - down ** 2));
  let side = sub(forward, times(along, dot(forward, along)));
  const n = Math.hypot(...side);
  side = n > 1e-3 ? times(side, 1 / n) : [0, 0, -1];
  return { knee: add(hip, add(times(along, down), times(side, out))), ankle: add(hip, times(along, reach)) };
}

const BROKEN = "MMD のモーション（VMD）として読めませんでした";

export function readVmd(buffer: ArrayBuffer): Skeleton {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const sjis = new TextDecoder("shift_jis");
  const word = (from: number, size: number) => {
    const part = bytes.subarray(from, from + size);
    const end = part.indexOf(0);
    return sjis.decode(end < 0 ? part : part.subarray(0, end));
  };
  if (buffer.byteLength < 54 || !word(0, 30).startsWith("Vocaloid Motion Data")) throw new Error(BROKEN);
  const count = view.getUint32(50, true);
  if (count === 0) throw new Error("体の動きが入っていない VMD です（カメラや表情だけのファイルでは覚えられません）");
  if (count > MAX_KEYS || 54 + count * 111 > buffer.byteLength) throw new Error(BROKEN);
  const keys = new Map<string, Key[]>();
  let last = 0;
  for (let i = 0; i < count; i++) {
    const at = 54 + i * 111;
    const name = plain(word(at, 15));
    if (!(name in BODY)) continue;
    const frame = view.getUint32(at + 15, true);
    const f = (k: number) => {
      const v = view.getFloat32(at + 19 + k * 4, true);
      if (!Number.isFinite(v)) throw new Error(BROKEN);
      return v;
    };
    // 1 行めの一部は、別の印に使われることがあるので、同じ値が 1 つずれて入っている 2 行めも使う
    const c = (axis: number, point: number) => {
      const k = axis + point * 4;
      return Math.min(127, bytes[at + 47 + (axis >= 2 && point === 0 ? 16 + k - 1 : k)]!) / 127;
    };
    const key: Key = {
      frame,
      move: [f(0), f(1), f(2)],
      turn: [f(3), f(4), f(5), f(6)],
      curve: [0, 1, 2, 3].map((axis) => [c(axis, 0), c(axis, 1), c(axis, 2), c(axis, 3)]),
    };
    const n = Math.hypot(...key.turn);
    key.turn = n > 1e-6 ? (key.turn.map((v) => v / n) as Quat) : STILL;
    let list = keys.get(name);
    if (!list) keys.set(name, (list = []));
    list.push(key);
    last = Math.max(last, frame);
  }
  for (const list of keys.values()) list.sort((a, b) => a.frame - b.frame);
  if (last < FPS || !["上半身", "左腕", "右腕"].some((b) => (keys.get(b)?.length ?? 0) > 1)) throw new Error("体の動きが入っていない VMD です（カメラや表情だけのファイルでは覚えられません）");

  const hints = new Map(ORDER.map((b) => [b, { at: 0 }]));
  const long = (a: string, b: string) => Math.hypot(...sub(BODY[a]![1], BODY[b]![1]));
  const total = Math.min(last, MAX_SECONDS * FPS);
  const frames: Skeleton["frames"] = [];
  for (let frame = 0; frame <= total; frame++) {
    const place = new Map<string, { at: Vec; turn: Quat }>();
    for (const bone of ORDER) {
      const [parent, rest] = BODY[bone]!;
      const { move, turn } = sample(keys.get(bone), frame, hints.get(bone)!);
      const p = place.get(parent);
      if (!p) place.set(bone, { at: add(rest, move), turn });
      else place.set(bone, { at: add(p.at, turned(p.turn, add(sub(rest, BODY[parent]![1]), move))), turn: mul(p.turn, turn) });
    }
    const at = (bone: string) => place.get(bone)!.at;
    const pose = {} as Record<JointName, Vec>;
    pose.head = add(at("頭"), turned(place.get("頭")!.turn, [0, 1, 0]));
    for (const [side, name] of [["左", "left"], ["右", "right"]] as const) {
      pose[`${name}Shoulder`] = at(`${side}腕`);
      pose[`${name}Elbow`] = at(`${side}ひじ`);
      pose[`${name}Wrist`] = at(`${side}手首`);
      const hip = (pose[`${name}Hip`] = at(`${side}足`));
      // 足ＩＫのキーがあれば足首の場所から、なければ（モーションキャプチャーなど）脚の回転から
      if ((keys.get(`${side}足IK`)?.length ?? 0) > 1 || (keys.get(`${side}ひざ`)?.length ?? 0) < 2) {
        const forward = add(turned(place.get("下半身")!.turn, [0, 0, -1]), turned(place.get(`${side}足IK`)!.turn, [0, 0, -1]));
        const leg = kneeOf(hip, at(`${side}足IK`), long(`${side}足`, `${side}ひざ`), long(`${side}ひざ`, `${side}足首`), forward);
        pose[`${name}Knee`] = leg.knee;
        pose[`${name}Ankle`] = leg.ankle;
      } else {
        pose[`${name}Knee`] = at(`${side}ひざ`);
        pose[`${name}Ankle`] = at(`${side}足首`);
      }
    }
    // MMD は -Z を向く左手の座標。+Z を向く右手の座標に直す
    for (const j of JOINTS) pose[j] = [pose[j][0], pose[j][1], -pose[j][2]];
    frames.push(pose);
  }
  return { fps: FPS, frames };
}
