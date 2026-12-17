// Reads the Excel file of the portals: .xlsx (or .csv with the same columns).
// THE ONLY FILE FORMAT (from 3 Dec 2026, e.g. SHARE02122026.xlsx): sheets "NSE" and "BSE" (any sheet name is accepted), header row
//     Symbol | Name | ISIN | P Close | NF | > | %Chng | %Yr Chng | Open | High | Low | Volume | Time          ("NF" exists on the BSE sheet only and is not stored)
//   - ISIN is the key of a share; Symbol + Name + ISIN is the primary key of the permanent table dbo.ShareExcelFeed (sql\44_share_excel_feed.sql).
//   - There is no "Last" column: P Close is the PREVIOUS close, so the price of the day is  Last = P Close x (1 + %Chng / 100), rounded to the paisa.
//   - One price per ISIN: a share that is on both sheets takes the NSE sheet (FEED_PRICE_SHEETS=NSE,BSE); the same share on the BSE sheet is stored for display.
//   - The old 500-list format (sheets "NIFTY 500" / "BSE 500", a "Last" column, index rows) is NOT accepted any more: such a file is refused with a clear message.
const ExcelJS = require('exceljs');

const norm = h => String(h == null ? '' : h).toLowerCase().replace(/[\s.]/g, '');
// feed sheets: normalised header -> field.  "NF" and any other column are ignored.
const FEED_FIELD = { symbol: 'symbol', name: 'name', isin: 'isin', pclose: 'pClose', '>': 'dir', '%chng': 'pctChng', '%yrchng': 'pctYr', open: 'openPx', high: 'highPx', low: 'lowPx', volume: 'volume', time: 'quoteTime' };
const FEED_NUMERIC = new Set(['pClose', 'pctChng', 'pctYr', 'openPx', 'highPx', 'lowPx', 'volume']);
const sheetKey = n => String(n || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const cleanIsin = v => { const t = String(v == null ? '' : v).trim().toUpperCase(); return ISIN_RE.test(t) ? t : null; };
const NA = /^#(N\/A|VALUE!|REF!|DIV\/0!|NAME\?|NUM!|NULL!)/i;

// ExcelJS cell value -> plain JS value (formula cells give their saved result; error cells give null)
function plain(v) {
  if (v == null) return null;
  if (v instanceof Date || typeof v === 'number' || typeof v === 'boolean') return v;
  if (typeof v === 'string') return v.trim() === '' || NA.test(v.trim()) ? null : v.trim();
  if (typeof v === 'object') {
    if ('error' in v) return null;
    if ('result' in v) return plain(v.result);
    if ('richText' in v) return plain(v.richText.map(t => t.text).join(''));
    if ('text' in v) return plain(v.text);
    if ('hyperlink' in v) return plain(v.hyperlink);
  }
  return null;
}
const toNum = v => {
  if (v == null || v instanceof Date || typeof v === 'boolean') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s%]/g, ''));
  return Number.isFinite(n) && Math.abs(n) < 1e17 ? n : null;
};
// the Time column of a feed sheet as HH:MM:SS: Excel keeps a time as a fraction of a day (0.3989 = 09:34:28); a time-formatted cell arrives as a Date; text is kept if it looks like a time
function clockText(v) {
  const p = n => String(n).padStart(2, '0');
  if (v instanceof Date) return isNaN(v) ? null : v.toISOString().slice(11, 19);
  let n = typeof v === 'number' ? v : (/^\s*\d*\.\d+\s*$/.test(String(v == null ? '' : v)) ? Number(v) : null);
  if (n != null) { if (!(n >= 0)) return null; n = n % 1; const sec = Math.round(n * 86400) % 86400; return `${p(Math.floor(sec / 3600))}:${p(Math.floor(sec / 60) % 60)}:${p(sec % 60)}`; }
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(String(v == null ? '' : v).trim());
  return m ? `${p(m[1])}:${m[2]}:${m[3] || '00'}` : null;
}

