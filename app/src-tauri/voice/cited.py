"""What an answer names only as its source is shown and not read: 「出典：気象庁」, "Sources:" and the list under it,
「（[tenki.jp](https://…)）」, [1], and addresses. A name inside a sentence (「気象庁によると」) is read.

An answer arrives a few letters at a time and what was said cannot be taken back, so while it is unfinished the end of
it is kept back for as long as it may still turn into a source: what is read only ever grows."""
import re

INNER = r"(?:[^()\n]|\([^()\n]*\))*"  # an address may have one pair of brackets (Wikipedia)
NAME = r"(?:[^\[\]\n]|\[[^\[\]\n]*\])+"
LINK = rf"!?\[{NAME}\]\({INNER}\)"
URL = r"<?(?:https?://|www\.)[!-;=?-~]*[/\w]>?"
SITE = r"(?:[A-Za-z0-9-]+\.)+(?:com|co|jp|net|org|io|dev|gov|edu|info|app|ai|tv|me)(?![A-Za-z0-9])(?:/[!-'*-~]*)?"
ITEM = rf"(?:{LINK}|{URL}|{SITE})"
SURE = (r"(?:出典|出所|出どころ|引用元|情報源|情報元|参照元|参考(?:文献|資料|リンク|サイト|ページ|記事|元|URL)"
        r"|(?:sources?|references?|citations?)(?![A-Za-z]))")
MAYBE = r"(?:参考|参照|ソース)"  # also words of a recipe or a talk: a source only when an address comes with them
MARKS = r"[\s#>*_・\-（(【\[]*"
SEPARATOR = r"[\s,、，;；・/|]*"

CODEX = re.compile("\ue200[^\ue201]*\ue201|[\ue200-\ue2ff]|【\\d+[^】\\n]*†[^】\\n]*】")  # the marks a CLI leaves in its text
NUMBER = re.compile(r"(?<![A-Za-z0-9_\])])(?:\[\^?\d{1,2}\](?![(:：]))+")
NOTE = re.compile(r"\s*\[\^?\d{1,2}\]\s*[:：]")
BRACKETS = re.compile(
    rf"(?<!\])[^\S\n]*[（(]\s*(?:(?:{SURE}|{MAYBE})[\s:：]*)?{ITEM}(?:{SEPARATOR}{ITEM})*\s*[）)]"
    rf"|[^\S\n]*[（(]\s*{SURE}\s*[:：\s][^（）()\n]*[）)]", re.I)
AFTER = re.compile(rf"(?<=[。！？!?])[^\S\n]*{LINK}(?:{SEPARATOR}{LINK})*[^\S\n]*$", re.M)
ALONE = re.compile(rf"\s*(?:{ITEM}{SEPARATOR})+[。.]?\s*")
TITLE = re.compile(rf"{MARKS}(?:(?P<sure>{SURE})|{MAYBE})[\s*_】）)\]]*[:：]?[\s*_]*", re.I)
STATED = re.compile(rf"{MARKS}(?:(?P<sure>{SURE})|{MAYBE})[\s*_】）)\]]*[:：][\s*_]*\S", re.I)
LISTED = re.compile(r"\s*(?:[-*+・•]|\d{1,2}[.)）．])\s*\S|\s{2,}\S")
HAS_ITEM = re.compile(ITEM)
BARE = re.compile(rf"(?P<alone>^|[。！？!?:：、，]|[-*・]\s)?(?P<space>[^\S\n]*){URL}(?P<then>[^\S\n]*[をにがはのでへともや])?", re.M)


def kept_back(text):
    """The unfinished answer without the end that may still become a source."""
    start = text.rfind("\n") + 1
    line = re.sub(r"<?(?:https?://|www\.)[!-~]*$", "", text[start:])
    if TITLE.match(line) and (STATED.match(line) or TITLE.fullmatch(line)):
        return text[:start]
    link = line.rfind("[")
    while link > 0 and line[:link].count("[") > line[:link].count("]"):
        link = line.rfind("[", 0, link)  # a bracket inside a link's name
    if link >= 0 and not re.match(rf"\[{NAME}\](?:\({INNER}\)|(?!\()).", line[link:]):
        line = line[:link]
        line = re.sub(r"[（(]?\s*!?$", "", line)
    opened = max(line.rfind("（"), line.rfind("("))
    if opened >= 0 and not re.search("[）)]", line[opened:]):
        inside = line[opened + 1:].lstrip()
        if not inside or re.match(rf"{SURE}|{MAYBE}|\[|[A-Za-z0-9<]", inside, re.I):
            line = line[:opened]
    return text[:start] + line


def bare(found):
    if found["then"]:
        return f"{found['alone'] or ''}リンク{found['then'].strip()}"  # 「https://… を開いて」
    return found["alone"] if found["alone"] is not None else "リンク"


def without(text, finished=True):
    """The answer without its sources, its links turned into their names."""
    text = CODEX.sub("", text)
    if not finished:
        text = kept_back(text)
    lines, under, close = [], None, False  # under: which title the lines are under; close: right below it
    every = text.split("\n")
    for index, line in enumerate(every):
        if under:
            if not line.strip():
                close = False
                continue
            if not finished and index == len(every) - 1:
                break  # whether it belongs to the list shows at its end
            if HAS_ITEM.search(line) or under == "sure" and (close or LISTED.match(line)):
                continue
            under = None
        if title := TITLE.fullmatch(line):
            under, close = "sure" if title["sure"] else "maybe", True
            continue
        if (title := STATED.match(line)) and (title["sure"] or HAS_ITEM.search(line)):
            under, close = "sure" if title["sure"] else "maybe", False
            continue
        if NOTE.match(line) or ALONE.fullmatch(line):
            line = ""
        lines.append(line)
    text = AFTER.sub("", BRACKETS.sub("", "\n".join(lines)))
    text = re.sub(rf"!?\[({NAME})\]\({INNER}\)", r"\1", text)
    return BARE.sub(bare, NUMBER.sub("", text))
