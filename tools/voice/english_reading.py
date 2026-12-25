"""Make app/src-tauri/voice/english.tsv.gz: how to say English words in katakana, from the CMU Pronouncing Dictionary.

    python tools/voice/english_reading.py <cmudict.dict> [--say word ...]

The dictionary is on https://github.com/cmusphinx/cmudict (its license is kept in english-LICENSE.txt beside the
result). The rules follow how Japanese borrows words: a weak vowel takes its letter, a short vowel before a final stop
gets ッ. Words people say in another way go in WORDS of app/src-tauri/voice/reading.py, which comes first."""
import argparse
import gzip
from pathlib import Path
import re

OUT = Path(__file__).resolve().parents[2] / "app/src-tauri/voice/english.tsv.gz"
ROWS = {  # consonant -> its kana with a, i, u, e, o, and alone
    "": "ア イ ウ エ オ -", "B": "バ ビ ブ ベ ボ ブ", "CH": "チャ チ チュ チェ チョ チ", "D": "ダ ディ ドゥ デ ド ド", "DH": "ザ ジ ズ ゼ ゾ ズ",
    "F": "ファ フィ フ フェ フォ フ", "G": "ガ ギ グ ゲ ゴ グ", "HH": "ハ ヒ フ ヘ ホ フ", "JH": "ジャ ジ ジュ ジェ ジョ ジ", "K": "カ キ ク ケ コ ク",
    "L": "ラ リ ル レ ロ ル", "M": "マ ミ ム メ モ ム", "N": "ナ ニ ヌ ネ ノ ン", "NG": "ンガ ンギ ング ンゲ ンゴ ング", "P": "パ ピ プ ペ ポ プ",
    "R": "ラ リ ル レ ロ ル", "S": "サ シ ス セ ソ ス", "SH": "シャ シ シュ シェ ショ シュ", "T": "タ ティ トゥ テ ト ト", "TH": "サ シ ス セ ソ ス",
    "V": "バ ビ ブ ベ ボ ブ", "W": "ワ ウィ ウ ウェ ウォ ウ", "Y": "ヤ イ ユ イェ ヨ イ", "Z": "ザ ジ ズ ゼ ゾ ズ", "ZH": "ジャ ジ ジュ ジェ ジョ ジュ",
    "TS": "ツァ ツィ ツ ツェ ツォ ツ",
}
ROWS = {name: kana.split() for name, kana in ROWS.items()}
VOWELS = {"AA": ("a", ""), "AE": ("a", ""), "AH": ("a", ""), "AO": ("o", ""), "AW": ("a", "ウ"), "AY": ("a", "イ"), "EH": ("e", ""), "ER": ("a", "ー"),
          "EY": ("e", "ー"), "IH": ("i", ""), "IY": ("i", "ー"), "OW": ("o", "ー"), "OY": ("o", "イ"), "UH": ("u", ""), "UW": ("u", "ー")}
SHORT = {"AA", "AE", "AH", "AO", "EH", "IH", "UH"}
STOPS = {"P", "T", "K", "CH", "JH", "D", "G", "SH"}


def letters_of(word, count):
    """The vowel letters behind each vowel sound, when the two can be matched one to one."""
    body = re.sub(r"(?<=[^aeiouy])e$", "", re.sub(r"[^a-z]", "", word))
    body = re.sub(r"^y|(?<=[aeiou])y(?=[aeiou])", "", body)
    groups = re.findall(r"[aeiouy]+", body)
    return groups if len(groups) == count else [""] * count


