# 骨格・足の支え・重心から、キャラの体つきに合わせた歩き 1 周期（2 歩）を作る。体つきは VRM のファイル名で選ぶ（BODIES）。
#   python3 tools/body-walk/build.py app/public/models/nemu.vrm app/src/characters/clips/body-walk.json
#   python3 tools/body-walk/build.py app/public/models/nelka.vrm app/src/characters/clips/body-walk-nelka.json
# 決め方の順番（README.md）：足の裏のどこを床に残すか → 骨盤 → 両脚（逆運動学）→ 上半身と腕 → 重心が支える足に乗るまで骨盤を直す
import json, struct, sys
from pathlib import Path
import numpy as np
from scipy.optimize import linprog
from scipy.interpolate import CubicSpline, PchipInterpolator
from scipy.spatial.transform import Rotation as R

G = 9.81
N = 96  # 1 周期のコマ数。u = 0 で左のかかと、u = 0.5 で右のかかとが着く
SPEED = 300 / 220  # ふだんの歩く速さ（メートル/秒）
STEP = 0.52  # 1 歩の長さ（メートル）
# 支えている脚の、ひざをいちばん伸ばすときの角度（度）。床についている割合ごとに決める。人の歩きと同じく、着くときと片足で立つ真ん中でほぼ伸ばし、
# 着いた直後だけ体重を受けて少し曲げる。0 まで伸ばすと、伸びきる前後でひざの角度が急に変わる
KNEE = ([0, .11, .30, .50, .62, 1], [16, 18, 13, 13, 16, 16])
PUSH = 0.35  # 骨盤を上下させる加速度の上限（重力との比）
LAND_SPEED = 0.5  # 置く直前の足の速さを、床に対して止まる速さへ、どれだけ近づけておくか（1 で止まっている）
ROUND = 3.0  # 足の通り道の角を丸める幅（コマ）
STANCE = 0.62  # 足が床についている割合
MID = 0.262  # 足首が体の真下を通るところ
WIDTH = 0.060  # 体の真ん中から足首まで（靴どうしが当たらない幅）
SWING_OUT = 0.006
TOE_OUT = np.radians(5)
# キャラごとの体つき。scale：アプリは背の高さをそろえて使う（vrm.ts の scaleVrm）。sole：アプリが測った靴の形（vrm.ts の measureSole）
BODIES = {
    'nemu': dict(scale=1.28760, sole={'toe': 0.16255, 'heel': 0.08906, 'ankle': 0.12849}),
    'nelka': dict(scale=0.92821, sole={'toe': 0.15653, 'heel': 0.09840, 'ankle': 0.07890}),
}
BODY = BODIES[Path(sys.argv[1]).stem]
SOLE = BODY['sole']
X, Y, Z = np.eye(3)
u = np.arange(N) / N
W2 = 2 * np.pi
deg = np.radians


def load_rest(path):
    raw = open(path, 'rb').read()
    n = struct.unpack('<I', raw[12:16])[0]
    g = json.loads(raw[20:20 + n])
    parent = {c: i for i, x in enumerate(g['nodes']) for c in x.get('children', [])}
    def world(i):
        x = g['nodes'][i]
        t, r, s = np.array(x.get('translation', [0, 0, 0.])), R.from_quat(x.get('rotation', [0, 0, 0, 1])), np.array(x.get('scale', [1, 1, 1.]))
        if i not in parent: return t, r, s
        pt, pr, ps = world(parent[i])
        return pt + pr.apply(t * ps), pr * r, ps * s
    return {k: world(b['node'])[0] for k, b in g['extensions']['VRMC_vrm']['humanoid']['humanBones'].items()}


rest = load_rest(sys.argv[1])
rest = {k: v * BODY['scale'] for k, v in rest.items()}
off = lambda a, b: rest[b] - rest[a]
leg = np.linalg.norm(off('leftUpperLeg', 'leftLowerLeg')) + np.linalg.norm(off('leftLowerLeg', 'leftFoot'))
T = 2 * STEP / SPEED
omega = W2 / T


