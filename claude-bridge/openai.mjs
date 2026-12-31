// Translates OpenAI Chat Completions requests to the bridge and back.
import { randomUUID } from 'node:crypto';
import { BridgeError } from './pool.mjs';
import { imageBlock } from './image.mjs';

const bad = m => new BridgeError(400, m);

function blocks(content, where) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  if (content == null) return [];
  if (!Array.isArray(content)) throw bad(`${where}.content must be a string or an array`);
  return content.map((p, i) => {
    if (p?.type === 'text' && typeof p.text === 'string') return { type: 'text', text: p.text };
    if (p?.type === 'image_url') return imageBlock(p.image_url?.url ?? p.image_url, `${where}.content[${i}]`);
    throw bad(`${where}.content[${i}]: only "text" and "image_url" parts are supported`);
  });
}

export function parseChat(raw, defaults, efforts) {
  let b;
  try { b = JSON.parse(raw); } catch { throw bad('Body must be JSON'); }
  if (!Array.isArray(b?.messages) || !b.messages.length) throw bad('"messages" must be a non-empty array');
  const model = b.model ?? 'claude';
  if (!['claude', defaults.model].includes(model)) throw new BridgeError(404, `Unknown model "${model}". Use "claude".`);
  if (b.tools?.length || b.functions?.length) throw bad('Tool calling is not supported by this bridge');
  if (b.n > 1) throw bad('"n" above 1 is not supported');

  const system = [], turns = [];
  b.messages.forEach((m, i) => {
    const where = `messages[${i}]`, parts = blocks(m?.content, where);
    if (m?.role === 'system' || m?.role === 'developer') system.push(...parts.map(p => p.text ?? ''));
    else if (m?.role === 'user' || m?.role === 'assistant') turns.push({ role: m.role, parts });
    else throw bad(`${where}: role "${m?.role}" is not supported`);
  });
  if (!turns.some(t => t.parts.some(p => p.type === 'image' || p.text.trim()))) throw bad('There is no user message to answer');

  // A worker takes one message, so earlier turns are passed as a labelled transcript.
  const content = turns.length === 1 ? turns[0].parts : [
    { type: 'text', text: 'This is the conversation so far:' },
    ...turns.flatMap(t => [{ type: 'text', text: `<message from="${t.role}">` }, ...t.parts, { type: 'text', text: '</message>' }]),
    { type: 'text', text: 'Write the next assistant message. Output only its text, without tags.' },
  ];

  const format = b.response_format?.type ?? 'text';
  const schema = format === 'json_schema' ? b.response_format.json_schema?.schema : undefined;
  if (format === 'json_schema' && (!schema || typeof schema !== 'object')) throw bad('response_format.json_schema.schema is missing');
  if (!['text', 'json_object', 'json_schema'].includes(format)) throw bad(`response_format "${format}" is not supported`);
  if (format === 'json_object') system.push('Reply with one valid JSON object and nothing else. No code fences.');

  return {
    opts: {
      ...defaults,
      system: system.join('\n\n').trim() || defaults.system,
      effort: efforts.includes(b.reasoning_effort) ? b.reasoning_effort : defaults.effort,
      schema: schema && JSON.stringify(schema),
    },
    content,
    json: format !== 'text',
    stream: b.stream === true,
    includeUsage: b.stream_options?.include_usage === true,
  };
}

function finalText(r, req) {
  if (req.opts.schema) return JSON.stringify(r.structured_output);
  return req.json ? r.result.trim().replace(/^```(?:json)?\s*|\s*```$/g, '') : r.result;
}

// cost_usd is an extra field: what Claude Code says this answer cost at API prices.
function usage(u = {}, cost) {
  const prompt = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
  const completion = u.output_tokens ?? 0;
  return { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, ...(cost !== undefined && { cost_usd: cost }) };
}

/** Runs the request and writes the response. `run(onDelta)` resolves to Claude's result message. */
export async function answerChat(req, res, run) {
  const base = { id: `chatcmpl-${randomUUID()}`, created: Math.floor(Date.now() / 1000), model: 'claude' };
  if (!req.stream) {
    const r = await run();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      ...base, object: 'chat.completion', usage: usage(r.usage, r.total_cost_usd),
      choices: [{ index: 0, message: { role: 'assistant', content: finalText(r, req) }, logprobs: null, finish_reason: r.stop_reason === 'max_tokens' ? 'length' : 'stop' }],
    }));
    return r;
  }
  const event = o => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', ...o })}\n\n`);
  const chunk = (delta, finish_reason = null) => {
    // Headers wait for the first text, so an early failure still gets a real error status.
    if (!res.headersSent) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      delta = { role: 'assistant', ...delta };
    }
    event({ choices: [{ index: 0, delta, finish_reason }] });
  };
  let sent = false;
  const r = await run(req.json ? undefined : text => { sent = true; chunk({ content: text }); });
  if (!sent) chunk({ content: finalText(r, req) });
  chunk({}, r.stop_reason === 'max_tokens' ? 'length' : 'stop');
  if (req.includeUsage) event({ choices: [], usage: usage(r.usage, r.total_cost_usd) });
  res.end('data: [DONE]\n\n');
  return r;
}

export const errorBody = (status, message) => ({
  error: { message, type: status === 429 ? 'rate_limit_error' : status < 500 ? 'invalid_request_error' : 'api_error', param: null, code: status === 401 ? 'invalid_api_key' : status === 404 ? 'model_not_found' : null },
});
