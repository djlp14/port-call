# Deploying PortCall (pick one — all free tier)

The app is a plain Node server (zero dependencies, Node 18+), so any host
that runs Node works. Start command is always: `node server.js`

---

## Option 1 — Render (easiest, no CLI)

1. Put this folder in a GitHub repo (GitHub → New repository → upload files).
2. Go to https://dashboard.render.com → **New → Web Service** → connect the repo.
3. Settings: Runtime **Node**, Build command: *(leave empty)*, Start command: `node server.js`, Instance type: **Free**.
4. Click **Create Web Service**. Your URL appears in ~2 minutes:
   `https://portcall-xxxx.onrender.com`
   (The included `render.yaml` makes this automatic if you use "Blueprint".)

## Option 2 — Railway (no CLI, quick)

1. https://railway.app → **New Project → Deploy from GitHub repo**.
2. Railway auto-detects Node; the included `railway.json` sets the start command.
3. Open the service → **Settings → Networking → Generate Domain** for a public URL.

## Option 3 — Fly.io (CLI, most control)

```bash
# inside this folder, after installing the fly CLI and running `fly auth login`
fly launch --no-deploy        # accepts the generated config
fly deploy                    # → https://portcall.fly.dev
```

## Option 4 — Any VPS / your own server

```bash
scp -r PortCall/ user@server:/opt/portcall
ssh user@server "cd /opt/portcall && (nohup node server.js > portcall.log 2>&1 &)"
# listens on :3000 — put nginx/caddy in front for TLS if needed
```

---

## Notes

- Free tiers sleep when idle; the first request after a nap takes a few
  seconds. Bookings are stored in memory, so a restart/sleep clears them —
  swap `lib/store.js` for a database if you need persistence.
- Health check path for uptime monitors: `/api/carriers`
