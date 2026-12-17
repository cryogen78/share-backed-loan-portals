// Optional: run several copies (workers) of the portal so password checks and requests use several CPU cores.
// Set WORKERS=3 (for example) in .env and start this file instead of server.js:   node src/cluster.js   (the Windows service does this).
// A worker that crashes is replaced automatically. Sessions live in SQL Server, so any worker can serve any user.
require('dotenv').config();
const cluster = require('cluster');
const cfg = require('./config');

if (cfg.workers <= 1) { require('./server').start(); }
else if (cluster.isPrimary) {
  console.log(`Portal primary ${process.pid}: starting ${cfg.workers} workers`);
  let stopping = false; const recent = [];
  const spawn = () => cluster.fork();
  for (let i = 0; i < cfg.workers; i++) spawn();
  cluster.on('exit', (w, code, signal) => {
    if (stopping) return;
    console.error(`[cluster] worker ${w.process.pid} stopped (${signal || code}); starting a replacement`);
    const now = Date.now(); recent.push(now); while (recent.length && now - recent[0] > 60000) recent.shift();
    setTimeout(spawn, recent.length > 10 ? 15000 : 1000); // back off if workers keep dying (for example the database is down)
  });
  const stop = () => { stopping = true; for (const w of Object.values(cluster.workers)) w && w.process.kill('SIGTERM'); setTimeout(() => process.exit(0), 12000).unref(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
} else { require('./server').start(); }
