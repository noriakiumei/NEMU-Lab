# つないだ動き（process.py の出力）を仕上げて、アプリ用のデータにする：
# ふるえ取り → 床についた足を探す → 位置のずれ直し → 立った形からの出入り → 足を床に固定（靴の裏を床に平らに）→ 腰と脚 → 腕と袖をコートの外へ
import os, sys, json, numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from fk import fk, SK
from scipy.spatial.transform import Rotation as R, Slerp
from scipy.ndimage import gaussian_filter1d, maximum_filter1d
HERE = os.path.dirname(os.path.abspath(__file__))
BODY = json.load(open(os.path.join(HERE, 'nemu-body.json')))
st = json.load(open(sys.argv[1])); out_path = sys.argv[2]
FPS = st['fps']; HIPS_Y = SK['hips'][1]
Q = {k: np.array(v) for k, v in st['q'].items()}; HP = np.array(st['hp']); n = len(HP)
BONES = list(Q.keys())
log = lambda *a: print(*a, file=sys.stderr)
def nrm(v): return v / np.linalg.norm(v, axis=-1, keepdims=True)
def smooth_q(a, s):
    a = a.copy()
    for i in range(1, len(a)):
        if np.dot(a[i], a[i - 1]) < 0: a[i] = -a[i]
    return nrm(gaussian_filter1d(a, s, axis=0, mode='nearest'))
def ease(t): t = np.clip(t, 0, 1); return t * t * (3 - 2 * t)
def wrap(a): return np.arctan2(np.sin(a), np.cos(a))
def ry(a): return R.from_rotvec(np.outer(np.atleast_1d(a), [0, 1., 0]))
def rot_between(a, b):
    """a の向きを b の向きへ、いちばん小さく回す回転"""
    a = a / np.linalg.norm(a); b = b / np.linalg.norm(b)
    ax = np.cross(a, b); sn = np.linalg.norm(ax)
    return R.from_rotvec(ax / sn * np.arctan2(sn, np.dot(a, b))) if sn > 1e-9 else R.identity()

# ---- 1. なめらかに（スマホの動画から作った動きの細かいふるえを取る）
SIG = 1.5
for k in BONES: Q[k] = smooth_q(Q[k], SIG if 'Foot' not in k else SIG * 1.3)
HP = gaussian_filter1d(HP, SIG, axis=0, mode='nearest')
HAND_KEEP = 0.35
for k in ('leftHand', 'rightHand'):
    q = R.from_quat(smooth_q(Q[k], 4.0))
    Q[k] = R.from_rotvec(q.as_rotvec() * HAND_KEEP).as_quat()

