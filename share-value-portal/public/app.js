(() => {
'use strict';
const root = document.getElementById('root');
let user = null, meta = null, content = null, activeTab = 'accounts', pendingAccount = null, liveFn = null, es = null, liveOk = false, stampEl = null;
const BANK = 'Sample Co-operative Bank';
// PRICE COLUMN (11-12-2026): each user chooses, with one click at the top of the report pages, which column of the uploaded Excel prices the shares:
// 'LAST' (Last) or 'PCLOSE' (P Close / Previous Close). The choice is remembered in this browser and used by every report and its downloads.
let px = (() => { try { return localStorage.getItem('svPxBasis') === 'PCLOSE' ? 'PCLOSE' : 'LAST'; } catch { return 'LAST'; } })();
const PX_URL = /^\/api\/(accounts?(\?|\/history|\/report|$)|summary|ltv\/)/;
const withPx = url => (PX_URL.test(url) && !/[?&]px=/.test(url) ? url + (url.includes('?') ? '&' : '?') + 'px=' + px : url);

/* ---------- helpers ---------- */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
async function api(url, opts = {}) {
  if (!opts.method || opts.method === 'GET') url = withPx(url);
  const r = await fetch(url, { credentials: 'same-origin', ...opts, headers: { ...(opts.json ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) }, body: opts.json ? JSON.stringify(opts.json) : opts.body });
  let data = {}; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(data.error || `Request failed (${r.status})`); e.status = r.status; e.mustReset = !!data.mustReset; throw e; }
  return data;
}
const num = (v, d = 2) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = v => (v == null ? '-' : Number(v).toFixed(2) + '%');
const dt = (v, time = true) => { const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2}))?/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]}${time && m[4] ? ` ${m[4]}:${m[5]}:${m[6]}` : ''}` : ''; };
const prd = a => String(a).slice(0, 8).trim(), acn = a => String(a).slice(19, 24);
const LABEL = { UNAUTH: 'Has unauthorised entries', OK: 'OK', ACTION: 'ACTION REQUIRED', NOSANCTION: 'NO SANCTION', NOPRICE: 'NO PRICE', DELISTED: 'DELISTED', ACTIVE: 'ACTIVE', DELETED: 'DELETED' };
const LINE = { OK: 'OK', ACTION: 'Below limit', NOPRICE: 'No price', DELISTED: 'Delisted' };
const chip = (s, map = LABEL) => el('span', { class: 'chip ' + s, text: map[s] || s });
const err = (node, e) => { node.className = 'msg err'; node.textContent = e.message || String(e); node.classList.remove('hidden'); };
const debounce = (fn, ms = 220) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const qs = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();
const digits = i => i.addEventListener('input', () => { i.value = i.value.replace(/\D/g, ''); });
const kpi = (l, v, tone, sub) => el('div', { class: 'kpi ' + (tone || '') }, el('span', { text: l }), el('b', { text: v }), sub ? el('small', { text: sub }) : null);
const table = (heads, rows) => el('div', { class: 'tw' }, el('table', {}, el('thead', {}, el('tr', {}, heads.map(h => el('th', { class: h.n ? 'n' : '', text: h.t })))), el('tbody', {}, rows)));
const logo = () => el('div', { class: 'logo', text: 'SB' });

// autocomplete: fetch(text) -> items ; render(item) -> [text, small] ; pick(item)
function autocomplete(input, fetchItems, render, pick) {
  const list = el('ul', { class: 'aclist hidden', role: 'listbox' }); let items = [], idx = -1, seq = 0;
  const wrap = el('div', { class: 'ac' }); input.replaceWith(wrap); wrap.append(input, list);
  const close = () => { list.classList.add('hidden'); idx = -1; };
  const draw = () => { list.replaceChildren(...(items.length ? items.map((it, i) => { const [a, b] = render(it); const li = el('li', { class: i === idx ? 'on' : '' }, a, b ? (typeof b === 'string' ? el('small', { text: b }) : b) : null); li.addEventListener('mousedown', e => { e.preventDefault(); choose(it); }); return li; }) : [el('li', { class: 'none', text: 'No match' })])); list.classList.remove('hidden'); };
  const choose = it => { close(); pick(it); };
  const run = debounce(async () => { const t = input.value.trim(), my = ++seq; if (!t) return close(); try { const r = await fetchItems(t); if (my !== seq) return; items = r; idx = -1; draw(); } catch { close(); } });
  input.setAttribute('autocomplete', 'off'); input.addEventListener('input', run);
  input.addEventListener('keydown', e => { if (list.classList.contains('hidden')) return; if (e.key === 'ArrowDown') { idx = Math.min(items.length - 1, idx + 1); draw(); e.preventDefault(); } else if (e.key === 'ArrowUp') { idx = Math.max(0, idx - 1); draw(); e.preventDefault(); } else if (e.key === 'Enter' && idx >= 0) { e.preventDefault(); choose(items[idx]); } else if (e.key === 'Escape') close(); });
  input.addEventListener('blur', () => setTimeout(close, 120));
}
// company line of a dropdown: the name, and under it the ISIN (always shown, in its own badge), the symbol and - when known - the price
const isinBadge = isin => el('span', { class: 'isin' + (isin ? '' : ' none'), text: isin || 'ISIN not available' });
const coRender = c => [c.Name, el('small', { class: 'coinfo' }, isinBadge(c.Isin), el('span', { class: 'cosym', text: c.Symbol || '' }), c.Price != null ? el('span', { class: 'coprice', text: num(c.Price) }) : null)];
const acctRender = it => [`Br ${it.BrCode} · Prd ${prd(it.AcNo)} · Ac ${acn(it.AcNo)}`, it.CustName || ''];
function dlMenu(label, urlFor) { // two options: Excel and PDF
  // the link is completed when it is clicked, so a report always follows the price column chosen at that moment
  const link = (f, t) => el('a', { href: withPx(urlFor(f)), text: t, onclick: e => { e.currentTarget.href = withPx(urlFor(f)); } });
  const menu = el('div', { class: 'menu hidden' }, link('xlsx', 'Excel (.xlsx)'), link('pdf', 'PDF (.pdf)'));
  const b = el('button', { class: 'btn', type: 'button', text: label + ' ▾', onclick: e => { e.stopPropagation(); menu.classList.toggle('hidden'); } });
  menu.addEventListener('click', () => menu.classList.add('hidden'));
  return el('div', { class: 'dl' }, b, menu);
}
document.addEventListener('click', () => document.querySelectorAll('.dl .menu').forEach(m => m.classList.add('hidden')));
// account picker: smart search box + Br / Prd / Ac No
function accountPicker(onView, label = 'View') {
  const smart = el('input', { class: 'in', placeholder: 'Type customer name or account number…' });
  const br = el('input', { class: 'in', maxlength: 2, inputmode: 'numeric' }), pr = el('input', { class: 'in', maxlength: 4, inputmode: 'numeric' }), ac = el('input', { class: 'in', maxlength: 24, inputmode: 'numeric' });
  [br, pr, ac].forEach(digits);
  const go = el('button', { class: 'btn', type: 'button', text: label });
  const fire = () => onView({ br: br.value.trim(), prd: pr.value.trim(), ac: ac.value.trim() });
  go.addEventListener('click', fire); [br, pr, ac].forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') fire(); }));
  const node = el('div', { class: 'grid search' }, el('div', {}, el('label', { class: 'l', text: 'Search account (autocomplete)' }), smart), el('div', {}, el('label', { class: 'l', text: 'Br Code' }), br), el('div', {}, el('label', { class: 'l', text: 'Prd Cd' }), pr), el('div', {}, el('label', { class: 'l', text: 'Ac No' }), ac), go);
  autocomplete(smart, t => api('/api/suggest/accounts?' + qs({ q: t })).then(r => r.items), acctRender, it => { br.value = it.BrCode; pr.value = prd(it.AcNo); ac.value = acn(it.AcNo); smart.value = `${it.CustName || ''}`.trim(); fire(); });
  return { node, set: a => { br.value = a.br; pr.value = a.prd; ac.value = a.ac; }, fire };
}

/* ---------- real time: the server tells us when anything changes in either portal ---------- */
function startLive() {
  stopLive();
  if (!window.EventSource) return;
  es = new EventSource('/api/stream');
  es.addEventListener('hello', () => { liveOk = true; paintLive(); });
  // the 0-1.5 s random wait spreads the reloads of many open browsers, so the server is not hit by all of them in the same instant after one upload
  es.addEventListener('change', debounce(async () => { await new Promise(r => setTimeout(r, Math.random() * 1500)); try { meta = await api('/api/meta'); paintStamp(); } catch {} if (liveFn) { try { await liveFn(); } catch {} } }, 300));
  es.onerror = () => { liveOk = false; paintLive(); };
}
function stopLive() { if (es) { es.close(); es = null; } liveOk = false; }
function paintLive() { const d = document.getElementById('liveDot'); if (d) { d.className = 'live' + (liveOk ? '' : ' off'); d.title = liveOk ? 'Live: changes appear by themselves' : 'Reconnecting…'; } }
function paintStamp() {
  if (!stampEl || !meta) return;
  const u = meta.latestUpload, today = u && String(u.UploadedAt).slice(0, 10) === new Date().toISOString().slice(0, 10);
  stampEl.className = 'stamp' + (u ? '' : ' old');
  stampEl.replaceChildren('Latest share prices', el('b', { text: u ? dt(u.UploadedAt) : 'none uploaded yet' }), u ? `upload #${u.UploadId} · ${u.UploadedByName}` : '', meta.uploadedToday ? '' : (u ? el('div', { text: 'Today\'s file not uploaded yet' }) : ''));
}

/* ---------- sign in (the same page in both portals) ---------- */
function authShell(card) {
  document.body.className = 'authpage'; stopLive();
  root.replaceChildren(el('header', { class: 'topbar' }, logo(), el('div', { class: 'title' }, BANK, el('small', { text: 'Share-backed Loan – Share Value & Margin' }))), el('main', {}, card));
}
function loginView() {
  user = null;
  const msg = el('div', { class: 'msg error hidden', role: 'status' });
  const code = el('input', { class: 'control', required: true, maxlength: 20, autocomplete: 'username', autocapitalize: 'characters', spellcheck: 'false' });
  const pass = el('input', { class: 'control', type: 'password', required: true, maxlength: 72, autocomplete: 'current-password' });
  const btn = el('button', { type: 'submit', text: 'Sign in' });
  const form = el('form', { class: 'loginform' }, el('div', {}, el('label', { text: 'User Code' }), code), el('div', {}, el('label', { text: 'Password' }), pass), btn);
  form.addEventListener('submit', async e => { e.preventDefault(); btn.disabled = true; msg.classList.add('hidden');
    try { await api('/api/auth/login', { method: 'POST', json: { userCode: code.value.trim(), password: pass.value } }); await boot(); } catch (x) { msg.textContent = x.message; msg.classList.remove('hidden'); } finally { btn.disabled = false; } });
  authShell(el('div', { class: 'card' }, el('h1', { text: 'Sign in' }), form, msg)); code.focus();
}
function passwordView(forced) {
  const msg = el('div', { class: 'msg error hidden' });
  const cur = el('input', { class: 'control', type: 'password', maxlength: 72, autocomplete: 'current-password' }), np = el('input', { class: 'control', type: 'password', required: true, maxlength: 72, autocomplete: 'new-password' }), np2 = el('input', { class: 'control', type: 'password', required: true, maxlength: 72, autocomplete: 'new-password' });
  const btn = el('button', { type: 'submit', text: 'Save new password' });
  const form = el('form', { class: 'loginform' }, !forced ? el('div', {}, el('label', { text: 'Current password' }), cur) : null, el('div', {}, el('label', { text: 'New password' }), np), el('div', {}, el('label', { text: 'Confirm new password' }), np2),
    el('p', { class: 'hint', text: 'At least 8 characters, with at least one letter and one digit. It cannot be the default password. This is the same password you use in the other portal.' }),
    el('div', { class: 'formrow' }, btn, !forced ? el('button', { type: 'button', class: 'plain', text: 'Cancel', onclick: () => shell() }) : null));
  form.addEventListener('submit', async e => { e.preventDefault(); msg.classList.add('hidden'); if (np.value !== np2.value) { msg.textContent = 'The two new passwords do not match.'; return msg.classList.remove('hidden'); }
    btn.disabled = true; try { await api('/api/auth/change-password', { method: 'POST', json: { currentPassword: forced ? undefined : cur.value, newPassword: np.value } }); await boot(); } catch (x) { if (x.status === 401) return loginView(); msg.textContent = x.message; msg.classList.remove('hidden'); } finally { btn.disabled = false; } });
  authShell(el('div', { class: 'card' }, el('h1', { text: forced ? 'Set your new password' : 'Change password' }), forced ? el('p', { class: 'hint', text: 'This is your first sign-in with the default password. Choose your own password to continue.' }) : null, form, msg));
}

/* ---------- shell ---------- */
const TABS = [['accounts', 'Account Search & Report'], ['all', 'All Accounts'], ['history', 'Account History'], ['ltv', 'LTV & Margin Summary'], ['market', 'Market Data'], ['delisted', 'Delisted Shares'], ['uploads', 'Uploads & Archive'], ['datahist', 'Data History'], ['database', 'Database']];
function shell() {
  document.body.className = ''; liveFn = null;
  content = el('main', { class: 'content' });
  const nav = el('nav', { class: 'nav' }, TABS.map(([k, t]) => el('button', { class: k === activeTab ? 'active' : '', text: t, onclick: () => { activeTab = k; shell(); } })));
  stampEl = el('div', { class: 'stamp' });
  const side = el('aside', { class: 'side' }, el('div', { class: 'brand' }, logo(), el('div', {}, el('b', { text: BANK.toUpperCase() }), el('small', { text: 'Share Value & Margin' }))), nav, stampEl,
    el('div', { class: 'me' }, el('div', {}, el('span', { id: 'liveDot', class: 'live off' }), el('b', { text: `${user.userName}` })), `${user.userCode} · Br ${user.brCode}`, el('br'), el('button', { text: 'Change password', onclick: () => passwordView(false) }), el('button', { text: 'Sign out', onclick: async () => { try { await api('/api/auth/logout', { method: 'POST', json: {} }); } catch {} loginView(); } })));
  root.replaceChildren(el('div', { class: 'shell' }, side, content));
  paintStamp(); paintLive();
  ({ accounts: accountsTab, all: allTab, history: historyTab, ltv: ltvTab, market: marketTab, delisted: delistedTab, uploads: uploadsTab, datahist: dataHistoryTab, database: databaseTab })[activeTab]();
}
const head = (t, s) => el('div', {}, el('h2', { class: 'page', text: t }), el('div', { class: 'sub', text: s }));
// the one-click switch at the top of every report page: Last or P Close / Previous Close
function pxBar() {
  const bar = el('div', { class: 'pxbar' }), hint = el('span', { class: 'pxhint' });
  const paint = () => { bar.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.k === px)); hint.textContent = px === 'PCLOSE' ? 'All figures and downloads below use the P Close / Previous Close column of the uploaded Excel.' : 'All figures and downloads below use the Last column of the uploaded Excel.'; };
  const btn = (k, t) => el('button', { type: 'button', 'data-k': k, text: t, onclick: () => { if (px === k) return; px = k; try { localStorage.setItem('svPxBasis', k); } catch {} paint(); Promise.resolve(liveFn && liveFn()).catch(() => {}); } });
  bar.append(el('b', { text: 'Share price column' }), el('div', { class: 'seg' }, btn('LAST', 'Last'), btn('PCLOSE', 'P Close / Previous Close')), hint); paint(); return bar;
}
const priceNote = () => meta.latestUpload ? `Prices: upload #${meta.latestUpload.UploadId} of ${dt(meta.latestUpload.UploadedAt)}` : 'No price file has been uploaded yet';

