const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('./server');

const seen = [];
const engine = (name, reply) => ({
  name,
  status: async () => ({ ready: true }),
  ask: async (messages) => { seen.push(messages); return reply(); },
});
const engines = {
  claude: engine('Claude', () => 'A door ahead.'),
  antigravity: engine('Antigravity', () => { throw Object.assign(new Error('Verification Required'), { status: 503 }); }),
  empty: engine('Empty', () => '  '),
};

let server;
let base;
test.before(() => new Promise((resolve) => {
  server = createApp({ key: 'k1', engines }).listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve();
  });
}));
test.after(() => server.close());

const post = (route, body, pipeline = 'claude', key = 'k1') => fetch(base + route, {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-access-key': key, 'x-ai-pipeline': pipeline },
  body: JSON.stringify(body),
});

test('refuses a wrong or missing key', async () => {
  assert.equal((await post('/api/ai/chat', { message: 'hi' }, 'claude', 'nope')).status, 401);
  assert.equal((await fetch(`${base}/api/app/status`)).status, 401);
});

test('serves nothing but its own routes', async () => {
  for (const route of ['/', '/package.json', '/mac-server/.key', '/api/sos/send']) {
    assert.equal((await fetch(base + route, { headers: { 'x-access-key': 'k1' } })).status, 404, route);
  }
});

test('chat answers in the shape the app reads, without repeating the message', async () => {
  seen.length = 0;
  const res = await post('/api/ai/chat', {
    message: 'and now?',
    history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }, { role: 'user', content: 'and now?' }],
  });
  assert.deepEqual(await res.json(), { response: 'A door ahead.', source: 'Claude' });
  assert.deepEqual(seen[0].slice(1).map((m) => m.content), ['hi', 'hello', 'and now?']);
});

test('vision sends the picture and returns a description', async () => {
  seen.length = 0;
  const res = await post('/api/vision', { image: 'QUJD', prompt: 'what is this' });
  assert.equal((await res.json()).description, 'A door ahead.');
  assert.equal(seen[0][0].content[1].image_url.url, 'data:image/jpeg;base64,QUJD');
});

test('failures are errors, so the app can fall back', async () => {
  const blocked = await post('/api/ai/chat', { message: 'hi' }, 'antigravity');
  assert.equal(blocked.status, 503);
  assert.match((await blocked.json()).error, /Verification/);
  assert.equal((await post('/api/vision', { image: 'QUJD' }, 'empty')).status, 502);
  assert.equal((await post('/api/ai/chat', { message: 'hi' }, 'toString')).status, 400);
});