# ---- 2. 足が床についている区間を探す（位置のずれを直す前の、撮ったままの足で見る。直したあとだと、止まっている足が動いて見える）
ANKLE = SK['leftFoot'][1]  # 足の裏が床についているときの、足首の高さ
V_PLANT, H_PLANT, FLAT_K = 0.10, 0.03, 5
MERGE_D, MERGE_YAW = 0.04, np.radians(15)  # これより小さい踏みかえは、足を止めたままにする
MIN_SWING = 7
SWING_SIG, LIFT_MIN, LIFT_K, LIFT_MAX, CLEAR = 1.5, 0.018, 0.12, 0.05, 0.004  # 足を運ぶときの、かど取り・足を上げる高さ（m）
ENV = 0.02  # 足を運んでいる途中で、床すれすれまで下がらないようにする高さ（m）
TILT_KEEP = 0.7  # 足を運んでいるあいだの足首の傾きを、撮った動きのどれだけ残すか
L = {k: R.from_quat(v) for k, v in Q.items()}
W, P = fk(L, HP)
RUNS = {}; swing_speed = np.zeros(n)
for s in ('left', 'right'):
    a = P[f'{s}Foot']; Wf = W[f'{s}Foot']
    low = np.minimum(a[:, 1] - ANKLE, P[f'{s}Toes'][:, 1] - SK[f'{s}Toes'][1])
    v = gaussian_filter1d(np.r_[0, np.linalg.norm(np.diff(a[:, [0, 2]], axis=0), axis=1)] * FPS, 1)
    f = Wf.apply([0, 0, 1.]); yaw = np.unwrap(np.arctan2(f[:, 0], f[:, 2]))
    planted = (v < V_PLANT) & (low < H_PLANT)
    planted[:3] = True; planted[-3:] = True  # 撮った動きの最初と最後は、両足で立っている
    runs = []
    i = 0
    while i < n:
        if planted[i]:
            j = i
            while j < n and planted[j]: j += 1
            runs.append([i, j]); i = j
        else: i += 1
    runs = [r for r in runs if r[1] - r[0] >= 3]
    # 短いすきまや、ごく小さい踏みかえ（場所も向きもほとんど変わらない）は、足を止めたままにする
    med = lambda r: (np.median(a[r[0]:r[1], [0, 2]], axis=0), np.median(yaw[r[0]:r[1]]))
    merged = [runs[0]]; ref = med(runs[0])
    for r in runs[1:]:
        p1, y1 = med(r)
        gap = slice(merged[-1][1], r[0])
        near = np.linalg.norm(a[gap][:, [0, 2]] - ref[0], axis=1).max() < MERGE_D * 1.5 and low[gap].max() < H_PLANT
        if near and np.linalg.norm(p1 - ref[0]) < MERGE_D and abs(y1 - ref[1]) < MERGE_YAW: merged[-1][1] = r[1]
        else: merged.append(r); ref = (p1, y1)
    # 一歩は MIN_SWING コマより短くしない（足りないぶんは、前後の止まっている区間からもらう）
    for ra, rb in zip(merged[:-1], merged[1:]):
        lack = MIN_SWING - (rb[0] - ra[1])
        if lack > 0:
            back = min((lack + 1) // 2, ra[1] - ra[0] - 3); ra[1] -= back
            rb[0] += min(lack - back, rb[1] - rb[0] - 3)
    RUNS[s] = merged
    sw = np.ones(n, bool)
    for i, j in merged: sw[i:j] = False
    swing_speed += np.where(sw, v, 0)

# ---- 3. ずれ直し：最後に元の場所へ戻るよう、位置のずれ（xz）を、足を運んでいるコマに割りふる（止まっている足は動かさない）
wgt = gaussian_filter1d(swing_speed, 3)
cum = np.cumsum(wgt) / wgt.sum()
res = HP[-1, [0, 2]].copy()
HP[:, 0] -= res[0] * cum; HP[:, 2] -= res[1] * cum
log('位置のずれ %.3f m を、足を運んでいるコマに割りふった' % np.linalg.norm(res))

# ---- 4. 立った形（NEMU. の待機の形：腕を下ろした T ポーズ）からの出入り
REST = {k: np.array([0, 0, 0, 1.]) for k in BONES}
REST['leftUpperArm'] = R.from_euler('XYZ', [0, 0, -1.2]).as_quat(); REST['rightUpperArm'] = R.from_euler('XYZ', [0, 0, 1.2]).as_quat()
REST_HP = np.array([0, HIPS_Y, 0])
TIN, TOUT = int(0.9 * FPS), int(1.1 * FPS)
def blend_rest(qend, hpend, m, reverse):
    w = ease(np.arange(m) / (m - 1)); w = w[::-1] if reverse else w
    q = {k: Slerp([0, 1], R.from_quat([REST[k], qend[k]]))(w).as_quat() for k in BONES}
    return q, REST_HP[None] * (1 - w)[:, None] + hpend[None] * w[:, None]
qi, hi = blend_rest({k: Q[k][0] for k in BONES}, HP[0], TIN, False)
qo, ho = blend_rest({k: Q[k][-1] for k in BONES}, HP[-1], TOUT, True)
for k in BONES: Q[k] = np.concatenate([qi[k], Q[k], qo[k]])
HP = np.concatenate([hi, HP, ho]); n = len(HP)
C0, C1 = TIN, n - TOUT  # 撮った動きのコマは [C0, C1)
L = {k: R.from_quat(v) for k, v in Q.items()}
W, P = fk(L, HP)
restW, restP = fk({k: R.from_quat(REST[k][None]) for k in BONES}, REST_HP[None])

# ---- 5. 足：床についているあいだは場所と向きを止め、靴の裏を床に平らにつける
S = BODY['sole']
def corners(sg):
    """靴の裏の四すみ（足首から。T ポーズの向き）"""
    return np.array([[sg * x, S['down'], z] for x in (S['inner'], S['outer']) for z in (S['heel'], S['toe'])])
def floor_y(rot, sg):
    """靴の裏が床にもぐらない、いちばん低い足首の高さ"""
    return -rot.apply(corners(sg))[:, 1].min()
FOOT = {}; info = {}
for s in ('left', 'right'):
    Wf = W[f'{s}Foot']; f = Wf.apply([0, 0, 1.])
    info[s] = dict(a=P[f'{s}Foot'], Wf=Wf, yaw=np.unwrap(np.arctan2(f[:, 0], f[:, 2])), runs=[[i + C0, j + C0] for i, j in RUNS[s]])
def run_pose(s, i, j):
    d = info[s]; c = np.median(d['a'][i:j, [0, 2]], axis=0)
    y = d['yaw'][i:j]
    yw = np.full(j - i, np.median(y)) if np.ptp(y) < np.radians(20) else gaussian_filter1d(y, 5, mode='nearest')
    return np.array([c[0], ANKLE, c[1]]), yw
for s, sg in (('left', 1), ('right', -1)):
    d = info[s]; a, Wf, yaw, runs = d['a'], d['Wf'], d['yaw'], d['runs']
    pos = a.copy(); rot = [None] * n; state = np.zeros(n, int)  # 1 = 床についている
    poses = [run_pose(s, i, j) for i, j in runs]
    for (i, j), (c, yw) in zip(runs, poses):
        pos[i:j] = c
        for t in range(i, j): rot[t] = ry(yw[t - i])[0]
        state[i:j] = 1
    # 足を運んでいるあいだ：撮った動きの足どりを、前後の止まった場所・向きにつながるようにずらす。
    # 床を離れる・つく前後は、靴の裏を床と平行に近づけ、床にもぐらない高さにする
    for (ra, pa), (rb, pb) in zip(zip(runs[:-1], poses[:-1]), zip(runs[1:], poses[1:])):
        j, i2 = ra[1], rb[0]; m = i2 - j
        off0 = pa[0] - a[j - 1]; off1 = pb[0] - a[i2]
        d0 = wrap(pa[1][-1] - yaw[j - 1]); d1 = wrap(pb[1][0] - yaw[i2])
        u = ease((np.arange(j, i2) - (j - 1)) / (m + 1))
        seg = a[j:i2] + off0 * (1 - u)[:, None] + off1 * u[:, None]
        # 足どりのかどを取る（両はしは、止まった場所につながったまま）
        ext = np.concatenate([np.repeat(pa[0][None], 6, 0), seg, np.repeat(pb[0][None], 6, 0)])
        seg = gaussian_filter1d(ext, SWING_SIG, axis=0, mode='nearest')[6:-6]
        # 小さい一歩でも、すり足に見えないよう、足を少し上げる
        far = np.linalg.norm((pb[0] - pa[0])[[0, 2]])
        want = min(LIFT_MAX, LIFT_MIN + LIFT_K * far)
        ul = (np.arange(m) + 1) / (m + 1)
        seg[:, 1] += max(0.0, want - (seg[:, 1].max() - ANKLE)) * np.sin(np.pi * ul) ** 2
        env = ANKLE + min(ENV, want) * ease(np.minimum(np.arange(m) + 1, m - np.arange(m)) / min(7, (m + 1) / 2))
        seg[:, 1] = np.where(seg[:, 1] > env + 0.02, seg[:, 1], 0.5 * (seg[:, 1] + env + np.sqrt((seg[:, 1] - env) ** 2 + 0.004 ** 2)) - 0.002 * (1 - (env - ANKLE) / max(env.max() - ANKLE, 1e-6)))
        for t in range(j, i2):
            k = t - j
            r = ry(d0 * (1 - u[k]) + d1 * u[k])[0] * Wf[t]
            fw = r.apply([0, 0, 1.]); flat = ry(np.arctan2(fw[0], fw[2]))[0]
            r = Slerp([0, 1], R.concatenate([flat, r]))(TILT_KEEP)  # 足首の傾きは、撮った動きより控えめに
            wf = float(ease(max(1 - (t - (j - 1)) / FLAT_K, 1 - (i2 - t) / FLAT_K, 0)))
            rot[t] = Slerp([0, 1], R.concatenate([r, flat]))(wf) if wf > 0 else r
            pos[t] = seg[k]; pos[t, 1] = max(pos[t, 1], floor_y(rot[t], sg) + CLEAR * (1 - wf))
    FOOT[s] = dict(pos=pos, rot=rot, state=state, first=poses[0], last=poses[-1], runs=runs)
for s in ('left', 'right'):
    F = FOOT[s]; r = F['runs']
    for (i0, j0), (i1, j1) in zip(r[:-1], r[1:]):
        seg = F['pos'][j0:i1]
        log(s, '一歩：%.2f〜%.2f 秒、運んだ長さ %.3f m、上げた高さ %.3f m、向きの変化 %.0f 度' % (j0 / FPS, i1 / FPS, np.linalg.norm((F['pos'][i1] - F['pos'][j0 - 1])[[0, 2]]), seg[:, 1].max() - ANKLE, np.degrees(wrap(info[s]['yaw'][i1] - info[s]['yaw'][j0 - 1]))))
# 出入り：立った場所と、撮った動きの最初・最後の場所のあいだを、1 歩ずつ運ぶ（遠いほうの足から）
def step(s, sg, f0, f1, p0, y0, p1, y1):
    """f0〜f1 のコマで、足を p0（向き y0）から p1（向き y1）へ 1 歩で運ぶ"""
    F = FOOT[s]; far = np.linalg.norm((p1 - p0)[[0, 2]])
    for t in range(f0, f1):
        u = float(ease((t - f0 + 1) / (f1 - f0 + 1)))
        F['pos'][t] = p0 * (1 - u) + p1 * u
        if far > 0.02: F['pos'][t, 1] += np.sin(np.pi * u) * min(0.045, 0.25 * far)
        F['rot'][t] = ry(y0 + wrap(y1 - y0) * u)[0]
def travel(s, clip_pose):
    return np.linalg.norm(clip_pose[0][[0, 2]] - restP[f'{s}Foot'][0][[0, 2]])
for which in ('in', 'out'):
    sides = sorted((('left', 1), ('right', -1)), key=lambda x: -travel(x[0], FOOT[x[0]]['first' if which == 'in' else 'last']))
    for k, (s, sg) in enumerate(sides):
        F = FOOT[s]; home = restP[f'{s}Foot'][0].copy(); home[1] = ANKLE
        lo, hi = (0.10, 0.55) if k == 0 else (0.45, 0.90)
        if which == 'in':
            f0, f1 = int(round(lo * TIN)), int(round(hi * TIN)); c, yw = F['first']
            F['pos'][:f0] = home; F['pos'][f1:C0] = c
            for t in range(0, f0): F['rot'][t] = R.identity()
            for t in range(f1, C0): F['rot'][t] = ry(yw[0])[0]
            step(s, sg, f0, f1, home, 0.0, c, yw[0])
        else:
            f0, f1 = C1 + int(round((1 - hi) * TOUT)), C1 + int(round((1 - lo) * TOUT)); c, yw = F['last']
            F['pos'][C1:f0] = c; F['pos'][f1:] = home
            for t in range(C1, f0): F['rot'][t] = ry(yw[-1])[0]
            for t in range(f1, n): F['rot'][t] = R.identity()
            step(s, sg, f0, f1, c, yw[-1], home, 0.0)
        if which == 'in': F['state'][:C0] = 1
        else: F['state'][C1:] = 1
        F['state'][f0:f1] = 0
# ---- 6. 腰を、床についている足に合わせて動かす（足を止めたぶんを、ひざではなく腰で受ける。脚の形は撮った動きのまま残る）
# そのあと、まだ脚が届かないコマは、腰を下げる
STANCE_K, STANCE_SIG = 8, 3.0
acc = np.zeros((n, 3)); wsum = np.zeros(n)
for s in ('left', 'right'):
    stt = FOOT[s]['state']; w = np.zeros(n); i = 0
    while i < n:
        if stt[i] == 1:
            j = i
            while j < n and stt[j] == 1: j += 1
            t = np.arange(i, j); w[i:j] = ease(np.minimum(t - i + 1 if i > 0 else STANCE_K, j - t if j < n else STANCE_K) / STANCE_K)
            i = j
        else: i += 1
    acc += w[:, None] * (FOOT[s]['pos'] - P[f'{s}Foot']); wsum += w
ok = wsum > 0.05
follow = np.stack([np.interp(np.arange(n), np.flatnonzero(ok), (acc[ok] / wsum[ok, None])[:, k]) for k in range(3)], 1)
follow = gaussian_filter1d(follow, STANCE_SIG, axis=0, mode='nearest')
follow *= (ease(np.arange(n) / 8) * ease((n - 1 - np.arange(n)) / 8))[:, None]  # 最初と最後は、立った形のまま
log('腰を足に合わせて動かした量 max %.3f m（上下 %.3f 〜 %.3f）' % (np.linalg.norm(follow, axis=1).max(), follow[:, 1].min(), follow[:, 1].max()))
HP += follow
W, P = fk(L, HP)
LEGMAX = (np.linalg.norm(SK['leftLowerLeg'] - SK['leftUpperLeg']) + np.linalg.norm(SK['leftFoot'] - SK['leftLowerLeg'])) * 0.99
need = np.zeros(n)
for s in ('left', 'right'):
    hj = P[f'{s}UpperLeg']; T = FOOT[s]['pos']
    h = np.linalg.norm((hj - T)[:, [0, 2]], axis=1); v = hj[:, 1] - T[:, 1]
    if (h > LEGMAX).any(): log('!! 足が横に届かないコマがある', s, int((h > LEGMAX).sum()))
    need = np.maximum(need, v - np.sqrt(np.maximum(LEGMAX ** 2 - h ** 2, 1e-6)))
need = np.maximum(need, 0)
drop = gaussian_filter1d(maximum_filter1d(need, 9), 2.5)
drop = np.maximum(drop, need)
drop = gaussian_filter1d(drop, 1.0)
drop *= ease(np.arange(n) / 8) * ease((n - 1 - np.arange(n)) / 8)  # 最初と最後は、立った形のまま
log('腰を下げる量 max %.3f m、下げたコマ %d' % (drop.max(), int((drop > 1e-3).sum())))
HP[:, 1] -= drop
Wn, Pn = fk(L, HP)
# ---- 7. 脚：2 本の骨の IK で足首を行き先へ。足は決めた向きに
newq = {k: Q[k].copy() for k in BONES}
for s in ('left', 'right'):
    U, K, F = f'{s}UpperLeg', f'{s}LowerLeg', f'{s}Foot'
    l1 = np.linalg.norm(SK[K] - SK[U]); l2 = np.linalg.norm(SK[F] - SK[K])
    tg = FOOT[s]['pos']
    for i in range(n):
        a = Pn[U][i]; k = Pn[K][i]; f = Pn[F][i]; T = tg[i]
        Wt = Wn[U][i]; Wk = Wn[K][i]
        d = min(np.linalg.norm(T - a), (l1 + l2) * 0.9995)
        u1 = (k - a) / l1; u2 = (f - k) / l2
        # ひざを曲げる軸：すねの骨の x 軸（プラスに回すと後ろへ曲がる）。撮った動きのひざがほぼ伸びている・逆に反っているコマでも、
        # ひざが横や前へ折れないよう、いまの曲がり（u1×u2）は、はっきり曲がっているときだけ混ぜる
        anat = Wk.apply([1., 0, 0]); c = np.cross(u1, u2); cn = np.linalg.norm(c)
        w = float(ease((cn - 0.10) / 0.25)) if np.dot(c, anat) > 0 else 0.0
        hinge = anat * (1 - w) + (c / cn if cn > 1e-9 else anat) * w
        hinge = hinge / np.linalg.norm(hinge)
        # 足首までの長さが d になる角度を、二分法で探す（曲げるほど短くなる）
        dist = lambda ph: np.linalg.norm(k + R.from_rotvec(hinge * ph).apply(f - k) - a) - d
        cur = np.arctan2(np.dot(c, hinge), np.dot(u1, u2))
        lo, hi = -cur, 2.7 - cur
        if dist(lo) <= 0: ph = lo
        else:
            for _ in range(28):
                mid = (lo + hi) / 2
                if dist(mid) > 0: lo = mid
                else: hi = mid
            ph = (lo + hi) / 2
        rk = R.from_rotvec(hinge * ph)
        Wk2 = rk * Wk
        f2 = k + rk.apply(f - k)
        rs = rot_between(f2 - a, T - a)
        Wt3 = rs * Wt; Wk3 = rs * Wk2
        newq[U][i] = (Wn['hips'][i].inv() * Wt3).as_quat()
        newq[K][i] = (Wt3.inv() * Wk3).as_quat()
        newq[F][i] = (Wk3.inv() * FOOT[s]['rot'][i]).as_quat()

# ---- 8. 腕：手・袖・ひじが体（コート）の中に入らないよう、手首を体の外側へ出して、腕を解き直す
# 体の断面（nemu-body.json）からの深さを測り、腕を下ろして立った形（NEMU. のふだんの形）での深さまでは許す
def make_profile(p):
    sl = []
    for h in p['hulls']:
        if not h: sl.append(None); continue
        v = np.array(h); e = np.roll(v, -1, axis=0) - v
        nor = nrm(np.stack([e[:, 1], -e[:, 0]], 1))  # 反時計回りの凸包の、外向きの法線
        sl.append((v, nor))
    return p['y0'], p['dy'], sl
PROF = {'lower': make_profile(BODY['lower']), 'upper': make_profile(BODY['upper'])}
def sdist(prof, p):
    """断面からの距離（中はマイナス）。p は、その骨から見た位置"""
    y0, dy, sl = prof
    k = int(np.floor((p[1] - y0) / dy))
    if k < 0 or k >= len(sl) or sl[k] is None: return 1.0
    v, nor = sl[k]
    return float(((np.array([p[0], p[2]]) - v) * nor).sum(1).max())
# 腕の見る場所：ひじ・前腕の真ん中・手首（袖口）・手。太さは袖の半径
ARM_R = {'elbow': 0.045, 'fore': 0.05, 'wrist': 0.06, 'hand': 0.03}
def arm_points(Sh, E, Wr):
    d = (Wr - E) / np.linalg.norm(Wr - E)
    return {'elbow': E, 'fore': (E + Wr) / 2, 'wrist': Wr, 'hand': Wr + d * 0.05}
def depth(pts, Wh, Ph, Wc, Pc):
    """各点が体に入っている深さ（袖の半径ぶんも入れる。入っていなければマイナス）"""
    out = {}
    for name, p in pts.items():
        lo = sdist(PROF['lower'], Wh.inv().apply(p - Ph)); up = sdist(PROF['upper'], Wc.inv().apply(p - Pc))
        out[name] = ARM_R[name] - min(lo, up)
    return out
def soft_reach(d, d0, full):
    """撮った動きの腕の伸び d0 より先へは、届く長さをなめらかに頭打ちにする（伸びきったところで、ひじがカクッと動かないように）"""
    cap = full * 0.999; d0 = min(d0, cap)
    if d <= d0 or cap - d0 < 1e-6: return min(d, cap)
    return d0 + (cap - d0) * (1 - np.exp(-(d - d0) / (cap - d0)))
def solve_arm(Sh, E, Wr, T, hint, l1, l2):
    """肩 Sh から手首を T へ。ひじは hint の向きに。新しいひじと手首の位置を返す"""
    d = T - Sh; dist = np.linalg.norm(d); u = d / dist
    dist = soft_reach(dist, np.linalg.norm(Wr - Sh), l1 + l2)
    a = (l1 * l1 - l2 * l2 + dist * dist) / (2 * dist); h = np.sqrt(max(l1 * l1 - a * a, 0))
    p = (hint - Sh) - np.dot(hint - Sh, u) * u
    if np.linalg.norm(p) < 1e-6: p = (E - Sh) - np.dot(E - Sh, u) * u
    p = p / np.linalg.norm(p)
    return Sh + a * u + h * p, Sh + dist * u
qa = {k: R.from_quat(v) for k, v in newq.items()}
Wa, Pa = fk(qa, HP)
STEP, MAXPUSH = 0.005, 0.30
# 手首を外へ出すとき、ひじを外へ出す割合（1 だと、ひじが張って腕が広がって見える）
HINT = 0.1
for s, sg in (('left', 1), ('right', -1)):
    U, Lo, Hd = f'{s}UpperArm', f'{s}LowerArm', f'{s}Hand'
    l1 = np.linalg.norm(SK[Lo] - SK[U]); l2 = np.linalg.norm(SK[Hd] - SK[Lo])
    rp = arm_points(restP[U][0], restP[Lo][0], restP[Hd][0])
    allow = depth(rp, restW['hips'][0], restP['hips'][0], restW['chest'][0], restP['chest'][0])
    allow = {k: max(v, 0) + 0.004 for k, v in allow.items()}
    # 手首は、腰のポーチの横まで下げない（ふだんの立ち姿の手首の高さまで。ポーチの横では、腕を大きく開かないと袖が入る）
    YMIN = (restP[Hd][0] - restP['hips'][0])[1] - 0.012
    over = lambda Sh, E, Wr, i: max(v - allow[k] for k, v in depth(arm_points(Sh, E, Wr), Wa['hips'][i], Pa['hips'][i], Wa['chest'][i], Pa['chest'][i]).items())
    def find(i, Sh, E, Wr, T0, H0, side):
        """T0 から体の外側へ、入らなくなるまで手首を出す。出した量を返す"""
        for delta in np.arange(0, MAXPUSH, STEP):
            E2, W2 = solve_arm(Sh, E, Wr, T0 + side * delta, H0 + side * delta * HINT, l1, l2)
            if over(Sh, E2, W2, i) <= 0: break
        return delta
    # 1 回目：コマごとに、手首の行き先とひじの向きを決める（腰から見た位置で持つ）
    tl = np.zeros((n, 3)); hl = np.zeros((n, 3)); worst = np.zeros(n)
    for i in range(n):
        Sh, E, Wr = Pa[U][i], Pa[Lo][i], Pa[Hd][i]
        Wh, Ph = Wa['hips'][i], Pa['hips'][i]
        side = Wh.apply([sg, 0, 0]); up = Wh.apply([0, 1., 0])
        worst[i] = over(Sh, E, Wr, i)
        T0, H0 = Wr, E
        if worst[i] > 0:
            w = Wh.inv().apply(Wr - Ph)
            near = float(ease((0.28 - sg * w[0]) / 0.08))  # 体のそばにあるときだけ
            lift = max(0.0, YMIN - w[1]) * near
            T0 = Wr + up * lift; H0 = E + up * lift * 0.5
            d = find(i, Sh, E, Wr, T0, H0, side)
            T0 = T0 + side * d; H0 = H0 + side * d * HINT
        tl[i] = Wh.inv().apply(T0 - Ph); hl[i] = Wh.inv().apply(H0 - Ph)
    # 行き先をなめらかにしてから、2 回目：まだ入るコマだけ、少し足す
    tl = gaussian_filter1d(tl, 2.5, axis=0, mode='nearest'); hl = gaussian_filter1d(hl, 2.5, axis=0, mode='nearest')
    extra = np.zeros(n)
    for i in range(n):
        Sh, E, Wr = Pa[U][i], Pa[Lo][i], Pa[Hd][i]
        Wh, Ph = Wa['hips'][i], Pa['hips'][i]
        extra[i] = find(i, Sh, E, Wr, Ph + Wh.apply(tl[i]), Ph + Wh.apply(hl[i]), Wh.apply([sg, 0, 0]))
    extra = gaussian_filter1d(np.maximum(gaussian_filter1d(maximum_filter1d(extra, 7), 2.0), extra), 1.0)
    left_over = np.zeros(n); moved = np.zeros(n)
    for i in range(n):
        Sh, E, Wr = Pa[U][i], Pa[Lo][i], Pa[Hd][i]
        Wh, Ph = Wa['hips'][i], Pa['hips'][i]; side = Wh.apply([sg, 0, 0])
        E2, W2 = solve_arm(Sh, E, Wr, Ph + Wh.apply(tl[i]) + side * extra[i], Ph + Wh.apply(hl[i]) + side * extra[i] * HINT, l1, l2)
        r1 = rot_between(E - Sh, E2 - Sh)
        Wu = r1 * Wa[U][i]
        r2 = rot_between(r1.apply(Wr - E), W2 - E2)
        Wl = r2 * r1 * Wa[Lo][i]
        newq[U][i] = (Wa[f'{s}Shoulder'][i].inv() * Wu).as_quat()
        newq[Lo][i] = (Wu.inv() * Wl).as_quat()
        left_over[i] = over(Sh, E2, W2, i); moved[i] = np.linalg.norm(W2 - Wr)
    log(s, '腕：体に入っていたコマ %d（いちばん深いところ %.3f m）→ 手首を動かした量 平均 %.3f、最大 %.3f m。直したあと、いちばん深いところ %.3f m'
        % (int((worst > 0).sum()), worst.max(), moved.mean(), moved.max(), left_over.max()))

# ---- 9. 確かめる
q2 = {k: R.from_quat(v) for k, v in newq.items()}
W2, P2 = fk(q2, HP)
for s, sg in (('left', 1), ('right', -1)):
    a = P2[f'{s}Foot']; F = FOOT[s]; pl = F['state'] == 1
    err = np.linalg.norm(a - F['pos'], axis=1)
    lowest = np.array([a[i, 1] + W2[f'{s}Foot'][i].apply(corners(sg))[:, 1].min() for i in range(n)])
    tilt = np.array([np.degrees(np.arccos(np.clip(W2[f'{s}Foot'][i].apply([0, 1., 0])[1], -1, 1))) for i in range(n)])
    v = np.linalg.norm(np.diff(a[:, [0, 2]], axis=0), axis=1) * FPS
    both = pl[:-1] & pl[1:]
    log(s, '足：行き先とのずれ max %.4f m、靴の裏のいちばん低いところ min %.4f / 床についたコマでは max %.4f m、床についたコマの靴の傾き max %.2f 度、すべり 平均 %.4f max %.3f m/s、止まる回数 %d'
        % (err.max(), lowest.min(), lowest[pl].max(), tilt[pl].max(), v[both].mean(), v[both].max(), len(F['runs'])))
ORDER_OUT = ['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']
out = {'fps': FPS, 'frames': n, 'bones': ORDER_OUT,
       'hips': np.round((HP - REST_HP) / HIPS_Y, 4).tolist(),
       'rotations': [[np.round(newq[b][i], 4).tolist() for b in ORDER_OUT] for i in range(n)]}
json.dump(out, open(out_path, 'w'), separators=(',', ':'))
log('frames', n, 'seconds %.2f' % (n / FPS))
