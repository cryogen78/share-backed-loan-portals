(() => {
'use strict';
const root = document.getElementById('root');
const BANK = 'Sample Co-operative Bank';
let meta = null, data = null, tab = 'shares', es = null, liveOk = false, stampEl = null, content = null, timers = [], drawer = null, selSym = null, tableBody = null, kpiBox = null, countEl = null, moversBox = null;
const ui = { q: '', filter: 'all', sk: 'name', dir: 1, topic: null, newsQ: '' };
let lastPx = new Map();

/* ---------- helpers ---------- */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) { if (v == null || v === false) continue; if (k === 'class') n.className = v; else if (k === 'text') n.textContent = v; else if (k === 'style') n.style.cssText = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
async function api(url) {
  const r = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
  let d = {}; try { d = await r.json(); } catch {}
  if (!r.ok) { const e = new Error(d.error || `Request failed (${r.status})`); e.status = r.status; e.offline = !!d.offline; throw e; }
  return d;
}
const num = (v, d = 2) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: d, maximumFractionDigits: d }));
const sgn = (v, d = 2) => (v == null ? '' : (v > 0 ? '+' : '') + num(v, d));
const sgnp = v => (v == null ? '' : (v > 0 ? '+' : '') + Number(v).toFixed(2) + '%');
const tone = v => (v > 0 ? 'up' : v < 0 ? 'dn' : '');
// database dates are server local time; show the characters as they are
const dt = (v, time = true) => { const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2}))?/.exec(String(v || '')); return m ? `${m[3]}-${m[2]}-${m[1]}${time && m[4] ? ` ${m[4]}:${m[5]}:${m[6]}` : ''}` : ''; };
const local = v => { const d = new Date(v); return isNaN(d) ? '' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }); };   // internet times carry a real time zone
const ago = v => { const s = (Date.now() - new Date(v).getTime()) / 1000; if (!(s >= 0)) return ''; if (s < 90) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return Math.round(s / 86400) + ' d ago'; };
const put = (node, ...kids) => node.replaceChildren(...kids.flat().filter(c => c != null && c !== false));   // never lets a null or an array turn into text
const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const dirOf = r => (r.pctChng != null ? r.pctChng : r.sincePrevPct);
const clearTimers = () => { timers.forEach(clearInterval); timers = []; };
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); kids.forEach(c => n.append(c)); return n; };

