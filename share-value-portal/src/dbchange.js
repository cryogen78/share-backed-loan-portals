// SQL EDITOR + CHANGE REQUESTS (tab Database).
//  * Reading: any SELECT on the tables / views of both portals (validated by sqlparse.js, row and time limits, nothing set on the connection).
//  * Changing: nobody changes or deletes data directly. An administrator (SV_DBADMIN_USERCODES) writes the change - as an UPDATE / DELETE statement or with the row editor -
//    and sends it as a CHANGE REQUEST (dbo.DbChangeRequest) with a reason. The portal shows exactly which rows it would touch. Only a user named in SV_DBAUTH_USERCODES
//    - and never the person who asked - can authorize it. At authorization the SAME rows must still be there, unchanged (checked with a hash of the rows the authorizer saw);
//    then every row is changed in ONE transaction and written to dbo.DbChangeLog (who asked, who authorized, before / after) and, for share entries, to SecurityMasterHistory.
const crypto = require('crypto');
const { sql, vc, query, queryLimited } = require('./db');
const cfg = require('./config');
const ed = require('./dbedit');
const P = require('./sqlparse');
const { userError } = P;

/* ---------- what the SQL editor may read ---------- */
// Never offered: UserMaster (password hashes), the session tables (sign-in tokens) and the stored upload files (binary). Core banking tables only when named in SV_SQL_EXTRA_OBJECTS.
const PORTAL_OBJECTS = ['SecurityMaster', 'SecurityMasterHistory', 'ShareCompany', 'ShareCompanyHistory', 'ShareCompanyAlias', 'ShareMarketValue', 'DelistedShareReview', 'BalanceFetchingData', 'vw_SV_Outstanding',
  'vw_SecurityCurrentValue', 'PortalAuditLog', 'SVAuditLog', 'ShareUploadBatch', 'ShareMarketData', 'ShareExcelFeed', 'AccountMarginSnapshot', 'AccountMarginLine', 'DbChangeLog', 'DbChangeRequest'];
const NEVER = new Set(['USERMASTER', 'PORTALSESSION', 'SVSESSION', 'SHAREUPLOADFILE']);
let objCache = null;
async function readableObjects(q = query) {
  if (objCache && Date.now() - objCache.at < 300000) return objCache.names;
  const have = new Set((await q(`SELECT name FROM sys.objects WHERE type IN ('U','V') AND schema_id = SCHEMA_ID('dbo')`)).recordset.map(r => String(r.name).trim().toUpperCase()));
  const want = [...PORTAL_OBJECTS, ...cfg.sqlExtraObjects].filter(n => !NEVER.has(String(n).toUpperCase()));
  const names = want.filter(n => have.has(String(n).toUpperCase()));
  objCache = { at: Date.now(), names }; return names;
}
async function runSelect(text, q = query) {
  const names = await readableObjects(q);
  const { text: t } = P.validateSelect(text, new Set(names.map(n => n.toUpperCase())));
  const t0 = Date.now();
  let r;
  try { r = await queryLimited(t, cfg.sqlMaxRows, cfg.sqlTimeoutMs); }
  catch (e) { if (e && e.userError) throw e; throw userError('SQL Server could not run it: ' + String(e.message || e).replace(/^.*?Msg \d+, Level \d+, State \d+, Line \d+\s*/s, '').slice(0, 300)); }
  return { columns: r.columns, rows: r.rows, truncated: r.truncated, limit: cfg.sqlMaxRows, ms: Date.now() - t0 };
}

/* ---------- reading a table's columns (cached) ---------- */
const colCache = new Map();
const klass = ty => (/^(int|bigint|smallint|tinyint|bit)$/.test(ty) ? 'int' : /^(decimal|numeric|money|smallmoney|float|real)$/.test(ty) ? 'dec' : /^(datetime|smalldatetime|date|datetime2)$/.test(ty) ? 'dt' : /^(char|varchar|nchar|nvarchar)$/.test(ty) ? 'str' : null);
async function columnsOf(q, table) {
  const hit = colCache.get(table); if (hit && Date.now() - hit.at < 600000) return hit.cols;
  const cols = (await q(`SELECT c.name, ty.name AS type FROM sys.columns c JOIN sys.types ty ON ty.user_type_id = c.user_type_id WHERE c.object_id = OBJECT_ID(@t)`, { t: { type: sql.NVarChar(200), value: 'dbo.' + table } })).recordset
    .map(c => ({ name: String(c.name).trim(), type: String(c.type), k: klass(String(c.type)) }));
  if (cols.length) colCache.set(table, { at: Date.now(), cols });
  return cols;
}

