# LulaRelay

Design, configure and run a JSON API from one workspace.
Designed and built by Lulamile Mkhungela ([LulaZel](https://www.lulazel.co.za)).

## Try it in the browser

Open `/apps/lularelay/`. The real engine runs inside the page and saves to that browser only.
Other people and apps cannot call it, and webhooks are recorded but not sent.

## Run it as a real API

Needs Node 22 or later. There is nothing to install.

    node apps/lularelay/server.mjs

Open http://localhost:8787 and sign in with the admin token. The server prints where it is saved.

| Variable | Purpose |
| --- | --- |
| `PORT`, `HOST` | Where to listen. Default `8787` on `0.0.0.0` |
| `LULARELAY_ADMIN_TOKEN` | Sets the admin token yourself |
| `LULARELAY_DATA` | Folder for saved data. Default `apps/lularelay/.data` |
| `TRUST_PROXY=1` | Read the caller's address from the last `X-Forwarded-For` entry. Only behind a proxy you control |
| `LULARELAY_ALLOW_HTTP_WEBHOOKS=1` | Allow `http://` webhook addresses while developing |

## What you can configure

Resources, fields and validation; six endpoints per resource, each on or off, public or key-protected;
API keys with read and write permissions; signed webhooks; CORS, rate limits, paging, base path,
added delay and an on/off switch. Export or import the whole setup, or download an OpenAPI 3.1 file.

Verify a webhook by computing `sha256=` + HMAC-SHA256(secret, raw body) and comparing it with `X-LulaRelay-Signature`.

## Before you put it on the internet

- Serve it over HTTPS. The admin token controls everything.
- Data lives in one JSON file, written about 0.1 seconds after a change. Run one copy of the server; it suits
  prototypes and small internal tools, not high-traffic production.
- Webhooks are sent once, with no retry. The admin can point them at any HTTPS address the server can reach.
