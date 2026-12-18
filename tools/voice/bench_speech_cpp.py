"""Measure speech.cpp as NEMU.'s local voice on this PC (NEMU-Lab #12), and save the lines to listen to.

    python tools/voice/bench_speech_cpp.py <speech home> <folder for the result> [--device cpu] [--runs 5]

<speech home> holds bin\\speech.exe and models\\Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf (docs/voice.md).
It uses the same class as the app (app/src-tauri/voice/irodori_voice.py: SpeechCppProcess), the reference voice in
the repository, and made-up lines only. Nothing is played and nothing leaves this PC.
The result folder gets the WAVE files and result.json. Keep it outside the repository: voices are not committed."""
import argparse
import ctypes
from ctypes import wintypes
import importlib.util
import io
import json
import os
from pathlib import Path
import statistics
import sys
from threading import Thread
import time
import wave as wav

REPO = Path(__file__).resolve().parents[2]
VOICE = REPO / "app/src-tauri/voice"
spec = importlib.util.spec_from_file_location("irodori_voice", VOICE / "irodori_voice.py")
voice = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = voice
spec.loader.exec_module(voice)

# Made-up lines. The first two are the mock answer of VOICE.md.
LINES = [
    "おかえり。",
    "今日は何をしてたの？",
    "んー、ネムはさっきまで、ひなたでうとうとしてたよ。",
    "それ、ちょっと気になるな。もう少しくわしく教えて？",
    "わかった。じゃあ、あとで一緒に見てみよう。",
]
LONG = "今日はね、朝からずっと窓のそばにいて、雲が流れていくのを見ていたら、いつのまにか眠ってしまっていたんだ。"


class Counters(ctypes.Structure):
    _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]


class Process:
    """Memory and CPU time of a child process (Windows)."""

    def __init__(self, child):
        self.handle = wintypes.HANDLE(int(child._handle))
        self.cores = os.cpu_count() or 1

    def memory(self):
        counters = Counters(cb=ctypes.sizeof(Counters))
        ctypes.windll.psapi.GetProcessMemoryInfo(self.handle, ctypes.byref(counters), counters.cb)
        return {"working_set_mb": round(counters.WorkingSetSize / 2**20), "peak_working_set_mb": round(counters.PeakWorkingSetSize / 2**20),
                "private_mb": round(counters.PagefileUsage / 2**20)}

    def cpu_seconds(self):
        times = [wintypes.FILETIME() for _ in range(4)]
        ctypes.windll.kernel32.GetProcessTimes(self.handle, *(ctypes.byref(t) for t in times))
        return sum(((t.dwHighDateTime << 32) | t.dwLowDateTime) / 1e7 for t in times[2:])

    def cpu_percent(self, work):
        """work() runs; the share of the whole machine's CPU (all cores = 100) the process used meanwhile."""
        cpu, started = self.cpu_seconds(), time.monotonic()
        result = work()
        elapsed = time.monotonic() - started
        return result, round((self.cpu_seconds() - cpu) / elapsed / self.cores * 100, 2) if elapsed else 0.0


def seconds_of(data):
    with wav.open(io.BytesIO(data)) as clip:
        return clip.getnframes() / clip.getframerate()


def timed(engine, text):
    started = time.monotonic()
    data = engine.render(text, "neutral")
    took = time.monotonic() - started
    return data, took, seconds_of(data)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--threads", type=int)
    args = parser.parse_args()
    exe, model = args.home / "bin/speech.exe", args.home / "models" / voice.SPEECH_MODEL
    args.out.mkdir(parents=True, exist_ok=True)
    result = {"device": args.device, "cores": os.cpu_count(), "model": model.name, "decoder": voice.SPEECH_DECODER}

    # The voice file is made once from the reference recording (the app keeps it in its cache folder).
    started = time.monotonic()
    made = not any((args.out / "speech-voice").glob("*.voice.gguf"))
    voice_file = voice.speech_voice_file(exe, model, VOICE / "sample.wav", args.out)
    if made:
        result["voice_file_seconds"] = round(time.monotonic() - started, 2)
    result["threads"] = args.threads or voice.speech_threads()

    started = time.monotonic()
    engine = voice.SpeechCppProcess(exe, model, voice_file, device=args.device, threads=args.threads)
    result["load_seconds"] = round(time.monotonic() - started, 2)
    result["version"] = engine.version
    process = Process(engine.child)
    result["memory_after_load"] = process.memory()

    # The first line after loading, then every line: time to the whole clip (the app plays a clip when it is whole).
    lines = []
    for index, text in enumerate(LINES + [LONG]):
        (data, took, length), cpu = process.cpu_percent(lambda: timed(engine, text))
        (args.out / f"line-{index + 1}.wav").write_bytes(data)
        lines.append({"text": text, "seconds": round(took, 2), "audio_seconds": round(length, 2), "rtf": round(took / length, 3), "cpu_percent": cpu})
    result["lines"] = lines
    result["first_line_seconds"] = lines[0]["seconds"]

    # The same short line again and again (the app's cache is not used here): how steady it is.
    repeats = [timed(engine, LINES[1])[1:] for _ in range(args.runs)]
    result["repeat"] = {
        "text": LINES[1], "runs": args.runs,
        "median_seconds": round(statistics.median(took for took, _ in repeats), 2),
        "max_seconds": round(max(took for took, _ in repeats), 2),
        "median_rtf": round(statistics.median(took / length for took, length in repeats), 3),
    }

    # 20 lines in a row: nothing fails and the memory does not keep growing.
    before = process.memory()
    (failed, cpu) = process.cpu_percent(lambda: sum(1 for i in range(20) if not timed(engine, LINES[i % len(LINES)])[0]))
    result["in_a_row"] = {"lines": 20, "failed": failed, "cpu_percent": cpu, "memory_before": before, "memory_after": process.memory()}

    # Stop while a line is made: how soon the engine says it stopped, and that it reads the next line.
    stops = []
    for delay in (0.2, 0.5, 1.0):
        asked = []
        Thread(target=lambda: (time.sleep(delay), asked.append(time.monotonic()), engine.cancel()), daemon=True).start()
        try:
            engine.render(LONG, "neutral")
            stops.append({"after": delay, "stopped_in": None})  # it finished before the stop
        except voice.Cancelled:
            stops.append({"after": delay, "stopped_in": round(time.monotonic() - asked[0], 3)})
    result["stop"] = stops
    result["after_stop_seconds"] = round(timed(engine, LINES[0])[1], 2)

    # Waiting with the model loaded.
    _, idle = process.cpu_percent(lambda: time.sleep(10))
    result["idle_cpu_percent"] = idle
    result["memory_idle"] = process.memory()
    engine.close()
    result["left_running"] = engine.child.poll() is None

    (args.out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