/* ---------- tab 1: account search & report ---------- */
const bad = v => v != null && v < (meta ? meta.limit : 50);
function accountsTab() {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }); let last = null;
  let sig = '';   // fingerprint of what is on screen: a live refresh with the same data redraws nothing
  const show = async (a, live) => { msg.classList.add('hidden'); try { const d = await api('/api/account?' + qs(a)), now = JSON.stringify(d); if (live && now === sig) return; sig = now; out.replaceChildren(accountResult(d, a)); } catch (e) { sig = ''; out.replaceChildren(); err(msg, e); } };
  const picker = accountPicker(async a => { last = a; out.replaceChildren(el('div', { class: 'sub', text: 'Loading…' })); await show(a); });
  content.append(pxBar(), head('Account Search & Report', `Margin below ${meta.limit}% needs action. ${priceNote()}.`), el('div', { class: 'panel' }, picker.node, msg), out);
  liveFn = async () => { if (last) await show(last, true); };
  if (pendingAccount) { picker.set(pendingAccount); picker.fire(); pendingAccount = null; }
}
function gauge(p0, below) {
  const p = p0 == null ? 0 : Math.max(0, Math.min(100, p0)), g = el('div', { class: 'gauge' }), f = el('div', { class: 'fill ' + (p0 == null ? 'NOPRICE' : below ? 'ACTION' : 'OK') }), m = el('div', { class: 'mark' }), c = el('div', { class: 'cap', text: `minimum ${meta.limit}%` });
  f.style.width = Math.max(2, p) + '%'; m.style.left = meta.limit + '%'; c.style.left = meta.limit + '%'; g.append(f, m, c); return g;
}
const ACT = { ADDED: 'Added', EDITED: 'Edited', REVALUED: 'New valuation / price update', AUTHORIZED: 'Authorized', DELETED: 'Deleted entry', CLAIMED: 'Taken for authorization', RELEASED: 'Released', MIGRATED: 'Existing entry' };
const who = h => `${h.ActionByName || h.ActionBy || ''}${h.ActionByName && h.ActionBy ? ' (' + h.ActionBy + ')' : ''}`;
const hTotal = h => (h.TotShareAmt != null ? h.TotShareAmt : (h.ShareUnit != null && h.PricePerShare != null ? h.ShareUnit * h.PricePerShare : null));
function entryHistoryTable(rows, withSr = true, restore) {
  if (!rows.length) return el('p', { class: 'sub', text: 'No entry history recorded.' });
  const heads = [{ t: 'Date & Time' }, { t: 'Changed by' }, { t: 'Action' }, ...(withSr ? [{ t: 'Sr' }] : []), { t: 'Share Company' }, { t: 'Units', n: 1 }, { t: 'Price / Share', n: 1 }, { t: 'Total', n: 1 }, { t: 'Previous (units × price)' }, { t: 'Remarks' }, ...(restore ? [{ t: '' }] : [])];
  return table(heads, rows.flatMap(h => {
    const det = el('tr', { class: 'hidden' }, el('td', { colspan: heads.length }, el('div', { class: 'msg info' }, `History line #${h.HistId} · ${dt(h.ActionAt)} · ${who(h)} · ${ACT[h.Action] || h.Action}`, el('br'),
      `Now: ${h.ShareCo} · ${num(h.ShareUnit, 0)} units × ${num(h.PricePerShare)} = ${num(hTotal(h))}`, el('br'), h.OldShareUnit != null || h.OldPricePerShare != null ? `Before: ${h.OldShareCo || h.ShareCo} · ${h.OldShareUnit ?? '-'} units × ${num(h.OldPricePerShare)}` : 'Before: -', el('br'), h.Remarks ? 'Remarks: ' + h.Remarks : '')));
    const row = el('tr', { class: 'click' + (h.Action === 'DELETED' ? ' gone' : ''), onclick: () => det.classList.toggle('hidden') }, el('td', { text: dt(h.ActionAt) }), el('td', { text: who(h) }), el('td', { class: h.Action === 'DELETED' ? 'neg' : '', text: ACT[h.Action] || h.Action }), ...(withSr ? [el('td', { text: h.SrNo })] : []),
      el('td', { text: h.ShareCo }), el('td', { class: 'n', text: h.ShareUnit == null ? '' : num(h.ShareUnit, 0) }), el('td', { class: 'n', text: num(h.PricePerShare) }), el('td', { class: 'n', text: num(hTotal(h)) }),
      el('td', { text: h.OldShareUnit != null || h.OldPricePerShare != null ? `${h.OldShareUnit ?? '-'} × ${num(h.OldPricePerShare)}` : '' }), el('td', { text: h.Remarks || '' }),
      ...(restore ? [el('td', {}, ['DELETED', 'EDITED', 'REVALUED'].includes(h.Action) ? el('button', { class: 'btn alt sm', type: 'button', text: 'Restore', title: 'Re-create this entry as a new pending entry at today\'s price', onclick: e => { e.stopPropagation(); restore(h); } }) : null)] : []));
    return [row, det];
  }));
}
function accountResult(d, a) {
  const ev = d.eval, acc = d.account, q = qs({ br: a.br, prd: a.prd, ac: a.ac }), hist = d.entryHistory || [];
  const mcell = v => el('td', { class: 'n' + (bad(v) ? ' neg' : ''), text: pct(v) });
  const lineRows = ev.lines.flatMap(l => {
    const mine = hist.filter(h => Number(h.SrNo) === Number(l.SrNo)), det = el('tr', { class: 'hidden' }, el('td', { colspan: 17 }, el('div', { class: 'sub', text: `History of Sr ${l.SrNo} – every change, latest first` }), entryHistoryTable(mine, false)));
    const px = l.Delisted ? l.LastPrice : l.Price;
    const row = el('tr', { class: l.Delisted ? 'gone' : '' }, el('td', { text: l.SrNo }), el('td', { text: l.ShareCo }), el('td', { class: 'n', text: num(l.ShareUnit, 0) }), el('td', { class: 'n', text: num(l.ShareAmt) }), el('td', { class: 'n', text: num(l.TotShareAmt) }),
      el('td', { class: 'n' }, px == null ? '-' : num(px), l.PriceStale ? el('span', { class: 'stale', text: `${l.PriceAgeDays} days old` }) : null), el('td', { text: dt(l.Delisted ? l.LastPriceAt : l.PriceEff) }), el('td', { class: 'n', text: l.Delisted ? 'last ' + num(l.LastRecordedValue) : num(l.MarketValue) }),
      el('td', { class: 'n', text: num(l.AllocSanc) }), el('td', { class: 'n', text: pct(l.LtvPct) }), mcell(l.MarginPct), el('td', { class: 'n', text: num(l.AllocOs) }), el('td', { class: 'n', text: pct(l.OsLtvPct) }), mcell(l.OsMarginPct), el('td', { class: 'n', text: pct(l.ExpLtvPct) }), mcell(l.ExpMarginPct),
      el('td', {}, chip(l.LineStatus, LINE), l.Unmatched ? el('span', { class: 'chip pend', text: 'Share Co not in company list' }) : null, Number(l.Status) === 1 ? null : el('span', { class: 'chip ACTION', text: 'NOT AUTHORISED – conflict' }), ' ', el('button', { class: 'btn alt sm', type: 'button', text: `History (${mine.length})`, onclick: () => det.classList.toggle('hidden') })));
    return [row, det];
  });
  const osNote = ev.outstanding == null ? 'not available' : `as of ${dt(ev.osDate, false) || '-'}`;
  return el('div', {}, el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', {}, el('h3', { text: `${acc.custName || '(customer not found in core banking)'}` }), el('div', { class: 'sub', text: `Br ${acc.br} · Prd ${acc.prd} · Ac ${acc.ac} · sanction source: ${ev.sancSource === 'CORE' ? 'core banking limit' : ev.sancSource === 'SECMAST' ? 'Security Master' : 'not found'} · action basis: ${d.basis}` })),
    el('div', { class: 'grp' }, el('button', { class: 'btn alt', text: 'View history', onclick: () => { pendingAccount = a; activeTab = 'history'; shell(); } }), el('button', { class: 'btn alt sm', type: 'button', text: 'History ⧉', title: 'Open the account history (who / when / LTV and Margin at every change, SQL commands) in a separate window', onclick: () => window.AccountHistory.openWindow(a) }), dlMenu('Download report', f => `/api/account/report?${q}&format=${f}`))),
    ev.conflict ? el('div', { class: 'alert ACTION' }, el('span', { text: '⚠' }), el('span', { text: ev.conflictText })) : null,
    el('div', { class: 'kpis' }, kpi('Sanctioned amount', 'Rs ' + num(ev.sanction)), kpi(`Outstanding balance (${osNote})`, ev.outstanding == null ? 'n/a' : 'Rs ' + num(ev.outstanding)), kpi('Total share market value – SharMktVal (listed shares)', 'Rs ' + num(ev.shareValue), '', `${ev.linesPriced} of ${ev.linesTotal} share line(s) counted`), kpi('Security Coverage Ratio', pct(ev.coverSancPct), '', 'total SharMktVal ÷ sanctioned amount'), kpi('Share market value as % of Outstanding', pct(ev.coverOsPct), '', 'total SharMktVal ÷ outstanding balance'),
      kpi('LTV – on Sanction', pct(ev.ltvPct)), kpi('Margin – on Sanction', pct(ev.marginPct), ev.marginPct == null ? '' : bad(ev.marginPct) ? 'ACTION' : 'OK'), kpi('LTV – on Outstanding', pct(ev.osLtvPct)), kpi('Margin – on Outstanding', pct(ev.osMarginPct), ev.osMarginPct == null ? '' : bad(ev.osMarginPct) ? 'ACTION' : 'OK'),
      ev.exposure == null ? null : kpi('Outstanding Exposure (higher of Sanctioned and Outstanding)', 'Rs ' + num(ev.exposure), '', ev.exposureBasis === 'O' ? 'the Outstanding balance is higher' : 'the Sanctioned amount is higher'), ev.exposure == null ? null : kpi('LTV – on Exposure', pct(ev.expLtvPct)), ev.exposure == null ? null : kpi('Margin – on Exposure', pct(ev.expMarginPct), ev.expMarginPct == null ? '' : bad(ev.expMarginPct) ? 'ACTION' : 'OK'),
      ev.delistedLines ? kpi('Delisted (last value, not counted)', 'Rs ' + num(ev.delistedValue), 'DELISTED', `${ev.delistedLines} share line(s) · a checker decides`) : null, kpi('Status', ev.conflict ? 'NOT VERIFIED' : LABEL[ev.status], ev.conflict ? 'ACTION' : ev.status, ev.conflict ? `${ev.unauthCount} entr${ev.unauthCount > 1 ? 'ies' : 'y'} not authorised` : '')),
    el('div', { class: 'sub', text: 'Margin on Sanction' }), gauge(ev.marginPct, bad(ev.marginPct)), ev.osMarginPct != null ? [el('div', { class: 'sub', text: 'Margin on Outstanding balance' }), gauge(ev.osMarginPct, bad(ev.osMarginPct))] : null,
    ev.exposureText ? el('div', { class: 'sub', text: ev.exposureText }) : null,
    el('div', { class: 'alert ' + ev.status }, el('span', { text: ev.status === 'ACTION' ? '⚠' : ev.status === 'OK' ? '✔' : 'ℹ' }), el('span', { text: ev.actionText }))),
    ev.conflict ? el('div', { class: 'panel conflict' }, el('div', { class: 'alert ACTION' }, el('span', { text: '⚠' }), el('span', { text: ev.conflictText })),
      table([{ t: 'Sr' }, { t: 'Share Company' }, { t: 'Units', n: 1 }, { t: 'Entry Rate', n: 1 }, { t: 'Entry Value', n: 1 }, { t: 'Entered by (maker)' }, { t: 'Entry date' }, { t: 'Status' }],
        ev.unauthorised.map(u => el('tr', {}, el('td', { text: u.SrNo }), el('td', { text: u.ShareCo }), el('td', { class: 'n', text: num(u.ShareUnit, 0) }), el('td', { class: 'n', text: num(u.ShareAmt) }), el('td', { class: 'n', text: num(u.TotShareAmt) }), el('td', { text: u.MakerName || '' }), el('td', { text: dt(u.Sancdt, false) }), el('td', {}, el('span', { class: 'chip ACTION', text: 'NOT AUTHORISED' })))))) : null,
    el('div', { class: 'panel' }, el('h3', { text: 'Share lines – price, LTV and Margin for every entry, on sanction and on outstanding' }), table([{ t: 'Sr' }, { t: 'Share Company' }, { t: 'Units', n: 1 }, { t: 'Entry Rate', n: 1 }, { t: 'Entry Value', n: 1 }, { t: 'Latest Price', n: 1 }, { t: 'Price As Of' }, { t: 'Market Value', n: 1 },
      { t: 'Sanction Share', n: 1 }, { t: 'LTV % (Sanction)', n: 1 }, { t: 'Margin % (Sanction)', n: 1 }, { t: 'O/S Share', n: 1 }, { t: 'LTV % (O/S)', n: 1 }, { t: 'Margin % (O/S)', n: 1 }, { t: 'LTV % (Exposure)', n: 1 }, { t: 'Margin % (Exposure)', n: 1 }, { t: 'Status / History' }], lineRows),
      el('p', { class: 'sub', text: 'LTV = amount ÷ share value. Margin = 100 − LTV. Worked out on the Sanctioned amount and on the Outstanding balance (O/S); each amount is attributed to the lines pro rata to their entry value. Delisted shares and shares with no price are shown but not counted.' })),
    el('div', { class: 'panel' }, el('h3', { text: `Entry history – all changes, latest first (${hist.length})` }), entryHistoryTable(hist)));
}

/* ---------- tab 2: all accounts + consolidated ---------- */
function allTab() {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }); let status = 'ALL', q = '';
  const sel = el('select', { class: 'in' }, ['ALL', 'ACTION', 'OK', 'NOSANCTION', 'NOPRICE', 'DELISTED', 'UNAUTH'].map(s => el('option', { value: s, text: s === 'ALL' ? 'All statuses' : s === 'DELISTED' ? 'Holding delisted shares' : LABEL[s] })));
  const search = el('input', { class: 'in', placeholder: 'Filter by customer, account, branch or share company…' });
  const load = async () => {
    msg.classList.add('hidden');
    try {
      const d = await api('/api/accounts?' + qs({ status, q })), t = d.totals;
      const rows = d.accounts.flatMap(a => [el('tr', { class: 'click' + (a.conflict ? ' conflictrow' : ''), onclick: () => { pendingAccount = { br: String(a.BrCode), prd: prd(a.AcNo), ac: acn(a.AcNo) }; activeTab = 'accounts'; shell(); } },
        el('td', { text: a.BrCode }), el('td', { text: prd(a.AcNo) }), el('td', { text: acn(a.AcNo) }), el('td', { text: a.CustName }), el('td', { class: 'n', text: num(a.sanction) }), el('td', { class: 'n', text: a.outstanding == null ? '' : num(a.outstanding) }), el('td', { class: 'n', text: num(a.shareValue) }),
        el('td', { class: 'n', text: pct(a.coverSancPct) }), el('td', { class: 'n', text: pct(a.coverOsPct) }), el('td', { class: 'n', text: pct(a.ltvPct) }), el('td', { class: 'n' + (bad(a.marginPct) ? ' neg' : ''), text: pct(a.marginPct) }), el('td', { class: 'n', text: pct(a.osLtvPct) }), el('td', { class: 'n' + (bad(a.osMarginPct) ? ' neg' : ''), text: pct(a.osMarginPct) }),
        el('td', { class: 'n', text: a.exposure == null ? '' : num(a.exposure) + (a.exposureBasis === 'O' ? ' (O/S)' : ' (Sanc.)') }), el('td', { class: 'n' + (bad(a.expMarginPct) ? ' neg' : ''), text: pct(a.expMarginPct) }),
        el('td', { class: 'n', text: a.delistedLines ? num(a.delistedValue) : '' }), el('td', { text: `${a.linesPriced}/${a.linesTotal}` }), el('td', {}, chip(a.status), a.conflict ? el('span', { class: 'chip ACTION', text: 'NOT VERIFIED' }) : null)),
        a.conflict ? el('tr', { class: 'conflictnote' }, el('td', { colspan: 18 }, el('b', { text: `Conflict – ${a.unauthCount} entr${a.unauthCount > 1 ? 'ies' : 'y'} still NOT AUTHORISED, so this account cannot be verified: ` }), (a.unauthorised || []).map(u => `Sr ${u.SrNo} ${u.ShareCo} (${num(u.ShareUnit, 0)} units${u.MakerName ? ', entered by ' + u.MakerName : ''}${u.Sancdt ? ' on ' + dt(u.Sancdt, false) : ''})`).join(' · '))) : null]);
      const brRows = d.branches.map(b => el('tr', {}, el('td', { text: b.br }), el('td', { class: 'n', text: b.accounts }), el('td', { class: 'n', text: num(b.sanctioned) }), el('td', { class: 'n', text: num(b.outstanding) }), el('td', { class: 'n', text: num(b.shareValue) }), el('td', { class: 'n', text: pct(b.coverSancPct) }), el('td', { class: 'n', text: pct(b.coverOsPct) }),
        el('td', { class: 'n', text: pct(b.marginPct) }), el('td', { class: 'n', text: pct(b.osMarginPct) }), el('td', { class: 'n' + (b.action ? ' neg' : ''), text: b.action }), el('td', { class: 'n', text: b.delistedValue ? num(b.delistedValue) : '' })));
      out.replaceChildren(el('div', { class: 'kpis' }, kpi('Accounts', t.accounts, '', `${t.lines} share lines`), kpi('Total share market value – SharMktVal (all listed shares)', 'Rs ' + num(t.shareValue)), kpi('Total sanctioned', 'Rs ' + num(t.sanctioned), '', `SharMktVal = ${pct(t.coverSancPct)} of sanctioned`), kpi('Total outstanding', 'Rs ' + num(t.outstanding), '', `SharMktVal = ${pct(t.coverOsPct)} of outstanding`),
          kpi('Overall LTV / Margin – on Sanction', t.ltvPct == null ? 'n/a' : `${pct(t.ltvPct)} / ${pct(t.marginPct)}`), kpi('Overall LTV / Margin – on Outstanding', t.osLtvPct == null ? 'n/a' : `${pct(t.osLtvPct)} / ${pct(t.osMarginPct)}`),
          kpi('Outstanding exposure (higher of sanction / outstanding)', 'Rs ' + num(t.exposure), '', t.expLtvPct == null ? '' : `LTV ${pct(t.expLtvPct)} / Margin ${pct(t.expMarginPct)}`), kpi('Margin OK', t.ok, 'OK'), kpi('Action required', t.action, t.action ? 'ACTION' : 'OK'), kpi('Not verified – unauthorised entries', t.unverifiedAccounts, t.unverifiedAccounts ? 'ACTION' : 'OK', `${t.unauthLines} entr${t.unauthLines === 1 ? 'y' : 'ies'} waiting for a checker`), kpi('Delisted (last value, not counted)', 'Rs ' + num(t.delistedValue), t.delistedValue ? 'DELISTED' : '', `${t.delistedAccounts} account(s)`)),
        d.branches.length > 1 ? el('div', { class: 'panel' }, el('h3', { text: 'Consolidated by branch' }), table([{ t: 'Br' }, { t: 'Accounts', n: 1 }, { t: 'Sanctioned', n: 1 }, { t: 'Outstanding', n: 1 }, { t: 'Share Value', n: 1 }, { t: '% of Sanction', n: 1 }, { t: '% of O/S', n: 1 }, { t: 'Margin (Sanc.)', n: 1 }, { t: 'Margin (O/S)', n: 1 }, { t: 'Action', n: 1 }, { t: 'Delisted value', n: 1 }], brRows)) : '',
        el('div', { class: 'panel' }, el('div', { class: 'sub', text: `${d.matched} account(s) match${d.matched > d.shown ? ` (first ${d.shown} shown)` : ''}. Click a row to open the account.` }),
          table([{ t: 'Br' }, { t: 'Prd' }, { t: 'Ac No' }, { t: 'Customer' }, { t: 'Sanctioned', n: 1 }, { t: 'Outstanding', n: 1 }, { t: 'Share Value', n: 1 }, { t: 'Value % Sanc.', n: 1 }, { t: 'Value % O/S', n: 1 }, { t: 'LTV % (Sanction)', n: 1 }, { t: 'Margin % (Sanction)', n: 1 }, { t: 'LTV % (O/S)', n: 1 }, { t: 'Margin % (O/S)', n: 1 }, { t: 'Outstanding Exposure (higher)', n: 1 }, { t: 'Margin % (Exposure)', n: 1 }, { t: 'Delisted value', n: 1 }, { t: 'Priced' }, { t: 'Status' }], rows)));
    } catch (e) { out.replaceChildren(); err(msg, e); }
  };
  sel.addEventListener('change', () => { status = sel.value; load(); });
  autocomplete(search, t => api('/api/suggest/accounts?' + qs({ q: t })).then(r => r.items), acctRender, it => { search.value = it.CustName || acn(it.AcNo); q = search.value; load(); });
  search.addEventListener('input', debounce(() => { q = search.value.trim(); load(); }, 500));
  content.append(pxBar(), el('div', { class: 'bar' }, head('All Accounts', `Every account with share security and the consolidated totals, using the latest prices. ${priceNote()}.`),
    dlMenu('Download full report', f => `/api/accounts/report?${qs({ format: f, status, q })}`)), el('div', { class: 'panel' }, el('div', { class: 'grid', 'data-cols': 2 }, el('div', {}, el('label', { class: 'l', text: 'Search' }), search), el('div', {}, el('label', { class: 'l', text: 'Status' }), sel))), msg, out);
  liveFn = load; load();
}


