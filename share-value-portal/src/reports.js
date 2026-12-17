// Excel and PDF reports. Pure functions: data in, file out. Dates arrive as ISO strings (wall-clock of the database server) or Date objects
// whose UTC parts are the wall-clock (what the SQL driver returns) and are printed literally.
const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');
const { inr } = require('./calc');

const pad = n => String(n).padStart(2, '0');
// the ">" column of the Excel: + up, - down, = unchanged (own column Direction after sql 46, else from the saved extra columns, else from the % change)
const dirOf = r => (r.Direction || (() => { try { return (JSON.parse(r.ExtraJson || '{}').direction) || null; } catch (e) { return null; } })() || (r.PctChng > 0 ? '+' : r.PctChng < 0 ? '-' : r.PctChng === 0 ? '=' : ''));
function wall(v, withTime = true) {
  if (v == null || v === '') return '';
  if (v instanceof Date) return isNaN(v) ? '' : `${pad(v.getUTCDate())}-${pad(v.getUTCMonth() + 1)}-${v.getUTCFullYear()}${withTime ? ` ${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}` : ''}`;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2}))?/.exec(String(v));
  return m ? `${m[3]}-${m[2]}-${m[1]}${withTime && m[4] ? ` ${m[4]}:${m[5]}:${m[6]}` : ''}` : String(v);
}
// which Excel column priced the shares of a report (Last or P Close / Previous Close)
const pxNote = (d, sep = '  |  ') => (d && d.priceBasis ? `${sep}Share prices: ${d.priceBasis}` : '');
const prdOf = a => String(a).slice(0, 8).trim();
const acOf = a => (String(a).length === 32 ? String(a).slice(19, 24) : String(a).trim());
const STATUS_LABEL = { OK: 'OK', ACTION: 'ACTION REQUIRED', NOSANCTION: 'NO SANCTION', NOPRICE: 'NO PRICE' };
const LINE_LABEL = { OK: 'OK', ACTION: 'Below limit', NOPRICE: 'No price', DELISTED: 'Delisted' };
const COLORS = { navy: 'C97A2B', teal: 'F6C28B', ink: '2B2118', grey: '6B5B4F', line: 'F2DEC9', band: 'FFF8F0', okBg: 'DDF3E4', okTx: '14532D', actBg: 'FDE2E0', actTx: '9B1C13', warnBg: 'FFF1D6', warnTx: '7A4B00', naBg: 'EFE8E2', naTx: '4A3F36' };
const BANK = 'SAMPLE CO-OPERATIVE BANK';
const statusColors = s => (s === 'OK' ? [COLORS.okBg, COLORS.okTx] : s === 'ACTION' ? [COLORS.actBg, COLORS.actTx] : (s === 'NOSANCTION' || s === 'DELISTED') ? [COLORS.warnBg, COLORS.warnTx] : [COLORS.naBg, COLORS.naTx]);
const INR_FMT = '[>=10000000]##\\,##\\,##\\,##0.00;[>=100000]##\\,##\\,##0.00;##,##0.00';
const PCT_FMT = '0.00"%"';

/* =============================== EXCEL =============================== */
function styleHeader(row) {
  row.height = 30;
  row.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COLORS.navy } };
    c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true }; c.border = { bottom: { style: 'medium', color: { argb: 'FF' + COLORS.teal } } }; });
}
function title(ws, text, sub, cols) {
  ws.mergeCells(1, 1, 1, cols); ws.getCell(1, 1).value = text; ws.getCell(1, 1).font = { bold: true, size: 16, color: { argb: 'FFFFFFFF' } };
  ws.getCell(1, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COLORS.navy } }; ws.getCell(1, 1).alignment = { vertical: 'middle', indent: 1 }; ws.getRow(1).height = 32;
  ws.mergeCells(2, 1, 2, cols); ws.getCell(2, 1).value = sub; ws.getCell(2, 1).font = { size: 10, italic: true, color: { argb: 'FF' + COLORS.grey } }; ws.getCell(2, 1).alignment = { indent: 1 };
}
// cols: [{h, w, k (key or fn), fmt, status}] ; rows: objects. Returns ws.
function table(ws, startRow, cols, rows, opts = {}) {
  const hr = ws.getRow(startRow); cols.forEach((c, i) => { hr.getCell(i + 1).value = c.h; ws.getColumn(i + 1).width = Math.max(ws.getColumn(i + 1).width || 0, c.w || 14); });
  styleHeader(hr);
  rows.forEach((r, ri) => {
    const row = ws.getRow(startRow + 1 + ri);
    cols.forEach((c, i) => {
      const cell = row.getCell(i + 1), v = typeof c.k === 'function' ? c.k(r) : r[c.k];
      cell.value = v == null || v === '' ? null : v;
      if (c.fmt) cell.numFmt = c.fmt;
      cell.alignment = { vertical: 'middle', horizontal: c.fmt ? 'right' : (c.center ? 'center' : 'left'), wrapText: !!c.wrap };
      cell.border = { bottom: { style: 'thin', color: { argb: 'FF' + COLORS.line } } };
      if (ri % 2) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + COLORS.band } };
      if (c.status) { const [bg, tx] = statusColors(r[c.status] || v); const key = r[c.status] || v; cell.value = STATUS_LABEL[key] || LINE_LABEL[key] || key; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + bg } }; cell.font = { bold: true, color: { argb: 'FF' + tx }, size: 10 }; cell.alignment = { horizontal: 'center', vertical: 'middle' }; }
    });
  });
  if (opts.filter && rows.length) ws.autoFilter = { from: { row: startRow, column: 1 }, to: { row: startRow + rows.length, column: cols.length } };
  if (opts.freeze) ws.views = [{ state: 'frozen', ySplit: startRow, xSplit: opts.freezeCols || 0 }];
  return ws;
}
function kv(ws, startRow, pairs) {
  pairs.forEach(([k, v, fmt], i) => {
    const r = ws.getRow(startRow + i); r.getCell(1).value = k; r.getCell(1).font = { bold: true, color: { argb: 'FF' + COLORS.grey } }; r.getCell(2).value = v; if (fmt) r.getCell(2).numFmt = fmt;
    r.getCell(2).alignment = { horizontal: 'left', wrapText: true, vertical: 'top' };
    for (const c of [1, 2]) r.getCell(c).border = { bottom: { style: 'hair', color: { argb: 'FF' + COLORS.line } } };
  });
}
const BASIS = { S: 'on Sanction', O: 'on Outstanding' };
const lineCols = [
  { h: 'Sr', w: 6, k: 'SrNo', center: true }, { h: 'Share Company', w: 40, k: 'ShareCo' }, { h: 'Share Units', w: 12, k: 'ShareUnit', fmt: '#,##0' },
  { h: 'Entry Rate / Share (Rs)', w: 16, k: 'ShareAmt', fmt: INR_FMT }, { h: 'Entry Value (Rs)', w: 18, k: 'TotShareAmt', fmt: INR_FMT },
  { h: 'Latest Price (Rs)', w: 16, k: l => (l.Delisted ? l.LastPrice : l.Price), fmt: INR_FMT }, { h: 'Price As Of', w: 18, k: l => wall(l.Delisted ? l.LastPriceAt : l.PriceEff) }, { h: 'Market Value (Rs)', w: 18, k: 'MarketValue', fmt: INR_FMT },
  { h: 'Delisted: Last Recorded Value (not counted) (Rs)', w: 22, k: 'LastRecordedValue', fmt: INR_FMT },
  { h: 'Sanction Attributed (Rs)', w: 18, k: 'AllocSanc', fmt: INR_FMT }, { h: 'LTV % (on Sanction)', w: 12, k: 'LtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Sanction)', w: 12, k: 'MarginPct', fmt: PCT_FMT },
  { h: 'Outstanding Attributed (Rs)', w: 18, k: 'AllocOs', fmt: INR_FMT }, { h: 'LTV % (on Outstanding)', w: 12, k: 'OsLtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Outstanding)', w: 12, k: 'OsMarginPct', fmt: PCT_FMT },
  { h: 'Exposure Attributed (Rs)', w: 18, k: 'AllocExp', fmt: INR_FMT }, { h: 'LTV % (on Exposure)', w: 12, k: 'ExpLtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Exposure)', w: 12, k: 'ExpMarginPct', fmt: PCT_FMT },
  { h: 'Line Status', w: 14, k: 'LineStatus', status: 'LineStatus' }, { h: 'Authorization', w: 22, k: l => (Number(l.Status) === 1 ? 'Authorized' : 'NOT AUTHORISED - conflict') }, { h: 'Entry Date', w: 12, k: l => wall(l.Sancdt, false) }];
