"""Can Haas-ja-v1.5 transcribe while the user is talking on this PC? (NEMU-Lab #368). Measures only; the app is not changed.

    git clone https://github.com/third-intelligence/Haas-ASR <repo>          (Apache-2.0)
    hf download third-intelligence/Haas-ja-v1.5-ONNX --include "Haas-ja-v1.5-int8/*" --local-dir <models>
    python -m venv <venv> && <venv>\\Scripts\\pip install onnxruntime numpy soundfile psutil
    python tools/voice/bench_hear_stream.py stream <models>\\Haas-ja-v1.5-int8 <work folder> --repo <repo>

For today's way (the whole turn at once), use a venv with sherpa-onnx==2.0.4 numpy soundfile psutil and
    python tools/voice/bench_hear_stream.py sherpa <hear\\haas-ja-v1.5 folder> <work folder>
(the two engines bring their own ONNX Runtime, so each runs in its own process.)

Public FLEURS recordings are replayed in real time; the microphone is not used. <work folder> is the one of
bench_hear.py: keep it outside the repository."""
import argparse
import csv
import json
from pathlib import Path
import statistics
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.request

import numpy as np

from bench_hear import FLEURS, PAUSE, RATE, load, percentile, read, transcribe, trim, wait_until

PIECE = 0.16  # seconds of sound handed over at a time


def sentences(work: Path, count: int) -> list[tuple[np.ndarray, str]]:
    folder = work / "fleurs"
    tsv = folder / "dev.tsv"
    if not tsv.is_file():
        urllib.request.urlretrieve(FLEURS + "dev.tsv", tsv)
    with open(tsv, encoding="utf-8") as table:
        said = {row[1]: row[2] for row in csv.reader(table, delimiter="\t", quoting=csv.QUOTE_NONE)}
    paths, seen = [], set()
    for path in sorted((folder / "dev").glob("*.wav")):
        if said.get(path.name) and said[path.name] not in seen:
            seen.add(said[path.name])
            paths.append(path)
    return [(trim(read(path)), said[path.name]) for path in paths[:count]]


def letters(text: str) -> str:
    return "".join(c for c in unicodedata.normalize("NFKC", text).lower() if unicodedata.category(c)[0] in "LN")


def errors(right: str, heard: str) -> int:
    row = list(range(len(heard) + 1))
    for i, a in enumerate(right, 1):
        last, row[0] = row[0], i
        for j, b in enumerate(heard, 1):
            last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (a != b))
    return row[-1]


def stream_turn(asr, sound: np.ndarray) -> dict:
    """The sound arrives piece by piece and each step runs as soon as it can. The text is closed after the pause."""
    seconds = len(sound) / RATE
    session = asr.make_stream_session()
    piece = int(PIECE * RATE)
    whole = np.concatenate([sound, np.zeros(int(PAUSE * RATE), np.float32)])
    start = time.perf_counter()
    work = 0.0
    behind = 0.0  # how far the steps lag behind the sound when speech ends
    for i in range(0, len(whole), piece):
        arrives = start + min(i + piece, len(whole)) / RATE
        wait_until(arrives)
        since = time.perf_counter()
        session.push(whole[i:i + piece])
        while session.step():
            pass
        work += time.perf_counter() - since
        if i < len(sound) <= i + piece:
            behind = time.perf_counter() - arrives
    since = time.perf_counter()
    text = session.flush()
    done = time.perf_counter()
    work += done - since
    return {"audio": seconds, "decode": done - since, "text_after": done - start - seconds, "behind": behind,
            "load_ratio": work / (seconds + PAUSE), "text": text}


def whole_turn(recognizer, sound: np.ndarray) -> dict:
    """Today's way: everything at once, starting after the pause."""
    seconds = len(sound) / RATE
    time.sleep(PAUSE)
    since = time.perf_counter()
    text = transcribe(recognizer, sound)
    took = time.perf_counter() - since
    return {"audio": seconds, "decode": took, "text_after": PAUSE + took, "text": text}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("engine", choices=["stream", "sherpa"])
    parser.add_argument("model", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--repo", type=Path, help="the Haas-ASR repository (stream)")
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--count", type=int, default=30, help="sentences")
    parser.add_argument("--load", type=int, default=0, help="busy processes running during the turns")
    parser.add_argument("--load-cmd", help="a command run again and again during the turns (the voice synthesis bench)")
    args = parser.parse_args()
    args.work.mkdir(parents=True, exist_ok=True)
    if not (args.work / "fleurs" / "dev").is_dir():
        sys.exit("Run bench_hear.py first: it downloads the recordings.")
    import psutil

    me = psutil.Process()
    before = me.memory_info().rss
    if args.engine == "stream":
        sys.path.append(str(args.repo))
        from ondevice.onnx.run import OnnxTranscriber

        asr = OnnxTranscriber(args.model, provider="cpu", threads=args.threads)
        run = lambda sound: stream_turn(asr, sound)
    else:
        recognizer = load(args.model, args.work, args.threads, spin=True)
        run = lambda sound: whole_turn(recognizer, sound)
    spoken = sentences(args.work, args.count)
    run(spoken[0][0])  # the first run loads and is not counted

    stop = threading.Event()
    busy = [subprocess.Popen([sys.executable, "-c", "while True: pass"]) for _ in range(args.load)]
    if args.load_cmd:
        import os
        import shlex

        def repeat():
            while not stop.is_set():
                if subprocess.run(shlex.split(args.load_cmd, posix=os.name != "nt"), stdout=subprocess.DEVNULL).returncode:
                    print("--load-cmd failed: these numbers are without that load", file=sys.stderr)
                    return
        threading.Thread(target=repeat, daemon=True).start()
    turns, wrong, total = [], 0, 0
    try:
        for sound, right in spoken:
            turn = run(sound)
            wrong += errors(letters(right), letters(turn.pop("text")))
            total += len(letters(right))
            turns.append(turn)
    finally:
        stop.set()
        for process in busy:
            process.kill()

    result = {"engine": args.engine, "threads": args.threads, "load": args.load, "load_cmd": bool(args.load_cmd),
              "turns": len(turns), "cer": round(100 * wrong / total, 2),
              "memory_mb": round((me.memory_info().rss - before) / 1e6)}
    for name in ("decode", "text_after", "behind", "load_ratio"):
        if name in turns[0]:
            result[f"{name}_median"] = round(statistics.median(t[name] for t in turns), 2)
            result[f"{name}_p90"] = round(percentile([t[name] for t in turns], 0.9), 2)
    print(json.dumps(result))
    with open(args.work / "stream.jsonl", "a", encoding="utf-8") as out:
        out.write(json.dumps(result) + "\n")


if __name__ == "__main__":
    main()
