require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const { query, tx, vc, sql, getPool, withRetry, closePool } = require('./db');
const { forgetUser, auth, ready, login, logout, cleanName, portalAllowed, canUpload, canDelete, canAuthorizeUser, canDbAdmin, canDbAuthorize } = require('./auth');
const dbedit = require('./dbedit');
const dbchange = require('./dbchange');
const { audit } = require('./audit');
const cfg = require('./config');
const hasher = require('./hash');
const svc = require('./service');
const acctHist = require('./events');
const R = require('./reports');
const pulse = require('./pulse');

if (cfg.allowDefaultPassword && cfg.defaultPassword.length < 10) { console.error('ALLOW_DEFAULT_PASSWORD=true needs a DEFAULT_PASSWORD of at least 10 characters in .env.'); process.exit(1); }

// A missing .env is the most common start-up problem: without it the portal uses the WINDOWS login of the person running it (and the connection fails).
(() => { const fs = require('fs'), pth = require('path'), envFile = pth.join(__dirname, '..', '.env');
  if (!fs.existsSync(envFile)) console.error(`\n*** There is no .env file in ${pth.join(__dirname, '..')}. Copy the .env of your working portal folder here (it holds DB_AUTH=sql, DB_USER, DB_PASSWORD, DB_SERVER=127.0.0.1, DB_PORT=1433, DB_NAME=LoanShareDB). Without it the portal tries the Windows login of the current user and fails with "Login failed for user 'DOMAIN\\\\User'". ***\n`);
  else if (String(process.env.DB_AUTH || '').toLowerCase() !== 'sql') console.warn('\n*** .env has no DB_AUTH=sql: the portal will use the Windows login of the current user. If you see "Login failed for user ..." add DB_AUTH=sql, DB_USER=portal_app and DB_PASSWORD=... ***\n'); })();
if (!/LoanShareDB/i.test(String(process.env.DB_NAME || ''))) console.warn('\n*** DB_NAME is not LoanShareDB. All tables of the portals (SecurityMaster, ShareCompany, ShareMarketValue, UserMaster ... and the history tables) live in LoanShareDB on server 127.0.0.1,1433; the core banking tables CoreBalance, CoreAccount, CoreSanction are read from COREBANKDB through synonyms of that database. Check .env.');
const app = express();
app.disable('x-powered-by'); app.set('trust proxy', cfg.trustProxy || false);
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const isDefaultPassword = p => cfg.allowDefaultPassword && crypto.timingSafeEqual(sha(p), sha(cfg.defaultPassword));
const clientIp = req => String(req.ip || req.socket.remoteAddress || '').slice(0, 64);
const SECURE = cfg.secureCookies;

app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: SECURE ? [] : null } }, hsts: SECURE }));
let compression = null; try { compression = require('compression'); } catch (e) { console.warn('[start] "compression" is not installed (run npm install): responses will not be compressed.'); }
if (compression) app.use(compression({ filter: (req, res) => req.path !== '/api/stream' && compression.filter(req, res) }));
app.use((req, res, next) => { const t0 = process.hrtime.bigint(); res.on('finish', () => { const ms = Number(process.hrtime.bigint() - t0) / 1e6; if (ms >= cfg.slowMs && req.path !== '/api/stream') console.warn(`[slow] ${req.method} ${req.path} ${Math.round(ms)} ms`); }); next(); });
app.use(express.json({ limit: '20kb' }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, '..', 'public'), { etag: true, maxAge: 0, setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));

const ipFails = new Map();
const recentIpFails = ip => { const cut = Date.now() - cfg.failWindowMin * 60000, a = (ipFails.get(ip) || []).filter(t => t > cut); if (a.length) ipFails.set(ip, a); else ipFails.delete(ip); return a; };
const noteIpFail = ip => { const a = recentIpFails(ip); a.push(Date.now()); ipFails.set(ip, a); };
setInterval(() => { for (const ip of [...ipFails.keys()]) recentIpFails(ip); }, 5 * 60000).unref();
const newRef = () => crypto.randomBytes(3).toString('hex').toUpperCase();
const safeError = (res, err) => {
  if (err && err.userError) return res.status(err.status || 400).json({ error: err.message });
  if (err && err.busy) return res.status(503).json({ error: 'The portal is busy right now. Please try again in a few seconds.' });
  const ref = newRef(); console.error(`[error ${ref}]`, err);
  res.status(500).json({ error: cfg.production ? `A server error occurred (reference ${ref}). Please tell IT with this reference.` : `${err && err.message} (reference ${ref})` });
};
const zodMsg = e => e.issues[0].message;
const wrap = fn => async (req, res) => { try { await fn(req, res); } catch (e) { if (e instanceof z.ZodError) return res.status(400).json({ error: zodMsg(e) }); safeError(res, e); } };

// browser mutations must be same-origin
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  try { const o = new URL(req.headers.origin); if (!(o.host === req.get('host') || (process.env.APP_BASE_URL && o.origin === new URL(process.env.APP_BASE_URL).origin))) return res.status(403).json({ error: 'Cross-origin request blocked.' }); }
  catch { return res.status(403).json({ error: 'Origin validation failed.' }); }
  next();
});
app.get('/api/health', async (req, res) => {
  try { await getPool(); await query('SELECT DB_NAME() AS databaseName'); res.json({ ok: true, database: 'connected' }); }
  catch (e) { res.status(503).json({ ok: false, database: 'unavailable', error: cfg.production ? 'Database connection failed.' : e.message }); }
});

