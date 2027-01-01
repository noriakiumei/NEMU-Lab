# 共通の用語辞書

study-plan と、子の NEMU-Lab・for-pixiv・research・grad-exam のどこでも使う言葉。正本は study-plan のこのファイルで、子には `tools/kit/kit.mjs sync` で配る。子では直さない。

1 つのリポジトリだけで使う言葉は、そのリポジトリの `docs/glossary.md` に入れる。両方に同じ言葉を入れない。書き方の決まりは [`docs/development/WRITING.md`](development/WRITING.md)。

## 定義済み

| 用語 | 意味・使い方 | 出どころ |
| --- | --- | --- |
| 完了条件 | Issue の作業が終わったと判断するための条件。見出しは「完了条件」にそろえる。 | タコ山田（`noriakiumei`）、2026年12月6日、[判断記録]。「『完了条件』と『チェック項目』は同じ意味。『完了条件』にそろえる。」 |
| 機能／設計 | 「機能」は何を作るか、「設計」はどう作るかを話すときに使う。 | チーム、2026年12月6日の[議事録][12/6 議事録]。 |
| #~ | Discord のテキストチャットのこと。「~」にはチャットの名前が入る（例：「#勉強計画」）。 | タコ山田（`noriakiumei`）、2026年12月25日 17:28 JST、[Claude のプロジェクトのチャット](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。「これから、「#~」はディスコードのテキストチャットことと定義する。」同 17:29 JST、「定義するわけだから、用語辞書だよ？」 |
| プロジェクト | Claude のプロジェクト（勉強計画、For Pixiv、研究、院試、NEMU.）のこと。GitHub のほうは「リポジトリ」と書く。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| スレッド | Claude のプロジェクトのスレッドのこと。Discord のほうは「Discord のスレッド」と書く。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 〇〇のボット | リポジトリごとに 1 つずつある、Discord を読み書きするボット。「study-plan のボット」のように、リポジトリの名前を付けて書く。「NEMU.ボット」とは別のもの。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| リポジトリ図鑑 | 全部のリポジトリの関係と中身を、1 つの図で見るページ。「図鑑」だけでは書かない。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 〇〇図鑑 | 1 つのリポジトリの図鑑。「grad-exam図鑑」のように、リポジトリの名前を付けて区別する。「NEMU. 図鑑」（NEMU. ができることを見せるページ）とは別のもの。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。「「grad-exam図鑑」のようにリポジトリ事にも「〇〇図鑑」と、区別をつけることも追加」。NEMU. 図鑑との区別は AI の補足。 |
| 親システム | 進め方・道具・共通の用語辞書の正本を持ち、子に配る study-plan の仕組み。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 子システム | 親から配られた仕組みと、そのリポジトリだけの設定で動く、NEMU-Lab・for-pixiv・research・grad-exam の仕組み。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 正本 | 同じ情報が何か所かにあるとき、直してよいただ 1 つのもの。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 写し | 正本から写したもの。写したほうは直さない。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 着手の予約 | 同じ Issue を 2 つの AI が同時に始めないように、GitHub に付ける印。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 開発記録 | 1 つの作業の判断・確かめたこと・未検証・再開地点を書いたファイル。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 再開地点 | 中断した作業を、次にどこから続けるか。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 作業の重さ | 軽い・ふつう・重いの 3 段。重いほど、記録やレビューの手順が増える。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 共通の境目 | ほかの作業も使っている部分。変えるときは、先に小さい PR で入れる。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |
| 独立レビュー | 重い変更を、書いていない AI が読んで、指摘だけを返すこと。 | タコ山田（`noriakiumei`）、2026年12月25日 17:50 JST、[Claude のプロジェクトのスレッド](https://claude.ai/code/project/chan_011rxpLKgPJt5N2Ex76UL1ix?thread=cmsg_011rxpLKgPJt5N2Ex76UL1ix1EdPenwmckFq1PEcgD7E8C)。AI が出した意味の案に「指摘直したら定義していいよ」。 |

## 未定義

| 用語 | 資料での使われ方 | 出どころ |
| --- | --- | --- |

## 使わない

| 使わない表記 | 使う表記 | 出どころ |
| --- | --- | --- |
| 用語集 | 用語辞書 | タコ山田（`noriakiumei`）、2026年12月8日 15:41 JST、[Issue #113 の記録](https://github.com/p2hacks2026/pre-06/issues/113#issuecomment-7508555825)。「あと追加で「用語集」を「用語辞書」に変更」 |
| チェック項目 | 完了条件 | タコ山田（`noriakiumei`）、2026年12月6日、[判断記録]。 |

[判断記録]: https://docs.google.com/document/d/1bnnhLwjlG_re54MVZk0j093aK-yA4YNUR9-HyB6TRrI/edit
[12/6 議事録]: https://docs.google.com/document/d/1bCu1mB8Qxm-OcEjOGmZdJIIeSEKvPBGL8-63QrSDxqw/edit
