# LulaRelay

An API for apps that must keep working when the signal drops.
Designed and built by Lulamile Mkhungela ([LulaZel](https://www.lulazel.co.za)).

When a connection fails mid-sale, an app cannot tell whether the order was saved. If it gives up, the order is lost.
If it tries again, the order may be recorded twice. LulaRelay saves each change on the device, sends it until the
server confirms it, and recognises repeats.

## See it work

Open `/apps/lularelay/`. The signal test sends 30 orders through the same simulated bad connection with and without
LulaRelay. Two tills lets you sell on two devices offline and reconnect them. The engine and client are the real ones;
only the network is simulated. This page keeps its data in your browser, and other apps cannot call it.

## Run the server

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

## Add it to an app

    import { createRelay } from 'http://localhost:8787/client.js';
    const relay = createRelay({ url: 'http://localhost:8787/v1', key: 'YOUR_KEY' });

    relay.create('orders', { customer: 'Zola', total: 40, status: 'new' });
    relay.add('products', 'prd_bread', 'stock', -1);   // additions from different devices add up
    relay.list('products');                            // works offline
    relay.pending;                                     // changes still to send
    relay.issues;                                      // changes a person must decide
    relay.resolve(relay.issues[0].id, 'mine');         // or 'theirs'

The page itself must already be on the device to open offline, for example as an installed web app. Unsent changes are
lost if someone clears the browser's data.

## Use it without the client

| Feature | How |
| --- | --- |
| Safe retries | Send an `Idempotency-Key` (8 to 128 characters) with a write. Repeats return the first reply. Kept for 30 days, up to the latest 5,000 |
| Merging | Send `X-Base-Version` with the `_version` you edited. Different fields merge; the same field returns `409 conflict` |
| Adding | `PATCH {"stock": {"$add": -1}}` on number fields |
| Catching up | `GET /v1/_changes?since=<cursor>` returns only what changed |
| Strict updates | `ETag` with `If-Match` or `If-None-Match` |

## What you can configure

Resources, fields and validation; six endpoints per resource, each on or off, public or key-protected;
API keys with read and write permissions; signed webhooks; CORS, rate limits, paging, base path,
added delay and an on/off switch. Export or import the whole setup, or download an OpenAPI 3.1 file.

The last 20 versions of each record are kept. Deleted records can be restored, or erased for good.

Webhooks that fail are tried six more times over about nine hours. The same event can arrive more than once, so ignore
any `X-LulaRelay-Delivery` you have already handled. Verify each one by computing
`sha256=` + HMAC-SHA256(secret, raw body) and comparing it with `X-LulaRelay-Signature`.

## Before you put it on the internet

- Serve it over HTTPS. The admin token controls everything.
- Data lives in one JSON file, saved to disk before each write is confirmed. The whole file is rewritten each time, so
  it suits small shops, prototypes and internal tools, not high-traffic services. Run one copy and back the file up.
- The admin can point webhooks at any HTTPS address the server can reach.
- An app's key is visible to people using that app. Give each app or device its own and revoke it if one goes missing.
