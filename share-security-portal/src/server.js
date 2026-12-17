require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const { query, sql, getPool, tx, vc, closePool } = require('./db');
const { forgetUser, auth, ready, login, logout, cleanName, canAuthorizeUser } = require('./auth');
const { audit } = require('./audit');
const cfg = require('./config');
const hasher = require('./hash');
const pulse = require('./pulse');
const cache = require('./cache');
const val = require('./valuation');
const hist = require('./events');

const DEFAULT_PASSWORD = cfg.defaultPassword;
// The shared default password is OFF unless ALLOW_DEFAULT_PASSWORD=true (users then get individual temporary passwords: npm run issue-passwords).
if (cfg.allowDefaultPassword && DEFAULT_PASSWORD.length < 10) { console.error('ALLOW_DEFAULT_PASSWORD=true needs a DEFAULT_PASSWORD of at least 10 characters in .env.'); process.exit(1); }
const ALL_BRANCHES_BRCODE = Number(process.env.ALL_BRANCHES_BRCODE || 99);
const BLOCKED = new Set(String(process.env.BLOCKED_USERCODES || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean));
const FAIL_WINDOW_MIN = cfg.failWindowMin;


// A missing .env is the most common start-up problem: without it the portal uses the WINDOWS login of the person running it (and the connection fails).
(() => { const fs = require('fs'), pth = require('path'), envFile = pth.join(__dirname, '..', '.env');
  if (!fs.existsSync(envFile)) console.error(`\n*** There is no .env file in ${pth.join(__dirname, '..')}. Copy the .env of your working portal folder here (it holds DB_AUTH=sql, DB_USER, DB_PASSWORD, DB_SERVER=127.0.0.1, DB_PORT=1433, DB_NAME=LoanShareDB). Without it the portal tries the Windows login of the current user and fails with "Login failed for user 'DOMAIN\\\\User'". ***\n`);
  else if (String(process.env.DB_AUTH || '').toLowerCase() !== 'sql') console.warn('\n*** .env has no DB_AUTH=sql: the portal will use the Windows login of the current user. If you see "Login failed for user ..." add DB_AUTH=sql, DB_USER=portal_app and DB_PASSWORD=... ***\n'); })();
if (!/LoanShareDB/i.test(String(process.env.DB_NAME || ''))) console.warn('\n*** DB_NAME is not LoanShareDB. All tables of the portals (SecurityMaster, ShareCompany, ShareMarketValue, UserMaster ... and the history tables) live in LoanShareDB on server 127.0.0.1,1433; the core banking tables CoreBalance, CoreAccount, CoreSanction are read from COREBANKDB through synonyms of that database. Check .env.');
const app = express();
app.disable('x-powered-by');
// Only trust X-Forwarded-For when a reverse proxy is really in front (TRUST_PROXY=1); otherwise a client could fake its IP.
app.set('trust proxy', cfg.trustProxy || false);
const SECURE = cfg.secureCookies;
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const isDefaultPassword = p => cfg.allowDefaultPassword && crypto.timingSafeEqual(sha(p), sha(DEFAULT_PASSWORD));
const clientIp = req => String(req.ip || req.socket.remoteAddress || '').slice(0, 64);

app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'],
  connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: SECURE ? [] : null } }, hsts: SECURE }));
let compression = null; try { compression = require('compression'); } catch (e) { console.warn('[start] "compression" is not installed (run npm install): responses will not be compressed.'); }
if (compression) app.use(compression({ filter: (req, res) => req.path !== '/api/stream' && compression.filter(req, res) }));
app.use((req, res, next) => { const t0 = process.hrtime.bigint(); res.on('finish', () => { const ms = Number(process.hrtime.bigint() - t0) / 1e6; if (ms >= cfg.slowMs && req.path !== '/api/stream') console.warn(`[slow] ${req.method} ${req.path} ${Math.round(ms)} ms`); }); next(); });
app.use(express.json({ limit: '20kb' }));
// any successful change made in this portal: drop cached figures and tell every open browser (in both portals) at once
app.use('/api', (req, res, next) => { if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) res.on('finish', () => { if (res.statusCode < 400) { cache.clear('scope:'); pulse.bump(['entries']); } }); next(); });
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public'), { etag: true, maxAge: 0, setHeaders: r => r.setHeader('Cache-Control', 'no-cache') }));

// Many staff share one office IP, so only FAILED attempts count toward this per-IP limit (sign-ins in progress or successful never do).
const ipFails = new Map(); // ip -> timestamps of recent failed sign-ins (per process)
const recentIpFails = ip => { const cut = Date.now() - FAIL_WINDOW_MIN * 60000, a = (ipFails.get(ip) || []).filter(t => t > cut); if (a.length) ipFails.set(ip, a); else ipFails.delete(ip); return a; };
const noteIpFail = ip => { const a = recentIpFails(ip); a.push(Date.now()); ipFails.set(ip, a); };
setInterval(() => { for (const ip of [...ipFails.keys()]) recentIpFails(ip); }, 5 * 60000).unref();
// Full details go to the server log under a short reference; the user only gets the reference (and the message in development).
const newRef = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const safeError = (res, err) => {
  if (err && err.userError) return res.status(err.status || 400).json({ error: err.message });
  if (err && err.busy) return res.status(503).json({ error: 'The portal is busy right now. Please try again in a few seconds.' });
  const ref = newRef(); console.error(`[error ${ref}]`, err);
  res.status(500).json({ error: cfg.production ? `A server error occurred (reference ${ref}). Please tell IT with this reference.` : `${err && err.message} (reference ${ref})` });
};
const zodMsg = e => e.issues[0].message;

// Browser mutations must be same-origin. No permissive CORS is enabled.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  try {
    const o = new URL(req.headers.origin);
    const same = o.host === req.get('host') || (process.env.APP_BASE_URL && o.origin === new URL(process.env.APP_BASE_URL).origin);
    if (!same) return res.status(403).json({ error: 'Cross-origin request blocked.' });
  } catch { return res.status(403).json({ error: 'Origin validation failed.' }); }
  next();
});

app.get('/api/health', async (req, res) => {
  try { await getPool(); await query('SELECT DB_NAME() AS databaseName'); res.json({ ok: true, database: 'connected' }); }
  catch (e) { res.status(503).json({ ok: false, database: 'unavailable', error: process.env.NODE_ENV === 'production' ? 'Database connection failed.' : e.message }); }
});

// ---------- Sign in: User Code = UserMaster.UsrCode1 ----------
// PasswordHash NULL  -> the user has not chosen a password yet: the shared DEFAULT_PASSWORD applies.
// PasswordHash set   -> bcrypt check. MustResetPassword = 1 forces a new password before anything else works.
const userView = u => ({ userCode: u.userCode, userName: u.userName, brCode: u.brCode, mustReset: u.mustReset, canAuthorize: !!u.canAuthorize, canDeleteAuthorized: !!u.canAuthorize || ADMINS.has(String(u.userCode || '').toUpperCase()), isAdmin: ADMINS.has(String(u.userCode || '').toUpperCase()), codeDesc: u.codeDesc || '' });
const policyError = (pw, code) => {
  if (pw.length < 8) return 'New password must be at least 8 characters.';
  if (pw.length > 72) return 'New password can be at most 72 characters.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'New password must contain at least one letter and one digit.';
  if (isDefaultPassword(pw)) return 'Choose a password different from the default one.';
  if (pw.toLowerCase().includes(code.toLowerCase())) return 'New password must not contain your User Code.';
  return null;
};
app.post('/api/auth/login', async (req, res) => {
  let input;
  try { input = z.object({ userCode: z.string().trim().min(1).max(20).regex(/^[A-Za-z0-9_.-]+$/), password: z.string().min(1).max(72) }).parse(req.body); }
  catch { return res.status(400).json({ error: 'Enter your User Code and password.' }); }
  const key = input.userCode.toUpperCase(), ip = clientIp(req);
  if (recentIpFails(ip).length >= cfg.lockPerIp) return res.status(429).json({ error: 'Too many failed attempts from this computer. Try again later.' });
  try {
    // Lock-out is per User Code AND computer: 5 wrong passwords from the same computer, or 30 from anywhere, pause that User Code for 15 minutes.
    // A stranger therefore cannot lock out a colleague with a few guesses from another computer.
    const fails = (await query(`SELECT COUNT(*) AS total, SUM(CASE WHEN IpAddress=@ip THEN 1 ELSE 0 END) AS mine FROM dbo.PortalAuditLog
      WHERE Action='LOGIN_FAILED' AND EntityKey=@k AND CreatedAt>DATEADD(minute,-${FAIL_WINDOW_MIN},SYSUTCDATETIME())`, { k: key, ip: vc(ip, 64) })).recordset[0];
    if (Number(fails.mine || 0) >= cfg.lockPerUserIp || Number(fails.total || 0) >= cfg.lockPerUser)
      return res.status(429).json({ error: `Too many failed attempts for this User Code. Try again in ${FAIL_WINDOW_MIN} minutes.` });
    const r = BLOCKED.has(key) ? { recordset: [] } : await query('SELECT UsrCode1, UsrName, UsrBrCode, GrpCd, CodeDesc, Status, PasswordHash, MustResetPassword FROM dbo.UserMaster WHERE UsrCode1=@c ORDER BY UsrBrCode', { c: vc(input.userCode, 20) });
    let match = null;
    for (const u of r.recordset) {
      // No password hash = account not activated yet: it cannot sign in (unless the legacy shared default password is switched on).
      const ok = u.PasswordHash ? await hasher.compare(input.password, String(u.PasswordHash).trim()) : isDefaultPassword(input.password);
      if (ok && !match) match = u;
    }
    if (!r.recordset.length) await hasher.compare(input.password, hasher.DUMMY_HASH);
    if (!match) {
      const noHash = r.recordset.find(u => !u.PasswordHash);
      if (noHash && !cfg.allowDefaultPassword) console.warn(`[login] ${key}: this user has no personal password yet and ALLOW_DEFAULT_PASSWORD is not true, so the shared default password is refused. Set ALLOW_DEFAULT_PASSWORD=true in .env (and restart), or run: npm run issue-passwords -- --user ${key}`);
      else if (r.recordset.length && r.recordset.every(u => u.PasswordHash)) console.warn(`[login] ${key}: wrong password, or this user already has a personal password (the shared default password only works for users with no password set).`);
      noteIpFail(ip); await audit(req, 'LOGIN_FAILED', 'UserMaster', key); return res.status(401).json({ error: 'User Code or password is incorrect. If you have not received your temporary password yet, contact IT.' }); }
    if (Number(match.Status) !== 1) { await audit(req, 'LOGIN_FAILED', 'UserMaster', key, { reason: 'not operative' }); return res.status(403).json({ error: 'This user is not operative.' }); }
    if (!cfg.allowedGroupCodes.has(Number(match.GrpCd))) { await audit(req, 'LOGIN_FAILED', 'UserMaster', key, { reason: 'employee group not allowed' }); return res.status(403).json({ error: `Your employee group (GrpCd ${Number(match.GrpCd)}) is not enabled for this portal. Contact IT.` }); }
    const code = String(match.UsrCode1).trim(), br = Number(match.UsrBrCode);
    req.user = { userCode: code, brCode: br };
    await login(req, res, code, br);
    if (match.PasswordHash && hasher.needsRehash(match.PasswordHash) && hasher.queueLength() < 20) { // bring an old-cost hash to the configured cost (best effort; skipped while sign-ins are queuing, done at a later sign-in)
      try { const h = await hasher.hash(input.password); await query('UPDATE dbo.UserMaster SET PasswordHash=@h WHERE UsrCode1=@c AND UsrBrCode=@b AND PasswordHash=@old', { h, c: vc(code, 20), b: br, old: String(match.PasswordHash) }); } catch (e) { console.error('[rehash]', e.message); }
    }
    res.json({ user: userView({ userCode: code, userName: cleanName(match.UsrName), brCode: br, mustReset: !!match.MustResetPassword || !match.PasswordHash, canAuthorize: canAuthorizeUser(match.GrpCd, cleanName(match.CodeDesc)), codeDesc: cleanName(match.CodeDesc) }) });
  } catch (e) { safeError(res, e); }
});
app.get('/api/auth/me', auth, (req, res) => res.json({ user: userView(req.user) }));
app.post('/api/auth/logout', auth, async (req, res) => { try { await logout(req, res); res.json({ ok: true }); } catch (e) { safeError(res, e); } });

