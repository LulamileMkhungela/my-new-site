/** LulaRelay client: keeps an app working without a connection. No dependencies.
 *
 *   const relay = createRelay({ url: 'https://api.example.com/v1', key: 'lr_…' });
 *   relay.create('orders', { customer: 'Zola', total: 40, status: 'new' });
 *   relay.add('products', 'prd_bread', 'stock', -1);
 *
 * Each change is saved on the device first, then sent in order until the server confirms it.
 * Every attempt carries the same key, so a change is applied once however often it is sent. */
/** Works on plain http:// addresses too, where crypto.randomUUID is missing. */
const uuid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(byte => byte.toString(16).padStart(2, '0')).join('');
const blank = () => ({ clientId: uuid(), cursor: '', records: {}, queue: [], issues: [] });
const isAdd = value => !!value && typeof value === 'object' && Object.hasOwn(value, '$add');
/** Apply a waiting change to the last copy the server confirmed. */
function apply(record, change) {
  if (change.type === 'delete') return undefined;
  if (change.type === 'create') return { ...change.body, _pending: true };
  if (!record) return record;
  const next = { ...record, _pending: true };
  for (const [name, value] of Object.entries(change.body)) next[name] = isAdd(value) ? Number(((record[name] ?? 0) + value.$add).toFixed(10)) : value;
  return next;
}
export const memoryStorage = () => { const items = new Map(); return { getItem: name => items.get(name) ?? null, setItem: (name, value) => { items.set(name, value); } }; };

