"""The voices NEMU. can speak in ("声のパターン"), and how each one says a feeling.

A pattern is one whole voice: whose recording the model copies, the way each feeling is asked for, and whether the
recorded lines belong to it. The model, its process, the GPU, the cutting of sentences, the playing and the mouth
are shared; only what is in a `Pattern` differs. A third or fourth voice is one more entry in PATTERNS and one more
recording beside this file: nothing else in the worker names a pattern.

Everything a pattern needs is on this PC. None of them ever uses a service outside it except the first one, which
may be read by ElevenLabs when the user chose that (irodori_voice.Cloud)."""
from dataclasses import dataclass, field
import re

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
    # feelings only this voice has: (feeling, the words that show it). Looked at before the shared rules
    rules: tuple = ()
    # how sleepy NEMU. is (0 to 1) -> the style a plain sentence is said in, from the sleepiest down
    levels: tuple = ()

    def key(self, text, style):
        """What a clip of this text is kept under. The first pattern's keys are as they always were."""
        return (text, style) if self.id == DEFAULT else (text, style, f"{self.id}.{self.version}")

    def choose(self, text, context=delivery.Context()):
        """The feeling to say a sentence in (delivery.choose), in this voice's own way."""
        own = next((feeling for feeling, words in self.rules if words.search(text)), None)
        feeling = own or delivery.choose(text, context)
        if self.returns and feeling in BRIGHT:
            worded = own or delivery.from_words(text)
            # 「心が動いた瞬間だけ」: one sentence leaps, and the next is the usual NEMU. again. A bright mood alone
            # (no bright word in the sentence) colours one sentence of an answer, not every other one.
            before = context.previous if worded not in BRIGHT else context.previous[-1:]
            if any(said in BRIGHT for said in before):
                feeling = "neutral"
        if feeling in ("neutral", "drowsy"):
            # a plain sentence follows how sleepy she is: the same voice, only slower and softer
            feeling = next((style for least, style in self.levels if context.sleepiness >= least), feeling)
        return feeling if feeling in self.styles else "neutral"


BRIGHT = delivery.BRIGHT | {"excited"}
DEFAULT = "original"
# The bubbles' styles (the app's fixed lines) and the feelings of an answer's sentences (delivery.FEELINGS).
ORIGINAL_STYLES = {
    "sleepy": ("very sleepy, mumbling", "眠りに落ちる寸前。こもった小さな声で、文の終わりへ向けてどんどんゆっくり小さくなる。", 1.0),
    "happy": ("bright and excited", "うれしさが弾けて大はしゃぎ。明るく高めの声で、元気いっぱいに。", 1.0),
    "awkward": ("embarrassed", "少し間をおいて、照れを隠すように小さく。", 1.0),
    **delivery.FEELINGS,
}
# NEMU._voice_2 (NEMU-Lab #94): always a little sleepy and soft; a feeling shows in the sentence where her heart
# moves, and the next one is the usual NEMU. again (`returns`).
# - The voice is "f5": a speaker Irodori-TTS v5 made on this PC from a written description alone. Of 54 such
#   speakers and every reference made from voice 14, it is the one the user chose as near the voice they want
#   (2026-12-19, 2026-12-21), with the 8 s recording (voice2.wav). No recording of a person and no sound from
#   ElevenLabs is in it or was used for it.
# - The words of the tags are the user's own acting directions (sleepy and relaxed as the base, the feeling beside
#   it). There is no written way of speaking: the 2-step model hardly follows one, and it costs 0.12-0.15 s.
# - The lengths are the ones measured for a sleepy voice on this model (1.05 awake to 1.16 falling asleep, with
#   delivery.LENGTH): the model is told how long the line is; the sound is not slowed afterwards.
VOICE_2_STYLES = {
    "neutral": ("relaxed, sleepy", "", 1.0),
    "joy": ("sleepy, happy", "", 1.0),
    "excited": ("sleepy, quietly excited", "", 0.99),
    "sad": ("sleepy, sad, quiet", "", 1.04),
    "lonely": ("sleepy, lonely, softly", "", 1.04),
    "surprise": ("sleepy, slightly startled", "", 0.99),
    "laugh": ("sleepy, muted laughter", "", 1.0),
    "shy": ("sleepy, shy", "", 1.01),
    "sweet": ("sleepy, softly, affectionate", "", 1.02),
    "drowsy": ("soft, drowsy", "", 1.03),
    "dozing": ("drowsy, slow", "", 1.06),
    "asleep": ("half asleep", "", 1.09),
    "pout": ("sleepy, relaxed, pouty", "", 1.0),
    "angry": ("sleepy, annoyed, quiet", "", 1.0),
    "puzzled": ("sleepy, puzzled", "", 1.01),
    "worry": ("sleepy, gently worried", "", 1.01),
    "relief": ("sleepy, relieved, soft", "", 1.01),
    "cheer": ("sleepy, relaxed, warmly", "", 1.0),
    "proud": ("sleepy, relaxed, gently confident", "", 1.0),
    # the bubbles' styles (the app's fixed lines)
    "sleepy": ("drowsy, slow", "", 1.06),
    "happy": ("sleepy, quietly excited", "", 0.99),
    "awkward": ("sleepy, shy", "", 1.01),
}
VOICE_2_RULES = tuple((feeling, re.compile(words)) for feeling, words in (
    ("lonely", r"さみし|さびし|寂し|ひとりで|会いたかった|まだ、?いる[？?]"),
    ("sweet", r"もうちょっとだけ|そばにいて|一緒にいて|いっしょにいて|なでて|撫でて|ねえねえ"),
    ("excited", r"大当たり|やったぁ?[！!]|すごい[！!]|ほんと[！!]|わーい"),
    ("proud", r"まかせて|任せて|えっへん|ふふん|できたよ|見つけたよ|得意"),
    ("angry", r"怒ってる|おこってる|ゆるさない|許さない|だめでしょ|こらっ?[！!]"),
    ("puzzled", r"^(えーっ?と|うーん)|あれ[？?]|なんで(だろ|かな)|どういうこと|わかんない|分からない"),
))
VOICE_2_LEVELS = ((0.85, "asleep"), (0.7, "dozing"), (0.5, "drowsy"))
PATTERNS = {
    pattern.id: pattern for pattern in (
        Pattern(DEFAULT, "NEMU._voice_1", "nemu", "sample.wav", ORIGINAL_STYLES, recorded=True, cloud=True,
                engines=("speechcpp", "irodori")),
        Pattern("voice2", "NEMU._voice_2", "nemu2", "voice2.wav", VOICE_2_STYLES, returns=True,
                rules=VOICE_2_RULES, levels=VOICE_2_LEVELS),
        # The same speaker (f5) and the same acting as NEMU._voice_2; only the recording differs. The model copies
        # how its recording speaks as well as who speaks: voice2.wav is six short phrases that end loud and rising,
        # and every sentence of NEMU._voice_2 ended so (「そうだよぉ」). voice3.wav is three whole sentences that
        # NEMU._voice_2 said with a calm end (docs/voice.md).
        Pattern("voice3", "NEMU._voice_3", "nemu3", "voice3.wav", VOICE_2_STYLES, returns=True,
                rules=VOICE_2_RULES, levels=VOICE_2_LEVELS),
        # Another voice is one more Pattern here, its recording beside this file, and its name in src/voice.ts.
    )
}


def get(pattern):
    """The pattern of this id, or the first one for an id this version does not know (a setting from a newer app)."""
    return PATTERNS.get(pattern) or PATTERNS[DEFAULT]
