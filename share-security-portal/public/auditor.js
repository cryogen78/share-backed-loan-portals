(() => {
'use strict';
const app = document.getElementById('app'), topActions = document.getElementById('topActions');
let me = null, overview = null;

// ---------- helpers ----------
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
  }
  for (const c of kids) n.append(c);
  return n;
}
async function api(url, opts = {}) {
  const r = await fetch(url, { credentials: 'same-origin', ...opts, headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  let data = {}; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(data.error || `Request failed (${r.status})`); e.status = r.status; throw e; }
  return data;
}
const fmtAmt = v => v == null ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const fmtInt = v => v == null ? '' : Number(v).toLocaleString('en-IN');
const fmtDate = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
// DB date-times arrive as ISO strings; read the wall-clock parts literally (no time-zone shifting).
const fmtDT = v => { const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}:${m[6]}` : ''; };
const fmtAc = s => { s = String(s || ''); return s.length === 32 ? `${s.slice(0, 8).trim()} / ${s.slice(19, 24)}` : s; };
const who = (name, dt) => [name || '', fmtDT(dt)].filter(Boolean).join('  ');
const whoNode = (name, dt) => el('div', {}, el('div', { text: name || '' }), el('div', { class: 'sub', text: fmtDT(dt) }));
// Details are stored as JSON: show "no filters" for {} and key=value pairs otherwise.
const fmtDetails = v => {
  if (v == null || v === '') return '';
  try {
    const o = JSON.parse(v);
    if (o && typeof o === 'object' && !Array.isArray(o)) {
      const e = Object.entries(o);
      return e.length ? e.map(([k, x]) => `${k}=${x !== null && typeof x === 'object' ? JSON.stringify(x) : x}`).join(', ') : 'no filters';
    }
  } catch {}
  return String(v);
};
function showMsg(node, text, isError) { node.textContent = text; node.classList.remove('hidden', 'error'); if (isError) node.classList.add('error'); }
function downloadCsv(name, head, rows) {
  const esc = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const text = '\ufeff' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), download: name });
  document.body.append(a); a.click(); a.remove();
}
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };

// ---------- sign in ----------
function loginView() {
  me = null; overview = null; current = 'overview'; topActions.replaceChildren();
  const msg = el('div', { class: 'msg error hidden', role: 'status' });
  const id = el('input', { class: 'control', required: '', maxlength: '20', autocomplete: 'username', spellcheck: 'false' });
  const pass = el('input', { class: 'control', type: 'password', required: '', maxlength: '72', autocomplete: 'current-password' });
  const btn = el('button', { type: 'submit', text: 'Sign in' });
  const form = el('form', { class: 'loginform' }, el('div', {}, el('label', { text: 'Auditor ID' }), id), el('div', {}, el('label', { text: 'Password' }), pass), btn);
  form.addEventListener('submit', async e => {
    e.preventDefault(); btn.disabled = true; msg.classList.add('hidden');
    try { await api('/api/auditor/login', { method: 'POST', body: JSON.stringify({ auditorId: id.value.trim(), password: pass.value }) }); pass.value = ''; await boot(); }
    catch (err) { showMsg(msg, err.message, true); } finally { btn.disabled = false; }
  });
  app.replaceChildren(el('div', { class: 'card' }, el('h1', { text: 'Auditor sign in' }),
    el('p', { class: 'hint', text: 'Read-only access to all branches. Separate from the employee sign-in. Every search you make is recorded.' }), form, msg,
    el('p', { class: 'hint' }, el('a', { href: '/', text: 'Employee portal' }))));
  id.focus();
}
function setTop() {
  topActions.replaceChildren(el('span', { class: 'who', text: `${me.name || me.id} (${me.id})` }),
    el('button', { class: 'plain small', text: 'Sign out', onclick: async () => { try { await api('/api/auditor/logout', { method: 'POST', body: '{}' }); } catch {} loginView(); } }));
}

// ---------- tabs ----------
const acctFields = [
  { k: 'br', label: 'Br Code', max: 2, digits: true }, { k: 'prd', label: 'Prd Cd', max: 4, digits: true }, { k: 'ac', label: 'Ac No', max: 24, digits: true }];
const dateFields = [{ k: 'from', label: 'From date', type: 'date' }, { k: 'to', label: 'To date', type: 'date' }];
const TABS = {
  overview: { label: 'Overview' },
  securities: { label: 'Securities search', url: '/api/auditor/securities', file: 'securities',
    fields: [...acctFields, { k: 'name', label: 'Customer name' }, { k: 'co', label: 'Share Co' }, { k: 'by', label: 'Maker / checker / modified by' },
      { k: 'status', label: 'Status', select: [['', 'Any'], ['0', 'Pending (0)'], ['1', 'Authorized (1)']] }, { k: 'from', label: 'Entered from', type: 'date' }, { k: 'to', label: 'Entered to', type: 'date' }],
    cols: [
      { h: 'Br', v: r => r.BrCode }, { h: 'Prd / Ac', v: r => fmtAc(r.AcNo) }, { h: 'Customer', v: r => r.CustName || '' },
      { h: 'Sr', v: r => r.SrNo }, { h: 'Share Co', v: r => r.ShareCo },
      { h: 'Share Unit', v: r => fmtInt(r.ShareUnit), num: true }, { h: 'Share Amt per Share', v: r => fmtAmt(r.ShareAmt), num: true },
      { h: 'Total Share Amt', v: r => fmtAmt(r.TotShareAmt), num: true }, { h: 'Total w.e.f.', v: r => fmtDate(r.TotShareAmtEffDate) }, { h: 'Sanction Amt', v: r => fmtAmt(r.SancAmt), num: true },
      { h: 'Maker (entered by / on)', v: r => who(r.MakerName, r.MakerDate), node: r => whoNode(r.MakerName, r.MakerDate) },
      { h: 'Last modified by / on', v: r => who(r.ModifiedBy, r.ModifiedDate), node: r => whoNode(r.ModifiedBy, r.ModifiedDate) },
      { h: 'Checker (authorized by / on)', v: r => Number(r.Status) === 1 ? who(r.CheckerName, r.CheckerDate) : 'Not yet authorized', node: r => Number(r.Status) === 1 ? whoNode(r.CheckerName, r.CheckerDate) : el('div', { class: 'sub', text: 'Not yet authorized' }) },
      { h: 'Status', v: r => Number(r.Status) === 1 ? 'Authorized (1)' : 'Entered (0) - pending', node: r => el('span', { class: Number(r.Status) === 1 ? 'ok' : 'pend', text: Number(r.Status) === 1 ? 'Authorized (1)' : 'Entered (0) – pending' }) }],
    rowAction: r => el('button', { class: 'plain small', type: 'button', text: 'History', onclick: () => go('history', { br: String(r.BrCode), prd: String(r.AcNo).slice(0, 8).trim(), ac: String(r.AcNo).slice(19, 24) }) }) },
  history: { label: 'Security history', url: '/api/auditor/history', file: 'security-history',
    fields: [...acctFields, { k: 'co', label: 'Share Co' }, { k: 'by', label: 'Done by (code or name)' },
      { k: 'action', label: 'Action', select: [['', 'Any'], ['ADDED', 'Entered'], ['EDITED', 'Edited'], ['REVALUED', 'New valuation'], ['CLAIMED', 'Taken for authorization'], ['RELEASED', 'Released'], ['AUTHORIZED', 'Authorized'], ['DELETED', 'Deleted'], ['MIGRATED', 'Existing entry']] }, ...dateFields],
    cols: [
      { h: 'Date & time', v: r => fmtDT(r.ActionAt) }, { h: 'Action', v: r => ({ ADDED: 'Entered', EDITED: 'Edited', REVALUED: 'New valuation', CLAIMED: 'Taken for authorization', RELEASED: 'Released', AUTHORIZED: 'Authorized', DELETED: 'Deleted', MIGRATED: 'Existing entry' })[r.Action] || r.Action },
      { h: 'Br', v: r => r.BrCode }, { h: 'Prd / Ac', v: r => fmtAc(r.AcNo) }, { h: 'Sr', v: r => r.SrNo }, { h: 'Share Co', v: r => r.ShareCo },
      { h: 'Share Unit', v: r => fmtInt(r.ShareUnit), num: true }, { h: 'Share Amt per Share', v: r => fmtAmt(r.ShareAmt), num: true },
      { h: 'Total Share Amt', v: r => r.TotShareAmt != null ? fmtAmt(r.TotShareAmt) : (r.ShareUnit != null && r.ShareAmt != null ? fmtAmt(Number(r.ShareUnit) * Number(r.ShareAmt)) : ''), num: true },
      { h: 'Previous (Co / Unit / Per share / Total)', v: r => (r.Action === 'EDITED' || r.Action === 'REVALUED') && r.OldShareCo != null ? `${r.OldShareCo} / ${fmtInt(r.OldShareUnit)} / ${fmtAmt(r.OldShareAmt)} / ${r.OldTotShareAmt != null ? fmtAmt(r.OldTotShareAmt) : ''}` : '' },
      { h: 'Done by', v: r => `${r.ActionByName || ''} (${r.ActionBy})` }, { h: 'Remarks', v: r => r.Remarks || '' }] },
  activity: { label: 'Portal activity', url: '/api/auditor/activity', file: 'portal-activity',
    fields: [{ k: 'user', label: 'User Code' }, { k: 'action', label: 'Action', select: 'actions' }, { k: 'key', label: 'Account / key contains' }, ...dateFields],
    cols: [
      { h: 'Date & time', v: r => fmtDT(r.At) }, { h: 'User', v: r => r.UsrCode1 || '' }, { h: 'Br', v: r => r.UsrBrCode == null ? '' : r.UsrBrCode },
      { h: 'Action', v: r => r.Action }, { h: 'Entity', v: r => r.EntityType || '' }, { h: 'Key', v: r => r.EntityKey || '' },
      { h: 'Details', v: r => fmtDetails(r.Details) }, { h: 'IP', v: r => r.IpAddress || '' }] }
};
let tabBody, tabButtons = {}, current = 'overview';
function go(id, preset) { current = id; for (const [k, b] of Object.entries(tabButtons)) b.classList.toggle('active', k === id); (id === 'overview' ? overviewTab() : searchTab(id, preset)); }

function mainView() {
  setTop(); tabButtons = {};
  const bar = el('div', { class: 'tabs' }, ...Object.entries(TABS).map(([id, t]) => (tabButtons[id] = el('button', { class: 'plain', type: 'button', text: t.label, onclick: () => go(id) }))));
  tabBody = el('div'); app.replaceChildren(bar, tabBody); go(current);
}

async function overviewTab() {
  tabBody.replaceChildren(el('p', { class: 'hint', text: 'Loading…' }));
  try {
    const d = await api('/api/auditor/overview'); overview = d; const s = d.stats;
    const stat = (n, label) => el('div', { class: 'stat' }, el('b', { text: fmtInt(n) }), el('span', { text: label }));
    tabBody.replaceChildren(el('div', { class: 'card' }, el('h1', { text: 'Overview (all branches)' }),
      el('div', { class: 'stats' }, stat(s.Entries, 'Security entries held'), stat(s.Pending, 'Pending authorization'), stat(s.Authorized, 'Authorized'), stat(s.Branches, 'Branches with entries'),
        stat(s.ActionsToday, 'Entries / edits / authorizations / deletions today'), stat(s.DeletedToday, 'Deleted today'), stat(s.LoginsToday, 'Employee sign-ins today'), stat(s.FailedLoginsToday, 'Failed sign-ins today')),
      el('p', { class: 'hint', text: 'This sign-in is read-only: it cannot enter, edit, authorize or delete anything. Every search and view you make here is recorded in the portal activity log.' })));
  } catch (err) { if (err.status === 401) return loginView(); tabBody.replaceChildren(el('div', { class: 'msg error', text: err.message })); }
}

function searchTab(id, preset = {}) {
  const t = TABS[id]; const inputs = {};
  const msg = el('div', { class: 'msg hidden', role: 'status' }); const results = el('div');
  const fieldNodes = t.fields.map(f => {
    let inp;
    if (f.select) {
      const opts = f.select === 'actions' ? [['', 'Any'], ...((overview && overview.actions) || []).map(a => [a, a])] : f.select;
      inp = el('select', { class: 'control' }, ...opts.map(([v, l]) => el('option', { value: v, text: l })));
    } else {
      inp = el('input', { class: 'control', type: f.type || 'text', autocomplete: 'off' });
      if (f.max) inp.setAttribute('maxlength', String(f.max));
      if (f.digits) { inp.setAttribute('inputmode', 'numeric'); inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, ''); }); }
    }
    if (preset[f.k] != null) inp.value = preset[f.k];
    inputs[f.k] = inp; return el('div', {}, el('label', { text: f.label }), inp);
  });
  let last = null;
  const search = el('button', { type: 'submit', text: 'Search' });
  const reset = el('button', { type: 'button', class: 'plain', text: 'Reset', onclick: () => { for (const i of Object.values(inputs)) i.value = ''; run(); } });
  const csv = el('button', { type: 'button', class: 'plain', text: 'Download CSV', disabled: '', onclick: () => {
    if (last) downloadCsv(`${t.file}-${stamp()}.csv`, t.cols.map(c => c.h), last.map(r => t.cols.map(c => c.v(r)))); } });
  const form = el('form', { class: 'filters' }, ...fieldNodes, el('div', { class: 'formrow' }, search, reset, csv));
  async function run() {
    const p = new URLSearchParams(); for (const [k, i] of Object.entries(inputs)) if (i.value.trim()) p.set(k, i.value.trim());
    search.disabled = true; msg.classList.add('hidden'); results.replaceChildren(el('p', { class: 'hint', text: 'Searching…' }));
    try {
      const d = await api(`${t.url}?${p}`); last = d.rows; csv.disabled = !last.length;
      const head = el('thead', {}, el('tr', {}, ...t.cols.map(c => el('th', { class: c.num ? 'num' : '', text: c.h })), t.rowAction ? el('th', { text: '' }) : ''));
      const body = el('tbody', {}, ...d.rows.map(r => el('tr', {}, ...t.cols.map(c => el('td', { class: c.num ? 'num' : '' }, c.node ? c.node(r) : String(c.v(r) ?? ''))), t.rowAction ? el('td', {}, t.rowAction(r)) : '')));
      results.replaceChildren(el('p', { class: 'acctline', text: d.rows.length ? `${d.rows.length} record(s)${d.truncated ? ` – showing the latest ${d.limit} only; narrow the filters to see the rest` : ''}` : 'No records match these filters.' }),
        d.rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'res' }, head, body)) : '');
    } catch (err) { if (err.status === 401) return loginView(); results.replaceChildren(); last = null; csv.disabled = true; showMsg(msg, err.message, true); }
    finally { search.disabled = false; }
  }
  form.addEventListener('submit', e => { e.preventDefault(); run(); });
  tabBody.replaceChildren(el('div', { class: 'card' }, el('h1', { text: t.label }), form, msg, results));
  run();
}

async function boot() {
  try { const d = await api('/api/auditor/me'); me = d.auditor; } catch { return loginView(); }
  mainView();
}
boot();
})();
