// Project storage: IndexedDB first (works offline), mirrored to the DadCAD server when reachable.
//
// Several devices share one server. Each copy remembers the server's version it was made from (its "base"); a save
// sends it, and the server refuses one whose base it has moved past — another device saved in between, so both
// changed the part. Then nobody's work is thrown away: the app is told (`onConflict`) and asks which to keep.
import { createStore, get, getMany, set, del, keys } from "idb-keyval";
import { uid, type CadDoc } from "../core/types";
import { api, host } from "../native/host";

const db = createStore("dadcad", "projects");
const meta = createStore("dadcad-meta", "kv");

export interface ProjectInfo { id: string; name: string; modified: number; thumbnail?: string; location: "local" | "server" | "both"; deleted?: boolean }

export interface SyncStatus { online: boolean; syncing: boolean; error?: string; /** parts on this device only (the server hasn't the latest) */ localOnly?: number; persisted?: boolean | null }

/** what a save to the server came to */
type PushResult = "ok" | "conflict" | "newer" | "offline" | "error";

export class Store {
  serverOk = false;
  onStatus: (s: SyncStatus) => void = () => {};
  /** another device saved this part since this copy was made, and this copy has changes of its own too */
  onConflict: (id: string) => void = () => {};
  private syncing = 0;
  /** parts saved here the server hasn't got the latest of yet */
  private unsynced = new Set<string>();
  /** the server's version each part here was last in step with (kept on the device, as `base:<id>`) */
  private bases = new Map<string, number>();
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

  /** in the app: the web view's storage was cleared (the phone may, when it runs low), and the app's own files have the parts */
  async restore() {
    if (!host || (await keys(db)).length) return;
    for (const id of await host.kept().catch(() => [])) { try { const d = JSON.parse(await host.keptOne(id)) as CadDoc; if (d?.format === "dadcad") await this.put(d); } catch { /* not a part */ } }
  }

  async probe(): Promise<boolean> {
    if (host && !host.server) { this.serverOk = false; this.emit(); return false; }
    try {
      const r = await api("health", { cache: "no-store" });
      this.serverOk = r.ok;
    } catch { this.serverOk = false; }
    this.emit();
    return this.serverOk;
  }
  private emit(error?: string) { this.onStatus({ online: this.serverOk, syncing: this.syncing > 0, error, localOnly: this.unsynced.size, persisted: this.persisted }); }
  /** is this part's latest on the server? */
  onServer(id: string) { return this.serverOk && !this.unsynced.has(id); }
  /** does this device have changes to this part the server hasn't got? */
  hasUnsynced(id: string) { return this.unsynced.has(id) || this.pushTimers.has(id) || this.flights.has(id); }

  // ---- the version each part here was made from
  async baseOf(id: string): Promise<number | undefined> {
    if (!this.bases.has(id)) { const b = (await get("base:" + id, meta)) as number | undefined; if (b != null) this.bases.set(id, b); }
    return this.bases.get(id);
  }
  private async setBase(id: string, modified: number) {
    this.bases.set(id, modified);
    try { await set("base:" + id, modified, meta); } catch { /* a nicety */ }
  }

  // ---- the parts list's card for each part here (`idx:<id>`): opening Your parts read every whole part — megabytes
  // each, with printed versions, photos and imported files — just for a name and a picture
  private async putCard(d: CadDoc) { try { await set("idx:" + d.id, { id: d.id, name: d.name, modified: d.modified, thumbnail: d.thumbnail }, meta); } catch { /* a nicety */ } }
  /** writes a part here, and its card */
  private async put(d: CadDoc) { await set(d.id, d, db); await this.putCard(d); }

