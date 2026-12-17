// READ-ONLY queries on the tables the Share Value portal fills at every price upload (ShareUploadBatch, ShareMarketData, ShareCompany).
// Every function takes q(text, inputs) so it can be tested without a database.
const key = s => String(s == null ? '' : s).trim().toUpperCase();
const n = v => (v == null || v === '' ? null : Number(v));
const iso = v => (v instanceof Date && !isNaN(v) ? v.toISOString() : v == null ? null : String(v));
// Dates are stored as local server time (GETDATE) and the driver hands them over as UTC-labelled Dates; the front end shows the characters as they are.
const COLS = 'Symbol, ExcelName, RTRIM(ShareCo) AS ShareCo, LastPx, NetChg, PctChng, Pct7d, Pct30d, PctYr, Cls30d, PrevClose, OpenPx, HighPx, LowPx, Volume, MktCap, CapType, Hi52, Hi52Date, Lo52, Lo52Date, DelivPct, Deliv1mPct, QuoteTime, ExtraJson';

async function uploads(q, top = 2) {
  const sel = `SELECT TOP ${top} UploadId, UploadedAt, FileName, FileType, UploadedByName, RowsValid FROM dbo.ShareUploadBatch`;
  let rs;
  try { rs = (await q(`${sel} WHERE Status = 'ACTIVE' ORDER BY UploadId DESC`)).recordset; }
  catch (e) { rs = (await q(`SELECT TOP ${top} UploadId, UploadedAt, FileName, NULL AS FileType, UploadedByName, RowsValid FROM dbo.ShareUploadBatch ORDER BY UploadId DESC`)).recordset; }   // before the v2 script (no Status column)
  return rs.map(u => ({ UploadId: u.UploadId, UploadedAt: iso(u.UploadedAt), FileName: u.FileName, FileType: u.FileType, UploadedByName: u.UploadedByName, RowsValid: u.RowsValid }));
}
async function companies(q) {
  try { return (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, RTRIM(Isin) AS Isin, PreviousClose, ListingStatus, LastPrice, LastPriceAt, DelistedOn FROM dbo.ShareCompany')).recordset; }   // sql 40: ISIN + Previous Close
  catch (e0) { try { return (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, ListingStatus, LastPrice, LastPriceAt, DelistedOn FROM dbo.ShareCompany')).recordset; } catch (e1) { return (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name FROM dbo.ShareCompany')).recordset.map(c => ({ ...c, ListingStatus: 'LISTED' })); } }
}
// The ISIN must always be there for the search list: when neither the upload row nor the company master has it, it is read from the permanent Excel table ShareExcelFeed
// (same Symbol, else the same name).  Read only.
const nm = s => String(s == null ? '' : s).toUpperCase().replace(/&/g, ' AND ').replace(/\bLIMITED\b/g, 'LTD').replace(/[^A-Z0-9]+/g, '');
async function feedIsins(q) {
  const bySym = new Map(), byName = new Map();
  try { for (const r of (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, RTRIM(Isin) AS Isin FROM dbo.ShareExcelFeed ORDER BY UploadedAt ASC')).recordset) { if (!r.Isin) continue; bySym.set(key(r.Symbol), String(r.Isin).trim()); byName.set(nm(r.Name), String(r.Isin).trim()); } } catch (e) { /* before sql 44 */ }
  return { of: (symbol, name) => bySym.get(key(symbol)) || byName.get(nm(name)) || null };
}
const extra = j => { if (!j) return {}; try { const o = JSON.parse(j); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
const dedupe = rows => { const m = new Map(); for (const r of rows) { const k = key(r.Symbol); if (!m.has(k)) m.set(k, r); } return [...m.values()]; };

// Everything the Shares tab shows: one record per company of the latest upload, plus companies that are no longer in it.
async function shares(q) {
  const ups = await uploads(q, 2), cur = ups[0] || null, prev = ups[1] || null;
  if (!cur) return { upload: null, prevUpload: null, rows: [], summary: summarize([]) };
  const [cos, now, before, feedIsin] = await Promise.all([
    companies(q),
    // the rows the price was taken from (RowKind PRIMARY: the NSE sheet, or the BSE sheet for a share that is only there) are the reference; the same share on the other sheet is only shown on the BSE tab
    q(`SELECT ${COLS}, Isin FROM dbo.ShareMarketData WHERE UploadId = @u AND RowKind = 'PRIMARY' ORDER BY DataId`, { u: cur.UploadId }).then(r => dedupe(r.recordset), () => q(`SELECT ${COLS} FROM dbo.ShareMarketData WHERE UploadId = @u ORDER BY DataId`, { u: cur.UploadId }).then(r => dedupe(r.recordset))),
    prev ? q("SELECT Symbol, LastPx FROM dbo.ShareMarketData WHERE UploadId = @u AND (RowKind IS NULL OR RowKind = 'PRIMARY') ORDER BY DataId", { u: prev.UploadId }).then(r => dedupe(r.recordset), () => q('SELECT Symbol, LastPx FROM dbo.ShareMarketData WHERE UploadId = @u ORDER BY DataId', { u: prev.UploadId }).then(r => dedupe(r.recordset))) : Promise.resolve([]),
    feedIsins(q)
  ]);
  const prevPx = new Map(before.map(r => [key(r.Symbol), n(r.LastPx)]));
  const coBy = new Map(cos.map(c => [key(c.Symbol), c]));
  const seen = new Set(), rows = [];
  for (const d of now) {
    const k = key(d.Symbol), c = coBy.get(k); seen.add(k);
    const last = n(d.LastPx), pp = prevPx.has(k) ? prevPx.get(k) : null;
    let netChg = n(d.NetChg), pctChng = n(d.PctChng); const prevClose = n(d.PrevClose);
    if (netChg == null && last != null && prevClose) netChg = last - prevClose;            // the feed gave no change: work it out from the previous close
    if (pctChng == null && netChg != null && prevClose) pctChng = netChg / prevClose * 100;
    const delisted = !!c && String(c.ListingStatus || '').toUpperCase() === 'DELISTED';
    rows.push({
      symbol: String(d.Symbol).trim(), isin: (d.Isin || (c && c.Isin) || feedIsin.of(d.Symbol, d.ShareCo || d.ExcelName)) ? String(d.Isin || (c && c.Isin) || feedIsin.of(d.Symbol, d.ShareCo || d.ExcelName)).trim() : null, uploadedAt: iso(cur.UploadedAt), name: String(d.ShareCo || (c && c.Name) || d.ExcelName || d.Symbol).trim(), excelName: d.ExcelName ? String(d.ExcelName).trim() : null,
      status: delisted ? 'DELISTED' : 'LISTED', last, netChg, pctChng, pct7d: n(d.Pct7d), pct30d: n(d.Pct30d), pctYr: n(d.PctYr), cls30d: n(d.Cls30d), prevClose,
      open: n(d.OpenPx), high: n(d.HighPx), low: n(d.LowPx), volume: n(d.Volume), mktCap: n(d.MktCap), capType: d.CapType ? String(d.CapType).trim() : null,
      hi52: n(d.Hi52), hi52Date: iso(d.Hi52Date), lo52: n(d.Lo52), lo52Date: iso(d.Lo52Date), delivPct: n(d.DelivPct), deliv1mPct: n(d.Deliv1mPct), quoteTime: d.QuoteTime || null,
      prevUploadPx: pp, sincePrev: pp != null && last != null ? last - pp : null, sincePrevPct: pp ? (last - pp) / pp * 100 : null, extra: extra(d.ExtraJson), direction: (extra(d.ExtraJson) || {}).direction || (pctChng > 0 ? '+' : pctChng < 0 ? '-' : pctChng === 0 ? '=' : null)
    });
  }
  // companies of the master list that the latest file does not contain (delisted, or simply missing today): last known price only
  for (const c of cos) {
    const k = key(c.Symbol); if (seen.has(k)) continue;
    const delisted = String(c.ListingStatus || '').toUpperCase() === 'DELISTED';
    rows.push({ symbol: String(c.Symbol).trim(), isin: (c.Isin || feedIsin.of(c.Symbol, c.Name)) ? String(c.Isin || feedIsin.of(c.Symbol, c.Name)).trim() : null, uploadedAt: null, name: String(c.Name || c.Symbol).trim(), excelName: null, status: delisted ? 'DELISTED' : 'NOT IN FILE', last: n(c.LastPrice), lastAt: iso(c.LastPriceAt), delistedOn: iso(c.DelistedOn), netChg: null, pctChng: null, extra: {} });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  const shown = rows.filter(r => r.status !== 'DELISTED');   // delisted shares are hidden from the list (they stay in the database)
  return { upload: cur, prevUpload: prev, rows: shown, summary: summarize(shown) };
}
// The shares of the latest upload that were only SHOWN: the same share on the second (BSE) sheet.  Never used for prices.
async function bse(q) {
  const ups = await uploads(q, 1), cur = ups[0] || null;
  if (!cur) return { upload: null, rows: [], indices: [] };
  let rs;
  try { rs = (await q(`SELECT SheetName, RowKind, Symbol, ExcelName, Isin, LastPx, NetChg, PctChng, Pct7d, Pct30d, PctYr, PrevClose, OpenPx, HighPx, LowPx, Volume, MktCap, CapType, Hi52, Lo52, DelivPct, QuoteTime FROM dbo.ShareMarketData WHERE UploadId = @u AND (RowKind IN ('DISPLAY', 'INDEX') OR SheetName = 'BSE') ORDER BY DataId`, { u: cur.UploadId })).recordset; }
  catch (e) { return { upload: cur, rows: [], indices: [], notReady: true }; }   // before sql 40
  const fi = await feedIsins(q);
  const map = r => ({ sheet: r.SheetName, symbol: String(r.Symbol).trim(), isin: (r.Isin || fi.of(r.Symbol, r.ExcelName)) ? String(r.Isin || fi.of(r.Symbol, r.ExcelName)).trim() : null, uploadedAt: iso(cur.UploadedAt), quoteTime: r.QuoteTime || null, name: r.ExcelName ? String(r.ExcelName).trim() : String(r.Symbol).trim(), last: n(r.LastPx), netChg: n(r.NetChg), pctChng: n(r.PctChng), pct7d: n(r.Pct7d), pct30d: n(r.Pct30d), pctYr: n(r.PctYr),
    prevClose: n(r.PrevClose), open: n(r.OpenPx), high: n(r.HighPx), low: n(r.LowPx), volume: n(r.Volume), mktCap: n(r.MktCap), capType: r.CapType ? String(r.CapType).trim() : null, hi52: n(r.Hi52), lo52: n(r.Lo52), delivPct: n(r.DelivPct) });
  const all = rs.map(map);
  return { upload: cur, rows: all.filter(r => !r.symbol.startsWith('#')).sort((a, b) => a.name.localeCompare(b.name)), indices: all.filter(r => r.symbol.startsWith('#')) };
}
function summarize(rows) {
  const live = rows.filter(r => r.status === 'LISTED' && r.last != null);
  const dir = r => (r.pctChng != null ? r.pctChng : r.sincePrevPct);
  const up = live.filter(r => dir(r) > 0), dn = live.filter(r => dir(r) < 0);
  const by = (a, b) => dir(b) - dir(a), withDir = live.filter(r => dir(r) != null);
  return { total: rows.length, listed: live.length, delisted: rows.filter(r => r.status === 'DELISTED').length, notInFile: rows.filter(r => r.status === 'NOT IN FILE').length,
    advances: up.length, declines: dn.length, unchanged: live.length - up.length - dn.length,
    topGainers: [...withDir].sort(by).filter(r => dir(r) > 0).slice(0, 5).map(r => ({ symbol: r.symbol, name: r.name, last: r.last, pct: dir(r) })),
    topLosers: [...withDir].sort((a, b) => -by(a, b)).filter(r => dir(r) < 0).slice(0, 5).map(r => ({ symbol: r.symbol, name: r.name, last: r.last, pct: dir(r) })) };
}
// the price of one company at every upload (newest 120), oldest first
async function history(q, symbol) {
  const s = { type: require('mssql').VarChar(30), value: String(symbol).trim() };
  const sqlText = st => `SELECT TOP 120 B.UploadId, B.UploadedAt, D.LastPx, D.NetChg, D.PctChng, D.Volume FROM dbo.ShareMarketData D JOIN dbo.ShareUploadBatch B ON B.UploadId = D.UploadId WHERE D.Symbol = @s ${st} ORDER BY B.UploadId DESC, D.DataId`;
  let rs; try { rs = (await q(sqlText("AND B.Status = 'ACTIVE'"), { s })).recordset; } catch (e) { rs = (await q(sqlText(''), { s })).recordset; }
  const seen = new Set(), out = [];
  for (const r of rs) { if (seen.has(r.UploadId)) continue; seen.add(r.UploadId); out.push({ uploadId: r.UploadId, at: iso(r.UploadedAt), last: n(r.LastPx), netChg: n(r.NetChg), pctChng: n(r.PctChng), volume: n(r.Volume) }); }
  return out.reverse();
}
// cheap fingerprint of "has anything the Share Value portal wrote changed?" (used for real-time updates)
const PULSE_V2 = `SELECT (SELECT ISNULL(MAX(UploadId), 0) FROM dbo.ShareUploadBatch) AS u, (SELECT COUNT(*) FROM dbo.ShareUploadBatch WHERE Status = 'DELETED') AS ud,
  (SELECT ISNULL(MAX(DataId), 0) FROM dbo.ShareMarketData) AS d, (SELECT COUNT(*) FROM dbo.ShareCompany) AS c, (SELECT COUNT(*) FROM dbo.ShareCompany WHERE ListingStatus = 'DELISTED') AS cd`;
const PULSE_V1 = `SELECT (SELECT ISNULL(MAX(UploadId), 0) FROM dbo.ShareUploadBatch) AS u, 0 AS ud, (SELECT ISNULL(MAX(DataId), 0) FROM dbo.ShareMarketData) AS d, (SELECT COUNT(*) FROM dbo.ShareCompany) AS c, 0 AS cd`;
module.exports = { bse, uploads, shares, history, summarize, PULSE_V2, PULSE_V1 };
