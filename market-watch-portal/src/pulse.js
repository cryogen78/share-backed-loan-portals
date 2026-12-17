// REAL-TIME CHANGE NOTICES. One cheap query every few seconds compares a few counters; when the Share Value portal has stored an upload (or deleted one,
// or a company was added / delisted) every open browser gets a Server-Sent Event and reloads what it shows - no page reload, no login needed.
const data = require('./data');
let state = null, seq = 0, timer = null, failing = false, v2 = true, queryFn = null;
const clients = new Set();
const send = (res, event, payload) => { try { res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`); if (res.flush) res.flush(); } catch (e) { clients.delete(res); } };
function broadcast(kinds) { if (!kinds.length) return; seq++; for (const r of clients) send(r, 'change', { seq, kinds, at: Date.now() }); }
const kindsOf = (a, b) => { const k = []; if (a.u !== b.u || a.ud !== b.ud || a.d !== b.d) k.push('prices'); if (a.c !== b.c || a.cd !== b.cd) k.push('companies'); return k; };
async function poll() {
  try {
    let row; try { row = (await queryFn(v2 ? data.PULSE_V2 : data.PULSE_V1)).recordset[0]; } catch (e) { if (v2) { v2 = false; row = (await queryFn(data.PULSE_V1)).recordset[0]; } else throw e; }
    const next = { u: Number(row.u), ud: Number(row.ud), d: Number(row.d), c: Number(row.c), cd: Number(row.cd) };
    const prev = state; state = next;
    if (prev) broadcast(kindsOf(prev, next));
    failing = false;
  } catch (e) { if (!failing) console.warn('[pulse] cannot read change counters:', e.message); failing = true; }
}
function start(query, intervalMs = 2000) {
  if (timer) return; queryFn = query; poll(); timer = setInterval(poll, Math.max(1000, intervalMs)); timer.unref();
  setInterval(() => { for (const r of clients) { try { r.write(': ping\n\n'); if (r.flush) r.flush(); } catch (e) { clients.delete(r); } } }, 20000).unref();
}
const version = () => (state ? `${state.u}-${state.ud}-${state.d}-${state.c}-${state.cd}` : '0');
function handler(req, res) {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders(); res.write('retry: 3000\n\n'); send(res, 'hello', { seq, at: Date.now() });
  clients.add(res); req.on('close', () => clients.delete(res));
}
// used by the demo mode to announce a simulated upload at once
const bump = (kinds = ['prices']) => broadcast(kinds);
module.exports = { start, handler, version, bump, poll, clientCount: () => clients.size };
