const crypto = require('crypto');
const { query, vc } = require('./db');
const { audit } = require('./audit');
const cfg = require('./config');
const sha256 = t => crypto.createHash('sha256').update(t).digest('hex');
const tokenOk = t => typeof t === 'string' && /^[a-f0-9]{64}$/.test(t);
const cookieOptions = () => ({ httpOnly: true, secure: cfg.secureCookies, sameSite: 'lax', path: '/', maxAge: cfg.sessionHours * 3600000 });
const NON_CHECKER_GRPCD = new Set(String(process.env.NON_CHECKER_GRPCD || '20').split(',').map(x => Number(x.trim())).filter(Number.isFinite));   // same rule as the Share Security Entry portal: every user except Clerk and ATM Entry may authorize
const canAuthorizeUser = (grpCd, codeDesc) => !NON_CHECKER_GRPCD.has(Number(grpCd)) && !/CLERK|ATM\s*ENTRY/i.test(String(codeDesc || ''));
const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim();
const portalAllowed = (code, grpCd) => (cfg.allowedUsers.size === 0 || cfg.allowedUsers.has(String(code).toUpperCase()))
  && cfg.allowedGroupCodes.has(Number(grpCd));
const canUpload = code => cfg.uploadAll || cfg.uploaders.has(String(code).toUpperCase());

async function createSession(res, userCode, brCode) {
  const token = crypto.randomBytes(32).toString('hex');
  await query('DELETE dbo.SVSession WHERE ExpiresAt<SYSUTCDATETIME()');
  await query('INSERT dbo.SVSession(SessionHash, UsrCode1, UsrBrCode, ExpiresAt) VALUES (@h,@c,@b,DATEADD(hour,@ttl,SYSUTCDATETIME()))', { h: vc(sha256(token), 64), c: vc(userCode, 20), b: brCode, ttl: cfg.sessionHours });
  res.cookie(cfg.cookieName, token, cookieOptions());
}
// SPEED (11-12-2026): the session + UserMaster check of a request is remembered for SESSION_CACHE_MS (default 5000 ms) per session, so a page that makes
// several requests at once asks SQL Server once. Signing out or changing the password forgets it at once; disabling a user takes effect within those seconds.
const SESSION_CACHE_MS = Math.max(0, Math.min(60000, Number(process.env.SESSION_CACHE_MS ?? 5000) || 0));
const sessionCache = new Map();
const forgetSession = h => { if (h) sessionCache.delete(h); };
const forgetUser = code => { const c = String(code || '').trim().toUpperCase(); for (const [h, e] of sessionCache) if (e.row && String(e.row.UsrCode1).trim().toUpperCase() === c) sessionCache.delete(h); };
setInterval(() => { const now = Date.now(); for (const [h, e] of sessionCache) if (now - e.at > SESSION_CACHE_MS) sessionCache.delete(h); }, 60000).unref();
async function sessionRow(h, read) {
  if (!SESSION_CACHE_MS) return read();
  const e = sessionCache.get(h), now = Date.now();
  if (e && now - e.at < SESSION_CACHE_MS) return e.p;
  const p = read(); const entry = { at: now, p, row: null }; sessionCache.set(h, entry);
  p.then(row => { entry.row = row; if (!row) sessionCache.delete(h); }, () => sessionCache.delete(h));
  return p;
}
// Valid session + operative user. UserMaster is re-read on every request, so disabling a user or forcing a reset takes effect at once.
async function auth(req, res, next) {
  try {
    const token = req.cookies?.[cfg.cookieName];
    if (!tokenOk(token)) return res.status(401).json({ error: 'Please sign in.' });
    const h = sha256(token);
    const u = await sessionRow(h, () => query(`SELECT TOP 1 u.UsrCode1, u.UsrName, u.UsrBrCode, u.GrpCd, u.CodeDesc, u.Status, CASE WHEN u.PasswordHash IS NULL OR u.MustResetPassword=1 THEN 1 ELSE 0 END AS MustReset
      FROM dbo.SVSession s JOIN dbo.UserMaster u ON u.UsrCode1=s.UsrCode1 AND u.UsrBrCode=s.UsrBrCode WHERE s.SessionHash=@h AND s.ExpiresAt>SYSUTCDATETIME()`, { h: vc(h, 64) }).then(r => r.recordset[0] || null));
    if (!u || Number(u.Status) !== 1 || !portalAllowed(String(u.UsrCode1).trim(), u.GrpCd)) return res.status(401).json({ error: 'Session expired or user not allowed.' });
    req.user = { userCode: String(u.UsrCode1).trim(), userName: cleanName(u.UsrName), brCode: Number(u.UsrBrCode), grpCd: Number(u.GrpCd), codeDesc: cleanName(u.CodeDesc), canAuthorize: canAuthorizeUser(u.GrpCd, cleanName(u.CodeDesc)), mustReset: !!u.MustReset };
    req.sessionHash = h; next();
  } catch (e) { next(e); }
}
const ready = (req, res, next) => (req.user.mustReset ? res.status(403).json({ error: 'Set a new password first.', mustReset: true }) : next());
async function login(req, res, userCode, brCode) { await createSession(res, userCode, brCode); await audit(req, 'LOGIN', 'UserMaster', userCode); }
async function logout(req, res) {
  forgetSession(req.sessionHash);
  await query('DELETE dbo.SVSession WHERE SessionHash=@h', { h: vc(req.sessionHash, 64) });
  res.clearCookie(cfg.cookieName, { httpOnly: true, secure: cfg.secureCookies, sameSite: 'lax', path: '/' });
  await audit(req, 'LOGOUT', 'UserMaster', req.user?.userCode);
}
const canDelete = code => (cfg.deleteExplicit ? cfg.deleteAll || cfg.deleters.has(String(code).toUpperCase()) : canUpload(code));
const canDbAdmin = code => cfg.dbAdminAll || cfg.dbAdmins.has(String(code).toUpperCase());
const canDbAuthorize = code => cfg.dbAuthorizers.has(String(code).toUpperCase());
module.exports = { forgetSession, forgetUser, canDbAuthorize, canDbAdmin, auth, ready, login, logout, cleanName, portalAllowed, canUpload, canDelete, canAuthorizeUser };
