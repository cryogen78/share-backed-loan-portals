// One place for every setting (all from .env).
require('dotenv').config();
const env = process.env;
const flag = (v, d) => String(v ?? d).trim().toLowerCase() === 'true';
const int = (v, d, min, max) => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// "Label=value,Label=value" -> [{label, value}]   (a value may itself contain '=' e.g. a Yahoo symbol such as INR=X, so split on the FIRST '=' only)
const pairs = (v, fallback) => {
  const t = String(v || '').trim(); if (!t) return fallback;
  const out = t.split(',').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('='); return i > 0 ? { label: s.slice(0, i).trim(), value: s.slice(i + 1).trim() } : null; }).filter(x => x && x.label && x.value);
  return out.length ? out : fallback;
};
const INDICES = [
  { label: 'NIFTY 50', value: '^NSEI', group: 'Indian indices' }, { label: 'SENSEX', value: '^BSESN', group: 'Indian indices' },
  { label: 'BANK NIFTY', value: '^NSEBANK', group: 'Indian indices' }, { label: 'NIFTY IT', value: '^CNXIT', group: 'Indian indices' },
  { label: 'INDIA VIX', value: '^INDIAVIX', group: 'Indian indices' },
  { label: 'USD / INR', value: 'INR=X', group: 'Currency & commodities' }, { label: 'Gold (USD/oz)', value: 'GC=F', group: 'Currency & commodities' },
  { label: 'Brent crude (USD)', value: 'BZ=F', group: 'Currency & commodities' },
  { label: 'S&P 500', value: '^GSPC', group: 'World' }, { label: 'NASDAQ', value: '^IXIC', group: 'World' }, { label: 'Nikkei 225', value: '^N225', group: 'World' }
];
const TOPICS = [
  { label: 'Markets', value: 'Sensex OR Nifty OR "stock market" India' },
  { label: 'Banking & RBI', value: 'RBI OR "cooperative bank" OR "banking sector" India' },
  { label: 'Economy', value: 'India economy OR inflation OR "interest rate" OR GDP' }
];
const customIdx = pairs(env.MW_INDICES, null);
module.exports = {
  production: String(env.NODE_ENV || '').toLowerCase() === 'production',
  port: int(env.PORT, 3100, 1, 65535),                 // share-security-portal 3080, share-value-portal 3090
  host: env.HOST || '0.0.0.0',
  demo: flag(env.MW_DEMO, 'false') || process.argv.includes('--demo'),
  bank: 'Sample Co-operative Bank',
  pulseMs: int(env.PULSE_MS, 2000, 1000, 60000),
  linkSecurityPort: int(env.LINK_SECURITY_PORT, 3080, 0, 65535),
  linkValuePort: int(env.LINK_VALUE_PORT, 3090, 0, 65535),
  linkHttps: String(env.LINK_HTTPS || 'false').toLowerCase() === 'true',   // true = the buttons to the other two portals open https://host:port
  internet: flag(env.MW_INTERNET, 'true'),
  proxy: String(env.MW_PROXY || '').trim(),
  fetchTimeoutMs: int(env.MW_FETCH_TIMEOUT_MS, 8000, 2000, 30000),
  marketTtlMs: int(env.MW_MARKET_TTL_S, 60, 15, 3600) * 1000,
  newsTtlMs: int(env.MW_NEWS_TTL_S, 300, 60, 3600) * 1000,
  indices: customIdx ? customIdx.map(x => ({ ...x, group: 'Market' })) : INDICES,
  topics: pairs(env.MW_NEWS_TOPICS, TOPICS).map((t, i) => ({ key: 't' + i, label: t.label, query: t.value })),
  rateLimitPerMin: int(env.RATE_LIMIT_PER_MIN, 240, 30, 6000),
  poolMax: int(env.DB_POOL_MAX, 6, 2, 50)
};
