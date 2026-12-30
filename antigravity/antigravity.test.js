const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { AntigravityConnection } = require('./connection');
const { createProvider, toPrompt } = require('./provider');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'visionaid-antigravity-'));
const open = [];
after(() => { open.forEach((connection) => connection.stop()); fs.rmSync(root, { recursive: true, force: true }); });

function connect(options = {}, ...agentArgs) {
  const home = fs.mkdtempSync(path.join(root, 'home-'));
  const connection = new AntigravityConnection({ bin: process.execPath, prefixArgs: [path.join(__dirname, 'fake-agy.js'), ...agentArgs], home, isolated: false, model: 'gemini-4-hydrogen', level: 'low', ...options });
  open.push(connection);
  return connection;
}
const say = (text) => [{ type: 'text', text }];
const until = async (check) => { for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20)); return check(); };

test('answers text and images, streaming or not', async () => {
  const connection = connect();
  assert.equal(await connection.start(), true);
  assert.equal(connection.model, 'gemini-4-hydrogen');
  const { create } = createProvider(connection).client.chat.completions;
  const messages = [{ role: 'user', content: [{ type: 'text', text: 'What is this?' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }];
  assert.equal((await create({ messages })).choices[0].message.content, '1 image(s); café ahead.');
  let streamed = '';
  for await (const chunk of await create({ messages, stream: true })) streamed += chunk.choices[0].delta.content;
  assert.equal(streamed, '1 image(s); café ahead.');
});

test("never returns Google's verification notice as an answer", async () => {
  const connection = connect({}, 'unverified');
  assert.equal(await connection.start(), false);
  assert.equal(connection.state, 'blocked');
  assert.equal(connection.error.code, 'VERIFY_ACCOUNT');
  assert.equal(connection.error.url, 'https://accounts.google.com/verify?a=1&b=2');
});

test('stops being offered when the account is blocked later', async () => {
  const connection = connect();
  await connection.start();
  await assert.rejects(connection.ask(say('VERIFY')), { code: 'VERIFY_ACCOUNT' });
  assert.equal(connection.state, 'blocked');
});

test('refuses tools and discards that reply', async () => {
  const connection = connect();
  await connection.start();
  await assert.rejects(connection.ask(say('PERMISSION')), { code: 'TOOL_USE' });
  await assert.rejects(connection.ask(say('TOOL')), { code: 'TOOL_USE' });
  const file = path.join(connection.options.home, 'permission.json');
  assert.ok(await until(() => fs.existsSync(file)));
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { outcome: { outcome: 'cancelled' } });
  assert.equal(connection.state, 'ready');
});

test('rejects a reply it cannot confirm, and a slow one', async () => {
  const connection = connect();
  await connection.start();
  await assert.rejects(connection.ask(say('NOLOG')), { code: 'UNCONFIRMED' });
  await assert.rejects(connection.ask(say('HANG'), { timeoutMs: 200 }), { code: 'TIMEOUT' });
  assert.match(await connection.ask(say('hello')), /café/);
});

test('survives a crash and reconnects', async () => {
  const connection = connect();
  await connection.start();
  await assert.rejects(connection.ask(say('CRASH')), { code: 'EXITED' });
  assert.equal(connection.state, 'blocked');
  assert.equal(await connection.start(), true);
});

test('limits simultaneous turns', async () => {
  const connection = connect({ maxTurns: 1 });
  await connection.start();
  const slow = assert.rejects(connection.ask(say('HANG'), { timeoutMs: 200 }), { code: 'TIMEOUT' });
  await assert.rejects(connection.ask(say('hello')), { code: 'BUSY' });
  await slow;
});

test('keeps server secrets from the agent and deletes conversations', async () => {
  process.env.GROQ_API_KEY = 'secret';
  const connection = connect();
  await connection.start();
  await connection.ask(say('hello'));
  delete process.env.GROQ_API_KEY;
  const env = JSON.parse(fs.readFileSync(path.join(connection.options.home, 'env.json')));
  assert.equal(env.GROQ_API_KEY, undefined);
  assert.ok(env.PATH);
  const conversations = path.join(connection.options.home, 'visionaid-acp', 'conversations');
  assert.ok(await until(() => fs.readdirSync(conversations).length === 0));
});

test('reports a missing CLI', async () => {
  const connection = connect({ bin: '/nonexistent/agy' });
  assert.equal(await connection.start(), false);
  assert.match(connection.error.message, /not found/);
});

test('keeps who said what', () => {
  const [block] = toPrompt([{ role: 'system', content: 'Be brief' }, { role: 'assistant', content: 'Hi' }, { role: 'user', content: 'Bye' }]);
  assert.equal(block.text, 'INSTRUCTIONS:\nBe brief\n\nYOU SAID EARLIER:\nHi\n\nUSER:\nBye');
});
