// Valuation of share entries in the Share Security portal: latest uploaded price of every share, LTV and Margin on sanction and on outstanding,
// delisted shares, consolidated totals. Same rules and the same code (calc.js, prices.js) as the Share Value & Margin portal.
const osLive = require('./outstanding');
const { sql, vc } = require('./db');
const cfg = require('./config');
const cache = require('./cache');
const pulse = require('./pulse');
const { loadPriceData, buildBook } = require('./prices');
const { evaluateAll, consolidate } = require('./calc');
const hint = cfg.coreHint;

const caps = { v2: false, balanceObj: null, procs: {} };
async function initCapabilities(q) {
  const r = (await q(`SELECT (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareCompany') AND name IN (N'ListingStatus', N'LastPrice')) AS co,
    CASE WHEN OBJECT_ID(N'dbo.vw_SV_Outstanding') IS NOT NULL THEN 1 ELSE 0 END AS vw, CASE WHEN OBJECT_ID(N'dbo.BalanceFetchingData') IS NOT NULL THEN 1 ELSE 0 END AS bf,
    CASE WHEN OBJECT_ID(N'dbo.DelistedShareReview', N'U') IS NULL THEN 0 ELSE 1 END AS rv, CASE WHEN OBJECT_ID(N'dbo.usp_SV_RestoreEntry', N'P') IS NULL THEN 0 ELSE 1 END AS rest`)).recordset[0];
  caps.v2 = Number(r.co) === 2 && Number(r.rv) === 1;
  caps.balanceObj = Number(r.vw) ? 'dbo.vw_SV_Outstanding' : Number(r.bf) ? 'dbo.BalanceFetchingData' : null;
  caps.procs.restore = Number(r.rest) === 1;
  await osLive.init(q);
  return caps;
}
const acKey = (br, ac) => `${Number(br)}|${String(ac).trimEnd()}`;
const linesSql = where => `SELECT L.BrCode, L.AcNo, L.SrNo, RTRIM(L.ShareCo) AS ShareCo, L.ShareUnit, L.ShareAmt, L.TotShareAmt, L.Sancdt, L.SancAmt, L.Status, RTRIM(L.MakerName) AS MakerName, RTRIM(L.CheckerName) AS CheckerName
  FROM (SELECT S.*, ROW_NUMBER() OVER (PARTITION BY S.BrCode, S.AcNo, S.SrNo, S.ShareCo ORDER BY S.Sancdt DESC) AS rn FROM dbo.SecurityMaster S ${where}) L WHERE L.rn = 1`;
const scopeFilter = f => (f.ac ? { where: 'WHERE S.BrCode=@br AND S.AcNo=@ac', and: 'AND S.BrCode=@br AND S.AcNo=@ac', params: { br: f.br, ac: vc(f.ac) } }
  : f.scope != null ? { where: 'WHERE S.BrCode=@scope', and: 'AND S.BrCode=@scope', params: { scope: f.scope } } : { where: '', and: '', params: {} });
