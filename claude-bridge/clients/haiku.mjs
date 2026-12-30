// import { ask } from './haiku.mjs'
// const { text } = await ask('What is in this photo?', { images: ['photo.jpg'] })
import { readFile } from 'node:fs/promises';

const URL_ = process.env.HAIKU_BRIDGE_URL || 'http://127.0.0.1:8787';
const token = async () => process.env.HAIKU_BRIDGE_TOKEN
  || (await readFile(new URL('../.token', import.meta.url), 'utf8')).trim();

/** images: file paths or Buffers. schema: JSON Schema, the answer is then in `data`. */
export async function ask(prompt, { images = [], ...rest } = {}) {
  const encoded = await Promise.all(images.map(async i => (Buffer.isBuffer(i) ? i : await readFile(i)).toString('base64')));
  const res = await fetch(`${URL_}/ask`, {
    method: 'POST',
    headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, images: encoded, ...rest }),
  });
  const out = await res.json();
  if (!res.ok) throw Object.assign(new Error(out.error), { status: res.status });
  return out;
}
