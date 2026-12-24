import { JOINTS, type JointName, type Skeleton, type Vec } from "./learn";

// 動きの記録のファイル（BVH）から、関節の場所を読む。骨の名前は、道具ごとにちがうので、よくある呼び方を並べて探す。

interface Joint {
  name: string;
  parent: number;
  offset: Vec;
  channels: string[];
  /** 骨の先（End Site）の、関節からの場所 */
  end: Vec | null;
}

/** 関節 → 名前の候補（英小文字だけにして比べる。先に書いたものを優先）。side は left・right、l・r を入れて作る */
const SIDE_NAMES: Record<string, (long: string, short: string) => string[]> = {
  Hip: (l, s) => [`${l}upleg`, `${l}upperleg`, `${l}thigh`, `${s}thigh`, `thigh${s}`, `${s}upleg`, `${s}upperleg`, `${l}hip`, `${s}hip`],
  Knee: (l, s) => [`${l}leg`, `${l}lowerleg`, `${l}shin`, `${l}calf`, `${s}shin`, `${s}calf`, `calf${s}`, `${s}leg`, `${s}lowerleg`, `${l}knee`, `${s}knee`],
  Ankle: (l, s) => [`${l}foot`, `${s}foot`, `foot${s}`, `${l}ankle`, `${s}ankle`],
  Shoulder: (l, s) => [`${l}arm`, `${l}upperarm`, `${l}uparm`, `${s}upperarm`, `upperarm${s}`, `${s}arm`, `${l}shoulder`, `${s}shoulder`],
  Elbow: (l, s) => [`${l}forearm`, `${l}lowerarm`, `${l}lowarm`, `${s}forearm`, `${s}lowerarm`, `lowerarm${s}`, `${l}elbow`, `${s}elbow`],
  Wrist: (l, s) => [`${l}hand`, `${s}hand`, `hand${s}`, `${l}wrist`, `${s}wrist`],
};

const plain = (name: string) => name.replace(/^.*:/, "").replace(/^(bip\d+|mixamorig\d*)[ _]*/i, "").toLowerCase().replace(/[^a-z]/g, "");

type Mat = number[];
const mul = (a: Mat, b: Mat): Mat => {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3]! * b[c]! + a[r * 3 + 1]! * b[3 + c]! + a[r * 3 + 2]! * b[6 + c]!;
  return out;
};
const turn = (axis: string, degrees: number): Mat => {
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  if (axis === "X") return [1, 0, 0, 0, c, -s, 0, s, c];
  if (axis === "Y") return [c, 0, s, 0, 1, 0, -s, 0, c];
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};
const move = (m: Mat, v: Vec, at: Vec): Vec => [
  at[0] + m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2],
  at[1] + m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2],
  at[2] + m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2],
];

/** 読むいちばん長い時間（秒）。これより先は使わない */
const MAX_SECONDS = 180;
const MAX_FPS = 60;

export function readBvh(source: string): Skeleton {
  const split = source.search(/^\s*MOTION\b/m);
  if (!/^\s*HIERARCHY\b/.test(source) || split < 0) throw new Error("動きの記録（BVH）として読めませんでした");
  const joints: Joint[] = [];
  const stack: number[] = [];
  let inEnd = false;
  for (const line of source.slice(0, split).split(/\r?\n/)) {
    const w = line.trim().split(/\s+/);
    if (w[0] === "ROOT" || w[0] === "JOINT") {
      joints.push({ name: w.slice(1).join(" "), parent: stack.at(-1) ?? -1, offset: [0, 0, 0], channels: [], end: null });
      stack.push(joints.length - 1);
    } else if (w[0] === "End") inEnd = true;
    else if (w[0] === "OFFSET") {
      const at: Vec = [Number(w[1]), Number(w[2]), Number(w[3])];
      const joint = joints[stack.at(-1) ?? -1];
      if (!joint) throw new Error("動きの記録（BVH）の骨の並びが読めませんでした");
      if (inEnd) joint.end = at;
      else joint.offset = at;
    } else if (w[0] === "CHANNELS") joints[stack.at(-1)!]!.channels = w.slice(2);
    else if (w[0] === "}") {
      if (inEnd) inEnd = false;
      else stack.pop();
    }
  }

  const names = joints.map((j) => plain(j.name));
  const find = (candidates: string[]) => candidates.map((c) => names.indexOf(c)).find((i) => i >= 0) ?? -1;
  const at = {} as Record<JointName, number>;
  for (const joint of JOINTS) {
    if (joint === "head") at.head = find(["head", "headtop", "neck"]);
    else {
      const [side, part] = joint.startsWith("left") ? ["left", joint.slice(4)] : ["right", joint.slice(5)];
      at[joint] = find(SIDE_NAMES[part!]!(side!, side![0]!));
    }
    if (at[joint] < 0) throw new Error(`動きの記録（BVH）に、体の骨（${joint}）が見つかりませんでした`);
  }

  const lines = source.slice(split).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const frameTime = Number(lines.find((l) => /^Frame Time/i.test(l))?.split(":")[1]);
  if (!(frameTime > 0)) throw new Error("動きの記録（BVH）の速さが読めませんでした");
  const first = lines.findIndex((l) => /^Frame Time/i.test(l)) + 1;
  const skip = Math.max(1, Math.round(1 / frameTime / MAX_FPS));
  const width = joints.reduce((n, j) => n + j.channels.length, 0);
  const frames: Skeleton["frames"] = [];
  const last = Math.min(lines.length, first + Math.floor(MAX_SECONDS / frameTime));
  for (let f = first; f < last; f += skip) {
    const v = lines[f]!.split(/\s+/).map(Number);
    if (v.length < width || v.some((x) => !Number.isFinite(x))) throw new Error("動きの記録（BVH）の途中に、読めない行がありました");
    const rot: Mat[] = [];
    const pos: Vec[] = [];
    let k = 0;
    for (const j of joints) {
      let m: Mat = [1, 0, 0, 0, 1, 0, 0, 0, 1];
      const offset: Vec = [...j.offset];
      for (const channel of j.channels) {
        const value = v[k++]!;
        const axis = channel[0]!.toUpperCase();
        if (/position/i.test(channel)) offset["XYZ".indexOf(axis)] = value;
        else m = mul(m, turn(axis, value));
      }
      const parent = j.parent;
      pos.push(parent < 0 ? offset : move(rot[parent]!, offset, pos[parent]!));
      rot.push(parent < 0 ? m : mul(rot[parent]!, m));
    }
    const frame = {} as Record<JointName, Vec>;
    for (const joint of JOINTS) frame[joint] = pos[at[joint]]!;
    // 頭は、頭の骨の先まで見る（骨の付け根だけでは、首の傾きになる）
    const end = joints[at.head]!.end;
    if (end) frame.head = move(rot[at.head]!, end, pos[at.head]!);
    frames.push(frame);
  }
  return { fps: 1 / (frameTime * skip), frames: standUp(frames) };
}

/** z が上のファイルは、y が上になるように回す */
function standUp(frames: Skeleton["frames"]): Skeleton["frames"] {
  const tall = (axis: 1 | 2) => frames.reduce((sum, f) => sum + f.head[axis] - (f.leftAnkle[axis] + f.rightAnkle[axis]) / 2, 0);
  if (Math.abs(tall(2)) <= Math.abs(tall(1))) return frames;
  const up = Math.sign(tall(2));
  return frames.map((f) => Object.fromEntries(JOINTS.map((j) => [j, [f[j][0], up * f[j][2], -up * f[j][1]]])) as Record<JointName, Vec>);
}
