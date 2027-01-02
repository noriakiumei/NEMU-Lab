"""Measure how long NEMU. takes from the end of speech to its text, with and without the words shown while talking
(NEMU-Lab #367). It replays public recordings in real time and runs sherpa-onnx the way app/src-tauri/src/hear.rs does.

    python -m venv <venv> && <venv>\\Scripts\\pip install sherpa-onnx==2.0.4 numpy soundfile
    python tools/voice/bench_hear.py <model folder> <work folder> --config full:2 --config last6:2

<model folder> holds encoder.int8.onnx, decoder.onnx, joiner.onnx and tokens.txt (Haas-ja-v1.5, hear\\haas-ja-v1.5).
<work folder> gets the FLEURS recordings (google/fleurs, CC BY 4.0, downloaded once, about 180 MB) and result.json.
Keep it outside the repository. Nothing is recorded from the microphone and nothing is sent anywhere.

A config is <words>:<threads>[:nospin]. <words> is what is transcribed every 0.7 s while talking:
off (nothing), full (from the start, as main f0dddf0 does) or last<seconds> (only the latest seconds)."""
import argparse
import json
import os
from pathlib import Path
import shlex
import statistics
import subprocess
import sys
import tarfile
import threading
import time
import urllib.request

import numpy as np

RATE = 16_000
FLEURS = "https://huggingface.co/datasets/google/fleurs/resolve/main/data/ja_jp/"
# The same timings as hear.rs and hear/pause.rs
WORDS_FIRST, WORDS_EVERY, PAUSE, ENDING_SECONDS = 1.0, 0.7, 0.9, 8.0


def fleurs(work: Path) -> list[np.ndarray]:
    folder = work / "fleurs"
    if not (folder / "dev").is_dir():
        folder.mkdir(parents=True, exist_ok=True)
        archive = folder / "dev.tar.gz"
        urllib.request.urlretrieve(FLEURS + "audio/dev.tar.gz", archive)
        with tarfile.open(archive) as tar:
            tar.extractall(folder, filter="data")
    return [read(path) for path in sorted((folder / "dev").glob("*.wav"))]


def read(path: Path) -> np.ndarray:
    import soundfile  # FLEURS is 32-bit float, which the wave module cannot read

    sound, rate = soundfile.read(path, dtype="float32")
    if rate != RATE or sound.ndim != 1:
        sys.exit(f"16 kHz mono is expected: {path}")
    return sound


def trim(sound: np.ndarray) -> np.ndarray:
    """Cut the silence before and after, so that the end of the file is the end of speech."""
    frame = RATE // 50
    loud = np.array([np.sqrt(np.mean(sound[i:i + frame] ** 2)) for i in range(0, len(sound) - frame, frame)])
    voiced = np.flatnonzero(loud > loud.max() * 0.05)
    return sound[voiced[0] * frame:(voiced[-1] + 1) * frame] if len(voiced) else sound


def utterances(recordings: list[np.ndarray], lengths: list[float], each: int) -> list[np.ndarray]:
    """Join recordings with 0.4 s between them (shorter than the pause that ends a turn) up to each length."""
    source = iter([trim(r) for r in recordings])
    made = []
    for _ in range(each):
        for seconds in lengths:
            parts = []
            while sum(len(p) for p in parts) < seconds * RATE:
                parts += [next(source), np.zeros(int(0.4 * RATE), np.float32)]
            made.append(trim(np.concatenate(parts)[:int(seconds * RATE)]))
    return made


