// NEMU. のモデルの、コートのすそと袖の面と骨を細かくして、別のファイルに書く。もとのファイルは変えない。
//
//   node tools/fine-coat/refine.mjs <もとの.vrm> <新しい.vrm>
//
// - 面：すそと袖の長い辺を、EDGE_MAX より短くなるまで半分に分ける。形・絵・色は変わらない
// - 骨：すそは 9 列 × 3 段 → 17 列 × 6 段、袖は 4 列 × 2 段 → 8 列 × 4 段。もとの骨の線の上と、列のまん中に置く
// - ゆれの設定（spring bone）も、新しい骨のものに替える
import fs from "node:fs";
import path from "node:path";

/** これより長い辺を分ける（メートル）と、くり返す回数 */
const EDGE_MAX = 0.016;
const PASSES = 3;
/** 細かくする面：すそと袖の骨についている強さの合計が、これより大きい頂点 */
const CLOTH_WEIGHT = 0.02;
const HEM = ["L064", "L088", "L116", "L148", "B180", "R148", "R116", "R088", "R064"];
const SLEEVE = ["top", "back", "under", "front"];

const [, , source, target] = process.argv;
if (!source || !target) throw new Error("使い方：node refine.mjs <もとの.vrm> <新しい.vrm>");
if (path.resolve(source) === path.resolve(target)) throw new Error("もとのファイルには上書きしない");

const file = fs.readFileSync(source);
const jsonLength = file.readUInt32LE(12);
const gltf = JSON.parse(file.subarray(20, 20 + jsonLength));
const bin = file.subarray(28 + jsonLength);

// ---- 読み書き
const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const TYPES = { 5121: [1, "readUInt8", Uint8Array], 5123: [2, "readUInt16LE", Uint16Array], 5125: [4, "readUInt32LE", Uint32Array], 5126: [4, "readFloatLE", Float32Array] };
function read(index) {
  const a = gltf.accessors[index];
  const view = gltf.bufferViews[a.bufferView];
  const [bytes, method] = TYPES[a.componentType];
  const n = SIZE[a.type];
  const start = (view.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const stride = view.byteStride ?? n * bytes;
  return Array.from({ length: a.count }, (_, i) => Array.from({ length: n }, (_, k) => bin[method](start + i * stride + k * bytes)));
}
const added = [];
let addedLength = bin.length + ((4 - (bin.length % 4)) % 4);
const padding = addedLength - bin.length;
function write(rows, like, componentType = like.componentType, target) {
  const data = new TYPES[componentType][2](rows.flat());
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const pad = (4 - (bytes.length % 4)) % 4;
  gltf.bufferViews.push({ buffer: 0, byteOffset: addedLength, byteLength: bytes.length, ...(target ? { target } : {}) });
  added.push(bytes, Buffer.alloc(pad));
  addedLength += bytes.length + pad;
  const accessor = { bufferView: gltf.bufferViews.length - 1, componentType, count: rows.length, type: like.type };
  if (like.normalized) accessor.normalized = true;
  if (like.min) {
    accessor.min = like.min.map((_, k) => rows.reduce((m, r) => Math.min(m, Math.fround(r[k])), Infinity));
    accessor.max = like.max.map((_, k) => rows.reduce((m, r) => Math.max(m, Math.fround(r[k])), -Infinity));
  }
  gltf.accessors.push(accessor);
  return gltf.accessors.length - 1;
}

// ---- 骨の場所
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);
const length = (a) => Math.hypot(...a);
const rotate = ([x, y, z, w], v) => {
  const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])];
  return [v[0] + w * t[0] + y * t[2] - z * t[1], v[1] + w * t[1] + z * t[0] - x * t[2], v[2] + w * t[2] + x * t[1] - y * t[0]];
};
const times = (a, b) => [
  a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
  a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
  a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
  a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
];
const place = [];
const visit = (index, at, turn) => {
  const node = gltf.nodes[index];
  if (node.scale?.some((s) => Math.abs(s - 1) > 1e-4)) throw new Error(`${node.name} に大きさの倍率がある`);
  const here = add(at, rotate(turn, node.translation ?? [0, 0, 0]));
  const now = times(turn, node.rotation ?? [0, 0, 0, 1]);
  place[index] = { at: here, turn: now };
  for (const child of node.children ?? []) visit(child, here, now);
};
for (const root of gltf.scenes[gltf.scene ?? 0].nodes) visit(root, [0, 0, 0], [0, 0, 0, 1]);
const nodeOf = (name) => {
  const index = gltf.nodes.findIndex((n) => n.name === name);
  if (index < 0) throw new Error(`骨 ${name} がない`);
  return index;
};
const parentOf = (index) => gltf.nodes.findIndex((n) => n.children?.includes(index));

