// Data access + the upload transaction. SQL is written for SQL Server 2008 R2.
const crypto = require('crypto');
const { sql, vc } = require('./db');
const cfg = require('./config');
const { readPriceFile, pickPrices, feedPriceRows } = require('./excel');
const { evaluateAll, evaluateAccount, consolidate } = require('./calc');
const { loadPriceBook, loadPriceData, buildBook, basisOf, BASIS_LABEL } = require('./prices');
const cache = require('./cache');
const pulse = require('./pulse');
const hist = require('./events');
const osLive = require('./outstanding');

const userError = (msg, status = 400) => Object.assign(new Error(msg), { userError: true, status });
const hint = cfg.coreHint;

// ---- account key (same rule as the Share Security Entry portal): SecurityMaster.AcNo = CoreAccount.PrdAcctId, 32 chars ----
const normAc = ac => (ac.length <= 5 ? '0'.repeat(11) + ac.padStart(5, '0') + '0'.repeat(8) : ac.padEnd(24, '0'));
const fullAcNo = a => a.prd.padEnd(8, ' ') + normAc(a.ac);
const acKey = (br, ac) => `${Number(br)}|${String(ac).trimEnd()}`;

// ---- what this database offers (set once at start-up by initCapabilities) ----
const caps = { feed: false, mdAt: false, isin: false, archive: false, osFromCore: false, v2: false, balanceObj: null, history: false, osColumns: false, dbedit: false, dbreq: false, histCols: new Set(), procs: {} };
async function initCapabilities(q) {
  const r = (await q(`SELECT
    (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareCompany') AND name IN (N'Isin', N'PreviousClose')) AS iso,
    (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareMarketData') AND name IN (N'Isin', N'RowKind')) AS rk,
    CASE WHEN OBJECT_ID(N'dbo.usp_SV_ArchiveUploadToHistory', N'P') IS NULL THEN 0 ELSE 1 END AS arch,
    (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareCompany') AND name IN (N'ListingStatus', N'LastPrice')) AS co,
    (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareUploadBatch') AND name IN (N'Status', N'UploadDay', N'FileType')) AS ub,
    (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.AccountMarginSnapshot') AND name=N'OsLtvPct') AS osc,
    CASE WHEN OBJECT_ID(N'dbo.vw_SV_Outstanding') IS NOT NULL THEN 1 ELSE 0 END AS vw, CASE WHEN OBJECT_ID(N'dbo.BalanceFetchingData') IS NOT NULL THEN 1 ELSE 0 END AS bf,
    CASE WHEN OBJECT_ID(N'dbo.SecurityMasterHistory', N'U') IS NULL THEN 0 ELSE 1 END AS hist,
    CASE WHEN OBJECT_ID(N'dbo.ShareUploadFile', N'U') IS NULL THEN 0 ELSE 1 END AS uf,
    CASE WHEN OBJECT_ID(N'dbo.usp_SV_SyncCompanies', N'P') IS NULL OR OBJECT_ID(N'dbo.usp_SV_RepriceEntries', N'P') IS NULL OR OBJECT_ID(N'dbo.usp_SV_DeleteUpload', N'P') IS NULL THEN 0 ELSE 1 END AS procs,
    CASE WHEN OBJECT_ID(N'dbo.usp_SV_RestoreEntry', N'P') IS NULL THEN 0 ELSE 1 END AS rest,
    CASE WHEN OBJECT_ID(N'dbo.ShareExcelFeed', N'U') IS NULL THEN 0 ELSE 1 END AS feed,
    CASE WHEN COL_LENGTH(N'dbo.ShareMarketData', N'UploadedAt') IS NULL THEN 0 ELSE 1 END AS mda,
    CASE WHEN OBJECT_ID(N'dbo.DbChangeLog', N'U') IS NULL THEN 0 ELSE 1 END AS dbe,
    CASE WHEN OBJECT_ID(N'dbo.DbChangeRequest', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.DbChangeLog', N'RequestId') IS NOT NULL THEN 1 ELSE 0 END AS dbr`)).recordset[0];
  caps.histCols = new Set((await q(`SELECT name FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.SecurityMasterHistory')`)).recordset.map(c => c.name));
  caps.v2 = Number(r.co) === 2 && Number(r.ub) === 3 && Number(r.uf) === 1 && Number(r.procs) === 1;
  caps.isin = Number(r.iso) === 2 && Number(r.rk) === 2; caps.archive = Number(r.arch) === 1;
  caps.osColumns = Number(r.osc) === 1; caps.history = Number(r.hist) === 1; caps.feed = Number(r.feed) === 1; caps.mdAt = Number(r.mda) === 1;
  caps.balanceObj = Number(r.vw) ? 'dbo.vw_SV_Outstanding' : Number(r.bf) ? 'dbo.BalanceFetchingData' : null;
  caps.procs.restore = Number(r.rest) === 1; caps.dbedit = Number(r.dbe) === 1; caps.dbreq = Number(r.dbr) === 1;
  // is the outstanding view already switched to the core banking table CoreBalance (Balance4)?  (sql\23_outstanding_source.sql)
  try { const d = (await q(`SELECT OBJECT_DEFINITION(OBJECT_ID(N'dbo.vw_SV_Outstanding')) AS d`)).recordset[0].d; caps.osFromCore = /CoreBalance/i.test(String(d || '')); } catch (e) { caps.osFromCore = false; }
  await hist.init(q); await osLive.init(q);
  return caps;
}

// ---- holdings: the newest row of every share line, with customer, current sanction, outstanding and the company price attached ----
const linesSql = where => `SELECT L.BrCode, L.AcNo, L.SrNo, RTRIM(L.ShareCo) AS ShareCo, L.ShareUnit, L.ShareAmt, L.TotShareAmt, L.Sancdt, L.SancAmt, L.Status, RTRIM(L.MakerName) AS MakerName, RTRIM(L.CheckerName) AS CheckerName
  FROM (SELECT S.*, ROW_NUMBER() OVER (PARTITION BY S.BrCode, S.AcNo, S.SrNo, S.ShareCo ORDER BY S.Sancdt DESC) AS rn FROM dbo.SecurityMaster S ${where}) L WHERE L.rn = 1`;
const scopeFilter = f => (f.ac ? { where: 'WHERE S.BrCode=@br AND S.AcNo=@ac', and: 'AND S.BrCode=@br AND S.AcNo=@ac', params: { br: f.br, ac: vc(f.ac) } }
  : f.scope != null ? { where: 'WHERE S.BrCode=@scope', and: 'AND S.BrCode=@scope', params: { scope: f.scope } } : { where: '', and: '', params: {} });
// f: { br, ac } one account | { scope: branch } | {} everything.   q runs the statements (one at a time: also safe inside a transaction)
async function loadRows(q, f = {}, book) {
  // the outstanding is the newest CoreBalance row: one account at most every few minutes (never a long wait), lists from the background refresh (not inside a transaction)
  const pool = q === require('./db').query;
  if (pool) { if (f.br != null && f.ac) await osLive.refreshOne(q, f.br, f.ac); else osLive.refreshAllIfStale(q).catch(() => {}); }
  const w = scopeFilter(f);
  const coreQ = () => q(`SELECT a.LBrCode AS BrCode, a.PrdAcctId AS AcNo, RTRIM(a.LongName) AS CustName, a.CustNo FROM dbo.CoreAccount a${hint}
    WHERE EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode=a.LBrCode AND S.AcNo=a.PrdAcctId ${w.and})`, w.params);
  const sancQ = () => q(`SELECT x.BrCode, x.AcNo, x.Lim FROM (SELECT b.LBrCode AS BrCode, b.PrdAcctId AS AcNo, b.TotSancLimit AS Lim,
      ROW_NUMBER() OVER (PARTITION BY b.LBrCode, b.PrdAcctId ORDER BY b.EffFromDate DESC) AS rn FROM dbo.CoreSanction b${hint}
      WHERE b.EffFromDate <= GETDATE() AND EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode=b.LBrCode AND S.AcNo=b.PrdAcctId ${w.and})) x WHERE x.rn = 1`, w.params);
  const osQ = () => (!caps.balanceObj ? Promise.resolve({ recordset: [] }) : q(`SELECT x.BrCode, x.AcNo, x.BalOs, x.BalDate FROM (SELECT o.BrCode, o.AcNo, o.BalOs, o.BalDate,
      ROW_NUMBER() OVER (PARTITION BY o.BrCode, o.AcNo ORDER BY o.BalDate DESC) AS rn FROM ${caps.balanceObj} o
      WHERE EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode=o.BrCode AND S.AcNo=o.AcNo ${w.and})) x WHERE x.rn = 1`, w.params));
  let lines, core, sanc, os;
  if (pool) {   // SPEED: the four reads go to SQL Server side by side (each on its own pooled connection) instead of one after another
    [lines, core, sanc, os] = (await Promise.all([q(linesSql(w.where), w.params), coreQ(), sancQ(), osQ()])).map(r => r.recordset);
    if (!lines.length) return [];
  } else {      // inside a transaction: one statement at a time
    lines = (await q(linesSql(w.where), w.params)).recordset;
    if (!lines.length) return [];
    core = (await coreQ()).recordset; sanc = (await sancQ()).recordset; os = (await osQ()).recordset;
  }
  const cBy = new Map(core.map(c => [acKey(c.BrCode, c.AcNo), c])), sBy = new Map(sanc.map(c => [acKey(c.BrCode, c.AcNo), c])), oBy = new Map(os.map(c => [acKey(c.BrCode, c.AcNo), c]));
  const fb = new Map();   // sanction recorded on the newest entry row of the account (used only when core banking has no limit)
  for (const l of lines) { const k = acKey(l.BrCode, l.AcNo), e = fb.get(k); if (!e || l.Sancdt > e.d) fb.set(k, { d: l.Sancdt, v: l.SancAmt }); }
  return lines.map(l => {
    const k = acKey(l.BrCode, l.AcNo), c = cBy.get(k), s = sBy.get(k), o = oBy.get(k);
    return book.attach({ ...l, CustName: c ? c.CustName : '', CustNo: c ? c.CustNo : null, Sanction: s ? s.Lim : null, SancFallback: fb.get(k).v, Outstanding: o ? o.BalOs : null, OsDate: o ? o.BalDate : null });
  });
}
// PRICE BASIS: 'LAST' (Last column, default) or 'PCLOSE' (P Close / Previous Close column) - every user picks one at the top of the report pages
// SPEED: the prices are read ONCE (shared by both bases and by every user) and the two books are built from that read; all of it is worked out again only after a change
const cacheVersion = () => `${pulse.version()}|os${osLive.st.version}`;
const priceData = () => cache.memo('pricedata', 30000, pulse.version(), () => loadPriceData(require('./db').query));
const getBook = (q, basis = 'LAST') => (q ? loadPriceBook(q, basis) : cache.memo('book:' + basisOf(basis), 30000, pulse.version(), async () => buildBook(await priceData(), basis)));
const evalRows = rows => evaluateAll(rows, cfg.marginLimitPct, cfg.marginBasis);
const scopeOf = user => (user.brCode === cfg.allBranchesBrCode ? null : user.brCode);
const scopeWhere = user => (user.brCode === cfg.allBranchesBrCode ? { where: '', params: {} } : { where: 'WHERE S.BrCode=@scope', params: { scope: user.brCode } });

