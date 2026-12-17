// ACCOUNT HISTORY. One row in dbo.AccountEventLog for every change to an account's share entries (added, edited, price changed, authorized, deleted, restored,
// data-editor change): WHO, WHEN, what, and the LTV % / Margin % of the account at that moment on the Sanctioned amount, the Outstanding balance and the
// Outstanding Exposure (the higher of the two). Excel price uploads are read from dbo.AccountMarginSnapshot (one row per upload x account), older entry
// history from dbo.SecurityMasterHistory (no LTV figures were kept for it). Same file in both portals. Needs sql\28_account_history_and_exposure.sql.
// Writing the history NEVER blocks the change itself: a failure is only logged on the server.
const { sql, vc } = require('./db');

const state = { available: false, snapExp: false, batchStatus: false };
async function init(q) {
  try {
    const r = (await q(`SELECT CASE WHEN OBJECT_ID(N'dbo.AccountEventLog', N'U') IS NULL THEN 0 ELSE 1 END AS ev,
      CASE WHEN COL_LENGTH(N'dbo.AccountMarginSnapshot', N'ExpLtvPct') IS NULL THEN 0 ELSE 1 END AS se,
      CASE WHEN COL_LENGTH(N'dbo.ShareUploadBatch', N'Status') IS NULL THEN 0 ELSE 1 END AS bs`)).recordset[0];
    state.available = Number(r.ev) === 1; state.snapExp = Number(r.se) === 1; state.batchStatus = Number(r.bs) === 1;
  } catch (e) { state.available = false; }
  return state;
}
const D = v => (v == null || !Number.isFinite(Number(v)) || Math.abs(Number(v)) >= 1e14 ? null : Math.round(Number(v) * 1e4) / 1e4);
const dp = { type: sql.Decimal(19, 4) };
const TYPES = { ADDED: 'Entry added', EDITED: 'Entry edited', PRICE_CHANGED: 'Share Amt per Share changed', UNITS_CHANGED: 'Share units changed', AUTHORIZED: 'Entry authorized', DELETED: 'Entry deleted', RESTORED: 'Entry restored', DBEDIT: 'Changed with the data editor', UPLOAD: 'Excel price upload', EXISTING: 'Earlier history line' };

// q: runs one statement (a transaction's q is fine: the row is part of the same transaction). e: { type, portal, user, br, acNo, sr, shareCo, detail, histId, ev }
// ev = the evaluation of the account AFTER the change (calc.evaluateAccount result); null when it could not be worked out (no entries left, ...)
async function record(q, e) {
  if (!state.available) return;
  const ev = e.ev || null, u = e.user || {};
  try {
    await q(`INSERT dbo.AccountEventLog(EventType,Portal,BrCode,AcNo,SrNo,ShareCo,ActionBy,ActionByName,Detail,HistId,ShareValue,SancAmt,OutstandingAmt,ExposureAmt,ExposureBasis,LtvSancPct,MarginSancPct,LtvOsPct,MarginOsPct,LtvExpPct,MarginExpPct,UnauthLines,AcStatus)
      VALUES(@t,@p,@br,@ac,@sr,@co,@by,@byn,@d,@h,@sv,@sa,@os,@ex,@eb,@ls,@ms,@lo,@mo,@le,@me,@ul,@st)`, {
      t: vc(e.type, 20), p: vc(e.portal || 'ENTRY', 10), br: Number(e.br), ac: vc(e.acNo, 32), sr: { type: sql.Int, value: e.sr == null ? null : Number(e.sr) }, co: { type: sql.VarChar(100), value: e.shareCo ? String(e.shareCo).trim().slice(0, 100) : null },
      by: { type: sql.VarChar(30), value: u.userCode ? String(u.userCode).slice(0, 30) : null }, byn: { type: sql.VarChar(100), value: u.userName ? String(u.userName).slice(0, 100) : null },
      d: { type: sql.NVarChar(400), value: e.detail ? String(e.detail).slice(0, 400) : null }, h: { type: sql.BigInt, value: e.histId == null ? null : Number(e.histId) },
      sv: { ...dp, value: ev ? D(ev.shareValue) : null }, sa: { ...dp, value: ev ? D(ev.sanction) : null }, os: { ...dp, value: ev ? D(ev.outstanding) : null }, ex: { ...dp, value: ev ? D(ev.exposure) : null },
      eb: { type: sql.Char(1), value: ev && ev.exposureBasis ? ev.exposureBasis : null },
      ls: { ...dp, value: ev ? D(ev.ltvPct) : null }, ms: { ...dp, value: ev ? D(ev.marginPct) : null }, lo: { ...dp, value: ev ? D(ev.osLtvPct) : null }, mo: { ...dp, value: ev ? D(ev.osMarginPct) : null },
      le: { ...dp, value: ev ? D(ev.expLtvPct) : null }, me: { ...dp, value: ev ? D(ev.expMarginPct) : null }, ul: { type: sql.Int, value: ev ? ev.unauthCount : null }, st: { type: sql.VarChar(12), value: ev ? ev.status : null } });
  } catch (err) { console.warn('[account history] not written:', err.message); }
}
// the newest HistId of an entry's history (to link the event to the line of SecurityMasterHistory it belongs to)
async function lastHistId(q, br, acNo, sr) {
  try { const r = await q('SELECT MAX(HistId) AS id FROM dbo.SecurityMasterHistory WHERE BrCode=@br AND AcNo=@ac AND SrNo=@sr', { br: Number(br), ac: vc(acNo, 32), sr: Number(sr) }); return r.recordset[0].id == null ? null : Number(r.recordset[0].id); } catch (e) { return null; }
}

