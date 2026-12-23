// 「実行に効く文書」の一覧。拡張子が .md・.txt でも、アプリ・AI・CI が読んで動きが変わるものは「コード」として数える。
// 記録の検査（records.mjs）と、テストの選び方（ci-plan.mjs。INF-006、#38）が使う。一覧は、リポジトリごとに違うので local.mjs の 1 か所だけに置く。
// 漏れは tests/runtime-files.test.mjs が見つける（include_str! などで読まれる .md・.txt が、ここに入っているか）。
import { RUNTIME_FILES } from "../local.mjs";

export { RUNTIME_FILES };

/** 実行に効くファイルなら、その理由。違えば null */
export const runtimeReason = (file) => RUNTIME_FILES.find((r) => r.path.test(file))?.why ?? null;
export const isRuntimeFile = (file) => runtimeReason(file) !== null;
