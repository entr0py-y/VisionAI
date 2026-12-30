# haiku-bridge

A small local server that answers prompts and image questions with Claude Haiku 5.5, using the
Claude login already on this machine (`claude -p`). No API key, no npm packages.

    npm start            # http://127.0.0.1:8787, creates .token on first run

## Paste it into other projects

`npm run key` prints a base URL, an API key and a model name. They work in any tool or library
that speaks the OpenAI format and lets you change the base URL:

    from openai import OpenAI
    client = OpenAI(base_url="http://127.0.0.1:8787/v1", api_key="hive-...")
    client.chat.completions.create(model="claude", messages=[{"role": "user", "content": "Hi"}])

Works: chat history, system prompts, images as `data:` URLs, streaming, JSON mode and JSON Schema.
Rejected with an error: tool calling, image web links, audio, `n` above 1.
Ignored: `temperature`, `max_tokens` and other tuning settings.

## Or use the simple API

Python (`clients/haiku.py`, standard library only):

    from haiku import ask
    ask("What is in this photo?", images=["photo.jpg"])["text"]

Node (`clients/haiku.mjs`):

    import { ask } from './haiku.mjs'
    const { data } = await ask('Read this receipt', { images: ['r.jpg'], schema: {
      type: 'object', properties: { total: { type: 'number' } }, required: ['total'] } })

Anything else:

    curl http://127.0.0.1:8787/ask -H "Authorization: Bearer $(cat .token)" \
      -H 'Content-Type: application/json' -d '{"prompt":"Capital of Japan?"}'

If you copy a client into another project, set `HAIKU_BRIDGE_TOKEN` to the contents of `.token`.

`POST /ask` fields: `prompt` (required), `images` (base64 PNG/JPEG/GIF/WebP), `system`,
`schema` (JSON Schema; the answer comes back in `data`), `effort` (`low` by default).
Returns `{ text, data?, ms }`, or `{ error }` with 400 bad input, 401 wrong token,
429 plan limit reached, 502 Claude error, 503 queue full, 504 timeout.
Each call is independent; there is no conversation memory. `GET /health` shows the load.

## Settings (environment variables)

| Name | Default | |
|---|---|---|
| `BRIDGE_PORT` / `BRIDGE_HOST` | 8787 / 127.0.0.1 | |
| `BRIDGE_TOKEN` | contents of `.token` | |
| `BRIDGE_WARM` | 2 | processes kept ready |
| `BRIDGE_CONCURRENCY` | 4 | requests at once; the rest queue |
| `BRIDGE_TIMEOUT_MS` | 60000 | |
| `BRIDGE_MODEL` | claude-haiku-5-5 | |
| `BRIDGE_USE_API_KEY` | off | `1` uses `ANTHROPIC_API_KEY` instead of your login |

On a machine without a browser, run `claude setup-token` elsewhere and set
`CLAUDE_CODE_OAUTH_TOKEN` there (valid one year).

## Whose requests it may serve

Your own. Anthropic's [terms](https://code.claude.com/docs/en/legal-and-compliance) tell developers
building products or services to use API keys. For anything other people use, set
`BRIDGE_USE_API_KEY=1`; your projects' code does not change.

## Tests

    npm test             # offline, uses a stand-in for claude
    npm run test:live    # three small real calls
