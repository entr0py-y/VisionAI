/**
 * The part of Vision AID that runs on this computer, for the phone app's "Claude" and
 * "Antigravity" engines. It serves only chat, image questions and status, all behind a key.
 * The Groq engine does not come here: the app keeps using the cloud server for that.
 */
const crypto = require('crypto');
const express = require('express');
const OpenAI = require('openai');
const { antigravityProvider, antigravityStatus } = require('../antigravity/provider');

const PERSONA = `You are Vision, a warm, calm assistant in a wearable device for a visually impaired person.
If asked what you are or who made you, say you are Vision AID's assistant. Never name the AI model or company behind you.
Everything you say is read aloud, so answer in plain spoken sentences: no lists, no markdown, no emoji.
Keep it to one to three short sentences unless asked for detail. Speak the user's language.
You cannot see or sense anything in this chat. Never say the way is clear or safe; if asked about
surroundings, tell them to ask you to look. If you are unsure, say so.`;

const VISION_RULES = `You are Vision AID's visual assistant for a visually impaired person. Never name the AI model or company behind you. Answer in one or two natural
spoken sentences: no lists, no markdown, no "the image shows".
- Warn first about the nearest obstacle or hazard, with its direction (left, right, ahead).
- If there is text or a sign, read it exactly.
- If people are named in the request, refer to them by name.
- Only say the way is clear if you can plainly see open ground ahead. If you cannot tell, say so.`;

/** `ask` resolves to the reply text; `status` says whether it can be used right now. */
function defaultEngines(env = process.env) {
  const bridge = (env.HIVE_BASE_URL || 'http://127.0.0.1:8787/v1').replace(/\/$/, '');
  const claude = env.HIVE_API_KEY && new OpenAI({ baseURL: bridge, apiKey: env.HIVE_API_KEY, maxRetries: 0 });

  return {
    claude: {
      name: 'Claude',
      async status() {
        if (!claude) return { ready: false, detail: 'The Claude bridge has no key.' };
        try {
          const res = await fetch(`${bridge.replace(/\/v1$/, '')}/health`, {
            headers: { authorization: `Bearer ${env.HIVE_API_KEY}` }, signal: AbortSignal.timeout(2000),
          });
          return res.ok ? { ready: true } : { ready: false, detail: `The Claude bridge answered ${res.status}.` };
        } catch {
          return { ready: false, detail: 'The Claude bridge is not running.' };
        }
      },
      async ask(messages, timeout) {
        if (!claude) throw Object.assign(new Error('The Claude bridge has no key.'), { status: 503 });
        const reply = await claude.chat.completions.create({ model: 'claude', messages }, { timeout });
        return reply.choices?.[0]?.message?.content;
      },
    },
    antigravity: {
      name: 'Antigravity',
      async status(options) {
        const { state, error } = antigravityStatus(options);
        if (state === 'ready') return { ready: true };
        return { ready: false, detail: error || (state === 'starting' ? 'Antigravity is still connecting.' : 'Antigravity is off.') };
      },
      async ask(messages, timeout) {
        const provider = antigravityProvider();
        if (!provider) throw Object.assign(new Error((await this.status()).detail), { status: 503 });
        const reply = await provider.client.chat.completions.create({ messages }, { timeout });
        return reply.choices?.[0]?.message?.content;
      },
    },
  };
}

const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();

function createApp({ key, engines = defaultEngines() }) {
  if (!key) throw new Error('An access key is required.');
  const app = express();
  const expected = digest(key);

  // The key is checked before any body is read.
  app.use((req, res, next) => {
    if (crypto.timingSafeEqual(digest(req.get('x-access-key') || ''), expected)) return next();
    setTimeout(() => res.status(401).json({ error: 'Wrong access key' }), 500);
  });
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/app/status', async (req, res) => {
    const retry = req.query.retry === '1';
    const entries = await Promise.all(Object.entries(engines).map(async ([id, e]) => [id, await e.status({ retry })]));
    res.json({ engines: Object.fromEntries(entries) });
  });

  // Failures are reported as failures, so the app can fall back to its cloud engine.
  const answer = async (req, res, messages, timeout, body) => {
    const id = req.get('x-ai-pipeline');
    const engine = Object.hasOwn(engines, id) ? engines[id] : null;
    if (!engine) return res.status(400).json({ error: 'Unknown engine' });
    const started = Date.now();
    try {
      const text = (await engine.ask(messages, timeout))?.trim();
      if (!text) throw new Error(`${engine.name} gave an empty reply.`);
      console.log(`[${engine.name}] ${req.path} ${Date.now() - started}ms`);
      res.json(body(text, engine));
    } catch (error) {
      console.warn(`[${engine.name}] ${req.path} failed: ${error.message}`);
      res.status(error.status === 503 ? 503 : 502).json({ error: error.message });
    }
  };

  app.post('/api/ai/chat', (req, res) => {
    const { message, history } = req.body || {};
    if (!message) return res.status(400).json({ error: 'Message is required' });
    const past = (Array.isArray(history) ? history : [])
      .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content || m.text || '' }))
      .filter((m) => m.content);
    // The app's history already ends with the message being sent.
    if (past.at(-1)?.role === 'user' && past.at(-1).content === message) past.pop();
    const messages = [{ role: 'system', content: PERSONA }, ...past.slice(-6), { role: 'user', content: message }];
    return answer(req, res, messages, 20000, (response, engine) => ({ response, source: engine.name }));
  });

  app.post('/api/vision', (req, res) => {
    const { image, prompt } = req.body || {};
    if (!image) return res.status(400).json({ error: 'Image is required' });
    const url = image.startsWith('data:') ? image : `data:image/jpeg;base64,${image}`;
    const asked = prompt ? `The user asked: "${prompt}". Answer that from the picture.` : 'Describe what is directly in front of the user.';
    const messages = [{ role: 'user', content: [
      { type: 'text', text: `${VISION_RULES}\n\n${asked}` },
      { type: 'image_url', image_url: { url } },
    ] }];
    return answer(req, res, messages, 15000, (description, engine) => ({ description, model: engine.name, image: url }));
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

module.exports = { createApp, defaultEngines };
