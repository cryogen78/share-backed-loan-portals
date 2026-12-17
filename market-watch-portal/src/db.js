const sql = require('mssql');
const dns = require('dns');
const cfg = require('./config');
let poolPromise;
const flag = (v, d) => String(v ?? d).toLowerCase() === 'true';
const vc = (value, n = 32) => ({ type: sql.VarChar(n), value }); // typed param: keeps index seeks on CHAR columns

// ---- Resilience against intermittent connection stalls ----------------------------------------------------------------
// Symptom this guards against: a NEW connection to SQL Server sometimes hangs after the TCP handshake ("delay in prelogin response")
// while connections that are already open keep working. A stalled attempt never recovers, so: give up quickly, try again, and never
// let one failed attempt disturb the healthy connections.
const num = (v, d, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const CONNECT_TIMEOUT_MS = num(process.env.DB_CONNECT_TIMEOUT_MS, 6000, 2000, 60000); // a good connection takes well under 2 s
const CONNECT_RETRIES = num(process.env.DB_CONNECT_RETRIES, 8, 1, 30);               // tries per query / transaction start
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Failures that happened BEFORE the statement reached SQL Server (so repeating it cannot run it twice): a connection that could not be
// opened (timeout / network) or a connection that was already closed. A wrong password (ELOGIN) is NEVER retried: it would only pile up
// failed sign-ins on the SQL login.
const DROPPED = new Set(['ESOCKET', 'ECONNCLOSED', 'ECONNRESET', 'ENOTOPEN']);
// a refused sign-in or a database the login may not open is a SETTING problem: repeating it never helps and only piles up failed sign-ins
const isLoginProblem = e => !!e && (e.code === 'ELOGIN' || /Cannot open database|Login failed for user/i.test(String(e.message)));
const isConnectFailure = e => !!e && !isLoginProblem(e) && (e.name === 'ConnectionError' || DROPPED.has(e.code)
  || /connection (is )?closed|not connected|socket hang up/i.test(String(e.message)));
async function withRetry(fn, tries = CONNECT_RETRIES, label = 'db') {
  for (let i = 1; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (isLoginProblem(e)) {
        if (!withRetry.told) { withRetry.told = true; console.error(`\n*** SQL Server refused the sign-in: ${e.message}\n    1) The .env file must be in THIS folder (a hidden file: copy .env.example to .env) and hold DB_AUTH=sql, DB_SERVER, DB_NAME=LoanShareDB, DB_USER, DB_PASSWORD.\n       With DB_AUTH missing the portal signs in with the WINDOWS login of this PC, which has no right on LoanShareDB.\n    2) The SQL login must be a user of database LoanShareDB with SELECT (run sql\\30_marketwatch_readonly.sql as an administrator, or use the portal_app login of the Share Value portal). ***\n`); }
        throw e;
      }
      if (!isConnectFailure(e) || i >= tries) throw e;
      if (i === 1 || i === tries - 1) console.warn(`[db] ${label}: connection attempt ${i}/${tries} failed (${e.message}); retrying`);
      await sleep(Math.min(500 * i, 2000));
    }
  }
}
// Looking the server NAME up again for every new connection is a common cause of random 8-second stalls (slow DNS / NetBIOS / LLMNR fallback on the PC).
// So the name is looked up ONCE (IPv4, 4 s limit) and every connection then goes straight to the IP address. If the lookup fails the name is used as before.
// Not used for Windows login (Kerberos needs the name), for named instances (SERVER\INSTANCE) or when DB_RESOLVE_IP=false.
let resolved = null;
async function resolveServer(server) {
  if (String(process.env.DB_RESOLVE_IP || 'true').toLowerCase() === 'false' || /^[\d.]+$/.test(server) || server.includes('\\') || /^localhost$/i.test(server)) return server;
  if (resolved && resolved.name === server) return resolved.ip;
  try {
    const r = await Promise.race([dns.promises.lookup(server, { family: 4 }), sleep(4000).then(() => { throw new Error('the name lookup took longer than 4 seconds'); })]);
    resolved = { name: server, ip: r.address }; console.log(`[db] ${server} = ${r.address} (all connections go to this address)`); return r.address;
  } catch (e) { console.warn(`[db] could not look up ${server} (${e.message}); using the name`); return server; }
}
function getPool() {
  if (!poolPromise) {
    // Market Watch is meant to sign in with the SQL login mw_reader (sql\30_marketwatch_readonly.sql). Without a .env the old default was the Windows login of the PC, which usually has
    // no right on LoanShareDB - "Cannot open database LoanShareDB requested by the login". So: DB_USER present and DB_AUTH not set = SQL login; and say clearly what is being used.
    const win = String(process.env.DB_AUTH || (process.env.DB_USER ? 'sql' : 'windows')).toLowerCase() === 'windows';
    if (win) console.warn('[db] Signing in with the WINDOWS login of this PC (DB_AUTH is not "sql" and DB_USER is empty). Market Watch normally uses the SQL login mw_reader: copy .env.example to .env in this folder, set DB_PASSWORD, and start again.');
    else console.log(`[db] Signing in with the SQL login ${process.env.DB_USER || '(DB_USER missing)'} to ${process.env.DB_SERVER || 'localhost'} / ${process.env.DB_NAME || 'LoanShareDB'}`);
    const server = process.env.DB_SERVER || 'localhost', database = process.env.DB_NAME || 'LoanShareDB';
    const port = String(process.env.DB_PORT || '').trim();
    const encrypt = flag(process.env.DB_ENCRYPT, 'false'), trust = flag(process.env.DB_TRUST_SERVER_CERTIFICATE, 'true');
    let driver = sql, config;
    if (win) {
      driver = require('mssql/msnodesqlv8'); // loaded only for Windows auth
      // Build the ODBC string ourselves: the library default is the retired "Native Client 11.0" driver and appends ",undefined" when no port is set.
      const cs = `Driver={${process.env.DB_ODBC_DRIVER || 'ODBC Driver 17 for SQL Server'}};Server=${server}${port ? ',' + port : ''};Database=${database};Trusted_Connection=Yes;Encrypt=${encrypt ? 'yes' : 'no'};TrustServerCertificate=${trust ? 'yes' : 'no'};`;
      config = { connectionString: cs, server, database, options: { trustedConnection: true, encrypt, trustServerCertificate: trust } };
    } else {
      if (!process.env.DB_USER || !process.env.DB_PASSWORD) throw new Error('For SQL authentication, set DB_USER and DB_PASSWORD in .env');
      config = { server, database, user: process.env.DB_USER, password: process.env.DB_PASSWORD, options: { encrypt, trustServerCertificate: trust, enableArithAbort: true }, ...(port ? { port: Number(port) } : {}) };
    }
    Object.assign(config, { pool: { max: cfg.poolMax, min: 4, idleTimeoutMillis: 1800000, acquireTimeoutMillis: 45000 }, connectionTimeout: CONNECT_TIMEOUT_MS, requestTimeout: num(process.env.DB_REQUEST_TIMEOUT_MS, 120000, 5000, 600000) });
    poolPromise = (async () => {
      if (!win) config.server = await resolveServer(server);
      const pool = new driver.ConnectionPool(config);
      // This event is raised whenever ONE new connection fails to open (e.g. a stalled attempt) - it does not mean the pool is broken.
      // Never close the pool here: that aborts every request that is waiting for a connection. Dead connections are dropped by the pool's
      // own validation, a failed attempt is retried by query() / tx(), and query() rebuilds the pool if SQL Server closed it (DROPPED below).
      pool.on('error', err => console.warn('[db] a new connection could not be opened:', err.message));
      await pool.connect(); return pool;
    })().catch(err => { poolPromise = null; throw err; }); // one attempt: query() / tx() / start-up retry around it
  }
  return poolPromise;
}
function run(req, text, inputs = {}) {
  for (const [key, value] of Object.entries(inputs)) {
    if (value && value.type) req.input(key, value.type, value.value);
    else if (value === null || value === undefined) req.input(key, sql.NVarChar, null);
    else req.input(key, value);
  }
  return req.query(text);
}
async function query(text, inputs = {}) {
  // Stand-alone statements only. A connection that dropped means the pool is stale: build a fresh one before the next try.
  // A slow / failed attempt to open one extra connection (ETIMEOUT) leaves the healthy connections alone and is simply tried again.
  return withRetry(async () => {
    try { const pool = await getPool(); return await run(pool.request(), text, inputs); }
    catch (e) { if (DROPPED.has(e && e.code)) poolPromise = null; throw e; }
  }, CONNECT_RETRIES, 'query');
}
// A read for the SQL editor: streams the rows and stops (cancels) after `max` rows or `timeoutMs`, so a careless SELECT cannot flood the server.
// Nothing is set on the connection (no ROWCOUNT / options), so the shared pool is left exactly as it was.
async function queryLimited(text, max, timeoutMs) {
  const pool = await getPool();
  return new Promise((resolve, reject) => {
    const req = pool.request(); req.stream = true;
    const rows = []; let columns = [], truncated = false, done = false, timer = null;
    const finish = (e, extra) => { if (done) return; done = true; clearTimeout(timer); e ? reject(e) : resolve({ columns, rows, truncated, ...extra }); };
    timer = setTimeout(() => { try { req.cancel(); } catch {} finish(Object.assign(new Error(`The query ran longer than ${Math.round(timeoutMs / 1000)} seconds and was stopped. Narrow it with WHERE or TOP.`), { userError: true, status: 408 })); }, timeoutMs);
    req.on('recordset', cols => { columns = Object.keys(cols).map(name => ({ name })); });
    req.on('row', r => { if (truncated) return; if (rows.length >= max) { truncated = true; try { req.cancel(); } catch {} return; } rows.push(r); });
    req.on('error', e => (truncated ? finish() : finish(e)));
    req.on('done', () => finish());
    req.query(text);
  });
}
// All-or-nothing unit of work: fn receives q(text, inputs).
async function tx(fn) {
  const pool = await getPool();
  let t;
  await withRetry(async () => { t = pool.transaction(); await t.begin(); }, CONNECT_RETRIES, 'transaction');
  try { const out = await fn((text, inputs) => run(t.request(), text, inputs)); await t.commit(); return out; }
  catch (e) { try { await t.rollback(); } catch {} throw e; }
}
async function closePool() { const p = poolPromise; poolPromise = null; if (p) { try { await (await p).close(); } catch {} } }
module.exports = { sql, getPool, query, queryLimited, tx, vc, closePool, withRetry, isConnectFailure };