def prepared(sound: np.ndarray) -> np.ndarray:
    """hear.rs `prepared`: raise a quiet voice, and add silence before and after."""
    frame = RATE // 100
    levels = sorted(float(np.sqrt(np.mean(sound[i:i + frame] ** 2))) for i in range(0, len(sound), frame))
    voice = levels[min(len(levels) * 95 // 100, len(levels) - 1)] if levels else 0.12
    gain = min(max(0.12 / max(voice, 1e-6), 1.0), 30.0)
    return np.concatenate([np.zeros(RATE // 4, np.float32), np.clip(sound * gain, -1, 1), np.zeros(RATE // 2, np.float32)])


def load(model: Path, work: Path, threads: int, spin: bool):
    import sherpa_onnx

    provider = "cpu"
    if not spin:
        config = work / "nospin.config"
        config.write_text("SessionConfig.session.intra_op.allow_spinning=0\n", encoding="utf-8")
        provider = f"cpu:{config}"
    return sherpa_onnx.OfflineRecognizer.from_transducer(
        encoder=str(model / "encoder.int8.onnx"), decoder=str(model / "decoder.onnx"), joiner=str(model / "joiner.onnx"),
        tokens=str(model / "tokens.txt"), num_threads=threads, feature_dim=128, model_type="nemo_transducer", provider=provider)


def transcribe(recognizer, sound: np.ndarray) -> str:
    stream = recognizer.create_stream()
    stream.accept_waveform(RATE, prepared(sound))
    recognizer.decode_stream(stream)
    return stream.result.text


def wait_until(moment: float):
    time.sleep(max(0.0, moment - time.perf_counter()))


def turn(recognizer, sound: np.ndarray, words: str) -> dict:
    """One turn in real time. Returns the seconds of the final transcription and from the end of speech to its text."""
    seconds = len(sound) / RATE
    busy = threading.Lock()
    partials, threads = [], []

    def partial(part):
        since = time.perf_counter()
        transcribe(recognizer, part)
        partials.append(time.perf_counter() - since)
        busy.release()

    start = time.perf_counter()
    at = WORDS_FIRST
    while words != "off" and at < seconds:
        wait_until(start + at)
        # As words_so_far does: skip this time if the last one is still running
        if busy.acquire(blocking=False):
            part = sound[:int(at * RATE)]
            if words.startswith("last"):
                part = part[-int(float(words[4:]) * RATE):]
            threads.append(threading.Thread(target=partial, args=(part,)))
            threads[-1].start()
        at += WORDS_EVERY
    wait_until(start + seconds + PAUSE)
    # The pause: the whole turn (prepare_early) and its last 8 s (check_ending) at the same time
    ending = threading.Thread(target=transcribe, args=(recognizer, sound[-int(ENDING_SECONDS * RATE):]))
    ending.start()
    since = time.perf_counter()
    text = transcribe(recognizer, sound)
    done = time.perf_counter()
    for thread in [ending, *threads]:
        thread.join()
    return {"audio": seconds, "decode": done - since, "text_after": done - start - seconds, "partials": len(partials),
            "partial_max": max(partials, default=0.0), "letters": len(text)}


def percentile(values: list[float], part: float) -> float:
    ordered = sorted(values)
    at = (len(ordered) - 1) * part
    low = int(at)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (at - low)


def summary(turns: list[dict]) -> dict:
    return {f"{name}_{label}": round(value, 2) for name in ("decode", "text_after") for label, value in (
        ("median", statistics.median(t[name] for t in turns)), ("p90", percentile([t[name] for t in turns], 0.9)))}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model", type=Path)
    parser.add_argument("work", type=Path)
    parser.add_argument("--config", action="append", required=True)
    parser.add_argument("--lengths", type=float, nargs="+", default=[3, 8, 15, 30])
    parser.add_argument("--each", type=int, default=3, help="turns for each length")
    parser.add_argument("--load", type=int, default=0, help="busy processes running during the turns")
    parser.add_argument("--load-cmd", help="a command run again and again during the turns (the voice synthesis bench)")
    args = parser.parse_args()
    args.work.mkdir(parents=True, exist_ok=True)
    sounds = utterances(fleurs(args.work), args.lengths, args.each)

    stop = threading.Event()
    busy = [subprocess.Popen([sys.executable, "-c", "while True: pass"]) for _ in range(args.load)]
    if args.load_cmd:
        def repeat():
            while not stop.is_set():
                if subprocess.run(shlex.split(args.load_cmd, posix=os.name != "nt"), stdout=subprocess.DEVNULL).returncode:
                    print("--load-cmd failed: these numbers are without that load", file=sys.stderr)
                    return
        threading.Thread(target=repeat, daemon=True).start()
    results = []
    try:
        for config in args.config:
            words, threads, *rest = config.split(":")
            recognizer = load(args.model, args.work, int(threads), spin="nospin" not in rest)
            transcribe(recognizer, sounds[0])  # the first run is slower and is not counted
            cpu, since = time.process_time(), time.perf_counter()
            turns = [turn(recognizer, sound, words) for sound in sounds]
            result = {"config": config, "load": args.load, "load_cmd": bool(args.load_cmd), **summary(turns),
                      "cpu_cores": round((time.process_time() - cpu) / (time.perf_counter() - since), 2), "turns": turns}
            results.append(result)
            print(json.dumps({k: v for k, v in result.items() if k != "turns"}), flush=True)
            (args.work / "result.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
            del recognizer
    finally:
        stop.set()
        for process in busy:
            process.kill()


if __name__ == "__main__":
    main()