export function createRelay({ url, key, name = 'default', storage = globalThis.localStorage, fetch: send = (...args) => globalThis.fetch(...args), timeout = 15000, retryMin = 1000, retryMax = 60000, auto = true }) {
  const slot = 'lularelay-client:' + name, base = url.replace(/\/+$/, ''), listeners = new Set();
  let timer = null, attempts = 0, running = null, again = false, stopped = false, status = 'idle';
  // Storage is read each time, so two open tabs always work from the same queue.
  const load = () => { const saved = storage.getItem(slot); return saved ? JSON.parse(saved) : blank(); };
  const store = data => { storage.setItem(slot, JSON.stringify(data)); };
  const notify = () => { for (const listener of listeners) listener(); };
  const update = change => { const data = load(), result = change(data); store(data); notify(); return result; };
  if (!storage.getItem(slot)) store(blank());

  function enqueue(type, resource, id, body) {
    const opId = uuid();
    update(data => {
      const known = data.records[resource]?.[id];
      if (type !== 'create' && !get(resource, id)) throw new Error(`No ${resource} record ${id} on this device.`);
      data.queue.push({ opId, type, resource, id, body, base: type === 'create' ? null : known?._version ?? 1, at: new Date().toISOString() });
    });
    if (auto) void sync();
    return id;
  }
  const view = (resource, data) => {
    const rows = new Map(Object.entries(data.records[resource] || {}));
    for (const change of data.queue) if (change.resource === resource) { const next = apply(rows.get(change.id), change); if (next) rows.set(change.id, next); else rows.delete(change.id); }
    return rows;
  };
  const list = resource => [...view(resource, load()).values()];
  const get = (resource, id) => view(resource, load()).get(id);

  async function request(method, path, { body, headers = {} } = {}) {
    const response = await send(base + path, { method, body, signal: AbortSignal.timeout(timeout), headers: { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, retryAfter: Number(response.headers.get?.('retry-after')) || 0 };
  }
  const wait = result => Object.assign(new Error(result.body?.error?.message || 'The server is not ready.'), { retryAfter: result.retryAfter, status: result.status });
  const keep = (data, resource, record) => { const known = (data.records[resource] ||= {}); if (!known[record.id] || known[record.id]._version <= record._version) known[record.id] = record; };

  async function push() {
    for (;;) {
      const data = load(), change = data.queue[0];
      if (!change) return;
      const path = `/${change.resource}` + (change.type === 'create' ? '' : '/' + encodeURIComponent(change.id));
      const result = await request({ create: 'POST', update: 'PATCH', delete: 'DELETE' }[change.type], path, {
        body: change.body ? JSON.stringify(change.body) : undefined,
        headers: { 'Idempotency-Key': change.opId, 'X-Client-Id': data.clientId, ...(change.base ? { 'X-Base-Version': String(change.base) } : {}) },
      });
      const error = result.body?.error, done = result.status < 300 || error?.code === 'duplicate_id';
      // Anything that may succeed later stays at the front of the queue.
      if (!done && ![400, 404, 405, 409, 412, 413, 422].includes(result.status)) throw wait(result);
      attempts = 0;
      update(latest => {
        latest.queue = latest.queue.filter(item => item.opId !== change.opId);
        if (done) { if (change.type === 'delete') delete latest.records[change.resource]?.[change.id]; else if (result.body?.id) keep(latest, change.resource, result.body); return; }
        if (error?.current) keep(latest, change.resource, error.current);
        latest.issues.push({ id: change.opId, conflict: error?.code === 'conflict', message: error?.message || 'The server refused this change.', details: error?.details || [], change });
      });
    }
  }
  async function pull() {
    for (;;) {
      const result = await request('GET', '/_changes?since=' + encodeURIComponent(load().cursor));
      if (result.status !== 200) throw wait(result);
      const { data: changes, cursor, reset, more } = result.body;
      update(data => {
        if (reset) data.records = {};
        for (const item of changes) if (item.deleted) delete data.records[item.resource]?.[item.id]; else keep(data, item.resource, item.record);
        data.cursor = cursor;
      });
      if (!more) return;
    }
  }
  async function run() {
    clearTimeout(timer); status = 'syncing'; notify();
    try { await push(); await pull(); attempts = 0; status = 'synced'; return true; }
    catch (error) {
      status = 'waiting';
      if (auto && !stopped) { const delay = Math.min(retryMax, retryMin * 2 ** attempts++); timer = setTimeout(() => void sync(), Math.max((error.retryAfter || 0) * 1000, delay * (0.5 + Math.random() / 2))); timer.unref?.(); }
      return false;
    } finally { notify(); }
  }
  /** Send what is waiting, then fetch what changed. One sync runs at a time, even across tabs. */
  function sync() {
    if (stopped) return Promise.resolve(false);
    if (running) { again = true; return running; }
    const locks = storage === globalThis.localStorage && globalThis.navigator?.locks;
    running = (async () => { let ok; do { again = false; ok = await (locks ? locks.request(slot, run) : run()); } while (again && ok && !stopped); return ok; })().finally(() => { running = null; });
    return running;
  }
  const online = () => { attempts = 0; void sync(); };
  if (auto) globalThis.addEventListener?.('online', online);

  return {
    create: (resource, body) => { const id = uuid(); enqueue('create', resource, id, { ...body, id }); return get(resource, id); },
    update: (resource, id, body) => { enqueue('update', resource, id, body); return get(resource, id); },
    /** Add to (or take from) a number. Changes from different devices add up instead of overwriting each other. */
    add: (resource, id, field, amount) => { enqueue('update', resource, id, { [field]: { $add: amount } }); return get(resource, id); },
    remove: (resource, id) => { enqueue('delete', resource, id); },
    list, get, sync,
    get pending() { return load().queue.length; },
    get issues() { return load().issues; },
    get status() { return status; },
    /** 'mine' sends the change again on top of the current record; 'theirs' drops it. */
    resolve(id, choice) {
      update(data => {
        const issue = data.issues.find(item => item.id === id);
        if (!issue) return;
        data.issues = data.issues.filter(item => item.id !== id);
        if (choice === 'mine') data.queue.push({ ...issue.change, opId: uuid(), base: issue.change.type === 'create' ? null : data.records[issue.change.resource]?.[issue.change.id]?._version ?? 1 });
      });
      if (auto) void sync();
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    stop() { stopped = true; clearTimeout(timer); globalThis.removeEventListener?.('online', online); },
  };
}
