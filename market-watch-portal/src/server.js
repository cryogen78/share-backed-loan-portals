// MARKET WATCH - Sample Co-operative Bank A small READ-ONLY portal without sign-in:
//   Shares tab  - every company of the latest price upload (Share Value portal), its changes and all details, with search
//   Market tab  - indices / currency / commodities from the internet + advances / declines of the uploaded list
//   News tab    - headlines from the internet
// It never writes to the database. Port 3100 by default (share-security 3080, share-value 3090).
const path = require('path');
const express = require('express');
const helmet = require('helmet');
let compression = null; try { compression = require('compression'); } catch (e) { /* optional */ }
const cfg = require('./config');
const pulse = require('./pulse');
const market = require('./market');
const news = require('./news');
const data = require('./data');
const demo = cfg.demo ? require('./demo') : null;
const db = cfg.demo ? null : require('./db');
const q = (t, i) => db.query(t, i);

const app = express();
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'", 'data:'], connectSrc: ["'self'"], objectSrc: ["'none'"], frameAncestors: ["'none'"], upgradeInsecureRequests: null } }, hsts: false }));
if (compression) app.use(compression({ filter: (req, res) => req.path !== '/api/stream' && compression.filter(req, res) }));
app.use(express.json({ limit: '1kb' }));
app.use(express.static(path.join(__dirname, '..', 'public'), { etag: true, maxAge: 0, setHeaders: res => res.setHeader('Cache-Control', 'no-cache') }));

// light per-address limit (there is no sign-in, so this keeps one runaway page from loading the server)
const hits = new Map();
setInterval(() => hits.clear(), 60000).unref();
app.use('/api', (req, res, next) => {
  if (req.path === '/stream') return next();
  const k = req.ip, n = (hits.get(k) || 0) + 1; hits.set(k, n);
  if (n > cfg.rateLimitPerMin) return res.status(429).json({ error: 'Too many requests - wait a minute.' });
  next();
});
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };

// the share list is computed ONCE per database change and shared by every browser
let memo = { v: null, p: null };
const sharesNow = () => {
  const v = cfg.demo ? 'demo' + (memo.demoSeq || 0) : pulse.version();
  if (memo.p && memo.v === v && v !== '0') return memo.p;
  const p = (cfg.demo ? demo.shares() : data.shares(q)).catch(e => { if (memo.p === p) memo = { v: null, p: null }; throw e; });
  memo = { ...memo, v, p }; return p;
};
// SPEED (11-12-2026): what only changes with an upload (BSE list, one share's price history) is also read ONCE per database change and shared by every browser
const byVer = new Map();
function memoVer(key, fn) {
  const v = cfg.demo ? 'demo' + (memo.demoSeq || 0) : pulse.version(), e = byVer.get(key);
  if (e && e.v === v && v !== '0') return e.p;
  if (byVer.size > 800) byVer.clear();
  const p = Promise.resolve().then(fn).catch(err => { if (byVer.get(key) && byVer.get(key).p === p) byVer.delete(key); throw err; });
  byVer.set(key, { v, p }); return p;
}
// right after a change the list is worked out in the background, so the first browser to ask does not wait for it
let warmV = null;
const warmTimer = () => { const t = setInterval(() => { const v = pulse.version(); if (v !== warmV && v !== '0') { warmV = v; sharesNow().then(() => memoVer('bse', () => data.bse(q))).catch(() => {}); } }, 1000); if (t.unref) t.unref(); return t; };
const localDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// upload times are stored as the server's local time, so the first 10 characters are the local day
const uploadedToday = u => !!u && String(u.UploadedAt || '').slice(0, 10) === localDay(new Date());

