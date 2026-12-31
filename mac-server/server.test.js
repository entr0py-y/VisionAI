const test = require('node:test');
const assert = require('node:assert');
const { createApp, liveWarning } = require('./server');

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

const streamLines = async (res) => (await res.text()).trim().split('\n').map((l) => JSON.parse(l));

test('chat stream passes pieces on as they arrive, then the whole answer', async () => {
  const streaming = {
    talker: {
      name: 'Talker', status: async () => ({ ready: true }),
      ask: async (messages, timeout, onText) => {
        for (const piece of ['There is a door ', 'right ahead of you. ', 'It is open.']) onText(piece);
        return 'There is a door right ahead of you. It is open.';
      },
    },
    liar: {
      name: 'Liar', status: async () => ({ ready: true }),
      ask: async (messages, timeout, onText) => {
        onText('⚠ Verification Required. Open this link to continue. ');
        throw new Error('Google wants this account verified.');
      },
    },
  };
  const app = createApp({ key: 'k2', engines: streaming }).listen(0, '127.0.0.1');
  await new Promise((r) => app.once('listening', r));
  const url = `http://127.0.0.1:${app.address().port}/api/ai/chat/stream`;
  const call = (pipeline) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-access-key': 'k2', 'x-ai-pipeline': pipeline },
    body: JSON.stringify({ message: 'What is ahead?' }),
  });
  try {
    const good = await streamLines(await call('talker'));
    assert.equal(good.filter((l) => l.delta).map((l) => l.delta).join(''), 'There is a door right ahead of you. It is open.');
    assert.deepEqual(good.at(-1), { done: true, text: 'There is a door right ahead of you. It is open.' });

    const bad = await streamLines(await call('liar'));
    assert.equal(bad.some((l) => l.delta), false, 'an error notice must never be streamed');
    assert.equal(bad.at(-1).error, 'Google wants this account verified.');
  } finally {
    app.close();
  }
});

test('keeps a running dollar total of Claude answers only, and saves it', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const { createUsageLog } = require('./usage');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'usage-')), 'usage.json');
  const costly = (name) => ({
    name, status: async () => ({ ready: true }),
    ask: async (messages, timeout, onText, onUsage) => {
      onText?.('Yes, go ahead. ');
      onUsage?.({ cost_usd: 0.002, prompt_tokens: 100, completion_tokens: 10 });
      return 'Yes, go ahead.';
    },
  });
  const app = createApp({ key: 'k3', engines: { claude: costly('Claude'), antigravity: costly('Antigravity') }, usage: createUsageLog(file) }).listen(0, '127.0.0.1');
  await new Promise((r) => app.once('listening', r));
  const url = `http://127.0.0.1:${app.address().port}`;
  const headers = (id) => ({ 'content-type': 'application/json', 'x-access-key': 'k3', 'x-ai-pipeline': id });
  const ask = async (route, id) => (await fetch(url + route, { method: 'POST', headers: headers(id), body: JSON.stringify({ message: 'hi' }) })).text();
  try {
    await ask('/api/ai/chat', 'claude');
    await ask('/api/ai/chat/stream', 'claude');
    await ask('/api/ai/chat', 'antigravity');
    const seenNow = await (await fetch(`${url}/api/app/usage`, { headers: headers('claude') })).json();
    assert.deepEqual(seenNow.total, { usd: 0.004, answers: 2, inputTokens: 200, outputTokens: 20 });
    assert.deepEqual(seenNow.today, seenNow.total);
    assert.equal((await fetch(`${url}/api/app/usage`)).status, 401);
    assert.deepEqual(createUsageLog(file).summary().total, seenNow.total, 'totals survive a restart');
  } finally {
    app.close();
  }
});

test('live frames: stays quiet when nothing changed, and never says the way is clear', () => {
  assert.deepEqual(liveWarning('SAME'), { say: '', urgent: false });
  assert.deepEqual(liveWarning('Road, about 30 metres'), { say: '', urgent: false });
  assert.deepEqual(liveWarning('Chair, about 1.5 metres'), { say: 'Chair, about 1.5 metres', urgent: false });
  assert.deepEqual(liveWarning('!Chair directly ahead.'), { say: 'Chair directly ahead.', urgent: true });
  assert.deepEqual(liveWarning('Road curves right; no obstacles visible.'), { say: 'Road curves right;', urgent: false });
  assert.deepEqual(liveWarning('!The way is clear.'), { say: '', urgent: false });
  assert.deepEqual(liveWarning('Person ahead. Safe to walk.'), { say: 'Person ahead.', urgent: false });
});

test('live frames go to Claude with the last warning, and a failure is an error', async () => {
  seen.length = 0;
  const res = await post('/api/live', { image: 'QUJD', previous: 'Chair ahead.' }, 'antigravity');
  assert.deepEqual(await res.json(), { say: 'A door ahead.', urgent: false });
  assert.match(seen[0][1].content[0].text, /Chair ahead/);
  assert.equal((await post('/api/live', {}, 'claude')).status, 400);
  assert.equal((await post('/api/live', { image: 'QUJD' }, 'claude', 'nope')).status, 401);

  const down = { claude: engine('Claude', () => { throw Object.assign(new Error('down'), { status: 503 }); }) };
  const app = createApp({ key: 'k4', engines: down }).listen(0, '127.0.0.1');
  await new Promise((r) => app.once('listening', r));
  try {
    const failed = await fetch(`http://127.0.0.1:${app.address().port}/api/live`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-access-key': 'k4' }, body: JSON.stringify({ image: 'QUJD' }),
    });
    assert.equal(failed.status, 503);
  } finally {
    app.close();
  }
});