const accCols = [
  { h: 'Br', w: 6, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: a => prdOf(a.AcNo), center: true }, { h: 'Ac No', w: 10, k: a => acOf(a.AcNo), center: true }, { h: 'Customer', w: 34, k: 'CustName' },
  { h: 'Sanctioned (Rs)', w: 18, k: 'sanction', fmt: INR_FMT }, { h: 'Outstanding Balance (Rs)', w: 20, k: 'outstanding', fmt: INR_FMT }, { h: 'Balance As Of', w: 13, k: a => wall(a.osDate, false) }, { h: 'Share Value (Rs)', w: 18, k: 'shareValue', fmt: INR_FMT }, { h: 'Share Value as % of Sanction', w: 14, k: 'coverSancPct', fmt: PCT_FMT }, { h: 'Share Value as % of Outstanding', w: 14, k: 'coverOsPct', fmt: PCT_FMT },
  { h: 'Delisted Value - last recorded (not counted) (Rs)', w: 22, k: 'delistedValue', fmt: INR_FMT },
  { h: 'LTV % (on Sanction)', w: 12, k: 'ltvPct', fmt: PCT_FMT }, { h: 'Margin % (on Sanction)', w: 12, k: 'marginPct', fmt: PCT_FMT }, { h: 'LTV % (on Outstanding)', w: 12, k: 'osLtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Outstanding)', w: 12, k: 'osMarginPct', fmt: PCT_FMT },
  { h: 'Outstanding Exposure - higher of Sanction / Outstanding (Rs)', w: 22, k: 'exposure', fmt: INR_FMT }, { h: 'Exposure Is', w: 14, k: a => (a.exposureBasis === 'O' ? 'Outstanding' : a.exposureBasis === 'S' ? 'Sanction' : ''), center: true },
  { h: 'LTV % (on Exposure)', w: 12, k: 'expLtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Exposure)', w: 12, k: 'expMarginPct', fmt: PCT_FMT },
  { h: 'Entries NOT AUTHORISED', w: 14, k: a => a.unauthCount || 0, center: true },
  { h: 'Extra Security Needed - on Sanction (Rs)', w: 20, k: 'shortfall', fmt: INR_FMT }, { h: 'Extra Security Needed - on Outstanding (Rs)', w: 20, k: 'osShortfall', fmt: INR_FMT },
  { h: 'Shares Priced', w: 12, k: a => `${a.linesPriced} / ${a.linesTotal}`, center: true }, { h: 'Status', w: 18, k: 'status', status: 'status' }, { h: 'Verification', w: 22, k: a => (a.conflict ? 'CONFLICT - not verified' : 'Verified') },
  { h: 'Action / Remark', w: 90, k: a => (a.conflict ? a.conflictText + ' ' : '') + (a.exposureText ? a.exposureText + ' ' : '') + a.actionText, wrap: true }];
const histCols = [
  { h: 'Upload #', w: 9, k: 'UploadId', center: true }, { h: 'Upload Date & Time', w: 20, k: h => wall(h.UploadedAt) }, { h: 'Uploaded By', w: 22, k: 'UploadedByName' },
  { h: 'Sanctioned (Rs)', w: 18, k: 'SancAmt', fmt: INR_FMT }, { h: 'Outstanding (Rs)', w: 18, k: 'OutstandingAmt', fmt: INR_FMT }, { h: 'Share Value (Rs)', w: 18, k: 'ShareValue', fmt: INR_FMT },
  { h: 'LTV % (on Sanction)', w: 12, k: 'LtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Sanction)', w: 12, k: 'MarginPct', fmt: PCT_FMT }, { h: 'LTV % (on Outstanding)', w: 12, k: 'OsLtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Outstanding)', w: 12, k: 'OsMarginPct', fmt: PCT_FMT },
  { h: 'Exposure (Rs)', w: 18, k: h => (h.ExposureAmt != null ? h.ExposureAmt : (h.SancAmt == null && h.OutstandingAmt == null ? null : Math.max(h.SancAmt || 0, h.OutstandingAmt || 0))), fmt: INR_FMT },
  { h: 'LTV % (on Exposure)', w: 12, k: h => (h.ExpLtvPct != null ? h.ExpLtvPct : (h.ShareValue > 0 ? Math.round(Math.max(h.SancAmt || 0, h.OutstandingAmt || 0) / h.ShareValue * 1e6) / 1e4 : null)), fmt: PCT_FMT },
  { h: 'Margin % (on Exposure)', w: 12, k: h => (h.ExpMarginPct != null ? h.ExpMarginPct : (h.ShareValue > 0 ? Math.round((100 - Math.max(h.SancAmt || 0, h.OutstandingAmt || 0) / h.ShareValue * 100) * 1e4) / 1e4 : null)), fmt: PCT_FMT },
  { h: 'Status', w: 18, k: 'Status', status: 'Status' }, { h: 'Action / Remark', w: 90, k: 'ActionText', wrap: true }];
const ACTION_LABEL = { ADDED: 'Added', EDITED: 'Edited', REVALUED: 'New valuation', AUTHORIZED: 'Authorized', DELETED: 'Deleted entry', CLAIMED: 'Taken for authorization', RELEASED: 'Released', MIGRATED: 'Existing entry' };
const histRow = h => ({ ...h });
const unauthCols = withAcct => [
  ...(withAcct ? [{ h: 'Br', w: 6, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: u => prdOf(u.AcNo), center: true }, { h: 'Ac No', w: 10, k: u => acOf(u.AcNo), center: true }, { h: 'Customer', w: 32, k: 'CustName' }] : []),
  { h: 'Sr', w: 6, k: 'SrNo', center: true }, { h: 'Share Company', w: 40, k: 'ShareCo' }, { h: 'Share Units', w: 12, k: 'ShareUnit', fmt: '#,##0' }, { h: 'Entry Rate / Share (Rs)', w: 16, k: 'ShareAmt', fmt: INR_FMT }, { h: 'Entry Value (Rs)', w: 18, k: 'TotShareAmt', fmt: INR_FMT },
  { h: 'Entered By (maker)', w: 26, k: 'MakerName' }, { h: 'Entry Date', w: 12, k: u => wall(u.Sancdt, false) }, { h: 'Conflict', w: 70, k: () => 'Entry still NOT AUTHORISED - the actual report cannot be verified until a checker authorises it', wrap: true }];
const allUnauth = accounts => accounts.flatMap(a => (a.unauthorised || []).map(u => ({ ...u, BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName })));
const entryCols = (withAcct) => [
  ...(withAcct ? [{ h: 'Br', w: 6, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: h => prdOf(h.AcNo), center: true }, { h: 'Ac No', w: 10, k: h => acOf(h.AcNo), center: true }, { h: 'Customer', w: 30, k: 'CustName' }] : []),
  { h: 'Date & Time', w: 20, k: h => wall(h.ActionAt) }, { h: 'Changed By', w: 28, k: h => h.ActionByName || h.ActionBy }, { h: 'User Code', w: 12, k: 'ActionBy', center: true }, { h: 'Action', w: 22, k: h => ACTION_LABEL[h.Action] || h.Action },
  { h: 'Sr', w: 6, k: 'SrNo', center: true }, { h: 'Share Company', w: 38, k: 'ShareCo' }, { h: 'Share Units', w: 12, k: 'ShareUnit', fmt: '#,##0' }, { h: 'Price / Share (Rs)', w: 16, k: 'PricePerShare', fmt: INR_FMT }, { h: 'Total (Rs)', w: 18, k: h => (h.TotShareAmt != null ? h.TotShareAmt : (h.ShareUnit != null && h.PricePerShare != null ? Math.round(h.ShareUnit * h.PricePerShare * 1e4) / 1e4 : null)), fmt: INR_FMT },
  { h: 'Previous Share Co', w: 30, k: h => (h.OldShareCo && h.OldShareCo !== h.ShareCo ? h.OldShareCo : '') }, { h: 'Previous Units', w: 12, k: 'OldShareUnit', fmt: '#,##0' }, { h: 'Previous Price / Share (Rs)', w: 18, k: 'OldPricePerShare', fmt: INR_FMT }, { h: 'Remarks', w: 40, k: 'Remarks' }];