/** 線の上を、長さで等分した点 */
function along(points, parts) {
  const steps = points.slice(1).map((p, i) => length(sub(p, points[i])));
  const total = steps.reduce((a, b) => a + b, 0);
  return Array.from({ length: parts + 1 }, (_, k) => {
    let left = (total * k) / parts;
    let i = 0;
    while (i < steps.length - 1 && left > steps[i]) left -= steps[i++];
    return mix(points[i], points[i + 1], Math.min(1, left / steps[i]));
  });
}

// ---- 新しい骨
const skin = gltf.skins[0];
const inverse = read(skin.inverseBindMatrices);
/** 骨の列を足す。列の名前は、前の名前のあいだに M を付けたもの。返すのは [列][段] の、スキンの中の番号と場所 */
function addColumns(lines, parent, prefix) {
  const { at: base, turn } = place[parent];
  const back = [-turn[0], -turn[1], -turn[2], turn[3]];
  return lines.map(({ name, points }) => {
    let above = parent;
    const joints = points.map((at, row) => {
      const node = { name: `${prefix}_${name}_${row === points.length - 1 ? "end" : row + 1}` };
      // 1 段目で親の向きを打ち消すので、新しい骨の向きは、どれもワールドの向きにそろう
      if (row === 0) Object.assign(node, { translation: rotate(back, sub(at, base)), rotation: back });
      else node.translation = sub(at, points[row - 1]);
      gltf.nodes.push(node);
      const index = gltf.nodes.length - 1;
      (gltf.nodes[above].children ??= []).push(index);
      above = index;
      skin.joints.push(index);
      inverse.push([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -at[0], -at[1], -at[2], 1]);
      return { node: index, joint: skin.joints.length - 1, at };
    });
    return joints;
  });
}
/** もとの列と、列のまん中の線。closed なら、最後と最初のあいだにも置く */
function denser(names, chain, parts, closed) {
  const lines = names.map((name) => ({ name, points: along(chain(name).map((n) => place[nodeOf(n)].at), parts) }));
  const out = [];
  lines.forEach((line, i) => {
    out.push(line);
    const next = lines[i + 1] ?? (closed ? lines[0] : undefined);
    if (next) out.push({ name: `${line.name}M`, points: line.points.map((p, k) => mix(p, next.points[k], 0.5)) });
  });
  return out;
}
const hemOld = (name) => [1, 2, 3, "end"].map((r) => `J_coat_${name}_${r}`);
const HEM_ROWS = 6;
const SLEEVE_ROWS = 4;
const hem = addColumns(denser(HEM, hemOld, HEM_ROWS, false), parentOf(nodeOf(hemOld("B180")[0])), "J_fcoat");
const sleeves = Object.fromEntries(
  ["L", "R"].map((side) => {
    const chain = (name) => [1, 2, "end"].map((r) => `J_sleeve_${name}_${side}_${r}`);
    return [side, addColumns(denser(SLEEVE, chain, SLEEVE_ROWS, true), parentOf(nodeOf(chain("top")[0])), `J_fsleeve_${side}`)];
  }),
);

