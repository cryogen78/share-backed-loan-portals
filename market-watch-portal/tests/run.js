// npm test - no database and no internet needed.
process.env.MW_DEMO = 'true'; process.env.PORT = '3199'; process.env.MW_INTERNET = 'false';
const assert = require('assert'); const http = require('http');
const news = require('../src/news'), market = require('../src/market'), data = require('../src/data');
let passed = 0; const ok = (name, fn) => Promise.resolve().then(fn).then(() => { passed++; console.log('  ok  ' + name); }, e => { console.error('FAIL  ' + name + '\n      ' + e.message); process.exitCode = 1; });

const RSS = `<?xml version="1.0"?><rss><channel><item><title>Sensex jumps 500 points &amp; Nifty tops 24,000 - Mint</title><link>https://news.example/a</link><pubDate>Fri, 20 Nov 2026 05:30:00 GMT</pubDate><source url="https://livemint.com">Mint</source></item>
<item><title><![CDATA[RBI holds rates - Economic Times]]></title><link>https://news.example/b</link><pubDate>Fri, 20 Nov 2026 07:00:00 GMT</pubDate><source url="https://et.com">Economic Times</source></item>
<item><title>RBI holds rates - Economic Times</title><link>https://news.example/b2</link><pubDate>Fri, 20 Nov 2026 06:00:00 GMT</pubDate><source url="https://et.com">Economic Times</source></item>
<item><title>Bad link</title><link>javascript:alert(1)</link></item></channel></rss>`;
const CHART = { chart: { result: [{ meta: { symbol: '^NSEI', shortName: 'NIFTY 50', currency: 'INR', regularMarketPrice: 24310.4, chartPreviousClose: 24200, regularMarketTime: 1763620000, fiftyTwoWeekHigh: 26000, fiftyTwoWeekLow: 21000 }, indicators: { quote: [{ close: [24200, null, 24250, 24310.4] }] } }] } };

// fake database for data.js: matches on the start of the statement
const D = (id, sym, co, last, extra = {}) => ({ DataId: id, Symbol: sym, ExcelName: co, ShareCo: co, LastPx: last, NetChg: null, PctChng: null, PrevClose: null, ExtraJson: null, ...extra });
const fakeQ = async text => {
  if (/FROM dbo\.ShareUploadBatch/.test(text) && /TOP 2/.test(text)) return { recordset: [{ UploadId: 9, UploadedAt: new Date('2026-11-20T10:15:00Z'), FileName: 'p9.xlsx', FileType: 'XLSX', UploadedByName: 'A', RowsValid: 3 }, { UploadId: 8, UploadedAt: new Date('2026-11-19T10:15:00Z'), FileName: 'p8.xlsx', FileType: 'XLSX', UploadedByName: 'A', RowsValid: 3 }] };
  if (/FROM dbo\.ShareCompany/.test(text)) return { recordset: [{ Symbol: 'AAA.NS', Name: 'AAA LTD', ListingStatus: 'LISTED' }, { Symbol: 'OLD.NS', Name: 'OLD CO', ListingStatus: 'DELISTED', LastPrice: 42, LastPriceAt: new Date('2026-08-01T00:00:00Z') }, { Symbol: 'MISS.NS', Name: 'MISSING CO', ListingStatus: 'LISTED', LastPrice: 10 }] };
  if (/SELECT Symbol, LastPx/.test(text)) return { recordset: [{ Symbol: 'AAA.NS', LastPx: 100 }, { Symbol: 'BBB.NS', LastPx: 50 }] };
  if (/FROM dbo\.ShareMarketData WHERE UploadId/.test(text)) return { recordset: [D(1, 'AAA.NS', 'AAA LTD', 110, { NetChg: 5, PctChng: 4.76, ExtraJson: '{"Sector":"Bank"}' }), D(2, 'AAA.NS', 'AAA LTD', 999), D(3, 'BBB.NS', 'BBB LTD', 45, { PrevClose: 50 }), D(4, 'CCC.NS', null, 20)] };
  throw new Error('unexpected query: ' + text.slice(0, 60));
};
const get = (path, port = 3199) => new Promise((res, rej) => http.get({ port, path, host: '127.0.0.1' }, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res({ status: r.statusCode, headers: r.headers, body: b })); }).on('error', rej));

