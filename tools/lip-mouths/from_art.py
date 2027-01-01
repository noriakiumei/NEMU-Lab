"""Make the lip sync mouths (あいうえお, small and wide, and closed) for NEMU. and Nelka from a drawing of mouths.

art/mouths.png is the five mouths of a reference "あいうえお" sheet (あ い う え お, left to right, on white),
split out of the sheet and drawn large with Nano Banana 3 in Google Flow (see README.md).
Each mouth is cut from the white, sized to the model's face, and put in a 512 x 512 cell.
The small mouths are the wide ones pressed down; the closed mouth (ん, っ) is a short line in the outline colour.

    python from_art.py nemu out/nemu-lips.png
    python from_art.py nelka out/nelka-lips.png [--nose atlas.png]

The result is 8 x 2 cells (4096 x 1024): row 1 is A1 A2 I1 I2 U1 U2 E1 E2, row 2 is O1 O2 N and 5 empty cells.
build_vrm.py puts it under the model's atlas.
"""

import argparse
import os

import numpy as np
from PIL import Image, ImageChops, ImageDraw

CELL = 512
ORDER = ["A1", "A2", "I1", "I2", "U1", "U2", "E1", "E2", "O1", "O2", "N"]
ART = os.path.join(os.path.dirname(os.path.abspath(__file__)), "art", "mouths.png")

# Where the mouth sits in the cell (its vertical middle) and how wide the wide あ is, in atlas pixels
STYLES = {
    "nemu": {"center": 283, "width": 403},
    "nelka": {"center": 283, "width": 192},
}

# Width of each wide mouth against あ, as in the reference sheet
WIDTH = {"A": 1.0, "I": 1.10, "U": 0.58, "E": 1.16, "O": 0.89}

# Small mouths: (width, height) against the wide one
SMALL = {"A": (0.88, 0.62), "I": (0.92, 0.72), "U": (0.85, 0.85), "E": (0.9, 0.66), "O": (0.85, 0.75)}


def grow(mask):
    out = mask.copy()
    out[1:] |= mask[:-1]
    out[:-1] |= mask[1:]
    out[:, 1:] |= mask[:, :-1]
    out[:, :-1] |= mask[:, 1:]
    return out


def cut(art):
    """The five mouths of the art, left to right, each as an RGBA image cut from the white."""
    pixels = np.array(art.convert("RGB")).astype(float)
    ink = pixels.min(2) < 240
    cols = np.where(ink.any(0))[0]
    runs, start, last = [], cols[0], cols[0]
    for col in cols[1:]:
        if col > last + 20:
            runs.append((start, last))
            start = col
        last = col
    runs.append((start, last))
    assert len(runs) == 5, f"expected 5 mouths, found {len(runs)}"
    mouths = []
    for x0, x1 in runs:
        rows = np.where(ink[:, x0:x1 + 1].any(1))[0]
        pad = 12
        box = pixels[rows[0] - pad:rows[-1] + pad + 1, x0 - pad:x1 + pad + 1]
        white = box.min(2) >= 246
        # The background is the white reached from the border (the teeth of い are white-ish too, but inside)
        outside = np.zeros_like(white)
        outside[0, :] = outside[-1, :] = outside[:, 0] = outside[:, -1] = True
        outside &= white
        while True:
            more = grow(outside) & white
            if more.sum() == outside.sum():
                break
            outside = more
        edge = grow(grow(grow(outside))) & ~outside
        alpha = np.ones(white.shape)
        alpha[edge] = np.clip((255 - box.min(2)) / 105, 0, 1)[edge]
        alpha[outside] = 0
        a = alpha[..., None]
        rgb = np.where(a > 0.01, (box - 255 * (1 - a)) / np.maximum(a, 0.01), 255)
        mouths.append(Image.fromarray(np.dstack([np.clip(rgb, 0, 255), alpha * 255]).astype(np.uint8), "RGBA"))
    return dict(zip("AIUEO", mouths))


def outline_colour(art):
    pixels = np.array(art.convert("RGB")).reshape(-1, 3)
    dark = pixels[pixels.mean(1) < 120]
    return tuple(int(v) for v in np.median(dark, 0))


def closed_mouth(width, line, colour):
    """ん, っ: a short line, a little lower at the ends."""
    big = CELL * 4
    cx, cy = big / 2, big / 2
    w = width * 4 / 2
    points = [(cx + x * w, cy + 0.06 * w * x * x) for x in [i / 40 - 1 for i in range(81)]]
    mask = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask)
    draw.line(points, fill=255, width=int(line * 4), joint="curve")
    for x, y in (points[0], points[-1]):
        r = line * 2
        draw.ellipse([x - r, y - r, x + r, y + r], fill=255)
    cell = Image.new("RGBA", (big, big), colour + (0,))
    cell.putalpha(mask)
    return cell.resize((CELL, CELL), Image.LANCZOS)


def place(mouth, center):
    cell = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
    cell.alpha_composite(mouth, ((CELL - mouth.width) // 2, center - mouth.height // 2))
    return cell


def make(who, nose=None):
    style = STYLES[who]
    art = Image.open(ART)
    mouths = cut(art)
    scale = style["width"] / mouths["A"].width
    cells = {}
    for vowel, mouth in mouths.items():
        width = round(style["width"] * WIDTH[vowel])
        height = round(mouth.height * width / mouth.width)
        cells[vowel + "2"] = place(mouth.resize((width, height), Image.LANCZOS), style["center"])
        sw, sh = SMALL[vowel]
        cells[vowel + "1"] = place(mouth.resize((round(width * sw), round(height * sh)), Image.LANCZOS), style["center"])
    cells["N"] = closed_mouth(style["width"] * 0.55, max(2.0, 9 * scale), outline_colour(art))
    cells["N"] = place(cells["N"].crop(cells["N"].getbbox()), style["center"])
    sheet = Image.new("RGBA", (CELL * 8, CELL * 2), (0, 0, 0, 0))
    for index, name in enumerate(ORDER):
        cell = cells[name]
        if nose is not None:
            # Nelka's cells carry the tip of the nose above the mouth: keep it in every new cell too
            cell = Image.alpha_composite(nose, cell)
        sheet.paste(cell, ((index % 8) * CELL, (index // 8) * CELL))
    return sheet


def nose_of(atlas_path):
    """The part of the closed-mouth cell (top left) above the mouth: Nelka's nose tip."""
    atlas = Image.open(atlas_path).convert("RGBA")
    cell = atlas.crop((0, 0, CELL, CELL))
    keep = Image.new("L", (CELL, CELL), 0)
    ImageDraw.Draw(keep).rectangle([0, 0, CELL, 200], fill=255)
    nose = Image.new("RGBA", (CELL, CELL), (0, 0, 0, 0))
    nose.paste(cell, (0, 0), ImageChops.multiply(keep, cell.getchannel("A")))
    return nose


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("who", choices=sorted(STYLES))
    parser.add_argument("out")
    parser.add_argument("--nose", help="the model's mouth atlas, to copy the nose tip into each cell")
    args = parser.parse_args()
    make(args.who, nose_of(args.nose) if args.nose else None).save(args.out)