async function accountXlsx(d) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Share Value & Margin Portal'; wb.created = new Date();
  const a = d.account, ev = d.eval, sub = `Generated ${d.generatedAt} by ${d.user}  |  Prices of upload #${d.priceInfo.uploadId || '-'} (${d.priceInfo.uploadedAt || 'none'})${pxNote(d)}  |  Margin limit ${d.limit}%  |  Action basis: ${d.basis}`;
  let ws = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  title(ws, `Share Security Report - Br ${a.br} / Prd ${a.prd} / Ac ${a.ac}`, sub, 6); ws.getColumn(1).width = 34; ws.getColumn(2).width = 70;
  const pairs = [['Customer', a.custName || '(not found in core banking)'], ['Branch Code', a.br], ['Product Code', a.prd], ['Account No', a.ac],
    ['Sanctioned Amount (Rs)', ev.sanction, INR_FMT], ['Sanction Source', ev.sancSource === 'CORE' ? 'Core banking limit (CoreSanction)' : ev.sancSource === 'SECMAST' ? 'Security Master (no core limit found)' : 'Not found'],
    ['Outstanding Balance (Rs)', ev.outstanding, INR_FMT], ['Outstanding Balance As Of', wall(ev.osDate, false) || 'not available'],
    ['Outstanding Exposure (Rs) - higher of Sanction and Outstanding', ev.exposure, INR_FMT], ['Exposure is', ev.exposureBasis === 'O' ? 'the Outstanding balance' : ev.exposureBasis === 'S' ? 'the Sanctioned amount' : 'not available'],
    ['LTV % (on Exposure)', ev.expLtvPct, PCT_FMT], ['Margin % (on Exposure)', ev.expMarginPct, PCT_FMT],
    ['VERIFICATION', ev.conflict ? ev.conflictText : 'All share entries of this account are authorised.'],
    ['Total Share Value (Rs) - listed shares only', ev.shareValue, INR_FMT], ['Share Value as % of Sanctioned', ev.coverSancPct, PCT_FMT], ['Share Value as % of Outstanding', ev.coverOsPct, PCT_FMT],
    ['Delisted shares: last recorded value (Rs) - NOT counted', ev.delistedValue, INR_FMT], ['Delisted share lines', ev.delistedLines],
    ['LTV % (on Sanction)', ev.ltvPct, PCT_FMT], ['Margin % (on Sanction)', ev.marginPct, PCT_FMT], ['LTV % (on Outstanding)', ev.osLtvPct, PCT_FMT], ['Margin % (on Outstanding)', ev.osMarginPct, PCT_FMT], ['Minimum Margin %', d.limit, PCT_FMT],
    ['Shares priced', `${ev.linesPriced} of ${ev.linesTotal}`], ['STATUS', STATUS_LABEL[ev.status]], ['Action / Remark', ev.actionText]];
  kv(ws, 4, pairs);
  const rowOf = label => 4 + pairs.findIndex(x => x[0] === label), stRow = rowOf('STATUS'), vrRow = rowOf('VERIFICATION');
  ws.getRow(vrRow).height = ev.conflict ? 48 : 18; { const vc = ws.getCell(vrRow, 2), [vb, vt] = statusColors(ev.conflict ? 'ACTION' : 'OK'); vc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + vb } }; vc.font = { bold: true, color: { argb: 'FF' + vt } }; }
  const sc = ws.getCell(stRow, 2), [bg, tx] = statusColors(ev.status); sc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + bg } }; sc.font = { bold: true, color: { argb: 'FF' + tx } };
  ws.getRow(stRow + 1).height = 64;
  ws = wb.addWorksheet('Share Lines'); title(ws, 'Share lines with latest price, LTV % and Margin % (on sanction and on outstanding)', sub, lineCols.length); table(ws, 4, lineCols, ev.lines, { filter: true, freeze: true, freezeCols: 2 });
  ws = wb.addWorksheet('Unauthorised Entries'); title(ws, ev.conflict ? 'CONFLICT - share entries still NOT AUTHORISED: the actual report cannot be verified until a checker authorises them' : 'Unauthorised entries - none: every share entry of this account is authorised', sub, unauthCols(false).length); table(ws, 4, unauthCols(false), ev.unauthorised || [], { filter: true, freeze: true });
  ws = wb.addWorksheet('Entry History'); title(ws, 'Entry history - every change to the share entries, latest first (who, when, which share, units, price)', sub, 14); table(ws, 4, entryCols(false), d.entryHistory.map(histRow), { filter: true, freeze: true });
  ws = wb.addWorksheet('Account History'); title(ws, 'Account history - one row per price upload', sub, histCols.length); table(ws, 4, histCols, d.history, { filter: true, freeze: true });
  const hl = [{ h: 'Upload #', w: 9, k: 'UploadId', center: true }, { h: 'Upload Date & Time', w: 20, k: h => wall(h.UploadedAt) }, { h: 'Sr', w: 6, k: 'SrNo', center: true }, { h: 'Share Company', w: 40, k: 'ShareCo' }, { h: 'Share Units', w: 12, k: 'ShareUnit', fmt: '#,##0' }, { h: 'Entry Rate / Share (Rs)', w: 16, k: 'EntryRate', fmt: INR_FMT },
    { h: 'Price Used (Rs)', w: 16, k: 'PriceUsed', fmt: INR_FMT }, { h: 'Price Effdate', w: 18, k: l => wall(l.PriceEffdate) }, { h: 'Market Value (Rs)', w: 18, k: 'MarketValue', fmt: INR_FMT }, { h: 'LTV % (on Sanction)', w: 12, k: 'LtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Sanction)', w: 12, k: 'MarginPct', fmt: PCT_FMT },
    { h: 'LTV % (on Outstanding)', w: 12, k: 'OsLtvPct', fmt: PCT_FMT }, { h: 'Margin % (on Outstanding)', w: 12, k: 'OsMarginPct', fmt: PCT_FMT }, { h: 'Line Status', w: 14, k: 'LineStatus', status: 'LineStatus' }];
  ws = wb.addWorksheet('Line History'); title(ws, 'Share-line values at every upload (audit trail)', sub, hl.length); table(ws, 4, hl, d.historyLines, { filter: true, freeze: true });
  return wb.xlsx.writeBuffer();
}

