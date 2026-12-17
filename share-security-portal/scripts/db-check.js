// Opens N brand-new SQL Server connections one after another and reports how many worked and how long each took.
// Use it to prove (or rule out) a network problem: "npm run db-check" or "npm run db-check -- 30"  (30 tries, default 20).
// Uses the same .env settings as the portal. Nothing is written to the database.
require('dotenv').config();
const sql = require('mssql');
const env = process.env, flag = (v, d) => String(v ?? d).trim().toLowerCase() === 'true';
const tries = Math.max(1, Math.min(200, Number(process.argv[2]) || 20));
const timeoutMs = Math.max(2000, Math.min(60000, Number(env.DB_CONNECT_TIMEOUT_MS) || 8000));
const win = String(env.DB_AUTH || 'windows').toLowerCase() === 'windows';
const server = env.DB_SERVER || 'localhost', database = env.DB_NAME || 'LoanShareDB', port = String(env.DB_PORT || '').trim();
const encrypt = flag(env.DB_ENCRYPT, 'false'), trust = flag(env.DB_TRUST_SERVER_CERTIFICATE, 'true');
let driver = sql, config;
if (win) {
  driver = require('mssql/msnodesqlv8');
  const cs = `Driver={${env.DB_ODBC_DRIVER || 'ODBC Driver 17 for SQL Server'}};Server=${server}${port ? ',' + port : ''};Database=${database};Trusted_Connection=Yes;Encrypt=${encrypt ? 'yes' : 'no'};TrustServerCertificate=${trust ? 'yes' : 'no'};`;
  config = { connectionString: cs, server, database, options: { trustedConnection: true, encrypt, trustServerCertificate: trust } };
} else {
  config = { server, database, user: env.DB_USER, password: env.DB_PASSWORD, options: { encrypt, trustServerCertificate: trust, enableArithAbort: true }, ...(port ? { port: Number(port) } : {}) };
}
config.connectionTimeout = timeoutMs; config.pool = { max: 1, min: 0 };
const stamp = () => new Date().toTimeString().slice(0, 8);
(async () => {
  console.log(`Server ${server}${port ? ':' + port : ''}, database ${database}, ${win ? 'Windows' : 'SQL'} login, ${tries} new connections, ${timeoutMs / 1000}s limit each\n`);
  let ok = 0, stall = 0, other = 0; const times = [];
  for (let i = 1; i <= tries; i++) {
    const t0 = Date.now(), pool = new driver.ConnectionPool(config);
    pool.on('error', () => {});
    let result;
    try { await pool.connect(); await pool.request().query('SELECT 1 AS x'); ok++; times.push(Date.now() - t0); result = `ok     ${Date.now() - t0} ms`; }
    catch (e) { if (e.code === 'ETIMEOUT') { stall++; result = `STALL  no reply within ${timeoutMs / 1000}s`; } else { other++; result = `ERROR  ${e.code || ''} ${e.message}`; } }
    try { await pool.close(); } catch {}
    console.log(`${stamp()}  #${String(i).padStart(2)}  ${result}`);
    if (other && i >= 3 && other === i) { console.log('\nEvery attempt failed with the same non-timeout error; stopping. Check DB_USER / DB_PASSWORD / DB_SERVER in .env.'); break; }
    await new Promise(r => setTimeout(r, 1000));
  }
  times.sort((a, b) => a - b);
  console.log(`\nResult: ${ok} connected, ${stall} stalled (no reply), ${other} other errors.` + (times.length ? `  Median connect time ${times[Math.floor(times.length / 2)]} ms.` : ''));
  if (stall && ok) console.log('Some connections work and some hang: the network path (firewall / switch / routing) between this PC and SQL Server is dropping new connections. Give this output to the network team.');
  else if (stall && !ok) console.log('Nothing connects: check the server name / port, SQL Server TCP/IP and the firewall.');
  else if (ok && !stall && !other) console.log('All connections worked: the network path is healthy right now.');
  process.exit(stall || other ? 1 : 0);
})();
