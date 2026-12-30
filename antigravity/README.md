# Antigravity connection

Lets the Vision AID server use Google Antigravity (Gemini) for chat, vision and voice replies.
It runs Google's own CLI, `agy acp`, on the same computer and talks to it over stdin/stdout.

## Set up

1. Install `agy` and sign in (`agy login`).
2. Run `npm run antigravity:check`. If Google wants the account verified, it prints the link.
3. Put `ANTIGRAVITY_ENABLED=1` in `.env` and run `npm start`.

| Variable | Default | Meaning |
|---|---|---|
| `ANTIGRAVITY_ENABLED` | off | `1` turns it on |
| `ANTIGRAVITY_MODEL` | agy's default | `gemini-helium` or `gemini-4-hydrogen` |
| `ANTIGRAVITY_THINKING` | `low` | `low`, `medium`, `high`, `xhigh` |
| `ANTIGRAVITY_SEPARATE_ACCOUNT` | off | `1` uses the account from `npm run antigravity:login`, not the computer's |
| `ANTIGRAVITY_BIN` | `~/.local/bin/agy` | Path to the CLI |

## Good to know

- Needs Node 22.13 or newer (`node:sqlite`).
- Groq and the other providers stay as fallback. Speech-to-text still uses Groq.
- Run it on your own computer, not a public server: the API has no login, so anyone who can reach it
  would spend your Antigravity quota.
- `agy` is a coding agent. Every tool request is refused and that reply is thrown away.
- Google's errors arrive looking like normal replies. Each reply is checked against the session log
  before it is used, so replies are sent whole instead of word by word.
- Conversations are deleted after each reply. Copies of images can stay in
  `~/.visionaid/antigravity` until the server next starts at least an hour later.

## Origin

An unofficial derivative of the Antigravity provider in the
[T3 Code source](https://github.com/pingdotgg/t3code) (commit `2cc6823d`, MIT, see `LICENSE.t3code`).
Not affiliated with, endorsed by or maintained by T3 Tools, Inc.