// ---- 面を細かくする
const mesh = gltf.meshes.find((m) => m.primitives.some((p) => gltf.materials[p.material].name === "M_Body"));
const primitive = mesh.primitives.find((p) => gltf.materials[p.material].name === "M_Body");
const attributes = Object.fromEntries(Object.entries(primitive.attributes).map(([k, i]) => [k, read(i)]));
const like = Object.fromEntries(Object.entries(primitive.attributes).map(([k, i]) => [k, gltf.accessors[i]]));
let triangles = [];
{
  const flat = read(primitive.indices).map((r) => r[0]);
  for (let i = 0; i < flat.length; i += 3) triangles.push(flat.slice(i, i + 3));
}
const position = attributes.POSITION;
const kinds = skin.joints.map((n) => {
  const m = /^J_(coat|sleeve)_/.exec(gltf.nodes[n].name ?? "");
  return m?.[1] ?? null;
});
const clothOf = (i) => attributes.JOINTS_0[i].reduce((sum, j, k) => sum + (kinds[j] ? attributes.WEIGHTS_0[i][k] : 0), 0);
const cloth = position.map((_, i) => clothOf(i));
/** 2 つの頂点の重みを混ぜて、強い 4 つを残す */
function mixWeights(a, b) {
  const sum = new Map();
  for (const i of [a, b]) attributes.JOINTS_0[i].forEach((j, k) => sum.set(j, (sum.get(j) ?? 0) + attributes.WEIGHTS_0[i][k] / 2));
  return strongest(sum);
}
function strongest(sum) {
  const top = [...sum].filter(([, w]) => w > 1e-5).sort((p, q) => q[1] - p[1]).slice(0, 4);
  while (top.length < 4) top.push([0, 0]);
  const total = top.reduce((s, [, w]) => s + w, 0);
  return { joints: top.map(([j]) => j), weights: top.map(([, w]) => w / total) };
}
const before = { vertices: position.length, triangles: triangles.length };
for (let pass = 0; pass < PASSES; pass++) {
  const middle = new Map();
  // 分けるかどうかは、辺の両端の場所だけで決める。絵のつぎ目で頂点が二重になっていても、両側が同じところで分かれて、すき間ができない
  const split = (a, b) => {
    if (Math.max(cloth[a], cloth[b]) <= CLOTH_WEIGHT || length(sub(position[a], position[b])) <= EDGE_MAX) return -1;
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    if (!middle.has(key)) {
      const { joints, weights } = mixWeights(a, b);
      for (const [name, rows] of Object.entries(attributes)) {
        if (name === "JOINTS_0") rows.push(joints);
        else if (name === "WEIGHTS_0") rows.push(weights);
        else {
          let row = mix(rows[a], rows[b], 0.5);
          if (name === "NORMAL") row = row.map((x) => x / (length(row) || 1));
          if (name.startsWith("COLOR")) row = row.map(Math.round);
          rows.push(row);
        }
      }
      cloth.push(clothOf(position.length - 1));
      middle.set(key, position.length - 1);
    }
    return middle.get(key);
  };
  triangles = triangles.flatMap(([a, b, c]) => {
    const [ab, bc, ca] = [split(a, b), split(b, c), split(c, a)];
    const cut = [ab, bc, ca].filter((m) => m >= 0).length;
    if (cut === 0) return [[a, b, c]];
    if (cut === 3) return [[a, ab, ca], [ab, b, bc], [ca, bc, c], [ab, bc, ca]];
    // 分けた辺が 1 つか 2 つのときは、向きを回して同じ形にそろえる
    const turn = ([p, q, r], [pq, qr, rp]) => {
      if (cut === 1) return [[p, pq, r], [pq, q, r]];
      return [[pq, q, qr], ...(length(sub(position[p], position[qr])) < length(sub(position[pq], position[r])) ? [[p, pq, qr], [p, qr, r]] : [[p, pq, r], [pq, qr, r]])];
    };
    const at = cut === 1 ? [ab, bc, ca].findIndex((m) => m >= 0) : ([ab, bc, ca].findIndex((m) => m < 0) + 1) % 3;
    const v = [a, b, c];
    const m = [ab, bc, ca];
    return turn([v[at], v[(at + 1) % 3], v[(at + 2) % 3]], [m[at], m[(at + 1) % 3], m[(at + 2) % 3]]);
  });
}

