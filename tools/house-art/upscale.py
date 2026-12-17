"""家の絵を AI で 4 倍にする（座標はずれない）。build_assets.py の R 倍（2 倍）の家の絵は、これの出力を半分に縮めたもの。

使い方：
  pip install spandrel pillow numpy   # torch も一緒に入る
  # 重み：https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth
  python3 tools/house-art/upscale.py RealESRGAN_x4plus.pth house-day-01.png day-x4.png house-night-01.png night-x4.png
  # そのあと 3072x2048 に LANCZOS で縮めて house-day-01-x2.png・house-night-01-x2.png にする
CPU だけで 1 枚 5〜7 分。透明さ（アルファ）は AI に通さず、bicubic で広げる。
"""
import sys, time, torch, numpy as np
from PIL import Image
from spandrel import ModelLoader
torch.set_num_threads(4)
m = ModelLoader().load_from_file(sys.argv[1]).eval()
print(m.architecture.name, m.scale)
def run(rgb, tile=256, pad=16):
    h, w, _ = rgb.shape; s = m.scale
    out = np.zeros((h*s, w*s, 3), np.float32)
    x = torch.from_numpy(rgb).permute(2,0,1)[None].float()/255
    for ty in range(0, h, tile):
        for tx in range(0, w, tile):
            y0, x0 = max(0, ty-pad), max(0, tx-pad); y1, x1 = min(h, ty+tile+pad), min(w, tx+tile+pad)
            with torch.no_grad(): o = m.model(x[:, :, y0:y1, x0:x1])[0].permute(1,2,0).numpy()
            oy, ox = (ty-y0)*s, (tx-x0)*s; th, tw = (min(h,ty+tile)-ty)*s, (min(w,tx+tile)-tx)*s
            out[ty*s:ty*s+th, tx*s:tx*s+tw] = o[oy:oy+th, ox:ox+tw]
    return np.clip(out*255+0.5, 0, 255).astype(np.uint8)
# 256px ずつ、まわりを 16px 重ねて通す（つなぎ目が出ないように）
for src, dst in zip(sys.argv[2::2], sys.argv[3::2]):
    t = time.time(); im = Image.open(src).convert('RGBA'); a = np.asarray(im)
    up = run(np.ascontiguousarray(a[..., :3]))
    al = np.asarray(im.getchannel('A').resize((up.shape[1], up.shape[0]), Image.BICUBIC))
    Image.fromarray(np.dstack([up, al])).save(dst)
    print(dst, up.shape, round(time.time()-t), 's')