/* ---------------- sign-in: same UserMaster, same passwords as the Share Security Entry portal ---------------- */
const userView = u => ({ userCode: u.userCode, userName: u.userName, brCode: u.brCode, mustReset: !!u.mustReset, codeDesc: u.codeDesc || '', canUpload: canUpload(u.userCode), canDelete: canDelete(u.userCode) && svc.caps.v2, canAuthorize: !!u.canAuthorize, canDbAdmin: canDbAdmin(u.userCode) && !!svc.caps.dbedit, canDbAuthorize: canDbAuthorize(u.userCode) && !!svc.caps.dbedit, allBranches: u.brCode === cfg.allBranchesBrCode });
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
    const fails = (await query(`SELECT COUNT(*) AS total, SUM(CASE WHEN IpAddress=@ip THEN 1 ELSE 0 END) AS mine FROM dbo.SVAuditLog WHERE Action='LOGIN_FAILED' AND EntityKey=@k AND CreatedAt>DATEADD(minute,-${cfg.failWindowMin},SYSUTCDATETIME())`, { k: key, ip: vc(ip, 64) })).recordset[0];
    if (Number(fails.mine || 0) >= cfg.lockPerUserIp || Number(fails.total || 0) >= cfg.lockPerUser) return res.status(429).json({ error: `Too many failed attempts for this User Code. Try again in ${cfg.failWindowMin} minutes.` });
    const r = cfg.blocked.has(key) ? { recordset: [] } : await query('SELECT UsrCode1, UsrName, UsrBrCode, GrpCd, CodeDesc, Status, PasswordHash, MustResetPassword FROM dbo.UserMaster WHERE UsrCode1=@c ORDER BY UsrBrCode', { c: vc(input.userCode, 20) });
    let match = null;
    for (const u of r.recordset) { const ok = u.PasswordHash ? await hasher.compare(input.password, String(u.PasswordHash).trim()) : isDefaultPassword(input.password); if (ok && !match) match = u; }
    if (!r.recordset.length) await hasher.compare(input.password, hasher.DUMMY_HASH);
    if (!match) { noteIpFail(ip); await audit(req, 'LOGIN_FAILED', 'UserMaster', key); return res.status(401).json({ error: 'User Code or password is incorrect. If you have not received your temporary password yet, contact IT.' }); }
    if (Number(match.Status) !== 1) { await audit(req, 'LOGIN_FAILED', 'UserMaster', key, { reason: 'not operative' }); return res.status(403).json({ error: 'This user is not operative.' }); }
    if (!portalAllowed(String(match.UsrCode1).trim(), match.GrpCd)) { await audit(req, 'LOGIN_FAILED', 'UserMaster', key, { reason: 'user code or employee group not enabled for this portal' }); return res.status(403).json({ error: `Your User Code or employee group (GrpCd ${Number(match.GrpCd)}) is not enabled for this portal. Contact IT.` }); }
    const code = String(match.UsrCode1).trim(), br = Number(match.UsrBrCode);
    req.user = { userCode: code, brCode: br }; await login(req, res, code, br);
    res.json({ user: userView({ userCode: code, userName: cleanName(match.UsrName), brCode: br, mustReset: !!match.MustResetPassword || !match.PasswordHash, codeDesc: cleanName(match.CodeDesc), canAuthorize: canAuthorizeUser(match.GrpCd, cleanName(match.CodeDesc)) }) });
  } catch (e) { safeError(res, e); }
});
app.get('/api/auth/me', auth, (req, res) => res.json({ user: userView(req.user) }));
app.post('/api/auth/logout', auth, wrap(async (req, res) => { await logout(req, res); res.json({ ok: true }); }));
app.post('/api/auth/change-password', auth, wrap(async (req, res) => {
  const b = z.object({ currentPassword: z.string().max(72).optional(), newPassword: z.string().max(200) }).parse(req.body), u = req.user;
  const row = (await query('SELECT PasswordHash FROM dbo.UserMaster WHERE UsrCode1=@c AND UsrBrCode=@b', { c: vc(u.userCode, 20), b: u.brCode })).recordset[0];
  if (!row) return res.status(401).json({ error: 'Session expired.' });
  if (!u.mustReset) { const ok = b.currentPassword && (row.PasswordHash ? await hasher.compare(b.currentPassword, String(row.PasswordHash).trim()) : isDefaultPassword(b.currentPassword)); if (!ok) { await audit(req, 'PASSWORD_CHANGE_FAILED', 'UserMaster', u.userCode); return res.status(400).json({ error: 'Current password is incorrect.' }); } }
  const bad = policyError(b.newPassword, u.userCode); if (bad) return res.status(400).json({ error: bad });
  const hash = await hasher.hash(b.newPassword);
  await tx(async q => {
    await q('UPDATE dbo.UserMaster SET PasswordHash=@h, PasswordUpdatedAt=GETDATE(), MustResetPassword=0 WHERE UsrCode1=@c AND UsrBrCode=@b', { h: hash, c: vc(u.userCode, 20), b: u.brCode });
    await q('DELETE dbo.SVSession WHERE UsrCode1=@c AND UsrBrCode=@b AND SessionHash<>@s', { c: vc(u.userCode, 20), b: u.brCode, s: vc(req.sessionHash, 64) });
  });
  forgetUser(u.userCode); await audit(req, 'PASSWORD_CHANGED', 'UserMaster', u.userCode); res.json({ ok: true });
}));