// ---- 重みを、新しい骨に付けかえる
const oldBones = new Map(); // スキンの番号 → どの組の、何列目か
skin.joints.forEach((n, j) => {
  const name = gltf.nodes[n].name ?? "";
  const h = /^J_coat_([LRB]\d+)_/.exec(name);
  if (h) oldBones.set(j, { set: "hem", column: HEM.indexOf(h[1]) });
  const s = /^J_sleeve_([a-z]+)_([LR])_/.exec(name);
  if (s) oldBones.set(j, { set: s[2], column: SLEEVE.indexOf(s[1]) });
});
const groups = { hem: { columns: hem, closed: false }, L: { columns: sleeves.L, closed: true }, R: { columns: sleeves.R, closed: true } };
/** 線（骨の列）のどこにいるか：0（付け根）〜 1（先） */
function down(points, p) {
  let best = { d: Infinity, t: 0 };
  for (let i = 0; i + 1 < points.length; i++) {
    const v = sub(points[i + 1], points[i]);
    const raw = sub(p, points[i]).reduce((s, x, k) => s + x * v[k], 0) / v.reduce((s, x) => s + x * x, 0);
    const t = Math.min(1, Math.max(0, raw));
    const d = length(sub(p, mix(points[i], points[i + 1], t)));
    if (d < best.d) best = { d, t: (i + t) / (points.length - 1) };
  }
  return best.t;
}
for (let i = 0; i < position.length; i++) {
  const rest = new Map();
  const mine = {};
  attributes.JOINTS_0[i].forEach((j, k) => {
    const w = attributes.WEIGHTS_0[i][k];
    if (!(w > 0)) return;
    const old = oldBones.get(j);
    if (old) (mine[old.set] ??= []).push([old.column, w]);
    else rest.set(j, (rest.get(j) ?? 0) + w);
  });
  for (const [set, list] of Object.entries(mine)) {
    const { columns, closed } = groups[set];
    const total = list.reduce((s, [, w]) => s + w, 0);
    const count = closed ? columns.length / 2 : (columns.length + 1) / 2;
    // もとの列の重みから、列のあいだのどこにいるかを読む。輪になっている袖は、いちばん強い列からの差で平均する
    const strong = list.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
    const mean = strong + list.reduce((s, [c, w]) => {
      let d = c - strong;
      if (closed) d = ((d + count + count / 2) % count) - count / 2;
      return s + d * w;
    }, 0) / total;
    const u = mean * 2;
    const c0 = Math.floor(u);
    const at = (c) => (closed ? (c + columns.length) % columns.length : Math.min(columns.length - 1, Math.max(0, c)));
    const line = columns[at(c0)].map((q, k) => mix(q.at, columns[at(c0 + 1)][k].at, u - c0));
    const rows = line.length - 1;
    const v = Math.min(rows - 1, Math.max(0, down(line, position[i]) * rows - 0.5));
    const r0 = Math.min(rows - 1, Math.floor(v));
    for (const [c, wc] of [[c0, 1 - (u - c0)], [c0 + 1, u - c0]]) {
      for (const [r, wr] of [[r0, 1 - (v - r0)], [r0 + 1, v - r0]]) {
        if (wc * wr <= 0) continue;
        const { joint } = columns[at(c)][Math.min(rows - 1, r)];
        rest.set(joint, (rest.get(joint) ?? 0) + total * wc * wr);
      }
    }
  }
  const { joints, weights } = strongest(rest);
  attributes.JOINTS_0[i] = joints;
  attributes.WEIGHTS_0[i] = weights;
}

// ---- ゆれの設定
const spring = gltf.extensions.VRMC_springBone;
const old = (pattern) => spring.springs.find((s) => pattern.test(s.name ?? ""));
const replace = (pattern, columns, name) => {
  const base = old(pattern);
  const rows = columns[0].length - 1;
  const made = columns.map((column, c) => ({
    name: `${name}_${c}`,
    colliderGroups: base.colliderGroups,
    joints: column.map(({ node }, r) => {
      const { node: _, ...settings } = base.joints[Math.min(base.joints.length - 1, Math.floor((r / rows) * (base.joints.length - 1)))];
      return { node, ...settings };
    }),
  }));
  spring.springs = [...spring.springs.filter((s) => !pattern.test(s.name ?? "")), ...made];
};
replace(/^coat_/, hem, "fcoat");
for (const side of ["L", "R"]) replace(new RegExp(`^sleeve_.*_${side}$`), sleeves[side], `fsleeve_${side}`);

// ---- 書く
primitive.attributes = Object.fromEntries(
  Object.entries(attributes).map(([name, rows]) => [name, write(rows, like[name], name === "JOINTS_0" ? 5123 : undefined, 34962)]),
);
primitive.indices = write(triangles.flat().map((i) => [i]), { type: "SCALAR" }, 5125, 34963);
skin.inverseBindMatrices = write(inverse, { type: "MAT4" }, 5126);
gltf.buffers[0].byteLength = addedLength;
let json = Buffer.from(JSON.stringify(gltf));
json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const chunk = (data, type) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(data.length, 0);
  head.writeUInt32LE(type, 4);
  return Buffer.concat([head, data]);
};
const body = Buffer.concat([chunk(json, 0x4e4f534a), chunk(Buffer.concat([bin, Buffer.alloc(padding), ...added]), 0x004e4942)]);
const head = Buffer.alloc(12);
head.write("glTF", 0);
head.writeUInt32LE(2, 4);
head.writeUInt32LE(12 + body.length, 8);
fs.writeFileSync(target, Buffer.concat([head, body]));
console.log(`頂点 ${before.vertices} → ${position.length}、三角形 ${before.triangles} → ${triangles.length}、すそ ${hem.length} 列 ${HEM_ROWS} 段、袖 ${sleeves.L.length} 列 ${SLEEVE_ROWS} 段、${((12 + body.length) / 1e6).toFixed(1)} MB`);
