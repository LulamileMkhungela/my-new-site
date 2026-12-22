import { createEngine, isState, OPERATIONS, FIELD_TYPES, sampleBody, openApi } from './engine.js';

const serverMode = document.querySelector('meta[name="relay-mode"]').content === 'server';
const STORE = 'lularelay-state-1';
const app = document.getElementById('app'), toastBox = document.getElementById('toast');
let state, token = serverMode ? sessionStorage.getItem('lularelay-admin') || '' : '', secretNotice = null, consoleKey = '', consoleDraft = null, consoleResult = null, checkResult = null, checking = false, draft = null, recordsFor = null;

/* ---------- transport: the same calls reach the Node server or the in-page engine ---------- */
let engine = null;
if (!serverMode) {
  let stored; try { stored = JSON.parse(localStorage.getItem(STORE)) || undefined; } catch { stored = undefined; }
  if (!isState(stored)) stored = undefined;
  engine = createEngine({ state: stored, save: () => { try { localStorage.setItem(STORE, JSON.stringify(engine.exportState())); } catch { toast('Browser storage is unavailable, so changes last until you close this tab.'); } } });
}
async function admin(action, payload) {
  let result;
  if (engine) result = await engine.admin(action, payload);
  else {
    const response = await fetch('/admin/rpc', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ action, payload }) });
    result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status });
  }
  state = result.state;
  return result;
}
async function call(method, path, { key, body } = {}) {
  const url = state.settings.basePath + path, headers = { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, started = performance.now();
  if (engine) { const result = await engine.handle({ method, url, headers, body, ip: 'browser' }); return { ...result, ms: Math.round(performance.now() - started) }; }
  const response = await fetch(url, { method, headers, body }), text = await response.text();
  let parsed = null; if (text) try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: response.status, headers: Object.fromEntries(response.headers), body: parsed, ms: Math.round(performance.now() - started) };
}

