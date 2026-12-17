/*
  Go-live checklist.   npm run preflight
  Checks .env, the database connection and permissions, and looks for passwords left in project files. Changes nothing.
  Exit code 1 when something must be fixed (marked [FAIL]); [WARN] means "should fix".
*/
const fs = require('fs'), path = require('path');
const cfg = require('../src/config');
const { query, closePool } = require('../src/db');

const root = path.join(__dirname, '..'); let fails = 0, warns = 0;
const ok = m => console.log('  [ OK ] ' + m), warn = m => { warns++; console.log('  [WARN] ' + m); }, fail = m => { fails++; console.log('  [FAIL] ' + m); };
const env = process.env, weak = /pass|123|admin|welcome|qwerty|letmein|samplel|Sample|sa$/i;

function scanForSecrets() {
  const hits = [], skip = new Set(['node_modules', 'out', '.git']);
  const pat = /((password|pwd)\s*[=:]\s*N?['"]?(?!<|\*|your|changeme|xxx)[^\s'";,)]{6,})|(PWDCOMPARE\s*\(\s*N?')/i, ignore = /PasswordHash|PasswordUpdatedAt|MustResetPassword|DEFAULT_PASSWORD=Welcome|policy|password:\s*\(|new password|your password|current password|temporary password|first-login|reset-password|issue-passwords/i;
  (function walk(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (skip.has(f.name)) continue;
      const p = path.join(dir, f.name);
      if (f.isDirectory()) { walk(p); continue; }
      const rel = path.relative(root, p);
      if (/password[^/\\]*\.txt$/i.test(f.name)) hits.push(`${rel} (a file of passwords)`);
      if (!/\.(sql|txt|md|ps1|bat|cmd|example)$/i.test(f.name)) continue;
      fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line, i) => { if (pat.test(line) && !ignore.test(line)) hits.push(`${rel}:${i + 1}`); });
    }
  })(root);
  return hits;
}

(async () => {
  console.log('\nSettings (.env)');
  cfg.production ? ok('NODE_ENV=production') : fail('NODE_ENV must be "production" (otherwise users see technical error text).');
  cfg.httpsEnabled || cfg.trustProxy ? ok(cfg.httpsEnabled ? 'HTTPS certificate configured' : `TLS proxy in front (TRUST_PROXY=${cfg.trustProxy})`) : fail('No HTTPS: passwords and session cookies travel in clear text. Configure HTTPS_PFX_FILE or a TLS proxy (deploy/README-DEPLOY.md).');
  cfg.secureCookies ? ok('Session cookies are marked Secure') : warn('Session cookies are not Secure (acceptable only without HTTPS on a closed network).');
  cfg.allowDefaultPassword ? fail('ALLOW_DEFAULT_PASSWORD=true: the shared default password lets anyone sign in as a not-yet-activated user. Use npm run issue-passwords and set it to false.') : ok('Shared default password is switched off');
  if (cfg.allowDefaultPassword && (cfg.defaultPassword === 'CHANGE_ME' || weak.test(cfg.defaultPassword))) fail('DEFAULT_PASSWORD is guessable / still the example value.');
  if (String(env.DB_AUTH || 'windows').toLowerCase() === 'sql') {
    if (!env.DB_PASSWORD || env.DB_PASSWORD.length < 12 || weak.test(env.DB_PASSWORD)) fail('DB_PASSWORD is short or guessable. Change the portal_app SQL login password (ALTER LOGIN) and .env.');
    else ok('DB_PASSWORD looks strong (confirm it was changed after it was last shared or emailed)');
    if (/^(sa|admin|administrator)$/i.test(env.DB_USER || '')) fail(`DB_USER is "${env.DB_USER}": use the least-privilege portal_app login.`);
  } else ok('Database uses Windows authentication');
  cfg.poolMax * cfg.workers > 100 ? warn(`DB_POOL_MAX x WORKERS = ${cfg.poolMax * cfg.workers} connections: more than SQL Server needs for this portal.`) : ok(`Database connections: up to ${cfg.poolMax} per process x ${cfg.workers} process(es)`);
  ok(`Password hashing cost ${cfg.bcryptCost}, ${cfg.hashConcurrency} at a time, per-user limit ${cfg.rateLimitPerMin} requests/minute`);

  console.log('\nProject files');
  const hits = scanForSecrets();
  hits.length ? warn(`Passwords may be stored in: ${hits.join(', ')} - remove or mask them before sharing or backing up this folder, and change any password that was shared.`) : ok('No passwords found in project files');

  console.log('\nDatabase');
  try {
    const v = (await query('SELECT DB_NAME() AS db, SUSER_SNAME() AS login, CAST(SERVERPROPERTY(\'ProductVersion\') AS varchar(30)) AS ver')).recordset[0];
    ok(`Connected to ${v.db} as ${v.login} (SQL Server ${v.ver})`);
    if (/^10\./.test(v.ver)) warn('SQL Server 2008 / 2008 R2 is out of support and cannot use modern TLS: keep it on a restricted network segment and plan an upgrade.');
    const perm = async (obj, p) => Number((await query('SELECT ISNULL(HAS_PERMS_BY_NAME(@o, \'OBJECT\', @p),0) AS ok', { o: obj, p })).recordset[0].ok) === 1;
    for (const [obj, p, why] of [['dbo.CoreAccount', 'SELECT', 'run sql/09_core_details_and_auditor.sql'], ['dbo.CoreSanction', 'SELECT', 'run sql/09_core_details_and_auditor.sql'],
      ['dbo.SecurityMaster', 'DELETE', 'run sql/08_delete_support.sql'], ['dbo.PortalAuditor', 'SELECT', 'run sql/09_core_details_and_auditor.sql'], ['dbo.PortalAuditorSession', 'INSERT', 'run sql/09_core_details_and_auditor.sql']])
      (await perm(obj, p)) ? ok(`${p} on ${obj}`) : fail(`Missing ${p} on ${obj}: ${why}.`);
    const upd = (await perm('dbo.PortalAuditLog', 'UPDATE')) || (await perm('dbo.PortalAuditLog', 'DELETE')) || (await perm('dbo.SecurityMasterHistory', 'DELETE'));
    upd ? fail('The portal login can change or delete the audit log / history. It must only be able to INSERT and SELECT them (sql/03_permissions.sql).') : ok('Audit log and history cannot be altered by the portal login');
    const u = (await query('SELECT COUNT(*) AS total, SUM(CASE WHEN PasswordHash IS NULL THEN 1 ELSE 0 END) AS pending FROM dbo.UserMaster WHERE Status=1')).recordset[0];
    Number(u.pending) ? warn(`${u.pending} of ${u.total} operative users have no password yet (they cannot sign in): run  npm run issue-passwords -- --all  (or --branch 02).`) : ok(`All ${u.total} operative users have their own password`);
    const a = (await query('SELECT COUNT(*) AS n FROM dbo.PortalAuditor WHERE IsActive=1').catch(() => ({ recordset: [{ n: 0 }] }))).recordset[0];
    Number(a.n) ? ok(`${a.n} active auditor login(s)`) : warn('No auditor login yet: node scripts/make-auditor.js AUD001 "Internal Audit"');
  } catch (e) { fail('Cannot query the database: ' + e.message); }

  console.log(`\n${fails ? fails + ' item(s) to FIX' : 'No blocking problems'}${warns ? `, ${warns} warning(s)` : ''}.\n`);
  await closePool(); process.exit(fails ? 1 : 0);
})();