def katakana(word, sounds):
    names = [sound.rstrip("012") for sound in sounds]
    groups = iter(letters_of(word, sum(name in VOWELS for name in names)))
    out, onset, at = "", "", 0
    while at < len(sounds):
        name, weak = names[at], sounds[at].endswith("0")
        after = names[at + 1] if at + 1 < len(names) else None
        if name not in VOWELS:
            if name == "T" and after == "S" and (at + 2 == len(names) or names[at + 2] not in VOWELS):
                out, at = out + "ツ", at + 2
                continue
            if name == "Y" and after in ("UW", "UH") and out and at and names[at - 1] not in VOWELS:
                base = ROWS[names[at - 1]]
                out = out[:-len(base[5])] + base[1] + "ュ" + ("ー" if after == "UW" else "")
                if names[at - 1] in ("T", "D"):
                    out = out.replace("ティュ", "テュ").replace("ディュ", "デュ")
                next(groups)
                at += 2
                continue
            if after in VOWELS:
                onset = name
            elif name == "M" and after in ("P", "B"):
                out += "ン"
            elif name == "NG" and after in ("K", "G"):
                out += "ン"
            elif name == "R" and at and names[at - 1] in VOWELS:
                before = names[at - 1]
                out += {"AA": "ー", "AO": "ー", "EH": "ア", "IH": "ア", "UH": "ア"}.get(before, "ア" if before in ("AY", "AW") else "")
            else:
                out += ROWS[name][5]
            at += 1
            continue
        spelling = next(groups)
        vowel, tail = VOWELS[name]
        if name == "AH" and weak and after == "L" and at + 2 == len(names) and re.search(r"[^aeiou]le$", word):
            out += ROWS[onset][2 if onset not in ("T", "D") else 5] if onset else ""  # apple: no vowel at all
            out, onset, at = out + "ル", "", at + 2
            continue
        if weak and spelling[-1:] == "a" and names[at + 1:] == ["JH"]:
            vowel, tail = "e", "ー"  # language
        elif name == "AH" and weak and spelling:
            vowel = {"y": "i"}.get(spelling[-1], spelling[-1])  # the letter tells: station, model, local
        elif name == "AA" and spelling.startswith("o"):
            vowel = "o"  # hot, box
        elif name == "AO" and (re.search(r"au|aw|al|ou", word) and after != "R" or names[at + 1:] == ["R", "IY"]):
            tail = "ー"  # talk, story
        elif name == "EY" and at + 1 == len(names):
            tail = "イ"
        elif name == "IH" and weak and spelling == "e":
            vowel = "e"
        elif name == "ER" and after in VOWELS:
            tail = ""
            vowel = spelling[-1] if weak and spelling and spelling[-1] in "aeo" else vowel  # memory
        elif name == "EY" and after == "N" and at + 2 < len(names):
            tail = ""  # change
        elif name == "EH" and spelling == "a" and names[at + 1:] == ["R", "IY"]:
            vowel = "a"  # library
        elif name == "AH" and weak and onset in ("Z", "DH") and names[at + 1:] == ["M"]:
            vowel = "u"  # algorithm
        kana = ROWS[onset]["aiueo".index(vowel)]
        if name == "AE" and onset in ("K", "G"):
            kana = {"K": "キャ", "G": "ギャ"}[onset]
        out += kana + tail
        if name == "AO" and names[at + 1:] == ["R"] and spelling == "oo":
            out, onset, at = out + "ア", "", at + 2  # door
            continue
        final = names[at + 1:] == ["K"] and name == "IH"  # music: weak, and still ッ
        stop = after if name in SHORT and (not weak or final) and not tail else None
        if stop in STOPS and (at + 2 == len(names) or re.search(r"pp|ck|cc|tch", word) and stop in ("P", "K", "CH")):
            out += "ッ"
        if name == "ER" and after in VOWELS:
            onset = "R"
        else:
            onset = ""
        at += 1
    return out


def entries(path):
    for line in path.read_text("utf-8").splitlines():
        word, *sounds = line.split("#")[0].split()
        if re.fullmatch(r"[a-z]{2,}(?:'[a-z]+)?", word) and not word.endswith("'s"):
            yield word, sounds


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("dictionary", type=Path)
    parser.add_argument("--say", nargs="*")
    options = parser.parse_args()
    found = {word: katakana(word, sounds) for word, sounds in entries(options.dictionary)}
    if options.say:
        print("\n".join(f"{word} {found.get(word)}" for word in options.say))
        return
    lines = "".join(f"{word}\t{said}\n" for word, said in sorted(found.items()))
    with open(OUT, "wb") as raw, gzip.GzipFile("", "wb", 9, raw, mtime=0) as out:
        out.write(lines.encode("utf-8"))
    print(len(found), "words", OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
