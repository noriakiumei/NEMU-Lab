"""Make the lines to compare ways of speaking each feeling (NEMU-Lab #82), measure them, and write a page to score them.

    python tools/voice/listen_emotion.py <speech home> <folder> [--voice FILE] [--only FEELING ...]

<folder> (keep it outside the repository) gets one WAVE file per feeling, way and line, numbers.json with what was
measured, and index.html, which plays them in a browser on this PC and keeps the listener's marks (nothing is sent
anywhere; "結果を保存" writes them to a file). Every line is made up here. numpy is needed for the measurements."""
import argparse
import html
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "app/src-tauri/voice"))
import bench_p0 as bench  # noqa: E402
import irodori_voice as voice_worker  # noqa: E402

delivery = voice_worker.delivery

RATE = 48000
SEED = 7  # the same seed for every way, so that only the way differs
MODEL = "Irodori-TTS-1.3B-PDD-2step-v5-Q8_0.gguf"
# feeling -> (what it is called on the page, the lines, the ways). A way is (key, tag, how to speak, length scale).
# The feelings are the app's (delivery.FEELINGS); the way the app uses is marked on the page.
FEELINGS = {
    "neutral": ("ふつう", ["おかえり。", "それ、私も一緒に考えてみたいな。", "今日はね、ひなたでずっと雲を見てたんだよ。"], [
        ("a", "[gentle]", "友だちに話しかける。自然でやわらかく、少しだけ気だるそう。", 1.0),
        ("b", "[soft, relaxed]", "落ち着いた、やわらかい話し方。ゆったりしたテンポで、語尾はやさしく。", 1.0),
    ]),
    "joy": ("喜び", ["やった、できたね！", "わあ、うれしい。ありがとう！", "それ聞いて、すっごく元気が出たよ。"], [
        ("a", "[bright and excited]", "うれしさが弾けて大はしゃぎ。明るく高めの声で、元気いっぱいに。", 1.0),
        ("b", "[cheerful, warm]", "うれしそうに、明るく弾んだ話し方。声は少しだけ高く。大げさにはしない。", 1.0),
        ("c", "[happy, soft]", "ほほえみながら話す。やわらかく明るい声で、語尾が少し上がる。", 1.0),
    ]),
    "sad": ("悲しみ", ["そっか……。", "それは、ちょっと悲しいな……。", "うまくいかなかったんだね。つらかったね。"], [
        ("a", "[sad, quiet]", "しょんぼりして、声を落とす。ゆっくり、小さめの声で、語尾は消えるように。", 1.05),
        ("b", "[downcast, soft]", "少し沈んだ、やわらかい話し方。静かに、ていねいに。", 1.05),
    ]),
    "surprise": ("驚き", ["えっ、ほんと？", "ええっ、もうそんな時間！？", "うそ、それ全部ひとりでやったの？"], [
        ("a", "[surprised]", "びっくりして、声が少し高くなる。はっきり、短く。", 1.0),
        ("b", "[surprised, wide-eyed]", "目を丸くして驚く。語尾が上がる。叫ばない。", 1.0),
        ("c", "[sharp gasp][surprised]", "びっくりして、声が少し高くなる。はっきり、短く。", 1.0),
    ]),
    "laugh": ("笑い", ["えへへ。", "ふふ、それおもしろいね。", "あはは、また同じことしてるよ。"], [
        ("a", "[playful, amused]", "笑いをこらえきれずに、楽しそうに話す。", 1.0),
        ("b", "[soft breathy giggle][playful]", "くすくす笑いながら、楽しそうに話す。", 1.0),
        ("c", "[laughing through speech]", "笑いながら話す。明るく、やわらかく。", 1.0),
    ]),
    "shy": ("照れ", ["えへへ……。", "そ、そんなにほめないでよ。", "……わるくない、かも。ありがと。"], [
        ("a", "[embarrassed]", "少し間をおいて、照れを隠すように小さく。", 1.0),
        ("b", "[hesitant, shy]", "照れて、小さな声で、ためらいがちに。語尾は小さくなる。", 1.0),
    ]),
    "drowsy": ("眠気", ["ふぁ……。", "んー……まだ、ねむい……。", "もうちょっとだけ、寝ててもいい……？"], [
        ("a", "[very sleepy, mumbling]", "眠りに落ちる寸前。こもった小さな声で、文の終わりへ向けてどんどんゆっくり小さくなる。", 1.0),
        ("b", "[sleepy, drowsy]", "眠そうに、ゆっくり、力の抜けた声で。言葉ははっきり聞き取れる。", 1.1),
        ("c", "[sleepy, soft]", "うとうとしながら話す。小さめの声で、語尾がのびる。", 1.1),
    ]),
    "pout": ("不満", ["むー。", "もう、聞いてなかったでしょ。", "それ、さっきも言ったのに……。"], [
        ("a", "[pouty, sulky]", "すねたように、少し不満そうに。怒鳴らない。", 1.0),
        ("b", "[grumbling, soft]", "ほっぺをふくらませて、ぶつぶつ言う。声は小さめ。", 1.0),
    ]),
    "worry": ("心配", ["だいじょうぶ？", "ちょっと疲れてない？無理しないでね。", "顔色がよくないよ。少し休もう？"], [
        ("a", "[worried, gentle]", "心配そうに、そっと気づかう。やさしく、少しゆっくり。", 1.0),
        ("b", "[concerned, caring]", "相手を気づかう、あたたかい声。語尾はやさしく上がる。", 1.0),
    ]),
    "relief": ("安心", ["よかったぁ。", "ほっとした。無事でよかった。", "そっか、それなら安心だね。"], [
        ("a", "[relieved]", "ほっとして、力の抜けたやわらかい声。", 1.0),
        ("b", "[soft exhale][relieved, warm]", "息をついて、ほっとした声で。やわらかく。", 1.05),
    ]),
    "cheer": ("励まし", ["だいじょうぶ、できるよ。", "ここまで来たんだもん、あと少しだよ。", "失敗しても平気。いっしょにやり直そう。"], [
        ("a", "[warm, encouraging]", "あたたかく、前向きに励ます。押しつけない。", 1.0),
        ("b", "[gentle, reassuring]", "そばで支えるように、やさしく落ち着いて励ます。", 1.0),
    ]),
}


