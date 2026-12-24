"""Make and compare candidates for NEMU.'s second voice ("パターン2") on this PC, for the owner to review by ear.

    python -B tools/voice/pattern2_lab.py voices <speech home> <lab> --material <folder of the 3-minute sample>
    python -B tools/voice/pattern2_lab.py teach  <speech home> <lab> --full <the full model .gguf>
    python -B tools/voice/pattern2_lab.py render <speech home> <lab> <P1|F|K|T|T4|H> [--full ..] [--asr ..] [--f-reference ..]

The candidates (all read tools/voice/pattern2_lines.json; the new ones speak by acting.py and shape.py):
  P1  the first voice as the app says it now (2-step model, voice 14, the app's feelings)
  F   the candidate the owner turned down (2-step model, three takes of voice 14, tags only): needs --f-reference
  K   the 2-step model with clips of the 3-minute sample as references, a mix for each feeling (`voices`)
  T   the 2-step model with references the full model acted in each feeling (`teach`)
  T4  as T on the 4-step model
  H   the full model (40 steps): asked in words too, and of a few readings the one nearest the plan is kept

`voices` and `teach` write voice files into <lab>/voices, `render` writes <lab>/clips/<candidate>/. The 3-minute
sample is 44 short recordings made on this PC with Irodori-TTS from voice 14 (the material the ElevenLabs voice
"NEMU." was cloned from); nothing that ElevenLabs made is read, measured or used by this tool. Nothing is played and
nothing leaves this PC. Keep <lab> outside the repository. numpy is needed; --asr (a recognition model of
speech.cpp) adds what was heard and is needed for a word that is lifted.
"""
import argparse
import base64
import json
import math
import os
from pathlib import Path
import queue
import re
import subprocess
import sys
from threading import Thread
import time

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / "app/src-tauri/voice"))
import acting  # noqa: E402
import delivery  # noqa: E402
import pattern_lab as lab  # noqa: E402
import patterns  # noqa: E402
import shape  # noqa: E402

RATE = lab.RATE
FILES = {"pdd2": "Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf", "pdd4": "Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf"}
MODEL_OF = {"P1": "pdd2", "F": "pdd2", "H": "v5", "K": "pdd2", "T": "pdd2", "T4": "pdd4"}
# the 3-minute sample's file names (as they were recorded) by the short names acting.REFERENCES uses
SAMPLE = {"calm": "ふつう", "sleepy": "眠い", "wake": "寝起き", "think": "考え中", "shy": "照れ", "glad": "少しうれしい", "sad": "しょんぼり",
          "hush": "小声", "flat": "あきれ", "care": "心配", "start": "おどろき", "explain": "説明"}


class Places:
    def __init__(self, args):
        self.home, self.lab = args.home, args.lab
        self.full, self.asr = getattr(args, "full", None), getattr(args, "asr", None)

    def model(self, name):
        return self.full if name == "v5" else self.home / "models" / FILES[name]

    def voice(self, name):
        return self.lab / "voices" / f"{name}.voice.gguf"


def run_speech(places, *arguments):
    return subprocess.run([str(places.home / "bin/speech.exe"), *map(str, arguments)], stdin=subprocess.DEVNULL, capture_output=True,
                          encoding="utf-8", env=dict(os.environ, SPEECH_NO_UPDATE_CHECK="1"))


def make_voice(places, name, recordings):
    """A voice file from recordings, in the order given (speech.cpp encodes each and joins them). Kept when it is there."""
    out = places.voice(name)
    out.parent.mkdir(parents=True, exist_ok=True)
    if not out.is_file():
        answer = run_speech(places, "voice", places.model("pdd2"), *recordings, out, "--threads", "8")
        if not out.is_file():
            raise RuntimeError(answer.stderr.strip())
    return out