/* ---------- tab: LTV & Margin Summary (11-12-2026) ---------- */
// Only Br, Prd Cd, Ac No, Sanctioned, latest Outstanding (CoreBalance Balance4), total share market value, LTV and Margin on sanction and on outstanding.
let ltvSub = 'one';
const LTV_HEADS = [{ t: 'Br Code' }, { t: 'Prd Cd' }, { t: 'Ac No' }, { t: 'Sanctioned Amount', n: 1 }, { t: 'Latest Outstanding (CoreBalance Balance4)', n: 1 }, { t: 'Total Share Market Value', n: 1 }, { t: 'LTV % on Sanction', n: 1 }, { t: 'Margin % on Sanction', n: 1 }, { t: 'LTV % on Outstanding', n: 1 }, { t: 'Margin % on Outstanding', n: 1 }];
const ltvCells = r => [el('td', { text: r.BrCode }), el('td', { text: r.PrdCd }), el('td', { text: r.AcNoShort }), el('td', { class: 'n', text: num(r.SancAmt) }), el('td', { class: 'n', text: r.Outstanding == null ? '-' : num(r.Outstanding) }), el('td', { class: 'n', text: num(r.ShareValue) }),
  el('td', { class: 'n', text: pct(r.LtvSancPct) }), el('td', { class: 'n' + (bad(r.MarginSancPct) ? ' neg' : ''), text: pct(r.MarginSancPct) }), el('td', { class: 'n', text: pct(r.LtvOsPct) }), el('td', { class: 'n' + (bad(r.MarginOsPct) ? ' neg' : ''), text: pct(r.MarginOsPct) })];
function ltvTab() {
  const subs = el('div', { class: 'subtabs' }), body = el('div');
  const draw = () => { liveFn = null; subs.replaceChildren(...[['one', 'Individual account'], ['all', 'Complete report – all accounts']].map(([k, t]) => el('button', { class: k === ltvSub ? 'active' : '', text: t, onclick: () => { ltvSub = k; draw(); } }))); body.replaceChildren(); (ltvSub === 'one' ? ltvOnePane : ltvAllPane)(body); };
  content.append(pxBar(), head('LTV & Margin Summary', `Sanctioned amount, latest outstanding, total share market value, LTV and Margin on sanction and on outstanding. Margin below ${meta.limit}% is in red. ${priceNote()}.`), subs, body); draw();
}
function ltvOnePane(host) {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }); let last = null, sig = '';
  const show = async (a, live) => {
    msg.classList.add('hidden');
    try {
      const d = await api('/api/ltv/account?' + qs(a)), now = JSON.stringify(d); if (live && now === sig) return; sig = now; const r = d.row;
      out.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', {}, el('h3', { text: d.custName || '(customer not found in core banking)' }), el('div', { class: 'sub', text: `Br ${r.BrCode} · Prd ${r.PrdCd} · Ac ${r.AcNoShort} · outstanding ${r.Outstanding == null ? 'not available' : 'as of ' + (dt(r.OsDate, false) || '-')} · share prices: ${d.priceBasisLabel}` })),
        dlMenu('Download report', f => `/api/ltv/account/report?${qs({ ...a, format: f })}`)), table(LTV_HEADS, [el('tr', {}, ltvCells(r))])));
    } catch (e) { sig = ''; out.replaceChildren(); err(msg, e); }
  };
  const picker = accountPicker(async a => { last = a; out.replaceChildren(el('div', { class: 'sub', text: 'Loading…' })); await show(a); }, 'Show');
  host.append(el('div', { class: 'panel' }, el('div', { class: 'sub', text: 'Enter the Br Code, Prd Cd and Ac No (or search by customer name).' }), picker.node, msg), out);
  liveFn = async () => { if (last) await show(last, true); };
}
function ltvAllPane(host) {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }); let sig = '';
  const load = async () => {
    msg.classList.add('hidden');
    try {
      const d = await api('/api/ltv/all'), now = JSON.stringify(d); if (now === sig) return; sig = now; const t = d.totals;
      const tot = el('tr', { class: 'total' }, el('td', { text: 'TOTAL' }), el('td', { text: `${t.accounts} accounts`, colspan: 2 }), el('td', { class: 'n', text: num(t.SancAmt) }), el('td', { class: 'n', text: num(t.Outstanding) }), el('td', { class: 'n', text: num(t.ShareValue) }),
        el('td', { class: 'n', text: pct(t.LtvSancPct) }), el('td', { class: 'n', text: pct(t.MarginSancPct) }), el('td', { class: 'n', text: pct(t.LtvOsPct) }), el('td', { class: 'n', text: pct(t.MarginOsPct) }));
      out.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'sub', text: `${d.rows.length} account(s), one after the other. Share prices: ${d.priceBasisLabel}.` }), table(LTV_HEADS, [...d.rows.map(r => el('tr', {}, ltvCells(r))), d.rows.length ? tot : null])));
    } catch (e) { sig = ''; out.replaceChildren(); err(msg, e); }
  };
  host.append(el('div', { class: 'bar' }, el('div', { class: 'sub', text: 'Complete report of all accounts.' }), dlMenu('Download full report', f => `/api/ltv/all/report?${qs({ format: f })}`)), msg, out);
  liveFn = load; load();
}

/* ---------- tab 3: account history (view and restore) ---------- */
function historyTab() {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }), note = el('div', { class: 'msg ok hidden' }); let last = null;
  const show = async a => {
    msg.classList.add('hidden');
    try {
      const d = await api('/api/account/history?' + qs(a)), acc = d.account, byUp = new Map(), ev = d.live, tlRoot = el('div', { class: 'ah-embed' });
      for (const l of d.lines) { if (!byUp.has(l.UploadId)) byUp.set(l.UploadId, []); byUp.get(l.UploadId).push(l); }
      const lineTable = ls => table([{ t: 'Sr' }, { t: 'Share Company' }, { t: 'Units', n: 1 }, { t: 'Entry Rate', n: 1 }, { t: 'Price Used', n: 1 }, { t: 'Price Effdate' }, { t: 'Market Value', n: 1 }, { t: 'LTV % (Sanction)', n: 1 }, { t: 'Margin % (Sanction)', n: 1 }, { t: 'LTV % (O/S)', n: 1 }, { t: 'Margin % (O/S)', n: 1 }, { t: 'Status' }],
        ls.map(l => el('tr', {}, el('td', { text: l.SrNo }), el('td', { text: l.ShareCo }), el('td', { class: 'n', text: num(l.ShareUnit, 0) }), el('td', { class: 'n', text: num(l.EntryRate) }), el('td', { class: 'n', text: num(l.PriceUsed) }), el('td', { text: dt(l.PriceEffdate) }), el('td', { class: 'n', text: l.LineStatus === 'DELISTED' ? 'last ' + num(l.LastRecordedValue) : num(l.MarketValue) }),
          el('td', { class: 'n', text: pct(l.LtvPct) }), el('td', { class: 'n', text: pct(l.MarginPct) }), el('td', { class: 'n', text: pct(l.OsLtvPct) }), el('td', { class: 'n', text: pct(l.OsMarginPct) }), el('td', {}, chip(l.LineStatus, LINE)))));
      const snapRow = (s, i) => {
        const det = el('tr', { class: 'hidden' }, el('td', { colspan: 12 }, el('div', { class: 'msg info' }, `Upload #${s.UploadId} · ${dt(s.UploadedAt)} · ${s.UploadedByName} · ${s.FileName}${s.UploadStatus === 'DELETED' ? ` · DELETED ${dt(s.DeletedAt)} by ${s.DeletedByName}: ${s.DeleteReason}` : ''}`, el('br'), s.ActionText || ''), lineTable(byUp.get(s.UploadId) || [])));
        const row = el('tr', { class: 'click' + (s.UploadStatus === 'DELETED' ? ' gone' : ''), onclick: () => det.classList.toggle('hidden') }, el('td', { text: '#' + s.UploadId }), el('td', { text: dt(s.UploadedAt) }), el('td', { text: s.UploadedByName }), el('td', { class: 'n', text: num(s.SancAmt) }), el('td', { class: 'n', text: num(s.OutstandingAmt) }), el('td', { class: 'n', text: num(s.ShareValue) }), el('td', { class: 'n', text: pct(s.LtvPct) }),
          el('td', { class: 'n' + (bad(s.MarginPct) ? ' neg' : ''), text: pct(s.MarginPct) }), el('td', { class: 'n', text: pct(s.OsLtvPct) }), el('td', { class: 'n' + (bad(s.OsMarginPct) ? ' neg' : ''), text: pct(s.OsMarginPct) }), el('td', {}, chip(s.Status), s.UploadStatus === 'DELETED' ? chip('DELETED') : null), el('td', {}, el('button', { class: 'btn alt sm', type: 'button', text: 'View', onclick: e => { e.stopPropagation(); det.classList.toggle('hidden'); } })));
        return [row, det];
      };
      const restore = d.canRestore ? async h => {
        if (!confirm(`Restore this entry as a NEW PENDING entry?\n\n${h.ShareCo} · ${num(h.ShareUnit, 0)} units (from history line #${h.HistId}, ${dt(h.ActionAt)})\n\nIt will be priced at today's uploaded price and a checker must authorize it in the Share Security portal.`)) return;
        try { const r = await api('/api/account/restore', { method: 'POST', json: { histId: h.HistId } }); note.className = 'msg ok'; note.textContent = r.message; await show(a); } catch (e) { err(msg, e); }
      } : null;
      const liveRows = ev ? [el('tr', {}, el('td', { text: 'NOW' }), el('td', { text: 'live' }), el('td', { text: 'latest prices' }), el('td', { class: 'n', text: num(ev.sanction) }), el('td', { class: 'n', text: num(ev.outstanding) }), el('td', { class: 'n', text: num(ev.shareValue) }), el('td', { class: 'n', text: pct(ev.ltvPct) }), el('td', { class: 'n' + (bad(ev.marginPct) ? ' neg' : ''), text: pct(ev.marginPct) }),
        el('td', { class: 'n', text: pct(ev.osLtvPct) }), el('td', { class: 'n' + (bad(ev.osMarginPct) ? ' neg' : ''), text: pct(ev.osMarginPct) }), el('td', {}, chip(ev.status)), el('td', {}))] : [];
      out.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', {}, el('h3', { text: acc.custName || '(customer not found)' }), el('div', { class: 'sub', text: `Br ${acc.br} · Prd ${acc.prd} · Ac ${acc.ac} · ${d.snaps.length} upload(s) on record. Click a row to view it.` })),
        dlMenu('Download with history', f => `/api/account/report?${qs({ ...a, format: f })}`)),
        el('h3', { text: 'LTV and Margin at every price upload' }), d.snaps.length || ev ? table([{ t: 'Upload' }, { t: 'Date & Time' }, { t: 'By' }, { t: 'Sanctioned', n: 1 }, { t: 'Outstanding', n: 1 }, { t: 'Share Value', n: 1 }, { t: 'LTV % (Sanction)', n: 1 }, { t: 'Margin % (Sanction)', n: 1 }, { t: 'LTV % (O/S)', n: 1 }, { t: 'Margin % (O/S)', n: 1 }, { t: 'Status' }, { t: '' }], [...liveRows, ...d.snaps.flatMap(snapRow)]) : el('p', { class: 'sub', text: 'No price upload has been recorded for this account yet.' })),
        el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('h3', { text: 'Account timeline – who changed what and when, with the LTV % and Margin % at that moment' }), el('button', { class: 'btn alt sm', type: 'button', text: 'Open in a separate window ⧉', onclick: () => window.AccountHistory.openWindow(a) })), tlRoot),
        el('div', { class: 'panel' }, el('h3', { text: `Entry history – every change, latest first (${(d.entryHistory || []).length})` }), el('div', { class: 'sub', text: d.canRestore ? 'Click a line to view it. “Restore” re-creates an entry as a new pending entry (a checker then authorizes it).' : 'Click a line to view it.' }), entryHistoryTable(d.entryHistory || [], true, restore)));
      window.AccountHistory.load(tlRoot, a).catch(() => {});
    } catch (e) { out.replaceChildren(); err(msg, e); }
  };
  const picker = accountPicker(async a => { last = a; note.classList.add('hidden'); out.replaceChildren(el('div', { class: 'sub', text: 'Loading…' })); await show(a); }, 'Show history');
  content.append(pxBar(), head('Account History', 'Every price upload is stored per account (sanction, outstanding, share value, LTV, margin and the price of each share), together with every change made to its entries.'), el('div', { class: 'panel' }, picker.node, msg, note), out);
  liveFn = async () => { if (last) await show(last); };
  if (pendingAccount) { last = pendingAccount; picker.set(pendingAccount); picker.fire(); pendingAccount = null; }
}

