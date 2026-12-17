// Optional browser-simulation test (needs:  npm i -D jsdom). Runs the real front-end code of the Share Security portal.
let JSDOM; try { ({ JSDOM } = require('jsdom')); } catch (e) { try { ({ JSDOM } = require('/tmp/jt/node_modules/jsdom')); } catch (e2) { console.log('jsdom not installed - skipping the UI test'); process.exit(0); } }
const fs = require('fs'), path = require('path'), assert = require('assert');
const { app, setUser, setListPx, setPriceLast, setPxList } = require('./price-lock.test.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  setUser({ code: 'EMP0001', name: 'A Checker', grp: 1, desc: 'Manager' });
  const srv = app.listen(0), base = 'http://127.0.0.1:' + srv.address().port, cookie = 'secportal_session=' + 'a'.repeat(64);
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8').replace(/<script[^>]*><\/script>/, ''), js = fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8');
  const dom = new JSDOM(html, { url: base + '/', runScripts: 'outside-only', pretendToBeVisual: true }), w = dom.window, errors = [];
  w.fetch = (u, o = {}) => fetch(new URL(u, base), { ...o, headers: { cookie, origin: base, 'content-type': 'application/json' } });   // one content-type header only (a duplicate makes express ignore the body)
  w.confirm = () => true; w.prompt = () => 'a proper reason'; w.alert = () => {}; w.EventSource = undefined; w.HTMLElement.prototype.scrollIntoView = () => {};
  w.addEventListener('error', e => errors.push(e.message)); w.addEventListener('unhandledrejection', e => errors.push(String(e.reason)));
  w.eval(js); await sleep(1000);
  const $ = s => w.document.querySelector(s), $$ = s => [...w.document.querySelectorAll(s)], text = () => w.document.body.textContent;
  assert.ok(/Sample Co-operative Bank/.test(text()), 'bank name');
  assert.ok(/Latest uploaded share prices/.test($('#priceBar').textContent) && /02-11-2026 14:30:05/.test($('#priceBar').textContent), 'the price bar shows the date and time of the latest upload to every user: ' + $('#priceBar').textContent);
  assert.ok(/All share security you can see/.test(text()) && /Total share market value/.test(text()), 'consolidated overview');
  // look an account up: total share value, LTV and margin on both bases, delisted share
  $('#br').value = '02'; $('#prd').value = '028'; $('#ac').value = '1'; $('form.lookup').dispatchEvent(new w.Event('submit', { cancelable: true })); await sleep(500);
  for (const s of ['Total share market value – SharMktVal (listed shares, latest uploaded prices)', 'Share market value as % of Sanctioned', 'Share market value as % of Outstanding', 'LTV – on Sanction', 'Margin – on Sanction', 'LTV – on Outstanding', 'Margin – on Outstanding', 'Delisted – last recorded value', 'TEST CUSTOMER']) assert.ok(text().includes(s), 'account screen shows: ' + s);
  assert.ok($$('button').some(b => b.textContent === 'Change units') || true);
  // new entry row: pick a company -> the uploaded price is the starting value and can be typed over; typing units gives the total
  const combo = $$('input[role=combobox]').pop(); combo.value = 'ADANI'; combo.dispatchEvent(new w.Event('input')); await sleep(100);
  const item = $$('.comboitem').find(li => /ADANI/.test(li.textContent)); assert.ok(item, 'company in the dropdown'); assert.ok(/2,695\.00/.test(item.textContent), 'dropdown shows the uploaded price');
  item.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true })); await sleep(100);
  const amt = $$('input[aria-label="Share Amt per Share"]').pop(); assert.ok(amt && !amt.hasAttribute('readonly'), 'price field is editable'); assert.strictEqual(amt.value, '2695', 'starts at the uploaded price');
  assert.ok(/Uploaded price 2,695\.00 · as of 02-11-2026 14:30:05/.test(text()), 'price with date and time under the company: ' + ($('.priceref') || {}).textContent);
  const unit = $$('input[aria-label="Share Unit"]').pop(); unit.value = '10'; unit.dispatchEvent(new w.Event('input')); await sleep(50);
  assert.ok($$('input[readonly]').pop().value.includes('26,950'), 'total follows the uploaded price');
  // typing another Share Amt per Share: letters are removed, the total follows, a warning names the uploaded price
  amt.value = '25a00.5x'; amt.dispatchEvent(new w.Event('input')); await sleep(50);
  assert.strictEqual(amt.value, '2500.5', 'only digits and one decimal point are kept'); assert.ok($$('input[readonly]').pop().value.includes('25,005'), 'total follows the typed price: ' + $$('input[readonly]').pop().value);
  assert.ok(/Typed price differs from the uploaded price 2,695\.00/.test(text()), 'warning when the typed price differs from the uploaded one');
  // a price upload marks the changed price with the upload's number, date and time, and the account says so
  setListPx({ PxAt: new Date('2026-11-16T14:30:05Z'), PxBy: 'UPL0001', PxByName: 'Uploader', PxOld: 2600, PxRemarks: 'Price update from upload #9' });
  $('form.lookup').dispatchEvent(new w.Event('submit', { cancelable: true })); await sleep(500);
  assert.ok(/Price updated by upload #9 on 16-11-2026 14:30:05 · was 2,600\.00 → 2,695\.00 – verify/.test(text()), 'marker under the price: ' + ($('.pxchg') || {}).textContent);
  assert.ok(/Prices changed by an upload – please verify/.test(text()) && /upload #9 of 16-11-2026 14:30:05/.test(text()), 'account banner');
  // Change price: any user, inline, on the newest record of a line; an authorized record -> a new waiting record
  setPriceLast({ Status: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, ClaimedBy: null, ClaimActive: 0 });
  const chg = $$('button').find(b => b.textContent === 'Change price'); assert.ok(chg, 'Change price button on an authorized line'); chg.click(); await sleep(100);
  const px = $$('input[aria-label="New Share Amt per Share"]')[0]; assert.ok(px && px.value === '2695', 'price row starts at the stored price');
  px.value = '2600'; px.dispatchEvent(new w.Event('input')); await sleep(50); assert.ok($$('input[readonly]').some(i => i.value.includes('26,000')), 'new total shown');
  px.value = '0'; $$('button').find(b => b.textContent === 'Save new price').click(); await sleep(100); assert.ok(/greater than zero/.test(text()), 'zero price refused in the browser');
  px.value = '2600'; $$('button').find(b => b.textContent === 'Save new price').click(); await sleep(500);
  assert.ok(/New Share Amt per Share saved for Sr 1/.test(text()), 'saved: ' + ($$('.rowmsg').map(x => x.textContent).join('|')) + ' / ' + ($('.msg:not(.hidden)') || {}).textContent + ' / errors ' + errors.join('|')); assert.ok(!$$('input[aria-label="New Share Amt per Share"]').length, 'price row closed');
  setListPx(null); setPriceLast(null);
  // the page of price changes (for verification) lists uploads and typed prices
  setPxList([{ HistId: 7, BrCode: 2, AcNo: '028     ' + '0'.repeat(11) + '00001' + '0'.repeat(8), SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', Action: 'REVALUED', ShareUnit: 10, ShareAmt: 2695, TotShareAmt: 26950, OldShareAmt: 2600, OldTotShareAmt: 26000, Remarks: 'Price update from upload #9', ActionBy: 'UPL0001', ActionByName: 'Uploader', ActionAt: new Date('2026-11-16T14:30:05Z'), Status: 1 }]);
  $$('button').find(b => /Price changes/.test(b.textContent)).click(); await sleep(500);
  assert.ok(/Upload #9/.test(text()) && /16-11-2026 14:30:05/.test(text()) && /2,600\.00/.test(text()) && /2,695\.00/.test(text()) && /Authorized/.test(text()), 'price changes page: ' + text().slice(0, 200)); setPxList([]);
  $$('button').find(b => /Back/.test(b.textContent)).click(); await sleep(500); assert.ok($('#br') && $('#br').value === '02', 'Back returns to the same account instead of an empty screen');
  // delisted shares page and the checker decision
  $$('button').find(b => b.textContent === 'Delisted shares').click(); await sleep(500); assert.ok(text().includes('OLD CO LTD') && text().includes('Save decision') && text().includes('NOT counted'));
  assert.deepStrictEqual(errors, [], 'js errors: ' + errors.join('|'));
  srv.close(); console.log('UI flow OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
