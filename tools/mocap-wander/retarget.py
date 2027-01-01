# QuickMagic の Biped FBX（dump.mjs で取り出した各コマのワールドの位置と回転）を、VRM の正規化した骨（T ポーズで回転 0）の回転に付けかえる
import sys, json, numpy as np
from scipy.spatial.transform import Rotation as R
d = json.load(open(sys.argv[1])); N = d['N']
P = {k: np.array(v).reshape(N, 3) for k, v in d['pos'].items()}
W = {k: R.from_quat(np.array(v).reshape(N, 4)) for k, v in d['quat'].items()}
B = lambda s: 'Bip001_' + s
def nrm(v): return v / np.linalg.norm(v, axis=-1, keepdims=True)
def frames(p, s):
    e1 = nrm(p); e2 = nrm(s - (s * e1).sum(-1, keepdims=True) * e1); e3 = np.cross(e1, e2)
    return np.stack([e1, e2, e3], -1)
X = np.array([1., 0, 0]); Y = np.array([0, 1., 0]); Z = np.array([0, 0, 1.])
def bend(a, b, c): return np.cross(nrm(P[B(b)] - P[B(a)]), nrm(P[B(c)] - P[B(b)]))
chestLeft = P[B('L_UpperArm')] - P[B('R_UpperArm')]
hipLeft = P[B('L_Thigh')] - P[B('R_Thigh')]
spec = {}
spec['hips'] = ('Pelvis', P[B('Neck')] - P[B('Pelvis')], hipLeft, Y, X, None)
spec['spine'] = ('Spine', P[B('Spine2')] - P[B('Spine')], (chestLeft + hipLeft) / 2, Y, X, None)
spec['chest'] = ('Spine2', P[B('Neck')] - P[B('Spine2')], chestLeft, Y, X, None)
spec['neck'] = ('Neck', P[B('Head')] - P[B('Neck')], chestLeft, Y, X, None)
spec['head'] = ('Head', P[B('HeadNub')] - P[B('Head')], chestLeft, Y, X, None)
for s, sg in (('L', 1), ('R', -1)):
    side = 'left' if s == 'L' else 'right'
    spec[f'{side}Shoulder'] = (f'{s}_Clavicle', P[B(f'{s}_UpperArm')] - P[B(f'{s}_Clavicle')], P[B('Neck')] - P[B('Spine2')], sg * X, Y, None)
    b = bend(f'{s}_UpperArm', f'{s}_Forearm', f'{s}_Hand'); ok = np.linalg.norm(b, axis=1) > 0.25
    srest = np.cross(sg * X, Z)
    spec[f'{side}UpperArm'] = (f'{s}_UpperArm', P[B(f'{s}_Forearm')] - P[B(f'{s}_UpperArm')], b, sg * X, srest, ok)
    spec[f'{side}LowerArm'] = (f'{s}_Forearm', P[B(f'{s}_Hand')] - P[B(f'{s}_Forearm')], b, sg * X, srest, ok)
    spec[f'{side}Hand'] = (f'{s}_Hand', P[B(f'{s}_Finger2')] - P[B(f'{s}_Hand')], P[B(f'{s}_Finger1')] - P[B(f'{s}_Finger4')], sg * X, Z, None)
    b = bend(f'{s}_Thigh', f'{s}_Calf', f'{s}_Foot'); ok = np.linalg.norm(b, axis=1) > 0.25
    srest = np.cross(-Y, -Z)
    spec[f'{side}UpperLeg'] = (f'{s}_Thigh', P[B(f'{s}_Calf')] - P[B(f'{s}_Thigh')], b, -Y, srest, ok)
    spec[f'{side}LowerLeg'] = (f'{s}_Calf', P[B(f'{s}_Foot')] - P[B(f'{s}_Calf')], b, -Y, srest, ok)
    toe = P[B(f'{s}_Toe0')] - P[B(f'{s}_Foot')]; shin = P[B(f'{s}_Foot')] - P[B(f'{s}_Calf')]
    lowy = P[B(f'{s}_Foot')][:, 1]; flat = lowy < np.percentile(lowy, 30)
    pr = nrm(toe[flat]).mean(0); pr = nrm(np.array([0, pr[1], np.hypot(pr[0], pr[2])]))
    spec[f'{side}Foot'] = (f'{s}_Foot', toe, np.cross(toe, shin), pr, np.cross(pr, -Y), None)
Q = {}; spread = {}
for name, (bj, p, s, pr, sr, ok) in spec.items():
    T = R.from_matrix(frames(p, s)) * R.from_matrix(frames(pr[None], sr[None])[0]).inv()
    C = W[B(bj)].inv() * T
    sel = np.ones(N, bool) if ok is None else ok
    c = C[sel].mean()
    spread[name] = round(float(np.degrees((C[sel] * c.inv()).magnitude()).mean()), 1)
    Q[name] = W[B(bj)] * c
print('spread(deg)', spread, file=sys.stderr)
parent = {'hips': None, 'spine': 'hips', 'chest': 'spine', 'neck': 'chest', 'head': 'neck'}
for side in ('left', 'right'):
    parent.update({f'{side}Shoulder': 'chest', f'{side}UpperArm': f'{side}Shoulder', f'{side}LowerArm': f'{side}UpperArm', f'{side}Hand': f'{side}LowerArm',
                   f'{side}UpperLeg': 'hips', f'{side}LowerLeg': f'{side}UpperLeg', f'{side}Foot': f'{side}LowerLeg'})
L = {k: (Q[k] if parent[k] is None else Q[parent[k]].inv() * Q[k]) for k in Q}
out = {'fps': d['fps'], 'frames': N - 1,
       # 立っているときの腰の高さ（cm）。腰の上下は、ここからの差で持つ
       'hipsRest': float(np.median(P[B('Pelvis')][:, 1])),
       # 脚の長さ（cm。もも + すね）。NEMU. の脚の長さとの比で、歩幅と腰の上下を縮める
       'legLen': float(np.mean([np.linalg.norm(P[B(f'{s}_Calf')] - P[B(f'{s}_Thigh')], axis=1).mean() + np.linalg.norm(P[B(f'{s}_Foot')] - P[B(f'{s}_Calf')], axis=1).mean() for s in 'LR'])),
       'hipsPos': np.round(P[B('Pelvis')][:N - 1], 2).tolist(),
       'feet': {s: np.round(P[B(f'{s}_Toe0')][:N - 1], 2).tolist() for s in 'LR'},
       'heels': {s: np.round(P[B(f'{s}_Foot')][:N - 1], 2).tolist() for s in 'LR'},
       'bones': {k: np.round(v.as_quat()[:N - 1], 4).tolist() for k, v in L.items()}}
json.dump(out, open(sys.argv[2], 'w'))