/* ---------------- everything below needs a signed-in user who has chosen a password ---------------- */
const userLimiter = rateLimit({ windowMs: 60000, limit: cfg.rateLimitPerMin, standardHeaders: true, legacyHeaders: false, keyGenerator: req => 'user:' + (req.user ? req.user.userCode : 'unknown'), message: { error: 'Too many requests. Please slow down and try again in a minute.' } });
const guard = [auth, userLimiter, ready];
const canAccessBranch = (user, br) => user.brCode === cfg.allBranchesBrCode || user.brCode === Number(br);
const accountSchema = z.object({
  br: z.string().trim().regex(/^\d{1,2}$/, 'Br Code must be 1 or 2 digits.'),
  prd: z.string().trim().regex(/^\d{3,4}$/, 'Prd Cd must be 3 or 4 digits.'),
  ac: z.string().trim().regex(/^\d+$/, 'Ac No must contain digits only.')
}).refine(a => a.ac.length <= 5 || (a.ac.length >= 20 && a.ac.length <= 24), { message: 'Ac No must be the account number (up to 5 digits) or the full 20 to 24 digit number.', path: ['ac'] });
const pad = n => String(n).padStart(2, '0');
const nowText = () => { const d = new Date(); return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const stamp = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`; };
const MIME = { xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
const send = (res, fmt, name, buf) => { res.setHeader('Content-Type', MIME[fmt]); res.setHeader('Content-Disposition', `attachment; filename="${name}.${fmt}"`); res.setHeader('Cache-Control', 'no-store'); res.send(Buffer.from(buf)); };
const fmtSchema = z.enum(['xlsx', 'pdf']);
// PRICE BASIS (11-12-2026): ?px=LAST (Last column, default) or ?px=PCLOSE (P Close / Previous Close column) - chosen by every user with one click at the top of the report pages
const pxOf = req => svc.basisOf(req.query.px);
const pxFile = px => (px === 'PCLOSE' ? '_PClose' : '_Last');
const priceInfoOf = up => ({ uploadId: up ? up.UploadId : null, uploadedAt: up ? R.wall(up.UploadedAt) : null });

app.get('/api/meta', ...guard, wrap(async (req, res) => {
  const [up, today] = [await svc.latestUpload(query), await svc.uploadToday(query)];
  res.json({ user: userView(req.user), priceBases: [{ key: 'LAST', label: svc.basisLabel('LAST') }, { key: 'PCLOSE', label: svc.basisLabel('PCLOSE') }], limit: cfg.marginLimitPct, basis: cfg.marginBasis, hasBalance: !!svc.caps.balanceObj, outstandingSource: svc.caps.balanceObj, outstandingFromCore: !!svc.caps.osFromCore, staleDays: cfg.staleDays, latestUpload: up, uploadedToday: today ? { UploadId: today.UploadId, UploadedAt: today.UploadedAt, UploadedByName: today.UploadedByName } : null, maxUploadMb: cfg.maxUploadMb, v2: svc.caps.v2 });
}));
// real-time change notices (Server-Sent Events): the browser refreshes by itself when anything changes in either portal
app.get('/api/stream', auth, ready, pulse.handler);

/* ---- autocomplete ---- */
app.get('/api/suggest/accounts', ...guard, wrap(async (req, res) => { res.json({ items: await svc.suggestAccounts(query, req.user, req.query.q) }); }));
app.get('/api/suggest/companies', ...guard, wrap(async (req, res) => { res.json({ items: await svc.suggestCompanies(query, req.query.q, pxOf(req)) }); }));

/* ---- one account: live LTV / Margin with the latest prices ---- */
async function loadAccount(req) {
  const a = accountSchema.parse(req.query);
  if (!canAccessBranch(req.user, a.br)) { const e = new Error(`You do not have access to branch ${a.br}.`); e.userError = true; e.status = 403; throw e; }
  const ev = await svc.evaluateOne(query, a, pxOf(req));
  if (!ev) { const e = new Error(`No share security is recorded for Br ${a.br}, Prd ${a.prd}, Ac No ${a.ac}.`); e.userError = true; e.status = 404; throw e; }
  svc.addStale(ev);
  return { a, ev, key: `${a.br}/${svc.fullAcNo(a)}` };
}
const accountHeader = (a, ev) => ({ br: Number(a.br), prd: a.prd, ac: a.ac.length > 5 ? String(svc.fullAcNo(a)).slice(19, 24) : a.ac.padStart(5, '0'), acNo: svc.fullAcNo(a), custName: ev.CustName });
app.get('/api/account', ...guard, wrap(async (req, res) => {
  const { a, ev, key } = await loadAccount(req);
  await audit(req, 'ACCOUNT_VIEW', 'Account', key);
  const [eh, up] = await Promise.all([svc.entryHistoryOne(query, a), svc.latestUpload(query)]);
  res.json({ account: accountHeader(a, ev), eval: ev, entryHistory: eh, basis: cfg.marginBasis, limit: cfg.marginLimitPct, priceInfo: priceInfoOf(up), priceBasis: pxOf(req), priceBasisLabel: svc.basisLabel(pxOf(req)) });
}));
async function accountHistory(a) {
  const p = { br: Number(a.br), ac: vc(svc.fullAcNo(a)) }, v2 = svc.caps.v2;
  const snapsQ = query(`SELECT S.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, ${v2 ? 'B.Status AS UploadStatus, B.DeletedAt, B.DeletedByName, B.DeleteReason, S.DelistedLines, S.DelistedValue,' : "'ACTIVE' AS UploadStatus, NULL AS DeletedAt, NULL AS DeletedByName, NULL AS DeleteReason, NULL AS DelistedLines, NULL AS DelistedValue,"}
      S.SancAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.Shortfall, S.OutstandingAmt, S.OsDate, S.OsLtvPct, S.OsMarginPct, S.OsShortfall, S.LinesTotal, S.LinesPriced, S.Status, S.ActionText,
      ${acctHist.state.snapExp ? 'S.ExposureAmt, S.ExposureBasis, S.ExpLtvPct, S.ExpMarginPct, S.UnauthLines' : 'NULL AS ExposureAmt, NULL AS ExposureBasis, NULL AS ExpLtvPct, NULL AS ExpMarginPct, NULL AS UnauthLines'}
    FROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId=S.UploadId WHERE S.BrCode=@br AND S.AcNo=@ac ORDER BY S.UploadId DESC`, p);
  const linesQ = query(`SELECT UploadId, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, EntryRate, EntryTotal, PriceUsed, PriceEffdate, MarketValue, AllocSanc, LtvPct, MarginPct, AllocOs, OsLtvPct, OsMarginPct, LineStatus${svc.caps.v2 ? ', LastRecordedValue' : ''}
    FROM dbo.AccountMarginLine WHERE BrCode=@br AND AcNo=@ac ORDER BY UploadId DESC, SrNo`, p);
  const [snaps, lines] = (await Promise.all([snapsQ, linesQ])).map(r => r.recordset);   // both read side by side
  return { snaps, lines };
}
app.get('/api/account/history', ...guard, wrap(async (req, res) => {
  const a = accountSchema.parse(req.query);
  if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
  const [ev, h, eh] = await Promise.all([svc.evaluateOne(query, a, pxOf(req)), accountHistory(a), svc.entryHistoryOne(query, a)]);
  if (!ev && !h.snaps.length && !eh.length) return res.status(404).json({ error: `No share security is recorded for Br ${a.br}, Prd ${a.prd}, Ac No ${a.ac}.` });
  if (ev) svc.addStale(ev);
  await audit(req, 'ACCOUNT_HISTORY_VIEW', 'Account', `${a.br}/${svc.fullAcNo(a)}`);
  res.json({ account: ev ? accountHeader(a, ev) : { br: Number(a.br), prd: a.prd, ac: a.ac, acNo: svc.fullAcNo(a), custName: h.snaps[0] ? h.snaps[0].CustName : '' }, live: ev, priceBasis: pxOf(req), priceBasisLabel: svc.basisLabel(pxOf(req)), entryHistory: eh, limit: cfg.marginLimitPct, canRestore: !!(req.user.canAuthorize && svc.caps.procs.restore), ...h });
}));
// ACCOUNT HISTORY (27-11-2026): every change of the account's entries with who / when and the LTV % / Margin % on sanction, on outstanding and on the outstanding
// exposure at that moment, every Excel price upload that evaluated it, and the SQL commands that find the same history in the database (pop-up window + History tab).
app.get('/api/account/timeline', ...guard, wrap(async (req, res) => {
  const a = accountSchema.parse(req.query);
  if (!canAccessBranch(req.user, a.br)) return res.status(403).json({ error: `You do not have access to branch ${a.br}.` });
  const acNo = svc.fullAcNo(a), ev = await svc.evaluateOne(query, a), events = await acctHist.timeline(query, { br: Number(a.br), acNo });
  if (!ev && !events.length) return res.status(404).json({ error: `No share security or history is recorded for Br ${a.br}, Prd ${a.prd}, Ac No ${a.ac}.` });
  await audit(req, 'ACCOUNT_TIMELINE_VIEW', 'Account', `${a.br}/${acNo}`);
  res.json({ account: { br: Number(a.br), prd: a.prd, ac: a.ac.length > 5 ? acNo.slice(19, 24) : a.ac.padStart(5, '0'), acNo, custName: ev ? ev.CustName : '' }, events, logAvailable: acctHist.state.available, limit: cfg.marginLimitPct,
    commands: acctHist.commandsFor({ br: a.br, prd: a.prd, acNo }), types: acctHist.TYPES });
}));
// re-create an entry from a history line (a deleted or earlier one) as a NEW PENDING entry at today's price - a checker still has to authorize it
app.post('/api/account/restore', ...guard, wrap(async (req, res) => {
  if (!req.user.canAuthorize) return res.status(403).json({ error: 'Only checkers can restore an entry.' });
  const b = z.object({ histId: z.coerce.number().int().positive() }).parse(req.body);
  const r = await svc.restoreEntry(query, req.user, b.histId);
  await audit(req, 'ENTRY_RESTORED', 'SecurityMasterHistory', b.histId, r);
  res.json({ ok: true, entry: r, message: `Restored as a new pending entry (Sr ${r.SrNo}: ${String(r.ShareCo).trim()}, ${r.ShareUnit} units at ${r.PricePerShare}). A checker must authorize it in the Share Security portal.` });
}));
app.get('/api/account/report', ...guard, wrap(async (req, res) => {
  const fmt = fmtSchema.parse(req.query.format), px = pxOf(req), { a, ev, key } = await loadAccount(req), hdr = accountHeader(a, ev);
  const [h, up, eh] = await Promise.all([accountHistory(a), svc.latestUpload(query), svc.entryHistoryOne(query, a)]);
  const data = { generatedAt: nowText(), user: `${req.user.userName} (${req.user.userCode})`, limit: cfg.marginLimitPct, priceInfo: priceInfoOf(up), priceBasis: svc.basisLabel(px), account: hdr, eval: ev, entryHistory: eh, basis: cfg.marginBasis, history: h.snaps, historyLines: h.lines.map(l => ({ ...l, UploadedAt: (h.snaps.find(s => s.UploadId === l.UploadId) || {}).UploadedAt })) };
  await audit(req, 'ACCOUNT_REPORT_DOWNLOAD', 'Account', key, { format: fmt, prices: px });
  send(res, fmt, `Share_Report_Br${hdr.br}_Prd${hdr.prd}_Ac${hdr.ac}${pxFile(px)}_${stamp()}`, fmt === 'xlsx' ? await R.accountXlsx(data) : await R.accountPdf(data));
}));

/* ---- all accounts + consolidated totals (cached: one computation shared by every user, refreshed when anything changes) ---- */
const statusSchema = z.enum(['ALL', 'ACTION', 'OK', 'NOSANCTION', 'NOPRICE', 'DELISTED', 'UNAUTH']).default('ALL');
const slim = a => { const { lines, ...rest } = a; return { ...rest, lineCount: lines.length, lineNames: lines.map(l => l.ShareCo).join(' | ') }; };
function filterAccounts(list, status, q) {
  const t = String(q || '').trim().toLowerCase();
  return list.filter(a => (status === 'ALL' || (status === 'DELISTED' ? a.delistedLines > 0 : status === 'UNAUTH' ? a.conflict : a.status === status)) && (!t || `${a.CustName} ${a.BrCode} ${R.prdOf(a.AcNo)} ${R.acOf(a.AcNo)} ${a.lines.map(l => l.ShareCo).join(' ')}`.toLowerCase().includes(t)));
}
app.get('/api/accounts', ...guard, wrap(async (req, res) => {
  const status = statusSchema.parse(req.query.status || 'ALL'), px = pxOf(req);
  const [all, up] = await Promise.all([svc.evaluateScope(query, req.user, px), svc.latestUpload(query)]);
  const list = filterAccounts(all, status, req.query.q), sum = svc.summarize(all);
  res.json({ accounts: list.slice(0, 5000).map(slim), shown: Math.min(list.length, 5000), matched: list.length, totals: sum.total, branches: sum.branches, limit: cfg.marginLimitPct, basis: cfg.marginBasis, priceInfo: priceInfoOf(up), priceBasis: px, priceBasisLabel: svc.basisLabel(px) });
}));
app.get('/api/accounts/report', ...guard, wrap(async (req, res) => {
  const fmt = fmtSchema.parse(req.query.format), status = statusSchema.parse(req.query.status || 'ALL'), px = pxOf(req);
  const all = await svc.evaluateScope(query, req.user, px), accounts = filterAccounts(all, status, req.query.q).map(a => svc.addStale({ ...a, lines: a.lines.map(l => ({ ...l })) }));
  const sc = svc.scopeWhere(req.user);
  const hist = (await query(`SELECT S.UploadId, B.UploadedAt, B.UploadedByName, S.BrCode, S.AcNo, S.CustName, S.SancAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.Shortfall, S.OutstandingAmt, S.OsLtvPct, S.OsMarginPct, S.OsShortfall, S.Status, S.ActionText,
      ${acctHist.state.snapExp ? 'S.ExposureAmt, S.ExposureBasis, S.ExpLtvPct, S.ExpMarginPct, S.UnauthLines' : 'NULL AS ExposureAmt, NULL AS ExposureBasis, NULL AS ExpLtvPct, NULL AS ExpMarginPct, NULL AS UnauthLines'}
    FROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId=S.UploadId ${sc.where} ${svc.caps.v2 ? (sc.where ? "AND B.Status='ACTIVE'" : "WHERE B.Status='ACTIVE'") : ''} ORDER BY S.BrCode, S.AcNo, S.UploadId DESC`, sc.params)).recordset;
  const kk = (b, a) => `${b}|${String(a).trim()}`, keep = new Set(accounts.map(a => kk(a.BrCode, a.AcNo))), nameBy = new Map(accounts.map(a => [kk(a.BrCode, a.AcNo), a.CustName]));
  const data = { generatedAt: nowText(), user: `${req.user.userName} (${req.user.userCode})`, limit: cfg.marginLimitPct, scope: (req.user.allBranches || req.user.brCode === cfg.allBranchesBrCode ? 'All branches' : `Branch ${req.user.brCode}`) + (status !== 'ALL' ? `, status ${status}` : '') + (req.query.q ? `, filter "${String(req.query.q).slice(0, 40)}"` : ''),
    priceInfo: priceInfoOf(await svc.latestUpload(query)), priceBasis: svc.basisLabel(px), accounts, basis: cfg.marginBasis, totals: svc.summarize(accounts).total, history: hist.filter(h => keep.has(kk(h.BrCode, h.AcNo))),
    entryHistory: (await svc.entryHistoryScope(query, req.user)).filter(h => keep.has(kk(h.BrCode, h.AcNo))).map(h => ({ ...h, CustName: nameBy.get(kk(h.BrCode, h.AcNo)) })) };
  await audit(req, 'ALL_REPORT_DOWNLOAD', 'Report', 'all-accounts', { format: fmt, accounts: accounts.length, prices: px });
  send(res, fmt, `All_Accounts_Share_Report${pxFile(px)}_${stamp()}`, fmt === 'xlsx' ? await R.allXlsx(data) : await R.allPdf(data));
}));
app.get('/api/summary', ...guard, wrap(async (req, res) => { const all = await svc.evaluateScope(query, req.user, pxOf(req)); res.json({ ...svc.summarize(all), limit: cfg.marginLimitPct, priceInfo: priceInfoOf(await svc.latestUpload(query)), priceBasis: pxOf(req) }); }));

/* ---- LTV SUMMARY (11-12-2026): Br, Prd Cd, Ac No, Sanctioned, latest Outstanding (CoreBalance.Balance4), total share market value, LTV and Margin on sanction and on outstanding.
        One account (Br + Prd + Ac No) or every account one after the other; Excel and PDF; prices from the Last or the P Close column (?px=) ---- */
const ltvMeta = (req, px, up) => ({ generatedAt: nowText(), user: `${req.user.userName} (${req.user.userCode})`, limit: cfg.marginLimitPct, priceInfo: priceInfoOf(up), priceBasis: px, priceBasisLabel: svc.basisLabel(px),
  scope: req.user.brCode === cfg.allBranchesBrCode ? 'All branches' : `Branch ${req.user.brCode}` });
async function ltvAccount(req) {
  const a = accountSchema.parse(req.query), px = pxOf(req);
  if (!canAccessBranch(req.user, a.br)) throw Object.assign(new Error(`You do not have access to branch ${a.br}.`), { userError: true, status: 403 });
  const [one, up] = await Promise.all([svc.ltvOne(query, a, px), svc.latestUpload(query)]);
  if (!one) throw Object.assign(new Error(`Account Br ${a.br}, Prd ${a.prd}, Ac No ${a.ac} was not found (no share security and not in core banking).`), { userError: true, status: 404 });
  return { a, px, ...ltvMeta(req, px, up), row: one.row, custName: one.custName };
}
app.get('/api/ltv/account', ...guard, wrap(async (req, res) => {
  const d = await ltvAccount(req);
  await audit(req, 'LTV_ACCOUNT_VIEW', 'Account', `${d.a.br}/${svc.fullAcNo(d.a)}`, { prices: d.px });
  res.json({ row: d.row, custName: d.custName, limit: d.limit, priceInfo: d.priceInfo, priceBasis: d.px, priceBasisLabel: d.priceBasisLabel });
}));
app.get('/api/ltv/account/report', ...guard, wrap(async (req, res) => {
  const fmt = fmtSchema.parse(req.query.format), d = await ltvAccount(req);
  await audit(req, 'LTV_ACCOUNT_REPORT_DOWNLOAD', 'Account', `${d.a.br}/${svc.fullAcNo(d.a)}`, { format: fmt, prices: d.px });
  const data = { ...d, title: `LTV & Margin - Br ${d.row.BrCode} / Prd ${d.row.PrdCd} / Ac ${d.row.AcNoShort}`, rows: [d.row], totals: null };
  send(res, fmt, `LTV_Margin_Br${d.row.BrCode}_Prd${d.row.PrdCd}_Ac${d.row.AcNoShort}${pxFile(d.px)}_${stamp()}`, fmt === 'xlsx' ? await R.ltvXlsx(data) : await R.ltvPdf(data));
}));
app.get('/api/ltv/all', ...guard, wrap(async (req, res) => {
  const px = pxOf(req), [out, up] = await Promise.all([svc.ltvAll(query, req.user, px), svc.latestUpload(query)]);
  res.json({ rows: out.rows, totals: out.totals, limit: cfg.marginLimitPct, priceInfo: priceInfoOf(up), priceBasis: px, priceBasisLabel: svc.basisLabel(px) });
}));
app.get('/api/ltv/all/report', ...guard, wrap(async (req, res) => {
  const fmt = fmtSchema.parse(req.query.format), px = pxOf(req), [out, up] = await Promise.all([svc.ltvAll(query, req.user, px), svc.latestUpload(query)]);
  const meta = ltvMeta(req, px, up);
  await audit(req, 'LTV_ALL_REPORT_DOWNLOAD', 'Report', 'ltv-all-accounts', { format: fmt, accounts: out.rows.length, prices: px });
  send(res, fmt, `LTV_Margin_All_Accounts${pxFile(px)}_${stamp()}`, fmt === 'xlsx' ? await R.ltvXlsx({ ...meta, title: 'LTV & Margin - All Accounts', rows: out.rows, totals: out.totals }) : await R.ltvPdf({ ...meta, title: 'LTV & Margin - All Accounts', rows: out.rows, totals: out.totals }));
}));

/* ---- delisted shares: shown with their last recorded value, never counted; the checker decides what to do ---- */
const DECISIONS = ['UNDER_REVIEW', 'REPLACE_SHARE', 'RECOVER_LOAN', 'KEEP_EXCLUDED', 'DELETE_ENTRY'];
app.get('/api/delisted', ...guard, wrap(async (req, res) => { res.json({ lines: await svc.delistedLines(query, req.user), canDecide: !!req.user.canAuthorize, decisions: DECISIONS }); }));
app.post('/api/delisted/review', ...guard, wrap(async (req, res) => {
  if (!req.user.canAuthorize) return res.status(403).json({ error: 'Only checkers can decide what to do with a delisted share.' });
  const b = z.object({ br: z.coerce.number().int(), acNo: z.string().min(1).max(40), sr: z.coerce.number().int().positive(), decision: z.enum(DECISIONS), note: z.string().trim().max(300).optional() }).parse(req.body);
  if (b.decision !== 'UNDER_REVIEW' && (!b.note || b.note.length < 5)) return res.status(400).json({ error: 'Please write a short note (at least 5 characters) with the decision.' });
  if (!canAccessBranch(req.user, b.br)) return res.status(403).json({ error: `You do not have access to branch ${b.br}.` });
  const l = await svc.saveReview(query, req.user, b);
  await audit(req, 'DELISTED_DECISION', 'Account', `${b.br}/${String(b.acNo).trim()}/Sr${b.sr}`, { decision: b.decision, note: b.note, share: l.ShareCo });
  res.json({ ok: true });
}));
app.get('/api/quality', ...guard, wrap(async (req, res) => { res.json(await svc.dataQuality(query, req.user)); }));

/* ---- uploads: upload (Excel or CSV), log, archive, original file, delete (= archive) ---- */
app.post('/api/upload', auth, userLimiter, ready, express.raw({ type: () => true, limit: `${cfg.maxUploadMb}mb` }), wrap(async (req, res) => {
  if (!canUpload(req.user.userCode)) return res.status(403).json({ error: 'You are not allowed to upload price files.' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No file received.' });
  let fileName = 'upload.xlsx'; try { fileName = decodeURIComponent(String(req.get('x-file-name') || fileName)).replace(/[\\/:*?"<>|]+/g, '_').slice(0, 200); } catch {}
  const out = await svc.applyUpload({ tx, user: req.user, fileName, buffer: req.body });
  if (out.feedOnly) await audit(req, 'FEED_UPLOAD', 'ShareExcelFeed', fileName, { file: fileName, type: out.fileType, rows: out.feed.rows, inserted: out.feed.inserted, updated: out.feed.updated, skipped: out.feed.skippedCount, pricesApplied: false, reason: out.notApplied || null });
  else await audit(req, 'PRICE_UPLOAD', 'ShareUploadBatch', out.uploadId, { file: fileName, type: out.fileType, linked: out.rowsLinked, added: out.companiesAdded, delisted: out.companiesDelisted, repriced: out.entriesRepriced, accounts: out.accountsEvaluated, action: out.accountsAction, ...(out.feed ? { feedRows: out.feed.rows, feedInserted: out.feed.inserted, feedUpdated: out.feed.updated } : {}), ...(out.feedPrices ? { pricesFrom: 'feed: ' + out.feedPrices.method, feedPriced: out.feedPrices.priced } : {}) });
  res.status(201).json(out);
}));
app.get('/api/uploads', ...guard, wrap(async (req, res) => {
  const scope = z.enum(['all', 'active', 'deleted']).default('all').parse(req.query.scope || 'all');
  res.json({ uploads: await svc.listUploads(query, { text: req.query.q, scope }), canDelete: canDelete(req.user.userCode) && svc.caps.v2, canDownload: canUpload(req.user.userCode) || canDelete(req.user.userCode) || req.user.allBranches });
}));
app.get('/api/uploads/:id', ...guard, wrap(async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const r = (await query('SELECT * FROM dbo.ShareUploadBatch WHERE UploadId=@i', { i: id })).recordset[0];
  if (!r) return res.status(404).json({ error: 'Upload not found.' });
  let notes = null; try { notes = JSON.parse(r.Notes); } catch {}
  res.json({ upload: { ...r, Notes: undefined }, notes });
}));
app.get('/api/uploads/:id/file', ...guard, wrap(async (req, res) => {
  if (!(canUpload(req.user.userCode) || canDelete(req.user.userCode) || req.user.allBranches)) return res.status(403).json({ error: 'You are not allowed to download uploaded files.' });
  const id = z.coerce.number().int().positive().parse(req.params.id), f = await svc.uploadFile(query, id);
  if (!f) return res.status(404).json({ error: 'The original file was not stored for this upload (it was uploaded before version 2).' });
  await audit(req, 'UPLOAD_FILE_DOWNLOAD', 'ShareUploadBatch', id, { file: f.FileName });
  res.setHeader('Content-Type', f.FileType === 'CSV' ? 'text/csv' : MIME.xlsx); res.setHeader('Content-Disposition', `attachment; filename="${String(f.FileName).replace(/"/g, '')}"`); res.setHeader('Cache-Control', 'no-store'); res.send(f.FileBytes);
}));
app.delete('/api/uploads/:id', ...guard, wrap(async (req, res) => {
  if (!canDelete(req.user.userCode)) return res.status(403).json({ error: 'You are not allowed to delete uploads.' });
  const id = z.coerce.number().int().positive().parse(req.params.id);
  const reason = z.object({ reason: z.string().trim().min(5, 'Please give a reason (at least 5 characters).').max(300) }).parse({ reason: String((req.body && req.body.reason) || '') }).reason;
  const up = (await query('SELECT UploadId, UploadedAt, UploadedBy, UploadedByName, FileName, RowsLinked, AccountsEvaluated FROM dbo.ShareUploadBatch WHERE UploadId=@i', { i: id })).recordset[0];
  if (!up) return res.status(404).json({ error: 'Upload not found.' });
  const out = await svc.deleteUpload(query, req.user, id, reason);
  await audit(req, 'UPLOAD_DELETED', 'ShareUploadBatch', id, { reason, file: up.FileName, uploadedBy: up.UploadedBy, uploadedAt: R.wall(up.UploadedAt), ...out });
  res.json({ ok: true, upload: { UploadId: id, FileName: up.FileName, UploadedAt: up.UploadedAt }, removed: out });
}));