// Choose a new password. First login (MustResetPassword = 1): the session itself proves the default password was just entered.
// Later voluntary changes must supply the current password. The new hash is written to UserMaster immediately.
app.post('/api/auth/change-password', auth, async (req, res) => {
  try {
    const b = z.object({ currentPassword: z.string().max(72).optional(), newPassword: z.string().max(200) }).parse(req.body);
    const u = req.user;
    const row = (await query('SELECT PasswordHash FROM dbo.UserMaster WHERE UsrCode1=@c AND UsrBrCode=@b', { c: vc(u.userCode, 20), b: u.brCode })).recordset[0];
    if (!row) return res.status(401).json({ error: 'Session expired.' });
    if (!u.mustReset) {
      const ok = b.currentPassword && (row.PasswordHash ? await hasher.compare(b.currentPassword, String(row.PasswordHash).trim()) : isDefaultPassword(b.currentPassword));
      if (!ok) { await audit(req, 'PASSWORD_CHANGE_FAILED', 'UserMaster', u.userCode); return res.status(400).json({ error: 'Current password is incorrect.' }); }
    }
    const bad = policyError(b.newPassword, u.userCode);
    if (bad) return res.status(400).json({ error: bad });
    const hash = await hasher.hash(b.newPassword);
    await tx(async q => {
      await q('UPDATE dbo.UserMaster SET PasswordHash=@h, PasswordUpdatedAt=GETDATE(), MustResetPassword=0 WHERE UsrCode1=@c AND UsrBrCode=@b', { h: hash, c: vc(u.userCode, 20), b: u.brCode });
      await q('DELETE dbo.PortalSession WHERE UsrCode1=@c AND UsrBrCode=@b AND SessionHash<>@s', { c: vc(u.userCode, 20), b: u.brCode, s: vc(req.sessionHash, 64) }); // sign out other devices
    });
    forgetUser(u.userCode);
    await audit(req, 'PASSWORD_CHANGED', 'UserMaster', u.userCode);
    res.json({ ok: true });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: 'Enter the new password.' }); safeError(res, e); }
});

// ---------- Branch access ----------
// Users of branch ALL_BRANCHES_BRCODE (Head Office, 99) may work on every branch; everyone else only on their own UsrBrCode.
const canAccessBranch = (user, br) => user.brCode === ALL_BRANCHES_BRCODE || user.brCode === Number(br);

// ---------- Security Master entry ----------
// Core banking key. CoreAccount.PrdAcctId is 32 chars: Prd Cd left-justified and space-padded to 8 (e.g. '028     '), then a
// 24-digit block whose last-but-8 five digits (PrdAcctId chars 20-24) are the account number, e.g.
//   '028     ' + '00000000000' + '00001' + '00000000'
// The user may type the 5-digit account number, or the full 20-24 digit block (zero-padded on the right to 24).
// SecurityMaster.AcNo stores exactly this PrdAcctId, so it joins straight back to CoreAccount / CoreSanction.
const normAc = ac => (ac.length <= 5 ? '0'.repeat(11) + ac.padStart(5, '0') + '0'.repeat(8) : ac.padEnd(24, '0'));
const fullAcNo = a => a.prd.padEnd(8, ' ') + normAc(a.ac);

const accountSchema = z.object({
  br: z.string().trim().regex(/^\d{2}$/, 'Br Code must be exactly 2 digits.'),
  prd: z.string().trim().regex(/^\d{3,4}$/, 'Prd Cd must be 3 or 4 digits.'),
  ac: z.string().trim().regex(/^\d+$/, 'Ac No must contain digits only.')
}).refine(a => a.ac.length <= 5 || (a.ac.length >= 20 && a.ac.length <= 24), { message: 'Ac No must be the account number (up to 5 digits) or the full 20 to 24 digit number.', path: ['ac'] });
const num = msg => z.preprocess(v => (typeof v === 'string' && v.trim() === '' ? NaN : v), z.coerce.number({ invalid_type_error: msg, required_error: msg }));
const unitField = num('Share Unit must be a whole number.').pipe(z.number().int('Share Unit must be a whole number.').min(1, 'Share Unit must be at least 1.').max(2147483647, 'Share Unit is too large.'));
// SecurityMaster.ShareAmt = Share Amt PER SHARE. The total (TotShareAmt = ShareUnit x ShareAmt) is always calculated by the server, never taken from the browser.
const amtField = num('Share Amt per Share must be a number.').pipe(z.number().min(0, 'Share Amt per Share cannot be negative.').max(999999999999999, 'Share Amt per Share is too large.'));
// Share Amt per Share may be typed by makers and checkers (PRICE_EDITABLE, default true); left out = the latest uploaded price. The next price upload overwrites a typed price.
const amtOptional = z.preprocess(v => (v === '' || v === null ? undefined : v), amtField.optional());
const rowSchema = z.object({
  shareCo: z.string().trim().min(1, 'Select a Share Co.').max(100),
  shareUnit: unitField,
  shareAmt: amtOptional
});   // valuation.priceFor decides: typed price (if allowed and positive) or the latest uploaded price
const MAX_TOTAL = 999999999999999;
const tooBig = (unit, amt) => unit * amt > MAX_TOTAL;
const TOTAL_ERR = 'Total Share Amt (Share Unit x Share Amt per Share) is too large.';
const amtParam = v => ({ type: sql.Decimal(19, 4), value: Math.round(v * 1e4) / 1e4 });
const TOTAL_SQL = 'CAST(ROUND(CAST(@unit AS DECIMAL(19,4)) * @amt, 4) AS DECIMAL(19,4))'; // needs @unit and @amt

// How long a checker's "taken for authorization" hold lasts without being finished (CLAIM_MINUTES in .env, default 30).
const CLAIM_LIVE = `(S.ClaimedBy IS NOT NULL AND S.ClaimedAt>=DATEADD(minute,-${cfg.claimMinutes},GETDATE()))`;
// What changed the price of this very record last: a price upload (with its date and time) or a person. Shown in the portal so the change can be verified.
const PX_APPLY = `OUTER APPLY (SELECT TOP(1) H.ActionAt, H.ActionBy, H.ActionByName, H.OldShareAmt, H.Remarks FROM dbo.SecurityMasterHistory H
    WHERE H.BrCode=S.BrCode AND H.AcNo=RTRIM(S.AcNo) AND H.SrNo=S.SrNo AND H.Sancdt=S.Sancdt AND RTRIM(H.ShareCo)=RTRIM(S.ShareCo) AND H.Action IN ('REVALUED','EDITED') ORDER BY H.HistId DESC) U`;
const PX_COLS = 'U.ActionAt AS PxAt, U.ActionBy AS PxBy, U.ActionByName AS PxByName, U.OldShareAmt AS PxOld, U.Remarks AS PxRemarks';
const MANUAL_REMARK = 'Share Amt per Share changed manually';
const markPrice = r => {
  const m = /^Price update from upload #(\d+)/.exec(r.PxRemarks || ''); let pc = null;
  if (m) pc = { kind: 'UPLOAD', uploadId: Number(m[1]), at: r.PxAt, by: r.PxByName || r.PxBy, old: r.PxOld, now: r.ShareAmt };
  else if (String(r.PxRemarks || '').startsWith(MANUAL_REMARK)) pc = { kind: 'MANUAL', at: r.PxAt, by: r.PxByName || r.PxBy, byCode: r.PxBy, old: r.PxOld, now: r.ShareAmt };
  const { PxAt, PxBy, PxByName, PxOld, PxRemarks, ...rest } = r; return { ...rest, PriceChange: pc };
};
const LIST_SQL = `SELECT S.SrNo, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt, S.TotShareAmtEffDate, S.Sancdt,
    RTRIM(S.MakerName) AS MakerName, S.MakerDate, RTRIM(S.CheckerName) AS CheckerName, S.CheckerDate, S.Status, RTRIM(S.ModifiedBy) AS ModifiedBy, S.ModifiedDate,
    RTRIM(S.ClaimedBy) AS ClaimedBy, S.ClaimedAt, CASE WHEN S.Status=0 AND ${CLAIM_LIVE} THEN 1 ELSE 0 END AS ClaimActive, ${PX_COLS}
  FROM dbo.SecurityMaster S ${PX_APPLY} WHERE S.BrCode=@br AND S.AcNo=@ac ORDER BY S.SrNo, S.Sancdt DESC`;
const listParams = a => ({ br: Number(a.br), ac: vc(fullAcNo(a)) });
// Per signed-in user (and per process): stops a script or a stuck browser tab from hammering the server. Normal use is a few requests a minute.
const userLimiter = rateLimit({ windowMs: 60 * 1000, limit: cfg.rateLimitPerMin, standardHeaders: true, legacyHeaders: false,
  keyGenerator: req => 'user:' + (req.user ? req.user.userCode : 'unknown'), message: { error: 'Too many requests. Please slow down and try again in a minute.' } });
const guard = [auth, userLimiter, ready];
// Core banking account + its CURRENT sanction limit (latest CoreSanction row effective on or before today). Same database (LoanShareDB).
// Needs SELECT on dbo.CoreAccount and dbo.CoreSanction for the portal login: see sql/07_core_banking_link.sql.
const CORE_SQL = `SELECT TOP(1) a.CustNo, RTRIM(a.LongName) AS LongName, b.EffFromDate, b.TotSancLimit
  FROM dbo.CoreAccount a${cfg.coreHint}
  LEFT JOIN dbo.CoreSanction b${cfg.coreHint} ON b.LBrCode=a.LBrCode AND b.PrdAcctId=a.PrdAcctId
    AND b.EffFromDate=(SELECT MAX(z.EffFromDate) FROM dbo.CoreSanction z${cfg.coreHint} WHERE z.LBrCode=a.LBrCode AND z.PrdAcctId=a.PrdAcctId AND z.EffFromDate<=GETDATE())
  WHERE a.LBrCode=@br AND a.PrdAcctId=@ac`;
const coreAccount = async (q, a) => (await q(CORE_SQL, listParams(a))).recordset[0] || null;
const noAccountMsg = a => `Account not found in core banking (Br ${a.br}, Prd ${a.prd}, Ac No ${a.ac}). Check the numbers and try again.`;