/* ---------- small charts (no library) ---------- */
function spark(values, w = 120, h = 34, up = true) {
  const v = (values || []).filter(x => typeof x === 'number'); if (v.length < 2) return el('span');
  const lo = Math.min(...v), hi = Math.max(...v), r = hi - lo || 1;
  const pts = v.map((x, i) => `${(i / (v.length - 1) * w).toFixed(1)},${(h - 3 - (x - lo) / r * (h - 6)).toFixed(1)}`).join(' ');
  return svg('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h }, svg('polyline', { points: pts, fill: 'none', stroke: up ? '#2e9e5b' : '#d64533', 'stroke-width': 1.6 }));
}
function lineChart(hist) {
  const pts = hist.filter(h => h.last != null); const W = 520, H = 170, L = 8, R = 8, T = 14, B = 22;
  if (pts.length < 2) return el('div', { class: 'sub', text: pts.length ? 'Only one upload so far - the price history starts with the next upload.' : 'No price history yet.' });
  const lo = Math.min(...pts.map(p => p.last)), hi = Math.max(...pts.map(p => p.last)), r = hi - lo || 1;
  const x = i => L + i / (pts.length - 1) * (W - L - R), y = v => T + (1 - (v - lo) / r) * (H - T - B);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.last).toFixed(1)}`).join(' ');
  const up = pts[pts.length - 1].last >= pts[0].last, col = up ? '#2e9e5b' : '#d64533';
  const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Price at every upload' },
    svg('polygon', { points: `${L},${H - B} ${line} ${W - R},${H - B}`, fill: col, 'fill-opacity': .12 }), svg('polyline', { points: line, fill: 'none', stroke: col, 'stroke-width': 2 }));
  const lab = (t, xx, yy, anchor) => { const n = svg('text', { x: xx, y: yy, 'font-size': 11, fill: '#6b5b4f', 'text-anchor': anchor }); n.textContent = t; return n; };
  s.append(svg('circle', { cx: x(pts.length - 1), cy: y(pts[pts.length - 1].last), r: 3.5, fill: col }), lab(num(hi), L, T - 3, 'start'), lab(num(lo), L, H - B - 4, 'start'), lab(dt(pts[0].at, false), L, H - 6, 'start'), lab(dt(pts[pts.length - 1].at, false), W - R, H - 6, 'end'));
  return s;
}

/* ---------- shell ---------- */
const TABS = [['shares', 'Shares (NSE)'], ['bse', 'BSE'], ['market', 'Market'], ['news', 'News']];   // the BSE sheet of the Excel has its own tab (shown for information)
function shell() {
  const nav = el('nav', { class: 'nav' }, TABS.map(([k, t]) => el('button', { class: k === tab ? 'active' : '', 'data-tab': k, text: t, onclick: () => go(k) })));
  stampEl = el('div', { class: 'stamp' });
  const L = meta.links || {}, host = `${L.https ? 'https:' : location.protocol}//${location.hostname}`;
  const ext = [L.securityPort ? el('a', { href: `${host}:${L.securityPort}`, target: '_blank', rel: 'noopener', text: 'Share Security Entry ↗' }) : null, L.valuePort ? el('a', { href: `${host}:${L.valuePort}`, target: '_blank', rel: 'noopener', text: 'Share Value & Margin ↗' }) : null].filter(Boolean);
  content = el('main', { class: 'content' });
  put(root, el('div', { class: 'shell' },
    el('aside', { class: 'side' }, el('div', { class: 'brand' }, el('div', { class: 'logo', text: 'SB' }), el('div', {}, el('b', { text: BANK.toUpperCase() }), el('small', { text: 'Market Watch' }))), nav, stampEl,
      ext.length ? el('div', { class: 'ext' }, el('span', { text: 'Other portals' }), ext) : null,
      el('div', { class: 'me' }, el('span', { id: 'liveDot', class: 'live off' }), el('b', { text: 'Live' }), el('div', { class: 'sub', text: meta.demo ? 'DEMO MODE - sample data' : 'Read only · no sign-in' }), meta.demo ? el('button', { class: 'btn sm', text: 'Simulate an upload', onclick: simulate }) : null)),
    content));
  paintStamp(); paintLive(); show();
}
function go(k) { tab = k; clearTimers(); document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === k)); show(); }
function show() { clearTimers(); ({ shares: sharesTab, bse: bseTab, market: marketTab, news: newsTab })[tab](); }
const head = (t, s) => el('div', {}, el('h2', { class: 'page', text: t }), el('div', { class: 'sub', text: s }));
function paintStamp() {
  if (!stampEl || !meta) return; const u = meta.upload;
  stampEl.className = 'stamp' + (u ? '' : ' old');
  put(stampEl, 'Latest share prices', el('b', { text: u ? dt(u.UploadedAt) : 'none uploaded yet' }), u ? `upload #${u.UploadId} · ${u.UploadedByName || ''}` : '', u && !meta.uploadedToday ? el('div', { text: 'Today\'s file not uploaded yet' }) : '');
}
function paintLive() { const d = document.getElementById('liveDot'); if (d) { d.className = 'live' + (liveOk ? '' : ' off'); d.title = liveOk ? 'Live: new prices appear by themselves' : 'Reconnecting…'; } }
async function simulate() { try { await fetch('/api/demo/upload', { method: 'POST' }); } catch {} }

/* ---------- data + real time ---------- */
async function loadData(live) {
  const [m, d] = await Promise.all([api('/api/meta'), api('/api/shares')]);
  if (live && data) for (const r of data.rows) lastPx.set(r.symbol, r.last);          // remember the old prices so changed cells can flash
  meta = m; data = d; paintStamp();
  return d;
}
function startLive() {
  if (!window.EventSource) return;
  es = new EventSource('/api/stream');
  es.addEventListener('hello', () => { liveOk = true; paintLive(); });
  es.addEventListener('change', debounce(async () => { try { await loadData(true); refreshView(); } catch {} }, 300));
  es.onerror = () => { liveOk = false; paintLive(); };
}
function refreshView() {
  if (tab === 'shares') { paintKpis(); paintTable(true); }
  else if (tab === 'market') paintMovers();
  if (selSym && drawer) openDetail(selSym, true);
}