class Worker(lab.Worker):
    """As lab.Worker, for any model: the full model has no lighter decoders to choose from."""

    def __init__(self, places, voices, model="pdd2", device="auto", log=None, threads=8):
        import queue
        from threading import Thread
        command = [str(places.home / "bin/speech.exe"), "worker", str(places.model(model)), "--device", device, "--threads", str(threads), "--no-warmup"]
        if model.startswith("pdd"):
            command += ["--codec-decoder", "w384-48k"]
        for name, file in voices.items():
            command += ["--add-voice", f"{name}={file}"]
        self.started = time.monotonic()
        self.child = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log or subprocess.DEVNULL, encoding="utf-8",
                                      env=dict(os.environ, SPEECH_NO_UPDATE_CHECK="1"), creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.lines = queue.Queue()
        Thread(target=self.read, daemon=True).start()
        ready = self.lines.get(timeout=600)
        if not ready or ready.get("type") != "ready":
            raise RuntimeError(f"speech.cpp did not start: {ready}")
        self.ready, self.ready_seconds, self.count = ready, time.monotonic() - self.started, 0

    def say(self, text, voice, **options):
        self.count += 1
        request, sent = str(self.count), time.monotonic()
        self.child.stdin.write(json.dumps(dict(type="synthesize", id=request, text=text, voice=voice, language="ja", **options), ensure_ascii=False) + "\n")
        self.child.stdin.flush()
        import base64
        first, pcm = None, []
        while True:
            message = self.lines.get(timeout=600)
            if message is None:
                raise RuntimeError("speech.cpp stopped")
            if message.get("id") != request:
                continue
            if message["type"] == "chunk":
                first = first or time.monotonic() - sent
                pcm.append(base64.b64decode(message["pcm"]))
            elif message["type"] == "end":
                break
            elif message["type"] != "progress":
                raise RuntimeError(f"speech.cpp: {message}")
        return {"first": round(first, 3), "whole": round(time.monotonic() - sent, 3)}, b"".join(pcm)


def hear(places, files):
    """{file name: the words speech.cpp's recognizer hears}, on the CPU. {} without --asr."""
    found = {}
    if not places.asr:
        return found
    for start in range(0, len(files), 40):
        answer = run_speech(places, "asr", places.asr, "--device", "cpu", "--format", "json", *files[start:start + 40])
        for line in answer.stdout.splitlines():
            try:
                row = json.loads(line)
                found[Path(row["file"]).name] = row["text"]
            except (ValueError, KeyError):
                pass
    return found


def tokens(places, path):
    """([(seconds, text)] of the words heard, the whole text)."""
    if not places.asr:
        return [], ""
    answer = run_speech(places, "asr", places.asr, "--device", "cpu", "--format", "json", "--timestamps", path)
    for line in answer.stdout.splitlines():
        try:
            row = json.loads(line)
            return [(t["start"], t["text"]) for t in row.get("tokens", []) if t["text"]], row["text"]
        except (ValueError, KeyError):
            pass
    return [], ""


F_STYLES = {  # the turned-down candidate's ways of speaking, as they were in patterns.py
    "neutral": ("relaxed, sleepy", "", 1.0), "joy": ("happy, bright", "", 1.0), "sad": ("sad, quiet", "", 1.05),
    "surprise": ("surprised", "", 1.0), "laugh": ("laughing through speech", "", 1.0), "shy": ("hesitant, shy", "", 1.0),
    "drowsy": ("sleepy, drowsy", "", 1.1), "pout": ("pouty, sulky", "", 1.0), "worry": ("worried, gentle", "", 1.0),
    "relief": ("relieved", "", 1.0), "cheer": ("warm, encouraging", "", 1.0),
}
SPLIT = re.compile(r"(?<=[。！？!?])(?=[^。！？!?」』）])")


def pcm(wave):
    return (np.clip(wave, -1, 1) * 32767).astype("<i2").tobytes()


def floats(data):
    return np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768


