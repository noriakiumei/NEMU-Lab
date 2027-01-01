"""MaAI の相づちの予測（vap_bc_jp・12.5 Hz）が、この PC で間に合うかを測る（#348）。

1 回ぶんの音（12.5 回/秒なら 80 ミリ秒）を実際の速さで渡し、1 回の計算の時間・CPU・メモリを出す。
音は作った雑音（計算の時間は、音の中身でほとんど変わらない）。本人の声は使わない・残さない。

    python bench.py                 # スレッド数 1・2・4 を順に測る（各 20 秒の準備 + 60 秒）
    python bench.py --threads 2     # 1 つだけ
    python bench.py --rate 10       # 1 秒に 10 回の版（1 回 100 ミリ秒まで）
"""

import argparse
import json
import os
import platform
import subprocess
import sys
import time

# 1 秒に何回計算するか → 使える版。12.5 は Mimi、10・5 は CPC で音を読み取る（中の部品が違う）
KINDS = {12.5: "normal-ver2", 10: "normal", 5: "normal"}


def one(threads: int, warmup: float, seconds: float, rate: float) -> dict:
    frame = round(16000 / rate)
    period = frame / 16000
    import numpy as np
    import psutil

    me = psutil.Process()
    rss = lambda: round(me.memory_info().rss / 2**20)
    memory = {"python": rss()}

    import torch
    from maai import Maai, MaaiInput

    torch.set_num_threads(threads)
    memory["import"] = rss()
    started = time.perf_counter()
    model = Maai(
        mode="bc", lang="jp", frame_rate=rate, context_len_sec=20, model_type=KINDS[rate], device="cpu",
        audio_ch1=MaaiInput.Zero(), audio_ch2=MaaiInput.Zero(),
        mimi_onnx_cpu_intra_threads=threads, mimi_onnx_cpu_inter_threads=1,
    )
    load_seconds = time.perf_counter() - started
    memory["loaded"] = rss()

    random = np.random.default_rng(0)
    silence = np.zeros(frame, dtype=np.float32)  # 相手（NEMU.）の側は無音

    def voice(i):  # 3 秒鳴って 0.5 秒とぎれる、声の大きさの雑音
        return (random.standard_normal(frame) * (0.05 if (i * period) % 3.5 < 3 else 0.0005)).astype(np.float32)

    times, peak = [], 0
    skip, count = round(warmup / period), round(seconds / period)
    due = time.perf_counter()
    for i in range(skip + count):
        if i == skip:
            cpu0, wall0 = sum(me.cpu_times()[:2]), time.perf_counter()
        time.sleep(max(0, due - time.perf_counter()))
        due += period
        x = voice(i)
        t = time.perf_counter()
        model.process(x, silence)
        if i >= skip:
            times.append((time.perf_counter() - t) * 1000)
            peak = max(peak, rss())
    cpu = sum(me.cpu_times()[:2]) - cpu0
    wall = time.perf_counter() - wall0
    memory["peak"] = peak

    ms = np.array(times)
    return {
        "rate": rate,
        "limit_ms": round(period * 1000),
        "threads": threads,
        "calls": len(times),
        "results": model.result_dict_queue.qsize(),
        "ms": {name: round(float(np.percentile(ms, q)), 1) for name, q in (("median", 50), ("p95", 95), ("p99", 99), ("max", 100))},
        "over_limit": int((ms > period * 1000).sum()),
        "cpu_cores": round(cpu / wall, 2),  # 1.0 = 1 コアを使い続ける量
        "cpu_percent_of_pc": round(cpu / wall / os.cpu_count() * 100, 1),
        "memory_mb": memory,
        "load_seconds": round(load_seconds, 1),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--threads", type=int)
    parser.add_argument("--rate", type=float, choices=KINDS, default=12.5)
    parser.add_argument("--warmup", type=float, default=22)  # 文脈の 20 秒がいっぱいになるまで
    parser.add_argument("--seconds", type=float, default=60)
    args = parser.parse_args()
    if args.threads:
        print("RESULT " + json.dumps(one(args.threads, args.warmup, args.seconds, args.rate)), flush=True)
        return
    import importlib.metadata as meta

    print(json.dumps({
        "os": platform.platform(), "cpu": platform.processor(), "cores": os.cpu_count(), "python": platform.python_version(),
        "versions": {name: meta.version(name) for name in ("maai", "torch", "onnxruntime-gpu", "transformers") if any(d.metadata["Name"] == name for d in meta.distributions())},
    }, ensure_ascii=False))
    for threads in (1, 2, 4):  # メモリを混ぜないため、1 つずつ別のプロセスで
        run = subprocess.run([sys.executable, __file__, "--threads", str(threads), "--warmup", str(args.warmup), "--seconds", str(args.seconds), "--rate", str(args.rate)], capture_output=True, text=True, encoding="utf-8", errors="replace", env={**os.environ, "PYTHONIOENCODING": "utf-8"})
        lines = [line[7:] for line in run.stdout.splitlines() if line.startswith("RESULT ")]
        print(lines[0] if lines else f"threads={threads} failed:\n{run.stdout[-1500:]}\n{run.stderr[-3000:]}", flush=True)


if __name__ == "__main__":
    main()
