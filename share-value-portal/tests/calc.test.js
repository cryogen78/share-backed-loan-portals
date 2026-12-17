const assert = require('assert');
const { evaluateAccount, evaluateAll, consolidate } = require('../src/calc');
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok -', name); };

t('exactly 50% margin is OK (not below the limit)', () => {
  const r = evaluateAccount([{ SrNo: 1, ShareCo: 'A', ShareUnit: 10, ShareAmt: 2850, TotShareAmt: 28500, Price: 2850 }], 14250);
  assert.strictEqual(r.ltvPct, 50); assert.strictEqual(r.marginPct, 50); assert.strictEqual(r.status, 'OK');
});
t("the sample row in the Excel (ADANI ENT, 10 units, price 2695, loan 14250)", () => {
  const r = evaluateAccount([{ SrNo: 1, ShareCo: 'ADANI ENTERPRISES LTD', ShareUnit: 10, ShareAmt: 2850, TotShareAmt: 28500, Price: 2695 }], 14250);
  assert.strictEqual(r.shareValue, 26950); assert.strictEqual(r.ltvPct, 52.8757); assert.strictEqual(r.marginPct, 47.1243);
  assert.strictEqual(r.status, 'ACTION'); assert.strictEqual(r.shortfall, 1550); assert.strictEqual(r.repay, 775);
  assert.ok(/Rs 1,550\.00/.test(r.actionText) && /47\.12%/.test(r.actionText));
});
t('after adding the shortfall the margin is back at 50%', () => {
  const r = evaluateAccount([{ ShareUnit: 10, ShareAmt: 2850, TotShareAmt: 28500, Price: 2695 + 155 }], 14250); // 28500
  assert.strictEqual(r.status, 'OK');
});
t('pro-rata line margins: only the line that fell is flagged, account is still evaluated as a whole', () => {
  const r = evaluateAccount([
    { SrNo: 1, ShareCo: 'A', ShareUnit: 100, ShareAmt: 10, TotShareAmt: 1000, Price: 6 },   // fell 40%
    { SrNo: 2, ShareCo: 'B', ShareUnit: 100, ShareAmt: 10, TotShareAmt: 1000, Price: 10 }], 1000);
  assert.strictEqual(r.lines[0].AllocSanc, 500); assert.strictEqual(r.lines[0].LineStatus, 'ACTION'); assert.strictEqual(r.lines[1].LineStatus, 'OK');
  assert.strictEqual(r.shareValue, 1600); assert.strictEqual(r.marginPct, 37.5); assert.strictEqual(r.status, 'ACTION');
  assert.strictEqual(+(r.lines[0].AllocSanc + r.lines[1].AllocSanc).toFixed(4), 1000);
});
t('a line with no price is not counted and is reported', () => {
  const r = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 20 }, { ShareUnit: 5, TotShareAmt: 100, Price: null }], 50);
  assert.strictEqual(r.shareValue, 200); assert.strictEqual(r.linesPriced, 1); assert.strictEqual(r.lines[1].LineStatus, 'NOPRICE'); assert.ok(/no market price/.test(r.actionText));
});
t('no prices at all / no sanction / no lines', () => {
  assert.strictEqual(evaluateAccount([{ ShareUnit: 1, Price: null }], 10).status, 'NOPRICE');
  assert.strictEqual(evaluateAccount([{ ShareUnit: 1, Price: 5 }], null).status, 'NOSANCTION');
  assert.strictEqual(evaluateAccount([{ ShareUnit: 1, Price: 5 }], 0).status, 'NOSANCTION');
  assert.strictEqual(evaluateAccount([], 10).status, 'NOPRICE');
});
t('zero share value against a loan is an action case, no divide-by-zero', () => {
  const r = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 0 }], 1000);
  assert.strictEqual(r.status, 'ACTION'); assert.strictEqual(r.marginPct, null);
});
t('floating point noise cannot flip the 50% boundary', () => {
  const r = evaluateAccount([{ ShareUnit: 3, TotShareAmt: 1, Price: 0.1 * 3 }], 0.5); // V = 0.9 -> margin 44.44
  assert.strictEqual(r.status, 'ACTION');
  const r2 = evaluateAccount([{ ShareUnit: 7, TotShareAmt: 1, Price: 1234.57 }], 7 * 1234.57 / 2);
  assert.strictEqual(r2.marginPct, 50); assert.strictEqual(r2.status, 'OK');
});
t('the limit is configurable', () => {
  const r = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 10 }], 60, 40);   // margin 40 -> not below 40
  assert.strictEqual(r.marginPct, 40); assert.strictEqual(r.status, 'OK');
});
t('evaluateAll groups by branch + account and prefers the core sanction', () => {
  const rows = [
    { BrCode: 2, AcNo: 'X1', CustName: 'ONE', Sanction: 1000, SancFallback: 900, ShareUnit: 10, TotShareAmt: 100, Price: 100 },
    { BrCode: 2, AcNo: 'X1', CustName: 'ONE', Sanction: 1000, SancFallback: 900, ShareUnit: 10, TotShareAmt: 100, Price: 100 },
    { BrCode: 1, AcNo: 'Y1', CustName: 'TWO', Sanction: null, SancFallback: 500, ShareUnit: 10, TotShareAmt: 100, Price: 100 }];
  const r = evaluateAll(rows);
  assert.deepStrictEqual(r.map(x => [x.BrCode, x.AcNo, x.sancSource]), [[1, 'Y1', 'SECMAST'], [2, 'X1', 'CORE']]);
  assert.strictEqual(r[1].shareValue, 2000); assert.strictEqual(r[1].marginPct, 50);
});
t('outstanding basis: both bases are calculated and labelled; either below the limit triggers ACTION', () => {
  const ln = [{ ShareUnit: 10, TotShareAmt: 28500, Price: 2695 }];                    // V = 26950
  const r = evaluateAccount(ln, 14250, 50, { outstanding: 10000 });                  // sanction 52.88% LTV, outstanding 37.11% LTV
  assert.strictEqual(r.marginPct, 47.1243); assert.strictEqual(r.osLtvPct, 37.1058); assert.strictEqual(r.osMarginPct, 62.8942);
  assert.strictEqual(r.status, 'ACTION'); assert.ok(/On sanction/.test(r.actionText) && !/On outstanding balance/.test(r.actionText));
  const l = r.lines[0]; assert.strictEqual(l.AllocOs, 10000); assert.strictEqual(l.OsMarginPct, 62.8942); assert.strictEqual(l.LineStatus, 'ACTION');
});
t('outstanding higher than sanction (overdrawn) triggers action on outstanding only', () => {
  const r = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 28500, Price: 2850 }], 14250, 50, { outstanding: 16000 });
  assert.strictEqual(r.marginPct, 50); assert.strictEqual(r.status, 'ACTION'); assert.ok(/On outstanding balance/.test(r.actionText) && !/On sanction/.test(r.actionText));
  assert.strictEqual(r.osShortfall, 3500); assert.strictEqual(r.osRepay, 1750);
});
t('basis setting: sanction-only ignores a bad outstanding; outstanding-only ignores a bad sanction', () => {
  const ln = [{ ShareUnit: 10, TotShareAmt: 28500, Price: 2850 }];
  assert.strictEqual(evaluateAccount(ln, 14250, 50, { outstanding: 16000, basis: 'sanction' }).status, 'OK');
  assert.strictEqual(evaluateAccount(ln, 20000, 50, { outstanding: 10000, basis: 'outstanding' }).status, 'OK');
  assert.strictEqual(evaluateAccount(ln, 20000, 50, { outstanding: null, basis: 'outstanding' }).status, 'ACTION'); // no outstanding: falls back to sanction
});
t('negative balances (debit) are used as positive; zero outstanding = 0% LTV; no outstanding = reported, not guessed', () => {
  const ln = [{ ShareUnit: 10, TotShareAmt: 100, Price: 100 }];
  assert.strictEqual(evaluateAccount(ln, 500, 50, { outstanding: -400 }).outstanding, 400);
  const z = evaluateAccount(ln, 500, 50, { outstanding: 0 }); assert.strictEqual(z.osLtvPct, 0); assert.strictEqual(z.osMarginPct, 100);
  const n = evaluateAccount(ln, 500, 50, {}); assert.strictEqual(n.osMarginPct, null); assert.ok(/Outstanding balance is not available/.test(n.actionText));
});
t('only an outstanding balance (no sanction) is still evaluated', () => {
  const r = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 100 }], null, 50, { outstanding: 400 });
  assert.strictEqual(r.status, 'OK'); assert.strictEqual(r.osMarginPct, 60); assert.strictEqual(r.marginPct, null);
});
t('delisted shares: shown with their last recorded value, NOT counted', () => {
  const r = evaluateAccount([{ SrNo: 1, ShareUnit: 10, TotShareAmt: 28500, Price: 2850 }, { SrNo: 2, ShareUnit: 100, TotShareAmt: 5000, Price: null, Delisted: true, LastPrice: 40 }], 14250);
  assert.strictEqual(r.shareValue, 28500); assert.strictEqual(r.delistedLines, 1); assert.strictEqual(r.delistedValue, 4000);
  assert.strictEqual(r.lines[1].LineStatus, 'DELISTED'); assert.strictEqual(r.lines[1].LastRecordedValue, 4000); assert.strictEqual(r.lines[1].MarketValue, null);
  assert.strictEqual(r.status, 'OK'); assert.ok(/delisted/.test(r.actionText) && /4,000\.00/.test(r.actionText)); assert.strictEqual(r.coverSancPct, 200);
  const all = evaluateAccount([{ ShareUnit: 100, Price: null, Delisted: true, LastPrice: 40 }], 1000);
  assert.strictEqual(all.status, 'NOPRICE'); assert.ok(/All shares of this account are delisted/.test(all.actionText));
});
t('cover ratios: share value as % of sanction and of outstanding', () => {
  const r = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 100 }], 500, 50, { outstanding: 250 });   // V = 1000
  assert.strictEqual(r.coverSancPct, 200); assert.strictEqual(r.coverOsPct, 400);
});
t('consolidate: totals of share value, sanction, outstanding and overall LTV / margin', () => {
  const a1 = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 100 }], 500, 50, { outstanding: 400 });   // V 1000
  const a2 = evaluateAccount([{ ShareUnit: 10, TotShareAmt: 100, Price: 50 }], 400, 50, { outstanding: 300 });    // V 500 -> margin 20 -> ACTION
  const c = consolidate([a1, a2]);
  assert.strictEqual(c.shareValue, 1500); assert.strictEqual(c.sanctioned, 900); assert.strictEqual(c.outstanding, 700); assert.strictEqual(c.ltvPct, 60); assert.strictEqual(c.marginPct, 40);
  assert.strictEqual(c.osLtvPct, 46.6667); assert.strictEqual(c.action, 1); assert.strictEqual(c.ok, 1); assert.strictEqual(c.coverSancPct, 166.6667);
});
console.log(`\n${n} calculation tests passed`);

