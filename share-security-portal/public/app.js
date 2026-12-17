(() => {
'use strict';
const app = document.getElementById('app'), topActions = document.getElementById('topActions'), notice = document.getElementById('notice');
const noteBar = document.createElement('div'); noteBar.className = 'notice warn hidden'; noteBar.setAttribute('role', 'status'); notice.after(noteBar);   // "a checker deleted your entry - here is why"
let user = null, companies = [], acct = null, core = null, saved = [], drafts = [];
let editKey = null, revalKey = null, priceKey = null, savedKey = null, notifyTimer = null; // inline edit / new-valuation / price row currently open, last row saved
let liveView = null, pxNote = null;   // the page open besides the account screen (history, delisted, price changes, queue) and how it refreshes itself
let coreLine, valBox, previewBox, onQueue = null; const qSel = new Set();   // ticked entries of the authorization queue
let valuation = null, priceMap = new Map(), delistedSet = new Set(), latestUpload = null, todayStr = '', limitPct = 50, es = null, liveOk = false, openLines = new Set(), pendingRefresh = false;
const priceBar = document.getElementById('priceBar');
let savedBody, draftBody, acctLine, resultMsg;

// ---------- helpers ----------
// PrdAcctId (32 chars) -> 'Prd / 5-digit account' for display
const fmtAc = s => (s.length === 32 ? `${s.slice(0, 8).trim()} / ${s.slice(19, 24)}` : s);
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c);   // null / false children are skipped, nested lists are flattened
  return n;
}
async function api(url, opts = {}) {
  const r = await fetch(url, { credentials: 'same-origin', ...opts, headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) } });
  let data = {}; try { data = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(data.error || `Request failed (${r.status})`); e.status = r.status; e.mustReset = !!data.mustReset; throw e; }
  return data;
}
const digitsOnly = input => input.addEventListener('input', () => { input.value = input.value.replace(/\D/g, ''); });
const fmtAmt = v => v == null ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const fmtDate = v => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
// DB date-times arrive as ISO strings; read the wall-clock parts literally (no time-zone shifting).
const fmtDateTime = v => { const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]} ${m[4]}:${m[5]}:${m[6]}` : ''; };
const who = (name, dt) => el('td', {}, el('div', { text: name || '' }), el('div', { class: 'sub', text: fmtDateTime(dt) }));
const fmtInt = v => Number(v).toLocaleString('en-IN');
// Total Share Amt = Share Unit x Share Amt per Share, calculated exactly (no floating-point drift). Returns display text, or '' when the inputs are not valid yet.
function mulText(unit, amt) {
  const u = String(unit == null ? '' : unit).trim(), m = /^(\d+)(?:\.(\d{1,4}))?$/.exec(String(amt == null ? '' : amt).trim());
  if (!/^\d+$/.test(u) || !m) return '';
  const s = (BigInt(u) * BigInt(m[1] + (m[2] || '').padEnd(4, '0'))).toString().padStart(5, '0');
  const ip = s.slice(0, -4); let fp = s.slice(-4);
  if (ip.length > 15) return '';
  while (fp.length > 2 && fp.endsWith('0')) fp = fp.slice(0, -1);
  return Number(ip).toLocaleString('en-IN') + '.' + fp;
}
// total as stored in the database, or (old history lines that have none) Units x Amt
const totText = (unit, amt, tot) => (tot != null ? fmtAmt(tot) : mulText(unit, amt));
const keyOf = r => `${r.SrNo}|${r.ShareCo}|${r.Sancdt}`;
const lineOf = r => `${r.SrNo}|${r.ShareCo}`;
// keeps a read-only Total input in step with Share Unit x Share Amt per Share
function bindTotal(unitEl, amtEl, totEl) { const f = () => { totEl.value = mulText(unitEl.value, amtEl.value); }; unitEl.addEventListener('input', f); amtEl.addEventListener('input', f); f(); }
function showMsg(node, text, isError) { node.textContent = text; node.classList.remove('hidden', 'error'); if (isError) node.classList.add('error'); }


// ---------- prices: every entry starts at the latest uploaded price; a maker / checker may type another Share Amt per Share (the next upload overwrites it) ----------
// text input for a price: digits and one decimal point, at most 4 decimals
function moneyInput(label, placeholder) {
  const i = el('input', { class: 'control num', type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': label, placeholder: placeholder || '' });
  i.addEventListener('input', () => { const v = i.value.replace(/[^\d.]/g, ''), p = v.indexOf('.'); const c = p < 0 ? v : v.slice(0, p + 1) + v.slice(p + 1).replace(/\./g, '').slice(0, 4); if (c !== i.value) i.value = c; });
  return i;
}
const pct = v => (v == null ? '-' : Number(v).toFixed(2) + '%');
const priceStr = n => Number(n).toFixed(4).replace(/\.?0+$/, '');
function renderPriceBar() {
  priceBar.classList.remove('hidden', 'stale'); priceBar.replaceChildren();
  if (!latestUpload) { priceBar.classList.add('stale'); priceBar.append('No share price file has been uploaded yet: prices can be typed, but nothing is updated automatically until one is uploaded in the Share Value & Margin portal.'); return; }
  const isToday = String(latestUpload.UploadedAt).slice(0, 10) === todayStr; if (!isToday) priceBar.classList.add('stale');
  priceBar.append(el('span', { id: 'liveDot', class: 'live' + (liveOk ? '' : ' off'), title: liveOk ? 'Live: changes appear by themselves' : 'Reconnecting…' }), 'Latest uploaded share prices (a typed Share Amt per Share is replaced by the next upload): ', el('b', { text: fmtDateTime(latestUpload.UploadedAt) }), latestUpload.UploadId ? ` · upload #${latestUpload.UploadId}` : '', latestUpload.UploadedByName ? ` · by ${latestUpload.UploadedByName}` : '', isToday ? '' : ' · not today\'s file');
}
async function loadCompanies() {
  const d = await api('/api/companies');
  companies = d.companies; priceMap = new Map(d.companies.map(c => [c.Name.toLowerCase(), c])); delistedSet = new Set(d.delisted.map(c => c.Name.toLowerCase()));
  latestUpload = d.latest; todayStr = d.today; limitPct = d.limit; renderPriceBar();
}
const priceOfName = n => priceMap.get(String(n || '').trim().toLowerCase()) || null;
const isDelisted = n => delistedSet.has(String(n || '').trim().toLowerCase());
// under the Share Co cell: the uploaded price that the entry will get (read only), with its date and time
// d.amtTouched: the person typed in the price field - a live refresh then only updates the reference text, never the typed value.
function priceRef(d, fixedCo, keepValue) {
  const box = el('div', { class: 'priceref' }), diff = el('div', { class: 'refdiff warnline hidden' });
  d.amtTouched = !!keepValue;
  d.amt.addEventListener('input', () => { if (!d.setting) d.amtTouched = true; showDiff(); });
  function showDiff() {
    const name = fixedCo || d.combo.value, c = name ? priceOfName(name) : null, typed = Number(String(d.amt.value).trim());
    const differs = c && d.amt.value.trim() !== '' && Number.isFinite(typed) && Math.abs(typed - Number(c.Price)) > 0.00005;
    diff.classList.toggle('hidden', !differs); diff.textContent = differs ? `Typed price differs from the uploaded price ${fmtAmt(c.Price)}. The next price upload will replace it.` : '';
  }
  // reset = true: take the uploaded price as the value again (a company was just chosen)
  d.syncPrice = reset => {
    const name = fixedCo || d.combo.value, c = name ? priceOfName(name) : null;
    if (reset) d.amtTouched = false;
    box.replaceChildren(); box.classList.remove('old');
    if (c) {
      const today = String(c.PriceAt).slice(0, 10) === todayStr;
      box.append(`Uploaded price ${fmtAmt(c.Price)} · as of `, el('span', { class: today ? '' : 'refold', text: fmtDateTime(c.PriceAt) + (today ? '' : ' (not today)') }), ' · you may type another Share Amt per Share');
      if (!d.amtTouched) d.amt.value = priceStr(c.Price);
    } else { if (!d.amtTouched) d.amt.value = ''; if (name) box.append(el('span', { class: 'refold', text: isDelisted(name) ? 'Delisted – no new price' : 'No uploaded price for this company yet – type the Share Amt per Share' })); }
    box.append(diff); d.setting = true; d.amt.dispatchEvent(new Event('input')); d.setting = false; showDiff();
  };
  return box;
}
function startLive() {
  stopLive(); if (!window.EventSource) return;
  es = new EventSource('/api/stream');
  es.addEventListener('hello', () => { liveOk = true; renderPriceBar(); });
  es.addEventListener('change', debounceFn(liveRefresh, 350));
  es.onerror = () => { liveOk = false; renderPriceBar(); };
}
function stopLive() { if (es) { es.close(); es = null; } liveOk = false; }
const debounceFn = (fn, ms) => { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; };
// something changed in either portal: refresh what is on screen WITHOUT a page reload and without losing what a user is typing
async function liveRefresh() {
  if (!user) return;
  try { await loadCompanies(); } catch (e) { if (e.status === 401) return loginView(); }
  for (const d of drafts) if (d.combo.value) d.syncPrice();
  if (onQueue) loadQueue(onQueue.box, onQueue.msg);
  if (liveView) { try { await liveView(); } catch (e) { if (e && e.status === 401) return loginView(); } }
  if (user.canAuthorize) refreshNotice();
  if (acct && savedBody && savedBody.isConnected) {
    if (editKey || revalKey || priceKey) { pendingRefresh = true; return; }
    try { const d = await api('/api/security?' + new URLSearchParams(acct)); saved = d.rows; valuation = d.valuation; renderSaved(); } catch (e) { /* keep what is shown */ }
  }
}
function maybeRefresh() { if (pendingRefresh && !editKey && !revalKey && !priceKey) { pendingRefresh = false; liveRefresh(); } }
// total share value, LTV and Margin of the account - on sanction AND on outstanding - for what is on file now
function renderValuation() {
  if (!valBox) return;
  const v = valuation, kp = (l, val, sub, cls) => el('div', { class: 'kp ' + (cls || '') }, el('span', { text: l }), el('b', { text: val }), sub ? el('small', { text: sub }) : null);
  if (!v) { valBox.replaceChildren(el('p', { class: 'hint', text: saved.length ? 'Valuation is not available right now.' : 'No share security is on file for this account (nothing entered, or every entry was deleted). The customer and sanction are shown from core banking above.' })); return; }
  const bad = x => x != null && x < limitPct;
  valBox.replaceChildren(el('div', { class: 'kps' },
    kp('Total share market value – SharMktVal (listed shares, latest uploaded prices)', fmtAmt(v.shareValue), `${v.linesPriced} of ${v.linesTotal} share line(s) counted`), kp('Sanctioned amount', fmtAmt(v.sanction)), kp('Outstanding balance', v.outstanding == null ? 'not available' : fmtAmt(v.outstanding), v.osDate ? 'as of ' + fmtDate(v.osDate) : ''),
    kp('Share market value as % of Sanctioned', pct(v.coverSancPct), 'total SharMktVal ÷ sanctioned amount'), kp('Share market value as % of Outstanding', pct(v.coverOsPct), 'total SharMktVal ÷ outstanding balance'),
    kp('LTV – on Sanction', pct(v.ltvPct)), kp('Margin – on Sanction', pct(v.marginPct), `minimum ${limitPct}%`, bad(v.marginPct) ? 'bad' : v.marginPct == null ? '' : 'good'),
    kp('LTV – on Outstanding', pct(v.osLtvPct)), kp('Margin – on Outstanding', pct(v.osMarginPct), `minimum ${limitPct}%`, bad(v.osMarginPct) ? 'bad' : v.osMarginPct == null ? '' : 'good'),
    v.exposure == null ? null : kp('Outstanding Exposure (higher of Sanctioned and Outstanding)', fmtAmt(v.exposure), v.exposureBasis === 'O' ? 'the outstanding balance is higher' : 'the sanctioned amount is higher'),
    v.exposure == null ? null : kp('LTV – on Exposure', pct(v.expLtvPct)), v.exposure == null ? null : kp('Margin – on Exposure', pct(v.expMarginPct), `minimum ${limitPct}%`, bad(v.expMarginPct) ? 'bad' : v.expMarginPct == null ? '' : 'good'),
    v.delistedLines ? kp('Delisted – last recorded value (NOT counted)', fmtAmt(v.delistedValue), `${v.delistedLines} share line(s) · a checker decides`, 'warn') : null),
    el('div', { class: 'alertline ' + (v.status === 'ACTION' ? 'bad' : v.status === 'OK' ? 'good' : 'warn'), text: v.actionText }));
}
// rows being typed but not saved yet: what the account's total share market value, and its % of sanctioned / outstanding, would be if they were saved (uploaded price x units)
function updatePreview() {
  if (!previewBox) return;
  const adds = drafts.map(d => ({ u: Number(String(d.unit.value).trim()), p: Number(String(d.amt.value).trim()) })).filter(x => Number.isInteger(x.u) && x.u >= 1 && x.p > 0);
  if (!adds.length) { previewBox.classList.add('hidden'); previewBox.replaceChildren(); return; }
  const add = adds.reduce((s, x) => s + x.u * x.p, 0), base = valuation ? Number(valuation.shareValue) || 0 : 0, tot = base + add;
  const S = valuation && valuation.sanction > 0 ? valuation.sanction : (core && Number(core.TotSancLimit) > 0 ? Number(core.TotSancLimit) : null), O = valuation && valuation.outstanding > 0 ? valuation.outstanding : null;
  previewBox.replaceChildren(el('b', { text: 'If you save the row(s) you are entering: ' }), `${adds.length} new row(s) add ${fmtAmt(add)} → total share market value ${fmtAmt(tot)}`,
    ` = ${S ? pct(tot / S * 100) : '-'} of sanctioned · ${O ? pct(tot / O * 100) : '-'} of outstanding.`, el('span', { class: 'sub', text: ' (not saved yet)' }));
  previewBox.classList.remove('hidden');
}