async function allXlsx(d) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Share Value & Margin Portal'; wb.created = new Date();
  const sub = `Generated ${d.generatedAt} by ${d.user}  |  Scope: ${d.scope}  |  Prices of upload #${d.priceInfo.uploadId || '-'} (${d.priceInfo.uploadedAt || 'none'})${pxNote(d)}  |  Margin limit ${d.limit}%  |  Action basis: ${d.basis}`;
  const count = s => d.accounts.filter(a => a.status === s).length, sum = k => d.accounts.reduce((s, a) => s + (a[k] || 0), 0);
  let ws = wb.addWorksheet('Summary', { views: [{ showGridLines: false }] });
  title(ws, 'All Accounts - Share Value, LTV & Margin Report', sub, 6); ws.getColumn(1).width = 38; ws.getColumn(2).width = 24;
  kv(ws, 4, [['Accounts with share security', d.accounts.length], ['Margin OK', count('OK')], ['ACTION REQUIRED (margin below limit)', count('ACTION')], ['No sanction / outstanding found', count('NOSANCTION')], ['No price available', count('NOPRICE')],
    ['Total sanctioned (Rs)', sum('sanction'), INR_FMT], ['Total outstanding balance (Rs)', sum('outstanding'), INR_FMT], ['Total share value (Rs) - listed shares only', sum('shareValue'), INR_FMT], ['Share value as % of total sanctioned', d.totals.coverSancPct, PCT_FMT], ['Share value as % of total outstanding', d.totals.coverOsPct, PCT_FMT],
    ['Overall LTV % (on sanction) / Margin %', d.totals.ltvPct == null ? 'n/a' : `${d.totals.ltvPct.toFixed(2)}% / ${d.totals.marginPct.toFixed(2)}%`], ['Overall LTV % (on outstanding) / Margin %', d.totals.osLtvPct == null ? 'n/a' : `${d.totals.osLtvPct.toFixed(2)}% / ${d.totals.osMarginPct.toFixed(2)}%`],
    ['Outstanding exposure - total of the higher of sanction / outstanding (Rs)', d.totals.exposure, INR_FMT], ['Overall LTV % (on exposure) / Margin %', d.totals.expLtvPct == null ? 'n/a' : `${d.totals.expLtvPct.toFixed(2)}% / ${d.totals.expMarginPct.toFixed(2)}%`],
    ['Accounts with UNAUTHORISED entries (conflict - not verified)', d.totals.unverifiedAccounts], ['Unauthorised share entries', d.totals.unauthLines],
    ['Delisted shares: last recorded value (Rs) - NOT counted', d.totals.delistedValue, INR_FMT], ['Accounts holding delisted shares', d.totals.delistedAccounts], ['Minimum margin %', d.limit, PCT_FMT]]);
  ws = wb.addWorksheet('Accounts'); title(ws, 'Every account - latest LTV and Margin on sanction and on outstanding', sub, accCols.length); table(ws, 4, accCols, d.accounts, { filter: true, freeze: true, freezeCols: 4 });
  const act = d.accounts.filter(a => a.status === 'ACTION').sort((x, y) => Math.min(x.marginPct ?? 1e9, x.osMarginPct ?? 1e9) - Math.min(y.marginPct ?? 1e9, y.osMarginPct ?? 1e9));
  ws = wb.addWorksheet('Action Required'); title(ws, 'Accounts below the minimum margin (lowest first)', sub, accCols.length); table(ws, 4, accCols, act, { filter: true, freeze: true, freezeCols: 4 });
  const al = [{ h: 'Br', w: 6, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: l => prdOf(l.AcNo), center: true }, { h: 'Ac No', w: 10, k: l => acOf(l.AcNo), center: true }, { h: 'Customer', w: 30, k: 'CustName' }, ...lineCols];
  ws = wb.addWorksheet('Share Lines'); title(ws, 'Every share line with latest price, LTV % and Margin %', sub, al.length);
  table(ws, 4, al, d.accounts.flatMap(a => a.lines.map(l => ({ ...l, BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName }))), { filter: true, freeze: true, freezeCols: 4 });
  const dl = [{ h: 'Br', w: 6, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: l => prdOf(l.AcNo), center: true }, { h: 'Ac No', w: 10, k: l => acOf(l.AcNo), center: true }, { h: 'Customer', w: 30, k: 'CustName' }, { h: 'Sr', w: 6, k: 'SrNo', center: true }, { h: 'Share Company (delisted)', w: 40, k: 'ShareCo' },
    { h: 'Share Units', w: 12, k: 'ShareUnit', fmt: '#,##0' }, { h: 'Last Recorded Price (Rs)', w: 18, k: 'LastPrice', fmt: INR_FMT }, { h: 'Last Recorded As Of', w: 18, k: l => wall(l.LastPriceAt) }, { h: 'Last Recorded Value (Rs) - not counted', w: 22, k: 'LastRecordedValue', fmt: INR_FMT }, { h: 'Delisted On', w: 18, k: l => wall(l.DelistedOn) }];
  ws = wb.addWorksheet('Delisted Shares'); title(ws, 'Delisted shares - last recorded value, NOT counted in any calculation (a checker decides what to do)', sub, dl.length);
  table(ws, 4, dl, d.accounts.flatMap(a => a.lines.filter(l => l.Delisted).map(l => ({ ...l, BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName }))), { filter: true, freeze: true, freezeCols: 4 });
  ws = wb.addWorksheet('Unauthorised Entries'); title(ws, 'CONFLICT - share entries still NOT AUTHORISED, account by account (those accounts cannot be verified until a checker authorises them)', sub, unauthCols(true).length); table(ws, 4, unauthCols(true), allUnauth(d.accounts), { filter: true, freeze: true, freezeCols: 4 });
  ws = wb.addWorksheet('Entry History'); title(ws, 'Entry history - every change to every share entry, latest first (who, when, which share, units, price)', sub, 18); table(ws, 4, entryCols(true), d.entryHistory.map(histRow), { filter: true, freeze: true, freezeCols: 4 });
  const ah = [{ h: 'Br', w: 6, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: h => prdOf(h.AcNo), center: true }, { h: 'Ac No', w: 10, k: h => acOf(h.AcNo), center: true }, { h: 'Customer', w: 30, k: 'CustName' }, ...histCols];
  ws = wb.addWorksheet('Account History'); title(ws, 'Account history - every account at every price upload (filter by Br / Prd / Ac No)', sub, ah.length); table(ws, 4, ah, d.history, { filter: true, freeze: true, freezeCols: 4 });
  return wb.xlsx.writeBuffer();
}

async function marketXlsx(d) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Market Data');
  title(ws, `Market data - upload #${d.upload.UploadId}`, `Uploaded (date & time) ${wall(d.upload.UploadedAt)} by ${d.upload.UploadedByName} | file ${d.upload.FileName} | generated ${d.generatedAt}`, 14);
  const n = (h, k, w = 13) => ({ h, k, w, fmt: '#,##0.00##' });
  const cols = [{ h: 'Symbol', w: 16, k: 'Symbol' }, { h: 'ISIN', w: 15, k: 'Isin' }, { h: 'Uploaded (Date & Time)', w: 20, k: r => wall(r.UploadedAt) }, { h: 'Direction (>)', w: 11, k: r => dirOf(r) }, { h: 'Company (linked)', w: 38, k: r => (r.ShareCo || '').trim() || 'NOT IN ShareCompany' }, n('Last', 'LastPx'), n('Net Chg', 'NetChg'), n('% Chng', 'PctChng'), n('% 7d', 'Pct7d'), n('% 30d', 'Pct30d'), n('% Yr', 'PctYr'), n('30d Close', 'Cls30d'),
    n('P Close', 'PrevClose'), n('Open', 'OpenPx'), n('High', 'HighPx'), n('Low', 'LowPx'), n('Volume', 'Volume', 16), n('Mkt Cap', 'MktCap', 16), { h: 'Cap Type', w: 12, k: 'CapType' }, n('52w Hi', 'Hi52'), { h: '52w Hi Date', w: 13, k: r => wall(r.Hi52Date, false) },
    n('52w Lo', 'Lo52'), { h: '52w Lo Date', w: 13, k: r => wall(r.Lo52Date, false) }, n('Delivery %', 'DelivPct'), n('1m Delivery %', 'Deliv1mPct'), { h: 'Quote Time', w: 12, k: 'QuoteTime' }, { h: 'Sheet', w: 10, k: 'SheetName' }, { h: 'Other columns', w: 30, k: 'ExtraJson' }];
  table(ws, 4, cols, d.rows, { filter: true, freeze: true, freezeCols: 2 });
  return wb.xlsx.writeBuffer();
}