// Append-only trail: one history row per ADD / EDIT / REVALUE / CLAIM / RELEASE / AUTHORIZE / DELETE with who (code + name) and when. Written inside the same
// transaction as the change, so the data change and its trail either both happen or neither does. Values logged are the
// row as stored AFTER the change.
const logHist = (q, p) => q(`INSERT dbo.SecurityMasterHistory(BrCode,AcNo,Sancdt,SrNo,ShareCo,Action,ShareUnit,ShareAmt,TotShareAmt,TotShareAmtEffDate,OldShareCo,OldShareUnit,OldShareAmt,OldTotShareAmt,Remarks,ActionBy,ActionByName,ActionAt)
  SELECT S.BrCode,RTRIM(S.AcNo),S.Sancdt,S.SrNo,RTRIM(S.ShareCo),@act,S.ShareUnit,S.ShareAmt,S.TotShareAmt,S.TotShareAmtEffDate,@oco,@ounit,@oamt,@ototal,@rem,@by,@byn,GETDATE()
  FROM dbo.SecurityMaster S WHERE S.BrCode=@br AND S.AcNo=@ac AND S.SrNo=@sr AND S.ShareCo=@co AND S.Sancdt=${p.sdExpr}`, {
  br: p.br, ac: vc(p.ac), sr: p.sr, co: vc(p.co, 100), act: vc(p.act, 20),
  oco: { type: sql.VarChar(100), value: p.old ? p.old.ShareCo : null },
  ounit: { type: sql.Int, value: p.old ? p.old.ShareUnit : null },
  oamt: { type: sql.Decimal(19, 4), value: p.old ? p.old.ShareAmt : null },
  ototal: { type: sql.Decimal(19, 4), value: p.old ? p.old.TotShareAmt : null },
  rem: { type: sql.VarChar(200), value: p.remarks ? String(p.remarks).slice(0, 200) : null },
  by: vc(p.user.userCode, 30), byn: vc(p.user.userName, 100), ...(p.sdParams || {}) });
const ISO_SD = 'CONVERT(datetime,@dt,126)';
// SQL Server 2008 R2 has no TRY_CONVERT and style 126 rejects a trailing Z, so the browser's ISO string is validated and the Z removed here.
const isoDt = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z?$/, 'Invalid date.').transform(v => v.replace(/Z$/, ''));
const keyPreds = 'BrCode=@br AND AcNo=@ac AND SrNo=@sr AND ShareCo=@co AND Sancdt=CONVERT(datetime,@dt,126)';
const rowsAfter = async (q, a) => {
  const rows = (await q(LIST_SQL, listParams(a))).recordset.map(markPrice);
  let valuation = null;   // total share value, LTV and Margin on sanction and on outstanding; a failure here must never block an entry
  try { valuation = await val.accountValuation(q, { br: Number(a.br), ac: fullAcNo(a) }); } catch (e) { console.warn('[valuation]', e.message); }
  return { rows, nextSr: rows.reduce((m, x) => Math.max(m, x.SrNo), 0) + 1, valuation };
};
// ACCOUNT HISTORY (27-11-2026): after every change the figures of the account (LTV / Margin on sanction, on outstanding and on the outstanding exposure) are
// worked out inside the same transaction and written to dbo.AccountEventLog together with who and when. A failure here never blocks the change.
const recordEvent = async (q, req, type, br, acNo, sr, shareCo, detail) => {
  try {
    let ev = null; try { ev = await val.accountValuation(q, { br: Number(br), ac: acNo }); } catch (e) { /* no entries left or valuation not available */ }
    await hist.record(q, { type, portal: 'ENTRY', user: req.user, br, acNo, sr, shareCo, detail, histId: await hist.lastHistId(q, br, acNo, sr), ev });
  } catch (e) { console.warn('[account history]', e.message); }
};
// Admin accounts (ADMIN_USERCODES in .env, comma separated UsrCode1 values) are the only ones who may delete an AUTHORIZED entry. Empty = nobody can.
const ADMINS = new Set(String(process.env.ADMIN_USERCODES || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean));
const isAdmin = u => ADMINS.has(String(u.userCode || '').toUpperCase());

