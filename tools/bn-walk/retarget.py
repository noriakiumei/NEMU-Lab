# BN の BVH（歩き）を、VRM の正規化した骨の回転（T ポーズで 0）に変換して、1周期の JSON にする
import sys, json, numpy as np
from scipy.spatial.transform import Rotation as R, Slerp

def parse(path):
    lines = open(path).read().split('\n')
    joints, stack, order = {}, [], []
    i = 0; cur = None
    while not lines[i].strip().startswith('MOTION'):
        t = lines[i].split()
        if t and t[0] in ('ROOT', 'JOINT'):
            name = t[1]; joints[name] = {'parent': stack[-1] if stack else None}; order.append(name); cur = name
        elif t and t[0] == 'End': cur = None
        elif t and t[0] == '{': stack.append(cur)
        elif t and t[0] == '}': stack.pop()
        elif t and t[0] == 'OFFSET' and cur: joints[cur]['offset'] = np.array(list(map(float, t[1:4])))
        elif t and t[0] == 'CHANNELS': joints[cur]['ch'] = t[2:]
        i += 1
    n = int(lines[i + 1].split()[1]); dt = float(lines[i + 2].split()[2])
    data = np.array([list(map(float, l.split())) for l in lines[i + 3:i + 3 + n]])
    return joints, order, data, dt

def fk(joints, order, data):
    n = len(data); W, P = {}, {}
    col = 0
    for j in order:
        ch = joints[j]['ch']; vals = data[:, col:col + len(ch)]; col += len(ch)
        pos = np.tile(joints[j]['offset'], (n, 1)); rot_axes = ''; rot_vals = []
        for k, c in enumerate(ch):
            if c.endswith('position'): pos[:, 'XYZ'.index(c[0])] = vals[:, k]
            else: rot_axes += c[0]; rot_vals.append(vals[:, k])
        local = R.from_euler(rot_axes, np.stack(rot_vals, 1), degrees=True)  # 大文字 = intrinsic
        p = joints[j]['parent']
        if p is None: W[j] = local; P[j] = pos
        else: W[j] = W[p] * local; P[j] = P[p] + W[p].apply(pos)
    return W, P

def nrm(v): return v / np.linalg.norm(v, axis=-1, keepdims=True)

def frames(p, s):
    e1 = nrm(p); e2 = nrm(s - (s * e1).sum(-1, keepdims=True) * e1); e3 = np.cross(e1, e2)
    return np.stack([e1, e2, e3], -1)  # 列が基底

path, out, style = sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else ''
joints, order, data, dt = parse(path)
W, P = fk(joints, order, data)
n = len(data)
# 進む向きを +z にそろえる（クリップ全体の移動の向き）
d = P['Hips'][-1] - P['Hips'][0]; yaw = np.arctan2(d[0], d[2])
Y0 = R.from_euler('y', -yaw)
for j in W: W[j] = Y0 * W[j]; P[j] = Y0.apply(P[j])
up = np.tile([0, 1, 0], (n, 1)).astype(float)
X = np.array([1., 0, 0]); Y = np.array([0, 1., 0]); Z = np.array([0, 0, 1.])
def bend(a, b, c):
    return np.cross(nrm(P[b] - P[a]), nrm(P[c] - P[b]))
chestLeft = P['Shoulder_L'] - P['Shoulder_R']
hipLeft = P['UpperLeg_L'] - P['UpperLeg_R']
spec = {}
spec['hips'] = ('Hips', P['Chest'] - P['Hips'], hipLeft, Y, X, None)
spec['spine'] = ('Spine', P['Chest'] - P['Spine'], (chestLeft + hipLeft) / 2, Y, X, None)
spec['chest'] = ('Chest', P['Neck'] - P['Chest'], chestLeft, Y, X, None)
spec['head'] = ('Head', P['Head'] - P['Neck'], chestLeft, Y, X, None)  # 首の向きで合わせる
for s, sg in (('L', 1), ('R', -1)):
    side = 'left' if s == 'L' else 'right'
    spec[f'{side}Shoulder'] = (f'Shoulder_{s}', P[f'UpperArm_{s}'] - P[f'Shoulder_{s}'], P['Neck'] - P['Chest'], sg * X, Y, None)
    b = bend(f'UpperArm_{s}', f'LowerArm_{s}', f'Hand_{s}')
    ok = np.linalg.norm(b, axis=1) > 0.25
    srest = np.cross(sg * X, Z)
    spec[f'{side}UpperArm'] = (f'UpperArm_{s}', P[f'LowerArm_{s}'] - P[f'UpperArm_{s}'], b, sg * X, srest, ok)
    spec[f'{side}LowerArm'] = (f'LowerArm_{s}', P[f'Hand_{s}'] - P[f'LowerArm_{s}'], b, sg * X, srest, ok)
    b = bend(f'UpperLeg_{s}', f'LowerLeg_{s}', f'Foot_{s}')
    ok = np.linalg.norm(b, axis=1) > 0.25
    srest = np.cross(-Y, -Z)
    spec[f'{side}UpperLeg'] = (f'UpperLeg_{s}', P[f'LowerLeg_{s}'] - P[f'UpperLeg_{s}'], b, -Y, srest, ok)
    spec[f'{side}LowerLeg'] = (f'LowerLeg_{s}', P[f'Foot_{s}'] - P[f'LowerLeg_{s}'], b, -Y, srest, ok)
    toe = P[f'Toes_{s}'] - P[f'Foot_{s}']
    shin = P[f'Foot_{s}'] - P[f'LowerLeg_{s}']
    # 足の裏が床と平行に立っているときを T ポーズ（0）にする：立っているときのつま先の向きの平均
    lowy = P[f'Foot_{s}'][:, 1]; flat = lowy < np.percentile(lowy, 30)
    pr = nrm(toe[flat]).mean(0); pr = nrm(np.array([0, pr[1], np.hypot(pr[0], pr[2])]))
    spec[f'{side}Foot'] = (f'Foot_{s}', toe, np.cross(toe, shin), pr, np.cross(pr, -Y), None)

