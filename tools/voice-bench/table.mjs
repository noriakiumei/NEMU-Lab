// run.mjs の result.json を、比べた表（Markdown）にする
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const plain = (s) => (s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').replace(/七/g, '7');
/** 文字の間違いの割合（足りない・多い・違うを、正しい文の長さで割る） */
export function errors(said, right) {
  const [a, b] = [[...plain(said)], [...plain(right)]];
  let row = b.map((_, i) => i + 1);
  row.unshift(0);
  for (const [i, x] of a.entries()) {
    const next = [i + 1];
    for (const [j, y] of b.entries()) next.push(Math.min(next[j] + 1, row[j + 1] + 1, row[j] + (x === y ? 0 : 1)));
    row = next;
  }
  return row[b.length] / Math.max(1, b.length);
}
export function parsed(text) {
  try { return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)); } catch { return null; }
}
const middle = (list) => { const s = list.filter((x) => x != null).sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const n = (x, digits = 1) => (x == null ? '—' : x.toFixed(digits));
/** 使ったトークン。渡し方で名前が違う */
const tokens = (row) => row.usage?.inputTokens ?? row.usage?.input_tokens ?? null;

export function table(result, clips) {
  const by = Object.fromEntries(clips.map((c) => [c.id, c]));
  const sides = ['文字だけ', '声のまま'];
  const lines = [`agy ${result.version}・${JSON.stringify(result.judgeModel ?? {})}`, '', '| 見たもの | 本数 | 文字だけ | 声のまま |', '| --- | ---: | ---: | ---: |'];
  const add = (name, pick, score) => {
    const cells = sides.map((side) => result.judge.filter((r) => r.side === side && pick(by[r.clip])));
    if (cells[0].length + cells[1].length) lines.push(`| ${name} | ${Math.max(...cells.map((c) => c.length))} | ${cells.map(score).join(' | ')} |`);
  };
  add('日本語の読み上げ：文字の間違い', (c) => c.lang === 'ja' && c.said, (rows) => `${n(100 * rows.reduce((s, r) => s + errors(parsed(r.text ?? '')?.words, by[r.clip].said), 0) / rows.length)}%`);
  const right = (rows) => `${rows.filter((r) => parsed(r.text ?? '')?.tone === by[r.clip].kind).length} 本が合う`;
  add('同じ文（英語）で、怒り・喜び・悲しみ・ふつう', (c) => c.id.startsWith('same-'), right);
  add('感情の演技（日本語）', (c) => c.id.startsWith('act-'), right);
  add('笑い声', (c) => c.kind === '笑い声', right);
  add('歌', (c) => c.kind === '歌', right);
  add('せき', (c) => c.kind === 'せき', right);
  add('ふつうの読み上げを「ふつう」とみた', (c) => c.id.startsWith('read-'), right);
  lines.push('', '| 返事の速さ（1 文の返事。会話の 2 回目から） | 回数 | 最初の文字まで（真ん中） | いちばん長い | 終わりまで（真ん中） | 入力のトークン（真ん中） |', '| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const side of [...new Set(result.reply.map((r) => r.side))]) {
    const rows = result.reply.filter((r) => r.side === side && !r.failed).slice(1);
    lines.push(`| ${side} | ${rows.length} | ${n(middle(rows.map((r) => r.first)))} 秒 | ${n(Math.max(...rows.map((r) => r.first ?? 0)))} 秒 | ${n(middle(rows.map((r) => r.all)))} 秒 | ${n(middle(rows.map(tokens)), 0)} |`);
  }
  const failed = [...result.judge, ...result.reply].filter((r) => r.failed);
  lines.push('', `失敗：${failed.length} 回${failed.length ? `（${[...new Set(failed.map((r) => r.failed.slice(0, 120)))].join('／')}）` : ''}`, ...result.notes);
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const here = dirname(fileURLToPath(import.meta.url));
  console.log(table(JSON.parse(readFileSync(process.argv[2] ?? join(here, 'out', 'result.json'), 'utf8')), JSON.parse(readFileSync(join(here, 'clips', 'clips.json'), 'utf8'))));
}
