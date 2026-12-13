/**
 * Kleiner Schlüssel-Wert-Speicher für die Offline-Kopie der Projekte: IndexedDB im Browser, sonst (Tests,
 * private Fenster ohne IndexedDB) im Arbeitsspeicher. Werte werden als strukturierte Klone abgelegt.
 */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
}

export function memoryKV(): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async <T,>(k: string) => (data.has(k) ? (structuredClone(data.get(k)) as T) : undefined),
    set: async (k, v) => { data.set(k, structuredClone(v)); },
  };
}

const DB = 'allplan-projects';
const STORE = 'kv';

/** IndexedDB, falls vorhanden und benutzbar; sonst Speicher (Daten gehen beim Neuladen verloren). */
export function defaultKV(): KV {
  if (typeof indexedDB === 'undefined') return memoryKV();
  let dbp: Promise<IDBDatabase> | null = null;
  const fallback = memoryKV();
  let broken = false;
  const open = () => (dbp ??= new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
    r.onblocked = () => rej(new Error('IndexedDB blockiert'));
  }));
  const tx = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> => {
    const db = await open();
    return new Promise<T>((res, rej) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => res(req.result as T);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  return {
    async get<T>(k: string) {
      if (broken) return fallback.get<T>(k);
      try { return (await tx<T | undefined>('readonly', s => s.get(k))) ?? undefined; } catch { broken = true; return fallback.get<T>(k); }
    },
    async set(k, v) {
      if (broken) return fallback.set(k, v);
      try { await tx('readwrite', s => s.put(v, k)); } catch { broken = true; await fallback.set(k, v); }
    },
  };
}
