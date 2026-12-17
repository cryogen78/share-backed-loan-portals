process.env.SESSION_CACHE_MS = '0';   // the tests switch the signed-in user between calls: no session cache
// Stand-in database test of DELETE /api/security for AUTHORIZED entries (no SQL Server needed).
process.env.NODE_ENV = 'test'; process.env.ADMIN_USERCODES = 'ADM0001';
const assert = require('assert'), path = require('path'), sqlLib = require('mssql');
const dbPath = require.resolve('../src/db');
let user, row, log;
const fake = async (text, inputs = {}) => {
  const t = text.trim(); log.push(t.slice(0, 60));
  if (/FROM dbo.PortalSession s JOIN/.test(t)) return { recordset: [{ UsrCode1: user.code, UsrName: user.name, UsrBrCode: 2, GrpCd: user.grp, CodeDesc: user.desc, Status: 1, MustReset: 0 }] };
  if (/FROM dbo.SecurityMaster S WITH \(UPDLOCK/.test(t)) return { recordset: row ? [row] : [] };
  return { recordset: [] };
};
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql: sqlLib, query: fake, tx: fn => fn(fake), vc: (value, n = 32) => ({ type: sqlLib.VarChar(n), value }), getPool: async () => ({}), closePool: async () => {}, withRetry: fn => fn(), isConnectFailure: () => false } };
const app = require('../src/server').app || require('../src/server');
const mkRow = (o = {}) => ({ Status: 1, MakerName: 'MAKER01', CheckerName: 'CHECK02', CheckerDate: new Date('2026-10-31T10:00:00Z'), ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2850, TotShareAmt: 28500, ClaimActive: 0, ...o });
(async () => {
  const srv = require('http').createServer(app).listen(0); const base = 'http://127.0.0.1:' + srv.address().port;
  const cookie = 'secportal_session=' + 'a'.repeat(64);
  const del = body => fetch(base + '/api/security', { method: 'DELETE', headers: { 'content-type': 'application/json', origin: base, cookie }, body: JSON.stringify({ br: '02', prd: '028', ac: '1', sr: 1, shareCo: 'ADANI ENTERPRISES LTD', sancdt: '2026-10-30T00:00:00.000Z', ...body }) });
  const run = async (u, r, body) => { user = u; row = r; log = []; const x = await del(body); return { status: x.status, body: await x.json(), log }; };
  const checker = { code: 'EMP0001', name: 'A Checker', grp: 1, desc: 'Manager' }, clerk = { code: 'CLK0001', name: 'A Clerk', grp: 1, desc: 'Clerk' }, admin = { code: 'ADM0001', name: 'Admin', grp: 1, desc: 'Manager' };
  let r = await run(clerk, mkRow(), { reason: 'entered by mistake', confirmed: true }); assert.strictEqual(r.status, 403, JSON.stringify(r.body)); assert.ok(/checker/.test(r.body.error)); assert.ok(!r.log.some(l => /^DELETE dbo.SecurityMaster/.test(l)));
  r = await run(checker, mkRow(), { confirmed: true }); assert.strictEqual(r.status, 400); assert.ok(/reason/i.test(r.body.error));
  r = await run(checker, mkRow(), { reason: 'entered by mistake' }); assert.strictEqual(r.status, 400); assert.ok(/confirm/i.test(r.body.error)); assert.ok(!r.log.some(l => /^DELETE dbo.SecurityMaster/.test(l)));
  r = await run(checker, mkRow(), { reason: 'entered by mistake', confirmed: true }); assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.log.some(l => /^INSERT dbo.SecurityMasterHistory/.test(l)) && r.log.some(l => /^DELETE dbo.SecurityMaster/.test(l)) && r.log.some(l => /INSERT dbo.PortalAuditLog/.test(l)), r.log.join(' | '));
  assert.ok(r.log.findIndex(l => /^INSERT dbo.SecurityMasterHistory/.test(l)) < r.log.findIndex(l => /^DELETE dbo.SecurityMaster/.test(l)), 'history line is written before the row is removed');
  r = await run(checker, mkRow({ CheckerName: 'EMP0001' }), { reason: 'authorized by me, wrong share', confirmed: true }); assert.strictEqual(r.status, 200);   // authorized by the same checker
  r = await run(admin, mkRow(), { reason: 'admin cleanup', confirmed: true }); assert.strictEqual(r.status, 200);
  r = await run(checker, null, { reason: 'entered by mistake', confirmed: true }); assert.strictEqual(r.status, 404);
  // pending entries keep the old rule: only the maker (or an admin)
  r = await run(checker, mkRow({ Status: 0, MakerName: 'SOMEONE' }), { }); assert.strictEqual(r.status, 403);
  r = await run(checker, mkRow({ Status: 0, MakerName: 'EMP0001' }), { }); assert.strictEqual(r.status, 200);
  srv.close(); console.log('authorized-delete rules OK');
})().catch(e => { console.error(e); process.exit(1); });