(async () => {
  console.log('Market Watch tests');
  await ok('news: RSS is parsed, entities decoded, publisher stripped, duplicates and non-http links dropped, newest first', () => {
    const it = news.parseRss(RSS); assert.strictEqual(it.length, 2);
    assert.strictEqual(it[0].title, 'RBI holds rates'); assert.strictEqual(it[0].source, 'Economic Times'); assert.strictEqual(it[1].title, 'Sensex jumps 500 points & Nifty tops 24,000');
  });
  await ok('news: company query drops Ltd/Limited and quotes', () => assert.strictEqual(news.companyQuery('TATA MOTORS LTD'), '"TATA MOTORS" share'));
  await ok('market: Yahoo chart answer is parsed', () => {
    const q = market.parseChart(CHART); assert.strictEqual(q.price, 24310.4); assert.ok(Math.abs(q.change - 110.4) < 1e-6); assert.deepStrictEqual(q.spark, [24200, 24250, 24310.4]);
    assert.throws(() => market.parseChart({ chart: { result: null, error: { description: 'Not Found' } } }), /Not Found/);
  });
  await ok('market: only safe symbols are accepted', () => { assert.ok(market.validSymbol('HDFCBANK.NS')); assert.ok(market.validSymbol('^NSEI')); assert.ok(market.validSymbol('INR=X')); assert.ok(!market.validSymbol('a/b')); assert.ok(!market.validSymbol('x?y=1&z')); });
  await ok('data: shares merge (latest upload, previous upload, master list, dedupe, computed change)', async () => {
    const s = await data.shares(fakeQ); assert.strictEqual(s.upload.UploadId, 9); assert.strictEqual(s.prevUpload.UploadId, 8);
    const by = Object.fromEntries(s.rows.map(r => [r.symbol, r]));
    assert.strictEqual(by['AAA.NS'].last, 110, 'first row of a duplicated symbol wins'); assert.strictEqual(by['AAA.NS'].sincePrev, 10); assert.ok(Math.abs(by['AAA.NS'].sincePrevPct - 10) < 1e-9); assert.strictEqual(by['AAA.NS'].extra.Sector, 'Bank');
    assert.strictEqual(by['BBB.NS'].netChg, -5, 'change worked out from previous close'); assert.ok(Math.abs(by['BBB.NS'].pctChng + 10) < 1e-9);
    assert.strictEqual(by['CCC.NS'].name, 'CCC.NS'); assert.strictEqual(by['OLD.NS'], undefined);   /* delisted shares are hidden from the list */ assert.strictEqual(by['MISS.NS'].status, 'NOT IN FILE');
    assert.deepStrictEqual([s.summary.advances, s.summary.declines, s.summary.unchanged, s.summary.delisted, s.summary.notInFile], [1, 1, 1, 0, 1]);
  });
  await ok('data: ISIN comes from the upload row, else the company master, else the Excel feed table; every row carries the upload date and time', async () => {
    const q = async (text, inp) => {
      if (/FROM dbo\.ShareExcelFeed/.test(text)) return { recordset: [{ Symbol: 'BBB.NS', Name: 'BBB LTD', Isin: 'INE111B01011' }] };
      return fakeQ(text, inp);
    };
    const s = await data.shares(q), by = Object.fromEntries(s.rows.map(r => [r.symbol, r]));
    assert.strictEqual(by['BBB.NS'].isin, 'INE111B01011', 'ISIN found through the feed table');
    assert.ok(s.rows.filter(r => r.status === 'LISTED').every(r => r.uploadedAt === '2026-11-20T10:15:00.000Z'), 'upload date and time on every listed row');
    const b = await data.bse(async text => ({ recordset: /ShareMarketData/.test(text) ? [{ SheetName: 'BSE', RowKind: 'DISPLAY', Symbol: 'AAA.BS', ExcelName: 'AAA LTD', Isin: null, LastPx: 10, QuoteTime: '09:36:12' }] : /ShareExcelFeed/.test(text) ? [{ Symbol: 'AAA.BS', Name: 'AAA LTD', Isin: 'INE222A01012' }] : [{ UploadId: 9, UploadedAt: new Date('2026-11-20T10:15:00Z'), FileName: 'p9.xlsx', FileType: 'XLSX', UploadedByName: 'A', RowsValid: 3 }] }));
    assert.strictEqual(b.rows[0].isin, 'INE222A01012'); assert.strictEqual(b.rows[0].uploadedAt, '2026-11-20T10:15:00.000Z'); assert.strictEqual(b.rows[0].quoteTime, '09:36:12');
  });
  await ok('data: no upload yet gives an empty list, not an error', async () => { const s = await data.shares(async () => ({ recordset: [] })); assert.strictEqual(s.rows.length, 0); assert.strictEqual(s.upload, null); });

  const { start } = require('../src/server'); const server = start(); await new Promise(r => setTimeout(r, 300));
  await ok('http: meta, shares, share detail, market, news (demo)', async () => {
    const m = JSON.parse((await get('/api/meta')).body); assert.ok(m.upload && m.bank === 'Sample Co-operative Bank'); assert.strictEqual(m.links.securityPort, 3080);
    const s = JSON.parse((await get('/api/shares')).body); assert.ok(s.rows.length > 30);
    const sym = s.rows.find(r => r.status === 'LISTED').symbol; const d = JSON.parse((await get('/api/share?symbol=' + encodeURIComponent(sym))).body); assert.ok(d.share && d.history.length > 5);
    assert.strictEqual((await get('/api/share?symbol=NOPE')).status, 404);
    assert.ok(JSON.parse((await get('/api/market')).body).items.length > 5); assert.ok(JSON.parse((await get('/api/news?topic=t0')).body).items.length > 3);
    assert.strictEqual((await get('/api/nothing')).status, 404);
  });
  await ok('http: pages are served with a content-security policy and nothing can be written', async () => {
    const h = await get('/'); assert.strictEqual(h.status, 200); assert.ok(/default-src 'self'/.test(h.headers['content-security-policy']));
    const r = await new Promise(res => { const q = http.request({ port: 3199, path: '/api/shares', method: 'POST', host: '127.0.0.1' }, x => res(x.statusCode)); q.end('{}'); }); assert.ok(r === 404 || r === 405);
  });
  await ok('real time: a new upload is pushed to an open page by itself', async () => {
    const got = new Promise((res, rej) => { const t = setTimeout(() => rej(new Error('no change event within 3 s')), 3000); http.get({ port: 3199, path: '/api/stream', host: '127.0.0.1' }, r => { let b = ''; r.on('data', c => { b += c; if (/event: change/.test(b)) { clearTimeout(t); r.destroy(); res(b); } }); }); });
    await new Promise(r => setTimeout(r, 300)); const before = JSON.parse((await get('/api/meta')).body).upload.UploadId;
    await new Promise(r => { const q = http.request({ port: 3199, path: '/api/demo/upload', method: 'POST', host: '127.0.0.1' }, x => { x.resume(); x.on('end', r); }); q.end(); });
    await got; const after = JSON.parse((await get('/api/meta')).body).upload.UploadId; assert.strictEqual(after, before + 1);
  });
  server.close(); console.log(`\n${passed} passed${process.exitCode ? ' - SOME FAILED' : ''}`); setTimeout(() => process.exit(process.exitCode || 0), 100);
})();