/* ---------- tab 4: market data (dropdown of every uploaded file, grouped by date) ---------- */
function marketTab() {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }), hist = el('div'), chg = el('div'); let uploadId = '', sheet = '';
  const upSel = el('select', { class: 'in' });
  const COLS = [['Symbol', r => r.Symbol], ['ISIN', r => r.Isin || ''], ['Uploaded (Date & Time)', r => dt(r.UploadedAt)], ['Direction (>)', r => ({ '+': '▲ +', '-': '▼ -', '=': '= ' })[r.Direction] || r.Direction || ''], ['Kind', r => ({ PRIMARY: 'Price taken from this row', INDEX: 'Index', DISPLAY: 'Shown only (same share on the other sheet)', OTHER: 'Other sheet' })[r.RowKind] || ''], ['Company', r => (r.ShareCo || '').trim() || 'not in the company list'], ['Last', r => num(r.LastPx), 1], ['% Chng', r => num(r.PctChng), 1], ['% 7d', r => num(r.Pct7d), 1], ['% 30d', r => num(r.Pct30d), 1], ['30d Close', r => num(r.Cls30d), 1], ['P Close', r => num(r.PrevClose), 1],
    ['Open', r => num(r.OpenPx), 1], ['High', r => num(r.HighPx), 1], ['Low', r => num(r.LowPx), 1], ['Volume', r => num(r.Volume, 0), 1], ['Mkt Cap', r => num(r.MktCap, 0), 1], ['Cap Type', r => r.CapType], ['52w Hi', r => num(r.Hi52), 1], ['52w Lo', r => num(r.Lo52), 1], ['Delivery %', r => num(r.DelivPct), 1], ['Sheet', r => r.SheetName], ['Other', r => r.ExtraJson || '']];
  const loadFiles = async () => {
    const d = await api('/api/market/files'), byDay = new Map();
    for (const f of d.files) { const day = dt(f.UploadedAt, false); if (!byDay.has(day)) byDay.set(day, []); byDay.get(day).push(f); }
    const keep = upSel.value;
    upSel.replaceChildren(el('option', { value: '', text: 'Latest active upload' }), ...[...byDay.entries()].map(([day, fs]) => el('optgroup', { label: day }, fs.map(f => el('option', { value: f.UploadId, text: `${f.FileName} — ${dt(f.UploadedAt)} (#${f.UploadId}, ${f.FileType || 'XLSX'}, ${f.UploadedByName})${f.Status === 'DELETED' ? ' — DELETED' : ''}` })))));
    upSel.value = keep || uploadId;
  };
  const load = async () => {
    msg.classList.add('hidden');
    try {
      const d = await api('/api/market?' + qs({ uploadId }));
      if (!d.upload) return out.replaceChildren(el('div', { class: 'panel sub', text: 'No price file has been uploaded yet.' }));
      // NSE and BSE rows of the file are shown in separate views (All = both together)
      const sheets = [...new Set(d.rows.map(r => String(r.SheetName || '').trim()).filter(Boolean))].sort((a, b) => (a === 'NSE' ? -1 : b === 'NSE' ? 1 : a.localeCompare(b)));
      if (sheet !== 'ALL' && !sheets.includes(sheet)) sheet = sheets.includes('NSE') ? 'NSE' : (sheets[0] || 'ALL');
      const shown = sheet === 'ALL' ? d.rows : d.rows.filter(r => String(r.SheetName || '').trim() === sheet);
      const sheetBar = el('div', { class: 'bar', style: 'gap:8px;margin:8px 0' }, ...[...sheets, 'ALL'].map(s => el('button', { class: 'btn' + (s === sheet ? '' : ' alt') + ' sm', type: 'button', text: s === 'ALL' ? 'All sheets' : s + ' list', onclick: () => { sheet = s; load(); } })));
      const rows = shown.map(r => el('tr', { class: 'click', onclick: () => history(r) }, COLS.map(c => el('td', { class: (c[2] ? 'n' : '') + (c[0] === 'Company' && !(r.ShareCo || '').trim() ? ' neg' : ''), text: c[1](r) }))));
      out.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'sub', text: `${d.upload.FileName} · uploaded ${dt(d.upload.UploadedAt)} by ${d.upload.UploadedByName} · upload #${d.upload.UploadId}${d.upload.Status === 'DELETED' ? ' · DELETED (kept in the archive)' : ''} · ${shown.length} row(s)${sheet === 'ALL' ? '' : ' of the ' + sheet + ' sheet'}. Click a row for that company's price history.` }), sheetBar, table(COLS.map(c => ({ t: c[0], n: c[2] })), rows)));
    } catch (e) { out.replaceChildren(); err(msg, e); }
  };
  async function loadChanges() {
    try { const d = await api('/api/companies/history'); if (!d.rows.length) return chg.replaceChildren();
      chg.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Companies added / delisted by uploads' }), table([{ t: 'Date & Time' }, { t: 'Upload' }, { t: 'Event' }, { t: 'Symbol' }, { t: 'Company' }, { t: 'Last price', n: 1 }, { t: 'Note' }],
        d.rows.map(r => el('tr', {}, el('td', { text: dt(r.EventAt) }), el('td', { text: r.UploadId ? '#' + r.UploadId : '' }), el('td', {}, chip(r.Event === 'DELISTED' || r.Event === 'REMOVED' ? 'DELISTED' : 'ACTIVE', { DELISTED: r.Event, ACTIVE: r.Event })), el('td', { text: r.Symbol }), el('td', { text: r.Name }), el('td', { class: 'n', text: num(r.LastPrice) }), el('td', { text: r.Note || '' }))))));
    } catch {}
  }
  async function history(r) {
    const co = (r.ShareCo || '').trim(); if (!co) return hist.replaceChildren(el('div', { class: 'msg info', text: `${r.Symbol} is not in the company list, so no price history is kept for it.` }));
    try { const d = await api('/api/market/history?' + qs({ company: co }));
      const rows = d.rows.map((x, i) => { const p = d.rows[i + 1], ch = p ? (x.SharMktVal - p.SharMktVal) / p.SharMktVal * 100 : null; return el('tr', {}, el('td', { text: dt(x.Effdate) }), el('td', { class: 'n', text: num(x.SharMktVal) }), el('td', { class: 'n ' + (ch == null ? '' : ch < 0 ? 'neg' : 'pos'), text: ch == null ? '' : pct(ch) }), el('td', { text: x.UploadId ? '#' + x.UploadId : '' }), el('td', { text: x.UploadedByName || '' })); });
      hist.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: `Price history – ${co}` }), table([{ t: 'Effdate' }, { t: 'SharMktVal', n: 1 }, { t: 'Change vs previous', n: 1 }, { t: 'Upload' }, { t: 'By' }], rows)));
      hist.scrollIntoView({ behavior: 'smooth' }); } catch (e) { err(msg, e); }
  }
  upSel.addEventListener('change', () => { uploadId = upSel.value; load(); });
  content.append(el('div', { class: 'bar' }, head('Market Data', 'All columns of every uploaded file. Choose a file from the list (grouped by date). Price history comes from ShareMarketValue.'), el('a', { class: 'btn', text: 'Download Excel', href: '#', onclick: e => { e.currentTarget.href = '/api/market/report?' + qs({ uploadId }); } })),
    el('div', { class: 'panel' }, el('label', { class: 'l', text: 'Uploaded file (date and time shown beside each file name)' }), upSel), msg, out, hist, chg);
  liveFn = async () => { await loadFiles(); await load(); await loadChanges(); };
  loadFiles().then(load).then(loadChanges).catch(e => err(msg, e));
}

/* ---------- tab 5: delisted shares ---------- */
function delistedTab() {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' });
  const LBL = { UNDER_REVIEW: 'Under review', REPLACE_SHARE: 'Replace with another share', RECOVER_LOAN: 'Recover / reduce the loan', KEEP_EXCLUDED: 'Keep, excluded from calculations', DELETE_ENTRY: 'Delete the entry' };
  const load = async () => {
    msg.classList.add('hidden');
    try {
      const d = await api('/api/delisted');
      const rows = d.lines.map(l => {
        const dec = el('select', { class: 'in' }, d.decisions.map(x => el('option', { value: x, text: LBL[x] }))), note = el('input', { class: 'in', placeholder: 'Note (required except "Under review")', maxlength: 300, value: l.Note || '' });
        if (l.Decision) dec.value = l.Decision;
        const save = el('button', { class: 'btn sm', type: 'button', text: 'Save decision', onclick: async () => { try { await api('/api/delisted/review', { method: 'POST', json: { br: l.BrCode, acNo: l.AcNo, sr: l.SrNo, decision: dec.value, note: note.value } }); await load(); } catch (e) { err(msg, e); } } });
        return el('tr', {}, el('td', { text: l.BrCode }), el('td', { text: `${prd(l.AcNo)}/${acn(l.AcNo)}` }), el('td', { text: l.CustName }), el('td', { text: l.SrNo }), el('td', { text: l.ShareCo }), el('td', { class: 'n', text: num(l.ShareUnit, 0) }), el('td', { class: 'n', text: num(l.LastPrice) }), el('td', { text: dt(l.LastPriceAt) }), el('td', { class: 'n', text: num(l.LastRecordedValue) }), el('td', { text: dt(l.DelistedOn, false) }),
          d.canDecide ? [el('td', {}, dec), el('td', {}, note), el('td', {}, save)] : [el('td', { text: l.Decision ? LBL[l.Decision] : 'No decision yet' }), el('td', { text: l.Note || '' }), el('td', { text: l.DecidedByName ? `${l.DecidedByName} ${dt(l.DecidedAt)}` : '' })]);
      });
      out.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'sub', text: `${d.lines.length} share line(s) hold a delisted share. They are shown with the last recorded value but NOT counted in any total, LTV or margin. ${d.canDecide ? 'As a checker you decide what to do; the decision, who and when are recorded.' : 'Only checkers can record a decision.'}` }),
        d.lines.length ? table([{ t: 'Br' }, { t: 'Account' }, { t: 'Customer' }, { t: 'Sr' }, { t: 'Delisted share' }, { t: 'Units', n: 1 }, { t: 'Last price', n: 1 }, { t: 'As of' }, { t: 'Last value', n: 1 }, { t: 'Delisted on' }, { t: d.canDecide ? 'Decision' : 'Decision' }, { t: 'Note' }, { t: d.canDecide ? '' : 'Decided by' }], rows) : el('p', { class: 'msg ok', text: 'No entry holds a delisted share.' })));
    } catch (e) { out.replaceChildren(); err(msg, e); }
  };
  content.append(head('Delisted Shares', 'Shares that are no longer in the latest uploaded file. The Share Security portal shows the same list; to delete an entry use that portal.'), msg, out);
  liveFn = load; load();
}

/* ---------- tab 6: uploads, log and archive ---------- */
let upSub = 'upload';
function uploadsTab() {
  const body = el('div');
  const tabs = [['upload', 'Upload file'], ['log', 'Upload log'], ['archive', 'Archive (all files, also deleted)']];
  const draw = () => { liveFn = null; subs.replaceChildren(...tabs.map(([k, t]) => el('button', { class: k === upSub ? 'active' : '', text: t, onclick: () => { upSub = k; draw(); } }))); body.replaceChildren(); ({ upload: uploadPane, log: logPane, archive: archivePane })[upSub](body); };
  const subs = el('div', { class: 'subtabs' });
  content.append(head('Uploads & Archive', 'Upload the price file (Excel or CSV, once a day), see every upload, and keep every file - also deleted ones - in the archive for audit.'), subs, body); draw();
}
function uploadPane(body) {
  if (!user.canUpload) return body.replaceChildren(el('div', { class: 'panel' }, el('p', { class: 'msg info', text: 'You are not allowed to upload price files. The upload log and the archive show every upload.' })));
  const out = el('div'), msg = el('div', { class: 'msg hidden' }), today = el('div');
  const file = el('input', { type: 'file', accept: '.xlsx,.csv', class: 'hidden' }), pick = el('span', { class: 'sub', text: 'No file chosen' });
  const go = el('button', { class: 'btn', text: 'Upload and update all prices', disabled: true });
  const drop = el('div', { class: 'drop' }, el('div', { text: 'Drop the price file or the Excel feed file (.xlsx or .csv) here, or' }), el('button', { class: 'btn alt', type: 'button', text: 'Choose file', onclick: () => file.click() }), el('div', {}, pick));
  let chosen = null;
  const paintToday = () => { const t = meta.uploadedToday; today.replaceChildren(t ? el('div', { class: 'msg warn', text: `Today's price file is already uploaded: upload #${t.UploadId} at ${dt(t.UploadedAt)} by ${t.UploadedByName}. Only one PRICE file (sheet with a Last column) can be applied per day; if it was wrong, delete it in the Upload log first. An Excel feed file (sheets with Symbol, Name, ISIN, P Close ...) can still be uploaded: it is stored in the table ShareExcelFeed, but its prices are applied only when no price file is active today.` }) : el('div', { class: 'msg info', text: 'No price file has been uploaded today yet. One file can be uploaded per day; the date and time of the upload become the Effdate of every price.' })); go.disabled = !chosen; };
  const set = f => { if (!f) return; if (!/\.(xlsx|csv)$/i.test(f.name)) { msg.className = 'msg err'; msg.textContent = 'Please choose an .xlsx or .csv file.'; return; } msg.className = 'msg hidden'; chosen = f; pick.textContent = `${f.name} (${(f.size / 1024).toFixed(0)} KB)`; paintToday(); };
  file.addEventListener('change', () => set(file.files[0]));
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); }); drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); set(e.dataTransfer.files[0]); });
  go.addEventListener('click', async () => {
    if (!chosen) return; if (!confirm(`Apply ${chosen.name}?\n\nEvery company's price gets a new dated record (Effdate = now), new companies are added, missing ones are marked delisted, every share entry gets the new price (earlier records are kept) and every account's LTV and Margin are recalculated and stored.\n\nOnly one file can be uploaded per day.`)) return;
    go.disabled = true; msg.className = 'msg info'; msg.textContent = 'Uploading and recalculating every account… please wait.'; out.replaceChildren();
    try {
      const r = await api('/api/upload', { method: 'POST', body: chosen, headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(chosen.name) } });
      msg.className = r.feedOnly && r.notApplied ? 'msg warn' : 'msg ok'; msg.textContent = r.feedOnly ? `Excel feed stored at ${dt(r.uploadedAt)}: ${r.feed.rows} shares (${r.feed.inserted} new, ${r.feed.updated} updated).${r.notApplied ? ' PRICES WERE NOT CHANGED: ' + r.notApplied : ''}` : r.feedPrices ? `Upload #${r.uploadId} applied at ${dt(r.uploadedAt)}: Excel feed stored and ${r.feedPrices.priced} prices refreshed in all portals.` : `Upload #${r.uploadId} applied at ${dt(r.uploadedAt)}.`; out.replaceChildren(r.feedOnly ? feedSummary(r) : uploadSummary(r)); chosen = null; pick.textContent = 'No file chosen'; file.value = '';
      meta = await api('/api/meta'); paintStamp(); paintToday();
    } catch (e) { err(msg, e); go.disabled = false; }
  });
  body.replaceChildren(el('div', { class: 'panel' }, today, drop, file, el('div', { class: 'bar' }, go), msg), out); paintToday();
  liveFn = async () => paintToday();
}
// the Excel feed table (dbo.ShareExcelFeed): what this upload wrote
function feedSummary(r) {
  const f = r.feed, parts = [];
  if (r.notApplied) parts.push(el('div', { class: 'msg warn', text: 'Prices, share entries, margins and reports were NOT changed: ' + r.notApplied }));
  parts.push(el('div', { class: 'msg info', text: `Saved in the table ShareExcelFeed with the upload date and time ${dt(r.uploadedAt)}. Key = Symbol + Name + ISIN: a share that was already there got its new figures and the new upload time, a new share was added.` }));
  parts.push(el('div', { class: 'kpis' }, kpi('Shares in file', f.rows), kpi('Added', f.inserted, f.inserted ? 'OK' : ''), kpi('Updated', f.updated), kpi('Skipped', f.skippedCount || 0, f.skippedCount ? 'NOPRICE' : '')));
  if ((f.sheets || []).length) parts.push(el('div', { class: 'msg info' }, el('b', { text: 'Sheets: ' }), f.sheets.map(x => `${x.sheet} (${x.rows} shares${x.duplicates ? ', ' + x.duplicates + ' repeated' : ''})`).join(', ')));
  if (f.skippedCount) parts.push(el('div', { class: 'msg warn' }, el('b', { text: 'Rows that could not be stored (no Symbol / Name / valid ISIN): ' }), (f.skipped || []).map(x => `${x.sheet} row ${x.row}${x.symbol ? ' ' + x.symbol : ''} - ${x.reason}`).join('; ')));
  return el('div', {}, ...parts);
}
function uploadSummary(r) {
  const n = r.notes || {}, parts = [];
  if (r.feed) parts.push(feedSummary(r));
  if (r.feedPrices) parts.push(el('div', { class: 'msg info', text: `Excel feed applied as a price upload: ${r.feedPrices.priced} share prices worked out as ${r.feedPrices.method} (sheet order ${r.feedPrices.sheetOrder}; the same share on the other sheet is kept for display only: ${r.feedPrices.otherSheetRows} rows)${r.feedPrices.noPrice ? '; ' + r.feedPrices.noPrice + ' without a price' : ''}. Shares that are not in the feed keep their last price. Every share entry was re-priced and every account's LTV and margin recalculated.` }));
  else if (r.rowsDisplay != null) parts.push(el('div', { class: 'msg info', text: `Shares priced from the file: ${r.rowsValid} (one price per ISIN, NSE sheet first). Rows kept for display only (the same share on the BSE sheet): ${r.rowsDisplay}. Company master updated: ${r.companiesAdded || 0} added, ${r.isinFilled || 0} ISIN filled, ${r.companiesRenamed || 0} renamed, ${r.symbolsChanged || 0} symbol changed.` }));
  if (r.history) parts.push(el('div', { class: r.history.archived ? 'msg info' : 'msg warn', text: r.history.archived ? `History copy written to LoanShareDB: ${r.history.dataRows} Excel rows and ${r.history.masterRows} company-master rows.` : `NOT copied to the history database: ${r.history.why}` }));
  parts.push(el('div', { class: 'kpis' }, kpi('Rows read', r.rowsInFile), kpi('Prices stored', r.rowsValid), kpi('Linked to companies', r.rowsLinked, 'OK'), kpi('Not linked', r.rowsUnmatched, r.rowsUnmatched ? 'NOSANCTION' : ''), kpi('No data (#N/A / empty)', r.rowsNoData, r.rowsNoData ? 'NOPRICE' : ''),
    kpi('New companies', r.companiesAdded, r.companiesAdded ? 'OK' : ''), kpi('Delisted', r.companiesDelisted, r.companiesDelisted ? 'DELISTED' : ''), kpi('Entries re-priced', (r.entriesRepriced || 0) + (r.pendingRepriced || 0)), kpi('Accounts evaluated', r.accountsEvaluated), kpi('Action required', r.accountsAction, r.accountsAction ? 'ACTION' : 'OK')));
  const list = (t, a, f = x => x, tone = 'info') => a && a.length ? el('div', { class: 'msg ' + tone }, el('b', { text: t + ': ' }), a.map(f).join(', ')) : null;
  parts.push(list('New companies added to the company list (now in both portals\' dropdowns)', n.added, x => x, 'ok'), list('Delisted (not in this file any more; shown with their last value, not counted)', n.delisted, x => x, 'warn'), list('Listed again', n.relisted, x => x, 'ok'),
    list('Symbols that could not be added or linked (no name in the file, or the name belongs to another symbol)', n.unmatched), list('Share Co in existing entries that matches no company', n.entriesWithoutCompany, x => x, 'warn'),
    list('Big price moves (10% or more) – please check the file', n.bigMovers, m => `${m.company} ${num(m.from)} → ${num(m.to)} (${m.pct}%)`), list('Name in file differs from the company list (linked by Symbol)', n.nameDiffers, d => `${d.symbol}: "${d.excel}" vs "${d.db}"`));
  if (n.listing && n.listing.partialFeed) parts.push(el('div', { class: 'msg info', text: 'Delisting is never done by a feed file: it holds only part of the market, so a share that is not in it simply keeps its last price.' }));
  else if (n.listing && !n.listing.allowed) parts.push(el('div', { class: 'msg warn', text: `Delisting was SKIPPED for this upload: the file covers only ${n.listing.coveragePct}% of the ${n.listing.listed} listed companies (needs at least the configured minimum), so a missing share is not treated as delisted.` }));
  if (r.rowsNoData) parts.push(el('div', { class: 'msg info', text: `${r.rowsNoData} row(s) had #N/A or an empty Last and were skipped. Sheets saved before their live stock data loaded contain only #N/A.` }));
  return el('div', { class: 'panel' }, el('h3', { text: `Upload #${r.uploadId} – ${dt(r.uploadedAt)} (${r.fileType || ''})` }), ...parts);
}
const upRows = (list, opt) => list.map(u => el('tr', { class: 'click' + (u.Status === 'DELETED' ? ' gone' : ''), onclick: () => opt.detail(u.UploadId) },
  el('td', { text: '#' + u.UploadId }), el('td', { text: dt(u.UploadedAt) }), el('td', { text: u.UploadedByName }), el('td', { text: u.FileName }), el('td', { text: u.FileType || 'XLSX' }), el('td', {}, chip(u.Status)), el('td', { class: 'n', text: u.RowsValid }), el('td', { class: 'n', text: u.RowsLinked }), el('td', { class: 'n', text: u.CompaniesAdded == null ? '' : u.CompaniesAdded }), el('td', { class: 'n', text: u.CompaniesDelisted == null ? '' : u.CompaniesDelisted }),
  el('td', { class: 'n', text: u.EntriesRepriced == null ? '' : u.EntriesRepriced }), el('td', { class: 'n', text: u.AccountsEvaluated }), el('td', { class: 'n' + (u.AccountsAction ? ' neg' : ''), text: u.AccountsAction }),
  ...(opt.archive ? [el('td', { text: u.Status === 'DELETED' ? `${dt(u.DeletedAt)} by ${u.DeletedByName || ''}` : '' }), el('td', { text: u.DeleteReason || '' }), el('td', {}, opt.canDownload && u.HasFile ? el('a', { class: 'btn alt sm', href: `/api/uploads/${u.UploadId}/file`, text: 'Download original', onclick: e => e.stopPropagation() }) : (u.HasFile ? '' : 'not stored'))] : [el('td', {}, opt.canDelete && u.Status === 'ACTIVE' ? el('button', { class: 'btn danger sm', type: 'button', text: 'Delete', onclick: e => { e.stopPropagation(); opt.del(u); } }) : null)])));
