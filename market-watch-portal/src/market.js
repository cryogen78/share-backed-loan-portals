// MARKET SECTION - quotes from Yahoo Finance's public chart service (delayed, no key). One request per symbol, all in parallel, cached.
const cfg = require('./config');
const { get, cached } = require('./net');
const SOURCE = 'Yahoo Finance (delayed)';
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const thin = (a, max) => { if (a.length <= max) return a; const out = []; for (let i = 0; i < max; i++) out.push(a[Math.round(i * (a.length - 1) / (max - 1))]); return out; };
function parseChart(json) {
  const r = json && json.chart && json.chart.result && json.chart.result[0];
  if (!r || !r.meta) { const d = json && json.chart && json.chart.error && json.chart.error.description; throw new Error(d || 'no data for this symbol'); }
  const m = r.meta, q0 = r.indicators && r.indicators.quote && r.indicators.quote[0];
  const closes = ((q0 && q0.close) || []).filter(v => typeof v === 'number');
  const price = num(m.regularMarketPrice), prev = num(m.chartPreviousClose) != null ? num(m.chartPreviousClose) : num(m.previousClose);
  if (price == null) throw new Error('no price in the answer');
  return { symbol: m.symbol, name: m.shortName || m.longName || null, currency: m.currency || null, price, prevClose: prev, change: prev ? price - prev : null, pct: prev ? (price - prev) / prev * 100 : null,
    dayHigh: num(m.regularMarketDayHigh), dayLow: num(m.regularMarketDayLow), hi52: num(m.fiftyTwoWeekHigh), lo52: num(m.fiftyTwoWeekLow), volume: num(m.regularMarketVolume),
    time: m.regularMarketTime ? new Date(m.regularMarketTime * 1000).toISOString() : null, exchange: m.fullExchangeName || m.exchangeName || null, spark: thin(closes, 40) };
}
const url = sym => `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=5m`;
async function quote(sym) { return parseChart(JSON.parse(await get(url(sym), 'application/json'))); }
const validSymbol = s => /^[A-Za-z0-9.^=&_-]{1,30}$/.test(String(s || ''));

// all tiles of the Market tab
async function overview() {
  return cached('market:all', cfg.marketTtlMs, async () => {
    const res = await Promise.allSettled(cfg.indices.map(i => quote(i.value)));
    const items = cfg.indices.map((i, k) => res[k].status === 'fulfilled' ? { ...res[k].value, label: i.label, group: i.group, ok: true } : { label: i.label, group: i.group, symbol: i.value, ok: false, error: res[k].reason.message });
    if (!items.some(x => x.ok)) throw new Error(items[0].error || 'no quote could be read');
    return { items, source: SOURCE, fetchedAt: new Date().toISOString() };
  });
}
// one share, for the detail panel
async function live(sym) {
  if (!validSymbol(sym)) { const e = new Error('Invalid symbol.'); e.status = 400; throw e; }
  return cached('quote:' + sym.toUpperCase(), cfg.marketTtlMs, async () => ({ quote: await quote(sym), source: SOURCE, fetchedAt: new Date().toISOString() }));
}
module.exports = { overview, live, parseChart, validSymbol, SOURCE };
