"""A page to hear the voice patterns side by side: the same answers said by each candidate, the way the app says them.

    python -B tools/voice/listen_patterns.py <speech.cpp's folder> <folder of extra voice files> <folder to write>
        [--seeds 7,31] [--device auto]

Every answer is cut into sentences, each sentence gets its feeling and is made on its own, exactly as the worker does
(irodori_voice.speech_parts, patterns.Pattern.choose, delivery.split and delivery.Tail), so what is heard here is what
the app would say. Nothing leaves this PC. The page keeps the listener's marks in the browser (localStorage) and
can show them as text to copy.

The candidates: B is the first voice as the app has it, F is the second voice as the app has it (patterns.py); the
others change one thing each, so that the ear can tell what the thing does. The extra voice files (other recordings
of voice 14) are made with `pattern_lab.py voices`; a candidate whose file is missing is left out."""
import argparse
from dataclasses import replace
import html
import importlib.util
import json
from pathlib import Path
import statistics
import sys
import time

HERE = Path(__file__).resolve().parent
APP_VOICE = HERE.parents[1] / "app/src-tauri/voice"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


lab = load("pattern_lab", HERE / "pattern_lab.py")
voice = load("irodori_voice", APP_VOICE / "irodori_voice.py")
patterns, delivery = voice.patterns, voice.delivery
FIRST, SECOND = patterns.get(patterns.DEFAULT), patterns.get("presentation")

# What Codex's study called D: the second recording with three written ways of speaking and no tag of its own.
STUDY = dict(SECOND.styles)
STUDY.update({
    "neutral": ("gentle", "息を少し混ぜ、低めにひと息で即答する。最後の母音は小さく。", 1.0),
    "joy": ("gentle", "声を張らず一瞬だけうれしそうに弾んで、静かに戻る。", 1.0),
    "cheer": ("gentle", "友だちにそっと伝える。少し眠そうに、言葉は明瞭に。語尾は小さく収める。", 1.0),
})
# id -> (what it is, the pattern, {feeling: another voice for that feeling})
CANDIDATES = {
    "B": ("パターン1（いまのアプリ）：声14、いまの話し方", FIRST, {}),
    "C": ("参照だけ変更：声14 の 3 本（N14-12・16・11）、話し方はパターン1 のまま", replace(FIRST, voice="second", returns=False), {}),
    "D": ("Codex の案 D：C の参照 ＋ 話し方の説明文 3 種", replace(SECOND, voice="second", styles=STUDY, returns=False), {}),
    "E": ("声14 のまま ＋ パターン2 の話し方", replace(SECOND, voice="nemu"), {}),
    "F": ("パターン2（いまのアプリ）：C の参照 ＋ タグだけの話し方、弾むのは 1 文だけ", replace(SECOND, voice="second"), {}),
    "G": ("F ＋ 感情ごとに参照も替える（うれしい文は明るい 4 本、眠い文は眠そうな 4 本）",
          replace(SECOND, voice="second", styles={**SECOND.styles, "joy": ("cheerful, warm", "", 1.0)}),
          {"joy": "bright4", "laugh": "bright4", "drowsy": "sleep4"}),
    "H": ("参照を落ち着いた 8 本に ＋ パターン2 の話し方", replace(SECOND, voice="calm8"), {}),
}
ANSWERS = [
    "ガチャ回してる。",
    "ネムには、ネムのこころがある。",
    "ちょ、つかまないで。いたっ！",
    "ふふ、くすぐったいってば。",
    "もうすぐ、発表の時間だよ。",
    "できた。もう寝ていい？",
    "ね、明日もネムに会いにきてね。",
    "おかえり。",
    "ありがと〜。",
    "もうちょっとだけ、そばにいて。",
    "やった、当たったよ！すごい、ほんとに出た。……ふう、ちょっと疲れた。",
    "えっ、ほんと？それは知らなかった。",
    "それはね、たぶん設定のファイルが古いままなんだと思う。",
    "ふぁ……ねむい。おやすみ。",
    "大丈夫？無理しないでね。",
    "むー、もうちょっと遊びたかったのに。",
    "わあ、うれしい！ありがとう。大事にするね。",
    "今日は雨だから、窓の外がずっと灰色で、なんだか一日じゃう眠たい感じがするね。".replace("じゃう", "じゅう"),
]