function logPane(body) { listPane(body, false); }
function archivePane(body) { listPane(body, true); }
function listPane(body, archive) {
  const out = el('div'), msg = el('div', { class: 'msg hidden' }), box = el('div'), search = el('input', { class: 'in', placeholder: 'Search by file, user or upload number…' });
  let text = '';
  const detail = async id => { try { const d = await api('/api/uploads/' + id), u = d.upload; out.replaceChildren(uploadSummary({ uploadId: u.UploadId, uploadedAt: u.UploadedAt, fileType: u.FileType, rowsInFile: u.RowsInFile, rowsValid: u.RowsValid, rowsNoData: u.RowsNoData, rowsDuplicate: u.RowsDuplicate, rowsLinked: u.RowsLinked, rowsUnmatched: u.RowsUnmatched, companiesAdded: u.CompaniesAdded, companiesDelisted: u.CompaniesDelisted, entriesRepriced: u.EntriesRepriced, accountsEvaluated: u.AccountsEvaluated, accountsAction: u.AccountsAction, feedPrices: (d.notes || {}).feedPrices, notes: d.notes || {} }));
    if (u.Status === 'DELETED') out.firstChild.append(el('div', { class: 'msg err', text: `DELETED ${dt(u.DeletedAt)} by ${u.DeletedByName} (${u.DeletedBy}). Reason: ${u.DeleteReason}` })); out.scrollIntoView({ behavior: 'smooth' }); } catch (e) { err(msg, e); } };
  const del = async u => {
    const reason = prompt(`Delete upload #${u.UploadId} (${u.FileName}, ${dt(u.UploadedAt)})?\n\nIt is archived (kept for audit) but its prices stop counting and every entry goes back to the previous upload's price.\n\nType the reason (required):`);
    if (reason == null) return; if (reason.trim().length < 5) return err(msg, new Error('Please give a reason of at least 5 characters. Nothing was deleted.'));
    if (!confirm(`Are you sure?\n\nUpload #${u.UploadId} will be marked DELETED (who, when and your reason are recorded) and moved to the archive. Its prices are removed, entries are re-priced to the previous upload, and companies added or delisted by it are reversed.\n\nDelete now?`)) return;
    try { const r = await api('/api/uploads/' + u.UploadId, { method: 'DELETE', json: { reason: reason.trim() } }); const x = r.removed; msg.className = 'msg ok'; msg.textContent = `Upload #${u.UploadId} deleted and archived: ${x.PricesRemoved} prices removed, ${x.EntriesRepriced} entries re-priced to the previous upload.`; out.replaceChildren(); meta = await api('/api/meta'); paintStamp(); await load(); } catch (e) { err(msg, e); }
  };
  const load = async () => {
    try { const d = await api('/api/uploads?' + qs({ q: text, scope: 'all' }));
      box.replaceChildren(table([{ t: 'Upload' }, { t: 'Date & Time (Effdate)' }, { t: 'By' }, { t: 'File' }, { t: 'Type' }, { t: 'Status' }, { t: 'Valid rows', n: 1 }, { t: 'Linked', n: 1 }, { t: 'New cos.', n: 1 }, { t: 'Delisted', n: 1 }, { t: 'Entries re-priced', n: 1 }, { t: 'Accounts', n: 1 }, { t: 'Action', n: 1 }, ...(archive ? [{ t: 'Deleted' }, { t: 'Reason' }, { t: 'Original file' }] : [{ t: '' }])], upRows(d.uploads, { archive, detail, del, canDelete: d.canDelete, canDownload: d.canDownload })));
    } catch (e) { err(msg, e); }
  };
  search.addEventListener('input', debounce(() => { text = search.value.trim(); load(); }, 400));
  body.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: archive ? 'Archive – every file ever uploaded, also deleted ones (kept for audit)' : 'Upload log – every upload; deleted ones are struck through and stay in the archive' }), search, msg, box), out);
  liveFn = load; load();
}