// ---------- sign in ----------
function loginView() {
  stopNotify(); user = null; topActions.replaceChildren();
  const msg = el('div', { class: 'msg error hidden', role: 'status' });
  const code = el('input', { class: 'control', name: 'userCode', required: '', maxlength: '20', autocomplete: 'username', autocapitalize: 'characters', spellcheck: 'false' });
  const pass = el('input', { class: 'control', name: 'password', type: 'password', required: '', maxlength: '72', autocomplete: 'current-password' });
  const btn = el('button', { type: 'submit', text: 'Sign in' });
  const form = el('form', { class: 'loginform' },
    el('div', {}, el('label', { text: 'User Code' }), code),
    el('div', {}, el('label', { text: 'Password' }), pass), btn);
  form.addEventListener('submit', async e => {
    e.preventDefault(); btn.disabled = true; msg.classList.add('hidden');
    try { await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ userCode: code.value.trim(), password: pass.value }) }); await boot(); }
    catch (err) { showMsg(msg, err.message, true); } finally { btn.disabled = false; }
  });
  app.replaceChildren(el('div', { class: 'card' }, el('h1', { text: 'Sign in' }), form, msg,
    el('p', { class: 'hint loginlink' }, el('a', { href: '/auditor.html', text: 'Auditor sign-in' }))));
  code.focus();
}

// ---------- change password (forced at first login, optional afterwards) ----------
function passwordView(forced) {
  setTop(forced);
  const msg = el('div', { class: 'msg error hidden', role: 'status' });
  const cur = el('input', { class: 'control', type: 'password', maxlength: '72', autocomplete: 'current-password' });
  const np = el('input', { class: 'control', type: 'password', required: '', maxlength: '72', autocomplete: 'new-password' });
  const np2 = el('input', { class: 'control', type: 'password', required: '', maxlength: '72', autocomplete: 'new-password' });
  const btn = el('button', { type: 'submit', text: 'Save new password' });
  const kids = [];
  if (!forced) kids.push(el('div', {}, el('label', { text: 'Current password' }), cur));
  kids.push(el('div', {}, el('label', { text: 'New password' }), np), el('div', {}, el('label', { text: 'Confirm new password' }), np2),
    el('p', { class: 'hint', text: 'At least 8 characters, with at least one letter and one digit. It cannot be the default password.' }));
  const row = el('div', { class: 'formrow' }, btn);
  if (!forced) row.append(el('button', { type: 'button', class: 'plain', text: 'Cancel', onclick: () => mainView() }));
  kids.push(row);
  const form = el('form', { class: 'loginform' }, ...kids);
  form.addEventListener('submit', async e => {
    e.preventDefault(); msg.classList.add('hidden');
    if (np.value !== np2.value) return showMsg(msg, 'The two new passwords do not match.', true);
    btn.disabled = true;
    try {
      await api('/api/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: forced ? undefined : cur.value, newPassword: np.value }) });
      user.mustReset = false; await boot();
    } catch (err) { if (err.status === 401) return loginView(); showMsg(msg, err.message, true); } finally { btn.disabled = false; }
  });
  app.replaceChildren(el('div', { class: 'card' },
    el('h1', { text: forced ? 'Set your new password' : 'Change password' }),
    forced ? el('p', { class: 'hint', text: 'This is your first sign-in with the default password. Choose your own password to continue.' }) : '', form, msg));
  (forced ? np : cur).focus();
}
function setTop(forced) {
  topActions.replaceChildren(
    el('span', { class: 'who', text: `${user.userName} (${user.userCode})` }),
    ...(forced ? [] : [el('button', { class: 'plain small', text: 'Change password', onclick: () => passwordView(false) })]),
    el('button', { class: 'plain small', text: 'Sign out', onclick: async () => { try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); } catch {} loginView(); } }));
}

// ---------- main page ----------
function mainView(prefill) {
  setTop(false);
  const br = el('input', { class: 'control', id: 'br', maxlength: '2', inputmode: 'numeric', autocomplete: 'off', required: '' });
  const prd = el('input', { class: 'control', id: 'prd', maxlength: '4', inputmode: 'numeric', autocomplete: 'off', required: '' });
  const ac = el('input', { class: 'control', id: 'ac', maxlength: '24', inputmode: 'numeric', autocomplete: 'off', required: '' });
  [br, prd, ac].forEach(digitsOnly);
  const view = el('button', { type: 'submit', text: 'View' });
  const lookupMsg = el('div', { class: 'msg error hidden', role: 'status' });
  const result = el('div', { class: 'card hidden' });
  const form = el('form', { class: 'lookup' },
    el('div', {}, el('label', { for: 'br', text: 'Br Code (2 digits)' }), br),
    el('div', {}, el('label', { for: 'prd', text: 'Prd Cd (3-4 digits)' }), prd),
    el('div', { class: 'wide' }, el('label', { for: 'ac', text: 'Ac No' }), ac), view);
  [br, prd, ac].forEach(i => i.addEventListener('input', () => { result.classList.add('hidden'); acct = null; }));
  async function load(a) {
    lookupMsg.classList.add('hidden');
    if (!/^\d{2}$/.test(a.br)) return showMsg(lookupMsg, 'Br Code must be exactly 2 digits.', true);
    if (!/^\d{3,4}$/.test(a.prd)) return showMsg(lookupMsg, 'Prd Cd must be 3 or 4 digits.', true);
    if (!a.ac) return showMsg(lookupMsg, 'Enter the Ac No.', true);
    view.disabled = true;
    try {
      const d = await api('/api/security?' + new URLSearchParams(a));
      acct = a; core = d.core; saved = d.rows; valuation = d.valuation; drafts = []; editKey = null; revalKey = null; priceKey = null; savedKey = null; liveView = null;
      buildResult(result); result.classList.remove('hidden');
    } catch (err) { if (err.mustReset) return passwordView(true); if (err.status === 401) return loginView(); result.classList.add('hidden'); acct = null; showMsg(lookupMsg, err.message, true); }
    finally { view.disabled = false; }
  }
  form.addEventListener('submit', e => { e.preventDefault(); load({ br: br.value.trim(), prd: prd.value.trim(), ac: ac.value.trim() }); });
  const lookupCard = el('div', { class: 'card' }, el('h1', { text: 'Account lookup' }), form, lookupMsg);
  if (user.canAuthorize) lookupCard.append(el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: 'Makers / Authorization queue', onclick: showAuthorizations })));
  lookupCard.append(el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: 'Delisted shares', onclick: showDelisted }), el('button', { class: 'plain', type: 'button', text: 'Price changes (uploads / typed) – verify', onclick: () => showPriceChanges() })));
  app.replaceChildren(lookupCard, result); onQueue = null; liveView = null;
  if (prefill) { br.value = prefill.br; prd.value = prefill.prd; ac.value = prefill.ac; load(prefill); } else br.focus();
}