/* =============================== PDF =============================== */
const hex = c => '#' + c;
function newDoc(landscape = true) {
  const doc = new PDFDocument({ size: 'A4', layout: landscape ? 'landscape' : 'portrait', margins: { top: 36, bottom: 40, left: 30, right: 30 }, bufferPages: true, info: { Title: 'Share Value & Margin Report', Author: 'Share Value & Margin Portal' } });
  return doc;
}
const rs = v => (v == null ? '-' : inr(v));
// single-line text that never wraps: cut to the width with an ellipsis (pdfkit's own ellipsis option still wraps long words)
function fit(doc, str, x, y, w, align = 'left') {
  let t = String(str == null ? '' : str);
  if (doc.widthOfString(t) > w) { while (t.length > 1 && doc.widthOfString(t + '...') > w) t = t.slice(0, -1); t += '...'; }
  doc.text(t, x, y, { width: w + 4, align, lineBreak: false });
}
const al = a => (a === 'r' ? 'right' : a === 'c' ? 'center' : 'left');
function banner(doc, text, sub) {
  const W = doc.page.width;
  doc.save().rect(0, 0, W, 74).fill(hex(COLORS.navy)).rect(0, 74, W, 3).fill(hex(COLORS.teal)).restore();
  doc.fillColor('#FFE3CC').font('Helvetica-Bold').fontSize(7.5); fit(doc, BANK, 30, 10, W - 60);
  doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(18); fit(doc, text, 30, 22, W - 60);
  doc.font('Helvetica').fontSize(8.5).fillColor('#FFE3CC'); fit(doc, sub, 30, 50, W - 60);
  doc.fillColor(hex(COLORS.ink)); doc.y = 90;
}
function kpis(doc, items) {
  const W = doc.page.width - 60, gap = 10, w = (W - gap * (items.length - 1)) / items.length, y = doc.y, h = 52;
  items.forEach((it, i) => {
    const x = 30 + i * (w + gap), [bg, tx] = it.tone ? statusColors(it.tone) : ['FFF4EA', COLORS.navy];
    doc.save().roundedRect(x, y, w, h, 6).fill(hex(bg)).restore();
    doc.fillColor(hex(COLORS.grey)).font('Helvetica').fontSize(7.5); fit(doc, it.label.toUpperCase(), x + 8, y + 8, w - 16);
    doc.fillColor(hex(tx)).font('Helvetica-Bold').fontSize(it.small ? 11 : 15); fit(doc, it.value, x + 8, y + 22, w - 16);
  });
  doc.y = y + h + 12; doc.fillColor(hex(COLORS.ink));
}
function alertBox(doc, text, status) {
  const [bg, tx] = statusColors(status), W = doc.page.width - 60;
  doc.font('Helvetica-Bold').fontSize(10); const h = doc.heightOfString(text, { width: W - 28 }) + 18, y = doc.y;
  doc.save().roundedRect(30, y, W, h, 6).fill(hex(bg)).rect(30, y, 5, h).fill(hex(tx)).restore();
  doc.fillColor(hex(tx)).text(text, 46, y + 9, { width: W - 28 }); doc.y = y + h + 12; doc.fillColor(hex(COLORS.ink));
}
function pill(doc, text, status, x, y, w) {
  const [bg, tx] = statusColors(status);
  doc.save().roundedRect(x, y + 2, w, 13, 6.5).fill(hex(bg)).restore();
  doc.fillColor(hex(tx)).font('Helvetica-Bold').fontSize(7); fit(doc, text, x + 2, y + 5.2, w - 4, 'center'); doc.fillColor(hex(COLORS.ink));
}
// cols: [{h, w (relative), a ('l'|'r'|'c'), v: row=>text, pill: row=>status}]
function pdfTable(doc, cols, rows, o = {}) {
  const total = cols.reduce((s, c) => s + c.w, 0), W = doc.page.width - 60, rh = o.rowH || 17, bottom = doc.page.height - 44;
  const xs = []; let acc = 30; for (const c of cols) { xs.push(acc); acc += c.w / total * W; }
  const wd = c => c.w / total * W;
  const head = () => {
    const y = doc.y; doc.save().rect(30, y, W, 20).fill(hex(COLORS.navy)).restore();
    cols.forEach((c, i) => { doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(7.5); fit(doc, c.h, xs[i] + 3, y + 6, wd(c) - 6, al(c.a)); });
    doc.y = y + 20; doc.fillColor(hex(COLORS.ink));
  };
  head();
  rows.forEach((r, ri) => {
    if (r.__group) { // group header row (account block)
      if (doc.y + rh * 2 > bottom) { doc.addPage(); head(); }
      const y = doc.y; doc.save().rect(30, y, W, rh + 2).fill(hex('E3EDF4')).restore();
      cols.forEach((c, i) => { const t = c.g ? c.g(r) : ''; if (c.gpill && t) pill(doc, STATUS_LABEL[t] || t, t, xs[i] + 3, y, wd(c) - 6);
        else { let span = wd(c) - 6; for (let j = i + 1; j < cols.length && !(cols[j].g && cols[j].g(r)) && t; j++) span += wd(cols[j]); doc.fillColor(hex(COLORS.navy)).font('Helvetica-Bold').fontSize(7.5); fit(doc, t || '', xs[i] + 3, y + 5, span, span > wd(c) ? 'left' : al(c.a)); } });
      doc.y = y + rh + 2; return;
    }
    if (r.__note) { doc.font('Helvetica-Oblique').fontSize(7.5); const h = doc.heightOfString(r.__note, { width: W - 20 }) + 6; if (doc.y + h > bottom) { doc.addPage(); head(); }
      const y = doc.y; doc.save().rect(30, y, W, h).fill(hex(r.__tone ? statusColors(r.__tone)[0] : 'FFFFFF')).restore(); doc.fillColor(hex(r.__tone ? statusColors(r.__tone)[1] : COLORS.grey)).text(r.__note, 40, y + 3, { width: W - 20 }); doc.y = y + h; doc.fillColor(hex(COLORS.ink)); return; }
    if (doc.y + rh > bottom) { doc.addPage(); head(); }
    const y = doc.y; if (ri % 2 === 0) doc.save().rect(30, y, W, rh).fill(hex(COLORS.band)).restore();
    cols.forEach((c, i) => {
      if (c.pill) { const s = c.pill(r); if (s) pill(doc, c.pillText ? c.pillText(r) : (LINE_LABEL[s] || STATUS_LABEL[s] || s), s, xs[i] + 3, y, wd(c) - 6); return; }
      doc.fillColor(hex(c.tone && c.tone(r) ? statusColors(c.tone(r))[1] : COLORS.ink)).font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(7.8); fit(doc, c.v(r), xs[i] + 3, y + 4.5, wd(c) - 6, al(c.a));
    });
    doc.save().moveTo(30, y + rh).lineTo(30 + W, y + rh).lineWidth(0.4).strokeColor(hex(COLORS.line)).stroke().restore(); doc.y = y + rh;
  });
  doc.fillColor(hex(COLORS.ink));
}
function footers(doc, label) {
  const n = doc.bufferedPageRange().count;
  for (let i = 0; i < n; i++) {
    doc.switchToPage(i); const m = doc.page.margins.bottom; doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7.5).fillColor(hex(COLORS.grey)); fit(doc, label, 30, doc.page.height - 26, doc.page.width - 160); fit(doc, `Page ${i + 1} of ${n}`, doc.page.width - 130, doc.page.height - 26, 100, 'right');
    doc.page.margins.bottom = m;
  }
}
function marginBar(doc, pct, limit) { // visual gauge 0..100 with the limit marked
  const x = 30, y = doc.y, w = doc.page.width - 60, h = 14, p = Math.max(0, Math.min(100, pct == null ? 0 : pct)), ok = pct != null && pct >= limit;
  doc.save().roundedRect(x, y, w, h, 7).fill('#E8ECF0').restore();
  if (pct != null) doc.save().roundedRect(x, y, Math.max(h, w * p / 100), h, 7).fill(hex(ok ? '2E9E5B' : 'D64533')).restore();
  const lx = x + w * limit / 100; doc.save().moveTo(lx, y - 4).lineTo(lx, y + h + 4).lineWidth(1.4).strokeColor(hex(COLORS.navy)).stroke().restore();
  doc.font('Helvetica').fontSize(7.5).fillColor(hex(COLORS.grey)); fit(doc, `Margin ${pct == null ? 'n/a' : pct.toFixed(2) + '%'}   |   minimum ${limit}% (marker)`, x, y + h + 6, w);
  doc.y = y + h + 22; doc.fillColor(hex(COLORS.ink));
}

function pdfBuffer(build) {
  return new Promise((resolve, reject) => { const doc = newDoc(), bufs = []; doc.on('data', b => bufs.push(b)); doc.on('end', () => resolve(Buffer.concat(bufs))); doc.on('error', reject); try { build(doc); doc.end(); } catch (e) { reject(e); } });
}
const pc = v => (v == null ? '-' : Number(v).toFixed(2));
const lineRowCols = [
  { h: 'Sr', w: 3, a: 'c', v: l => l.SrNo }, { h: 'Share Company', w: 17, v: l => (l.ShareCo || '').trim() + (l.Unauthorised ? ' [NOT AUTHORISED]' : ''), tone: l => (l.Unauthorised ? 'ACTION' : null) }, { h: 'Units', w: 5, a: 'r', v: l => Number(l.ShareUnit).toLocaleString('en-IN') },
  { h: 'Entry Rate', w: 7, a: 'r', v: l => rs(l.ShareAmt) }, { h: 'Latest Price', w: 7, a: 'r', v: l => rs(l.Delisted ? l.LastPrice : l.Price) }, { h: 'Price As Of', w: 7, a: 'c', v: l => wall(l.Delisted ? l.LastPriceAt : l.PriceEff, false) }, { h: 'Market Value', w: 9, a: 'r', v: l => (l.Delisted ? 'last ' + rs(l.LastRecordedValue) : rs(l.MarketValue)) },
  { h: 'LTV% Sanc.', w: 6.5, a: 'r', v: l => pc(l.LtvPct) }, { h: 'Mgn% Sanc.', w: 7, a: 'r', v: l => pc(l.MarginPct), tone: l => (l.MarginPct != null && l.MarginPct < 50 ? 'ACTION' : null) },
  { h: 'LTV% O/S', w: 6, a: 'r', v: l => pc(l.OsLtvPct) }, { h: 'Mgn% O/S', w: 6.5, a: 'r', v: l => pc(l.OsMarginPct), tone: l => (l.OsMarginPct != null && l.OsMarginPct < 50 ? 'ACTION' : null) }, { h: 'Line Status', w: 8, a: 'c', pill: l => l.LineStatus }];
