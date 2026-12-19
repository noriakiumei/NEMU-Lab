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
PATTERNS = {
    pattern.id: pattern for pattern in (
        Pattern(DEFAULT, "パターン1 オリジナル", "nemu", "sample.wav", ORIGINAL_STYLES, recorded=True, cloud=True,
                engines=("speechcpp", "irodori")),
        # Another voice is one more Pattern here, its recording beside this file, and its name in src/voice.ts.
    )
}


def get(pattern):
    """The pattern of this id, or the first one for an id this version does not know (a setting from a newer app)."""
    return PATTERNS.get(pattern) or PATTERNS[DEFAULT]