  async list(): Promise<ProjectInfo[]> {
    const out = new Map<string, ProjectInfo>();
    const ids = (await keys(db)) as string[];
    const cards = await getMany(ids.map((k) => "idx:" + k), meta) as ({ id: string; name: string; modified: number; thumbnail?: string } | undefined)[];
    for (let i = 0; i < ids.length; i++) {
      let c = cards[i];
      // (a part saved before cards were kept: read once, and its card written)
      if (!c) { const d = (await get(ids[i], db)) as CadDoc | undefined; if (!d) continue; await this.putCard(d); c = { id: d.id, name: d.name, modified: d.modified, thumbnail: d.thumbnail }; }
      out.set(c.id, { ...c, location: "local" });
    }
    const tomb = ((await get("tombstones", meta)) as string[] | undefined) ?? [];
    if (this.serverOk || (await this.probe())) {
      try {
        const r = await api("projects", { cache: "no-store" });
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

  /**
   * A part to open: the newer of this device's copy and the server's. If both changed since they were last in step
   * (this device's changes never reached the server, and another device saved meanwhile), this device's copy is kept
   * as a part of its own — "… (this device)" — and the server's is opened; `kept` says so.
   */
  async load(id: string): Promise<CadDoc | null> {
    const local = (await get(id, db)) as CadDoc | undefined;
    this.kept = null;
    if (this.serverOk) {
      try {
        const r = await api(`projects/${encodeURIComponent(id)}`, { cache: "no-store" });
        if (r.ok) {
          const remote = (await r.json()) as CadDoc;
          const take = async () => { await this.put(remote); await this.setBase(id, remote.modified); this.unsynced.delete(id); this.emit(); return remote; };
          if (!local) return await take();
          if (remote.modified === local.modified) { await this.setBase(id, remote.modified); return local; }
          // which changed since they were last in step — by version, not by whose clock is ahead
          const base = await this.baseOf(id);
          if (base != null) {
            const mine = local.modified !== base, theirs = remote.modified !== base;
            if (mine && theirs) { this.kept = await this.keepCopy(local); return await take(); }
            if (theirs) return await take();
            // only this copy changed (saved before a reload, never sent): it goes up now
            this.unsynced.add(id); this.push(id, 0); this.emit();
            return local;
          }
          // (a copy from before versions were kept: the newer one)
          if (remote.modified > local.modified) return await take();
        }
      } catch { /* offline */ }
    }
    return local ?? null;
  }
  /** set by load() when this device's changes were kept as a part of their own */
  kept: CadDoc | null = null;
  /** this device's copy as a new part beside the original ("… (this device)"), saved here and sent up */
  private async keepCopy(doc: CadDoc): Promise<CadDoc> {
    const copy: CadDoc = { ...doc, id: uid("d"), name: `${doc.name} (this device)`, modified: Date.now() };
    await this.put(copy);
    this.unsynced.add(copy.id);
    this.push(copy.id);
    return copy;
  }

  /** Save locally right away; push to the server in the background. */
  async save(doc: CadDoc): Promise<void> {
    await this.put(doc);
    if (host) void host.keep(doc.id, JSON.stringify(doc));
    await set("lastOpen", doc.id, meta);
    void this.keepStorage();
    // The version the server already has, saved again for its picture in the parts list (every rebuild does that):
    // sent only when the picture is new — once per change, not per rebuild — and never taken for a clash (see send).
    const same = !this.unsynced.has(doc.id) && (await this.baseOf(doc.id)) === doc.modified;
    if (same && this.sentThumb.get(doc.id) === doc.thumbnail) { this.emit(); return; }
    if (!same) this.unsynced.add(doc.id);
    this.emit();
    this.push(doc.id);
  }
  /** the picture each part last went up with */
  private sentThumb = new Map<string, string | undefined>();
  /** the server has a newer version of a part than this device, which has nothing new of its own to send */
  onNewer: (id: string) => void = () => {};
  private pushTimers = new Map<string, number>();
  /** the save of each part being sent now: the next waits for it (two at once, the second would carry the version from
   *  before the first and be taken for another device's) */
  private flights = new Map<string, Promise<PushResult>>();
  private push(id: string, delay = 1200) {
    const prev = this.pushTimers.get(id); if (prev) clearTimeout(prev);
    this.pushTimers.set(id, window.setTimeout(() => { this.pushTimers.delete(id); void this.send(id); }, delay));
  }
  /** everything waiting to go up, now (the app is being put away: a page in the background may never run its timers) */
  flush() { for (const id of [...this.pushTimers.keys()]) { clearTimeout(this.pushTimers.get(id)); this.pushTimers.delete(id); void this.send(id); } }
  /** send this part's copy here to the server — after the one going now, if one is */
  private async send(id: string, force = false): Promise<PushResult> {
    const going = this.flights.get(id);
    if (going) { await going.catch(() => {}); return this.send(id, force); }
    const p = this.sendNow(id, force);
    this.flights.set(id, p);
    let out: PushResult = "error";
    try { out = await p; return out; }
    finally {
      if (this.flights.get(id) === p) this.flights.delete(id);
      // (told once this save is done with, so what they do next — ask, or fetch the newer version — isn't held up by it)
      if (out === "conflict") this.onConflict(id);
      else if (out === "newer") this.onNewer(id);
    }
  }
  /** whatever's being sent of this part, done */
  private settled(id: string) { return this.flights.get(id)?.catch(() => "error") ?? Promise.resolve(); }
  private async sendNow(id: string, force: boolean): Promise<PushResult> {
    if (!this.serverOk && !(await this.probe())) return "offline";
    const doc = (await get(id, db)) as CadDoc | undefined; if (!doc) return "error";
    this.syncing++; this.emit();
    let out: PushResult = "error", err: string | undefined;
    try {
      const base = await this.baseOf(id);
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (base != null) headers["X-DadCAD-Base"] = String(base);
      if (force) headers["X-DadCAD-Force"] = "1";
      const body = JSON.stringify(doc);
      // (small enough, it's sent even if the page is put away mid-way)
      const r = await api(`projects/${encodeURIComponent(id)}`, { method: "PUT", headers, body, keepalive: body.length < 60000 });
      if (r.ok) {
        await this.setBase(id, doc.modified);
        this.sentThumb.set(id, doc.thumbnail);
        // (unless it was saved again meanwhile: that save goes up in its turn)
        const now = (await get(id, db)) as CadDoc | undefined;
        if (!now || now.modified === doc.modified) this.unsynced.delete(id);
        out = "ok";
      } else if (r.status === 409) {
        const j = await r.json().catch(() => ({}));
        // (only its picture was new — the version is the one it was made from: another device saved since, and nothing
        // of this one's is lost by not sending it. Not a clash: it's brought up to date instead)
        if (j?.conflict && doc.modified !== base) out = "conflict";
        else { out = "newer"; this.unsynced.delete(id); } // (or an older copy with no version to go by)
      } else { err = `Server said ${r.status}`; }
    } catch (e: any) { this.serverOk = false; err = String(e?.message ?? e); }
    this.syncing--; this.emit(err);
    return out;
  }

  /** upload right now (used before sharing so the link has the latest version) */
  async pushNow(doc: CadDoc): Promise<boolean> {
    const t = this.pushTimers.get(doc.id); if (t) { clearTimeout(t); this.pushTimers.delete(doc.id); }
    await this.put(doc);
    const r = await this.send(doc.id);
    return r === "ok" || r === "newer";
  }
  /** keep this device's copy, over the one another device saved (the person chose to) */
  async keepMine(id: string) { this.unsynced.add(id); await this.send(id, true); }
  /** the server's version of a part, to use instead of this device's */
  async fetchRemote(id: string): Promise<CadDoc | null> {
    await this.settled(id);
    try {
      const r = await api(`projects/${encodeURIComponent(id)}`, { cache: "no-store" });
      if (!r.ok) return null;
      const remote = (await r.json()) as CadDoc;
      await this.put(remote);
      await this.setBase(id, remote.modified);
      const t = this.pushTimers.get(id); if (t) { clearTimeout(t); this.pushTimers.delete(id); }
      this.unsynced.delete(id); this.emit();
      return remote;
    } catch { return null; }
  }
  /**
   * Keep both: the other device's version becomes a part of its own ("… (other device)"), and this device's goes up as
   * the part — you carry on where you were, and nothing anyone did is lost. Null when the server can't be reached.
   */
  async keepBoth(id: string): Promise<CadDoc | null> {
    await this.settled(id);
    let remote: CadDoc | null = null;
    try { const r = await api(`projects/${encodeURIComponent(id)}`, { cache: "no-store" }); if (r.ok) remote = (await r.json()) as CadDoc; } catch { /* offline */ }
    if (!remote) return null;
    const copy: CadDoc = { ...remote, id: uid("d"), name: `${remote.name} (other device)`, modified: Date.now() };
    await this.put(copy);
    this.unsynced.add(copy.id);
    await this.send(copy.id);
    await this.keepMine(id);
    return copy;
  }
  /** which version the server has of a part (null: no server, or it hasn't got it) */
  async remoteVersion(id: string): Promise<number | null> {
    if (!this.serverOk && !(await this.probe())) return null;
    try {
      const r = await api(`projects/${encodeURIComponent(id)}?meta=1`, { cache: "no-store" });
      if (!r.ok) return null;
      const j = await r.json();
      return typeof j?.modified === "number" ? j.modified : null;
    } catch { return null; }
  }

  // ---- share links (need the server)
  private async shareCall(id: string, method: "GET" | "POST" | "DELETE"): Promise<string | null> {
    const r = await api(`projects/${encodeURIComponent(id)}/share`, { method, cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? `Server said ${r.status}`);
    const j = await r.json();
    return j.token ?? null;
  }
  shareToken(id: string) { return this.shareCall(id, "GET"); }
  createShare(id: string) { return this.shareCall(id, "POST"); }
  async stopSharing(id: string) { await this.shareCall(id, "DELETE"); }
  /** the read-only part behind a share link */
  async fetchShared(token: string): Promise<CadDoc> {
    const r = await api(`shared/${encodeURIComponent(token)}`, { cache: "no-store" });
    if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? "That link doesn't work any more");
    return (await r.json()) as CadDoc;
  }

  async remove(id: string) {
    // (a save still waiting to go up would put it straight back on the server)
    const t = this.pushTimers.get(id); if (t) { clearTimeout(t); this.pushTimers.delete(id); }
    await this.settled(id);
    await del(id, db);
    if (host) void host.drop(id);
    this.unsynced.delete(id); this.bases.delete(id);
    try { await del("base:" + id, meta); await del("idx:" + id, meta); } catch { /* */ }
    const tomb = ((await get("tombstones", meta)) as string[] | undefined) ?? [];
    if (this.serverOk) {
      try { const r = await api(`projects/${encodeURIComponent(id)}`, { method: "DELETE" }); if (r.ok) { this.emit(); return; } } catch { /* fallthrough */ }
    }
    tomb.push(id); await set("tombstones", tomb, meta);
    this.emit();
  }

  /** this device's own copy of a part, as it is */
  async here(id: string): Promise<CadDoc | undefined> { return (await get(id, db)) as CadDoc | undefined; }
  async lastOpen(): Promise<string | undefined> { return (await get("lastOpen", meta)) as string | undefined; }
  async getSetting<T>(k: string, d: T): Promise<T> { return ((await get("set:" + k, meta)) as T | undefined) ?? d; }
  async setSetting<T>(k: string, v: T) { await set("set:" + k, v, meta); }

  /**
   * Back online (or back from the background): send up every part with changes the server hasn't got — the ones this
   * visit saved, and any whose copy here isn't the version it was last in step with (saved before a reload) — and the
   * deletions made offline.
   */
  async syncAll() {
    if (!(await this.probe())) return;
    for (const k of (await keys(db)) as string[]) {
      const d = (await get(k, db)) as CadDoc | undefined; if (!d) continue;
      const base = await this.baseOf(d.id);
      if (this.unsynced.has(d.id) || base == null || base !== d.modified) { this.unsynced.add(d.id); this.push(d.id, 0); }
    }
    const tomb = ((await get("tombstones", meta)) as string[] | undefined) ?? [];
    for (const id of tomb) { try { await api(`projects/${encodeURIComponent(id)}`, { method: "DELETE" }); } catch { /* */ } }
    await set("tombstones", [], meta);
    this.emit();
  }
}
