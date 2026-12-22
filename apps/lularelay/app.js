import { blackoutTest, twoTills, SIGNALS, ORDERS } from './lab.js';
import { createEngine, isState, upgradeState, OPERATIONS, FIELD_TYPES, sampleBody, openApi } from './engine.js';

const serverMode = document.querySelector('meta[name="relay-mode"]').content === 'server';
const STORE = 'lularelay-state-1';
const app = document.getElementById('app'), toastBox = document.getElementById('toast');
let state, token = serverMode ? sessionStorage.getItem('lularelay-admin') || '' : '', secretNotice = null, consoleKey = '', consoleDraft = null, consoleResult = null, checkResult = null, checking = false, draft = null, recordsFor = null, historyFor = null;

/* ---------- transport: the same calls reach the Node server or the in-page engine ---------- */
let engine = null;
if (!serverMode) {
  let stored; try { stored = JSON.parse(localStorage.getItem(STORE)) || undefined; } catch { stored = undefined; }
  stored = upgradeState(stored);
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
async function call(method, path, { key, body, idempotency } = {}) {
  const url = state.settings.basePath + path, headers = { ...(key ? { Authorization: 'Bearer ' + key } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(idempotency ? { 'Idempotency-Key': idempotency } : {}) }, started = performance.now();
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

/* ---------- live demos ---------- */
const rand = value => 'R' + Math.round(value).toLocaleString('en-ZA').replace(/\u00a0/g, ' ');
const lab = { signal: 'outage', run: 0, result: null, running: false }, CELL = { none: 'Not placed yet', waiting: 'Waiting to send', saved: 'Saved once', double: 'Saved more than once', lost: 'Lost' };
function paintLab() {
  const result = lab.result;
  for (const side of ['plain', 'relay']) {
    const cells = result?.[side].cells || Array(ORDERS).fill('none'), count = state => cells.filter(cell => cell === state).length, root = document.getElementById('lab-' + side);
    if (!root) return;
    [...root.querySelectorAll('.cell')].forEach((cell, index) => { if (cell.dataset.state !== cells[index]) { cell.dataset.state = cells[index]; cell.title = `Order ${index + 1}: ${CELL[cells[index]]}`; } });
    const wrong = count('lost') + count('double');
    root.querySelector('.verdict').textContent = !result ? 'Ready' : !result.done ? `${count('saved') + count('double')} of ${ORDERS} reached the shop` : wrong ? [count('lost') && plural(count('lost'), 'order') + ' lost', count('double') && plural(count('double'), 'order') + ' recorded twice'].filter(Boolean).join(', ') : `All ${ORDERS} orders arrived once`;
    root.querySelector('.verdict').className = 'verdict ' + (result?.done ? wrong ? 'bad' : 'good' : '');
    root.querySelector('.money').textContent = !result ? ' ' : result.done ? (result[side].total === result.expected ? `Takings match: ${rand(result.expected)}` : `Takings show ${rand(result[side].total)}, should be ${rand(result.expected)}`) : side === 'relay' && result.relay.pending ? plural(result.relay.pending, 'change') + ' safe on the device' : ' ';
  }
  const signal = document.getElementById('lab-signal');
  signal.textContent = !result ? '' : result.done ? 'Finished' : result.down ? 'No signal' : lab.signal === 'good' ? 'Signal good' : 'Signal patchy'; signal.className = 'signal' + (result?.down ? ' down' : '');
}
async function startLab() {
  const run = ++lab.run; lab.running = true; lab.result = null; render();
  await blackoutTest({ signal: lab.signal, speed: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1, cancelled: () => lab.run !== run, onProgress: result => { if (lab.run === run) { lab.result = result; paintLab(); } } });
  if (lab.run === run) { lab.running = false; if (tabNow() === 'lab') { document.getElementById('lab-start')?.replaceChildren('Run it again'); paintLab(); } }
}
let tills = null, tillsBusy = false;
function openTills() { tills = twoTills(() => { if (tabNow() === 'tills') paintTills(); }); }
const tillAction = action => async () => { if (tillsBusy) return; tillsBusy = true; try { await action(); } finally { tillsBusy = false; paintTills(); } };
const money = value => 'R' + Number(value).toFixed(2);
function tillPanel(till) {
  const products = till.relay.list('products'), issue = till.relay.issues[0], pending = till.relay.pending;
  return el('section', { className: 'till' + (till.online ? '' : ' offline'), 'aria-label': till.name },
    el('div', { className: 'row between' }, el('h2', {}, till.name), button(till.online ? 'Turn signal off' : 'Turn signal on', tillAction(() => tills.signal(till, !till.online)), 'small', { 'data-focus': till.name + '-signal' })),
    el('p', { className: 'hint' }, till.online ? 'Connected' : pending ? `No signal. ${plural(pending, 'change')} saved here` : 'No signal. Keep selling'),
    issue && el('div', { className: 'clash' }, issue.conflict ? [el('strong', {}, `Both tills changed the ${till.relay.get('products', issue.change.id)?.name || 'same'} price`), el('div', { className: 'row' }, issue.details.map(item => [button('Use ' + money(item.yours), tillAction(() => tills.resolve(till, issue.id, 'mine')), 'small primary'), button('Keep ' + money(item.current), tillAction(() => tills.resolve(till, issue.id, 'theirs')), 'small')]))] : [el('strong', {}, issue.change.body?.stock ? 'The other till sold the last one' : issue.message), el('div', { className: 'row' }, button('Remove this change', tillAction(() => tills.resolve(till, issue.id, 'theirs')), 'small'))]),
    products.map(product => el('div', { className: 'product' }, el('div', {}, el('strong', {}, product.name), el('span', { className: 'hint' }, `${product.stock} left`)),
      el('div', { className: 'row' }, el('span', { className: 'price' }, money(product.price)), button('+R1', tillAction(() => tills.price(till, product.id, Number((product.price + 1).toFixed(2)))), 'small', { 'aria-label': `Raise ${product.name} by R1 on ${till.name}`, 'data-focus': till.name + product.id + 'up' }), button('Sell one', tillAction(() => tills.sell(till, product.id)), 'small primary', { 'aria-label': `Sell one ${product.name} on ${till.name}`, disabled: product.stock < 1, 'data-focus': till.name + product.id + 'sell' })))));
}
function paintTills() {
  const root = document.getElementById('tills'); if (!root) return;
  const focus = document.activeElement?.dataset?.focus, shop = tills.shop();
  root.replaceChildren(tillPanel(tills.tills[0]), el('section', { className: 'till shop', 'aria-label': 'Shop records' }, el('h2', {}, 'Shop records'), el('p', { className: 'hint' }, `${plural(shop.orders.length, 'sale')}, ${money(shop.orders.reduce((sum, row) => sum + row.total, 0))}`), shop.products.map(product => el('div', { className: 'product' }, el('div', {}, el('strong', {}, product.name), el('span', { className: 'hint' }, `${product.stock} left`)), el('span', { className: 'price' }, money(product.price))))), tillPanel(tills.tills[1]));
  if (focus) root.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus();
}
async function showMe() {
  tills.stop(); openTills(); await tills.ready; paintTills();
  const [a, b] = tills.tills, steps = [() => tills.signal(a, false), () => tills.signal(b, false), () => tills.sell(a, 'prd_bread'), () => tills.sell(a, 'prd_bread'), () => tills.sell(b, 'prd_bread'), () => tills.price(a, 'prd_bread', 19.5), () => tills.price(b, 'prd_bread', 20.5), () => tills.price(b, 'prd_milk', 22.99), () => tills.signal(a, true), () => tills.signal(b, true)];
  const mine = tills;
  for (const step of steps) { await new Promise(resolve => setTimeout(resolve, 650)); if (tills !== mine || tabNow() !== 'tills') return; await step(); }
}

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
    if (resource.methods.create.enabled) {
        const once = 'check-' + Math.random().toString(36).slice(2) + Date.now(), body = JSON.stringify(sampleBody(resource)), first = await call('POST', path, { key, body, idempotency: once }), second = await call('POST', path, { key, body, idempotency: once });
        const same = first.status === 201 && first.body.id === second.body?.id;
        step('Send the same order twice, save it once', same, same ? 'one record' : 'saved twice');
        if (first.status === 201 && resource.methods.delete.enabled) await call('DELETE', `${path}/${first.body.id}`, { key });
      }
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
  lab() {
    const side = (id, title, text) => el('section', { className: 'side-by', id: 'lab-' + id }, el('h2', {}, title), el('p', { className: 'hint' }, text), el('div', { className: 'cells', role: 'img', 'aria-label': title + ': one square for each order' }, Array.from({ length: ORDERS }, () => el('span', { className: 'cell', 'data-state': 'none' }))), el('p', { className: 'verdict' }), el('p', { className: 'money hint' }));
    queueMicrotask(paintLab);
    return [el('div', { className: 'lead' }, el('h1', {}, 'The signal drops. The sale doesn’t.'), el('p', {}, `When a connection fails mid-sale, many apps lose the order or record it twice. Send ${ORDERS} orders through the same bad signal and compare.`)),
      el('div', { className: 'row labbar' }, el('fieldset', { className: 'choice' }, el('legend', { className: 'sr' }, 'Connection'), Object.entries(SIGNALS).map(([id, { label }]) => el('label', {}, el('input', { type: 'radio', name: 'signal', checked: lab.signal === id, onchange: () => { lab.signal = id; startLab(); } }), el('span', {}, label)))), el('button', { type: 'button', id: 'lab-start', className: 'primary', onclick: startLab }, lab.running ? 'Start again' : lab.result ? 'Run it again' : 'Run the test'), el('span', { id: 'lab-signal', className: 'signal' })),
      el('div', { className: 'split' }, side('plain', 'Ordinary app', 'Tries three times, then shows an error.'), side('relay', 'With LulaRelay', 'Saves on the device, then sends until confirmed.')),
      el('ul', { className: 'key' }, ['saved', 'waiting', 'double', 'lost'].map(state => el('li', {}, el('span', { className: 'cell', 'data-state': state }), CELL[state]))),
      el('section', { className: 'block' }, el('h2', {}, 'Is this a fair test?'), el('p', { className: 'hint measure' }, 'The network is simulated. Everything else is the real LulaRelay code. Both sides use the same server and get the same failures: some requests never arrive, and some are saved but the reply gets lost. That lost reply is what makes an ordinary app send an order twice. An app that already adds its own order references would avoid the doubles.')),
      el('div', { className: 'row' }, el('a', { className: 'button', href: '#tills' }, 'See two tills work offline'), el('a', { className: 'button', href: '#connect' }, 'Add it to an app'))];
  },
  tills() {
    if (!tills) openTills();
    queueMicrotask(paintTills);
    return [head('Two tills, no signal', 'Turn the signal off, sell on both tills, then reconnect. Sales add up, different edits combine, and you only choose when both changed the same price.', button('Show me', showMe, 'primary'), button('Start over', () => { tills.stop(); openTills(); render(); })), el('div', { id: 'tills' })];
  },
  connect() {
    const url = (serverMode ? location.origin : 'http://localhost:8787') + state.settings.basePath, resource = state.resources[0], number = resource?.fields.find(item => ['number', 'integer'].includes(item.type) && item.name === 'stock') || resource?.fields.find(item => ['number', 'integer'].includes(item.type));
    const name = resource?.name || 'orders', body = resource ? sampleBody(resource) : { customer: 'Zola' };
    const code = `import { createRelay } from '${url.replace(state.settings.basePath, '')}/client.js';

const relay = createRelay({ url: '${url}', key: 'YOUR_KEY' });

// Saved on the device straight away, even with no signal
const item = relay.create('${name}', ${JSON.stringify(body, null, 2)});
${number ? `
// Counts from different devices add up
relay.add('${name}', item.id, '${number.name}', 1);
` : ''}
relay.list('${name}');   // works offline
relay.pending;            // changes still to send
relay.issues;             // changes that need a person to decide
relay.subscribe(render);  // your function, called when anything changes`;
    const row = (title, text) => el('div', {}, el('h3', {}, title), el('p', { className: 'hint' }, text));
    return [head('Add it to an app', serverMode ? 'Load one file. It works in any modern browser app and has no dependencies.' : 'This needs the LulaRelay server running. The code below uses its default address.', button('Copy code', () => copy(code), 'primary')), el('pre', { tabindex: 0, className: 'code-sample' }, code),
      el('section', { className: 'block' }, el('h2', {}, 'What it takes care of'), el('div', { className: 'facts' }, row('Nothing is saved twice', 'Each change has its own key. The server remembers it for up to 30 days, so a repeat is recognised and ignored.'), row('Nothing is lost in a drop', 'Changes stay on the device until the server confirms they are saved to disk.'), row('Edits are combined', 'Changes to different fields merge. If two people change the same field, someone gets to choose.'), row('Less data', 'After the first sync, devices download only the records that changed.'))),
      el('section', { className: 'block' }, el('h2', {}, 'Good to know'), el('p', { className: 'hint measure' }, 'The app’s own page must already be on the device to open without a signal, for example as an installed web app. The key is visible to people using the app, so give each app its own key and revoke it if a device goes missing. Clearing browser data removes changes that have not been sent.'))];
  },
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
      state.deliveries.length > 0 && el('section', { className: 'block' }, el('h2', {}, 'Recent deliveries'), el('p', { className: 'hint' }, 'A failed delivery is tried six more times over about nine hours.'), table(['Time', 'Event', 'Address', 'Result', ''], state.deliveries.slice(0, 20).map(item => cells(when(item.at), item.event, el('code', {}, item.url), String(item.status), /^(retrying|failed)/.test(item.status) && button('Send now', attempt(async () => { const { delivery } = await admin('retryDelivery', { id: item.id }); toast('Result: ' + delivery.status); }), 'small', { 'aria-label': 'Send ' + item.event + ' now' })))))];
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
async function openHistory(resource, id) { const { history } = await admin('recordHistory', { resource, id }); historyFor = { resource, id, history }; }
function historyView() {
  const { resource, id, history } = historyFor, live = (state.data[resource] || []).find(row => row.id === id), LABEL = { earlier: 'Earlier version', created: 'Created', updated: 'Changed', deleted: 'Deleted', restored: 'Restored' };
  return [head('History', `${resource} / ${id}. The last 20 versions are kept.`, button('Back to records', () => { historyFor = null; render(); })),
    history.length ? table(['Version', 'When', 'What happened', 'Changed by', ''], history.map(entry => cells(String(entry.version), when(entry.at), el('span', {}, LABEL[entry.action], entry.fields.length > 0 && entry.action === 'updated' ? ': ' + entry.fields.map(field => `${field} ${entry.data[field] ?? 'cleared'}`).join(', ') : ''), entry.by || (entry.client ? 'A device' : '—'), entry.version === live?._version ? el('span', { className: 'hint' }, 'Current') : entry.action !== 'deleted' && button('Restore', attempt(async () => { await admin('restoreRecord', { resource, id, version: entry.version }); await openHistory(resource, id); }, 'Record restored.'), 'small', { 'aria-label': 'Restore version ' + entry.version })))) : el('p', { className: 'hint' }, 'This record has not changed since it was added.')];
}
function recordsView() {
  if (historyFor) return historyView();
  const resource = state.resources.find(item => item.name === recordsFor), rows = state.data[resource.name] || [];
  return [head('Records in ' + resource.name, plural(rows.length, 'record'), button('Back to resources', () => { recordsFor = historyFor = null; render(); }), button('Add a record', () => { consoleDraft = { method: 'POST', path: '/' + resource.name, body: JSON.stringify(sampleBody(resource), null, 2) }; consoleResult = null; location.hash = 'console'; }, 'primary')),
    rows.length ? table(['id', ...resource.fields.map(item => item.name), ''], rows.slice(0, 200).map(row => cells(el('code', {}, row.id), ...resource.fields.map(item => row[item.name] === undefined || row[item.name] === null ? '—' : String(row[item.name])), el('div', { className: 'row' }, button('Edit in console', () => { const body = Object.fromEntries(resource.fields.filter(item => row[item.name] !== undefined).map(item => [item.name, row[item.name]])); consoleDraft = { method: 'PATCH', path: `/${resource.name}/${row.id}`, body: JSON.stringify(body, null, 2) }; consoleResult = null; location.hash = 'console'; }, 'small', { 'aria-label': 'Edit ' + row.id + ' in console' }), button('History', attempt(() => openHistory(resource.name, row.id)), 'small', { 'aria-label': 'History of ' + row.id }))))) : el('p', { className: 'hint' }, 'No records yet.'),
    state.deleted.some(item => item.resource === resource.name) && el('section', { className: 'block' }, el('h2', {}, 'Recently deleted'), table(['id', 'Deleted', ''], state.deleted.filter(item => item.resource === resource.name).map(item => cells(el('code', {}, item.id), when(item.at), el('div', { className: 'row' }, button('View and restore', attempt(() => openHistory(item.resource, item.id)), 'small', { 'aria-label': 'View and restore ' + item.id }), button('Erase for good', attempt(async () => { if (confirm('Erase this record and its history? This cannot be undone.')) await admin('eraseRecord', item); }), 'small danger', { 'aria-label': 'Erase ' + item.id }))))))];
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
const HOME = serverMode ? 'overview' : 'lab', DEMOS = [['lab', 'Signal test'], ['tills', 'Two tills']];
const tabNow = () => { const requested = location.hash.slice(1); return Object.hasOwn(views, requested) ? requested : HOME; };
const TABS = [['overview', 'Overview'], ['resources', 'Resources'], ['keys', 'API keys'], ['webhooks', 'Webhooks'], ['console', 'Console'], ['logs', 'Request log'], ['connect', 'Add to an app'], ['settings', 'Settings']];
function render() {
  if (!state) return login();
  const tab = tabNow(), link = ([id, label]) => el('a', { href: '#' + id, 'aria-current': id === tab ? 'page' : undefined }, label);
  document.title = (tab === HOME && !serverMode ? 'APIs that survive a bad signal' : [...DEMOS, ...TABS].find(([id]) => id === tab)[1]) + ' | LulaRelay';
  app.replaceChildren(el('div', { className: 'shell' }, el('aside', { className: 'side' }, el('div', { className: 'brand' }, 'Lula', el('b', {}, 'Relay')),
    el('nav', { 'aria-label': 'LulaRelay' }, el('strong', {}, 'See it work'), DEMOS.map(link), el('strong', {}, 'Your API'), TABS.map(link)),
    el('div', { className: 'mode' }, serverMode ? 'Connected to the server' : 'Browser demo. Saved on this device only.', serverMode ? button('Sign out', () => { token = ''; state = null; sessionStorage.removeItem('lularelay-admin'); render(); }, 'small') : el('a', { href: '../../project/lularelay/' }, 'About this project'), credit())), el('main', {}, views[tab]())));
}
function login() {
  let value = '';
  app.replaceChildren(el('form', { className: 'login', onsubmit: async event => { event.preventDefault(); token = value.trim(); try { await admin('state'); sessionStorage.setItem('lularelay-admin', token); render(); } catch (error) { token = ''; toast(error.status === 401 ? 'That admin token is not correct.' : 'The server could not be reached.'); } } }, el('h1', {}, 'Sign in to LulaRelay'), field('Admin token', el('input', { type: 'password', required: true, autocomplete: 'current-password', oninput: event => { value = event.target.value; } }), 'The server prints where to find it when it starts.'), el('button', { className: 'primary' }, 'Sign in'), credit()));
}
window.addEventListener('hashchange', () => { draft = null; if (location.hash !== '#resources') recordsFor = historyFor = null; if (!['#keys', '#webhooks'].includes(location.hash)) secretNotice = null; if (state) { render(); scrollTo(0, 0); } });
if (engine) await admin('state'); else if (token) await admin('state').catch(() => { token = ''; });
render();
if (state && tabNow() === 'lab') void startLab();