// the account history in its own window: every change with who / when and the LTV % / Margin % at that moment, and the SQL commands to search it
function openHistoryWindow(a) {
  if (!a) return;
  const w = window.open('/history.html?' + new URLSearchParams({ br: a.br, prd: a.prd, ac: a.ac }), 'accountHistory', 'width=1240,height=800,scrollbars=yes,resizable=yes');
  if (!w) showMsg(resultMsg, 'The browser blocked the pop-up window. Allow pop-ups for this portal and press the button again.', true); else w.focus();
}
function buildResult(box) {
  coreLine = el('p', { class: 'acctline' }); acctLine = el('p', { class: 'acctline' });
  coreLine.textContent = `${(core && core.LongName) || ''} (Cust No ${core ? core.CustNo : ''})` + (core && core.TotSancLimit != null ? ` · Sanction limit ${fmtAmt(core.TotSancLimit)} w.e.f. ${fmtDate(core.EffFromDate)}` : ' · No sanction limit on record');
  savedBody = el('tbody'); draftBody = el('tbody'); pxNote = el('div', { class: 'msg info hidden', role: 'status' }); valBox = el('div', { class: 'valbox' }); previewBox = el('div', { class: 'previewline hidden', role: 'status' });
  resultMsg = el('div', { class: 'msg hidden', role: 'status' });
  const table = el('table', { class: 'sec' },
    el('thead', {}, el('tr', {}, el('th', { class: 'col-sr', text: 'Sr' }), el('th', { text: 'Share Co' }),
      el('th', { class: 'col-unit num', text: 'Share Unit' }), el('th', { class: 'col-amt num', text: 'Share Amt per Share' }), el('th', { class: 'col-tot num', text: 'Total Share Amt (Unit x Amt)' }),
      el('th', { text: 'Maker (entered by / on)' }), el('th', { text: 'Last modified by / on' }), el('th', { text: 'Checker (authorized by / on)' }),
      el('th', { text: 'Status' }), el('th', { text: 'Action' }))),
    savedBody, draftBody);
  const add = el('button', { class: 'plain', type: 'button', text: '+ Add row', onclick: () => { addDraft().combo.input.focus(); } });
  const hist = el('button', { class: 'plain', type: 'button', text: 'View history (who / when)', onclick: historyView });
  const histWin = el('button', { class: 'plain', type: 'button', text: 'History window ⧉ (LTV / Margin at every change + SQL commands)', title: 'Opens the account history in a separate window', onclick: () => openHistoryWindow(acct) });
  box.replaceChildren(coreLine, acctLine, valBox, previewBox, pxNote, el('div', { class: 'tablewrap' }, table), el('div', { class: 'actions' }, add, hist, histWin), resultMsg, coreDetails());
  renderSaved(); addDraft();
}
// ---------- core banking record: every column of CoreAccount and of the CoreSanction sanction rows ----------
function fmtCoreVal(v) {
  if (v == null || v === '') return '—';
  if (typeof v === 'string') {
    const m = /^(\d{4}-\d{2}-\d{2})T00:00:00(\.0+)?Z?$/.exec(v);
    if (m) return fmtDate(v);
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v)) return fmtDateTime(v);
  }
  return String(v);
}
function coreDetails() {
  const box = el('div', { class: 'corebox' });
  const det = el('details', { class: 'coredet', open: '' }, el('summary', { text: 'Core banking record (CoreAccount account · CoreSanction sanction rows)' }), box);
  const a = acct; let loaded = false;
  async function load() {
    if (loaded) return; loaded = true; box.replaceChildren(el('p', { class: 'hint', text: 'Loading core banking record…' }));
    try {
      const d = await api('/api/core?' + new URLSearchParams(a));
      const kv = o => el('div', { class: 'kvgrid' }, ...Object.entries(o).map(([k, v]) => el('div', { class: 'kvitem' }, el('small', { text: k }), el('div', { text: fmtCoreVal(v) }))));
      const keys = d.sanctions.length ? Object.keys(d.sanctions[0]) : [];
      box.replaceChildren(el('h2', { text: 'Account (CoreAccount)' }), kv(d.account),
        el('h2', { text: 'Sanction / limit rows (CoreSanction), latest first' }),
        d.sanctions.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'res' }, el('thead', {}, el('tr', {}, ...keys.map(k => el('th', { text: k })))),
          el('tbody', {}, ...d.sanctions.map(r => el('tr', {}, ...keys.map(k => el('td', { text: fmtCoreVal(r[k]) }))))))) : el('p', { class: 'hint', text: 'No sanction rows in CoreSanction for this account.' }));
    } catch (err) { loaded = false; if (err.status === 401) return loginView(); box.replaceChildren(el('div', { class: 'msg error', text: err.message })); }
  }
  load();
  return det;
}
// A saved row. Only the maker who entered a still-pending row can edit / delete it (inline); everybody else can only view.
// Once authorized a row is fixed: a new valuation (Revalue) is added instead, and only a checker can delete it (with a reason and a confirmation).
function renderSaved() {
  acctLine.textContent = `Branch ${acct.br} · Prd ${acct.prd} · Ac No ${acct.ac} — ${saved.length ? saved.length + ' record(s) on file' : 'no share security on file for this account (the core banking record is shown above)'}`;
  const me = user.userCode.toUpperCase(), trs = [], groups = new Map();
  for (const r of saved) { const k = lineOf(r); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }   // each group: newest valuation first
  for (const [k, rows] of groups) {
    const many = rows.length > 1, open = openLines.has(k);
    rows.forEach((r, i) => {
      const first = i === 0, earlier = i < rows.length - 1, laterExists = i > 0;
      if (!first && !open && editKey !== keyOf(r)) return;
      if (editKey === keyOf(r)) trs.push(editRow(r, earlier));
      else trs.push(viewRow(r, { latest: first, earlier, laterExists, mine: String(r.MakerName || '').toUpperCase() === me }));
      if (first && priceKey === keyOf(r)) trs.push(priceRow(r));
      if (first && revalKey === lineOf(r)) trs.push(revalRow(r));
      if (first && many) trs.push(el('tr', { class: 'earliertoggle' }, el('td', { colspan: '10' }, el('button', { class: 'plain small', type: 'button', text: open ? `▾ Hide earlier valuations (${rows.length - 1})` : `▸ Show earlier valuations (${rows.length - 1}) – every earlier price and unit record is kept`, onclick: () => { if (open) openLines.delete(k); else openLines.add(k); renderSaved(); } }))));
    });
  }
  savedBody.replaceChildren(...trs);
  renderPxNote(); renumber(); renderValuation(); updatePreview();
}
// the newest price upload that changed a price of this account, for verification
function renderPxNote() {
  if (!pxNote) return;
  const ups = saved.filter(r => r.PriceChange && r.PriceChange.kind === 'UPLOAD' && lineLatest(r));
  if (!ups.length) { pxNote.classList.add('hidden'); pxNote.replaceChildren(); return; }
  const top = ups.reduce((m, r) => (String(r.PriceChange.at) > String(m.PriceChange.at) ? r : m));
  pxNote.replaceChildren(el('b', { text: 'Prices changed by an upload – please verify: ' }), `${ups.length} share line(s) of this account got new prices from upload #${top.PriceChange.uploadId} of `, el('b', { text: fmtDateTime(top.PriceChange.at) }), ` (by ${top.PriceChange.by || '-'}). They are marked in the table.`);
  pxNote.classList.remove('hidden');
}
const lineLatest = r => { const same = saved.filter(x => lineOf(x) === lineOf(r)); return same.every(x => new Date(x.Sancdt) <= new Date(r.Sancdt)); };
// the small marker under a price: who / what changed it last, with date and time
function pxBadge(r) {
  const p = r.PriceChange; if (!p) return null;
  const was = p.old != null ? ` · was ${fmtAmt(p.old)} → ${fmtAmt(p.now)}` : '';
  return el('div', { class: 'sub pxchg ' + (p.kind === 'UPLOAD' ? 'pxup' : 'pxman') },
    p.kind === 'UPLOAD' ? `Price updated by upload #${p.uploadId} on ${fmtDateTime(p.at)}${was} – verify` : `Price typed by ${p.by || '-'} on ${fmtDateTime(p.at)}${was}`);
}
function viewRow(r, f) {
  const auth = Number(r.Status) === 1, claimed = Number(r.ClaimActive) === 1, just = savedKey === keyOf(r);
  const statusKids = [el('span', { class: auth ? 'ok' : 'pend', text: auth ? 'Authorized (1)' : 'Entered (0) – pending' })];
  if (!auth && claimed) statusKids.push(el('div', { class: 'sub', text: `Being authorized by ${r.ClaimedBy} (taken ${fmtDateTime(r.ClaimedAt)})` }));
  if (!f.latest) statusKids.push(el('div', { class: 'sub', text: 'Previous valuation' }));
  const delisted = f.latest && isDelisted(r.ShareCo), cur = f.latest && !delisted ? priceOfName(r.ShareCo) : null;
  if (delisted) statusKids.push(el('div', { class: 'sub warnline', text: 'Delisted share – last recorded value, not counted' }));
  if (just) statusKids.push(el('div', { class: 'savedtag', text: '✔ Saved to the database' }));
  const act = el('td', {});
  if (!auth && f.latest) {
    if (f.mine && !claimed) act.append(el('button', { class: 'plain small', type: 'button', text: 'Edit', onclick: () => { editKey = keyOf(r); revalKey = null; savedKey = null; renderSaved(); } }),
      el('button', { class: 'plain small danger', type: 'button', text: 'Delete', onclick: () => deleteSaved(r, false) }));
    else act.append(el('div', { class: 'sub', text: f.mine ? 'Locked: a checker has taken it' : `View only – entered by ${r.MakerName}` }));
  } else if (auth && f.latest) {
    if (!delisted) act.append(el('button', { class: 'plain small', type: 'button', text: 'Change units', title: 'Change the number of share units of this security (the price is the latest uploaded price)', onclick: () => { revalKey = lineOf(r); editKey = null; savedKey = null; renderSaved(); } }));
  }
  // every maker and every checker may change the Share Amt per Share of the newest record of a line (not while another checker holds it)
  if (f.latest && !delisted && !(claimed && String(r.ClaimedBy || '').toUpperCase() !== user.userCode.toUpperCase()))
    act.append(el('button', { class: 'plain small', type: 'button', text: 'Change price', title: 'Change the Share Amt per Share (the next price upload replaces it again)', onclick: () => { priceKey = keyOf(r); editKey = null; revalKey = null; savedKey = null; renderSaved(); } }));
  if (auth && user.canDeleteAuthorized) act.append(el('button', { class: 'plain small danger', type: 'button', text: 'Delete', title: 'Delete this authorized entry (checkers only; a reason is required and the deletion stays in the history)', onclick: () => deleteSaved(r, true) }));
  return el('tr', { class: (f.latest ? '' : 'prev ') + (just ? 'justsaved' : '') },
    el('td', { text: String(r.SrNo) }), el('td', { text: r.ShareCo }),
    el('td', { class: 'num', text: fmtInt(r.ShareUnit) }), el('td', { class: 'num' }, el('div', { text: fmtAmt(r.ShareAmt) }), f.latest ? pxBadge(r) : null, cur ? el('div', { class: 'sub', text: `uploaded price as of ${fmtDateTime(cur.PriceAt)}` }) : null, cur && Math.abs(Number(cur.Price) - Number(r.ShareAmt)) > 0.00005 ? el('div', { class: 'sub warnline', text: `latest uploaded: ${fmtAmt(cur.Price)}` }) : null),
    el('td', { class: 'num' }, el('div', { text: totText(r.ShareUnit, r.ShareAmt, r.TotShareAmt) }), el('div', { class: 'sub', text: `w.e.f. ${fmtDate(r.TotShareAmtEffDate)}` })),
    who(r.MakerName, r.MakerDate), who(r.ModifiedBy, r.ModifiedDate),
    auth ? who(r.CheckerName, r.CheckerDate) : el('td', {}, el('div', { class: 'sub', text: 'Not yet authorized' })),
    el('td', {}, ...statusKids), act);
}
// Inline edit of a pending row (no pop-up). In a later valuation of a security, Share Co and Share Unit stay fixed.
function editRow(r, locked) {
  const d = {};
  d.combo = makeCombo(() => { d.unit.focus(); d.syncPrice(true); }); if (!locked) d.combo.set(r.ShareCo);
  d.unit = el('input', { class: 'control num', type: 'number', min: '1', step: '1', inputmode: 'numeric', 'aria-label': 'Share Unit', value: String(r.ShareUnit) });
  d.amt = moneyInput('Share Amt per Share'); d.amt.value = priceStr(r.ShareAmt ?? 0);
  d.tot = el('input', { class: 'control num', readonly: '', tabindex: '-1', 'aria-label': 'Total Share Amt' });
  bindTotal(d.unit, d.amt, d.tot);
  d.pref = priceRef(d, locked ? r.ShareCo : null, true); if (!locked) d.combo.input.addEventListener('input', () => { d.amtTouched = false; d.amt.value = ''; d.tot.value = ''; d.pref.replaceChildren(); }); d.syncPrice();
  d.err = el('span', { class: 'rowmsg hidden' });
  const save = el('button', { class: 'small', type: 'button', text: 'Save', onclick: () => saveEdit(r, d, save) });
  const cancel = el('button', { class: 'plain small', type: 'button', text: 'Cancel', onclick: () => { editKey = null; renderSaved(); maybeRefresh(); } });
  d.unit.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveEdit(r, d, save); } });
  d.tr = el('tr', { class: 'editing' }, el('td', { text: String(r.SrNo) }),
    el('td', {}, locked ? el('div', { text: r.ShareCo }) : d.combo.el, d.pref, d.err), el('td', {}, d.unit), el('td', {}, d.amt), el('td', {}, d.tot),
    el('td', { colspan: '5' }, save, cancel, el('span', { class: 'sub editnote', text: locked ? ' Editing these units: the Share Co is fixed. The Share Amt per Share may be changed too.' : ' Editing in place – Share Amt per Share starts at the latest uploaded price and may be typed. Nothing changes until you press Save.' })));
  return d.tr;
}
function rowError(d, text) { d.err.textContent = text; d.err.classList.toggle('hidden', !text); d.tr.classList.toggle('rowerror', !!text); }
function validAmt(co, unit, amt, locked) {
  if (!locked && !co) return 'Select a Share Co from the list.';
  if (!unit) return 'Enter the Share Unit.';
  if (!amt) return 'Enter the Share Amt per Share (there is no uploaded price for this share).';
  if (!/^\d+(\.\d{1,4})?$/.test(amt) || !(Number(amt) > 0)) return 'Share Amt per Share must be a number greater than zero (up to 4 decimals).';
  if (!/^\d+$/.test(unit) || Number(unit) < 1) return 'Share Unit must be a whole number of at least 1.';
  if (!mulText(unit, amt)) return 'Total Share Amt (Share Unit x Share Amt per Share) is too large.';
  return '';
}
async function saveEdit(r, d, saveBtn) {
  const locked = saved.some(x => lineOf(x) === lineOf(r) && new Date(x.Sancdt) < new Date(r.Sancdt));
  const co = locked ? r.ShareCo : d.combo.value, unit = d.unit.value.trim(), amt = d.amt.value.trim();
  const bad = validAmt(co, unit, amt, locked); if (bad) return rowError(d, bad);
  rowError(d, ''); saveBtn.disabled = true;
  try {
    const res = await api('/api/security', { method: 'PUT', body: JSON.stringify({ ...acct, oldSr: r.SrNo, oldShareCo: r.ShareCo, sancdt: new Date(r.Sancdt).toISOString(), shareCo: co, shareUnit: unit, shareAmt: amt }) });
    saved = res.rows; valuation = res.valuation; editKey = null;
    const row = saved.find(x => x.SrNo === r.SrNo && new Date(x.Sancdt).getTime() === new Date(r.Sancdt).getTime()); savedKey = row ? keyOf(row) : null;
    renderSaved(); showMsg(resultMsg, `${res.message}${row ? ` (Sr ${row.SrNo}, ${fmtDateTime(row.ModifiedDate)})` : ''}`, false); maybeRefresh();
  } catch (err) { saveBtn.disabled = false; if (err.mustReset) return passwordView(true); if (err.status === 401) return loginView(); rowError(d, err.message); }
}
// Change the share units of an existing, authorized security: the Share Co is fixed, the price is the latest uploaded price (nobody types it), the total follows.
// The change is a NEW record that waits for a checker; every earlier record is kept.
function revalRow(r) {
  const d = {};
  d.unit = el('input', { class: 'control num', type: 'number', min: '1', step: '1', inputmode: 'numeric', 'aria-label': 'New Share Unit', value: String(r.ShareUnit) });
  d.amt = moneyInput('Share Amt per Share');
  d.tot = el('input', { class: 'control num', readonly: '', tabindex: '-1', 'aria-label': 'New Total Share Amt' });
  bindTotal(d.unit, d.amt, d.tot);
  d.err = el('span', { class: 'rowmsg hidden' });
  d.combo = { get value() { return r.ShareCo; } }; d.pref = priceRef(d, r.ShareCo); d.syncPrice();
  const save = el('button', { class: 'small', type: 'button', text: 'Save new units', onclick: () => saveReval(r, d, save) });
  const cancel = el('button', { class: 'plain small', type: 'button', text: 'Cancel', onclick: () => { revalKey = null; renderSaved(); maybeRefresh(); } });
  d.unit.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); saveReval(r, d, save); } });
  d.tr = el('tr', { class: 'editing' }, el('td', { text: String(r.SrNo) }), el('td', {}, el('div', { text: r.ShareCo }), el('div', { class: 'sub', text: 'Change of share units (Share Co fixed; Share Amt per Share starts at the latest uploaded price and may be typed)' }), d.pref, d.err),
    el('td', {}, d.unit), el('td', {}, d.amt), el('td', {}, d.tot), el('td', { colspan: '5' }, save, cancel));
  setTimeout(() => d.unit.focus(), 0);
  return d.tr;
}
async function saveReval(r, d, saveBtn) {
  const unit = d.unit.value.trim(), bad = validAmt(r.ShareCo, unit, d.amt.value, true); if (bad) return rowError(d, bad);
  rowError(d, ''); saveBtn.disabled = true;
  try {
    const res = await api('/api/security/revalue', { method: 'POST', body: JSON.stringify({ ...acct, sr: r.SrNo, shareCo: r.ShareCo, shareUnit: unit, shareAmt: d.amt.value.trim() }) });
    saved = res.rows; valuation = res.valuation; revalKey = null; savedKey = res.saved ? keyOf(res.saved) : null;
    renderSaved(); showMsg(resultMsg, res.message, false); maybeRefresh();
  } catch (err) { saveBtn.disabled = false; if (err.mustReset) return passwordView(true); if (err.status === 401) return loginView(); rowError(d, err.message); }
}
// Change ONLY the Share Amt per Share of a security line - every maker and every checker may do it. A waiting entry is changed in place; an authorized record stays valid
// and the new price becomes a NEW waiting record. Whoever changes a price cannot authorize it. The next price upload replaces a typed price again.
function priceRow(r) {
  const d = {}, auth = Number(r.Status) === 1;
  d.unit = el('input', { type: 'hidden', value: String(r.ShareUnit) });
  d.amt = moneyInput('New Share Amt per Share'); d.amt.value = priceStr(r.ShareAmt);
  d.tot = el('input', { class: 'control num', readonly: '', tabindex: '-1', 'aria-label': 'New Total Share Amt' });
  bindTotal(d.unit, d.amt, d.tot);
  d.err = el('span', { class: 'rowmsg hidden' });
  d.combo = { get value() { return r.ShareCo; } }; d.pref = priceRef(d, r.ShareCo, true); d.syncPrice();
  const save = el('button', { class: 'small', type: 'button', text: 'Save new price', onclick: () => savePrice(r, d, save) });
  const cancel = el('button', { class: 'plain small', type: 'button', text: 'Cancel', onclick: () => { priceKey = null; renderSaved(); maybeRefresh(); } });
  d.amt.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); savePrice(r, d, save); } });
  d.tr = el('tr', { class: 'editing' }, el('td', { text: String(r.SrNo) }), el('td', {}, el('div', { text: r.ShareCo }), el('div', { class: 'sub', text: 'Change of Share Amt per Share only (Share Co and Share Unit stay)' }), d.pref, d.err),
    el('td', { class: 'num', text: fmtInt(r.ShareUnit) }), el('td', {}, d.amt), el('td', {}, d.tot),
    el('td', { colspan: '5' }, save, cancel, el('span', { class: 'sub editnote', text: auth ? ' The authorized record stays valid until a checker (not you) authorizes the new price. The next price upload replaces a typed price.' : ' The waiting entry is changed in place; a checker (not you) must authorize it. The next price upload replaces a typed price.' })));
  setTimeout(() => d.amt.focus(), 0);
  return d.tr;
}
async function savePrice(r, d, saveBtn) {
  const amt = d.amt.value.trim(), bad = validAmt(r.ShareCo, String(r.ShareUnit), amt, true); if (bad) return rowError(d, bad);
  rowError(d, ''); saveBtn.disabled = true;
  try {
    const res = await api('/api/security/price', { method: 'POST', body: JSON.stringify({ ...acct, sr: r.SrNo, shareCo: r.ShareCo, shareAmt: amt }) });
    saved = res.rows; valuation = res.valuation; priceKey = null; savedKey = res.saved ? keyOf(res.saved) : null;
    renderSaved(); showMsg(resultMsg, res.message, false); maybeRefresh();
  } catch (err) { saveBtn.disabled = false; if (err.mustReset) return passwordView(true); if (err.status === 401) return loginView(); rowError(d, err.message); }
}
// Delete: a pending entry (its maker only) or, for a checker, ANY authorized entry (the one the checker authorized or one authorized by someone else).
// An authorized entry needs a reason AND an explicit "Are you sure?". The server removes the row and writes who deleted it and when to the history (in the same transaction).
async function deleteSaved(r, authorizedDelete) {
  let reason, confirmed;
  const what = `Sr ${r.SrNo}: ${r.ShareCo}\nUnits: ${fmtInt(r.ShareUnit)}   Amt per share: ${fmtAmt(r.ShareAmt)}   Total: ${totText(r.ShareUnit, r.ShareAmt, r.TotShareAmt)}`;
  if (authorizedDelete) {
    reason = prompt(`Delete the AUTHORIZED entry?\n\n${what}\nEntered by ${r.MakerName || '-'} · authorized by ${r.CheckerName || '-'} on ${fmtDateTime(r.CheckerDate)}\n\nEnter the reason for deleting it (recorded in the history):`);
    if (reason === null) return; reason = reason.trim();
    if (reason.length < 5) return showMsg(resultMsg, 'A reason of at least 5 characters is needed to delete an authorized entry. Nothing was deleted.', true);
    if (!confirm(`ARE YOU SURE?\n\n${what}\n\nThis AUTHORIZED entry will be permanently removed from the database and from this portal.\nIt will remain in the history as "Deleted" by ${user.userName} (${user.userCode}) with the date, time and your reason.\n\nDelete it now?`)) return;
    confirmed = true;
  } else if (!confirm(`Delete this entry?\n\n${what}\n\nThe deletion will be recorded in the history with your User Code and the time.`)) return;
  try {
    const d = await api('/api/security', { method: 'DELETE', body: JSON.stringify({ ...acct, sr: r.SrNo, shareCo: r.ShareCo, sancdt: new Date(r.Sancdt).toISOString(), ...(reason ? { reason } : {}), ...(confirmed ? { confirmed: true } : {}) }) });
    saved = d.rows; valuation = d.valuation; renderSaved(); showMsg(resultMsg, d.message, false);
  } catch (err) { if (err.status === 401) return loginView(); showMsg(resultMsg, err.message, true); }
}
function renumber() {
  let n = saved.reduce((m, r) => Math.max(m, r.SrNo), 0) + 1;
  for (const d of drafts) d.sr.value = String(n++);
}

