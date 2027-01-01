"""Measure speech.cpp while other programs keep every core busy (NEMU-Lab #75), and when its pieces arrive (#69).

    python -B tools/voice/bench_busy.py <speech home> <result.json> --voice <voice file> [--device cpu] [--busy 12]
                                        [--priority normal] [--times 5] [--model FILE]

One model is loaded, then every line is made `--times` times. `--busy N` starts N loops at the normal priority just
for the lines (not for the load) and always ends them. `--limit` is how long the lines may take in all. Nothing is played and nothing leaves this PC. For each line:
seconds to its first piece, to its end, the length of its sound, and `lead`: how long the sound must be held back
from its first piece so that it never runs dry (0: the pieces come faster than they play). `start` is when the app
would start to play it (its end, when not before), and `pieces` when each piece came and how long it sounds."""
import argparse
import base64
import importlib.util
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import time

HERE = Path(__file__).resolve().parents[2] / "app/src-tauri/voice/irodori_voice.py"
LINES = {
    "short": "おかえり。",
    "normal": "今日は何をしてたの？",
    "long": "今日はね、朝からずっとひなたにいて、雲が流れていくのを見ていたら、いつのまにか眠っちゃってたんだ。",
}


# ends by itself too, in case this tool is killed
LOOP = "import sys, time\nend = time.time() + float(sys.argv[1])\nwhile time.time() < end: pass"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--voice", type=Path, required=True)
    parser.add_argument("--model", default="Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--busy", type=int, default=0)
    parser.add_argument("--priority", default="above", choices=("above", "normal"))
    parser.add_argument("--times", type=int, default=5)
    parser.add_argument("--limit", type=float, default=60)
    parser.add_argument("--lines", default="short,normal,long")
    args = parser.parse_args()
    os.environ["NEMU_SPEECH_PRIORITY"] = args.priority
    spec = importlib.util.spec_from_file_location("irodori_voice", HERE)
    voice = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(voice)

    began = time.monotonic()
    engine = voice.SpeechCppProcess(args.home / "bin/speech.exe", args.home / "models" / args.model, args.voice, device=args.device)
    result = {"device": engine.device, "busy": args.busy, "priority": args.priority, "load": round(time.monotonic() - began, 2), "lines": {}}
    arrived = []
    listen = engine.next_message

    def next_message(seconds):
        message = listen(seconds)
        if message.get("type") == "chunk":
            arrived.append((time.monotonic(), len(base64.b64decode(message["pcm"])) / 2 / 48000))
        return message

    engine.next_message = next_message
    begun = []  # when the app would start to play the line (`early`); at its end when never asked
    loops = []
    try:
        engine.render("うん。", "neutral")  # the first line after the load is slower than the rest
        loops += [subprocess.Popen([sys.executable, "-I", "-c", LOOP, str(args.limit + 5)],
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)) for _ in range(args.busy)]
        time.sleep(1)
        until = time.monotonic() + args.limit
        for name in args.lines.split(","):
            rows = result["lines"][name] = []
            for _ in range(args.times):
                del arrived[:], begun[:]
                before, started = voice.cpu_times(), time.monotonic()
                engine.line_seconds = max(1, until - started)
                if started >= until:
                    raise TimeoutError
                try:
                    engine.render(LINES[name], "neutral", early=lambda: begun.append(time.monotonic()))
                except TimeoutError:
                    rows.append({"timeout": round(time.monotonic() - started, 1)})
                    raise
                end = time.monotonic() - started
                busy = voice.cpu_busy(before, voice.cpu_times())
                first, sound, lead = arrived[0][0], 0.0, 0.0
                for at, seconds in arrived:
                    lead = max(lead, at - first - sound)  # this piece must be there when the ones before it have played
                    sound += seconds
                rows.append({"first": round(first - started, 2), "end": round(end, 2),
                             "start": round(begun[0] - started if begun else end, 2), "sound": round(sound, 2),
                             "lead": round(lead, 2), "cpu": round(busy, 2),
                             "pieces": [(round(at - started, 2), round(seconds, 2)) for at, seconds in arrived]})
    except TimeoutError:
        result["stopped"] = "timeout"
    finally:
        for loop in loops:
            loop.kill()
        engine.close()
    for name, rows in result["lines"].items():
        good = [row for row in rows if "end" in row]
        if good:
            print(args.device, f"busy={args.busy}", args.priority, name, f"n={len(good)}", *(
                f"{key}={statistics.median(row[key] for row in good):.2f}/{max(row[key] for row in good):.2f}"
                for key in ("first", "start", "end", "sound", "lead", "cpu")), flush=True)
    if "stopped" in result:
        print("stopped: timeout", flush=True)
    args.out.write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    main()
