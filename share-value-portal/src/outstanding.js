// OUTSTANDING (CoreBalance.Balance4) - always the row with the NEWEST date. Same file in both portals. Needs sql\23_outstanding_source.sql (version 4).
// One account (opened, reported, valued): its newest CoreBalance row is fetched through dbo.usp_SV_RefreshOneOutstanding before the figures are read.
// Lists of many accounts (All Accounts, uploads): dbo.usp_SV_RefreshOutstanding, every 10 minutes.
// If the source cannot be reached the portals carry on with the last values already in dbo.OutstandingCache (their date is shown), and a warning is logged.
//
// SPEED (11-12-2026): core banking writes CoreBalance once a day (end of day), so reading it again for every page was only making pages slow:
//  - one account is read from CoreBalance at most once every OS_ONE_MAX_AGE_S seconds (default 300); a page never waits longer than OS_ONE_WAIT_MS (default 4000)
//    for it - a slower read finishes in the background and the page shows the value already stored
//  - the all-accounts refresh runs on its own timer in the background (startBackground); a list page NEVER waits for it (it used to wait up to 30 s)
//  - st.version changes after every completed all-accounts refresh, so the cached account lists of the portals are worked out again with the new balances
const { vc } = require('./db');
const int = (v, d, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
const ONE_MAX_AGE_MS = int(process.env.OS_ONE_MAX_AGE_S, 300, 0, 86400) * 1000;
const ONE_WAIT_MS = int(process.env.OS_ONE_WAIT_MS, 4000, 500, 60000);
const ALL_EVERY_MS = int(process.env.OS_ALL_REFRESH_MIN, 10, 1, 1440) * 60000;
// With several copies of the portal (PM2 cluster or WORKERS > 1) only the first copy runs the timer; the others refresh only when it has not happened for 3 x the interval
const leader = (() => { try { const c = require('cluster'), pm = process.env.NODE_APP_INSTANCE; return (pm == null || pm === '0') && (c.isPrimary || (c.worker && c.worker.id === 1)); } catch (e) { return true; } })();
const st = { one: false, all: false, lastAll: 0, running: null, version: 0, onAll: null };
const oneAt = new Map(), oneRunning = new Map();
async function init(q) {
  try {
    const r = (await q(`SELECT CASE WHEN OBJECT_ID(N'dbo.usp_SV_RefreshOneOutstanding', N'P') IS NULL THEN 0 ELSE 1 END AS o, CASE WHEN OBJECT_ID(N'dbo.usp_SV_RefreshOutstanding', N'P') IS NULL THEN 0 ELSE 1 END AS a`)).recordset[0];
    st.one = Number(r.o) === 1; st.all = Number(r.a) === 1;
  } catch (e) { st.one = st.all = false; }
  return st;
}
const warn = e => console.warn('[outstanding] refresh from CoreBalance failed - the last stored values are used:', e && e.message);
const wait = (p, ms) => { let t; return Promise.race([p, new Promise(r => { t = setTimeout(r, ms); })]).finally(() => clearTimeout(t)); };
// opts.force: read it now whatever its age (used right after a change of the account)
async function refreshOne(q, br, acNo, opts = {}) {
  if (!st.one) return;
  const k = `${Number(br)}|${String(acNo).trimEnd()}`, now = Date.now();
  if (!opts.force && now - (oneAt.get(k) || 0) < ONE_MAX_AGE_MS) return;
  let p = oneRunning.get(k);
  if (!p) {
    p = q('EXEC dbo.usp_SV_RefreshOneOutstanding @br, @ac', { br: Number(br), ac: vc(String(acNo), 32) })
      .then(() => { oneAt.set(k, Date.now()); })   // (st.version is NOT changed here: one account must not make every user's list be worked out again)
     .catch(warn).finally(() => oneRunning.delete(k));
    oneRunning.set(k, p);
    if (oneAt.size > 20000) oneAt.clear();
  }
  await wait(p, ONE_WAIT_MS);
}
// Starts a refresh of every account when the last one is older than maxAgeMs. Never makes a page wait unless opts.wait is true (the price upload uses that).
async function refreshAllIfStale(q, maxAgeMs = leader ? ALL_EVERY_MS : 3 * ALL_EVERY_MS, opts = {}) {
  if (!st.all) return;
  if (Date.now() - st.lastAll < maxAgeMs && !st.running) return;
  if (!st.running) {
    st.running = q('EXEC dbo.usp_SV_RefreshOutstanding').then(() => { st.lastAll = Date.now(); st.version++; if (st.onAll) { try { st.onAll(); } catch (e) { /* ignore */ } } }).catch(e => { st.lastAll = Date.now() - ALL_EVERY_MS + 60000; warn(e); }).finally(() => { st.running = null; });
  }
  if (opts.wait) await wait(st.running, opts.waitMs || 30000);
}
// the background timer of the all-accounts refresh (one per process; started by the server)
let timer = null;
function startBackground(q, onAll) {
  if (onAll) st.onAll = onAll;
  if (timer || !st.all || !leader) return;
  refreshAllIfStale(q, 0).catch(() => {});
  timer = setInterval(() => refreshAllIfStale(q).catch(() => {}), Math.min(ALL_EVERY_MS, 60000));
  if (timer.unref) timer.unref();
}
module.exports = { st, init, refreshOne, refreshAllIfStale, startBackground };