// ---- 27-11-2026: outstanding exposure + unauthorised entries ----
{
  const L = (st) => [{ SrNo: 1, ShareCo: 'A', ShareUnit: 10, ShareAmt: 100, TotShareAmt: 1000, Price: 100, Status: 1 }, { SrNo: 2, ShareCo: 'B', ShareUnit: 10, ShareAmt: 100, TotShareAmt: 1000, Price: 100, Status: st }];
  t('exposure = higher of sanction and outstanding (outstanding higher)', () => {
    const r = evaluateAccount(L(1), 600, 50, { outstanding: 900 });
    assert.strictEqual(r.exposure, 900); assert.strictEqual(r.exposureBasis, 'O'); assert.strictEqual(r.expLtvPct, 45); assert.strictEqual(r.expMarginPct, 55);
  });
  t('exposure = sanction when sanction is higher; tie counts as sanction', () => {
    const r = evaluateAccount(L(1), 1200, 50, { outstanding: 300 }); assert.strictEqual(r.exposureBasis, 'S'); assert.strictEqual(r.expLtvPct, 60); assert.strictEqual(r.expMarginPct, 40);
    assert.strictEqual(evaluateAccount(L(1), 500, 50, { outstanding: 500 }).exposureBasis, 'S');
  });
  t('exposure margin equals the lower of the two margins; only one amount known', () => {
    const r = evaluateAccount(L(1), 1200, 50, { outstanding: 300 }); assert.strictEqual(r.expMarginPct, Math.min(r.marginPct, r.osMarginPct));
    const o = evaluateAccount(L(1), null, 50, { outstanding: 300 }); assert.strictEqual(o.exposure, 300); assert.strictEqual(o.exposureBasis, 'O');
  });
  t('basis exposure triggers ACTION on the higher amount only', () => {
    assert.strictEqual(evaluateAccount(L(1), 1200, 50, { outstanding: 300, basis: 'exposure' }).status, 'ACTION');
    assert.strictEqual(evaluateAccount(L(1), 900, 50, { outstanding: 300, basis: 'exposure' }).status, 'OK');
  });
  t('unauthorised entry -> conflict, listed, account not verified; authorised-only account is verified', () => {
    const r = evaluateAccount(L(0), 600, 50, { outstanding: 300 });
    assert.strictEqual(r.conflict, true); assert.strictEqual(r.verified, false); assert.strictEqual(r.unauthCount, 1); assert.strictEqual(r.unauthorised[0].SrNo, 2); assert.ok(/NOT AUTHORISED/.test(r.conflictText)); assert.strictEqual(r.lines[1].Unauthorised, true);
    const ok = evaluateAccount(L(1), 600, 50, { outstanding: 300 }); assert.strictEqual(ok.conflict, false); assert.strictEqual(ok.verified, true);
  });
  t('consolidate: exposure totals and unverified accounts', () => {
    const accs = evaluateAll([{ BrCode: 1, AcNo: 'X', Sanction: 600, Outstanding: 900, ...L(1)[0] }, { BrCode: 1, AcNo: 'Y', Sanction: 400, Outstanding: 100, ...L(0)[1] }], 50);
    const c = consolidate(accs, 50); assert.strictEqual(c.exposure, 1300); assert.strictEqual(c.unverifiedAccounts, 1); assert.strictEqual(c.unauthLines, 1);
  });
}
