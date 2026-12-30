/** npm run antigravity:check | antigravity:login */
require('dotenv').config();
const { spawn } = require('child_process');
const { AntigravityConnection, launch, settings } = require('./connection');

async function check() {
  const connection = new AntigravityConnection({ turnTimeoutMs: 45000 });
  const ok = await connection.start();
  const { error } = connection;
  connection.stop();
  if (ok) return 0;
  if (error.url) console.log(`\nOpen this link, signed in as that Google account, then run this again:\n${error.url}`);
  return 1;
}

/** A Google account just for Vision AID, kept apart from the one agy uses on this computer. */
function login() {
  const { bin, args, cwd, env } = launch(settings({ ...process.env, ANTIGRAVITY_SEPARATE_ACCOUNT: "1" }), ['--login']);
  return new Promise((resolve) => {
    spawn(bin, args, { cwd, env, stdio: 'inherit' })
      .on('error', (error) => { console.error(error.message); resolve(1); })
      .on('exit', (code) => {
        if (code === 0) console.log('Signed in. Set ANTIGRAVITY_SEPARATE_ACCOUNT=1 in .env to use this account.');
        resolve(code ?? 1);
      });
  });
}

(process.argv[2] === 'login' ? login() : check()).then((code) => process.exit(code));
