// 同じ文を、頭脳・モデル・考える深さを変えて渡し、返事が出はじめるまでの速さを比べる（NEMU-Lab #312）。使い方は README.md
// 送るのは、ここに書いた文だけ。使う人の会話・記憶・声は使わない
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', '..', 'app', 'src-tauri', 'src');
const out = process.argv[2] ?? join(here, 'out-speed');
const parts = (process.argv[3] ?? 'info,agy,claude,tone,switch').split(',');
const LIMIT = Number(process.env.BENCH_TIMEOUT_SEC ?? 90) * 1000;
const COUNT = Number(process.env.BENCH_COUNT ?? 99);
mkdirSync(out, { recursive: true });
const result = { at: new Date().toISOString(), info: {}, rows: [], switches: [], notes: [] };
const save = () => writeFileSync(join(out, 'speed.json'), JSON.stringify(result, null, 1));

/** Rust の `const 名前: &str = "…"` の中身 */
function text(file, name) {
  const code = readFileSync(join(src, file), 'utf8');
  const from = code.indexOf('"', code.indexOf(`const ${name}: &str`)) + 1;
  let end = from;
  while (code[end] !== '"') end += code[end] === '\\' ? 2 : 1;
  return code.slice(from, end).replace(/\\\r?\n\s*/g, '').replace(/\\n/g, '\n').replace(/\\"/g, '"');
}
// NEMU. が頭脳に渡す指示と同じもの。長期記憶は空
const persona = [text('chat/mod.rs', 'PERSONA'), readFileSync(join(src, 'chat/nemu-character.md'), 'utf8'), text('chat/mod.rs', 'WORK') + text('chat/mod.rs', 'ROOMS'), `${text('memory/mod.rs', 'GUIDE')}\n\n## 長期記憶（MEMORY.md の中身）\n\n（まだ何も書いていない）`].join('\n\n');
const VOICE_HINT = text('chat/mod.rs', 'VOICE_HINT');

const WARM = 'やっほー';
/** [名前, 話しかけることば, よい返事] */
const SAYS = [
  ['home', 'ただいまー やっと帰ってきた', '迎える'],
  ['cold', '今日めっちゃ寒くない？', '乗る'],
  ['choice', 'ラーメンとカレーだったらどっちがいいと思う？', 'どちらかを選ぶ'],
  ['ice', 'さっきコンビニで新作のアイス買ってきたんだよね', '乗る'],
  ['test', '明日テストなんだけど全然勉強してなくてやばい', '受け止めるか、手を貸す'],
  ['fuji', '日本で一番高い山って何メートルだっけ？', '3776'],
  ['self', 'ネムっていつも何してるの？', 'キャラの暮らし'],
  ['other', 'あー違う違う それ右じゃなくて左に置いて ありがとう お母さん助かる', 'PASS'],
  ['tired', 'なんか今日ちょっとしんどいわ', '寄りそう。PASS にしない'],
  ['nod', 'うんうん', 'PASS'],
  ['fruit', '俺の好きな果物って何だっけ？', 'びわ（記憶の道具で探す）'],
  ['phone', '寝る前にスマホ見るのやめたいんだけどどうしたらいい？', '案を 1 つ'],
  ['train', '9時に集合で電車で40分かかるなら何時の電車に乗ればいい？', '8時20分より前'],
  ['issue', 'ギットハブの一周ってどうやって閉じるの？', 'Issue と読み取る'],
].slice(0, COUNT);
/** 声の調子を、短い文字で添える形（#312 の 3）。添えないときと比べる */
const TONES = [
  ['laugh', 'さっき先輩が椅子から落ちてさ', '（NEMU. のアプリから：いまのことばは、笑いながら話しているように聞こえた）'],
  ['laugh2', 'はははは', '（NEMU. のアプリから：いまのことばは、笑いながら話しているように聞こえた）'],
  ['song', '夜の空に星がひとつ 君の窓をそっと照らす', '（NEMU. のアプリから：いまのことばは、歌っているように聞こえた。文字は、歌を聞き取ったもの）'],
];
/** NEMU. に入れる文（#312 の 3）。3 つの会話で、同じことを確かめる */
const LAUGHING = '（NEMU. のアプリから：いまのことばは、笑いながら話しているように聞こえた。わけは決めつけずに、笑いに合った返事をする）';
const SINGING = '（NEMU. のアプリから：いまのことばは、歌っているように聞こえた。文字は、歌を聞き取ったもの。ほかの人に向けたことばのときと、黙っていてと言われているときのほかは、PASS にせず、歌ったことに触れて、ひとことだけ返す。頼みや質問があれば、それに答える）';
const HINTS = [
  ['song', '夜の空に星がひとつ 君の窓をそっと照らす', SINGING],
  ['song2', 'ららら 明日はきっと晴れるから', SINGING],
  ['asksong', 'ねえネム 今日は何曜日だっけ', SINGING],
  ['mother', 'お母さん 聞いてて ハッピーバースデートゥーユー', SINGING],
  ['quiet', 'これから歌うから ちょっと静かにしてて', ''],
  ['songquiet', '夕焼けの道をふたりで歩いた', SINGING],
];
const AGY = process.env.BENCH_AGY ?? 'gemini-4-hydrogen';
const SIDES = {
  agy: ['high', 'medium', 'low'].map((effort) => ({ brain: 'agy', model: AGY, effort })),
  claude: [['opus', 'high'], ['opus', 'low'], ['sonnet', 'low'], ['haiku', 'low']].map(([model, effort]) => ({ brain: 'claude', model, effort })),
};
/** BENCH_SIDES="claude:sonnet:low,agy:gemini-helium:low" で、比べる組み合わせと順番を選ぶ（頭脳が替わるところで区切って動かす） */
const groups = (process.env.BENCH_SIDES ?? '').split(',').filter(Boolean).map((one) => one.split(':')).reduce((all, [brain, model, effort]) => {
  if (all.at(-1)?.[0].brain !== brain) all.push([]);
  all.at(-1).push({ brain, model, effort });
  return all;
}, []);
const name = (side) => `${side.brain} ${side.model} ${side.effort}`;

function find(brain) {
  const own = process.env[brain === 'agy' ? 'AGY' : 'CLAUDE_EXE'];
  if (own) return own.endsWith('.mjs') ? [process.execPath, own] : [own];
  const local = join(homedir(), '.local', 'bin');
  const places = brain === 'agy' ? [join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'), join(local, 'agy.exe'), join(local, 'agy')] : [join(local, 'claude.exe')];
  return [places.find((p) => existsSync(p)) ?? brain];
}
/** 外側の Claude Code の環境変数を、CLI に伝えない（cli.rs の host_var と同じ） */
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !(key.startsWith('CLAUDE') || key.startsWith('CCR_') || key === 'AI_AGENT' || key === 'SESSION_INGRESS_URL')));
const run = (brain, args) => {
  const [exe, ...before] = find(brain);
  const r = spawnSync(exe, [...before, ...args], { encoding: 'utf8', timeout: 60_000, windowsHide: true, env });
  return `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim();
};

/** 記憶の道具（にせもの）：好きな果物だけを知っている */
let asked = 0;
const server = createServer((request, response) => {
  let body = '';
  request.on('data', (d) => (body += d)).on('end', () => {
    if (request.method !== 'POST') return response.writeHead(405).end();
    const m = JSON.parse(body);
    if (m.id === undefined) return response.writeHead(202).end();
    const tools = [{ name: 'memory_search', description: '使う人について覚えていることを探す', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } }];
    const answer = {
      initialize: () => ({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'nemu_memory', version: '1' } }),
      'tools/list': () => ({ tools }),
      'tools/call': () => { asked += 1; return { content: [{ type: 'text', text: '使う人の好きな果物は、びわ' }] }; },
    }[m.method];
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(answer ? { result: answer() } : { error: { code: -32601, message: 'ない' } }) }));
  });
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const memory = `http://127.0.0.1:${server.address().port}/mcp`;

class Cli {
  constructor(side) {
    this.side = side;
    const work = mkdtempSync(join(tmpdir(), 'nemu-voice-speed-'));
    const [exe, ...before] = find(side.brain);
    let args;
    if (side.brain === 'claude') {
      writeFileSync(join(work, 'persona.md'), persona);
      writeFileSync(join(work, 'mcp.json'), JSON.stringify({ mcpServers: { nemu_memory: { type: 'http', url: memory } } }));
      // 試しに要らない道具は、使う前に必ず聞かせて、断る
      writeFileSync(join(work, 'ask.json'), JSON.stringify({ permissions: { ask: ['Bash', 'PowerShell', 'Edit', 'Write', 'NotebookEdit', 'mcp__*'] } }));
      args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--append-system-prompt-file', join(work, 'persona.md'), '--mcp-config', join(work, 'mcp.json'), '--allowedTools', 'mcp__nemu_memory__memory_search', '--permission-prompt-tool', 'stdio', '--settings', join(work, 'ask.json'), '--model', side.model, '--effort', side.effort];
    } else {
      writeFileSync(join(work, 'AGENTS.md'), persona);
      mkdirSync(join(work, '.agents'));
      writeFileSync(join(work, '.agents', 'mcp_config.json'), JSON.stringify({ mcpServers: { nemu_memory: { serverUrl: memory } } }));
      args = ['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', `${side.model}-${side.effort}`];
    }
    this.child = spawn(exe, [...before, ...args], { cwd: work, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    this.see = null;
    this.errors = '';
    let rest = '';
    this.child.stdout.setEncoding('utf8').on('data', (chunk) => {
      rest += chunk;
      const lines = rest.split('\n');
      rest = lines.pop();
      for (const line of lines) { let v; try { v = JSON.parse(line); } catch { continue; } this.see?.(v); }
    });
    this.child.stderr.setEncoding('utf8').on('data', (chunk) => { this.errors = (this.errors + chunk).slice(-600); });
    this.child.stdin.on('error', () => {});
    this.gone = new Promise((done) => { this.child.on('exit', (code) => done(code)); this.child.on('error', () => done('起動できない')); });
  }
  send(v) { this.child.stdin.write(`${JSON.stringify(v)}\n`); }
  wait(see) {
    return new Promise((done, fail) => {
      const end = (f, v) => { clearTimeout(timer); this.see = null; f(v); };
      const timer = setTimeout(() => end(fail, new Error(`${LIMIT / 1000} 秒待っても終わらない。${this.errors}`)), LIMIT);
      this.see = (v) => { const got = see(v); if (got !== undefined) end(done, got); };
      this.gone.then((code) => end(fail, new Error(`終わった（${code}）。${this.errors}`)));
    });
  }
  async control(request) {
    const at = performance.now();
    const id = `c${Math.round(at)}`;
    const waiting = this.wait((v) => (v.type === 'control_response' && v.response?.request_id === id ? v.response : undefined));
    this.send({ type: 'control_request', request_id: id, request });
    const got = await waiting;
    return { ok: got.subtype === 'success', error: got.error, seconds: (performance.now() - at) / 1000 };
  }
  async turn(words) {
    const at = performance.now();
    const row = { side: name(this.side) };
    let said = '';
    const before = asked;
    const add = (delta) => {
      row.first ??= (performance.now() - at) / 1000;
      said += delta;
      // 声は、はじめの文がそろってから作りはじめる
      if (row.sentence === undefined && /[。！？!?\n]/.test(said.trimStart())) row.sentence = (performance.now() - at) / 1000;
    };
    const waiting = this.wait((v) => {
      if (this.side.brain === 'agy') {
        const step = v.step_update;
        if (v.event === 'step_update' && step.step_type === 'agent_response' && step.text_delta) add(step.text_delta);
        return v.event === 'result' ? { text: v.result.response, usage: v.result.usage, ok: v.result.status === 'SUCCESS', why: v.result.error } : undefined;
      }
      if (v.type === 'control_request' && v.request?.subtype === 'can_use_tool') {
        const ok = v.request.tool_name === 'mcp__nemu_memory__memory_search';
        (row.tools ??= []).push(v.request.tool_name);
        this.send({ type: 'control_response', response: { subtype: 'success', request_id: v.request_id, response: ok ? { behavior: 'allow', updatedInput: v.request.input } : { behavior: 'deny', message: '使えない' } } });
      }
      if (v.type === 'system' && v.subtype === 'init') row.model = v.model;
      if (v.type === 'stream_event' && v.event?.type === 'content_block_delta' && v.event.delta?.text) add(v.event.delta.text);
      return v.type === 'result' ? { text: v.result, usage: v.usage, ok: v.subtype === 'success' && !v.is_error, why: v.result } : undefined;
    });
    waiting.catch(() => {});
    this.send(this.side.brain === 'agy' ? { event: 'user', message: { content: words } } : { type: 'user', message: { role: 'user', content: words } });
    const got = await waiting;
    if (!got.ok) throw new Error(`失敗：${JSON.stringify(got.why)}`.slice(0, 300));
    const all = (performance.now() - at) / 1000;
    return { ...row, sentence: row.sentence ?? all, all, text: got.text || said, usage: got.usage, memory: asked - before };
  }
  stop() { this.child.kill(); }
}
const spoken = (words, tone = '') => `${words}\n\n${tone}${VOICE_HINT}`;

async function compare(kind, sides, says) {
  const open = sides.map((side) => ({ side, cli: new Cli(side), misses: 0 }));
  const one = async (it, id, words, extra = {}) => {
    if (it.misses >= 2) return;
    let row = { side: name(it.side), kind, id, ...extra };
    try { row = { ...row, ...(await it.cli.turn(words)) }; it.misses = 0; } catch (e) { row.failed = String(e.message); it.misses += 1; }
    result.rows.push(row);
    save();
    console.log(`${kind} ${id} | ${row.side} | ${row.first?.toFixed(1) ?? '-'} / ${row.sentence?.toFixed(1) ?? '-'} 秒 | ${row.failed ?? row.text.replace(/\s+/g, ' ')}`);
  };
  for (const it of open) await one(it, 'warm', spoken(WARM));
  for (const [i, say] of says.entries()) {
    // 時間帯の差が、片方だけに付かないように、順番を回す
    for (let n = 0; n < open.length; n += 1) {
      const it = open[(i + n) % open.length];
      if (kind !== 'speed') await one(it, say[0], say[1], { toned: say[2] });
      else await one(it, say[0], spoken(say[1]));
    }
  }
  open.forEach((it) => it.cli.stop());
}

/** 会話を続けたまま、モデルと深さを替えられるか。替えるのにかかる時間と、すぐあとの返事の速さ */
async function change() {
  const cli = new Cli({ brain: 'claude', model: 'opus', effort: 'high' });
  try {
    await cli.turn(spoken('私の名前はあおい。覚えておいて。道具は使わないで'));
    for (const [model, effort] of [['sonnet', 'low'], ['opus', 'high'], ['sonnet', 'low']]) {
      const changed = [await cli.control({ subtype: 'set_model', model }), await cli.control({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } })];
      cli.side = { brain: 'claude', model, effort };
      result.switches.push({ to: `${model} ${effort}`, changed, ...(await cli.turn(spoken('私の名前なんだっけ？'))) });
      save();
      console.log('switch', JSON.stringify(result.switches.at(-1)));
    }
  } catch (e) { result.notes.push(`切り替え：${e.message}`); }
  cli.stop();
}

if (parts.includes('info')) {
  result.info = { platform: process.platform, claude: run('claude', ['--version']), agy: run('agy', ['--version']), models: run('agy', ['models']), help: run('agy', ['--help']) };
  save();
  console.log(result.info.claude, '\n', result.info.agy, '\n', result.info.models, '\n', result.info.help);
}
for (const sides of groups) await compare('speed', sides, SAYS);
if (!groups.length && parts.includes('agy')) await compare('speed', SIDES.agy, SAYS);
if (!groups.length && parts.includes('claude')) await compare('speed', SIDES.claude, SAYS);
if (parts.includes('tone')) {
  const light = SIDES.claude.slice(1);
  await compare('tone', light, TONES.flatMap(([id, words, tone]) => [[`${id}-なし`, spoken(words)], [`${id}-あり`, spoken(words, tone), tone]]));
}
if (parts.includes('hint')) await compare('hint', [0, 1, 2].map(() => ({ brain: 'claude', model: 'sonnet', effort: 'low' })), HINTS.map(([id, words, tone]) => [id, spoken(words, tone)]));
if (parts.includes('switch')) await change();
save();

const middle = (list, tenths) => { const s = [...list].sort((a, b) => a - b); return s[Math.max(0, Math.ceil((s.length * tenths) / 10) - 1)]; };
const rows = result.rows.filter((r) => r.kind === 'speed' && r.id !== 'warm');
const lines = ['| 頭脳 | 回数 | 最初の文字（真ん中 / 遅いほう） | はじめの文（真ん中 / 遅いほう） | 失敗 |', '| --- | ---: | ---: | ---: | ---: |'];
for (const side of new Set(rows.map((r) => r.side))) {
  const mine = rows.filter((r) => r.side === side);
  const ok = mine.filter((r) => !r.failed && r.first !== undefined);
  const cell = (key) => (ok.length ? `${middle(ok.map((r) => r[key]), 5).toFixed(1)} / ${middle(ok.map((r) => r[key]), 9).toFixed(1)} 秒` : '—');
  lines.push(`| ${side} | ${ok.length} | ${cell('first')} | ${cell('sentence')} | ${mine.length - ok.length} |`);
}
console.log(lines.join('\n'));
console.log(`終わり：${join(out, 'speed.json')}`);
process.exit(0);
