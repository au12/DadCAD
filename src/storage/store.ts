// Project storage: IndexedDB first (works offline), mirrored to the DadCAD server when reachable.
import { createStore, get, set, del, keys } from "idb-keyval";
import type { CadDoc } from "../core/types";

const db = createStore("dadcad", "projects");
const meta = createStore("dadcad-meta", "kv");

export interface ProjectInfo { id: string; name: string; modified: number; thumbnail?: string; location: "local" | "server" | "both"; deleted?: boolean }

const API = (p: string) => new URL(`api/${p}`, document.baseURI).toString();

export interface SyncStatus { online: boolean; syncing: boolean; error?: string; /** parts on this device only (the server hasn't the latest) */ localOnly?: number; persisted?: boolean | null }

export class Store {
  serverOk = false;
  onStatus: (s: SyncStatus) => void = () => {};
  private syncing = 0;
  /** parts saved here the server hasn't got the latest of yet */
  private unsynced = new Set<string>();
  /** asked the browser to keep this site's storage (once): it may clear it when the device runs low, and Safari can
   *  after a week unused when the app isn't installed */
  persisted: boolean | null = null;
  private async keepStorage() {
    if (this.persisted !== null) return;
    this.persisted = false;
    try {
      const st = (navigator as any).storage;
      if (!st?.persist) return;
      this.persisted = (await st.persisted?.()) || (await st.persist());
    } catch { this.persisted = false; }
    this.emit();
  }

  async probe(): Promise<boolean> {
    try {
      const r = await fetch(API("health"), { cache: "no-store" });
      this.serverOk = r.ok;
    } catch { this.serverOk = false; }
    this.emit();
    return this.serverOk;
  }
  private emit(error?: string) { this.onStatus({ online: this.serverOk, syncing: this.syncing > 0, error, localOnly: this.unsynced.size, persisted: this.persisted }); }
  /** is this part's latest on the server? */
  onServer(id: string) { return this.serverOk && !this.unsynced.has(id); }

  async list(): Promise<ProjectInfo[]> {
    const out = new Map<string, ProjectInfo>();
    for (const k of (await keys(db)) as string[]) {
      const d = (await get(k, db)) as CadDoc | undefined;
      if (d) out.set(d.id, { id: d.id, name: d.name, modified: d.modified, thumbnail: d.thumbnail, location: "local" });
    }
    const tomb = ((await get("tombstones", meta)) as string[] | undefined) ?? [];
    if (this.serverOk || (await this.probe())) {
      try {
        const r = await fetch(API("projects"), { cache: "no-store" });
        if (r.ok) {
          const list = (await r.json()) as { id: string; name: string; modified: number; thumbnail?: string }[];
          for (const p of list) {
            if (tomb.includes(p.id)) continue;
            const l = out.get(p.id);
            if (l) { l.location = "both"; if (p.modified > l.modified) { l.modified = p.modified; l.name = p.name; l.thumbnail = p.thumbnail ?? l.thumbnail; } }
            else out.set(p.id, { ...p, location: "server" });
          }
        }
      } catch { /* offline */ }
    }
    return [...out.values()].sort((a, b) => b.modified - a.modified);
  }

  async load(id: string): Promise<CadDoc | null> {
    const local = (await get(id, db)) as CadDoc | undefined;
    if (this.serverOk) {
      try {
        const r = await fetch(API(`projects/${encodeURIComponent(id)}`), { cache: "no-store" });
        if (r.ok) {
          const remote = (await r.json()) as CadDoc;
          if (!local || remote.modified > local.modified) { await set(id, remote, db); return remote; }
        }
      } catch { /* offline */ }
    }
    return local ?? null;
  }

  /** Save locally right away; push to the server in the background. */
  async save(doc: CadDoc): Promise<void> {
    await set(doc.id, doc, db);
    await set("lastOpen", doc.id, meta);
    this.unsynced.add(doc.id);
    void this.keepStorage();
    this.emit();
    this.push(doc);
  }
  private pushTimers = new Map<string, number>();
  private push(doc: CadDoc) {
    const prev = this.pushTimers.get(doc.id); if (prev) clearTimeout(prev);
    this.pushTimers.set(doc.id, window.setTimeout(async () => {
      this.pushTimers.delete(doc.id);
      if (!this.serverOk && !(await this.probe())) return;
      this.syncing++; this.emit();
      try {
        const latest = ((await get(doc.id, db)) as CadDoc) ?? doc;
        const r = await fetch(API(`projects/${encodeURIComponent(doc.id)}`), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(latest) });
        if (!r.ok) throw new Error(`Server said ${r.status}`);
        // (unless it was saved again meanwhile: that save pushes in its turn)
        const now = (await get(doc.id, db)) as CadDoc | undefined;
        if (!now || now.modified === latest.modified) this.unsynced.delete(doc.id);
        this.syncing--; this.emit();
      } catch (e: any) { this.syncing--; this.serverOk = false; this.emit(String(e?.message ?? e)); }
    }, 1200));
  }

  /** upload right now (used before sharing so the link has the latest version) */
  async pushNow(doc: CadDoc): Promise<boolean> {
    const t = this.pushTimers.get(doc.id); if (t) { clearTimeout(t); this.pushTimers.delete(doc.id); }
    if (!this.serverOk && !(await this.probe())) return false;
    try {
      const r = await fetch(API(`projects/${encodeURIComponent(doc.id)}`), { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(doc) });
      if (r.ok) { this.unsynced.delete(doc.id); this.emit(); }
      return r.ok || r.status === 409;
    } catch { return false; }
  }
  // ---- share links (need the server)
  private async shareCall(id: string, method: "GET" | "POST" | "DELETE"): Promise<string | null> {
    const r = await fetch(API(`projects/${encodeURIComponent(id)}/share`), { method, cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? `Server said ${r.status}`);
    const j = await r.json();
    return j.token ?? null;
  }
  shareToken(id: string) { return this.shareCall(id, "GET"); }
  createShare(id: string) { return this.shareCall(id, "POST"); }
  async stopSharing(id: string) { await this.shareCall(id, "DELETE"); }
  /** the read-only part behind a share link */
  async fetchShared(token: string): Promise<CadDoc> {
    const r = await fetch(API(`shared/${encodeURIComponent(token)}`), { cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? "That link doesn't work any more");
    return (await r.json()) as CadDoc;
  }

  async remove(id: string) {
    await del(id, db);
    const tomb = ((await get("tombstones", meta)) as string[] | undefined) ?? [];
    if (this.serverOk) {
      try { await fetch(API(`projects/${encodeURIComponent(id)}`), { method: "DELETE" }); return; } catch { /* fallthrough */ }
    }
    tomb.push(id); await set("tombstones", tomb, meta);
  }

  async lastOpen(): Promise<string | undefined> { return (await get("lastOpen", meta)) as string | undefined; }
  async getSetting<T>(k: string, d: T): Promise<T> { return ((await get("set:" + k, meta)) as T | undefined) ?? d; }
  async setSetting<T>(k: string, v: T) { await set("set:" + k, v, meta); }

  /** Push every local project the server doesn't have (after coming back online). */
  async syncAll() {
    if (!(await this.probe())) return;
    for (const k of (await keys(db)) as string[]) { const d = (await get(k, db)) as CadDoc; if (d) this.push(d); }
    const tomb = ((await get("tombstones", meta)) as string[] | undefined) ?? [];
    for (const id of tomb) { try { await fetch(API(`projects/${encodeURIComponent(id)}`), { method: "DELETE" }); } catch { /* */ } }
    await set("tombstones", [], meta);
  }
}
