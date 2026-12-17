// REAL-TIME CHANGE NOTICES. One cheap query every few seconds (per process) compares a few counters of the shared database; when something changed
// (an entry added / edited / authorized / deleted, a price upload, a company listed or delisted, a decision) every signed-in browser gets a
// Server-Sent Event and refreshes what it shows - no page reload, in both portals, even when the change was made in the other portal.
const { query } = require('./db');
let state = { h: 0, u: 0, ud: 0, c: 0, cd: 0, r: 0 }, seq = 0, timer = null, failing = false, v2 = true;
const clients = new Set(), listeners = [];
const onChange = fn => listeners.push(fn);   // e.g. work the account lists out again in the background right after a change
const SQL_V2 = `SELECT (SELECT ISNULL(MAX(HistId), 0) FROM dbo.SecurityMasterHistory) AS h, (SELECT ISNULL(MAX(UploadId), 0) FROM dbo.ShareUploadBatch) AS u,
  (SELECT COUNT(*) FROM dbo.ShareUploadBatch WHERE Status = 'DELETED') AS ud, (SELECT COUNT(*) FROM dbo.ShareCompany) AS c,
  (SELECT COUNT(*) FROM dbo.ShareCompany WHERE ListingStatus = 'DELISTED') AS cd, (SELECT ISNULL(MAX(ReviewId), 0) FROM dbo.DelistedShareReview) AS r`;
const SQL_V1 = `SELECT (SELECT ISNULL(MAX(HistId), 0) FROM dbo.SecurityMasterHistory) AS h, 0 AS u, 0 AS ud, (SELECT COUNT(*) FROM dbo.ShareCompany) AS c, 0 AS cd, 0 AS r`;
const kindsOf = (a, b) => { const k = []; if (a.h !== b.h) k.push('entries'); if (a.u !== b.u || a.ud !== b.ud) k.push('uploads', 'prices'); if (a.c !== b.c || a.cd !== b.cd) k.push('companies'); if (a.r !== b.r) k.push('reviews'); return k; };
const send = (res, event, data) => { try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); if (res.flush) res.flush(); } catch (e) { clients.delete(res); } };
function broadcast(kinds) { if (!kinds.length) return; seq++; for (const r of clients) send(r, 'change', { seq, kinds, at: Date.now() }); }
async function poll() {
  try {
    let row; try { row = (await query(v2 ? SQL_V2 : SQL_V1)).recordset[0]; } catch (e) { if (v2) { v2 = false; row = (await query(SQL_V1)).recordset[0]; } else throw e; }
    const next = { h: Number(row.h), u: Number(row.u), ud: Number(row.ud), c: Number(row.c), cd: Number(row.cd), r: Number(row.r) };
    const kinds = kindsOf(state, next); const first = state.__init !== true; state = { ...next, __init: true };
    if (!first) { broadcast(kinds); if (kinds.length) for (const fn of listeners) { try { fn(kinds); } catch (e) { /* never stop the poll */ } } }
    failing = false;
  } catch (e) { if (!failing) console.warn('[pulse] cannot read change counters:', e.message); failing = true; }
}
function start(intervalMs = 3000) { if (timer) return; poll(); timer = setInterval(poll, Math.max(1000, intervalMs)); timer.unref(); setInterval(() => { for (const r of clients) { try { r.write(': ping\n\n'); if (r.flush) r.flush(); } catch (e) { clients.delete(r); } } }, 20000).unref(); }
const version = () => `${state.h}-${state.u}-${state.ud}-${state.c}-${state.cd}-${state.r}`;
// the SSE endpoint (use after the auth middleware)
function handler(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write('retry: 3000\n\n'); send(res, 'hello', { seq, at: Date.now() });
  clients.add(res); req.on('close', () => clients.delete(res));
}
// tell the browsers of THIS process at once (the poll would also notice it within a few seconds, in every process and in the other portal)
const bump = (kinds = ['entries']) => { broadcast(kinds); setTimeout(poll, 400).unref(); };
module.exports = { start, handler, version, bump, onChange, clientCount: () => clients.size };