# Whole answers, as the app says them now (a feeling for each sentence, a long first sentence cut once, each end made
# a breath long) beside how it said them before (#78: every sentence plain, cut after every comma, ends as they came).
ANSWERS = [
    "えっ、ほんと？やった、できたね！ここまで来たんだもん、すごいよ。",
    "そっか……。それは、ちょっと悲しいな。でもね、話してくれてありがとう。",
    "ふぁ……。んー、まだねむいから、もうちょっとだけ寝ててもいいかな。おやすみ。",
    "えへへ、そんなふうに言ってもらえると、なんだかすごく照れちゃうな。ありがと。",
    "ちょっと疲れてない？無理しないでね。だいじょうぶ、あとはいっしょにやろう。",
    "今日はね、朝からずっとひなたにいて、雲が流れていくのを見ていたら、眠っちゃってたんだ。起きたら夕方だったよ。",
    "うーん、それはね、たぶん設定のファイルが古いままになっていて、新しいほうを読めていないんだと思う。いっしょに見てみよっか。",
]


def old_split(text):
    """#78's cut: after every comma, until a piece is 24 characters or less."""
    if len(text) <= 24:
        return [text]
    cut = next((i + 1 for i, char in enumerate(text[:24]) if char in "、，," and i + 1 >= 4), None)
    rest = text[cut:].strip() if cut else ""
    if not cut or len(rest) < 4 or not any(c.isalnum() for c in rest):
        return [text]
    return [text[:cut]] + old_split(rest)


