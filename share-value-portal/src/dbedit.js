// DATA EDITOR: a few tables of the shared database can be corrected or have rows deleted straight from the portal by authorized administrators.
// Every change is written (in the same transaction) to dbo.DbChangeLog - who, when, which row, old and new values, the reason - and a share entry
// change is also written to SecurityMasterHistory, so it shows in the history of BOTH portals. Nothing is changed without a reason.
const { sql, vc } = require('./db');
const cfg = require('./config');
const cache = require('./cache');
const pulse = require('./pulse');
const normAc = ac => (ac.length <= 5 ? '0'.repeat(11) + ac.padStart(5, '0') + '0'.repeat(8) : ac.padEnd(24, '0'));
const userError = (msg, status = 400) => Object.assign(new Error(msg), { userError: true, status });

const F = { int: { t: 'int' }, dec: { t: 'dec' }, str: n => ({ t: 'str', n }), dt: { t: 'dt' } };
// key: the columns that identify one row; edit: the columns that may be changed (the database grants UPDATE on these columns only)
const TABLES = {
  SecurityMaster: { label: 'Share security entries (SecurityMaster)', key: [['BrCode', F.int], ['AcNo', F.str(32)], ['Sancdt', F.dt], ['SrNo', F.int], ['ShareCo', F.str(100)]],
    select: 'BrCode, AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt, Sancdt, SancAmt, Status, RTRIM(MakerName) AS MakerName, RTRIM(CheckerName) AS CheckerName', order: 'BrCode, AcNo, SrNo, Sancdt DESC',
    edit: { ShareUnit: { t: 'int', min: 1 }, ShareAmt: { t: 'dec', min: 0 }, TotShareAmt: { t: 'dec', min: 0 }, SancAmt: { t: 'dec', min: 0 }, Status: { t: 'enum', values: [0, 1] }, MakerName: { t: 'str', n: 30 }, CheckerName: { t: 'str', n: 30 } }, del: true, filters: ['br', 'ac', 'sr'] },
  ShareCompany: { label: 'Share companies (ShareCompany)', key: [['Symbol', F.str(30)], ['Name', F.str(200)]], select: 'RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, ListingStatus, LastPrice, LastPriceAt, DelistedOn', order: 'Name',
    edit: { ListingStatus: { t: 'enum', values: ['LISTED', 'DELISTED'] }, LastPrice: { t: 'dec', min: 0 } }, del: true, filters: ['q'] },
  ShareMarketValue: { label: 'Company prices (ShareMarketValue)', key: [['SrNo', F.int], ['ShareCo', F.str(100)], ['ShareUnit', F.int], ['Effdate', F.dt]], select: 'SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, Effdate, SharMktVal', order: 'ShareCo, Effdate DESC', fixed: 'SrNo = 0 AND ShareUnit = 0',
    edit: { SharMktVal: { t: 'dec', min: 0 } }, del: true, filters: ['q'] },
  BalanceFetchingData: { label: 'Outstanding balances (BalanceFetchingData)', key: [['BrCode', F.int], ['AcNo', F.str(32)], ['BalDate', F.dt]], select: 'BrCode, AcNo, BalDate, BalOs', order: 'BrCode, AcNo, BalDate DESC',
    edit: { BalOs: { t: 'dec' } }, del: true, insert: ['BrCode', 'AcNo', 'BalDate', 'BalOs'], filters: ['br', 'ac'] }
};
const enabled = caps => !!caps.dbedit;
function describe() { return Object.entries(TABLES).map(([name, t]) => ({ name, label: t.label, key: t.key.map(k => k[0]), edit: t.edit, canDelete: !!t.del, canInsert: !!t.insert, filters: t.filters })); }

