// DEMO MODE (npm run demo): sample companies, sample market tiles and sample headlines, no database and no internet needed - to look at the screens.
// POST /api/demo/upload pretends that a new price file was uploaded in the Share Value portal (so the real-time update can be seen).
const data = require('./data');
const pulse = require('./pulse');
const NAMES = ['HDFC BANK LTD', 'ICICI BANK LTD', 'STATE BANK OF INDIA', 'AXIS BANK LTD', 'KOTAK MAHINDRA BANK LTD', 'RELIANCE INDUSTRIES LTD', 'TATA CONSULTANCY SERVICES LTD', 'INFOSYS LTD', 'WIPRO LTD', 'HCL TECHNOLOGIES LTD',
  'BHARTI AIRTEL LTD', 'ITC LTD', 'HINDUSTAN UNILEVER LTD', 'LARSEN & TOUBRO LTD', 'MARUTI SUZUKI INDIA LTD', 'TATA MOTORS LTD', 'SUN PHARMACEUTICAL INDUSTRIES LTD', 'ASIAN PAINTS LTD', 'BAJAJ FINANCE LTD', 'TITAN COMPANY LTD',
  'ULTRATECH CEMENT LTD', 'NESTLE INDIA LTD', 'POWER GRID CORPORATION OF INDIA LTD', 'NTPC LTD', 'ONGC LTD', 'COAL INDIA LTD', 'TATA STEEL LTD', 'JSW STEEL LTD', 'ADANI ENTERPRISES LTD', 'GRASIM INDUSTRIES LTD',
  'BAJAJ FINSERV LTD', 'CIPLA LTD', 'DR REDDYS LABORATORIES LTD', 'EICHER MOTORS LTD', 'HERO MOTOCORP LTD', 'BRITANNIA INDUSTRIES LTD', 'APOLLO HOSPITALS ENTERPRISE LTD', 'TECH MAHINDRA LTD', 'INDUSIND BANK LTD', 'DIVIS LABORATORIES LTD'];
const SYM = n => n.replace(/ LTD| LIMITED/g, '').replace(/[^A-Z0-9]+/g, '').slice(0, 12) + '.NS';
let seq = 1, at = new Date(), rows = [], prevRows = [];
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function build(fresh) {
  rows = NAMES.map((name, i) => {
    const old = prevRows[i]; const base = old ? old.last : 100 + Math.round(rnd() * 3400);
    const pct = (rnd() - 0.48) * 4, last = Math.round(base * (1 + (fresh ? pct / 100 : 0)) * 100) / 100, prevClose = Math.round(base * 100) / 100;
    return { symbol: SYM(name), name, status: 'LISTED', last, prevClose, netChg: Math.round((last - prevClose) * 100) / 100, pctChng: prevClose ? (last - prevClose) / prevClose * 100 : 0,
      pct7d: (rnd() - 0.45) * 8, pct30d: (rnd() - 0.4) * 14, pctYr: (rnd() - 0.3) * 60, open: Math.round(prevClose * (1 + (rnd() - 0.5) / 100) * 100) / 100, high: Math.round(Math.max(last, prevClose) * 1.01 * 100) / 100, low: Math.round(Math.min(last, prevClose) * 0.99 * 100) / 100,
      volume: Math.round(rnd() * 9e6), mktCap: Math.round(rnd() * 9e5), capType: i < 15 ? 'Large Cap' : i < 30 ? 'Mid Cap' : 'Small Cap', hi52: Math.round(last * 1.25 * 100) / 100, lo52: Math.round(last * 0.7 * 100) / 100, hi52Date: '2026-09-18T00:00:00.000Z', lo52Date: '2026-02-09T00:00:00.000Z',
      delivPct: 30 + rnd() * 50, deliv1mPct: 35 + rnd() * 40, quoteTime: '15:29:58', prevUploadPx: old ? old.last : null, sincePrev: old ? Math.round((last - old.last) * 100) / 100 : null, sincePrevPct: old && old.last ? (last - old.last) / old.last * 100 : null, extra: { 'Sector': i < 6 ? 'Banking' : 'Other' } };
  });
  rows.push({ symbol: 'OLDCO.NS', name: 'OLD EXAMPLE CO LTD', status: 'DELISTED', last: 42.5, lastAt: '2026-08-04T10:00:00.000Z', delistedOn: '2026-09-01T10:00:00.000Z', netChg: null, pctChng: null, extra: {} });
  rows.sort((a, b) => a.name.localeCompare(b.name));
}
build(false); build(true);
async function shares() {
  rows.forEach((r, i) => { if (!r.isin) r.isin = 'INE' + String(100000 + i * 37).padStart(6, '0') + '010'; });   // demo ISINs
  rows.forEach(r => { r.uploadedAt = r.status === 'LISTED' ? at.toISOString() : null; r.quoteTime = r.quoteTime || (r.status === 'LISTED' ? '09:34:28' : null); });   // date and time of the (demo) upload
  const upload = { UploadId: 40 + seq, UploadedAt: at.toISOString(), FileName: 'prices-demo.xlsx', FileType: 'XLSX', UploadedByName: 'Demo User', RowsValid: NAMES.length };
  return { upload, prevUpload: seq > 1 ? { UploadId: 39 + seq } : { UploadId: 40 }, rows, summary: data.summarize(rows) };
}
async function history(symbol) {
  const r = rows.find(x => x.symbol.toUpperCase() === String(symbol).toUpperCase()); if (!r) return [];
  const out = []; let p = r.last; for (let i = 0; i < 30; i++) { out.unshift({ uploadId: 40 + seq - i, at: new Date(at.getTime() - i * 86400000).toISOString(), last: Math.round(p * 100) / 100, pctChng: (rnd() - 0.5) * 3 }); p = p * (1 + (rnd() - 0.5) / 30); }
  out[out.length - 1].last = r.last; return out;
}
function simulateUpload() { seq++; at = new Date(); prevRows = rows.filter(r => r.status === 'LISTED'); build(true); pulse.bump(['prices']); return seq; }
const spark = (b, v) => Array.from({ length: 40 }, (_, i) => Math.round((b + Math.sin(i / 5) * v + (rnd() - 0.5) * v) * 100) / 100);
const tile = (label, group, price, pct, cur = 'INR') => ({ ok: true, label, group, symbol: label, price, change: price * pct / 100, pct, prevClose: price / (1 + pct / 100), dayHigh: price * 1.004, dayLow: price * 0.994, currency: cur, time: new Date().toISOString(), spark: spark(price, price * 0.003) });
const market = async () => ({ demo: true, stale: false, source: 'Sample data (demo mode)', fetchedAt: new Date().toISOString(), items: [tile('NIFTY 50', 'Indian indices', 24310.4, 0.42), tile('SENSEX', 'Indian indices', 79820.1, 0.38), tile('BANK NIFTY', 'Indian indices', 52410.7, -0.21), tile('NIFTY IT', 'Indian indices', 41200.3, 1.1),
  tile('INDIA VIX', 'Indian indices', 13.4, -2.3), tile('USD / INR', 'Currency & commodities', 85.4, 0.05), tile('Gold (USD/oz)', 'Currency & commodities', 2640, 0.3, 'USD'), tile('Brent crude (USD)', 'Currency & commodities', 74.2, -0.8, 'USD'), tile('S&P 500', 'World', 5950, 0.2, 'USD'), tile('NASDAQ', 'World', 19100, 0.5, 'USD'), { ok: false, label: 'Nikkei 225', group: 'World', symbol: '^N225', error: 'sample: no answer' }] });
