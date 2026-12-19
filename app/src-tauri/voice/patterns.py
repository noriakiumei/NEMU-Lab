"""The voices NEMU. can speak in ("声のパターン"), and how each one says a feeling.

A pattern is one whole voice: whose recording the model copies, the way each feeling is asked for, and whether the
recorded lines belong to it. The model, its process, the GPU, the cutting of sentences, the playing and the mouth
are shared; only what is in a `Pattern` differs. A third or fourth voice is one more entry in PATTERNS and one more
recording beside this file: nothing else in the worker names a pattern.

Everything a pattern needs is on this PC. None of them ever uses a service outside it except the first one, which
may be read by ElevenLabs when the user chose that (irodori_voice.Cloud)."""
from dataclasses import dataclass, field

import delivery


@dataclass(frozen=True)
class Pattern:
    id: str  # kept in the app's settings and in every clip's key: never reused for another voice
    name: str  # as the settings show it
    voice: str  # the name speech.cpp knows the voice by
    reference: str  # the recording the voice is copied from (a file beside this one)
    # style -> (the tag in front of the text, how to speak ("" for none), how long compared with the model's own)
    styles: dict = field(default_factory=dict)
    version: int = 1  # of the styles: part of the key, so that clips made the old way are never played
    recorded: bool = False  # the recorded lines (presets.json) are in this voice
    cloud: bool = False  # ElevenLabs may read in its place when the user set a key
    engines: tuple = ("speechcpp",)  # the engines that can make it
    # after a bright sentence the next one goes back to the usual way, however its words read
    returns: bool = False

    def key(self, text, style):
        """What a clip of this text is kept under. The first pattern's keys are as they always were."""
        return (text, style) if self.id == DEFAULT else (text, style, f"{self.id}.{self.version}")

    def choose(self, text, context=delivery.Context()):
        """The feeling to say a sentence in (delivery.choose), in this voice's own way."""
        feeling = delivery.choose(text, context)
        if self.returns and feeling in delivery.BRIGHT and context.previous[-1:] and context.previous[-1] in delivery.BRIGHT:
            # 「心が動いた瞬間だけ」: one sentence leaps, and the next is the usual NEMU. again
            return "neutral"
        return feeling if feeling in self.styles else "neutral"


DEFAULT = "original"
# The bubbles' styles (the app's fixed lines) and the feelings of an answer's sentences (delivery.FEELINGS).
ORIGINAL_STYLES = {
    "sleepy": ("very sleepy, mumbling", "眠りに落ちる寸前。こもった小さな声で、文の終わりへ向けてどんどんゆっくり小さくなる。", 1.0),
    "happy": ("bright and excited", "うれしさが弾けて大はしゃぎ。明るく高めの声で、元気いっぱいに。", 1.0),
    "awkward": ("embarrassed", "少し間をおいて、照れを隠すように小さく。", 1.0),
    **delivery.FEELINGS,
}
# 発表用NEMU.: usually a little sleepy and languid; lively only in the sentence where her heart moves.
# Measured on an Intel Iris Xe with the 2-step model (tools/voice/pattern_lab.py, about 480 clips):
# - a written way of speaking ("instructions") changed the sound very little and made the first sound 0.12-0.15 s
#   later, so there is none: the tag alone carries the feeling, and a usual sentence is whole in 0.94-0.98 s
# - the words of the tag set how far a happy sentence leaps (median pitch: gentle 293 Hz, cheerful 317, happy 331,
#   excited 351); "happy, bright" is the leap that still sounds like the same girl (colour 5 dB from the usual way)
# - the usual way is "relaxed, sleepy": as clear as "gentle" in a hearing test (16 of 16 lines), where "soft" and
#   "lazy" lost words
PRESENTATION_STYLES = {
    "neutral": ("relaxed, sleepy", "", 1.0),
    "joy": ("happy, bright", "", 1.0),
    "sad": ("sad, quiet", "", 1.05),
    "surprise": ("surprised", "", 1.0),
    "laugh": ("laughing through speech", "", 1.0),
    "shy": ("hesitant, shy", "", 1.0),
    "drowsy": ("sleepy, drowsy", "", 1.1),
    "pout": ("pouty, sulky", "", 1.0),
    "worry": ("worried, gentle", "", 1.0),
    "relief": ("relieved", "", 1.0),
    "cheer": ("warm, encouraging", "", 1.0),
    "sleepy": ("very sleepy, mumbling", "", 1.1),
    "happy": ("excited, bright", "", 1.0),
    "awkward": ("embarrassed", "", 1.0),
}
PATTERNS = {
    pattern.id: pattern for pattern in (
        Pattern(DEFAULT, "パターン1 オリジナル", "nemu", "sample.wav", ORIGINAL_STYLES, recorded=True, cloud=True,
                engines=("speechcpp", "irodori")),
        # Its recording is three takes of voice 14 (N14-12, N14-16, N14-11, 150 ms apart, 8.66 s), which were made
        # on this PC with Irodori-TTS from voice 14 itself. No sound from ElevenLabs is in it or was used for it.
        Pattern("presentation", "パターン2 発表用NEMU.（試作）", "nemu-presentation", "presentation.wav", PRESENTATION_STYLES,
                returns=True),
    )
}


def get(pattern):
    """The pattern of this id, or the first one for an id this version does not know (a setting from a newer app)."""
    return PATTERNS.get(pattern) or PATTERNS[DEFAULT]