const parseVal = (spec, v, label) => {
  const bad = m => userError(`${label}: ${m}`);
  if (spec.t === 'int') { if (!/^-?\d+$/.test(String(v).trim())) throw bad('a whole number is needed.'); const n = Number(v); if (spec.min != null && n < spec.min) throw bad(`must be at least ${spec.min}.`); return n; }
  if (spec.t === 'dec') { const n = Number(String(v).replace(/,/g, '').trim()); if (!Number.isFinite(n) || Math.abs(n) >= 1e14) throw bad('a number is needed.'); if (spec.min != null && n < spec.min) throw bad(`must be at least ${spec.min}.`); return n; }
  if (spec.t === 'enum') { const hit = spec.values.find(x => String(x) === String(v).trim()); if (hit === undefined) throw bad(`must be one of ${spec.values.join(', ')}.`); return hit; }
  if (spec.t === 'str') { const t = String(v == null ? '' : v).trim(); if (!t) throw bad('cannot be empty.'); if (t.length > spec.n) throw bad(`at most ${spec.n} characters.`); return t; }
  if (spec.t === 'dt') { const m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?)?/.exec(String(v).trim()); if (!m) throw bad('a date is needed (yyyy-mm-dd).'); return `${m[1]}T${m[2] || '00:00:00'}.${(m[3] || '0').padEnd(3, '0')}`; }
  throw bad('unsupported');
};
const sqlType = f => (f.t === 'int' ? sql.Int : f.t === 'dec' ? sql.Decimal(24, 6) : f.t === 'dt' ? sql.VarChar(30) : sql.VarChar(f.n || 200));
const keyWhere = (t, key, params) => t.key.map(([c, f], i) => {
  if (key[c] === undefined || key[c] === null || key[c] === '') throw userError(`Key column ${c} is missing.`);
  const v = parseVal(f.t === 'str' ? { t: 'str', n: f.n } : f, key[c], c); params['k' + i] = { type: sqlType(f), value: v };
  return f.t === 'dt' ? `${c} = CONVERT(datetime, @k${i}, 126)` : `${c} = @k${i}`;
}).join(' AND ');
const jsonRow = r => JSON.stringify(r, (k, v) => (typeof v === 'string' ? v.trimEnd() : v)).slice(0, 3800);
const keyJson = (t, key) => JSON.stringify(Object.fromEntries(t.key.map(([c]) => [c, key[c]])));
const get = name => { const t = TABLES[name]; if (!t) throw userError('That table cannot be edited here.', 400); return t; };
const needReason = r => { const x = String(r || '').trim(); if (x.length < 5) throw userError('Please write the reason for the change (at least 5 characters).'); return x.slice(0, 300); };