const num = v => (v == null || v === '' ? null : Number(v));
const pctOf = (a, v) => (a != null && v != null && v > 0 ? Math.round(a / v * 1e8) / 1e4 : null);
const ACTION_TYPE = { ADDED: 'ADDED', EDITED: 'EDITED', REVALUED: 'PRICE_CHANGED', AUTHORIZED: 'AUTHORIZED', DELETED: 'DELETED', RESTORED: 'RESTORED', MIGRATED: 'EXISTING' };
// All history of one account, newest first: [{ EventAt, EventType, ActionBy, ActionByName, Detail, ..., LtvSancPct ... , ratios: true|false, source }]
async function timeline(q, { br, acNo }) {
  const p = { br: Number(br), ac: vc(acNo, 32) }, out = [];
  let logged = [];
  if (state.available) logged = (await q(`SELECT EventId, EventAt, EventType, Portal, SrNo, RTRIM(ShareCo) AS ShareCo, ActionBy, ActionByName, Detail, HistId, ShareValue, SancAmt, OutstandingAmt, ExposureAmt, ExposureBasis,
      LtvSancPct, MarginSancPct, LtvOsPct, MarginOsPct, LtvExpPct, MarginExpPct, UnauthLines, AcStatus FROM dbo.AccountEventLog WHERE BrCode=@br AND AcNo=@ac`, p)).recordset;
  for (const e of logged) out.push({ ...e, ratios: true, source: 'EVENT' });
  const linked = new Set(logged.map(e => e.HistId).filter(h => h != null).map(Number));
  try {   // older entry history (before the account history existed): who / when / what, no LTV figures
    const h = (await q(`SELECT HistId, ActionAt, ActionBy, ActionByName, Action, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt, OldShareUnit, OldShareAmt, Remarks FROM dbo.SecurityMasterHistory
      WHERE BrCode=@br AND AcNo=@ac AND Action NOT IN ('CLAIMED','RELEASED')`, p)).recordset;
    for (const x of h) {
      if (linked.has(Number(x.HistId))) continue;
      if (x.Action === 'REVALUED' && /^Price update from upload #/.test(x.Remarks || '')) continue;   // shown once per upload below, with the account's LTV and Margin
      const tot = x.TotShareAmt != null ? x.TotShareAmt : (x.ShareUnit != null && x.ShareAmt != null ? x.ShareUnit * x.ShareAmt : null);
      out.push({ EventId: null, EventAt: x.ActionAt, EventType: ACTION_TYPE[x.Action] || x.Action, SrNo: x.SrNo, ShareCo: x.ShareCo, ActionBy: x.ActionBy, ActionByName: x.ActionByName, HistId: x.HistId,
        Detail: `${x.ShareUnit == null ? '' : x.ShareUnit + ' units x ' + (x.ShareAmt == null ? '-' : x.ShareAmt) + ' = ' + (tot == null ? '-' : tot)}${x.OldShareAmt != null || x.OldShareUnit != null ? ` (before: ${x.OldShareUnit == null ? '-' : x.OldShareUnit} units x ${x.OldShareAmt == null ? '-' : x.OldShareAmt})` : ''}${x.Remarks ? ' - ' + x.Remarks : ''}`,
        ratios: false, source: 'HISTORY' });
    }
  } catch (err) { /* history table not readable here */ }
  try {   // every Excel price upload that evaluated this account
    const ex = state.snapExp ? 'S.ExposureAmt, S.ExposureBasis, S.ExpLtvPct, S.ExpMarginPct, S.UnauthLines,' : 'NULL AS ExposureAmt, NULL AS ExposureBasis, NULL AS ExpLtvPct, NULL AS ExpMarginPct, NULL AS UnauthLines,';
    const u = (await q(`SELECT S.UploadId, B.UploadedAt, B.UploadedBy, B.UploadedByName, B.FileName, ${state.batchStatus ? 'B.Status AS UploadStatus' : "'ACTIVE' AS UploadStatus"}, S.SancAmt, S.OutstandingAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, ${ex} S.Status
      FROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId=S.UploadId WHERE S.BrCode=@br AND S.AcNo=@ac`, p)).recordset;
    for (const s of u) {
      const sa = num(s.SancAmt), os = num(s.OutstandingAmt), sv = num(s.ShareValue);
      const exAmt = s.ExposureAmt != null ? num(s.ExposureAmt) : (sa == null && os == null ? null : Math.max(sa == null ? 0 : sa, os == null ? 0 : os));
      const basis = s.ExposureBasis || (exAmt == null ? null : (os != null && os > (sa == null ? 0 : sa) ? 'O' : 'S'));
      const le = s.ExpLtvPct != null ? num(s.ExpLtvPct) : pctOf(exAmt, sv);
      out.push({ EventId: null, EventAt: s.UploadedAt, EventType: 'UPLOAD', Portal: 'VALUE', ActionBy: s.UploadedBy, ActionByName: s.UploadedByName, UploadId: s.UploadId,
        Detail: `Excel price upload #${s.UploadId} (${s.FileName})${s.UploadStatus === 'DELETED' ? ' - this upload was later deleted' : ''}`, ShareValue: sv, SancAmt: sa, OutstandingAmt: os, ExposureAmt: exAmt, ExposureBasis: basis,
        LtvSancPct: num(s.LtvPct), MarginSancPct: num(s.MarginPct), LtvOsPct: num(s.OsLtvPct), MarginOsPct: num(s.OsMarginPct), LtvExpPct: le, MarginExpPct: le == null ? null : Math.round((100 - le) * 1e4) / 1e4,
        UnauthLines: s.UnauthLines == null ? null : Number(s.UnauthLines), AcStatus: s.Status, ratios: true, source: 'UPLOAD' });
    }
  } catch (err) { /* price tables not readable here: the entry history is still shown */ }
  const t = v => (v instanceof Date ? v.getTime() : new Date(String(v)).getTime()) || 0;
  out.sort((a, b) => t(b.EventAt) - t(a.EventAt) || Number(b.EventId || 0) - Number(a.EventId || 0));
  return out;
}

// The SQL commands that find the history of this account, already filled in (shown in the portals, the same as sql\29_account_history_queries.sql)
const digits = s => String(s).replace(/\D/g, '');
function commandsFor({ br, prd, acNo }) {
  const B = Number(br), P = digits(prd).slice(0, 4), key = String(acNo).replace(/'/g, "''"), A = String(acNo).length === 32 ? String(acNo).slice(19, 24) : '';
  const decl = `USE LoanShareDB;\nDECLARE @Br INT = ${B};\nDECLARE @AcNo CHAR(32) = '${key}';   -- Prd ${P}, Ac ${A}  (= CoreAccount.PrdAcctId)\n`;
  return [
    { title: 'Account history - every change with who, when and the LTV % / Margin %', sql: decl + `SELECT EventId, EventAt, EventType, ActionByName, ActionBy, SrNo, ShareCo, Detail, ShareValue, SancAmt, OutstandingAmt, ExposureAmt, ExposureBasis,\n       LtvSancPct, MarginSancPct, LtvOsPct, MarginOsPct, LtvExpPct, MarginExpPct, UnauthLines, AcStatus\nFROM dbo.AccountEventLog WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY EventId DESC;` },
    { title: 'Every Excel price upload: LTV % / Margin % on sanction, outstanding and exposure after it', sql: decl + `SELECT S.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, S.SancAmt, S.OutstandingAmt, S.ExposureAmt, S.ExposureBasis, S.ShareValue,\n       S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, S.ExpLtvPct, S.ExpMarginPct, S.UnauthLines, S.Status\nFROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId = S.UploadId\nWHERE S.BrCode = @Br AND S.AcNo = @AcNo ORDER BY S.UploadId DESC;` },
    { title: 'Every change of every share entry - old and new units / price', sql: decl + `SELECT HistId, ActionAt, ActionByName, ActionBy, Action, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS PricePerShare, TotShareAmt,\n       OldShareUnit, OldShareAmt AS OldPricePerShare, Remarks\nFROM dbo.SecurityMasterHistory WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY HistId DESC;` },
    { title: 'Who made and who authorised each entry on file now (Status 0 = NOT authorised yet)', sql: decl + `SELECT SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS PricePerShare, TotShareAmt, Sancdt, MakerName, MakerDate, CheckerName, CheckerDate, Status\nFROM dbo.SecurityMaster WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY SrNo, Sancdt DESC;` },
    { title: 'Changes made with the data editor on this account', sql: decl + `SELECT ChangeId, ChangedAt, ChangedByName, TableName, Operation, RowKey, OldValues, NewValues, Reason\nFROM dbo.DbChangeLog WHERE TableName = 'SecurityMaster' AND RowKey LIKE '%' + RTRIM(@AcNo) + '%' ORDER BY ChangeId DESC;` },
    { title: 'Any account: the latest history lines of a branch (add  AND ActionBy = ...  /  AND EventType = ...  /  AND EventAt >= ...  to narrow)', sql: `USE LoanShareDB;\nSELECT TOP 200 EventId, EventAt, EventType, ActionByName, BrCode, RTRIM(AcNo) AS AcNo, SrNo, ShareCo, Detail, LtvExpPct, MarginExpPct\nFROM dbo.AccountEventLog WHERE BrCode = ${B}\n-- AND ActionBy = 'EMP0001'  AND EventType = 'AUTHORIZED'  AND EventAt >= '2026-11-01'\nORDER BY EventId DESC;` }
  ];
}
module.exports = { state, init, record, lastHistId, timeline, commandsFor, TYPES };