const live = async symbol => ({ demo: true, stale: false, source: 'Sample data (demo mode)', fetchedAt: new Date().toISOString(), quote: { symbol, price: (rows.find(x => x.symbol === symbol) || { last: 100 }).last * 1.002, change: 1.5, pct: 0.12, time: new Date().toISOString(), currency: 'INR', spark: spark(100, 1) } });
const HEAD = ['Sensex, Nifty open higher as banks lead gains', 'RBI keeps repo rate unchanged, flags inflation risks', 'Cooperative banks told to tighten loan-against-shares margins', 'FIIs turn net buyers after three weeks of selling', 'IT stocks rally on strong deal pipeline', 'Crude slips, rupee edges up against dollar', 'Mid-cap index hits fresh record high', 'SEBI proposes changes to delivery-based settlement'];
const news = async text => ({ demo: true, stale: false, source: 'Sample headlines (demo mode)', fetchedAt: new Date().toISOString(), query: text, items: HEAD.map((t, i) => ({ title: t, link: 'https://example.com/news/' + i, source: ['Economic Times', 'Mint', 'Business Standard', 'Moneycontrol'][i % 4], at: new Date(Date.now() - i * 5400000).toISOString() })) });
async function bse() { const mk = (sym, name, isin, last) => ({ sheet: 'BSE', uploadedAt: at.toISOString(), quoteTime: '09:36:12', symbol: sym, isin, name, last, netChg: 1.5, pctChng: 0.4, pct7d: 1, pct30d: 2, pctYr: 8, prevClose: last - 1.5, open: last, high: last + 3, low: last - 3, volume: 12000, mktCap: 1e11, capType: 'Large Cap', hi52: last * 1.2, lo52: last * 0.8, delivPct: 50 });
  return { upload: { UploadId: 40 + seq, UploadedAt: at.toISOString(), FileName: 'prices-demo.xlsx' }, indices: [], rows: rows.filter(r => r.status === 'LISTED').slice(0, 20).map(r => mk(r.symbol.replace('.NS', '.BS'), r.name, r.isin || null, r.last)) }; }
module.exports = { bse, shares, history, simulateUpload, market, live, news };