def as_app(worker, text, voice, styles, seed, returns):
    """A line the way the app says it: a sentence at a time, each in the feeling its words show."""
    sound, said, feelings, first, total = b"", [], [], None, 0.0
    for number, sentence in enumerate(part.strip() for part in SPLIT.split(text) if part.strip()):
        feeling = delivery.choose(sentence, delivery.Context(previous=tuple(feelings)))
        if returns and feeling in delivery.BRIGHT and feelings[-1:] and feelings[-1] in delivery.BRIGHT:
            feeling = "neutral"
        feeling = feeling if feeling in styles else "neutral"
        feelings.append(feeling)
        tag, caption, length = styles[feeling]
        options = {"duration_scale": round(length * delivery.LENGTH, 3), "seed": seed + number * 10}
        if caption:
            options["instructions"] = caption
        took, data = worker.say(f"[{tag}]{sentence}", voice, **options)
        tail = delivery.Tail(RATE, "sentence")
        sound += tail.feed(data) + tail.finish()
        first = took["first"] if first is None else first
        total += took["whole"]
        said.append(f"[{tag}]{sentence}")
    return sound, {"sent": " / ".join(said), "how": "", "first": first, "whole": round(total, 2), "tries": 1}


def word_span(found, word, length):
    """(start, end) in seconds of `word` (or its first character) among the heard words."""
    text = ""
    marks = []
    for start, piece in found:
        marks += [start] * len(piece)
        text += piece
    for candidate in (word, {"こころ": "心"}.get(word, word)):
        at = text.find(candidate)
        if at >= 0:
            end = at + len(candidate)
            return marks[at], (marks[end] if end < len(marks) else length)
    return None


def semitones(pitch, base):
    return float(12 * np.log2(pitch / base)) if pitch and base else 0.0


def acted_one(places, worker, line, kind, seed, tries, strength, scratch, teacher=()):
    """A line by the new plan. kind "full": the full model, which is asked in words too, and of several readings the
    one is kept whose lift over a plain reading is nearest the plan's (the model follows words by leaps, not by
    degrees). kind "fast": one reading, the acting carried by the reference (a second one only for a question that
    did not rise)."""
    state = acting.State(feeling=line.get("feeling", "neutral"), strength=line.get("strength", strength), then=line.get("then", ""))
    plan = acting.plan(line["text"], state, read=line.get("read"), drift=line.get("drift"), lift=line.get("lift", ""))
    spoken = plan.read[plan.read.index("]") + 1:]
    voice, options = plan.voice, {}
    acted_by = "t-" + {"lonely": "sad"}.get(plan.feeling, plan.feeling)
    if acted_by in teacher:
        voice = acted_by  # the full model's own takes in this feeling are the reference
    best, first, total, used, plain = None, None, 0.0, 0, 0
    if kind == "full":
        took, data = worker.say(f"[{acting.PLAIN[0]}]{spoken}", acting.PLAIN[1], seed=seed)
        plain = lab.measure(data, line["text"])[0].get("pitch", 0)
        total += took["whole"]
        ways = [(spoken, {"instructions": plan.how, "seed": seed}), (plan.read, {"seed": seed}), (spoken, {"instructions": plan.how, "seed": seed + 101})]
        if abs(plan.target) < 0.35 and not plan.check and not state.then:
            ways = ways[1:2]
    else:
        ways = [(plan.read, {"seed": seed})] + ([(plan.read, {"seed": seed + 101})] if plan.check == "rise" and tries > 1 else [])
    for text, request in ways[:max(1, tries)]:
        took, data = worker.say(text, voice, **request)
        tail = delivery.Tail(RATE, "sentence")
        sound = tail.feed(data) + tail.finish()
        wave = floats(sound)
        first = took["first"] if first is None else first
        total += took["whole"]
        used += 1
        rise = shape.end_rise(wave)
        good = plan.check != "rise" or rise >= 1.5  # a statement that lifts a little at its end ("だね") is no fault
        lifted = semitones(lab.measure(sound, line["text"])[0].get("pitch", 0), plain) if plain else 0.0
        miss = (abs(lifted - plan.target) if plain else 0.0) + (0 if good else 3.0) + (1.0 if plan.check == "fall" and rise > 2.5 else 0.0)
        if best is None or miss < best[0]:
            best = (miss, wave, rise, request["seed"], text, request.get("instructions", ""), lifted, good)
        if kind == "fast" and good or kind == "full" and miss < 0.5:
            break
    miss, wave, rise, used_seed, sent, how, lifted, good = best
    notes = []
    if plan.check == "rise" and not good:
        wave = shape.raise_end(wave, min(5.5, max(2.5, 2.2 - rise)))
        notes.append(f"raised the end (it rose {rise:.1f} semitones, now {shape.end_rise(wave):.1f})")
    if plan.calm:
        wave = shape.calm(wave, plan.calm)
        notes.append(f"calm {plan.calm}")
    if plan.lift:
        scratch.write_bytes(lab.wave_bytes(pcm(wave)))
        span = word_span(tokens(places, scratch)[0], plan.lift, len(wave) / RATE)
        if span:
            wave = shape.lift(wave, span[0] * RATE, span[1] * RATE, 1.5)
            notes.append(f"lift {plan.lift} {span[0]:.2f}-{span[1]:.2f}s")
    if plan.drift:
        parts = shape.spoken(wave)
        if parts:
            begin, end = parts[0][0], parts[-1][1]
            wave = shape.drift(wave, begin + plan.drift.get("from", 0.4) * (end - begin), plan.drift.get("slow", 1.3), plan.drift.get("quiet", -8.0))
            notes.append(f"drift from {plan.drift.get('from', 0.4)}")
    return wave, {"sent": sent, "how": how, "voice": voice, "intent": plan.intent, "check": plan.check, "check_ok": good,
                       "end_rise": round(rise, 1), "seed": used_seed, "tries": used, "first": first, "whole": round(total, 2),
                       "after": notes, "feeling": plan.feeling, "strength": state.strength, "then": state.then,
                       "target": plan.target, "lift": round(lifted, 2), "plain_pitch": plain, "renders": used + (1 if plain else 0)}


