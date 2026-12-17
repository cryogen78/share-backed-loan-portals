// Adds a "Market Watch ↗" link to the Share Value portal (left menu) and the Share Security portal (top bar).
// It changes only two small places in each portal (public/app.js and public/styles.css), keeps a backup (app.js.before-marketwatch) and can be run again safely.
//   node scripts\apply-portal-links.js D:\share-value-portal D:\share-security-portal [--port=3100]
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), dirs = args.filter(a => !a.startsWith('--')), port = ((args.find(a => a.startsWith('--port=')) || '--port=3100').split('=')[1] || '3100').replace(/\D/g, '') || '3100';
if (!dirs.length) { console.log('Usage: node scripts\\apply-portal-links.js <portal folder> [<portal folder> ...] [--port=3100]'); process.exit(1); }
const HREF = `\`\${location.protocol}//\${location.hostname}:${port}\``;
const CSS = `\n/* MW-LINK: Market Watch button */\n.side a.mwlink{display:block;margin-top:8px;padding:6px 10px;border:1px solid #e2b48a;border-radius:6px;background:#fff;color:var(--ord);text-decoration:none;font-size:12.5px}.side a.mwlink:hover{background:var(--orl)}\n.topbar a.mwlink{display:inline-block;padding:4px 10px;border:1px solid #e2b48a;border-radius:6px;background:#fff;color:var(--ord);text-decoration:none;font-size:13px}.topbar a.mwlink:hover{background:#fff6ec}\n`;
let bad = 0;
for (const dir of dirs) {
  const js = path.join(dir, 'public', 'app.js'), css = path.join(dir, 'public', 'styles.css');
  if (!fs.existsSync(js) || !fs.existsSync(css)) { console.log(`${dir}: not a portal folder (public\\app.js / styles.css missing)`); bad++; continue; }
  let s = fs.readFileSync(js, 'utf8');
  if (s.includes('MW-LINK')) { console.log(`${dir}: already has the Market Watch link - nothing to do`); continue; }
  const a = `el('a', { class: 'mwlink', href: ${HREF}, target: '_blank', rel: 'noopener', text: 'Market Watch ↗' })`;
  let out, kind;
  if (/function shell\(\)/.test(s) && /nav, stampEl,\s*\n\s*el\('div', \{ class: 'me' \}/.test(s)) { kind = 'Share Value (left menu)'; out = s.replace(/nav, stampEl,(\s*\n\s*)el\('div', \{ class: 'me' \}/, (m, ws) => `nav, stampEl, /* MW-LINK */ ${a},${ws}el('div', { class: 'me' }`); }
  else if (s.includes("el('span', { class: 'who', text: `${user.userName} (${user.userCode})` }),")) { kind = 'Share Security (top bar)'; out = s.replace("el('span', { class: 'who', text: `${user.userName} (${user.userCode})` }),", m => `${m}\n    /* MW-LINK */ ${a},`); }
  else { console.log(`${dir}: the menu code was not recognised (the portal was changed?) - no change made. Add the link by hand, see START-HERE.txt`); bad++; continue; }
  fs.writeFileSync(js + '.before-marketwatch', s); fs.writeFileSync(js, out);
  fs.writeFileSync(css + '.before-marketwatch', fs.readFileSync(css)); fs.appendFileSync(css, CSS);
  console.log(`${dir}: link added to ${kind}, opens http://<this server>:${port}`);
}
process.exit(bad ? 1 : 0);