def say(worker, pattern, others, answer, seed):
    """One answer as the app says it: (sound, the sentences with their feelings, seconds to the first sound,
    seconds to make it all)."""
    sound, said, feelings, first, total = b"", [], [], None, 0.0
    for number, sentence in enumerate(voice.speech_parts(answer, True)):
        feeling = pattern.choose(sentence, delivery.Context(previous=tuple(feelings)))
        feelings.append(feeling)
        pieces = delivery.split(sentence, feeling) if number == 0 else [sentence]
        for index, piece in enumerate(pieces):
            tag, caption, length = pattern.styles[feeling]
            options = {"duration_scale": round(length * delivery.LENGTH, 3), "seed": seed + number * 10 + index}
            if caption:
                options["instructions"] = caption
            took, pcm = worker.say(f"[{tag}]{piece}", others.get(feeling, pattern.voice), **options)
            tail = delivery.Tail(lab.RATE, "piece" if index < len(pieces) - 1 else "sentence")
            sound += tail.feed(pcm) + tail.finish()
            first = took["first"] if first is None else first
            total += took["whole"]
        said.append((sentence, feeling))
    return sound, said, first, round(total, 2)


def make(home, extra, out, seeds, device):
    files = {"nemu": FIRST, "second": SECOND}
    found = {}
    for name, pattern in files.items():
        made = voice.speech_voice_path(home / "models" / lab.MODEL, APP_VOICE / pattern.reference, home / "cache", pattern.voice)
        if not made.is_file():
            made = voice.speech_voice_file(home / "bin/speech.exe", home / "models" / lab.MODEL, APP_VOICE / pattern.reference,
                                           home / "cache", name=pattern.voice)
        found[name] = made
    for name in ("bright4", "sleep4", "calm8"):
        if (extra / f"{name}.voice.gguf").is_file():
            found[name] = extra / f"{name}.voice.gguf"
    usable = {key: value for key, value in CANDIDATES.items()
              if value[1].voice in found and all(name in found for name in value[2].values())}
    out.mkdir(parents=True, exist_ok=True)
    worker = lab.Worker(home, found, device=device)
    rows = []
    try:
        worker.say("[gentle]あ。", "nemu")  # the first line after loading is slow: not counted
        for number, answer in enumerate(ANSWERS, 1):
            for seed in seeds:
                order = list(usable)
                order = order[number % len(order):] + order[:number % len(order)]  # no candidate is always made first
                for key in order:
                    _, pattern, others = usable[key]
                    sound, said, first, total = say(worker, pattern, others, answer, seed)
                    name = f"a{number:02d}-{key}-s{seed}.wav"
                    (out / name).write_bytes(lab.wave_bytes(sound))
                    measured, _ = lab.measure(sound, answer)
                    rows.append({"answer": number, "text": answer, "candidate": key, "seed": seed, "file": name,
                                 "said": said, "first": first, "made": total, **measured})
                    print(f"{name} first {first:.2f} made {total:.2f} {' / '.join(feeling for _, feeling in said)}", flush=True)
    finally:
        worker.close()
    result = {"when": time.strftime("%Y-%m-%d %H:%M"), "model": lab.MODEL, "device": worker.ready.get("model", {}).get("device"),
              "candidates": {key: {"what": what, "voice": pattern.voice, "styles": pattern.styles, "others": others,
                                   "returns": pattern.returns}
                             for key, (what, pattern, others) in usable.items()},
              "rows": rows}
    (out / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=1), encoding="utf-8")
    return result