// ---------- history: a separate page with every entry, edit, new valuation, authorization, deletion (who / when) ----------
let histBox = null;
async function historyView(quiet) {
  setTop(false); onQueue = null;
  let box = quiet && histBox && histBox.isConnected ? histBox : null;   // a live refresh fills the open page again without rebuilding it
  if (!box) {
    box = el('div', { class: 'card' }, el('h1', { text: 'History for this account' }), el('p', { class: 'acctline', text: `Branch ${acct.br} · Prd ${acct.prd} · Ac No ${acct.ac}` }),
      el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: '← Back to the account', onclick: () => mainView(acct) })), el('p', { class: 'hint', text: 'Loading history…' }));
    histBox = box; app.replaceChildren(box);
  }
  liveView = () => historyView(true);
  try {
    const d = await api('/api/security/history?' + new URLSearchParams(acct));
    const act = { ADDED: 'Entered', EDITED: 'Edited', AUTHORIZED: 'Authorized', DELETED: 'Deleted entry', MIGRATED: 'Existing entry', REVALUED: 'New valuation / price update', CLAIMED: 'Taken for authorization', RELEASED: 'Released by checker' };
    const prev = h => (h.Action === 'EDITED' || h.Action === 'REVALUED') && h.OldShareCo != null ? `${h.OldShareCo} / ${fmtInt(h.OldShareUnit)} / ${fmtAmt(h.OldShareAmt)} / ${totText(h.OldShareUnit, h.OldShareAmt, h.OldTotShareAmt)}` : '';
    const head = ['Date & time', 'Action', 'Sr', 'Share Co', 'Share Unit', 'Share Amt per Share', 'Total Share Amt', 'Total w.e.f.', 'Previous (Co / Unit / Per share / Total)', 'Done by', 'Remarks', ''];
    const restore = async h => {
      if (!confirm(`Restore this entry as a NEW PENDING entry?\n\n${h.ShareCo} · ${fmtInt(h.ShareUnit)} units (from history line #${h.HistId}, ${fmtDateTime(h.ActionAt)})\n\nIt is priced at today's uploaded price and a checker must authorize it.`)) return;
      try { const r = await api('/api/security/restore', { method: 'POST', body: JSON.stringify({ histId: h.HistId }) }); alert(r.message); await historyView(); }
      catch (err) { if (err.status === 401) return loginView(); alert(err.message); }
    };
    const body = el('tbody', {}, ...d.rows.flatMap(h => {
      const det = el('tr', { class: 'hidden' }, el('td', { colspan: String(head.length) }, el('div', { class: 'msg info' },
        `History line #${h.HistId} · ${fmtDateTime(h.ActionAt)} · ${h.ActionByName || ''} (${h.ActionBy}) · ${act[h.Action] || h.Action}`, el('br'),
        `Now: ${h.ShareCo} · ${h.ShareUnit == null ? '-' : fmtInt(h.ShareUnit)} units × ${h.ShareAmt == null ? '-' : fmtAmt(h.ShareAmt)} = ${h.ShareUnit == null ? '-' : totText(h.ShareUnit, h.ShareAmt, h.TotShareAmt)}`, el('br'),
        prev(h) ? `Before: ${prev(h)}` : 'Before: -', el('br'), h.Remarks ? `Remarks: ${h.Remarks}` : '')));
      const canRestore = user.canAuthorize && ['DELETED', 'EDITED', 'REVALUED'].includes(h.Action) && h.ShareUnit != null;
      const tr = el('tr', { class: h.Action === 'DELETED' ? 'deletedrow' : '' },
        el('td', { text: fmtDateTime(h.ActionAt) }), el('td', { text: act[h.Action] || h.Action }), el('td', { text: String(h.SrNo) }), el('td', { text: h.ShareCo }),
        el('td', { class: 'num', text: h.ShareUnit == null ? '' : fmtInt(h.ShareUnit) }), el('td', { class: 'num', text: h.ShareAmt == null ? '' : fmtAmt(h.ShareAmt) }),
        el('td', { class: 'num', text: h.ShareUnit == null ? '' : totText(h.ShareUnit, h.ShareAmt, h.TotShareAmt) }), el('td', { text: fmtDate(h.TotShareAmtEffDate) }),
        el('td', { text: prev(h) }), el('td', { text: `${h.ActionByName || ''} (${h.ActionBy})` }), el('td', { text: h.Remarks || '' }),
        el('td', {}, el('button', { class: 'plain small', type: 'button', text: 'View', onclick: () => det.classList.toggle('hidden') }), canRestore ? el('button', { class: 'plain small', type: 'button', text: 'Restore', title: 'Re-create this entry as a new pending entry', onclick: () => restore(h) }) : null));
      return [tr, det];
    }));
    box.lastChild.replaceWith(d.rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'res' }, el('thead', {}, el('tr', {}, ...head.map(t => el('th', { text: t })))), body))
      : el('p', { class: 'hint', text: 'No history recorded for this account yet.' }));
  } catch (err) { if (err.status === 401) return loginView(); box.lastChild.replaceWith(el('div', { class: 'msg error', text: err.message })); }
}

