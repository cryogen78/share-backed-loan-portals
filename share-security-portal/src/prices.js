// Share companies and their prices, as ONE lookup used by both portals (same file in both portals).
//  - a Share Co text of an entry is matched to a company by exact name, then by alias (older spelling), then by ISIN or Symbol (so an ISIN typed in a Share Co box finds its company), then by a normalised name
//  - a LISTED company has a current price (latest row of ShareMarketValue, SrNo = 0 / ShareUnit = 0)
//  - a DELISTED company only has its last recorded price: shown, never counted
const norm = s => String(s == null ? '' : s).toUpperCase().replace(/&/g, ' AND ').replace(/\bLIMITED\b/g, 'LTD').replace(/\bPRIVATE\b/g, 'PVT').replace(/\bCOMPANY\b/g, 'CO').replace(/\bCORPORATION\b/g, 'CORP').replace(/[^A-Z0-9]+/g, '');
const key = s => String(s == null ? '' : s).trim().toUpperCase();

// The ISIN of every company must show in every dropdown.  A company whose ShareCompany row has no ISIN yet (older rows, or a file that was stored before the company master was updated)
// takes it from the Excel data: first the rows of the uploaded files (ShareMarketData: same Symbol, then same name), then the permanent Excel table ShareExcelFeed (same Symbol + Name).
// An ISIN is never given to two companies.  Nothing is written to the database here; the next upload writes the ISIN into ShareCompany itself.
async function isinFallback(q, co) {
  const missing = co.filter(c => !c.Isin);
  if (!missing.length) return;
  const sym = new Map(), nm = new Map();
  const add = (s, n, i) => { const isin = String(i || '').trim().toUpperCase(); if (!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin)) return; if (s) sym.set(key(s), isin); if (n) nm.set(norm(n), isin); };
  try { for (const r of (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(ExcelName) AS Name, RTRIM(Isin) AS Isin FROM dbo.ShareMarketData WHERE Isin IS NOT NULL AND RowKind = \'PRIMARY\' ORDER BY DataId ASC')).recordset) add(r.Symbol, r.Name, r.Isin); } catch (e) { /* before sql 40 */ }
  try { for (const r of (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, RTRIM(Isin) AS Isin FROM dbo.ShareExcelFeed ORDER BY UploadedAt ASC')).recordset) add(null, r.Name, r.Isin), sym.has(key(r.Symbol)) || add(r.Symbol, null, r.Isin); } catch (e) { /* before sql 44 */ }
  const used = new Set(co.filter(c => c.Isin).map(c => String(c.Isin).trim().toUpperCase()));
  for (const c of missing) {
    const isin = sym.get(key(c.Symbol)) || nm.get(norm(c.Name));
    if (isin && !used.has(isin)) { c.Isin = isin; used.add(isin); }
  }
}

// PRICE BASIS (11-12-2026): which column of the uploaded Excel file prices a share.
//   'LAST'   = the Last column (ShareMarketValue, written by every upload)                         - Share Value portal default
//   'PCLOSE' = the P Close / Previous Close column (ShareCompany.PreviousClose of the same upload) - ALWAYS used by the Share Security portal
// Every user of the Share Value portal chooses one of the two with one click at the top of the report pages; reports and downloads follow that choice.
const BASES = ['LAST', 'PCLOSE'];
const basisOf = b => (String(b || '').toUpperCase() === 'PCLOSE' ? 'PCLOSE' : 'LAST');
const BASIS_LABEL = { LAST: 'Last column of the uploaded Excel', PCLOSE: 'P Close / Previous Close column of the uploaded Excel' };

// Reads everything a price book needs (one database round trip per table, run side by side when q is the pool's query).
// Kept apart from buildBook so ONE read serves both bases (the cache in service.js / valuation.js builds the two books from the same read).
async function loadPriceData(q) {
  const companiesQ = (async () => {
    try { return { co: (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, RTRIM(Isin) AS Isin, PreviousClose, PreviousCloseAt, ListingStatus, LastPrice, LastPriceAt, DelistedOn, AddedOn FROM dbo.ShareCompany')).recordset, pcAt: true }; }   // after sql 40 (ISIN + Previous Close)
    catch (e0) {
      try { return { co: (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, RTRIM(Isin) AS Isin, PreviousClose, ListingStatus, LastPrice, LastPriceAt, DelistedOn, AddedOn FROM dbo.ShareCompany')).recordset, pcAt: false }; }
      catch (e1) {
        try { return { co: (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, ListingStatus, LastPrice, LastPriceAt, DelistedOn, AddedOn FROM dbo.ShareCompany')).recordset, pcAt: false }; }
        catch (e) { return { co: (await q('SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name FROM dbo.ShareCompany')).recordset.map(c => ({ ...c, ListingStatus: 'LISTED' })), pcAt: false }; }   // before script 20
      }
    }
  });
  const pxQ = () => q(`SELECT RTRIM(V.ShareCo) AS ShareCo, V.SharMktVal, V.Effdate FROM (SELECT ShareCo, SharMktVal, Effdate, ROW_NUMBER() OVER (PARTITION BY ShareCo ORDER BY Effdate DESC) AS rn
    FROM dbo.ShareMarketValue WHERE SrNo = 0 AND ShareUnit = 0 AND Effdate <= GETDATE()) V WHERE V.rn = 1`).then(r => r.recordset);
  const alQ = () => q('SELECT RTRIM(AliasName) AS AliasName, RTRIM(CompanyName) AS CompanyName FROM dbo.ShareCompanyAlias').then(r => r.recordset, () => []);   // before script 20: none
  // ONLY THE LATEST UPLOADED EXCEL counts (PRICE_ONLY_LATEST_UPLOAD=false switches this off)
  const latestQ = () => (String(process.env.PRICE_ONLY_LATEST_UPLOAD || 'true').toLowerCase() === 'false' ? Promise.resolve(null)
    : q(`SELECT TOP 1 UploadId, UploadedAt AS t FROM dbo.ShareUploadBatch WHERE Status = 'ACTIVE' ORDER BY UploadedAt DESC, UploadId DESC`).then(r => (r.recordset[0] && r.recordset[0].t ? { ms: new Date(r.recordset[0].t).getTime(), id: r.recordset[0].UploadId } : null), () => null));
  // the P Close column of the LATEST ACTIVE upload exactly as it was uploaded (so a deleted upload never leaves its P Close behind); empty -> ShareCompany.PreviousClose is used
  const pcQ = latest => (!latest || latest.id == null ? Promise.resolve([])
    : q(`SELECT RTRIM(Symbol) AS Symbol, RTRIM(Isin) AS Isin, PrevClose FROM dbo.ShareMarketData WHERE UploadId = @u AND RowKind = 'PRIMARY' AND PrevClose > 0`, { u: latest.id }).then(r => r.recordset.filter(x => x.PrevClose != null), () => []));
  // the pool's query can run these side by side; a transaction's q must run one statement at a time
  const parallel = q.parallel === true || q === safeRequire('./db', 'query');
  let c, px, al, latest, pcRows;
  if (parallel) { [c, px, al, latest] = await Promise.all([companiesQ(), pxQ(), alQ(), latestQ()]); pcRows = await pcQ(latest); }
  else { c = await companiesQ(); px = await pxQ(); al = await alQ(); latest = await latestQ(); pcRows = await pcQ(latest); }
  await isinFallback(q, c.co);
  return { co: c.co, pcAt: c.pcAt, px, al, latestMs: latest ? latest.ms : null, pcRows };
}
function safeRequire(mod, name) { try { return require(mod)[name]; } catch (e) { return undefined; } }

// basis: 'LAST' (default) or 'PCLOSE' - see BASES above
function buildBook(data, basis = 'LAST') {
  basis = basisOf(basis);
  const { co, px, al, latestMs, pcAt } = data, pcRows = data.pcRows || [];
  const pcIsin = new Map(), pcSym = new Map();   // P Close of the latest upload by ISIN and by symbol
  for (const r of pcRows) { if (r.Isin) pcIsin.set(String(r.Isin).trim().toUpperCase(), Number(r.PrevClose)); if (r.Symbol) pcSym.set(key(r.Symbol), Number(r.PrevClose)); }
  const freshAt = t => !!t && (latestMs == null || new Date(t).getTime() >= latestMs - 120000);
  const fresh = p => !!p && freshAt(p.Effdate);
  const pxBy = new Map(px.map(p => [key(p.ShareCo), p]));
  const byName = new Map(), byNorm = new Map(), byIsin = new Map(), bySymbol = new Map(), aliasBy = new Map(al.map(a => [key(a.AliasName), key(a.CompanyName)]));
  for (const c of co) {
    const p = pxBy.get(key(c.Name)), listed = String(c.ListingStatus || 'LISTED').toUpperCase() !== 'DELISTED';
    let pc, pcWhen, pcFresh;
    if (pcRows.length) {   // the stored rows of the latest upload: exactly its P Close column
      const v = (c.Isin && pcIsin.get(String(c.Isin).trim().toUpperCase())) || pcSym.get(key(c.Symbol)) || null;
      pc = v > 0 ? v : null; pcWhen = latestMs != null ? new Date(latestMs) : (c.PreviousCloseAt || null); pcFresh = pc != null;
    } else {               // fallback: ShareCompany.PreviousClose (its date is PreviousCloseAt, sql 40; without that column the date of the Last price of the same upload stands in)
      pc = c.PreviousClose != null && Number(c.PreviousClose) > 0 ? Number(c.PreviousClose) : null;
      pcWhen = pcAt ? c.PreviousCloseAt : (p ? p.Effdate : null); pcFresh = pc != null && freshAt(pcWhen);
    }
    let price = null, priceAt = null, notInLatest = false;
    if (basis === 'PCLOSE') { if (listed && pcFresh) { price = pc; priceAt = pcWhen; } notInLatest = listed && pc != null && !pcFresh; }
    else { if (listed && fresh(p)) { price = Number(p.SharMktVal); priceAt = p.Effdate; } notInLatest = listed && !!p && !fresh(p); }
    const rec = { Symbol: c.Symbol, Name: c.Name, Isin: c.Isin ? String(c.Isin).trim().toUpperCase() : null, PreviousClose: pc, PreviousCloseAt: pcWhen || null, Listed: listed, Price: price, PriceAt: priceAt, NotInLatestFile: notInLatest,
      LastPx: listed && fresh(p) ? Number(p.SharMktVal) : null, Basis: basis,
      LastPrice: c.LastPrice != null ? Number(c.LastPrice) : (p ? Number(p.SharMktVal) : null), LastPriceAt: c.LastPriceAt || (p ? p.Effdate : null), DelistedOn: c.DelistedOn || null, AddedOn: c.AddedOn || null };
    const k = key(c.Name), old = byName.get(k); if (!old || (!old.Listed && rec.Listed)) byName.set(k, rec);
    if (rec.Isin) { const o = byIsin.get(rec.Isin); if (!o || (!o.Listed && rec.Listed)) byIsin.set(rec.Isin, rec); }
    { const sk = key(c.Symbol), o = bySymbol.get(sk); if (!o || (!o.Listed && rec.Listed)) bySymbol.set(sk, rec); }
    const n = norm(c.Name); byNorm.set(n, byNorm.has(n) && byNorm.get(n).Name !== rec.Name ? null : rec);   // null = ambiguous
  }
  const resolve = held => {
    const k = key(held); let c = byName.get(k), via = 'name';
    if (!c) { const a = aliasBy.get(k); if (a && byName.get(a)) { c = byName.get(a); via = 'alias'; } }
    if (!c) { const i = byIsin.get(k); if (i) { c = i; via = 'isin'; } }                // the ISIN of a company typed instead of its name
    if (!c) { const y = bySymbol.get(k); if (y) { c = y; via = 'symbol'; } }            // or its symbol
    if (!c) { const n = byNorm.get(norm(held)); if (n) { c = n; via = 'similar'; } }
    return c ? { company: c, via } : null;
  };
  const findIsin = isin => byIsin.get(key(isin)) || null;
  // the fields every line needs
  const attach = line => {
    const r = resolve(line.ShareCo);
    if (!r) return { ...line, Price: null, PriceEff: null, Delisted: false, Unmatched: true, LastPrice: null, LastPriceAt: null, CompanyName: null, MatchedVia: null, Isin: null, CoSymbol: null, PriceBasis: basis };
    const c = r.company;
    return { ...line, Price: c.Listed ? c.Price : null, PriceEff: c.Listed ? c.PriceAt : null, Delisted: !c.Listed, Unmatched: false, LastPrice: c.LastPrice, LastPriceAt: c.LastPriceAt, DelistedOn: c.DelistedOn, CompanyName: c.Name, MatchedVia: r.via, Isin: c.Isin, CoSymbol: c.Symbol, PriceBasis: basis };
  };
  const listed = () => [...byName.values()].filter(c => c.Listed).sort((a, b) => a.Name.localeCompare(b.Name));
  return { attach, resolve, findIsin, listed, companies: [...byName.values()], normKey: norm, basis };
}
// one read + one book (used inside a transaction, e.g. by the upload itself)
async function loadPriceBook(q, basis = 'LAST') { return buildBook(await loadPriceData(q), basis); }
module.exports = { loadPriceBook, loadPriceData, buildBook, basisOf, BASES, BASIS_LABEL, norm, key };