// Every account of the bank is worked out ONCE per price basis and shared by every user (a branch user gets his branch's part of that one list),
// instead of once per branch and per user. Worked out again only when something changes (entries, prices, companies, outstanding balances).
const allAccounts = (basis = 'LAST') => cache.memo('all:' + basisOf(basis), 120000, cacheVersion(), async () => evalRows(await loadRows(require('./db').query, {}, await getBook(null, basis))));
async function evaluateScope(q, user, basis = 'LAST') {
  const sc = scopeOf(user), all = await allAccounts(basis);
  return sc == null ? all : cache.memo(`scope:${sc}:${basisOf(basis)}`, 120000, cacheVersion(), async () => all.filter(a => a.BrCode === sc));
}
// works the lists out in the background right after a change, so the first person who opens a page does not wait for it
let warming = false;
function warm() {
  if (warming) return; warming = true;
  setTimeout(() => { Promise.all([allAccounts('LAST'), allAccounts('PCLOSE')]).catch(e => console.warn('[warm]', e.message)).finally(() => { warming = false; }); }, 250);
}
// one account by its full 32-character key (used for the account history written after a change: always the Last column, like the uploads)
async function evaluateKey(q, br, acNo) {
  const rows = await loadRows(q, { br: Number(br), ac: String(acNo) }, await getBook(q === require('./db').query ? null : q));
  return rows.length ? evalRows(rows)[0] : null;
}
async function evaluateOne(q, a, basis = 'LAST') {
  const rows = await loadRows(q, { br: Number(a.br), ac: fullAcNo(a) }, await getBook(null, basis));
  return rows.length ? evalRows(rows)[0] : coreOnly(q, a);
}
// An account with NO share entry (nothing entered, or every entry deleted) is still a customer of the bank: show it from core banking, with its sanction and outstanding.
async function coreOnly(q, a) {
  const br = Number(a.br), ac = fullAcNo(a), p = { br, ac: vc(ac) };
  const c = (await q(`SELECT TOP 1 RTRIM(a.LongName) AS CustName, a.CustNo FROM dbo.CoreAccount a${hint} WHERE a.LBrCode=@br AND a.PrdAcctId=@ac`, p)).recordset[0];
  if (!c) return null;
  const s = (await q(`SELECT TOP 1 b.TotSancLimit AS Lim FROM dbo.CoreSanction b${hint} WHERE b.LBrCode=@br AND b.PrdAcctId=@ac AND b.EffFromDate <= GETDATE() ORDER BY b.EffFromDate DESC`, p)).recordset[0];
  const o = caps.balanceObj ? (await q(`SELECT TOP 1 BalOs, BalDate FROM ${caps.balanceObj} WHERE BrCode=@br AND AcNo=@ac ORDER BY BalDate DESC`, p)).recordset[0] : null;
  const ev = evaluateAccount([], s ? s.Lim : null, cfg.marginLimitPct, { outstanding: o ? o.BalOs : null, basis: cfg.marginBasis });
  ev.actionText = 'No share security is recorded for this account now (nothing was entered, or every entry was deleted - see the entry history below). Customer, sanction and outstanding are shown from core banking.';
  return { BrCode: br, AcNo: ac, CustName: c.CustName || '', sancSource: s ? 'CORE' : null, osDate: o ? o.BalDate : null, noEntries: true, ...ev };
}

// ---- LTV SUMMARY (11-12-2026): only Br, Prd, Ac No, sanctioned amount, latest outstanding (CoreBalance.Balance4), total share market value and LTV / Margin
//      on sanction and on outstanding - for one account, or for every account one after the other ----
const ltvRow = a => ({ BrCode: Number(a.BrCode), PrdCd: String(a.AcNo).slice(0, 8).trim(), AcNoShort: String(a.AcNo).length >= 24 ? String(a.AcNo).slice(19, 24) : String(a.AcNo).trim(), AcNo: a.AcNo,
  SancAmt: a.sanction, Outstanding: a.outstanding, OsDate: a.osDate || null, ShareValue: a.shareValue, LtvSancPct: a.ltvPct, MarginSancPct: a.marginPct, LtvOsPct: a.osLtvPct, MarginOsPct: a.osMarginPct });
function ltvTotals(accounts) {
  const t = consolidate(accounts, cfg.marginLimitPct);
  return { accounts: t.accounts, SancAmt: t.sanctioned, Outstanding: t.outstanding, ShareValue: t.shareValue, LtvSancPct: t.ltvPct, MarginSancPct: t.marginPct, LtvOsPct: t.osLtvPct, MarginOsPct: t.osMarginPct };
}
async function ltvAll(q, user, basis = 'LAST') { const list = await evaluateScope(q, user, basis); return { rows: list.map(ltvRow), totals: ltvTotals(list) }; }
async function ltvOne(q, a, basis = 'LAST') { const ev = await evaluateOne(q, a, basis); return ev ? { row: ltvRow(ev), custName: ev.CustName || '' } : null; }
const basisLabel = b => BASIS_LABEL[basisOf(b)];
async function latestUpload(q) {
  const r = await q(`SELECT TOP 1 UploadId, UploadedAt, UploadedBy, UploadedByName, FileName, ${caps.v2 ? 'FileType,' : ''} RowsLinked, AccountsEvaluated, AccountsAction FROM dbo.ShareUploadBatch ${caps.v2 ? "WHERE Status='ACTIVE'" : ''} ORDER BY UploadId DESC`);
  return r.recordset[0] || null;
}
// today's upload (the once-a-day rule) as the browser needs it
async function uploadToday(q) {
  if (!caps.v2) return null;
  const r = await q(`SELECT TOP 1 UploadId, UploadedAt, UploadedByName FROM dbo.ShareUploadBatch WHERE Status='ACTIVE' AND UploadDay = CONVERT(date, GETDATE()) ORDER BY UploadId DESC`);
  return r.recordset[0] || null;
}
// stale / old price flags for display
function addStale(ev, now = new Date()) {
  for (const l of ev.lines) {
    l.PriceAgeDays = l.PriceEff ? Math.floor((now - new Date(l.PriceEff)) / 86400000) : null;
    l.PriceStale = l.PriceAgeDays != null && l.PriceAgeDays > cfg.staleDays;
  }
  return ev;
}

// ---- entry history: every add / edit / re-price / authorize / delete of the account's share entries (who, when, which share, units, price) ----
const histCols = () => { const o = (c, t = 'NULL') => (caps.histCols.has(c) ? `H.${c}` : t);
  return `H.HistId, H.BrCode, H.AcNo, H.SrNo, RTRIM(H.ShareCo) AS ShareCo, H.Action, H.ShareUnit, H.ShareAmt AS PricePerShare, ${o('TotShareAmt')} AS TotShareAmt, ${o('TotShareAmtEffDate')} AS TotShareAmtEffDate,
    RTRIM(H.OldShareCo) AS OldShareCo, H.OldShareUnit, H.OldShareAmt AS OldPricePerShare, ${o('OldTotShareAmt')} AS OldTotShareAmt, ${o('Remarks')} AS Remarks, RTRIM(H.ActionBy) AS ActionBy, RTRIM(H.ActionByName) AS ActionByName, H.ActionAt`; };
async function entryHistory(q, where, params, top = 20000) {
  if (!caps.history) return [];
  return (await q(`SELECT TOP ${top} ${histCols()} FROM dbo.SecurityMasterHistory H ${where} ORDER BY H.ActionAt DESC, H.HistId DESC`, params)).recordset;
}
const entryHistoryOne = (q, a) => entryHistory(q, 'WHERE H.BrCode=@br AND H.AcNo=@ac', { br: Number(a.br), ac: vc(fullAcNo(a)) });
const entryHistoryScope = (q, user) => (user.brCode === cfg.allBranchesBrCode ? entryHistory(q, '', {}) : entryHistory(q, 'WHERE H.BrCode=@scope', { scope: user.brCode }));

