process.env.SESSION_CACHE_MS = '0';   // the tests switch the signed-in user between calls: no session cache
// HTTP-level test: real Express app + real routes + real service code, SQL Server replaced by a stand-in that answers by statement pattern.
process.env.SV_UPLOAD_USERCODES = 'EMP0001'; process.env.SV_DBADMIN_USERCODES = 'EMP0001'; process.env.ALLOW_DEFAULT_PASSWORD = 'false'; process.env.NODE_ENV = 'test';
const assert = require('assert'), bcrypt = require('bcryptjs'), sqlLib = require('mssql');
const dbPath = require.resolve('../src/db');
const ac = '028     ' + '0'.repeat(11) + '00001' + '0'.repeat(8);
const D = s => new Date(s);
const held = [
  { BrCode: 2, AcNo: ac, SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2850, TotShareAmt: 28500, Sancdt: D('2026-10-30T00:00:00Z'), SancAmt: 14250, Status: 1, MakerName: 'M', CheckerName: 'C' },
  { BrCode: 2, AcNo: ac, SrNo: 2, ShareCo: 'OLD CO LTD', ShareUnit: 100, ShareAmt: 40, TotShareAmt: 4000, Sancdt: D('2026-10-30T00:00:00Z'), SancAmt: 14250, Status: 1, MakerName: 'M', CheckerName: 'C' }];