const entryPdfCols = withAcct => [
  ...(withAcct ? [{ h: 'Br/Prd/Ac', w: 9, v: h => `${h.BrCode}/${prdOf(h.AcNo)}/${acOf(h.AcNo)}` }] : []),
  { h: 'Date & Time', w: 11, v: h => wall(h.ActionAt) }, { h: 'Changed By', w: 15, v: h => h.ActionByName || h.ActionBy }, { h: 'Action', w: 10, v: h => ACTION_LABEL[h.Action] || h.Action }, { h: 'Sr', w: 3, a: 'c', v: h => h.SrNo }, { h: 'Share Company', w: 19, v: h => h.ShareCo },
  { h: 'Units', w: 5, a: 'r', v: h => (h.ShareUnit == null ? '' : Number(h.ShareUnit).toLocaleString('en-IN')) }, { h: 'Price / Share', w: 8, a: 'r', v: h => rs(h.PricePerShare) }, { h: 'Total', w: 9, a: 'r', v: h => rs(h.TotShareAmt != null ? h.TotShareAmt : (h.ShareUnit != null && h.PricePerShare != null ? h.ShareUnit * h.PricePerShare : null)) },
  { h: 'Previous (units x price)', w: 12, a: 'c', v: h => (h.OldShareUnit != null || h.OldPricePerShare != null ? `${h.OldShareUnit ?? '-'} x ${rs(h.OldPricePerShare)}` : '') }];
const kpiBasis = (ev, d) => [{ label: 'Sanctioned amount', value: 'Rs ' + rs(ev.sanction) }, { label: 'Outstanding balance', value: 'Rs ' + rs(ev.outstanding) }, { label: 'Total share value', value: 'Rs ' + rs(ev.shareValue) },
  { label: 'LTV / Margin: Sanction', value: ev.ltvPct == null ? 'n/a' : `${pc(ev.ltvPct)}% / ${pc(ev.marginPct)}%`, tone: ev.marginPct != null && ev.marginPct < d.limit ? 'ACTION' : (ev.marginPct == null ? null : 'OK'), small: true },
  { label: 'LTV / Margin: O/S', value: ev.osLtvPct == null ? 'n/a' : `${pc(ev.osLtvPct)}% / ${pc(ev.osMarginPct)}%`, tone: ev.osMarginPct != null && ev.osMarginPct < d.limit ? 'ACTION' : (ev.osMarginPct == null ? null : 'OK'), small: true }, { label: `Exposure (higher: ${ev.exposureBasis === 'O' ? 'O/S' : 'Sanc.'}) - LTV / Margin`, value: ev.exposure == null ? 'n/a' : `Rs ${rs(ev.exposure)}  ${pc(ev.expLtvPct)}% / ${pc(ev.expMarginPct)}%`, tone: ev.expMarginPct != null && ev.expMarginPct < d.limit ? 'ACTION' : (ev.expMarginPct == null ? null : 'OK'), small: true },
  { label: 'Status', value: STATUS_LABEL[ev.status], tone: ev.status, small: true }];

function accountPdf(d) {
  return pdfBuffer(doc => {
    const a = d.account, ev = d.eval;
    banner(doc, 'Share Security - LTV & Margin Report', `Br ${a.br}  |  Prd ${a.prd}  |  Ac ${a.ac}  |  ${a.custName || 'Customer not found in core banking'}  |  Generated ${d.generatedAt} by ${d.user}${pxNote(d)}`);
    if (ev.conflict) alertBox(doc, ev.conflictText, 'ACTION');
    kpis(doc, kpiBasis(ev, d));
    if (ev.exposureText) { doc.font('Helvetica').fontSize(8.5).fillColor(hex(COLORS.grey)).text(ev.exposureText, 30, doc.y, { width: doc.page.width - 60 }); doc.moveDown(0.4); }
    doc.font('Helvetica-Bold').fontSize(8).fillColor(hex(COLORS.grey)).text('Margin on sanction', 30, doc.y - 4); doc.moveDown(0.2); marginBar(doc, ev.marginPct, d.limit); doc.moveDown(0.5);
    if (ev.osMarginPct != null) { doc.font('Helvetica-Bold').fontSize(8).fillColor(hex(COLORS.grey)).text('Margin on outstanding balance', 30, doc.y - 8); doc.moveDown(0.2); marginBar(doc, ev.osMarginPct, d.limit); }
    alertBox(doc, ev.actionText, ev.status);
    doc.font('Helvetica').fontSize(8.5).fillColor(hex(COLORS.grey)).text(`Share value is ${ev.coverSancPct == null ? 'n/a' : ev.coverSancPct.toFixed(2) + '%'} of the sanctioned amount and ${ev.coverOsPct == null ? 'n/a' : ev.coverOsPct.toFixed(2) + '%'} of the outstanding balance.${ev.delistedLines ? ' Delisted shares (last recorded value Rs ' + rs(ev.delistedValue) + ') are shown but not counted.' : ''}`, 30, doc.y, { width: doc.page.width - 60 }); doc.moveDown(0.6);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(hex(COLORS.navy)).text('Share lines', 30, doc.y); doc.moveDown(0.3);
    pdfTable(doc, lineRowCols, ev.lines);
    doc.moveDown(0.4).font('Helvetica').fontSize(7.5).fillColor(hex(COLORS.grey)).text(`Prices: upload #${d.priceInfo.uploadId || '-'} of ${d.priceInfo.uploadedAt || '-'}${pxNote(d, '; ')}. Sanction source: ${ev.sancSource === 'CORE' ? 'core banking limit' : ev.sancSource === 'SECMAST' ? 'Security Master' : 'none'}. Outstanding balance as of ${wall(ev.osDate, false) || 'n/a'}. LTV = amount / share value; Margin = 100 - LTV, worked out on the sanctioned amount (Sanc.) and on the outstanding balance (O/S). Each amount is attributed to the lines pro rata to their entry value.`, 30, doc.y, { width: doc.page.width - 60 });
    if (ev.conflict) {
      doc.addPage(); banner(doc, 'Conflict - entries not authorised', `Br ${a.br}  |  Prd ${a.prd}  |  Ac ${a.ac}  |  the actual report cannot be verified until a checker authorises these entries`);
      pdfTable(doc, [{ h: 'Sr', w: 4, a: 'c', v: u => u.SrNo }, { h: 'Share Company', w: 26, v: u => u.ShareCo }, { h: 'Units', w: 7, a: 'r', v: u => Number(u.ShareUnit).toLocaleString('en-IN') }, { h: 'Entry Rate', w: 10, a: 'r', v: u => rs(u.ShareAmt) }, { h: 'Entry Value', w: 12, a: 'r', v: u => rs(u.TotShareAmt) }, { h: 'Entered by (maker)', w: 20, v: u => u.MakerName }, { h: 'Entry date', w: 10, v: u => wall(u.Sancdt, false) }, { h: 'Status', w: 14, a: 'c', pill: () => 'ACTION', pillText: () => 'NOT AUTHORISED' }], ev.unauthorised);
    }
    doc.addPage(); banner(doc, 'Entry history', `Br ${a.br}  |  Prd ${a.prd}  |  Ac ${a.ac}  |  every change to the share entries, latest first`);
    if (d.entryHistory.length) pdfTable(doc, entryPdfCols(false), d.entryHistory); else doc.font('Helvetica').fontSize(9).fillColor(hex(COLORS.grey)).text('No entry history is recorded for this account.');
    doc.addPage(); banner(doc, 'Account history', `Br ${a.br}  |  Prd ${a.prd}  |  Ac ${a.ac}  |  every price upload, newest first`);
    pdfTable(doc, [{ h: 'Upload', w: 5, a: 'c', v: h => '#' + h.UploadId }, { h: 'Date & Time', w: 11, v: h => wall(h.UploadedAt) }, { h: 'By', w: 12, v: h => h.UploadedByName }, { h: 'Sanctioned', w: 9, a: 'r', v: h => rs(h.SancAmt) }, { h: 'Outstanding', w: 9, a: 'r', v: h => rs(h.OutstandingAmt) }, { h: 'Share Value', w: 9, a: 'r', v: h => rs(h.ShareValue) },
      { h: 'LTV% Sanc.', w: 6, a: 'r', v: h => pc(h.LtvPct) }, { h: 'Mgn% Sanc.', w: 6, a: 'r', v: h => pc(h.MarginPct), tone: h => (h.MarginPct != null && h.MarginPct < d.limit ? 'ACTION' : null) }, { h: 'LTV% O/S', w: 6, a: 'r', v: h => pc(h.OsLtvPct) }, { h: 'Mgn% O/S', w: 6, a: 'r', v: h => pc(h.OsMarginPct), tone: h => (h.OsMarginPct != null && h.OsMarginPct < d.limit ? 'ACTION' : null) },
      { h: 'Status', w: 10, a: 'c', pill: h => h.Status, pillText: h => STATUS_LABEL[h.Status] }, { h: 'Remark', w: 26, v: h => h.ActionText }], d.history);
    footers(doc, `Br ${a.br} / Prd ${a.prd} / Ac ${a.ac} - Share Value & Margin Portal - confidential`);
  });
}