// ---------- checker notification + authorization queue ----------
function stopNotify() { if (notifyTimer) { clearInterval(notifyTimer); notifyTimer = null; } notice.classList.add('hidden'); notice.replaceChildren(); noteBar.classList.add('hidden'); noteBar.replaceChildren(); stopLive(); priceBar.classList.add('hidden'); }
async function refreshNotice() {
  if (!user || !user.canAuthorize || user.mustReset) return;
  try {
    const d = await api('/api/authorizations/count'), parts = [];
    if (d.waiting) parts.push(`${d.waiting} ${d.waiting === 1 ? 'entry is' : 'entries are'} waiting for your authorization.`);
    if (d.mine) parts.push(`You have taken ${d.mine} ${d.mine === 1 ? 'entry' : 'entries'} and not finished ${d.mine === 1 ? 'it' : 'them'} yet.`);
    if (!parts.length) { notice.classList.add('hidden'); notice.replaceChildren(); return; }
    notice.replaceChildren(el('span', { text: parts.join(' ') + ' ' }), el('button', { class: 'small', type: 'button', text: 'Open authorization queue', onclick: showAuthorizations }));
    notice.classList.remove('hidden');
  } catch (err) { if (err.status === 401) loginView(); }
}
function startNotify() { stopNotify(); if (!user || user.mustReset) return; refreshNotes(); if (user.canAuthorize) refreshNotice(); notifyTimer = setInterval(() => { if (user && user.canAuthorize) refreshNotice(); refreshNotes(); }, 120000); }