def as_the_app(worker, feeling, text, piece=False, seed=SEED):
    """One line as the app makes it now: the feeling's tag, way and length, and its end made a breath long."""
    tag, how, length = delivery.FEELINGS[feeling]
    _, data = worker.say(f"[{tag}]{text}", instructions=how, seed=seed, duration_scale=round(length * delivery.LENGTH, 3))
    tail = delivery.Tail(RATE, "piece" if piece else "sentence")
    return tail.feed(data) + tail.finish(), tail.cut


def answers(worker, out):
    rows = []
    plain_tag, plain_how, _ = delivery.FEELINGS["neutral"]
    for index, answer in enumerate(ANSWERS):
        sentences = list(voice_worker.speech_parts(answer, True))
        before = [piece for piece in old_split(sentences[0])] + sentences[1:]
        data = b"".join(worker.say(f"[{plain_tag}]{piece}", instructions=plain_how, seed=SEED)[1] for piece in before)
        (out / f"answer{index + 1}-before.wav").write_bytes(bench.wave_bytes(data))
        felt, now, data, cut = [], [], b"", 0
        for number, sentence in enumerate(sentences):
            feeling = delivery.choose(sentence, delivery.Context(previous=tuple(felt)))
            felt.append(feeling)
            pieces = delivery.split(sentence, feeling) if number == 0 else [sentence]
            for position, piece in enumerate(pieces):
                sound, lost = as_the_app(worker, feeling, piece, position < len(pieces) - 1)
                data, cut = data + sound, cut + lost
                now.append(f"{piece}〔{FEELINGS[feeling][0]}〕")
        (out / f"answer{index + 1}-now.wav").write_bytes(bench.wave_bytes(data))
        rows.append((index + 1, " ／ ".join(before), " ／ ".join(now)))
        print("answer", index + 1, felt, "cut ends", cut, flush=True)
    return rows


def samples(data):
    return np.frombuffer(data, dtype="<i2").astype(np.float32) / 32768


def pitch(wave):
    """The median pitch (Hz) and how far it moves (semitones between the 10th and 90th percentile) over voiced frames."""
    size, hop, found = 2048, 480, []
    window = np.hanning(size)
    for start in range(0, len(wave) - size, hop):
        frame = wave[start:start + size]
        if np.sqrt(np.mean(frame ** 2)) < 0.02:
            continue
        frame = (frame - frame.mean()) * window
        spectrum = np.fft.rfft(frame, 4096)
        corr = np.fft.irfft(spectrum * np.conj(spectrum))
        low, high = RATE // 500, RATE // 120
        lag = low + int(np.argmax(corr[low:high]))
        if corr[lag] > 0.45 * corr[0]:
            found.append(RATE / lag)
    if len(found) < 5:
        return 0.0, 0.0
    found = np.array(found)
    return float(np.median(found)), float(12 * np.log2(np.percentile(found, 90) / np.percentile(found, 10)))


def colour(wave):
    """The long-term spectrum in 40 bands (dB), which follows who speaks more than what is said."""
    size, hop = 2048, 512
    frames = [wave[i:i + size] * np.hanning(size) for i in range(0, len(wave) - size, hop)
              if np.sqrt(np.mean(wave[i:i + size] ** 2)) >= 0.02]
    if not frames:
        return np.zeros(40)
    power = np.mean(np.abs(np.fft.rfft(np.array(frames), axis=1)) ** 2, axis=0)
    edges = np.geomspace(100, 12000, 41) * size / RATE
    bands = np.array([power[int(a):max(int(b), int(a) + 1)].mean() for a, b in zip(edges, edges[1:])])
    level = 10 * np.log10(bands + 1e-12)
    return level - level.mean()