def acted(places, worker, line, kind, seed, tries, strength, scratch, teacher=()):
    """A line of several sentences is said a sentence at a time, as the app does: no word is lost at a long pause, the
    first sound comes sooner, and a feeling that changes on the way (`then`) changes at the breath between sentences."""
    sentences = [part.strip() for part in SPLIT.split(line["text"]) if part.strip()]
    waves, facts = [], []
    for number, sentence in enumerate(sentences):
        last = number == len(sentences) - 1
        one = dict(line, text=sentence, then="")
        if line.get("then") and last and len(sentences) > 1:
            one["feeling"] = line["then"]
        elif line.get("then") and len(sentences) == 1:
            one["then"] = line["then"]
        if not last:
            one.pop("drift", None)
        if line.get("lift") and line["lift"] not in sentence:
            one.pop("lift", None)
        wave, fact = acted_one(places, worker, one, kind, seed + number * 10, tries, strength, scratch, teacher)
        waves.append(wave)
        facts.append(fact)
    merged = dict(facts[0])
    for key in ("sent", "how", "voice", "feeling", "intent"):
        merged[key] = " / ".join(dict.fromkeys(str(f[key]) for f in facts if f[key])) if key != "sent" else " / ".join(f[key] for f in facts)
    merged.update(tries=sum(f["tries"] for f in facts), renders=sum(f["renders"] for f in facts), whole=round(sum(f["whole"] for f in facts), 2),
                  after=[note for f in facts for note in f["after"]], check_ok=all(f["check_ok"] for f in facts), end_rise=facts[-1]["end_rise"],
                  sentences=len(sentences))
    return pcm(np.concatenate(waves)), merged


