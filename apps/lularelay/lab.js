/** Both demos run the real engine and the real client. Only the network is simulated. */
import { createEngine, defaultState } from './engine.js';
import { createRelay, memoryStorage } from './client.js';

export const SIGNALS = {
  good: { label: 'Good signal', loss: 0.02, outage: null },
  patchy: { label: 'Patchy signal', loss: 0.3, outage: null },
  outage: { label: 'Signal drops out', loss: 0.15, outage: [0.35, 0.6] },
};
export const ORDERS = 30;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
/** A repeatable dice roll, so both apps meet exactly the same network. */
function roll(...parts) {
  let hash = 2166136261;
  for (const char of parts.join('|')) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  hash = Math.imul(hash ^ (hash >>> 15), 2246822507); hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
  return ((hash ^ (hash >>> 16)) >>> 0) / 4294967296;
}
export function sandbox() {
  const state = defaultState();
  for (const resource of state.resources) for (const method of Object.values(resource.methods)) method.auth = 'public';
  state.settings.rateLimit.enabled = false; state.data.orders = [];
  return createEngine({ state });
}
const lost = () => { throw new TypeError('Network lost'); };
/** Wraps an engine as fetch(). judge() returns 'ok', 'request' (never arrived) or 'reply' (saved, but the answer was lost). */
const network = (engine, judge, latency = 0) => async (url, { method, headers, body }) => {
  const fate = judge(method, body);
  if (latency) await pause(latency);
  if (fate === 'request') lost();
  const result = await engine.handle({ method, url: new URL(url).pathname + new URL(url).search, headers, body, ip: 'lab' });
  if (fate === 'reply') lost();
  return { status: result.status, headers: new Headers(result.headers), text: async () => result.body === null ? '' : JSON.stringify(result.body) };
};

/** The same orders, sent by two apps over the same bad connection. speed 0 runs without waiting. */
export async function blackoutTest({ signal = 'outage', seed = Date.now(), speed = 1, onProgress = () => {}, cancelled = () => false } = {}) {
  const { loss, outage } = SIGNALS[signal], orders = Array.from({ length: ORDERS }, (_, index) => ({ ref: 'Order ' + (index + 1), total: 20 + Math.floor(roll(seed, 'total', index) * 180) }));
  let position = 0, open = true;
  const down = () => !!outage && open && position >= outage[0] * ORDERS && position < outage[1] * ORDERS;
  const judge = salt => { const tries = new Map(); return (method, body) => {
    if (down()) return 'request';
    const ref = body ? JSON.parse(body).customer : 'sync', attempt = (tries.get(ref) || 0) + 1; tries.set(ref, attempt);
    const luck = roll(seed, salt(ref), attempt);
    return luck < loss / 2 ? 'request' : luck < loss ? 'reply' : 'ok';
  }; };
  const plainServer = sandbox(), relayServer = sandbox(), latency = 45 * speed, gap = 150 * speed;
  const plainFetch = network(plainServer, judge(ref => ref), latency);
  const relay = createRelay({ url: 'http://lab/v1', storage: memoryStorage(), fetch: network(relayServer, judge(ref => ref), latency), retryMin: Math.max(1, 90 * speed), retryMax: Math.max(2, 400 * speed) });
  const failed = new Set();
  const report = done => {
    const tally = (engine, waiting, gaveUp) => orders.map(({ ref }) => { const count = engine.exportState().data.orders.filter(row => row.customer === ref).length; return count > 1 ? 'double' : count === 1 ? 'saved' : gaveUp.has(ref) ? 'lost' : waiting(ref) ? 'waiting' : 'none'; });
    const sum = engine => engine.exportState().data.orders.reduce((total, row) => total + row.total, 0);
    onProgress({ placed: position, down: down(), done, expected: orders.slice(0, position).reduce((total, order) => total + order.total, 0),
      plain: { cells: tally(plainServer, ref => orders.findIndex(order => order.ref === ref) < position, failed), total: sum(plainServer) },
      relay: { cells: tally(relayServer, ref => orders.findIndex(order => order.ref === ref) < position, new Set()), total: sum(relayServer), pending: relay.pending } });
  };
  // A typical app: try, retry twice when no answer comes back, then show an error.
  const plainOrder = async ({ ref, total }) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { const reply = await plainFetch('http://lab/v1/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customer: ref, total, status: 'new' }) }); if (reply.status === 201) return; } catch { /* no answer: try again */ }
      await pause(60 * speed);
    }
    failed.add(ref);
  };
  const sending = [];
  try {
    for (const order of orders) {
      if (cancelled()) return;
      sending.push(plainOrder(order));
      relay.create('orders', { customer: order.ref, total: order.total, status: 'new' });
      position++; report(false); await pause(gap);
    }
    open = false; // The signal is back, though still as patchy as before.
    await Promise.all(sending);
    for (let i = 0; i < 2000 && (relay.pending || relay.status !== 'synced'); i++) { if (cancelled()) return; report(false); await pause(speed ? 60 : 1); }
    report(true);
  } finally { relay.stop(); }
}

/** Two tills sharing one shop. Each can lose its signal on its own. */
export function twoTills(onChange) {
  const server = sandbox(), tills = ['Till A', 'Till B'].map(name => {
    const till = { name, online: true };
    till.relay = createRelay({ url: 'http://lab/v1', storage: memoryStorage(), auto: false, fetch: network(server, () => till.online ? 'ok' : 'request') });
    till.relay.subscribe(onChange);
    return till;
  });
  const syncAll = async () => { for (let round = 0; round < 2; round++) for (const till of tills) if (till.online) await till.relay.sync(); onChange(); };
  const refresh = () => { onChange(); return syncAll(); };
  return {
    tills, ready: syncAll(),
    shop: () => server.exportState().data,
    history: id => server.admin('recordHistory', { resource: 'products', id }),
    sell(till, id) { const product = till.relay.get('products', id); if (!(product?.stock > 0)) return Promise.resolve(); till.relay.add('products', id, 'stock', -1); till.relay.create('orders', { customer: till.name, total: product.price, status: 'collected' }); return refresh(); },
    price(till, id, price) { till.relay.update('products', id, { price }); return refresh(); },
    signal(till, online) { till.online = online; return refresh(); },
    resolve(till, issue, choice) { till.relay.resolve(issue, choice); return refresh(); },
    stop() { for (const till of tills) till.relay.stop(); },
  };
}