/* ---------- plan -> parameterized SQL (the only SQL ever built from a person's input) ---------- */
const litText = l => String(l.v);
function bindValue(col, lit, params, n) {
  const name = 'w' + n;
  if (lit.k === 'null') throw userError(`NULL cannot be compared here (${col.name}).`);
  if (col.k === 'int') { if (!/^-?\d+$/.test(litText(lit).trim())) throw userError(`${col.name} is a whole-number column: "${litText(lit)}" is not a whole number.`); params[name] = { type: sql.BigInt, value: Number(litText(lit)) }; return '@' + name; }
  if (col.k === 'dec') { const v = Number(litText(lit).replace(/,/g, '')); if (!Number.isFinite(v) || !/^-?[\d,]+(\.\d+)?$/.test(litText(lit).trim())) throw userError(`${col.name} is a number column: "${litText(lit)}" is not a number.`); params[name] = { type: sql.Decimal(24, 6), value: v }; return '@' + name; }
  if (col.k === 'dt') { params[name] = { type: sql.VarChar(30), value: ed.parseVal({ t: 'dt' }, litText(lit), col.name) }; return `CONVERT(datetime, @${name}, 126)`; }
  if (col.k === 'str') { params[name] = { type: sql.VarChar(300), value: litText(lit).slice(0, 300) }; return '@' + name; }
  throw userError(`Column ${col.name} (${col.type}) cannot be used in WHERE here.`);
}
function bindWhere(plan, cols, t) {
  const params = {}, parts = []; let n = 0;
  for (const c of plan.where) {
    const col = cols.find(x => x.name.toLowerCase() === c.col.toLowerCase());
    if (!col) throw userError(`dbo.${plan.table} has no column "${c.col}". Columns: ${cols.map(x => x.name).join(', ')}.`);
    c.col = col.name;
    if (c.op === 'IS NULL' || c.op === 'IS NOT NULL') { parts.push(`${col.name} ${c.op}`); continue; }
    if (c.op === 'LIKE') { if (col.k !== 'str') throw userError(`LIKE can only be used on text columns (${col.name} is ${col.type}).`); const ph = bindValue(col, c.lits[0], params, n++); parts.push(`RTRIM(${col.name}) LIKE ${ph}`); continue; }
    if (c.op === 'IN') { parts.push(`${col.name} IN (${c.lits.map(l => bindValue(col, l, params, n++)).join(', ')})`); continue; }
    if (c.op === 'BETWEEN') { const a = bindValue(col, c.lits[0], params, n++), b = bindValue(col, c.lits[1], params, n++); parts.push(`${col.name} BETWEEN ${a} AND ${b}`); continue; }
    if (col.k === 'str' && !['=', '<>'].includes(c.op) && c.lits[0].k === 'num') { /* text compared with a number: compared as text */ }
    parts.push(`${col.name} ${c.op} ${bindValue(col, c.lits[0], params, n++)}`);
  }
  if (t.fixed) parts.push(`(${t.fixed})`);
  return { where: parts.join(' AND '), params };
}
const rowKey = (t, r) => Object.fromEntries(t.key.map(([c, fd]) => [c, fd.t === 'dt' ? (r[c] instanceof Date ? r[c].toISOString() : String(r[c])) : String(r[c]).trimEnd()]));
const trimmed = (k, v) => (typeof v === 'string' ? v.trimEnd() : v);
const plainRow = r => JSON.parse(JSON.stringify(r, trimmed));
const hashRows = rows => crypto.createHash('sha256').update(JSON.stringify(rows.map(plainRow))).digest('hex');
async function matching(q, plan, t, cols, lock) {
  const { where, params } = bindWhere(plan, cols, t);
  const rows = (await q(`SELECT TOP (${cfg.changeMaxRows + 1}) * FROM dbo.${plan.table} ${lock ? 'WITH (UPDLOCK, ROWLOCK)' : ''} WHERE ${where} ORDER BY ${t.order}`, params)).recordset;
  return rows;
}
const tableByName = name => { const k = Object.keys(ed.TABLES).find(x => x.toLowerCase() === String(name).toLowerCase()); if (!k) throw userError(`dbo.${name} cannot be changed here. Tables that can be changed: ${Object.keys(ed.TABLES).join(', ')}.`); return k; };

