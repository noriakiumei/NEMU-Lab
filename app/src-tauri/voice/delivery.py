"""How NEMU. says a sentence of an answer (NEMU-Lab #82): which feeling, and the sound's last moments.

Everything here is decided on this PC from the words alone, with no model. `choose` is the one place that decides
the feeling, so that the persona and feeling system (V2) can later give it more to go on (the talk so far, the
feeling and mood, the body, the character, the relation to the user, what the sentence is for) through `Context`."""
from array import array
from dataclasses import dataclass
import re

# feeling -> (the tag in front of the text, how to speak, how long compared with what the model would make).
# Chosen by measuring and listening (tools/voice/listen_emotion.py): each keeps NEMU.'s pitch and colour near the
# plain way, so that she does not turn into someone else from one sentence to the next.
# Every length has LENGTH more: the model gives a sentence a length before it speaks, and one in ten ran out of
# room and lost the end of its last word; 5% more made that one in fifty, and no later a start.
LENGTH = 1.05
FEELINGS = {
    "neutral": ("gentle", "友だちに話しかける。自然でやわらかく、少しだけ気だるそう。", 1.0),
    "joy": ("cheerful, warm", "うれしそうに、明るく弾んだ話し方。声は少しだけ高く。大げさにはしない。", 1.0),
    "sad": ("sad, quiet", "しょんぼりして、声を落とす。ゆっくり、小さめの声で、語尾は消えるように。", 1.05),
    "surprise": ("surprised", "びっくりして、声が少し高くなる。はっきり、短く。", 1.0),
    "laugh": ("soft breathy giggle][playful", "くすくす笑いながら、楽しそうに話す。", 1.0),
    "shy": ("hesitant, shy", "照れて、小さな声で、ためらいがちに。語尾は小さくなる。", 1.0),
    "drowsy": ("sleepy, drowsy", "眠そうに、ゆっくり、力の抜けた声で。言葉ははっきり聞き取れる。", 1.1),
    "pout": ("pouty, sulky", "すねたように、少し不満そうに。怒鳴らない。", 1.0),
    "worry": ("worried, gentle", "心配そうに、そっと気づかう。やさしく、少しゆっくり。", 1.0),
    "relief": ("relieved", "ほっとして、力の抜けたやわらかい声。", 1.0),
    "cheer": ("warm, encouraging", "あたたかく、前向きに励ます。押しつけない。", 1.0),
}
# The first that fits wins. Each is a word a person would only say in that feeling; a sentence with none is plain.
RULES = [
    ("drowsy", r"ふぁ|むにゃ|ねむ(い|たい|くな)|眠(い|たい|くな)|うとうとし(て(い)?る|ちゃう|そう)|おやすみ"),  # sleepy now, not a story about sleep
    ("shy", r"照れ|はずかし|恥ずかし|ほめ(ないで|られ)|べ、べつに|^(.)、\1"),
    ("laugh", r"^(えへへ|あはは|ふふ|くすくす|うふふ|にひひ)"),
    ("surprise", r"^(えっ|ええっ|わっ|うそ[、！？!?]|まさか|なんと)|[！!][？?]|[？?][！!]"),
    ("sad", r"悲し|かなし|さみし|さびし|寂し|つら[いか]|残念|しょんぼり|ごめん(ね|なさい)"),
    ("pout", r"^(むー|むぅ|もう[、！!]|ちぇ)|ずるい|ひどい|ってば|のに[…。]*$"),
    ("worry", r"(だいじょうぶ|大丈夫)[？?]|疲れて(ない|る)[？?]|無理しないで|心配|休も[うっ]|顔色"),
    ("relief", r"よかったぁ|よかった[。！!…]|ほっとし|安心|無事で"),
    ("cheer", r"できるよ|がんば[れっろ]|頑張[れっろ]|応援|あと少し|(だいじょうぶ|大丈夫)[、。]|平気"),
    ("joy", r"やった|うれし|嬉し|わーい|最高|すご[いー]|ありがと.*[！!]"),
]
RULES = [(feeling, re.compile(pattern)) for feeling, pattern in RULES]
BRIGHT = {"joy", "laugh", "surprise"}
QUIET = {"sad", "worry", "drowsy", "pout"}
SLEEPY = 0.6  # from this much sleepiness on (0 to 1), plain sentences are said drowsily


@dataclass(frozen=True)
class Context:
    """What is known when a sentence is about to be said, besides its words."""
    mood: str = ""  # the feeling NEMU. is in (a key of FEELINGS), "" when the app does not say
    sleepiness: float = 0.0  # 0 (awake) to 1
    previous: tuple = ()  # the feelings of the sentences before it in this answer


def from_words(text):
    """The feeling the words show, or None."""
    return next((feeling for feeling, pattern in RULES if pattern.search(text)), None)


def choose(text, context=Context()):
    """The feeling to say this sentence in. It leans on the mood, and never swings from a bright feeling to a quiet
    one (or back) inside one answer: such a sentence is said in the mood instead."""
    base = "drowsy" if context.sleepiness >= SLEEPY else context.mood if context.mood in FEELINGS else "neutral"
    found = from_words(text)
    if found is None or found == base:
        return base
    if base in QUIET and found in BRIGHT:
        return "neutral"  # happy while sleepy or sad: neither the one nor the other at full strength
    for group, other in ((BRIGHT, QUIET), (QUIET, BRIGHT)):
        if found in group and any(feeling in other for feeling in context.previous):
            return base
    return found



