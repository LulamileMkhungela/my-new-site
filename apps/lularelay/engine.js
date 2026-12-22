/** LulaRelay engine: one implementation for the browser demo and the Node server.
 * handle()  answers public API requests.
 * admin()   changes configuration; the host must authenticate callers first.
 * tick()    sends webhooks that are due; the server calls it on a timer.
 *
 * Built for bad connections: a write can be repeated safely, edits made apart are
 * merged field by field, and devices catch up by asking only for what changed. */
export const FIELD_TYPES = ['string', 'number', 'integer', 'boolean', 'date', 'email', 'enum'];
export const OPERATIONS = {
  list: { method: 'GET', scope: 'read', item: false },
  get: { method: 'GET', scope: 'read', item: true },
  create: { method: 'POST', scope: 'write', item: false },
  replace: { method: 'PUT', scope: 'write', item: true },
  update: { method: 'PATCH', scope: 'write', item: true },
  delete: { method: 'DELETE', scope: 'write', item: true },
};
const RESERVED_FIELDS = new Set(['id', 'createdAt', 'updatedAt', 'page', 'limit', 'sort', 'q', 'constructor']);
const RESERVED_RESOURCES = new Set(['health', 'admin', 'constructor']);
const META = ['id', 'createdAt', 'updatedAt', '_version'];
const HISTORY = 20, FEED = 5000, FEED_PAGE = 500, RECEIPTS = 5000, RECEIPT_DAYS = 30, DELIVERIES = 500;
/** Seconds to wait before each webhook attempt after the first. */
const WEBHOOK_WAITS = [10, 60, 300, 1800, 7200, 21600];
const encoder = new TextEncoder();
const hex = buffer => [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');
const random = bytes => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async text => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
async function sign(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return 'sha256=' + hex(await crypto.subtle.sign('HMAC', key, encoder.encode(text)));
}
const clone = value => JSON.parse(JSON.stringify(value));
const now = () => new Date().toISOString();

export class ConfigError extends Error {}
const fail = message => { throw new ConfigError(message); };
const integer = (value, label, min, max) => {
  const number = Number(value);
  if (value === '' || value === null || !Number.isInteger(number) || number < min || number > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
  return number;
};

export function defaultState() {
  const created = now();
  const row = (id, values) => ({ id, ...values, createdAt: created, updatedAt: created, _version: 1 });
  const methods = Object.fromEntries(Object.entries(OPERATIONS).map(([name, op]) => [name, { enabled: true, auth: op.scope === 'read' ? 'public' : 'key' }]));
  return {
    format: 2, epoch: random(4), sequence: 0, changes: [], history: {}, receipts: {},
    settings: {
      name: 'Corner Shop API', description: 'Products and orders for a neighbourhood shop.', version: '1.0.0', basePath: '/v1',
      enabled: true, corsOrigins: ['*'], rateLimit: { enabled: true, limit: 60, windowSeconds: 60 }, latencyMs: 0, defaultPageSize: 20, maxPageSize: 100,
    },
    resources: [
      { name: 'products', description: 'Items on the shelf', methods: clone(methods), fields: [
        { name: 'name', type: 'string', required: true, min: 2, max: 80 },
        { name: 'sku', type: 'string', required: true, unique: true, max: 20 },
        { name: 'price', type: 'number', required: true, min: 0 },
        { name: 'stock', type: 'integer', min: 0 },
        { name: 'category', type: 'enum', values: ['Bakery', 'Dairy', 'Pantry', 'Drinks'] },
      ] },
      { name: 'orders', description: 'Customer orders', methods: { ...clone(methods), list: { enabled: true, auth: 'key' }, get: { enabled: true, auth: 'key' } }, fields: [
        { name: 'customer', type: 'string', required: true, max: 80 },
        { name: 'email', type: 'email' },
        { name: 'total', type: 'number', required: true, min: 0 },
        { name: 'status', type: 'enum', required: true, values: ['new', 'packed', 'collected', 'cancelled'] },
      ] },
    ],
    data: {
      products: [
        row('prd_bread', { name: 'Brown bread', sku: 'BRD-01', price: 18.5, stock: 24, category: 'Bakery' }),
        row('prd_milk', { name: 'Full cream milk 1L', sku: 'MLK-01', price: 21.99, stock: 12, category: 'Dairy' }),
        row('prd_maize', { name: 'Maize meal 5kg', sku: 'MZE-05', price: 74.9, stock: 9, category: 'Pantry' }),
      ],
      orders: [row('ord_1001', { customer: 'Sample customer', total: 40.49, status: 'new' })],
    },
    keys: [], webhooks: [], deliveries: [], logs: [],
  };
}

/** Data saved by the first LulaRelay release has no versions or history yet. */
export function upgradeState(value) {
  if (value?.format !== 1 || !value.data || typeof value.data !== 'object') return value;
  const data = Object.fromEntries(Object.entries(value.data).map(([name, rows]) => [name, Array.isArray(rows) ? rows.map(item => ({ ...item, _version: 1 })) : rows]));
  return { ...value, format: 2, epoch: random(4), sequence: 0, changes: [], history: {}, receipts: {}, data, deliveries: (value.deliveries || []).map(item => ({ ...item, attempts: 1 })) };
}
/** Saved data must have this shape before an engine can start from it. */
export function isState(value) {
  return value?.format === 2 && typeof value.epoch === 'string' && Number.isInteger(value.sequence) && ['history', 'receipts'].every(name => value[name] && typeof value[name] === 'object') && !!value.settings?.rateLimit && Array.isArray(value.settings.corsOrigins) && !!value.data && typeof value.data === 'object'
    && ['resources', 'keys', 'webhooks', 'deliveries', 'logs', 'changes'].every(name => Array.isArray(value[name]))
    && value.resources.every(resource => Array.isArray(resource?.fields) && Object.keys(OPERATIONS).every(name => resource.methods?.[name]));
}

function normaliseField(input) {
  const name = String(input.name || '').trim();
  if (!/^[a-z][A-Za-z0-9_]{0,39}$/.test(name)) fail(`Field name “${name}” must start with a lowercase letter and use letters, numbers or _.`);
  if (RESERVED_FIELDS.has(name)) fail(`“${name}” is a reserved field name.`);
  if (!FIELD_TYPES.includes(input.type)) fail(`Unknown type for ${name}.`);
  const field = { name, type: input.type };
  if (input.required) field.required = true;
  if (input.unique) field.unique = true;
  if (field.type === 'enum') {
    field.values = [...new Set((input.values || []).map(value => String(value).trim()).filter(Boolean))];
    if (!field.values.length) fail(`${name} needs at least one allowed value.`);
  } else if (['string', 'number', 'integer'].includes(field.type)) {
    for (const bound of ['min', 'max']) if (input[bound] !== undefined && input[bound] !== null && input[bound] !== '') {
      if (!Number.isFinite(Number(input[bound]))) fail(`${name}: ${bound} must be a number.`);
      field[bound] = Number(input[bound]);
    }
    if (field.min > field.max) fail(`${name}: min cannot be larger than max.`);
  }
  return field;
}
function normaliseResource(input) {
  const name = String(input.name || '').trim();
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) fail('Resource names use lowercase letters, numbers and hyphens, starting with a letter.');
  if (RESERVED_RESOURCES.has(name)) fail(`“${name}” is reserved.`);
  const fields = (input.fields || []).map(normaliseField);
  if (!fields.length) fail('Add at least one field.');
  if (new Set(fields.map(field => field.name)).size !== fields.length) fail('Field names must be different.');
  const methods = {};
  for (const [operation, spec] of Object.entries(OPERATIONS)) {
    const given = input.methods?.[operation] || {};
    methods[operation] = { enabled: given.enabled !== false, auth: ['public', 'key'].includes(given.auth) ? given.auth : spec.scope === 'read' ? 'public' : 'key' };
  }
  return { name, description: String(input.description || '').slice(0, 200), fields, methods };
}
function normaliseSettings(input) {
  const name = String(input.name || '').trim();
  if (!name) fail('Give the API a name.');
  const basePath = '/' + String(input.basePath || '').trim().replace(/^\/+|\/+$/g, '');
  if (!/^(\/[a-z0-9][a-z0-9-]*)+$/.test(basePath)) fail('Base path should look like /v1 or /shop/v1.');
  if (/^\/(admin|assets)(\/|$)/.test(basePath)) fail('Base path cannot start with /admin or /assets.');
  const corsOrigins = [...new Set((input.corsOrigins || []).map(origin => String(origin).trim()).filter(Boolean))];
  for (const origin of corsOrigins) if (origin !== '*') {
    let parsed; try { parsed = new URL(origin); } catch { fail(`“${origin}” is not a valid origin.`); }
    if (parsed.origin !== origin) fail(`Use only the origin, for example ${parsed.origin === 'null' ? 'https://example.com' : parsed.origin}.`);
  }
  const maxPageSize = integer(input.maxPageSize, 'Maximum page size', 1, 500);
  return {
    name: name.slice(0, 80), description: String(input.description || '').slice(0, 300), version: String(input.version || '1.0.0').slice(0, 20), basePath,
    enabled: input.enabled !== false, corsOrigins,
    rateLimit: { enabled: !!input.rateLimit?.enabled, limit: integer(input.rateLimit?.limit, 'Request limit', 1, 100000), windowSeconds: integer(input.rateLimit?.windowSeconds, 'Window', 1, 86400) },
    latencyMs: integer(input.latencyMs, 'Added delay', 0, 10000), maxPageSize, defaultPageSize: integer(input.defaultPageSize, 'Default page size', 1, maxPageSize),
  };
}

function checkValue(field, value) {
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') return 'must be text';
      if (value.length < (field.min ?? 0)) return `must be at least ${field.min} characters`;
      if (value.length > (field.max ?? 10000)) return `must be at most ${field.max ?? 10000} characters`;
      return null;
    case 'number': case 'integer':
      if (typeof value !== 'number' || !Number.isFinite(value)) return 'must be a number';
      if (field.type === 'integer' && !Number.isInteger(value)) return 'must be a whole number';
      if (value < (field.min ?? -Infinity)) return `must be at least ${field.min}`;
      if (value > (field.max ?? Infinity)) return `must be at most ${field.max}`;
      return null;
    case 'boolean': return typeof value === 'boolean' ? null : 'must be true or false';
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'must be a date (YYYY-MM-DD)';
      const date = new Date(value + 'T00:00:00Z');
      return !Number.isNaN(+date) && date.toISOString().startsWith(value) ? null : 'must be a real calendar date';
    }
    case 'email': return typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? null : 'must be an email address';
    default: return field.values.includes(value) ? null : 'must be one of: ' + field.values.join(', ');
  }
}
function validate(resource, body) {
  const errors = [], known = new Set(resource.fields.map(field => field.name));
  for (const name of Object.keys(body)) if (!known.has(name)) errors.push({ field: name, message: 'is not a known field' });
  for (const field of resource.fields) {
    const value = body[field.name];
    if (value === undefined || value === null) { if (field.required) errors.push({ field: field.name, message: 'is required' }); continue; }
    const message = checkValue(field, value);
    if (message) errors.push({ field: field.name, message });
  }
  return errors;
}

