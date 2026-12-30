// Keeps `claude -p` processes started and waiting, so a request skips startup time.
// Each process answers exactly one request and exits: nothing leaks between requests.
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX_IDLE_AGE_MS = 30 * 60_000;
const KEEP_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS',
  'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'];

export class BridgeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function childEnv(useApiKey) {
  // An ANTHROPIC_API_KEY in the environment would silently win over the plan login,
  // so it is only passed on when asked for.
  const names = useApiKey ? [...KEEP_ENV, 'ANTHROPIC_API_KEY'] : KEEP_ENV;
  return Object.fromEntries(names.filter(n => process.env[n]).map(n => [n, process.env[n]]));
}

function toBridgeError(msg) {
  const text = String(msg.result || msg.errors?.join('; ') || msg.subtype || 'Claude returned an error');
  if (/limit/i.test(text) || msg.api_error_status === 429) return new BridgeError(429, text);
  if (/log ?in|authenticat|oauth/i.test(text)) return new BridgeError(502, `${text} (run "claude auth login" on the bridge machine)`);
  return new BridgeError(502, text);
}

class Worker {
  constructor(opts, { bin, useApiKey, cwd }) {
    this.born = Date.now();
    this.stderr = '';
    this.done = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject; });
    this.done.catch(() => {}); // an idle worker may die with nobody listening
    const args = ['-p', '--model', opts.model, '--effort', opts.effort,
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--tools', '', '--safe-mode', '--strict-mcp-config', '--no-session-persistence',
      '--system-prompt', opts.system];
    if (opts.schema) args.push('--json-schema', opts.schema);
    this.proc = spawn(bin, args, { cwd, env: childEnv(useApiKey), stdio: 'pipe' });
    this.proc.stdin.on('error', () => {});
    this.proc.stderr.on('data', d => { this.stderr = (this.stderr + d).slice(-2000); });
    let buf = '';
    this.proc.stdout.setEncoding('utf8').on('data', d => {
      buf += d;
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) this.onLine(buf.slice(0, i));
    });
    this.proc.on('error', e => this.fail(new BridgeError(500, `Could not start "${bin}": ${e.message}`)));
    this.proc.on('close', code =>
      this.fail(new BridgeError(502, `claude exited (${code}) without answering. ${this.stderr.trim()}`.trim())));
  }

  onLine(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.type === 'stream_event' && msg.event?.delta?.type === 'text_delta') return this.onDelta?.(msg.event.delta.text);
    if (msg.type !== 'result') return;
    if (msg.is_error || msg.subtype !== 'success') this.reject(toBridgeError(msg));
    else this.resolve(msg);
    this.proc.stdin.end();
  }

  fail(err) { this.dead = true; this.reject(err); }
  kill(err) { if (err) this.reject(err); this.dead = true; this.proc.kill('SIGTERM'); }

  ask(content, onDelta) {
    this.onDelta = onDelta;
    this.proc.stdin.write(JSON.stringify({
      type: 'user', parent_tool_use_id: null, message: { role: 'user', content },
    }) + '\n');
    return this.done;
  }
}

export class Pool {
  constructor({ bin = 'claude', defaults, warm = 2, maxActive = 4, maxQueue = 50, maxWarmKeys = 3, timeoutMs = 60_000, useApiKey = false }) {
    Object.assign(this, { defaults, warm, maxActive, maxQueue, maxWarmKeys, timeoutMs });
    this.spawnOpts = { bin, useApiKey, cwd: mkdtempSync(join(tmpdir(), 'haiku-bridge-')) };
    this.idle = new Map(); // options key -> waiting workers, least recently used first
    this.running = new Set();
    this.seen = new Set(); // recent option keys, to tell repeated prompts from one-offs
    this.active = 0;
    this.queue = [];
    this.refill(this.defaults);
    this.timer = setInterval(() => this.sweep(), 60_000);
    this.timer.unref();
  }

  key(o) { return JSON.stringify([o.model, o.effort, o.system, o.schema ?? null]); }

  refill(opts) {
    if (this.closed) return;
    const key = this.key(opts), isDefault = key === this.key(this.defaults);
    const list = (this.idle.get(key) ?? []).filter(w => !w.dead);
    while (list.length < (isDefault ? this.warm : Math.min(1, this.warm))) list.push(new Worker(opts, this.spawnOpts));
    this.idle.delete(key);
    this.idle.set(key, list);
    // Repeated prompt/schema combinations stay warm; rarely used ones are dropped.
    const extra = [...this.idle.keys()].filter(k => k !== this.key(this.defaults));
    for (const k of extra.slice(0, Math.max(0, extra.length - this.maxWarmKeys))) this.drop(k);
  }

  drop(key) { for (const w of this.idle.get(key) ?? []) w.kill(); this.idle.delete(key); }

  sweep() {
    for (const [key, list] of [...this.idle]) {
      const fresh = list.filter(w => !w.dead && Date.now() - w.born < MAX_IDLE_AGE_MS);
      for (const w of list) if (!fresh.includes(w)) w.kill();
      if (fresh.length) this.idle.set(key, fresh); else this.idle.delete(key);
    }
    this.refill(this.defaults);
  }

  async run(opts, content, signal, onDelta) {
    if (this.active >= this.maxActive) {
      if (this.queue.length >= this.maxQueue) throw new BridgeError(503, 'Too many requests are waiting');
      await new Promise(r => this.queue.push(r)); // the finishing request hands over its slot
    } else this.active++;
    let worker, timer, onAbort;
    try {
      if (signal?.aborted) throw new BridgeError(499, 'Client disconnected');
      const list = this.idle.get(this.key(opts)) ?? [];
      while (list.length && (!worker || worker.dead)) worker = list.shift();
      const warm = Boolean(worker && !worker.dead);
      if (!warm) worker = new Worker(opts, this.spawnOpts);
      this.running.add(worker);
      const key = this.key(opts);
      if (key === this.key(this.defaults) || this.seen.has(key)) this.refill(opts);
      this.seen.add(key);
      if (this.seen.size > 50) this.seen.delete(this.seen.values().next().value);
      timer = setTimeout(() => worker.kill(new BridgeError(504, `No answer within ${this.timeoutMs / 1000}s`)), this.timeoutMs);
      onAbort = () => worker.kill(new BridgeError(499, 'Client disconnected'));
      signal?.addEventListener('abort', onAbort, { once: true });
      return { ...(await worker.ask(content, onDelta)), warm };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      this.running.delete(worker);
      const next = this.queue.shift();
      if (next) next(); else this.active--;
    }
  }

  stats() {
    return { active: this.active, queued: this.queue.length, warm: [...this.idle.values()].flat().filter(w => !w.dead).length };
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const k of [...this.idle.keys()]) this.drop(k);
    for (const w of this.running) w.kill(new BridgeError(503, 'Bridge is shutting down'));
  }
}