/* ---------- a request, checked and previewed ---------- */
// input: { kind: 'SQL', text } | { kind: 'ROW', op: 'UPDATE'|'DELETE'|'INSERT', table, key, set, values }
async function prepare(q, input) {
  let plan;
  if (input.kind === 'SQL') {
    plan = P.parseChange(input.text); plan.table = tableByName(plan.table);
  } else {
    const table = tableByName(input.table), t = ed.TABLES[table], op = String(input.op || '').toUpperCase();
    if (op === 'INSERT') { const v = ed.cleanBalance(input); return { plan: { op, table, values: v }, statement: `INSERT INTO dbo.${table} (BrCode, AcNo, BalDate, BalOs)\nVALUES (${v.BrCode}, '${v.AcNo.trim()}', '${v.BalDate.slice(0, 10)}', ${v.BalOs})`, count: 1, preview: [v], hash: null, keys: [] }; }
    if (op !== 'UPDATE' && op !== 'DELETE') throw userError('Unknown change.');
    const key = input.key || {};
    plan = { op, table, sets: Object.entries(input.set || {}).map(([col, v]) => ({ col, lit: { k: 'str', v: String(v) } })), where: t.key.map(([c]) => { if (key[c] === undefined || key[c] === '') throw userError(`Key column ${c} is missing.`); return { col: c, op: '=', lits: [{ k: 'str', v: String(key[c]) }] }; }) };
  }
  const t = ed.TABLES[plan.table];
  const cols = await columnsOf(q, plan.table);
  if (plan.op === 'DELETE' && !t.del) throw userError(`Rows of dbo.${plan.table} cannot be deleted here.`);
  let set = null;
  if (plan.op === 'UPDATE') {
    set = {};
    for (const s of plan.sets) {
      const c = Object.keys(t.edit).find(x => x.toLowerCase() === s.col.toLowerCase());
      if (!c) throw userError(`Column "${s.col}" cannot be changed here. Columns that can be changed in dbo.${plan.table}: ${Object.keys(t.edit).join(', ')}.`);
      if (s.lit.k === 'null') throw userError(`${c} cannot be set to NULL.`);
      ed.parseVal(t.edit[c], litText(s.lit), c);          // the value is valid for the column (type, range, allowed words)
      set[c] = litText(s.lit); s.col = c;
    }
    if (!Object.keys(set).length) throw userError('Nothing to change.');
  }
  const rows = await matching(q, plan, t, cols, false);
  if (!rows.length) throw userError('No row matches the WHERE condition, so nothing would change. Check it with a SELECT first.');
  if (rows.length > cfg.changeMaxRows) throw userError(`The WHERE condition matches more than ${cfg.changeMaxRows} rows. Narrow it down (or send several requests).`);
  const keys = rows.map(r => rowKey(t, r));
  const stmt = P.describePlan(plan);
  return { plan: { op: plan.op, table: plan.table, where: plan.where, set }, statement: stmt, count: rows.length, keys, hash: hashRows(rows), preview: rows.slice(0, 50).map(plainRow) };
}

async function submit(tx, user, ip, input, reasonText) {
  const reason = ed.needReason(reasonText);
  return tx(async q => {
    const p = await prepare(q, input);
    const payload = JSON.stringify({ plan: p.plan, keys: p.keys, hash: p.hash });
    const r = await q(`INSERT dbo.DbChangeRequest(RequestedBy, RequestedByName, Kind, Operation, TableName, Statement, Payload, Preview, AffectedRows, Reason, IpAddress)
      OUTPUT INSERTED.RequestId VALUES (@by, @byn, @k, @op, @t, @st, @pl, @pv, @n, @r, @ip)`, {
      by: vc(user.userCode, 30), byn: vc(user.userName, 100), k: vc(input.kind, 5), op: vc(p.plan.op, 10), t: vc(p.plan.table, 60), st: { type: sql.NVarChar(2000), value: p.statement.slice(0, 2000) }, pl: { type: sql.NVarChar(sql.MAX), value: payload },
      pv: { type: sql.NVarChar(sql.MAX), value: JSON.stringify(p.preview) }, n: p.count, r: { type: sql.NVarChar(300), value: reason }, ip: vc(String(ip || '').slice(0, 64), 64) });
    return { requestId: Number(r.recordset[0].RequestId), count: p.count, statement: p.statement, op: p.plan.op, table: p.plan.table };
  });
}
// what a statement would touch - nothing is saved
async function preview(q, input) { const p = await prepare(q, input); return { statement: p.statement, count: p.count, op: p.plan.op, table: p.plan.table, rows: p.preview, limit: cfg.changeMaxRows }; }

async function list(q, status = '') {
  const s = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'FAILED'].includes(status) ? status : '';
  return (await q(`SELECT TOP 300 RequestId, RequestedAt, RequestedBy, RequestedByName, Kind, Operation, TableName, Statement, Reason, AffectedRows, Preview, Status, DecidedAt, DecidedBy, DecidedByName, DecisionNote, ResultNote
    FROM dbo.DbChangeRequest WHERE (@s = '' OR Status = @s) ORDER BY CASE WHEN Status = 'PENDING' THEN 0 ELSE 1 END, RequestId DESC`, { s: vc(s, 10) })).recordset;
}
async function pendingCount(q) { return Number((await q(`SELECT COUNT(*) AS n FROM dbo.DbChangeRequest WHERE Status = 'PENDING'`)).recordset[0].n); }