function allPdf(d) {
  return pdfBuffer(doc => {
    const count = s => d.accounts.filter(a => a.status === s).length, sum = k => d.accounts.reduce((s, a) => s + (a[k] || 0), 0);
    const worst = a => Math.min(a.marginPct ?? 1e9, a.osMarginPct ?? 1e9), act = d.accounts.filter(a => a.status === 'ACTION').sort((x, y) => worst(x) - worst(y));
    banner(doc, 'All Accounts - Share Value, LTV & Margin Report', `Scope: ${d.scope}  |  Generated ${d.generatedAt} by ${d.user}  |  Prices of upload #${d.priceInfo.uploadId || '-'} (${d.priceInfo.uploadedAt || 'none'})${pxNote(d)}  |  Minimum margin ${d.limit}%`);
    kpis(doc, [{ label: 'Accounts', value: String(d.accounts.length) }, { label: 'Margin OK', value: String(count('OK')), tone: 'OK' }, { label: 'Action required', value: String(count('ACTION')), tone: count('ACTION') ? 'ACTION' : 'OK' },
      { label: 'Total sanctioned', value: 'Rs ' + rs(sum('sanction')), small: true }, { label: 'Total outstanding', value: 'Rs ' + rs(sum('outstanding')), small: true }, { label: 'Total share value', value: 'Rs ' + rs(sum('shareValue')), small: true }, { label: 'Not verified (unauthorised entries)', value: `${d.totals.unverifiedAccounts} acct / ${d.totals.unauthLines} entr.`, tone: d.totals.unverifiedAccounts ? 'ACTION' : 'OK', small: true }, { label: 'Delisted (last value, not counted)', value: 'Rs ' + rs(d.totals.delistedValue), small: true }]);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(hex(COLORS.navy)).text(`Accounts needing action (${act.length}) - lowest margin first`, 30, doc.y); doc.moveDown(0.3);
    if (act.length) pdfTable(doc, [{ h: 'Br', w: 3, a: 'c', v: a => a.BrCode }, { h: 'Prd', w: 4, a: 'c', v: a => prdOf(a.AcNo) }, { h: 'Ac No', w: 5, a: 'c', v: a => acOf(a.AcNo) }, { h: 'Customer', w: 15, v: a => a.CustName }, { h: 'Sanctioned', w: 8, a: 'r', v: a => rs(a.sanction) }, { h: 'Outstanding', w: 8, a: 'r', v: a => rs(a.outstanding) },
      { h: 'Share Value', w: 8, a: 'r', v: a => rs(a.shareValue) }, { h: 'Mgn% Sanc.', w: 5.5, a: 'r', v: a => pc(a.marginPct), tone: a => (a.marginPct != null && a.marginPct < d.limit ? 'ACTION' : null) }, { h: 'Mgn% O/S', w: 5.5, a: 'r', v: a => pc(a.osMarginPct), tone: a => (a.osMarginPct != null && a.osMarginPct < d.limit ? 'ACTION' : null) }, { h: 'Action', w: 38, v: a => a.actionText }], act);
    else doc.font('Helvetica').fontSize(9).fillColor(hex(COLORS.okTx)).text('No account is below the minimum margin.');
    doc.addPage(); banner(doc, 'Account-wise detail', 'Each account with its share lines, latest price, LTV % and Margin % on sanction (Sanc.) and on outstanding balance (O/S)');
    const rows = [];
    for (const a of d.accounts) { rows.push({ __group: true, a }); for (const l of a.lines) rows.push(l); if (a.conflict) rows.push({ __note: a.conflictText, __tone: 'ACTION' }); if (a.status !== 'OK') rows.push({ __note: a.actionText, __tone: a.status }); }
    const cols = lineRowCols.map(c => ({ ...c }));
    const G = [a => `${a.BrCode}/${prdOf(a.AcNo)}/${acOf(a.AcNo)}`, a => a.CustName, a => 'Sanc ' + rs(a.sanction), null, a => 'O/S ' + rs(a.outstanding), null, a => 'Value ' + rs(a.shareValue), a => pc(a.ltvPct), a => pc(a.marginPct), a => pc(a.osLtvPct), a => pc(a.osMarginPct), a => a.status];
    cols.forEach((c, i) => { if (G[i]) c.g = r => G[i](r.a); });
    cols[0].a = 'l'; cols[0].w = 8; cols[0].h = 'Acct / Sr'; cols[11].gpill = true; cols[11].w = 10;
    pdfTable(doc, cols, rows);
    const un = allUnauth(d.accounts);
    if (un.length) {
      doc.addPage(); banner(doc, 'Conflict - entries not authorised', `${un.length} share entr${un.length > 1 ? 'ies' : 'y'} of ${d.totals.unverifiedAccounts} account(s) are still NOT AUTHORISED - those accounts cannot be verified until a checker authorises them`);
      pdfTable(doc, [{ h: 'Br/Prd/Ac', w: 9, v: u => `${u.BrCode}/${prdOf(u.AcNo)}/${acOf(u.AcNo)}` }, { h: 'Customer', w: 18, v: u => u.CustName }, { h: 'Sr', w: 3, a: 'c', v: u => u.SrNo }, { h: 'Share Company', w: 20, v: u => u.ShareCo }, { h: 'Units', w: 6, a: 'r', v: u => Number(u.ShareUnit).toLocaleString('en-IN') }, { h: 'Entry Value', w: 10, a: 'r', v: u => rs(u.TotShareAmt) }, { h: 'Entered by (maker)', w: 15, v: u => u.MakerName }, { h: 'Entry date', w: 8, v: u => wall(u.Sancdt, false) }, { h: 'Status', w: 11, a: 'c', pill: () => 'ACTION', pillText: () => 'NOT AUTHORISED' }], un);
    }
    const eh = d.entryHistory.slice(0, 4000);
    doc.addPage(); banner(doc, 'Entry history', `Every change to the share entries, latest first${d.entryHistory.length > eh.length ? ` (latest ${eh.length} of ${d.entryHistory.length}; the Excel report has all)` : ''}`);
    if (eh.length) pdfTable(doc, entryPdfCols(true), eh); else doc.font('Helvetica').fontSize(9).fillColor(hex(COLORS.grey)).text('No entry history is recorded.');
    footers(doc, 'All accounts - Share Value & Margin Portal - confidential');
  });
}

/* =============================== LTV SUMMARY (11-12-2026) ===============================
   Only: Br, Prd Cd, Ac No, Sanctioned amount, latest Outstanding (CoreBalance.Balance4), total share market value, LTV % and Margin % on sanction and on outstanding.
   d: { title, rows: [ltvRow], totals (or null for one account), generatedAt, user, scope, priceInfo, priceBasisLabel, limit } */
