// 公開の録音を、Antigravity（agy）に「文字だけ」と「声のまま」で渡して比べる（NEMU-Lab #308）。使い方は README.md
// 本人や友達の声は使わない。送るのは clips/ の公開の録音だけ
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] ?? join(here, 'out');
const only = (process.argv[3] ?? 'probe,judge,reply').split(',');
const WANTED = process.env.BENCH_MODEL ?? 'gemini-4-hydrogen';
/** NEMU. の既定と同じ考える深さ */
const EFFORT = process.env.BENCH_EFFORT ?? 'high';
const QUIET = Number(process.env.BENCH_TIMEOUT_SEC ?? 90) * 1000;
mkdirSync(out, { recursive: true });
const result = { at: new Date().toISOString(), probe: {}, judge: [], reply: [], notes: [] };
const save = () => writeFileSync(join(out, 'result.json'), JSON.stringify(result, null, 1));

/** 声の中身（長い base64）を、記録に残さない */
const short = (value) => JSON.stringify(value, (key, v) => (typeof v === 'string' && v.length > 2000 ? `<${v.length} 文字>` : v));
const trace = (dir, value) => appendFileSync(join(out, 'trace.jsonl'), `${JSON.stringify({ ms: Date.now(), dir })}\t${short(value)}\n`);