/* ---------- small helpers ---------- */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) node.addEventListener(name.slice(2), value);
    else if (name === 'value' || name === 'checked') node[name] = value;
    else node.setAttribute(name === 'className' ? 'class' : name, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
  if (tag === 'select' && props.value !== undefined) node.value = props.value;
  return node;
}
let toastTimer;
function toast(message) { clearTimeout(toastTimer); toastBox.textContent = message; toastTimer = setTimeout(() => { toastBox.textContent = ''; }, 4500); }
const attempt = (action, done) => async event => {
  event?.preventDefault?.();
  try { await action(event); if (done) toast(done); render(); }
  catch (error) { if (error.status === 401) { token = ''; sessionStorage.removeItem('lularelay-admin'); render(); } toast(error.message || 'That did not work. Try again.'); }
};
const button = (label, onclick, className = '', extra = {}) => el('button', { type: 'button', className, onclick, ...extra }, label);
const field = (label, control, hint) => el('label', {}, label, control, hint && el('small', {}, hint));
const check = (label, checked, onchange, extra = {}) => el('label', { className: 'check' }, el('input', { type: 'checkbox', checked, onchange, ...extra }), label);
const table = (headings, rows) => el('div', { className: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, headings.map(text => el('th', { scope: 'col' }, text)))), el('tbody', {}, rows)));
const cells = (...values) => el('tr', {}, values.map(value => el('td', {}, value)));
const head = (title, text, ...actions) => el('div', { className: 'head' }, el('div', {}, el('h1', {}, title), el('p', {}, text)), el('div', { className: 'row' }, actions));
const badge = method => el('span', { className: 'm ' + method }, method);
const statusText = status => el('span', { className: 's' + String(status)[0] }, String(status));
const when = value => value ? new Date(value).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' }) : 'Never';
const credit = () => el('p', { className: 'hint' }, 'Designed and built by ', el('a', { href: 'https://www.lulazel.co.za/about/', target: '_blank', rel: 'noopener' }, 'Lulamile Mkhungela'));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { toast('Copying is blocked here. Select the text and copy it.'); } }
function download(name, value) { const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' })), link = el('a', { href: url, download: name }); document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }

/* ---------- views ---------- */
function secretPanel() {
  if (!secretNotice) return null;
  const { title, secret, key } = secretNotice;
  return el('div', { className: 'secret' }, el('h2', {}, title), el('p', { className: 'hint' }, 'Copy it now. LulaRelay will not show it again.'), el('code', {}, secret),
    el('div', { className: 'row' }, button('Copy', () => copy(secret), 'primary'), key && button('Use in console', () => { consoleKey = secret; secretNotice = null; location.hash = 'console'; }), button('I have saved it', () => { secretNotice = null; render(); })));
}
async function runCheck() {
  const resource = state.resources[0], steps = [];
  checking = true; checkResult = steps; render();
  const step = (label, ok, detail) => { steps.push({ label, ok, detail }); render(); };
  let id, keyId;
  try {
    const made = await admin('createKey', { name: 'End-to-end check (temporary)', scopes: ['read', 'write'] }); keyId = made.id; const key = made.secret, path = '/' + resource.name;
    step('Issue a temporary API key', true, 'read, write');
    const run = async (operation, label, expected, method, target, body, withKey = true) => {
      if (!resource.methods[operation].enabled) { step(label, null, 'endpoint is off'); return null; }
      const result = await call(method, target, { key: withKey ? key : undefined, body: body && JSON.stringify(body) });
      step(label, result.status === expected, result.status + (result.status === expected ? '' : ' — ' + (result.body?.error?.message || 'unexpected response'))); return result;
    };
    if (resource.methods.create.auth === 'key') await run('create', 'Reject a create request without a key', 401, 'POST', path, sampleBody(resource), false);
    if (resource.fields.some(item => item.required)) await run('create', 'Reject a record with missing fields', 422, 'POST', path, {});
    const created = await run('create', 'Create a record', 201, 'POST', path, sampleBody(resource)); id = created?.status === 201 && created.body.id;
    if (id) {
      await run('get', 'Read it back', 200, 'GET', `${path}/${id}`);
      await run('update', 'Update it', 200, 'PATCH', `${path}/${id}`, sampleBody(resource));
      await run('list', 'List records', 200, 'GET', path + '?limit=1');
      const removed = await run('delete', 'Delete it', 204, 'DELETE', `${path}/${id}`);
      if (removed?.status === 204) { id = null; await run('get', 'Confirm it is gone', 404, 'GET', `${path}/${created.body.id}`); }
    }
  } catch (error) { step('Check stopped', false, error.message); }
  finally {
    if (keyId) await admin('deleteKey', { id: keyId }).catch(() => {});
    if (id) step('Sample record left behind', null, `delete ${id} yourself`);
    checking = false; await admin('state').catch(() => {}); render();
  }
}
const views = {
  overview() {
    const enabled = state.resources.reduce((sum, item) => sum + Object.values(item.methods).filter(method => method.enabled).length, 0), rows = Object.values(state.data).reduce((sum, items) => sum + items.length, 0);
    const passed = checkResult && !checking && checkResult.every(step => step.ok !== false);
    return [
      head(state.settings.name, state.settings.description || 'No description yet.', el('a', { className: 'button', href: '#console' }, 'Open console'), button(checking ? 'Checking…' : 'Run end-to-end check', runCheck, 'primary', { disabled: checking || !state.resources.length })),
      !state.settings.enabled && el('p', { className: 'error' }, 'This API is off. Every request gets a 503 until you switch it on in Settings.'),
      el('div', { className: 'stats' }, [[state.resources.length, 'Resources'], [enabled, 'Live endpoints'], [rows, 'Records'], [state.keys.filter(key => key.active).length, 'Active keys']].map(([value, label]) => el('div', {}, el('strong', {}, String(value)), el('span', {}, label)))),
      checkResult && el('section', { className: 'block' }, el('h2', {}, checking ? 'Checking…' : passed ? 'Every step passed' : 'Some steps need attention'), el('ul', { className: 'steps' }, checkResult.map(step => el('li', {}, el('span', { className: step.ok ? 'good' : step.ok === false ? 'error' : 'hint' }, step.ok ? '✓' : step.ok === false ? '✕' : '–'), step.label, el('span', { className: 'hint' }, step.detail))))),
      el('section', { className: 'block' }, el('h2', {}, 'Endpoints'), state.resources.length ? table(['Method', 'Address', 'Access'], state.resources.flatMap(resource => Object.entries(OPERATIONS).filter(([name]) => resource.methods[name].enabled).map(([name, spec]) => cells(badge(spec.method), el('code', {}, `${state.settings.basePath}/${resource.name}${spec.item ? '/{id}' : ''}`), resource.methods[name].auth === 'key' ? `API key (${spec.scope})` : 'Public')))) : el('p', { className: 'hint' }, 'No resources yet. ', el('a', { href: '#resources' }, 'Add your first one'), '.')),
    ];
  },
  resources() {
    if (draft) return resourceEditor();
    if (recordsFor && state.resources.some(item => item.name === recordsFor)) return recordsView();
    const blank = { name: '', description: '', fields: [{ name: 'name', type: 'string', required: true }], methods: Object.fromEntries(Object.entries(OPERATIONS).map(([name, op]) => [name, { enabled: true, auth: op.scope === 'read' ? 'public' : 'key' }])) };
    return [head('Resources', 'Each resource is a set of records with its own fields, endpoints and access rules.', button('Add resource', () => { draft = { resource: blank }; render(); }, 'primary')),
      state.resources.length ? table(['Name', 'Fields', 'Records', 'Endpoints on', ''], state.resources.map(resource => cells(el('strong', {}, resource.name), String(resource.fields.length), String(state.data[resource.name]?.length || 0), `${Object.values(resource.methods).filter(method => method.enabled).length} of 6`, el('div', { className: 'row' }, button('Configure', () => { draft = { original: resource.name, resource: structuredClone(resource) }; render(); }, 'small', { 'aria-label': 'Configure ' + resource.name }), button('View records', () => { recordsFor = resource.name; render(); }, 'small', { 'aria-label': 'View records in ' + resource.name }), button('Delete', attempt(async () => { if (confirm(`Delete ${resource.name} and its records?`)) await admin('deleteResource', { name: resource.name }); }), 'small danger', { 'aria-label': 'Delete ' + resource.name }))))) : el('p', { className: 'hint' }, 'Nothing here yet. Add a resource to create its endpoints.')];
  },
  keys() {
    let name = '', scopes = new Set(['read', 'write']);
    return [head('API keys', 'Give each app its own key so you can switch one off without breaking the others.'), secretPanel(),
      el('form', { className: 'form', onsubmit: attempt(async () => { const made = await admin('createKey', { name, scopes: [...scopes] }); secretNotice = { title: 'Your new API key', secret: made.secret, key: true }; }) }, field('Key name', el('input', { required: true, maxlength: 60, placeholder: 'Mobile app', oninput: event => { name = event.target.value; } })),
        el('fieldset', {}, el('legend', {}, 'Permissions'), el('div', { className: 'row' }, ['read', 'write'].map(scope => check(scope === 'read' ? 'Read records' : 'Create, change and delete', true, event => event.target.checked ? scopes.add(scope) : scopes.delete(scope))))), el('div', {}, el('button', { className: 'primary' }, 'Create key'))),
      el('section', { className: 'block' }, el('h2', {}, 'Your keys'), state.keys.length ? table(['Name', 'Starts with', 'Permissions', 'Last used', 'Status', ''], state.keys.map(key => cells(key.name, el('code', {}, key.prefix + '…'), key.scopes.join(', '), when(key.lastUsedAt), key.active ? 'Active' : 'Revoked', key.active ? button('Revoke', attempt(() => admin('revokeKey', { id: key.id }), 'Key revoked.'), 'small danger', { 'aria-label': 'Revoke ' + key.name }) : button('Delete', attempt(() => admin('deleteKey', { id: key.id })), 'small', { 'aria-label': 'Delete ' + key.name })))) : el('p', { className: 'hint' }, 'No keys yet. Create one to call protected endpoints.'))];
  },
  webhooks() {
    let url = ''; const events = new Set(['*']), names = ['*', ...state.resources.flatMap(item => ['created', 'updated', 'deleted'].map(action => `${item.name}.${action}`))];
    return [head('Webhooks', 'Tell another service when a record is created, updated or deleted.'), secretPanel(),
      !state.webhookDelivery && el('p', { className: 'hint' }, 'This browser demo records each event but does not send it. Run the LulaRelay server to deliver webhooks for real.'),
      el('form', { className: 'form', onsubmit: attempt(async () => { const made = await admin('createWebhook', { url, events: [...events] }); secretNotice = { title: 'Signing secret for this webhook', secret: made.secret }; }) }, field('Send events to', el('input', { type: 'url', required: true, placeholder: 'https://example.com/hooks', oninput: event => { url = event.target.value; } })),
        el('fieldset', {}, el('legend', {}, 'Events'), el('div', { className: 'row' }, names.map(name => check(name === '*' ? 'Everything' : name, name === '*', event => event.target.checked ? events.add(name) : events.delete(name))))), el('div', {}, el('button', { className: 'primary' }, 'Add webhook'))),
      el('section', { className: 'block' }, el('h2', {}, 'Your webhooks'), state.webhooks.length ? table(['Address', 'Events', 'Status', ''], state.webhooks.map(hook => cells(el('code', {}, hook.url), hook.events.map(event => event === '*' ? 'Everything' : event).join(', '), hook.active ? 'On' : 'Off', el('div', { className: 'row' }, button('Send test', attempt(async () => { const { delivery } = await admin('testWebhook', { id: hook.id }); toast('Test result: ' + delivery.status); }), 'small'), button(hook.active ? 'Turn off' : 'Turn on', attempt(() => admin('toggleWebhook', { id: hook.id })), 'small'), button('Delete', attempt(() => admin('deleteWebhook', { id: hook.id })), 'small danger'))))) : el('p', { className: 'hint' }, 'No webhooks yet.')),
      state.deliveries.length > 0 && el('section', { className: 'block' }, el('h2', {}, 'Recent deliveries'), table(['Time', 'Event', 'Address', 'Result'], state.deliveries.slice(0, 20).map(item => cells(when(item.at), item.event, el('code', {}, item.url), String(item.status)))))];
  },
  console() {
    consoleDraft ||= { method: 'GET', path: state.resources[0] ? '/' + state.resources[0].name : '/health', body: '' };
    const d = consoleDraft, hasBody = ['POST', 'PUT', 'PATCH'].includes(d.method), base = serverMode ? location.origin : 'http://localhost:8787';
    const target = state.resources.find(item => item.name === d.path.split(/[/?]/)[1]);
    const quote = text => "'" + text.replaceAll("'", "'\\''") + "'";
    const curl = () => ['curl -i', d.method === 'GET' ? '' : '-X ' + d.method, quote(base + state.settings.basePath + d.path), consoleKey ? "-H 'Authorization: Bearer YOUR_KEY'" : '', hasBody ? "-H 'Content-Type: application/json' -d " + quote(d.body) : ''].filter(Boolean).join(' ');
    const send = attempt(async () => { if (!d.path.startsWith('/')) d.path = '/' + d.path; consoleResult = await call(d.method, d.path, { key: consoleKey, body: hasBody ? d.body : undefined }); await admin('state'); });
    return [head('Console', serverMode ? 'Requests go over HTTP to this server.' : 'Requests run through the real API engine inside this page. Records are kept in this browser.'),
      el('div', { className: 'split' }, el('form', { className: 'form', onsubmit: send },
        el('div', { className: 'pair' }, field('Method', el('select', { value: d.method, onchange: event => { d.method = event.target.value; if (['POST', 'PUT', 'PATCH'].includes(d.method) && !d.body && target) d.body = JSON.stringify(sampleBody(target), null, 2); render(); } }, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map(method => el('option', {}, method)))), field('Address after ' + state.settings.basePath, el('input', { value: d.path, list: 'paths', spellcheck: 'false', oninput: event => { d.path = event.target.value; } }))),
        el('datalist', { id: 'paths' }, ['/health', '/openapi.json', ...state.resources.flatMap(item => ['/' + item.name, ...(state.data[item.name] || []).slice(0, 3).map(row => `/${item.name}/${row.id}`)])].map(value => el('option', { value }))),
        field('API key', el('input', { type: 'password', autocomplete: 'off', value: consoleKey, placeholder: 'Only needed for protected endpoints', oninput: event => { consoleKey = event.target.value.trim(); } }), 'Kept in memory only.'),
        hasBody && field('JSON body', el('textarea', { className: 'code', rows: 11, spellcheck: 'false', value: d.body, oninput: event => { d.body = event.target.value; } })),
        el('div', { className: 'row' }, el('button', { className: 'primary' }, 'Send request'), hasBody && button('Fill sample body', () => { const resource = state.resources.find(item => item.name === d.path.split(/[/?]/)[1]); if (!resource) return toast('Choose a resource address first.'); d.body = JSON.stringify(sampleBody(resource), null, 2); render(); }), button('Copy as cURL', () => copy(curl())))),
      el('section', { 'aria-label': 'Response' }, consoleResult ? el('div', { className: 'form' }, el('div', { className: 'row' }, el('h2', {}, 'Response'), statusText(consoleResult.status), el('span', { className: 'hint' }, consoleResult.ms + ' ms')), el('pre', { tabindex: 0 }, consoleResult.body === null ? 'No content' : JSON.stringify(consoleResult.body, null, 2)), el('details', {}, el('summary', {}, 'Response headers'), el('pre', { tabindex: 0 }, Object.entries(consoleResult.headers).map(([name, value]) => `${name}: ${value}`).join('\n')))) : el('p', { className: 'hint' }, 'Send a request to see the status, body and headers here.')))];
  },
  logs() {
    return [head('Request log', 'The latest 300 requests, newest first. Keys and request bodies are never stored here.', button('Refresh', attempt(() => admin('state'))), button('Clear log', attempt(() => admin('clearLogs')))),
      state.logs.length ? table(['Time', 'Method', 'Address', 'Status', 'Took', 'Key'], state.logs.slice(0, 100).map(log => cells(new Date(log.at).toLocaleTimeString('en-ZA'), badge(log.method), el('code', {}, log.path), statusText(log.status), log.ms + ' ms', log.key || '—'))) : el('p', { className: 'hint' }, 'No requests yet. ', el('a', { href: '#console' }, 'Send one from the console'), '.')];
  },
  settings() {
    const s = structuredClone(state.settings), text = (name, extra) => el('input', { value: s[name], oninput: event => { s[name] = event.target.value; }, ...extra }), number = (target, name, min, max) => el('input', { type: 'number', min, max, required: true, value: target[name], oninput: event => { target[name] = event.target.value; } });
    const exportName = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'api';
    return [head('Settings', 'These apply to every endpoint as soon as you save.'),
      el('form', { className: 'form', onsubmit: attempt(async () => { await admin('saveSettings', s); }, 'Settings saved.') },
        check('API is on', s.enabled, event => { s.enabled = event.target.checked; }),
        el('div', { className: 'pair' }, field('API name', text('name', { required: true, maxlength: 80 })), field('Version', text('version', { maxlength: 20 }))), field('Description', text('description', { maxlength: 300 })),
        field('Base path', text('basePath', { required: true }), 'Every endpoint starts with this, for example /v1.'),
        field('Websites allowed to call this API', el('textarea', { rows: 3, value: s.corsOrigins.join('\n'), oninput: event => { s.corsOrigins = event.target.value.split('\n'); } }), 'One per line. * allows any website; leave empty to allow none.'),
        check('Limit how often each caller can make requests', s.rateLimit.enabled, event => { s.rateLimit.enabled = event.target.checked; }),
        el('div', { className: 'pair' }, field('Requests allowed', number(s.rateLimit, 'limit', 1, 100000)), field('Per how many seconds', number(s.rateLimit, 'windowSeconds', 1, 86400))),
        el('div', { className: 'pair' }, field('Default page size', number(s, 'defaultPageSize', 1, 500)), field('Maximum page size', number(s, 'maxPageSize', 1, 500)), field('Added delay (ms)', number(s, 'latencyMs', 0, 10000), 'Use this to test slow connections.')),
        el('div', {}, el('button', { className: 'primary' }, 'Save settings'))),
      el('section', { className: 'block' }, el('h2', {}, 'Take it with you'), el('p', { className: 'hint' }, 'The configuration file includes your settings, resources and records. Keys and webhooks are left out.'), el('div', { className: 'row' }, button('Download configuration', () => download(exportName + '.lularelay.json', { format: 1, settings: state.settings, resources: state.resources, data: state.data })), button('Download OpenAPI file', () => download(exportName + '.openapi.json', openApi(state, serverMode ? location.origin : 'http://localhost:8787'))),
        el('label', { className: 'button' }, 'Import configuration', el('input', { type: 'file', accept: '.json,application/json', onchange: attempt(async event => { const file = event.target.files[0]; if (!file) return; let config; try { config = JSON.parse(await file.text()); } catch { throw new Error('That file is not valid JSON.'); } if (confirm('Replace the current settings, resources and records?')) { await admin('importConfig', { config }); consoleDraft = consoleResult = checkResult = null; toast('Configuration imported.'); } }) })))),
      el('section', { className: 'block' }, el('h2', {}, 'Start over'), el('div', { className: 'row' }, el('p', { className: 'hint' }, 'Restores the sample shop and deletes your resources, records, keys and webhooks.'), button('Reset everything', attempt(async () => { if (!confirm('Reset everything? This cannot be undone.')) return; await admin('reset'); consoleDraft = consoleResult = checkResult = secretNotice = null; consoleKey = ''; toast('Everything was reset.'); }), 'danger')))];
  },
};
function recordsView() {
  const resource = state.resources.find(item => item.name === recordsFor), rows = state.data[resource.name] || [];
  return [head('Records in ' + resource.name, plural(rows.length, 'record'), button('Back to resources', () => { recordsFor = null; render(); }), button('Add a record', () => { consoleDraft = { method: 'POST', path: '/' + resource.name, body: JSON.stringify(sampleBody(resource), null, 2) }; consoleResult = null; location.hash = 'console'; }, 'primary')),
    rows.length ? table(['id', ...resource.fields.map(item => item.name), ''], rows.slice(0, 200).map(row => cells(el('code', {}, row.id), ...resource.fields.map(item => row[item.name] === undefined || row[item.name] === null ? '—' : String(row[item.name])), button('Edit in console', () => { const body = Object.fromEntries(resource.fields.filter(item => row[item.name] !== undefined).map(item => [item.name, row[item.name]])); consoleDraft = { method: 'PATCH', path: `/${resource.name}/${row.id}`, body: JSON.stringify(body, null, 2) }; consoleResult = null; location.hash = 'console'; }, 'small', { 'aria-label': 'Edit ' + row.id + ' in console' })))) : el('p', { className: 'hint' }, 'No records yet.')];
}
function resourceEditor() {
  const { resource, original } = draft, label = (item, text) => `${text} for ${item.name || 'new field'}`;
  const bound = (item, name) => el('input', { type: 'number', step: 'any', 'aria-label': label(item, name === 'min' ? 'Minimum' : 'Maximum'), value: item[name] ?? '', disabled: !['string', 'number', 'integer'].includes(item.type), oninput: event => { item[name] = event.target.value; } });
  return [head(original ? 'Configure ' + original : 'Add a resource', 'Saving updates the endpoints straight away.'),
    el('form', { className: 'editor', onsubmit: attempt(async () => {
      if (original) { const dropped = state.resources.find(item => item.name === original).fields.map(item => item.name).filter(name => !resource.fields.some(item => item.name === name)); if (dropped.length && state.data[original]?.length && !confirm(`Remove ${dropped.join(', ')} from every ${original} record?`)) return; }
      await admin('saveResource', { original, resource }); draft = null; toast('Resource saved.');
    }) },
      el('div', { className: 'form' }, el('div', { className: 'pair' }, field('Name', el('input', { value: resource.name, required: true, placeholder: 'customers', oninput: event => { resource.name = event.target.value; } }), 'Used in the address: ' + state.settings.basePath + '/' + (resource.name || 'customers')), field('Description', el('input', { value: resource.description, oninput: event => { resource.description = event.target.value; } })))),
      el('section', { className: 'block' }, el('div', { className: 'row between' }, el('h2', {}, 'Fields'), button('Add field', () => { resource.fields.push({ name: '', type: 'string' }); render(); }, 'small')),
        table(['Name', 'Type', 'Min', 'Max', 'Allowed values', 'Required', 'Unique', ''], resource.fields.map((item, index) => cells(el('input', { className: 'wide', required: true, 'aria-label': 'Field name', value: item.name, oninput: event => { item.name = event.target.value; } }), el('select', { 'aria-label': label(item, 'Type'), value: item.type, onchange: event => { item.type = event.target.value; delete item.min; delete item.max; render(); } }, FIELD_TYPES.map(type => el('option', {}, type))), bound(item, 'min'), bound(item, 'max'),
          el('input', { className: 'wide', 'aria-label': label(item, 'Allowed values'), disabled: item.type !== 'enum', placeholder: item.type === 'enum' ? 'new, paid, sent' : '', value: item.type === 'enum' ? (item.values || []).join(', ') : '', oninput: event => { item.values = event.target.value.split(','); } }), el('input', { type: 'checkbox', 'aria-label': label(item, 'Required'), checked: item.required, onchange: event => { item.required = event.target.checked; } }), el('input', { type: 'checkbox', 'aria-label': label(item, 'Unique'), checked: item.unique, onchange: event => { item.unique = event.target.checked; } }), button('Remove', () => { resource.fields.splice(index, 1); render(); }, 'small danger', { 'aria-label': 'Remove ' + (item.name || 'new field'), disabled: resource.fields.length === 1 })))), el('p', { className: 'hint' }, 'Min and max set the length for text and the value for numbers.')),
      el('section', { className: 'block' }, el('h2', {}, 'Endpoints'), table(['Endpoint', 'On', 'Who can use it'], Object.entries(OPERATIONS).map(([name, spec]) => { const method = resource.methods[name]; return cells(el('span', {}, badge(spec.method), ' ', name), el('input', { type: 'checkbox', 'aria-label': 'Turn on ' + name, checked: method.enabled, onchange: event => { method.enabled = event.target.checked; } }), el('select', { 'aria-label': 'Access for ' + name, value: method.auth, onchange: event => { method.auth = event.target.value; } }, el('option', { value: 'public' }, 'Anyone'), el('option', { value: 'key' }, `API key with ${spec.scope} access`))); }))),
      el('div', { className: 'row' }, el('button', { className: 'primary' }, 'Save resource'), button('Cancel', () => { draft = null; render(); })))];
}

/* ---------- shell ---------- */
const TABS = [['overview', 'Overview'], ['resources', 'Resources'], ['keys', 'API keys'], ['webhooks', 'Webhooks'], ['console', 'Console'], ['logs', 'Request log'], ['settings', 'Settings']];
function render() {
  if (!state) return login();
  const requested = location.hash.slice(1), tab = Object.hasOwn(views, requested) ? requested : 'overview';
  app.replaceChildren(el('div', { className: 'shell' }, el('aside', { className: 'side' }, el('div', { className: 'brand' }, 'Lula', el('b', {}, 'Relay')),
    el('nav', { 'aria-label': 'LulaRelay' }, TABS.map(([id, label]) => el('a', { href: '#' + id, 'aria-current': id === tab ? 'page' : undefined }, label))),
    el('div', { className: 'mode' }, serverMode ? 'Connected to the server' : 'Browser demo. Saved on this device only.', serverMode ? button('Sign out', () => { token = ''; state = null; sessionStorage.removeItem('lularelay-admin'); render(); }, 'small') : el('a', { href: '../../project/lularelay/' }, 'About this project'), credit())), el('main', {}, views[tab]())));
}
function login() {
  let value = '';
  app.replaceChildren(el('form', { className: 'login', onsubmit: async event => { event.preventDefault(); token = value.trim(); try { await admin('state'); sessionStorage.setItem('lularelay-admin', token); render(); } catch (error) { token = ''; toast(error.status === 401 ? 'That admin token is not correct.' : 'The server could not be reached.'); } } }, el('h1', {}, 'Sign in to LulaRelay'), field('Admin token', el('input', { type: 'password', required: true, autocomplete: 'current-password', oninput: event => { value = event.target.value; } }), 'The server prints where to find it when it starts.'), el('button', { className: 'primary' }, 'Sign in'), credit()));
}
window.addEventListener('hashchange', () => { draft = null; if (location.hash !== '#resources') recordsFor = null; if (!['#keys', '#webhooks'].includes(location.hash)) secretNotice = null; if (state) { render(); scrollTo(0, 0); } });
if (engine) await admin('state'); else if (token) await admin('state').catch(() => { token = ''; });
render();
