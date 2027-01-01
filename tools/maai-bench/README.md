# maai-bench

MaAI の相づちの予測（`vap_bc_jp`・12.5 Hz、[MaAI](https://github.com/MaAI-Kyoto/MaAI) 0.3.6）が、この PC で 80 ミリ秒ごとの計算に間に合うかと、CPU・メモリの増え方を測る（#348）。アプリは変えない。作った雑音を入れるので、本人の声は使わない・残さない。

入れる物（約 2 GB）とモデル（約 0.8 GB）は、リポジトリの外に置く。PowerShell で、リポジトリのフォルダから：

```powershell
$dir = "$HOME\P2HACKS\NEMU_maai"          # 消せば元に戻る
$env:HF_HOME = "$dir\hf"
py -3.13 -m venv "$dir\venv"              # 3.10〜3.13
& "$dir\venv\Scripts\python.exe" -m pip install maai==0.3.6 psutil
& "$dir\venv\Scripts\python.exe" tools\maai-bench\bench.py
```

10 回の版は、最後の行に `--rate 10` を付ける。アプリの試し（設定の「デバッグ」の「相づちの間を、MaAI の予測で決める」）は 10 回の版を使うので、一度 `--rate 10` を実行してモデルを取っておく。10 回の版の部品の一部は、`$dir` ではなく `~/.cache/cpc` と `~/.cache/torch` に残る（全部消すときはそこも）。

出るもの：1 行目が PC と版、あとはスレッド数 1・2・4 ごとに、1 回の計算の時間（ミリ秒。80 を超えると間に合わない）、使った CPU（`cpu_cores` は 1.0 で 1 コア分）、メモリ（MB。読み込む前・部品を読んだあと・モデルを読んだあと・いちばん多いとき）。

クラウドの 4 コアの Linux（本人の PC ではない）では、2 スレッドで中央値 35 ミリ秒・99% が 47 ミリ秒、メモリは約 1.1 GB だった。