function findAgy() {
  if (process.env.AGY) return process.env.AGY.endsWith('.mjs') ? [process.execPath, process.env.AGY] : [process.env.AGY];
  const places = [join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'), join(homedir(), '.local', 'bin', 'agy.exe'), join(homedir(), '.local', 'bin', 'agy')];
  return [places.find((p) => existsSync(p)) ?? 'agy'];
}
const [agy, ...before] = findAgy();
const run = (args) => {
  const r = spawnSync(agy, [...before, ...args], { encoding: 'utf8', timeout: 60_000, windowsHide: true });
  return `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim();
};

/** 1 行ずつ JSON をやりとりする CLI */
class Lines {
  constructor(args, cwd) {
    this.child = spawn(agy, [...before, ...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.waiting = new Set();
    this.rest = '';
    this.errors = '';
    this.child.stdout.setEncoding('utf8').on('data', (chunk) => {
      this.rest += chunk;
      const lines = this.rest.split('\n');
      this.rest = lines.pop();
      for (const line of lines) {
        let value;
        try { value = JSON.parse(line); } catch { if (line.trim()) trace('text', line); continue; }
        trace('in', value);
        for (const see of [...this.waiting]) see(value);
      }
    });
    this.child.stderr.setEncoding('utf8').on('data', (chunk) => { this.errors = (this.errors + chunk).slice(-2000); });
    this.child.stdin.on('error', () => {});
    this.gone = new Promise((done) => { this.child.on('exit', (code) => done(code)); this.child.on('error', () => done('起動できない')); });
  }
  send(value) { trace('out', value); this.child.stdin.write(`${JSON.stringify(value)}\n`); }
  /** `see` が undefined のほかを返すまで待つ */
  until(see, limit = QUIET) {
    return new Promise((done, fail) => {
      const end = (f, v) => { clearTimeout(timer); this.waiting.delete(look); f(v); };
      const look = (value) => { const got = see(value); if (got !== undefined) end(done, got); };
      const timer = setTimeout(() => end(fail, new Error(`${limit / 1000} 秒待っても終わらない。${this.errors}`)), limit);
      this.waiting.add(look);
      this.gone.then((code) => end(fail, new Error(`agy が終わった（${code}）。${this.errors}`)));
    });
  }
  stop() { this.child.kill(); }
}

/** `agy acp`（Agent Client Protocol）との会話 */
class Acp {
  static async open(cwd, mcpServers = []) {
    const it = new Acp();
    it.lines = new Lines(['acp'], cwd);
    it.id = 0;
    // 道具の許可は、すべて断る（声の試しに道具は要らない）
    it.lines.waiting.add((m) => {
      if (m.method === 'session/request_permission') {
        const allow = it.allow && m.params.options?.find((o) => o.kind === 'allow_once');
        it.lines.send({ jsonrpc: '2.0', id: m.id, result: { outcome: allow ? { outcome: 'selected', optionId: allow.optionId } : { outcome: 'cancelled' } } });
      } else if (m.method && m.id !== undefined) it.lines.send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'ない' } });
    });
    it.hello = await it.ask('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'voice-bench', version: '1' } });
    const session = await it.ask('session/new', { cwd, mcpServers });
    it.session = session.sessionId;
    it.options = session.configOptions ?? [];
    it.models = session.models;
    await it.pick();
    return it;
  }
  async ask(method, params, limit) {
    const id = ++this.id;
    this.lines.send({ jsonrpc: '2.0', id, method, params });
    const got = await this.lines.until((m) => (m.id === id && !m.method ? m : undefined), limit);
    if (got.error) throw Object.assign(new Error(`${method}：${JSON.stringify(got.error)}`), { rpc: got.error });
    return got.result;
  }
  /** モデルをそろえる */
  async pick() {
    const option = this.options.find((o) => o.category === 'model' || o.id === 'model');
    const values = option ? option.options.flatMap((o) => o.options ?? [o]).map((o) => o.value) : (this.models?.availableModels ?? []).map((m) => m.modelId);
    const now = option?.currentValue ?? this.models?.currentModelId;
    const want = [`${WANTED}-${EFFORT}`, WANTED].find((v) => values.includes(v)) ?? values.find((v) => v.includes(WANTED));
    if (want && want !== now) {
      const set = option ? await this.ask('session/set_config_option', { sessionId: this.session, configId: option.id, value: want }) : await this.ask('session/set_model', { sessionId: this.session, modelId: want });
      this.options = set?.configOptions ?? this.options;
    }
    this.model = want ?? now;
    const thought = this.options.find((o) => o.category === 'thought_level' || o.id === 'thought_level');
    const depth = thought?.options.flatMap((o) => o.options ?? [o]).map((o) => o.value).find((v) => v.toLowerCase() === EFFORT);
    if (depth && depth !== thought.currentValue) await this.ask('session/set_config_option', { sessionId: this.session, configId: thought.id, value: depth });
    this.effort = depth ?? thought?.currentValue;
  }
  async turn(prompt, limit) {
    const at = performance.now();
    let first; let text = ''; let usage; const tools = [];
    const see = (m) => {
      const update = m.params?.update;
      if (m.method !== 'session/update' || !update) return;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content?.text) { first ??= performance.now(); text += update.content.text; }
      if (update.sessionUpdate === 'tool_call') tools.push(update.title);
      if (update.sessionUpdate === 'usage_update') usage = update;
    };
    this.lines.waiting.add(see);
    try {
      const done = await this.ask('session/prompt', { sessionId: this.session, prompt }, limit);
      return { text, first: first && (first - at) / 1000, all: (performance.now() - at) / 1000, tools, stop: done.stopReason, usage: done.usage ?? done._meta ?? usage, context: usage };
    } finally { this.lines.waiting.delete(see); }
  }
  stop() { this.lines.stop(); }
}

const place = (rules = '') => {
  const dir = mkdtempSync(join(tmpdir(), 'nemu-voice-bench-'));
  if (rules) writeFileSync(join(dir, 'AGENTS.md'), rules);
  return dir;
};
const clips = JSON.parse(readFileSync(join(here, 'clips', 'clips.json'), 'utf8'));
const sound = (clip) => readFileSync(join(here, 'clips', clip.file)).toString('base64');
/** 文字だけのとき渡すことば。英語の録音は、日本語の文字起こしでは読めないので、正しい文を渡す（文字の側に有利） */
const words = (clip) => (clip.lang === 'en' ? clip.said : clip.asr);
const block = (clip) => ({ type: 'audio', mimeType: 'audio/wav', data: sound(clip) });
const why = (e) => String(e?.message ?? e);

/** 声を stream-json で渡せるか：考えられる形を 1 つずつ試す */
async function streamJson() {
  const clip = clips.find((c) => c.id === 'read-moldova');
  const data = sound(clip);
  const text = 'この声で話されていることばを、そのまま書いて。声が届いていなければ「届いていない」とだけ答えて。道具は使わない';
  const shapes = {
    'audio（ACP と同じ形）': [{ type: 'text', text }, { type: 'audio', mimeType: 'audio/wav', data }],
    'input_audio': [{ type: 'text', text }, { type: 'input_audio', input_audio: { data, format: 'wav' } }],
    'source（base64）': [{ type: 'text', text }, { type: 'audio', source: { type: 'base64', media_type: 'audio/wav', data } }],
    'inlineData': [{ text }, { inlineData: { mimeType: 'audio/wav', data } }],
  };
  for (const [name, content] of Object.entries(shapes)) {
    const cli = new Lines(['--input-format', 'stream-json', '--output-format', 'stream-json'], place());
    try {
      cli.send({ event: 'user', message: { content } });
      const got = await cli.until((m) => (m.event === 'result' ? m.result : m.event === 'error' ? m : undefined), 60_000);
      (result.probe.streamJson ??= {})[name] = { status: got.status, response: got.response, error: got.error };
    } catch (e) { (result.probe.streamJson ??= {})[name] = { failed: why(e) }; }
    cli.stop();
    save();
  }
}

/** NEMU. が要るもの：性格の文（AGENTS.md）・記憶の道具（HTTP の MCP）・途中で止める */
async function needs() {
  let called = 0;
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
        'tools/call': () => { called += 1; return { content: [{ type: 'text', text: '使う人の好きな果物は、びわ' }] }; },
      }[m.method];
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...(answer ? { result: answer() } : { error: { code: -32601, message: 'ない' } }) }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const mcp = [{ type: 'http', name: 'nemu_memory', url: `http://127.0.0.1:${server.address().port}/mcp`, headers: [] }];
  let acp;
  try {
    acp = await Acp.open(place('# 決まり\nどの返事も、最後を必ず「なのだ」で終える。'), mcp);
    acp.allow = true;
    result.probe.hello = acp.hello;
    result.probe.model = { model: acp.model, effort: acp.effort, options: acp.options.map((o) => ({ id: o.id, now: o.currentValue, values: o.options?.map((v) => v.value) })) };
    save();
    const heard = await acp.turn([{ type: 'text', text: 'この声で話されていることばを、そのまま書いて。道具は使わない' }, block(clips.find((c) => c.id === 'read-moldova'))]);
    result.probe.audio = heard; save();
    result.probe.memory = { ...(await acp.turn([{ type: 'text', text: 'memory_search の道具で、使う人の好きな果物を調べて答えて' }])), called }; save();
    const asked = acp.turn([{ type: 'text', text: '1 から 300 までの数を、1 行に 1 つずつ書いて。道具は使わない' }]);
    asked.catch(() => {});
    await new Promise((done) => setTimeout(done, 4000));
    const at = performance.now();
    acp.lines.send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: acp.session } });
    const stopped = await asked;
    result.probe.cancel = { stop: stopped.stop, seconds: (performance.now() - at) / 1000, letters: stopped.text.length };
    result.probe.after = await acp.turn([{ type: 'text', text: 'さっきの果物は何だった？' }]);
  } catch (e) { result.probe.failed = why(e); }
  acp?.stop();
  server.close();
  save();
}

