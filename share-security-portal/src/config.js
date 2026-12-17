// One place for every tunable setting (all optional, all from .env). Safe defaults; see .env.example and deploy/README-DEPLOY.md.
require('dotenv').config();
const env = process.env;
const flag = (v, d) => String(v ?? d).trim().toLowerCase() === 'true';
const int = (v, d, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const allowedGroupCodes = new Set(String(env.ALLOWED_GRPCDS || '90,2,1,42,23,22,20,7,3,4,5,24,21,25,43,45,41')
  .split(',').map(x => Number(x.trim())).filter(Number.isInteger));

const httpsEnabled = !!(env.HTTPS_PFX_FILE || (env.HTTPS_KEY_FILE && env.HTTPS_CERT_FILE));
const trustProxy = int(env.TRUST_PROXY, 0, 0, 5);          // number of reverse proxies in front of the portal (0 = none: client IP = socket IP)
const production = String(env.NODE_ENV || '').toLowerCase() === 'production';

module.exports = {
  production,
  port: int(env.PORT, 3080, 1, 65535),
  host: env.HOST || '0.0.0.0',
  trustProxy,
  httpsEnabled,
  // "Secure" cookie flag: explicit COOKIE_SECURE wins; otherwise on whenever the browser reaches the portal over HTTPS (built-in HTTPS or a TLS proxy).
  secureCookies: flag(env.COOKIE_SECURE, httpsEnabled || trustProxy > 0),
  workers: int(env.WORKERS, 1, 1, 16),
  allowedGroupCodes, // only these UserMaster.GrpCd values may sign in

  // Passwords
  allowDefaultPassword: flag(env.ALLOW_DEFAULT_PASSWORD, 'false'), // false: users get individual temporary passwords (npm run issue-passwords)
  defaultPassword: env.DEFAULT_PASSWORD || '',
  bcryptCost: int(env.BCRYPT_COST, 10, 10, 13),
  hashConcurrency: int(env.HASH_CONCURRENCY, 2, 1, 8),            // password checks running at the same time per process
  hashQueueMax: int(env.HASH_QUEUE_MAX, 400, 10, 5000),           // sign-ins allowed to wait; beyond this: "busy, try again"

  // Maker-checker
  claimMinutes: int(env.CLAIM_MINUTES, 30, 5, 480),               // a checker's "taken for authorization" hold expires after this many minutes of inactivity

  // Abuse limits
  rateLimitPerMin: int(env.RATE_LIMIT_PER_MIN, 300, 30, 6000),    // per signed-in user, per process
  lockPerUserIp: int(env.LOCK_FAILS_PER_USER_IP, 5, 3, 50),       // failed sign-ins for one User Code from one computer within 15 min
  lockPerUser: int(env.LOCK_FAILS_PER_USER, 30, 5, 500),          // ... from anywhere (a stranger cannot lock someone out with 5 guesses)
  lockPerIp: int(env.LOCK_FAILS_PER_IP, 100, 20, 5000),           // failed sign-ins from one IP (many staff share an office IP)
  failWindowMin: 15,

  // Share prices come from the Share Value & Margin portal's uploaded file (read only here: nobody types a price any more)
  marginLimitPct: Math.min(99, Math.max(1, Number(env.MARGIN_LIMIT_PCT) || 50)),   // margin below this = action needed (same setting as the Share Value portal)
  marginBasis: ['both', 'sanction', 'outstanding', 'exposure'].includes(String(env.MARGIN_BASIS || 'both').toLowerCase()) ? String(env.MARGIN_BASIS || 'both').toLowerCase() : 'both',
  priceEditable: flag(env.PRICE_EDITABLE, 'true'),                                  // true: makers AND checkers may type / change the Share Amt per Share of any entry; the next price upload overwrites it
  entryNeedsTodaysPrice: flag(env.ENTRY_REQUIRES_TODAYS_PRICE, 'false'),            // true: no entry / unit change unless a price file was uploaded TODAY
  pulseMs: int(env.PULSE_MS, 2000, 1000, 60000),                                    // how often the database is checked for changes (real-time updates)
  slowMs: int(env.SLOW_REQUEST_MS, 1500, 100, 60000),                               // requests slower than this are logged
  allBranchesBrCode: int(env.ALL_BRANCHES_BRCODE, 99, 0, 9999),

  // Database
  poolMax: int(env.DB_POOL_MAX, 20, 2, 100),                      // connections per process (x WORKERS in total)
  coreHint: flag(env.CORE_NOLOCK, 'true') ? ' WITH (NOLOCK)' : '', // core banking tables are only read, and never block / wait on core updates
};