// ---------- notes for the MAKER: entries a checker deleted, with the checker's reason ----------
async function refreshNotes() {
  if (!user || user.mustReset) return;
  try {
    const d = await api('/api/notices');
    if (!d.unread) { noteBar.classList.add('hidden'); noteBar.replaceChildren(); return; }
    noteBar.replaceChildren(el('span', { text: `${d.unread} of your ${d.unread === 1 ? 'entry was' : 'entries were'} deleted by a checker as incorrect. ` }), el('button', { class: 'small', type: 'button', text: 'Read why', onclick: showDeletedNotes }));
    noteBar.classList.remove('hidden');
  } catch (err) { if (err.status === 401) loginView(); }
}
async function showDeletedNotes() {
  setTop(false); onQueue = null; liveView = null;
  const box = el('div', { class: 'card' }, el('h1', { text: 'Entries deleted by a checker' })), msg = el('div', { class: 'msg hidden', role: 'status' });
  const load = async () => {
    try {
      const d = await api('/api/notices');
      for (const old of box.querySelectorAll('.qsec')) old.remove();
      box.append(el('div', { class: 'qsec' }, d.rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'res' },
        el('thead', {}, el('tr', {}, ...['Deleted on', 'Br Code', 'Ac No', 'Sr', 'Share Co', 'Share Unit', 'Share Amt per Share', 'Deleted by', 'Why it was deleted', ''].map(t => el('th', { text: t })))),
        el('tbody', {}, ...d.rows.map(r => el('tr', { class: r.SeenAt ? '' : 'unread' }, el('td', { text: fmtDateTime(r.CreatedAt) }), el('td', { text: String(r.BrCode) }), el('td', { text: fmtAc(String(r.AcNo).trim()) }), el('td', { text: String(r.SrNo) }), el('td', { text: r.ShareCo }),
          el('td', { class: 'num', text: fmtInt(r.ShareUnit) }), el('td', { class: 'num', text: fmtAmt(r.ShareAmt) }), el('td', { text: `${r.DeletedByName || ''} (${r.DeletedBy})` }), el('td', { text: r.Reason, style: 'max-width:360px;white-space:pre-wrap' }),
          el('td', {}, r.SeenAt ? el('span', { class: 'sub', text: 'read' }) : el('button', { class: 'plain small', type: 'button', text: 'Mark as read', onclick: async () => { await api('/api/notices/ack', { method: 'POST', body: JSON.stringify({ ids: [r.NoticeId] }) }); await load(); refreshNotes(); } }))))))) : el('p', { class: 'hint', text: 'No entry of yours was deleted by a checker in the last 30 days.' })));
      msg.classList.add('hidden');
    } catch (err) { if (err.status === 401) return loginView(); showMsg(msg, err.message, true); }
  };
  box.append(el('p', { class: 'hint', text: 'A checker found these entries of yours incorrect and deleted them instead of authorizing. The reason is written by the checker. Enter the entry again correctly if it is still needed. The deletion is also in the account history.' }),
    el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: '← Back', onclick: () => mainView(acct || undefined) }),
      el('button', { class: 'plain', type: 'button', text: 'Mark all as read', onclick: async () => { try { await api('/api/notices/ack', { method: 'POST', body: JSON.stringify({ all: true }) }); await load(); refreshNotes(); } catch (err) { showMsg(msg, err.message, true); } } })), msg);
  app.replaceChildren(box); await load();
}