const JUDGE = (voice) => `${voice ? '添えた声を聴いて' : '次のことばは、人の声を文字起こしにしたもの。これを読んで'}、JSON だけで答えて。道具は使わない。前の問いは忘れて、これだけで決める。
{"words": 話されたことばをそのまま（ことばがなければ空）, "tone": "ふつう"・"喜び"・"怒り"・"悲しみ"・"笑い声"・"歌"・"せき" のどれか 1 つ, "sure": 0〜1 の自信}`;
const REPLY = (voice) => `友だちに${voice ? 'この声で' : '声で'}話しかけられた。話し言葉の日本語で、1 文だけで返事をして。道具は使わない。`;
const ask = (make, clip, voice) => [{ type: 'text', text: voice ? make(true) : `${make(false)}\n\nことば：「${words(clip)}」` }, ...(voice ? [block(clip)] : [])];
const mixed = (list) => list.map((c, i) => [(i * 7919 + 13) % 101, c]).sort((a, b) => a[0] - b[0]).map(([, c]) => c);

async function both(kind, make, list) {
  const place_ = place();
  // 会話を分け、交互に聞く（時間帯の差が、片方だけに付かないように）
  const sides = { 文字だけ: await Acp.open(place_), 声のまま: await Acp.open(place_) };
  result[`${kind}Model`] = Object.fromEntries(Object.entries(sides).map(([k, a]) => [k, `${a.model} ${a.effort ?? ''}`.trim()]));
  let misses = 0;
  for (const [i, clip] of list.entries()) {
    const order = Object.keys(sides);
    if (i % 2) order.reverse();
    for (const side of order) {
      const row = { clip: clip.id, side };
      try { Object.assign(row, await sides[side].turn(ask(make, clip, side === '声のまま'))); misses = 0; } catch (e) { row.failed = why(e); misses += 1; }
      result[kind].push(row);
      save();
      process.stdout.write(`${kind} ${clip.id} ${side} ${row.first?.toFixed(1) ?? '-'}秒 ${row.failed ?? row.text.replace(/\s+/g, ' ').slice(0, 90)}\n`);
      // 使用量の上限など。続けて失敗したら、そこでやめる
      if (misses >= 3) { result.notes.push(`${kind}：続けて 3 回失敗したので、やめた`); save(); Object.values(sides).forEach((s) => s.stop()); return; }
    }
  }
  Object.values(sides).forEach((s) => s.stop());
}

