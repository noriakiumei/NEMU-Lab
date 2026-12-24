"""A stand-in for `speech worker` of speech.cpp (docs/worker.md, protocol 4), for tests without the model.

FAKE_SPEECH_MODE: "ok" (default), "fatal" (cannot start), "hang" (never answers a line), "crash" (exits during a line),
"late" (exits after the first pieces of a line),
"old" (another protocol). FAKE_SPEECH_STEP is the seconds between the pieces of a line (default 0.01).
Each line is 5 chunks of 0.1 s of a 220 Hz tone at 48 kHz. The command line is written to stderr."""
import base64
import json
import math
import os
import struct
import sys
from threading import Event, Lock, Thread
import time

MODE = os.environ.get("FAKE_SPEECH_MODE", "ok")
STEP = float(os.environ.get("FAKE_SPEECH_STEP", "0.01"))
CHUNK = struct.pack("<4800h", *(int(8000 * math.sin(2 * math.pi * 220 * i / 48000)) for i in range(4800)))
out_lock = Lock()


def say(**message):
    with out_lock:
        print(json.dumps(message, ensure_ascii=False), flush=True)


def main():
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(sys.argv[1:], ensure_ascii=False), file=sys.stderr, flush=True)
    if MODE == "fatal":
        say(type="fatal", error={"code": "model_file", "option": None, "message": "no such file"})
        sys.exit(1)
    say(type="ready", protocol=3 if MODE == "old" else 4, version="0.19.0", defaults={}, model={})
    cancelled = {}
    queue = []
    wake = Event()

    def listen():
        for line in sys.stdin:
            message = json.loads(line)
            if message["type"] == "cancel":
                cancelled.setdefault(message["id"], Event()).set()
            else:
                queue.append(message)
            wake.set()
        os._exit(0)

    Thread(target=listen, daemon=True).start()
    while True:
        wake.wait()
        wake.clear()
        while queue:
            request = queue.pop(0)
            stop = cancelled.setdefault(request["id"], Event())
            if MODE == "hang":
                time.sleep(3600)
            if MODE == "crash":
                os._exit(3)
            for seq in range(5):
                if stop.wait(STEP):
                    break
                say(type="chunk", id=request["id"], seq=seq, pcm=base64.b64encode(CHUNK).decode("ascii"))
                if MODE == "late" and seq == 2:
                    os._exit(3)
            if stop.is_set():
                say(type="cancelled", id=request["id"])
            else:
                say(type="end", id=request["id"], seed=1, samples=24000, stop="complete")


if __name__ == "__main__":
    main()
