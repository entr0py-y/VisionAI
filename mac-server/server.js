/**
 * The part of Vision AID that runs on this computer, for the phone app's "Claude" and
 * "Antigravity" engines. It serves only chat, image questions and status, all behind a key.
 * The Groq engine does not come here: the app keeps using the cloud server for that.
 */
const crypto = require('crypto');
const express = require('express');
const OpenAI = require('openai');
const { antigravityProvider, antigravityStatus } = require('../antigravity/provider');
const { createUsageLog } = require('./usage');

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

const LIVE_RULES = `You are the eyes of a blind person. You get one frame from their phone camera.
Reply with only the name of the nearest thing that matters and how far away it is, in exactly this form: Chair, about 2 metres
Name it in one or two words (such as stairs, kerb, hole, wall, door, glass, car, person, dog, chair). Never name the floor, ground, road, sky or ceiling. Estimate the distance from the camera in metres.
No description, colour, direction, advice or full sentence. Never say that anything is clear, safe or free of obstacles.
Put "!" first only if it is within 1 metre and directly ahead.
If it is the same thing at about the same distance as your last reply, or there is nothing to name, reply exactly SAME.
If the picture is too dark, covered or blurred to judge, reply: I can't see clearly.
Never name the AI model or company behind you.`;

// The camera can miss things, so a claim that the way is open is never passed on, whatever the model says.
const ALL_CLEAR = /\b(all clear|is clear|looks clear|clear (ahead|path|way)|(path|way|road) clear|safe|no (visible )?(obstacles?|hazards?))\b/i;

/** Turns a reply to a live frame into what the phone should say: nothing, a warning, or an urgent one. */
function liveWarning(reply) {
  const urgent = reply.startsWith('!');
  const text = reply.replace(/^[!\s]+/, '').trim();
  // What is under or over them is not a thing worth naming.
  if (/^same\W*$/i.test(text) || /^(road|floor|ground|pavement|sky|ceiling),/i.test(text)) return { say: '', urgent: false };
  const say = (text.match(/[^.;!?]+[.;!?]*/g) || []).filter((part) => !ALL_CLEAR.test(part)).join('').trim();
  return { say, urgent: urgent && !!say };
}

/**
 * `ask` resolves to the reply text; with `onText` it also passes each new piece as it is written.
 * `status` says whether the engine can be used right now.
 */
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
      async ask(messages, timeout, onText, onUsage) {
        if (!claude) throw Object.assign(new Error('The Claude bridge has no key.'), { status: 503 });
        if (!onText) {
          const reply = await claude.chat.completions.create({ model: 'claude', messages }, { timeout });
          onUsage?.(reply.usage);
          return reply.choices?.[0]?.message?.content;
        }
        const stream = await claude.chat.completions.create(
          { model: 'claude', messages, stream: true, stream_options: { include_usage: true } }, { timeout });
        let text = '';
        for await (const chunk of stream) {
          const piece = chunk.choices?.[0]?.delta?.content;
          if (piece) { text += piece; onText(piece); }
          if (chunk.usage) onUsage?.(chunk.usage);
        }
        return text;
      },
    },
    antigravity: {
      name: 'Antigravity',
      async status(options) {
        const { state, error } = antigravityStatus(options);
        if (state === 'ready') return { ready: true };
        return { ready: false, detail: error || (state === 'starting' ? 'Antigravity is still connecting.' : 'Antigravity is off.') };
      },
      async ask(messages, timeout, onText) {
        const provider = antigravityProvider();
        if (!provider) throw Object.assign(new Error((await this.status()).detail), { status: 503 });
        const reply = await provider.client.chat.completions.create({ messages, onText }, { timeout });
        return reply.choices?.[0]?.message?.content;
      },
    },
  };
}

// Antigravity writes Google's errors as if they were the answer; never pass those on to be spoken.
const LOOKS_LIKE_ERROR = /⚠|Verification Required|VALIDATION_REQUIRED|RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|UNAUTHENTICATED|PERMISSION_DENIED|SUBSCRIPTION_REQUIRED|\(code \d{3}\)|Error \d{3},/;

/**
 * Hands on streamed text only once it is safe to speak: nothing until the first 60 characters or
 * first sentence have been checked for an error notice, and nothing at all once one shows up.
 */