/* ---------- tab 1: shares (everything on one page) ---------- */
const C = (k, t, o = {}) => ({ k, t, ...o });
const COLS = [
  C('name', 'Company', { s: 1 }), C('last', 'Last (₹)', { n: 1, f: v => num(v) }), C('netChg', 'Net chg', { n: 1, tone: 1, f: v => sgn(v) }), C('pctChng', '% chg', { n: 1, tone: 1, f: sgnp }),
  C('sincePrevPct', 'Since prev upload', { n: 1, tone: 1, f: sgnp }), C('pct7d', '7d %', { n: 1, tone: 1, f: sgnp }), C('pct30d', '30d %', { n: 1, tone: 1, f: sgnp }), C('pctYr', '1y %', { n: 1, tone: 1, f: sgnp }),
  C('open', 'Open', { n: 1, f: v => num(v) }), C('high', 'High', { n: 1, f: v => num(v) }), C('low', 'Low', { n: 1, f: v => num(v) }), C('prevClose', 'Prev close', { n: 1, f: v => num(v) }),
  C('volume', 'Volume', { n: 1, f: v => num(v, 0) }), C('mktCap', 'Mkt cap', { n: 1, f: v => num(v, 0) }), C('capType', 'Cap type', { s: 1 }), C('hi52', '52w high', { n: 1, f: v => num(v) }), C('lo52', '52w low', { n: 1, f: v => num(v) }),
  C('delivPct', 'Deliv %', { n: 1, f: v => num(v, 1) }), C('direction', 'Direction (>)', { s: 1, f: v => ({ '+': '▲ +', '-': '▼ -', '=': '= ' })[v] || '' }), C('quoteTime', 'Quote time', { s: 1 }), C('uploadedAt', 'Uploaded (date & time)', { s: 1, f: v => dt(v) }), C('status', 'Status', { s: 1 })
];
const FILTERS = [['all', 'All'], ['up', 'Gainers'], ['dn', 'Losers'], ['flat', 'Unchanged'], ['gone', 'Not in file']];
function matches(r) {
  const f = ui.filter, d = dirOf(r);
  if (f === 'up' && !(r.status === 'LISTED' && d > 0)) return false;
  if (f === 'dn' && !(r.status === 'LISTED' && d < 0)) return false;
  if (f === 'flat' && !(r.status === 'LISTED' && r.last != null && !(d > 0) && !(d < 0))) return false;
  if (f === 'gone' && r.status === 'LISTED') return false;
  const toks = ui.q.toLowerCase().split(/\s+/).filter(Boolean); if (!toks.length) return true;
  const hay = `${r.name} ${r.symbol} ${r.isin || ''} ${r.excelName || ''}`.toLowerCase(); return toks.every(t => hay.includes(t));   // name, symbol or ISIN
}
function hl(text) {
  const toks = ui.q.split(/\s+/).filter(Boolean).map(t => t.toLowerCase()); if (!toks.length) return text;
  const low = text.toLowerCase(), marks = [];
  for (const t of toks) { let i = low.indexOf(t); while (i >= 0) { marks.push([i, i + t.length]); i = low.indexOf(t, i + t.length); } }
  if (!marks.length) return text; marks.sort((a, b) => a[0] - b[0]);
  const out = []; let pos = 0; for (const [a, b] of marks) { if (b <= pos) continue; const s = Math.max(a, pos); if (s > pos) out.push(text.slice(pos, s)); out.push(el('mark', { text: text.slice(s, b) })); pos = b; }
  if (pos < text.length) out.push(text.slice(pos)); return out;
}
function sorted(rows) {
  const k = ui.sk, d = ui.dir, col = COLS.find(c => c.k === k) || COLS[0];
  return [...rows].sort((a, b) => { const x = a[k], y = b[k]; if (x == null && y == null) return a.name.localeCompare(b.name); if (x == null) return 1; if (y == null) return -1; return (col.s ? String(x).localeCompare(String(y)) : x - y) * d; });
}
function paintKpis() {
  if (!kpiBox || !data) return; const s = data.summary;
  put(kpiBox, kpi('Companies', s.total, '', `${s.listed} priced`), kpi('Gainers', s.advances, 'up', 'price up'), kpi('Losers', s.declines, 'dn', 'price down'), kpi('Unchanged', s.unchanged, '', ''),
    kpi('Not in file', s.notInFile, '', data.upload ? `file: ${data.upload.FileName || ''}` : ''));
}
const kpi = (l, v, t, sub) => el('div', { class: 'kpi ' + t }, el('span', { text: l }), el('b', { text: String(v) }), sub ? el('small', { text: sub }) : null);
function paintTable(live) {
  if (!tableBody || !data) return;
  const rows = sorted(data.rows.filter(matches)), frag = document.createDocumentFragment();
  for (const r of rows) {
    const tr = el('tr', { 'data-sym': r.symbol, tabindex: 0, onclick: () => openDetail(r.symbol), onkeydown: e => { if (e.key === 'Enter') openDetail(r.symbol); } });
    for (const c of COLS) {
      let td;
      if (c.k === 'name') td = el('td', {}, hl(r.name), el('span', { class: 'sym' }, hl(r.symbol + (r.isin ? ' · ' + r.isin : ''))));
      else if (c.k === 'status') td = el('td', {}, el('span', { class: 'chip ' + (r.status === 'LISTED' ? 'LISTED' : r.status === 'DELISTED' ? 'DELISTED' : 'NOT'), text: r.status === 'LISTED' ? 'LISTED' : r.status === 'DELISTED' ? 'DELISTED' : 'NOT IN FILE' }));
      else {
        const v = r[c.k]; td = el('td', { class: (c.n ? 'n ' : '') + (c.tone && v != null ? tone(v) : '') }, v == null ? el('span', { class: 'mut', text: '–' }) : c.f ? c.f(v) : String(v));
        if (c.k === 'sincePrevPct' && r.sincePrev != null) td.title = `${sgn(r.sincePrev)} since the previous upload (${num(r.prevUploadPx)})`;
        if (c.k === 'last' && live && lastPx.has(r.symbol) && lastPx.get(r.symbol) != null && r.last != null && lastPx.get(r.symbol) !== r.last) td.className += r.last > lastPx.get(r.symbol) ? ' fu' : ' fd';
      }
      tr.append(td);
    }
    frag.append(tr);
  }
  if (!rows.length) { const td = el('td', { colspan: COLS.length, class: 'empty', text: data.rows.length ? 'No share matches your search.' : 'No price file has been uploaded in the Share Value portal yet.' }); frag.append(el('tr', {}, td)); }
  put(tableBody, frag);
  if (countEl) countEl.textContent = `Showing ${rows.length} of ${data.rows.length}`;
  document.querySelectorAll('th[data-k] .ar').forEach(a => { a.textContent = a.parentNode.dataset.k === ui.sk ? (ui.dir > 0 ? '▲' : '▼') : ''; });
}
function sharesTab() {
  const search = el('input', { class: 'in', type: 'search', placeholder: 'Search any share - company name, symbol or ISIN (press / to jump here)…', value: ui.q, 'aria-label': 'Search shares', autocomplete: 'off' });
  // as you type (a name, a symbol or an ISIN) the matching companies are listed: name, then ISIN (always shown, in its own badge), symbol and last price.
  // Arrow keys move, Enter opens the company, Esc closes.  The list is styled in styles.css (.aclist) - it sits above the table and never lets the table show through.
  const sug = el('ul', { class: 'aclist hidden', role: 'listbox', id: 'sharesug' });
  let hits = [], act = -1;
  const lowIsin = r => String(r.isin || '').toLowerCase();
  const pickHit = r => { sug.classList.add('hidden'); act = -1; openDetail(r.symbol); };
  const drawSug = () => {
    const t = search.value.trim().toLowerCase();
    if (t.length < 2 || !data) { sug.classList.add('hidden'); hits = []; return; }
    const toks = t.split(/\s+/).filter(Boolean), rank = r => (lowIsin(r) === t ? 0 : lowIsin(r).startsWith(t) ? 1 : r.symbol.toLowerCase().startsWith(t) ? 2 : r.name.toLowerCase().startsWith(t) ? 3 : 4);
    hits = data.rows.filter(r => { const hay = `${r.name} ${r.symbol} ${r.isin || ''} ${r.excelName || ''}`.toLowerCase(); return toks.every(x => hay.includes(x)); })
      .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).slice(0, 10);
    if (act >= hits.length) act = hits.length - 1;
    sug.replaceChildren(...(hits.length ? hits.map((r, i) => {
      const li = el('li', { role: 'option', class: i === act ? 'on' : '' }, el('span', { class: 'nm', text: r.name }),
        el('small', { class: 'coinfo' }, el('span', { class: 'isin' + (r.isin ? '' : ' none'), text: r.isin || 'ISIN not available' }), el('span', { class: 'cosym', text: r.symbol }), r.last != null ? el('span', { class: 'coprice', text: '₹ ' + num(r.last) }) : null));
      li.addEventListener('mousedown', e => { e.preventDefault(); pickHit(r); }); return li;
    }) : [el('li', { class: 'none', text: 'No matching company' })]));
    sug.classList.remove('hidden');
  };
  search.addEventListener('input', debounce(() => { ui.q = search.value.trim(); act = -1; paintTable(); drawSug(); }, 90));
  search.addEventListener('focus', () => { if (search.value.trim().length >= 2) drawSug(); });
  search.addEventListener('blur', () => setTimeout(() => sug.classList.add('hidden'), 150));
  search.addEventListener('keydown', e => {
    const open = !sug.classList.contains('hidden') && hits.length;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { if (!open) { drawSug(); return; } e.preventDefault(); act = (act + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length; drawSug(); const li = sug.children[act]; if (li && li.scrollIntoView) li.scrollIntoView({ block: 'nearest' }); }
    else if (e.key === 'Enter') { const r = open && act >= 0 ? hits[act] : sorted(data.rows.filter(matches))[0]; if (r) { e.preventDefault(); pickHit(r); } }
    else if (e.key === 'Escape') { if (open) sug.classList.add('hidden'); else { search.value = ''; ui.q = ''; paintTable(); } }
  });
  const chips = el('div', { class: 'chips' }, FILTERS.map(([k, t]) => el('button', { class: ui.filter === k ? 'active' : '', text: t, onclick: e => { ui.filter = k; chips.querySelectorAll('button').forEach(b => b.classList.remove('active')); e.currentTarget.classList.add('active'); paintTable(); } })));
  kpiBox = el('div', { class: 'kpis' }); countEl = el('span', { class: 'sub' });
  tableBody = el('tbody');
  const thead = el('thead', {}, el('tr', {}, COLS.map(c => el('th', { class: c.n ? 'n' : '', 'data-k': c.k, title: 'Click to sort', onclick: () => { if (ui.sk === c.k) ui.dir = -ui.dir; else { ui.sk = c.k; ui.dir = c.s ? 1 : -1; } paintTable(); } }, c.t, el('span', { class: 'ar' })))));
  put(content, head('Shares', 'Every company of the latest price file with its price changes and all details. Click a company for its full picture.'), kpiBox,
    el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', { class: 'ac', style: 'flex:1;min-width:260px' }, search, sug), chips), el('div', { class: 'bar', style: 'margin:8px 0' }, countEl,
      el('span', { class: 'sub', text: 'Updates by itself whenever a price file is uploaded in the Share Value portal.' })), el('div', { class: 'tw' }, el('table', {}, thead, tableBody))));
  if (!data) { loadData().then(() => { paintKpis(); paintTable(); }).catch(showErr); } else { paintKpis(); paintTable(); }
  if (matchMedia('(min-width:900px)').matches) search.focus();
}
function showErr(e) { content.prepend(el('div', { class: 'msg err', text: e.message || String(e) })); }