async function listRows(q, name, f) {
  const t = get(name), params = {}, conds = [];
  if (t.fixed) conds.push(t.fixed);
  if (f.br && /^\d{1,2}$/.test(f.br)) { conds.push('BrCode = @br'); params.br = Number(f.br); }
  if (f.ac && /^\d{1,24}$/.test(f.ac)) { conds.push(f.ac.length <= 5 ? 'SUBSTRING(AcNo, 20, 5) = @ac' : 'RTRIM(AcNo) LIKE @ac'); params.ac = vc(f.ac.length <= 5 ? f.ac.padStart(5, '0') : f.ac + '%', 40); }
  if (f.sr && /^\d+$/.test(f.sr)) { conds.push('SrNo = @sr'); params.sr = Number(f.sr); }
  if (f.q && String(f.q).trim()) { const x = '%' + String(f.q).trim().replace(/[\[%_]/g, m => '[' + m + ']').slice(0, 60) + '%'; conds.push(name === 'ShareCompany' ? '(Name LIKE @q OR Symbol LIKE @q)' : 'ShareCo LIKE @q'); params.q = vc(x, 70); }
  if (!conds.length || (name === 'SecurityMaster' && !f.br && !f.ac)) { if (name === 'SecurityMaster' || name === 'BalanceFetchingData') throw userError('Enter the Br Code and/or the Ac No to look rows up.'); }
  const rows = (await q(`SELECT TOP 200 ${t.select} FROM dbo.${name} ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''} ORDER BY ${t.order}`, params)).recordset;
  return rows.map(r => ({ ...r, __key: Object.fromEntries(t.key.map(([c, fd]) => [c, fd.t === 'dt' ? (r[c] instanceof Date ? r[c].toISOString() : String(r[c])) : String(r[c]).trimEnd()])) }));
}

async function log(q, user, ip, name, op, key, oldRow, newRow, reason, ctx) {
  const c = ctx ? ', RequestId, ApprovedBy, ApprovedByName' : '', v = ctx ? ', @rq, @ab, @abn' : '';
  await q(`INSERT dbo.DbChangeLog(ChangedBy, ChangedByName, Portal, TableName, Operation, RowKey, OldValues, NewValues, Reason, IpAddress${c}) VALUES (@by,@byn,'VALUE',@t,@op,@k,@o,@n,@r,@ip${v})`, {
    ...(ctx ? { rq: { type: sql.BigInt, value: ctx.requestId }, ab: vc(ctx.approver, 30), abn: vc(ctx.approverName, 100) } : {}),
    by: vc(user.userCode, 30), byn: vc(user.userName, 100), t: vc(name, 60), op: vc(op, 10), k: { type: sql.NVarChar(1000), value: key }, o: { type: sql.NVarChar(sql.MAX), value: oldRow ? jsonRow(oldRow) : null }, n: { type: sql.NVarChar(sql.MAX), value: newRow ? jsonRow(newRow) : null }, r: { type: sql.NVarChar(300), value: reason }, ip: vc(String(ip || '').slice(0, 64), 64) });
}
const smHist = (q, user, act, row, newRow, remarks) => q(`INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate, OldShareCo, OldShareUnit, OldShareAmt, OldTotShareAmt, Remarks, ActionBy, ActionByName, ActionAt)
  VALUES (@br, RTRIM(@ac), @sd, @sr, RTRIM(@co), @act, @u, @a, @tot, GETDATE(), RTRIM(@co), @ou, @oa, @ot, @rem, @by, @byn, GETDATE())`, {
  br: row.BrCode, ac: vc(String(row.AcNo), 32), sd: { type: sql.DateTime, value: row.Sancdt }, sr: row.SrNo, co: vc(String(row.ShareCo), 100), act: vc(act, 12), u: (newRow || row).ShareUnit, a: { type: sql.Decimal(19, 4), value: (newRow || row).ShareAmt }, tot: { type: sql.Decimal(19, 4), value: (newRow || row).TotShareAmt },
  ou: row.ShareUnit, oa: { type: sql.Decimal(19, 4), value: row.ShareAmt }, ot: { type: sql.Decimal(19, 4), value: row.TotShareAmt }, rem: vc(remarks.slice(0, 200), 200), by: vc(user.userCode, 30), byn: vc(user.userName, 100) });

// account history: after a data-editor change of a share entry the account's LTV / Margin are worked out (inside the same transaction) and written to AccountEventLog
const accountEvent = async (q, user, row, what) => {
  try {
    const svc = require('./service'), hist = require('./events'), acNo = String(row.AcNo);
    await hist.record(q, { type: 'DBEDIT', portal: 'VALUE', user, br: row.BrCode, acNo, sr: row.SrNo, shareCo: row.ShareCo, detail: what, histId: await hist.lastHistId(q, row.BrCode, acNo, row.SrNo), ev: await svc.evaluateKey(q, row.BrCode, acNo) });
  } catch (e) { console.warn('[account history]', e.message); }
};
// ---- the three changes, as units that run INSIDE a transaction the caller owns (q). ctx = { requestId, approver, approverName } when the change was authorized through a change request. ----
const how = (ctx, reason) => (ctx ? `Change request #${ctx.requestId} authorized by ${ctx.approverName} (${ctx.approver}): ${reason}` : `Direct database change (Share Value portal): ${reason}`);
async function applyUpdate(q, user, ip, name, key, set, reasonText, ctx) {
  const t = get(name), reason = needReason(reasonText);
  const params = {}, where = keyWhere(t, key || {}, params), sets = [], sp = { ...params };
  const given = Object.entries(set || {}).filter(([c]) => c in t.edit);
  if (!given.length) throw userError('Nothing to change: give a new value for at least one editable column.');
  given.forEach(([c, v], i) => { sets.push(`${c} = @s${i}`); sp['s' + i] = { type: t.edit[c].t === 'int' || t.edit[c].t === 'enum' && typeof t.edit[c].values[0] === 'number' ? sql.Int : t.edit[c].t === 'dec' ? sql.Decimal(24, 6) : sql.VarChar(t.edit[c].n || 20), value: parseVal(t.edit[c], v, c) }; });
  const old = (await q(`SELECT * FROM dbo.${name} WITH (UPDLOCK, ROWLOCK) WHERE ${where}`, params)).recordset[0];
  if (!old) throw userError('That row no longer exists (it may have been changed or deleted). Reload the rows.', 404);
  const extra = [];
  if (name === 'SecurityMaster') {   // keep the total in step with units x price unless the administrator set it
    const chg = Object.fromEntries(given.map(([c], i) => [c, sp['s' + i].value]));
    if (('ShareUnit' in chg || 'ShareAmt' in chg) && !('TotShareAmt' in chg)) { const tot = Math.round(Number('ShareUnit' in chg ? chg.ShareUnit : old.ShareUnit) * Number('ShareAmt' in chg ? chg.ShareAmt : old.ShareAmt) * 1e4) / 1e4; sets.push('TotShareAmt = @tot'); sp.tot = { type: sql.Decimal(19, 4), value: tot }; }
    extra.push('TotShareAmtEffDate = GETDATE()', 'ModifiedBy = @mb', 'ModifiedDate = GETDATE()'); sp.mb = vc(user.userCode, 30);
  }
  await q(`UPDATE dbo.${name} SET ${[...sets, ...extra].join(', ')} WHERE ${where}`, sp);
  const now = (await q(`SELECT * FROM dbo.${name} WHERE ${where}`, params)).recordset[0];
  if (name === 'SecurityMaster') await smHist(q, user, 'EDITED', old, now, how(ctx, reason));
  if (name === 'SecurityMaster') await accountEvent(q, user, old, how(ctx, reason));
  await log(q, user, ip, name, 'UPDATE', keyJson(t, key), old, now, reason, ctx);
  return { old, now };
}
async function applyDelete(q, user, ip, name, key, reasonText, ctx) {
  const t = get(name), reason = needReason(reasonText);
  if (!t.del) throw userError('Rows of this table cannot be deleted here.');
  const params = {}, where = keyWhere(t, key || {}, params);
  const old = (await q(`SELECT * FROM dbo.${name} WITH (UPDLOCK, ROWLOCK) WHERE ${where}`, params)).recordset[0];
  if (!old) throw userError('That row no longer exists (it may have been changed or deleted). Reload the rows.', 404);
  if (name === 'SecurityMaster') await smHist(q, user, 'DELETED', old, null, how(ctx, reason).replace('Direct database change', 'Direct database delete'));
  if (name === 'SecurityMaster') await accountEvent(q, user, old, how(ctx, reason).replace('Direct database change', 'Direct database delete'));
  await log(q, user, ip, name, 'DELETE', keyJson(t, key), old, null, reason, ctx);       // the log line first: it is saved or the delete is not
  if (name === 'SecurityMaster') await q('SET CONTEXT_INFO 0x504F5254414C44454C');     // same marker the entry portal uses: the history line above already names the person
  try { await q(`DELETE dbo.${name} WHERE ${where}`, params); } finally { if (name === 'SecurityMaster') await q('SET CONTEXT_INFO 0x0'); }
  return { old };
}
// checks an outstanding balance before it is sent for authorization (the same rules as the insert itself)
function cleanBalance(b) {
  const v = b.values || {};
  return { BrCode: parseVal({ t: 'int', min: 0 }, v.BrCode, 'BrCode'), AcNo: parseVal({ t: 'str', n: 32 }, v.AcNo || (v.prd && v.ac ? String(v.prd).trim().padEnd(8, ' ') + normAc(String(v.ac).trim()) : ''), 'Account (Prd Cd + Ac No)'),
    BalDate: parseVal({ t: 'dt' }, v.BalDate, 'BalDate'), BalOs: parseVal({ t: 'dec' }, v.BalOs, 'BalOs') };
}
async function applyInsert(q, user, ip, name, values, reasonText, ctx) {
  const t = get(name), reason = needReason(reasonText);
  if (!t.insert) throw userError('New rows cannot be added to this table here.');
  const { BrCode: br, AcNo: ac, BalDate: dtv, BalOs: os } = values;
  const p = { br, ac: vc(ac, 32), d: vc(dtv, 30), os: { type: sql.Decimal(19, 4), value: os } };
  if ((await q(`SELECT 1 AS x FROM dbo.${name} WHERE BrCode=@br AND AcNo=@ac AND BalDate=CONVERT(datetime,@d,126)`, p)).recordset.length) throw userError('A balance for that account and date already exists: edit it instead.', 409);
  await q(`INSERT dbo.${name}(BrCode, AcNo, BalDate, BalOs) VALUES (@br, @ac, CONVERT(datetime,@d,126), @os)`, p);
  const now = (await q(`SELECT * FROM dbo.${name} WHERE BrCode=@br AND AcNo=@ac AND BalDate=CONVERT(datetime,@d,126)`, p)).recordset[0];
  await log(q, user, ip, name, 'INSERT', JSON.stringify({ BrCode: br, AcNo: ac, BalDate: dtv }), null, now, reason, ctx);
  return { now };
}
const afterChange = () => { cache.clear(); pulse.bump(['entries', 'prices', 'companies']); };
async function changeLog(q, { table = '', text = '' } = {}) {
  const x = String(text).trim().replace(/[\[%_]/g, m => '[' + m + ']').slice(0, 60);
  return (await q(`SELECT TOP 500 * FROM dbo.DbChangeLog
    WHERE (@t = '' OR TableName = @t) AND (@q = '' OR RowKey LIKE '%' + @q + '%' OR ChangedByName LIKE '%' + @q + '%' OR ChangedBy LIKE '%' + @q + '%' OR Reason LIKE '%' + @q + '%') ORDER BY ChangeId DESC`, { t: vc(table, 60), q: vc(x, 70) })).recordset;
}
module.exports = { TABLES, describe, enabled, listRows, applyUpdate, applyDelete, applyInsert, cleanBalance, afterChange, parseVal, sqlType, keyWhere, keyJson, jsonRow, get, needReason, changeLog, userError };
