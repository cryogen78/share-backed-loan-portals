// LTV & Margin Summary + the Last / P Close price switch (11-12-2026): real Express app and routes, SQL Server replaced by the stand-in of http.test.js.
// In that stand-in the Last price of ADANI is 2695 and its P Close is 2600 (10 units held; the delisted OLD CO is never counted).
process.env.SESSION_CACHE_MS = '0';
const assert = require('assert'), { app } = require('./http.test.js');
(async () => {
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port; let cookie = '';
  const call = async (p, o = {}) => { const r = await fetch(base + p, { ...o, headers: { cookie, origin: base, ...(o.headers || {}) } }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return r; };
  let r = await call('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userCode: 'EMP0001', password: 'Secret123' }) }); assert.strictEqual(r.status, 200);
  r = await call('/api/meta'); const meta = await r.json(); assert.deepStrictEqual(meta.priceBases.map(b => b.key), ['LAST', 'PCLOSE']);

  // account view follows the chosen column
  let d = await (await call('/api/account?br=2&prd=028&ac=1')).json(); assert.strictEqual(d.eval.shareValue, 26950); assert.strictEqual(d.priceBasis, 'LAST');
  d = await (await call('/api/account?br=2&prd=028&ac=1&px=PCLOSE')).json(); assert.strictEqual(d.eval.shareValue, 26000); assert.strictEqual(d.priceBasis, 'PCLOSE');
  // anything but PCLOSE means the Last column
  d = await (await call('/api/account?br=2&prd=028&ac=1&px=junk')).json(); assert.strictEqual(d.eval.shareValue, 26950);

  // individual LTV summary
  r = await call('/api/ltv/account?br=2&prd=028&ac=1&px=PCLOSE'); d = await r.json(); assert.strictEqual(r.status, 200, JSON.stringify(d));
  assert.deepStrictEqual([d.row.BrCode, d.row.PrdCd, d.row.AcNoShort], [2, '028', '00001']);
  assert.strictEqual(d.row.SancAmt, 14250); assert.strictEqual(d.row.Outstanding, 12000); assert.strictEqual(d.row.ShareValue, 26000);
  assert.strictEqual(d.row.LtvSancPct, +(14250 / 26000 * 100).toFixed(4)); assert.strictEqual(d.row.MarginSancPct, +(100 - 14250 / 26000 * 100).toFixed(4));
  assert.strictEqual(d.row.LtvOsPct, +(12000 / 26000 * 100).toFixed(4)); assert.strictEqual(d.row.MarginOsPct, +(100 - 12000 / 26000 * 100).toFixed(4));
  d = await (await call('/api/ltv/account?br=2&prd=028&ac=1')).json(); assert.strictEqual(d.row.ShareValue, 26950);
  r = await call('/api/ltv/account?br=2&prd=02&ac=1'); assert.strictEqual(r.status, 400);

  // complete report: one row per account, totals, both columns
  d = await (await call('/api/ltv/all?px=PCLOSE')).json(); assert.strictEqual(d.rows.length, 1); assert.strictEqual(d.rows[0].ShareValue, 26000); assert.strictEqual(d.totals.accounts, 1); assert.strictEqual(d.totals.ShareValue, 26000);
  assert.deepStrictEqual(Object.keys(d.rows[0]).sort(), ['AcNo', 'AcNoShort', 'BrCode', 'LtvOsPct', 'LtvSancPct', 'MarginOsPct', 'MarginSancPct', 'Outstanding', 'OsDate', 'PrdCd', 'SancAmt', 'ShareValue'].sort());
  d = await (await call('/api/ltv/all')).json(); assert.strictEqual(d.rows[0].ShareValue, 26950);

  // downloads: Excel and PDF, individual and complete, both columns
  for (const [path, name] of [['/api/ltv/account/report?br=2&prd=028&ac=1', 'LTV_Margin_Br2_Prd028_Ac00001'], ['/api/ltv/all/report', 'LTV_Margin_All_Accounts']])
    for (const f of ['xlsx', 'pdf']) for (const px of ['LAST', 'PCLOSE']) {
      r = await call(`${path}&format=${f}&px=${px}`.replace('report&', 'report?').replace('/all/report?format', '/all/report?format')); const b = Buffer.from(await r.arrayBuffer());
      assert.strictEqual(r.status, 200, `${path} ${f} ${px}`); assert.ok(b.length > 1000); assert.ok((r.headers.get('content-disposition') || '').includes(name + (px === 'PCLOSE' ? '_PClose' : '_Last')), r.headers.get('content-disposition'));
      assert.strictEqual(b.subarray(0, 4).toString(), f === 'pdf' ? '%PDF' : 'PK\u0003\u0004');
    }
  // the existing reports follow the column too
  r = await call('/api/accounts/report?format=xlsx&px=PCLOSE'); assert.strictEqual(r.status, 200); assert.ok((r.headers.get('content-disposition') || '').includes('_PClose'));
  r = await call('/api/account/report?br=2&prd=028&ac=1&format=pdf&px=PCLOSE'); assert.strictEqual(r.status, 200); assert.ok((r.headers.get('content-disposition') || '').includes('_PClose'));
  d = await (await call('/api/accounts?px=PCLOSE')).json(); assert.strictEqual(d.accounts[0].shareValue, 26000); assert.strictEqual(d.priceBasis, 'PCLOSE');
  d = await (await call('/api/accounts')).json(); assert.strictEqual(d.accounts[0].shareValue, 26950);
  srv.close(); console.log('LTV summary + Last / P Close switch OK');
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