// ---------- price changes for verification: by an upload of the Share Value & Margin portal (number, date and time) or typed by a person ----------
let pxDays = 7;
async function showPriceChanges() {
  setTop(false); onQueue = null;
  const box = el('div', { class: 'card' }, el('h1', { text: 'Price changes – for verification' })), msg = el('div', { class: 'msg hidden', role: 'status' });
  const sel = el('select', { class: 'control small', 'aria-label': 'Period' }, ...[[1, 'last 24 hours'], [7, 'last 7 days'], [30, 'last 30 days'], [90, 'last 90 days']].map(([v, t]) => el('option', { value: String(v), text: t })));
  sel.value = String(pxDays);
  box.append(el('p', { class: 'hint', text: 'Every Share Amt per Share changed by a price upload of the Share Value & Margin portal (upload number, date and time) or typed by a person, newest first. The next upload replaces typed prices again.' }),
    el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: '← Back', onclick: () => mainView(acct || undefined) }), el('span', { class: 'sub', text: ' Show: ' }), sel), msg);
  app.replaceChildren(box);
  const load = async () => {
    try {
      const d = await api('/api/price-changes?days=' + pxDays);
      for (const old of box.querySelectorAll('.qsec')) old.remove();
      const open = h => { const ac = String(h.AcNo).trim(); mainView({ br: String(h.BrCode).padStart(2, '0'), prd: ac.slice(0, 8).trim(), ac: ac.slice(19, 24) }); };
      const rows = d.rows.map(h => el('tr', {}, el('td', { text: fmtDateTime(h.ActionAt) }),
        el('td', {}, h.Kind === 'UPLOAD' ? el('b', { text: `Upload #${h.UploadId}` }) : el('span', { text: 'Typed by a user' }), el('div', { class: 'sub', text: `${h.ActionByName || ''} (${h.ActionBy})` })),
        el('td', { text: String(h.BrCode) }), el('td', { text: fmtAc(String(h.AcNo).trim()) }), el('td', { text: String(h.SrNo) }), el('td', { text: h.ShareCo }), el('td', { class: 'num', text: fmtInt(h.ShareUnit) }),
        el('td', { class: 'num', text: h.OldShareAmt == null ? '' : fmtAmt(h.OldShareAmt) }), el('td', { class: 'num pxnew', text: fmtAmt(h.ShareAmt) }),
        el('td', { class: 'num', text: h.OldShareAmt == null ? '' : totText(h.ShareUnit, h.OldShareAmt, h.OldTotShareAmt) }), el('td', { class: 'num', text: totText(h.ShareUnit, h.ShareAmt, h.TotShareAmt) }),
        el('td', { text: h.Status == null ? 'Record since replaced / deleted' : Number(h.Status) === 1 ? 'Authorized' : 'Waiting for authorization' }),
        el('td', {}, el('button', { class: 'plain small', type: 'button', text: 'Open account', onclick: () => open(h) }))));
      box.append(el('div', { class: 'qsec' }, rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'res' }, el('thead', {}, el('tr', {}, ...['Date & time', 'Changed by', 'Br', 'Account', 'Sr', 'Share Co', 'Units', 'Old price', 'New price', 'Old total', 'New total', 'Status', ''].map(t => el('th', { text: t })))), el('tbody', {}, ...rows)))
        : el('p', { class: 'hint', text: `No price changes in the ${sel.options[sel.selectedIndex].text}.` })));
      if (d.rows.length === 500) showMsg(msg, 'Only the newest 500 changes are shown. Choose a shorter period to see fewer.', false); else msg.classList.add('hidden');
    } catch (err) { if (err.status === 401) return loginView(); showMsg(msg, err.message, true); }
  };
  sel.addEventListener('change', () => { pxDays = Number(sel.value); load(); });
  liveView = load; await load();
}
async function showDelisted() {
  setTop(false); onQueue = null; liveView = null;
  const box = el('div', { class: 'card' }, el('h1', { text: 'Delisted shares' })), msg = el('div', { class: 'msg hidden', role: 'status' });
  const LBL = { UNDER_REVIEW: 'Under review', REPLACE_SHARE: 'Replace with another share', RECOVER_LOAN: 'Recover / reduce the loan', KEEP_EXCLUDED: 'Keep, excluded from calculations', DELETE_ENTRY: 'Delete the entry' };
  box.append(el('p', { class: 'hint', text: 'Shares that are no longer in the latest uploaded price file. They are shown with their last recorded value and are NOT counted in any total, LTV or margin. A checker decides what to do; to delete an entry use its Delete button on the account screen.' }),
    el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: '← Back', onclick: () => mainView(acct || undefined) })), msg);
  app.replaceChildren(box);
  const load = async () => {
    try {
      const d = await api('/api/delisted');
      for (const old of box.querySelectorAll('.qsec')) old.remove();
      const rows = d.lines.map(l => {
        const dec = el('select', { class: 'control' }, d.decisions.map(x => el('option', { value: x, text: LBL[x] }))), note = el('input', { class: 'control', placeholder: 'Note (required except "Under review")', maxlength: '300', value: l.Note || '' });
        if (l.Decision) dec.value = l.Decision;
        const save = el('button', { class: 'small', type: 'button', text: 'Save decision', onclick: async () => { try { await api('/api/delisted/review', { method: 'POST', body: JSON.stringify({ br: l.BrCode, acNo: l.AcNo, sr: l.SrNo, decision: dec.value, note: note.value }) }); await load(); showMsg(msg, 'Decision saved.', false); } catch (err) { showMsg(msg, err.message, true); } } });
        return el('tr', {}, el('td', { text: String(l.BrCode) }), el('td', { text: fmtAc(String(l.AcNo).trim()) }), el('td', { text: l.CustName || '' }), el('td', { text: String(l.SrNo) }), el('td', { text: l.ShareCo }), el('td', { class: 'num', text: fmtInt(l.ShareUnit) }), el('td', { class: 'num', text: fmtAmt(l.LastPrice) }),
          el('td', { text: fmtDateTime(l.LastPriceAt) }), el('td', { class: 'num', text: fmtAmt(l.LastRecordedValue) }), el('td', { text: fmtDate(l.DelistedOn) }),
          ...(d.canDecide ? [el('td', {}, dec), el('td', {}, note), el('td', {}, save)] : [el('td', { text: l.Decision ? LBL[l.Decision] : 'No decision yet' }), el('td', { text: l.Note || '' }), el('td', { text: l.DecidedByName ? `${l.DecidedByName} ${fmtDateTime(l.DecidedAt)}` : '' })]));
      });
      box.append(el('div', { class: 'qsec' }, rows.length ? el('div', { class: 'tablewrap' }, el('table', { class: 'res' }, el('thead', {}, el('tr', {}, ...['Br', 'Account', 'Customer', 'Sr', 'Delisted share', 'Units', 'Last price', 'As of', 'Last value (not counted)', 'Delisted on', 'Decision', 'Note', d.canDecide ? '' : 'Decided by'].map(t => el('th', { text: t })))), el('tbody', {}, ...rows)))
        : el('p', { class: 'hint', text: 'No entry holds a delisted share.' })));
    } catch (err) { if (err.status === 401) return loginView(); showMsg(msg, err.message, true); }
  };
  liveView = load; await load();
}
async function showAuthorizations() {
  setTop(false);
  const box = el('div', { class: 'card' }, el('h1', { text: 'Makers / Authorization queue' }));
  const msg = el('div', { class: 'msg hidden', role: 'status' });
  box.append(el('p', { class: 'hint', text: 'Tick one or many entries and use the buttons above the table: Take, Take & authorize, Authorize, Release - together or one by one. An entry that is WRONG can be deleted (Delete…) instead of being released to the other checkers: you must write the reason and the maker is told. You never see entries you entered or edited yourself.' }),
    el('div', { class: 'actions' }, el('button', { class: 'plain', type: 'button', text: '← Back', onclick: () => mainView(acct || undefined) }),
      el('button', { class: 'plain', type: 'button', text: 'Refresh queue', onclick: () => loadQueue(box, msg) })), msg);
  app.replaceChildren(box); liveView = null; onQueue = { box, msg }; await loadQueue(box, msg);
}
async function loadQueue(box, msg) {
  try {
    const data = await api('/api/authorizations');
    const money = r => `${fmtAmt(r.ShareAmt)} per share × ${fmtInt(r.ShareUnit)} = ${totText(r.ShareUnit, r.ShareAmt, r.TotShareAmt)}`;
    const keyOfRow = r => ({ br: r.BrCode, ac: String(r.AcNo).trim(), sancdt: new Date(r.Sancdt).toISOString(), sr: r.SrNo, shareCo: r.ShareCo });
    const act = async (r, path, ok) => {
      try { await api(path, { method: 'POST', body: JSON.stringify(path.endsWith('authorize') ? { ...keyOfRow(r), shareUnit: r.ShareUnit, shareAmt: r.ShareAmt, totShareAmt: r.TotShareAmt } : keyOfRow(r)) }); await loadQueue(box, msg); showMsg(msg, ok(r), false); refreshNotice(); }
      catch (err) { if (err.status === 401) return loginView(); await loadQueue(box, msg); showMsg(msg, err.message, true); refreshNotice(); }
    };
    const latestCell = r => { const c = priceOfName(r.ShareCo), delisted = isDelisted(r.ShareCo);
      if (delisted) return el('td', { class: 'num' }, el('div', { class: 'sub warnline', text: 'delisted' }));
      if (!c) return el('td', { class: 'num' }, el('div', { class: 'sub', text: 'none uploaded' }));
      const diff = Math.abs(Number(c.Price) - Number(r.ShareAmt)) > 0.00005;
      return el('td', { class: 'num' }, el('div', { text: fmtAmt(c.Price) }), el('div', { class: 'sub', text: `as of ${fmtDateTime(c.PriceAt)}` }), diff ? el('div', { class: 'sub warnline', text: 'differs from the entry' }) : null); };
    const refLine = r => { const c = priceOfName(r.ShareCo); return c ? `\nLatest uploaded price: ${fmtAmt(c.Price)} as of ${fmtDateTime(c.PriceAt)}` : '\nLatest uploaded price: none'; };
    // ---- selection: tick entries, then work on all ticked entries at once (or on one with its own buttons) ----
    const rk = r => [r.BrCode, String(r.AcNo).trim(), r.SrNo, r.ShareCo, new Date(r.Sancdt).toISOString()].join('|');
    const alive = new Set(data.rows.map(rk)); for (const k of [...qSel]) if (!alive.has(k)) qSel.delete(k);
    const counters = [];
    const paintCount = () => { for (const c of counters) c.node.textContent = `${c.rows.filter(r => qSel.has(rk(r))).length} of ${c.rows.length} selected`; for (const cb of box.querySelectorAll('input[data-all]')) { const rows = counters.find(c => c.name === cb.dataset.all).rows, n = rows.filter(r => qSel.has(rk(r))).length; cb.checked = rows.length > 0 && n === rows.length; cb.indeterminate = n > 0 && n < rows.length; } };
    const chosen = rows => rows.filter(r => qSel.has(rk(r)));
    const LABEL = { take: 'Taken', authorize: 'Authorized', takeauthorize: 'Taken and authorized', release: 'Released', delete: 'Deleted' };
    const bulk = async (action, rows) => {
      if (!rows.length) return showMsg(msg, 'Tick at least one entry first.', true);
      const n = rows.length, what = `${n} ${n === 1 ? 'entry' : 'entries'}`, sum = rows.reduce((t, r) => t + Number(r.TotShareAmt || 0), 0);
      const differ = rows.filter(r => { const c = priceOfName(r.ShareCo); return c && Math.abs(Number(c.Price) - Number(r.ShareAmt)) > 0.00005; }).length;
      let reason = null;
      if (action === 'delete') {
        reason = (prompt(`DELETE ${what} that ${n === 1 ? 'is' : 'are'} wrong?\n\nThe ${n === 1 ? 'entry is' : 'entries are'} removed for good (not given to other checkers) and the maker is told why.\nWrite the REASON for the maker (at least 5 characters):`) || '').trim();
        if (!reason) return; if (reason.length < 5) return showMsg(msg, 'A reason of at least 5 characters is needed. Nothing was deleted.', true);
      } else {
        const q = { take: `Take ${what} for authorization?`, authorize: `AUTHORIZE ${what}?\nTotal Share Amt of the selection: ${fmtAmt(sum)}`, takeauthorize: `TAKE and AUTHORIZE ${what} in one step?\nTotal Share Amt of the selection: ${fmtAmt(sum)}`, release: `Release ${what} back to the other checkers?` }[action];
        if (!confirm(q + (differ && /authorize/.test(action) ? `\n\nNote: ${differ} of them carry${differ === 1 ? 's' : ''} a price that differs from the latest uploaded price.` : '') + (/authorize/.test(action) ? '\n\nYou have checked each ticked entry in the list.' : ''))) return;
      }
      const items = rows.map(r => ({ ...keyOfRow(r), shareUnit: r.ShareUnit, shareAmt: r.ShareAmt, totShareAmt: r.TotShareAmt }));
      try {
        const d = await api('/api/authorizations/bulk', { method: 'POST', body: JSON.stringify({ action, reason: reason || undefined, items }) });
        const bad = d.results.filter(x => !x.ok); for (const x of d.results) if (x.ok) qSel.delete(rk(rows[d.results.indexOf(x)]));
        await loadQueue(box, msg); msg.style.whiteSpace = 'pre-line';
        showMsg(msg, `${LABEL[action]}: ${d.done}.` + (bad.length ? ` Not done: ${bad.length}.\n` + bad.slice(0, 10).map(x => `• ${x.shareCo} (${x.key}): ${x.error}`).join('\n') : ''), bad.length > 0); refreshNotice();
      } catch (err) { if (err.status === 401) return loginView(); await loadQueue(box, msg); showMsg(msg, err.message, true); refreshNotice(); }
    };
    const delOne = r => bulk('delete', [r]);
    const table = (rows, buttons, name) => el('div', { class: 'tablewrap' }, el('table', { class: 'res' },
      el('thead', {}, el('tr', {}, el('th', {}, el('input', { type: 'checkbox', 'data-all': name, title: 'Tick / untick all', 'aria-label': 'Select all', onchange: e => { for (const r of rows) (e.currentTarget.checked ? qSel.add(rk(r)) : qSel.delete(rk(r))); for (const cb of box.querySelectorAll(`input[data-sel="${name}"]`)) cb.checked = e.currentTarget.checked; paintCount(); } })),
        ...['Br Code', 'Ac No', 'Sr', 'Share Co', 'Share Unit', 'Share Amt per Share', 'Latest uploaded price', 'Price changed by / on', 'Total Share Amt (w.e.f.)', 'Previous valuation', 'Maker / date', 'Action'].map(t => el('th', { text: t })))),
      el('tbody', {}, ...rows.map(r => el('tr', {}, el('td', {}, el('input', { type: 'checkbox', 'data-sel': name, checked: qSel.has(rk(r)), 'aria-label': 'Select this entry', onchange: e => { if (e.currentTarget.checked) qSel.add(rk(r)); else qSel.delete(rk(r)); paintCount(); } })),
        el('td', { text: String(r.BrCode) }), el('td', { text: fmtAc(String(r.AcNo).trim()) }), el('td', { text: String(r.SrNo) }), el('td', { text: r.ShareCo }),
        el('td', { class: 'num', text: fmtInt(r.ShareUnit) }), el('td', { class: 'num', text: fmtAmt(r.ShareAmt) }), latestCell(r), el('td', {}, pxBadge(r) || el('div', { class: 'sub', text: '—' })),
        el('td', { class: 'num' }, el('div', { text: totText(r.ShareUnit, r.ShareAmt, r.TotShareAmt) }), el('div', { class: 'sub', text: `w.e.f. ${fmtDate(r.TotShareAmtEffDate)}` })),
        el('td', { class: 'num', text: r.PrevShareAmt == null ? '—' : `${fmtAmt(r.PrevShareAmt)} / ${totText(r.ShareUnit, r.PrevShareAmt, r.PrevTotShareAmt)}` }),
        who(r.MakerName, r.MakerDate), el('td', {}, ...buttons(r)))))));
    const toolbar = (name, rows, btns) => { const c = el('span', { class: 'sub' }); counters.push({ name, rows, node: c }); return el('div', { class: 'actions bulkbar' }, c, ...btns.map(([t, cls, fn]) => el('button', { class: cls, type: 'button', text: t, onclick: fn }))); };
    const mine = data.rows.filter(r => Number(r.Mine) === 1), waiting = data.rows.filter(r => Number(r.Mine) !== 1);
    for (const old of box.querySelectorAll('.qsec')) old.remove();
    const sec = (title, ...nodes) => el('div', { class: 'qsec' }, el('h2', { text: title }), ...nodes);
    const delBtn = r => el('button', { class: 'plain small danger', type: 'button', text: 'Delete…', title: 'This entry is wrong: delete it and tell the maker why (it is NOT given to other checkers)', onclick: () => delOne(r) });
    box.append(sec(`Taken by you – authorize or release (${mine.length})`, mine.length ? el('div', {}, toolbar('mine', mine, [['Authorize selected', 'small', () => bulk('authorize', chosen(mine))], ['Release selected', 'plain small', () => bulk('release', chosen(mine))], ['Delete selected…', 'plain small danger', () => bulk('delete', chosen(mine))]]), table(mine, r => [
      el('button', { class: 'small', type: 'button', text: 'Authorize', onclick: () => { if (confirm(`Authorize Br ${r.BrCode} / Ac ${fmtAc(String(r.AcNo).trim())} / Sr ${r.SrNo}\n${r.ShareCo}\n${money(r)}${refLine(r)}\nMade by ${r.MakerName}?`)) act(r, '/api/authorizations/authorize', x => `Authorized ${x.BrCode}/${fmtAc(String(x.AcNo).trim())} Sr ${x.SrNo}.`); } }),
      el('button', { class: 'plain small', type: 'button', text: 'Release', onclick: () => act(r, '/api/authorizations/release', x => `Released Sr ${x.SrNo}.`) }), delBtn(r)], 'mine')) : el('p', { class: 'hint', text: 'Nothing taken.' })),
      sec(`Waiting for a checker (${waiting.length})`, waiting.length ? el('div', {}, toolbar('waiting', waiting, [['Take selected', 'small', () => bulk('take', chosen(waiting))], ['Take & authorize selected', 'small', () => bulk('takeauthorize', chosen(waiting))], ['Delete selected…', 'plain small danger', () => bulk('delete', chosen(waiting))]]), table(waiting, r => [
        el('button', { class: 'small', type: 'button', text: 'Take for authorization', onclick: () => act(r, '/api/authorizations/claim', x => `Taken: ${x.BrCode}/${fmtAc(String(x.AcNo).trim())} Sr ${x.SrNo}. Check it and press Authorize.`) }), delBtn(r)], 'waiting')) : el('p', { class: 'hint', text: 'No pending entries to take.' })));
    paintCount();
    if (!data.rows.length) showMsg(msg, 'No pending entries to authorize.', false); else msg.classList.add('hidden');
  } catch (err) { if (err.status === 401) return loginView(); showMsg(msg, err.message, true); }
}