/** A body that satisfies a schema; used by the console and the end-to-end check. */
export function sampleBody(resource) {
  const tag = random(3), body = {};
  for (const field of resource.fields) {
    if (field.type === 'string') { const text = field.unique ? tag + field.name : 'Sample ' + field.name; body[field.name] = text.padEnd(field.min ?? 0, 'x').slice(0, field.max ?? 80); }
    else if (field.type === 'number' || field.type === 'integer') {
      const low = field.min ?? Math.min(0, field.max ?? 0), high = field.max ?? low + 1e6;
      body[field.name] = field.unique ? Math.floor(low + Math.random() * (high - low)) : field.type === 'integer' ? Math.ceil(low) : low;
    }
    else if (field.type === 'boolean') body[field.name] = true;
    else if (field.type === 'date') body[field.name] = now().slice(0, 10);
    else if (field.type === 'email') body[field.name] = `sample-${tag}@example.com`;
    else body[field.name] = field.values[0];
  }
  return body;
}

export function openApi(state, serverUrl = '') {
  const { settings } = state, paths = {}, schemas = {};
  const reference = name => ({ $ref: '#/components/schemas/' + name });
  const json = schema => ({ 'application/json': { schema } });
  for (const resource of state.resources) {
    const properties = {};
    for (const field of resource.fields) {
      const kind = ['date', 'email', 'enum'].includes(field.type) ? 'string' : field.type, schema = { type: field.required ? kind : [kind, 'null'] };
      if (field.type === 'date' || field.type === 'email') schema.format = field.type;
      if (field.values) schema.enum = field.required ? field.values : [...field.values, null];
      const suffix = field.type === 'string' ? 'Length' : 'imum';
      if (field.min !== undefined) schema['min' + suffix] = field.min;
      if (field.max !== undefined) schema['max' + suffix] = field.max;
      properties[field.name] = schema;
    }
    const required = resource.fields.filter(field => field.required).map(field => field.name);
    const input = resource.name + 'Input';
    schemas[input] = { type: 'object', additionalProperties: false, properties, ...(required.length ? { required } : {}) };
    const adjustable = Object.fromEntries(Object.entries(properties).map(([name, schema]) => [name, ['number', 'integer'].includes([].concat(schema.type)[0]) ? { anyOf: [schema, { type: 'object', additionalProperties: false, required: ['$add'], properties: { $add: { type: 'number' } } }] } : schema]));
    schemas[resource.name + 'Patch'] = { type: 'object', additionalProperties: false, properties: adjustable };
    schemas[input + 'WithId'] = { type: 'object', additionalProperties: false, properties: { ...properties, id: { type: 'string', pattern: '^[A-Za-z0-9_-]{8,64}$' } }, ...(required.length ? { required } : {}) };
    schemas[resource.name] = { allOf: [{ type: 'object', properties: { ...properties, id: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' }, updatedAt: { type: 'string', format: 'date-time' }, _version: { type: 'integer' } }, required: [...required, 'id', 'createdAt', 'updatedAt', '_version'] }] };
    for (const [operation, spec] of Object.entries(OPERATIONS)) {
      const config = resource.methods[operation];
      if (!config.enabled) continue;
      const path = '/' + resource.name + (spec.item ? '/{id}' : ''), item = paths[path] ||= {};
      const success = { list: ['200', { type: 'object', properties: { data: { type: 'array', items: reference(resource.name) }, meta: { type: 'object' } } }], create: ['201', reference(resource.name)], delete: ['204'] }[operation] || ['200', reference(resource.name)];
      item[spec.method.toLowerCase()] = {
        operationId: operation + '_' + resource.name.replaceAll('-', '_'), tags: [resource.name], summary: `${operation[0].toUpperCase() + operation.slice(1)} ${resource.name}`,
        security: config.auth === 'key' ? [{ bearer: [] }] : [],
        ...(spec.item || operation === 'create' ? { parameters: [...(spec.item ? [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }] : []), ...(spec.scope === 'write' ? [{ name: 'Idempotency-Key', in: 'header', description: 'Repeat the same request with the same key and it is applied once.', schema: { type: 'string', minLength: 8, maxLength: 128 } }] : []), ...(spec.scope === 'write' && spec.item ? [{ name: 'X-Base-Version', in: 'header', description: 'The _version this change was based on. Changes to different fields are merged; clashes return 409.', schema: { type: 'integer' } }, { name: 'X-Client-Id', in: 'header', schema: { type: 'string' } }] : [])] } : operation === 'list' ? { parameters: [['page', 'integer'], ['limit', 'integer'], ['sort', 'string'], ['q', 'string'], ...resource.fields.map(field => [field.name, 'string'])].map(([name, type]) => ({ name, in: 'query', schema: { type } })) } : {}),
        ...(['create', 'replace', 'update'].includes(operation) ? { requestBody: { required: true, content: json(reference(operation === 'update' ? resource.name + 'Patch' : operation === 'create' ? input + 'WithId' : input)) } } : {}),
        responses: { [success[0]]: { description: 'Success', ...(success[1] ? { content: json(success[1]) } : {}) }, default: { description: 'Error', content: json(reference('Error')) } },
      };
    }
  }
  paths['/_changes'] = { get: { operationId: 'list_changes', summary: 'What changed since a cursor', security: [{}, { bearer: [] }], parameters: [{ name: 'since', in: 'query', schema: { type: 'string' } }], responses: { 200: { description: 'Success', content: json({ type: 'object', properties: { data: { type: 'array', items: { type: 'object' } }, cursor: { type: 'string' }, reset: { type: 'boolean' }, more: { type: 'boolean' } } }) } } } };
  return {
    openapi: '3.1.0', info: { title: settings.name, version: settings.version, description: settings.description }, servers: [{ url: serverUrl + settings.basePath }], paths,
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } }, schemas: { ...schemas, Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: { type: 'array', items: { type: 'object' } } }, required: ['code', 'message'] } } } } },
  };
}