# What the full model says in each feeling to make the references of T (two sentences a feeling).
SAY = {
    "joy": ["やった、うまくいったよ。", "わあ、それ、ずっとほしかったやつだ。"],
    "excited": ["ねえ、見て見て、すごいのができたよ。", "わくわくするね、早くやろうよ。"],
    "surprise": ["えっ、もうできたの？", "わっ、びっくりした。"],
    "shy": ["べつに、うれしくなんかないし。", "そんなに見ないでよ、落ち着かないから。"],
    "pout": ["もう、ぜんぜん聞いてないでしょ。", "ネムのこと、あとまわしにしたでしょ。"],
    "soft": ["無理しないで、少し休もう。", "ここにいるから、安心して。"],
    "proud": ["ふふん、これくらいなら、かんたんだよ。", "ほら、ちゃんとできたでしょ。"],
    "laugh": ["えへへ、くすぐったいよ。", "ふふ、なんだかおかしいね。"],
    "drowsy": ["ふぁ、まだ眠いよ。", "もうちょっとだけ、寝かせて。"],
    "sad": ["ごめん、だめだったみたい。", "せっかく作ったのに、消えちゃった。"],
}
# a stronger wording, for when the model does not follow the plan's own (it follows words by leaps)
STRONG = {
    "joy": "うれしさが弾けて、明るく高めの声で、元気に話す。", "excited": "わくわくして、明るく弾んだ声で、楽しそうに話す。",
    "surprise": "びっくりして、声が高くなる。はっきり、短く。", "shy": "照れて、とても小さな声で、もじもじと話す。",
    "pout": "すねて、低めの声で、不満そうにぶつぶつ言う。", "soft": "とてもやさしく、ささやくような小さな声で、ゆっくり話す。",
    "proud": "得意そうに、自信のある、はっきりした声で話す。", "laugh": "くすくす笑いながら、楽しそうに話す。",
    "drowsy": "眠りに落ちる寸前。こもった小さな声で、とてもゆっくり話す。", "sad": "しょんぼりして、低く小さな声で、ゆっくり話す。語尾は消えるように。",
}

def voices(places, material):
    for name, clips in acting.REFERENCES.items():
        print(make_voice(places, name, [material / f"{SAMPLE[clip[:-1]]}{clip[-1]}.wav" for clip in clips]).name, flush=True)
    print(make_voice(places, "v14", [HERE.parents[1] / "app/src-tauri/voice/sample.wav"]).name, flush=True)


def teach(places):
    out = places.lab / "teacher"
    out.mkdir(parents=True, exist_ok=True)
    worker = Worker(places, {"n-base": places.voice("n-base")}, "v5")
    worker.say("[gentle]あ。", "n-base", seed=1)
    rows = []
    for feeling, texts in SAY.items():
        for number, text in enumerate(texts, 1):
            file = out / f"{feeling}-{number}.wav"
            if file.is_file():
                continue
            seed = 20 + number
            _, plain = worker.say(f"[sleepy]{text}", "n-base", seed=seed)
            a = lab.measure(plain, text)[0]
            target, best = acting.FEELINGS[feeling][3], None
            for how, s2 in ((acting.FEELINGS[feeling][1], seed), (STRONG[feeling], seed), (STRONG[feeling], seed + 101)):
                _, data = worker.say(text, "n-base", seed=s2, instructions=how)
                tail = delivery.Tail(lab.RATE, "sentence")
                data = tail.feed(data) + tail.finish()
                b = lab.measure(data, text)[0]
                lift = 12 * math.log2(b["pitch"] / a["pitch"]) if a["pitch"] and b["pitch"] else 0.0
                slower = a["rate"] / b["rate"] if b["rate"] else 1.0
                # a quiet feeling shows in its pace as much as in its pitch
                miss = abs(lift - target) - (0.8 * (slower - 1) * 4 if target < 0 else 0)
                if best is None or miss < best[0]:
                    best = (miss, data, b, lift, how)
                if abs(lift - target) < 0.5:
                    break
            _, data, b, lift, how = best
            file.write_bytes(lab.wave_bytes(data))
            rows.append({"file": file.name, "text": text, "feeling": feeling, "how": how, "plain_pitch": a["pitch"], "pitch": b["pitch"], "lift": round(lift, 2),
                         "target": target, "rate": b["rate"], "plain_rate": a["rate"], "level": b["level"]})
            print(file.name, a["pitch"], "->", b["pitch"], f"{lift:+.1f} (target {target:+.1f})", a["rate"], "->", b["rate"], how[:14], flush=True)
    worker.close()
    heard = hear(places, sorted(out.glob("*.wav")))
    for row in rows:
        row["heard"] = heard.get(row["file"], "")
    if rows:
        (out / "result.json").write_text(json.dumps(rows, ensure_ascii=False, indent=1), encoding="utf-8")
    for feeling, texts in SAY.items():
        print(make_voice(places, f"t-{feeling}", [out / f"{feeling}-{n}.wav" for n in range(1, len(texts) + 1)]).name, flush=True)