// ---- autocomplete ----
const likeEsc = s => s.replace(/[\[%_]/g, m => '[' + m + ']');
async function suggestAccounts(q, user, text) {
  const t = String(text || '').trim().slice(0, 40); if (t.length < 1) return [];
  const params = {}; let cond;
  if (/^[\d\s\/.-]+$/.test(t)) {
    const toks = t.split(/[\s\/.-]+/).filter(Boolean).slice(0, 3);
    cond = toks.map((x, i) => { params['t' + i] = vc(likeEsc(x), 40); params['e' + i] = vc(x, 12);
      return `(CAST(S.BrCode AS VARCHAR(6))=@e${i} OR RTRIM(LEFT(S.AcNo,8)) LIKE @t${i}+'%' OR SUBSTRING(S.AcNo,20,5) LIKE @t${i}+'%')`; }).join(' AND ');
  } else {
    if (t.length < 2) return [];
    params.n = vc('%' + likeEsc(t) + '%', 100); cond = 'a.LongName LIKE @n';
  }
  const sc = scopeWhere(user); Object.assign(params, sc.params);
  const r = await q(`SELECT TOP 12 S.BrCode, S.AcNo, RTRIM(a.LongName) AS CustName
    FROM (SELECT S.BrCode, S.AcNo FROM dbo.SecurityMaster S ${sc.where} GROUP BY S.BrCode, S.AcNo
          ${caps.history ? `UNION SELECT H.BrCode, H.AcNo FROM dbo.SecurityMasterHistory H ${sc.where.replace('S.BrCode', 'H.BrCode')} GROUP BY H.BrCode, H.AcNo` : ''}) S
    LEFT JOIN dbo.CoreAccount a${hint} ON a.LBrCode=S.BrCode AND a.PrdAcctId=S.AcNo
    WHERE ${cond} ORDER BY S.BrCode, S.AcNo`, params);
  return r.recordset;
}
// type a company name, a symbol or an ISIN: every match shows Name, Symbol and ISIN (and the price)
async function suggestCompanies(q, text, basis = 'LAST') {
  const t = String(text || '').trim().toLowerCase().slice(0, 60); if (!t) return [];
  const book = await getBook(null, basis);
  const rank = c => (String(c.Isin || '').toLowerCase() === t ? 0 : String(c.Isin || '').toLowerCase().startsWith(t) ? 1 : String(c.Symbol || '').toLowerCase().startsWith(t) ? 2 : c.Name.toLowerCase().startsWith(t) ? 3 : 4);
  return book.companies.filter(c => c.Name.toLowerCase().includes(t) || String(c.Symbol).toLowerCase().includes(t) || String(c.Isin || '').toLowerCase().includes(t))
    .sort((a, b) => Number(b.Listed) - Number(a.Listed) || rank(a) - rank(b) || a.Name.localeCompare(b.Name)).slice(0, 15)
    .map(c => ({ Symbol: c.Symbol, Name: c.Name, Isin: c.Isin || null, PreviousClose: c.PreviousClose, Price: c.Listed ? c.Price : c.LastPrice, PriceEff: c.Listed ? c.PriceAt : c.LastPriceAt, Listed: c.Listed }));
}

// ---- multi-row INSERT helper (SQL Server limit: 2100 parameters per statement) ----
async function insertRows(q, table, cols, rows, perStmt) {
  const target = table.startsWith('#') || table.includes('.') ? table : 'dbo.' + table;
  // SQL Server allows 2100 parameters per request, and the driver sends the statement through sp_executesql, which uses 2 of them: at most 2000 are used here
  // (70 rows x 30 columns = 2100 was one row too many: "The incoming request has too many parameters", error 8003)
  const perRow = Math.max(1, cols.filter(c => !c.lit).length);
  perStmt = Math.max(1, Math.min(perStmt, Math.floor(2000 / perRow)));
  for (let i = 0; i < rows.length; i += perStmt) {
    const chunk = rows.slice(i, i + perStmt), inputs = {}, tuples = [];
    // r holds ONLY the values of the non-literal columns, in column order
    chunk.forEach((r, ri) => { let vi = 0; tuples.push('(' + cols.map((c, ci) => { if (c.lit) return c.lit; const v = r[vi++], n = `p${ri}_${ci}`; inputs[n] = { type: c.t, value: v === undefined ? null : v }; return '@' + n; }).join(',') + ')'); });
    if (Object.keys(inputs).length > 2000) throw new Error('internal: too many parameters in one INSERT');
    await q(`INSERT ${target} (${cols.map(c => c.n).join(',')}) VALUES ${tuples.join(',')}`, inputs);
  }
}
const D = (p, s) => ({ t: sql.Decimal(p, s) });
const dec = (v, lim = 1e14) => (v == null || !Number.isFinite(Number(v)) || Math.abs(v) >= lim ? null : Number(v));
const okDate = d => (d instanceof Date && !isNaN(d) && d.getUTCFullYear() >= 1900 && d.getUTCFullYear() < 2100 ? d : null);
const fmtWall = d => { const x = d instanceof Date ? d : new Date(d); const p = n => String(n).padStart(2, '0'); return `${p(x.getUTCDate())}-${p(x.getUTCMonth() + 1)}-${x.getUTCFullYear()} ${p(x.getUTCHours())}:${p(x.getUTCMinutes())}:${p(x.getUTCSeconds())}`; };

// ---- EXCEL FEED TABLE dbo.ShareExcelFeed (sql\44_share_excel_feed.sql): Symbol, Name, ISIN, P Close, >, %Chng, %Yr Chng, Open, High, Low, Volume, Time + the date and time of the upload ----
// One row per Symbol + Name + ISIN (the primary key): a share that is already there is updated with the new figures and the new upload time (FirstUploadedAt stays), a new one is inserted.
// No #temp table: a MERGE over a VALUES list, <= 100 rows per statement (13 parameters per row + 4 shared <= 2100).
async function feedUpsert(q, feed, { now, user, fileName, uploadId }) {
  const COLS = ['Symbol', 'Name', 'Isin', 'PClose', 'Direction', 'PctChng', 'PctYrChng', 'OpenPx', 'HighPx', 'LowPx', 'Volume', 'QuoteTime', 'SheetName'];
  const T = [sql.VarChar(30), sql.VarChar(200), sql.VarChar(12), D(24, 6).t, sql.VarChar(2), D(24, 6).t, D(24, 6).t, D(24, 6).t, D(24, 6).t, D(24, 6).t, D(28, 4).t, sql.VarChar(8), sql.VarChar(60)];
  const NOW = `CONVERT(datetime,'${now}',126)`;
  let inserted = 0, updated = 0;
  for (let i = 0; i < feed.length; i += 100) {
    const chunk = feed.slice(i, i + 100), inputs = {
      by: vc(user.userCode, 30), byn: vc(user.userName, 100), fn: { type: sql.NVarChar(260), value: String(fileName).slice(0, 260) }, uid: { type: sql.Int, value: uploadId == null ? null : uploadId } };
    const tuples = chunk.map((r, ri) => {
      const v = [r.symbol, r.name, r.isin, dec(r.pClose), r.dir || null, dec(r.pctChng), dec(r.pctYr), dec(r.openPx), dec(r.highPx), dec(r.lowPx), dec(r.volume, 1e20), r.quoteTime || null, String(r.sheet || '').slice(0, 60) || null];
      return '(' + v.map((x, ci) => { const n = `f${ri}_${ci}`; inputs[n] = { type: T[ci], value: x === undefined ? null : x }; return '@' + n; }).join(',') + ')';
    });
    const set = COLS.slice(3).map(c => `${c}=S.${c}`).join(', ');
    const r = await q(`DECLARE @a TABLE (act NVARCHAR(10));
      MERGE dbo.ShareExcelFeed AS T
      USING (VALUES ${tuples.join(',')}) AS S (${COLS.join(',')})
        ON T.Symbol = S.Symbol AND T.Name = S.Name AND T.Isin = S.Isin
      WHEN MATCHED THEN UPDATE SET ${set}, UploadedAt=${NOW}, UploadedBy=@by, UploadedByName=@byn, FileName=@fn, UploadId=@uid
      WHEN NOT MATCHED THEN INSERT (${COLS.join(',')}, UploadedAt, FirstUploadedAt, UploadedBy, UploadedByName, FileName, UploadId)
        VALUES (${COLS.map(c => 'S.' + c).join(',')}, ${NOW}, ${NOW}, @by, @byn, @fn, @uid)
      OUTPUT $action INTO @a;
      SELECT ISNULL(SUM(CASE WHEN act='INSERT' THEN 1 ELSE 0 END),0) AS ins, ISNULL(SUM(CASE WHEN act='UPDATE' THEN 1 ELSE 0 END),0) AS upd FROM @a;`, inputs);
    const c = (r.recordset && r.recordset[0]) || {}; inserted += Number(c.ins || 0); updated += Number(c.upd || 0);
  }
  return { rows: feed.length, inserted, updated };
}
const feedSheetsInfo = parsed => parsed.sheets.filter(s => s.feed).map(s => ({ sheet: s.name, rows: s.rows, skipped: s.skipped, duplicates: s.duplicates }));
// the feed table is filled and nothing else is touched. Used for a feed file when prices must not / cannot be applied (notApplied = the reason, shown on the screen)
const feedOnlyResult = (f, { now, parsed, feed, notApplied }) => ({ feedOnly: true, uploadId: null, uploadedAt: now, fileType: parsed.fileType, sheets: parsed.sheets, rowsInFile: feed.length + parsed.feedSkipped.length, notApplied: notApplied || null,
  feed: { ...f, sheets: feedSheetsInfo(parsed), skipped: parsed.feedSkipped.slice(0, 30), skippedCount: parsed.feedSkipped.length } });
async function applyFeedOnly({ tx, user, fileName, parsed, notApplied }) {
  const feed = parsed.feed;
  return tx(async q => {
    const lock = await q(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource=N'ShareExcelFeedUpload', @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=20000; SELECT @rc AS rc;`);
    if (lock.recordset[0].rc < 0) throw userError('Another upload is being processed right now. Please try again in a minute.', 409);
    const now = (await q('SELECT CONVERT(varchar(23), GETDATE(), 126) AS n')).recordset[0].n;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/.test(now)) throw new Error('unexpected server time format');
    const f = await feedUpsert(q, feed, { now, user, fileName, uploadId: null });
    return feedOnlyResult(f, { now, parsed, feed, notApplied });
  });
}
// the feed table must exist (script 44); looked up again here so the portal need not be restarted after the script was run
async function needFeedTable() {
  if (!caps.feed) caps.feed = !!(await require('./db').query(`SELECT OBJECT_ID(N'dbo.ShareExcelFeed', N'U') AS o`)).recordset[0].o;
  if (!caps.feed) throw userError('The Excel feed table is not installed yet: run sql\\44_share_excel_feed.sql in SSMS (server 127.0.0.1,1433, database LoanShareDB) and upload again. Nothing was changed.', 503);
}

// ---- THE UPLOAD (Excel or CSV): one transaction - companies, prices, every entry's price, all columns, the file itself, a snapshot of every account ----
async function applyUpload({ tx, user, fileName, buffer }) {
  if (!cfg.uploadAll && !cfg.uploaders.has(String(user.userCode).toUpperCase())) throw userError('You are not allowed to upload price files. Ask IT to add your User Code to SV_UPLOAD_USERCODES.', 403);
  const parsed = await readPriceFile(buffer);
  let pick = pickPrices(parsed.rows);
  const feed = parsed.feed || [];
  if (feed.length) await needFeedTable();
  // THE Excel file (sheets NSE / BSE: Symbol, Name, ISIN, P Close, NF, >, %Chng, %Yr Chng, Open, High, Low, Volume, Time) is stored in dbo.ShareExcelFeed AND, unless FEED_APPLY_PRICES=false, applied as the price upload:
  // Last = P Close x (1 + %Chng/100) -> company prices, every share entry, every account's LTV / margin, all reports, all three portals.
  const feedDriven = !pick.valid.length && feed.length > 0 && cfg.feedPrices;
  if (!pick.valid.length && feed.length && !feedDriven) return applyFeedOnly({ tx, user, fileName, parsed, notApplied: 'FEED_APPLY_PRICES=false in .env: the feed file was only stored in the table ShareExcelFeed.' });
  const notReady = !caps.v2 ? 'Version 2 of the database is not installed yet: run sql\\20_v2_schema.sql, 21_v2_procedures.sql and 22_v2_permissions.sql in SSMS, then restart the portal.'
    : !caps.isin ? 'The ISIN version of the database is not installed yet: run sql\\40_isin_company_master.sql (then 41 and 42) in SSMS, then restart the portal.' : null;
  if (notReady) { if (feedDriven) return applyFeedOnly({ tx, user, fileName, parsed, notApplied: notReady + ' The feed itself was stored.' }); throw userError(notReady, 503); }
  if (!pick.valid.length && !feedDriven) throw userError(`No share of the file has both a P Close and a %Chng, so no price could be worked out (${feed.length} rows read). Check the NSE / BSE sheets of the file and upload again. Nothing was changed.`);
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');

  await osLive.refreshAllIfStale(require('./db').query, 0, { wait: true });   // the newest outstanding of every account goes into the upload's figures
  const out = await tx(async q => {
    const lock = await q(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource=N'ShareValueUpload', @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=20000; SELECT @rc AS rc;`);
    if (lock.recordset[0].rc < 0) throw userError('Another upload is being processed right now. Please try again in a minute.', 409);
    const now = (await q('SELECT CONVERT(varchar(23), GETDATE(), 126) AS n')).recordset[0].n;            // Effdate of every price of this upload
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/.test(now)) throw new Error('unexpected server time format');
    const NOW = `CONVERT(datetime,'${now}',126)`;
    if (!caps.mdAt) { const c = (await q(`SELECT COL_LENGTH(N'dbo.ShareMarketData', N'UploadedAt') AS c`)).recordset[0]; caps.mdAt = !!(c && c.c); }   // sql\\46 run since start-up? no restart needed
    // a feed file that cannot be applied as prices (see the reason): its rows are still stored in ShareExcelFeed and the screen says why the prices were not changed
    const feedOnly = async why => feedOnlyResult(await feedUpsert(q, feed, { now, user, fileName, uploadId: null }), { now, parsed, feed, notApplied: why });
    // once a day: a deleted upload frees the day, so a wrong file can be corrected
    const today = (await q(`SELECT TOP 1 UploadId, UploadedAt, UploadedByName FROM dbo.ShareUploadBatch WHERE Status='ACTIVE' AND UploadDay = CONVERT(date, GETDATE()) ORDER BY UploadId DESC`)).recordset[0];
    if (today) { const m = `A price file can be uploaded only once a day. Today's file is upload #${today.UploadId}, uploaded ${fmtWall(today.UploadedAt)} by ${today.UploadedByName}. If it was wrong, delete it first (Uploads tab); otherwise upload again tomorrow.`; if (feedDriven) return feedOnly(m + ' The feed rows were stored in ShareExcelFeed, but prices, entries and margins were NOT changed.'); throw userError(m + ' Nothing was changed.', 409); }
    const dup = (await q(`SELECT TOP 1 UploadId, UploadedAt, UploadedByName FROM dbo.ShareUploadBatch WHERE FileHash=@h AND Status='ACTIVE'`, { h: vc(hash, 64) })).recordset[0];
    if (dup) { const m = `This exact file was already uploaded as upload #${dup.UploadId} by ${dup.UploadedByName}.`; if (feedDriven) return feedOnly(m + ' Nothing was changed.'); throw userError(m + ' Nothing was changed. Update the prices in the file and upload the new one.', 409); }

    const book0 = await loadPriceBook(q);                                                                    // before this upload: previous prices, listed companies
    // feed file: one price per ISIN, looked up in the company master by ISIN (then by name for a company that has no ISIN yet) so the master's own Symbol and Name are kept
    let srcRows = parsed.rows, feedPx = null;
    if (feedDriven) {
      const d = feedPriceRows(feed, r => { const c = book0.findIsin(r.isin) || (() => { const x = book0.resolve(r.name); return x && !x.company.Isin ? x.company : null; })(); return c ? { Symbol: c.Symbol, Name: c.Name } : null; });
      srcRows = d.rows; pick = pickPrices(d.rows);
      feedPx = { method: 'Last = P Close x (1 + %Chng/100)', sheetOrder: String(process.env.FEED_PRICE_SHEETS || 'NSE,BSE'), priced: pick.valid.length, noPrice: pick.noData.length, otherSheetRows: d.display };
      if (!pick.valid.length) return feedOnly('No row of the feed has both a P Close and a %Chng, so no price could be worked out. The feed rows were stored in ShareExcelFeed; prices were not changed.');
    }

    // coverage rule: companies are only marked delisted when the file still covers most of the list (a partial or half-loaded file must not delist everything)
    const seenSym = new Set(pick.valid.map(r => r.symbol.toUpperCase())), seenIsin = new Set(pick.valid.filter(r => r.isin).map(r => r.isin)), seenName = new Set(pick.valid.filter(r => r.excelName).map(r => r.excelName.trim().toUpperCase()));
    const listed = book0.companies.filter(c => c.Listed), covered = listed.filter(c => (c.Isin && seenIsin.has(c.Isin)) || seenSym.has(String(c.Symbol).toUpperCase()) || seenName.has(String(c.Name).trim().toUpperCase())).length;
    const coverage = listed.length ? covered / listed.length * 100 : 100;
    const allowDelist = !feedDriven && pick.valid.length >= cfg.delistMinRows && coverage >= cfg.delistMinCoveragePct;      // a feed is a part of the market (a watch list): a share missing from it is never delisted
    const notes = { sheets: parsed.sheets, unmatched: [], nameDiffers: [], bigMovers: [], duplicates: pick.dups.slice(0, 30), listing: { allowed: allowDelist, partialFeed: feedDriven, coveragePct: Math.round(coverage * 10) / 10, listed: listed.length, covered } };

    const ins = await q(`INSERT dbo.ShareUploadBatch(UploadedAt,UploadedBy,UploadedByName,FileName,FileHash,FileSizeBytes,SheetsRead,RowsInFile,RowsValid,RowsNoData,RowsDuplicate,RowsLinked,RowsUnmatched,AccountsEvaluated,AccountsAction,MarginLimitPct,Notes,Status,FileType,UploadDay)
      VALUES (${NOW},@by,@byn,@fn,@h,@sz,@sh,@rin,@rv,@rnd,@rd,0,0,0,0,@lim,NULL,'ACTIVE',@ft,CONVERT(date,${NOW})); SELECT SCOPE_IDENTITY() AS id;`, {
      by: vc(user.userCode, 30), byn: vc(user.userName, 100), fn: { type: sql.NVarChar(260), value: String(fileName).slice(0, 260) }, h: vc(hash, 64), sz: buffer.length,
      sh: parsed.sheets.filter(s => (feedDriven ? s.feed : s.used)).length, rin: srcRows.length, rv: pick.valid.length, rnd: pick.noData.length, rd: pick.dups.length, lim: { type: sql.Decimal(9, 4), value: cfg.marginLimitPct }, ft: vc(parsed.fileType, 5) });
    const uploadId = Number(ins.recordset[0].id);
    const feedOut = feed.length ? await feedUpsert(q, feed, { now, user, fileName, uploadId }) : null;                // a file that has price sheets AND feed sheets fills both

    // 1) companies + prices (new companies are added, missing ones delisted, returning ones relisted, every price written to ShareMarketValue)
    // q.batch: a plain batch, so #Seen survives until the end of the transaction (through q() it would be dropped at once - "Invalid object name '#Seen'")
    await (q.batch || q)('CREATE TABLE #Seen (Symbol VARCHAR(30) COLLATE DATABASE_DEFAULT NOT NULL PRIMARY KEY, Name VARCHAR(200) COLLATE DATABASE_DEFAULT NULL, Price DECIMAL(24,6) NOT NULL, Isin VARCHAR(12) COLLATE DATABASE_DEFAULT NULL, PrevClose DECIMAL(24,6) NULL)');
    await insertRows(q, '#Seen', [{ n: 'Symbol', t: sql.VarChar(30) }, { n: 'Name', t: sql.VarChar(200) }, { n: 'Price', ...D(24, 6) }, { n: 'Isin', t: sql.VarChar(12) }, { n: 'PrevClose', ...D(24, 6) }],
      pick.valid.map(r => [r.symbol, r.excelName ? r.excelName.slice(0, 200) : null, Math.round(r.last * 1e6) / 1e6, r.isin || null, dec(r.prevClose)]), 400);
    const sync = await q(`DECLARE @n DATETIME = ${NOW}; EXEC dbo.usp_SV_SyncCompanies @UploadId=@u, @Now=@n, @AllowDelist=@ad;`, { u: uploadId, ad: { type: sql.Bit, value: allowDelist } });
    const sc = sync.recordsets[0][0], mapRows = sync.recordsets[1];
    const linkBy = new Map(mapRows.map(m => [String(m.Symbol).toUpperCase(), m]));
    const book1 = await loadPriceBook(q);

    // 2) older spellings of a share name in existing entries -> the company they mean (so every entry finds its price)
    const held = (await q('SELECT DISTINCT RTRIM(ShareCo) AS n FROM dbo.SecurityMaster')).recordset.map(r => r.n);
    const unresolved = [];
    for (const h of held) {
      const r = book1.resolve(h);
      if (!r) unresolved.push(h);
      else if (r.via === 'similar') await q(`IF NOT EXISTS (SELECT 1 FROM dbo.ShareCompanyAlias WHERE AliasName=@a) INSERT dbo.ShareCompanyAlias(AliasName, CompanyName, Source, CreatedBy) VALUES (@a, @c, 'AUTO', @by)`, { a: vc(h, 100), c: vc(r.company.Name, 100), by: vc(user.userCode, 30) });
    }
    notes.entriesWithoutCompany = unresolved.slice(0, 30);

    // 3) classification for the log + every column of every row
    const rowsAll = pick.valid.map(r => { const m = linkBy.get(r.symbol.toUpperCase()); return { r, co: m && m.LinkedName && m.ListingStatus === 'LISTED' ? m.LinkedName : null }; });
    for (const { r, co } of rowsAll) {
      if (!co && notes.unmatched.length < 60) notes.unmatched.push(r.symbol);
      if (co && r.excelName && r.excelName.toUpperCase() !== co.toUpperCase() && notes.nameDiffers.length < 30) notes.nameDiffers.push({ symbol: r.symbol, excel: r.excelName, db: co });
      const p = co ? book0.resolve(co) : null;
      if (co && p && p.company.Price > 0 && Math.abs(r.last - p.company.Price) / p.company.Price >= 0.10) notes.bigMovers.push({ company: co, from: p.company.Price, to: r.last, pct: Math.round((r.last - p.company.Price) / p.company.Price * 10000) / 100 });
    }
    notes.bigMovers.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)); notes.bigMovers = notes.bigMovers.slice(0, 20);
    const linked = rowsAll.filter(x => x.co).length, unmatchedCount = rowsAll.length - linked;
    // everything else in the file is kept too (history): rows without a price and the same share on the second (BSE) sheet (display only)
    const storeAll = [...rowsAll, ...[...pick.noData, ...pick.index, ...pick.display].map(r => ({ r, co: null }))];
    const N24 = D(24, 6), N28 = D(28, 4), V = (n, t) => ({ n, ...t });
    await insertRows(q, 'ShareMarketData', [V('UploadId', { t: sql.Int }), V('SheetName', { t: sql.VarChar(60) }), V('Symbol', { t: sql.VarChar(30) }), V('ExcelName', { t: sql.VarChar(200) }), V('ShareCo', { t: sql.Char(100) }), V('LastPx', N24),
      V('NetChg', N24), V('PctChng', N24), V('Pct7d', N24), V('Pct30d', N24), V('PctYr', N24), V('Cls30d', N24), V('PrevClose', N24), V('OpenPx', N24), V('HighPx', N24), V('LowPx', N24), V('Volume', N28), V('MktCap', N28),
      V('CapType', { t: sql.VarChar(40) }), V('Hi52', N24), V('Hi52Date', { t: sql.DateTime }), V('Lo52', N24), V('Lo52Date', { t: sql.DateTime }), V('DelivPct', N24), V('Deliv1mPct', N24), V('QuoteTime', { t: sql.VarChar(40) }), V('ExtraJson', { t: sql.NVarChar(2000) }), V('Isin', { t: sql.VarChar(12) }), V('RowKind', { t: sql.VarChar(8) }), ...(caps.mdAt ? [V('Direction', { t: sql.VarChar(2) }), V('UploadedAt', { lit: NOW })] : [])],
      storeAll.map(({ r, co }) => [uploadId, r.sheet.slice(0, 60), r.symbol, r.excelName ? r.excelName.slice(0, 200) : null, co, dec(r.last), dec(r.netChg), dec(r.pctChng), dec(r.pct7d), dec(r.pct30d), dec(r.pctYr), dec(r.cls30d), dec(r.prevClose), dec(r.openPx), dec(r.highPx), dec(r.lowPx),
        dec(r.volume, 1e20), dec(r.mktCap, 1e20), r.capType ? r.capType.slice(0, 40) : null, dec(r.hi52), okDate(r.hi52Date), dec(r.lo52), okDate(r.lo52Date), dec(r.delivPct), dec(r.deliv1mPct), r.quoteTime, Object.keys(r.extra).length ? JSON.stringify(r.extra).slice(0, 2000) : null, r.isin || null, r.kind || 'PRIMARY', ...(caps.mdAt ? [r.extra && r.extra.direction ? String(r.extra.direction).slice(0, 2) : null] : [])]), 70);

    // 4) the original file, kept for audit (also after the upload is deleted)
    await q(`INSERT dbo.ShareUploadFile(UploadId, FileName, FileType, FileSizeBytes, FileHash, FileBytes) VALUES (@u,@fn,@ft,@sz,@h,@b)`, {
      u: uploadId, fn: { type: sql.NVarChar(260), value: String(fileName).slice(0, 260) }, ft: vc(parsed.fileType, 5), sz: buffer.length, h: vc(hash, 64), b: { type: sql.VarBinary(sql.MAX), value: buffer } });

    // 5) every existing entry gets the new price (new authorized rows; earlier rows stay as the record)
    const rp = (await q(`DECLARE @n DATETIME = ${NOW}, @i INT, @u INT, @np INT, @d INT; EXEC dbo.usp_SV_RepriceEntries @UploadId=@id, @Now=@n, @By=@by, @ByName=@byn, @Why=@why, @Inserted=@i OUTPUT, @Updated=@u OUTPUT, @NoPrice=@np OUTPUT, @Delisted=@d OUTPUT; SELECT @i AS ins, @u AS upd, @np AS nopx, @d AS del;`,
      { id: uploadId, by: vc(user.userCode, 30), byn: vc(user.userName, 100), why: vc(`Price update from upload #${uploadId}`, 120) })).recordset[0];

    // 6) a snapshot of every account and share line with the new prices, on sanction and on outstanding
    const book2 = await loadPriceBook(q);
    const accounts = evalRows(await loadRows(q, {}, book2));
    const actionN = accounts.filter(a => a.status === 'ACTION').length;
    notes.companiesWithoutPrice = [...new Set(accounts.flatMap(a => a.lines.filter(l => !l.Delisted && l.Price == null).map(l => l.ShareCo)))].slice(0, 30);
    const coEvents = (await q('SELECT Symbol, Name, Event, Note FROM dbo.ShareCompanyHistory WHERE UploadId=@u ORDER BY HistId', { u: uploadId })).recordset;
    notes.added = coEvents.filter(h => h.Event === 'ADDED').map(h => h.Name).slice(0, 30); notes.delisted = coEvents.filter(h => h.Event === 'DELISTED').map(h => h.Name).slice(0, 30); notes.relisted = coEvents.filter(h => h.Event === 'RELISTED').map(h => h.Name).slice(0, 30);
    notes.renamed = coEvents.filter(h => h.Event === 'RENAMED').map(h => `${h.Name} (${h.Note})`).slice(0, 30); notes.isinFilled = coEvents.filter(h => h.Event === 'ISIN_SET').length; notes.symbolsChanged = coEvents.filter(h => h.Event === 'SYMBOL_CHANGED').map(h => `${h.Name} (${h.Note})`).slice(0, 30);
    notes.display = { sheet: feedDriven ? [...new Set(pick.display.map(r => r.sheet))].join(', ') || null : (parsed.sheets.find(x => x.role === 'DISPLAY') || {}).name || null, rows: pick.display.length }; notes.primarySheet = feedDriven ? [...new Set(pick.valid.map(r => r.sheet))].join(', ') : (parsed.sheets.find(x => x.role === 'PRIMARY') || {}).name || null; if (feedPx) notes.feedPrices = feedPx; notes.indexRows = pick.index.map(r => r.symbol);
    notes.notAdded = Number(sc.NotAdded || 0);
    await insertRows(q, 'AccountMarginSnapshot', [V('UploadId', { t: sql.Int }), V('BrCode', { t: sql.Int }), V('AcNo', { t: sql.Char(32) }), V('CustName', { t: sql.VarChar(100) }), V('SancAmt', D(19, 4)), V('SancSource', { t: sql.VarChar(10) }), V('ShareValue', D(19, 4)),
      V('LtvPct', D(19, 4)), V('MarginPct', D(19, 4)), V('Shortfall', D(19, 4)), V('LinesTotal', { t: sql.Int }), V('LinesPriced', { t: sql.Int }), V('Status', { t: sql.VarChar(12) }), V('ActionText', { t: sql.NVarChar(500) }), V('EvaluatedAt', { lit: NOW }),
      V('OutstandingAmt', D(19, 4)), V('OsDate', { t: sql.DateTime }), V('OsLtvPct', D(19, 4)), V('OsMarginPct', D(19, 4)), V('OsShortfall', D(19, 4)), V('DelistedLines', { t: sql.Int }), V('DelistedValue', D(19, 4)),
      ...(hist.state.snapExp ? [V('ExposureAmt', D(19, 4)), V('ExposureBasis', { t: sql.Char(1) }), V('ExpLtvPct', D(19, 4)), V('ExpMarginPct', D(19, 4)), V('ExpShortfall', D(19, 4)), V('UnauthLines', { t: sql.Int })] : [])],
      accounts.map(a => [uploadId, a.BrCode, a.AcNo, (a.CustName || '').slice(0, 100) || null, dec(a.sanction), a.sancSource, dec(a.shareValue) ?? 0, dec(a.ltvPct), dec(a.marginPct), dec(a.shortfall), a.linesTotal, a.linesPriced, a.status, a.actionText.slice(0, 500),
        dec(a.outstanding), okDate(a.osDate ? new Date(a.osDate) : null), dec(a.osLtvPct), dec(a.osMarginPct), dec(a.osShortfall), a.delistedLines, dec(a.delistedValue),
        ...(hist.state.snapExp ? [dec(a.exposure), a.exposureBasis, dec(a.expLtvPct), dec(a.expMarginPct), dec(a.expShortfall), a.unauthCount] : [])]), 70);
    await insertRows(q, 'AccountMarginLine', [V('UploadId', { t: sql.Int }), V('BrCode', { t: sql.Int }), V('AcNo', { t: sql.Char(32) }), V('SrNo', { t: sql.Int }), V('ShareCo', { t: sql.Char(100) }), V('ShareUnit', { t: sql.Int }), V('EntryRate', D(19, 4)), V('EntryTotal', D(19, 4)),
      V('EntryDate', { t: sql.DateTime }), V('AuthStatus', { t: sql.Int }), V('PriceUsed', N24), V('PriceEffdate', { t: sql.DateTime }), V('MarketValue', D(19, 4)), V('AllocSanc', D(19, 4)), V('LtvPct', D(19, 4)), V('MarginPct', D(19, 4)), V('LineStatus', { t: sql.VarChar(12) }),
      V('AllocOs', D(19, 4)), V('OsLtvPct', D(19, 4)), V('OsMarginPct', D(19, 4)), V('LastRecordedValue', D(19, 4)),
      ...(hist.state.snapExp ? [V('AllocExp', D(19, 4)), V('ExpLtvPct', D(19, 4)), V('ExpMarginPct', D(19, 4))] : [])],
      accounts.flatMap(a => a.lines.map(l => [uploadId, a.BrCode, a.AcNo, l.SrNo, l.ShareCo, l.ShareUnit, dec(l.ShareAmt), dec(l.TotShareAmt), okDate(l.Sancdt ? new Date(l.Sancdt) : null), l.Status == null ? null : Number(l.Status), dec(l.Price), okDate(l.PriceEff ? new Date(l.PriceEff) : null),
        dec(l.MarketValue), dec(l.AllocSanc), dec(l.LtvPct), dec(l.MarginPct), l.LineStatus, dec(l.AllocOs), dec(l.OsLtvPct), dec(l.OsMarginPct), dec(l.LastRecordedValue),
        ...(hist.state.snapExp ? [dec(l.AllocExp), dec(l.ExpLtvPct), dec(l.ExpMarginPct)] : [])])), 70);

    let noteJson = JSON.stringify(notes); for (const k of ['duplicates', 'nameDiffers', 'unmatched', 'companiesWithoutPrice', 'entriesWithoutCompany', 'bigMovers', 'added', 'delisted', 'relisted', 'renamed', 'symbolsChanged']) { if (noteJson.length <= 3900) break; if (notes[k]) notes[k] = notes[k].slice(0, 5); noteJson = JSON.stringify(notes); }
    if (noteJson.length > 3900) noteJson = JSON.stringify({ sheets: parsed.sheets.map(s => s.name), trimmed: true });
    await q(`UPDATE dbo.ShareUploadBatch SET RowsLinked=@rl, RowsUnmatched=@ru, AccountsEvaluated=@ae, AccountsAction=@aa, CompaniesAdded=@ca, CompaniesDelisted=@cd, EntriesRepriced=@er, Notes=@notes WHERE UploadId=@u`, {
      rl: linked, ru: unmatchedCount, ae: accounts.length, aa: actionN, ca: Number(sc.CompaniesAdded || 0), cd: Number(sc.CompaniesDelisted || 0), er: Number(rp.ins || 0) + Number(rp.upd || 0), notes: { type: sql.NVarChar(4000), value: noteJson }, u: uploadId });

    // 7) history: the upload header, every row of every sheet and the ShareCompany table (Symbol, Name, ISIN, Previous Close ...) are copied to LoanShareDB (sql\\41, 42)
    let history = { archived: false, why: caps.archive ? '' : 'The history copy is not installed yet (run sql\\41_history_database_LoanShareDB.sql and 42_history_capture.sql).', dataRows: 0, masterRows: 0 };
    if (caps.archive) {
      try { const a = (await q('EXEC dbo.usp_SV_ArchiveUploadToHistory @UploadId=@u', { u: uploadId })).recordset[0]; history = { archived: !!a.Archived, why: a.Why || '', dataRows: Number(a.DataRows || 0), masterRows: Number(a.MasterRows || 0) }; }
      catch (e) { history = { archived: false, why: 'History copy failed: ' + e.message, dataRows: 0, masterRows: 0 }; }
    }
    if (!history.archived && cfg.historyRequired) throw userError(`The upload was NOT applied because it could not be copied to the history database (${cfg.historyDb}): ${history.why} (HISTORY_REQUIRED=true). Nothing was changed.`, 503);

    return { uploadId, uploadedAt: now, fileType: parsed.fileType, sheets: parsed.sheets, rowsInFile: srcRows.length, rowsValid: pick.valid.length, rowsNoData: pick.noData.length, rowsDuplicate: pick.dups.length, rowsLinked: linked, rowsUnmatched: unmatchedCount,
      rowsDisplay: pick.display.length, rowsIndex: pick.index.length, companiesRenamed: Number(sc.CompaniesRenamed || 0), isinFilled: Number(sc.IsinFilled || 0), symbolsChanged: Number(sc.SymbolsChanged || 0), history,
      companiesAdded: Number(sc.CompaniesAdded || 0), companiesRelisted: Number(sc.CompaniesRelisted || 0), companiesDelisted: Number(sc.CompaniesDelisted || 0), entriesRepriced: Number(rp.ins || 0), pendingRepriced: Number(rp.upd || 0),
      accountsEvaluated: accounts.length, accountsAction: actionN, notes: JSON.parse(noteJson),
      ...(feedPx ? { feedPrices: feedPx } : {}),
      ...(feedOut ? { feed: { ...feedOut, sheets: feedSheetsInfo(parsed), skipped: parsed.feedSkipped.slice(0, 30), skippedCount: parsed.feedSkipped.length } } : {}) };
  });
  cache.clear(); pulse.bump(['entries', 'uploads', 'prices', 'companies']);
  return out;
}

