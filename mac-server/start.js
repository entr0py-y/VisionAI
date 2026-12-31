/** `npm run mac`: starts the Claude bridge and Antigravity, then serves the phone app. */
require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { createApp } = require('./server');
const { createUsageLog } = require('./usage');
const { startAntigravity } = require('../antigravity/provider');

const PORT = Number(process.env.APP_PORT || 8790);
const bridgeDir = path.join(__dirname, '..', 'claude-bridge');

function readOrCreate(file, bytes) {
  if (!fs.existsSync(file)) fs.writeFileSync(file, `${crypto.randomBytes(bytes).toString('hex')}\n`, { mode: 0o600 });
  return fs.readFileSync(file, 'utf8').trim();
}

const lanAddresses = () => Object.values(os.networkInterfaces()).flat()
  .filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);

async function startBridge() {
  if (!process.env.HIVE_API_KEY) {
    process.env.HIVE_API_KEY = `hive-${process.env.BRIDGE_TOKEN || readOrCreate(path.join(bridgeDir, '.token'), 24)}`;
  }
  if (process.env.HIVE_BASE_URL) return; // a bridge run by someone else
  const running = await fetch('http://127.0.0.1:8787/health', { signal: AbortSignal.timeout(1000) }).catch(() => null);
  if (running) {
    if (running.status === 401) console.warn('Another Claude bridge with a different key is on port 8787. Stop it and start again.');
    return;
  }
  const child = spawn(process.execPath, [path.join(bridgeDir, 'server.mjs')], { stdio: 'inherit' });
  process.on('exit', () => child.kill());
}

async function main() {
  await startBridge();
  process.env.ANTIGRAVITY_ENABLED ??= '1';
  startAntigravity();

  const key = process.env.APP_ACCESS_KEY || readOrCreate(path.join(__dirname, '.key'), 5);
  createApp({ key, usage: createUsageLog(path.join(__dirname, 'usage.json')) }).listen(PORT, '0.0.0.0', () => {
    console.log('\nVision AID Mac server is running. In the app: Settings > AI engine > Claude:');
    for (const address of lanAddresses()) console.log(`  Laptop address: ${address}:${PORT}`);
    console.log(`  Access key:  ${key}\n`);
  }).on('error', (error) => {
    console.error(`Could not start on port ${PORT}: ${error.message}`);
    process.exit(1);
  });
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(0));
main();
