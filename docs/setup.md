# 開発環境のセットアップ

このファイルには、このリポジトリ（個人開発版 `noriakiumei/NEMU-Lab`）で開発するための手順だけを書く。別の PC での始め方とブランチ・チーム版の取り込みは [`personal-development.md`](personal-development.md)。

## はじめに（PC ごとに1回）

1. Git をインストールする
2. VS Code をインストールする
3. このリポジトリを clone する

   ```bash
   git lfs install
   git clone https://github.com/noriakiumei/NEMU-Lab.git
   cd NEMU-Lab
   git remote add upstream https://github.com/OyasumiDopaTec/NEMU.git
   git remote set-url --push upstream DISABLED_NO_PUSH
   ```

   - `git lfs install` は、PC ごとに1回だけ。NEMU. の3Dモデルを [Git LFS](https://git-lfs.com/) で持っているため（Windows の Git には、はじめから入っている。Mac は `brew install git-lfs` で入れる）。
   - もう clone してある人は、`git lfs install` のあと、リポジトリの中で `git lfs pull` を1回実行する。
   - しないと、`app/public/models/nemu.vrm` が小さなテキストのままになり、NEMU. の代わりに仮の体（青い体）が出る。

   - `upstream`（チーム版）は取得専用。push 先を `DISABLED_NO_PUSH` にして、誤って書き込めないようにする。

4. Claude Code か Codex をこのフォルダで開く。どちらも直下の `AGENTS.md`（Claude Code は `CLAUDE.md` 経由）を読む。

## 技術スタック別

アプリ本体は `app/` にある（Tauri 2。フロントエンドは TypeScript、バックエンドは Rust）。

### PR のビルドを試す（何も入れなくてよい）

Rust や依存の版が変わる PR（下書きを除く）には、GitHub Actions が Windows 用のインストーラーを作り、その実行のページの Artifacts に置く（個人開発版では Releases に置かない）。Rust も Node.js も要らないが、GitHub へのログインは要る。

1. PR の「Checks」→「アプリのビルド」→ 実行のページ（Summary）の「NEMU. を試す」か「Artifacts」の `NEMU-pr<番号>` を押す。zip で落ちてくる。
2. zip を開いて、中の `NEMU_…_x64-setup.exe` を実行する。
3. 「Windows によって PC が保護されました」という青い画面が出たら、「詳細情報」→「実行」を押す。インストーラーに署名（発行元の証明）を付けていないので、この警告が出る。
4. インストーラーの画面で「次へ」→「インストール」と進め、最後に「完了」を押す。NEMU. が起動して、デスクトップの右下に立つ。

- 管理者の確認は出ない。自分のユーザーにだけ入る（`%LOCALAPPDATA%\NEMU`）。2回目からは、スタートメニューの「NEMU」で起動できる。
- 入れておけるのは1つ。別の PR のインストーラーを実行すると「既にインストールされています」と出るので、そのまま「次へ」を押す。前のものに上書きされる。
- 終わるときは、タスクトレイの NEMU. のアイコン（「^」の中に隠れていることがある）をクリックして「NEMU. を終了」を選ぶ。消すときは、Windows の「設定」→「アプリ」→「インストールされているアプリ」で「NEMU」をアンインストールする。
- 確かめることの一覧は [`app/README.md`](../app/README.md)。
- `main` のインストーラーが欲しいときは、Actions →「アプリのビルド」→「Run workflow」で `main` を選んで動かす。
- Artifacts は 7 日で消える（無料の置き場所が 500 MB のため）。要るときは、PR の「Checks」から動かし直す。
- 「スマート アプリ コントロール」がオンの PC では、署名のないアプリは止められ、「詳細情報」→「実行」でも進めない。オンかどうかは、「Windows セキュリティ」→「アプリとブラウザー コントロール」→「スマート アプリ コントロール」で見られる。オンのときは、別の PC で試す（オフにすると、その PC を守るしくみが 1 つ減る。オフにするかは、PC の持ち主が決める）。
- 画面だけの PR には、そのままではインストーラーはできない。欲しいときは、Actions →「アプリのビルド」→「Run workflow」で、そのブランチを選んで動かす。

### Windows：入れるもの（1回目だけ）

PowerShell で、上から順に実行する。

```powershell
winget install --id Rustlang.Rustup --source winget --exact
```

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --source winget --exact --override "--passive --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

```powershell
winget install --id OpenJS.NodeJS.LTS --source winget --exact
```

- 1つ目は Rust、2つ目は Rust のビルドに要る C++ ビルドツール、3つ目は Node.js（22 以上。入っていれば要らない）。
- C++ ビルドツールは数 GB あり、入れるのに 10〜20 分かかる。途中で管理者の確認が出たら「はい」を押す。
- 入れ終わったら、ターミナル（VS Code も）を開き直す。開き直さないと `cargo` や `rustc` が見つからない。
- 確かめ方：`rustc -V` と `node -v` で版が出る。

### Mac：入れるもの（1回目だけ）

`xcode-select --install`（Xcode のコマンドライン道具）と、[Rust](https://www.rust-lang.org/tools/install)、Node.js（22 以上）を入れる。Mac では、まだ動かして確かめていない。

### 起動する

```bash
cd app
npm install
npm run app
```

- 最初の起動は Rust のビルドで数分かかる。2回目からは速い。
- デスクトップの右下に NEMU. が出る。終わるときは、タスクトレイの NEMU. のアイコン（「^」の中に隠れていることがある）をクリックして「NEMU. を終了」を選ぶ。
- 同じ identifier の NEMU. は、1 つしか動かない。インストールした NEMU. などが動いていると、`npm run app` のほうは何も出さずに終わり、動いているほうの家のウィンドウが前に出る。先に終わらせるか、下の「隔離して試す」で起動する。
- 確かめることの一覧は [`app/README.md`](../app/README.md)。
- Windows 10 の PC で透明な部分が黒くならないかは、まだ確かめていない。

### 隔離して試す（ふだんの NEMU. の記憶を使わない）

記憶・人格・会話まわりの確認は、別の保存先で起動して行う。`app/` で、PowerShell から実行する。

```powershell
$env:NEMU_DEV_ROOT = "$env:TEMP\nemu-dev\root"
npm.cmd run app -- --config '{\"identifier\":\"dev.nemu.lab.test\"}'
```

- `NEMU_DEV_ROOT` は「ドキュメント\NEMU」の代わりの置き場所（デバッグビルドだけで効く）。identifier を変えると、`%APPDATA%` と `%LOCALAPPDATA%` の保存先（AI の同意・記憶・人格の DB・会話の短期記憶）も別になる。
- ElevenLabs のキーは Windows の資格情報にあり、identifier を変えても同じ場所にある。`NEMU_DEV_ROOT` で起動したアプリは、これを読まず、保存もしない（NEMU-Lab #81。`voice.log` は、はじめから `cloud=no`）。声は、この PC で作るものと録音だけになる
- Copilot キーの Windows の設定（レジストリ）も PC に 1 つなので、`NEMU_DEV_ROOT` で起動したアプリは読み書きしない（NEMU-Lab #81）
- 頭脳の CLI はその PC のものがそのまま使われる。実際の AI に送りたくないときは、偽の CLI（`claude.cmd` など）を置いたフォルダを `PATH` の先頭に入れて起動する。
- 終わったら `$env:NEMU_DEV_ROOT` のフォルダと、`%APPDATA%`・`%LOCALAPPDATA%` の `dev.nemu.lab.test` を消す。

### Rust を入れずに、フロントエンドだけ動かす

3D や動きを作る人は、Node.js だけで作業できる。

```bash
cd app
npm install
npm run dev
```

http://localhost:1420 を Chrome で開く。バックエンドはダミーが代わりに返事をする（クリックを下のアプリに通すところだけは、Tauri で起動したときにしか確かめられない）。
