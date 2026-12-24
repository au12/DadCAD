// Settings → Server, in the iPhone and Android apps: the app works by itself, and can keep its parts on a DadCAD server too.
// And in the browser, Settings → About: the phones and tablets connected to this server, each signed out on its own.
import { h, icon } from "./dom";
import { api, host } from "../native/host";
import type { App } from "../app";

let form = { address: "", user: "", password: "" }, asks = false, busy = false, error = "", sure = false;

/** the Server page (in the app only) */
export function serverPage(app: App, again: () => void): HTMLElement[] {
  const s = host!.server, card = (title: string | null, ...kids: (Node | null)[]) => h("section", { class: "set-card srv" }, title ? h("h3", { class: "set-card-title" }, title) : null, ...kids);
  const state = (kind: "ok" | "warn" | "off", head: string, say: string) => h("div", { class: "srv-state" }, h("i", { class: "srv-dot " + kind }), h("div", null, h("strong", null, head), h("span", null, say)));
  if (s) {
    const on = app.store.serverOk, where = s.url.replace(/^https?:\/\//, "").replace(/\/$/, "");
    return [
      card(null, state(on ? "ok" : "warn", on ? `Connected to ${where}` : `Can't reach ${where}`, on ? "Your parts are on this device and on your server, so they're the same everywhere." : "Your parts are safe on this device. What you change is sent as soon as the server answers again."),
        on ? null : h("button", { class: "btn ghost", onclick: async () => { await app.store.syncAll(); again(); } }, icon("cloud", 18), "Try again")),
      card(null, sure
        ? h("div", { class: "srv-sure" }, h("p", { class: "note" }, "The parts stay on this device and on the server. They just stop following each other."),
          h("div", { class: "row-actions" }, h("button", { class: "btn danger", onclick: async () => { sure = false; await host!.disconnect(); await app.store.probe(); again(); } }, "Disconnect"), h("button", { class: "btn ghost", onclick: () => { sure = false; again(); } }, "Keep")))
        : h("button", { class: "btn ghost", onclick: () => { sure = true; again(); } }, "Disconnect")),
    ];
  }
  const connect = async () => {
    if (busy || !form.address.trim()) return; busy = true; error = ""; again();
    try {
      await host!.connect(form.address.trim(), form.user, form.password);
      form = { address: "", user: "", password: "" }; asks = false; await app.store.syncAll(); app.toast("Connected. Your parts are on their way to the server");
    } catch (e: any) { if (e.message === "password") { error = asks ? "That's not the user name and password it has." : ""; asks = true; } else error = String(e.message ?? e); }
    busy = false; again();
  };
  const field = (label: string, key: keyof typeof form, more: Record<string, unknown>) => h("label", { class: "field" }, h("span", { class: "field-label" }, label),
    h("input", { class: "input", value: form[key], autocapitalize: "none", autocorrect: "off", spellcheck: "false", oninput: (e: Event) => { form[key] = (e.target as HTMLInputElement).value; }, onkeydown: (e: KeyboardEvent) => { if (e.key === "Enter") void connect(); }, ...more }));
  return [
    card(null, state("off", "DadCAD works by itself", "Your parts are kept on this device. You don't need a server.")),
    card("Connect to your server", h("p", { class: "note" }, "If you run DadCAD at home, put its address in and your parts are the same on every device. Everything still works when it can't be reached."),
      field("Address", "address", { placeholder: "192.168.1.20:3000 or cad.example.com", inputmode: "url", autocomplete: "url" }),
      asks ? field("User name", "user", { autocomplete: "username" }) : null, asks ? field("Password", "password", { type: "password", autocomplete: "current-password" }) : null,
      asks ? h("p", { class: "note" }, "Used once, to connect. DadCAD keeps a key of its own instead, which you can take back on the server: Settings → About.") : null,
      error ? h("p", { class: "note warn" }, error) : null,
      h("button", { class: "btn primary", disabled: busy, onclick: () => void connect() }, busy ? "Connecting…" : "Connect")),
  ];
}

interface Device { id: string; name: string; created: number; seen: number; me: boolean }
/** the phones and tablets connected to this server (nothing when there are none, or it's an older server) */
export function devicesCard(app: App): HTMLElement | null {
  if (host || !app.store.serverOk) return null;
  const list = h("div", { class: "srv-list" }), card = h("section", { class: "set-card", style: { display: "none" } }, h("h3", { class: "set-card-title" }, "Phones and tablets"), list);
  let asking: string | null = null;
  const load = async () => {
    let all: Device[] = []; try { const r = await api("devices", { cache: "no-store" }); if (r.ok) all = await r.json(); } catch { /* */ }
    if (!Array.isArray(all)) all = [];
    card.style.display = all.length ? "" : "none";
    const ago = (t: number) => { const d = Math.floor((Date.now() - t) / 864e5); return d < 1 ? "today" : d < 2 ? "yesterday" : `${d} days ago`; };
    list.replaceChildren(...all.map((d) => h("div", { class: "srv-row" }, h("div", null, h("strong", null, d.name), h("span", null, asking === d.id ? "It keeps the parts it has, and can't read or change what's here." : `Last here ${ago(d.seen)}`)),
      asking === d.id ? h("button", { class: "btn danger", onclick: async () => { asking = null; await api(`devices/${d.id}`, { method: "DELETE" }).catch(() => {}); await load(); } }, "Sign out") : null,
      asking === d.id ? h("button", { class: "btn ghost", onclick: () => { asking = null; void load(); } }, "Keep") : h("button", { class: "btn ghost", onclick: () => { asking = d.id; void load(); } }, "Sign out"))));
  };
  void load(); return card;
}
