const fs = require('fs'), path = require('path');
const { evaluateAll, evaluateAccount } = require('../src/calc');
const R = require('../src/reports');
const out = process.argv[2] || '/tmp/reports'; fs.mkdirSync(out, { recursive: true });
const ac = n => '028     ' + '0'.repeat(11) + String(n).padStart(5, '0') + '0'.repeat(8);
const rows = [];
const names = ['RAMESH PATIL', 'SUNITA DESHMUKH', 'AJAY KUMAR SHARMA', 'MEERA JOSHI', 'VIKRAM SINGH RATHORE'];
const cos = [['ADANI ENTERPRISES LTD', 2695], ['HDFC BANK LTD', 714], ['TATA CONSULTANCY SERVICES LTD', 2269.3], ['RELIANCE INDUSTRIES LTD', 1166.7], ['INFOSYS LTD', 1062.1]];
for (let i = 1; i <= 60; i++) for (let j = 0; j < 1 + (i % 3); j++) {
  const [co, px] = cos[(i + j) % 5], unit = 10 * (1 + (i % 7)), entry = px * (1 + (i % 5) * 0.12);
  rows.push({ BrCode: 1 + (i % 3), AcNo: ac(i), CustName: names[i % 5] + ' ' + i, Sanction: i % 17 === 0 ? null : Math.round(unit * entry * 0.5 * (1 + (j ? 0.5 : 0))), SancFallback: null, Outstanding: i % 5 === 0 ? null : Math.round(unit * entry * 0.45), OsDate: new Date('2026-11-01T00:00:00Z'),
    SrNo: j + 1, ShareCo: co, ShareUnit: unit, ShareAmt: entry, TotShareAmt: unit * entry, Sancdt: '2026-10-2' + (i % 9) + 'T10:00:00.000Z', Status: i % 4 ? 1 : 0, Price: i % 23 === 0 ? null : px, PriceEff: '2026-11-02T10:15:00.000Z' });
}
rows.push({ BrCode: 1, AcNo: ac(3), CustName: 'MEERA JOSHI 3', Sanction: 31734, SancFallback: null, Outstanding: 28561, OsDate: new Date('2026-11-01T00:00:00Z'), SrNo: 9, ShareCo: 'OLD CO LTD', ShareUnit: 100, ShareAmt: 40, TotShareAmt: 4000, Sancdt: '2026-10-20T10:00:00.000Z', Status: 1, Price: null, Delisted: true, LastPrice: 40, LastPriceAt: new Date('2026-10-30T10:00:00Z'), DelistedOn: new Date('2026-11-02T10:00:00Z') });
const accounts = evaluateAll(rows);
const hist = accounts.slice(0, 3).flatMap(a => [3, 2, 1].map(u => ({ UploadId: u, UploadedAt: `2026-10-${20 + u}T11:00:00.000Z`, UploadedByName: 'DUMMY USER', BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName, SancAmt: a.sanction, OutstandingAmt: a.outstanding, OsLtvPct: a.osLtvPct, OsMarginPct: a.osMarginPct, ShareValue: a.shareValue * (1 - 0.03 * u), LtvPct: a.ltvPct, MarginPct: a.marginPct, Shortfall: a.shortfall, Status: a.status, ActionText: a.actionText })));
const eh = (a) => a.lines.flatMap(l => [{ HistId: 3, BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName, SrNo: l.SrNo, ShareCo: l.ShareCo, Action: 'AUTHORIZED', ShareUnit: l.ShareUnit, PricePerShare: l.ShareAmt, TotShareAmt: l.TotShareAmt, ActionBy: 'AAJ0151', ActionByName: 'ASHISH AMARKANT JHA', ActionAt: new Date('2026-10-31T15:20:10Z') },
  { HistId: 2, BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName, SrNo: l.SrNo, ShareCo: l.ShareCo, Action: 'EDITED', ShareUnit: l.ShareUnit, PricePerShare: l.ShareAmt, TotShareAmt: l.TotShareAmt, OldShareUnit: l.ShareUnit - 5, OldPricePerShare: l.ShareAmt * 0.9, ActionBy: 'EMP0001', ActionByName: 'Dummy User', ActionAt: new Date('2026-10-30T11:05:00Z') },
  { HistId: 1, BrCode: a.BrCode, AcNo: a.AcNo, CustName: a.CustName, SrNo: l.SrNo, ShareCo: l.ShareCo, Action: 'ADDED', ShareUnit: l.ShareUnit - 5, PricePerShare: l.ShareAmt * 0.9, ActionBy: 'EMP0001', ActionByName: 'Dummy User', ActionAt: new Date('2026-10-29T10:00:00Z') }]);
const base = { basis: 'both', generatedAt: '02-11-2026 14:30:00', user: 'DUMMY USER (EMP0001)', limit: 50, priceInfo: { uploadId: 3, uploadedAt: '02-11-2026 10:15:00' } };
(async () => {
  const a0 = accounts.find(a => a.status === 'ACTION') || accounts[0];
  const one = { ...base, entryHistory: eh(a0), account: { br: a0.BrCode, prd: R.prdOf(a0.AcNo), ac: R.acOf(a0.AcNo), acNo: a0.AcNo, custName: a0.CustName }, eval: a0, history: hist.filter(h => h.AcNo === a0.AcNo), historyLines: a0.lines.map(l => ({ UploadId: 3, UploadedAt: '2026-11-02T10:15:00.000Z', SrNo: l.SrNo, ShareCo: l.ShareCo, ShareUnit: l.ShareUnit, EntryRate: l.ShareAmt, PriceUsed: l.Price, PriceEffdate: l.PriceEff, MarketValue: l.MarketValue, LtvPct: l.LtvPct, MarginPct: l.MarginPct, LineStatus: l.LineStatus })) };
  fs.writeFileSync(path.join(out, 'account.xlsx'), await R.accountXlsx(one)); fs.writeFileSync(path.join(out, 'account.pdf'), await R.accountPdf(one));
  const { consolidate } = require('../src/calc');
  const all = { ...base, totals: consolidate(accounts), scope: 'All branches', accounts, history: hist, entryHistory: accounts.flatMap(eh) };
  fs.writeFileSync(path.join(out, 'all.xlsx'), await R.allXlsx(all)); fs.writeFileSync(path.join(out, 'all.pdf'), await R.allPdf(all));
  fs.writeFileSync(path.join(out, 'market.xlsx'), await R.marketXlsx({ generatedAt: base.generatedAt, upload: { UploadId: 3, UploadedAt: '2026-11-02T10:15:00.000Z', UploadedByName: 'DUMMY USER', FileName: 'SHARE_VALUE_MARGIN.xlsx' }, rows: [{ Symbol: 'ADANENTE.NS', ShareCo: 'ADANI ENTERPRISES LTD', LastPx: 2695, PctChng: 2.47, Pct7d: -5.44, Hi52Date: new Date('2026-05-01T00:00:00Z'), ExtraJson: '{}' }] }));
  console.log('accounts', accounts.length, 'action', accounts.filter(a => a.status === 'ACTION').length, 'files in', out, fs.readdirSync(out).map(f => f + ':' + fs.statSync(path.join(out, f)).size).join(' '));
})().catch(e => { console.error(e); process.exit(1); });
