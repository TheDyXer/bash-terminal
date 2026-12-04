// The browser's copy of the project folder: IndexedDB when the browser gives it, else a Map that lives as long as the page.
// Database "bash", version 1, one object store "project": key = path, value = the text, or null for a folder.

const done = (req) => new Promise((ok, fail) => { req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error); });

/** The project as the browser keeps it. idb: the IndexedDB factory (a parameter, so a test can hand in one that fails).
 *  -> { lasting, all(), put(path, text), del(path), clear(), close(), onfall }
 *  lasting: false when IndexedDB cannot be used; the store is then a Map that lives as long as the page.
 *  all(): Promise<Map<path, value>>   (a value as it was stored: the text, null for a folder, or another build's record)
 *  put, del, clear: Promise<void>, never reject: a write the browser refuses (storage full), or a newer page that wants
 *  the database, switches to the Map, sets lasting = false and calls onfall(). An open that does not answer within
 *  limit ms is given up: the Map from the start. close(): the connection goes, the Map stays (a tab that keeps nothing). */
export async function openStore(idb = globalThis.indexedDB, limit = 5000) {
  // The Map always mirrors the database, so a refused write loses nothing: what was put stays in it.
  const mem = new Map();
  let db = null, req = null, gaveUp = false;
  // made before the open: a newer page that asks for the database during the first read finds it there
  const store = { lasting: false, all: async () => new Map(mem), put, del, clear, onfall: null, close() { try { db?.close(); } catch {} db = null; } };
  const open = async () => {
    req = idb.open("bash", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("project");
    const got = await done(req);
    if (gaveUp) return got.close();
    db = got;
    db.onversionchange = () => fallBack();      // a newer page asks for the database: this tab steps aside and keeps in memory
    const os = db.transaction("project").objectStore("project");
    const [keys, values] = await Promise.all([done(os.getAllKeys()), done(os.getAll())]);
    if (!gaveUp) keys.forEach((k, i) => mem.set(k, values[i]));
  };
  try {
    const opening = open();
    opening.catch(() => {});      // what it does after it was given up is no one's business
    await Promise.race([opening, new Promise((_, no) => setTimeout(() => no(new Error("no answer")), limit))]);
  } catch {
    gaveUp = true;
    if (req) req.onsuccess = () => { try { req.result.close(); } catch {} };      // a late answer is closed at once
    try { db?.close(); } catch {}
    db = null;
    mem.clear();
  }

  store.lasting = !!db;

  // the change is already in the Map; a refusal of the database only ends the database's part
  function write(change) {
    if (!db) return Promise.resolve();
    return new Promise((ok) => {
      try {
        const tx = db.transaction("project", "readwrite");
        change(tx.objectStore("project"));
        tx.oncomplete = () => ok();
        tx.onerror = tx.onabort = () => { fallBack(); ok(); };
      } catch { fallBack(); ok(); }
    });
  }
  function fallBack() {
    if (!db) return;
    try { db.close(); } catch {}
    db = null;
    store.lasting = false;
    store.onfall?.();
  }
  function put(path, text) { mem.set(path, text); return write((os) => os.put(text, path)); }
  function del(path) { mem.delete(path); return write((os) => os.delete(path)); }
  function clear() { mem.clear(); return write((os) => os.clear()); }
  return store;
}