// ---- uploads: log, archive, original file, delete (= archive) ----
async function listUploads(q, { text = '', scope = 'all' } = {}) {
  const t = String(text).trim().slice(0, 60).replace(/[\[%_]/g, '');
  const r = await q(`SELECT TOP 500 B.UploadId, B.UploadedAt, B.UploadedBy, B.UploadedByName, B.FileName, ${caps.v2 ? 'B.FileType, B.Status, B.DeletedAt, B.DeletedBy, B.DeletedByName, B.DeleteReason, B.CompaniesAdded, B.CompaniesDelisted, B.EntriesRepriced,' : "NULL AS FileType, 'ACTIVE' AS Status, NULL AS DeletedAt, NULL AS DeletedBy, NULL AS DeletedByName, NULL AS DeleteReason, NULL AS CompaniesAdded, NULL AS CompaniesDelisted, NULL AS EntriesRepriced,"}
      B.SheetsRead, B.RowsInFile, B.RowsValid, B.RowsNoData, B.RowsDuplicate, B.RowsLinked, B.RowsUnmatched, B.AccountsEvaluated, B.AccountsAction, B.FileSizeBytes,
      ${caps.v2 ? 'CASE WHEN F.UploadId IS NULL THEN 0 ELSE 1 END' : '0'} AS HasFile
    FROM dbo.ShareUploadBatch B ${caps.v2 ? 'LEFT JOIN dbo.ShareUploadFile F ON F.UploadId = B.UploadId' : ''}
    WHERE (@q='' OR B.FileName LIKE '%'+@q+'%' OR B.UploadedByName LIKE '%'+@q+'%' OR B.UploadedBy LIKE '%'+@q+'%' OR CAST(B.UploadId AS VARCHAR(12))=@q)
      ${caps.v2 ? (scope === 'active' ? "AND B.Status='ACTIVE'" : scope === 'deleted' ? "AND B.Status='DELETED'" : '') : ''} ORDER BY B.UploadId DESC`, { q: vc(t, 60) });
  return r.recordset;
}
async function uploadFile(q, id) {
  if (!caps.v2) return null;
  return (await q('SELECT UploadId, FileName, FileType, FileBytes FROM dbo.ShareUploadFile WHERE UploadId=@i', { i: id })).recordset[0] || null;
}
async function deleteUpload(q, user, id, reason) {
  if (!caps.v2) throw userError('Version 2 of the database is not installed yet (sql\\21_v2_procedures.sql).', 503);
  let r;
  try { r = (await q('EXEC dbo.usp_SV_DeleteUpload @UploadId=@i, @By=@by, @ByName=@byn, @Reason=@why', { i: id, by: vc(user.userCode, 30), byn: vc(user.userName, 100), why: { type: sql.NVarChar(300), value: reason } })).recordset[0]; }
  catch (e) { if (e.number === 50000 || /Upload not found|already deleted|Another upload/.test(e.message || '')) throw userError(e.message, 409); throw e; }
  cache.clear(); pulse.bump(['entries', 'uploads', 'prices', 'companies']);
  if (caps.archive) { try { await q('EXEC dbo.usp_SV_ArchiveUploadToHistory @UploadId=@i, @Event=\'DELETED\', @Reason=@why, @By=@by, @ByName=@byn', { i: id, why: { type: sql.NVarChar(300), value: reason }, by: vc(user.userCode, 30), byn: vc(user.userName, 100) }); } catch (e) { console.warn('[history]', e.message); } }
  return r;
}

// ---- consolidated figures, delisted shares, data quality ----
function summarize(accounts) {
  const total = consolidate(accounts, cfg.marginLimitPct), by = new Map();
  for (const a of accounts) { if (!by.has(a.BrCode)) by.set(a.BrCode, []); by.get(a.BrCode).push(a); }
  const branches = [...by.entries()].sort((x, y) => x[0] - y[0]).map(([br, list]) => ({ br, ...consolidate(list, cfg.marginLimitPct) }));
  return { total, branches };
}
async function delistedLines(q, user) {
  const accounts = await evaluateScope(q, user);
  const rev = caps.v2 ? (await q(`SELECT x.BrCode, x.AcNo, x.SrNo, x.Decision, x.Note, x.DecidedBy, x.DecidedByName, x.DecidedAt FROM (SELECT R.*, ROW_NUMBER() OVER (PARTITION BY R.BrCode, R.AcNo, R.SrNo ORDER BY R.ReviewId DESC) AS rn FROM dbo.DelistedShareReview R) x WHERE x.rn = 1`)).recordset : [];
  const rBy = new Map(rev.map(r => [`${r.BrCode}|${String(r.AcNo).trimEnd()}|${r.SrNo}`, r]));
  const out = [];
  for (const a of accounts) for (const l of a.lines) if (l.Delisted) {
    const r = rBy.get(`${a.BrCode}|${String(a.AcNo).trimEnd()}|${l.SrNo}`) || null;
    out.push({ BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName, SrNo: l.SrNo, ShareCo: l.ShareCo, ShareUnit: l.ShareUnit, LastPrice: l.LastPrice, LastPriceAt: l.LastPriceAt, LastRecordedValue: l.LastRecordedValue, DelistedOn: l.DelistedOn,
      Sanction: a.sanction, Outstanding: a.outstanding, AccountStatus: a.status, Decision: r ? r.Decision : null, Note: r ? r.Note : null, DecidedBy: r ? r.DecidedBy : null, DecidedByName: r ? r.DecidedByName : null, DecidedAt: r ? r.DecidedAt : null });
  }
  return out;
}
async function saveReview(q, user, b) {
  const lines = await delistedLines(q, user);
  const l = lines.find(x => Number(x.BrCode) === Number(b.br) && String(x.AcNo).trimEnd() === String(b.acNo).trimEnd() && Number(x.SrNo) === Number(b.sr));
  if (!l) throw userError('That share line is not a delisted share in your branch scope (it may have been deleted or listed again).', 404);
  await q(`INSERT dbo.DelistedShareReview(BrCode, AcNo, SrNo, ShareCo, Decision, Note, DecidedBy, DecidedByName) VALUES (@br,@ac,@sr,@co,@d,@n,@by,@byn)`, {
    br: Number(l.BrCode), ac: vc(l.AcNo, 32), sr: Number(l.SrNo), co: vc(l.ShareCo, 100), d: vc(b.decision, 16), n: { type: sql.NVarChar(300), value: b.note || null }, by: vc(user.userCode, 30), byn: vc(user.userName, 100) });
  pulse.bump(['reviews']);
  return l;
}
async function dataQuality(q, user) {
  const accounts = await evaluateScope(q, user);
  const unmatched = new Map();
  for (const a of accounts) for (const l of a.lines) if (l.Unmatched) { const k = l.ShareCo; if (!unmatched.has(k)) unmatched.set(k, { ShareCo: k, lines: 0, accounts: new Set() }); const u = unmatched.get(k); u.lines++; u.accounts.add(`${a.BrCode}/${a.AcNo}`); }
  return {
    accounts: accounts.length,
    unmatchedShares: [...unmatched.values()].map(u => ({ ShareCo: u.ShareCo, lines: u.lines, accounts: u.accounts.size })),
    noSanction: accounts.filter(a => a.sanction == null).map(a => ({ BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName })).slice(0, 200),
    noOutstanding: accounts.filter(a => a.outstanding == null).length,
    pendingLines: accounts.reduce((s, a) => s + a.lines.filter(l => Number(l.Status) === 0).length, 0),
    outstandingSource: caps.balanceObj || 'none', outstandingFromCore: !!caps.osFromCore,
    unauthorisedAccounts: accounts.filter(a => a.conflict).length
  };
}
async function restoreEntry(q, user, histId) {
  if (!caps.procs.restore) throw userError('Restore is not installed yet: run sql\\21_v2_procedures.sql in SSMS.', 503);
  const h = (await q('SELECT BrCode, AcNo FROM dbo.SecurityMasterHistory WHERE HistId=@i', { i: { type: sql.BigInt, value: histId } })).recordset[0];
  if (!h) throw userError('History line not found.', 404);
  if (user.brCode !== cfg.allBranchesBrCode && user.brCode !== Number(h.BrCode)) throw userError(`You do not have access to branch ${h.BrCode}.`, 403);
  let r;
  try { r = (await q('EXEC dbo.usp_SV_RestoreEntry @HistId=@i, @By=@by, @ByName=@byn', { i: { type: sql.BigInt, value: histId }, by: vc(user.userCode, 30), byn: vc(user.userName, 100) })).recordset[0]; }
  catch (e) { if (e.number === 50000) throw userError(e.message, 409); throw e; }
  cache.clear('all:'); cache.clear('scope:'); pulse.bump(['entries']);
  try { await hist.record(q, { type: 'RESTORED', portal: 'VALUE', user, br: h.BrCode, acNo: String(h.AcNo), sr: r.SrNo, shareCo: r.ShareCo, detail: `Entry restored from history line #${histId} as a new pending entry`, histId: await hist.lastHistId(q, h.BrCode, String(h.AcNo), r.SrNo), ev: await evaluateKey(q, h.BrCode, String(h.AcNo)) }); } catch (e) { console.warn('[account history]', e.message); }
  return r;
}


// ---- HISTORY (LoanShareDB, sql\41 + 42): read side. Everything here is read-only. ----
const H = () => `[${cfg.historyDb}].dbo`;
const histErr = e => userError(`The history database ${cfg.historyDb} cannot be read (${String(e.message || e).slice(0, 160)}). Run sql\\41_history_database_LoanShareDB.sql and 42_history_capture.sql and check that the portal login may SELECT there.`, 503);
async function historyStatus(q) {
  try {
    const r = (await q(`SELECT (SELECT COUNT(*) FROM ${H()}.ShareUploadHistory) AS uploads, (SELECT COUNT(*) FROM ${H()}.ShareUploadDataHistory) AS dataRows,
      (SELECT COUNT(*) FROM ${H()}.ShareCompanyMasterHistory) AS masterRows, (SELECT COUNT(*) FROM ${H()}.PortalDataHistory) AS changeRows, (SELECT MAX(ChangedAt) FROM ${H()}.PortalDataHistory) AS lastChange,
      (SELECT COUNT(*) FROM sys.triggers WHERE name LIKE N'trg[_]Hist[_]%') AS triggers`)).recordset[0];
    return { ok: true, database: cfg.historyDb, ...r };
  } catch (e) { return { ok: false, database: cfg.historyDb, error: String(e.message || e).slice(0, 200) }; }
}
// every upload event (UPLOADED / DELETED)
async function historyUploads(q) {
  try { return (await q(`SELECT TOP 500 HistId, UploadId, Event, EventAt, UploadedAt, UploadedByName, FileName, FileType, RowsInFile, RowsValid, RowsPrimary, RowsDisplay, CompaniesAdded, CompaniesDelisted, EntriesRepriced, AccountsEvaluated, AccountsAction, Reason, ByName FROM ${H()}.ShareUploadHistory ORDER BY HistId DESC`)).recordset; }
  catch (e) { throw histErr(e); }
}
// one company over all uploads: ISIN, symbol or name -> Symbol, Name, ISIN, Previous Close, Last of every upload (the ShareCompany table as it was)
async function historyCompany(q, text) {
  const t = String(text || '').trim().slice(0, 60); if (!t) return { rows: [], data: [] };
  const like = '%' + t.replace(/[\[%_]/g, m => '[' + m + ']') + '%';
  try {
    const rows = (await q(`SELECT TOP 500 M.UploadId, M.UploadedAt, M.Symbol, M.Name, M.Isin, M.PreviousClose, M.LastPrice, M.ListingStatus FROM ${H()}.ShareCompanyMasterHistory M
      WHERE M.Isin = @t OR M.Symbol LIKE @l OR M.Name LIKE @l ORDER BY M.UploadId DESC, M.Symbol`, { t: vc(t.toUpperCase(), 12), l: vc(like, 100) })).recordset;
    const data = (await q(`SELECT TOP 500 D.UploadId, D.UploadedAt, D.SheetName, D.RowKind, D.Symbol, D.Name, D.Isin, D.PrevClose, D.LastPx, D.PctChng, D.Volume FROM ${H()}.ShareUploadDataHistory D
      WHERE D.Isin = @t OR D.Symbol LIKE @l OR D.Name LIKE @l ORDER BY D.UploadId DESC, D.SheetName, D.Symbol`, { t: vc(t.toUpperCase(), 12), l: vc(like, 100) })).recordset;
    return { rows, data };
  } catch (e) { throw histErr(e); }
}
// the data of one upload (all sheets) from the history database
async function historyUploadData(q, id, sheet) {
  try { return (await q(`SELECT TOP 2000 D.UploadedAt, D.SheetName, D.RowKind, D.Symbol, D.Name, D.Isin, D.PrevClose, D.LastPx, D.NetChg, D.PctChng, D.Volume, D.MktCap, D.CapType FROM ${H()}.ShareUploadDataHistory D
      WHERE D.UploadId = @u AND (@s = '' OR D.SheetName = @s) ORDER BY D.SheetName, D.Symbol`, { u: id, s: vc(sheet || '', 60) })).recordset; }
  catch (e) { throw histErr(e); }
}
// every change of every other table (old / new row)
async function historyChanges(q, f) {
  const where = ['1=1'], p = {};
  if (f.table && /^[A-Za-z0-9_]{1,60}$/.test(f.table)) { where.push('H.TableName = @tb'); p.tb = vc(f.table, 60); }
  if (f.action && /^[IUDS]$/.test(f.action)) { where.push('H.Action = @ac'); p.ac = vc(f.action, 1); }
  if (f.key) { where.push('H.RowKey LIKE @k'); p.k = vc('%' + String(f.key).slice(0, 80).replace(/[\[%_]/g, m => '[' + m + ']') + '%', 100); }
  if (f.text) { where.push('(CAST(H.NewRow AS NVARCHAR(MAX)) LIKE @x OR CAST(H.OldRow AS NVARCHAR(MAX)) LIKE @x)'); p.x = { type: sql.NVarChar(120), value: '%' + String(f.text).slice(0, 80).replace(/[\[%_]/g, m => '[' + m + ']') + '%' }; }
  if (f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from)) { where.push('H.ChangedAt >= CONVERT(datetime, @fr, 120)'); p.fr = vc(f.from, 10); }
  if (f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to)) { where.push('H.ChangedAt < DATEADD(day, 1, CONVERT(datetime, @to, 120))'); p.to = vc(f.to, 10); }
  try {
    return (await q(`SELECT TOP 300 H.HistId, H.ChangedAt, H.TableName, H.Action, H.RowKey, H.ActorHint, H.SqlLogin, CAST(H.OldRow AS NVARCHAR(MAX)) AS OldRow, CAST(H.NewRow AS NVARCHAR(MAX)) AS NewRow
      FROM ${H()}.PortalDataHistory H WHERE ${where.join(' AND ')} ORDER BY H.HistId DESC`, p)).recordset;
  } catch (e) { throw histErr(e); }
}
async function historyTables(q) {
  try { return (await q(`SELECT TableName, COUNT(*) AS Changes, MAX(ChangedAt) AS LastChange FROM ${H()}.PortalDataHistory GROUP BY TableName ORDER BY TableName`)).recordset; }
  catch (e) { throw histErr(e); }
}

// ---- where the data is saved (shown in the portal and in sql\24_database_map.sql) ----
const DB_MAP = [
  ['Both', 'UserMaster', 'Users, branch and password hash - the same sign-in for both portals'], ['Both', 'SecurityMaster', 'Share security entries: one row per valuation (Br, Ac No, Sr, Share Co, units, price per share, total, maker, checker, status)'],
  ['Both', 'SecurityMasterHistory', 'Append-only trail of every add / edit / re-price / authorize / delete of an entry: who, when, old and new values'], ['Both', 'ShareCompany', 'Share companies: listed or delisted, last price, when added / delisted'],
  ['Both', 'ShareCompanyHistory', 'Companies added / delisted / relisted / removed by each upload'], ['Both', 'ShareCompanyAlias', 'Older Share Co spellings mapped to the company they mean'],
  ['Both', 'ShareMarketValue', 'Price of every company after every upload (SrNo = 0, ShareUnit = 0, Effdate = upload date and time); old rows are never changed'], ['Both', 'DelistedShareReview', 'Checker decisions about entries whose share was delisted'],
  ['Both', 'CoreBalance', 'Core banking table: Balance4 = the outstanding loan balance of the account (read only, read through the view vw_SV_Outstanding)'], ['Both', 'BalanceFetchingData', 'Older outstanding table (no longer the source once sql\\23_outstanding_source.sql has been run)'], ['Both', 'vw_SV_Outstanding', 'View: where both portals read the outstanding balance (CoreBalance.Balance4)'], ['Both', 'AccountEventLog', 'Account history: every change of an account\'s share entries - who, when, and the LTV % / Margin % on sanction, outstanding and outstanding exposure at that moment (cannot be changed)'], ['Both', 'vw_SecurityCurrentValue', 'View: current value of every share entry'],
  ['Both', 'CoreAccount', 'Core banking account master (read only)'], ['Both', 'CoreSanction', 'Core banking sanction limits (read only)'],
  ['Entry', 'PortalSession', 'Share Security Entry portal sign-in sessions'], ['Entry', 'PortalAuditLog', 'Share Security Entry portal activity log'],
  ['Value', 'SVSession', 'Share Value portal sign-in sessions'], ['Value', 'SVAuditLog', 'Share Value portal activity log'],
  ['Both', 'ShareCompany (Isin, PreviousClose)', 'The company master: Symbol, Name, ISIN, Previous Close - updated at every upload (the ISIN is the lookup key)'], ['Value', 'LoanShareDB.ShareUploadHistory', 'History database: every upload event (uploaded / deleted)'], ['Value', 'LoanShareDB.ShareUploadDataHistory', 'History database: every row of every sheet of every upload (NIFTY 500, index row, BSE 500)'], ['Value', 'LoanShareDB.ShareCompanyMasterHistory', 'History database: the ShareCompany table (Symbol, Name, ISIN, Previous Close) as it was after every upload'], ['Value', 'LoanShareDB.PortalDataHistory', 'History database: every insert / update / delete of the other portal tables, old and new row'],
  ['Value', 'ShareExcelFeed', 'The Excel feed file (Symbol, Name, ISIN, P Close, >, %Chng, %Yr Chng, Open, High, Low, Volume, Time): one row per share, key = Symbol + Name + ISIN, with the date and time of the last upload; every change of a row is kept in LoanShareDB.PortalDataHistory'],
  ['Value', 'ShareUploadBatch', 'One row per uploaded Excel / CSV: who, when, counts, status ACTIVE or DELETED (deleted uploads stay as the archive)'], ['Value', 'ShareUploadFile', 'The original uploaded file itself, kept for audit'],
  ['Value', 'ShareMarketData', 'Every row and column of every uploaded file (Symbol, Name, Last, %Chng, Volume, 52w ...)'], ['Value', 'AccountMarginSnapshot', 'LTV and Margin of every account at every upload, on sanction and on outstanding'],
  ['Value', 'AccountMarginLine', 'The same per share line: price used, value, LTV, margin'], ['Value', 'DbChangeLog', 'Every change made with the portal\'s data editor: who asked, who authorized, when, table, row, old and new values, reason (cannot be altered)'], ['Value', 'DbChangeRequest', 'Every request to change or delete data: the statement, the rows it touches, who asked, who authorized or rejected it, and the result']
];
async function databaseMap(q) {
  const cnt = (await q(`SELECT t.name AS n, SUM(p.rows) AS c FROM sys.tables t JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1) GROUP BY t.name`)).recordset;
  const by = new Map(cnt.map(c => [c.n, Number(c.c)]));
  const info = (await q('SELECT @@SERVERNAME AS server, DB_NAME() AS db')).recordset[0];
  return { server: info.server, database: info.db, schema: 'dbo', tables: DB_MAP.map(([portal, name, what]) => ({ portal, name, what, rows: by.has(name) ? by.get(name) : null })) };
}
module.exports = { ltvAll, ltvOne, ltvRow, ltvTotals, basisLabel, basisOf, allAccounts, warm, caps, initCapabilities, userError, normAc, fullAcNo, loadRows, getBook, evaluateScope, evaluateOne, evaluateKey, latestUpload, uploadToday, addStale, entryHistoryOne, entryHistoryScope, suggestAccounts, suggestCompanies, applyUpload,
  listUploads, uploadFile, deleteUpload, historyStatus, historyUploads, historyCompany, historyUploadData, historyChanges, historyTables, summarize, delistedLines, saveReview, dataQuality, restoreEntry, databaseMap, evalRows, scopeOf, scopeWhere, evaluateAccount, DB_MAP };