// The share companies a new entry can use: LISTED ones with their latest uploaded price (from the Share Value & Margin portal's price file).
app.get('/api/companies', ...guard, async (req, res) => {
  try {
    const book = await val.getBook(), today = (await query("SELECT CONVERT(varchar(10), GETDATE(), 120) AS d")).recordset[0].d;
    const listed = book.listed();
    res.json({ companies: listed.filter(c => c.Price > 0).map(c => ({ Symbol: c.Symbol, Name: c.Name, Isin: c.Isin || null, PreviousClose: c.PreviousClose, Price: c.Price, PriceAt: c.PriceAt })),
      delisted: book.companies.filter(c => !c.Listed).map(c => ({ Symbol: c.Symbol, Name: c.Name, Isin: c.Isin || null, LastPrice: c.LastPrice, LastPriceAt: c.LastPriceAt, DelistedOn: c.DelistedOn })),
      noPrice: listed.filter(c => !(c.Price > 0)).map(c => c.Name), latest: await val.latestUpload(query), today, limit: cfg.marginLimitPct, basis: cfg.marginBasis });
  } catch (e) { safeError(res, e); }
});
// real-time change notices (Server-Sent Events)
app.get('/api/stream', auth, ready, pulse.handler);
// (the all-share-security consolidated overview was removed 27-11-2026: the portal shows only the consolidated figures of the account being entered - valuation in /api/security)
// delisted shares held in entries: last recorded value shown, never counted; the checker decides what to do
const DECISIONS = ['UNDER_REVIEW', 'REPLACE_SHARE', 'RECOVER_LOAN', 'KEEP_EXCLUDED', 'DELETE_ENTRY'];
app.get('/api/delisted', ...guard, async (req, res) => {
  try { res.json({ lines: await val.delistedLines(query, req.user), canDecide: !!req.user.canAuthorize, decisions: DECISIONS }); } catch (e) { safeError(res, e); }
});
app.post('/api/delisted/review', ...guard, async (req, res) => {
  try {
    if (!req.user.canAuthorize) return res.status(403).json({ error: 'Only checkers can decide what to do with a delisted share.' });
    const b = z.object({ br: z.coerce.number().int(), acNo: z.string().min(1).max(40), sr: z.coerce.number().int().positive(), decision: z.enum(DECISIONS), note: z.string().trim().max(300).optional() }).parse(req.body);
    if (b.decision !== 'UNDER_REVIEW' && (!b.note || b.note.length < 5)) return res.status(400).json({ error: 'Please write a short note (at least 5 characters) with the decision.' });
    if (!canAccessBranch(req.user, b.br)) return res.status(403).json({ error: `You do not have access to branch ${b.br}.` });
    const l = (await val.delistedLines(query, req.user)).find(x => Number(x.BrCode) === b.br && String(x.AcNo).trimEnd() === b.acNo.trimEnd() && Number(x.SrNo) === b.sr);
    if (!l) return res.status(404).json({ error: 'That share line is not a delisted share any more (it may have been deleted or listed again).' });
    await query(`INSERT dbo.DelistedShareReview(BrCode, AcNo, SrNo, ShareCo, Decision, Note, DecidedBy, DecidedByName) VALUES (@br,@ac,@sr,@co,@d,@n,@by,@byn)`, { br: b.br, ac: vc(l.AcNo, 32), sr: b.sr, co: vc(l.ShareCo, 100), d: vc(b.decision, 16), n: { type: sql.NVarChar(300), value: b.note || null }, by: vc(req.user.userCode, 30), byn: vc(req.user.userName, 100) });
    await audit(req, 'DELISTED_DECISION', 'SecurityMaster', `${b.br}/${b.acNo.trim()}#${b.sr}`, { decision: b.decision, note: b.note, share: l.ShareCo });
    pulse.bump(['reviews']); res.json({ ok: true });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});
// re-create an entry from a history line (for example a deleted one) as a NEW PENDING entry at today's uploaded price; a checker still has to authorize it
app.post('/api/security/restore', ...guard, async (req, res) => {
  try {
    if (!req.user.canAuthorize) return res.status(403).json({ error: 'Only checkers can restore an entry.' });
    if (!val.caps.procs.restore) return res.status(503).json({ error: 'Restore is not installed yet: run sql\\21_v2_procedures.sql in SSMS.' });
    const histId = z.coerce.number().int().positive().parse(req.body.histId);
    const h = (await query('SELECT BrCode, AcNo FROM dbo.SecurityMasterHistory WHERE HistId=@i', { i: { type: sql.BigInt, value: histId } })).recordset[0];
    if (!h) return res.status(404).json({ error: 'History line not found.' });
    if (!canAccessBranch(req.user, h.BrCode)) return res.status(403).json({ error: `You do not have access to branch ${h.BrCode}.` });
    let r; try { r = (await query('EXEC dbo.usp_SV_RestoreEntry @HistId=@i, @By=@by, @ByName=@byn', { i: { type: sql.BigInt, value: histId }, by: vc(req.user.userCode, 30), byn: vc(req.user.userName, 100) })).recordset[0]; }
    catch (e) { if (e.number === 50000) return res.status(409).json({ error: e.message }); throw e; }
    await audit(req, 'SECURITY_ROW_RESTORED', 'SecurityMasterHistory', histId, r);
    await recordEvent(query, req, 'RESTORED', h.BrCode, String(h.AcNo), r.SrNo, r.ShareCo, `Entry restored from history line #${histId} as a new pending entry`);
    res.json({ ok: true, entry: r, message: `Restored as a new pending entry (Sr ${r.SrNo}: ${String(r.ShareCo).trim()}, ${r.ShareUnit} units at ${r.PricePerShare}). A checker must authorize it.` });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// Recent price changes - by a price upload of the Share Value & Margin portal (with the upload's date and time) or typed by a person - for verification.
// A user sees the branch he works in; Head Office sees all branches.
app.get('/api/price-changes', ...guard, async (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Math.floor(Number(req.query.days)) || 7)), all = req.user.brCode === ALL_BRANCHES_BRCODE ? 1 : 0;
    const r = await query(`SELECT TOP(500) H.HistId, H.BrCode, RTRIM(H.AcNo) AS AcNo, H.SrNo, RTRIM(H.ShareCo) AS ShareCo, H.Action, H.ShareUnit, H.ShareAmt, H.TotShareAmt, H.OldShareAmt, H.OldTotShareAmt, H.Remarks, H.ActionBy, H.ActionByName, H.ActionAt,
        S.Status AS Status, RTRIM(S.CheckerName) AS CheckerName, S.CheckerDate
      FROM dbo.SecurityMasterHistory H LEFT JOIN dbo.SecurityMaster S ON S.BrCode=H.BrCode AND S.AcNo=H.AcNo AND S.SrNo=H.SrNo AND S.ShareCo=H.ShareCo AND S.Sancdt=H.Sancdt
      WHERE H.Action IN ('REVALUED','EDITED') AND (H.Remarks LIKE 'Price update from upload #%' OR H.Remarks LIKE '${MANUAL_REMARK}%') AND H.ActionAt>=DATEADD(day,-@days,GETDATE()) AND (@all=1 OR H.BrCode=@br)
      ORDER BY H.HistId DESC`, { days, all, br: req.user.brCode });
    const rows = r.recordset.map(h => { const m = /^Price update from upload #(\d+)/.exec(h.Remarks || ''); return { ...h, Kind: m ? 'UPLOAD' : 'MANUAL', UploadId: m ? Number(m[1]) : null }; });
    res.json({ rows, days, latest: await val.latestUpload(query) });
  } catch (e) { safeError(res, e); }
});

// View: every record already held for Br Code + Prd Cd + Ac No (whoever entered it), including earlier valuations
app.get('/api/security', ...guard, async (req, res) => {
  try {
    const a = accountSchema.parse(req.query);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const core = await coreAccount(query, a);
    if (!core) return res.status(404).json({ error: noAccountMsg(a) });
    const out = await rowsAfter(query, a);
    await audit(req, 'SECURITY_VIEW', 'SecurityMaster', `${a.br}/${fullAcNo(a)}`);
    res.json({ core, ...out });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// Full trail for one account: every add / edit / revaluation / authorization / deletion, who did it and when.
app.get('/api/security/history', ...guard, async (req, res) => {
  try {
    const a = accountSchema.parse(req.query);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const r = await query(`SELECT HistId, SrNo, ShareCo, Action, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate, OldShareCo, OldShareUnit, OldShareAmt, OldTotShareAmt, Remarks, ActionBy, ActionByName, ActionAt
      FROM dbo.SecurityMasterHistory WHERE BrCode=@br AND AcNo=@ac ORDER BY HistId DESC`, listParams(a));
    await audit(req, 'SECURITY_HISTORY_VIEW', 'SecurityMaster', `${a.br}/${fullAcNo(a)}`);
    res.json({ rows: r.recordset });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// ACCOUNT HISTORY (27-11-2026) for the pop-up window: every change of the account's entries with who / when and the LTV % / Margin % on sanction, on outstanding and
// on the outstanding exposure at that moment (+ every Excel price upload), plus the SQL commands that find the same history in the database.
app.get('/api/account/timeline', ...guard, async (req, res) => {
  try {
    const a = accountSchema.parse(req.query);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const acNo = fullAcNo(a), core = await coreAccount(query, a);
    const events = await hist.timeline(query, { br: Number(a.br), acNo });
    await audit(req, 'ACCOUNT_TIMELINE_VIEW', 'AccountEventLog', `${a.br}/${acNo}`);
    res.json({ account: { br: Number(a.br), prd: a.prd, ac: a.ac.length > 5 ? acNo.slice(19, 24) : a.ac.padStart(5, '0'), acNo, custName: core ? core.LongName : '' }, events, logAvailable: hist.state.available, limit: cfg.marginLimitPct,
      commands: hist.commandsFor({ br: a.br, prd: a.prd, acNo }), types: hist.TYPES });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// Add one completed row (a NEW security line). Sr is assigned inside a lock on the account, so two users adding to the same Ac No at the same
// moment can never get the same Sr. Sancdt = today's date. Maker/Modified = the signed-in User Code; Status uses the column default (0).
// TotShareAmt = ShareUnit x ShareAmt (per share) is calculated here and its effective date is the moment it was entered.
// CheckerName/CheckerDate are NOT NULL in SecurityMaster, so they get the same placeholders your setup script uses for "not yet checked".
app.post('/api/security', ...guard, async (req, res) => {
  try {
    const a = accountSchema.parse(req.body), row = rowSchema.parse(req.body);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const key = `${a.br}/${fullAcNo(a)}`;
    const out = await tx(async q => {
      const lock = await q(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource=@res, @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=10000; SELECT @rc AS rc;`, { res: vc('SecurityMaster:' + key, 255) });
      if (lock.recordset[0].rc < 0) { const e = new Error('busy'); e.busy = true; throw e; }
      const core = await coreAccount(q, a);
      if (!core) { const e = new Error('account'); e.noAccount = true; throw e; }
      const pr = await val.priceFor(q, row.shareCo, row.shareAmt);          // typed Share Amt per Share (if given and allowed), else the latest UPLOADED price of the listed company
      if (tooBig(row.shareUnit, pr.price)) { const e = new Error('big'); e.big = true; throw e; }
      const nx = await q('SELECT ISNULL(MAX(t.SrNo),0)+1 AS n FROM (SELECT SrNo FROM dbo.SecurityMaster WHERE BrCode=@br AND AcNo=@ac UNION ALL SELECT SrNo FROM dbo.SecurityMasterHistory WHERE BrCode=@br AND AcNo=@ac) t', listParams(a));
      const sr = nx.recordset[0].n;
      await q(`INSERT dbo.SecurityMaster(BrCode,AcNo,Sancdt,SancAmt,SrNo,ShareCo,ShareUnit,ShareAmt,TotShareAmt,TotShareAmtEffDate,MakerName,MakerDate,CheckerName,CheckerDate,ModifiedBy,ModifiedDate)
               VALUES(@br,@ac,CAST(CAST(GETDATE() AS DATE) AS DATETIME),@sanc,@sr,@co,@unit,@amt,${TOTAL_SQL},GETDATE(),@usr,GETDATE(),'PENDING',GETDATE(),@usr,GETDATE())`,
        { ...listParams(a), sr, sanc: { type: sql.Decimal(19, 4), value: core.TotSancLimit == null ? null : Number(core.TotSancLimit) }, co: vc(pr.name, 100), unit: row.shareUnit, amt: amtParam(pr.price), usr: vc(req.user.userCode, 30) });
      await logHist(q, { br: Number(a.br), ac: fullAcNo(a), sr, co: pr.name, act: 'ADDED', remarks: pr.manual ? `Share Amt per Share entered manually: ${pr.price}${pr.uploaded != null ? ` (latest uploaded price ${pr.uploaded})` : ''}` : `Price per share from the uploaded file: ${pr.price}`, user: req.user, sdExpr: 'CAST(CAST(GETDATE() AS DATE) AS DATETIME)' });
      await recordEvent(q, req, 'ADDED', Number(a.br), fullAcNo(a), sr, pr.name, `Added ${pr.name}: ${row.shareUnit} units at ${pr.price} per share${pr.manual ? ' (price typed by the user)' : ''}`);
      const back = await rowsAfter(q, a); // read back from the database inside the same transaction = proof the row is stored
      return { sr, price: pr.price, manual: pr.manual, ...back };
    });
    const saved = out.rows.find(x => x.SrNo === out.sr) || null;
    await audit(req, 'SECURITY_ROW_ADDED', 'SecurityMaster', `${key}#${out.sr}`, { shareCo: row.shareCo, shareUnit: row.shareUnit, shareAmtPerShare: out.price, priceSource: out.manual ? 'typed by the user' : 'uploaded file' });
    res.status(201).json({ sr: out.sr, saved, rows: out.rows, nextSr: out.nextSr, valuation: out.valuation });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) });
    if (e.noAccount) return res.status(404).json({ error: noAccountMsg(req.body || {}) });
    if (e.userError) return res.status(e.status || 400).json({ error: e.message });
    if (e.badCompany) return res.status(400).json({ error: 'Share Co must be chosen from the list.' });
    if (e.big || e.number === 8115) return res.status(400).json({ error: TOTAL_ERR });
    if (e.number === 547) return res.status(400).json({ error: 'This Br Code is not registered in BranchMaster.' });
    if (e.busy || e.number === 2627 || e.number === 2601) return res.status(409).json({ error: 'Another user is saving this account right now. Please try again.' });
    safeError(res, e);
  }
});

// New valuation of an EXISTING security line (same Sr, Share Co and Share Unit - those can never be changed here). Allowed once the line's latest
// valuation is authorized. The maker enters only the Share Amt per Share; the total is calculated. It is a NEW row (Sancdt = now), so the earlier
// authorized valuations stay untouched and visible, and the new one waits for a checker like any other entry.
const revalSchema = z.object({ sr: z.coerce.number().int().positive(), shareCo: z.string().trim().min(1).max(100), shareUnit: unitField, shareAmt: amtOptional });   // change of share units (and, optionally, a typed price); no typed price = the latest uploaded price
app.post('/api/security/revalue', ...guard, async (req, res) => {
  try {
    const a = accountSchema.parse(req.body), v = revalSchema.parse(req.body);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const key = `${a.br}/${fullAcNo(a)}`;
    const out = await tx(async q => {
      const lock = await q(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource=@res, @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=10000; SELECT @rc AS rc;`, { res: vc('SecurityMaster:' + key, 255) });
      if (lock.recordset[0].rc < 0) { const e = new Error('busy'); e.busy = true; throw e; }
      const core = await coreAccount(q, a);
      if (!core) { const e = new Error('account'); e.noAccount = true; throw e; }
      const last = await q(`SELECT TOP(1) Status, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt FROM dbo.SecurityMaster WITH (UPDLOCK, ROWLOCK)
        WHERE BrCode=@br AND AcNo=@ac AND SrNo=@sr AND ShareCo=@co ORDER BY Sancdt DESC`, { ...listParams(a), sr: v.sr, co: vc(v.shareCo, 100) });
      const prev = last.recordset[0];
      if (!prev) { const e = new Error('missing'); e.missing = true; throw e; }
      if (Number(prev.Status) !== 1) { const e = new Error('pending'); e.pendingLatest = true; throw e; }
      const pr = await val.priceFor(q, prev.ShareCo, v.shareAmt);
      if (Number(v.shareUnit) === Number(prev.ShareUnit) && Math.abs(Number(prev.ShareAmt) - pr.price) < 0.00005) { const e = new Error('same'); e.userError = true; e.status = 400; e.message = `Share Unit is already ${prev.ShareUnit}. Enter the new number of units (or change the Share Amt per Share).`; throw e; }
      if (tooBig(v.shareUnit, pr.price)) { const e = new Error('big'); e.big = true; throw e; }
      await q(`INSERT dbo.SecurityMaster(BrCode,AcNo,Sancdt,SancAmt,SrNo,ShareCo,ShareUnit,ShareAmt,TotShareAmt,TotShareAmtEffDate,MakerName,MakerDate,CheckerName,CheckerDate,ModifiedBy,ModifiedDate)
               VALUES(@br,@ac,GETDATE(),@sanc,@sr,@co,@unit,@amt,${TOTAL_SQL},GETDATE(),@usr,GETDATE(),'PENDING',GETDATE(),@usr,GETDATE())`,
        { ...listParams(a), sr: v.sr, sanc: { type: sql.Decimal(19, 4), value: core.TotSancLimit == null ? null : Number(core.TotSancLimit) }, co: vc(prev.ShareCo, 100), unit: v.shareUnit, amt: amtParam(pr.price), usr: vc(req.user.userCode, 30) });
      // the new row is the account's newest row for this line (the account is locked), so it is found by its latest Sancdt
      await logHist(q, { br: Number(a.br), ac: fullAcNo(a), sr: v.sr, co: prev.ShareCo, act: 'REVALUED', old: prev, remarks: pr.manual ? `${MANUAL_REMARK} from ${prev.ShareAmt} to ${pr.price}; share units ${prev.ShareUnit} to ${v.shareUnit}` : `Share units changed from ${prev.ShareUnit} to ${v.shareUnit} at the uploaded price ${pr.price}`, user: req.user,
        sdExpr: '(SELECT MAX(x.Sancdt) FROM dbo.SecurityMaster x WHERE x.BrCode=@br AND x.AcNo=@ac AND x.SrNo=@sr AND x.ShareCo=@co)' });
      await recordEvent(q, req, 'UNITS_CHANGED', Number(a.br), fullAcNo(a), v.sr, prev.ShareCo, `Share units ${prev.ShareUnit} -> ${v.shareUnit} at ${pr.price} per share (new entry waits for authorization)`);
      return rowsAfter(q, a);
    });
    const saved = out.rows.find(x => x.SrNo === v.sr && Number(x.Status) === 0) || null;
    await audit(req, 'SECURITY_ROW_REVALUED', 'SecurityMaster', `${key}#${v.sr}`, { shareUnit: v.shareUnit, priceSource: 'uploaded file' });
    res.status(201).json({ saved, ...out, message: `New share units for Sr ${v.sr} saved. They now wait for authorization; the earlier authorized records are kept.` });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) });
    if (e.noAccount) return res.status(404).json({ error: noAccountMsg(req.body || {}) });
    if (e.userError) return res.status(e.status || 400).json({ error: e.message });
    if (e.missing) return res.status(404).json({ error: 'That security line was not found; refresh the account and try again.' });
    if (e.pendingLatest) return res.status(409).json({ error: 'The latest valuation of this security is still waiting for authorization. Its maker can edit it; a new valuation can be added after it is authorized.' });
    if (e.big || e.number === 8115) return res.status(400).json({ error: TOTAL_ERR });
    if (e.busy || e.number === 2627 || e.number === 2601) return res.status(409).json({ error: 'Another user is saving this account right now. Please try again.' });
    safeError(res, e);
  }
});

// ---------- Change ONLY the Share Amt per Share of a security line: every maker and every checker may do it (PRICE_EDITABLE=true) ----------
// Entry still waiting for authorization: the price is changed in place (the earlier values stay in SecurityMasterHistory). Authorized entry: a NEW waiting record at the new
// price is added, so the authorized record stays valid and visible until a checker authorizes the new one. Whoever changed a price can never authorize it himself.
// The next price upload (Share Value & Margin portal) overwrites a typed price again - for authorized and waiting entries alike - and marks the change with the upload's date and time.
const priceSchema = z.object({ sr: z.coerce.number().int().positive(), shareCo: z.string().trim().min(1).max(100), shareAmt: amtField });
app.post('/api/security/price', ...guard, async (req, res) => {
  try {
    if (!cfg.priceEditable) return res.status(403).json({ error: 'Typing the Share Amt per Share is switched off (PRICE_EDITABLE=false). Prices come from the uploaded file.' });
    const a = accountSchema.parse(req.body), v = priceSchema.parse(req.body);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const key = `${a.br}/${fullAcNo(a)}`, me = req.user.userCode.toUpperCase();
    let kind = '', saved = null;
    const out = await tx(async q => {
      const lock = await q(`DECLARE @rc INT; EXEC @rc = sp_getapplock @Resource=@res, @LockMode=N'Exclusive', @LockOwner=N'Transaction', @LockTimeout=10000; SELECT @rc AS rc;`, { res: vc('SecurityMaster:' + key, 255) });
      if (lock.recordset[0].rc < 0) { const e = new Error('busy'); e.busy = true; throw e; }
      const core = await coreAccount(q, a);
      if (!core) { const e = new Error('account'); e.noAccount = true; throw e; }
      const last = await q(`SELECT TOP(1) S.Status, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt, RTRIM(S.ClaimedBy) AS ClaimedBy, CASE WHEN ${CLAIM_LIVE} THEN 1 ELSE 0 END AS ClaimActive
        FROM dbo.SecurityMaster S WITH (UPDLOCK, ROWLOCK) WHERE S.BrCode=@br AND S.AcNo=@ac AND S.SrNo=@sr AND S.ShareCo=@co ORDER BY S.Sancdt DESC`, { ...listParams(a), sr: v.sr, co: vc(v.shareCo, 100) });
      const prev = last.recordset[0];
      if (!prev) { const e = new Error('missing'); e.missing = true; throw e; }
      const pr = await val.priceFor(q, prev.ShareCo, v.shareAmt);   // checks: listed company, positive price
      if (Math.abs(Number(prev.ShareAmt) - pr.price) < 0.00005) { const e = new Error('same'); e.userError = true; e.status = 400; e.message = `Share Amt per Share is already ${prev.ShareAmt}. Enter a different price.`; throw e; }
      if (tooBig(prev.ShareUnit, pr.price)) { const e = new Error('big'); e.big = true; throw e; }
      const remark = `${MANUAL_REMARK} from ${prev.ShareAmt} to ${pr.price}${pr.uploaded != null ? ` (latest uploaded price ${pr.uploaded})` : ''}`;
      const newest = '(SELECT MAX(x.Sancdt) FROM dbo.SecurityMaster x WHERE x.BrCode=@br AND x.AcNo=@ac AND x.SrNo=@sr AND x.ShareCo=@co)';
      const p = { ...listParams(a), sr: v.sr, co: vc(prev.ShareCo, 100), unit: prev.ShareUnit, amt: amtParam(pr.price), usr: vc(req.user.userCode, 30) };
      if (Number(prev.Status) === 1) {
        kind = 'new';
        await q(`INSERT dbo.SecurityMaster(BrCode,AcNo,Sancdt,SancAmt,SrNo,ShareCo,ShareUnit,ShareAmt,TotShareAmt,TotShareAmtEffDate,MakerName,MakerDate,CheckerName,CheckerDate,ModifiedBy,ModifiedDate)
                 VALUES(@br,@ac,GETDATE(),@sanc,@sr,@co,@unit,@amt,${TOTAL_SQL},GETDATE(),@usr,GETDATE(),'PENDING',GETDATE(),@usr,GETDATE())`,
          { ...p, sanc: { type: sql.Decimal(19, 4), value: core.TotSancLimit == null ? null : Number(core.TotSancLimit) } });
      } else {
        if (Number(prev.ClaimActive) === 1 && String(prev.ClaimedBy || '').toUpperCase() !== me) { const e = new Error('claimed'); e.claimed = true; throw e; }
        kind = 'inplace';
        await q(`UPDATE S SET ShareAmt=@amt, TotShareAmt=${TOTAL_SQL}, TotShareAmtEffDate=GETDATE(), CheckerName='PENDING', CheckerDate=GETDATE(), Status=0, ModifiedBy=@usr, ModifiedDate=GETDATE(), ClaimedBy=NULL, ClaimedAt=NULL
                 FROM dbo.SecurityMaster S WHERE S.BrCode=@br AND S.AcNo=@ac AND S.SrNo=@sr AND S.ShareCo=@co AND S.Sancdt=${newest}`, p);
      }
      await logHist(q, { br: Number(a.br), ac: fullAcNo(a), sr: v.sr, co: prev.ShareCo, act: kind === 'new' ? 'REVALUED' : 'EDITED', old: prev, remarks: remark, user: req.user, sdExpr: newest });
      await recordEvent(q, req, 'PRICE_CHANGED', Number(a.br), fullAcNo(a), v.sr, prev.ShareCo, `Share Amt per Share ${prev.ShareAmt} -> ${pr.price}${kind === 'new' ? ' (new record, authorized one stays valid until authorized)' : ' (changed in place)'}`);
      return rowsAfter(q, a);
    });
    saved = out.rows.find(x => x.SrNo === v.sr && x.ShareCo === (out.rows.find(y => y.SrNo === v.sr) || {}).ShareCo) || null;
    await audit(req, 'SECURITY_PRICE_CHANGED', 'SecurityMaster', `${key}#${v.sr}`, { shareAmtPerShare: v.shareAmt, newRecord: kind === 'new' });
    res.status(kind === 'new' ? 201 : 200).json({ ok: true, ...out, saved, message: kind === 'new'
      ? `New Share Amt per Share saved for Sr ${v.sr}. It waits for a checker (another person than you); the earlier authorized record is kept and stays valid until then.`
      : `Share Amt per Share changed for Sr ${v.sr}. The entry waits for authorization by a checker (another person than you).` });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) });
    if (e.noAccount) return res.status(404).json({ error: noAccountMsg(req.body || {}) });
    if (e.userError) return res.status(e.status || 400).json({ error: e.message });
    if (e.missing) return res.status(404).json({ error: 'That security line was not found; refresh the account and try again.' });
    if (e.claimed) return res.status(409).json({ error: 'A checker has taken this entry for authorization, so its price cannot be changed right now. Ask the checker to release it, or wait.' });
    if (e.big || e.number === 8115) return res.status(400).json({ error: TOTAL_ERR });
    if (e.busy || e.number === 2627 || e.number === 2601) return res.status(409).json({ error: 'Another user is saving this account right now. Please try again.' });
    safeError(res, e);
  }
});

// ---------- Edit an entry that has NOT been authorized yet - only by the maker who entered it, and not while a checker has taken it ----------
// An authorized entry can never be edited: add a new valuation instead. In a later valuation of a security, Share Co and Share Unit are fixed.
// The maker (MakerName / MakerDate) stays the original; ModifiedBy / ModifiedDate show the edit; the total's effective date moves to the day of the edit.
const editSchema = z.object({
  br: z.string().trim().regex(/^\d{2}$/), prd: z.string().trim().regex(/^\d{3,4}$/), ac: z.string().trim().regex(/^\d+$/),
  oldSr: z.coerce.number().int().positive(), oldShareCo: z.string().trim().min(1).max(100), sancdt: isoDt,
  shareCo: z.string().trim().min(1).max(100), shareUnit: unitField, shareAmt: amtOptional
});
app.put('/api/security', ...guard, async (req, res) => {
  try {
    const a = editSchema.parse(req.body);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const key = `${a.br}/${fullAcNo(a)}`;
    const base = { br: Number(a.br), ac: vc(fullAcNo(a)), sr: a.oldSr, co: vc(a.oldShareCo, 100), dt: a.sancdt };
    await tx(async q => {
      const found = await q(`SELECT S.Status, RTRIM(S.MakerName) AS MakerName, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt,
          CASE WHEN ${CLAIM_LIVE} THEN 1 ELSE 0 END AS ClaimActive,
          (SELECT COUNT(*) FROM dbo.SecurityMaster p WHERE p.BrCode=S.BrCode AND p.AcNo=S.AcNo AND p.SrNo=S.SrNo AND p.ShareCo=S.ShareCo AND p.Sancdt<S.Sancdt) AS EarlierVals
        FROM dbo.SecurityMaster S WITH (UPDLOCK, ROWLOCK) WHERE S.BrCode=@br AND S.AcNo=@ac AND S.SrNo=@sr AND S.ShareCo=@co AND S.Sancdt=CONVERT(datetime,@dt,126)`, base);
      const f = found.recordset[0];
      if (!f) { const e = new Error('missing'); e.missing = true; throw e; }
      if (Number(f.Status) === 1) { const e = new Error('authorized'); e.authorized = true; throw e; }
      if (String(f.MakerName).toUpperCase() !== req.user.userCode.toUpperCase()) { const e = new Error('notmaker'); e.notMaker = true; throw e; }
      if (Number(f.ClaimActive) === 1) { const e = new Error('claimed'); e.claimed = true; throw e; }
      const later = Number(f.EarlierVals) > 0; // a later valuation of an existing security: the company is fixed, the share units can be changed
      const unit = a.shareUnit;
      const pr = await val.priceFor(q, later ? f.ShareCo : a.shareCo, a.shareAmt);   // typed Share Amt per Share (if given and allowed), else the latest uploaded price
      if (tooBig(unit, pr.price)) { const e = new Error('big'); e.big = true; throw e; }
      const coName = later ? f.ShareCo : pr.name;
      await q(`UPDATE dbo.SecurityMaster SET ShareCo=@newco, ShareUnit=@unit, ShareAmt=@amt, TotShareAmt=${TOTAL_SQL}, TotShareAmtEffDate=GETDATE(),
          CheckerName='PENDING', CheckerDate=GETDATE(), Status=0, ModifiedBy=@usr, ModifiedDate=GETDATE(), ClaimedBy=NULL, ClaimedAt=NULL
        WHERE ${keyPreds}`, { ...base, newco: vc(coName, 100), unit, amt: amtParam(pr.price), usr: vc(req.user.userCode, 30) });
      await logHist(q, { br: Number(a.br), ac: fullAcNo(a), sr: a.oldSr, co: coName, act: 'EDITED', old: f, remarks: pr.manual && Math.abs(Number(f.ShareAmt) - pr.price) > 0.00005 ? `${MANUAL_REMARK} from ${f.ShareAmt} to ${pr.price}` : null, user: req.user, sdExpr: ISO_SD, sdParams: { dt: a.sancdt } });
      await recordEvent(q, req, 'EDITED', Number(a.br), fullAcNo(a), a.oldSr, coName, `Entry edited (waits for authorization): ${coName}, ${unit} units at ${pr.price} per share`);
    });
    await audit(req, 'SECURITY_ROW_EDITED_PENDING_AUTH', 'SecurityMaster', `${key}#${a.oldSr}`, { shareCo: a.shareCo, shareUnit: a.shareUnit, shareAmtPerShare: a.shareAmt != null ? a.shareAmt : undefined, priceSource: a.shareAmt != null ? 'typed by the user' : 'uploaded file', was: { shareCo: a.oldShareCo } });
    const out = await rowsAfter(query, a);
    res.json({ ok: true, ...out, message: 'Changes saved to the database. Status is Entered (0) and authorization is required.' });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) });
    if (e.userError) return res.status(e.status || 400).json({ error: e.message });
    if (e.badCompany) return res.status(400).json({ error: 'Share Co must be chosen from the list.' });
    if (e.missing) return res.status(404).json({ error: 'The record was not found; refresh the account and try again.' });
    if (e.authorized) return res.status(409).json({ error: 'An authorized entry cannot be edited. Add a new valuation (Revalue) instead.' });
    if (e.notMaker) return res.status(403).json({ error: 'Only the maker who entered this entry can edit it.' });
    if (e.claimed) return res.status(409).json({ error: 'A checker has taken this entry for authorization, so it cannot be edited right now. Ask the checker to release it, or wait.' });
    if (e.big || e.number === 8115) return res.status(400).json({ error: TOTAL_ERR });
    if (e.number === 2627 || e.number === 2601) return res.status(409).json({ error: 'That Share Co already exists for this record key.' });
    safeError(res, e);
  }
});

// ---------- Delete ----------
// Not yet authorized: only the maker who entered it (and not while a checker has taken it). Authorized: any CHECKER (everyone except Clerk and ATM Entry - the same people who
// may authorize) or an admin account (ADMIN_USERCODES), whether they authorized it themselves or someone else did, with a reason and an explicit confirmation.
// Before the row is removed, a DELETED line is written to SecurityMasterHistory (append-only) with the values that were deleted,
// who deleted them and when - in the same transaction, so the removal and its record either both happen or neither does.
const delSchema = z.object({
  br: z.string().trim().regex(/^\d{2}$/), prd: z.string().trim().regex(/^\d{3,4}$/), ac: z.string().trim().regex(/^\d+$/),
  sr: z.coerce.number().int().positive(), shareCo: z.string().trim().min(1).max(100), sancdt: isoDt, reason: z.string().trim().max(150).optional(),
  confirmed: z.boolean().optional()   // the user answered "Are you sure?" - required to delete an AUTHORIZED entry
});
app.delete('/api/security', ...guard, async (req, res) => {
  try {
    const a = delSchema.parse(req.body);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const key = `${a.br}/${fullAcNo(a)}`;
    const p = { br: Number(a.br), ac: vc(fullAcNo(a)), sr: a.sr, co: vc(a.shareCo, 100), dt: a.sancdt };
    const admin = isAdmin(req.user);
    let gone = null;
    await tx(async q => {
      const f = await q(`SELECT S.Status, RTRIM(S.MakerName) AS MakerName, RTRIM(S.CheckerName) AS CheckerName, S.CheckerDate, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt, CASE WHEN ${CLAIM_LIVE} THEN 1 ELSE 0 END AS ClaimActive
        FROM dbo.SecurityMaster S WITH (UPDLOCK, ROWLOCK) WHERE S.BrCode=@br AND S.AcNo=@ac AND S.SrNo=@sr AND S.ShareCo=@co AND S.Sancdt=CONVERT(datetime,@dt,126)`, p);
      const r = f.recordset[0];
      if (!r) { const e = new Error('missing'); e.missing = true; throw e; }
      let remarks = null;
      if (Number(r.Status) === 1) {
        if (!admin && !req.user.canAuthorize) { const e = new Error('authorized'); e.authorized = true; throw e; }
        if (!a.reason || a.reason.length < 5) { const e = new Error('reason'); e.needReason = true; throw e; }
        if (a.confirmed !== true) { const e = new Error('confirm'); e.needConfirm = true; throw e; }
        const ck = String(r.CheckerName || '').trim().toUpperCase(), self = ck === req.user.userCode.toUpperCase();
        remarks = `Deleted after authorization (authorized by ${self ? 'the same user' : r.CheckerName}): ${a.reason}`;
      } else {
        if (!admin && String(r.MakerName).toUpperCase() !== req.user.userCode.toUpperCase()) { const e = new Error('notmaker'); e.notMaker = true; throw e; }
        if (!admin && Number(r.ClaimActive) === 1) { const e = new Error('claimed'); e.claimed = true; throw e; }
        if (a.reason) remarks = a.reason;
      }
      gone = r;
      await logHist(q, { br: Number(a.br), ac: fullAcNo(a), sr: a.sr, co: a.shareCo, act: 'DELETED', remarks, user: req.user, sdExpr: ISO_SD, sdParams: { dt: a.sancdt } });
      // Tell the database trigger (sql/11) that this delete is the portal's own and already has a named history line above.
      await q('SET CONTEXT_INFO 0x504F5254414C44454C');
      await q(`DELETE dbo.SecurityMaster WHERE ${keyPreds}`, p);
      await q('SET CONTEXT_INFO 0x0');
      await recordEvent(q, req, 'DELETED', Number(a.br), fullAcNo(a), a.sr, a.shareCo, `Entry deleted${remarks ? ': ' + remarks : ''}`);
    });
    await audit(req, 'SECURITY_ROW_DELETED', 'SecurityMaster', `${key}#${a.sr}`, { shareCo: gone.ShareCo, shareUnit: gone.ShareUnit, shareAmtPerShare: gone.ShareAmt, totShareAmt: gone.TotShareAmt, wasAuthorized: Number(gone.Status) === 1, authorizedBy: Number(gone.Status) === 1 ? gone.CheckerName : null, authorizedAt: Number(gone.Status) === 1 ? gone.CheckerDate : null, madeBy: gone.MakerName, deletedBy: req.user.userCode, deletedByName: req.user.userName, reason: a.reason || null });
    const out = await rowsAfter(query, a);
    res.json({ ok: true, ...out, message: `Entry Sr ${a.sr} deleted. The deletion is recorded in the history.` });
  } catch (e) {
    if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) });
    if (e.missing) return res.status(404).json({ error: 'The record was not found; refresh the account and try again.' });
    if (e.authorized) return res.status(403).json({ error: 'An authorized entry can only be deleted by a checker (not by Clerk or ATM Entry users).' });
    if (e.needConfirm) return res.status(400).json({ error: 'Please confirm the deletion (Are you sure?) before an authorized entry is deleted.' });
    if (e.needReason) return res.status(400).json({ error: 'Enter the reason for deleting an authorized entry (at least 5 characters).' });
    if (e.notMaker) return res.status(403).json({ error: 'Only the maker who entered this entry can delete it.' });
    if (e.claimed) return res.status(409).json({ error: 'A checker has taken this entry for authorization, so it cannot be deleted right now.' });
    safeError(res, e);
  }
});

// ---------- Authorization (checkers) ----------
// Eligible = every user except Clerk and ATM Entry. Four-eyes: a user never sees or authorizes an entry they entered / edited / modified (per the history, for that very valuation).
// An entry a checker has TAKEN (ClaimedBy / ClaimedAt) is hidden from every other checker until the holder authorizes it, releases it, or CLAIM_MINUTES pass without action.
const ELIGIBLE = `S.Status=0 AND RTRIM(S.MakerName)<>@me AND RTRIM(S.ModifiedBy)<>@me
  AND NOT EXISTS (SELECT 1 FROM dbo.SecurityMasterHistory H WHERE H.BrCode=S.BrCode AND H.AcNo=RTRIM(S.AcNo) AND H.SrNo=S.SrNo AND H.Sancdt=S.Sancdt
                  AND RTRIM(H.ActionBy)=@me AND H.Action IN ('ADDED','EDITED','REVALUED','MIGRATED'))`;
const MINE_LIVE = `(RTRIM(S.ClaimedBy)=@me AND S.ClaimedAt>=DATEADD(minute,-${cfg.claimMinutes},GETDATE()))`;
const NOT_TAKEN_BY_OTHERS = `(S.ClaimedBy IS NULL OR RTRIM(S.ClaimedBy)=@me OR S.ClaimedAt<DATEADD(minute,-${cfg.claimMinutes},GETDATE()))`;
const needChecker = (req, res) => { if (req.user.canAuthorize) return true; res.status(403).json({ error: 'Authorization is not available for Clerk and ATM Entry users.' }); return false; };
const queueScope = req => ({ all: req.user.brCode === ALL_BRANCHES_BRCODE ? 1 : 0, br: req.user.brCode, me: vc(req.user.userCode, 30) });
const QUEUE_WHERE = `${ELIGIBLE} AND ${NOT_TAKEN_BY_OTHERS} AND (@all=1 OR S.BrCode=@br)`;

app.get('/api/authorizations', ...guard, async (req, res) => {
  try {
    if (!needChecker(req, res)) return;
    const r = await query(`SELECT S.BrCode, S.AcNo, S.Sancdt, S.SrNo, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt, S.TotShareAmtEffDate,
        RTRIM(S.MakerName) AS MakerName, S.MakerDate, RTRIM(S.ModifiedBy) AS ModifiedBy, S.ModifiedDate, S.Status, S.ClaimedAt,
        CASE WHEN ${MINE_LIVE} THEN 1 ELSE 0 END AS Mine,
        (SELECT TOP(1) p.ShareAmt FROM dbo.SecurityMaster p WHERE p.BrCode=S.BrCode AND p.AcNo=S.AcNo AND p.SrNo=S.SrNo AND p.ShareCo=S.ShareCo AND p.Sancdt<S.Sancdt ORDER BY p.Sancdt DESC) AS PrevShareAmt,
        (SELECT TOP(1) p.TotShareAmt FROM dbo.SecurityMaster p WHERE p.BrCode=S.BrCode AND p.AcNo=S.AcNo AND p.SrNo=S.SrNo AND p.ShareCo=S.ShareCo AND p.Sancdt<S.Sancdt ORDER BY p.Sancdt DESC) AS PrevTotShareAmt, ${PX_COLS}
      FROM dbo.SecurityMaster S ${PX_APPLY} WHERE ${QUEUE_WHERE} ORDER BY S.MakerDate, S.BrCode, S.AcNo, S.SrNo`, queueScope(req));
    res.json({ ok: true, rows: r.recordset.map(markPrice) });
  } catch (e) { safeError(res, e); }
});

// Notification for the checker: how many entries wait for them, and how many they have already taken but not finished.
app.get('/api/authorizations/count', ...guard, async (req, res) => {
  try {
    if (!req.user.canAuthorize) return res.json({ ok: true, waiting: 0, mine: 0 });
    const r = await query(`SELECT COUNT(*) AS total, SUM(CASE WHEN ${MINE_LIVE} THEN 1 ELSE 0 END) AS mine FROM dbo.SecurityMaster S WHERE ${QUEUE_WHERE}`, queueScope(req));
    const total = Number(r.recordset[0].total || 0), mine = Number(r.recordset[0].mine || 0);
    res.json({ ok: true, waiting: total - mine, mine });
  } catch (e) { safeError(res, e); }
});

const keyBody = z.object({ br: z.coerce.number().int(), ac: z.string().min(1).max(32), sancdt: isoDt, sr: z.coerce.number().int().positive(), shareCo: z.string().min(1).max(100) });
const keySql = 'S.BrCode=@br AND S.AcNo=@ac AND S.Sancdt=CONVERT(datetime,@dt,126) AND S.SrNo=@sr AND S.ShareCo=@co';
const keyParams = (b, req) => ({ br: b.br, ac: vc(b.ac, 32), dt: b.sancdt, sr: b.sr, co: vc(b.shareCo, 100), me: vc(req.user.userCode, 30) });

// A checker TAKES an entry to authorize it: from now on no other checker sees it, and the database records who took it and when.
app.post('/api/authorizations/claim', ...guard, async (req, res) => {
  try {
    if (!needChecker(req, res)) return;
    const b = keyBody.parse(req.body);
    if (!canAccessBranch(req.user, b.br)) return res.status(403).json({ error: 'You do not have access to this branch.' });
    let changed = 0;
    await tx(async q => {
      const r = await q(`UPDATE S SET ClaimedBy=@me, ClaimedAt=GETDATE() FROM dbo.SecurityMaster S WHERE ${keySql} AND ${ELIGIBLE} AND ${NOT_TAKEN_BY_OTHERS}; SELECT @@ROWCOUNT AS changed;`, keyParams(b, req));
      changed = r.recordset[0]?.changed || 0;
      if (!changed) return;
      await logHist(q, { br: b.br, ac: b.ac, sr: b.sr, co: b.shareCo, act: 'CLAIMED', user: req.user, sdExpr: ISO_SD, sdParams: { dt: b.sancdt } });
    });
    if (!changed) return res.status(409).json({ error: 'This entry is no longer available: another checker has taken it, it was changed or deleted, or you entered / edited it yourself. Refresh the queue.' });
    await audit(req, 'SECURITY_ROW_TAKEN_FOR_AUTH', 'SecurityMaster', `${b.br}/${b.ac}#${b.sr}`);
    res.json({ ok: true, message: `Entry taken. Other checkers can no longer see it; it stays with you for ${cfg.claimMinutes} minutes. Authorize it or release it.` });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// Give an entry back (other checkers see it again, and its maker can edit it again).
app.post('/api/authorizations/release', ...guard, async (req, res) => {
  try {
    if (!needChecker(req, res)) return;
    const b = keyBody.parse(req.body);
    if (!canAccessBranch(req.user, b.br)) return res.status(403).json({ error: 'You do not have access to this branch.' });
    let changed = 0;
    await tx(async q => {
      const r = await q(`UPDATE S SET ClaimedBy=NULL, ClaimedAt=NULL FROM dbo.SecurityMaster S WHERE ${keySql} AND S.Status=0 AND RTRIM(S.ClaimedBy)=@me; SELECT @@ROWCOUNT AS changed;`, keyParams(b, req));
      changed = r.recordset[0]?.changed || 0;
      if (!changed) return;
      await logHist(q, { br: b.br, ac: b.ac, sr: b.sr, co: b.shareCo, act: 'RELEASED', user: req.user, sdExpr: ISO_SD, sdParams: { dt: b.sancdt } });
    });
    if (!changed) return res.status(409).json({ error: 'You do not hold this entry any more. Refresh the queue.' });
    await audit(req, 'SECURITY_ROW_RELEASED', 'SecurityMaster', `${b.br}/${b.ac}#${b.sr}`);
    res.json({ ok: true, message: 'Entry released.' });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// Authorize an entry you have taken. The maker (and anyone who entered / edited it) cannot authorize it.
app.post('/api/authorizations/authorize', ...guard, async (req, res) => {
  try {
    if (!needChecker(req, res)) return;
    const b = keyBody.extend({
      // The values the checker was looking at. If the maker changed them meanwhile, nothing is authorized.
      shareUnit: z.coerce.number().int(), shareAmt: z.coerce.number(), totShareAmt: z.coerce.number()
    }).parse(req.body);
    if (!canAccessBranch(req.user, b.br)) return res.status(403).json({ error: 'You do not have access to this branch.' });
    let changed = 0;
    await tx(async q => {
      // The price of an entry is always the latest uploaded price (nobody types one). A checker therefore cannot authorize an entry that still carries an older price:
      // an upload re-prices waiting entries in place, so this only stops an entry that was changed outside the portal or while the upload was running.
      // PRICE_EDITABLE=true (default): a typed price may differ from the uploaded one - the checker sees both side by side. PRICE_EDITABLE=false keeps the old guard.
      const co = cfg.priceEditable ? null : (await val.getBook()).resolve(b.shareCo), latest = co && co.company.Listed && co.company.Price > 0 ? Math.round(co.company.Price * 1e4) / 1e4 : null;
      if (latest != null && Math.abs(latest - Number(b.shareAmt)) > 0.00005) { const e = new Error(`Not authorized: this entry carries ${b.shareAmt} per share, but the latest uploaded price of ${co.company.Name} is ${latest}. Refresh the queue: waiting entries are re-priced whenever a price file is uploaded.`); e.userError = true; e.status = 409; throw e; }
      const r = await q(`UPDATE S SET CheckerName=@me, CheckerDate=GETDATE(), Status=1
        FROM dbo.SecurityMaster S
        WHERE ${keySql} AND S.ShareUnit=@unit AND S.ShareAmt=@amt AND S.TotShareAmt=@tot AND ${ELIGIBLE} AND ${MINE_LIVE};
        SELECT @@ROWCOUNT AS changed;`, { ...keyParams(b, req), unit: b.shareUnit, amt: amtParam(b.shareAmt), tot: amtParam(b.totShareAmt) });
      changed = r.recordset[0]?.changed || 0;
      if (!changed) return;
      await logHist(q, { br: b.br, ac: b.ac, sr: b.sr, co: b.shareCo, act: 'AUTHORIZED', user: req.user, sdExpr: ISO_SD, sdParams: { dt: b.sancdt } });
      await recordEvent(q, req, 'AUTHORIZED', b.br, b.ac, b.sr, b.shareCo, `Entry authorized: ${b.shareUnit} units at ${b.shareAmt} per share (total ${b.totShareAmt})`);
    });
    if (!changed) return res.status(409).json({ error: 'Not authorized: take the entry for authorization first (your hold may have expired or been released), or it was changed after you opened it, or you entered / edited it yourself. Refresh the queue.' });
    await audit(req, 'SECURITY_ROW_AUTHORIZED', 'SecurityMaster', `${b.br}/${b.ac}#${b.sr}`);
    res.json({ ok: true, message: 'Entry authorized. Status is now 1.' });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});


// ---------- Bulk work for checkers: take / authorize / take-and-authorize / release / delete several entries at once ----------
// Every entry is handled in its OWN transaction with exactly the rules of the single-entry routes above (four-eyes, holds, the values the checker saw),
// so one entry that cannot be done (changed, taken by someone else ...) never stops the others; the answer lists what happened to each.
// DELETE: a checker removes an entry that is waiting for authorization and that he did not enter / edit himself; a reason is compulsory and goes to the history
// and to the maker as a note (dbo.SecurityDeleteNotice, sql/33) that he sees in the portal.
const soft = msg => Object.assign(new Error(msg), { soft: true });
const bulkItem = keyBody.extend({ shareUnit: z.coerce.number().int().optional(), shareAmt: z.coerce.number().optional(), totShareAmt: z.coerce.number().optional() });
const bulkBody = z.object({ action: z.enum(['take', 'authorize', 'takeauthorize', 'release', 'delete']), reason: z.string().trim().max(250).optional(), items: z.array(bulkItem).min(1, 'Select at least one entry.').max(200, 'At most 200 entries at a time.') });
const BULK_AUDIT = { take: 'SECURITY_ROW_TAKEN_FOR_AUTH', authorize: 'SECURITY_ROW_AUTHORIZED', takeauthorize: 'SECURITY_ROW_AUTHORIZED', release: 'SECURITY_ROW_RELEASED', delete: 'SECURITY_ROW_DELETED_BY_CHECKER' };
let noticeOk = false;
const noticeReady = async () => { if (noticeOk) return true; try { const r = await query(`SELECT OBJECT_ID(N'dbo.SecurityDeleteNotice', N'U') AS id`); noticeOk = !!r.recordset[0].id; } catch (e) { noticeOk = false; } return noticeOk; };

async function bulkOne(req, action, b, reason) {
  if (!canAccessBranch(req.user, b.br)) throw soft('You do not have access to this branch.');
  const pr = keyParams(b, req), hp = { br: b.br, ac: b.ac, sr: b.sr, co: b.shareCo, user: req.user, sdExpr: ISO_SD, sdParams: { dt: b.sancdt } };
  await tx(async q => {
    if (action === 'take' || action === 'takeauthorize') {
      const r = await q(`UPDATE S SET ClaimedBy=@me, ClaimedAt=GETDATE() FROM dbo.SecurityMaster S WHERE ${keySql} AND ${ELIGIBLE} AND ${NOT_TAKEN_BY_OTHERS}; SELECT @@ROWCOUNT AS changed;`, pr);
      if (!(r.recordset[0] && r.recordset[0].changed)) throw soft('No longer available: another checker has taken it, it was changed or deleted, or you entered / edited it yourself.');
      await logHist(q, { ...hp, act: 'CLAIMED' });
    }
    if (action === 'release') {
      const r = await q(`UPDATE S SET ClaimedBy=NULL, ClaimedAt=NULL FROM dbo.SecurityMaster S WHERE ${keySql} AND S.Status=0 AND RTRIM(S.ClaimedBy)=@me; SELECT @@ROWCOUNT AS changed;`, pr);
      if (!(r.recordset[0] && r.recordset[0].changed)) throw soft('You do not hold this entry any more.');
      await logHist(q, { ...hp, act: 'RELEASED' });
    }
    if (action === 'authorize' || action === 'takeauthorize') {
      if (b.shareUnit == null || b.shareAmt == null || b.totShareAmt == null) throw soft('The values you saw are missing; refresh the queue.');
      const co = cfg.priceEditable ? null : (await val.getBook()).resolve(b.shareCo), latest = co && co.company.Listed && co.company.Price > 0 ? Math.round(co.company.Price * 1e4) / 1e4 : null;
      if (latest != null && Math.abs(latest - Number(b.shareAmt)) > 0.00005) throw soft(`This entry carries ${b.shareAmt} per share but the latest uploaded price of ${co.company.Name} is ${latest}. Refresh the queue.`);
      const r = await q(`UPDATE S SET CheckerName=@me, CheckerDate=GETDATE(), Status=1 FROM dbo.SecurityMaster S
        WHERE ${keySql} AND S.ShareUnit=@unit AND S.ShareAmt=@amt AND S.TotShareAmt=@tot AND ${ELIGIBLE} AND ${MINE_LIVE}; SELECT @@ROWCOUNT AS changed;`, { ...pr, unit: b.shareUnit, amt: amtParam(b.shareAmt), tot: amtParam(b.totShareAmt) });
      if (!(r.recordset[0] && r.recordset[0].changed)) throw soft('Not authorized: take it first, or it was changed after you opened it, or you entered / edited it yourself.');
      await logHist(q, { ...hp, act: 'AUTHORIZED' });
      await recordEvent(q, req, 'AUTHORIZED', b.br, b.ac, b.sr, b.shareCo, `Entry authorized: ${b.shareUnit} units at ${b.shareAmt} per share (total ${b.totShareAmt})`);
    }
    if (action === 'delete') {
      const f = await q(`SELECT RTRIM(S.MakerName) AS MakerName, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt FROM dbo.SecurityMaster S WITH (UPDLOCK, ROWLOCK)
        WHERE ${keySql} AND ${ELIGIBLE} AND ${NOT_TAKEN_BY_OTHERS}`, pr);
      const r = f.recordset[0];
      if (!r) throw soft('No longer available: another checker has taken it, it was authorized, changed or deleted, or you entered / edited it yourself.');
      await logHist(q, { ...hp, act: 'DELETED', remarks: `Deleted by checker ${req.user.userName}: ${reason}` });   // the history line first (it reads the row)
      await q(`INSERT dbo.SecurityDeleteNotice (BrCode, AcNo, SrNo, ShareCo, Sancdt, ShareUnit, ShareAmt, TotShareAmt, MakerCode, DeletedBy, DeletedByName, Reason)
        VALUES (@br, @ac, @sr, @co, CONVERT(datetime, @dt, 126), @u, @a, @t, @mk, @me, @men, @rsn)`,
      { ...pr, u: { type: sql.Int, value: r.ShareUnit }, a: { type: sql.Decimal(19, 4), value: r.ShareAmt }, t: { type: sql.Decimal(19, 4), value: r.TotShareAmt }, mk: vc(r.MakerName, 30), men: vc(req.user.userName, 100), rsn: { type: sql.NVarChar(300), value: reason } });
      await q('SET CONTEXT_INFO 0x504F5254414C44454C');       // tells the delete trigger (sql/11) that this is the portal's own delete with a named history line
      await q(`DELETE dbo.SecurityMaster WHERE ${keyPreds}`, { br: pr.br, ac: pr.ac, sr: pr.sr, co: pr.co, dt: pr.dt });
      await q('SET CONTEXT_INFO 0x0');
      await recordEvent(q, req, 'DELETED', b.br, b.ac, b.sr, b.shareCo, `Entry deleted by checker: ${reason}`);
    }
  });
}

app.post('/api/authorizations/bulk', ...guard, async (req, res) => {
  try {
    if (!needChecker(req, res)) return;
    const b = bulkBody.parse(req.body);
    if (b.action === 'delete') {
      if (!b.reason || b.reason.length < 5) return res.status(400).json({ error: 'Enter the reason for deleting (at least 5 characters). The maker will be shown this reason.' });
      if (!(await noticeReady())) return res.status(503).json({ error: 'Deleting by a checker is not switched on yet: run sql\\33_checker_delete_notices.sql in SSMS (database LoanShareDB).' });
    }
    const results = [];
    for (const it of b.items) {
      const key = `${it.br}/${it.ac}#${it.sr}`;
      try { await bulkOne(req, b.action, it, b.reason); results.push({ key, shareCo: it.shareCo, ok: true }); await audit(req, BULK_AUDIT[b.action], 'SecurityMaster', key, b.action === 'delete' ? { reason: b.reason, shareCo: it.shareCo } : { bulk: true }); }
      catch (e) {
        if (e.soft) results.push({ key, shareCo: it.shareCo, ok: false, error: e.message });
        else if (e.busy) results.push({ key, shareCo: it.shareCo, ok: false, error: 'The portal was busy; try this entry again.' });
        else { console.error('[bulk]', key, e); results.push({ key, shareCo: it.shareCo, ok: false, error: 'Could not be processed (server error).' }); }
      }
    }
    const done = results.filter(r => r.ok).length;
    res.json({ ok: true, action: b.action, done, failed: results.length - done, results });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// The maker's notes: entries of his that a checker deleted, with the checker's reason. Unread first; read ones stay for 30 days.
app.get('/api/notices', ...guard, async (req, res) => {
  try {
    if (!(await noticeReady())) return res.json({ ok: true, unread: 0, rows: [] });
    const r = await query(`SELECT TOP 100 NoticeId, CreatedAt, BrCode, RTRIM(AcNo) AS AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt, TotShareAmt, RTRIM(DeletedBy) AS DeletedBy, RTRIM(DeletedByName) AS DeletedByName, Reason, SeenAt
      FROM dbo.SecurityDeleteNotice WHERE RTRIM(MakerCode)=@me AND (SeenAt IS NULL OR CreatedAt >= DATEADD(day, -30, GETDATE())) ORDER BY CASE WHEN SeenAt IS NULL THEN 0 ELSE 1 END, NoticeId DESC`, { me: vc(req.user.userCode, 30) });
    res.json({ ok: true, unread: r.recordset.filter(x => x.SeenAt == null).length, rows: r.recordset });
  } catch (e) { safeError(res, e); }
});
app.post('/api/notices/ack', ...guard, async (req, res) => {
  try {
    const b = z.object({ ids: z.array(z.coerce.number().int().positive()).max(200).optional(), all: z.boolean().optional() }).parse(req.body);
    if (!(await noticeReady())) return res.json({ ok: true });
    const ids = (b.ids || []).join(',') || '0';
    await query(`UPDATE dbo.SecurityDeleteNotice SET SeenAt=GETDATE(), SeenBy=@me WHERE SeenAt IS NULL AND RTRIM(MakerCode)=@me AND (${b.all ? '1=1' : '0=1'} OR NoticeId IN (${ids}))`, { me: vc(req.user.userCode, 30) });
    res.json({ ok: true });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});


// Core banking record for the account being viewed: EVERY column of the CoreAccount row and of its CoreSanction sanction rows
// (latest first), so whatever the core system holds about the account's limit / security is visible. Read-only.
// Needs SELECT on the two tables: sql/09_core_details_and_auditor.sql.
const plainVal = v => (Buffer.isBuffer(v) ? '(binary)' : typeof v === 'string' ? v.replace(/\s+$/, '') : v);
const plainRow = r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, plainVal(v)]));
app.get('/api/core', ...guard, async (req, res) => {
  try {
    const a = accountSchema.parse(req.query);
    if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
    const acc = await query(`SELECT TOP(1) * FROM dbo.CoreAccount${cfg.coreHint} WHERE LBrCode=@br AND PrdAcctId=@ac`, listParams(a));
    if (!acc.recordset.length) return res.status(404).json({ error: noAccountMsg(a) });
    const lim = await query(`SELECT TOP(20) * FROM dbo.CoreSanction${cfg.coreHint} WHERE LBrCode=@br AND PrdAcctId=@ac ORDER BY EffFromDate DESC`, listParams(a));
    await audit(req, 'CORE_DETAILS_VIEW', 'CoreAccount', `${a.br}/${fullAcNo(a)}`);
    res.json({ account: plainRow(acc.recordset[0]), sanctions: lim.recordset.map(plainRow) });
  } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); }
});

// Read-only auditor ("god mode") sign-in and search endpoints live in src/auditor.js (separate cookie, separate credentials).
require('./auditor')(app, { safeError });

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
app.use((err, req, res, next) => { console.error('[server]', err); const s = err.status && err.status < 500 ? err.status : 500; res.status(s).json({ error: s < 500 ? 'Bad request.' : 'Unexpected server error.' }); });

module.exports = app;

// ---------- Start-up, HTTPS, crash safety ----------
function warnAboutSettings() {
  const w = [];
  if (!cfg.production) w.push('NODE_ENV is not "production": error messages show technical detail. Set NODE_ENV=production for real use.');
  if (!cfg.httpsEnabled && !cfg.trustProxy) w.push('Traffic is NOT encrypted (no HTTPS certificate configured, no TLS proxy). Passwords and session cookies can be read on the network. See deploy/README-DEPLOY.md.');
  if (!cfg.allowDefaultPassword && DEFAULT_PASSWORD) w.push('DEFAULT_PASSWORD is set in .env but ALLOW_DEFAULT_PASSWORD is not true, so the shared default password is IGNORED and nobody can sign in with it.');
  if (cfg.allowDefaultPassword) w.push('ALLOW_DEFAULT_PASSWORD=true: anyone who knows the default password can sign in as any user who has not set a password. Use npm run issue-passwords instead.');
  if (!cfg.secureCookies) w.push('Session cookies are not marked Secure (fine only on plain HTTP inside a closed network).');
  for (const m of w) console.warn('[config] WARNING:', m);
}
async function connectWithRetry() {
  // Some networks let only part of the new connections through (the rest hang). Each try gives up after DB_CONNECT_TIMEOUT_MS, so many quick tries get through.
  const max = Math.max(1, Math.min(60, Number(process.env.DB_STARTUP_ATTEMPTS) || 20));
  for (let i = 1; ; i++) {
    try { await getPool(); if (i > 1) console.log(`[db] connected on attempt ${i}`); return; }
    catch (e) { console.error(`[db] could not connect (attempt ${i}/${max}): ${e.message}`); if (e.code === 'ELOGIN' || i >= max) throw e; await new Promise(r => setTimeout(r, 2000)); }
  }
}
function start() {
  const fs = require('fs'), http = require('http'), https = require('https');
  process.on('unhandledRejection', r => console.error('[unhandledRejection]', r)); // logged, the portal keeps running
  process.on('uncaughtException', e => { console.error('[uncaughtException]', e); setTimeout(() => process.exit(1), 500).unref(); }); // a service manager restarts it
  warnAboutSettings();
  connectWithRetry().then(async () => {
    try { await hist.init(query); if (!hist.state.available) console.warn('\n*** The account history table is not installed yet (sql\\28_account_history_and_exposure.sql): changes are still saved, but their LTV / Margin history is not recorded.\n'); } catch (e) { /* optional */ }
    try { await val.initCapabilities(query); if (!val.caps.v2) console.warn('\n*** Version 2 of the database is NOT installed yet (sql\\20_v2_schema.sql, 21_v2_procedures.sql, 22_v2_permissions.sql): delisted shares, restore and the price lock need it. ***\n'); } catch (e) { console.warn('[start] cannot read the price tables:', e.message); }
    pulse.start(cfg.pulseMs);
    try { require('./outstanding').startBackground(query); } catch (e) { console.warn('[outstanding]', e.message); }   // SPEED: outstanding balances refresh in the background, pages never wait for it
    let server;
    if (cfg.httpsEnabled) {
      const tls = process.env.HTTPS_PFX_FILE
        ? { pfx: fs.readFileSync(process.env.HTTPS_PFX_FILE), passphrase: process.env.HTTPS_PFX_PASSPHRASE || undefined }
        : { key: fs.readFileSync(process.env.HTTPS_KEY_FILE), cert: fs.readFileSync(process.env.HTTPS_CERT_FILE) };
      server = https.createServer({ ...tls, minVersion: 'TLSv1.2' }, app);
    } else server = http.createServer(app);
    server.headersTimeout = 20000; server.requestTimeout = 60000; server.keepAliveTimeout = 30000; // slow-connection (slowloris) protection
    server.listen(cfg.port, cfg.host, () => console.log(`Share security portal listening on ${cfg.httpsEnabled ? 'https' : 'http'}://${cfg.host}:${cfg.port} (pid ${process.pid})`));
    const redirectPort = Number(process.env.HTTP_REDIRECT_PORT || 0);
    if (cfg.httpsEnabled && redirectPort) { // optional: http://server  ->  https://server:PORT
      http.createServer((req, res) => {
        const host = process.env.APP_BASE_URL ? new URL(process.env.APP_BASE_URL).host : String(req.headers.host || '').replace(/:\d+$/, '').replace(/[^A-Za-z0-9.\-\[\]:]/g, '') + ':' + cfg.port;
        res.writeHead(301, { Location: `https://${host}${/^\/[^/\\]/.test(req.url) || req.url === '/' ? req.url : '/'}` }); res.end();
      }).listen(redirectPort, cfg.host);
    }
    const stop = () => { console.log('Shutting down...'); server.close(() => closePool().finally(() => process.exit(0))); setTimeout(() => process.exit(0), 10000).unref(); };
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
  }).catch(e => {
    console.error('Could not connect to SQL Server. Check .env and SQL Server TCP/IP settings.', e.message);
    if (e.code === 'ELOGIN' || /Login failed/i.test(String(e.message))) console.error(`\n>>> The database refused the login${String(process.env.DB_AUTH || 'windows').toLowerCase() === 'windows' ? ' of the Windows user that started the portal. Put DB_AUTH=sql, DB_USER=portal_app and DB_PASSWORD=... in this folder\'s .env (the same values as the Share Value & Margin portal\'s .env), then start again.' : ` for the SQL login "${process.env.DB_USER}". Check DB_USER / DB_PASSWORD in .env and that this login has access to ${process.env.DB_NAME || 'LoanShareDB'} (sql\\03_permissions.sql).`}\n`);
    process.exit(1);
  });
}
module.exports.start = start;
if (require.main === module) start();
