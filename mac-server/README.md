# Mac server for the Vision AID phone app

Lets the app answer chat and picture questions with Claude or Antigravity running on this computer.

    npm run mac      # starts the Claude bridge, Antigravity and this server; prints address and key

In the app: **Settings > AI Engine**, pick Claude or Antigravity, enter the Mac address and access
key, then **Check connection**. The phone and this computer must be on the same network (or the
computer on the phone's hotspot). Groq does not use this server.

- If this computer cannot answer, the app sends the request to the cloud (Groq) instead.
- Antigravity needs a verified Google account: `npm run antigravity:check`.
- Claude runs on your own Claude login and counts against your plan. Use an API key before
  letting other people use it (see `claude-bridge/README.md`).
- Traffic between phone and computer is unencrypted HTTP. Use it on networks you trust.
- Settings: `APP_PORT` (8790), `APP_ACCESS_KEY` (default: generated into `mac-server/.key`).