def spline(keys, vals, x=u):
    """周期のなめらかな曲線"""
    k = np.append(keys, keys[0] + 1); v = np.append(vals, vals[0])
    return CubicSpline(k, v, bc_type='periodic')((x - k[0]) % 1 + k[0])


def smooth(x):
    x = np.clip(x, 0, 1); return x ** 3 * (10 - 15 * x + 6 * x * x)


# ---- 足：かかと → 足の裏 → つま先の付け根の順に、床に残す点を移す ----
BALL_Z, BALL_Y = off('leftFoot', 'leftToes')[2], rest['leftToes'][1]
STRIKE, TOE_OFF, FLAT, RISE = deg(14), deg(56), 0.15, 0.31


def stance(p):
    """支えているあいだの、足首（進む向き・高さ）、足の傾き、つま先の曲げ。足の裏全体がついているときの足首を 0 とする"""
    p = np.asarray(p, float)
    pitch = -STRIKE * (1 - smooth(p / FLAT)) + TOE_OFF * np.clip((p - RISE) / (STANCE - RISE), 0, 2) ** 1.7
    c, s = np.cos(pitch), np.sin(pitch)
    # つま先が下がる向き（+）の回転：前 (z) は z cos + y sin、上 (y) は y cos - z sin
    heel = np.array([-(-SOLE['heel'] * c - SOLE['ankle'] * s) - SOLE['heel'], -(-SOLE['ankle'] * c + SOLE['heel'] * s)])
    by = BALL_Y - SOLE['ankle']
    ball = np.array([BALL_Z - (BALL_Z * c + by * s), BALL_Y - (by * c - BALL_Z * s)])
    z, y = np.where(pitch < 0, heel, ball)
    return z, y, pitch, np.maximum(0, pitch)


def foot_path():
    e = 1e-4
    a, b = STANCE, 1.0
    vz = SPEED * T  # 周期 1 あたりに体が進む長さ
    zf = lambda p: vz * (MID - p)  # 体から見た、床の点の場所
    def ends(p, d):
        f = lambda q: np.array([stance(q)[0] + zf(q), stance(q)[1], stance(q)[2]])
        return f(p), (f(p + e) - f(p - e)) / (2 * e) * 1.0
    P0, V0 = ends(a, -1)
    q1 = lambda q: np.array([stance(q)[0] + zf(q), stance(q)[1], stance(q)[2]])
    P1, V1 = q1(0.0), (q1(e) - q1(0)) / e
    z = np.empty(N); y = np.empty(N); pitch = np.empty(N); toe = np.empty(N)
    on = u <= STANCE
    sz, sy, sp, st = stance(u[on]); z[on], y[on], pitch[on], toe[on] = sz + zf(u[on]), sy, sp, st
    s = (u[~on] - a) / (b - a); L = b - a
    h = [2 * s**3 - 3 * s**2 + 1, s**3 - 2 * s**2 + s, -2 * s**3 + 3 * s**2, s**3 - s**2]
    herm = lambda i, v0, v1: h[0] * P0[i] + h[1] * L * v0 + h[2] * P1[i] + h[3] * L * v1
    z[~on] = herm(0, V0[0], V1[0] * LAND_SPEED)
    # 傾き：蹴ったあと少し残ってから戻り、置く前につま先が上がる
    k = CubicSpline([0, .22, .50, .78, 1], [P0[2], deg(58), deg(12), deg(-14), P1[2]], bc_type=((1, V0[2] * L), (1, 0)))
    pitch[~on] = k(s)
    # つま先は、床をはなれたらすぐ戻る
    toe[~on] = P0[2] * (1 - smooth(s / .45))
    # 高さ：靴の裏のいちばん低い点が、体の下を通るとき床から CLEAR 上がるように決める
    clear = 0.022 * np.sin(np.pi * s) ** 1.2 + 0.012 * np.exp(-((s - .3) / .16) ** 2) * smooth(s / .15)
    lowest = low(pitch[~on], toe[~on])
    y[~on] = clear - lowest
    # 床をはなれる・着くところの角を丸める。足の裏全体で立っているあいだは変えない
    near = smooth((u - .42) / .16) * (u < .8) + (u >= .8) + (1 - smooth((u - .04) / .1)) * (u < .3)
    return tuple(a + (rounded(a) - a) * near for a in (z, y, pitch, toe))