def render(places, args):
    lines = json.loads(args.lines.read_text(encoding="utf-8"))
    if args.only:
        lines = [line for line in lines if line["id"] in args.only.split(",")]
    out = places.lab / "clips" / args.candidate
    out.mkdir(parents=True, exist_ok=True)
    if args.candidate == "F":
        make_voice(places, "f", [args.f_reference])
    names = {"P1": ["v14"], "F": ["f"]}.get(args.candidate) or sorted(acting.REFERENCES)
    if args.candidate in ("T", "T4"):
        names += sorted(path.name.split(".")[0] for path in (places.lab / "voices").glob("t-*.voice.gguf"))
    with open(out / "worker.log", "w", encoding="utf-8") as log:
        worker = Worker(places, {name: places.voice(name) for name in names}, MODEL_OF[args.candidate], log=log)
        worker.say("[gentle]あ。", names[0], seed=1)
        rows = []
        for line in lines:
            began = time.monotonic()
            if args.candidate == "P1":
                sound, facts = as_app(worker, line["text"], "v14", patterns.ORIGINAL_STYLES, args.seed, False)
            elif args.candidate == "F":
                sound, facts = as_app(worker, line["text"], "f", F_STYLES, args.seed, True)
            else:
                sound, facts = acted(places, worker, line, "full" if args.candidate == "H" else "fast", args.seed, args.tries, args.strength,
                                     out / "scratch.wav", teacher=names if args.candidate in ("T", "T4") else ())
            name = f"{line['id']}.wav"
            (out / name).write_bytes(lab.wave_bytes(sound))
            found, _ = lab.measure(sound, line["text"])
            rows.append(dict(found, **facts, file=name, line=line["id"], text=line["text"], candidate=args.candidate, model=MODEL_OF[args.candidate]))
            print(line["id"], round(time.monotonic() - began, 1), "s", facts.get("after", ""), flush=True)
        worker.close()
    (out / "scratch.wav").unlink(missing_ok=True)
    heard = hear(places, [out / row["file"] for row in rows])
    for row in rows:
        row["heard"] = heard.get(row["file"], "")
    target = out / "result.json"
    kept = {row["line"]: row for row in json.loads(target.read_text(encoding="utf-8"))} if target.is_file() and args.only else {}
    kept.update({row["line"]: row for row in rows})
    target.write_text(json.dumps(list(kept.values()), ensure_ascii=False, indent=1), encoding="utf-8")


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("voices", "teach", "render"):
        one = sub.add_parser(name)
        one.add_argument("home", type=Path, help="speech.cpp's folder (bin/speech.exe, models/)")
        one.add_argument("lab", type=Path, help="a folder outside the repository for voice files and clips")
        one.add_argument("--full", type=Path, help="the full Irodori-TTS v5 Small model (.gguf)")
        one.add_argument("--asr", type=Path, help="a recognition model of speech.cpp (.gguf)")
        if name == "voices":
            one.add_argument("--material", type=Path, required=True, help="the folder of the 3-minute sample's WAVE files")
        if name == "render":
            one.add_argument("candidate", choices=sorted(MODEL_OF))
            one.add_argument("--lines", type=Path, default=HERE / "pattern2_lines.json")
            one.add_argument("--only", default="")
            one.add_argument("--seed", type=int, default=7)
            one.add_argument("--tries", type=int, default=3)
            one.add_argument("--strength", type=float, default=acting.STRENGTH)
            one.add_argument("--f-reference", type=Path, help="the turned-down candidate's reference recording (for F)")
    args = parser.parse_args()
    places = Places(args)
    if args.command == "voices":
        voices(places, args.material)
    elif args.command == "teach":
        teach(places)
    else:
        render(places, args)


if __name__ == "__main__":
    main()
