// Local persistence: small prefs in localStorage, wardrobe images in IndexedDB. Nothing leaves the device.
const KEY = 'dreamroom.v1.';
export function getPref(k, fallback) { try { const v = localStorage.getItem(KEY + k); return v ? JSON.parse(v) : fallback; } catch { return fallback; } }
export function setPref(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch { /* private mode */ } }

let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('dreamroom', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('wardrobe', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction('wardrobe', mode); const s = t.objectStore('wardrobe'); const out = fn(s); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); });
}
export const wardrobeAll = () => tx('readonly', s => s.getAll()).catch(() => []);
export const wardrobePut = item => tx('readwrite', s => s.put(item)).catch(e => console.warn(e));
export const wardrobeDel = id => tx('readwrite', s => s.delete(id)).catch(e => console.warn(e));