def measure(data, text):
    wave = samples(data)
    seconds = len(wave) / RATE
    loud = np.abs(wave) > 0.02
    spoken = (np.flatnonzero(loud)[-1] - np.flatnonzero(loud)[0]) / RATE if loud.any() else 0.0
    median, moves = pitch(wave)
    letters = sum(1 for c in text if c not in "、。！？…〜 ・「」（）!?")
    tail = wave[-int(0.1 * RATE):]
    return {
        "seconds": round(seconds, 2), "pitch": round(median), "moves": round(moves, 1),
        "rate": round(float(letters / spoken), 1) if spoken else 0.0, "level": round(float(20 * np.log10(np.sqrt(np.mean(wave ** 2)) + 1e-9)), 1),
        "peak": round(float(np.abs(wave).max()), 2), "tail": round(float(np.sqrt(np.mean(tail ** 2))), 4),
        "silence_end": round(float(seconds - (np.flatnonzero(loud)[-1] / RATE if loud.any() else 0)), 2),
    }, colour(wave)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--voice", type=Path)
    parser.add_argument("--only", nargs="*")
    args = parser.parse_args()
    voice = args.voice or next((args.home / "cache/speech-voice").glob("*.voice.gguf"))
    args.out.mkdir(parents=True, exist_ok=True)
    worker = bench.Worker(args.home / "bin/speech.exe", args.home / "models" / MODEL, voice, 8, "w384-48k", "auto")
    plain_tag, plain_how, _ = delivery.FEELINGS["neutral"]
    numbers, sections = {}, []
    for feeling, (title, lines, ways) in FEELINGS.items():
        if args.only and feeling not in args.only:
            continue
        rows = []
        for index, text in enumerate(lines):
            base, _ = as_the_app(worker, "neutral", text)
            base_numbers, base_colour = measure(base, text)
            cells = []
            for key, tag, how, scale in ways:
                row, data = worker.say(tag + text, instructions=how, seed=SEED, duration_scale=round(scale * delivery.LENGTH, 3))
                tail = delivery.Tail(RATE)
                data = tail.feed(data) + tail.finish()
                name = f"{feeling}-{key}-{index + 1}.wav"
                (args.out / name).write_bytes(bench.wave_bytes(data))
                found, shade = measure(data, text)
                found["make"], found["cut"] = round(row["whole"], 2), tail.cut
                # how far the voice's colour is from the plain way of the same line (dB, root mean square over the bands)
                found["colour"] = round(float(np.sqrt(np.mean((shade - base_colour) ** 2))), 1)
                found["pitch_ratio"] = round(found["pitch"] / base_numbers["pitch"], 2) if base_numbers["pitch"] else 0
                numbers[name] = dict(found, feeling=feeling, way=key, text=text, tag=tag, how=how, scale=scale)
                cells.append((name, key, tag, how, scale, found))
                print(name, found, flush=True)
            rows.append((text, cells))
        sections.append((feeling, title, ways, rows))
    spoken = answers(worker, args.out) if not args.only else []
    worker.close()
    (args.out / "numbers.json").write_text(json.dumps(numbers, ensure_ascii=False, indent=1), encoding="utf-8")
    (args.out / "index.html").write_text(page(sections, spoken), encoding="utf-8")


def mark(name):
    return (f'<label><input type="radio" name="{name}" value="good">よい</label> '
            f'<label><input type="radio" name="{name}" value="ok">ふつう</label> '
            f'<label><input type="radio" name="{name}" value="bad">だめ</label><br>'
            f'<input type="text" data-note="{name}" placeholder="ひとこと" size="18">')


