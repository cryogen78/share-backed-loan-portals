/*
  Auditor ("god mode") - READ ONLY.
  * Its own credentials (dbo.PortalAuditor, bcrypt) and its own session cookie (path /api/auditor), so an employee session can never
    reach these endpoints and an auditor session can never reach the employee endpoints.
  * Every route here is a GET except sign-in / sign-out; any other method is refused before it reaches a route.
  * The portal login (portal_app) is given NO INSERT / UPDATE rights on dbo.PortalAuditor, so accounts and passwords can only be
    created by a DBA running the SQL that scripts/make-auditor.js prints.
  * Every sign-in, failed sign-in, search and view by an auditor is written to dbo.PortalAuditLog (Action starts with AUDITOR_).
*/
const crypto = require('crypto');
const hasher = require('./hash');
const { z } = require('zod');
const rateLimit = require('express-rate-limit');
const { query, sql, vc } = require('./db');
const { audit } = require('./audit');
const cfg = require('./config');

const COOKIE = 'secportal_auditor';
const COOKIE_PATH = '/api/auditor';
const TTL_HOURS = Math.max(1, Math.min(12, Number(process.env.AUDITOR_SESSION_HOURS || 4)));
const SECURE = cfg.secureCookies;
const FAIL_PER_IP = 5, FAIL_TOTAL = 10, FAIL_WINDOW_MIN = cfg.failWindowMin, LIMIT = 500;
const sha256 = t => crypto.createHash('sha256').update(t).digest('hex');
const tokenOk = t => typeof t === 'string' && /^[a-f0-9]{64}$/.test(t);

