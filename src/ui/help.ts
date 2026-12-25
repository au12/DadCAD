// Settings → About → When something's wrong: look at every part that has to work, and make one file that says what happened.
import { strToU8, zipSync } from "fflate";
import { h, icon } from "./dom";
import { host } from "../native/host";
import { clean, debugging, debugUntil, forget, note, recorded, setDebug } from "../record";
import { downloadBlob } from "../io/export";
import type { App } from "../app";

export interface Checked { what: string; ok: boolean; say: string }

/** each thing DadCAD needs, tried now */
export async function checkUp(app: App): Promise<Checked[]> {
  const out: Checked[] = [], tryIt = async (what: string, f: () => Promise<string>) => { try { out.push({ what, ok: true, say: await f() }); } catch (e: any) { out.push({ what, ok: false, say: String(e?.message ?? e) }); } };
  await tryIt("The modeler", async () => {
    const t = performance.now(), v = await app.kernel.call<number>("selftest", {}); if (Math.abs(v - 24000) > 0.01) throw new Error(`A 40 × 30 × 20 box came out as ${v} mm³`);
    return `Builds a part right, in ${Math.round(performance.now() - t)} ms`;
  });
  await tryIt("The picture", async () => { const gl = app.vp.renderer.getContext() as WebGL2RenderingContext; if (gl.isContextLost()) throw new Error("The graphics chip let go of DadCAD. Close it and open it again."); const x = gl.getExtension("WEBGL_debug_renderer_info"); return `Drawn by ${x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : "the graphics chip"}`; });
  await tryIt("Your parts", async () => {
    const mark = Date.now(); await app.store.setSetting("check", mark); if ((await app.store.getSetting("check", 0)) !== mark) throw new Error("This device doesn't keep what's saved. Is it out of space, or in private browsing?");
    const bad = [...app.status.values()].filter((s) => s.error).length; return `Saved and read back. ${bad ? `${bad} step${bad > 1 ? "s" : ""} of this part ${bad > 1 ? "have" : "has"} a problem` : "Every step of this part builds"}`;
  });
  if (host ? host.server : true) await tryIt("The server", async () => { if (!(await app.store.probe())) throw new Error("It doesn't answer. Your parts are safe on this device, and go up when it does."); return "Answers, and has your parts"; });
  note("app", "checked: " + out.map((c) => `${c.what} ${c.ok ? "ok" : "BAD " + c.say}`).join("; ")); return out;
}

/** one file: what was found, what happened, and how things stand. No names, addresses or parts in it */
export async function report(app: App): Promise<{ summary: string; file: Uint8Array }> {
  const found = await checkUp(app), own = host ? await host.record().catch(() => null) : null;
  const state = {
    version: __APP_VERSION__, app: host ? { platform: host.info.platform, version: host.info.version, device: host.info.device, system: host.info.system } : null, browser: navigator.userAgent, screen: `${innerWidth}×${innerHeight} at ${devicePixelRatio}`, cores: navigator.hardwareConcurrency, memory: (navigator as any).deviceMemory ?? null,
    server: app.store.serverOk, storage: await (navigator.storage?.estimate?.().then((s) => ({ usedMB: Math.round((s.usage ?? 0) / 1e6), ofMB: Math.round((s.quota ?? 0) / 1e6) })).catch(() => null) ?? null), debug: debugging(),
    part: { units: app.doc.units, steps: app.doc.features.map((f) => { const s = app.status.get(f.id); return { type: f.type, ...(f.suppressed ? { off: true } : {}), ...(s?.error ? { error: clean(s.error) } : {}), ...(s?.warning ? { warning: clean(s.warning) } : {}) }; }) },
    settings: { theme: app.settings.theme, size: app.settings.uiSize, orbit: app.settings.orbit, snap: app.settings.snap }, phone: own?.state ?? null,
  };
  const all = [...recorded(), ...(own?.lines ?? "").split("\n").filter(Boolean).map((l) => l.replace(/Z /, "Z phone "))].sort();
  const bad = all.filter((l) => /error|unhandled|BAD|failed|went down|without closing| [45]\d\d /i.test(l)).slice(-25), wrong = state.part.steps.filter((s) => (s as any).error);
  const summary = [`# DadCAD ${__APP_VERSION__}${host ? `, ${host.info.platform} app` : ""}`, "", ...found.map((c) => `- ${c.ok ? "OK" : "**Not right**"}: ${c.what}. ${clean(c.say)}`), "",
    wrong.length ? `## Steps with a problem\n\n${wrong.map((s) => `- ${s.type}: ${(s as any).error}`).join("\n")}\n` : "", own?.crash ? `## The last crash\n\n\`\`\`\n${own.crash.slice(0, 3000)}\n\`\`\`\n` : "",
    `## What looked like trouble\n\n${bad.length ? bad.map((l) => "- " + l).join("\n") : "Nothing."}`, "", `Everything that was written down is in timeline.txt (${all.length} lines), how things stand in state.json. ${debugging() ? "" : "Debug mode was off: with it on there's more."}`].join("\n");
  return { summary, file: zipSync({ "summary.md": strToU8(summary), "timeline.txt": strToU8(all.join("\n")), "state.json": strToU8(JSON.stringify(state, null, 1)) }) };
}

let found: Checked[] | null = null, looking = false;
/** the card in Settings → About */
export function helpCard(app: App, again: () => void): HTMLElement {
  const busy = async (f: () => Promise<void>) => { if (looking) return; looking = true; again(); try { await f(); } catch (e: any) { app.toast("That didn't work: " + e.message, "error"); } looking = false; again(); };
  return h("section", { class: "set-card srv" }, h("h3", { class: "set-card-title" }, "When something's wrong"),
    h("button", { class: "btn ghost", disabled: looking, onclick: () => void busy(async () => { found = await checkUp(app); }) }, icon("check", 18), looking ? "Looking…" : "Check everything"),
    ...(found ?? []).map((c) => h("div", { class: "srv-state" }, h("i", { class: "srv-dot " + (c.ok ? "ok" : "warn") }), h("div", null, h("strong", null, c.what), h("span", null, c.say)))),
    h("button", { class: "btn ghost", disabled: looking, onclick: () => void busy(async () => { const r = await report(app); downloadBlob(r.file as Uint8Array<ArrayBuffer>, `dadcad-report-${new Date().toISOString().slice(0, 10)}.zip`, "application/zip"); }) }, icon("export", 18), "Make a report"),
    h("p", { class: "note" }, "One file to send with a question or a bug: what was tried, what failed, how long things took. No part, name, address or password is in it, and nothing is sent by itself."),
    h("button", { class: "toggle-row" + (debugging() ? " on" : ""), role: "switch", "aria-checked": String(debugging()), onclick: () => { setDebug(!debugging()); again(); } },
      h("span", { class: "toggle-text" }, h("span", null, "Debug mode"), h("small", null, debugging() ? `Writes down every step until ${new Date(debugUntil()).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}` : "Turn on, make it go wrong again, then make a report")), h("span", { class: "switch" }, h("span", { class: "knob" }))),
    debugging() ? h("div", { class: "row-actions" }, h("button", { class: "btn ghost", onclick: () => { note("app", "MARKED: it went wrong here"); app.toast("Marked"); } }, "Mark this moment"), h("button", { class: "btn ghost", onclick: () => { forget(); app.toast("Deleted"); } }, "Delete what's written down")) : null);
}