/* ---------- detail drawer ---------- */
function closeDetail() { if (drawer) { drawer.veil.remove(); drawer.panel.remove(); drawer = null; selSym = null; } }
async function openDetail(sym, refreshOnly) {
  let d; try { d = await api('/api/share?symbol=' + encodeURIComponent(sym)); } catch (e) { if (refreshOnly) return; return alert(e.message); }
  if (refreshOnly && (!drawer || selSym !== sym)) return;       // closed (or another share opened) while the refresh was running
  const r = d.share;
  const top = el('div', {});
  const kv = (l, v) => el('div', {}, el('dt', { text: l }), el('dd', {}, v == null || v === '' ? el('span', { class: 'mut', text: '–' }) : v));
  const dirv = dirOf(r), dp = d.history.length > 1 ? d.history[d.history.length - 2] : null;
  top.append(el('div', {}, el('span', { class: 'bigpx', text: r.last != null ? '₹ ' + num(r.last) : '–' }),
      r.netChg != null ? el('span', { class: 'bigchg ' + tone(r.netChg), text: `${sgn(r.netChg)} (${sgnp(r.pctChng)})` }) : null,
      el('div', { class: 'sub', text: r.status === 'LISTED' ? `From the Excel file uploaded ${dt(d.upload && d.upload.UploadedAt)}${r.quoteTime ? ' · quote time ' + r.quoteTime : ''}` : `Last recorded price${r.lastAt ? ' of ' + dt(r.lastAt) : ''}${r.delistedOn ? ' · delisted ' + dt(r.delistedOn, false) : ''}` })));
  if (r.lo52 != null && r.hi52 != null && r.hi52 > r.lo52 && r.last != null) {
    const p = Math.max(0, Math.min(100, (r.last - r.lo52) / (r.hi52 - r.lo52) * 100));
    top.append(el('div', { class: 'range', title: '52-week range' }, el('i', { style: `left:calc(${p}% - 2px)` }), el('span', { style: 'left:0', text: '52w low ' + num(r.lo52) }), el('span', { style: 'right:0', text: '52w high ' + num(r.hi52) })));
  }
  top.append(el('h3', { text: 'Price at every upload', style: 'margin:18px 0 6px;font-size:14px;color:#a8581a' }), lineChart(d.history));
  if (r.sincePrev != null) top.append(el('div', { class: 'sub', text: `Since the previous upload: ${sgn(r.sincePrev)} (${sgnp(r.sincePrevPct)})` }));
  const extra = Object.entries(r.extra || {}).map(([k, v]) => kv(k, String(v)));
  top.append(el('h3', { text: 'All details', style: 'margin:18px 0 8px;font-size:14px;color:#a8581a' }), el('dl', { class: 'kv' },
    kv('Status', r.status), kv('Symbol', r.symbol), kv('ISIN', r.isin), kv('Name in Excel file', r.excelName), kv('Uploaded (date & time)', r.uploadedAt ? dt(r.uploadedAt) : null), kv('Quote time', r.quoteTime), kv('Cap type', r.capType), kv('Open', r.open != null ? num(r.open) : null), kv('Prev close', r.prevClose != null ? num(r.prevClose) : null),
    kv('Day high', r.high != null ? num(r.high) : null), kv('Day low', r.low != null ? num(r.low) : null), kv('Volume', r.volume != null ? num(r.volume, 0) : null), kv('Market cap', r.mktCap != null ? num(r.mktCap, 0) : null),
    kv('% change (day)', r.pctChng != null ? sgnp(r.pctChng) : null), kv('7 day %', r.pct7d != null ? sgnp(r.pct7d) : null), kv('30 day %', r.pct30d != null ? sgnp(r.pct30d) : null), kv('1 year %', r.pctYr != null ? sgnp(r.pctYr) : null),
    kv('30 day close', r.cls30d != null ? num(r.cls30d) : null), kv('52w high', r.hi52 != null ? `${num(r.hi52)}${r.hi52Date ? ' (' + dt(r.hi52Date, false) + ')' : ''}` : null), kv('52w low', r.lo52 != null ? `${num(r.lo52)}${r.lo52Date ? ' (' + dt(r.lo52Date, false) + ')' : ''}` : null),
    kv('Delivery %', r.delivPct != null ? num(r.delivPct, 1) : null), kv('1 month delivery %', r.deliv1mPct != null ? num(r.deliv1mPct, 1) : null), extra));
  const rec = d.history.slice(-8).reverse();
  if (rec.length > 1) top.append(el('h3', { text: 'Recent uploads', style: 'margin:18px 0 6px;font-size:14px;color:#a8581a' }), el('table', {}, el('thead', {}, el('tr', {}, ['Upload date', 'Last (₹)', 'Change vs earlier'].map((t, i) => el('th', { class: i ? 'n' : '', text: t, style: 'position:static;cursor:default' })))),
    el('tbody', {}, rec.map((h, i) => { const o = rec[i + 1], ch = o && o.last ? (h.last - o.last) / o.last * 100 : null; return el('tr', { style: 'cursor:default' }, el('td', { text: dt(h.at) }), el('td', { class: 'n', text: num(h.last) }), el('td', { class: 'n ' + tone(ch), text: ch == null ? '–' : sgnp(ch) })); }))));
  if (refreshOnly && drawer && selSym === sym) { put(drawer.top, ...top.childNodes); drawer.title.textContent = r.name; return; }
  closeDetail(); selSym = sym;
  const veil = el('div', { class: 'veil', onclick: closeDetail }), liveBox = el('div', {}), newsBox = el('div', {});
  const title = el('h3', { text: r.name });
  const panel = el('aside', { class: 'drawer', role: 'dialog', 'aria-label': r.name }, el('div', { class: 'dh' }, el('div', {}, title, el('small', { text: r.symbol })), el('button', { class: 'btn alt sm', text: 'Close ✕', onclick: closeDetail })),
    el('div', { class: 'db' }, top, liveBox, newsBox));
  document.body.append(veil, panel); drawer = { veil, panel, top, title };
  if (r.status === 'LISTED') { loadLive(r, liveBox); }
  loadNews(r, newsBox);
}
async function loadLive(r, box) {
  put(box, el('h3', { text: 'Live quote (internet)', style: 'margin:18px 0 6px;font-size:14px;color:#a8581a' }), el('div', { class: 'sub', text: 'Loading…' }));
  try {
    const d = await api('/api/live?symbol=' + encodeURIComponent(r.symbol)), q = d.quote;
    put(box, el('h3', { text: 'Live quote (internet)', style: 'margin:18px 0 6px;font-size:14px;color:#a8581a' }),
      el('div', {}, el('span', { class: 'bigpx', style: 'font-size:22px', text: `${q.currency === 'INR' || !q.currency ? '₹ ' : q.currency + ' '}${num(q.price)}` }), q.change != null ? el('span', { class: 'bigchg ' + tone(q.change), text: `${sgn(q.change)} (${sgnp(q.pct)})` }) : null),
      r.last != null && q.price ? el('div', { class: 'sub', text: `Price file ${num(r.last)} · difference ${sgnp((q.price - r.last) / r.last * 100)}` }) : null,
      el('div', { class: 'sub', text: `${d.source}${q.time ? ' · ' + local(q.time) : ''}${d.stale ? ' · showing the last answer, the source is not reachable now' : ''} - the price file above is what the bank uses.` }));
  } catch (e) { put(box, el('h3', { text: 'Live quote (internet)', style: 'margin:18px 0 6px;font-size:14px;color:#a8581a' }), el('div', { class: 'sub', text: e.status === 404 ? 'No live quote for this symbol.' : e.message })); }
}
async function loadNews(r, box) {
  const h = el('h3', { text: 'Latest news', style: 'margin:18px 0 6px;font-size:14px;color:#a8581a' });
  put(box, h, el('div', { class: 'sub', text: 'Loading…' }));
  try { const d = await api('/api/news?company=' + encodeURIComponent(r.name)); put(box, h, newsList(d, 6)); }
  catch (e) { put(box, h, el('div', { class: 'sub', text: e.message })); }
}
const newsList = (d, max) => d.items.length ? el('ul', { class: 'news' }, d.items.slice(0, max).map(n => el('li', {}, el('a', { href: n.link, target: '_blank', rel: 'noopener noreferrer', text: n.title }), el('small', { text: `${n.source || ''}${n.at ? ' · ' + ago(n.at) : ''}` })))) : el('div', { class: 'sub', text: 'No recent headlines found.' });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeDetail();
  if (e.key === '/' && tab === 'shares' && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) { const i = document.querySelector('input[type=search]'); if (i) { e.preventDefault(); i.focus(); } }
});

