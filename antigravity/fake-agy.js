/** Stands in for `agy acp` in tests. The words in the prompt pick the behaviour. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const flag = (name) => process.argv[process.argv.indexOf(name) + 1];
const conversations = path.join(flag('--gemini-dir'), flag('--app-data-dir'), 'conversations');
fs.mkdirSync(conversations, { recursive: true });
fs.writeFileSync(path.join(flag('--gemini-dir'), 'env.json'), JSON.stringify(process.env));

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const say = (sessionId, text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
function log(sessionId, type, payload) {
  const db = new DatabaseSync(path.join(conversations, `${sessionId}.db`));
  db.exec('CREATE TABLE steps (idx INTEGER, step_type INTEGER, status INTEGER, step_payload BLOB)');
  db.prepare('INSERT INTO steps VALUES (0, ?, 3, ?)').run(type, Buffer.from(payload));
  db.close();
}

const VERIFY = '\x12\x05Verification Required PERMISSION_DENIED (code 403): Verify your account to continue.\n' + JSON.stringify({
  error: { code: 403, status: 'PERMISSION_DENIED', details: [{ reason: 'VALIDATION_REQUIRED', metadata: { validation_url: 'https://accounts.google.com/verify?a=1&b=2' } }] },
}, null, 2).replace('&', '\\u0026');
const verified = !process.argv.includes('unverified');

function prompt(id, { sessionId, prompt: blocks }) {
  const text = blocks[0].text;
  const end = () => send({ id, result: { stopReason: 'end_turn' } });
  if (!verified || text.includes('VERIFY')) { say(sessionId, '\n⚠ Verification Required\n'); log(sessionId, 17, VERIFY); return end(); }
  if (text.includes('HANG')) return;
  if (text.includes('CRASH')) process.exit(1);
  if (text.includes('NOLOG')) { say(sessionId, 'unconfirmed'); return end(); }
  if (text.includes('PERMISSION')) {
    say(sessionId, 'Let me run that.');
    return send({ id: 'agent-1', method: 'session/request_permission', params: { sessionId, options: [{ optionId: 'allow' }] } });
  }
  if (text.includes('TOOL')) return send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', title: 'read_file' } } });
  if (text.includes('word READY')) say(sessionId, 'READY');
  else { say(sessionId, `${blocks.length - 1} image(s); `); say(sessionId, 'café ahead.'); }
  log(sessionId, 15, 'ok');
  end();
}

let buffer = '';
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  const lines = buffer.split('\n');
  buffer = lines.pop();
  for (const { id, method, params, result } of lines.map((line) => JSON.parse(line))) {
    if (method === 'session/new') {
      send({ id, result: { sessionId: crypto.randomUUID(), configOptions: [
        { id: 'model', currentValue: 'gemini-helium', options: [{ value: 'gemini-helium' }, { value: 'gemini-4-hydrogen' }] },
        { id: 'thought_level', currentValue: 'high', options: [{ value: 'low' }, { value: 'high' }] },
      ] } });
    } else if (method === 'session/prompt') prompt(id, params);
    else if (id === 'agent-1') fs.writeFileSync(path.join(flag('--gemini-dir'), 'permission.json'), JSON.stringify(result));
    else if (id !== undefined) send({ id, result: {} });
  }
});
process.stdin.on('end', () => process.exit(0));
