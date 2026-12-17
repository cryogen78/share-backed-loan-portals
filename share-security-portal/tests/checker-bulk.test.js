process.env.SESSION_CACHE_MS = '0';   // the tests switch the signed-in user between calls: no session cache
// Stand-in database test of the checker's bulk work and of the delete-with-reason + maker note (no SQL Server needed).
process.env.NODE_ENV = 'test';
const assert = require('assert'), sqlLib = require('mssql');
const dbPath = require.resolve('../src/db');
let user, log, changed, found, notices;
const fake = async (text, inputs = {}) => {
  const t = text.trim(); log.push({ t, inputs });
  if (/FROM dbo.PortalSession s JOIN/.test(t)) return { recordset: [{ UsrCode1: user.code, UsrName: user.name, UsrBrCode: 2, GrpCd: user.grp, CodeDesc: user.desc, Status: 1, MustReset: 0 }] };
  if (/OBJECT_ID\(N'dbo.SecurityDeleteNotice'/.test(t)) return { recordset: [{ id: 12345 }] };
  if (/@@ROWCOUNT AS changed/.test(t)) return { recordset: [{ changed }] };
  if (/FROM dbo.SecurityMaster S WITH \(UPDLOCK/.test(t)) return { recordset: found ? [{ MakerName: 'MAKER01', ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2596.4, TotShareAmt: 25964 }] : [] };
  if (/FROM dbo.SecurityDeleteNotice WHERE/.test(t)) return { recordset: notices };
  return { recordset: [] };
};
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { sql: sqlLib, query: fake, tx: fn => fn(fake), vc: (value, n = 32) => ({ type: sqlLib.VarChar(n), value }), getPool: async () => ({}), closePool: async () => {}, withRetry: fn => fn(), isConnectFailure: () => false } };
const app = require('../src/server').app || require('../src/server');
(async () => {
  const srv = require('http').createServer(app).listen(0); const base = 'http://127.0.0.1:' + srv.address().port, cookie = 'secportal_session=' + 'a'.repeat(64);
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, cookie }, body: JSON.stringify(body) });
  const item = sr => ({ br: 2, ac: '0000000000000000000000000000' .slice(0, 28) + String(sr).padStart(4, '0'), sancdt: '2026-12-02T10:00:00.000Z', sr, shareCo: 'ADANI ENTERPRISES LTD', shareUnit: 10, shareAmt: 2596.4, totShareAmt: 25964 });
  const run = async (u, body, o = {}) => { user = u; log = []; changed = o.changed ?? 1; found = o.found ?? true; const x = await post('/api/authorizations/bulk', body); return { status: x.status, body: await x.json(), log }; };
  const checker = { code: 'EMP0001', name: 'A Checker', grp: 1, desc: 'Manager' }, clerk = { code: 'CLK0001', name: 'A Clerk', grp: 1, desc: 'Clerk' };

  // a clerk is not a checker
  let r = await run(clerk, { action: 'take', items: [item(1)] }); assert.strictEqual(r.status, 403);
  // nothing selected / too many
  r = await run(checker, { action: 'take', items: [] }); assert.strictEqual(r.status, 400);
  // take + authorize of three entries at once: three transactions' worth of SQL, three history lines each kind
  r = await run(checker, { action: 'takeauthorize', items: [item(1), item(2), item(3)] }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.done, 3); assert.strictEqual(r.body.failed, 0);
  assert.strictEqual(r.log.filter(l => /^UPDATE S SET ClaimedBy=@me/.test(l.t)).length, 3); assert.strictEqual(r.log.filter(l => /Status=1/.test(l.t)).length, 3);
  assert.ok(r.log.filter(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t)).length >= 6, 'CLAIMED and AUTHORIZED history lines');
  // authorize needs the values the checker saw
  r = await run(checker, { action: 'authorize', items: [{ ...item(1), shareUnit: undefined }] }); assert.strictEqual(r.body.failed, 1); assert.ok(/values/.test(r.body.results[0].error));
  // an entry that cannot be done does not stop the others (nothing changed in the database -> reported per entry)
  r = await run(checker, { action: 'take', items: [item(1), item(2)] }, { changed: 0 }); assert.strictEqual(r.status, 200); assert.strictEqual(r.body.failed, 2); assert.ok(/No longer available/.test(r.body.results[0].error));
  r = await run(checker, { action: 'release', items: [item(1)] }, { changed: 0 }); assert.strictEqual(r.body.failed, 1);
  // DELETE: a reason is compulsory
  r = await run(checker, { action: 'delete', items: [item(1)] }); assert.strictEqual(r.status, 400); assert.ok(/reason/i.test(r.body.error));
  r = await run(checker, { action: 'delete', reason: 'no', items: [item(1)] }); assert.strictEqual(r.status, 400);
  assert.ok(!r.log.some(l => /^DELETE dbo.SecurityMaster/.test(l.t)));
  // DELETE with a reason: history line first, note for the maker, then the row goes
  r = await run(checker, { action: 'delete', reason: 'Wrong share company, maker typed the wrong ISIN', items: [item(5), item(6)] }); assert.strictEqual(r.status, 200, JSON.stringify(r.body)); assert.strictEqual(r.body.done, 2);
  const idx = re => r.log.findIndex(l => re.test(l.t));
  assert.ok(idx(/^INSERT dbo.SecurityMasterHistory/) >= 0 && idx(/^INSERT dbo.SecurityMasterHistory/) < idx(/^INSERT dbo.SecurityDeleteNotice/) && idx(/^INSERT dbo.SecurityDeleteNotice/) < idx(/^DELETE dbo.SecurityMaster/), 'history, then the note, then the delete');
  const hist = r.log.find(l => /^INSERT dbo.SecurityMasterHistory/.test(l.t)); assert.ok(/Deleted by checker A Checker: Wrong share company/.test(hist.inputs.rem.value), 'the reason is in the history line');
  const note = r.log.find(l => /^INSERT dbo.SecurityDeleteNotice/.test(l.t)); assert.strictEqual(note.inputs.mk.value, 'MAKER01'); assert.strictEqual(note.inputs.me.value, 'EMP0001'); assert.ok(/Wrong share company/.test(note.inputs.rsn.value));
  assert.strictEqual(r.log.filter(l => /^DELETE dbo.SecurityMaster/.test(l.t)).length, 2);
  assert.ok(r.log.some(l => /INSERT dbo.PortalAuditLog/.test(l.t)));
  // an entry that is not deletable by this checker (his own / taken by another / already authorized) is refused and keeps its row
  r = await run(checker, { action: 'delete', reason: 'wrong entry', items: [item(7)] }, { found: false }); assert.strictEqual(r.body.failed, 1); assert.ok(!r.log.some(l => /^DELETE dbo.SecurityMaster/.test(l.t)) && !r.log.some(l => /^INSERT dbo.SecurityDeleteNotice/.test(l.t)));
  // the maker's notes
  user = clerk; log = []; notices = [{ NoticeId: 1, SeenAt: null, Reason: 'Wrong share company' }, { NoticeId: 2, SeenAt: new Date() }];
  let x = await fetch(base + '/api/notices', { headers: { cookie } }); let d = await x.json(); assert.strictEqual(x.status, 200); assert.strictEqual(d.unread, 1); assert.strictEqual(d.rows.length, 2);
  assert.ok(log.some(l => /RTRIM\(MakerCode\)=@me/.test(l.t) && l.inputs.me.value === 'CLK0001'), 'a user only sees the notes addressed to him');
  log = []; x = await post('/api/notices/ack', { ids: [1] }); assert.strictEqual(x.status, 200); assert.ok(log.some(l => /^UPDATE dbo.SecurityDeleteNotice SET SeenAt/.test(l.t) && /NoticeId IN \(1\)/.test(l.t) && /RTRIM\(MakerCode\)=@me/.test(l.t)));
  x = await post('/api/notices/ack', { ids: ['1); DROP TABLE x;--'] }); assert.strictEqual(x.status, 400);
  srv.close(); console.log('checker bulk + delete-with-reason + maker notes OK');
})().catch(e => { console.error(e); process.exit(1); });
