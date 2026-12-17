// Pure LTV / Margin maths. No database, no HTTP: everything the portal shows, stores and exports comes from here.
//
//   Share value  V = sum of (Share Unit x latest market price) of the share lines of the account
//   Every figure is worked out on TWO bases and always labelled:
//     ON SANCTION     amount = sanctioned amount (core banking limit)
//     ON OUTSTANDING  amount = outstanding balance (latest BalOs)
//     OUTSTANDING EXPOSURE = the HIGHER of sanctioned amount and outstanding balance (exposureBasis 'S' or 'O', a tie counts as 'S');
//                            LTV and Margin on exposure are worked out on whichever of the two is higher (so Margin on exposure = the lower of the two margins)
//   LTV %    = amount / V x 100            Margin % = (V - amount) / V x 100 = 100 - LTV
//   Action   when Margin % < limit (50) on a basis that is in use:  V needed = amount / (1 - limit/100);  shortfall = V needed - V
//   basis (MARGIN_BASIS): 'both' = either basis below the limit triggers ACTION; 'sanction' / 'outstanding' = only that one does.
//
// Delisted shares (line.Delisted) and shares with no price are shown but NOT counted: a delisted line keeps its last recorded value (LastRecordedValue).
// Per share line, each amount is attributed pro rata to the value each line had when it was entered (Share Unit x Share Amt per Share).
const r4 = x => Math.round((x + Number.EPSILON) * 1e4) / 1e4;
const r2 = x => Math.round((x + Number.EPSILON) * 1e2) / 1e2;
const nz = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const inr = v => (v == null ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// lines: [{ SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, Price, PriceEff, ... }] (extra fields are passed through)
// opts: { outstanding: number|null, basis: 'both'|'sanction'|'outstanding' }
function evaluateAccount(lines, sanction, limit = 50, opts = {}) {
  const S = nz(sanction) != null && nz(sanction) > 0 ? nz(sanction) : null;
  const O = nz(opts.outstanding) == null ? null : Math.abs(nz(opts.outstanding));
  const basis = opts.basis || 'both';
  const useO = basis !== 'sanction' && basis !== 'exposure' && O != null, useS = basis !== 'exposure' && (basis !== 'outstanding' || O == null) && S != null;
  const counted = l => !l.Delisted && nz(l.Price) != null;
  const priced = lines.filter(counted);
  const withValue = lines.map(l => {
    const u = nz(l.ShareUnit) || 0, p = l.Delisted ? null : nz(l.Price), lp = nz(l.LastPrice) != null ? nz(l.LastPrice) : nz(l.Price);
    return { ...l, Price: p, MarketValue: p == null ? null : r4(u * p), LastRecordedValue: l.Delisted && lp != null ? r4(u * lp) : null };
  });
  const delistedLines = withValue.filter(l => l.Delisted), delistedValue = r4(delistedLines.reduce((s, l) => s + (l.LastRecordedValue || 0), 0));
  const V = r4(withValue.reduce((s, l) => s + (l.MarketValue || 0), 0));
  const out = { lines: withValue, sanction: S, outstanding: O, shareValue: V, linesTotal: lines.length, linesPriced: priced.length,
    ltvPct: null, marginPct: null, shortfall: null, repay: null, osLtvPct: null, osMarginPct: null, osShortfall: null, osRepay: null, coverSancPct: null, coverOsPct: null,
    exposure: null, exposureBasis: null, expLtvPct: null, expMarginPct: null, expShortfall: null, expRepay: null, exposureText: '',
    unauthorised: [], unauthCount: 0, conflict: false, verified: true, conflictText: '',
    delistedLines: delistedLines.length, delistedValue, status: 'OK', actionText: '' };

  const block = amt => {
    if (amt == null) return null;
    const b = { amount: amt, ltvPct: null, marginPct: null, shortfall: null, repay: null, below: false };
    if (V > 0) { b.ltvPct = r4(amt / V * 100); b.marginPct = r4(100 - b.ltvPct); b.below = b.marginPct < limit; } else b.below = amt > 0;
    if (b.below) { b.shortfall = r2(Math.max(0, amt / (1 - limit / 100) - V)); b.repay = r2(Math.max(0, amt - V * (1 - limit / 100))); }
    return b;
  };
  const bS = block(S), bO = block(O);
  // Outstanding Exposure = the higher of sanction and outstanding; LTV / Margin on that amount
  const E = S == null && O == null ? null : Math.max(S == null ? 0 : S, O == null ? 0 : O), eBasis = E == null ? null : (O != null && O > (S == null ? 0 : S) ? 'O' : 'S');
  const bE = E == null ? null : block(E);
  if (bE) { out.exposure = E; out.exposureBasis = eBasis; out.expLtvPct = bE.ltvPct; out.expMarginPct = bE.marginPct; out.expShortfall = bE.shortfall; out.expRepay = bE.repay; }
  out.unauthorised = lines.filter(l => l.Status != null && Number(l.Status) !== 1).map(l => ({ SrNo: l.SrNo, ShareCo: String(l.ShareCo || '').trim(), ShareUnit: l.ShareUnit, ShareAmt: l.ShareAmt, TotShareAmt: l.TotShareAmt, MakerName: l.MakerName || '', Sancdt: l.Sancdt || null }));
  out.unauthCount = out.unauthorised.length; out.conflict = out.unauthCount > 0; out.verified = !out.conflict;
  if (out.conflict) out.conflictText = `CONFLICT: ${out.unauthCount} share entr${out.unauthCount > 1 ? 'ies are' : 'y is'} still NOT AUTHORISED (Sr ${out.unauthorised.map(u => u.SrNo).join(', ')}), so the actual report cannot be verified. The figures shown are provisional until a checker authorises ${out.unauthCount > 1 ? 'them' : 'it'}.`;
  if (bE) out.exposureText = `Outstanding Exposure Rs ${inr(E)} (higher of sanction and outstanding: ${eBasis === 'O' ? 'the outstanding balance' : 'the sanctioned amount'}): LTV ${V > 0 ? bE.ltvPct.toFixed(2) + '%' : 'n/a'}, margin ${V > 0 ? bE.marginPct.toFixed(2) + '%' : 'n/a'}${bE.below ? ` - below the ${limit}% minimum` : ` - at or above the ${limit}% minimum`}.`;
  if (bS) { out.ltvPct = bS.ltvPct; out.marginPct = bS.marginPct; out.shortfall = bS.shortfall; out.repay = bS.repay; }
  if (bO) { out.osLtvPct = bO.ltvPct; out.osMarginPct = bO.marginPct; out.osShortfall = bO.shortfall; out.osRepay = bO.repay; }
  if (V > 0 && S != null) out.coverSancPct = r4(V / S * 100);
  if (V > 0 && O != null && O > 0) out.coverOsPct = r4(V / O * 100);
  const belowS = !!(bS && useS && bS.below), belowO = !!(bO && useO && bO.below);
  const belowE = basis === 'exposure' && !!(bE && bE.below);

  // pro-rata attribution of each amount to the priced lines
  const w = l => { const t = nz(l.TotShareAmt) != null ? nz(l.TotShareAmt) : (nz(l.ShareAmt) || 0) * (nz(l.ShareUnit) || 0); return t > 0 ? t : 0; };
  const pl = withValue.filter(l => l.MarketValue != null);
  let wSum = pl.reduce((s, l) => s + w(l), 0), useValue = false;
  if (!(wSum > 0)) { wSum = V; useValue = true; }
  for (const l of withValue) {
    Object.assign(l, { AllocSanc: null, LtvPct: null, MarginPct: null, AllocOs: null, OsLtvPct: null, OsMarginPct: null, AllocExp: null, ExpLtvPct: null, ExpMarginPct: null, Unauthorised: l.Status != null && Number(l.Status) !== 1, LineStatus: l.Delisted ? 'DELISTED' : l.MarketValue == null ? 'NOPRICE' : 'OK' });
    if (l.MarketValue == null) continue;
    const share = wSum > 0 ? (useValue ? l.MarketValue : w(l)) / wSum : 0;
    let below = false;
    for (const [b, a, lt, mg, on] of [[bS, 'AllocSanc', 'LtvPct', 'MarginPct', useS], [bO, 'AllocOs', 'OsLtvPct', 'OsMarginPct', useO], [bE, 'AllocExp', 'ExpLtvPct', 'ExpMarginPct', basis === 'exposure']]) {
      if (!b) continue;
      l[a] = r4(b.amount * share);
      if (l.MarketValue > 0) { l[lt] = r4(l[a] / l.MarketValue * 100); l[mg] = r4(100 - l[lt]); if (on && l[mg] < limit) below = true; } else if (on && b.amount > 0) below = true;
    }
    if (below) l.LineStatus = 'ACTION';
  }

  const missing = lines.length - priced.length - delistedLines.length;
  const dnote = delistedLines.length ? ` ${delistedLines.length} delisted share line${delistedLines.length > 1 ? 's (last recorded value Rs ' + inr(delistedValue) + ') are' : ' (last recorded value Rs ' + inr(delistedValue) + ') is'} shown but not counted - a checker should decide what to do.` : '';
  const note = dnote + (missing ? ` ${missing} share line${missing > 1 ? 's have' : ' has'} no market price yet and ${missing > 1 ? 'are' : 'is'} not counted.` : '') + (O == null && basis !== 'sanction' ? ' Outstanding balance is not available, so LTV and Margin on outstanding could not be calculated.' : '');
  if (!lines.length) { out.status = 'NOPRICE'; out.actionText = 'No share security is recorded for this account.'; return out; }
  if (!priced.length) { out.status = 'NOPRICE'; out.actionText = (delistedLines.length === lines.length ? 'All shares of this account are delisted' : 'No market price is available for any counted share of this account') + '.' + dnote + (delistedLines.length === lines.length ? '' : ' Upload the latest price file.'); return out; }
  if (S == null && O == null) { out.status = 'NOSANCTION'; out.actionText = 'No sanctioned amount or outstanding balance found for this account, so LTV and Margin cannot be calculated.' + note; return out; }
  const parts = [];
  if (belowS) parts.push(V > 0 ? `On sanction (Rs ${inr(S)}): margin is ${bS.marginPct.toFixed(2)}% (LTV ${bS.ltvPct.toFixed(2)}%), below the ${limit}% minimum - obtain additional share security worth Rs ${inr(bS.shortfall)}, or reduce the sanction by Rs ${inr(bS.repay)}.` : `On sanction (Rs ${inr(S)}): the share value is nil - obtain fresh security or recover the amount.`);
  if (belowO) parts.push(V > 0 ? `On outstanding balance (Rs ${inr(O)}): margin is ${bO.marginPct.toFixed(2)}% (LTV ${bO.ltvPct.toFixed(2)}%), below the ${limit}% minimum - obtain additional share security worth Rs ${inr(bO.shortfall)}, or repay Rs ${inr(bO.repay)} of the outstanding.` : `On outstanding balance (Rs ${inr(O)}): the share value is nil - obtain fresh security or recover the amount.`);
  if (belowE && !parts.length) parts.push(V > 0 ? `On outstanding exposure (Rs ${inr(E)}): margin is ${bE.marginPct.toFixed(2)}% (LTV ${bE.ltvPct.toFixed(2)}%), below the ${limit}% minimum - obtain additional share security worth Rs ${inr(bE.shortfall)}, or repay Rs ${inr(bE.repay)}.` : `On outstanding exposure (Rs ${inr(E)}): the share value is nil - obtain fresh security or recover the amount.`);
  if (parts.length) { out.status = 'ACTION'; out.actionText = 'Action required: ' + parts.join(' ') + note; }
  else {
    out.status = 'OK';
    const ok = []; if (bS) ok.push(`on sanction ${bS.marginPct.toFixed(2)}%`); if (bO) ok.push(`on outstanding ${bO.marginPct.toFixed(2)}%`);
    out.actionText = `Margin ${ok.join(', ')} - at or above the ${limit}% minimum. No action needed.` + note;
  }
  return out;
}

// rows: flat holdings rows (one per share line) with BrCode, AcNo, CustName, Sanction (core), SancFallback, Outstanding, OsDate ...
function evaluateAll(rows, limit = 50, basis = 'both') {
  const by = new Map();
  for (const r of rows) { const k = `${r.BrCode}|${r.AcNo}`; if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
  const out = [];
  for (const [, lines] of by) {
    const f = lines[0], core = nz(f.Sanction), fb = nz(f.SancFallback), sanction = core != null ? core : fb;
    const ev = evaluateAccount(lines, sanction, limit, { outstanding: f.Outstanding, basis });
    out.push({ BrCode: Number(f.BrCode), AcNo: String(f.AcNo), CustName: f.CustName || '', sancSource: sanction == null ? null : (core != null ? 'CORE' : 'SECMAST'), osDate: f.OsDate || null, ...ev });
  }
  out.sort((a, b) => a.BrCode - b.BrCode || a.AcNo.localeCompare(b.AcNo));
  return out;
}
// Consolidated figures of a list of evaluated accounts (what the whole bank / a branch holds in shares against what it has lent)
function consolidate(accounts, limit = 50) {
  const t = { accounts: accounts.length, lines: 0, shareValue: 0, delistedValue: 0, delistedLines: 0, delistedAccounts: 0, sanctioned: 0, outstanding: 0, ok: 0, action: 0, noSanction: 0, noPrice: 0, exposure: 0, unverifiedAccounts: 0, unauthLines: 0 };
  let sValue = 0, sSanc = 0, oValue = 0, oOs = 0, eValue = 0, eExp = 0;
  for (const a of accounts) {
    t.lines += a.linesTotal; t.shareValue += a.shareValue || 0; t.delistedValue += a.delistedValue || 0; t.delistedLines += a.delistedLines || 0; if (a.delistedLines) t.delistedAccounts++;
    t.sanctioned += a.sanction || 0; t.outstanding += a.outstanding || 0;
    if (a.status === 'OK') t.ok++; else if (a.status === 'ACTION') t.action++; else if (a.status === 'NOSANCTION') t.noSanction++; else t.noPrice++;
    if (a.shareValue > 0 && a.sanction > 0) { sValue += a.shareValue; sSanc += a.sanction; }
    if (a.shareValue > 0 && a.outstanding != null) { oValue += a.shareValue; oOs += a.outstanding; }
    t.exposure += a.exposure || 0; if (a.conflict) { t.unverifiedAccounts++; t.unauthLines += a.unauthCount || 0; }
    if (a.shareValue > 0 && a.exposure != null) { eValue += a.shareValue; eExp += a.exposure; }
  }
  for (const k of ['shareValue', 'delistedValue', 'sanctioned', 'outstanding', 'exposure']) t[k] = r4(t[k]);
  t.expLtvPct = eValue > 0 ? r4(eExp / eValue * 100) : null; t.expMarginPct = t.expLtvPct == null ? null : r4(100 - t.expLtvPct);
  t.ltvPct = sValue > 0 ? r4(sSanc / sValue * 100) : null; t.marginPct = t.ltvPct == null ? null : r4(100 - t.ltvPct);
  t.osLtvPct = oValue > 0 ? r4(oOs / oValue * 100) : null; t.osMarginPct = t.osLtvPct == null ? null : r4(100 - t.osLtvPct);
  t.coverSancPct = sSanc > 0 ? r4(sValue / sSanc * 100) : null; t.coverOsPct = oOs > 0 ? r4(oValue / oOs * 100) : null;
  return t;
}
module.exports = { evaluateAccount, evaluateAll, consolidate, r2, r4, inr };