/* ---------- tab 2: market ---------- */
let tilesBox = null;
function marketTab() {
  tilesBox = el('div', {}); moversBox = el('div', {});
  put(content, head('Market', 'Indices, currency and commodities from the internet, and how your own price file moved.'), tilesBox, moversBox);
  paintMovers(); loadMarket(); timers.push(setInterval(loadMarket, 60000));
  if (!data) loadData().then(paintMovers).catch(() => {});
}
async function loadMarket() {
  if (!tilesBox) return;
  try {
    const d = await api('/api/market'), groups = [...new Set(d.items.map(i => i.group))];
    put(tilesBox, el('div', { class: 'bar' }, el('div', { class: 'sub', text: `Source: ${d.source} · read ${local(d.fetchedAt)} · refreshes every minute${d.demo ? '' : ' · may be delayed'}` })),
      d.stale ? el('div', { class: 'msg warn', text: `The internet source did not answer (${d.error}). Showing the last answer.` }) : null,
      groups.map(g => el('div', { class: 'panel' }, el('h3', { text: g }), el('div', { class: 'tiles' }, d.items.filter(i => i.group === g).map(tile)))));
  } catch (e) { put(tilesBox, el('div', { class: 'msg ' + (e.offline ? 'info' : 'warn'), text: e.message }), el('button', { class: 'btn alt sm', text: 'Try again', onclick: loadMarket })); }
}
function tile(i) {
  if (!i.ok) return el('div', { class: 'tile bad' }, el('div', { class: 'l', text: i.label }), el('div', { class: 'sub', text: 'No quote: ' + i.error }));
  return el('div', { class: 'tile ' + tone(i.change) }, el('div', { class: 'l', text: i.label }), el('div', { class: 'p', text: num(i.price) }),
    el('div', { class: 'c ' + tone(i.change), text: i.change != null ? `${sgn(i.change)} (${sgnp(i.pct)})` : '' }), spark(i.spark, 190, 34, !(i.change < 0)), el('small', { text: i.time ? 'as of ' + local(i.time) : '' }));
}
function paintMovers() {
  if (!moversBox) return; if (!data) return put(moversBox, );
  const s = data.summary, tot = s.advances + s.declines + s.unchanged || 1, mv = m => el('div', { class: 'mover', onclick: () => { tab = 'shares'; clearTimers(); document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('active', b.dataset.tab === 'shares')); show(); openDetail(m.symbol); } }, el('span', { text: m.name }), el('span', { class: tone(m.pct), text: `${num(m.last)}  ${sgnp(m.pct)}` }));
  put(moversBox, el('div', { class: 'panel' }, el('h3', { text: 'Your Excel file' }), el('div', { class: 'sub', text: data.upload ? `Upload #${data.upload.UploadId} of ${dt(data.upload.UploadedAt)} · ${s.listed} priced companies` : 'No price file uploaded yet' }),
    el('div', { class: 'advbar', title: 'gainers / unchanged / losers' }, el('i', { style: `width:${s.advances / tot * 100}%;background:#2e9e5b` }), el('i', { style: `width:${s.unchanged / tot * 100}%;background:#d9c7b6` }), el('i', { style: `width:${s.declines / tot * 100}%;background:#d64533` })),
    el('div', { class: 'sub', text: `${s.advances} up · ${s.unchanged} unchanged · ${s.declines} down` }),
    el('div', { class: 'split', style: 'margin-top:12px' }, el('div', {}, el('h3', { text: 'Top gainers' }), s.topGainers.length ? s.topGainers.map(mv) : el('div', { class: 'sub', text: 'None' })), el('div', {}, el('h3', { text: 'Top losers' }), s.topLosers.length ? s.topLosers.map(mv) : el('div', { class: 'sub', text: 'None' })))));
}