def page(sections, spoken):
    parts = []
    if spoken:
        rows = "".join(
            f'<tr><td>{number}</td>'
            f'<td><audio controls preload="none" src="answer{number}-before.wav"></audio><br>{mark(f"answer{number}-before")}<br><small>{html.escape(before)}</small></td>'
            f'<td><audio controls preload="none" src="answer{number}-now.wav"></audio><br>{mark(f"answer{number}-now")}<br><small>{html.escape(now)}</small></td></tr>'
            for number, before, now in spoken)
        parts.append("<h2 id='answers'>ひとつの返事として</h2><p>左は前（#78）：どの文も「ふつう」、はじめの長い文は読点ごとに切る。"
                     "右はいま：文ごとに感情を選び、切るのは 1 か所まで、文の終わりの無音を息つぎの長さにそろえる。"
                     "「／」が作る単位の切れ目、〔 〕が選ばれた感情。一文ごとに別人のように変わっていないかを聞く。</p>"
                     f"<table><tr><th>#</th><th>前</th><th>いま</th></tr>{rows}</table>")
    for feeling, title, ways, rows in sections:
        used = delivery.FEELINGS[feeling]
        legend = "".join(f"<li><b>{key}</b>{'（いまアプリが使う）' if (tag, how, scale) == (f'[{used[0]}]', used[1], used[2]) else ''}："
                         f"<code>{html.escape(tag)}</code> {html.escape(how)}"
                         f"{'（長さ ' + str(scale) + ' 倍）' if scale != 1.0 else ''}</li>" for key, tag, how, scale in ways)
        body = []
        for text, cells in rows:
            tds = "".join(
                f'<td><audio controls preload="none" src="{name}"></audio><br>{mark(name)}<br>'
                f'<small>{"語尾が切れた・" if found["cut"] else ""}{found["seconds"]} 秒・高さ {found["pitch"]} Hz（ふつうの {found["pitch_ratio"]} 倍）・'
                f'1 秒 {found["rate"]} 字・声色の差 {found["colour"]}</small></td>'
                for name, key, tag, how, scale, found in cells)
            body.append(f"<tr><td>{html.escape(text)}</td>{tds}</tr>")
        head = "".join(f"<th>{key}</th>" for key, *_ in ways)
        parts.append(f"<h2 id='{feeling}'>{html.escape(title)}</h2><ul>{legend}</ul>"
                     f"<table><tr><th>文</th>{head}</tr>{''.join(body)}</table>")
    script = """
const KEY='nemu-voice-emotion-marks';
const saved=JSON.parse(localStorage.getItem(KEY)||'{}');
function keep(){localStorage.setItem(KEY,JSON.stringify(saved));}
for(const r of document.querySelectorAll('input[type=radio]')){
  if(saved[r.name]&&saved[r.name].mark===r.value)r.checked=true;
  r.addEventListener('change',()=>{(saved[r.name]=saved[r.name]||{}).mark=r.value;keep();});
}
for(const n of document.querySelectorAll('input[data-note]')){
  const k=n.dataset.note; if(saved[k]&&saved[k].note)n.value=saved[k].note;
  n.addEventListener('input',()=>{(saved[k]=saved[k]||{}).note=n.value;keep();});
}
document.getElementById('save').addEventListener('click',()=>{
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(saved,null,1)],{type:'application/json'}));
  a.download='voice-emotion-marks.json'; a.click();
});
"""
    links = ("<a href='#answers'>ひとつの返事として</a> " if spoken else "") + " ".join(
        f"<a href='#{feeling}'>{html.escape(title)}</a>" for feeling, title, _, _ in sections)
    return (
        "<!doctype html><meta charset=utf-8><title>ネムの声 感情ごとの聞き比べ（#82）</title>"
        "<style>body{font-family:sans-serif;margin:24px}td,th{border:1px solid #ccc;padding:6px;vertical-align:top}"
        "table{border-collapse:collapse}small{color:#555}</style><h1>ネムの声 感情ごとの聞き比べ（#82）</h1>"
        "<p>同じ文を、話し方の指定だけ変えて作った（シードも、参照の声も同じ。2 ステップ版・内蔵の GPU）。"
        "列ごとに「よい・ふつう・だめ」を付け、気づいたことをひとこと書く。付けた印はこのブラウザーに残り、"
        "「結果を保存」でファイルになる。どこにも送らない。</p>"
        "<p>数字は目安：「ふつうの◯倍」は、同じ文をふつうの話し方で作ったときと比べた声の高さ。"
        "「声色の差」は、同じ文のふつうの話し方との、声の響きの差（大きいほど別の声に近い）。</p>"
        f"<p>{links}　<button id='save'>結果を保存</button></p>{''.join(parts)}<script>{script}</script>")


if __name__ == "__main__":
    main()
