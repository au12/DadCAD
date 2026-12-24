// Slow results kept between sessions, in IndexedDB (inside the kernel worker): a thread, a knurl, a big boolean is
// read back in a few dozen milliseconds next time instead of being built again. Keys are the engine's 64-bit chain
// keys (they cover every earlier step, the units and the variables), so a stored result is only ever used for
// exactly the same history. Entries are gzipped where the browser can, and the oldest are dropped past a budget.
import type { ShapeStore, Snapshot } from "./engine";

declare const __APP_VERSION__: string;
const DB = "dadcad-shapes";
/** bump when the geometry code changes in a way that makes older results wrong */
const FORMAT = "1";
const STORE = "snaps";
const MAX_ENTRIES = 400;
const MAX_BYTES = 150e6;

function open(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { const db = r.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE).createIndex("at", "at"); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const req = <T>(r: IDBRequest<T>) => new Promise<T>((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

async function pack(s: string): Promise<Blob | string> {
  if (typeof CompressionStream === "undefined") return s;
  return new Response(new Blob([s]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
}
async function unpack(v: Blob | string): Promise<string> {
  if (typeof v === "string") return v;
  return new Response(v.stream().pipeThrough(new DecompressionStream("gzip"))).text();
}

export function idbShapeStore(): ShapeStore | null {
  if (typeof indexedDB === "undefined") return null;
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () => (dbp ??= open());
  const ns = (key: string) => `${FORMAT}/${typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "dev"}/${key}`;
  let puts = 0;
  // (a browser's database can fail to answer at all: Safari's has, after a restart. Whatever the engine is asked waits behind this, so it's given up on, for as
  // long as the page is open)
  let dead = false; const soon = <T>(p: Promise<T | null>): Promise<T | null> => { let t: ReturnType<typeof setTimeout>; return Promise.race([p, new Promise<null>((done) => { t = setTimeout(() => { dead = true; console.warn("the browser's database doesn't answer"); done(null); }, 4000); })]).finally(() => clearTimeout(t)); };
  const prune = async () => {
    const d = await db();
    const tx = d.transaction(STORE, "readwrite");
    const all = await req(tx.objectStore(STORE).index("at").getAll()) as { k: string; at: number; size: number }[];
    let bytes = all.reduce((a, e) => a + (e.size || 0), 0), n = all.length;
    for (const e of all) { // oldest first
      if (n <= MAX_ENTRIES && bytes <= MAX_BYTES) break;
      tx.objectStore(STORE).delete(e.k); n--; bytes -= e.size || 0;
    }
  };
  return {
    async get(key) {
      if (dead) return null;
      return soon((async () => { try {
        const d = await db();
        const k = ns(key);
        const e = await req(d.transaction(STORE, "readonly").objectStore(STORE).get(k)) as { data: Blob | string } | undefined;
        if (!e) return null;
        // touch it so it's kept longer
        try { const tx = d.transaction(STORE, "readwrite"); tx.objectStore(STORE).put({ ...e, at: Date.now() }, k); } catch { /* */ }
        return JSON.parse(await unpack(e.data)) as Snapshot;
      } catch { return null; } })());
    },
    async put(key, snap) {
      if (dead) return;
      const text = JSON.stringify(snap);
      const data = await pack(text);
      const size = typeof data === "string" ? data.length : data.size;
      if (size > 40e6) return; // too big to be worth it
      const d = await db();
      const k = ns(key);
      await req(d.transaction(STORE, "readwrite").objectStore(STORE).put({ k, at: Date.now(), size, data }, k));
      if (++puts % 15 === 0) prune().catch(() => {});
    },
  };
}
