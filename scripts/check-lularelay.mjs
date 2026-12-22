/** LulaRelay: exercises the engine through the real HTTP server, start to finish. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRelay, memoryStorage } from '../apps/lularelay/client.js';
import { upgradeState, defaultState, createEngine } from '../apps/lularelay/engine.js';
import { blackoutTest, twoTills, ORDERS } from '../apps/lularelay/lab.js';
const root = path.resolve(import.meta.dirname, '..'), data = fs.mkdtempSync(path.join(os.tmpdir(), 'lularelay-'));
let hookStatus = 200;
const received = [], listener = http.createServer((request, response) => { let body = ''; request.on('data', chunk => body += chunk); request.on('end', () => { received.push({ headers: request.headers, body }); response.statusCode = hookStatus; response.end(); }); });
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
let child, origin;
async function start() {
  child = spawn(process.execPath, [path.join(root, 'apps/lularelay/server.mjs')], { env: { ...process.env, PORT: '0', HOST: '127.0.0.1', LULARELAY_DATA: data, LULARELAY_ADMIN_TOKEN: 'test-token', LULARELAY_ALLOW_HTTP_WEBHOOKS: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  origin = await new Promise((resolve, reject) => { child.stdout.on('data', chunk => { const match = /localhost:(\d+)/.exec(chunk); if (match) resolve('http://127.0.0.1:' + match[1]); }); child.once('exit', code => reject(new Error('Server exited: ' + code))); });
}
const stop = () => new Promise(resolve => { child.once('exit', resolve); child.kill('SIGTERM'); });
const rpc = async (action, payload, token = 'test-token') => { const response = await fetch(origin + '/admin/rpc', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify({ action, payload }) }); return { status: response.status, ...(await response.json()) }; };
const api = async (method, url, { key, body, headers } = {}) => { const response = await fetch(origin + url, { method, headers: { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...headers }, body: body && (typeof body === 'string' ? body : JSON.stringify(body)) }), text = await response.text(); return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null }; };
try {
  await start();
  assert.equal((await rpc('state', {}, 'wrong')).status, 401, 'Admin needs the right token');
  assert.match(await (await fetch(origin + '/')).text(), /content="server"/);
  for (const url of ['/server.mjs', '/.data/state.json', '/README.md']) assert.equal((await fetch(origin + url)).status, 404, 'Not served: ' + url);
  assert.equal((await fetch(origin + '/assets/fonts/poppins-latin-400-normal.woff2')).status, 200);
  const methods = Object.fromEntries(['list', 'get', 'create', 'replace', 'update', 'delete'].map(name => [name, { enabled: true, auth: name === 'list' ? 'public' : 'key' }]));
  const resource = { name: 'books', fields: [{ name: 'title', type: 'string', required: true, min: 2 }, { name: 'isbn', type: 'string', unique: true }, { name: 'pages', type: 'integer', min: 1 }, { name: 'released', type: 'date' }], methods };
  assert.equal((await rpc('saveResource', { resource })).status, 200);
  assert.equal((await rpc('saveResource', { resource })).status, 400, 'Duplicate resource');
  for (const name of ['__proto__', 'constructor', 'Bad Name']) assert.equal((await rpc('saveResource', { resource: { ...resource, name } })).status, 400);
  const write = (await rpc('createKey', { name: 'Writer', scopes: ['read', 'write'] })), read = (await rpc('createKey', { name: 'Reader', scopes: ['read'] })), key = write.secret;
  assert.ok(!JSON.stringify(write.state.keys).includes('hash'), 'Key hashes never leave the server');
  assert.ok(!fs.existsSync(path.join(data, 'state.json')) || !fs.readFileSync(path.join(data, 'state.json'), 'utf8').includes(key), 'Keys are stored hashed');
  const hook = await rpc('createWebhook', { url: `http://127.0.0.1:${listener.address().port}/hook`, events: ['books.created'] });
  const book = { title: 'Mhudi', isbn: 'x1', pages: 200, released: '1930-01-01' };
  assert.equal((await api('POST', '/v1/books', { body: book })).status, 401);
  assert.equal((await api('POST', '/v1/books', { body: book, key: read.secret })).status, 403);
  assert.equal((await api('POST', '/v1/books', { body: '{', key })).status, 400);
  const invalid = await api('POST', '/v1/books', { key, body: { title: 'x', pages: 1.5, released: '2027-02-30', extra: 1 } });
  assert.equal(invalid.status, 422); assert.deepEqual(invalid.body.error.details.map(item => item.field).sort(), ['extra', 'pages', 'released', 'title']);
  const created = await api('POST', '/v1/books', { key, body: book });
  assert.equal(created.status, 201); const item = created.headers.get('location'); assert.equal(item, '/v1/books/' + created.body.id);
  assert.equal((await api('POST', '/v1/books', { key, body: book })).status, 409);
  assert.equal((await api('PATCH', item, { key, body: { pages: 210 } })).body.title, 'Mhudi');
  assert.equal((await api('PUT', item, { key, body: { pages: 210 } })).status, 422, 'PUT needs the whole record');
  await api('POST', '/v1/books', { key, body: { title: 'Another', pages: 90 } });
  const page = await api('GET', '/v1/books?sort=-pages&limit=1'); assert.equal(page.body.data[0].pages, 210); assert.deepEqual(page.body.meta, { page: 1, limit: 1, total: 2, pages: 2 });
  assert.equal((await api('GET', '/v1/books?pages=90')).body.data.length, 1); assert.equal((await api('GET', '/v1/books?q=mhu')).body.data.length, 1);
  assert.equal((await api('GET', '/v1/books?limit=1000')).status, 400); assert.equal((await api('GET', '/v1/books?nope=1')).status, 400);
  assert.equal((await api('GET', '/v1/constructor')).status, 404); assert.equal((await api('GET', '/v1/%E0%A4%A')).status, 400);
  for (let i = 0; i < 40 && !received.length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(received[0].headers['x-lularelay-signature'], 'sha256=' + createHmac('sha256', hook.secret).update(received[0].body).digest('hex'), 'Webhook is signed');
  assert.equal(JSON.parse(received[0].body).data.title, 'Mhudi');
  assert.equal((await api('DELETE', item, { key })).status, 204); assert.equal((await api('GET', item, { key })).status, 404);
  const spec = (await api('GET', '/v1/openapi.json')).body; assert.equal(spec.openapi, '3.1.0'); assert.ok(spec.paths['/books/{id}'].patch.security.length); assert.equal(spec.components.schemas.booksInput.properties.title.minLength, 2);
  // Schema changes can never invalidate records that already exist.
  await api('POST', '/v1/books', { key, body: { title: 'Another', pages: 90 } });
  for (const change of [{ name: 'title', type: 'number' }, { name: 'title', type: 'string', unique: true }]) assert.equal((await rpc('saveResource', { original: 'books', resource: { ...resource, fields: [change] } })).status, 400);
  await rpc('saveResource', { resource: { ...resource, name: 'temp' } }); const spare = await rpc('createWebhook', { url: 'https://example.com', events: ['temp.created'] });
  assert.ok(!(await rpc('deleteResource', { name: 'temp' })).state.webhooks.some(item => item.id === spare.id), 'Deleting a resource removes its webhook events');
  const parallel = await Promise.all(Array.from({ length: 20 }, () => api('POST', '/v1/books', { key, body: { title: 'Race', isbn: 'same' } })));
  assert.equal(parallel.filter(item => item.status === 201).length, 1, 'Simultaneous duplicates create one record');
  const settings = write.state.settings;
  await rpc('saveSettings', { ...settings, rateLimit: { ...settings.rateLimit, enabled: false } });
  // A repeated write is applied once, even after a restart.
  const once = { key, headers: { 'Idempotency-Key': 'order-key-1' }, body: { title: 'Only once', pages: 5 } }, first = await api('POST', '/v1/books', once);
  await stop(); await start();
  const again = await api('POST', '/v1/books', once);
  assert.equal(again.status, 201); assert.equal(again.body.id, first.body.id); assert.equal(again.headers.get('idempotent-replayed'), 'true');
  assert.equal((await api('GET', '/v1/books?title=Only%20once')).body.data.length, 1, 'One record after a repeat');
  assert.equal((await api('POST', '/v1/books', { ...once, body: { title: 'Different' } })).body.error.code, 'idempotency_mismatch');
  // Edits made apart merge by field, and only a real clash is refused.
  const spot = '/v1/books/' + first.body.id, edit = (body, version, client) => api('PATCH', spot, { key, body, headers: { 'X-Base-Version': String(version), 'X-Client-Id': client } });
  assert.equal((await edit({ pages: 6 }, 1, 'phone')).status, 200);
  const merged = await edit({ title: 'Renamed' }, 1, 'laptop'); assert.equal(merged.headers.get('x-merged'), 'true'); assert.equal(merged.body.pages, 6);
  const clash = await edit({ pages: 9 }, 1, 'laptop'); assert.equal(clash.status, 409); assert.equal(clash.body.error.code, 'conflict'); assert.equal(clash.body.error.current.pages, 6);
  await Promise.all(Array.from({ length: 10 }, () => api('PATCH', spot, { key, body: { pages: { $add: 1 } } }))); assert.equal((await api('GET', spot, { key })).body.pages, 16, 'Simultaneous additions all count');
  assert.equal((await api('PATCH', spot, { key, body: { pages: { $add: -100 } } })).status, 422, 'Adding still respects the limits');
  // The feed sends only what changed.
  const full = (await api('GET', '/v1/_changes', { key })).body; assert.equal(full.reset, true);
  await api('PATCH', spot, { key, body: { pages: 20 } });
  const delta = (await api('GET', '/v1/_changes?since=' + encodeURIComponent(full.cursor), { key })).body; assert.equal(delta.reset, false); assert.deepEqual(delta.data.map(row => row.id), [first.body.id]);
  // Two real clients over HTTP. One loses replies after the server has saved.
  let drop = 0, offline = false;
  const client = (name, send) => createRelay({ url: origin + '/v1', key, name, storage: memoryStorage(), auto: false, fetch: send });
  const shaky = client('a', async (...args) => { if (offline) throw new TypeError('offline'); const reply = await fetch(...args); if (drop-- > 0) throw new TypeError('reply lost'); return reply; }), steady = client('b');
  await shaky.sync(); await steady.sync(); offline = true;
  const sold = shaky.create('books', { title: 'Made offline', pages: 1 }); assert.ok(sold.id); shaky.add('books', first.body.id, 'pages', 2); shaky.update('books', sold.id, { pages: 4 }); await shaky.sync();
  assert.equal(shaky.pending, 3); assert.equal(shaky.get('books', first.body.id).pages, 22, 'Offline changes show at once');
  steady.add('books', first.body.id, 'pages', 3); await steady.sync(); offline = false; drop = 1;
  await shaky.sync(); assert.equal(shaky.pending, 3, 'A lost reply keeps the change waiting'); await shaky.sync(); await steady.sync();
  assert.equal(shaky.pending, 0); for (const device of [shaky, steady]) { assert.equal(device.get('books', first.body.id).pages, 25); assert.equal(device.list('books').filter(row => row.title === 'Made offline').length, 1); assert.equal(device.get('books', sold.id).pages, 4); }
  // History, restore and erase.
  const { history } = await rpc('recordHistory', { resource: 'books', id: first.body.id }); assert.equal(history.length > 10, true);
  assert.equal((await api('DELETE', spot, { key })).status, 204); assert.equal((await rpc('restoreRecord', { resource: 'books', id: first.body.id, version: 1 })).status, 200); assert.equal((await api('GET', spot, { key })).body.title, 'Only once');
  assert.equal((await rpc('eraseRecord', { resource: 'books', id: first.body.id })).status, 400, 'A live record cannot be erased'); await api('DELETE', spot, { key });
  assert.ok((await rpc('eraseRecord', { resource: 'books', id: first.body.id })).state.deleted.every(row => row.id !== first.body.id)); assert.ok(!fs.readFileSync(path.join(data, 'state.json'), 'utf8').includes('Renamed'), 'Erased contents leave the disk');
  // A webhook that fails is kept and can be sent again.
  hookStatus = 500; await api('POST', '/v1/books', { key, body: { title: 'Hook retry' } }); let failed;
  for (let i = 0; i < 60 && !failed; i++) { await new Promise(resolve => setTimeout(resolve, 50)); failed = (await rpc('state')).state.deliveries.find(row => row.status === 'retrying: 500'); }
  assert.ok(failed, 'A failed webhook waits for another try'); hookStatus = 200;
  assert.equal((await rpc('retryDelivery', { id: failed.id })).delivery.status, 'delivered');
  assert.equal(received.at(-1).headers['x-lularelay-delivery'], received.at(-2).headers['x-lularelay-delivery'], 'Retries keep the same event id');
  // Data from the first release still opens.
  const old = defaultState(); for (const name of ['epoch', 'sequence', 'changes', 'history', 'receipts']) delete old[name]; old.format = 1; for (const row of Object.values(old.data).flat()) delete row._version;
  const upgraded = createEngine({ state: upgradeState(old) }).exportState(); assert.equal(upgraded.format, 2); assert.ok(Object.values(upgraded.data).flat().every(row => row._version === 1));
  // The public demos must keep the promise they make.
  for (const signal of ['good', 'patchy', 'outage']) for (let seed = 1; seed <= 3; seed++) { let last; await blackoutTest({ signal, seed, speed: 0, onProgress: result => { last = result; } }); assert.ok(last.done); assert.deepEqual(last.relay.cells, Array(ORDERS).fill('saved')); assert.equal(last.relay.total, last.expected); if (signal === 'outage') assert.ok(last.plain.cells.includes('lost')); }
  const shop = twoTills(() => {}); await shop.ready; const [a, b] = shop.tills; for (const till of [a, b]) await shop.signal(till, false); await shop.sell(a, 'prd_bread'); await shop.sell(b, 'prd_bread'); await shop.price(a, 'prd_bread', 19); await shop.price(b, 'prd_bread', 20); for (const till of [a, b]) await shop.signal(till, true);
  assert.equal(shop.shop().products[0].stock, 22); assert.equal(b.relay.issues.length, 1); await shop.resolve(b, b.relay.issues[0].id, 'mine'); assert.equal(shop.shop().products[0].price, 20); shop.stop();
  // Configuration changes take effect immediately.
  await rpc('saveSettings', { ...settings, basePath: '/shop/v2', corsOrigins: ['https://shop.example'], rateLimit: { enabled: true, limit: 3, windowSeconds: 60 } });
  assert.equal((await api('GET', '/v1/books')).status, 404);
  const preflight = await fetch(origin + '/shop/v2/books', { method: 'OPTIONS', headers: { Origin: 'https://shop.example' } }); assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://shop.example');
  assert.equal((await api('GET', '/shop/v2/books', { headers: { Origin: 'https://other.example' } })).headers.get('access-control-allow-origin'), null);
  await api('GET', '/shop/v2/health'); await api('GET', '/shop/v2/health');
  const limited = await api('GET', '/shop/v2/health'); assert.equal(limited.status, 429); assert.ok(Number(limited.headers.get('retry-after')) > 0);
  await rpc('saveResource', { original: 'books', resource: { ...resource, methods: { ...methods, list: { enabled: false } } } });
  await rpc('saveSettings', { ...settings, rateLimit: { ...settings.rateLimit, enabled: false } });
  const off = await api('GET', '/v1/books'); assert.equal(off.status, 405); assert.equal(off.headers.get('allow'), 'POST, OPTIONS');
  await rpc('revokeKey', { id: write.id }); assert.equal((await api('POST', '/v1/books', { key, body: book })).status, 401, 'Revoked key stops working');
  const before = (await rpc('state')).state;
  assert.equal((await rpc('importConfig', { config: { format: 1, settings: before.settings, resources: before.resources, data: { books: [{ id: 'a' }] } } })).status, 400);
  assert.deepEqual((await rpc('state')).state.data, before.data, 'A bad import changes nothing');
  await rpc('saveSettings', { ...settings, enabled: false }); assert.equal((await api('GET', '/v1/health')).status, 503);
  assert.equal((await api('POST', '/v1/books', { body: 'x'.repeat(1_100_000) })).status, 413);
  await stop(); await start();
  assert.deepEqual((await rpc('state')).state.data, before.data, 'Data survives a restart'); assert.equal((await rpc('state')).state.settings.enabled, false);
  console.log('✓ LulaRelay over HTTP: keys, scopes, validation, CRUD, filters, webhooks, OpenAPI, CORS, rate limits, import, restart, safe retries, merging, offline sync, history and webhook retries');
} finally { if (child?.exitCode === null) await stop(); listener.close(); fs.rmSync(data, { recursive: true, force: true }); }