/* ---------- tab: DATA HISTORY (everything is copied to the history database LoanShareDB; read here and with the SQL commands below) ---------- */
const HIST_SQL = [
  ['Every upload ever made (uploaded / deleted events)', "SELECT HistId, UploadId, Event, EventAt, UploadedByName, FileName, RowsInFile, RowsPrimary, RowsDisplay, CompaniesAdded, CompaniesDelisted, EntriesRepriced, Reason\nFROM LoanShareDB.dbo.ShareUploadHistory\nORDER BY HistId DESC;"],
  ['One company over all uploads, by ISIN (Symbol, Name, ISIN, Previous Close of the ShareCompany table after each upload)', "SELECT UploadId, UploadedAt, Symbol, Name, Isin, PreviousClose, LastPrice, ListingStatus\nFROM LoanShareDB.dbo.ShareCompanyMasterHistory\nWHERE Isin = 'INE423A01024'\nORDER BY UploadId DESC;"],
  ['One company over all uploads, from the Excel rows (sheets NSE and BSE), with the date and time of each upload', "SELECT UploadId, UploadedAt, SheetName, RowKind, Symbol, Name, Isin, PrevClose, LastPx, PctChng, Volume\nFROM LoanShareDB.dbo.ShareUploadDataHistory\nWHERE Isin = 'INE423A01024'\nORDER BY UploadId DESC, SheetName;"],
  ['Everything one upload contained (change the UploadId)', "SELECT SheetName, RowKind, Symbol, Name, Isin, PrevClose, LastPx, NetChg, PctChng, Volume, MktCap, CapType\nFROM LoanShareDB.dbo.ShareUploadDataHistory\nWHERE UploadId = 1\nORDER BY SheetName, Symbol;"],
  ['Companies whose Previous Close or Last changed most between two uploads', "SELECT A.Isin, A.Name, B.PreviousClose AS OldPrevClose, A.PreviousClose AS NewPrevClose, A.PreviousClose - B.PreviousClose AS Diff\nFROM LoanShareDB.dbo.ShareCompanyMasterHistory A\nJOIN LoanShareDB.dbo.ShareCompanyMasterHistory B ON B.Isin = A.Isin\nWHERE A.UploadId = 2 AND B.UploadId = 1\nORDER BY ABS(A.PreviousClose - B.PreviousClose) DESC;"],
  ['Every change of any other table (latest first); change the table name', "SELECT HistId, ChangedAt, TableName, Action, RowKey, ActorHint, OldRow, NewRow\nFROM LoanShareDB.dbo.PortalDataHistory\nWHERE TableName = 'SecurityMaster'\nORDER BY HistId DESC;"],
  ['Full history of one row by its key (Action I = insert, U = update, D = delete, S = starting snapshot)', "SELECT HistId, ChangedAt, Action, RowKey, OldRow, NewRow\nFROM LoanShareDB.dbo.PortalDataHistory\nWHERE TableName = 'ShareCompany' AND RowKey LIKE '%INE423A01024%'\nORDER BY HistId;"],
  ['Everything that happened to the data on one day', "SELECT HistId, ChangedAt, TableName, Action, RowKey, ActorHint\nFROM LoanShareDB.dbo.PortalDataHistory\nWHERE ChangedAt >= '2026-12-02' AND ChangedAt < '2026-12-03'\nORDER BY HistId;"],
  ['How many changes each table has in the history', "SELECT TableName, COUNT(*) AS Changes, MAX(ChangedAt) AS LastChange\nFROM LoanShareDB.dbo.PortalDataHistory\nGROUP BY TableName\nORDER BY TableName;"],
  ['Look inside a changed row (the XML as columns)', "SELECT HistId, ChangedAt, NewRow.value('(/row/@ShareUnit)[1]', 'int') AS ShareUnit, NewRow.value('(/row/@ShareAmt)[1]', 'decimal(19,4)') AS ShareAmt\nFROM LoanShareDB.dbo.PortalDataHistory\nWHERE TableName = 'SecurityMaster' AND NewRow IS NOT NULL\nORDER BY HistId DESC;"],
  ["Everything the Share Value portal did, newest first (sign-ins, uploads, deletions, downloads, SQL runs, data-editor requests). CreatedAt is UTC: +5:30 = India time", "SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, UsrCode1, Action, EntityType, EntityKey, Details, IpAddress\nFROM LoanShareDB.dbo.SVAuditLog\nORDER BY AuditId DESC;"],
  ["What one user did (change the user code) - or remove the WHERE for everybody", "SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, Action, EntityType, EntityKey, Details\nFROM LoanShareDB.dbo.SVAuditLog\nWHERE UsrCode1 = 'EMP0001'\nORDER BY AuditId DESC;"],
  ["Sign-ins, sign-outs and failed sign-ins", "SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, UsrCode1, Action, IpAddress, Details\nFROM LoanShareDB.dbo.SVAuditLog\nWHERE Action IN ('LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'PASSWORD_CHANGED', 'PASSWORD_CHANGE_FAILED')\nORDER BY AuditId DESC;"],
  ["How many actions of each kind per day", "SELECT CONVERT(varchar(10), DATEADD(MINUTE, 330, CreatedAt), 120) AS Day, Action, COUNT(*) AS Times\nFROM LoanShareDB.dbo.SVAuditLog\nGROUP BY CONVERT(varchar(10), DATEADD(MINUTE, 330, CreatedAt), 120), Action\nORDER BY Day DESC, Action;"],
  ["Everything the Share Security Entry portal did (entries added, edited, authorized, deleted; sign-ins)", "SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, UsrCode1, UsrBrCode, Action, EntityType, EntityKey, Details, IpAddress\nFROM LoanShareDB.dbo.PortalAuditLog\nORDER BY AuditId DESC;"],
  ["Every change of a share entry: who, when, old and new values, remarks (both portals)", "SELECT HistId, ActionAt, ActionByName, Action, BrCode, AcNo, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, Remarks\nFROM LoanShareDB.dbo.SecurityMasterHistory\nORDER BY HistId DESC;"],
  ["The Excel feed table as it is now (Symbol, Name, ISIN, P Close, >, %Chng, %Yr Chng, Open, High, Low, Volume, Time + date and time of the last upload)", "SELECT Symbol, Name, Isin, PClose, Direction, PctChng, PctYrChng, OpenPx, HighPx, LowPx, Volume, QuoteTime, SheetName, UploadedAt, FirstUploadedAt, UploadedByName, FileName, UploadId\nFROM LoanShareDB.dbo.ShareExcelFeed\nORDER BY SheetName, Symbol;"],
  ["History of the Excel feed: every change of every row (I = first time, U = changed by a later upload, S = starting snapshot)", "SELECT HistId, ChangedAt, Action, RowKey, ActorHint,\n       OldRow.value('(/row/@PClose)[1]', 'decimal(24,6)') AS OldPClose, NewRow.value('(/row/@PClose)[1]', 'decimal(24,6)') AS NewPClose,\n       NewRow.value('(/row/@PctChng)[1]', 'decimal(24,6)') AS NewPctChng, NewRow.value('(/row/@UploadedAt)[1]', 'varchar(30)') AS UploadedAt\nFROM LoanShareDB.dbo.PortalDataHistory\nWHERE TableName = 'ShareExcelFeed'\nORDER BY HistId DESC;"],
  ["Price history of one company (every upload, also from the Excel feed)", "SELECT Effdate, SharMktVal\nFROM LoanShareDB.dbo.ShareMarketValue\nWHERE SrNo = 0 AND ShareUnit = 0 AND ShareCo = 'ADANI PORTS AND SPECIAL ECONOMIC ZONE LTD'\nORDER BY Effdate DESC;"],
  ["LTV and margin of one account at every upload (change Br and Ac No)", "SELECT S.UploadId, B.UploadedAt, S.SancAmt, S.OutstandingAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, S.Status\nFROM LoanShareDB.dbo.AccountMarginSnapshot S JOIN LoanShareDB.dbo.ShareUploadBatch B ON B.UploadId = S.UploadId\nWHERE S.BrCode = 1 AND RTRIM(S.AcNo) LIKE '%00001234%'\nORDER BY S.UploadId DESC;"],
  ["Companies added / delisted / relisted / renamed by uploads", "SELECT HistId, EventAt, UploadId, Event, Symbol, Name, Isin, LastPrice, Note\nFROM LoanShareDB.dbo.ShareCompanyHistory\nORDER BY HistId DESC;"],
  ["One account: every upload date from its last entry to today - sanction, outstanding, share value, LTV, margin and their change since the previous date (sql\\48)", "EXEC dbo.usp_AccountHistorySince @BrCode = 1, @AcNo = '132     000000000000061600000000';   -- change Br and the 32-character Ac No"],
  ["One account, one share: the price on every upload date and its change, value, LTV and margin of the line", "SELECT UploadedAt, ShareCo, PriceUsed, PriceChange, PriceChangePct, ShareUnit, MarketValue, ValueChange, LtvPct, LtvChange, MarginPct, MarginChange\nFROM dbo.vw_AccountShareDateHistory\nWHERE BrCode = 1 AND AcNo = '132     000000000000061600000000'\nORDER BY ShareCo, UploadedAt;"],
  ["Every upload with its original file (the bytes are not listed; download the original in the portal, tab Uploads & Archive)", "SELECT B.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, B.FileType, B.Status, B.DeletedAt, B.DeletedByName, B.DeleteReason, F.FileSizeBytes, F.FileHash\nFROM LoanShareDB.dbo.ShareUploadBatch B LEFT JOIN LoanShareDB.dbo.ShareUploadFile F ON F.UploadId = B.UploadId\nORDER BY B.UploadId DESC;"],
  ["Every change made with the Data editor and every request for one (who asked, who authorized, reason)", "SELECT ChangeId, ChangedAt, ChangedBy, TableName, Operation, RowKey, OldValues, NewValues, Reason FROM LoanShareDB.dbo.DbChangeLog ORDER BY ChangeId DESC;\nSELECT RequestId, RequestedAt, RequestedBy, TableName, Operation, Statement, AffectedRows, Reason, Status, DecidedBy, DecisionNote FROM LoanShareDB.dbo.DbChangeRequest ORDER BY RequestId DESC;"]
];
function dataHistoryTab() {
  const msg = el('div', { class: 'msg err hidden' }), status = el('div'), coBox = el('div'), upBox = el('div'), upData = el('div'), chBox = el('div'), cmdBox = el('div');
  const copy = async t => { try { await navigator.clipboard.writeText(t); return true; } catch { return false; } };
  const fail = e => { msg.textContent = e.message; msg.classList.remove('hidden'); };
  api('/api/history/status').then(d => status.replaceChildren(d.ok
    ? el('div', { class: 'msg info', text: `History database ${d.database}: ${d.uploads} upload event(s), ${d.dataRows} Excel rows, ${d.masterRows} company-master rows, ${d.changeRows} data changes (last ${d.lastChange ? dt(d.lastChange) : '-'}); ${d.triggers} history trigger(s) active in LoanShareDB.` })
    : el('div', { class: 'msg err', text: `The history database ${d.database} is not readable yet: ${d.error}. Run sql\\41_history_database_LoanShareDB.sql and sql\\42_history_capture.sql.` }))).catch(fail);

  // 1) a company over all uploads: type its name, symbol or ISIN
  const coIn = el('input', { class: 'in', placeholder: 'Type a company name, symbol or ISIN (e.g. INE423A01024)…' });
  coBox.append(el('div', { class: 'panel' }, el('h3', { text: 'Company history – Symbol, Name, ISIN, Previous Close after every upload' }), coIn, el('div', { id: 'coHistOut' })));
  const showCo = async c => {
    const out = document.getElementById('coHistOut');
    try { const d = await api('/api/history/company?' + qs({ q: c.Isin || c.Symbol || c.Name }));
      out.replaceChildren(table([{ t: 'Upload' }, { t: 'Date & Time' }, { t: 'Symbol' }, { t: 'Name' }, { t: 'ISIN' }, { t: 'Previous Close', n: 1 }, { t: 'Last', n: 1 }, { t: 'Status' }],
        d.rows.map(r => el('tr', {}, el('td', { text: '#' + r.UploadId }), el('td', { text: dt(r.UploadedAt) }), el('td', { text: r.Symbol }), el('td', { text: r.Name }), el('td', { text: r.Isin || '' }), el('td', { class: 'n', text: num(r.PreviousClose) }), el('td', { class: 'n', text: num(r.LastPrice) }), el('td', { text: r.ListingStatus || '' })))),
        el('h3', { text: 'The same company in the uploaded Excel rows (NSE sheet = price, BSE sheet = shown only)', style: 'margin-top:14px' }),
        table([{ t: 'Upload' }, { t: 'Sheet' }, { t: 'Kind' }, { t: 'Symbol' }, { t: 'ISIN' }, { t: 'Previous Close', n: 1 }, { t: 'Last', n: 1 }, { t: '% Chng', n: 1 }, { t: 'Volume', n: 1 }],
          d.data.map(r => el('tr', {}, el('td', { text: '#' + r.UploadId }), el('td', { text: r.SheetName || '' }), el('td', { text: r.RowKind || '' }), el('td', { text: r.Symbol }), el('td', { text: r.Isin || '' }), el('td', { class: 'n', text: num(r.PrevClose) }), el('td', { class: 'n', text: num(r.LastPx) }), el('td', { class: 'n', text: num(r.PctChng) }), el('td', { class: 'n', text: num(r.Volume, 0) })))));
    } catch (e) { fail(e); }
  };
  autocomplete(coIn, t => api('/api/suggest/companies?' + qs({ q: t })).then(r => r.items), coRender, c => { document.querySelector('.dh-co').value = c.Name; showCo(c); });
  coIn.classList.add('dh-co');

  // 2) uploads
  const loadUploads = async () => { try { const d = await api('/api/history/uploads');
    upBox.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Every upload (click a row to see all its Excel rows as stored in the history database)' }),
      table([{ t: 'Date & Time' }, { t: 'Upload' }, { t: 'Event' }, { t: 'By' }, { t: 'File' }, { t: 'Shares priced', n: 1 }, { t: 'Display-only rows', n: 1 }, { t: 'Added', n: 1 }, { t: 'Delisted', n: 1 }, { t: 'Re-priced', n: 1 }, { t: 'Reason' }],
        d.rows.map(r => el('tr', { class: 'click', onclick: () => showUpload(r.UploadId) }, el('td', { text: dt(r.EventAt) }), el('td', { text: '#' + r.UploadId }), el('td', { text: r.Event }), el('td', { text: r.ByName || r.UploadedByName || '' }), el('td', { text: r.FileName || '' }), el('td', { class: 'n', text: r.RowsPrimary ?? '' }), el('td', { class: 'n', text: r.RowsDisplay ?? '' }), el('td', { class: 'n', text: r.CompaniesAdded ?? '' }), el('td', { class: 'n', text: r.CompaniesDelisted ?? '' }), el('td', { class: 'n', text: r.EntriesRepriced ?? '' }), el('td', { text: r.Reason || '' }))))));
  } catch (e) { upBox.replaceChildren(); fail(e); } };
  const showUpload = async id => { try { const d = await api('/api/history/upload/' + id);
    upData.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: `Upload #${id} – ${d.rows.length} row(s) (first 2000)` }),
      table([{ t: 'Uploaded (Date & Time)' }, { t: 'Sheet' }, { t: 'Kind' }, { t: 'Symbol' }, { t: 'Name' }, { t: 'ISIN' }, { t: 'Previous Close', n: 1 }, { t: 'Last', n: 1 }, { t: '% Chng', n: 1 }, { t: 'Volume', n: 1 }, { t: 'Cap type' }],
        d.rows.map(r => el('tr', {}, el('td', { text: dt(r.UploadedAt) }), el('td', { text: r.SheetName || '' }), el('td', { text: r.RowKind || '' }), el('td', { text: r.Symbol }), el('td', { text: r.Name || '' }), el('td', { text: r.Isin || '' }), el('td', { class: 'n', text: num(r.PrevClose) }), el('td', { class: 'n', text: num(r.LastPx) }), el('td', { class: 'n', text: num(r.PctChng) }), el('td', { class: 'n', text: num(r.Volume, 0) }), el('td', { text: r.CapType || '' }))))));
    upData.scrollIntoView({ behavior: 'smooth' }); } catch (e) { fail(e); } };

  // 3) changes of every other table
  const tbSel = el('select', { class: 'in' }, el('option', { value: '', text: 'All tables' })), acSel = el('select', { class: 'in' }, ...[['', 'All actions'], ['I', 'Inserted'], ['U', 'Updated'], ['D', 'Deleted'], ['S', 'Starting snapshot']].map(([v, t]) => el('option', { value: v, text: t })));
  const keyIn = el('input', { class: 'in', placeholder: 'Row key contains…' }), txIn = el('input', { class: 'in', placeholder: 'Old / new row contains… (e.g. an ISIN or a name)' }), frIn = el('input', { class: 'in', type: 'date' }), toIn = el('input', { class: 'in', type: 'date' });
  const chOut = el('div');
  const loadChanges = async () => { try { const d = await api('/api/history/changes?' + qs({ table: tbSel.value, action: acSel.value, key: keyIn.value, text: txIn.value, from: frIn.value, to: toIn.value }));
    chOut.replaceChildren(el('div', { class: 'sub', text: `${d.rows.length} change(s) shown (newest 300). Click a row to see the old and the new row.` }), table([{ t: 'Date & Time' }, { t: 'Table' }, { t: 'Action' }, { t: 'Row key' }, { t: 'By' }],
      d.rows.map(r => { const det = el('tr', { class: 'hidden' }, el('td', { colspan: 5 }, el('pre', { class: 'sqlbox', text: `OLD: ${r.OldRow || '-'}\n\nNEW: ${r.NewRow || '-'}` })));
        const row = el('tr', { class: 'click', onclick: () => det.classList.toggle('hidden') }, el('td', { text: dt(r.ChangedAt) }), el('td', { text: r.TableName }), el('td', { text: { I: 'Inserted', U: 'Updated', D: 'Deleted', S: 'Snapshot' }[r.Action] || r.Action }), el('td', { text: r.RowKey || '' }), el('td', { text: r.ActorHint || '' }));
        const f = document.createDocumentFragment(); f.append(row, det); return f; })));
  } catch (e) { chOut.replaceChildren(); fail(e); } };
  api('/api/history/tables').then(d => tbSel.append(...d.rows.map(r => el('option', { value: r.TableName, text: `${r.TableName} (${r.Changes})` })))).catch(() => {});
  chBox.append(el('div', { class: 'panel' }, el('h3', { text: 'Change history of every other table (what it was, what it became)' }), el('div', { class: 'grp' }, tbSel, acSel, keyIn, txIn, frIn, toIn, el('button', { class: 'btn', text: 'Show', onclick: loadChanges })), chOut));

  // 4) the SQL commands
  cmdBox.append(el('div', { class: 'panel' }, el('h3', { text: 'SQL commands for the history (SSMS: server 127.0.0.1,1433, any database; the names already contain LoanShareDB)' }),
    ...HIST_SQL.map(([t, q]) => el('div', { class: 'cmd' }, el('div', { class: 'sub', text: t }), el('pre', { class: 'sqlbox', text: q }), el('button', { class: 'btn alt sm', text: 'Copy', onclick: async e => { const ok = await copy(q); e.currentTarget.textContent = ok ? 'Copied' : 'Select and copy'; } })))));
  content.append(el('div', { class: 'bar' }, head('Data History', 'Every upload and every change is kept in the history database LoanShareDB and never overwritten. Search it here or with the SQL commands at the bottom.')), msg, status, coBox, upBox, upData, chBox, cmdBox);
  loadUploads(); loadChanges();
}

/* ---------- tab 7: where the data is saved, SQL editor, change requests, change log ---------- */
// ready-made SQL commands (run in SSMS on 127.0.0.1,1433 -> LoanShareDB, or paste into the SQL editor below)
const LIB = [
  ['Share entries', [
    ['All entries of one account (change the Br Code and the account number)', "SELECT BrCode, RTRIM(AcNo) AS AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt, Sancdt, SancAmt, Status, MakerName, CheckerName\nFROM dbo.SecurityMaster\nWHERE BrCode = 2 AND SUBSTRING(AcNo, 20, 5) = '00001'\nORDER BY SrNo, Sancdt DESC;"],
    ['Current value of every share line (newest valuation of each line)', 'SELECT * FROM dbo.vw_SecurityCurrentValue ORDER BY BrCode, AcNo, SrNo;'],
    ['Entries waiting for authorization', "SELECT BrCode, RTRIM(AcNo) AS AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt, Sancdt, RTRIM(MakerName) AS Maker\nFROM dbo.SecurityMaster\nWHERE Status = 0\nORDER BY BrCode, AcNo, SrNo;"],
    ['All lines of one company in the whole bank', "SELECT BrCode, AcNo, SrNo, ShareCo, ShareUnit, PricePerShare, TotalValue, ValuedOn, Status\nFROM dbo.vw_SecurityCurrentValue\nWHERE ShareCo LIKE '%ADANI%'\nORDER BY BrCode, AcNo;"],
    ['Units and value held per company (all accounts, newest valuation)', "SELECT ShareCo, COUNT(*) AS Lines, COUNT(DISTINCT AcNo) AS Accounts, SUM(ShareUnit) AS Units, SUM(TotalValue) AS Value\nFROM dbo.vw_SecurityCurrentValue\nWHERE Status = 1\nGROUP BY ShareCo\nORDER BY Value DESC;"],
    ['Total SharMktVal per branch', "SELECT BrCode, COUNT(DISTINCT AcNo) AS Accounts, SUM(TotalValue) AS TotalShareMarketValue\nFROM dbo.vw_SecurityCurrentValue\nWHERE ListingStatus = 'LISTED'\nGROUP BY BrCode\nORDER BY BrCode;"],
    ['Every valuation ever made for one share line (old rows are kept)', "SELECT BrCode, AcNo, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, Sancdt, Status\nFROM dbo.SecurityMaster\nWHERE BrCode = 2 AND SUBSTRING(AcNo, 20, 5) = '00001' AND SrNo = 1\nORDER BY Sancdt DESC;"]]],
  ['Prices and companies', [
    ['Latest price of every company (listed / delisted) with ISIN and Previous Close', 'SELECT RTRIM(Name) AS Company, RTRIM(Symbol) AS Symbol, Isin, PreviousClose, ListingStatus, LastPrice, LastPriceAt, DelistedOn\nFROM dbo.ShareCompany\nORDER BY Name;'],
    ['Find a company by ISIN (or part of a name / symbol)', "SELECT RTRIM(Name) AS Company, RTRIM(Symbol) AS Symbol, Isin, PreviousClose, LastPrice, ListingStatus\nFROM dbo.ShareCompany\nWHERE Isin = 'INE423A01024' OR Name LIKE '%ADANI%' OR Symbol LIKE 'ADAN%';"],
    ['Companies that still have no ISIN (filled by the next upload)', 'SELECT RTRIM(Name) AS Company, RTRIM(Symbol) AS Symbol, ListingStatus FROM dbo.ShareCompany WHERE Isin IS NULL ORDER BY Name;'],
    ['Price history of one company', "SELECT Effdate, SharMktVal\nFROM dbo.ShareMarketValue\nWHERE SrNo = 0 AND ShareUnit = 0 AND ShareCo LIKE 'ADANI ENTERPRISES%'\nORDER BY Effdate DESC;"],
    ['Delisted companies', "SELECT RTRIM(Name) AS Company, LastPrice, DelistedOn FROM dbo.ShareCompany WHERE ListingStatus = 'DELISTED' ORDER BY DelistedOn DESC;"],
    ['Companies added / delisted / relisted by each upload', 'SELECT HistId, UploadId, Symbol, Name, Event, EventAt, LastPrice, Note\nFROM dbo.ShareCompanyHistory\nORDER BY HistId DESC;'],
    ['Every row of the last uploaded file', 'SELECT * FROM dbo.ShareMarketData\nWHERE UploadId = (SELECT MAX(UploadId) FROM dbo.ShareUploadBatch WHERE Status = \'ACTIVE\')\nORDER BY Symbol;'],
    ['Share names in the entries that match no company', "SELECT DISTINCT RTRIM(S.ShareCo) AS ShareCo\nFROM dbo.SecurityMaster S\nLEFT JOIN dbo.ShareCompany C ON C.Name = RTRIM(S.ShareCo)\nWHERE C.Name IS NULL;"]]],
  ['Uploads', [
    ['Uploads and the archive (deleted uploads stay)', 'SELECT UploadId, UploadedAt, UploadedByName, FileName, FileType, Status, DeletedAt, DeletedByName, DeleteReason, RowsValid, CompaniesAdded, CompaniesDelisted, EntriesRepriced\nFROM dbo.ShareUploadBatch\nORDER BY UploadId DESC;'],
    ['Who uploaded today', "SELECT UploadId, UploadedAt, UploadedByName, FileName, Status FROM dbo.ShareUploadBatch WHERE CAST(UploadedAt AS date) = CAST(GETDATE() AS date);"]]],
  ['LTV and Margin', [
    ['LTV / Margin of every account at every upload', 'SELECT S.UploadId, B.UploadedAt, S.BrCode, S.AcNo, S.CustName, S.SancAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.Shortfall, S.Status\nFROM dbo.AccountMarginSnapshot S\nJOIN dbo.ShareUploadBatch B ON B.UploadId = S.UploadId\nORDER BY S.UploadId DESC, S.BrCode, S.AcNo;'],
    ['Accounts below the margin limit at the latest upload', "SELECT S.BrCode, S.AcNo, S.CustName, S.SancAmt, S.ShareValue, S.MarginPct, S.Shortfall\nFROM dbo.AccountMarginSnapshot S\nWHERE S.UploadId = (SELECT MAX(UploadId) FROM dbo.ShareUploadBatch WHERE Status = 'ACTIVE') AND S.Status = 'ACTION'\nORDER BY S.Shortfall DESC;"],
    ['Share-line detail of one upload', 'SELECT BrCode, AcNo, SrNo, ShareCo, ShareUnit, EntryRate, PriceUsed, MarketValue, LtvPct, MarginPct, LineStatus\nFROM dbo.AccountMarginLine\nWHERE UploadId = 1\nORDER BY BrCode, AcNo, SrNo;']]],
  ['Outstanding balances', [
    ['Outstanding balance of every account (as the portals read it)', 'SELECT BrCode, AcNo, BalDate, BalOs FROM dbo.vw_SV_Outstanding ORDER BY BrCode, AcNo;'],
    ['Entries whose account has no outstanding balance', "SELECT DISTINCT S.BrCode, S.AcNo\nFROM dbo.SecurityMaster S\nLEFT JOIN dbo.vw_SV_Outstanding O ON O.BrCode = S.BrCode AND O.AcNo = S.AcNo\nWHERE O.AcNo IS NULL;"]]],
  ['History and audit', [
    ['Who changed which entry, when (both portals)', 'SELECT HistId, ActionAt, ActionByName, Action, BrCode, AcNo, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, Remarks\nFROM dbo.SecurityMasterHistory\nORDER BY HistId DESC;'],
    ['History of one account', "SELECT HistId, ActionAt, ActionByName, Action, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, Remarks\nFROM dbo.SecurityMasterHistory\nWHERE BrCode = 2 AND SUBSTRING(AcNo, 20, 5) = '00001'\nORDER BY HistId DESC;"],
    ['Entries deleted (and by whom)', "SELECT HistId, ActionAt, ActionByName, BrCode, AcNo, SrNo, ShareCo, ShareUnit, TotShareAmt, Remarks FROM dbo.SecurityMasterHistory WHERE Action = 'DELETED' ORDER BY HistId DESC;"],
    ['Checker decisions on delisted shares', 'SELECT * FROM dbo.DelistedShareReview ORDER BY ReviewId DESC;'],
    ['Share Value portal activity log', 'SELECT TOP 200 CreatedAt, UsrCode1, Action, EntityType, EntityKey, Details FROM dbo.SVAuditLog ORDER BY AuditId DESC;'],
    ['Share Security Entry portal activity log', 'SELECT TOP 200 * FROM dbo.PortalAuditLog ORDER BY 1 DESC;']]],
  ['Change requests', [
    ['Requests waiting for an authorizer', "SELECT RequestId, RequestedAt, RequestedByName, Operation, TableName, AffectedRows, Reason, Statement FROM dbo.DbChangeRequest WHERE Status = 'PENDING' ORDER BY RequestId;"],
    ['All requests and who decided them', 'SELECT RequestId, RequestedAt, RequestedByName, Operation, TableName, AffectedRows, Status, DecidedByName, DecidedAt, DecisionNote, ResultNote FROM dbo.DbChangeRequest ORDER BY RequestId DESC;'],
    ['Every changed row (who asked, who authorized, before / after)', 'SELECT ChangeId, ChangedAt, ChangedByName, ApprovedByName, RequestId, TableName, Operation, RowKey, OldValues, NewValues, Reason FROM dbo.DbChangeLog ORDER BY ChangeId DESC;']]]];
