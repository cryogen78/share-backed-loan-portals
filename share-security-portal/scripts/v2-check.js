// npm run db-check  (Share Value portal)   /   npm run v2-check  (Share Security portal)
// Connects exactly like the portal does and tells you in plain words what is missing or not allowed. Nothing is written to the database.
require('dotenv').config();
const { query, closePool } = require('../src/db');
const one = async (t, p) => (await query(t, p)).recordset;
(async () => {
  let bad = 0, warn = 0; const say = (ok, m, soft) => { console.log((ok ? 'OK      ' : soft ? 'NOTE    ' : 'PROBLEM ') + m); if (!ok) { if (soft) warn++; else bad++; } };
  const who = (await one('SELECT SUSER_SNAME() AS u, DB_NAME() AS d, @@SERVERNAME AS s'))[0];
  console.log(`Connected as ${who.u} to database ${who.d} on server ${who.s}\n`);
  say(/^LoanShareDB$/i.test(who.d), `database is ${who.d}` + (/^LoanShareDB$/i.test(who.d) ? '' : ' - the shared tables of both portals are in LoanShareDB: set DB_NAME=LoanShareDB in .env'));
  // tables / views: object and the permissions this login needs
  const need = [['UserMaster', 'SELECT'], ['SecurityMaster', 'SELECT'], ['SecurityMasterHistory', 'SELECT'], ['ShareCompany', 'SELECT'], ['ShareCompanyHistory', 'SELECT'], ['ShareCompanyAlias', 'SELECT'], ['ShareMarketValue', 'SELECT'], ['ShareUploadBatch', 'SELECT'],
    ['AccountMarginSnapshot', 'SELECT'], ['DelistedShareReview', 'SELECT'], ['CoreAccount', 'SELECT'], ['CoreSanction', 'SELECT']];
  for (const [t, p] of need) {
    const id = (await one('SELECT OBJECT_ID(@n) AS id', { n: 'dbo.' + t }))[0].id;
    if (!id) { say(false, `dbo.${t} is missing or not visible to ${who.u} - run sql/20_v2_schema.sql, 22_v2_permissions.sql (as administrator)`); continue; }
    const ok = (await one('SELECT HAS_PERMS_BY_NAME(@n, \'OBJECT\', @p) AS h', { n: 'dbo.' + t, p }))[0].h;
    say(!!ok, ok ? `dbo.${t} readable` : `dbo.${t}: no ${p} permission for ${who.u} - run sql/22_v2_permissions.sql`);
  }
  // version 2 columns and procedures
  const c1 = (await one(`SELECT (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareCompany') AND name IN (N'ListingStatus', N'LastPrice', N'DelistedOn')) AS a,
      (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.ShareUploadBatch') AND name IN (N'Status', N'UploadDay', N'FileType', N'DeletedAt')) AS b,
      (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'dbo.AccountMarginSnapshot') AND name IN (N'OutstandingAmt', N'OsLtvPct', N'DelistedValue')) AS c`))[0];
  say(Number(c1.a) === 3 && Number(c1.b) === 4 && Number(c1.c) === 3, Number(c1.a) === 3 && Number(c1.b) === 4 && Number(c1.c) === 3 ? 'version 2 columns are in place' : 'version 2 columns are missing - run sql/20_v2_schema.sql (and 03_outstanding_and_history.sql of the Share Value portal)');
  for (const [pn, hint] of [['usp_SV_SyncCompanies', 'Share Value portal upload'], ['usp_SV_RepriceEntries', 'Share Value portal upload'], ['usp_SV_DeleteUpload', 'deleting an upload'], ['usp_SV_RestoreEntry', 'Restore in both portals']]) {
    const id = (await one('SELECT OBJECT_ID(@n, N\'P\') AS id', { n: 'dbo.' + pn }))[0].id;
    say(!!id, id ? `procedure ${pn} installed` : `procedure ${pn} missing (${hint}) - run sql/21_v2_procedures.sql and 22_v2_permissions.sql`);
    if (id) { const ex = (await one('SELECT HAS_PERMS_BY_NAME(@n, \'OBJECT\', \'EXECUTE\') AS h', { n: 'dbo.' + pn }))[0].h; if (!ex) say(false, `no EXECUTE permission on ${pn} for ${who.u}${pn === 'usp_SV_RestoreEntry' ? '' : ' (only the Share Value portal login needs it)'}`, pn !== 'usp_SV_RestoreEntry'); }
  }
  // outstanding balance source
  const vw = (await one(`SELECT OBJECT_ID(N'dbo.vw_SV_Outstanding') AS v, OBJECT_ID(N'dbo.BalanceFetchingData') AS b`))[0];
  const src = vw.v ? 'dbo.vw_SV_Outstanding' : vw.b ? 'dbo.BalanceFetchingData' : null;
  if (!src) say(false, 'no outstanding-balance source: run sql/23_outstanding_source.sql (step 1 lists the core banking balance columns)', true);
  else {
    try { const o = (await one(`SELECT COUNT(*) AS rows_, (SELECT COUNT(*) FROM (SELECT DISTINCT BrCode, AcNo FROM dbo.SecurityMaster) x WHERE EXISTS (SELECT 1 FROM ${src} b WHERE b.BrCode=x.BrCode AND b.AcNo=x.AcNo)) AS matched, (SELECT COUNT(*) FROM (SELECT DISTINCT BrCode, AcNo FROM dbo.SecurityMaster) y) AS accts FROM ${src}`))[0];
      say(Number(o.matched) > 0, `outstanding source ${src}: ${o.rows_} rows; found for ${o.matched} of ${o.accts} accounts with share entries` + (Number(o.matched) > 0 ? '' : ' - the source has no balance for them: see sql/23_outstanding_source.sql'), true);
    } catch (e) { say(false, `cannot read ${src}: ${e.message} - run sql/22_v2_permissions.sql / 23_outstanding_source.sql`, true); }
  }
  // data
  try {
    const n = (await one(`SELECT (SELECT COUNT(*) FROM dbo.ShareCompany WHERE ListingStatus='LISTED') AS listed, (SELECT COUNT(*) FROM dbo.ShareCompany WHERE ListingStatus='DELISTED') AS delisted,
      (SELECT COUNT(*) FROM dbo.ShareUploadBatch WHERE Status='ACTIVE') AS up, (SELECT COUNT(*) FROM dbo.ShareUploadBatch WHERE Status='DELETED') AS upd, (SELECT COUNT(DISTINCT CAST(BrCode AS VARCHAR(5))+AcNo) FROM dbo.SecurityMaster) AS ac`))[0];
    console.log(`\nCompanies: ${n.listed} listed, ${n.delisted} delisted | uploads: ${n.up} active, ${n.upd} deleted (archived) | accounts with share entries: ${n.ac}`);
    const miss = await one(`SELECT TOP 10 RTRIM(S.ShareCo) AS ShareCo FROM dbo.SecurityMaster S WHERE NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C WHERE C.Name = RTRIM(S.ShareCo)) AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompanyAlias A WHERE RTRIM(A.AliasName) = RTRIM(S.ShareCo)) GROUP BY S.ShareCo`);
    say(!miss.length, miss.length ? `Share Co names in entries that are not in the company list (they get matched by similar name at the next upload, otherwise they stay without a price): ${miss.map(m => m.ShareCo).join('; ')}` : 'every Share Co name in the entries is a company or a known older spelling', true);
  } catch (e) { say(false, 'cannot read the v2 tables yet: ' + e.message); }
  const de = (await one(`SELECT OBJECT_ID(N'dbo.DbChangeLog', N'U') AS id`))[0].id; console.log(de ? 'Data editor: change log table present (set SV_DBADMIN_USERCODES to use the editor).' : 'Data editor: not installed (optional: sql/25_dbedit_changelog.sql).');
  console.log(bad ? `\n${bad} problem(s) found.` : warn ? `\nNo problems; ${warn} note(s) above.` : '\nAll checks passed.'); await closePool(); process.exit(bad ? 1 : 0);
})().catch(e => { console.error('Check failed:', e.message); process.exit(1); });