// grid: array of rows, each an array of plain values (null = empty). Returns { feed[], feedSkipped[], info }.
// A header row has Symbol, ISIN and P Close.  A sheet with a "Last" column and no P Close is the OLD 500-list format: it is recognised only to refuse it with a clear message.
function scanGrid(name, grid) {
  let hdr = null, old = false;
  for (let r = 0; r < Math.min(15, grid.length) && !hdr; r++) {
    const m = new Map(); (grid[r] || []).forEach((v, c) => { if (v != null) m.set(c, String(v)); });
    const keys = new Set([...m.values()].map(norm));
    if (keys.has('symbol') && keys.has('isin') && keys.has('pclose')) hdr = { row: r, cols: m };
    else if (keys.has('symbol') && keys.has('last')) old = true;
  }
  if (!hdr) return { rows: [], feed: [], feedSkipped: [], info: { name, used: false, old, reason: old ? 'old 500-list format (a \"Last\" column)' : 'no header row with Symbol, ISIN and P Close' } };
  return scanFeed(name, grid, hdr);
}
// feed sheet: one record per Symbol + Name + ISIN. A row without a name or without a valid ISIN cannot be a key: it is skipped and reported (never silently).
function scanFeed(name, grid, hdr) {
  const byKey = new Map(), skipped = []; let dups = 0;
  for (let r = hdr.row + 1; r < grid.length; r++) {
    const row = grid[r] || [], rec = { sheet: name, rowNo: r + 1 };
    for (const [c, header] of hdr.cols) {
      const v = row[c] === undefined ? null : row[c], f = FEED_FIELD[norm(header)];
      if (!f) continue;
      rec[f] = FEED_NUMERIC.has(f) ? toNum(v) : f === 'quoteTime' ? clockText(v) : (v == null ? null : String(v).trim());
    }
    if (!rec.symbol && !rec.name && !rec.isin) continue;                        // an empty line
    const isin = cleanIsin(rec.isin), sym = rec.symbol ? rec.symbol.slice(0, 30) : null, nm = rec.name ? rec.name.slice(0, 200) : null;
    if (!sym || !nm || !isin) { skipped.push({ sheet: name, row: r + 1, symbol: sym, reason: !sym ? 'no Symbol' : !nm ? 'no Name' : 'ISIN missing or not valid' }); continue; }
    rec.symbol = sym; rec.name = nm; rec.isin = isin; rec.dir = rec.dir ? String(rec.dir).slice(0, 2) : null;
    const k = `${sym}|${nm}|${isin}`.toUpperCase();
    if (byKey.has(k)) dups++;
    byKey.set(k, rec);                                                           // the later row of the same key wins (the database compares case-insensitively)
  }
  const feed = [...byKey.values()];
  return { rows: [], feed, feedSkipped: skipped, info: { name, used: false, feed: true, headerRow: hdr.row + 1, rows: feed.length, skipped: skipped.length, duplicates: dups } };
}

