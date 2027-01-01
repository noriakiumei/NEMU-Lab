# 付けかえた動き（retarget.py の出力）を、NEMU. の待機の動きとして使える 1 本にまとめる
import os, sys, json, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fk import fk, SK, PAR
from scipy.spatial.transform import Rotation as R, Slerp
from scipy.ndimage import gaussian_filter1d
src = json.load(open(sys.argv[1])); out_path = sys.argv[2]
FPS = src['fps']; HIPS_Y = SK['hips'][1]
# 長さの倍率：脚の長さの比（腰の高さの比だと、NEMU. は脚が短いぶん歩幅が広すぎて、足が届かない）
LEG = np.linalg.norm(SK['leftLowerLeg'] - SK['leftUpperLeg']) + np.linalg.norm(SK['leftFoot'] - SK['leftLowerLeg'])
unit = LEG / src['legLen']
BONES = list(src['bones'].keys())
Y = np.array([0, 1., 0])
def ry(a): return R.from_rotvec(np.outer(np.atleast_1d(a), Y))
def yaw_of(rot):
    f = rot.apply([0, 0, 1.]); return np.arctan2(f[..., 0], f[..., 2])

# ---- 1. 元の動き（各コマ：骨のローカル回転、腰の位置[m]）
def clip_from(c, a, b):
    L = {k: np.array(v[a:b]) for k, v in c['bones'].items()}
    hp = np.array(c['hipsPos'][a:b]) * unit
    hp[:, 1] = HIPS_Y + (np.array(c['hipsPos'][a:b])[:, 1] - src['hipsRest']) * unit
    return {'q': L, 'hp': hp}
def n_of(c): return len(c['hp'])
def mirror(c):
    q = {}
    for k, v in c['q'].items():
        m = k.replace('left', 'TMP').replace('right', 'left').replace('TMP', 'right')
        q[m] = v * np.array([1, -1, -1, 1])
    hp = c['hp'].copy(); hp[:, 0] *= -1
    return {'q': q, 'hp': hp}
def turn(c, ang, about):
    """腰の回転と位置を、about（xz）を中心に y で ang 回す"""
    q = dict(c['q']); r = ry(ang)
    q['hips'] = (r * R.from_quat(q['hips'])).as_quat()
    hp = c['hp'].copy(); d = hp - about; d[:, 1] = 0
    hp = about + r.apply(d); hp[:, 1] = c['hp'][:, 1]
    return {'q': q, 'hp': hp}
def move(c, dxz):
    hp = c['hp'].copy(); hp[:, 0] += dxz[0]; hp[:, 2] += dxz[1]; return {'q': c['q'], 'hp': hp}
def hips_yaw(c): return yaw_of(R.from_quat(c['q']['hips']))
def concat_fade(a, b, k):
    """a の最後 k コマと b の最初 k コマを重ねてつなぐ"""
    na, nb = n_of(a), n_of(b); w = (1 - np.cos(np.linspace(0, np.pi, k))) / 2
    q = {}
    for bone in a['q']:
        qa = R.from_quat(a['q'][bone][na - k:]); qb = R.from_quat(b['q'][bone][:k])
        mid = R.from_quat([Slerp([0, 1], R.concatenate([qa[i], qb[i]]))(w[i]).as_quat() for i in range(k)])
        q[bone] = np.concatenate([a['q'][bone][:na - k], mid.as_quat(), b['q'][bone][k:]])
    hm = a['hp'][na - k:] * (1 - w)[:, None] + b['hp'][:k] * w[:, None]
    return {'q': q, 'hp': np.concatenate([a['hp'][:na - k], hm, b['hp'][k:]])}

full = clip_from(src, 0, src['frames'])
# 最初の向き（最初の 0.5 秒の腰の向き）を正面にし、腰の最初の位置を原点に
y0 = np.arctan2(np.sin(hips_yaw(full)[:15]).mean(), np.cos(hips_yaw(full)[:15]).mean())
main = turn(full, -y0, full['hp'][0])
main = move(main, -main['hp'][0, [0, 2]])
# ---- 2. 戻り：元の動きの、向きを変えて歩く所（左右を入れかえる）を、最後の向きからつなぐ
TA, TB = int(sys.argv[3]) if len(sys.argv) > 3 else 24, int(sys.argv[4]) if len(sys.argv) > 4 else 120
seg = mirror(clip_from(src, TA, TB))
ye = np.arctan2(np.sin(hips_yaw(main)[-10:]).mean(), np.cos(hips_yaw(main)[-10:]).mean())
ys = np.arctan2(np.sin(hips_yaw(seg)[:10]).mean(), np.cos(hips_yaw(seg)[:10]).mean())
seg = turn(seg, ye - ys, seg['hp'][0])
seg = move(seg, main['hp'][-1, [0, 2]] - seg['hp'][0, [0, 2]])
FADE = 12
clip = concat_fade(main, seg, FADE)
n = n_of(clip)
print('frames', n, 'end yaw(deg) %.1f' % np.degrees(hips_yaw(clip)[-1]), 'end pos', clip['hp'][-1].round(3), file=sys.stderr)
json.dump({'q': {k: v.tolist() for k, v in clip['q'].items()}, 'hp': clip['hp'].tolist(), 'fps': FPS, 'join': n_of(main) - FADE}, open(out_path, 'w'))
