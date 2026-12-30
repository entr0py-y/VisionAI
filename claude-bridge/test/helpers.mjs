import { spawn } from 'node:child_process';
export async function start(env) {
  const p = spawn(process.execPath, [new URL('../server.mjs', import.meta.url).pathname],
    { env: { ...process.env, BRIDGE_PORT: '0', BRIDGE_TOKEN: 'test', ...env } });
  p.stderr.resume();
  const url = await new Promise((ok, no) => {
    p.stdout.on('data', d => { const m = /http:\S+/.exec(d); if (m) ok(m[0]); });
    p.on('exit', c => no(new Error(`server exited ${c}`)));
  });
  const post = async (body, headers = {}, signal) => {
    const r = await fetch(`${url}/ask`, { method: 'POST', signal, headers: { authorization: 'Bearer test', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    return { status: r.status, ...(await r.json()) };
  };
  const health = async () => (await fetch(`${url}/health`, { headers: { authorization: 'Bearer test' } })).json();
  const stop = () => new Promise(r => { p.on('exit', r); p.kill(); });
  return { url, post, health, stop };
}