const note = (x, min) => { const t = String(x || '').trim(); if (t.length < min) throw userError(min > 0 ? `Please write a note (at least ${min} characters).` : 'Note missing.'); return t.slice(0, 300); };
const setDone = (q, id, status, user, noteText, result) => q(`UPDATE dbo.DbChangeRequest SET Status=@s, DecidedAt=GETDATE(), DecidedBy=@by, DecidedByName=@byn, DecisionNote=@n, ResultNote=@r WHERE RequestId=@i`, {
  s: vc(status, 10), by: vc(user.userCode, 30), byn: vc(user.userName, 100), n: { type: sql.NVarChar(300), value: noteText || null }, r: { type: sql.NVarChar(500), value: result ? String(result).slice(0, 500) : null }, i: { type: sql.BigInt, value: id } });
const load = async (q, id, lock) => {
  const r = (await q(`SELECT * FROM dbo.DbChangeRequest ${lock ? 'WITH (UPDLOCK, ROWLOCK)' : ''} WHERE RequestId = @i`, { i: { type: sql.BigInt, value: id } })).recordset[0];
  if (!r) throw userError('Request not found.', 404); return r;
};

// the authorizer says yes: the change is made (all rows or none), or says no
async function decide(tx, query_, user, ip, id, action, noteText) {
  if (action === 'reject') {
    const n = note(noteText, 5);
    return tx(async q => {
      const r = await load(q, id, true);
      if (r.Status !== 'PENDING') throw userError(`This request is already ${String(r.Status).toLowerCase()}.`, 409);
      if (String(r.RequestedBy).trim().toUpperCase() === user.userCode.toUpperCase()) throw userError('This is your own request: use "Withdraw" to cancel it.', 403);
      await setDone(q, id, 'REJECTED', user, n, null); return { status: 'REJECTED' };
    });
  }
  let done;
  try {
    done = await tx(async q => {
      const r = await load(q, id, true);
      if (r.Status !== 'PENDING') throw userError(`This request is already ${String(r.Status).toLowerCase()}.`, 409);
      const asker = { userCode: String(r.RequestedBy).trim(), userName: String(r.RequestedByName || '').trim() };
      if (asker.userCode.toUpperCase() === user.userCode.toUpperCase()) throw userError('You asked for this change yourself: another authorizer has to approve it.', 403);
      const { plan, keys, hash } = JSON.parse(r.Payload), ctx = { requestId: id, approver: user.userCode, approverName: user.userName }, reason = r.Reason;
      let changed = 0;
      if (plan.op === 'INSERT') { await ed.applyInsert(q, asker, ip, plan.table, plan.values, reason, ctx); changed = 1; }
      else {
        const t = ed.get(plan.table), cols = await columnsOf(q, plan.table);
        const rows = await matching(q, { ...plan, where: plan.where.map(c => ({ ...c })) }, t, cols, true);
        if (rows.length !== keys.length || hashRows(rows) !== hash) throw Object.assign(userError(`The data changed since this request was made (${keys.length} row(s) then, ${rows.length} now, or their values differ). Nothing was changed. Ask for the change again.`, 409), { failRequest: true });
        for (const row of rows) { const key = rowKey(t, row); if (plan.op === 'UPDATE') await ed.applyUpdate(q, asker, ip, plan.table, key, plan.set, reason, ctx); else await ed.applyDelete(q, asker, ip, plan.table, key, reason, ctx); changed++; }
      }
      const result = `${changed} row(s) ${plan.op === 'UPDATE' ? 'changed' : plan.op === 'DELETE' ? 'deleted' : 'added'}`;
      await setDone(q, id, 'APPROVED', user, String(noteText || '').trim().slice(0, 300) || null, result);
      return { status: 'APPROVED', changed, result, table: plan.table, op: plan.op };
    });
  } catch (e) {
    if (e && e.failRequest) { try { await setDone(query_, id, 'FAILED', user, String(noteText || '').trim().slice(0, 300) || null, e.message); } catch { /* the message below still tells the authorizer */ } }
    throw e;
  }
  ed.afterChange();
  return done;
}
async function cancel(tx, user, id) {
  return tx(async q => {
    const r = await load(q, id, true);
    if (r.Status !== 'PENDING') throw userError(`This request is already ${String(r.Status).toLowerCase()}.`, 409);
    if (String(r.RequestedBy).trim().toUpperCase() !== user.userCode.toUpperCase()) throw userError('Only the person who asked can withdraw a request.', 403);
    await setDone(q, id, 'CANCELLED', user, 'Withdrawn by the requester', null); return { status: 'CANCELLED' };
  });
}
module.exports = { PORTAL_OBJECTS, readableObjects, runSelect, prepare, preview, submit, list, pendingCount, decide, cancel, columnsOf };