PAGE = """<!doctype html><html lang="ja"><meta charset="utf-8"><title>NEMU. 声のパターンの聞き比べ</title>
<style>
body{font:15px/1.6 system-ui,"Yu Gothic UI",sans-serif;margin:0 auto;max-width:1180px;padding:16px 20px 80px;color:#1c1b1f;background:#fbf8ff}
h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:26px 0 6px}small,.note{color:#5d5a66;font-size:13px}
.bar{position:sticky;top:0;background:#fbf8ff;padding:8px 0;border-bottom:1px solid #d9d4e3;display:flex;flex-wrap:wrap;gap:8px;align-items:center;z-index:2}
button{font:inherit;border:1px solid #8a84a0;background:#fff;border-radius:16px;padding:3px 12px;cursor:pointer}
button.on{background:#6246c9;color:#fff;border-color:#6246c9}button:focus-visible{outline:2px solid #6246c9;outline-offset:2px}
.cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px}
.card{border:1px solid #d9d4e3;border-radius:10px;padding:8px 10px;background:#fff}.card.playing{border-color:#6246c9;box-shadow:0 0 0 2px #6246c955}
.card b{font-size:15px}.row{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin-top:4px}
.star{border:none;background:none;font-size:20px;padding:0 4px;color:#b9b3c9}.star.on{color:#d9a400;background:none}
select,input[type=text]{font:inherit;padding:2px 4px;border:1px solid #b9b3c9;border-radius:6px}input[type=text]{width:100%;box-sizing:border-box}
.cond{display:none}.show .cond{display:block}table{border-collapse:collapse;font-size:13px}td,th{border:1px solid #d9d4e3;padding:3px 8px;text-align:right}th:first-child,td:first-child{text-align:left}
textarea{width:100%;height:120px;font:12px monospace}
</style>
<h1>NEMU. 声のパターンの聞き比べ</h1>
<p class="note">__WHEN__ ／ __MODEL__ ／ __DEVICE__。同じ返事を、候補ごとにアプリと同じ手順（文に分ける・文ごとに感情を決める・1 文ずつ作る）で作りました。どれもこの PC だけで作った音です。
印と点数はこのブラウザに保存されます。<b>見る点は 3 つ：声色／話し方・間／感情とその戻り方。</b></p>
<div class="bar">
<button id="blind">目隠し（候補名を隠す）</button><button id="cond">作った条件を見せる</button>
<button id="stop">止める</button><span id="seeds"></span><span class="note" id="now"></span>
</div>
<div id="legend"></div><div id="list"></div>
<h2>つけた印と点数</h2><div id="totals"></div>
<p><button id="export">文字にして見せる（コピー用）</button> <button id="clear">印と点数を消す</button></p><textarea id="out" readonly hidden></textarea>
<h2>作るのにかかった時間（秒、中央値）</h2><div id="times"></div>
<script>
const DATA=__DATA__;const KEY='nemu-listen-patterns-v1';
const saved=JSON.parse(localStorage.getItem(KEY)||'{}');const keep=()=>localStorage.setItem(KEY,JSON.stringify(saved));
let blind=!!saved._blind,seed=DATA.seeds[0],audio=null,queue=[];
const keys=Object.keys(DATA.candidates);
// in the blind test each answer shows the candidates in an order of its own, the same at every visit
function order(answer){if(!blind)return keys;let s=(saved._salt||(saved._salt=Math.floor(Math.random()*1e9),keep(),saved._salt))+answer*7919;
 const a=keys.slice();for(let i=a.length-1;i>0;i--){s=(s*1103515245+12345)%2147483648;const j=s%(i+1);[a[i],a[j]]=[a[j],a[i]];}return a;}
const el=(tag,attrs={},...kids)=>{const e=document.createElement(tag);for(const k in attrs){if(k=='class')e.className=attrs[k];else if(k.startsWith('on'))e.addEventListener(k.slice(2),attrs[k]);else e.setAttribute(k,attrs[k]);}e.append(...kids);return e;};
function stop(){queue=[];if(audio){audio.pause();audio=null;}document.querySelectorAll('.playing').forEach(c=>c.classList.remove('playing'));document.getElementById('now').textContent='';}
function play(list){stop();queue=list.slice();next();}
function next(){const row=queue.shift();if(!row){stop();return;}document.querySelectorAll('.playing').forEach(c=>c.classList.remove('playing'));
 const card=document.getElementById('c-'+row.answer+'-'+row.candidate);if(card){card.classList.add('playing');card.scrollIntoView({block:'nearest'});}
 audio=new Audio(row.file);audio.onended=()=>setTimeout(next,350);audio.onerror=next;audio.play();
 document.getElementById('now').textContent='再生中：'+row.text;}
const rowOf=(answer,candidate)=>DATA.rows.find(r=>r.answer==answer&&r.candidate==candidate&&r.seed==seed);
function draw(){const list=document.getElementById('list');list.textContent='';
 const legend=document.getElementById('legend');legend.textContent='';
 if(!blind){legend.append(el('h2',{},'候補'));for(const k of keys){const all=DATA.rows.filter(r=>r.candidate==k&&r.seed==seed);
  legend.append(el('div',{class:'row'},el('b',{},k),' '+DATA.candidates[k].what+' ',el('button',{onclick:()=>play(all)},'この候補を通して聞く')));}}
 const answers=[...new Set(DATA.rows.map(r=>r.answer))];
 for(const a of answers){const text=DATA.rows.find(r=>r.answer==a).text;const shown=order(a);
  list.append(el('h2',{},a+'. '+text+' ',el('button',{onclick:()=>play(shown.map(k=>rowOf(a,k)))},'順に聞く')));
  const cards=el('div',{class:'cards'});
  shown.forEach((k,i)=>{const row=rowOf(a,k);if(!row)return;const id=a+'|'+k;const mark=saved[id]||{};
   const star=el('button',{class:'star'+(mark.star?' on':''),title:'お気に入り',onclick:()=>{const m=saved[id]||(saved[id]={});m.star=!m.star;keep();draw();}},'★');
   const card=el('div',{class:'card',id:'c-'+a+'-'+k},
    el('div',{class:'row'},el('b',{},blind?'候補 '+'①②③④⑤⑥⑦⑧⑨'[i]:k),el('button',{onclick:()=>play([row])},'▶ 聞く'),star));
   const marks=el('div',{class:'row'});
   for(const [field,label] of [['tone','声色'],['way','話し方'],['feel','感情']]){const pick=el('select',{title:label,onchange:e=>{(saved[id]||(saved[id]={}))[field]=e.target.value;keep();totals();}},el('option',{value:''},label),...[5,4,3,2,1].map(n=>el('option',{value:n},label+' '+n)));pick.value=mark[field]||'';marks.append(pick);}
   const memo=el('input',{type:'text',placeholder:'気づいたこと',value:mark.memo||'',onchange:e=>{(saved[id]||(saved[id]={})).memo=e.target.value;keep();}});
   card.append(marks,memo,el('div',{class:'cond note'},
     (blind?'':DATA.candidates[k].what+'。 ')+row.said.map(s=>s[1]+'：['+DATA.candidates[k].styles[s[1]][0]+']').join(' → ')
     +' ／ はじめの音 '+row.first.toFixed(2)+' 秒、作る時間 '+row.made.toFixed(2)+' 秒、長さ '+row.seconds.toFixed(2)+' 秒、高さ '+row.pitch+' Hz'));
   cards.append(card);});
  list.append(cards);}
 document.getElementById('blind').className=blind?'on':'';totals();}
function totals(){const box=document.getElementById('totals');box.textContent='';const t=el('table',{},el('tr',{},...['候補','★','声色','話し方','感情','点をつけた数'].map(h=>el('th',{},h))));
 for(const k of keys){const marks=Object.entries(saved).filter(([id])=>id.endsWith('|'+k)).map(([,m])=>m);
  const mean=f=>{const v=marks.map(m=>+m[f]).filter(Boolean);return v.length?(v.reduce((a,b)=>a+b)/v.length).toFixed(1):'—';};
  t.append(el('tr',{},...[blind?'（目隠し中）':k,marks.filter(m=>m.star).length,mean('tone'),mean('way'),mean('feel'),marks.filter(m=>m.tone||m.way||m.feel).length].map(v=>el('td',{},''+v))));}
 box.append(t);if(blind)box.append(el('p',{class:'note'},'目隠しを外すと、候補ごとの合計が見えます。'));}
function times(){const med=v=>{v=v.slice().sort((a,b)=>a-b);return v.length?v[Math.floor(v.length/2)]:0;};
 const t=el('table',{},el('tr',{},...['候補','はじめの音まで','1 文だけの返事を作り終えるまで','そのうち 1 秒以内'].map(h=>el('th',{},h))));
 for(const k of keys){const rows=DATA.rows.filter(r=>r.candidate==k);const one=rows.filter(r=>r.said.length==1);
  t.append(el('tr',{},...[k,med(rows.map(r=>r.first)).toFixed(2),med(one.map(r=>r.made)).toFixed(2),one.filter(r=>r.made<=1).length+' / '+one.length].map(v=>el('td',{},''+v))));}
 document.getElementById('times').append(t,el('p',{class:'note'},'ほかの候補と続けて作ったときの値です。アプリでの値は、開発記録の表を見てください。'));}
document.getElementById('blind').onclick=()=>{blind=!blind;saved._blind=blind;keep();draw();};
document.getElementById('cond').onclick=e=>{document.body.classList.toggle('show');e.target.classList.toggle('on');};
document.getElementById('stop').onclick=stop;
document.getElementById('export').onclick=()=>{const out=document.getElementById('out');out.hidden=false;
 out.value=JSON.stringify(Object.fromEntries(Object.entries(saved).filter(([k])=>!k.startsWith('_'))),null,1);out.select();};
document.getElementById('clear').onclick=()=>{if(confirm('このページでつけた印と点数を、すべて消します。')){for(const k of Object.keys(saved))if(!k.startsWith('_'))delete saved[k];keep();draw();}};
const seeds=document.getElementById('seeds');DATA.seeds.forEach((s,i)=>seeds.append(el('button',{class:s==seed?'on':'',onclick:e=>{seed=s;seeds.querySelectorAll('button').forEach(b=>b.className='');e.target.className='on';stop();draw();}},(i+1)+' 回目の音')));
draw();times();
</script></html>"""