# --- where a long first sentence is cut (NEMU-Lab #78, #84) -----------------------------------------------------------
# The first sound of an answer waits for its whole first line: on this PC's GPU about 0.4 s and 0.011 s a character.
# A sentence that would keep it waiting past a second is made in two at a comma, and the head sounds while the rest
# is made. A cut is a place where the voice comes down as at the end of a sentence, so there are as few as can be,
# and only where a speaker would pause anyway. A sentence with no such place is made whole: it starts late (it is
# counted in the log as `uncut`), which is better than a pause in the wrong place.
WHOLE = 28  # a sentence up to this long is made whole (its first sound comes in about 0.7 s)
WHOLE_FOR = {"drowsy": 32, "sad": 32}  # slow, even feelings are cut less: a cut breaks their drift
HEAD = 4  # a head is a few words, not a syllable
COMMAS = "、，,"
# said in one breath with what follows: a laugh, a gasp, a filler
ONE_BREATH = re.compile(r"^(えへへ|あはは|ふふっ?|うふふ|えっ|ええっ|わっ|わあ|あっ?|ああ|うーん|んー|うん|ううん|えーっ?と|あのね?|ねえ|まあ|そっか|そう|はい|いや|うそ|もう|でも|だって)$")
# a comma after these ends a clause: the voice pauses there
CLAUSE = re.compile(r"(から|けど|けれど|ので|のに|たら|なら|ても|でも|って|て|で|し|ば|が|と|は|ね|さ|も|ら)$")
OPEN, CLOSE = "「『（(", "」』）)"


def letters(text):
    return sum(1 for char in text if char.isalnum())


def first_sound(text):
    """About how long a line keeps its first sound waiting (seconds)."""
    return 0.4 + 0.011 * len(text)


def cuts(text):
    """The places (index after a comma) where the sentence may be cut, each with whether a clause ends there."""
    found, depth = [], 0
    commas = [index for index, char in enumerate(text) if char in COMMAS]
    for index, char in enumerate(text):
        depth += (char in OPEN) - (char in CLOSE)
        if char not in COMMAS or depth > 0:
            continue  # never inside a quotation or brackets
        head, rest = text[:index], text[index + 1:]
        if letters(head) < HEAD or letters(rest) < HEAD or ONE_BREATH.match(head.strip()):
            continue
        if head[-1:].isdigit() and rest[:1].isdigit():
            continue  # 3、15、30: numbers side by side
        before = max((c for c in commas if c < index), default=-1)
        after = min((c for c in commas if c > index), default=len(text))
        if letters(text[before + 1:index]) < HEAD and before >= 0 or letters(text[index + 1:after]) < HEAD and after < len(text):
            continue  # りんご、みかん、ぶどう: a list of short things is said in one run
        found.append((index + 1, bool(CLAUSE.search(head))))
    return found


def split(text, feeling="neutral"):
    """The pieces a first sentence is made in: [text] when it is short enough or has no place to cut."""
    whole = WHOLE_FOR.get(feeling, WHOLE)
    if len(text) <= whole:
        return [text]
    places = cuts(text)
    if not places:
        return [text]
    within = [place for place in places if place[0] <= whole]
    # the longest head that still starts in time, at the end of a clause when there is one; else the first place
    cut = max(within, key=lambda place: (place[1], place[0]))[0] if within else places[0][0]
    head, rest = text[:cut], text[cut:].strip()
    # the rest is made while the head sounds (about 5 characters a second): it is cut again only when it would not be ready
    return [head] + (split(rest, feeling) if first_sound(rest) > len(head) / 5 + 0.15 else [rest])


def late(text, feeling="neutral"):
    """Whether this first sentence, made whole, is expected to start after a second (no natural place to cut)."""
    return len(split(text, feeling)) == 1 and first_sound(text) > 0.9


LOUD = 330  # a sample this far from zero is voice (0.01 of full scale)
HOLD = 0.02  # this much of the newest voice is held back, to fade it when the sound turns out to stop mid-word
CUT = 0.03  # less silence than this after the last voice: the speech ran out of room
REST = {"sentence": (0.25, 0.4), "piece": (0.06, 0.14)}  # the least and the most silence after a sentence, a piece


class Tail:
    """Passes a line's sound on as it comes, except its last silence, which is made the length of a breath:
    the model ends some lines with a second of nothing and others in the middle of a word."""

    def __init__(self, rate, kind="sentence"):
        self.rate = rate
        self.least, self.most = (int(seconds * rate) for seconds in REST[kind])
        self.held = array("h")
        self.cut = False

    def last_voice(self):
        """The index after the last sample of voice in what is held (0 when all of it is silence)."""
        held = self.held
        end = len(held)
        while end > 0:
            start = max(0, end - 480)
            block = held[start:end]
            if max(block) >= LOUD or min(block) <= -LOUD:
                for index in range(end - 1, start - 1, -1):
                    if abs(held[index]) >= LOUD:
                        return index + 1
            end = start
        return 0

    def feed(self, piece):
        """The sound to pass on now."""
        self.held.frombytes(piece)
        keep = max(0, self.last_voice() - int(HOLD * self.rate))
        out, self.held = self.held[:keep], self.held[keep:]
        return out.tobytes()

    def finish(self):
        """The rest: the last of the voice (faded when it stops mid-word) and the silence after it."""
        voice = self.last_voice()
        silence = len(self.held) - voice
        tail = self.held[:voice]
        self.cut = voice > 0 and silence < int(CUT * self.rate)
        if self.cut:
            for index in range(len(tail)):
                tail[index] = int(tail[index] * (len(tail) - index) / len(tail))
        tail.extend([0] * min(max(silence, self.least), self.most))
        self.held = array("h")
        return tail.tobytes()
