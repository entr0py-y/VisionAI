import http from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Pool, BridgeError } from './pool.mjs';
import { imageBlock } from './image.mjs';
import { loadToken } from './token.mjs';
import { parseChat, answerChat, errorBody } from './openai.mjs';

const env = process.env;
const HOST = env.BRIDGE_HOST || '127.0.0.1';
const PORT = Number(env.BRIDGE_PORT ?? 8787);
const MAX_BODY = 30 * 1024 * 1024;
const MAX_SYSTEM = 200_000; // system prompt and schema travel as command line arguments
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const defaults = {
  model: env.BRIDGE_MODEL || 'claude-haiku-5-5',
  effort: 'low',
  system: 'You are a fast assistant called by a program. Reply with only the answer, no preamble.',
};

const sha = s => createHash('sha256').update(s).digest();
const expected = sha(`Bearer ${loadToken()}`);

const pool = new Pool({
  bin: env.CLAUDE_BIN || 'claude',
  defaults,
  warm: Number(env.BRIDGE_WARM ?? 2),
  maxActive: Number(env.BRIDGE_CONCURRENCY ?? 4),
  timeoutMs: Number(env.BRIDGE_TIMEOUT_MS ?? 60_000),
  useApiKey: env.BRIDGE_USE_API_KEY === '1',
});

function parseAsk(raw) {
  let body;
  try { body = JSON.parse(raw); } catch { throw new BridgeError(400, 'Body must be JSON'); }
  const { prompt, images = [], system, schema, effort } = body ?? {};
  if (typeof prompt !== 'string' || !prompt.trim()) throw new BridgeError(400, '"prompt" must be a non-empty string');
  if (!Array.isArray(images)) throw new BridgeError(400, '"images" must be an array');
  if (system !== undefined && typeof system !== 'string') throw new BridgeError(400, '"system" must be a string');
  if (schema !== undefined && (schema === null || typeof schema !== 'object' || Array.isArray(schema))) throw new BridgeError(400, '"schema" must be a JSON Schema object');
  if (effort !== undefined && !EFFORTS.includes(effort)) throw new BridgeError(400, `"effort" must be one of ${EFFORTS.join(', ')}`);
  return {
    opts: { ...defaults, system: system || defaults.system, effort: effort || defaults.effort, schema: schema && JSON.stringify(schema) },
    content: [...images.map((im, i) => imageBlock(im, `images[${i}]`)), { type: 'text', text: prompt }],
  };
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    if ((size += c.length) > MAX_BODY) throw new BridgeError(413, 'Request is larger than 30 MB');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function run(res, opts, content, onDelta) {
  if (Buffer.byteLength(opts.system) + Buffer.byteLength(opts.schema ?? '') > MAX_SYSTEM) throw new BridgeError(400, 'System prompt and schema together are too long');
  const started = Date.now(), gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  const r = await pool.run(opts, content, gone.signal, onDelta);
  if (opts.schema && r.structured_output === undefined) throw new BridgeError(502, `No data matching the schema. Claude said: ${r.result}`);
  r.ms = Date.now() - started;
  console.log(`${new Date().toISOString()} ok ${r.ms}ms ${r.warm ? 'warm' : 'cold'}`);
  return r;
}

const server = http.createServer(async (req, res) => {
  const path = req.url.split('?')[0], openai = path.startsWith('/v1/');
  const send = (status, obj) => {
    if (res.destroyed) return;
    if (res.headersSent) return res.end(`data: ${JSON.stringify(obj)}\n\n`); // failed mid-stream
    res.writeHead(status, { 'content-type': 'application/json', ...(status === 413 && { connection: 'close' }) });
    res.end(JSON.stringify(obj));
  };
  try {
    const key = (req.headers.authorization ?? '').replace(/^Bearer hive-/, 'Bearer ');
    if (!timingSafeEqual(sha(key), expected)) throw new BridgeError(401, 'Missing or wrong API key');
    const route = `${req.method} ${path}`;
    if (route === 'GET /health') return send(200, { ok: true, model: defaults.model, ...pool.stats() });
    if (route === 'GET /v1/models') return send(200, { object: 'list', data: [{ id: 'claude', object: 'model', created: 0, owned_by: 'haiku-bridge' }] });
    if (route === 'POST /v1/chat/completions') {
      const chat = parseChat(await readBody(req), defaults, EFFORTS);
      await answerChat(chat, res, onDelta => run(res, chat.opts, chat.content, onDelta));
      return;
    }
    if (route !== 'POST /ask') throw new BridgeError(404, 'Use POST /v1/chat/completions, GET /v1/models, POST /ask or GET /health');
    const { opts, content } = parseAsk(await readBody(req));
    const r = await run(res, opts, content);
    send(200, { text: r.result, ...(opts.schema && { data: r.structured_output }), ms: r.ms });
  } catch (e) {
    const status = e instanceof BridgeError ? e.status : 500;
    console.error(`${new Date().toISOString()} error ${status} ${e.message}`);
    send(status, openai ? errorBody(status, e.message) : { error: e.message });
  }
});

server.listen(PORT, HOST, () => console.log(`haiku-bridge listening on http://${HOST}:${server.address().port}`));
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { pool.close(); server.close(); server.closeAllConnections(); });
