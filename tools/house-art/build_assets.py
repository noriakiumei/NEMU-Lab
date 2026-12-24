"""箱庭の絵を、アプリで使う形に組み立てる（pre-06 #383）。

入力（ART）：house-day-01.png・house-night-01.png（GPT Image、1536x1024）、
nb3/ の Nano Banana 3 の 2720x1530（歩きのシート、手前の壁・家具のマスク）、
scene/ の NB3 で家の絵にキャラを描き込んだもの（crops.json と out/）と、その動きのコマ（anim/）、
pinch/out/ のつままれた絵（1024 四方、背景は透明）。
絵はすべて座標（家の絵 1536x1024 の px）の R 倍の画素で書き出す（house.json の res）。家の絵の R 倍は ART の
house-day-01-x2.png・house-night-01-x2.png（Real-ESRGAN の anime 6B で 4 倍にして半分に縮めたもの。位置はずれない）。
ほかの絵（NB3・GPT Image のシート）は元が大きいので、そこから R 倍で切り出す。
出力（OUT = app/public/house/）：
- house-day.webp・house-night.webp：家の絵
- front-day.webp・front-night.webp：手前の家具のかたまりを 1 枚に詰めたもの（夜は昼のかたちで夜の絵を切り抜く）
- nemu.webp・nelka.webp：歩きのコマと、つままれた絵（pinch-0・pinch-1、つまむ点が px・py）を 1 枚に詰めたもの
- scene-day.webp・scene-night.webp：座る・寝るところ（家の絵にキャラを椅子ごと描き込んだ部分）を詰めたもの
- lightmap.webp：夜と昼の明るさの比（1/8）。歩いているキャラを夜の明るさに合わせるのに使う
- house.json：手前の家具のかたまり（詰めた場所・家の絵の中の場所・奥行きの y）、歩きのコマ、座る・寝るところ
"""
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ART = Path(sys.argv[1])
OUT = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
R = 2  # 絵の画素 ÷ 座標

# 座標の大きさの絵（マスク・差分・明るさの比を求めるのに使う）と、R 倍の絵（書き出すもの・切り出すもの）
day = Image.open(ART / "house-day-01.png").convert("RGBA")
night = Image.open(ART / "house-night-01.png").convert("RGBA")
W, H = day.size
dayR = Image.open(ART / "house-day-01-x2.png").convert("RGBA")
nightR = Image.open(ART / "house-night-01-x2.png").convert("RGBA")
assert dayR.size == nightR.size == (W * R, H * R), dayR.size
dayR.save(OUT / "house-day.webp", quality=88, method=6)
nightR.save(OUT / "house-night.webp", quality=88, method=6)


def up(a):
    """座標の大きさの配列を R 倍に（画素をそのまま広げる）"""
    return np.repeat(np.repeat(a, R, 0), R, 1)


def pack(items, width=2048, pad=2):
    """items: [(key, R 倍の Image)] を座標の大きさで棚詰めにする。{key: (x, y)}（座標）と atlas の大きさ（座標）を返す"""
    items = sorted(items, key=lambda kv: -kv[1].size[1])
    x = y = shelf = 0
    pos = {}
    for key, im in items:
        w, h = im.size[0] // R, im.size[1] // R
        if x + w > width:
            x, y, shelf = 0, y + shelf + pad, 0
        pos[key] = (x, y)
        x += w + pad
        shelf = max(shelf, h)
    return pos, (width, y + shelf)


def save_atlas(items, pos, size, path):
    atlas = Image.new("RGBA", (size[0] * R, size[1] * R))
    for k, im in items:
        atlas.paste(im, (pos[k][0] * R, pos[k][1] * R))
    atlas.save(path, quality=90, method=6)


# ---- 手前の家具：NB3 に塗り分けてもらったマスク ----
# 入力は家の絵を 16:9（1824x1026）に余白で広げたもの（左に 144・上に 1）。NB3 は手前の壁・家具をマゼンタ、ほかを白で返す
# 01 は壁・ソファ・食卓・台所・冷蔵庫・げた箱、02 は照明・テレビ台・植物・ローテーブル・椅子・ビーズクッション・かさ立て
def occluder_mask(k):
    """k 倍の大きさのマスク（NB3 の 2720x1530 から）"""
    m = np.zeros((H * k, W * k), bool)
    for name in ("house-day-occluder-mask-01.png", "house-day-occluder-mask-02.jpg"):
        mimg = Image.open(ART / "nb3" / name).convert("RGB")
        mimg = mimg.resize((1824 * k, 1026 * k), Image.LANCZOS).crop((144 * k, k, (144 + W) * k, (1 + H) * k))
        ma = np.asarray(mimg).astype(int)
        m |= (ma[..., 0] > 170) & (ma[..., 2] > 170) & (ma[..., 1] < 120)
    m &= np.asarray(day if k == 1 else dayR)[:, :, 3] > 20
    return ndimage.binary_opening(m, iterations=k)