// Which sheets are read: all of them by default; FEED_SHEETS=NSE would restrict it to the NSE sheet (the other sheets are then ignored completely).
// 05-12-2026: ALL sheets of the file are read by default (NSE, BSE, any other sheet with the header row). To read only some sheets set FEED_SHEETS=NSE (or NSE,BSE ...) in .env.
const ONLY_SHEETS = (() => { const raw = String(process.env.FEED_SHEETS || '').trim(); return !raw || /^(all|\*)$/i.test(raw) ? [] : raw.split(',').map(x => sheetKey(x)).filter(Boolean); })();
const FORMAT_HELP = 'Use the share file with the sheets NSE and BSE and the header row  Symbol, Name, ISIN, P Close, NF, >, %Chng, %Yr Chng, Open, High, Low, Volume, Time  (for example SHARE02122026.xlsx).';
function needFeedSheets(sheets) {
  if (sheets.some(s => s.feed)) return;
  const old = sheets.find(s => s.old);
  const e = new Error(old
    ? `This is the OLD 500-list Excel (sheet "${old.name}" has a "Last" column). That format is not used any more. ${FORMAT_HELP} Nothing was changed.`
    : `This Excel has no sheet with the header row Symbol, ISIN and P Close (it must be within the first 15 rows). ${FORMAT_HELP} Nothing was changed.`);
  e.userError = true; throw e;
}
async function readPriceWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch (e) { const err = new Error('This is not a valid .xlsx Excel file.'); err.userError = true; throw err; }
  const sheets = [], feed = [], feedSkipped = [];
  for (const ws of wb.worksheets) {
    const grid = [], cols = ws.columnCount || 0;
    for (let r = 1; r <= ws.rowCount; r++) { const row = ws.getRow(r), arr = new Array(cols); for (let c = 1; c <= cols; c++) arr[c - 1] = plain(row.getCell(c).value); grid.push(arr); }
    const s = scanGrid(ws.name, grid); sheets.push(s.info); feed.push(...s.feed); feedSkipped.push(...s.feedSkipped);
  }
  needFeedSheets(sheets);
  if (ONLY_SHEETS.length && !sheets.some(s => s.feed && ONLY_SHEETS.includes(sheetKey(s.name)))) { const e = new Error(`The file has no ${ONLY_SHEETS.join(' / ')} sheet. Only the NSE sheet is read; it must have the header row Symbol, Name, ISIN, P Close, >, %Chng ... ${FORMAT_HELP} Nothing was changed.`); e.userError = true; throw e; }
  for (let i = feed.length - 1; i >= 0; i--) if (ONLY_SHEETS.length && !ONLY_SHEETS.includes(sheetKey(feed[i].sheet))) feed.splice(i, 1);
  for (let i = feedSkipped.length - 1; i >= 0; i--) if (ONLY_SHEETS.length && !ONLY_SHEETS.includes(sheetKey(feedSkipped[i].sheet))) feedSkipped.splice(i, 1);
  for (const s of sheets) s.role = s.feed && (!ONLY_SHEETS.length || ONLY_SHEETS.includes(sheetKey(s.name))) ? 'FEED' : (s.feed ? 'IGNORED (not the NSE sheet)' : null);      // an empty sheet (Sheet3) or a sheet without the header row is ignored
  return { sheets, rows: [], hasIsin: true, fileType: 'XLSX', feed, feedSkipped };
}

// ---- FEED sheets -> prices.  A feed sheet has no "Last" column, only P Close (the PREVIOUS close) and %Chng (change since it), so the current price is
//      Last = P Close x (1 + %Chng / 100), rounded to the paisa.  %Chng is stored with 2 decimals, so Last is exact to about +/-0.005 % (checked on SHARE02122026.xlsx: every Last lies between Low and High).
//      One price per ISIN: the sheet that comes first in FEED_PRICE_SHEETS (default NSE, then BSE) wins; the same share on the other sheet is kept for display only.
//      mapCompany(rec) -> { Symbol, Name } of the company this ISIN already is in the company master (so the master's Symbol / Name are never overwritten by the feed's spelling), or null.
const FEED_PRICE_SHEETS = String(process.env.FEED_PRICE_SHEETS || 'NSE,BSE').split(',').map(sheetKey).filter(Boolean);
const round2 = v => Math.round(v * 100) / 100;
const feedLast = r => (r.pClose != null && r.pClose > 0 && r.pctChng != null && Math.abs(r.pctChng) < 100 ? round2(r.pClose * (1 + r.pctChng / 100)) : null);
function feedPriceRows(feed, mapCompany = () => null, order = FEED_PRICE_SHEETS) {
  const rank = r => { const i = order.indexOf(sheetKey(r.sheet)); return i < 0 ? order.length : i; };
  const byIsin = new Map();
  for (const r of feed) { if (!byIsin.has(r.isin)) byIsin.set(r.isin, []); byIsin.get(r.isin).push(r); }
  const rows = [], usedSymbols = new Set(); let derived = 0, display = 0;
  for (const list of byIsin.values()) {
    list.sort((a, b) => (feedLast(b) != null) - (feedLast(a) != null) || rank(a) - rank(b) || a.rowNo - b.rowNo);       // rows with a price first, then the preferred sheet
    list.forEach((r, i) => {
      const last = feedLast(r), co = i === 0 ? mapCompany(r) : null;
      let primary = i === 0;
      let symbol = r.symbol, name = r.name;
      if (primary && co) { symbol = co.Symbol; name = co.Name; }
      if (primary) { const k = String(symbol).toUpperCase(); if (usedSymbols.has(k)) primary = false; else usedSymbols.add(k); }   // two ISINs must not claim one company
      const kind = primary ? 'PRIMARY' : 'DISPLAY';
      if (primary && last != null) derived++; if (!primary) display++;
      rows.push({ sheet: r.sheet, rowNo: r.rowNo, symbol, excelName: name, isin: r.isin, last, netChg: last != null ? round2(last - r.pClose) : null, pctChng: r.pctChng, pctYr: r.pctYr, prevClose: r.pClose,
        openPx: r.openPx, highPx: r.highPx, lowPx: r.lowPx, volume: r.volume, quoteTime: r.quoteTime, role: kind === 'PRIMARY' ? 'PRIMARY' : 'DISPLAY', kind,
        extra: { feedSymbol: r.symbol, feedName: r.name, direction: r.dir || undefined, lastIs: last != null ? 'P Close x (1 + %Chng/100)' : undefined } });
    });
  }
  return { rows, derived, display };
}

