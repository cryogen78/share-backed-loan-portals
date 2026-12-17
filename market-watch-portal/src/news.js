// NEWS SECTION - headlines from Google News RSS (no key). Only the headline, the publisher, the time and the link are kept; the article opens on its own site.
const cfg = require('./config');
const { get, cached } = require('./net');
const SOURCE = 'Google News';
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = s => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => { if (e[0] === '#') { const c = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(c); } catch { return m; } } return ENT[e.toLowerCase()] != null ? ENT[e.toLowerCase()] : m; });
const tag = (xml, name) => { const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i').exec(xml); if (!m) return null; const v = m[1].trim(), c = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(v); return decode(c ? c[1] : v).trim(); };
function parseRss(xml) {
  const items = [], seen = new Set();
  for (const m of String(xml).matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const it = m[1]; let title = tag(it, 'title'), link = tag(it, 'link'); const src = tag(it, 'source'), pub = tag(it, 'pubDate');
    if (!title || !link || !/^https?:\/\//i.test(link)) continue;
    if (src && title.endsWith(' - ' + src)) title = title.slice(0, -(src.length + 3));          // Google News adds " - Publisher" to every title
    const k = title.toLowerCase(); if (seen.has(k)) continue; seen.add(k);
    const t = pub ? new Date(pub) : null;
    items.push({ title, link, source: src || null, at: t && !isNaN(t) ? t.toISOString() : null });
  }
  items.sort((a, b) => (b.at || '').localeCompare(a.at || ''));
  return items;
}
const feedUrl = text => `https://news.google.com/rss/search?q=${encodeURIComponent(text)}&hl=en-IN&gl=IN&ceid=IN:en`;
async function search(text, limit = 25) {
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!t) { const e = new Error('Nothing to search for.'); e.status = 400; throw e; }
  return cached('news:' + t.toLowerCase(), cfg.newsTtlMs, async () => ({ items: parseRss(await get(feedUrl(t + ' when:7d'), 'application/rss+xml, application/xml, text/xml')).slice(0, limit), source: SOURCE, fetchedAt: new Date().toISOString(), query: t }));
}
const topic = key => { const t = cfg.topics.find(x => x.key === key); if (!t) { const e = new Error('Unknown news topic.'); e.status = 400; throw e; } return search(t.query, 30); };
// news about one company: its name (without Ltd / Limited) in quotes
const companyQuery = name => `"${String(name).replace(/\b(ltd|limited|pvt|private|inc|corp|corporation)\b\.?/gi, '').replace(/["']/g, '').replace(/\s+/g, ' ').trim()}" share`;
module.exports = { search, topic, parseRss, companyQuery, SOURCE };