/* ---- market data: every column of an upload; the dropdown lists every uploaded file by date ---- */
async function marketRows(uploadId) {
  const up = uploadId ? (await query('SELECT * FROM dbo.ShareUploadBatch WHERE UploadId=@i', { i: uploadId })).recordset[0] : (await query(`SELECT TOP 1 * FROM dbo.ShareUploadBatch ${svc.caps.v2 ? "WHERE Status='ACTIVE'" : ''} ORDER BY UploadId DESC`)).recordset[0];
  if (!up) return { upload: null, rows: [] };
  const rows = (await query(`SELECT TOP 2000 DataId, SheetName, ${svc.caps.isin ? 'Isin, RowKind,' : ''} ${svc.caps.mdAt ? 'Direction,' : ''} Symbol, ExcelName, RTRIM(ShareCo) AS ShareCo, LastPx, NetChg, PctChng, Pct7d, Pct30d, PctYr, Cls30d, PrevClose, OpenPx, HighPx, LowPx, Volume, MktCap, CapType, Hi52, Hi52Date, Lo52, Lo52Date, DelivPct, Deliv1mPct, QuoteTime, ExtraJson
    FROM dbo.ShareMarketData WHERE UploadId=@u ORDER BY Symbol`, { u: up.UploadId })).recordset.map(r => ({ ...r, UploadedAt: up.UploadedAt, Direction: r.Direction || (() => { try { return JSON.parse(r.ExtraJson || '{}').direction || null; } catch (e) { return null; } })() || (r.PctChng > 0 ? '+' : r.PctChng < 0 ? '-' : r.PctChng === 0 ? '=' : '') }));   // every row of a file was uploaded at the date and time of the upload (also stored in ShareMarketData.UploadedAt after sql\\46)
  return { upload: up, rows };
}
const uploadIdQ = z.coerce.number().int().positive().optional();
app.get('/api/market/files', ...guard, wrap(async (req, res) => { res.json({ files: (await svc.listUploads(query, {})).map(u => ({ UploadId: u.UploadId, UploadedAt: u.UploadedAt, FileName: u.FileName, FileType: u.FileType, Status: u.Status, RowsValid: u.RowsValid, UploadedByName: u.UploadedByName })) }); }));
app.get('/api/market', ...guard, wrap(async (req, res) => { const out = await marketRows(uploadIdQ.parse(req.query.uploadId || undefined)); res.json({ upload: out.upload ? { ...out.upload, Notes: undefined } : null, rows: out.rows }); }));
app.get('/api/market/report', ...guard, wrap(async (req, res) => {
  const out = await marketRows(uploadIdQ.parse(req.query.uploadId || undefined));
  if (!out.upload) return res.status(404).json({ error: 'No upload yet.' });
  await audit(req, 'MARKET_REPORT_DOWNLOAD', 'ShareUploadBatch', out.upload.UploadId);
  send(res, 'xlsx', `Market_Data_Upload${out.upload.UploadId}_${stamp()}`, await R.marketXlsx({ generatedAt: nowText(), upload: out.upload, rows: out.rows }));
}));
app.get('/api/market/history', ...guard, wrap(async (req, res) => {
  const co = z.string().trim().min(1).max(100).parse(req.query.company);
  const r = await query(`SELECT TOP 500 V.Effdate, V.SharMktVal, B.UploadId, B.UploadedByName, B.FileName
    FROM dbo.ShareMarketValue V LEFT JOIN dbo.ShareUploadBatch B ON B.UploadedAt=V.Effdate WHERE V.SrNo=0 AND V.ShareUnit=0 AND V.ShareCo=@c ORDER BY V.Effdate DESC`, { c: vc(co, 100) });
  res.json({ company: co, rows: r.recordset });
}));
app.get('/api/companies/history', ...guard, wrap(async (req, res) => {
  if (!svc.caps.v2) return res.json({ rows: [] });
  const r = await query(`SELECT TOP 500 H.HistId, H.UploadId, H.Symbol, H.Name, H.Event, H.EventAt, H.LastPrice, H.Note${svc.caps.isin ? ', H.Isin' : ''} FROM dbo.ShareCompanyHistory H ORDER BY H.HistId DESC`);
  res.json({ rows: r.recordset });
}));


