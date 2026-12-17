// Small helpers for the two internet sources: a fetch with timeout (and optional proxy), and a cache that serves the last good answer when the internet is down.
const cfg = require('./config');
let dispatcher;
function getDispatcher() { if (!cfg.proxy) return undefined; if (!dispatcher) { const { ProxyAgent } = require('undici'); dispatcher = new ProxyAgent(cfg.proxy); } return dispatcher; }
async function get(url, accept) {
  if (!cfg.internet) { const e = new Error('Internet access is switched off (MW_INTERNET=false).'); e.offline = true; throw e; }
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), cfg.fetchTimeoutMs);
  try {
    const opt = { signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) MarketWatch/1.0', Accept: accept || '*/*' }, redirect: 'follow' };
    const d = getDispatcher(); if (d) opt.dispatcher = d;
    const r = await fetch(url, opt);
    if (!r.ok) throw new Error(`the source answered ${r.status}`);
    return await r.text();
  } catch (e) { if (e.name === 'AbortError') throw new Error(`no answer within ${Math.round(cfg.fetchTimeoutMs / 1000)} seconds`); throw new Error(e.cause && e.cause.code ? `${e.message} (${e.cause.code})` : e.message); }
  finally { clearTimeout(t); }
}
// cached(key, ttl, fn): one call to the source per ttl however many browsers ask; concurrent askers share one call; on failure the last good value is returned (stale: true)
const store = new Map();
async function cached(k, ttl, fn) {
  const hit = store.get(k), now = Date.now();
  if (hit && hit.value !== undefined && now - hit.at < ttl) return { ...hit.value, stale: false };
  if (hit && hit.pending) return hit.pending;
  const pending = (async () => {
    try { const value = await fn(); store.set(k, { value, at: Date.now() }); return { ...value, stale: false }; }
    catch (e) { const old = store.get(k); store.set(k, { value: old && old.value, at: old ? old.at : 0 }); if (old && old.value) return { ...old.value, stale: true, error: e.message }; throw e; }
  })();
  store.set(k, { value: hit && hit.value, at: hit ? hit.at : 0, pending });
  return pending;
}
module.exports = { get, cached };
