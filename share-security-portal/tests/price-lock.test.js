process.env.SESSION_CACHE_MS = '0';   // the tests switch the signed-in user between calls: no session cache
// Stand-in database test of the Share Security portal v2 rules (no SQL Server needed):
// the price of an entry is the latest uploaded price unless a maker / checker types a Share Amt per Share (PRICE_EDITABLE, default true); a typed price can be changed on authorized and waiting
// entries, is marked in the portal, and the next upload overwrites it; share units can be changed; delisted shares are blocked.
process.env.NODE_ENV = 'test'; process.env.ADMIN_USERCODES = 'ADM0001';
const assert = require('assert'), sqlLib = require('mssql');
const dbPath = require.resolve('../src/db');
const D = s => new Date(s);
let user, log = [], priceLast = null, listPx = null, pxList = [];
const fake = async (text, inputs = {}) => {
  const t = text.trim(); log.push({ t, inputs }); const iv = k => (inputs[k] && inputs[k].value !== undefined ? inputs[k].value : inputs[k]);
  if (/FROM dbo.PortalSession s JOIN/.test(t)) return { recordset: [{ UsrCode1: user.code, UsrName: user.name, UsrBrCode: 2, GrpCd: user.grp, CodeDesc: user.desc, Status: 1, MustReset: 0 }] };
  if (/sp_getapplock/.test(t)) return { recordset: [{ rc: 0 }] };
  if (/CONVERT\(varchar\(10\), GETDATE\(\), 120\)/.test(t)) return { recordset: [{ d: '2026-11-02' }] };
  if (/FROM dbo.ShareUploadBatch/.test(t)) return { recordset: [{ UploadId: 9, UploadedAt: D('2026-11-02T14:30:05Z'), UploadedByName: 'Dummy User', FileName: 'a.xlsx', FileType: 'XLSX' }] };
  if (/ListingStatus, LastPrice, LastPriceAt, DelistedOn, AddedOn FROM dbo.ShareCompany/.test(t)) return { recordset: [
    { Symbol: 'ADANENTE.NS', Name: 'ADANI ENTERPRISES LTD', PreviousClose: 2695, PreviousCloseAt: D('2026-11-02T14:30:05Z'), ListingStatus: 'LISTED', LastPrice: 2695, LastPriceAt: D('2026-11-02T14:30:05Z') },
    { Symbol: 'NOPX.NS', Name: 'NO PRICE LTD', ListingStatus: 'LISTED', LastPrice: null },
    { Symbol: 'OLDCO.NS', Name: 'OLD CO LTD', ListingStatus: 'DELISTED', LastPrice: 40, LastPriceAt: D('2026-11-01T10:00:00Z'), DelistedOn: D('2026-11-02T14:30:05Z') }] };
  if (/FROM dbo.ShareMarketValue WHERE SrNo = 0/.test(t)) return { recordset: [{ ShareCo: 'ADANI ENTERPRISES LTD', SharMktVal: 2695, Effdate: D('2026-11-02T14:30:05Z') }] };
  if (/FROM dbo.ShareCompanyAlias$/.test(t)) return { recordset: [] };
  if (/^SELECT L.BrCode, L.AcNo, L.SrNo/.test(t)) return { recordset: [{ BrCode: 2, AcNo: AC, SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, Sancdt: D('2026-10-30T00:00:00Z'), SancAmt: 14250, Status: 1, MakerName: 'M', CheckerName: 'C' }, { BrCode: 2, AcNo: AC, SrNo: 2, ShareCo: 'OLD CO LTD', ShareUnit: 100, ShareAmt: 40, TotShareAmt: 4000, Sancdt: D('2026-10-30T00:00:00Z'), SancAmt: 14250, Status: 1, MakerName: 'M', CheckerName: 'C' }] };
  if (/a.PrdAcctId AS AcNo, RTRIM\(a.LongName\)/.test(t)) return { recordset: [{ BrCode: 2, AcNo: AC, CustName: 'TEST CUSTOMER', CustNo: 5 }] };
  if (/ROW_NUMBER\(\) OVER \(PARTITION BY b.LBrCode/.test(t)) return { recordset: [{ BrCode: 2, AcNo: AC, Lim: 14250 }] };
  if (/FROM dbo.vw_SV_Outstanding o/.test(t)) return { recordset: [{ BrCode: 2, AcNo: AC, BalOs: -12000, BalDate: D('2026-11-01T00:00:00Z') }] };
  if (/CoreAccount/.test(t)) return { recordset: [{ LongName: 'TEST CUSTOMER', CustName: 'TEST CUSTOMER', TotSancLimit: 14250, CustNo: 5, PrdAcctId: AC }] };
  if (/COUNT\(\*\) AS total/.test(t)) return { recordset: [{ total: 0, mine: 0 }] };
  if (/^SELECT TOP\(1\) S.Status, RTRIM\(S.ShareCo\) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt, RTRIM\(S.ClaimedBy\)/.test(t)) return { recordset: priceLast ? [priceLast] : [] };
  if (/^SELECT TOP\(500\) H.HistId, H.BrCode/.test(t)) return { recordset: pxList };
  if (/^UPDATE S SET CheckerName=@me/.test(t)) return { recordset: [{ changed: 1 }] };
  if (/SELECT ISNULL\(MAX\(t.SrNo\)/.test(t)) return { recordset: [{ n: 3 }] };
  if (/ORDER BY S.SrNo, S.Sancdt DESC/.test(t)) return { recordset: [{ ...(listPx || {}), SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, Sancdt: D('2026-10-30T00:00:00Z'), MakerName: 'M', CheckerName: 'C', Status: 1, ClaimActive: 0 }] };
  if (/EarlierVals/.test(t)) return { recordset: [{ Status: 0, MakerName: 'EMP0001', ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2800, TotShareAmt: 28000, ClaimActive: 0, EarlierVals: 1 }] };
  if (/^SELECT TOP\(1\) Status, RTRIM\(ShareCo\) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt FROM dbo.SecurityMaster WITH/.test(t)) return { recordset: [{ Status: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950 }] };
  if (/^SELECT BrCode, AcNo FROM dbo.SecurityMasterHistory WHERE HistId=@i/.test(t)) return { recordset: [{ BrCode: 2, AcNo: '028     000000000000000100000000' }] };
  if (/EXEC dbo.usp_SV_RestoreEntry/.test(t)) return { recordset: [{ BrCode: 2, AcNo: AC, SrNo: 3, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 100, PricePerShare: 2695, TotShareAmt: 269500 }] };
  return { recordset: [] };
};
const AC = '028     ' + '0'.repeat(11) + '00001' + '0'.repeat(8);
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql: sqlLib, query: fake, tx: fn => fake && fn(fake), vc: (value, n = 32) => ({ type: sqlLib.VarChar(n), value }), getPool: async () => ({}), closePool: async () => {}, withRetry: fn => fn(), isConnectFailure: () => false } };
const val = require('../src/valuation'); Object.assign(val.caps, { v2: true, balanceObj: 'dbo.vw_SV_Outstanding' }); val.caps.procs.restore = true;
const app = require('../src/server').app || require('../src/server');
module.exports = { app, setUser: u => { user = u; }, fake, setListPx: v => { listPx = v; }, setPriceLast: v => { priceLast = v; }, setPxList: v => { pxList = v; } };
if (require.main === module) (async () => {
  const srv = require('http').createServer(app).listen(0); const base = 'http://127.0.0.1:' + srv.address().port, cookie = 'secportal_session=' + 'a'.repeat(64);
  const J = { 'content-type': 'application/json', origin: base, cookie };
  const call = async (method, p, body) => { log = []; const r = await fetch(base + p, { method, headers: J, body: body ? JSON.stringify(body) : undefined }); let b = {}; try { b = await r.json(); } catch {} return { status: r.status, body: b, log }; };
  const checker = { code: 'EMP0001', name: 'A Checker', grp: 1, desc: 'Manager' }, clerk = { code: 'CLK0001', name: 'A Clerk', grp: 20, desc: 'Clerk' };
  const acct = { br: '02', prd: '028', ac: '1' };
  user = checker;
  // the dropdown: listed companies with a price only; delisted ones are listed separately; the latest upload date and time is returned for everyone
  let r = await call('GET', '/api/companies'); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.deepStrictEqual(r.body.companies.map(c => c.Name), ['ADANI ENTERPRISES LTD']); assert.strictEqual(r.body.companies[0].Price, 2695);
  assert.deepStrictEqual(r.body.delisted.map(c => c.Name), ['OLD CO LTD']); assert.deepStrictEqual(r.body.noPrice, ['NO PRICE LTD']); assert.strictEqual(r.body.latest.UploadId, 9); assert.strictEqual(r.body.today, '2026-11-02');
  // NEW ENTRY without a typed price: the entry gets the latest uploaded price 2695
  r = await call('POST', '/api/security', { ...acct, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '10' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body)); const ins = r.log.find(l => /^INSERT dbo.SecurityMaster\(/.test(l.t)); assert.strictEqual(ins.inputs.amt.value, 2695, 'no typed price: the uploaded price is used');
  assert.ok(r.body.valuation && r.body.valuation.shareValue === 26950 && r.body.valuation.delistedValue === 4000, 'valuation returned: ' + JSON.stringify(r.body.valuation && { v: r.body.valuation.shareValue, d: r.body.valuation.delistedValue }));
  assert.strictEqual(r.body.valuation.outstanding, 12000); assert.ok(r.body.valuation.osMarginPct != null && r.body.valuation.marginPct != null);
  assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t)));
  // NEW ENTRY with a typed Share Amt per Share (makers and checkers may type it): the typed price is stored and the history says so
  r = await call('POST', '/api/security', { ...acct, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '10', shareAmt: '2500.5' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body)); const insT = r.log.find(l => /^INSERT dbo.SecurityMaster\(/.test(l.t)); assert.strictEqual(insT.inputs.amt.value, 2500.5, 'the typed price is used');
  assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t) && /entered manually: 2500.5/.test(l.inputs.rem.value)), 'history says the price was typed');
  r = await call('POST', '/api/security', { ...acct, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '10', shareAmt: '0' }); assert.strictEqual(r.status, 400); assert.ok(/greater than zero/.test(r.body.error), r.body.error);
  r = await call('POST', '/api/security', { ...acct, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '10', shareAmt: 'abc' }); assert.strictEqual(r.status, 400);
  // a delisted share, a share without a price and a name that is not in the list cannot be entered
  r = await call('POST', '/api/security', { ...acct, shareCo: 'OLD CO LTD', shareUnit: '10' }); assert.strictEqual(r.status, 400); assert.ok(/delisted/.test(r.body.error));
  r = await call('POST', '/api/security', { ...acct, shareCo: 'NO PRICE LTD', shareUnit: '10' }); assert.strictEqual(r.status, 400); assert.ok(/No uploaded price/.test(r.body.error));
  r = await call('POST', '/api/security', { ...acct, shareCo: 'MADE UP LTD', shareUnit: '10' }); assert.strictEqual(r.status, 400); assert.ok(/list/.test(r.body.error));
  // CHANGE OF UNITS on an authorized entry: new record, uploaded price, same units refused, delisted refused
  r = await call('POST', '/api/security/revalue', { ...acct, sr: 1, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '25' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body)); const rv = r.log.find(l => /^INSERT dbo.SecurityMaster\(/.test(l.t)); assert.strictEqual(Number(rv.inputs.unit), 25); assert.strictEqual(rv.inputs.amt.value, 2695); assert.ok(/units/.test(r.body.message));
  r = await call('POST', '/api/security/revalue', { ...acct, sr: 1, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '25', shareAmt: '5' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body)); const rv2 = r.log.find(l => /^INSERT dbo.SecurityMaster\(/.test(l.t)); assert.strictEqual(rv2.inputs.amt.value, 5, 'typed price used when units change');
  r = await call('POST', '/api/security/revalue', { ...acct, sr: 1, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '10' }); assert.strictEqual(r.status, 400); assert.ok(/already 10/.test(r.body.error));
  // EDIT of a pending later valuation: the units can be changed (before: fixed), the price is the uploaded price (the stored 2800 is replaced)
  r = await call('PUT', '/api/security', { ...acct, oldSr: 1, oldShareCo: 'ADANI ENTERPRISES LTD', sancdt: '2026-11-02T10:00:00.000Z', shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '40' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body)); const up = r.log.find(l => /^UPDATE dbo.SecurityMaster SET ShareCo=@newco/.test(l.t)); assert.strictEqual(Number(up.inputs.unit), 40); assert.strictEqual(up.inputs.amt.value, 2695, 'no typed price: the uploaded price replaces the stored 2800');
  r = await call('PUT', '/api/security', { ...acct, oldSr: 1, oldShareCo: 'ADANI ENTERPRISES LTD', sancdt: '2026-11-02T10:00:00.000Z', shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '40', shareAmt: '2750' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body)); const up2 = r.log.find(l => /^UPDATE dbo.SecurityMaster SET ShareCo=@newco/.test(l.t)); assert.strictEqual(up2.inputs.amt.value, 2750, 'typed price used when a waiting entry is edited');
  assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t) && /changed manually from 2800 to 2750/.test(l.inputs.rem.value)), 'edit history names the manual change');
  // valuation for the account screen, checker restore, delisted list and decision, overview
  r = await call('GET', '/api/security?' + new URLSearchParams(acct)); assert.strictEqual(r.status, 200); assert.ok(r.body.valuation && r.body.valuation.lines.find(l => l.Delisted));
  r = await call('POST', '/api/security/restore', { histId: 5 }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.ok(/pending entry/.test(r.body.message));
  r = await call('GET', '/api/delisted'); assert.strictEqual(r.body.lines.length, 1); assert.strictEqual(r.body.lines[0].ShareCo, 'OLD CO LTD'); assert.strictEqual(r.body.lines[0].LastRecordedValue, 4000); assert.strictEqual(r.body.canDecide, true);
  r = await call('POST', '/api/delisted/review', { br: 2, acNo: AC, sr: 2, decision: 'KEEP_EXCLUDED' }); assert.strictEqual(r.status, 400);
  r = await call('POST', '/api/delisted/review', { br: 2, acNo: AC, sr: 2, decision: 'KEEP_EXCLUDED', note: 'borrower will replace the share' }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.ok(r.log.some(l => /^INSERT dbo.DelistedShareReview/.test(l.t)));
  r = await call('GET', '/api/overview'); assert.notStrictEqual(r.status, 200, 'the all-share-security consolidated overview was removed');
  // AUTHORIZE: a typed price (2800) may differ from the uploaded price (2695) - the checker sees both; PRICE_EDITABLE=false brings the old guard back
  const authBody = { br: 2, ac: AC, sancdt: '2026-11-02T10:00:00.000Z', sr: 1, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: 10 };
  r = await call('POST', '/api/authorizations/authorize', { ...authBody, shareAmt: 2800, totShareAmt: 28000 }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.ok(r.log.some(l => /^UPDATE S SET CheckerName/.test(l.t)), 'a typed price is authorized');
  const cfg = require('../src/config'); cfg.priceEditable = false;
  r = await call('POST', '/api/authorizations/authorize', { ...authBody, shareAmt: 2800, totShareAmt: 28000 }); assert.strictEqual(r.status, 409, JSON.stringify(r.body)); assert.ok(/latest uploaded price/.test(r.body.error), r.body.error);
  assert.ok(!r.log.some(l => /^UPDATE S SET CheckerName/.test(l.t)), 'PRICE_EDITABLE=false: nothing is authorized at a price other than the uploaded one');
  r = await call('POST', '/api/security', { ...acct, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: '10', shareAmt: '2500' }); assert.strictEqual(r.status, 403, JSON.stringify(r.body)); assert.ok(/switched off/.test(r.body.error));
  r = await call('POST', '/api/security/price', { ...acct, sr: 1, shareCo: 'ADANI ENTERPRISES LTD', shareAmt: '2500' }); assert.strictEqual(r.status, 403);
  cfg.priceEditable = true;
  r = await call('POST', '/api/authorizations/authorize', { ...authBody, shareAmt: 2695, totShareAmt: 26950 }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.ok(r.log.some(l => /^UPDATE S SET CheckerName/.test(l.t)));
  // CHANGE THE SHARE AMT PER SHARE of a line (every maker and every checker; clerks too)
  const line = { ...acct, sr: 1, shareCo: 'ADANI ENTERPRISES LTD' };
  const last = (o = {}) => ({ Status: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, ClaimedBy: null, ClaimActive: 0, ...o });
  user = clerk;
  priceLast = last();   // authorized: a NEW waiting record at the new price; the authorized one stays
  r = await call('POST', '/api/security/price', { ...line, shareAmt: '2600.25' }); assert.strictEqual(r.status, 201, JSON.stringify(r.body)); assert.ok(/earlier authorized record is kept/.test(r.body.message));
  const np = r.log.find(l => /^INSERT dbo.SecurityMaster\(/.test(l.t)); assert.ok(np, 'a new record is inserted'); assert.strictEqual(np.inputs.amt.value, 2600.25); assert.strictEqual(Number(np.inputs.unit), 10);
  assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t) && l.inputs.act.value === 'REVALUED' && /changed manually from 2695 to 2600.25/.test(l.inputs.rem.value)), 'history: who, when and old -> new');
  assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t) && l.inputs.by.value === 'CLK0001'), 'the person who changed the price is recorded');
  priceLast = last({ Status: 0 });   // waiting: changed in place, nobody has taken it
  r = await call('POST', '/api/security/price', { ...line, shareAmt: '2700' }); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const upd = r.log.find(l => /^UPDATE S SET ShareAmt=@amt/.test(l.t)); assert.ok(upd && upd.inputs.amt.value === 2700 && /ClaimedBy=NULL/.test(upd.t), 'waiting entry changed in place');
  assert.ok(!r.log.some(l => /^INSERT dbo.SecurityMaster\(/.test(l.t)), 'no new record for a waiting entry'); assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t) && l.inputs.act.value === 'EDITED'));
  priceLast = last({ Status: 0, ClaimActive: 1, ClaimedBy: 'EMP0001' });   // taken by another checker: refused
  r = await call('POST', '/api/security/price', { ...line, shareAmt: '2700' }); assert.strictEqual(r.status, 409, JSON.stringify(r.body)); assert.ok(/taken this entry/.test(r.body.error));
  priceLast = last({ Status: 0, ClaimActive: 1, ClaimedBy: 'CLK0001' });   // taken by the same person: allowed (the hold is released by the change)
  r = await call('POST', '/api/security/price', { ...line, shareAmt: '2700' }); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  priceLast = last(); r = await call('POST', '/api/security/price', { ...line, shareAmt: '2695' }); assert.strictEqual(r.status, 400); assert.ok(/already 2695/.test(r.body.error), r.body.error);   // same price
  r = await call('POST', '/api/security/price', { ...line, shareAmt: '0' }); assert.strictEqual(r.status, 400);
  r = await call('POST', '/api/security/price', { ...line, shareAmt: '' }); assert.strictEqual(r.status, 400);
  priceLast = last({ ShareCo: 'OLD CO LTD' }); r = await call('POST', '/api/security/price', { ...line, shareCo: 'OLD CO LTD', shareAmt: '10' }); assert.strictEqual(r.status, 400); assert.ok(/delisted/.test(r.body.error), r.body.error);   // delisted: refused
  priceLast = null; r = await call('POST', '/api/security/price', { ...line, shareAmt: '2700' }); assert.strictEqual(r.status, 404);
  // the markers: a price changed by an upload shows the upload's number, date and time; a typed price shows who and when
  user = checker; priceLast = null;
  require('./price-lock.test.js').setListPx({ PxAt: D('2026-11-16T14:30:05Z'), PxBy: 'UPL0001', PxByName: 'Uploader', PxOld: 2600, PxRemarks: 'Price update from upload #9' });
  r = await call('GET', '/api/security?' + new URLSearchParams(acct)); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  let pc = r.body.rows[0].PriceChange; assert.ok(pc && pc.kind === 'UPLOAD' && pc.uploadId === 9 && pc.old === 2600 && pc.now === 2695 && pc.by === 'Uploader', JSON.stringify(pc)); assert.strictEqual(r.body.rows[0].PxRemarks, undefined, 'raw marker columns are not sent');
  require('./price-lock.test.js').setListPx({ PxAt: D('2026-11-16T15:00:00Z'), PxBy: 'CLK0001', PxByName: 'A Clerk', PxOld: 2695, PxRemarks: 'Share Amt per Share changed manually from 2695 to 2600' });
  r = await call('GET', '/api/security?' + new URLSearchParams(acct)); pc = r.body.rows[0].PriceChange; assert.ok(pc && pc.kind === 'MANUAL' && pc.byCode === 'CLK0001', JSON.stringify(pc));
  require('./price-lock.test.js').setListPx({ PxAt: D('2026-11-16T15:00:00Z'), PxBy: 'CLK0001', PxByName: 'A Clerk', PxOld: 2695, PxRemarks: null });
  r = await call('GET', '/api/security?' + new URLSearchParams(acct)); assert.strictEqual(r.body.rows[0].PriceChange, null, 'any other change carries no price marker');
  require('./price-lock.test.js').setListPx(null);
  // the list of recent price changes (for verification)
  pxList = [{ HistId: 7, BrCode: 2, AcNo: AC, SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', Action: 'REVALUED', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, OldShareAmt: 2600, OldTotShareAmt: 26000, Remarks: 'Price update from upload #9', ActionBy: 'UPL0001', ActionByName: 'Uploader', ActionAt: D('2026-11-16T14:30:05Z'), Status: 1 },
    { HistId: 8, BrCode: 2, AcNo: AC, SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', Action: 'EDITED', ShareUnit: 10, ShareAmt: 2700, TotShareAmt: 27000, OldShareAmt: 2695, OldTotShareAmt: 26950, Remarks: 'Share Amt per Share changed manually from 2695 to 2700', ActionBy: 'CLK0001', ActionByName: 'A Clerk', ActionAt: D('2026-11-16T15:00:00Z'), Status: 0 }];
  r = await call('GET', '/api/price-changes?days=7'); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.deepStrictEqual(r.body.rows.map(x => x.Kind), ['UPLOAD', 'MANUAL']); assert.strictEqual(r.body.rows[0].UploadId, 9); assert.strictEqual(r.body.days, 7);
  assert.strictEqual(r.log.find(l => /^SELECT TOP\(500\) H.HistId/.test(l.t)).inputs.days, 7); pxList = [];
  user = clerk; r = await call('POST', '/api/security/restore', { histId: 5 }); assert.strictEqual(r.status, 403);
  r = await call('POST', '/api/delisted/review', { br: 2, acNo: AC, sr: 2, decision: 'UNDER_REVIEW' }); assert.strictEqual(r.status, 403);
  user = checker; const ac2 = new AbortController(); const rs = await fetch(base + '/api/stream', { headers: { cookie }, signal: ac2.signal }); assert.strictEqual(rs.status, 200); assert.ok(rs.headers.get('content-type').startsWith('text/event-stream')); ac2.abort();
  srv.close(); console.log('price-lock / valuation rules OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
