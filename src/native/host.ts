// DadCAD inside its iPhone, iPad or Android app. The app shows these same screens in a web view and does what a web page
// can't, or not well: talks to a server at any address, hands files to other apps and takes them from them, keeps a
// second copy of every part among its own files, holds the screen on. In a browser `host` is null and none of this runs.
//
// One message each way: { name, args } out, the answer (or an error's words) back. The other side: apps/ios (Bridge.swift)
// and apps/android (Bridge.kt); what each message does is in docs/apps.md.

import { note } from "../record";

export interface ServerInfo { url: string; name: string; /** connected with a token of its own (a server from v0.30 on) */ device: string | null }
export interface HostInfo {
  platform: "ios" | "android";
  /** the app's own version and build, the phone's model and system: for About and the report */
  version: string; device: string; system: string;
  server: ServerInfo | null;
}
export interface HttpAnswer { status: number; body: string }

const w = globalThis as any;
const ios = w.webkit?.messageHandlers?.dadcad, android = w.DadCADHost;
const start: HostInfo | undefined = w.__DADCAD_HOST__;

let next = 1; const waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>();
if (android && start) android.onmessage = (e: MessageEvent) => {
  const m = JSON.parse(e.data); const q = waiting.get(m.id); if (!q) return; waiting.delete(m.id);
  if (m.error !== undefined) q.no(new Error(m.error)); else q.ok(m.value);
};
function call<T = void>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (ios) return ios.postMessage({ name, args });
  return new Promise((ok, no) => { const id = next++; waiting.set(id, { ok, no }); android.postMessage(JSON.stringify({ id, name, args })); });
}

/** the bytes of a file as text, a piece at a time (a big mesh in one string would need three times its size at once) */
async function* pieces(b: Blob, size = 3 << 18): AsyncGenerator<string> {
  for (let at = 0; at < b.size; at += size) {
    const u = new Uint8Array(await b.slice(at, at + size).arrayBuffer()); let s = "";
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    yield btoa(s);
  }
}

class Host {
  info: HostInfo;
  constructor(info: HostInfo) { this.info = info; }
  get server(): ServerInfo | null { return this.info.server; }

  /** the DadCAD server's API, through the app (a page can't reach a plain http address at home, nor one that isn't its own) */
  async api(path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<Response> {
    if (!this.server) throw new TypeError("no server");
    const a = await call<HttpAnswer>("http", { method: init.method ?? "GET", path, headers: init.headers ?? {}, body: init.body ?? null });
    return new Response(a.status === 204 || a.status === 304 ? null : a.body, { status: a.status, headers: { "Content-Type": "application/json" } });
  }
  /** look at a server and connect to it: what it's called back, or why not ("password" when it asks for one) */
  async connect(address: string, user = "", password = ""): Promise<ServerInfo> { this.info.server = await call<ServerInfo>("connect", { address, user, password }); return this.info.server; }
  async disconnect() { await call("disconnect"); this.info.server = null; }

  /** hand a file to the phone: the share sheet, or a place to save it */
  async send(file: File, how: "share" | "save") {
    const id = await call<string>("fileBegin", { name: file.name, type: file.type });
    for await (const data of pieces(file)) await call("filePart", { id, data });
    return call<boolean>("fileEnd", { id, how });
  }
  /** words or a link to the share sheet */
  shareText(text: string, title = "") { return call("shareText", { text, title }); }
  copy(text: string) { return call("copy", { text }); }

  /** a second copy of a part, among the app's own files (the web view's storage is the phone's to clear) */
  keep(id: string, json: string) { return call("keep", { id, json }).catch(() => {}); }
  drop(id: string) { return call("drop", { id }).catch(() => {}); }
  /** the parts kept so: which there are, and one of them */
  kept() { return call<string[]>("kept"); }
  keptOne(id: string) { return call<string>("keptOne", { id }); }

  awake(on: boolean) { void call("awake", { on }).catch(() => {}); }
  /** the bars at the top and bottom take the page's colour */
  bars(dark: boolean, color: string) { void call("bars", { dark, color }).catch(() => {}); }
  log(line: string) { void call("log", { line }).catch(() => {}); }
  /** what the app itself has written down (its own lines, the last crash), for the report */
  record() { return call<{ lines: string; crash: string | null; state: Record<string, unknown> }>("record"); }

  /** files another app opened with DadCAD: the ones waiting now, and those that come later */
  async opened(take: (f: File) => void) {
    const get = async () => {
      for (const o of await call<{ url: string; name: string }[]>("opened")) {
        try { const r = await fetch(o.url); take(new File([await r.blob()], o.name)); } catch { /* it's gone again */ }
      }
    };
    w.addEventListener("dadcad-opened", () => void get()); await get();
  }
}

export const host: Host | null = start && (ios || android) ? new Host(start) : null;

/** the server's API: through the app, or as the page's own */
export async function api(path: string, init: { method?: string; headers?: Record<string, string>; body?: string; cache?: RequestCache; keepalive?: boolean } = {}): Promise<Response> {
  const t0 = performance.now(), what = `${init.method ?? "GET"} ${path.replace(/[?].*/, "").replace(/\/[\w-]{8,}/g, "/…")}`;
  try { const r = await (host ? host.api(path, init) : fetch(new URL(`api/${path}`, document.baseURI).toString(), init)); note("server", `${what} ${r.status}`, performance.now() - t0, r.ok); return r; }
  catch (e: any) { note("server", `${what} ${e?.message ?? e}`, performance.now() - t0, true); throw e; }
}
