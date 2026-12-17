// Shared by issue-passwords.js and reset-password.js: unique, random, single-use temporary passwords (the user must choose their own at first sign-in).
const crypto = require('crypto');
const { tx, vc } = require('../src/db');
const hasher = require('../src/hash');

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz', DIGITS = '23456789'; // no look-alikes: I l 1 O 0
function tempPassword(len = 10) {
  for (;;) {
    let p = ''; const all = LETTERS + DIGITS;
    for (let i = 0; i < len; i++) p += all[crypto.randomInt(all.length)];
    if (/[A-Za-z]/.test(p) && /\d/.test(p)) return p;
  }
}
// Sets a fresh temporary password (hashed) and forces a change at the next sign-in; ends all of that user's open sessions.
async function issue(code, branch) {
  const plain = tempPassword(), hash = await hasher.hash(plain);
  await tx(async q => {
    await q('UPDATE dbo.UserMaster SET PasswordHash=@h, PasswordUpdatedAt=NULL, MustResetPassword=1 WHERE UsrCode1=@c AND UsrBrCode=@b', { h: hash, c: vc(code, 20), b: branch });
    await q('DELETE dbo.PortalSession WHERE UsrCode1=@c AND UsrBrCode=@b', { c: vc(code, 20), b: branch });
  });
  return plain;
}
module.exports = { tempPassword, issue };
