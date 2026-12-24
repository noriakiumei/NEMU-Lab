"""Drive the voice worker as the app does (NEMU-Lab #12): a made-up chat answer goes in, and the stages, the mouth
shapes and the times come out. For checking the local voice without the app and without an AI.

    python tools/voice/try_worker.py <speech home> [--volume 0.6] [--engine speechcpp|irodori] [--irodori <folder>]
                                     [--stop making|playing] [--text "..."] [--twice]

Sound plays on this PC (--volume 0 keeps it silent; the mouth shapes still come). Nothing leaves this PC:
the worker gets no ElevenLabs key. --stop sends the app's stop while the line is made or while it plays,
then sends another answer. --twice sends the answer again (the second time the model is already loaded)."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Thread
import time

REPO = Path(__file__).resolve().parents[2]
ASSETS = REPO / "app/src-tauri/voice"
ANSWER = "おかえり。今日は何をしてたの？"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("--volume", type=float, default=0.6)
    parser.add_argument("--engine", default="speechcpp")
    parser.add_argument("--irodori", type=Path)
    parser.add_argument("--stop", choices=["making", "playing"])
    parser.add_argument("--text", default=ANSWER)
    parser.add_argument("--twice", action="store_true")
    parser.add_argument("--cache", type=Path)
    args = parser.parse_args()
    root = args.irodori or args.home
    environment = dict(
        os.environ, NEMU_VOICE_ENGINE=args.engine, NEMU_SPEECH_EXE=str(args.home / "bin/speech.exe"),
        NEMU_SPEECH_MODEL=str(next((found for step in (2, 4) for found in (args.home / "models").glob(f"*PDD-{step}step*Q8_0.gguf")), "")),
        NEMU_SPEECH_CACHE=str(args.cache or args.home / "cache"), NEMU_VOICE_TIMING="1", SPEECH_NO_UPDATE_CHECK="1",
        HF_HOME=str(root / "hf-cache"), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", OPENBLAS_NUM_THREADS="1",
    )
    worker = subprocess.Popen(
        [sys.executable, "-I", "-X", "utf8", "-B", "-u", str(ASSETS / "irodori_voice.py"), str(root), str(ASSETS)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf-8", env=environment, cwd=root,
    )
    started = time.monotonic()
    seen = []

    def read():
        for line in worker.stdout:
            at = round(time.monotonic() - started, 2)
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if "lip" in message and message["lip"]:
                message = {"lip": {"speaker": message["lip"]["speaker"], "frames": len(message["lip"]["frames"])}}
            if "lipAt" in message:
                continue
            message.pop("at", None)
            seen.append((at, message))
            print(at, json.dumps(message, ensure_ascii=False), flush=True)

    Thread(target=read, daemon=True).start()

    def send(**message):
        print(round(time.monotonic() - started, 2), "→", json.dumps(message, ensure_ascii=False), flush=True)
        worker.stdin.write(json.dumps(message, ensure_ascii=False) + "\n")
        worker.stdin.flush()

    def wait(check, seconds=300):
        end = time.monotonic() + seconds
        while time.monotonic() < end and not any(check(message) for _, message in seen):
            time.sleep(0.01)

    def answer(text):
        del seen[:]
        send(type="chatStart")
        send(type="chatNext")
        send(type="chatFinish", text=text)

    send(type="cloud", key="", voice="", nelka="")
    send(type="volume", volume=args.volume)
    answer(args.text)
    if args.stop:
        wait(lambda m: str(m.get("stage", "")).startswith("声を作っている") if args.stop == "making" else m.get("event") == "play_start")
        time.sleep(0.5)
        send(type="chatStop")
        time.sleep(4)  # nothing of the old answer may come now
        answer("つぎの返事だよ。")
    wait(lambda m: m.get("stage") == "終わり")
    if args.twice:
        time.sleep(1)
        answer(args.text)
        wait(lambda m: m.get("stage") == "終わり")
    time.sleep(0.5)
    worker.stdin.close()
    worker.wait(timeout=20)
    print("worker exit", worker.returncode)


if __name__ == "__main__":
    main()
