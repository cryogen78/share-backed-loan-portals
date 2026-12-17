// Tiny in-memory cache with "one computation shared by everybody who asks at the same time" (stops a page that many users open at once from
// running the same heavy database work many times). An entry is valid while its version is unchanged and it is younger than ttlMs.
const store = new Map();
async function memo(key, ttlMs, version, fn) {
  const now = Date.now(), e = store.get(key);
  if (e && e.version === version && now - e.at < ttlMs) return e.promise;
  const promise = Promise.resolve().then(fn);
  const entry = { version, at: now, promise };
  store.set(key, entry);
  promise.catch(() => { if (store.get(key) === entry) store.delete(key); });   // never keep a failure
  return promise;
}
const clear = prefix => { for (const k of [...store.keys()]) if (!prefix || k.startsWith(prefix)) store.delete(k); };
module.exports = { memo, clear };
