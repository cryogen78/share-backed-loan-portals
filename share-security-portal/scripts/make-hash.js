/*
  Makes the password HASH to paste into SQL (SSMS) when you want to set a user's password yourself.
  Usage:   npm run make-hash -- "Temp@2026x" AAJ0151        (user code optional; only used to print a ready UPDATE)
  The password is never stored anywhere: the portal only keeps this salted bcrypt hash. Rules the user must meet later: 8+ chars, letter + digit.
*/
const bcrypt = require('bcryptjs');
const pw = process.argv[2], code = process.argv[3] || '<UserCode>';
if (!pw || pw.length < 8 || pw.length > 72 || !/[A-Za-z]/.test(pw) || !/\d/.test(pw)) { console.error('Usage: npm run make-hash -- "<password: 8-72 chars, letter + digit>" [UserCode]'); process.exit(1); }
if (!/^[A-Za-z0-9_.-]{1,20}$/.test(code) && code !== '<UserCode>') { console.error('User code may only contain letters, digits and _ . -'); process.exit(1); }
const hash = bcrypt.hashSync(pw, Math.min(13, Math.max(10, Number(process.env.BCRYPT_COST) || 10)));
console.log(`Hash: ${hash}\n\nPaste in SSMS (LoanShareDB):\nUPDATE dbo.UserMaster SET PasswordHash = N'${hash}', PasswordUpdatedAt = GETDATE(), MustResetPassword = 1\nWHERE UsrCode1 = '${code}';   -- add: AND UsrBrCode = <branch> if the code exists in several branches`);