/* ---------- tab 3: news ---------- */

/* ---------- tab: BSE (the BSE sheet of the latest Excel file; shown for information - prices come from the NSE sheet first) ---------- */
function bseTab() {
  const box = el('div'), q = el('input', { class: 'in', type: 'search', placeholder: 'Search the BSE sheet - name, symbol or ISIN…', autocomplete: 'off' }); let d = null;
  const paint = () => {
    if (!d) return; const t = q.value.trim().toLowerCase(), toks = t.split(/\s+/).filter(Boolean);
    const rows = d.rows.filter(r => { const hay = `${r.name} ${r.symbol} ${r.isin || ''}`.toLowerCase(); return toks.every(x => hay.includes(x)); });
    const idx = d.indices.map(i => el('div', { class: 'kpi' }, el('small', { text: i.name }), el('b', { text: num(i.last) }), el('span', { class: i.pctChng < 0 ? 'dn' : 'up', text: `${sgn(i.netChg)} (${sgnp(i.pctChng)})` })));
    const H = [['Company', 's'], ['ISIN', 's'], ['Symbol', 's'], ['Last (₹)', 'n'], ['Net chg', 'n'], ['% chg', 'n'], ['1y %', 'n'], ['Prev close', 'n'], ['Open', 'n'], ['High', 'n'], ['Low', 'n'], ['Volume', 'n'], ['Quote time', 's'], ['Uploaded (date & time)', 's']];
    put(box, el('div', { class: 'kpis' }, idx), el('div', { class: 'sub', text: `Showing ${rows.length} of ${d.rows.length}` }), el('div', { class: 'tw' }, el('table', {}, el('thead', {}, el('tr', {}, H.map(([t2, k]) => el('th', { class: k === 'n' ? 'n' : '', text: t2, style: 'cursor:default' })))),
      el('tbody', {}, rows.map(r => el('tr', { style: 'cursor:default' }, el('td', { text: r.name }), el('td', {}, el('span', { class: 'isin' + (r.isin ? '' : ' none'), text: r.isin || 'ISIN not available' })), el('td', { text: r.symbol }), el('td', { class: 'n', text: num(r.last) }), el('td', { class: 'n ' + (r.netChg < 0 ? 'dn' : r.netChg > 0 ? 'up' : ''), text: sgn(r.netChg) }), el('td', { class: 'n ' + (r.pctChng < 0 ? 'dn' : r.pctChng > 0 ? 'up' : ''), text: sgnp(r.pctChng) }),
        el('td', { class: 'n ' + (r.pctYr < 0 ? 'dn' : r.pctYr > 0 ? 'up' : ''), text: sgnp(r.pctYr) }), el('td', { class: 'n', text: num(r.prevClose) }), el('td', { class: 'n', text: num(r.open) }), el('td', { class: 'n', text: num(r.high) }), el('td', { class: 'n', text: num(r.low) }), el('td', { class: 'n', text: num(r.volume, 0) }), el('td', { text: r.quoteTime || '' }), el('td', { text: dt(r.uploadedAt) })))))));
  };
  q.addEventListener('input', debounce(paint, 90));
  put(content, head('BSE', 'The BSE sheet of the latest Excel file. Shown for information: the price of a share that is on both sheets is taken from the NSE sheet.'), el('div', { class: 'panel' }, q, box));
  api('/api/bse').then(x => { d = x; if (x.notReady) put(box, el('div', { class: 'msg warn', text: 'The BSE rows are not stored yet: run sql\\40_isin_company_master.sql and upload the Excel file in the Share Value portal.' })); else if (!x.upload) put(box, el('div', { class: 'sub', text: 'No file uploaded yet.' })); else if (!x.rows.length) put(box, el('div', { class: 'sub', text: 'The latest upload has no BSE sheet.' })); else paint(); }).catch(showErr);
}
function newsTab() {
  const out = el('div', {}); ui.topic = ui.topic || (meta.topics[0] && meta.topics[0].key);
  const box = el('input', { class: 'in', type: 'search', placeholder: 'Search the news for anything - a company, RBI, gold…', value: ui.newsQ });
  const chips = el('div', { class: 'chips' }, meta.topics.map(t => el('button', { class: !ui.newsQ && ui.topic === t.key ? 'active' : '', text: t.label, onclick: () => { ui.topic = t.key; ui.newsQ = ''; box.value = ''; paint(); } })));
  const paint = async () => {
    chips.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', !ui.newsQ && meta.topics[i].key === ui.topic));
    put(out, el('div', { class: 'sub', text: 'Loading headlines…' }));
    try { const d = await api('/api/news?' + (ui.newsQ ? 'q=' + encodeURIComponent(ui.newsQ) : 'topic=' + ui.topic));
      put(out, el('div', { class: 'sub', text: `Source: ${d.source} · read ${local(d.fetchedAt)} · opens the publisher's own page` }), d.stale ? el('div', { class: 'msg warn', text: `The internet source did not answer (${d.error}). Showing the last answer.` }) : null, el('div', { class: 'panel' }, newsList(d, 30))); }
    catch (e) { put(out, el('div', { class: 'msg ' + (e.offline ? 'info' : 'warn'), text: e.message }), el('button', { class: 'btn alt sm', text: 'Try again', onclick: paint })); }
  };
  const run = () => { ui.newsQ = box.value.trim(); paint(); };
  box.addEventListener('keydown', e => { if (e.key === 'Enter') run(); });
  put(content, head('News', 'Latest headlines from the internet.'), el('div', { class: 'panel' }, el('div', { class: 'bar' }, el('div', { style: 'flex:1;min-width:240px;display:flex;gap:8px' }, box, el('button', { class: 'btn', text: 'Search', onclick: run })), chips)), out);
  paint(); timers.push(setInterval(paint, 300000));
}

/* ---------- start ---------- */
(async function boot() {
  try { await loadData(); shell(); startLive(); }
  catch (e) { put(root, el('div', { class: 'content' }, el('h2', { class: 'page', text: BANK }), el('div', { class: 'msg err', text: e.message }), el('button', { class: 'btn', text: 'Try again', onclick: () => location.reload() }))); }
})();
})();