Q = {}; spread = {}
for name, (bj, p, s, pr, sr, ok) in spec.items():
    T = R.from_matrix(frames(p, s)) * R.from_matrix(frames(pr[None], sr[None])[0]).inv()
    C = W[bj].inv() * T
    sel = np.ones(n, bool) if ok is None else ok
    c = C[sel].mean()
    spread[name] = np.degrees((C[sel] * c.inv()).magnitude()).mean()
    Q[name] = W[bj] * c
Q['leftHand'] = W['Hand_L'] * (W['LowerArm_L'].inv() * Q['leftLowerArm'])[sel].mean() if False else None
# 手：前腕と同じ決まりとみなす
for s, side in (('L', 'left'), ('R', 'right')):
    c = (W[f'LowerArm_{s}'].inv() * Q[f'{side}LowerArm'])[0]
    Q[f'{side}Hand'] = W[f'Hand_{s}'] * c
parent = {'hips': None, 'spine': 'hips', 'chest': 'spine', 'head': 'chest'}
for side in ('left', 'right'):
    parent.update({f'{side}Shoulder': 'chest', f'{side}UpperArm': f'{side}Shoulder', f'{side}LowerArm': f'{side}UpperArm', f'{side}Hand': f'{side}LowerArm',
                   f'{side}UpperLeg': 'hips', f'{side}LowerLeg': f'{side}UpperLeg', f'{side}Foot': f'{side}LowerLeg'})
L = {k: (Q[k] if parent[k] is None else Q[parent[k]].inv() * Q[k]) for k in Q}
print('spread(deg):', {k: round(v, 1) for k, v in spread.items()}, file=sys.stderr)

# 周期：左のももの前後（ピッチ）。真ん中あたりの、前→後ろへのゼロ交差 2 回ぶん
legLen = np.linalg.norm(joints['LowerLeg_L']['offset']) + np.linalg.norm(joints['Foot_L']['offset'])
th = L['leftUpperLeg'].as_euler('XYZ')[:, 0] - L['rightUpperLeg'].as_euler('XYZ')[:, 0]
cross = [i for i in range(1, n) if th[i - 1] < 0 <= th[i]]
mid = n // 2
cands = [(abs(cross[k] - mid), k) for k in range(len(cross) - 1)]
k = min(cands)[1]; a, b = cross[k], cross[k + 1]
print('cycle frames', a, b, 'all crossings', cross, file=sys.stderr)
# 小数のフレームで合わせる
fa = a - 1 + (-th[a - 1]) / (th[a] - th[a - 1]); fb = b - 1 + (-th[b - 1]) / (th[b] - th[b - 1])
N = 48
ts = fa + (fb - fa) * np.arange(N + 1) / N
idx = np.arange(n)
out_b = {}
rest = {'leftUpperArm': np.array([0, 0, -1.2]), 'rightUpperArm': np.array([0, 0, 1.2])}
for name, r in L.items():
    sl = Slerp(idx, r)
    q = sl(ts)
    # 1周期の端が合うよう、ずれを周期全体に分ける
    err = q[0] * q[N].inv()
    rv = err.as_rotvec()
    fixed = R.from_rotvec(np.outer(np.arange(N + 1) / N, rv)) * q
    eul = fixed[:N].as_euler('XYZ') - rest.get(name, 0)
    out_b[name] = np.round(eul, 4).tolist()
hy = np.interp(ts, idx, P['Hips'][:, 1])[:N]
hy = hy + (hy[0] - np.interp(fb, idx, P['Hips'][:, 1])) * np.arange(N) / N
drop = (hy.max() - hy) / legLen
dist = np.linalg.norm(np.interp(fb, idx, P['Hips'][:, 2]) - np.interp(fa, idx, P['Hips'][:, 2]))
res = {'source': f'Bandai-Namco-Research-Motiondataset-2 {path.split("/")[-1]} (CC BY-NC 4.0)', 'style': style,
       'samples': N, 'cycleSeconds': round((fb - fa) * dt, 3), 'cyclePerLeg': round(dist / legLen, 4),
       'dropPerLeg': np.round(drop, 4).tolist(), 'bones': out_b}
json.dump(res, open(out, 'w'))
print('cycle s', res['cycleSeconds'], 'speed m/s', dist / 100 / ((fb - fa) * dt), 'cyclePerLeg', res['cyclePerLeg'], file=sys.stderr)
