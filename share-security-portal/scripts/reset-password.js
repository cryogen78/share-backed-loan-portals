/*
  Support reset for ONE user: gives a new random temporary password (shown once on screen) and forces a change at the next sign-in.
  Usage:
    npm run reset-password -- AAJ0151
    npm run reset-password -- AAJ0151 01        (branch code when the User Code exists in several branches)
  For many users at once use:  npm run issue-passwords
  This script does not drop tables or delete employee records.
*/
require('dotenv').config();
const { query, vc, closePool } = require('../src/db');
const { issue } = require('./lib-passwords');

(async () => {
  try {
    const code = String(process.argv[2] || '').trim(), branchArg = String(process.argv[3] || '').trim();
    if (!/^[A-Za-z0-9_.-]{1,20}$/.test(code)) throw new Error('Usage: npm run reset-password -- <UsrCode1> [UsrBrCode]');
    if (branchArg && !/^\d{1,2}$/.test(branchArg)) throw new Error('UsrBrCode must contain 1 or 2 digits.');
    const params = { c: vc(code, 20) }; let sqlText = 'SELECT UsrCode1, UsrBrCode FROM dbo.UserMaster WHERE UsrCode1=@c';
    if (branchArg) { sqlText += ' AND UsrBrCode=@b'; params.b = Number(branchArg); }
    const users = (await query(sqlText, params)).recordset || [];
    if (!users.length) throw new Error(`No matching user found for code "${code}"${branchArg ? ` in branch ${branchArg}` : ''}.`);
    if (users.length > 1) throw new Error(`User code "${code}" exists in several branches (${users.map(u => u.UsrBrCode).join(', ')}). Specify the branch code.`);
    const branch = Number(users[0].UsrBrCode), pw = await issue(code, branch);
    console.log(`${code} (branch ${branch}): password reset.\nTemporary password (shown once): ${pw}\nGive it to the user personally; they must choose a new password at first sign-in.`);
  } catch (e) { console.error('Could not reset:', e.message); process.exitCode = 1; }
  finally { await closePool(); process.exit(); }
})();