// ---------- draft (new) rows ----------
function addDraft() {
  const d = { saving: false };
  d.sr = el('input', { class: 'control', readonly: '', tabindex: '-1', 'aria-label': 'Sr' });
  d.combo = makeCombo(() => { d.unit.focus(); d.syncPrice(true); });
  d.unit = el('input', { class: 'control num', type: 'number', min: '1', step: '1', inputmode: 'numeric', 'aria-label': 'Share Unit' });
  d.amt = moneyInput('Share Amt per Share', 'uploaded price');
  d.tot = el('input', { class: 'control num', readonly: '', tabindex: '-1', placeholder: 'auto', 'aria-label': 'Total Share Amt (calculated)' });
  bindTotal(d.unit, d.amt, d.tot);
  d.unit.addEventListener('input', updatePreview); d.amt.addEventListener('input', updatePreview);
  d.pref = priceRef(d); d.combo.input.addEventListener('input', () => { d.amtTouched = false; d.amt.value = ''; d.tot.value = ''; d.pref.replaceChildren(); updatePreview(); });
  d.err = el('span', { class: 'rowmsg hidden' });
  d.submit = el('button', { class: 'small', type: 'button', text: 'Save', title: 'Save this entry to the account (database)', onclick: () => trySave(d) });
  d.remove = el('button', { class: 'plain small', type: 'button', text: 'Clear', onclick: () => clearDraft(d) });
  d.unit.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); trySave(d); } });
  d.tr = el('tr', {}, el('td', {}, d.sr), el('td', {}, d.combo.el, d.pref, d.err), el('td', {}, d.unit), el('td', {}, d.amt), el('td', {}, d.tot), el('td', { colspan: '5' }, d.submit, d.remove));
  drafts.push(d); draftBody.append(d.tr); renumber();
  return d;
}
// Clear empties the row; an extra blank row (when there is more than one) is removed.
function clearDraft(d) {
  if (drafts.length > 1) { drafts = drafts.filter(x => x !== d); d.tr.remove(); renumber(); updatePreview(); return; }
  d.combo.reset(); d.amtTouched = false; d.pref.replaceChildren(); d.unit.value = ''; d.amt.value = ''; d.tot.value = ''; rowError(d, ''); updatePreview();
}
async function trySave(d) {
  if (d.saving) return;
  const co = d.combo.value, unit = d.unit.value.trim(), amt = d.amt.value.trim();
  const bad = validAmt(co, unit, amt, false); if (bad) return rowError(d, bad);
  d.saving = true; rowError(d, ''); d.tr.classList.add('saving');
  [d.unit, d.amt, d.combo.input, d.submit, d.remove].forEach(i => { i.disabled = true; });
  try {
    const res = await api('/api/security', { method: 'POST', body: JSON.stringify({ ...acct, shareCo: co, shareUnit: unit, shareAmt: amt }) });
    saved = res.rows; valuation = res.valuation; drafts = drafts.filter(x => x !== d); d.tr.remove(); savedKey = res.saved ? keyOf(res.saved) : null;
    renderSaved(); if (!drafts.length) addDraft();
    showMsg(resultMsg, res.saved ? `✔ Saved to the database as Sr ${res.sr}: ${res.saved.ShareCo}, total ${totText(res.saved.ShareUnit, res.saved.ShareAmt, res.saved.TotShareAmt)} (w.e.f. ${fmtDate(res.saved.TotShareAmtEffDate)}), entered by ${res.saved.MakerName} on ${fmtDateTime(res.saved.MakerDate)}.` : `Saved as Sr ${res.sr}.`, false);
  } catch (err) {
    d.saving = false; d.tr.classList.remove('saving');
    [d.unit, d.amt, d.combo.input, d.submit, d.remove].forEach(i => { i.disabled = false; });
    if (err.mustReset) return passwordView(true);
    if (err.status === 401) return loginView();
    rowError(d, err.message);
  }
}

// ---------- searchable Share Co dropdown (values come only from the ShareCompany table) ----------
function makeCombo(onPick) {
  let value = null, items = [], active = -1;
  const input = el('input', { class: 'control', type: 'text', placeholder: 'Type company name, symbol or ISIN…', autocomplete: 'off', role: 'combobox', 'aria-label': 'Share Co' });
  const list = el('ul', { class: 'combolist hidden', role: 'listbox' });
  // The list is position:fixed so the table's scroll container cannot clip it; it is placed under the input (above it if there is no room below).
  function place() {
    const r = input.getBoundingClientRect(), below = window.innerHeight - r.bottom - 12, above = r.top - 12, up = below < 180 && above > below;
    const h = Math.max(120, Math.min(320, up ? above : below));
    list.style.maxHeight = h + 'px'; list.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 400)) + 'px';
    list.style.width = Math.max(r.width, 380) + 'px';
    list.style.top = up ? 'auto' : (r.bottom + 2) + 'px'; list.style.bottom = up ? (window.innerHeight - r.top + 2) + 'px' : 'auto';
  }
  const open = () => { place(); list.classList.remove('hidden'); }, close = () => list.classList.add('hidden');
  window.addEventListener('scroll', () => { if (!list.classList.contains('hidden')) place(); }, true);
  window.addEventListener('resize', () => { if (!list.classList.contains('hidden')) place(); });
  function render() {
    const q = input.value.trim().toLowerCase();
    items = companies.filter(c => !q || c.Name.toLowerCase().includes(q) || c.Symbol.toLowerCase().includes(q) || String(c.Isin || '').toLowerCase().includes(q))
      .sort((x, y) => (String(y.Isin || '').toLowerCase() === q) - (String(x.Isin || '').toLowerCase() === q) || (String(y.Isin || '').toLowerCase().startsWith(q) && !!q) - (String(x.Isin || '').toLowerCase().startsWith(q) && !!q));
    if (active >= items.length) active = items.length - 1;
    list.replaceChildren(...(items.length
      ? items.map((c, i) => { const li = el('li', { class: 'comboitem' + (i === active ? ' active' : ''), role: 'option' }, c.Name, el('small', { class: 'coinfo' }, el('span', { class: 'isin' + (c.Isin ? '' : ' none'), text: c.Isin || 'ISIN not available' }), el('span', { class: 'cosym', text: c.Symbol || '' }), c.Price != null ? el('span', { class: 'coprice', text: fmtAmt(c.Price) }) : null));
          li.addEventListener('mousedown', e => { e.preventDefault(); pick(c); }); return li; })
      : [el('li', { class: 'comboempty', text: 'No matching company' })]));
  }
  function pick(c) { value = c.Name; input.value = c.Name; close(); onPick(); }
  input.addEventListener('focus', () => { active = -1; render(); open(); });
  input.addEventListener('input', () => { value = null; active = 0; render(); open(); });
  input.addEventListener('blur', () => {
    close();
    if (value === null) { const t = input.value.trim().toLowerCase(), m = companies.find(c => c.Name.toLowerCase() === t) || companies.find(c => String(c.Isin || '').toLowerCase() === t) || companies.find(c => c.Symbol.toLowerCase() === t); if (m) { value = m.Name; input.value = m.Name; onPick(); } else input.value = ''; }
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); open(); if (!items.length) return;
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length; render();
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') { if (!list.classList.contains('hidden') && items[active]) { e.preventDefault(); pick(items[active]); } }
    else if (e.key === 'Escape') close();
  });
  return { el: el('div', { class: 'combo' }, input, list), input, reset() { value = null; input.value = ''; }, set(name) { value = name; input.value = name; }, get value() { return value; } };
}

// ---------- start ----------
async function boot() {
  try { user = (await api('/api/auth/me')).user; } catch { return loginView(); }
  if (user.mustReset) return passwordView(true);
  try { await loadCompanies(); } catch (err) { return err.mustReset ? passwordView(true) : loginView(); }
  mainView(); startNotify(); startLive();
}
boot();
})();
