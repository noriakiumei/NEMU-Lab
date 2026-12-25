"""An answer's sources are shown and not read (cited.py). No model and no sound."""
import importlib.util
from pathlib import Path
import unittest

VOICE = Path(__file__).resolve().parent.parent / "src-tauri/voice"
spec = importlib.util.spec_from_file_location("irodori_voice", VOICE / "irodori_voice.py")
voice = importlib.util.module_from_spec(spec)
spec.loader.exec_module(voice)

TENKI = "[tenki.jp](https://tenki.jp/forecast/3/16/)"
WIKI = "[猫 (動物) - Wikipedia](https://ja.wikipedia.org/wiki/%E7%8C%AB_(動物)?a=1)"
ANSWERS = {
    # a title and what is under it
    f"明日は晴れだよ。\n\n出典：{TENKI}": ["明日は晴れだよ。"],
    "明日は晴れだよ。\n出典：気象庁": ["明日は晴れだよ。"],
    f"明日は晴れだよ。\n\nSources:\n- {TENKI}\n- {WIKI}\n": ["明日は晴れだよ。"],
    "晴れだよ。\n\n**参考リンク**\n1. 気象庁！天気予報\n2. ウェザーニュース\n\nじゃ、寝るね。": ["晴れだよ。", "じゃ、寝るね。"],
    "晴れ。\n## 出典\n気象庁\n\n傘はいらないよ。": ["晴れ。", "傘はいらないよ。"],
    "晴れ。\nソース：https://example.com/a?b=c。\nおやすみ。": ["晴れ。", "おやすみ。"],
    # beside a sentence
    f"明日は晴れだって（{TENKI}）。傘はいらないよ。": ["明日は晴れだって。", "傘はいらないよ。"],
    f"明日は晴れだよ。 ({TENKI}, {WIKI})\nおやすみ。": ["明日は晴れだよ。", "おやすみ。"],
    f"明日は晴れだよ。{WIKI}": ["明日は晴れだよ。"],
    "明日は晴れだよ（出典：気象庁）。": ["明日は晴れだよ。"],
    "明日は晴れだよ（tenki.jp）。": ["明日は晴れだよ。"],
    "明日は晴れ[1][2]。明後日は雨[^3]。\n\n[^3]: 気象庁": ["明日は晴れ。", "明後日は雨。"],
    "晴れだよ。\ue200cite\ue202turn0search1\ue201 寝よう【3†source】。": ["晴れだよ。", "寝よう。"],
    # addresses
    "ここだよ：https://example.com/?q=1&r=2": ["ここだよ："],
    "https://example.com/?q=1 を開いてみて。": ["リンクを開いてみて。"],
    "詳しくは https://example.com/ 見て。": ["詳しくはリンク 見て。"],
    # not sources
    "気象庁によると、明日は晴れだよ。": ["気象庁によると、明日は晴れだよ。"],
    f"{TENKI}によると、晴れだよ。": ["tenki.jpによると、晴れだよ。"],
    "[すごい！猫](https://example.com/)って動画がいいよ。": ["すごい！", "猫って動画がいいよ。"],
    "- [猫カフェ](https://example.com/)：近いよ。\n- 公園（広いよ）": ["猫カフェ：近いよ。", "公園（広いよ）"],
    "材料だよ。\nソース：大さじ2\n塩：少し": ["材料だよ。", "ソース：大さじ2", "塩：少し"],
    "出典は気象庁だよ。参考になった？": ["出典は気象庁だよ。", "参考になった？"],
    "a[1]を見て（Node.js）。えっ（ほんと）！": ["a[1]を見て（Node.js）。", "えっ（ほんと）！"],
}


class Cited(unittest.TestCase):
    def test_sources_are_not_read(self):
        for text, said in ANSWERS.items():
            with self.subTest(text=text):
                self.assertEqual(list(voice.speech_parts(text, True)), said)

    def test_what_was_said_of_an_unfinished_answer_stays(self):
        for text in ANSWERS:
            whole = list(voice.speech_parts(text, True))
            for end in range(len(text) + 1):
                said = list(voice.speech_parts(text[:end], False))
                with self.subTest(text=text, so_far=text[:end]):
                    self.assertEqual(said, whole[:len(said)])

    def test_the_first_sentence_does_not_wait_for_the_sources(self):
        self.assertEqual(list(voice.speech_parts("明日は晴れだよ。\n\nSources:\n- [ten", False)), ["明日は晴れだよ。"])
        self.assertEqual(list(voice.speech_parts("明日は晴れだよ。（[ten", False)), ["明日は晴れだよ。"])


if __name__ == "__main__":
    unittest.main()