/* ---- HISTORY (LoanShareDB): read only ---- */
app.get('/api/history/status', ...guard, wrap(async (req, res) => { res.json(await svc.historyStatus(query)); }));
app.get('/api/history/uploads', ...guard, wrap(async (req, res) => { res.json({ rows: await svc.historyUploads(query) }); }));
app.get('/api/history/company', ...guard, wrap(async (req, res) => { res.json(await svc.historyCompany(query, req.query.q)); }));
app.get('/api/history/upload/:id', ...guard, wrap(async (req, res) => { res.json({ rows: await svc.historyUploadData(query, z.coerce.number().int().positive().parse(req.params.id), req.query.sheet) }); }));
app.get('/api/history/tables', ...guard, wrap(async (req, res) => { res.json({ rows: await svc.historyTables(query) }); }));
app.get('/api/history/changes', ...guard, wrap(async (req, res) => { res.json({ rows: await svc.historyChanges(query, req.query) }); }));

/* ---- SQL EDITOR + DATA EDITOR: read anything of both portals with SELECT; change or delete ONLY through a change request that another (named) authorizer approves ---- */
const jsonErr = (res, status, error) => res.status(status).json({ error });
const needDb = (req, res, next) => (svc.caps.dbedit ? next() : jsonErr(res, 403, 'The data editor is not switched on: run sql\\25_dbedit_changelog.sql in SSMS.'));
const needReq = (req, res, next) => (svc.caps.dbreq ? next() : jsonErr(res, 503, 'Change requests are not switched on: run sql\\26_change_requests.sql in SSMS (after 25).'));
const asAdmin = (req, res, next) => (canDbAdmin(req.user.userCode) ? next() : jsonErr(res, 403, 'You are not allowed to change data here (SV_DBADMIN_USERCODES).'));
const asReader = (req, res, next) => (canDbAdmin(req.user.userCode) || canDbAuthorize(req.user.userCode) ? next() : jsonErr(res, 403, 'The SQL editor is for the administrators (SV_DBADMIN_USERCODES) and the authorizers (SV_DBAUTH_USERCODES).'));
const asAuthorizer = (req, res, next) => (canDbAuthorize(req.user.userCode) ? next() : jsonErr(res, 403, 'Only the authorizers named in SV_DBAUTH_USERCODES can approve or reject a change.'));
const editGuard = [...guard, needDb, asAdmin];
const changeBody = z.object({ kind: z.enum(['SQL', 'ROW']), text: z.string().max(6000).optional(), op: z.string().max(10).optional(), table: z.string().max(40).optional(), key: z.record(z.string(), z.any()).optional(), set: z.record(z.string(), z.any()).optional(),
  values: z.record(z.string(), z.any()).optional(), reason: z.string().max(300).default('') });