const bad = m => Object.assign(new Error(m), { bad: true });
const opt = schema => z.preprocess(v => (v === '' || v == null ? undefined : v), schema.optional());
const like = s => '%' + String(s).trim().replace(/[\[%_]/g, m => '[' + m + ']') + '%';
const day = s => { const d = new Date(s + 'T00:00:00Z'); if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw bad(`Invalid date: ${s}`); return s.replace(/-/g, ''); };
// Server local time = UTC + this offset (audit-log times are stored in UTC, everything else in server local time).
const OFFSET = 'DATEDIFF(minute,GETUTCDATE(),GETDATE())';

const dateF = opt(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be given as YYYY-MM-DD.'));
const acctF = {
  br: opt(z.string().regex(/^\d{2}$/, 'Br Code must be 2 digits.')),
  prd: opt(z.string().regex(/^\d{3,4}$/, 'Prd Cd must be 3 or 4 digits.')),
  ac: opt(z.string().regex(/^\d{1,24}$/, 'Ac No must be digits only.'))
};
// AcNo / PrdAcctId layout: chars 1-8 Prd Cd, chars 9-32 a 24-digit block whose chars 12-16 (PrdAcctId 20-24) are the 5-digit account number.
function acctFilter(f, col, p, w) {
  if (f.prd) { p.prd8 = vc(f.prd.padEnd(8, ' '), 8); w.push(`SUBSTRING(${col},1,8)=@prd8`); }
  if (f.ac) {
    if (f.ac.length <= 5) { p.ac5 = vc(f.ac.padStart(5, '0'), 5); w.push(`SUBSTRING(${col},20,5)=@ac5`); }
    else if (f.ac.length >= 20) { p.blk = vc(f.ac.padEnd(24, '0'), 24); w.push(`SUBSTRING(${col},9,24)=@blk`); }
    else throw bad('Ac No must be the account number (up to 5 digits) or the full 20 to 24 digit number.');
  }
}
const logSearch = (req, what, f) => audit(req, 'AUDITOR_' + what, null, null, f);

module.exports = function registerAuditor(app, { safeError }) {
  const h = fn => async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      if (e instanceof z.ZodError) return res.status(400).json({ error: e.issues[0].message });
      if (e.bad) return res.status(400).json({ error: e.message });
      safeError(res, e);
    }
  };

  // Read-only: nothing but GET (and sign-in / sign-out) is accepted under /api/auditor.
  app.use(COOKIE_PATH, (req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.method === 'POST' && (req.path === '/login' || req.path === '/logout')) return next();
    res.status(405).json({ error: 'The auditor account is read-only.' });
  });

  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many failed attempts. Try again later.' } });

  const aLimiter = rateLimit({ windowMs: 60 * 1000, limit: cfg.rateLimitPerMin, standardHeaders: true, legacyHeaders: false, keyGenerator: req => 'auditor:' + (req.auditor ? req.auditor.id : 'unknown'), message: { error: 'Too many requests. Please slow down.' } });
  async function aAuth(req, res, next) {
    try {
      const token = req.cookies?.[COOKIE];
      if (!tokenOk(token)) return res.status(401).json({ error: 'Please sign in.' });
      const r = await query(`SELECT TOP(1) a.AuditorId, a.DisplayName FROM dbo.PortalAuditorSession s JOIN dbo.PortalAuditor a ON a.AuditorId=s.AuditorId
        WHERE s.SessionHash=@h AND s.ExpiresAt>SYSUTCDATETIME() AND a.IsActive=1`, { h: vc(sha256(token), 64) });
      const a = r.recordset[0];
      if (!a) return res.status(401).json({ error: 'Session expired.' });
      req.auditor = { id: String(a.AuditorId).trim(), name: String(a.DisplayName || '').replace(/\s+/g, ' ').trim() };
      req.sessionHash = sha256(token);
      req.user = { userCode: req.auditor.id, brCode: null }; // only so audit() records who it was
      next();
    } catch (e) { next(e); }
  }

  app.post('/api/auditor/login', limiter, h(async (req, res) => {
    let input;
    try { input = z.object({ auditorId: z.string().trim().regex(/^[A-Za-z0-9_.-]{3,20}$/), password: z.string().min(1).max(72) }).parse(req.body); }
    catch { return res.status(400).json({ error: 'Enter your Auditor ID and password.' }); }
    const key = input.auditorId.toUpperCase();
    const ip = String(req.ip || req.socket.remoteAddress || '').slice(0, 64);
    const f = (await query(`SELECT COUNT(*) AS total, SUM(CASE WHEN IpAddress=@ip THEN 1 ELSE 0 END) AS mine FROM dbo.PortalAuditLog WHERE Action='AUDITOR_LOGIN_FAILED' AND EntityKey=@k AND CreatedAt>DATEADD(minute,-${FAIL_WINDOW_MIN},SYSUTCDATETIME())`, { k: key, ip: vc(ip, 64) })).recordset[0];
    if (Number(f.mine || 0) >= FAIL_PER_IP || Number(f.total || 0) >= FAIL_TOTAL) return res.status(429).json({ error: `Too many failed attempts. Try again in ${FAIL_WINDOW_MIN} minutes.` });
    const r = await query('SELECT AuditorId, DisplayName, PasswordHash, IsActive FROM dbo.PortalAuditor WHERE AuditorId=@a', { a: vc(input.auditorId, 20) });
    const row = r.recordset[0];
    const ok = row ? await hasher.compare(input.password, String(row.PasswordHash).trim()) : (await hasher.compare(input.password, hasher.DUMMY_HASH), false);
    if (!row || !ok || !row.IsActive) {
      req.user = { userCode: null, brCode: null };
      await audit(req, 'AUDITOR_LOGIN_FAILED', 'PortalAuditor', key, row && ok && !row.IsActive ? { reason: 'inactive' } : null);
      return res.status(401).json({ error: 'Auditor ID or password is incorrect.' });
    }
    const id = String(row.AuditorId).trim();
    const token = crypto.randomBytes(32).toString('hex');
    await query('DELETE dbo.PortalAuditorSession WHERE ExpiresAt<SYSUTCDATETIME()');
    await query('INSERT dbo.PortalAuditorSession(SessionHash, AuditorId, ExpiresAt) VALUES (@h,@a,DATEADD(hour,@ttl,SYSUTCDATETIME()))', { h: vc(sha256(token), 64), a: vc(id, 20), ttl: TTL_HOURS });
    await query('UPDATE dbo.PortalAuditor SET LastLoginAt=SYSUTCDATETIME() WHERE AuditorId=@a', { a: vc(id, 20) });
    res.cookie(COOKIE, token, { httpOnly: true, secure: SECURE, sameSite: 'strict', path: COOKIE_PATH, maxAge: TTL_HOURS * 3600000 });
    req.user = { userCode: id, brCode: null };
    await audit(req, 'AUDITOR_LOGIN', 'PortalAuditor', id);
    res.json({ auditor: { id, name: String(row.DisplayName || '').replace(/\s+/g, ' ').trim() } });
  }));

  app.get('/api/auditor/me', aAuth, (req, res) => res.json({ auditor: req.auditor }));

  app.post('/api/auditor/logout', aAuth, h(async (req, res) => {
    await query('DELETE dbo.PortalAuditorSession WHERE SessionHash=@h', { h: vc(req.sessionHash, 64) });
    res.clearCookie(COOKIE, { httpOnly: true, secure: SECURE, sameSite: 'strict', path: COOKIE_PATH });
    await audit(req, 'AUDITOR_LOGOUT', 'PortalAuditor', req.auditor.id);
    res.json({ ok: true });
  }));

  // ---------- Overview ----------
  app.get('/api/auditor/overview', aAuth, aLimiter, h(async (req, res) => {
    const today = `CONVERT(datetime,CONVERT(varchar(8),GETDATE(),112),112)`;
    const todayUtc = `DATEADD(minute,-${OFFSET},${today})`;
    const r = await query(`SELECT
      (SELECT COUNT(*) FROM dbo.SecurityMaster) AS Entries,
      (SELECT COUNT(*) FROM dbo.SecurityMaster WHERE Status=0) AS Pending,
      (SELECT COUNT(*) FROM dbo.SecurityMaster WHERE Status=1) AS Authorized,
      (SELECT COUNT(DISTINCT BrCode) FROM dbo.SecurityMaster) AS Branches,
      (SELECT COUNT(*) FROM dbo.SecurityMasterHistory WHERE ActionAt>=${today}) AS ActionsToday,
      (SELECT COUNT(*) FROM dbo.SecurityMasterHistory WHERE Action='DELETED' AND ActionAt>=${today}) AS DeletedToday,
      (SELECT COUNT(*) FROM dbo.PortalAuditLog WHERE Action='LOGIN' AND CreatedAt>=${todayUtc}) AS LoginsToday,
      (SELECT COUNT(*) FROM dbo.PortalAuditLog WHERE Action='LOGIN_FAILED' AND CreatedAt>=${todayUtc}) AS FailedLoginsToday`);
    const acts = await query('SELECT DISTINCT Action FROM dbo.PortalAuditLog ORDER BY Action');
    await audit(req, 'AUDITOR_OVERVIEW');
    res.json({ stats: r.recordset[0], actions: acts.recordset.map(x => x.Action) });
  }));

  // ---------- Securities held (every branch) ----------
  const secSchema = z.object({ ...acctF, name: opt(z.string().trim().max(60)), co: opt(z.string().trim().max(100)), by: opt(z.string().trim().max(30)),
    status: opt(z.enum(['0', '1'])), from: dateF, to: dateF });
  app.get('/api/auditor/securities', aAuth, aLimiter, h(async (req, res) => {
    const f = secSchema.parse(req.query); const w = ['1=1'], p = {};
    if (f.br) { w.push('S.BrCode=@br'); p.br = Number(f.br); }
    acctFilter(f, 'S.AcNo', p, w);
    if (f.co) { w.push('S.ShareCo LIKE @co'); p.co = vc(like(f.co), 110); }
    if (f.name) { w.push('D.LongName LIKE @nm'); p.nm = vc(like(f.name), 80); }
    if (f.by) { w.push('(S.MakerName LIKE @by OR S.ModifiedBy LIKE @by OR S.CheckerName LIKE @by)'); p.by = vc(like(f.by), 40); }
    if (f.status) { w.push('S.Status=@st'); p.st = Number(f.status); }
    if (f.from) { w.push('S.MakerDate>=CONVERT(datetime,@from,112)'); p.from = vc(day(f.from), 8); }
    if (f.to) { w.push('S.MakerDate<DATEADD(day,1,CONVERT(datetime,@to,112))'); p.to = vc(day(f.to), 8); }
    const r = await query(`SELECT TOP(${LIMIT + 1}) S.BrCode, RTRIM(S.AcNo) AS AcNo, S.SrNo, RTRIM(S.ShareCo) AS ShareCo, S.ShareUnit, S.ShareAmt, S.TotShareAmt, S.TotShareAmtEffDate, S.SancAmt, S.Sancdt, RTRIM(S.ClaimedBy) AS ClaimedBy, S.ClaimedAt,
        RTRIM(S.MakerName) AS MakerName, S.MakerDate, RTRIM(S.CheckerName) AS CheckerName, S.CheckerDate, S.Status, RTRIM(S.ModifiedBy) AS ModifiedBy, S.ModifiedDate,
        D.CustNo, RTRIM(D.LongName) AS CustName
      FROM dbo.SecurityMaster S LEFT JOIN dbo.CoreAccount D${cfg.coreHint} ON D.LBrCode=S.BrCode AND D.PrdAcctId=S.AcNo
      WHERE ${w.join(' AND ')} ORDER BY S.MakerDate DESC, S.BrCode, S.AcNo, S.SrNo`, p);
    await logSearch(req, 'SEARCH_SECURITIES', f);
    res.json({ rows: r.recordset.slice(0, LIMIT), truncated: r.recordset.length > LIMIT, limit: LIMIT });
  }));

  // ---------- Security history (who did what, when - every branch) ----------
  const histSchema = z.object({ ...acctF, co: opt(z.string().trim().max(100)), by: opt(z.string().trim().max(30)),
    action: opt(z.enum(['ADDED', 'EDITED', 'REVALUED', 'CLAIMED', 'RELEASED', 'AUTHORIZED', 'DELETED', 'MIGRATED'])), from: dateF, to: dateF });
  app.get('/api/auditor/history', aAuth, aLimiter, h(async (req, res) => {
    const f = histSchema.parse(req.query); const w = ['1=1'], p = {};
    if (f.br) { w.push('H.BrCode=@br'); p.br = Number(f.br); }
    acctFilter(f, 'H.AcNo', p, w);
    if (f.co) { w.push('(H.ShareCo LIKE @co OR H.OldShareCo LIKE @co)'); p.co = vc(like(f.co), 110); }
    if (f.by) { w.push('(H.ActionBy LIKE @by OR H.ActionByName LIKE @by)'); p.by = vc(like(f.by), 40); }
    if (f.action) { w.push('H.Action=@act'); p.act = vc(f.action, 20); }
    if (f.from) { w.push('H.ActionAt>=CONVERT(datetime,@from,112)'); p.from = vc(day(f.from), 8); }
    if (f.to) { w.push('H.ActionAt<DATEADD(day,1,CONVERT(datetime,@to,112))'); p.to = vc(day(f.to), 8); }
    const r = await query(`SELECT TOP(${LIMIT + 1}) H.HistId, H.BrCode, H.AcNo, H.SrNo, H.ShareCo, H.Action, H.ShareUnit, H.ShareAmt, H.TotShareAmt, H.TotShareAmtEffDate, H.OldShareCo, H.OldShareUnit, H.OldShareAmt, H.OldTotShareAmt, H.Remarks,
        H.ActionBy, H.ActionByName, H.ActionAt FROM dbo.SecurityMasterHistory H WHERE ${w.join(' AND ')} ORDER BY H.HistId DESC`, p);
    await logSearch(req, 'SEARCH_HISTORY', f);
    res.json({ rows: r.recordset.slice(0, LIMIT), truncated: r.recordset.length > LIMIT, limit: LIMIT });
  }));

  // ---------- Everything that happens in the portal (sign-ins, views, entries, deletions, password changes ...) ----------
  const actSchema = z.object({ user: opt(z.string().trim().max(20)), action: opt(z.string().trim().regex(/^[A-Z_]{1,100}$/)), key: opt(z.string().trim().max(100)), from: dateF, to: dateF });
  app.get('/api/auditor/activity', aAuth, aLimiter, h(async (req, res) => {
    const f = actSchema.parse(req.query); const w = ['1=1'], p = {};
    if (f.user) { w.push('A.UsrCode1 LIKE @u'); p.u = vc(like(f.user), 30); }
    if (f.action) { w.push('A.Action=@act'); p.act = vc(f.action, 100); }
    if (f.key) { w.push('A.EntityKey LIKE @k'); p.k = { type: sql.NVarChar(220), value: like(f.key) }; }
    if (f.from) { w.push(`A.CreatedAt>=DATEADD(minute,-${OFFSET},CONVERT(datetime,@from,112))`); p.from = vc(day(f.from), 8); }
    if (f.to) { w.push(`A.CreatedAt<DATEADD(minute,-${OFFSET},DATEADD(day,1,CONVERT(datetime,@to,112)))`); p.to = vc(day(f.to), 8); }
    const r = await query(`SELECT TOP(${LIMIT + 1}) A.AuditId, DATEADD(minute,${OFFSET},A.CreatedAt) AS At, A.UsrCode1, A.UsrBrCode, A.Action, A.EntityType, A.EntityKey, A.Details, A.IpAddress
      FROM dbo.PortalAuditLog A WHERE ${w.join(' AND ')} ORDER BY A.AuditId DESC`, p);
    await logSearch(req, 'SEARCH_ACTIVITY', f);
    res.json({ rows: r.recordset.slice(0, LIMIT), truncated: r.recordset.length > LIMIT, limit: LIMIT });
  }));
};
