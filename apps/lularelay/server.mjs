/** LulaRelay as a real HTTP API. No dependencies: node apps/lularelay/server.mjs */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { createEngine, isState, upgradeState, defaultState, ConfigError } from './engine.js';

const here = import.meta.dirname;
const env = process.env, port = Number(env.PORT ?? 8787), host = env.HOST || '0.0.0.0';
const dataDir = path.resolve(env.LULARELAY_DATA || path.join(here, '.data')), stateFile = path.join(dataDir, 'state.json'), tokenFile = path.join(dataDir, 'admin-token');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
let adminToken = env.LULARELAY_ADMIN_TOKEN || (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, 'utf8').trim() : '');
if (!adminToken) { adminToken = randomBytes(24).toString('hex'); fs.writeFileSync(tokenFile, adminToken, { mode: 0o600 }); }

// A damaged state file stops startup instead of being silently overwritten.
const state = fs.existsSync(stateFile) ? upgradeState(JSON.parse(fs.readFileSync(stateFile, 'utf8'))) : defaultState();
if (!isState(state)) throw new Error(`${stateFile} is not valid LulaRelay data. Restore a backup or move the file away to start fresh.`);
let timer = null;
function flush() {
  clearTimeout(timer); timer = null;
  const temporary = stateFile + '.tmp';
  const file = fs.openSync(temporary, 'w', 0o600);
  try { fs.writeFileSync(file, JSON.stringify(engine.exportState())); fs.fsyncSync(file); } finally { fs.closeSync(file); }
  fs.renameSync(temporary, stateFile);
}
const save = () => { timer ??= setTimeout(() => { try { flush(); } catch (error) { console.error('Could not save state:', error.message); } }, 100); };
const deliver = async (url, headers, body) => (await fetch(url, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(5000) })).status;
const engine = createEngine({ state, save, deliver, allowHttpWebhooks: env.LULARELAY_ALLOW_HTTP_WEBHOOKS === '1' });

setInterval(() => { engine.tick().catch(error => console.error('Webhooks:', error.message)); }, 1000).unref();

const files = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript'], '/engine.js': ['engine.js', 'text/javascript'], '/client.js': ['client.js', 'text/javascript'], '/lab.js': ['lab.js', 'text/javascript'], '/app.css': ['app.css', 'text/css'] };
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
function readBody(request, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    request.on('data', chunk => { size += chunk.length; if (size <= limit) chunks.push(chunk); });
    request.on('end', () => size > limit ? reject(Object.assign(new Error('The request body is too large.'), { status: 413 })) : resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}
const send = (response, status, body, headers = {}) => { response.writeHead(status, headers); response.end(body); };
const json = (response, status, value) => send(response, status, JSON.stringify(value), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });

const server = http.createServer(async (request, response) => {
  try {
    const pathname = request.url.split('?')[0];
    if (request.method === 'GET' && Object.hasOwn(files, pathname)) {
      const [name, type] = files[pathname]; let content = fs.readFileSync(path.join(here, name));
      if (pathname === '/') content = content.toString().replace('name="relay-mode" content="browser"', 'name="relay-mode" content="server"');
      return send(response, 200, content, { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', ...(pathname === '/client.js' ? { 'Access-Control-Allow-Origin': '*' } : {}) });
    }
    const font = /^\/assets\/fonts\/(poppins-[a-z0-9-]+\.woff2)$/.exec(pathname)?.[1], fontPath = font && path.join(here, '../../assets/fonts', font);
    if (fontPath && fs.existsSync(fontPath)) return send(response, 200, fs.readFileSync(fontPath), { 'Content-Type': 'font/woff2' });
    if (pathname === '/admin/rpc') {
      const token = /^Bearer (\S+)$/.exec(request.headers.authorization || '')?.[1] || '';
      if (request.method !== 'POST') return json(response, 405, { error: 'Use POST.' });
      if (!same(token, adminToken)) return json(response, 401, { error: 'That admin token is not correct.' });
      const { action, payload } = JSON.parse(await readBody(request, 5_000_000));
      const result = await engine.admin(action, payload);
      if (timer) flush();
      return json(response, 200, result);
    }
    const forwarded = env.TRUST_PROXY === '1' && request.headers['x-forwarded-for']?.split(',').at(-1).trim();
    const result = await engine.handle({ method: request.method, url: request.url, headers: request.headers, body: await readBody(request, 1_000_000), ip: forwarded || request.socket.remoteAddress });
    // Never say “saved” before it is on disk. If saving fails the caller retries, and the retry is recognised.
    if (result.status < 300 && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      try { flush(); } catch (error) { console.error('Could not save state:', error.message); save(); return json(response, 503, { error: { code: 'not_saved', message: 'The change could not be saved. Try again.' } }); }
    }
    send(response, result.status, result.body === null ? undefined : JSON.stringify(result.body), result.headers);
  } catch (error) {
    const known = error instanceof ConfigError || error instanceof SyntaxError || error.status;
    if (!known) console.error(error);
    if (!response.headersSent) json(response, error.status || (known ? 400 : 500), { error: error instanceof SyntaxError ? 'The request must be valid JSON.' : known ? error.message : 'Something went wrong on the server.' });
    else response.end();
  }
});
server.listen(port, host, () => {
  console.log(`LulaRelay is running on http://localhost:${server.address().port}`);
  console.log(env.LULARELAY_ADMIN_TOKEN ? 'Admin token: set from LULARELAY_ADMIN_TOKEN' : `Admin token: saved in ${tokenFile}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { if (timer) flush(); server.close(() => process.exit(0)); server.closeAllConnections(); });
