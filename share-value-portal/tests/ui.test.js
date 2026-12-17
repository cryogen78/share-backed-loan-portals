// Optional browser-simulation test (needs:  npm i -D jsdom). Runs the real front-end code against the real server with the stand-in database
// and clicks through every tab, checking that nothing breaks and the key figures are on screen.
let JSDOM; try { ({ JSDOM } = require('jsdom')); } catch (e) { try { ({ JSDOM } = require('/tmp/jt/node_modules/jsdom')); } catch (e2) { console.log('jsdom not installed - skipping the UI test'); process.exit(0); } }
const fs = require('fs'), path = require('path'), assert = require('assert');
const { app } = require('./http.test.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port; let cookie = '';
  const lr = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ userCode: 'EMP0001', password: 'Secret123' }) }); cookie = lr.headers.get('set-cookie').split(';')[0];
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8'), js = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const dom = new JSDOM(html.replace(/<script[^>]*><\/script>/, ''), { url: base + '/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, errors = [];
  w.fetch = (u, o = {}) => fetch(new URL(u, base), { ...o, headers: { ...(o.headers || {}), cookie, origin: base } });
  w.confirm = () => true; w.prompt = () => 'a proper reason'; w.EventSource = undefined; w.HTMLElement.prototype.scrollIntoView = () => {};
  w.addEventListener('error', e => errors.push(e.message)); w.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  w.eval(js); await sleep(500);
  const text = () => w.document.body.textContent, $$ = s => [...w.document.querySelectorAll(s)];
  assert.ok(/SAMPLE CO-OPERATIVE BANK/.test(text()), 'bank name in the sidebar');
  assert.ok(/Latest share prices/.test(text()) && /02-11-2026 14:30:05/.test(text()), 'latest upload date and time shown to every user');
  const nav = name => { const b = $$('.nav button').find(x => x.textContent === name); assert.ok(b, 'tab ' + name); b.click(); };
  const noErr = where => { assert.strictEqual($$('.msg.err:not(.hidden)').length, 0, where + ': ' + $$('.msg.err:not(.hidden)').map(x => x.textContent).join('|')); assert.deepStrictEqual(errors, [], where + ' js errors'); };

  // 1) account search: both bases, delisted line, cover %
  const [br, pr, ac] = $$('.search input.in').slice(1); br.value = '2'; pr.value = '028'; ac.value = '1';
  $$('.search button').find(b => b.textContent === 'View').click(); await sleep(400); noErr('account');
  for (const s of ['TEST CUSTOMER', 'Margin – on Sanction', 'Margin – on Outstanding', 'Delisted (last value, not counted)', 'OLD CO LTD', '189.12%', 'Entry history']) assert.ok(text().includes(s), 'account view shows: ' + s);
  // 2) all accounts: consolidated
  nav('All Accounts'); await sleep(400); noErr('all'); for (const s of ['Total share market value – SharMktVal (all listed shares)', 'Overall LTV / Margin – on Sanction', 'Delisted (last value, not counted)', 'TEST CUSTOMER']) assert.ok(text().includes(s), 'all accounts shows: ' + s);
  // 3) history: live row + snapshot + restore
  nav('Account History'); await sleep(100); const h = $$('.search input.in').slice(1); h[0].value = '2'; h[1].value = '028'; h[2].value = '1'; $$('.search button').find(b => b.textContent === 'Show history').click(); await sleep(400); noErr('history');
  assert.ok(text().includes('NOW') && text().includes('#9') && text().includes('Restore'), 'history shows the live row, the upload and Restore');
  $$('tr.click').find(r => r.textContent.includes('#9')).click(); await sleep(50); assert.ok(text().includes('Price Used'), 'a history row opens its details');
  $$('button').find(b => b.textContent === 'Restore').click(); await sleep(400); noErr('restore'); assert.ok(/Restored as a new pending entry/.test(text()), 'restore message');
  // 4) market data: dropdown with date and time beside each file
  nav('Market Data'); await sleep(500); noErr('market'); const opts = $$('select option').map(o => o.textContent); assert.ok(opts.some(o => /a\.xlsx — 02-11-2026 14:30:05 \(#9/.test(o)), 'file dropdown: ' + opts.join(' | ')); assert.ok($$('select optgroup').length >= 1, 'grouped by date'); assert.ok(opts.some(o => /DELETED/.test(o)), 'deleted files stay in the list'); assert.ok(text().includes('ADANENTE.NS'));
  // 5) delisted shares: decision
  nav('Delisted Shares'); await sleep(400); noErr('delisted'); assert.ok(text().includes('OLD CO LTD') && text().includes('Save decision'));
  // 6) uploads: log, archive (deleted + original file), delete with reason
  nav('Uploads & Archive'); await sleep(200); noErr('uploads'); assert.ok(/once a day/i.test(text()), 'once-a-day notice');
  $$('.subtabs button').find(b => /Upload log/.test(b.textContent)).click(); await sleep(400); noErr('log'); assert.ok(text().includes('DELETED') && text().includes('ACTIVE'), 'log shows active and deleted'); assert.ok($$('tr.gone').length === 1, 'deleted upload struck through');
  $$('button').find(b => b.textContent === 'Delete').click(); await sleep(500); noErr('delete'); assert.ok(/deleted and archived/.test(text()), 'delete message');
  $$('.subtabs button').find(b => /Archive/.test(b.textContent)).click(); await sleep(400); noErr('archive'); assert.ok($$('a').some(a => /Download original/.test(a.textContent)), 'original file download in the archive');
  // 7) database map
  nav('Database'); await sleep(400); noErr('database'); assert.ok(text().includes('LoanShareDB') && text().includes('ShareUploadFile') && text().includes('SELECT UploadId'), 'database tab');
  assert.ok(text().includes('Data editor') && text().includes('Change log') && text().includes('typing mistake'), 'data editor and the change log are on the Database tab');
  // load rows in the editor, change a unit count with a reason, delete with a reason: both end in the change log
  const filters = $$('.panel input.in').filter(i => i.placeholder === 'Br Code'); filters[0].value = '2';
  $$('button').find(b => b.textContent === 'Load rows').click(); await sleep(400); noErr('editor rows'); assert.ok(text().includes('ADANI ENTERPRISES LTD'), 'rows loaded');
  $$('button').find(b => b.textContent === 'Change').click(); await sleep(50);
  const unitIn = $$('.panel .grid input.in').find(i => i.value === '10'); unitIn.value = '20'; const why = $$('input.in').find(i => /Reason for the change/.test(i.placeholder)); why.value = 'typing mistake in units';
  $$('button').find(b => b.textContent === 'Save change').click(); await sleep(500); noErr('editor change'); assert.ok(/Row changed and recorded in the change log/.test(text()), 'change message');
  $$('button').find(b => b.textContent === 'Delete' && b.closest('tr') && b.closest('tr').textContent.includes('ADANI')).click(); await sleep(500); noErr('editor delete'); assert.ok(/Row deleted and recorded in the change log/.test(text()), 'delete message');
  srv.close(); console.log('UI flow OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
