/*
  Gives users their OWN random temporary password (they must choose a new one at first sign-in). Replaces the shared default password.

  Usage (run on the portal server; nothing is shown on screen, the passwords go to a CSV file):
    npm run issue-passwords -- --branch 02            one branch (several: --branch 02,05)
    npm run issue-passwords -- --all                  every operative user who has no password yet
    npm run issue-passwords -- --never-logged-in      EVERY active operative user who has NEVER completed a first sign-in (no password yet, OR a temporary password was issued
                                                      but never used). Unused temporary passwords are replaced by a fresh one (the old one stops working). Combine with --branch 02 to limit it.
    npm run issue-passwords -- --user AAJ0151,XYZ001  specific users (also if they already have a password = a support reset)
    add --dry-run to only list who would get one

  --branch / --all only touch users who have NO password yet; users who already chose a password are never changed by them.
  --never-logged-in also renews temporary passwords that nobody has used yet. A user who has already signed in and chosen his own password is NEVER touched by it.
  Every temporary password is single-use: at the first sign-in the portal forces the user to choose a new password; afterwards he can change it any time (Change password, top right).
  The two portals (Share Security and Share Value) share the same users and passwords, so one issue works for both.
  The CSV (out\temp-passwords-<date>.csv) is the only copy: hand each person their own line securely, then DELETE the file.
*/
const fs = require('fs'), path = require('path');
require('dotenv').config();
const { query, vc, closePool } = require('../src/db');
const { issue } = require('./lib-passwords');

const arg = n => { const i = process.argv.indexOf('--' + n); return i < 0 ? null : (process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : true); };
const list = v => String(v === true || v == null ? '' : v).split(',').map(s => s.trim()).filter(Boolean);
const csv = v => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };

(async () => {
  try {
    const all = !!arg('all'), never = !!arg('never-logged-in'), branches = list(arg('branch')), users = list(arg('user')), dry = !!arg('dry-run');
    if (!all && !never && !branches.length && !users.length) throw new Error('Choose who: --never-logged-in | --branch 02 | --all | --user CODE[,CODE]   (add --dry-run to preview)');
    if (branches.some(b => !/^\d{1,2}$/.test(b)) || users.some(u => !/^[A-Za-z0-9_.-]{1,20}$/.test(u))) throw new Error('Invalid branch or user code.');
    const blocked = new Set(String(process.env.BLOCKED_USERCODES || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean));

    const p = {}; let where = 'Status=1';
    // Bulk issuance follows the same employee-group allowlist as portal sign-in.
    // Explicit --user remains available for a deliberate support reset.
    if (!users.length) {
      const groups = String(process.env.ALLOWED_GRPCDS || '90,2,1,42,23,22,20,7,3,4,5,24,21,25,43,45,41')
        .split(',').map(x => Number(x.trim())).filter(Number.isInteger);
      if (groups.length) {
        groups.forEach((g, i) => { p['g' + i] = g; });
        where += ` AND GrpCd IN (${groups.map((_, i) => '@g' + i).join(',')})`;
      }
    }
    if (users.length) { users.forEach((u, i) => { p['u' + i] = vc(u, 20); }); where += ` AND UsrCode1 IN (${users.map((_, i) => '@u' + i)})`; }
    else {
      where += never ? ' AND (PasswordHash IS NULL OR (MustResetPassword=1 AND PasswordUpdatedAt IS NULL))' : ' AND PasswordHash IS NULL';
      if (branches.length) { branches.forEach((b, i) => { p['b' + i] = Number(b); }); where += ` AND UsrBrCode IN (${branches.map((_, i) => '@b' + i)})`; }
    }
    const rows = (await query(`SELECT UsrCode1, UsrName, UsrBrCode, CASE WHEN PasswordHash IS NULL THEN 'no password yet' ELSE 'temporary password not used yet' END AS Why FROM dbo.UserMaster WHERE ${where} ORDER BY UsrBrCode, UsrCode1`, p)).recordset
      .filter(r => !blocked.has(String(r.UsrCode1).trim().toUpperCase()));
    if (!rows.length) { console.log('Nobody matches (users who already have a password are skipped; use --user to reset a specific person).'); return; }
    console.log(`${rows.length} user(s) ${dry ? 'would get' : 'will get'} a temporary password.`);
    if (dry) { for (const r of rows) console.log(`  ${String(r.UsrCode1).trim().padEnd(12)} branch ${String(r.UsrBrCode).padEnd(3)} ${String(r.UsrName || '').replace(/\s+/g, ' ').trim()}  [${r.Why}]`); return; }

    const out = [['UserCode', 'Name', 'Branch', 'TemporaryPassword']];
    for (const r of rows) {
      const code = String(r.UsrCode1).trim(), br = Number(r.UsrBrCode);
      out.push([code, String(r.UsrName || '').replace(/\s+/g, ' ').trim(), br, await issue(code, br)]);
      process.stdout.write('.');
    }
    const dir = path.join(__dirname, '..', 'out'); fs.mkdirSync(dir, { recursive: true });
    const d = new Date(), z = n => String(n).padStart(2, '0');
    const file = path.join(dir, `temp-passwords-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}.csv`);
    fs.writeFileSync(file, '\ufeff' + out.map(r => r.map(csv).join(',')).join('\r\n'), { mode: 0o600 });
    console.log(`\nDone. Temporary passwords saved to:\n  ${file}\nGive each person only their own line, securely (not by e-mail to a group), then DELETE this file.`);
  } catch (e) { console.error('Could not issue passwords:', e.message); process.exitCode = 1; }
  finally { await closePool(); process.exit(); }
})();