// ---- CSV: delimiter is detected (comma, semicolon, tab, pipe); quotes and doubled quotes are understood; UTF-8 / UTF-16 BOM allowed ----
function csvText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString('utf16le');
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString('utf8');
  return buf.toString('utf8');
}
function parseCsv(text) {
  const first = text.split(/\r?\n/).slice(0, 10).join('\n'), counts = { ',': 0, ';': 0, '\t': 0, '|': 0 };
  for (const ch of first) if (ch in counts) counts[ch]++;
  const d = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const out = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === d) { row.push(cur); cur = ''; }
    else if (ch === '\n') { row.push(cur); out.push(row); row = []; cur = ''; }
    else if (ch !== '\r') cur += ch;
  }
  if (cur !== '' || row.length) { row.push(cur); out.push(row); }
  return out.map(r => r.map(v => { const t = String(v).trim(); return t === '' || NA.test(t) ? null : t; }));
}
function readPriceCsv(buffer) {
  const grid = parseCsv(csvText(buffer)), s = scanGrid('CSV', grid);
  needFeedSheets([s.info]);
  s.info.role = 'FEED';
  return { sheets: [s.info], rows: [], hasIsin: true, fileType: 'CSV', feed: s.feed, feedSkipped: s.feedSkipped };
}
// by content, not by the file name
async function readPriceFile(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b) return readPriceWorkbook(buffer);
  if (buffer.slice(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') { const e = new Error('Old .xls files are not supported. Save the file as .xlsx or .csv and upload again.'); e.userError = true; throw e; }
  return readPriceCsv(buffer);
}

// Rows (as made by feedPriceRows) -> those with a usable price (one per ISIN) and the rest.  PRIMARY rows count; DISPLAY rows (the same share on the second sheet) are
// stored and shown but never used for prices.
function pickPrices(rows) {
  const valid = new Map(), dups = [], noData = [], display = [], index = [];
  for (const r of rows) {
    if (r.kind === 'DISPLAY' || r.kind === 'OTHER') { display.push(r); continue; }
    if (r.kind === 'INDEX') { index.push(r); continue; }
    if (!(r.last != null && r.last > 0)) { noData.push(r); continue; }
    const k = (r.isin || r.symbol).toUpperCase();
    if (valid.has(k)) { dups.push({ symbol: r.symbol, sheet: r.sheet, kept: valid.get(k).sheet, differs: Math.abs(valid.get(k).last - r.last) > valid.get(k).last * 0.005 }); continue; }
    valid.set(k, r);
  }
  return { valid: [...valid.values()], dups, noData, display, index };
}
module.exports = { feedLast, feedPriceRows, readPriceWorkbook, readPriceFile, readPriceCsv, parseCsv, pickPrices, cleanIsin, scanGrid, clockText };
