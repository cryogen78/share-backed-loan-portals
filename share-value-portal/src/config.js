// One place for every setting (all from .env). Same names as the existing portal where they mean the same thing.
require('dotenv').config();
const env = process.env;
const flag = (v, d) => String(v ?? d).trim().toLowerCase() === 'true';
const int = (v, d, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const list = v => String(v || '').split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
const allowedGroupCodes = new Set(String(env.ALLOWED_GRPCDS || '90,2,1,42,23,22,20,7,3,4,5,24,21,25,43,45,41')
  .split(',').map(x => Number(x.trim())).filter(Number.isInteger));
const httpsEnabled = !!(env.HTTPS_PFX_FILE || (env.HTTPS_KEY_FILE && env.HTTPS_CERT_FILE));
const trustProxy = int(env.TRUST_PROXY, 0, 0, 5);

module.exports = {
  production: String(env.NODE_ENV || '').toLowerCase() === 'production',
  port: int(env.PORT, 3090, 1, 65535),                 // the existing portal uses 3080
  host: env.HOST || '0.0.0.0',
  trustProxy, httpsEnabled,
  secureCookies: flag(env.COOKIE_SECURE, httpsEnabled || trustProxy > 0),
  cookieName: env.SESSION_COOKIE_NAME || 'sharevalue_session',   // different from the existing portal's cookie
  sessionHours: int(env.SESSION_TTL_HOURS, 8, 1, 24),
  allowedGroupCodes, // only these UserMaster.GrpCd values may sign in

  // sign-in (same UserMaster, same passwords as the existing portal)
  allowDefaultPassword: flag(env.ALLOW_DEFAULT_PASSWORD, 'false'),
  defaultPassword: env.DEFAULT_PASSWORD || '',
  bcryptCost: int(env.BCRYPT_COST, 10, 10, 13),
  hashConcurrency: int(env.HASH_CONCURRENCY, 2, 1, 8),
  hashQueueMax: int(env.HASH_QUEUE_MAX, 400, 10, 5000),
  blocked: new Set(list(env.BLOCKED_USERCODES)),
  allBranchesBrCode: int(env.ALL_BRANCHES_BRCODE, 99, 0, 9999),
  lockPerUserIp: int(env.LOCK_FAILS_PER_USER_IP, 5, 3, 50),
  lockPerUser: int(env.LOCK_FAILS_PER_USER, 30, 5, 500),
  lockPerIp: int(env.LOCK_FAILS_PER_IP, 100, 20, 5000),
  failWindowMin: 15,
  rateLimitPerMin: int(env.RATE_LIMIT_PER_MIN, 300, 30, 6000),

  // who may use this portal at all / who may upload prices (UsrCode1 values, comma separated)
  allowedUsers: new Set(list(env.SV_ALLOWED_USERCODES).includes('*') ? [] : list(env.SV_ALLOWED_USERCODES)),   // empty, or * = every operative user of UserMaster
  uploadAll: String(env.SV_UPLOAD_USERCODES || '').trim() === '*',   // * = every user may upload (temporary setting)
  uploaders: new Set(list(env.SV_UPLOAD_USERCODES)),       // empty = nobody can upload

  // who may DELETE an upload. Empty = the same people who may upload. * = everyone.
  deleteExplicit: String(env.SV_DELETE_USERCODES || '').trim() !== '',
  deleteAll: String(env.SV_DELETE_USERCODES || '').trim() === '*',
  deleters: new Set(list(env.SV_DELETE_USERCODES)),

  // who may use the direct DATA EDITOR (tab Database). Empty = nobody. * = everyone. Needs sql\25_dbedit_changelog.sql.
  dbAdminAll: String(env.SV_DBADMIN_USERCODES || '').trim() === '*',
  dbAdmins: new Set(list(env.SV_DBADMIN_USERCODES)),
  // who may AUTHORIZE the changes the administrators ask for (four-eyes: nobody can authorize a change he asked for himself). Empty = nothing can be changed. A list of user codes only (no *).
  dbAuthorizers: new Set(list(env.SV_DBAUTH_USERCODES).filter(x => x !== '*')),
  sqlMaxRows: int(env.SV_SQL_MAX_ROWS, 1000, 10, 10000),            // rows the SQL editor shows at most
  sqlTimeoutMs: int(env.SV_SQL_TIMEOUT_MS, 15000, 2000, 120000),    // a SELECT running longer is stopped
  changeMaxRows: int(env.SV_CHANGE_MAX_ROWS, 200, 1, 2000),         // one change request may touch at most this many rows
  sqlExtraObjects: new Set(list(env.SV_SQL_EXTRA_OBJECTS)),         // more tables / views the SQL editor may read, e.g. CoreAccount,CoreSanction (core banking, read only)

  // business rules
  marginLimitPct: num(env.MARGIN_LIMIT_PCT, 50, 1, 99),    // margin below this = action needed
  staleDays: int(env.PRICE_STALE_DAYS, 7, 1, 365),         // a price older than this is flagged in reports
  marginBasis: ['both', 'sanction', 'outstanding', 'exposure'].includes(String(env.MARGIN_BASIS || 'both').toLowerCase()) ? String(env.MARGIN_BASIS || 'both').toLowerCase() : 'both', // which amount triggers ACTION
  delistMinCoveragePct: num(env.DELIST_MIN_COVERAGE_PCT, 80, 1, 100),   // a share is only treated as removed (delisted) when the file still covers at least this % of the listed companies
  delistMinRows: int(env.DELIST_MIN_ROWS, 10, 1, 100000),
  pulseMs: int(env.PULSE_MS, 3000, 1000, 60000),                        // how often the database is checked for changes (real-time updates)
  slowMs: int(env.SLOW_REQUEST_MS, 1500, 100, 60000),                    // requests slower than this are logged
  feedPrices: flag(env.FEED_APPLY_PRICES, 'true'),          // an Excel feed file (no Last column) also refreshes prices, entries, margins and reports: Last = P Close x (1 + %Chng/100). false = it is only stored in dbo.ShareExcelFeed
  maxUploadMb: int(env.MAX_UPLOAD_MB, 15, 1, 50),

  // history database (LoanShareDB): every upload and every change is copied there (sql\\41, 42). true = an upload is refused when the copy cannot be written
  historyDb: /^[A-Za-z0-9_]{1,60}$/.test(String(env.HISTORY_DB || 'LoanShareDB')) ? String(env.HISTORY_DB || 'LoanShareDB') : 'LoanShareDB',
  historyRequired: flag(env.HISTORY_REQUIRED, 'false'),

  // database
  poolMax: int(env.DB_POOL_MAX, 20, 2, 100),
  coreHint: flag(env.CORE_NOLOCK, 'true') ? ' WITH (NOLOCK)' : ''
};
