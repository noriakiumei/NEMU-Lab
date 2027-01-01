# MaAI の相づちの予測（maai.rs が動かす）。標準入力の 16 kHz・float32 の音を 1 フレームずつ計算し、
# 相づちの確率を 1 行ずつ出す。計算が追いつかないときは古いフレームを捨てる。音は残さない・送らない。
import collections
import os
import sys
import threading

rate, threads = float(sys.argv[1]), int(sys.argv[2])
out, sys.stdout = sys.stdout, sys.stderr  # ライブラリの表示は、確率の行に混ぜない

# numpy・torch は、標準入力を読むスレッドより先に読み込む（Windows では、逆の順だと止まることがある）
import numpy as np
import torch
from maai import Maai, MaaiInput

frames = collections.deque(maxlen=2)
came = threading.Event()


def read():
    size = round(16000 / rate) * 4
    while True:
        data = sys.stdin.buffer.read(size)
        if len(data) < size:  # NEMU. が閉じた
            os._exit(0)
        frames.append(data)
        came.set()


# 10 回の版の部品は、ないとライブラリが外から取りに行く（HF_HUB_OFFLINE では止まらない）ので、なければやめる
if rate != 12.5 and not os.path.isfile(os.path.expanduser("~/.cache/cpc/60k_epoch4-d0f474de.pt")):
    sys.exit("10 回の版の部品がない。tools/maai-bench/README.md のとおりに --rate 10 を一度実行する")

threading.Thread(target=read, daemon=True).start()
torch.set_num_threads(threads)
model = Maai(
    mode="bc", lang="jp", frame_rate=rate, context_len_sec=20, model_type="normal-ver2" if rate == 12.5 else "normal", device="cpu",
    audio_ch1=MaaiInput.Zero(), audio_ch2=MaaiInput.Zero(),
    mimi_onnx_cpu_intra_threads=threads, mimi_onnx_cpu_inter_threads=1,
)
silence = np.zeros(round(16000 / rate), dtype=np.float32)  # NEMU. の側は無音
print("ready", file=sys.stderr, flush=True)
frames.clear()
while True:
    came.wait()
    came.clear()
    while frames:
        model.process(np.frombuffer(frames.popleft(), dtype="<f4").copy(), silence)
        while not model.result_dict_queue.empty():
            print(f"{model.result_dict_queue.get()['p_bc']:.4f}", file=out, flush=True)