const ltvXlsxCols = limit => [
  { h: 'Br Code', w: 9, k: 'BrCode', center: true }, { h: 'Prd Cd', w: 9, k: 'PrdCd', center: true }, { h: 'Ac No', w: 10, k: 'AcNoShort', center: true },
  { h: 'Sanctioned Amount (Rs)', w: 20, k: 'SancAmt', fmt: INR_FMT }, { h: 'Latest Outstanding (Rs) - CoreBalance Balance4', w: 22, k: 'Outstanding', fmt: INR_FMT },
  { h: 'Total Share Market Value (Rs)', w: 22, k: 'ShareValue', fmt: INR_FMT },
  { h: 'LTV % on Sanction', w: 13, k: 'LtvSancPct', fmt: PCT_FMT }, { h: 'Margin % on Sanction', w: 13, k: 'MarginSancPct', fmt: PCT_FMT },
  { h: 'LTV % on Outstanding', w: 13, k: 'LtvOsPct', fmt: PCT_FMT }, { h: 'Margin % on Outstanding', w: 13, k: 'MarginOsPct', fmt: PCT_FMT }];
async function ltvXlsx(d) {
  const wb = new ExcelJS.Workbook(); wb.creator = 'Share Value & Margin Portal'; wb.created = new Date();
  const cols = ltvXlsxCols(d.limit), ws = wb.addWorksheet(d.totals ? 'All Accounts' : 'Account', { views: [{ showGridLines: false }] });
  const sub = `Generated ${d.generatedAt} by ${d.user}  |  ${d.totals ? 'Scope: ' + d.scope + '  |  ' : ''}Prices of upload #${d.priceInfo.uploadId || '-'} (${d.priceInfo.uploadedAt || 'none'})  |  Share prices: ${d.priceBasisLabel}  |  Minimum margin ${d.limit}%`;
  title(ws, d.title, sub, cols.length);
  table(ws, 4, cols, d.rows, { filter: !!d.totals, freeze: true, freezeCols: 3 });
  // margin below the minimum in red
  d.rows.forEach((r, i) => { for (const [k, c] of [['MarginSancPct', 8], ['MarginOsPct', 10]]) if (r[k] != null && r[k] < d.limit) { const cell = ws.getRow(5 + i).getCell(c); cell.font = { bold: true, color: { argb: 'FF' + COLORS.actTx } }; } });
  if (d.totals) {
    const t = d.totals, r = ws.getRow(5 + d.rows.length);
    const vals = ['TOTAL', `${t.accounts} acct`, '', t.SancAmt, t.Outstanding, t.ShareValue, t.LtvSancPct, t.MarginSancPct, t.LtvOsPct, t.MarginOsPct];
    vals.forEach((v, i) => { const c = r.getCell(i + 1); c.value = v === '' || v == null ? null : v; if (cols[i].fmt) c.numFmt = cols[i].fmt; c.font = { bold: true, color: { argb: 'FF' + COLORS.navy } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF4EA' } }; c.border = { top: { style: 'medium', color: { argb: 'FF' + COLORS.navy } } }; c.alignment = { horizontal: cols[i].fmt ? 'right' : 'center' }; });
  }
  const n = 7 + d.rows.length;
  ws.getCell(n, 1).value = 'LTV % = amount / total share market value x 100. Margin % = 100 - LTV %. Worked out on the sanctioned amount and, separately, on the latest outstanding balance (CoreBalance Balance4). The TOTAL row is worked out on the sums (accounts with a share value).';
  ws.getCell(n, 1).font = { italic: true, size: 9, color: { argb: 'FF' + COLORS.grey } };
  return wb.xlsx.writeBuffer();
}
function ltvPdf(d) {
  return new Promise((resolve, reject) => {
    const doc = newDoc(true), bufs = []; doc.on('data', b => bufs.push(b)); doc.on('end', () => resolve(Buffer.concat(bufs))); doc.on('error', reject);
    try {
      banner(doc, d.title, `${d.totals ? 'Scope: ' + d.scope + '  |  ' : ''}Generated ${d.generatedAt} by ${d.user}  |  Prices of upload #${d.priceInfo.uploadId || '-'} (${d.priceInfo.uploadedAt || 'none'})  |  Share prices: ${d.priceBasisLabel}`);
      const low = v => (v != null && v < d.limit ? 'ACTION' : null);
      const cols = [{ h: 'Br Code', w: 6, a: 'c', v: r => r.BrCode }, { h: 'Prd Cd', w: 6, a: 'c', v: r => r.PrdCd }, { h: 'Ac No', w: 6, a: 'c', v: r => r.AcNoShort },
        { h: 'Sanctioned (Rs)', w: 12, a: 'r', v: r => rs(r.SancAmt) }, { h: 'Outstanding (Rs)', w: 12, a: 'r', v: r => rs(r.Outstanding) }, { h: 'Share Mkt Value (Rs)', w: 12, a: 'r', v: r => rs(r.ShareValue) },
        { h: 'LTV % Sanc.', w: 8, a: 'r', v: r => pc(r.LtvSancPct) }, { h: 'Margin % Sanc.', w: 8, a: 'r', v: r => pc(r.MarginSancPct), tone: r => low(r.MarginSancPct), bold: true },
        { h: 'LTV % O/S', w: 8, a: 'r', v: r => pc(r.LtvOsPct) }, { h: 'Margin % O/S', w: 8, a: 'r', v: r => pc(r.MarginOsPct), tone: r => low(r.MarginOsPct), bold: true }];
      if (!d.totals) {
        const r = d.rows[0];
        kpis(doc, [{ label: 'Sanctioned amount', value: 'Rs ' + rs(r.SancAmt), small: true }, { label: 'Latest outstanding', value: 'Rs ' + rs(r.Outstanding), small: true }, { label: 'Total share market value', value: 'Rs ' + rs(r.ShareValue), small: true },
          { label: 'LTV / Margin on sanction', value: r.LtvSancPct == null ? 'n/a' : `${pc(r.LtvSancPct)}% / ${pc(r.MarginSancPct)}%`, tone: r.MarginSancPct == null ? null : low(r.MarginSancPct) || 'OK', small: true },
          { label: 'LTV / Margin on outstanding', value: r.LtvOsPct == null ? 'n/a' : `${pc(r.LtvOsPct)}% / ${pc(r.MarginOsPct)}%`, tone: r.MarginOsPct == null ? null : low(r.MarginOsPct) || 'OK', small: true }]);
      }
      pdfTable(doc, cols, d.rows);
      if (d.totals) {
        const t = d.totals, W = doc.page.width - 60; if (doc.y + 24 > doc.page.height - 44) doc.addPage();
        if (doc.y + 34 > doc.page.height - 44) doc.addPage();
        const y = doc.y; doc.save().rect(30, y, W, 30).fill(hex('FFF4EA')).restore();
        doc.fillColor(hex(COLORS.navy)).font('Helvetica-Bold').fontSize(8);
        fit(doc, `TOTAL (${t.accounts} accounts)     Sanctioned Rs ${rs(t.SancAmt)}     Outstanding Rs ${rs(t.Outstanding)}     Total share market value Rs ${rs(t.ShareValue)}`, 36, y + 5, W - 12);
        fit(doc, `Overall on sanction: LTV ${pc(t.LtvSancPct)}% / Margin ${pc(t.MarginSancPct)}%          Overall on outstanding: LTV ${pc(t.LtvOsPct)}% / Margin ${pc(t.MarginOsPct)}%`, 36, y + 17, W - 12);
        doc.y = y + 36;
      }
      doc.font('Helvetica').fontSize(7.5).fillColor(hex(COLORS.grey)).text(`LTV % = amount / total share market value x 100; Margin % = 100 - LTV %, on the sanctioned amount (Sanc.) and, separately, on the latest outstanding balance (O/S, CoreBalance Balance4). Margin below the ${d.limit}% minimum is shown in red.`, 30, doc.y + 4, { width: doc.page.width - 60 });
      footers(doc, `${d.title} - Share Value & Margin Portal - confidential`);
      doc.end();
    } catch (e) { reject(e); }
  });
}
module.exports = { accountXlsx, allXlsx, marketXlsx, accountPdf, allPdf, ltvXlsx, ltvPdf, wall, prdOf, acOf };
