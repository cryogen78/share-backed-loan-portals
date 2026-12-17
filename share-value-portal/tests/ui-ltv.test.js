// Browser-simulation test of the 11-12-2026 changes (needs jsdom): the Last / P Close switch at the top of the report pages and the LTV & Margin Summary tab.
let JSDOM; try { ({ JSDOM } = require('jsdom')); } catch (e) { console.log('jsdom not installed - skipping the UI test'); process.exit(0); }
process.env.SESSION_CACHE_MS = '0';
const fs = require('fs'), path = require('path'), assert = require('assert');
const { app } = require('./http.test.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port;
  const lr = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ userCode: 'EMP0001', password: 'Secret123' }) }); const cookie = lr.headers.get('set-cookie').split(';')[0];
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), js = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/g, ''), { url: base + '/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, errors = [], urls = [];
  w.fetch = (u, o = {}) => { urls.push(String(u)); return fetch(new URL(u, base), { ...o, headers: { ...(o.headers || {}), cookie, origin: base } }); };
  w.confirm = () => true; w.EventSource = undefined; w.HTMLElement.prototype.scrollIntoView = () => {};
  w.addEventListener('error', e => errors.push(e.message)); w.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  w.eval(js); await sleep(500);
  const text = () => w.document.body.textContent, $$ = s => [...w.document.querySelectorAll(s)];
  const nav = name => { const b = $$('.nav button').find(x => x.textContent === name); assert.ok(b, 'tab ' + name); b.click(); };
  // the switch is at the top of the Account Search page and starts on Last
  assert.strictEqual($$('.pxbar').length, 1); assert.ok($$('.pxbar button.on')[0].textContent === 'Last');
  const [br, pr, ac] = $$('.search input.in').slice(1); br.value = '2'; pr.value = '028'; ac.value = '1';
  $$('.search button').find(b => b.textContent === 'View').click(); await sleep(400);
  assert.ok(/26,950\.00/.test(text()), 'share value with the Last column');
  // one click on P Close / Previous Close: the same page is worked out again, no new search needed
  $$('.pxbar button').find(b => /P Close/.test(b.textContent)).click(); await sleep(500);
  assert.ok(/26,000\.00/.test(text()) && !/26,950\.00/.test(text()), 'share value with the P Close column');
  assert.ok(urls.some(u => /\/api\/account\?.*px=PCLOSE/.test(u)), 'the request carries px=PCLOSE');
  const dl = $$('.dl .menu a').map(a => a.getAttribute('href')); assert.ok(dl.every(h => /px=PCLOSE/.test(h)), 'downloads follow the column: ' + dl.join(' '));
  // the choice stays when another tab is opened
  nav('All Accounts'); await sleep(500); assert.ok($$('.pxbar button.on')[0].textContent.startsWith('P Close')); assert.ok(urls.some(u => /\/api\/accounts\?.*px=PCLOSE/.test(u)));
  // LTV & Margin Summary: individual account
  nav('LTV & Margin Summary'); await sleep(300); assert.strictEqual($$('.pxbar').length, 1);
  const [b2, p2, a2] = $$('.search input.in').slice(1); b2.value = '2'; p2.value = '028'; a2.value = '1';
  $$('.search button').find(b => b.textContent === 'Show').click(); await sleep(500);
  const heads = $$('th').map(t => t.textContent); ['Br Code', 'Prd Cd', 'Ac No', 'Sanctioned Amount', 'Total Share Market Value', 'LTV % on Sanction', 'Margin % on Sanction', 'LTV % on Outstanding', 'Margin % on Outstanding'].forEach(h => assert.ok(heads.includes(h), 'column ' + h));
  assert.ok(/26,000\.00/.test(text()) && /14,250\.00/.test(text()) && /12,000\.00/.test(text()), 'figures of the account');
  const dl2 = $$('.dl .menu a').map(a => a.getAttribute('href')); assert.ok(dl2.some(h => /\/api\/ltv\/account\/report\?.*format=pdf/.test(h)) && dl2.some(h => /format=xlsx/.test(h)));
  // complete report
  $$('.subtabs button').find(b => /Complete report/.test(b.textContent)).click(); await sleep(500);
  assert.ok(/TOTAL/.test(text()) && /1 accounts/.test(text())); assert.ok($$('.dl .menu a').some(a => /\/api\/ltv\/all\/report/.test(a.getAttribute('href'))));
  // back to Last
  $$('.pxbar button').find(b => b.textContent === 'Last').click(); await sleep(500); assert.ok(/26,950\.00/.test(text()));
  assert.deepStrictEqual(errors, [], 'no js errors');
  srv.close(); console.log('UI: price switch + LTV tab OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