const noteBody = z.object({ note: z.string().max(300).default('') });
app.get('/api/dbedit/meta', ...guard, wrap(async (req, res) => {
  const u = req.user.userCode, admin = canDbAdmin(u), authz = canDbAuthorize(u), on = !!svc.caps.dbedit;
  const objects = on && (admin || authz) ? await dbchange.readableObjects(query) : [];
  const pending = on && svc.caps.dbreq && (admin || authz) ? await dbchange.pendingCount(query) : 0;
  res.json({ enabled: on, requests: !!svc.caps.dbreq, canQuery: on && (admin || authz), canRequest: on && admin && !!svc.caps.dbreq, canAuthorize: on && authz && !!svc.caps.dbreq, authorizersSet: cfg.dbAuthorizers.size > 0, objects, pending,
    limits: { maxRows: cfg.sqlMaxRows, timeoutSec: Math.round(cfg.sqlTimeoutMs / 1000), changeMaxRows: cfg.changeMaxRows }, tables: admin ? dbedit.describe() : [] });
}));
app.get('/api/dbedit/rows', ...editGuard, wrap(async (req, res) => { const table = z.string().max(40).parse(req.query.table); res.json({ rows: await dbedit.listRows(query, table, { br: req.query.br, ac: req.query.ac, sr: req.query.sr, q: req.query.q }) }); }));
// the SQL editor: SELECT only
app.post('/api/sql/query', ...guard, needDb, asReader, wrap(async (req, res) => {
  const b = z.object({ text: z.string().max(6000) }).parse(req.body);
  let out; try { out = await dbchange.runSelect(b.text); } catch (e) { await audit(req, 'SQL_QUERY_REFUSED', 'SQL', b.text.slice(0, 190), { error: String(e.message).slice(0, 200) }); throw e; }
  await audit(req, 'SQL_QUERY', 'SQL', b.text.slice(0, 190), { rows: out.rows.length, truncated: out.truncated, ms: out.ms });
  res.json(out);
}));
// what a change would touch (nothing is saved)
app.post('/api/sql/preview', ...guard, needDb, needReq, asAdmin, wrap(async (req, res) => { const b = changeBody.parse(req.body); res.json(await tx(q => dbchange.preview(q, b))); }));
// ask for a change (UPDATE / DELETE / add a balance): saved as PENDING until an authorizer decides
app.post('/api/dbreq', ...guard, needDb, needReq, asAdmin, wrap(async (req, res) => {
  const b = changeBody.parse(req.body), out = await dbchange.submit(tx, req.user, clientIp(req), b, b.reason);
  await audit(req, 'DBREQ_SUBMIT', out.table, '#' + out.requestId, { op: out.op, rows: out.count, reason: b.reason });
  res.json({ ok: true, ...out, message: `Change request #${out.requestId} sent for authorization (${out.count} row(s)). Nothing has been changed yet.` });
}));
app.get('/api/dbreq', ...guard, needDb, needReq, asReader, wrap(async (req, res) => { res.json({ rows: await dbchange.list(query, String(req.query.status || '')), me: req.user.userCode, canAuthorize: canDbAuthorize(req.user.userCode) }); }));
for (const action of ['approve', 'reject']) {
  app.post(`/api/dbreq/:id/${action}`, ...guard, needDb, needReq, asAuthorizer, wrap(async (req, res) => {
    const id = z.coerce.number().int().positive().parse(req.params.id), b = noteBody.parse(req.body);
    const out = await dbchange.decide(tx, query, req.user, clientIp(req), id, action, b.note);
    await audit(req, action === 'approve' ? 'DBREQ_APPROVE' : 'DBREQ_REJECT', 'DbChangeRequest', '#' + id, { note: b.note, result: out.result || out.status });
    res.json({ ok: true, ...out, message: action === 'approve' ? `Request #${id} authorized: ${out.result}. It is recorded in the change log.` : `Request #${id} rejected.` });
  }));
}
app.post('/api/dbreq/:id/cancel', ...guard, needDb, needReq, asAdmin, wrap(async (req, res) => {
  const id = z.coerce.number().int().positive().parse(req.params.id); const out = await dbchange.cancel(tx, req.user, id);
  await audit(req, 'DBREQ_CANCEL', 'DbChangeRequest', '#' + id); res.json({ ok: true, ...out, message: `Request #${id} withdrawn.` });
}));
app.get('/api/dbedit/log', ...guard, wrap(async (req, res) => { res.json({ rows: svc.caps.dbedit ? await dbedit.changeLog(query, { table: String(req.query.table || ''), text: String(req.query.q || '') }) : [] }); }));

