"""How NEMU. says one line in the second voice ("パターン2"): the plan between the words and the synthesizer.

    the words -> what the line is for (intent) -> NEMU.'s own way of speaking (sleepy, soft)
    -> the feeling of the moment and how strong -> the change inside the line -> what the synthesizer is asked
    -> the few changes made to the sound afterwards (shape.py)

What the owner's review of 181 clips asked for (2026-12-19), each a rule here:
- sleepy is NEMU.'s own way of speaking, not a feeling: every feeling is said in it, as a layer on top
- a feeling moves the voice less than in the presentation clips: STRENGTH is 0.8 of theirs ("2 割ほど落とす")
- the voice never becomes another person inside a line: one line is one request, with one reference of the same
  speaker; a change inside the line is asked for in words and finished by slow ramps, never by a cut
- what a line is for is separate from its feeling: 「大丈夫？」 asks, 「大丈夫だよ。」 tells, in the same feeling
- a line may fall asleep while it is said ("たぶん" slower, quieter, duller, from the middle on)
- one word may carry the line ("こころ"): a little firmer, the same loudness around it

Nothing here calls a model or needs a network: it is a table and a few rules, 0 extra LLM calls.
"""
from dataclasses import dataclass, field
import re

STRENGTH = 0.8  # of the presentation's acting; the everyday NEMU.
# feeling -> (the tag, the feeling in words, the reference: recordings of the same speaker that speak this way,
#             how far the voice lifts over a plain reading of the same line, in semitones, at presentation strength)
# The references are clips of the 3-minute sample made on this PC with Irodori-TTS from voice 14 (the material the
# ElevenLabs voice was cloned from). Every mix keeps two plain, sleepy clips, so that the speaker stays the same.
FEELINGS = {
    "neutral": ("sleepy, light", "軽く、ふだんどおりに話す。", "n-base", 0.0),
    "talk": ("sleepy, conversational", "友だちに話しかけるように、気楽に話す。", "n-base", 0.3),
    "warm": ("sleepy, warmly", "あたたかく、やさしく話す。", "n-base", 0.5),
    "joy": ("sleepy, happy", "うれしそうに、少し明るく弾んだ話し方。大げさにはしない。", "n-glad", 2.0),
    "excited": ("sleepy, quietly excited", "わくわくして、少し弾んだ話し方。声は張らない。", "n-glad", 2.0),
    "surprise": ("sleepy, slightly startled", "少しびっくりして、声がふっと上がる。大きな声は出さない。", "n-start", 3.0),
    "shy": ("sleepy, shy", "照れて、小さめの声で、ためらいがちに。", "n-shy", -0.5),
    "pout": ("sleepy, pouty", "すねたように、少し不満そうに。怒らない。", "n-flat", 0.0),
    "soft": ("sleepy, softly", "そっと気づかう、やさしく小さめの声。", "n-care", -0.5),
    "proud": ("sleepy, gently confident", "少し得意そうに、声に少し芯が出る。張り上げない。", "n-base", 1.0),
    "will": ("sleepy, gently confident", "落ち着いたまま、静かに言い切る。大きな声は出さない。", "n-base", 0.7),
    "laugh": ("sleepy, muted laughter", "ふふっと小さく笑いをこぼす。", "n-glad", 1.5),
    "drowsy": ("very sleepy", "とても眠そうに、ゆっくり、力の抜けた小さな声で。", "n-sleepy", -1.0),
    "sad": ("sleepy, softly", "しょんぼりして、声を落とす。語尾は小さく。", "n-sad", -1.0),
    "lonely": ("sleepy, softly", "さびしかったのを隠して、ほっとした小さな声で。", "n-sad", -0.7),
    "think": ("sleepy", "考えながら、ぽつぽつと、ひとりごとのように。", "n-think", -0.3),
}
REFERENCES = {
    "n-base": ["calm1", "calm3", "calm5", "sleepy1", "sleepy3", "sleepy4"],
    "n-glad": ["calm1", "sleepy1", "glad1", "glad2", "glad3", "glad4"],
    "n-start": ["calm1", "sleepy1", "start1", "start2", "start3"],
    "n-shy": ["calm1", "sleepy1", "shy1", "shy2", "shy3", "shy4"],
    "n-flat": ["calm1", "sleepy1", "flat1", "flat2", "flat3"],
    "n-care": ["calm1", "sleepy1", "care1", "care2", "care3", "hush3"],
    "n-sleepy": ["sleepy1", "sleepy2", "sleepy3", "sleepy4", "sleepy5"],
    "n-sad": ["calm1", "sleepy1", "sad1", "sad2", "sad3", "sad4"],
    "n-think": ["calm1", "sleepy1", "think1", "think3", "think4"],
}
PLAIN = ("sleepy", "n-base")  # the plain reading a feeling is measured against
# What a line is for, read from its end. Each adds a sentence to what is asked, and a check of the finished sound.
INTENTS = {
    "ask": ("最後は語尾を上げて、相手にたずねる。", "rise"),
    "tell": ("語尾は下げて、言い切る。", "fall"),
    "call": ("", None),
    "trail": ("最後は声が小さくなって、消えていく。", None),
}


@dataclass(frozen=True)
class State:
    """What is known about NEMU. when she speaks, besides the words (from the personality system, later)."""
    feeling: str = "neutral"
    strength: float = STRENGTH  # 1.0: as acted for the presentation
    sleepiness: float = 0.4  # 0 (awake) to 1; from 0.75 on a plain line is said drowsily
    then: str = ""  # the feeling the line ends in, when it changes on the way


@dataclass
class Plan:
    read: str  # what the synthesizer reads (readings replaced, the tag in front)
    voice: str  # the reference
    how: str  # the way of speaking, in words
    intent: str
    options: dict = field(default_factory=dict)
    check: str = ""  # "rise" or "fall": what the end of the sound must do
    calm: float = 0.0  # share of the loudness above the usual level that is taken away afterwards
    drift: dict = field(default_factory=dict)
    lift: str = ""
    target: float = 0.0  # semitones over the plain reading that the median pitch should be
    feeling: str = "neutral"


def intent(text):
    end = text.rstrip("」』 ")
    if re.search(r"[？?]+[！!]*$", end):
        return "ask"
    if end.endswith(("……。", "…。", "……", "…")):
        return "trail"
    if re.search(r"[！!]$", end):
        return "call"
    return "tell"


def plan(text, state=State(), read=None, drift=None, lift=""):
    """The plan for one line. `read`: {written: how it is read} for words the model accents or reads wrongly."""
    feeling = state.feeling if state.feeling in FEELINGS else "neutral"
    if feeling in ("neutral", "talk") and state.sleepiness >= 0.75:
        feeling = "drowsy"
    tag, layer, voice, lift_at_full = FEELINGS[feeling]
    strength = max(0.3, min(1.25, state.strength))
    what = intent(text)
    words, check = INTENTS[what]
    how = layer
    if state.then in FEELINGS and state.then != feeling:
        how = "はじめは、" + layer + "途中からゆるやかに、" + FEELINGS[state.then][1]
    how += words
    spoken = text
    for written, reading in (read or {}).items():
        spoken = spoken.replace(written, reading)
    options = {}
    return Plan(read=f"[{tag}]{spoken}", voice=voice, how=how, intent=what, options=options, check=check or "",
                calm=round(max(0.0, 1.0 - strength) + 0.1, 2) if feeling in ("joy", "excited", "surprise", "proud", "will") else 0.0,
                drift=drift or {}, lift=lift, target=round(lift_at_full * strength, 2), feeling=feeling)
