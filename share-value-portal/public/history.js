// ACCOUNT HISTORY window / section (same file in both portals). Shows every change of an account's share entries - who, when, what - and the LTV % / Margin %
// of the account at that moment on the Sanctioned amount, the Outstanding balance and the Outstanding Exposure (the higher of the two); plus the SQL
// commands that find the same history in the database. Used by history.html (pop-up window) and, in the Share Value portal, inside the History tab.
(() => {
'use strict';
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
const num = (v, d = 2) => (v == null || v === '' ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = v => (v == null ? '' : Number(v).toFixed(2) + '%');
const dt = v => { const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2}))?/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]}${m[4] ? ` ${m[4]}:${m[5]}:${m[6]}` : ''}` : ''; };
const LABEL = { ADDED: 'Entry added', EDITED: 'Entry edited', PRICE_CHANGED: 'Share Amt per Share changed', UNITS_CHANGED: 'Share units changed', AUTHORIZED: 'Entry authorized', DELETED: 'Entry deleted', RESTORED: 'Entry restored', DBEDIT: 'Data editor change', UPLOAD: 'Excel price upload', EXISTING: 'Earlier entry', MIGRATED: 'Earlier entry' };
const ST = { OK: 'OK', ACTION: 'ACTION REQUIRED', NOSANCTION: 'NO SANCTION', NOPRICE: 'NO PRICE' };

async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) { const t = el('textarea', { style: 'position:fixed;left:-999px' }); t.value = text; document.body.append(t); t.select(); try { document.execCommand('copy'); } catch (e2) { /* ignore */ } t.remove(); }
  const old = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = old; }, 1400);
}
function commandsBox(cmds) {
  const all = cmds.map(c => `-- ${c.title}\n${c.sql}`).join('\n\n/* ------------------------------------------------------------ */\n\n');
  return el('div', { class: 'ah-cmds' },
    el('h2', { text: 'SQL commands – how to search the history of this account (and of any account)' }),
    el('ol', { class: 'ah-steps' },
      el('li', { text: 'Open SQL Server Management Studio (SSMS) and connect to server 127.0.0.1,1433 (Windows login of an administrator, or portal_app).' }),
      el('li', { text: 'Click Options >> and set “Connect to database” to LoanShareDB, then Connect. Press New Query.' }),
      el('li', { text: 'Paste one command below (the Copy button does it for you) and press F5. Right-click the result → Save Results As… gives a CSV file for Excel.' }),
      el('li', { text: 'To look at ANOTHER account: change the number after @Br and the 32-character text after @AcNo (Prd Cd padded to 8 characters + 11 zeros + the 5-digit account number + 8 zeros), or open that account here.' }),
      el('li', { text: 'Only look, do not change: the history tables cannot be altered by design. The same commands are in the file sql\\29_account_history_queries.sql.' })),
    el('div', { class: 'ah-actions' }, el('button', { type: 'button', class: 'ah-btn', text: 'Copy all commands', onclick: e => copyText(all, e.target) })),
    cmds.map((c, i) => { const b = el('button', { type: 'button', class: 'ah-btn sm', text: 'Copy', onclick: e => copyText(c.sql, e.target) });
      return el('details', { class: 'ah-cmd', open: i === 0 }, el('summary', {}, c.title), el('div', { class: 'ah-actions' }, b), el('pre', { text: c.sql })); }));
}

// d = the answer of /api/account/timeline ; opts.cmds = false hides the SQL commands
function render(root, d, opts = {}) {
  const limit = d.limit == null ? 50 : d.limit, a = d.account, events = d.events || [];
  const bad = v => v != null && v !== '' && Number(v) < limit;
  const sel = el('select', { class: 'ah-in' }, el('option', { value: '', text: 'All kinds of change' }), ...Object.entries(LABEL).filter(([k]) => k !== 'MIGRATED').map(([k, v]) => el('option', { value: k, text: v })));
  const txt = el('input', { class: 'ah-in', type: 'search', placeholder: 'Search who / share / detail…', 'aria-label': 'search' });
  const onlyFig = el('input', { type: 'checkbox', id: 'ahFig' });
  const body = el('tbody'), count = el('span', { class: 'ah-sub' });
  const heads = ['Date & time', 'Who', 'What', 'Sr / Share', 'Detail', 'Share value', 'Sanctioned', 'Outstanding', 'Exposure (higher)', 'LTV – Sanction', 'Margin – Sanction', 'LTV – Outstanding', 'Margin – Outstanding', 'LTV – Exposure', 'Margin – Exposure', 'Not authorised', 'Status'];
  const rowOf = e => {
    const m = v => el('td', { class: 'n' + (bad(v) ? ' bad' : '') }, e.ratios ? pct(v) : '');
    return el('tr', { class: 'ah-row ' + (e.EventType === 'DELETED' ? 'gone' : '') + (e.ratios ? '' : ' noratio') },
      el('td', { text: dt(e.EventAt) }), el('td', { text: `${e.ActionByName || ''}${e.ActionBy ? ' (' + e.ActionBy + ')' : ''}` }),
      el('td', {}, el('span', { class: 'ah-chip t-' + e.EventType, text: LABEL[e.EventType] || e.EventType })),
      el('td', { text: e.SrNo != null ? `${e.SrNo} · ${e.ShareCo || ''}` : (e.ShareCo || '') }), el('td', { class: 'det', text: e.Detail || '' }),
      el('td', { class: 'n', text: e.ratios ? num(e.ShareValue) : '' }), el('td', { class: 'n', text: e.ratios ? num(e.SancAmt) : '' }), el('td', { class: 'n', text: e.ratios ? num(e.OutstandingAmt) : '' }),
      el('td', { class: 'n', text: e.ratios && e.ExposureAmt != null ? `${num(e.ExposureAmt)} (${e.ExposureBasis === 'O' ? 'O/S' : 'Sanc.'})` : '' }),
      el('td', { class: 'n', text: e.ratios ? pct(e.LtvSancPct) : '' }), m(e.MarginSancPct), el('td', { class: 'n', text: e.ratios ? pct(e.LtvOsPct) : '' }), m(e.MarginOsPct), el('td', { class: 'n', text: e.ratios ? pct(e.LtvExpPct) : '' }), m(e.MarginExpPct),
      el('td', { class: 'n' + (e.UnauthLines ? ' bad' : ''), text: e.ratios && e.UnauthLines != null ? String(e.UnauthLines) : '' }), el('td', { text: e.ratios ? (ST[e.AcStatus] || e.AcStatus || '') : 'LTV not recorded' }));
  };
  const draw = () => {
    const t = txt.value.trim().toLowerCase(), k = sel.value;
    const list = events.filter(e => (!k || e.EventType === k || (k === 'EXISTING' && e.EventType === 'MIGRATED')) && (!onlyFig.checked || e.ratios) && (!t || `${e.ActionByName} ${e.ActionBy} ${e.ShareCo} ${e.Detail} ${LABEL[e.EventType] || ''}`.toLowerCase().includes(t)));
    body.replaceChildren(...(list.length ? list.map(rowOf) : [el('tr', {}, el('td', { colspan: heads.length, class: 'ah-empty', text: 'No history line matches.' }))]));
    count.textContent = `${list.length} of ${events.length} history line(s), latest first`;
  };
  [sel, txt].forEach(x => x.addEventListener('input', draw)); onlyFig.addEventListener('change', draw);
  const table = el('div', { class: 'ah-tw' }, el('table', { class: 'ah-t' }, el('thead', {}, el('tr', {}, heads.map(h => el('th', { text: h })))), body));
  root.replaceChildren(
    el('div', { class: 'ah-head' }, el('h1', { text: `Account history – ${a.custName || '(customer not found in core banking)'}` }), el('div', { class: 'ah-sub', text: `Br ${a.br} · Prd ${a.prd} · Ac ${a.ac} · LTV % and Margin % are those of the whole account right after each change; minimum margin ${limit}% (shown red below it)` })),
    d.logAvailable ? null : el('div', { class: 'ah-warn', text: 'The account-history table is not installed yet (sql\\28_account_history_and_exposure.sql). Entry changes below come from the older entry history without LTV / Margin; changes made from now on are not recorded with LTV / Margin until it is installed.' }),
    el('div', { class: 'ah-bar' }, sel, txt, el('label', { class: 'ah-chk', for: 'ahFig' }, onlyFig, ' only lines with LTV / Margin'), count),
    table,
    el('p', { class: 'ah-sub', text: 'Exposure = the higher of the sanctioned amount and the outstanding balance (Outstanding balance from core banking CoreBalance Balance4); LTV and Margin on exposure are worked out on that higher amount. Lines marked “LTV not recorded” are older history lines written before LTV / Margin were kept. “Not authorised” = share entries of the account still waiting for a checker after that change.' }),
    opts.cmds === false ? null : commandsBox(d.commands || []));
  draw();
}
async function load(root, a, apiBase = '') {
  root.replaceChildren(el('p', { class: 'ah-sub', text: 'Loading the account history…' }));
  const r = await fetch(`${apiBase}/api/account/timeline?` + new URLSearchParams({ br: a.br, prd: a.prd, ac: a.ac }), { credentials: 'same-origin' });
  let d = {}; try { d = await r.json(); } catch (e) { /* not json */ }
  if (r.status === 401) { root.replaceChildren(el('div', { class: 'ah-warn', text: 'You are not signed in (or the session ended). Sign in in the portal window, then press Reload here.' })); return null; }
  if (!r.ok) { root.replaceChildren(el('div', { class: 'ah-warn', text: d.error || `Request failed (${r.status})` })); return null; }
  render(root, d); return d;
}
// the commands for ANY account (placeholders to fill in), shown before an account is chosen - the same as sql\29_account_history_queries.sql
const GEN_DECL = `USE LoanShareDB;\nDECLARE @Br  INT        = 99;       -- branch code (2 digits)\nDECLARE @Prd VARCHAR(8) = '028';    -- product code (3 or 4 digits)\nDECLARE @Ac  VARCHAR(5) = '00001';  -- the 5-digit account number\nDECLARE @AcNo CHAR(32) = LEFT(@Prd + '        ', 8) + REPLICATE('0', 11) + RIGHT('00000' + @Ac, 5) + REPLICATE('0', 8);   -- = CoreAccount.PrdAcctId\n`;
const GENERIC = [
  { title: 'Account history - every change with who, when and the LTV % / Margin % (any account: change the three values at the top)', sql: GEN_DECL + 'SELECT EventId, EventAt, EventType, ActionByName, ActionBy, SrNo, ShareCo, Detail, ShareValue, SancAmt, OutstandingAmt, ExposureAmt, ExposureBasis,\n       LtvSancPct, MarginSancPct, LtvOsPct, MarginOsPct, LtvExpPct, MarginExpPct, UnauthLines, AcStatus\nFROM dbo.AccountEventLog WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY EventId DESC;' },
  { title: 'Every Excel price upload that evaluated the account', sql: GEN_DECL + 'SELECT S.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, S.SancAmt, S.OutstandingAmt, S.ExposureAmt, S.ExposureBasis, S.ShareValue,\n       S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, S.ExpLtvPct, S.ExpMarginPct, S.UnauthLines, S.Status\nFROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId = S.UploadId\nWHERE S.BrCode = @Br AND S.AcNo = @AcNo ORDER BY S.UploadId DESC;' },
  { title: 'Every change of every share entry - old and new units / price', sql: GEN_DECL + 'SELECT HistId, ActionAt, ActionByName, ActionBy, Action, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS PricePerShare, TotShareAmt, OldShareUnit, OldShareAmt AS OldPricePerShare, Remarks\nFROM dbo.SecurityMasterHistory WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY HistId DESC;' },
  { title: 'Who made and who authorised each entry on file now (Status 0 = NOT authorised yet)', sql: GEN_DECL + 'SELECT SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS PricePerShare, TotShareAmt, Sancdt, MakerName, MakerDate, CheckerName, CheckerDate, Status\nFROM dbo.SecurityMaster WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY SrNo, Sancdt DESC;' },
  { title: 'All accounts: the latest 200 history lines of a branch, or by person / type / date', sql: 'USE LoanShareDB;\nSELECT TOP 200 EventId, EventAt, EventType, ActionByName, BrCode, RTRIM(AcNo) AS AcNo, SrNo, ShareCo, Detail, LtvExpPct, MarginExpPct\nFROM dbo.AccountEventLog WHERE BrCode = 99\n-- AND ActionBy = \'EMP0001\'  AND EventType = \'AUTHORIZED\'  AND EventAt >= \'2026-11-01\'\nORDER BY EventId DESC;' }
];
window.AccountHistory = { render, load, commandsBox, GENERIC, openWindow(a) {
  const w = window.open('/history.html?' + new URLSearchParams({ br: a.br, prd: a.prd, ac: a.ac }), 'accountHistory', 'width=1240,height=800,scrollbars=yes,resizable=yes');
  if (w) w.focus(); return w;
} };

const root = document.getElementById('historyRoot');
if (root) {
  const q = new URLSearchParams(location.search), a = { br: q.get('br') || '', prd: q.get('prd') || '', ac: q.get('ac') || '' };
  document.title = `Account history – Br ${a.br} Prd ${a.prd} Ac ${a.ac}`;
  const reload = el('button', { type: 'button', class: 'ah-btn', text: 'Reload', onclick: () => load(root, a) });
  document.getElementById('historyTools').append(reload, el('button', { type: 'button', class: 'ah-btn', text: 'Print', onclick: () => window.print() }), el('button', { type: 'button', class: 'ah-btn', text: 'Close window', onclick: () => window.close() }));
  if (!/^\d{2}$/.test(a.br) || !/^\d{3,4}$/.test(a.prd) || !/^\d+$/.test(a.ac)) root.replaceChildren(el('div', { class: 'ah-warn', text: 'Open this window with the button “History window” of an account (it needs Br Code, Prd Cd and Ac No).' }));
  else load(root, a);
}
})();