/* ---- where the data is saved ---- */
app.get('/api/db-map', ...guard, wrap(async (req, res) => { res.json(await svc.databaseMap(query)); }));
app.get('/api/db-map.sql', ...guard, (req, res) => { res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.setHeader('Content-Disposition', 'attachment; filename="24_database_map.sql"'); res.sendFile(path.join(__dirname, '..', 'sql', '24_database_map.sql')); });

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => { if (err && err.type === 'entity.too.large') return res.status(413).json({ error: `File too large (limit ${cfg.maxUploadMb} MB).` }); safeError(res, err); });

/* ---------------- start ---------------- */
async function start() {
  const attempts = Math.max(1, Number(process.env.DB_STARTUP_ATTEMPTS || 20));
  for (let i = 1; ; i++) {
    try { await getPool(); await svc.initCapabilities(query);
      if (!svc.caps.osColumns) { console.error('The snapshot columns are missing. Run sql/03_outstanding_and_history.sql in SSMS (see START-HERE.txt).'); process.exit(1); }
      const t = await query(`SELECT COUNT(*) AS n FROM sys.tables WHERE name IN (N'SVSession',N'SVAuditLog',N'ShareUploadBatch',N'ShareMarketData',N'AccountMarginSnapshot',N'AccountMarginLine',N'ShareMarketValue')`);
      if (Number(t.recordset[0].n) < 7) { console.error('Some tables are missing. Run sql/01_share_value_tables.sql and sql/02_permissions.sql in SSMS (see START-HERE.txt).'); process.exit(1); }
      if (!svc.caps.v2) console.warn('\n*** Version 2 is NOT installed in the database yet: run sql\\20_v2_schema.sql, 21_v2_procedures.sql and 22_v2_permissions.sql in SSMS. Uploads stay disabled until then. ***\n');
      pulse.start(cfg.pulseMs);
      // SPEED: outstanding balances are refreshed in the background (pages never wait for it), and the account lists are worked out again right after every change
      try { require('./outstanding').startBackground(query, () => svc.warm()); } catch (e) { console.warn('[outstanding]', e.message); }
      pulse.onChange(() => svc.warm()); svc.warm();
      break; }
    catch (e) {
      if (e.code === 'MODULE_NOT_FOUND') { console.error(`\nStopped: ${e.message.split('\n')[0]}\nThe portal is set to Windows login (DB_AUTH is not "sql"). Check that a file named .env exists in this folder (copy .env.example to .env) with DB_AUTH=sql, DB_USER and DB_PASSWORD. For Windows login instead, run: npm install msnodesqlv8`); process.exit(1); }
      if (e.code === 'ELOGIN' || i >= attempts) { console.error('Cannot connect to SQL Server:', e.message); process.exit(1); } console.warn(`[start] database not reachable (${e.message}); attempt ${i}/${attempts}`); await new Promise(r => setTimeout(r, 2000)); }
  }
  const server = app.listen(cfg.port, cfg.host, () => console.log(`Sample Co-operative Bank - Share Value & Margin portal on http://localhost:${cfg.port}`));
  const stop = () => { server.close(() => closePool().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}
if (require.main === module) start();
module.exports = { app };
