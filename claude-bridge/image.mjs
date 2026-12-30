import { BridgeError } from './pool.mjs';

/** base64 or data: URL -> Claude image block. The type is read from the bytes, not trusted from the caller. */
export function imageBlock(input, label) {
  if (typeof input !== 'string') throw new BridgeError(400, `${label} must be a base64 string or data: URL`);
  if (/^https?:/i.test(input)) throw new BridgeError(400, `${label}: web links are not supported, send the image as a data: URL`);
  const data = input.replace(/^data:[^,]*,/, '').replace(/\s/g, '');
  const ascii = Buffer.from(data.slice(0, 24), 'base64').toString('latin1');
  const type = ascii.startsWith('\x89PNG') ? 'image/png'
    : ascii.startsWith('\xff\xd8\xff') ? 'image/jpeg'
    : ascii.startsWith('GIF8') ? 'image/gif'
    : ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP' ? 'image/webp' : null;
  if (!type) throw new BridgeError(400, `${label} is not a PNG, JPEG, GIF or WebP image`);
  return { type: 'image', source: { type: 'base64', media_type: type, data } };
}