def page(result):
    data = {"candidates": result["candidates"], "rows": result["rows"], "seeds": sorted({row["seed"] for row in result["rows"]})}
    text = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return (PAGE.replace("__DATA__", text).replace("__WHEN__", html.escape(result["when"]))
            .replace("__MODEL__", html.escape(result["model"])).replace("__DEVICE__", html.escape(str(result["device"]))))


def summary(result):
    print(f"{'':3}{'first':>7}{'one sentence':>14}{'within 1 s':>12}{'pitch':>7}")
    for key in result["candidates"]:
        rows = [row for row in result["rows"] if row["candidate"] == key]
        one = [row for row in rows if len(row["said"]) == 1]
        print(f"{key:3}{statistics.median(row['first'] for row in rows):7.2f}{statistics.median(row['made'] for row in one):14.2f}"
              f"{sum(row['made'] <= 1 for row in one):8d}/{len(one):<3d}{statistics.median(row['pitch'] for row in rows):7.0f}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("home", type=Path)
    parser.add_argument("extra", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--seeds", default="7,31")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--page-only", action="store_true", help="write the page again from result.json")
    options = parser.parse_args()
    if options.page_only:
        result = json.loads((options.out / "result.json").read_text(encoding="utf-8"))
    else:
        result = make(options.home, options.extra, options.out, [int(seed) for seed in options.seeds.split(",")], options.device)
    (options.out / "index.html").write_text(page(result), encoding="utf-8")
    summary(result)
    print(options.out / "index.html")


if __name__ == "__main__":
    main()
