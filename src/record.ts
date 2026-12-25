// What DadCAD writes down while it runs, one line an event, for a report when something goes wrong. The last few hundred
// lines that matter (errors, how it started, what the server said) are kept always; debug mode adds every kernel call and
// step, and switches itself off after a week. Nothing leaves the device unless someone makes a report and sends it, and no
// addresses, names or keys are in it: `clean` takes them out as each line is written.

const KEY = "dadcad-record", MODE = "dadcad-debug", WEEK = 7 * 864e5;
const safe = <T>(f: () => T, or: T): T => { try { return f(); } catch { return or; } };
let lines: string[] = safe(() => JSON.parse(localStorage.getItem(KEY) ?? "[]"), []);
let until = safe(() => Number(localStorage.getItem(MODE) ?? 0), 0), timer = 0;

export function clean(s: string): string {
  // (what people call their parts and bodies stands in curly quotes in everything DadCAD says)
  return s.replace(/“[^”]*”/g, "“…”").replace(/bearer\s+[\w.~+/=-]+|basic\s+[\w+/=]{8,}/gi, "(key)").replace(/https?:\/\/[^\s"'/)]+/gi, "(server)").replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "(address)")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "(email)").replace(/[“"'][^“”"'\n]{1,120}\.(dadcad|stl|3mf|step|stp|obj|scad|dxf|svg|png|jpe?g|heic)[”"']?/gi, "(file).$1").replace(/\b[\w-]{40,}\b/g, "(key)");
}
/** is every little thing being written down? */
export const debugging = () => until > Date.now();
export function setDebug(on: boolean) {
  until = on ? Date.now() + WEEK : 0; safe(() => (on ? localStorage.setItem(MODE, String(until)) : localStorage.removeItem(MODE)), undefined);
  note("app", on ? "debug mode on" : "debug mode off");
}
export const debugUntil = () => until;

/** one line: what kind of thing, what happened, how long it took. `detail`: only worth keeping in debug mode */
export function note(kind: "app" | "kernel" | "step" | "server" | "file" | "page", what: string, ms?: number, detail = false) {
  if (detail && !debugging()) return;
  lines.push(`${new Date().toISOString()} ${kind} ${clean(what).slice(0, 600)}${ms === undefined ? "" : ` ${Math.round(ms)} ms`}`);
  const most = debugging() ? 6000 : 400; if (lines.length > most * 1.2) lines = lines.slice(-most);
  // (written a moment later, all at once: a line costs nothing while a part is being built)
  if (!timer) timer = setTimeout(() => { timer = 0; save(); }, 1500) as unknown as number;
}
function save() { if (!safe(() => (localStorage.setItem(KEY, JSON.stringify(lines)), true), false)) { lines = lines.slice(-200); safe(() => localStorage.setItem(KEY, JSON.stringify(lines)), undefined); } }
export const recorded = () => lines.slice();
export function forget() { lines = []; safe(() => localStorage.removeItem(KEY), undefined); }

if (typeof window !== "undefined") {
  window.addEventListener("error", (e) => note("page", `error ${e.message} (${String(e.filename ?? "").split("/").pop()}:${e.lineno}:${e.colno}) ${String(e.error?.stack ?? "").split("\n").slice(1, 5).join(" < ")}`));
  window.addEventListener("unhandledrejection", (e) => note("page", `unhandled ${e.reason?.message ?? e.reason} ${String(e.reason?.stack ?? "").split("\n").slice(1, 4).join(" < ")}`));
  document.addEventListener("visibilitychange", () => { note("app", document.visibilityState === "hidden" ? "put away" : "back", undefined, true); if (document.visibilityState === "hidden") save(); });
  // (an app that went down without a word: the last thing it wrote is still here when it starts again)
  window.addEventListener("pagehide", () => { note("app", "closed"); save(); });
  const last = lines.at(-1) ?? ""; if (last && !/app (closed|put away)$/.test(last)) note("app", "the last time ended without closing");
  note("app", `start ${typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "?"}`);
}