const CHANGE_EXAMPLES = [
  ['Change the units of one entry', "UPDATE dbo.SecurityMaster\nSET ShareUnit = 20\nWHERE BrCode = 2 AND SUBSTRING(AcNo, 20, 5) = '00001' AND SrNo = 1 AND Sancdt = '2026-10-30';"],
  ['Authorize-state / maker name of an entry', "UPDATE dbo.SecurityMaster SET MakerName = 'EMP0001' WHERE BrCode = 2 AND AcNo LIKE '%00001%' AND SrNo = 1;"],
  ['Correct a company price', "UPDATE dbo.ShareCompany SET LastPrice = 2695 WHERE Name = 'ADANI ENTERPRISES LTD';"],
  ['Delete one wrong price row', "DELETE FROM dbo.ShareMarketValue\nWHERE SrNo = 0 AND ShareUnit = 0 AND ShareCo = 'ADANI ENTERPRISES LTD' AND Effdate = '2026-11-02 14:30:05';"],
  ['Correct an outstanding balance', "UPDATE dbo.BalanceFetchingData SET BalOs = 15000 WHERE BrCode = 2 AND AcNo LIKE '%00001%' AND BalDate = '2026-11-02';"]];

function databaseTab() {
  const out = el('div'), msg = el('div', { class: 'msg err hidden' }), histBox = el('div'), sqlBox = el('div'), changeBox = el('div'), reqBox = el('div'), editor = el('div'), logBox = el('div'), quality = el('div');
  const cell = v => { if (v == null) return el('span', { class: 'null', text: 'NULL' }); if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v) ? dt(v) : v.trimEnd(); if (typeof v === 'object') return JSON.stringify(v); return String(v); };
  const copy = async text => { try { await navigator.clipboard.writeText(text); return true; } catch { return false; } };
  const REQ_LABEL = { PENDING: 'WAITING FOR AUTHORIZATION', APPROVED: 'AUTHORIZED', REJECTED: 'REJECTED', CANCELLED: 'WITHDRAWN', FAILED: 'NOT CARRIED OUT' };
  let sqlTa = null, changeTa = null, loadReqs = async () => {};

  // ---- change log: visible to everyone who can open this tab ----
  let logTable = '', logText = '';
  const loadLog = async () => {
    try {
      const d = await api('/api/dbedit/log?' + qs({ table: logTable, q: logText }));
      const tsel = el('select', { class: 'in' }, el('option', { value: '', text: 'All tables' }), ...['SecurityMaster', 'ShareCompany', 'ShareMarketValue', 'BalanceFetchingData'].map(t => el('option', { value: t, text: t }))); tsel.value = logTable;
      tsel.addEventListener('change', () => { logTable = tsel.value; loadLog(); });
      const search = el('input', { class: 'in', placeholder: 'Search by user, row or reason…', value: logText }); search.addEventListener('input', debounce(() => { logText = search.value.trim(); loadLog(); }, 400));
      const rows = d.rows.flatMap(r => {
        const det = el('tr', { class: 'hidden' }, el('td', { colspan: 8 }, el('div', { class: 'msg info' }, el('b', { text: 'Row: ' }), r.RowKey), el('div', { class: 'sub', text: 'Before' }), el('pre', { class: 'sql', text: r.OldValues || '—' }), el('div', { class: 'sub', text: 'After' }), el('pre', { class: 'sql', text: r.NewValues || '—' })));
        return [el('tr', { class: 'click', onclick: () => det.classList.toggle('hidden') }, el('td', { text: '#' + r.ChangeId }), el('td', { text: dt(r.ChangedAt) }), el('td', { text: `${r.ChangedByName || ''} (${r.ChangedBy})` }), el('td', { text: r.ApprovedBy ? `${r.ApprovedByName || ''} (${r.ApprovedBy})` : '—' }), el('td', { text: r.RequestId ? '#' + r.RequestId : '—' }), el('td', { text: r.TableName }),
          el('td', {}, chip(r.Operation === 'DELETE' ? 'DELETED' : 'ACTIVE', { DELETED: 'DELETE', ACTIVE: r.Operation })), el('td', { text: r.Reason })), det];
      });
      logBox.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Change log – every row changed with the data editor (who asked, who authorized, when, what, why; cannot be altered)' }), el('div', { class: 'grid', 'data-cols': 2 }, search, tsel),
        d.rows.length ? table([{ t: '#' }, { t: 'Date & Time' }, { t: 'Asked by' }, { t: 'Authorized by' }, { t: 'Request' }, { t: 'Table' }, { t: 'Operation' }, { t: 'Reason' }], rows) : el('p', { class: 'sub', text: 'No change has been made with the data editor yet. Click a line to see the row before and after.' })));
    } catch (e) { err(msg, e); }
  };

  // ---- SQL editor (read only) ----
  const sqlPane = dm => {
    const ta = el('textarea', { class: 'in sqlta', rows: 9, spellcheck: 'false', placeholder: 'SELECT TOP 100 * FROM dbo.ShareCompany ORDER BY Name;' }); sqlTa = ta;
    ta.value = 'SELECT TOP 100 * FROM dbo.vw_SecurityCurrentValue ORDER BY BrCode, AcNo, SrNo;';
    const status = el('div', { class: 'sub' }), result = el('div'), emsg = el('div', { class: 'msg hidden' });
    let last = null;
    const run = async () => {
      emsg.className = 'msg hidden'; status.textContent = 'Running…'; result.replaceChildren();
      try {
        const d = await api('/api/sql/query', { method: 'POST', json: { text: ta.value } }); last = d;
        status.textContent = `${d.rows.length} row(s) · ${d.columns.length} column(s) · ${d.ms} ms` + (d.truncated ? ` · only the first ${d.limit} rows are shown: add WHERE / TOP to narrow it` : '');
        if (!d.rows.length) return result.replaceChildren(el('p', { class: 'sub', text: 'No rows.' }));
        const cols = d.columns.length ? d.columns.map(c => c.name) : Object.keys(d.rows[0]);
        result.replaceChildren(table(cols.map(c => ({ t: c || '(no column name)' })), d.rows.map(r => el('tr', {}, ...cols.map(c => el('td', {}, cell(r[c])))))));
        result.firstChild.classList.add('tall');
      } catch (e) { status.textContent = ''; err(emsg, e); }
    };
    const csv = () => {
      if (!last || !last.rows.length) return; const cols = last.columns.map(c => c.name);
      const q = v => { const s = v == null ? '' : typeof v === 'string' ? v.trimEnd() : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
      const blob = new Blob(['﻿' + [cols.map(q).join(','), ...last.rows.map(r => cols.map(c => q(r[c])).join(','))].join('\r\n')], { type: 'text/csv' });
      const a = el('a', { href: URL.createObjectURL(blob), download: 'sql-result.csv' }); document.body.append(a); a.click(); a.remove();
    };
    ta.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); } });
    const objs = el('div', { class: 'objlist' }, el('div', { class: 'sub', text: 'Tables and views you can read – click one to start a query' }), ...dm.objects.map(n => el('button', { class: 'objbtn', type: 'button', text: n, onclick: () => { ta.value = `SELECT TOP 100 * FROM dbo.${n};`; ta.focus(); } })));
    const lib = LIB.map(([group, items]) => el('details', { class: 'lib' }, el('summary', { text: group + ` (${items.length})` }), ...items.map(([t, s]) => el('div', { class: 'libitem' }, el('div', { class: 'sub', text: t }), el('pre', { class: 'sql', text: s }),
      el('div', { class: 'bar' }, el('button', { class: 'btn alt sm', type: 'button', text: 'Use in the editor', onclick: () => { ta.value = s; ta.scrollIntoView({ block: 'center' }); ta.focus(); } }), el('button', { class: 'btn alt sm', type: 'button', text: 'Copy', onclick: async e => { const b = e.target; b.textContent = (await copy(s)) ? 'Copied' : 'Select and copy it'; setTimeout(() => (b.textContent = 'Copy'), 1500); } }))))));
    sqlBox.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'SQL editor – search any data of both portals' }),
      el('div', { class: 'msg info', text: `Read only: one SELECT at a time on the tables and views listed on the right (at most ${dm.limits.maxRows} rows, stopped after ${dm.limits.timeoutSec} seconds). Every query is recorded in the activity log. To change or delete data, use the change request box below.` }),
      el('div', { class: 'sqlgrid' }, el('div', {}, ta, el('div', { class: 'bar' }, el('button', { class: 'btn', type: 'button', text: 'Run  (Ctrl+Enter)', onclick: run }), el('button', { class: 'btn alt', type: 'button', text: 'Clear', onclick: () => { ta.value = ''; ta.focus(); } }), el('button', { class: 'btn alt', type: 'button', text: 'Download result (CSV)', onclick: csv }), status), emsg, result), objs)),
      el('div', { class: 'panel' }, el('h3', { text: 'SQL commands – ready to run (here, or in SSMS on 127.0.0.1,1433 → LoanShareDB)' }), el('div', { class: 'sub', text: 'AcNo is 32 characters: product code (8, padded) + 24 digits. The account number is SUBSTRING(AcNo, 20, 5). SecurityMaster keeps every valuation of a line: vw_SecurityCurrentValue gives only the newest one.' }), ...lib));
  };

  // ---- ask for a change (UPDATE / DELETE written as SQL) ----
  const rowsTable = (rows, cap) => (rows.length ? table(Object.keys(rows[0]).map(c => ({ t: c })), rows.map(r => el('tr', {}, ...Object.keys(rows[0]).map(c => el('td', {}, cell(r[c])))))) : el('p', { class: 'sub', text: cap || 'No rows.' }));
  const changePane = dm => {
    if (!dm.canRequest) return changeBox.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Change requests' }), el('p', { class: 'sub', text: dm.canAuthorize ? 'You can authorize or reject the requests below. Only the administrators (SV_DBADMIN_USERCODES) can write new ones.' : 'Changes and deletions can only be asked for by the administrators (SV_DBADMIN_USERCODES) and authorized by the named authorizers (SV_DBAUTH_USERCODES).' })));
    const ta = el('textarea', { class: 'in sqlta', rows: 5, spellcheck: 'false', placeholder: "UPDATE dbo.SecurityMaster\nSET ShareUnit = 20\nWHERE BrCode = 2 AND SUBSTRING(AcNo, 20, 5) = '00001' AND SrNo = 1;" }); changeTa = ta;
    const reason = el('input', { class: 'in', placeholder: 'Reason for the change (required, at least 5 characters)', maxlength: 300 }), emsg = el('div', { class: 'msg hidden' }), pv = el('div');
    const body = () => ({ kind: 'SQL', text: ta.value, reason: reason.value.trim() });
    const check = async () => {
      emsg.className = 'msg hidden'; pv.replaceChildren();
      try {
        const d = await api('/api/sql/preview', { method: 'POST', json: body() });
        pv.replaceChildren(el('div', { class: 'msg warn' }, el('b', { text: `${d.count} row(s) of dbo.${d.table} would be ${d.op === 'DELETE' ? 'DELETED' : 'CHANGED'}.` }), ' Nothing has been saved. This is what the authorizer will see:'), el('pre', { class: 'sql', text: d.statement }), el('div', { class: 'sub', text: 'The rows as they are now' + (d.rows.length < d.count ? ` (first ${d.rows.length})` : '') }), rowsTable(d.rows));
      } catch (e) { err(emsg, e); }
    };
    const send = async () => {
      emsg.className = 'msg hidden';
      if (reason.value.trim().length < 5) return err(emsg, new Error('Please write the reason (at least 5 characters).'));
      try {
        const p = await api('/api/sql/preview', { method: 'POST', json: body() });
        if (!confirm(`SEND FOR AUTHORIZATION?\n\n${p.statement}\n\n${p.count} row(s) of ${p.table} would be ${p.op === 'DELETE' ? 'deleted' : 'changed'}.\nReason: ${reason.value.trim()}\n\nNothing is changed now. An authorizer (not you) must approve it first.`)) return;
        const x = await api('/api/dbreq', { method: 'POST', json: body() });
        emsg.className = 'msg ok'; emsg.textContent = x.message; pv.replaceChildren(); ta.value = ''; reason.value = ''; loadReqs();
      } catch (e) { err(emsg, e); }
    };
    const ex = el('details', { class: 'lib' }, el('summary', { text: 'Examples' }), ...CHANGE_EXAMPLES.map(([t, s]) => el('div', { class: 'libitem' }, el('div', { class: 'sub', text: t }), el('pre', { class: 'sql', text: s }), el('button', { class: 'btn alt sm', type: 'button', text: 'Use as a start', onclick: () => { ta.value = s; ta.focus(); } }))));
    changeBox.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Change or delete data – ask for it (an authorizer has to approve)' }),
      el('div', { class: 'msg warn', text: `Write an UPDATE ... SET ... WHERE ... or DELETE FROM ... WHERE ... on one of: SecurityMaster, ShareCompany, ShareMarketValue, BalanceFetchingData. WHERE is required (at most ${dm.limits.changeMaxRows} rows; use =, <>, <, >, LIKE, IN, BETWEEN, IS NULL joined by AND; values are numbers or 'text'). Only the changeable columns can be set. "Check" shows the rows it would touch; "Send" saves a request – nothing changes until an authorizer approves it.` }),
      !dm.authorizersSet ? el('div', { class: 'msg err', text: 'No authorizer is named yet (SV_DBAUTH_USERCODES in .env). You can send requests, but nobody can approve them until it is set.' }) : null,
      ta, reason, el('div', { class: 'bar' }, el('button', { class: 'btn alt', type: 'button', text: 'Check what it touches', onclick: check }), el('button', { class: 'btn', type: 'button', text: 'Send for authorization', onclick: send })), emsg, pv, ex));
  };

  // ---- the requests: waiting, authorized, rejected ----
  let reqStatus = 'PENDING';
  const requestsPane = dm => {
    loadReqs = async () => {
      try {
        const d = await api('/api/dbreq?' + qs({ status: reqStatus === 'ALL' ? '' : reqStatus })), emsg = el('div', { class: 'msg hidden' });
        const sel = el('select', { class: 'in' }, ...[['PENDING', 'Waiting for authorization'], ['ALL', 'All requests'], ['APPROVED', 'Authorized'], ['REJECTED', 'Rejected'], ['CANCELLED', 'Withdrawn'], ['FAILED', 'Not carried out']].map(([v, t]) => el('option', { value: v, text: t }))); sel.value = reqStatus;
        sel.addEventListener('change', () => { reqStatus = sel.value; loadReqs(); });
        const act = async (id, action, note) => {
          const m = el('div', { class: 'msg hidden' });
          try { const x = await api(`/api/dbreq/${id}/${action}`, { method: 'POST', json: { note } }); m.className = 'msg ok'; m.textContent = x.message; } catch (e) { err(m, e); }
          await loadReqs(); if (reqBox.firstChild) reqBox.firstChild.prepend(m); loadLog();
        };
        const cards = d.rows.map(r => {
          const mine = String(r.RequestedBy).trim().toUpperCase() === String(d.me).toUpperCase(); let pvRows = []; try { pvRows = JSON.parse(r.Preview || '[]'); } catch { /* old / short */ }
          const btns = [];
          if (r.Status === 'PENDING') {
            if (mine) btns.push(el('button', { class: 'btn alt sm', type: 'button', text: 'Withdraw my request', onclick: () => { if (confirm(`Withdraw request #${r.RequestId}?`)) act(r.RequestId, 'cancel', ''); } }));
            else if (d.canAuthorize) btns.push(
              el('button', { class: 'btn sm', type: 'button', text: 'Authorize', onclick: () => { if (confirm(`AUTHORIZE request #${r.RequestId}?\n\n${r.Statement}\n\n${r.AffectedRows} row(s) of ${r.TableName} will be ${r.Operation === 'DELETE' ? 'DELETED' : r.Operation === 'INSERT' ? 'ADDED' : 'CHANGED'} in the database now.\nAsked by ${r.RequestedByName} (${r.RequestedBy}): ${r.Reason}\n\nEvery row is recorded in the change log with your name as the authorizer.`)) act(r.RequestId, 'approve', ''); } }), ' ',
              el('button', { class: 'btn danger sm', type: 'button', text: 'Reject', onclick: () => { const n = prompt(`Reject request #${r.RequestId}?\n\nWrite the reason (required):`); if (n == null) return; if (n.trim().length < 5) return err(emsg, new Error('Please give a reason of at least 5 characters. The request was not rejected.')); act(r.RequestId, 'reject', n.trim()); } }));
            else btns.push(el('span', { class: 'sub', text: 'Waiting for an authorizer.' }));
          }
          return el('div', { class: 'reqcard' }, el('div', { class: 'bar' }, el('b', { text: `#${r.RequestId} · ${r.Operation} ${r.TableName} · ${r.AffectedRows} row(s)` }), el('span', { class: 'chip ' + r.Status, text: REQ_LABEL[r.Status] || r.Status })),
            el('div', { class: 'sub', text: `Asked by ${r.RequestedByName || ''} (${r.RequestedBy}) on ${dt(r.RequestedAt)} — ${r.Reason}` }), el('pre', { class: 'sql', text: r.Statement }),
            r.DecidedAt ? el('div', { class: 'sub', text: `${r.Status === 'APPROVED' ? 'Authorized' : r.Status === 'REJECTED' ? 'Rejected' : r.Status === 'CANCELLED' ? 'Withdrawn' : 'Decided'} by ${r.DecidedByName || ''} (${r.DecidedBy}) on ${dt(r.DecidedAt)}${r.DecisionNote ? ' — ' + r.DecisionNote : ''}${r.ResultNote ? ' · ' + r.ResultNote : ''}` }) : null,
            pvRows.length ? el('details', { class: 'lib' }, el('summary', { text: `Rows as they were when asked (${pvRows.length}${pvRows.length < r.AffectedRows ? ' of ' + r.AffectedRows : ''})` }), rowsTable(pvRows)) : null, btns.length ? el('div', { class: 'bar' }, btns) : null);
        });
        reqBox.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('h3', { text: 'Change requests' }), sel),
          !dm.authorizersSet ? el('div', { class: 'msg err', text: 'No authorizer is named (SV_DBAUTH_USERCODES in .env): nothing can be authorized.' }) : null,
          el('div', { class: 'sub', text: 'Nobody can authorize a change he asked for himself. At authorization the same rows must still exist unchanged, otherwise nothing is changed.' }), emsg, cards.length ? cards : el('p', { class: 'sub', text: 'No requests here.' })));
      } catch (e) { err(msg, e); }
    };
    loadReqs();
  };
  // ---- the row editor: pick a row, change it or delete it - saved as a change request ----
  const editorPane = meta2 => {
    const sel = el('select', { class: 'in' }, meta2.tables.map(t => el('option', { value: t.name, text: t.label })));
    const filt = el('div', { class: 'grid', 'data-cols': 2 }), rowsBox = el('div'), emsg = el('div', { class: 'msg hidden' }), addBox = el('div');
    let cur = meta2.tables[0], fi = {};
    const mkFilters = () => {
      cur = meta2.tables.find(t => t.name === sel.value); fi = {};
      const L = { br: 'Br Code', ac: 'Ac No (5 digits or longer)', sr: 'Sr', q: 'Search (name / symbol)' };
      filt.replaceChildren(...cur.filters.map(k => { const i = el('input', { class: 'in', placeholder: L[k] }); fi[k] = i; if (k !== 'q') digits(i); return el('div', {}, el('label', { class: 'l', text: L[k] }), i); }), el('div', {}, el('label', { class: 'l', text: ' ' }), el('button', { class: 'btn', type: 'button', text: 'Load rows', onclick: load })));
      rowsBox.replaceChildren(); emsg.className = 'msg hidden'; mkAdd();
    };
    const keys = r => Object.keys(r).filter(k => k !== '__key');
    const load = async () => {
      emsg.className = 'msg hidden';
      try {
        const d = await api('/api/dbedit/rows?' + qs({ table: cur.name, ...Object.fromEntries(Object.entries(fi).map(([k, i]) => [k, i.value.trim()])) }));
        if (!d.rows.length) return rowsBox.replaceChildren(el('p', { class: 'sub', text: 'No rows found.' }));
        const cols = keys(d.rows[0]);
        rowsBox.replaceChildren(table([...cols.map(c => ({ t: c })), { t: '' }], d.rows.flatMap(r => {
          const inputs = {}, reason = el('input', { class: 'in', placeholder: 'Reason for the change (required)', maxlength: 300 });
          const det = el('tr', { class: 'hidden' }, el('td', { colspan: cols.length + 1 }, el('div', { class: 'msg warn' }, el('b', { text: 'Change this row ' }), '(only the columns below can be changed; the old values are kept in the change log)'),
            el('div', { class: 'grid', 'data-cols': 2 }, ...Object.entries(cur.edit).map(([c, spec]) => { const i = spec.t === 'enum' ? el('select', { class: 'in' }, spec.values.map(v => el('option', { value: v, text: String(v) }))) : el('input', { class: 'in', value: r[c] == null ? '' : String(r[c]).trim() }); if (spec.t === 'enum') i.value = String(r[c]); inputs[c] = i; return el('div', {}, el('label', { class: 'l', text: c }), i); })),
            reason, el('div', { class: 'bar' }, el('button', { class: 'btn', type: 'button', text: 'Send for authorization', onclick: async () => {
              const set = {}; for (const [c, i] of Object.entries(inputs)) if (String(i.value).trim() !== String(r[c] == null ? '' : r[c]).trim()) set[c] = i.value;
              if (!Object.keys(set).length) return err(emsg, new Error('Nothing was changed.'));
              if (reason.value.trim().length < 5) return err(emsg, new Error('Please write the reason (at least 5 characters).'));
              if (!confirm(`ARE YOU SURE?\n\nChange ${cur.name}:\n${Object.entries(set).map(([c, v]) => `  ${c}: ${r[c] == null ? '' : String(r[c]).trim()}  →  ${v}`).join('\n')}\n\nReason: ${reason.value.trim()}\n\nIt is NOT saved yet: it is sent to an authorizer, who has to approve it first.`)) return;
              try { const x = await api('/api/dbreq', { method: 'POST', json: { kind: 'ROW', op: 'UPDATE', table: cur.name, key: r.__key, set, reason: reason.value.trim() } }); emsg.className = 'msg ok'; emsg.textContent = x.message; det.classList.add('hidden'); loadReqs(); } catch (e) { err(emsg, e); } } }))));
          const row = el('tr', {}, ...cols.map(c => el('td', { text: r[c] instanceof Date ? dt(r[c]) : (c.match(/At$|Date$|date$|Effdate|Sancdt|DelistedOn/) ? dt(r[c]) : (r[c] == null ? '' : String(r[c]).trim())) })),
            el('td', {}, el('button', { class: 'btn alt sm', type: 'button', text: 'Ask to change', onclick: () => det.classList.toggle('hidden') }), ' ', cur.canDelete ? el('button', { class: 'btn danger sm', type: 'button', text: 'Ask to delete', onclick: async () => {
              const why = prompt(`Delete this ${cur.name} row?\n\n${cols.map(c => `${c}: ${r[c] == null ? '' : (c.match(/At$|Date$|Effdate|Sancdt|DelistedOn/) ? dt(r[c]) : String(r[c]).trim())}`).join('\n')}\n\nType the reason (required):`);
              if (why == null) return; if (why.trim().length < 5) return err(emsg, new Error('Please give a reason of at least 5 characters. Nothing was deleted.'));
              if (!confirm('SEND THE DELETION FOR AUTHORIZATION?\n\nNothing is deleted now. If an authorizer approves it, the row is permanently deleted and the deletion (who asked, who authorized, the whole row and the reason) is recorded in the change log' + (cur.name === 'SecurityMaster' ? ' and in the entry history of both portals' : '') + '.')) return;
              try { const x = await api('/api/dbreq', { method: 'POST', json: { kind: 'ROW', op: 'DELETE', table: cur.name, key: r.__key, reason: why.trim() } }); emsg.className = 'msg ok'; emsg.textContent = x.message; loadReqs(); } catch (e) { err(emsg, e); } } }) : null));
          return [row, det];
        })));
      } catch (e) { rowsBox.replaceChildren(); err(emsg, e); }
    };
    const mkAdd = () => {
      if (!cur.canInsert) return addBox.replaceChildren();
      const f = { BrCode: el('input', { class: 'in', maxlength: 2 }), prd: el('input', { class: 'in', maxlength: 4 }), ac: el('input', { class: 'in', maxlength: 24 }), BalDate: el('input', { class: 'in', type: 'date' }), BalOs: el('input', { class: 'in', placeholder: 'outstanding amount' }), reason: el('input', { class: 'in', placeholder: 'Reason (required)', maxlength: 300 }) };
      [f.BrCode, f.prd, f.ac].forEach(digits);
      addBox.replaceChildren(el('div', { class: 'msg info' }, el('b', { text: 'Add an outstanding balance' }), el('div', { class: 'grid', 'data-cols': 2 }, ...[['Br Code', 'BrCode'], ['Prd Cd', 'prd'], ['Ac No', 'ac'], ['Balance as of', 'BalDate'], ['Outstanding (Rs)', 'BalOs'], ['Reason', 'reason']].map(([l, k]) => el('div', {}, el('label', { class: 'l', text: l }), f[k]))),
        el('button', { class: 'btn', type: 'button', text: 'Ask to add balance', onclick: async () => { if (!confirm('SEND FOR AUTHORIZATION? The balance is added only after an authorizer approves it.')) return;
          try { const x = await api('/api/dbreq', { method: 'POST', json: { kind: 'ROW', op: 'INSERT', table: cur.name, values: { BrCode: f.BrCode.value, prd: f.prd.value, ac: f.ac.value, BalDate: f.BalDate.value, BalOs: f.BalOs.value }, reason: f.reason.value } }); emsg.className = 'msg ok'; emsg.textContent = x.message; loadReqs(); } catch (e) { err(emsg, e); } } })));
    };
    sel.addEventListener('change', mkFilters); mkFilters();
    editor.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Row editor – find a row and ask to change or delete it' }), el('div', { class: 'msg warn', text: 'Nothing is changed directly: every change or deletion is sent as a request that an authorizer must approve (see "Change requests" above). Once approved it is recorded forever (who asked, who authorized, the whole row before and after) in the change log below. Share entry changes are also written to the entry history of both portals.' }),
      el('div', { class: 'grid', 'data-cols': 1 }, el('div', {}, el('label', { class: 'l', text: 'Table' }), sel), filt), emsg, rowsBox, addBox));
  };


  (async () => {
    try {
      const d = await api('/api/db-map'), dm = await api('/api/dbedit/meta');
      out.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', {}, el('h3', { text: 'All the data of both portals is saved in ONE database' }), el('div', { class: 'sub', text: `Server ${d.server} · database ${d.database} · schema ${d.schema}` })), el('a', { class: 'btn', href: '/api/db-map.sql', text: 'Download the SQL file (24_database_map.sql)' })),
        table([{ t: 'Portal' }, { t: 'Table / view' }, { t: 'What it holds' }, { t: 'Rows now', n: 1 }], d.tables.map(t => el('tr', {}, el('td', { text: t.portal }), el('td', { text: t.name }), el('td', { text: t.what }), el('td', { class: 'n', text: t.rows == null ? '(not visible / view)' : num(t.rows, 0) }))))));
      if (dm.canQuery) sqlPane(dm);
      else sqlBox.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'SQL editor' }), el('p', { class: 'sub', text: dm.enabled ? 'The SQL editor is available to the administrators (SV_DBADMIN_USERCODES) and the authorizers (SV_DBAUTH_USERCODES). The SQL commands for SSMS are in the Share Value portal files (sql\\24_database_map.sql).' : 'The SQL editor is switched off: run sql\\25_dbedit_changelog.sql and sql\\26_change_requests.sql in SSMS, then name the users in SV_DBADMIN_USERCODES and SV_DBAUTH_USERCODES.' })));
      if (dm.canQuery && dm.enabled && !dm.requests) reqBox.replaceChildren(el('div', { class: 'panel' }, el('div', { class: 'msg warn', text: 'Changes and deletions are switched off until sql\\26_change_requests.sql has been run in SSMS.' })));
      else if (dm.canQuery) { changePane(dm); requestsPane(dm); }
      if (dm.canRequest) editorPane(dm);
      try {
        const qd = await api('/api/quality');
        quality.replaceChildren(el('div', { class: 'panel' }, el('h3', { text: 'Data quality – why an account may look incomplete' }),
          el('div', { class: 'kpis' }, kpi('Accounts with share entries', qd.accounts), kpi('Without a sanction', qd.noSanction.length, qd.noSanction.length ? 'NOSANCTION' : 'OK'), kpi('Without an outstanding balance', qd.noOutstanding, qd.noOutstanding ? 'NOSANCTION' : 'OK', `source: ${qd.outstandingSource}`), kpi('Entries waiting for authorization', qd.pendingLines), kpi('Share names matching no company', qd.unmatchedShares.length, qd.unmatchedShares.length ? 'ACTION' : 'OK')),
          qd.unmatchedShares.length ? [el('div', { class: 'msg warn', text: 'These Share Co names in existing entries match no company of the uploaded file (even after ignoring Ltd / Limited and punctuation), so those entries have NO price and are not counted. Correct the entry, or add the company in the file.' }),
            table([{ t: 'Share Co in the entries' }, { t: 'Share lines', n: 1 }, { t: 'Accounts', n: 1 }], qd.unmatchedShares.map(u => el('tr', {}, el('td', { text: u.ShareCo }), el('td', { class: 'n', text: u.lines }), el('td', { class: 'n', text: u.accounts }))))] : el('p', { class: 'msg ok', text: 'Every Share Co name in the entries matches a company.' }),
          qd.outstandingFromCore === false && qd.outstandingSource !== 'none' ? el('p', { class: 'msg warn', text: 'The outstanding balance is still read from the OLD table. Run sql\\23_outstanding_source.sql in SSMS so that both portals read CoreBalance.Balance4.' }) : null,
          qd.unauthorisedAccounts ? el('p', { class: 'msg warn', text: `${qd.unauthorisedAccounts} account(s) have share entries that are still not authorised: their reports show a conflict until a checker authorises them (All Accounts → status “Has unauthorised entries”).` }) : null,
          qd.outstandingSource === 'none' ? el('p', { class: 'msg warn', text: 'No outstanding-balance source is set up: run sql\\23_outstanding_source.sql. Until then "on Outstanding" shows n/a.' }) : null));
      } catch (e) { /* optional panel */ }
      await loadLog();
    } catch (e) { err(msg, e); }
  })();
  // ---- account history: a small account picker, a button for the pop-up window, and the SQL commands to search the history of any account ----
  {
    const cmdHold = el('div'), openBtn = el('button', { class: 'btn alt sm', type: 'button', text: 'Open the account history in a separate window ⧉', disabled: true });
    let chosen = null;
    const showCmds = cmds => cmdHold.replaceChildren(window.AccountHistory.commandsBox(cmds));
    showCmds(window.AccountHistory.GENERIC);
    const pick = accountPicker(async a => {
      chosen = a; openBtn.disabled = false;
      try { const d = await api('/api/account/timeline?' + qs(a)); showCmds(d.commands); } catch (e) { err(msg, e); }
    }, 'Show commands');
    openBtn.addEventListener('click', () => { if (chosen) window.AccountHistory.openWindow(chosen); });
    histBox.append(el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', {}, el('h3', { text: 'Account history – how to search the history of any account' }), el('div', { class: 'sub', text: 'Every change of an account\'s share entries is kept with who, when and the LTV % / Margin % on sanction, outstanding and exposure at that moment. Choose an account to get the commands filled in for it, or use the general ones below.' })), openBtn), pick.node, cmdHold));
  }
  content.append(head('Database', 'Where everything is saved, the SQL editor and SQL commands, change requests with authorization, data quality and the change log.'), msg, out, histBox, sqlBox, changeBox, reqBox, editor, quality, logBox);
  liveFn = () => { loadLog(); loadReqs(); };
}

/* ---------- boot ---------- */
async function boot() {
  try { const d = await api('/api/auth/me'); user = d.user; } catch { return loginView(); }
  if (user.mustReset) return passwordView(true);
  try { meta = await api('/api/meta'); } catch (e) { if (e.status === 401) return loginView(); if (e.mustReset) return passwordView(true); throw e; }
  user = meta.user || user; shell(); startLive();
}
boot().catch(e => { root.textContent = 'Could not start: ' + e.message; });
})();