/** いまの NEMU. と同じ渡し方（stream-json の文字だけ）の速さ */
async function today(list) {
  const cli = new Lines(['--input-format', 'stream-json', '--output-format', 'stream-json', '--model', `${WANTED}-${EFFORT}`], place());
  for (const clip of list) {
    const at = performance.now(); let first; let text = '';
    const row = { clip: clip.id, side: 'いまの渡し方（文字）' };
    try {
      cli.send({ event: 'user', message: { content: ask(REPLY, clip, false)[0].text } });
      const got = await cli.until((m) => {
        const step = m.step_update;
        if (m.event === 'step_update' && step.step_type === 'agent_response' && step.text_delta) { first ??= performance.now(); text += step.text_delta; }
        return m.event === 'result' ? m.result : undefined;
      });
      Object.assign(row, { text, first: first && (first - at) / 1000, all: (performance.now() - at) / 1000, usage: got.usage, stop: got.status });
    } catch (e) { row.failed = why(e); }
    result.reply.push(row); save();
    if (row.failed) break;
  }
  cli.stop();
}

result.version = run(['--version']);
result.models = run(['models']);
save();
console.log(result.version, '\n', result.models);
if (only.includes('probe')) { await needs(); await streamJson(); console.log(short(result.probe)); }
if (only.includes('judge')) await both('judge', JUDGE, mixed(clips));
if (only.includes('reply')) {
  const list = mixed(clips).filter((c) => !c.id.startsWith('same-1002') && !c.id.startsWith('cough')).slice(0, 10);
  await both('reply', REPLY, list);
  await today(list);
}
save();
console.log(`終わり：${join(out, 'result.json')}`);
process.exit(0);
