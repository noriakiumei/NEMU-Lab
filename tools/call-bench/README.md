# AI を呼んでいるあいだのメモリと CPU を測る（Windows）

NEMU. と、その子プロセス（WebView2・頭脳の CLI・声の CLI）が使うメモリと CPU を、プロセスの名前ごとに読む道具。読むだけで、何も止めない・変えない。NEMU-Lab #14（V2-017）のために作った。

## 使い方

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\call-bench\sample.ps1 -RootPid <nemu.exe の PID> -Seconds 60 -Out result.csv
```

- `-IntervalSec`：読む間隔（はじめは 2 秒）。
- 出るもの：時刻（秒）、プロセスの名前、数、private（そのプロセスだけのメモリ、MB）、working（いま物理メモリに載っている量、MB）、CPU（1 コアを 100 とした割合）。`TOTAL` は合計。
- PID は `tasklist /FI "IMAGENAME eq nemu.exe"` で分かる。

## 読み方

- 比べるのは private。working は、ほかのプロセスと共有している分を重ねて数え、PC のメモリが足りないときは小さく出る。
- CPU は前の回からの差。はじめの 1 回は 0 になる。

## 測る手順（#14）

実際の AI を動かすので、本人が明示したときだけ行う。

1. 確認用のアプリを、別の保存先で起動する（[setup.md](../../docs/setup.md) の「隔離して試す」）。
2. 何もしないで 30 秒、チャットで 1 回話しかけて返事が終わるまで、終わってから 30 秒、を続けて測る。
3. これを 3 回くり返し、名前ごとの private と CPU の中央値を比べる。

## 1 つの手順で測る（`run.mjs`）

```powershell
node tools/call-bench/run.mjs "<確認用の nemu.exe>" <確認用の置き場所> result.json
```

確認用のアプリを起動し、同意の前 30 秒 → 同意のあと 30 秒 → 1 回話しかけて返事が終わるまで → そのあと 30 秒を測って、`result.json` と `result.csv` を書く。終わったら、起動したアプリだけを止める。

- **実際の AI（Claude Code の CLI）を 1 回呼ぶ。** 本人が明示したときだけ動かす。
- 確認用の nemu.exe は、別の identifier で作ったもの（`docs/setup.md`「隔離して試す」）。ふだんの NEMU. は止めない。
- Codex と Antigravity は、身代わりを置いて呼ばれないようにする。
- 話しかけることばは `BENCH_TEXT`、待つ秒数は `BENCH_IDLE_SEC` で変えられる。