const hash = bcrypt.hashSync('Secret123', 4); let session = null, deleted = false, restored = null; const sqlLog = [];
const upRow = { UploadId: 9, UploadedAt: D('2026-11-02T14:30:05Z'), UploadedBy: 'EMP0001', UploadedByName: 'Dummy User', FileName: 'a.xlsx', FileType: 'XLSX', Status: 'ACTIVE', RowsLinked: 51, AccountsEvaluated: 1, AccountsAction: 1, RowsValid: 51, HasFile: 1 };
const fake = async (text, inputs = {}) => {
  const t = text.trim(); sqlLog.push(t); const iv = k => (inputs[k] && inputs[k].value !== undefined ? inputs[k].value : inputs[k]);
  if (/FROM dbo.SVAuditLog WHERE Action='LOGIN_FAILED'/.test(t)) return { recordset: [{ total: 0, mine: 0 }] };
  if (/FROM dbo.UserMaster WHERE UsrCode1=@c ORDER/.test(t)) return { recordset: String(iv('c')).toUpperCase() === 'EMP0001' ? [{ UsrCode1: 'EMP0001', UsrName: 'Dummy  User', UsrBrCode: 99, GrpCd: 1, CodeDesc: 'Manager', Status: 1, PasswordHash: hash, MustResetPassword: 0 }] : [] };
  if (/INSERT dbo.SVSession/.test(t)) { session = iv('h'); return { recordset: [] }; }
  if (/FROM dbo.SVSession s JOIN/.test(t)) return { recordset: iv('h') === session ? [{ UsrCode1: 'EMP0001', UsrName: 'Dummy  User', UsrBrCode: 99, GrpCd: 1, CodeDesc: 'Manager', Status: 1, MustReset: 0 }] : [] };
  if (/UploadDay = CONVERT\(date, GETDATE\(\)\)/.test(t)) return { recordset: [] };
  if (/FROM dbo.ShareUploadBatch WHERE Status='ACTIVE' ORDER BY UploadId DESC/.test(t) || /^SELECT TOP 1 UploadId, UploadedAt, UploadedBy/.test(t)) return { recordset: [upRow] };
  if (/ListingStatus, LastPrice, LastPriceAt, DelistedOn, AddedOn FROM dbo.ShareCompany/.test(t)) return { recordset: [{ Symbol: 'ADANENTE.NS', Name: 'ADANI ENTERPRISES LTD', PreviousClose: 2600, PreviousCloseAt: D('2026-11-02T14:30:05Z'), ListingStatus: 'LISTED', LastPrice: 2695, LastPriceAt: D('2026-11-02T14:30:05Z') }, { Symbol: 'OLDCO.NS', Name: 'OLD CO LTD', ListingStatus: 'DELISTED', LastPrice: 40, LastPriceAt: D('2026-11-01T10:00:00Z'), DelistedOn: D('2026-11-02T14:30:05Z') }] };
  if (/FROM dbo.ShareMarketValue WHERE SrNo = 0/.test(t)) return { recordset: [{ ShareCo: 'ADANI ENTERPRISES LTD', SharMktVal: 2695, Effdate: D('2026-11-02T14:30:05Z') }] };
  if (/FROM dbo.ShareCompanyAlias$/.test(t)) return { recordset: [] };
  if (/WHERE a.LBrCode=@br AND a.PrdAcctId=@ac/.test(t)) return { recordset: [{ CustName: 'CUSTOMER WITH NO ENTRIES', CustNo: 7 }] };
  if (/SELECT TOP 1 b.TotSancLimit AS Lim/.test(t)) return { recordset: [{ Lim: 50000 }] };
  if (/SELECT TOP 1 BalOs, BalDate FROM dbo.vw_SV_Outstanding/.test(t)) return { recordset: [{ BalOs: -20000, BalDate: D('2026-11-01T00:00:00Z') }] };
  if (/^SELECT L.BrCode, L.AcNo, L.SrNo/.test(t)) return { recordset: String(iv('ac') || '').includes('00002') ? [] : held };
  // data editor
  if (/^SELECT TOP 200 BrCode, AcNo, SrNo/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, Sancdt: D('2026-10-30T00:00:00Z'), SancAmt: 14250, Status: 1, MakerName: 'M', CheckerName: 'C' }] };
  if (/^SELECT \* FROM dbo.SecurityMaster WITH \(UPDLOCK/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, Sancdt: D('2026-10-30T00:00:00Z'), SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, SancAmt: 14250, Status: 1 }] };
  if (/^SELECT \* FROM dbo.SecurityMaster WHERE/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, Sancdt: D('2026-10-30T00:00:00Z'), SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 20, ShareAmt: 2695, TotShareAmt: 53900, SancAmt: 14250, Status: 1 }] };
  if (/^SELECT \* FROM dbo.BalanceFetchingData WHERE/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, BalDate: D('2026-11-02T00:00:00Z'), BalOs: 15000 }] };
  if (/^SELECT 1 AS x FROM dbo.BalanceFetchingData/.test(t)) return { recordset: [] };
  if (/FROM dbo.DbChangeLog/.test(t)) return { recordset: [{ ChangeId: 3, ChangedAt: D('2026-11-02T16:00:00Z'), ChangedBy: 'EMP0001', ChangedByName: 'Dummy User', TableName: 'SecurityMaster', Operation: 'UPDATE', RowKey: '{"BrCode":"2"}', OldValues: '{"ShareUnit":10}', NewValues: '{"ShareUnit":20}', Reason: 'typing mistake' }] };
  if (/FROM dbo.CoreAccount a/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, CustName: 'TEST CUSTOMER', CustNo: 5 }] };
  if (/FROM dbo.CoreSanction b/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, Lim: 14250 }] };
  if (/FROM dbo.vw_SV_Outstanding o/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, BalOs: -12000, BalDate: D('2026-11-01T00:00:00Z') }] };
  if (/SELECT TOP 12 S.BrCode/.test(t)) return { recordset: [{ BrCode: 2, AcNo: ac, CustName: 'TEST CUSTOMER' }] };
  if (/FROM dbo.SecurityMasterHistory H/.test(t)) return { recordset: [{ HistId: 5, BrCode: 2, AcNo: ac, SrNo: 2, ShareCo: 'OLD CO LTD', Action: 'DELETED', ShareUnit: 100, PricePerShare: 40, TotShareAmt: 4000, ActionBy: 'EMP0001', ActionByName: 'Dummy User', ActionAt: D('2026-11-01T09:00:00Z') }] };
  if (/FROM dbo.AccountMarginSnapshot S JOIN/.test(t)) return { recordset: [{ UploadId: 9, UploadedAt: D('2026-11-02T14:30:05Z'), UploadedByName: 'Dummy User', FileName: 'a.xlsx', UploadStatus: 'ACTIVE', SancAmt: 14250, ShareValue: 26950, LtvPct: 52.88, MarginPct: 47.12, OutstandingAmt: 12000, OsLtvPct: 44.5, OsMarginPct: 55.5, Status: 'ACTION', ActionText: 'x', BrCode: 2, AcNo: ac, CustName: 'TEST CUSTOMER', LinesTotal: 2, LinesPriced: 1 }] };
  if (/FROM dbo.AccountMarginLine/.test(t)) return { recordset: [{ UploadId: 9, SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, EntryRate: 2850, PriceUsed: 2695, MarketValue: 26950, LineStatus: 'ACTION' }] };
  if (/FROM dbo.DelistedShareReview R/.test(t)) return { recordset: [] };
  if (/INSERT dbo.DelistedShareReview/.test(t)) return { recordset: [] };
  if (/FROM dbo.ShareUploadBatch B/.test(t)) return { recordset: [upRow, { ...upRow, UploadId: 8, Status: 'DELETED', DeletedAt: D('2026-11-02T15:00:00Z'), DeletedByName: 'Dummy User', DeleteReason: 'wrong file' }] };
  if (/^SELECT \* FROM dbo.ShareUploadBatch WHERE UploadId=@i/.test(t)) return { recordset: iv('i') === 9 || iv('i') === 8 ? [{ ...upRow, UploadId: iv('i'), Notes: JSON.stringify({ added: ['NEW CO'], delisted: ['OLD CO LTD'], listing: { allowed: true } }) }] : [] };
  if (/^SELECT UploadId, UploadedAt, UploadedBy, UploadedByName, FileName, RowsLinked, AccountsEvaluated FROM dbo.ShareUploadBatch WHERE UploadId=@i/.test(t)) return { recordset: iv('i') === 9 ? [upRow] : [] };
  if (/FROM dbo.ShareUploadFile WHERE UploadId=@i/.test(t)) return { recordset: iv('i') === 9 ? [{ UploadId: 9, FileName: 'a.xlsx', FileType: 'XLSX', FileBytes: Buffer.from('PKfile') }] : [] };
  if (/EXEC dbo.usp_SV_DeleteUpload/.test(t)) { deleted = true; return { recordset: [{ UploadId: 9, PricesRemoved: 51, CompaniesRelisted: 1, CompaniesRemoved: 1, CompaniesMarkedDelisted: 0, EntriesRepriced: 2, PendingEntriesRepriced: 0 }] }; }
  if (/^SELECT BrCode, AcNo FROM dbo.SecurityMasterHistory WHERE HistId=@i/.test(t)) return { recordset: [{ BrCode: 2, AcNo: '028     000000000000000100000000' }] };
  if (/EXEC dbo.usp_SV_RestoreEntry/.test(t)) { restored = iv('i'); return { recordset: [{ BrCode: 2, AcNo: ac, SrNo: 3, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 100, PricePerShare: 2695, TotShareAmt: 269500 }] }; }
  if (/FROM dbo.ShareMarketData WHERE UploadId=@u/.test(t)) return { recordset: [{ DataId: 1, SheetName: 'Sheet4', Symbol: 'ADANENTE.NS', ExcelName: 'ADANI ENTERPRISES LTD', ShareCo: 'ADANI ENTERPRISES LTD', LastPx: 2695, PctChng: 2.47 }] };
  if (/^SELECT TOP 1 \* FROM dbo.ShareUploadBatch/.test(t)) return { recordset: [upRow] };
  if (/FROM dbo.ShareCompanyHistory H/.test(t)) return { recordset: [{ HistId: 1, UploadId: 9, Symbol: 'NEW.NS', Name: 'NEW CO', Event: 'ADDED', EventAt: D('2026-11-02T14:30:05Z'), LastPrice: 10, Note: 'New in the uploaded file' }] };
  if (/FROM sys.tables t JOIN sys.partitions/.test(t)) return { recordset: [{ n: 'SecurityMaster', c: 5 }, { n: 'ShareUploadBatch', c: 2 }] };
  if (/@@SERVERNAME/.test(t)) return { recordset: [{ server: '127.0.0.1,1433', db: 'LoanShareDB' }] };
  return { recordset: [] };
};
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql: sqlLib, query: fake, tx: fn => fn(fake), vc: (value, n = 32) => ({ type: sqlLib.VarChar(n), value }), getPool: async () => ({}), closePool: async () => {}, withRetry: fn => fn(), isConnectFailure: () => false } };
const svc = require('../src/service'); Object.assign(svc.caps, { v2: true, isin: true, archive: true, balanceObj: 'dbo.vw_SV_Outstanding', history: true, osColumns: true }); svc.caps.procs.restore = true;
const { app } = require('../src/server'); svc.caps.dbedit = true;
module.exports = { app, fake };
if (require.main === module) (async () => {
  const srv = app.listen(0); const base = 'http://127.0.0.1:' + srv.address().port; let cookie = '';
  const call = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { cookie, origin: base, ...(o.headers || {}) } }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r; };
  const J = { 'content-type': 'application/json' };
  let r = await call('/api/meta'); assert.strictEqual(r.status, 401);
  r = await call('/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ userCode: 'EMP0001', password: 'wrong' }) }); assert.strictEqual(r.status, 401);
  r = await call('/api/auth/login', { method: 'POST', headers: J, body: JSON.stringify({ userCode: 'EMP0001', password: 'Secret123' }) }); assert.strictEqual(r.status, 200);
  const me = await r.json(); assert.strictEqual(me.user.userName, 'Dummy User'); assert.strictEqual(me.user.canUpload, true); assert.strictEqual(me.user.canAuthorize, true);
  r = await call('/api/meta'); const meta = await r.json(); assert.strictEqual(meta.limit, 50); assert.strictEqual(meta.latestUpload.UploadId, 9); assert.strictEqual(meta.uploadedToday, null);
  // the account: price from the company list, the DELISTED line shown but not counted, both bases
  r = await call('/api/account?br=2&prd=028&ac=1'); const d = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(d));
  assert.strictEqual(d.eval.shareValue, 26950); assert.strictEqual(d.eval.delistedLines, 1); assert.strictEqual(d.eval.delistedValue, 4000); assert.strictEqual(d.eval.lines[1].LineStatus, 'DELISTED');
  assert.strictEqual(d.eval.marginPct, 47.1243); assert.strictEqual(d.eval.outstanding, 12000); assert.strictEqual(d.eval.osMarginPct, 55.4731); assert.strictEqual(d.eval.coverSancPct, 189.1228); assert.strictEqual(d.entryHistory[0].Action, 'DELETED');
  r = await call('/api/account?br=2&prd=02&ac=1'); assert.strictEqual(r.status, 400);
  // an account with NO entries (all deleted) is still found: customer, sanction and outstanding from core banking, and the history stays reachable
  r = await call('/api/account?br=3&prd=028&ac=2'); const ne = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(ne)); assert.strictEqual(ne.account.custName, 'CUSTOMER WITH NO ENTRIES'); assert.strictEqual(ne.eval.noEntries, true);
  assert.strictEqual(ne.eval.sanction, 50000); assert.strictEqual(ne.eval.outstanding, 20000); assert.strictEqual(ne.eval.lines.length, 0); assert.ok(/every entry was deleted/.test(ne.eval.actionText));
  r = await call('/api/account/history?br=3&prd=028&ac=2'); assert.strictEqual(r.status, 200); assert.strictEqual((await r.json()).account.custName, 'CUSTOMER WITH NO ENTRIES');
  // consolidated
  r = await call('/api/accounts'); const all = await r.json(); assert.strictEqual(all.totals.accounts, 1); assert.strictEqual(all.totals.shareValue, 26950); assert.strictEqual(all.totals.delistedValue, 4000); assert.strictEqual(all.totals.action, 1);
  r = await call('/api/accounts?status=DELISTED'); assert.strictEqual((await r.json()).matched, 1);
  r = await call('/api/summary'); assert.strictEqual((await r.json()).branches[0].br, 2);
  // history (live row + snapshots + entry history) and restore
  r = await call('/api/account/history?br=2&prd=028&ac=1'); const h = await r.json(); assert.strictEqual(r.status, 200); assert.strictEqual(h.snaps.length, 1); assert.strictEqual(h.live.status, 'ACTION'); assert.strictEqual(h.canRestore, true); assert.strictEqual(h.lines.length, 1);
  r = await call('/api/account/restore', { method: 'POST', headers: J, body: JSON.stringify({ histId: 5 }) }); const rs = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(rs)); assert.strictEqual(restored, 5); assert.ok(/pending entry/.test(rs.message));
  // delisted shares
  r = await call('/api/delisted'); const dl = await r.json(); assert.strictEqual(dl.lines.length, 1); assert.strictEqual(dl.lines[0].ShareCo, 'OLD CO LTD'); assert.strictEqual(dl.canDecide, true);
  r = await call('/api/delisted/review', { method: 'POST', headers: J, body: JSON.stringify({ br: 2, acNo: ac, sr: 2, decision: 'KEEP_EXCLUDED' }) }); assert.strictEqual(r.status, 400);   // note required
  r = await call('/api/delisted/review', { method: 'POST', headers: J, body: JSON.stringify({ br: 2, acNo: ac, sr: 2, decision: 'KEEP_EXCLUDED', note: 'borrower will replace the share' }) }); assert.strictEqual(r.status, 200);
  // reports
  for (const [u, type, magic] of [['/api/account/report?br=2&prd=028&ac=1&format=pdf', 'application/pdf', '%PDF'], ['/api/account/report?br=2&prd=028&ac=1&format=xlsx', 'spreadsheetml', 'PK'], ['/api/accounts/report?format=pdf', 'application/pdf', '%PDF'], ['/api/accounts/report?format=xlsx', 'spreadsheetml', 'PK']]) {
    r = await call(u); assert.strictEqual(r.status, 200, u); assert.ok(r.headers.get('content-type').includes(type)); assert.strictEqual(Buffer.from(await r.arrayBuffer()).slice(0, magic.length).toString(), magic); }
  // uploads: log + archive, the original file, delete (= archive) with a reason
  r = await call('/api/uploads?scope=all'); const ups = await r.json(); assert.strictEqual(ups.uploads.length, 2); assert.strictEqual(ups.uploads[1].Status, 'DELETED'); assert.strictEqual(ups.canDelete, true); assert.strictEqual(ups.canDownload, true);
  r = await call('/api/uploads/9/file'); assert.strictEqual(r.status, 200); assert.strictEqual(Buffer.from(await r.arrayBuffer()).toString(), 'PKfile');
  r = await call('/api/uploads/8'); assert.strictEqual((await r.json()).notes.added[0], 'NEW CO');
  r = await call('/api/uploads/9', { method: 'DELETE', headers: J, body: JSON.stringify({}) }); assert.strictEqual(r.status, 400);
  r = await call('/api/uploads/9', { method: 'DELETE', headers: J, body: JSON.stringify({ reason: 'oops' }) }); assert.strictEqual(r.status, 400);
  r = await call('/api/uploads/77', { method: 'DELETE', headers: J, body: JSON.stringify({ reason: 'uploaded the wrong file' }) }); assert.strictEqual(r.status, 404);
  r = await call('/api/uploads/9', { method: 'DELETE', headers: J, body: JSON.stringify({ reason: 'uploaded the wrong file' }) }); const dd = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(dd)); assert.strictEqual(deleted, true); assert.strictEqual(dd.removed.EntriesRepriced, 2);
  r = await fetch(base + '/api/uploads/9', { method: 'DELETE', headers: { ...J, origin: 'http://evil.example', cookie }, body: JSON.stringify({ reason: 'uploaded the wrong file' }) }); assert.strictEqual(r.status, 403);
  // upload: a body that is not a price file is refused with a clear message
  r = await call('/api/upload', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('hello world') }); assert.strictEqual(r.status, 400); assert.ok(/header row|Symbol/.test((await r.json()).error));
  // market data: dropdown list, data, company changes, database map
  r = await call('/api/market/files'); assert.strictEqual((await r.json()).files.length, 2);
  r = await call('/api/market'); assert.strictEqual((await r.json()).rows[0].Symbol, 'ADANENTE.NS');
  r = await call('/api/companies/history'); assert.strictEqual((await r.json()).rows[0].Event, 'ADDED');
  r = await call('/api/db-map'); const dm = await r.json(); assert.strictEqual(dm.database, 'LoanShareDB'); assert.ok(dm.tables.find(t => t.name === 'SecurityMaster').rows === 5);
  r = await call('/api/db-map.sql'); assert.strictEqual(r.status, 200); assert.ok(/LoanShareDB/.test(await r.text()));
  r = await call('/api/quality'); assert.strictEqual((await r.json()).outstandingSource, 'dbo.vw_SV_Outstanding');
  // DATA EDITOR: rows, change (reason + confirmation needed), delete, add a balance; everything lands in the change log
  r = await call('/api/dbedit/meta'); const dm2 = await r.json(); assert.strictEqual(dm2.canEdit, true); assert.ok(dm2.tables.find(t => t.name === 'SecurityMaster').edit.ShareUnit);
  r = await call('/api/dbedit/rows?table=SecurityMaster&br=2'); const er = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(er)); assert.strictEqual(er.rows[0].__key.SrNo, '1'); assert.ok(/^2026-10-30T00:00:00/.test(er.rows[0].__key.Sancdt));
  r = await call('/api/dbedit/rows?table=SecurityMaster'); assert.strictEqual(r.status, 400);                                  // must narrow it down
  r = await call('/api/dbedit/rows?table=UserMaster&q=x'); assert.strictEqual(r.status, 400);                                  // passwords etc. cannot be touched
  const K = er.rows[0].__key; sqlLog.length = 0;
  r = await call('/api/dbedit/update', { method: 'POST', headers: J, body: JSON.stringify({ table: 'SecurityMaster', key: K, set: { ShareUnit: '20' }, reason: 'x', confirmed: true }) }); assert.strictEqual(r.status, 400);       // reason too short
  r = await call('/api/dbedit/update', { method: 'POST', headers: J, body: JSON.stringify({ table: 'SecurityMaster', key: K, set: { ShareUnit: '20' }, reason: 'typing mistake in units' }) }); assert.strictEqual(r.status, 400);  // not confirmed
  r = await call('/api/dbedit/update', { method: 'POST', headers: J, body: JSON.stringify({ table: 'SecurityMaster', key: K, set: { BrCode: '9' }, reason: 'typing mistake in units', confirmed: true }) }); assert.strictEqual(r.status, 400);  // key columns are not editable
  assert.ok(!sqlLog.some(l => /^UPDATE dbo.SecurityMaster/.test(l)), 'nothing was changed by the refused requests');
  r = await call('/api/dbedit/update', { method: 'POST', headers: J, body: JSON.stringify({ table: 'SecurityMaster', key: K, set: { ShareUnit: '20' }, reason: 'typing mistake in units', confirmed: true }) }); const up = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(up));
  const iUpd = sqlLog.findIndex(l => /^UPDATE dbo.SecurityMaster SET/.test(l)), iH = sqlLog.findIndex(l => /^INSERT dbo.SecurityMasterHistory/.test(l)), iL = sqlLog.findIndex(l => /^INSERT dbo.DbChangeLog/.test(l));
  assert.ok(iUpd >= 0 && iH > iUpd && iL > iH, 'update, then entry history, then change log: ' + [iUpd, iH, iL]); assert.ok(/TotShareAmt = @tot/.test(sqlLog[iUpd]) && /ModifiedBy = @mb/.test(sqlLog[iUpd]), 'total follows units x price: ' + sqlLog[iUpd]);
  sqlLog.length = 0;
  r = await call('/api/dbedit/delete', { method: 'POST', headers: J, body: JSON.stringify({ table: 'SecurityMaster', key: K, reason: 'entered by mistake', confirmed: true }) }); assert.strictEqual(r.status, 200, JSON.stringify(await r.clone().json()));
  const seq = ['^INSERT dbo.SecurityMasterHistory', '^INSERT dbo.DbChangeLog', '^SET CONTEXT_INFO 0x504F5254414C44454C', '^DELETE dbo.SecurityMaster', '^SET CONTEXT_INFO 0x0'].map(p => sqlLog.findIndex(l => new RegExp(p).test(l)));
  assert.ok(seq.every((v, i) => v >= 0 && (i === 0 || v > seq[i - 1])), 'delete order: history, change log, marker, delete, marker off: ' + seq);
  r = await call('/api/dbedit/insert', { method: 'POST', headers: J, body: JSON.stringify({ table: 'BalanceFetchingData', values: { BrCode: '2', prd: '028', ac: '1', BalDate: '2026-11-02', BalOs: '15000' }, reason: 'balance missing', confirmed: true }) }); assert.strictEqual(r.status, 200, JSON.stringify(await r.clone().json()));
  r = await call('/api/dbedit/log'); const lg = await r.json(); assert.strictEqual(lg.rows[0].ChangedByName, 'Dummy User'); assert.strictEqual(lg.rows[0].Reason, 'typing mistake');
  // real-time stream: the browser gets a hello event and then change events
  const ac2 = new AbortController(); r = await fetch(base + '/api/stream', { headers: { cookie }, signal: ac2.signal }); assert.strictEqual(r.status, 200); assert.ok(r.headers.get('content-type').startsWith('text/event-stream'));
  const rd = r.body.getReader(); const first = Buffer.from((await rd.read()).value).toString(); assert.ok(/retry:|event: hello/.test(first)); ac2.abort();
  r = await call('/api/auth/logout', { method: 'POST', headers: J, body: '{}' }); assert.strictEqual(r.status, 200);
  srv.close(); console.log('http flow OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
