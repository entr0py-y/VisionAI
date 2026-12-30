/** Presents an AntigravityConnection as the OpenAI-style client the rest of server.js uses. */
const { AntigravityConnection, AntigravityError } = require('./connection');

/** OpenAI chat messages -> ACP prompt blocks. */
function toPrompt(messages) {
  const text = [];
  const images = [];
  for (const { role, content } of messages) {
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : content || [];
    const words = [];
    for (const part of parts) {
      if (part.type === 'text') words.push(part.text);
      else if (part.type === 'image_url') {
        const match = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(part.image_url.url);
        if (!match) throw new AntigravityError('Only base64 images can be sent to Antigravity.', { code: 'BAD_IMAGE' });
        images.push({ type: 'image', mimeType: match[1], data: match[2] });
      }
    }
    const heading = { system: 'INSTRUCTIONS', assistant: 'YOU SAID EARLIER' }[role] || 'USER';
    text.push(`${heading}:\n${words.join('\n')}`);
  }
  return [{ type: 'text', text: text.join('\n\n') }, ...images];
}

function createProvider(connection) {
  // onText (not part of the OpenAI shape) gets each piece as Antigravity writes it. The pieces are
  // unconfirmed: the reply is only known to be an answer, not an error, once it resolves.
  const create = async ({ messages, stream, onText }, { timeout } = {}) => {
    const content = await connection.ask(toPrompt(messages), { ...(timeout ? { timeoutMs: timeout } : {}), onText });
    if (!stream) return { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] };
    // One chunk: a reply is only known to be an answer, not an error, once it is complete.
    return (async function* () { yield { choices: [{ delta: { content } }] }; })();
  };
  return {
    name: 'Antigravity',
    get model() { return connection.model; },
    client: { baseURL: 'agy acp (local)', chat: { completions: { create } } },
  };
}

let connection;
let provider;

/** Off unless ANTIGRAVITY_ENABLED=1: it spends the quota of whoever is signed in on this computer. */
function startAntigravity() {
  if (process.env.ANTIGRAVITY_ENABLED !== '1' || connection) return;
  connection = new AntigravityConnection();
  provider = createProvider(connection);
  connection.start();
}

/** The provider, only while it is known to be answering. */
const antigravityProvider = () => (connection?.state === 'ready' ? provider : null);

/** For status screens. `retry` checks again now instead of waiting for the next timed retry. */
function antigravityStatus({ retry = false } = {}) {
  if (retry && connection?.state === 'blocked') connection.start();
  return { state: connection?.state ?? 'off', error: connection?.error?.message };
}

module.exports = { startAntigravity, antigravityProvider, antigravityStatus, createProvider, toPrompt };
