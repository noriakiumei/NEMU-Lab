# 006: PR は、CI が作る Windows のインストーラー（NSIS）で試す

- 日付：2026-12-07
- 変更：2026-12-17、個人開発版（NEMU-Lab）では Releases への公開と NEMU.ボットへの書き込みを外した。インストーラーは実行のページの Artifacts に置き、Windows のビルドが要る変更の PR と手で動かしたときだけ作る（[042](042-personal-repository.md)、[QUALITY.md](../development/QUALITY.md) の「何を動かすか」「配布」）。下の「決めたこと」のうち Releases・NEMU.ボット・プレリリースの片づけは、チーム時代の記録
- 決めた人：未定（この決定を足した PR のレビューで決める。案を出したのは AI）
- 前の決定：[001: フレームワークは Tauri 2](001-use-tauri.md)、[003: アプリ本体のコードは `app/` に置く](003-app-folder.md)

## 決めたこと

- `app/` が変わる PR と `main` への push のたびに、GitHub Actions（`.github/workflows/app-build.yml`）が `npm run tauri build` を実行し、Windows 用のインストーラーを Releases のプレリリースに置く（PR は `pr-<番号>`、`main` は `main-latest`。zip にしない）。レビューする人は、それをダウンロードして実行する。
- PR のときは、NEMU.ボットが、その PR のスレッドにダウンロードのリンクを書く。PR が閉じたら、プレリリースとタグを消す。
- インストーラーの形は NSIS（`NEMU_<版>_x64-setup.exe`）だけにする。`app/src-tauri/tauri.conf.json` の `bundle.targets` を `all` から `["nsis"]` に変えた。インストーラーの画面は日本語にした。
- インストーラーに署名はしない。

## 理由

- PR を手元でビルドするには、Rust と C++ ビルドツール（数 GB）を入れる必要がある。レビューする人と、3D や動きを作る人に、それを求めないため。
- NSIS のインストーラーは、管理者の確認なしで、自分のユーザーにだけ入る（`%LOCALAPPDATA%\NEMU`）。`all` のままだと MSI も一緒にできるが、MSI は PC の全員に入れる形で、入れるときに管理者の確認が出る。2つあると、どちらを使うか迷う。
- CI のコマンドを、手元と同じ `npm run tauri build` にできる（`bundle.targets` を設定に書いたので、CI だけの引数が要らない）。
- CI が毎回 `npm run tauri build` を通すので、型のエラーと Rust のビルドのエラーにも PR で気づける。

## 検討したほかの案

- `all` のまま（MSI と NSIS の両方を作る）：上の理由で選ばない。
- インストーラーを作らず、`nemu.exe` だけを置く：zip を開いて実行するだけで試せて、入れる・消すが要らない。ただし、デモ機に入れるときと同じ形（インストーラー）を、ふだんから試せなくなる。インストーラーで困ることが出てきたら、こちらを足す。
- インストーラーに署名する：Windows の警告（SmartScreen）が出なくなり、「スマート アプリ コントロール」がオンの PC でも動くようになる。証明書にお金と手続きが要るので、人が決める。ハッカソンのあいだは、警告の通り方を `docs/setup.md` に書いて済ませる。
- Artifacts に置くだけにする：Artifacts は、GitHub にログインしていないとダウンロードできず、zip で落ちてくる。チームの外の人に試してもらうたびに、ファイルを渡し直す手間が出る。pre-06 は公開リポジトリなので、Releases に置けばログインなしで落とせる。フォークから出した PR だけは、Releases に置く権限が無いので Artifacts のまま。
- PR のコメントにダウンロードのリンクを貼る：レビューの声かけは Discord に集まっているので、NEMU.ボットのスレッドに書くことにした（AGENTS.md のレビュー依頼と同じ場所）。

## 影響（変わること・注意すること）

- Releases の一覧に、開いている PR の数だけプレリリースとタグ（`pr-<番号>`）が並ぶ。`main-latest` も1つある。どれも「プレリリース」で、「Latest」にはならない。
- 同じ PR に push すると、プレリリースを消して作り直す（タグを新しいコミットに付け直すため）。作り直しの数秒は、リンクを押しても落ちてこない。
- 公開リポジトリなので、Releases のインストーラーは誰でもダウンロードできる。
- 署名していないので、ダウンロードしたインストーラーを実行すると「Windows によって PC が保護されました」と出る。「詳細情報」→「実行」で進める（`docs/setup.md`）。
- 版はどの PR も同じ（`0.1.0`）で、入れておけるのは1つ。別の PR のインストーラーを実行すると、前のものに上書きされる。
- Artifacts（フォークの PR のとき使う）は 90 日で消える（GitHub の初期設定）。
- `main` の最新版は、固定の URL https://github.com/p2hacks2026/pre-06/releases/download/main-latest/NEMU-main-setup.exe で落とせる。
- 想定する PC は Windows 11。インストーラーの確認では、Windows 10 と Mac を想定に入れていない（2026-12-07、noriakiumei）。`bundle.targets` が `["nsis"]` なので、Mac で `npm run tauri build` を実行しても、アプリの形（`.app`・`.dmg`）にはならない。
- **「スマート アプリ コントロール」がオンの PC では、NEMU. は動かない。** Windows は、安全だと判断できないアプリの署名を調べ、署名がなければ止める。アプリごとに通す方法はない（[Microsoft の FAQ](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions)）。インストーラーにも、入った `nemu.exe` にも署名がないので、どちらも止められる。動かすには、その PC でスマート アプリ コントロールをオフにするか、アプリに署名する。**デモ機がオンになっていないかを、先に見ておく**（見方は `docs/setup.md`）。
- WebView2 は、Windows 11 には最初から入っている（[Microsoft の資料](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)）。入っていない PC では、インストーラーが WebView2 をダウンロードして入れる（ネットにつながっている必要がある。失敗したら、エラーを出して止まる）。

## まだ確かめていないこと

- **スマート アプリ コントロールがオンの PC と、WebView2 が入っていない PC での実際の動き。** 上に書いたことは、Microsoft の資料と、Tauri が作ったインストーラーの定義（`installer.nsi`・`webview2.nsh`）を読んで確かめた。実機では試していない。開発に使っている PC はスマート アプリ コントロールがオフで（オンにすると、署名のない開発中のビルドも止められるおそれがある）、Windows 11 からは WebView2 を外せないため。