/** @param options.save called after each change. @param options.deliver sends a webhook and returns
 * an HTTP status; without it (browser demo) deliveries are recorded but never sent. */
export function createEngine({ state = defaultState(), save = () => {}, deliver = null, allowHttpWebhooks = false } = {}) {
  const limits = new Map();
  const records = name => (Object.hasOwn(state.data, name) ? state.data[name] : (state.data[name] = []));
  const problem = (status, code, message, extra = {}) => ({ status, body: { error: { code, message, ...(extra.details ? { details: extra.details } : {}), ...(extra.current ? { current: extra.current } : {}) } }, headers: extra.headers || {} });
  const pastOf = (name, id) => (Object.hasOwn(state.history, name) && Object.hasOwn(state.history[name], id) ? state.history[name][id] : []);
  /** Devices holding an older copy must fetch everything again after a structural change. */
  const newEpoch = () => { state.epoch = random(4); state.changes = []; };

  /** Every write lands here, so history, the change feed and webhooks always agree. */
  function commit(name, action, record, previous, context = {}) {
    const before = previous || {}, fields = ['updated', 'restored'].includes(action) ? [...new Set([...Object.keys(before), ...Object.keys(record)])].filter(field => !META.includes(field) && before[field] !== record[field]) : [];
    const store = Object.hasOwn(state.history, name) ? state.history[name] : (state.history[name] = {});
    const entries = Object.hasOwn(store, record.id) ? store[record.id] : (store[record.id] = previous ? [{ version: previous._version, at: previous.updatedAt, by: null, client: null, action: 'earlier', fields: [], data: clone(previous) }] : []);
    entries.push({ version: record._version, at: record.updatedAt, by: context.by || null, client: context.client || null, action, fields, data: clone(record) });
    if (entries.length > HISTORY) entries.splice(0, entries.length - HISTORY);
    if (action === 'deleted') {
      const gone = Object.entries(store).filter(([, list]) => list.at(-1).action === 'deleted').sort((a, b) => a[1].at(-1).at.localeCompare(b[1].at(-1).at));
      for (const [id] of gone.slice(0, Math.max(0, gone.length - 500))) delete store[id];
    }
    state.changes.push({ seq: ++state.sequence, resource: name, id: record.id, deleted: action === 'deleted' });
    if (state.changes.length > FEED) state.changes.splice(0, state.changes.length - FEED);
    emit(name, action === 'restored' ? 'updated' : action, record);
  }

  function queueWebhook(hook, event, data) {
    const eventId = 'evt_' + random(8);
    const entry = { id: 'dlv_' + random(6), at: now(), hook: hook.id, event, url: hook.url, attempts: 0, status: deliver ? 'waiting' : 'not sent (browser mode)', nextAt: deliver ? now() : null, payload: deliver ? JSON.stringify({ id: eventId, event, createdAt: now(), data }) : null, eventId };
    state.deliveries.unshift(entry);
    // Forget finished deliveries first; one that is still waiting is only dropped if nothing else is left.
    for (let index = state.deliveries.length - 1; state.deliveries.length > DELIVERIES && index >= 0; index--) if (!state.deliveries[index].nextAt) state.deliveries.splice(index, 1);
    state.deliveries.length = Math.min(state.deliveries.length, DELIVERIES * 4);
    return entry;
  }
  async function attemptDelivery(entry) {
    const hook = state.webhooks.find(item => item.id === entry.hook);
    if (!hook) { Object.assign(entry, { status: 'cancelled', nextAt: null, payload: null }); return entry; }
    let ok = false, status;
    try {
      status = await deliver(hook.url, { 'Content-Type': 'application/json', 'X-LulaRelay-Event': entry.event, 'X-LulaRelay-Delivery': entry.eventId, 'X-LulaRelay-Signature': await sign(hook.secret, entry.payload) }, entry.payload);
      ok = status >= 200 && status < 300;
    } catch (error) { status = error.name === 'TimeoutError' ? 'timed out' : 'could not connect'; }
    const wait = WEBHOOK_WAITS[entry.attempts]; entry.attempts++;
    if (ok) Object.assign(entry, { status: 'delivered', nextAt: null, payload: null });
    else if (wait) Object.assign(entry, { status: 'retrying: ' + status, nextAt: new Date(Date.now() + wait * 1000).toISOString() });
    else Object.assign(entry, { status: 'failed: ' + status, nextAt: null });
    save();
    return entry;
  }
  let ticking = false;
  async function tick() {
    if (!deliver || ticking) return;
    ticking = true;
    try {
      const time = now(), due = state.deliveries.filter(entry => entry.nextAt && entry.nextAt <= time && state.webhooks.some(hook => hook.id === entry.hook && hook.active)).reverse().slice(0, 20);
      await Promise.all(due.map(attemptDelivery));
    } finally { ticking = false; }
  }
  function emit(resource, action, data) {
    const event = `${resource}.${action}`;
    for (const hook of state.webhooks) if (hook.active && (hook.events.includes('*') || hook.events.includes(event))) queueWebhook(hook, event, data);
  }
  function rateLimit(identity) {
    const { enabled, limit, windowSeconds } = state.settings.rateLimit;
    if (!enabled) return { headers: {} };
    const time = Date.now();
    if (limits.size > 5000) for (const [key, value] of limits) if (value.reset <= time) limits.delete(key);
    let entry = limits.get(identity);
    if (!entry || entry.reset <= time) limits.set(identity, entry = { count: 0, reset: time + windowSeconds * 1000 });
    entry.count++;
    const headers = { 'X-RateLimit-Limit': String(limit), 'X-RateLimit-Remaining': String(Math.max(0, limit - entry.count)), 'X-RateLimit-Reset': String(Math.ceil(entry.reset / 1000)) };
    return entry.count > limit ? { headers, blocked: Math.max(1, Math.ceil((entry.reset - time) / 1000)) } : { headers };
  }
  function list(resource, params) {
    const { defaultPageSize, maxPageSize } = state.settings, types = new Map([['id', 'string'], ['createdAt', 'string'], ['updatedAt', 'string'], ...resource.fields.map(field => [field.name, field.type])]);
    let rows = [...records(resource.name)];
    for (const [name, value] of params) {
      if (['page', 'limit', 'sort', 'q'].includes(name)) continue;
      if (!types.has(name)) return problem(400, 'unknown_filter', `“${name}” is not a field you can filter on.`);
      rows = rows.filter(item => item[name] !== undefined && item[name] !== null && (['number', 'integer'].includes(types.get(name)) ? value !== '' && item[name] === Number(value) : String(item[name]) === value));
    }
    const q = params.get('q')?.toLowerCase();
    if (q) rows = rows.filter(item => resource.fields.some(field => String(item[field.name] ?? '').toLowerCase().includes(q)));
    const sort = params.get('sort');
    if (sort) {
      const name = sort.replace(/^-/, ''), direction = sort.startsWith('-') ? -1 : 1;
      if (!types.has(name)) return problem(400, 'unknown_sort', `“${name}” is not a field you can sort by.`);
      rows.sort((a, b) => { const x = a[name] ?? null, y = b[name] ?? null; if (x === y) return 0; if (x === null) return 1; if (y === null) return -1; return (typeof x === 'string' ? x.localeCompare(y) : x - y) * direction; });
    }
    const page = Number(params.get('page') ?? 1), limit = Number(params.get('limit') ?? defaultPageSize);
    if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > maxPageSize) return problem(400, 'invalid_page', `page must be 1 or more and limit must be 1 to ${maxPageSize}.`);
    return { status: 200, headers: { 'X-Total-Count': String(rows.length) }, body: { data: rows.slice((page - 1) * limit, page * limit), meta: { page, limit, total: rows.length, pages: Math.max(1, Math.ceil(rows.length / limit)) } } };
  }

  /** What a device needs to catch up: only records that changed since its cursor. */
  function feed(params, key) {
    const readable = new Set(state.resources.filter(item => item.methods.list.enabled && (item.methods.list.auth === 'public' || key?.scopes.includes('read'))).map(item => item.name));
    const [epoch, sequence] = (params.get('since') || '').split('.'), since = Number(sequence), oldest = state.changes[0]?.seq ?? state.sequence + 1;
    // A different key can see different resources, so the cursor remembers what it covered.
    const view = [...readable].sort().join('+');
    const covered = (params.get('since') || '').split('.').slice(2).join('.');
    const cursor = seq => `${state.epoch}.${seq}.${view}`;
    if (epoch !== state.epoch || !Number.isInteger(since) || since > state.sequence || since < oldest - 1 || covered !== view) {
      return { status: 200, body: { data: [...readable].flatMap(name => records(name).map(record => ({ resource: name, id: record.id, record }))), cursor: cursor(state.sequence), reset: true, more: false } };
    }
    const page = state.changes.slice(since - oldest + 1, since - oldest + 1 + FEED_PAGE), latest = new Map();
    for (const change of page) if (readable.has(change.resource)) latest.set(change.resource + '/' + change.id, change);
    const last = page.at(-1)?.seq ?? since;
    return { status: 200, body: { data: [...latest.values()].map(({ resource, id }) => { const record = records(resource).find(item => item.id === id); return record ? { resource, id, record } : { resource, id, deleted: true }; }), cursor: cursor(last), reset: false, more: last < state.sequence } };
  }
  /** Which of these fields did somebody else change after the version this edit started from? */
  function clashes(name, current, base, client, body) {
    if (base === current._version) return [];
    const past = pastOf(name, current.id), known = base < current._version && past.some(entry => entry.version === base);
    const theirs = new Set(known ? past.filter(entry => entry.version > base && (!client || entry.client !== client)).flatMap(entry => entry.fields) : Object.keys(body));
    return Object.keys(body).filter(field => theirs.has(field) && !(body[field] && typeof body[field] === 'object') && (body[field] ?? null) !== (current[field] ?? null))
      .map(field => ({ field, message: 'was changed by someone else', yours: body[field] ?? null, current: current[field] ?? null }));
  }

  async function route(request, url, context) {
    const { settings } = state, base = settings.basePath, method = request.method;
    const relative = url.pathname.slice(base.length).replace(/\/+$/, '');
    if (!settings.enabled) return problem(503, 'api_disabled', 'This API is switched off for maintenance.', { headers: { 'Retry-After': '60' } });
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization || '')?.[1] || request.headers['x-api-key'];
    let key = null;
    if (token) { const hash = await sha256(token); key = state.keys.find(item => item.hash === hash && item.active) || null; }
    const quota = rateLimit(key ? 'key:' + key.id : 'ip:' + (request.ip || 'local'));
    Object.assign(context.headers, quota.headers);
    if (quota.blocked) return problem(429, 'rate_limited', `Too many requests. Try again in ${quota.blocked} seconds.`, { headers: { 'Retry-After': String(quota.blocked) } });
    if (key) { key.lastUsedAt = now(); context.key = key.name; }
    if (relative === '/health' || relative === '/openapi.json') {
      if (method !== 'GET') return problem(405, 'method_not_allowed', 'Use GET here.', { headers: { Allow: 'GET, OPTIONS' } });
      return { status: 200, body: relative === '/health' ? { status: 'ok', name: settings.name, version: settings.version, time: now() } : openApi(state, request.origin || '') };
    }
    if (relative === '/_changes') {
      if (method !== 'GET') return problem(405, 'method_not_allowed', 'Use GET here.', { headers: { Allow: 'GET, OPTIONS' } });
      if (token && !key) return problem(401, 'invalid_key', 'This API key is wrong or has been revoked.', { headers: { 'WWW-Authenticate': 'Bearer' } });
      return feed(url.searchParams, key);
    }
    // Hash before touching data: everything after this line runs without a pause, so two requests cannot interleave.
    const fingerprint = request.headers['idempotency-key'] ? await sha256(`${method} ${url.pathname}\n${request.body || ''}`) : null;
    let parts;
    try { parts = relative.split('/').slice(1).map(decodeURIComponent); } catch { return problem(400, 'invalid_path', 'The address is not valid.'); }
    const resource = state.resources.find(item => item.name === parts[0]);
    if (!resource || parts.length > 2) return problem(404, 'route_not_found', 'No endpoint matches this address.');
    const id = parts[1];
    const available = Object.entries(OPERATIONS).filter(([name, op]) => op.item === !!id && resource.methods[name].enabled);
    const [operation, spec] = available.find(([, op]) => op.method === method) || [];
    if (!operation) return problem(405, 'method_not_allowed', `${method} is not enabled on this endpoint.`, { headers: { Allow: [...available.map(([, op]) => op.method), 'OPTIONS'].join(', ') } });
    if (resource.methods[operation].auth === 'key') {
      if (!key) return problem(401, 'invalid_key', token ? 'This API key is wrong or has been revoked.' : 'Send an API key: Authorization: Bearer <key>.', { headers: { 'WWW-Authenticate': 'Bearer' } });
      if (!key.scopes.includes(spec.scope)) return problem(403, 'missing_scope', `This key does not have ${spec.scope} access.`);
    }
    if (operation === 'list') return list(resource, url.searchParams);
    const receiptKey = spec.scope === 'write' ? request.headers['idempotency-key'] : undefined;
    if (receiptKey === undefined) return change(resource, operation, id, request, key);
    if (!/^[\x21-\x7e]{8,128}$/.test(receiptKey)) return problem(400, 'invalid_idempotency_key', 'Idempotency-Key must be 8 to 128 characters with no spaces.');
    const slot = (key?.id || 'public') + ':' + receiptKey, receipt = Object.hasOwn(state.receipts, slot) ? state.receipts[slot] : null;
    if (receipt && Date.now() - Date.parse(receipt.at) < RECEIPT_DAYS * 864e5) {
      if (receipt.fingerprint !== fingerprint) return problem(422, 'idempotency_mismatch', 'This Idempotency-Key was already used for a different request.');
      return { status: receipt.status, body: receipt.body, headers: { ...receipt.headers, 'Idempotent-Replayed': 'true' } };
    }
    const result = change(resource, operation, id, request, key);
    if (result.status < 300) {
      delete state.receipts[slot];
      state.receipts[slot] = { fingerprint, status: result.status, body: result.body === null ? null : clone(result.body), headers: { ...result.headers }, at: now() };
      // Oldest first, so stop at the first one worth keeping.
      const slots = Object.keys(state.receipts); let count = slots.length;
      for (const old of slots) { if (count <= RECEIPTS && Date.now() - Date.parse(state.receipts[old].at) < RECEIPT_DAYS * 864e5) break; delete state.receipts[old]; count--; }
    }
    return result;
  }

  /** One read or write of a single record. Never awaits. */
  function change(resource, operation, id, request, key) {
    const { headers } = request, rows = records(resource.name), base = state.settings.basePath, etag = record => ({ ETag: `"${record._version}"` });
    const who = { by: key?.name || null, client: headers['x-client-id']?.slice(0, 64) || null };
    const index = id ? rows.findIndex(item => item.id === id) : -1, current = rows[index];
    if (id && !current) return problem(404, 'not_found', `No ${resource.name} record has the id “${id}”.`);
    if (operation === 'get') return headers['if-none-match'] === `"${current._version}"` ? { status: 304, body: null, headers: etag(current) } : { status: 200, body: current, headers: etag(current) };
    if (current && headers['if-match'] && headers['if-match'] !== '*' && headers['if-match'] !== `"${current._version}"`) return problem(412, 'version_mismatch', 'This record has changed since you read it.', { current });
    const baseVersion = headers['x-base-version'] === undefined ? null : Number(headers['x-base-version']);
    if (baseVersion !== null && !(Number.isInteger(baseVersion) && baseVersion > 0)) return problem(400, 'invalid_base_version', 'X-Base-Version must be a whole number.');
    const time = now();
    if (operation === 'delete') {
      if (baseVersion !== null && baseVersion !== current._version && !pastOf(resource.name, id).filter(entry => entry.version > baseVersion).every(entry => who.client && entry.client === who.client)) return problem(409, 'conflict', 'Someone changed this record after you last saw it.', { current });
      rows.splice(index, 1); commit(resource.name, 'deleted', { ...current, updatedAt: time, _version: current._version + 1 }, current, who);
      return { status: 204, body: null };
    }
    let body;
    try { body = JSON.parse(request.body || ''); } catch { return problem(400, 'invalid_json', 'The request body must be valid JSON.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return problem(400, 'invalid_json', 'The request body must be a JSON object.');
    let candidate = body, newId = null;
    if (operation === 'create' && body.id !== undefined) {
      // Devices choose the id while offline, so later changes can already refer to it.
      ({ id: newId, ...candidate } = body);
      if (typeof newId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(newId)) return problem(422, 'validation_failed', 'Some fields need attention.', { details: [{ field: 'id', message: 'must be 8 to 64 letters, numbers, - or _' }] });
      if (rows.some(item => item.id === newId) || pastOf(resource.name, newId).length) return problem(409, 'duplicate_id', 'A record with this id already exists.');
    }
    if (current && baseVersion !== null) {
      const compared = operation === 'replace' ? { ...Object.fromEntries(resource.fields.map(field => [field.name, null])), ...body } : body;
      const details = clashes(resource.name, current, baseVersion, who.client, compared);
      if (details.length) return problem(409, 'conflict', 'Someone else changed the same fields.', { details, current });
    }
    if (operation === 'update') {
      candidate = Object.fromEntries(Object.entries(current).filter(([name]) => !META.includes(name)));
      for (const [name, value] of Object.entries(body)) {
        const adjust = value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && Object.hasOwn(value, '$add');
        if (!adjust) { candidate[name] = value; continue; }
        const field = resource.fields.find(item => item.name === name);
        if (!field || !['number', 'integer'].includes(field.type) || typeof value.$add !== 'number') return problem(422, 'validation_failed', 'Some fields need attention.', { details: [{ field: name, message: '$add only works with a number on a number field' }] });
        candidate[name] = Number(((current[name] ?? 0) + value.$add).toFixed(10));
      }
    }
    const details = validate(resource, candidate);
    if (details.length) return problem(422, 'validation_failed', 'Some fields need attention.', { details });
    const clash = resource.fields.find(field => field.unique && candidate[field.name] !== undefined && candidate[field.name] !== null && rows.some((item, position) => position !== index && item[field.name] === candidate[field.name]));
    if (clash) return problem(409, 'duplicate_value', `Another record already uses this ${clash.name}.`, { details: [{ field: clash.name, message: 'must be unique' }] });
    const saved = { id: current?.id || newId || resource.name.slice(0, 3) + '_' + random(8), ...candidate, createdAt: current?.createdAt || time, updatedAt: time, _version: (current?._version || 0) + 1 };
    if (current) rows[index] = saved; else rows.push(saved);
    commit(resource.name, current ? 'updated' : 'created', saved, current, who);
    const merged = current && baseVersion !== null && baseVersion < current._version ? { 'X-Merged': 'true' } : {};
    return current ? { status: 200, body: saved, headers: { ...etag(saved), ...merged } } : { status: 201, body: saved, headers: { ...etag(saved), Location: `${base}/${resource.name}/${saved.id}` } };
  }

  /** request: {method, url, headers (lowercase names), body (text), ip, origin} */
  async function handle(request) {
    const started = Date.now(), context = { headers: {} }, method = String(request.method || 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries(request.headers || {}).map(([name, value]) => [name.toLowerCase(), value]));
    let url; try { url = new URL(request.url, 'http://relay.local'); } catch { url = null; }
    const base = state.settings.basePath;
    if (!url || !(url.pathname === base || url.pathname.startsWith(base + '/'))) return { ...problem(404, 'route_not_found', `This API lives under ${base}.`), headers: { 'Content-Type': 'application/json' } };
    const cors = {}, allowed = state.settings.corsOrigins;
    if (headers.origin && (allowed.includes('*') || allowed.includes(headers.origin))) {
      cors['Access-Control-Allow-Origin'] = allowed.includes('*') ? '*' : headers.origin;
      cors['Access-Control-Expose-Headers'] = 'Location, ETag, Idempotent-Replayed, X-Merged, X-Total-Count, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After';
    }
    if (!allowed.includes('*')) cors.Vary = 'Origin';
    let response;
    if (method === 'OPTIONS') {
      if (cors['Access-Control-Allow-Origin']) Object.assign(cors, { 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-API-Key, Idempotency-Key, X-Base-Version, X-Client-Id, If-Match, If-None-Match', 'Access-Control-Max-Age': '600' });
      response = { status: 204, body: null };
    } else {
      if (state.settings.latencyMs) await new Promise(resolve => setTimeout(resolve, state.settings.latencyMs));
      response = await route({ ...request, method, headers }, url, context);
    }
    state.logs.unshift({ id: random(6), at: now(), method, path: url.pathname + url.search, status: response.status, ms: Date.now() - started, key: context.key || null });
    state.logs.length = Math.min(state.logs.length, 300);
    save();
    return { status: response.status, body: response.body === null ? null : clone(response.body), headers: { ...(response.body === null ? {} : { 'Content-Type': 'application/json' }), 'Cache-Control': 'no-store', ...context.headers, ...cors, ...response.headers } };
  }

  const snapshot = () => ({ ...clone({ ...state, receipts: undefined, changes: undefined, history: undefined, deliveries: state.deliveries.slice(0, 50).map(({ payload, ...entry }) => entry) }),
    deleted: Object.entries(state.history).flatMap(([resource, items]) => Object.entries(items).filter(([, entries]) => entries.at(-1).action === 'deleted').map(([id, entries]) => ({ resource, id, at: entries.at(-1).at }))).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100),
    keys: state.keys.map(({ hash, ...key }) => clone(key)), webhooks: state.webhooks.map(({ secret, ...hook }) => clone(hook)), webhookDelivery: !!deliver });
  const find = (items, id) => items.find(item => item.id === id) || fail('That item no longer exists.');
  const actions = {
    state: () => ({}),
    saveSettings: input => { state.settings = normaliseSettings(input || {}); limits.clear(); },
    saveResource: ({ original, resource: input }) => {
      const resource = normaliseResource(input || {}), index = original ? state.resources.findIndex(item => item.name === original) : -1;
      if (original && index < 0) fail('That resource no longer exists.');
      if (state.resources.some((item, position) => item.name === resource.name && position !== index)) fail(`“${resource.name}” already exists.`);
      const keep = new Set([...META, ...resource.fields.map(field => field.name)]);
      const rows = (original ? records(original) : []).map(row => Object.fromEntries(Object.entries(row).filter(([name]) => keep.has(name))));
      // Refuse rules that existing records already break; a new required field may still be filled in later.
      for (const field of resource.fields) {
        const values = rows.map(row => row[field.name]).filter(value => value !== undefined && value !== null);
        const broken = values.filter(value => checkValue(field, value)).length;
        if (broken) fail(`${broken} existing record${broken === 1 ? ' does' : 's do'} not fit the new rules for ${field.name}. Fix or delete ${broken === 1 ? 'it' : 'them'} first.`);
        if (field.unique && new Set(values).size !== values.length) fail(`${field.name} cannot be unique yet because some records share the same value.`);
      }
      const past = original && Object.hasOwn(state.history, original) ? state.history[original] : {};
      if (original) { delete state.data[original]; delete state.history[original]; }
      state.data[resource.name] = rows; state.history[resource.name] = past;
      newEpoch();
      if (index < 0) state.resources.push(resource); else state.resources[index] = resource;
      if (original && original !== resource.name) for (const hook of state.webhooks) hook.events = hook.events.map(event => event.startsWith(original + '.') ? resource.name + event.slice(original.length) : event);
    },
    deleteResource: ({ name }) => { state.resources = state.resources.filter(item => item.name !== name); delete state.data[name]; delete state.history[name]; newEpoch(); for (const hook of state.webhooks) hook.events = hook.events.filter(event => !event.startsWith(name + '.')); state.webhooks = state.webhooks.filter(hook => hook.events.length); },
    createKey: async ({ name, scopes }) => {
      const label = String(name || '').trim().slice(0, 60) || fail('Name the key so you can recognise it.');
      const allowed = ['read', 'write'].filter(scope => scopes?.includes(scope));
      if (!allowed.length) fail('Choose at least one permission.');
      const secret = 'lr_' + random(24), key = { id: 'key_' + random(6), name: label, prefix: secret.slice(0, 9), hash: await sha256(secret), scopes: allowed, active: true, createdAt: now(), lastUsedAt: null };
      state.keys.push(key); return { secret, id: key.id };
    },
    revokeKey: ({ id }) => { find(state.keys, id).active = false; },
    deleteKey: ({ id }) => { state.keys = state.keys.filter(key => key.id !== id); },
    createWebhook: ({ url, events }) => {
      let parsed; try { parsed = new URL(url); } catch { fail('Enter a full webhook address.'); }
      if (parsed.protocol !== 'https:' && !(allowHttpWebhooks && parsed.protocol === 'http:')) fail('Webhook addresses must use https://.');
      const known = new Set(['*', ...state.resources.flatMap(item => ['created', 'updated', 'deleted'].map(action => `${item.name}.${action}`))]);
      const chosen = [...new Set(events || [])].filter(event => known.has(event));
      if (!chosen.length) fail('Choose at least one event.');
      const secret = 'whsec_' + random(24), hook = { id: 'hook_' + random(6), url: parsed.href, events: chosen, active: true, secret };
      state.webhooks.push(hook); return { secret, id: hook.id };
    },
    toggleWebhook: ({ id }) => { const hook = find(state.webhooks, id); hook.active = !hook.active; },
    deleteWebhook: ({ id }) => { state.webhooks = state.webhooks.filter(hook => hook.id !== id); },
    testWebhook: async ({ id }) => {
      const entry = queueWebhook(find(state.webhooks, id), 'relay.test', { message: 'Hello from LulaRelay' });
      if (deliver) { entry.nextAt = null; await attemptDelivery(entry); }
      return { delivery: { status: entry.status } };
    },
    retryDelivery: async ({ id }) => { const entry = find(state.deliveries, id); if (!deliver || !entry.payload) fail('There is nothing left to send for this delivery.'); entry.nextAt = null; await attemptDelivery(entry); return { delivery: { status: entry.status } }; },
    recordHistory: ({ resource, id }) => ({ history: clone(pastOf(resource, id)).reverse() }),
    restoreRecord: ({ resource: name, id, version }) => {
      const resource = state.resources.find(item => item.name === name) || fail('That resource no longer exists.');
      const past = pastOf(name, id), entry = past.find(item => item.version === version) || fail('That version is no longer kept.');
      const allowed = new Set(resource.fields.map(field => field.name)), values = Object.fromEntries(Object.entries(entry.data).filter(([field]) => allowed.has(field)));
      const [error] = validate(resource, values); if (error) fail(`That version no longer fits: ${error.field} ${error.message}.`);
      const rows = records(name), index = rows.findIndex(item => item.id === id), taken = resource.fields.find(field => field.unique && (values[field.name] ?? null) !== null && rows.some((item, position) => position !== index && item[field.name] === values[field.name]));
      if (taken) fail(`Another record now uses this ${taken.name}.`);
      const saved = { id, ...values, createdAt: entry.data.createdAt, updatedAt: now(), _version: past.at(-1).version + 1 }, previous = rows[index];
      if (previous) rows[index] = saved; else rows.push(saved);
      commit(name, previous ? 'updated' : 'restored', saved, previous, { by: 'Dashboard' });
    },
    eraseRecord: ({ resource, id }) => {
      if (records(resource).some(item => item.id === id)) fail('Delete the record before erasing it.');
      if (Object.hasOwn(state.history, resource)) delete state.history[resource][id];
      // Remove remaining copies of its contents too: saved replies and unsent webhooks.
      for (const [slot, receipt] of Object.entries(state.receipts)) if (receipt.body?.id === id) receipt.body = { id, erased: true };
      state.deliveries = state.deliveries.filter(entry => !entry.payload || JSON.parse(entry.payload).data?.id !== id);
    },
    clearLogs: () => { state.logs = []; state.deliveries = []; },
    importConfig: ({ config }) => {
      if (config?.format !== 1 || !Array.isArray(config.resources)) fail('This is not a LulaRelay configuration file.');
      const settings = normaliseSettings(config.settings || {}), resources = config.resources.map(normaliseResource);
      if (new Set(resources.map(item => item.name)).size !== resources.length) fail('Two resources share a name.');
      const data = {};
      for (const resource of resources) {
        const rows = config.data && Object.hasOwn(config.data, resource.name) ? config.data[resource.name] : [];
        if (!Array.isArray(rows)) fail(`Records for ${resource.name} must be a list.`);
        const ids = new Set();
        data[resource.name] = rows.map((row, position) => {
          const { id, createdAt, updatedAt, _version, ...values } = row && typeof row === 'object' ? row : {};
          const [error] = validate(resource, values);
          if (error) fail(`${resource.name} record ${position + 1}: ${error.field} ${error.message}.`);
          if (typeof id !== 'string' || !id || ids.has(id)) fail(`${resource.name} record ${position + 1} needs its own id.`);
          ids.add(id);
          return { id, ...values, createdAt: String(createdAt || now()), updatedAt: String(updatedAt || now()), _version: 1 };
        });
        for (const field of resource.fields.filter(item => item.unique)) {
          const values = data[resource.name].map(row => row[field.name]).filter(value => value !== undefined && value !== null);
          if (new Set(values).size !== values.length) fail(`${resource.name}: ${field.name} must be unique.`);
        }
      }
      // Assign only after everything validates. Credentials are never in the file.
      Object.assign(state, { settings, resources, data, history: {}, receipts: {} }); newEpoch(); limits.clear();
    },
    reset: () => { Object.assign(state, defaultState()); limits.clear(); },
  };
  async function admin(action, payload = {}) {
    if (!Object.hasOwn(actions, action)) fail('Unknown action.');
    const result = await actions[action](payload || {}) || {};
    if (!['state', 'recordHistory'].includes(action)) save();
    return { ...result, state: snapshot() };
  }
  return { handle, admin, tick, exportState: () => clone(state) };
}