app.get('/api/health', noStore, wrap(async (req, res) => {
  if (cfg.demo) return res.json({ ok: true, demo: true });
  try { await q('SELECT 1 AS ok'); res.json({ ok: true, clients: pulse.clientCount() }); } catch (e) { res.status(503).json({ ok: false, error: 'Database not reachable.' }); }
}));
app.get('/api/meta', noStore, wrap(async (req, res) => {
  const s = await sharesNow();
  res.json({ bank: cfg.bank, demo: cfg.demo, internet: cfg.internet, upload: s.upload, prevUpload: s.prevUpload, uploadedToday: uploadedToday(s.upload), topics: cfg.topics.map(t => ({ key: t.key, label: t.label })),
    links: { securityPort: cfg.linkSecurityPort, valuePort: cfg.linkValuePort, https: cfg.linkHttps }, pulseMs: cfg.pulseMs });
}));
app.get('/api/shares', noStore, wrap(async (req, res) => { res.json(await sharesNow()); }));
app.get('/api/bse', noStore, wrap(async (req, res) => { res.json(await memoVer('bse', () => (cfg.demo ? demo.bse() : data.bse(q)))); }));
app.get('/api/share', noStore, wrap(async (req, res) => {
  const sym = String(req.query.symbol || '').trim(); if (!sym || sym.length > 30) return res.status(400).json({ error: 'Symbol missing.' });
  const s = await sharesNow(), row = s.rows.find(r => r.symbol.toUpperCase() === sym.toUpperCase());
  if (!row) return res.status(404).json({ error: 'Share not found.' });
  res.json({ share: row, history: await memoVer('hist:' + sym.toUpperCase(), () => (cfg.demo ? demo.history(sym) : data.history(q, sym))), upload: s.upload });
}));
const internet = fn => wrap(async (req, res) => {
  try { res.json(await fn(req)); }
  catch (e) { if (e.status) return res.status(e.status).json({ error: e.message }); res.status(502).json({ error: `The internet source could not be reached: ${e.message}`, offline: !!e.offline }); }
});
app.get('/api/market', noStore, internet(() => (cfg.demo ? demo.market() : market.overview())));
app.get('/api/live', noStore, internet(req => (cfg.demo ? demo.live(String(req.query.symbol || '')) : market.live(String(req.query.symbol || '')))));
app.get('/api/news', noStore, internet(req => {
  if (req.query.topic) return cfg.demo ? demo.news(String(req.query.topic)) : news.topic(String(req.query.topic));
  const t = req.query.company ? news.companyQuery(String(req.query.company).slice(0, 100)) : String(req.query.q || '');
  return cfg.demo ? demo.news(t) : news.search(t, req.query.company ? 8 : 25);
}));
app.get('/api/stream', pulse.handler);
if (cfg.demo) app.post('/api/demo/upload', (req, res) => { memo.demoSeq = (memo.demoSeq || 0) + 1; res.json({ upload: demo.simulateUpload() }); });

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((err, req, res, next) => {
  console.error('[error]', req.method, req.path, err && err.message);
  if (res.headersSent) return;
  res.status(503).json({ error: 'The price database is not reachable right now. Please try again in a moment.' });
});

function start() {
  const server = app.listen(cfg.port, cfg.host, () => {
    console.log(`${cfg.bank} - Market Watch${cfg.demo ? ' (DEMO MODE - sample data)' : ''} on http://localhost:${cfg.port}`);
    if (!cfg.demo) warmTimer();
    if (!cfg.demo) { db.query('SELECT 1 AS ok').then(() => console.log('[db] connected (read only)')).then(() => db.query('SELECT TOP 1 1 AS ok FROM dbo.ShareUploadBatch').catch(e => console.error('[db] connected, but dbo.ShareUploadBatch cannot be read:', e.message, '- the login must be allowed to read LoanShareDB: run sql\\30_marketwatch_readonly.sql (and the share-security portal sql\\00_setup_LoanShareDB_and_core_link.sql) in SSMS'))).catch(e => console.error('[db] cannot connect yet:', e.message, '- the page will keep retrying')); pulse.start(q, cfg.pulseMs); }
  });
  const stop = () => { server.close(); if (db) db.closePool().finally(() => process.exit(0)); else process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  return server;
}
if (require.main === module) start();
module.exports = { app, start };
