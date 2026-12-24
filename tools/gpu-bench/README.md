# GPU 使用率を測る（Windows）

NEMU. の GPU 使用率を、家の中・デスクトップに出たあと・影なし・フレームを間引いたとき、で比べる道具。アプリのコードは変えずに測る。
決めたことと、これまでの数字は [決定 029](../../docs/decisions/029-draw-only-when-needed.md)。

## 使い方

1. 動いている NEMU. を、タスクトレイから終了する（この道具は、使う人が起動した NEMU. を止めない）
2. PowerShell で実行する（Node.js 22 以上）

   ```powershell
   node tools\gpu-bench\bench.mjs "$env:LOCALAPPDATA\NEMU\nemu.exe" result.json
   ```

3. 4 分ほど、PC を触らずに待つ。ネムが家から出たり戻ったりして、最後に表が出る

## しくみ

- NEMU. を WebView2 のリモートデバッグつき（`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333`）で起動し、CDP で体のウィンドウと家のウィンドウにつなぐ
- `requestAnimationFrame` を差し替えて、描く回数を間引く・止める。ネムを出す・戻す、影をつける・消すは、設定画面と同じコマンド（`set_nemu_place`・`set_shadow`）を呼ぶ
- GPU 使用率は、PowerShell の `Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage'` を 1 秒ごとに読み、NEMU. のプロセス（WebView2 を含む）・dwm.exe・PC 全体で合計する
- 1 つの条件を測る秒数は、環境変数 `BENCH_SAMPLE_SEC`（はじめは 8）