function guardedStream(send) {
  let held = '';
  let open = false;
  let blocked = false;
  return (piece) => {
    if (blocked) return;
    if (open) return send(piece);
    held += piece;
    if (held.length < 60 && !/[.!?]\s/.test(held)) return;
    if (LOOKS_LIKE_ERROR.test(held)) { blocked = true; return; }
    open = true;
    send(held);
  };
}

const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();

function createApp({ key, engines = defaultEngines(), usage = createUsageLog() }) {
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

  // Only Claude reports what an answer cost.
  const count = (id) => (id === 'claude' ? (u) => usage.add(u) : undefined);

  app.get('/api/app/usage', (req, res) => res.json(usage.summary()));

  // Failures are reported as failures, so the app can fall back to its cloud engine.
  const answer = async (req, res, messages, timeout, body) => {
    const id = req.get('x-ai-pipeline');
    const engine = Object.hasOwn(engines, id) ? engines[id] : null;
    if (!engine) return res.status(400).json({ error: 'Unknown engine' });
    const started = Date.now();
    try {
      const text = (await engine.ask(messages, timeout, undefined, count(id)))?.trim();
      if (!text) throw new Error(`${engine.name} gave an empty reply.`);
      console.log(`[${engine.name}] ${req.path} ${Date.now() - started}ms`);
      res.json(body(text, engine));
    } catch (error) {
      console.warn(`[${engine.name}] ${req.path} failed: ${error.message}`);
      res.status(error.status === 503 ? 503 : 502).json({ error: error.message });
    }
  };

  const chatMessages = (body) => {
    const { message, history } = body || {};
    if (!message) return null;
    const past = (Array.isArray(history) ? history : [])
      .map((m) => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content || m.text || '' }))
      .filter((m) => m.content);
    // The app's history already ends with the message being sent.
    if (past.at(-1)?.role === 'user' && past.at(-1).content === message) past.pop();
    return [{ role: 'system', content: PERSONA }, ...past.slice(-6), { role: 'user', content: message }];
  };

  app.post('/api/ai/chat', (req, res) => {
    const messages = chatMessages(req.body);
    if (!messages) return res.status(400).json({ error: 'Message is required' });
    return answer(req, res, messages, 20000, (response, engine) => ({ response, source: engine.name }));
  });

  // The same answer, one line of JSON per piece as it is written, so the phone can start speaking
  // the first sentence early: {"delta":"..."} lines, then {"done":true,"text":"..."} or {"error":"..."}.
  app.post('/api/ai/chat/stream', async (req, res) => {
    const messages = chatMessages(req.body);
    if (!messages) return res.status(400).json({ error: 'Message is required' });
    const id = req.get('x-ai-pipeline');
    const engine = Object.hasOwn(engines, id) ? engines[id] : null;
    if (!engine) return res.status(400).json({ error: 'Unknown engine' });
    res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-cache' });
    const line = (obj) => res.write(`${JSON.stringify(obj)}\n`);
    const started = Date.now();
    try {
      const text = (await engine.ask(messages, 20000, guardedStream((delta) => line({ delta })), count(id)))?.trim();
      if (!text) throw new Error(`${engine.name} gave an empty reply.`);
      console.log(`[${engine.name}] ${req.path} ${Date.now() - started}ms`);
      line({ done: true, text });
    } catch (error) {
      console.warn(`[${engine.name}] ${req.path} failed: ${error.message}`);
      line({ error: error.message });
    }
    res.end();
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

  // One camera frame from the Live screen. Always Claude, whichever engine answers chat.
  app.post('/api/live', async (req, res) => {
    const { image, previous } = req.body || {};
    if (!image) return res.status(400).json({ error: 'Image is required' });
    const url = image.startsWith('data:') ? image : `data:image/jpeg;base64,${image}`;
    const before = typeof previous === 'string' && previous ? `Your last reply: "${previous.slice(0, 200)}"` : 'No reply yet.';
    const messages = [
      { role: 'system', content: LIVE_RULES },
      { role: 'user', content: [{ type: 'text', text: before }, { type: 'image_url', image_url: { url } }] },
    ];
    const started = Date.now();
    try {
      const reply = (await engines.claude.ask(messages, 6000, undefined, count('claude')))?.trim();
      if (!reply) throw new Error('The live reply was empty.');
      console.log(`[live] ${Date.now() - started}ms`);
      res.json(liveWarning(reply));
    } catch (error) {
      console.warn(`[live] failed: ${error.message}`);
      res.status(error.status === 503 ? 503 : 502).json({ error: error.message });
    }
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));
  return app;
}

module.exports = { createApp, defaultEngines, liveWarning };
