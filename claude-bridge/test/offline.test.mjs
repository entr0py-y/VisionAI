import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.mjs';
const CLAUDE_BIN = new URL('./fake-claude.mjs', import.meta.url).pathname;
let s;
before(async () => { s = await start({ CLAUDE_BIN, BRIDGE_TIMEOUT_MS: '1500', BRIDGE_CONCURRENCY: '2', ANTHROPIC_API_KEY: 'must-not-leak' }); });
after(() => s.stop());

test('rejects a wrong token', async () => assert.equal((await s.post({ prompt: 'x' }, { authorization: 'Bearer no' })).status, 401));
test('rejects bad input', async () => {
  for (const b of ['{', 'null', {}, { prompt: 'x', images: ['bm90IGFuIGltYWdl'] }, { prompt: 'x', images: [5] }, { prompt: 'x', effort: 'huge' }, { prompt: 'x', schema: [] }])
    assert.equal((await s.post(b)).status, 400, JSON.stringify(b));
});
test('rejects an oversized body', async () => assert.equal((await s.post({ prompt: 'a'.repeat(31 * 1024 * 1024) })).status, 413));
test('uses a new process per request and hides the API key', async () => {
  const [a, b] = [await s.post({ prompt: 'a' }), await s.post({ prompt: 'b' })].map(r => JSON.parse(r.text));
  assert.notEqual(a.pid, b.pid);
  assert.equal(a.key, null);
});
test('plan limit is 429', async () => assert.equal((await s.post({ prompt: 'limit' })).status, 429));
test('crash is 502', async () => assert.equal((await s.post({ prompt: 'crash' })).status, 502));
test('hang is 504', async () => assert.equal((await s.post({ prompt: 'hang' })).status, 504));
test('schema without data is 502', async () => assert.equal((await s.post({ prompt: 'x', schema: { type: 'object' } })).status, 502));
test('queues past the concurrency cap', async () => {
  const r = await Promise.all(Array.from({ length: 6 }, () => s.post({ prompt: 'slow' })));
  assert.ok(r.every(x => x.status === 200));
  assert.equal(new Set(r.map(x => x.text)).size, 6);
});
test('one-off prompts leave nothing running, repeated ones stay warm', async () => {
  const base = (await s.health()).warm;
  await s.post({ prompt: 'x', system: 'once' });
  assert.equal((await s.health()).warm, base);
  await s.post({ prompt: 'x', system: 'once' });
  assert.equal((await s.health()).warm, base + 1);
});
test('client disconnect frees the slot', async () => {
  await assert.rejects(s.post({ prompt: 'hang' }, {}, AbortSignal.timeout(200)));
  await new Promise(r => setTimeout(r, 200));
  assert.equal((await s.health()).active, 0);
});
test('missing claude binary is reported and the server survives', async () => {
  const bad = await start({ CLAUDE_BIN: '/nonexistent/claude' });
  try { assert.equal((await bad.post({ prompt: 'x' })).status, 500); assert.equal((await bad.health()).ok, true); } finally { await bad.stop(); }
});
