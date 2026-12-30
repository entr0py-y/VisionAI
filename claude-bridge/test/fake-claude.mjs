#!/usr/bin/env node
// Stands in for the claude CLI: behaviour is chosen by the prompt text.
import { createInterface } from 'node:readline';
for await (const line of createInterface({ input: process.stdin })) {
  const text = JSON.parse(line).message.content.at(-1).text;
  const out = o => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, ...o }));
  if (text === 'hang') { setInterval(() => {}, 1000); continue; }
  if (text === 'crash') process.exit(3);
  if (text === 'limit') out({ is_error: true, result: "You've hit your session limit" });
  else if (text === 'slow') setTimeout(() => out({ result: `pid ${process.pid}` }), 300);
  else if (text === 'stream' || text === 'break') {
    for (const t of ['Hel', 'lo']) console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } }));
    if (text === 'break') setTimeout(() => process.exit(3), 50); else out({ result: 'Hello', usage: { input_tokens: 2, cache_read_input_tokens: 5, output_tokens: 3 } });
  } else if (text === 'fenced') out({ result: '```json\n{"a":1}\n```' });
  else out({ result: JSON.stringify({ pid: process.pid, key: process.env.ANTHROPIC_API_KEY ?? null, text, content: JSON.parse(line).message.content, system: process.argv[process.argv.indexOf('--system-prompt') + 1] }) });
}