// f: { br, ac } one account | { scope: branch } | {} everything. q runs one statement at a time (also safe inside a transaction).
async function loadRows(q, f, book) {
  // the outstanding is always the newest CoreBalance row: one account at most every few minutes (never a long wait), lists from the background refresh (not inside a transaction)
  const pool = q === require('./db').query;
  if (pool) { if (f && f.br != null && f.ac) await osLive.refreshOne(q, f.br, f.ac); else osLive.refreshAllIfStale(q).catch(() => {}); }
  const w = scopeFilter(f || {});
  const coreQ = () => q(`SELECT a.LBrCode AS BrCode, a.PrdAcctId AS AcNo, RTRIM(a.LongName) AS CustName, a.CustNo FROM dbo.CoreAccount a${hint}
    WHERE EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode=a.LBrCode AND S.AcNo=a.PrdAcctId ${w.and})`, w.params);
  const sancQ = () => q(`SELECT x.BrCode, x.AcNo, x.Lim FROM (SELECT b.LBrCode AS BrCode, b.PrdAcctId AS AcNo, b.TotSancLimit AS Lim,
      ROW_NUMBER() OVER (PARTITION BY b.LBrCode, b.PrdAcctId ORDER BY b.EffFromDate DESC) AS rn FROM dbo.CoreSanction b${hint}
      WHERE b.EffFromDate <= GETDATE() AND EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode=b.LBrCode AND S.AcNo=b.PrdAcctId ${w.and})) x WHERE x.rn = 1`, w.params);
  const osQ = () => (!caps.balanceObj ? Promise.resolve({ recordset: [] }) : q(`SELECT x.BrCode, x.AcNo, x.BalOs, x.BalDate FROM (SELECT o.BrCode, o.AcNo, o.BalOs, o.BalDate,
      ROW_NUMBER() OVER (PARTITION BY o.BrCode, o.AcNo ORDER BY o.BalDate DESC) AS rn FROM ${caps.balanceObj} o
      WHERE EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE S.BrCode=o.BrCode AND S.AcNo=o.AcNo ${w.and})) x WHERE x.rn = 1`, w.params));
  let lines, core, sanc, os;
  if (pool) {   // SPEED: the four reads go to SQL Server side by side instead of one after another
    [lines, core, sanc, os] = (await Promise.all([q(linesSql(w.where), w.params), coreQ(), sancQ(), osQ()])).map(r => r.recordset);
    if (!lines.length) return [];
  } else {      // inside a transaction: one statement at a time
    lines = (await q(linesSql(w.where), w.params)).recordset;
    if (!lines.length) return [];
    core = (await coreQ()).recordset; sanc = (await sancQ()).recordset; os = (await osQ()).recordset;
  }
  const cBy = new Map(core.map(c => [acKey(c.BrCode, c.AcNo), c])), sBy = new Map(sanc.map(c => [acKey(c.BrCode, c.AcNo), c])), oBy = new Map(os.map(c => [acKey(c.BrCode, c.AcNo), c]));
  const fb = new Map();
  for (const l of lines) { const k = acKey(l.BrCode, l.AcNo), e = fb.get(k); if (!e || l.Sancdt > e.d) fb.set(k, { d: l.Sancdt, v: l.SancAmt }); }
  return lines.map(l => {
    const k = acKey(l.BrCode, l.AcNo), c = cBy.get(k), s = sBy.get(k), o = oBy.get(k);
    return book.attach({ ...l, CustName: c ? c.CustName : '', CustNo: c ? c.CustNo : null, Sanction: s ? s.Lim : null, SancFallback: fb.get(k).v, Outstanding: o ? o.BalOs : null, OsDate: o ? o.BalDate : null });
  });
}
// PRICES OF THIS PORTAL: ALWAYS the P Close / Previous Close column of the uploaded Excel of the Share Value portal (never the Last column).
// SPEED: the book is read once and shared (also by the saves inside a transaction - an entry change does not change a price), and worked out again only after a change.
const PRICE_BASIS = 'PCLOSE';
const getBook = () => cache.memo('book', 30000, pulse.version(), async () => buildBook(await loadPriceData(require('./db').query), PRICE_BASIS));
const evalRows = rows => evaluateAll(rows, cfg.marginLimitPct, cfg.marginBasis);
const scopeOf = user => (user.brCode === cfg.allBranchesBrCode ? null : user.brCode);
// every account of the bank is worked out ONCE and shared; a branch user gets his branch's part of that list
const allAccounts = () => cache.memo('all', 120000, `${pulse.version()}|os${osLive.st.version}`, async () => evalRows(await loadRows(require('./db').query, {}, await getBook())));
const evaluateScope = async (q, user) => { const sc = scopeOf(user), all = await allAccounts(); return sc == null ? all : all.filter(a => a.BrCode === sc); };
// one account (not cached; q may be a transaction so the figures include what was just saved)
async function accountValuation(q, a) {
  const rows = await loadRows(q, { br: a.br, ac: a.ac }, await getBook());
  if (!rows.length) return null;
  const ev = evalRows(rows)[0];
  for (const l of ev.lines) { l.PriceAgeDays = l.PriceEff ? Math.floor((Date.now() - new Date(l.PriceEff)) / 86400000) : null; }
  return ev;
}
async function latestUpload(q) {
  try { return (await q(`SELECT TOP 1 UploadId, UploadedAt, UploadedByName, FileName ${caps.v2 ? ", FileType" : ''} FROM dbo.ShareUploadBatch ${caps.v2 ? "WHERE Status='ACTIVE'" : ''} ORDER BY UploadId DESC`)).recordset[0] || null; }
  catch (e) { return null; }   // the price tables are not readable here (permissions): entry carries on without a banner
}
// the price an entry gets: the latest uploaded price of the (listed) company, or - when cfg.priceEditable - the Share Amt per Share a maker / checker typed.
// The next price upload overwrites a typed price (usp_SV_RepriceEntries), for authorized and waiting entries alike.
async function priceFor(q, shareCo, typed) {
  const book = await getBook(), r = book.resolve(shareCo);
  const fail = (msg, code) => Object.assign(new Error(msg), { userError: true, status: 400, code });
  if (!r) throw fail('Share Co must be chosen from the list of listed companies.', 'company');
  if (!r.company.Listed) throw fail(`${r.company.Name} is delisted (not in the latest uploaded file), so no new entry, price or unit change is possible. A checker decides what to do with existing entries.`, 'delisted');
  const round4 = v => Math.round(v * 1e4) / 1e4, uploaded = r.company.Price > 0 ? round4(r.company.Price) : null;
  if (typed != null) {
    if (!cfg.priceEditable) throw Object.assign(fail('Typing the Share Amt per Share is switched off (PRICE_EDITABLE=false). The latest uploaded price is used.', 'locked'), { status: 403 });
    if (!(Number(typed) > 0)) throw fail('Share Amt per Share must be greater than zero.', 'price');
    const px = round4(Number(typed));
    return { name: r.company.Name, price: px, at: r.company.PriceAt, manual: uploaded == null || Math.abs(uploaded - px) > 0.00005, uploaded, uploadedAt: r.company.PriceAt };
  }
  if (!(r.company.Price > 0)) throw fail(`No uploaded price exists yet for ${r.company.Name}. A price file has to be uploaded in the Share Value & Margin portal first.`, 'noprice');
  if (cfg.entryNeedsTodaysPrice) {
    const today = (await q('SELECT CONVERT(varchar(10), GETDATE(), 120) AS d')).recordset[0].d;
    if (String(r.company.PriceAt instanceof Date ? r.company.PriceAt.toISOString() : r.company.PriceAt).slice(0, 10) !== today) throw fail(`The price of ${r.company.Name} is from ${String(r.company.PriceAt).slice(0, 10)}, not from today. Entries need today's uploaded price: upload today's price file first.`, 'stale');
  }
  return { name: r.company.Name, price: Math.round(r.company.Price * 1e4) / 1e4, at: r.company.PriceAt, manual: false, uploaded, uploadedAt: r.company.PriceAt };
}
const summarize = accounts => ({ total: consolidate(accounts, cfg.marginLimitPct) });
async function delistedLines(q, user) {
  const accounts = await evaluateScope(q, user);
  let rev = []; if (caps.v2) rev = (await q(`SELECT x.BrCode, x.AcNo, x.SrNo, x.Decision, x.Note, x.DecidedBy, x.DecidedByName, x.DecidedAt FROM (SELECT R.*, ROW_NUMBER() OVER (PARTITION BY R.BrCode, R.AcNo, R.SrNo ORDER BY R.ReviewId DESC) AS rn FROM dbo.DelistedShareReview R) x WHERE x.rn = 1`)).recordset;
  const rBy = new Map(rev.map(r => [`${r.BrCode}|${String(r.AcNo).trimEnd()}|${r.SrNo}`, r])), out = [];
  for (const a of accounts) for (const l of a.lines) if (l.Delisted) {
    const r = rBy.get(`${a.BrCode}|${String(a.AcNo).trimEnd()}|${l.SrNo}`) || null;
    out.push({ BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName, SrNo: l.SrNo, ShareCo: l.ShareCo, ShareUnit: l.ShareUnit, LastPrice: l.LastPrice, LastPriceAt: l.LastPriceAt, LastRecordedValue: l.LastRecordedValue, DelistedOn: l.DelistedOn,
      Decision: r ? r.Decision : null, Note: r ? r.Note : null, DecidedByName: r ? r.DecidedByName : null, DecidedAt: r ? r.DecidedAt : null, Sancdt: l.Sancdt, Status: l.Status, MakerName: l.MakerName, CheckerName: l.CheckerName });
  }
  return out;
}
module.exports = { caps, initCapabilities, loadRows, getBook, evaluateScope, accountValuation, latestUpload, priceFor, summarize, delistedLines, scopeOf, sql, vc, acKey };
