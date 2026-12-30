import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { start } from './helpers.mjs';
const png = 'data:image/png;base64,' + readFileSync(`${import.meta.dirname}/circle-42.png`, 'base64');
let s;
before(async () => { s = await start({ CLAUDE_BIN: new URL('./fake-claude.mjs', import.meta.url).pathname }); });
after(() => s.stop());
const chat = (body, key = 'hive-test') => fetch(`${s.url}/v1/chat/completions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'claude', ...body }) });
const user = content => ({ messages: [{ role: 'user', content }] });
const seen = async body => JSON.parse((await (await chat(body)).json()).choices[0].message.content);

test('accepts the key with and without prefix, rejects others', async () => {
  assert.equal((await chat(user('a'))).status, 200);
  assert.equal((await chat(user('a'), 'test')).status, 200);
  const r = await chat(user('a'), 'hive-no');
  assert.equal(r.status, 401); assert.equal((await r.json()).error.code, 'invalid_api_key');
});
test('lists the model', async () => {
  const r = await fetch(`${s.url}/v1/models`, { headers: { authorization: 'Bearer hive-test' } });
  assert.deepEqual((await r.json()).data.map(m => m.id), ['claude']);
});
test('passes system prompt, history and image in order', async () => {
  const r = await seen({ messages: [{ role: 'system', content: 'Be brief' }, { role: 'user', content: [{ type: 'text', text: 'one' }, { type: 'image_url', image_url: { url: png } }] }, { role: 'assistant', content: 'two' }, { role: 'user', content: 'three' }] });
  assert.equal(r.system, 'Be brief');
  assert.match(r.content.map(c => c.text ?? '[img]').join('|'), /from="user">\|one\|\[img\]\|<\/message>\|<message from="assistant">\|two\|<\/message>\|<message from="user">\|three/);
});
test('a single message is passed through unchanged', async () => assert.deepEqual((await seen(user('hi'))).content, [{ type: 'text', text: 'hi' }]));
test('streams chunks, usage and DONE', async () => {
  const r = await chat({ ...user('stream'), stream: true, stream_options: { include_usage: true } });
  assert.match(r.headers.get('content-type'), /event-stream/);
  const lines = (await r.text()).trim().split('\n\n').map(l => l.slice(6));
  assert.equal(lines.pop(), '[DONE]');
  const ev = lines.map(l => JSON.parse(l));
  assert.deepEqual(ev.at(-1).usage, { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 });
  assert.equal(ev.map(e => e.choices[0]?.delta.content ?? '').join(''), 'Hello');
  assert.equal(ev.at(-2).choices[0].finish_reason, 'stop');
});
test('stream errors: real status before text, error event after', async () => {
  assert.equal((await chat({ ...user('limit'), stream: true })).status, 429);
  const t = await (await chat({ ...user('break'), stream: true })).text();
  assert.match(t, /"error"/); assert.doesNotMatch(t, /DONE/);
});
test('JSON mode strips code fences', async () => assert.deepEqual(await seen({ ...user('fenced'), response_format: { type: 'json_object' } }), { a: 1 }));
test('says no clearly to what it cannot do', async () => {
  const cases = [[{ messages: [] }, 400], [{ ...user('x'), model: 'gpt-4' }, 404], [{ ...user('x'), tools: [{}] }, 400], [{ ...user('x'), n: 2 }, 400], [{ messages: [null] }, 400], [user([null]), 400], [user('  '), 400],
    [user([{ type: 'image_url', image_url: { url: 'https://example.com/a.png' } }]), 400], [{ messages: [{ role: 'tool', content: 'x' }] }, 400], [{ messages: [{ role: 'system', content: 'a'.repeat(300_000) }, { role: 'user', content: 'x' }] }, 400]];
  for (const [b, status] of cases) { const r = await chat(b); assert.equal(r.status, status, JSON.stringify(b).slice(0, 80)); assert.ok((await r.json()).error.message); }
});