mask = occluder_mask(1)
# 切り抜きの透明さは R 倍のマスクから（ふちが座標の画素の角でガタガタにならないように）
soft = ndimage.gaussian_filter(occluder_mask(R).astype(np.float32), 0.7 * R)
soft = (np.clip(soft, 0, 1) * 255).astype(np.uint8)
# 長い壁は 1 つのかたまりだと奥行きが決まらないので、たて 48px の帯に切ってから、帯ごとにかたまりに分ける
BAND = 48
labels = np.zeros(mask.shape, np.int32)
n = 0
for bx in range(0, W, BAND):
    lab, k = ndimage.label(mask[:, bx:bx + BAND], structure=np.ones((3, 3)))
    lab[lab > 0] += n
    labels[:, bx:bx + BAND] = lab
    n += k
parts = []
for i, sl in enumerate(ndimage.find_objects(labels), start=1):
    if sl is None:
        continue
    y0, y1, x0, x1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
    if (labels[sl] == i).sum() < 60:
        continue
    parts.append((i, x0, y0, x1, y1))
front = {"day": [], "night": []}
items = {"day": [], "night": []}
meta = []
for i, x0, y0, x1, y1 in parts:
    m = up(labels[y0:y1, x0:x1] == i)
    a = np.where(m, soft[y0 * R:y1 * R, x0 * R:x1 * R], 0).astype(np.uint8)
    for key, src in (("day", dayR), ("night", nightR)):
        crop = np.asarray(src.crop((x0 * R, y0 * R, x1 * R, y1 * R))).copy()
        crop[:, :, 3] = np.minimum(crop[:, :, 3], a)
        items[key].append((f"f{i}", Image.fromarray(crop)))
    # 奥行き：かたまりのいちばん下（手前）の y
    meta.append({"id": f"f{i}", "x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0, "baseY": int(y1)})
pos, size = pack(items["day"])
for key in ("day", "night"):
    save_atlas(items[key], pos, size, OUT / f"front-{key}.webp")
for m in meta:
    m["ax"], m["ay"] = pos[m["id"]]
print("手前の家具", len(meta))


# ---- キャラのコマ ----
def frames(path, rows):
    """シートを透明でないかたまりに分け、行ごとに左から並べる"""
    im = Image.open(path).convert("RGBA")
    a = np.asarray(im)[:, :, 3] > 30
    merged = ndimage.binary_dilation(a, iterations=18)
    lab, n = ndimage.label(merged)
    boxes = []
    for i, sl in enumerate(ndimage.find_objects(lab), start=1):
        area = (a[sl] & (lab[sl] == i)).sum()
        if area < 3000:
            continue
        y0, y1, x0, x1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
        sub = a[y0:y1, x0:x1] & (lab[y0:y1, x0:x1] == i)
        ys, xs = np.nonzero(sub)
        boxes.append((x0 + xs.min(), y0 + ys.min(), x0 + xs.max() + 1, y0 + ys.max() + 1, i))
    boxes.sort(key=lambda b: (b[1] + b[3]) / 2)
    out = []
    per = len(boxes) // rows
    assert per * rows == len(boxes), (path, len(boxes))
    for r in range(rows):
        row = sorted(boxes[r * per:(r + 1) * per], key=lambda b: b[0])
        for x0, y0, x1, y1, i in row:
            crop = np.asarray(im.crop((x0, y0, x1, y1))).copy()
            keep = lab[y0:y1, x0:x1] == i
            crop[:, :, 3] = np.where(keep, crop[:, :, 3], 0)
            out.append(Image.fromarray(crop))
    return out


def scaled(im, s):
    """s 倍（座標）にした大きさの R 倍で縮める。大きさはちょうど R の倍数になる"""
    return im.resize((max(1, round(im.size[0] * s)) * R, max(1, round(im.size[1] * s)) * R), Image.LANCZOS)


STAND = 150  # 家の絵の中で、立っているときの高さ（px）
NB = ART / "nb3"
# つままれた絵（pinch/out/、1024 四方）のつまむ点：ネムはフードの先、ネルカはアホ毛の付け根
PINCH = {"nemu": (512, 40), "nelka": (507, 115)}
PINCH_H = 1.05  # 1 枚目の高さ（立っているときの何倍か）
pivots = {}
sprite_meta = {}
for who, walk_files in (
    ("nemu", [("walk-fr", "nemu-walk-fr-02.png", 1), ("walk-bl", "nemu-walk-bl-01.png", 1)]),
    ("nelka", [("walk", "nelka-walk-01.png", 2)]),
):
    named = {}
    for name, file, rows in walk_files:
        fs = frames(NB / file, rows)
        for k, f in enumerate(fs):
            named[f"{'walk-fr' if k < 4 else 'walk-bl'}-{k % 4}" if rows == 2 else f"{name}-{k}"] = f
    s_walk = STAND / np.median([f.size[1] for f in named.values()])
    items_c = [(name, scaled(f, s_walk)) for name, f in named.items()]
    # つままれた絵：つまむ点（pivot）を中心に左右そろえて切り抜き、1 枚目の高さを立っているときの高さに合わせる
    pin = PINCH[who]
    s_pin = None
    for k in (0, 1):
        im = Image.open(ART / "pinch" / "out" / f"{who}-pinch-0{k + 1}.png").convert("RGBA")
        x0, y0, x1, y1 = im.getbbox()
        half = max(pin[0] - x0, x1 - pin[0])
        crop = im.crop((pin[0] - half, min(y0, pin[1]), pin[0] + half, y1))
        s_pin = s_pin or STAND * PINCH_H / crop.size[1]
        items_c.append((f"pinch-{k}", scaled(crop, s_pin)))
        pivots[(who, f"pinch-{k}")] = (round(half * s_pin), round((pin[1] - min(y0, pin[1])) * s_pin))
    pos, size = pack(items_c, width=1024)
    save_atlas(items_c, pos, size, OUT / f"{who}.webp")
    sprite_meta[who] = {k: {"x": pos[k][0], "y": pos[k][1], "w": im.size[0] // R, "h": im.size[1] // R} for k, im in items_c}
    for k in ("pinch-0", "pinch-1"):
        sprite_meta[who][k]["px"], sprite_meta[who][k]["py"] = pivots[(who, k)]
    print(who, {k: (v["w"], v["h"]) for k, v in sprite_meta[who].items()})


# ---- 座っている・寝ているところ：家の絵のその場所に、NB3 でキャラを椅子ごと描き込んでもらったもの ----
# 入力は家の絵（昼）の 16:9 の切り抜き（scene/crops.json：中心 x・y と幅）。NB3 の 2720x1530 を切り抜きの大きさに戻し、
# 元の絵との差が大きいところ（キャラと、描き直された椅子・布団）だけを切り抜く。色は、まわりの変わっていないところで元の絵にそろえる。
# 夜のコマは、昼と夜の家の絵の明るさの比（ぼかしたもの）を掛けて作る。
SC = ART / "scene"
CROPS = json.load(open(SC / "crops.json"))
SCENES = {
    "nemu-desk": "nemu-desk", "nemu-sleep": "bed-nemu", "nemu-phone": "bed-nemu", "nemu-beanbag": "beanbag",
    "nemu-sofa": "sofa", "nemu-eat": "dining", "nelka-eat": "dining", "both-eat": "dining",
    "nelka-desk": "nelka-desk", "nelka-sleep": "bed-nelka", "nelka-cook": "kitchen",
}
dayf = np.asarray(day).astype(np.float32)
nightf = np.asarray(night).astype(np.float32)
alphaR = np.asarray(dayR)[:, :, 3].astype(np.float32)


def cut(rgb, mk, sigma, k, a_in, x0, y0):
    """R 倍の絵 rgb（切り抜きの範囲）から、座標の大きさのマスク mk の形を R 倍のふちで切り出す。
    返すのは (座標の範囲 (bx0, by0, bx1, by1), 昼の RGBA, 夜の RGBA)。範囲は R 倍の絵でもちょうど切れるように座標の px にそろえる"""
    alpha = np.clip(ndimage.gaussian_filter(up(mk).astype(np.float32), sigma * R) * k, 0, 1) * a_in
    ys, xs = np.nonzero(alpha > 2)
    bx0, by0, bx1, by1 = xs.min() // R, ys.min() // R, -(-(xs.max() + 1) // R), -(-(ys.max() + 1) // R)
    sl = (slice(by0 * R, by1 * R), slice(bx0 * R, bx1 * R))
    ratio = ndimage.gaussian_filter(up(ratio_full[y0 + by0:y0 + by1, x0 + bx0:x0 + bx1]), (R / 2, R / 2, 0))
    a = alpha[sl][..., None]
    rgba = [np.concatenate([c, a], axis=2).astype(np.uint8) for c in (rgb[sl], np.clip(rgb[sl] * ratio, 0, 255))]
    return (bx0, by0, bx1, by1), *(Image.fromarray(c, "RGBA") for c in rgba)



def blur_ratio(num, den, sigma):
    return ndimage.gaussian_filter(num, (sigma, sigma, 0)) / np.maximum(ndimage.gaussian_filter(den, (sigma, sigma, 0)), 4)


# 夜と昼の明るさの比。キャラ（歩き）を夜に暗くするのにも使う（1/8 の大きさで lightmap.webp）
ratio_full = np.clip(blur_ratio(nightf[..., :3], dayf[..., :3], 6), 0, 1.6)
lm = np.clip(blur_ratio(nightf[..., :3], dayf[..., :3], 14), 0, 1)
Image.fromarray((lm * 255).astype(np.uint8)).resize((W // 8, H // 8), Image.BILINEAR).save(OUT / "lightmap.webp", quality=92)

front_mask = np.zeros((H, W), np.int32)
for k, m in enumerate(meta, start=1):
    front_mask[m["y"]:m["y"] + m["h"], m["x"]:m["x"] + m["w"]] = np.where(
        labels[m["y"]:m["y"] + m["h"], m["x"]:m["x"] + m["w"]] == int(m["id"][1:]), k,
        front_mask[m["y"]:m["y"] + m["h"], m["x"]:m["x"] + m["w"]])
scene_items = {"day": [], "night": []}
scene_meta = {}
for name, ck in SCENES.items():
    cx, cy, w = CROPS[ck]
    h = round(w * 9 / 16)
    x0, y0 = cx - w // 2, cy - h // 2
    inp = dayf[y0:y0 + h, x0:x0 + w, :3]
    a_in = dayf[y0:y0 + h, x0:x0 + w, 3]
    a_inR = alphaR[y0 * R:(y0 + h) * R, x0 * R:(x0 + w) * R]
    out = Image.open(SC / "out" / f"{name}.png").convert("RGB")
    small = np.asarray(out.resize((w, h), Image.LANCZOS)).astype(np.float32)
    bigR = np.asarray(out.resize((w * R, h * R), Image.LANCZOS)).astype(np.float32)
    # NB3 はほぼずれずに返す。1px のずれだけ探す
    best = min(((np.median(np.abs(np.roll(np.roll(small, dy, 0), dx, 1) - inp)[4:-4, 4:-4]), dx, dy)
                for dx in (-1, 0, 1) for dy in (-1, 0, 1)))
    al = np.roll(np.roll(small, best[2], 0), best[1], 1)
    alR = np.roll(np.roll(bigR, best[2] * R, 0), best[1] * R, 1)
    diff = ndimage.gaussian_filter(np.abs(al - inp).sum(axis=2), 1.5)
    strong = ndimage.binary_opening(diff > 45, iterations=3)
    lab, n = ndimage.label(strong)
    sizes = ndimage.sum(strong, lab, range(1, n + 1))
    keep = np.isin(lab, 1 + np.nonzero(sizes >= 0.15 * sizes.max())[0])
    keep = ndimage.binary_dilation(keep, iterations=3)
    keep = ndimage.binary_closing(keep, iterations=4)
    keep = ndimage.binary_fill_holes(keep)
    keep = ndimage.binary_dilation(keep, iterations=1)
    keep[:2] = keep[-2:] = False
    keep[:, :2] = keep[:, -2:] = False
    # 色合わせ：まわりの輪（変わっていないところ）で、チャンネルごとの比を元の絵にそろえる
    ring = ndimage.binary_dilation(keep, iterations=12) & ~ndimage.binary_dilation(keep, iterations=3) & (a_in > 200)
    gain = np.clip(inp[ring].mean(axis=0) / np.maximum(al[ring].mean(axis=0), 1), 0.85, 1.15)
    (bx0, by0, bx1, by1), im_day, im_night = cut(np.clip(alR * gain, 0, 255), keep, 1.2, 1.15, a_inR, x0, y0)
    scene_items["day"].append((name, im_day))
    scene_items["night"].append((name, im_night))
    # 奥行き：描き込んだところに重なる手前の家具のうち、いちばん手前のもの（そのかたまりより手前に描く）
    sub = front_mask[y0 + by0:y0 + by1, x0 + bx0:x0 + bx1][keep[by0:by1, bx0:bx1]]
    over = [meta[k - 1]["baseY"] for k, c in zip(*np.unique(sub[sub > 0], return_counts=True)) if c >= 150]
    scene_meta[name] = {"x": int(x0 + bx0), "y": int(y0 + by0), "w": int(bx1 - bx0), "h": int(by1 - by0),
                        "baseY": int(max(over, default=0)), "gain": [round(float(v), 3) for v in gain], "frames": []}
    # 動きのコマ：NB3 に描き込みを渡して描いてもらった次のコマ（scene/anim/<名前>-<番号>.jpg）。
    # 1 コマ目（上の描き込み）との差があるところだけを切り抜いて、1 コマ目の上に重ねる（変わらない家具がちらつかないように）
    al0 = al
    near = ndimage.binary_dilation(keep, iterations=24)
    for path in sorted((SC / "anim").glob(f"{name}-*.jpg")):
        fimg = Image.open(path).convert("RGB")
        fr = np.asarray(fimg.resize((w, h), Image.LANCZOS)).astype(np.float32)
        b2 = min(((np.median(np.abs(np.roll(np.roll(fr, dy, 0), dx, 1) - al0)[4:-4, 4:-4]), dx, dy)
                  for dx in (-1, 0, 1) for dy in (-1, 0, 1)))
        fr = np.roll(np.roll(fr, b2[2], 0), b2[1], 1)
        d = ndimage.gaussian_filter(np.abs(fr - al0).sum(axis=2), 1.2)
        mk = ndimage.binary_opening(d > 30, iterations=1) & near
        lab, n = ndimage.label(mk)
        if n:
            sizes = ndimage.sum(mk, lab, range(1, n + 1))
            mk = np.isin(lab, 1 + np.nonzero(sizes >= 40)[0])
        mk = ndimage.binary_closing(ndimage.binary_dilation(mk, iterations=2), iterations=2)
        mk = ndimage.binary_fill_holes(mk)
        mk[:2] = mk[-2:] = False
        mk[:, :2] = mk[:, -2:] = False
        if not mk.any() or mk.mean() > 0.3:
            print("  コマを使わない", path.name, round(float(mk.mean()), 3), b2)
            continue
        frR = np.asarray(fimg.resize((w * R, h * R), Image.LANCZOS)).astype(np.float32)
        frR = np.roll(np.roll(frR, b2[2] * R, 0), b2[1] * R, 1)
        (fx0, fy0, fx1, fy1), im_day, im_night = cut(np.clip(frR * gain, 0, 255), mk, 1.0, 1.2, a_inR, x0, y0)
        key = f"{name}#{len(scene_meta[name]['frames']) + 1}"
        scene_items["day"].append((key, im_day))
        scene_items["night"].append((key, im_night))
        scene_meta[name]["frames"].append({"key": key, "x": int(x0 + fx0), "y": int(y0 + fy0), "w": int(fx1 - fx0), "h": int(fy1 - fy0)})
pos, size = pack(scene_items["day"])
for key in ("day", "night"):
    save_atlas(scene_items[key], pos, size, OUT / f"scene-{key}.webp")
for k, m in scene_meta.items():
    m["ax"], m["ay"] = pos[k]
    for f in m["frames"]:
        f["ax"], f["ay"] = pos[f.pop("key")]
    print(k, {kk: v for kk, v in m.items() if kk != "frames"}, "コマ", len(m["frames"]))
for m in scene_meta.values():
    m.pop("gain")

json.dump({"size": [W, H], "res": R, "front": meta, "sprites": sprite_meta, "scenes": scene_meta}, open(OUT / "house.json", "w"), ensure_ascii=False, indent=1)