def rounded(a):
    """周期の曲線を、ROUND コマの幅でならす"""
    d = np.minimum(np.arange(N), N - np.arange(N)); w = np.exp(-.5 * (d / ROUND) ** 2)
    return np.fft.irfft(np.fft.rfft(a) * np.fft.rfft(w / w.sum()), N)


def low(pitch, toe):
    """足首を高さ 0 に置いたときの、靴の裏のいちばん低い点"""
    c, s = np.cos(pitch), np.sin(pitch)
    pt = lambda z, y: y * c - z * s
    by = BALL_Y - SOLE['ankle']
    heel, ball = pt(-SOLE['heel'], -SOLE['ankle']), pt(BALL_Z, -SOLE['ankle'])
    d = pitch - toe  # つま先の骨の、床に対する傾き
    jy = pt(BALL_Z, by)
    tip = jy - BALL_Y * np.cos(d) - (SOLE['toe'] - BALL_Z) * np.sin(d)
    under = jy - BALL_Y * np.cos(d)
    # いちばん低い点が入れかわるところで折れないよう、なめらかな最小値にする
    soft = .004
    return -soft * np.log(np.sum(np.exp(-np.stack([heel, np.minimum(ball, under), tip, under]) / soft), 0))


fz, fy, fpitch, ftoe = foot_path()
roll = lambda a: np.roll(a, N // 2)  # 右足は半周期おくれ
swing = np.where(u > STANCE, np.sin(np.pi * (u - STANCE) / (1 - STANCE)) ** 2, 0)
feet = {
    'left': dict(p=np.stack([WIDTH + SWING_OUT * swing, fy, fz], 1), pitch=fpitch, toe=ftoe, sg=1),
    'right': dict(p=np.stack([-(WIDTH + SWING_OUT * roll(swing)), roll(fy), roll(fz)], 1), pitch=roll(fpitch), toe=roll(ftoe), sg=-1),
}
cos = lambda phase, k=1: np.cos(W2 * k * (u - phase))
eul = lambda x, y, z: R.from_euler('XYZ', np.stack(np.broadcast_arrays(x * np.ones(N), y, z), 1))


def style():
    """骨盤・上半身・腕の、世界から見た向き。振り子のように、脚と逆へ動かす"""
    q = {}
    q['hips'] = eul(deg(4), -deg(6) * cos(0.02), deg(3.2) * cos(0.14))
    q['spine'] = eul(deg(6), -deg(1.5) * cos(0.03), deg(1.0) * cos(0.14))
    q['chest'] = eul(deg(7.5) + deg(.8) * cos(.06, 2), deg(5) * cos(0.04), -deg(1.6) * cos(0.15))
    q['neck'] = eul(deg(5), deg(2) * cos(0.05), -deg(.6) * cos(0.15))
    q['head'] = eul(deg(2) + deg(.9) * cos(.10, 2), deg(.6) * cos(0.06), deg(.8) * cos(0.2))
    local = {}
    for side, sg, ph in (('left', 1, .5), ('right', -1, 0.)):
        fwd = cos(ph + .03)  # 反対の足が着くころ、いちばん前
        local[side + 'Shoulder'] = eul(0, sg * deg(-1) - sg * deg(4) * fwd, sg * -deg(1.5))
        # 下ろした腕（z）を、前後（x）に振る
        local[side + 'UpperArm'] = eul(-(deg(-2) + deg(17) * fwd), -sg * deg(16), -sg * (1.2 + deg(4)))
        lag = cos(ph + .08)
        local[side + 'LowerArm'] = eul(0, -sg * (deg(21) + deg(11) * lag), 0)
        local[side + 'Hand'] = eul(0, -sg * (deg(5) + deg(5) * cos(ph + .16)), -sg * deg(4))
    return q, local


CHAIN = ['hips', 'spine', 'chest', 'neck', 'head']


def hinge(d, axis):
    axis = axis - (axis * d).sum(-1, keepdims=True) * d
    axis /= np.linalg.norm(axis, axis=-1, keepdims=True)
    return np.stack([d, axis, np.cross(d, axis)], -1)


def solve(hip):
    """hip：骨盤（hips の骨）の場所。骨の世界の向き・場所、ひざの曲がり、足りない脚の長さを返す"""
    q, local = style()
    P = {'hips': hip}
    for a, b in zip(CHAIN, CHAIN[1:]):
        P[b] = P[a] + q[a].apply(off(a, b))
    knees, gap = {}, {}
    for side, f in feet.items():
        sg = f['sg']
        S, U, L, H = (side + n for n in ('Shoulder', 'UpperArm', 'LowerArm', 'Hand'))
        P[S] = P['chest'] + q['chest'].apply(off('chest', S))
        for a, b in ((S, U), (U, L), (L, H)):
            q[a] = q['chest' if a == S else S if a == U else U] * local[a]
            P[b] = P[a] + q[a].apply(off(a, b))
        q[H] = q[L] * local[H]
        U, L, F = (side + n for n in ('UpperLeg', 'LowerLeg', 'Foot'))
        P[U] = hip + q['hips'].apply(off('hips', U))
        a, b = off(U, L), off(L, F)
        la, lb = np.linalg.norm(a), np.linalg.norm(b)
        d = f['p'] - P[U]; dist = np.linalg.norm(d, axis=1)
        gap[side] = dist - (la + lb)
        D = np.minimum(dist, la + lb - 1e-5)[:, None]; e = d / dist[:, None]
        toeout = R.from_euler('y', sg * TOE_OUT)
        # ひざは、つま先の向きと骨盤の向きのあいだへ曲がる
        ahead = toeout.apply(Z)[None] * .6 + q['hips'].apply(Z) * .4
        pole = ahead - (ahead * e).sum(1, keepdims=True) * e; pole /= np.linalg.norm(pole, axis=1, keepdims=True)
        al = (la**2 - lb**2 + D**2) / (2 * D)
        K = P[U] + e * al + pole * np.sqrt(np.maximum(0, la**2 - al**2))
        axis = np.cross(pole, e) * -1  # 前へ曲がるひざの軸（体の左向き）
        if (axis[0] @ X) < 0: axis = -axis
        P[L], P[F] = K, P[U] + e * D
        for bone, v, w in ((U, a / la, (K - P[U]) / la), (L, b / lb, (P[F] - K) / lb)):
            q[bone] = R.from_matrix(hinge(w, axis) @ hinge(v[None], X[None])[0].T)
        q[F] = toeout * eul(f['pitch'], 0, 0)
        q[side + 'Toes'] = toeout * eul(f['pitch'] - f['toe'], 0, 0)
        P[side + 'Toes'] = P[F] + q[F].apply(off(F, side + 'Toes'))
        knees[side] = np.degrees(np.arccos(np.clip((((K - P[U]) / la) * ((P[F] - K) / lb)).sum(1), -1, 1)))
    return q, P, knees, gap


def masses(P, q):
    """分節の質量（体重に対する割合）と場所。頭が大きい体なので、頭を人の子どもの割合（約 1 割強）より少し重くする"""
    m = [(P['head'] + q['head'].apply([0, .16, 0]), .14), (P['chest'] * .5 + P['neck'] * .5, .26), (P['hips'] * .45 + P['spine'] * .55, .17)]
    for s in ('left', 'right'):
        p = lambda n: P[s + n]
        m += [(p('UpperArm') * .56 + p('LowerArm') * .44, .029), (p('LowerArm') * .4 + p('Hand') * .6, .026),
              (p('UpperLeg') * .567 + p('LowerLeg') * .433, .105), (p('LowerLeg') * .567 + p('Foot') * .433, .040), (p('Foot') * .6 + p('Toes') * .4, .018)]
    w = np.array([b for _, b in m]); w = w / w.sum()
    return w, np.stack([a for a, _ in m])


def dd(a):
    """周期の 2 階微分（時間）。細かい揺れは重さの計算に入れない"""
    f = np.fft.rfft(a, axis=-2); k = np.arange(f.shape[-2])
    f = f * (-(k * omega) ** 2 * np.exp(-(k / 7.) ** 4))[:, None]
    return np.fft.irfft(f, N, axis=-2)


def zmp(P, q):
    """体の重さと加速度から決まる、床を押している点（横 x・前後 z）と、上下の力（体重との比）"""
    w, p = masses(P, q); a = dd(p)
    fy = (w[:, None] * (a[..., 1] + G)).sum(0)
    out = [(w[:, None] * ((a[..., 1] + G) * p[..., i] - p[..., 1] * a[..., i])).sum(0) / fy for i in (0, 2)]
    return np.stack(out, 1), fy / G, (w[:, None, None] * p).sum(0)


# ---- 床を押す点の目標：支えている足のかかとから親指の付け根へ。両足がついているあいだに、もう片方の足へ移す ----
# 早く前へ移すほど、骨盤が足より前へ出る（遅いと、着いた足に体がなかなか乗らず、体が後ろに残って見える）
def target():
    cop = {}
    for side, f in feet.items():
        p = u if side == 'left' else (u + .5) % 1
        k = PchipInterpolator([0, .05, .12, .28, .45, STANCE, 1], [-.065, -.027, .026, .095, .128, .14, .14])(p)
        lat = f['sg'] * (WIDTH - .008 * smooth((p - .3) / .25))
        cop[side] = np.stack([lat, k + SPEED * T * (MID - p)], 1)
    ds = STANCE - .5
    left = np.where(u < .5, smooth(u / ds), 1 - smooth((u - .5) / ds))[:, None]
    return cop['left'] * left + cop['right'] * (1 - left), left[:, 0]


def height(hip):
    """支えている脚のひざが KNEE より伸びない範囲で、いちばん高くなる、なめらかな骨盤の高さ（低いと、支える脚のひざが曲がったままになる）"""
    _, P, _, _ = solve(hip)
    la, lb = np.linalg.norm(off('leftUpperLeg', 'leftLowerLeg')), np.linalg.norm(off('leftLowerLeg', 'leftFoot'))
    top = np.full(N, np.inf)
    for side, f in feet.items():
        p = u if side == 'left' else (u + .5) % 1
        reach2 = la**2 + lb**2 + 2 * la * lb * np.cos(deg(PchipInterpolator(*KNEE)(p)))
        d = f['p'] - P[side + 'UpperLeg']
        y = f['p'][:, 1] + np.sqrt(reach2 - d[:, 0]**2 - d[:, 2]**2) - (P[side + 'UpperLeg'] - hip)[:, 1]
        top = np.where(p <= STANCE, np.minimum(top, y), top)
    ks = [(k * W2, g) for k in (2, 4, 6) for g in (np.cos, np.sin)]
    wave = np.stack([np.ones(N)] + [g(k * u) for k, g in ks], 1)
    accel = np.stack([np.zeros(N)] + [-(k / T)**2 * g(k * u) for k, g in ks], 1)
    r = linprog(-wave.mean(0), np.vstack([wave, accel, -accel]), np.concatenate([top, np.full(2 * N, PUSH * G)]), bounds=(None, None))
    return wave @ r.x


def optimise():
    hip0 = rest['hips'].copy()
    goal, share = target()
    sx, sz = np.zeros(N), np.zeros(N)
    y = hip0[1] - .03
    lipm = lambda e, h: np.fft.irfft(np.fft.rfft(e) / (1 + (np.arange(N // 2 + 1) * omega) ** 2 * h / G), N)
    for it in range(25):
        y = height(np.stack([sx, np.zeros(N) + y, sz], 1))
        hip = np.stack([sx, y, sz], 1)
        q, P, knees, gap = solve(hip)
        z, fy, com = zmp(P, q)
        e = goal - z
        h = com[:, 1].mean()
        sx += .7 * lipm(e[:, 0], h); d = lipm(e[:, 1], h); sz += .7 * d
    return q, P, knees, z, fy, com, goal, hip, share


q, P, knees, z, fy, com, goal, hip, share = optimise()
if __name__ == '__main__':
    err = np.hypot(*(z - goal).T)
    print(f'周期 {T:.3f} 秒  1 歩 {STEP} m（脚の {STEP / leg:.2f} 倍） {120 / T:.0f} 歩/分  脚 {leg:.3f} m')
    print(f'床を押す点と目標の差 平均 {err.mean() * 100:.2f} cm 最大 {err.max() * 100:.2f} cm / 上下の力 {fy.min():.2f}〜{fy.max():.2f} 体重')
    print(f'骨盤 横 {np.ptp(hip[:, 0]) * 100:.2f} 前後 {np.ptp(hip[:, 2]) * 100:.2f} 上下 {np.ptp(hip[:, 1]) * 100:.2f} 平均の下がり {(rest["hips"][1] - hip[:, 1].mean()) * 100:.2f} cm、前後の平均 {hip[:, 2].mean() * 100:.2f} / 重心 横 {np.ptp(com[:, 0]) * 100:.2f} 上下 {np.ptp(com[:, 1]) * 100:.2f}')
    print('左ひざ', ' '.join(f'{v:.0f}' for v in knees['left'][::4]))
    print('足首の高さ', ' '.join(f'{v * 100:.0f}' for v in feet['left']['p'][::4, 1]))
    print('足の傾き', ' '.join(f'{np.degrees(v):.0f}' for v in feet['left']['pitch'][::4]))
    parent = {'spine': 'hips', 'chest': 'spine', 'neck': 'chest', 'head': 'neck'}
    for s in ('left', 'right'):
        parent.update({s + 'Shoulder': 'chest', s + 'UpperArm': s + 'Shoulder', s + 'LowerArm': s + 'UpperArm', s + 'Hand': s + 'LowerArm',
                       s + 'UpperLeg': 'hips', s + 'LowerLeg': s + 'UpperLeg', s + 'Foot': s + 'LowerLeg', s + 'Toes': s + 'Foot'})
    down = {'leftUpperArm': -1.2, 'rightUpperArm': 1.2}
    # アプリの進み 0 は、左足で立って右足が横を通るところ（止まるときに、そろえる形）
    ankles = feet['left']['p'][:, 2] - feet['right']['p'][:, 2]
    start = next(i for i in range(N) if ankles[i] >= 0 > ankles[(i + 1) % N] and i < N // 2)
    sh = lambda a: np.roll(a, -start, axis=0)
    bones = {}
    for name, r in q.items():
        l = r if name == 'hips' else q[parent[name]].inv() * r
        e = np.unwrap(l.as_euler('XYZ'), axis=0); e[:, 2] -= down.get(name, 0)
        bones[name] = np.round(sh(e), 4).tolist()
    pr = lambda a: np.round(sh(a) / leg, 5).tolist()
    json.dump({'source': 'tools/body-walk/build.py（骨格・足の支え・重心から計算）', 'style': 'body', 'samples': N, 'cycleSeconds': round(T, 3),
               'cyclePerLeg': round(2 * STEP / leg, 5), 'dropPerLeg': pr(rest['hips'][1] - hip[:, 1]), 'shiftPerLeg': pr(hip[:, 0]),
               'slidePerLeg': pr(hip[:, 2] - hip[:, 2].mean()), 'contact': [sh((u <= STANCE).astype(int)).tolist(), sh(roll((u <= STANCE).astype(int))).tolist()], 'bones': bones}, open(sys.argv[2], 'w'))
