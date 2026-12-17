// Password hashing with a bounded number of checks running at once. bcrypt is deliberately slow (CPU); when many people sign in at the
// same moment they now queue in order (first come, first served) instead of all slowing down together, and ordinary requests keep flowing.
const bcrypt = require('bcryptjs');
const cfg = require('./config');

let running = 0;
const waiting = [];
function slot() {
  return new Promise((resolve, reject) => {
    if (running < cfg.hashConcurrency) { running++; resolve(); }
    else if (waiting.length >= cfg.hashQueueMax) reject(Object.assign(new Error('Sign-in queue is full'), { busy: true }));
    else waiting.push(resolve);
  });
}
function release() { const next = waiting.shift(); if (next) next(); else running--; }
async function guarded(fn) { await slot(); try { return await fn(); } finally { release(); } }

module.exports = {
  compare: (plain, hash) => guarded(() => bcrypt.compare(plain, hash)),
  hash: plain => guarded(() => bcrypt.hash(plain, cfg.bcryptCost)),
  // Existing hashes made at another cost are upgraded / downgraded transparently at the user's next successful sign-in.
  needsRehash: hash => { try { return bcrypt.getRounds(String(hash).trim()) !== cfg.bcryptCost; } catch { return false; } },
  DUMMY_HASH: bcrypt.hashSync('not-a-real-password', cfg.bcryptCost), // equalises timing for unknown User Codes
  queueLength: () => waiting.length
};
