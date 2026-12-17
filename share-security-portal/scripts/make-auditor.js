/*
  Creates (or resets) a READ-ONLY auditor login ("god mode") and prints the SQL for a DBA to run in SSMS on LoanShareDB.
  The portal's own SQL login deliberately cannot create or change auditors, so nothing is written to the database here.

  Usage:
    node scripts/make-auditor.js AUD001 "Internal Audit - Name"
  You are asked for the password (min 10 characters, letters and digits); only its bcrypt hash appears in the SQL.
  Use an Auditor ID that is NOT an employee User Code (the AUD prefix is a good convention).
*/
const readline = require('readline');
const bcrypt = require('bcryptjs');

const id = String(process.argv[2] || '').trim();
const name = String(process.argv[3] || id).trim();
if (!/^[A-Za-z0-9_.-]{3,20}$/.test(id) || !/^[A-Za-z0-9 .,'_-]{1,100}$/.test(name)) {
  console.error('Usage: node scripts/make-auditor.js <AuditorId 3-20 chars: letters, digits, _ . -> "<Display name>"');
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const out = rl.output; let muted = false;
const write = rl._writeToOutput; rl._writeToOutput = function (s) { if (!muted) write.call(rl, s); };
rl.question('Password for ' + id + ' (typing is hidden): ', pw => {
  muted = false; out.write('\n'); rl.close();
  if (pw.length < 10 || pw.length > 72 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) { console.error('Password must be 10-72 characters with at least one letter and one digit.'); process.exit(1); }
  const hash = bcrypt.hashSync(pw, 12);
  const q = s => s.replace(/'/g, "''");
  console.log(`
-- Run in SSMS on LoanShareDB as a DBA (needs sql/09_core_details_and_auditor.sql to have been run once).
USE LoanShareDB;
GO
IF EXISTS (SELECT 1 FROM dbo.PortalAuditor WHERE AuditorId = N'${q(id)}')
    UPDATE dbo.PortalAuditor SET PasswordHash = '${hash}', DisplayName = N'${q(name)}', IsActive = 1 WHERE AuditorId = N'${q(id)}';
ELSE
    INSERT dbo.PortalAuditor (AuditorId, DisplayName, PasswordHash, IsActive) VALUES (N'${q(id)}', N'${q(name)}', '${hash}', 1);
-- To remove access later:  UPDATE dbo.PortalAuditor SET IsActive = 0 WHERE AuditorId = N'${q(id)}';
GO`);
});
muted = true;
