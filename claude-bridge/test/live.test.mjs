// Uses your real Claude login (a handful of small Haiku calls).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { start } from './helpers.mjs';
const dir = import.meta.dirname, image = `${dir}/circle-42.png`;
let s, ask;
before(async () => {
  s = await start({});
  process.env.HAIKU_BRIDGE_URL = s.url; process.env.HAIKU_BRIDGE_TOKEN = 'test';
  ({ ask } = await import('../clients/haiku.mjs'));
  await new Promise(r => setTimeout(r, 2500)); // let the warm workers finish starting
});
after(() => s.stop());

test('live', { concurrency: 3 }, async t => {
  await Promise.all([
    t.test('text', async t => { const r = await ask('Capital of Japan? One word.'); t.diagnostic(`${r.ms}ms`); assert.match(r.text, /tokyo/i); }),
    t.test('image + schema', async t => {
      const schema = { type: 'object', properties: { colour: { type: 'string' }, number: { type: 'integer' } }, required: ['colour', 'number'], additionalProperties: false };
      const r = await ask('Describe the shape in the image.', { images: [image], schema });
      t.diagnostic(`${r.ms}ms (first use of this schema)`);
      assert.equal(r.data.number, 42); assert.match(r.data.colour, /red/i);
    }),
    t.test('python client + image', async t => {
      const code = `import sys; sys.path.insert(0, sys.argv[1]); from haiku import ask; r = ask("What number is written here?", images=[sys.argv[2]]); print(r["ms"], r["text"])`;
      const { stdout } = await promisify(execFile)('python3', ['-B', '-c', code, `${dir}/../clients`, image]);
      t.diagnostic(stdout.trim()); assert.match(stdout, /42/);
    }),
  ]);
});
