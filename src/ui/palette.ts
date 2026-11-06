// Command search: every tool, view and setting in one list you can type into. Opened with S (in the model), Ctrl/⌘+K
// or "/" anywhere, or the magnifier at the top right. Matching is forgiving: words in any order, the start of any
// word, a few everyday synonyms ("round" finds Fillet, "bevel" Chamfer), and the menu path ("modify edges").
import { clear, h, icon, touchUI } from "./dom";

export interface Command {
  label: string;
  /** where it lives in the menus ("Create › Features") */
  path?: string;
  icon: string;
  /** its keyboard shortcut, shown at the right */
  keys?: string;
  /** more words it answers to */
  words?: string;
  run: () => void;
  /** greyed out, with this reason */
  disabled?: string;
}

let open: { el: HTMLElement; close: () => void } | null = null;
export const paletteOpen = () => !!open;
export function closePalette() { open?.close(); }

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]+/g, " ");

/** how well a command answers a query (0 = not at all) */
function score(c: Command, q: string): number {
  const qs = norm(q).split(/\s+/).filter(Boolean);
  if (!qs.length) return 1;
  const label = norm(c.label), hay = norm(`${c.label} ${c.path ?? ""} ${c.words ?? ""}`);
  const words = hay.split(/\s+/);
  let total = 0;
  for (const w of qs) {
    let s = 0;
    if (label === w) s = 100;
    else if (label.startsWith(w)) s = 60;
    else if (label.split(/\s+/).some((x) => x.startsWith(w))) s = 40;
    else if (words.some((x) => x.startsWith(w))) s = 20;
    else if (hay.includes(w)) s = 8;
    else {
      // letters in order (fllt → fillet), only for short labels
      let i = 0; for (const ch of label) if (ch === w[i]) i++;
      if (i === w.length && w.length >= 3) s = 4;
    }
    if (!s) return 0;
    total += s;
  }
  return total - label.length * 0.05;
}

export function openPalette(commands: Command[], placeholder = "Search tools and commands…", query = "") {
  closePalette();
  let sel = 0, shown: Command[] = [];
  const input = h("input", { class: "pal-input", type: "search", placeholder, "aria-label": "Search commands", autocomplete: "off", spellcheck: "false", enterkeyhint: "go" }) as HTMLInputElement;
  const list = h("div", { class: "pal-list", role: "listbox" });
  const card = h("div", { class: "pal-card", role: "dialog", "aria-label": "Command search" },
    h("div", { class: "pal-head" }, icon("search", 20), input, h("button", { class: "icon-btn", "aria-label": "Close", onclick: () => close() }, icon("close", 20))),
    list,
    touchUI() ? null : h("div", { class: "pal-foot" }, h("span", null, "↑↓ to choose · Enter to run · Esc to close")));
  const el = h("div", { class: "pal", onclick: (e: Event) => { if (e.target === el) close(); } }, card);
  const run = (c: Command) => { if (c.disabled) return; close(); setTimeout(() => c.run(), 0); };
  const render = () => {
    const q = input.value.trim();
    shown = commands.map((c) => ({ c, s: score(c, q) })).filter((x) => x.s > 0).sort((a, b) => (q ? b.s - a.s : 0)).map((x) => x.c).slice(0, q ? 40 : 400);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    clear(list);
    if (!shown.length) { list.append(h("p", { class: "pal-empty" }, `Nothing called “${q}” — try another word`)); return; }
    let lastGroup = "";
    shown.forEach((c, i) => {
      // with nothing typed, the list reads like the menus: grouped by where things live
      const group = !q ? (c.path ?? "").split(" › ")[0] : "";
      if (group && group !== lastGroup) { list.append(h("div", { class: "pal-group" }, group)); lastGroup = group; }
      const row = h("button", {
        class: "pal-row" + (i === sel ? " on" : "") + (c.disabled ? " off" : ""), role: "option", "aria-selected": String(i === sel), title: c.disabled ?? "",
        onclick: () => run(c), onpointermove: () => { if (sel !== i) { sel = i; mark(); } },
      }, icon(c.icon, 20), h("span", { class: "pal-text" }, h("span", { class: "pal-label" }, c.label), c.path ? h("span", { class: "pal-path" }, c.path) : null),
        c.keys ? h("kbd", null, c.keys) : null);
      list.append(row);
    });
  };
  const mark = () => list.querySelectorAll(".pal-row").forEach((r, i) => { r.classList.toggle("on", i === sel); r.setAttribute("aria-selected", String(i === sel)); if (i === sel) (r as HTMLElement).scrollIntoView({ block: "nearest" }); });
  input.addEventListener("input", () => { sel = 0; render(); });
  const keys = (e: KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); mark(); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); return; }
    if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); const c = shown[sel]; if (c) run(c); return; }
    e.stopPropagation(); // typing here never reaches the app's own shortcuts
  };
  document.addEventListener("keydown", keys, true);
  const close = () => {
    if (!open) return;
    document.removeEventListener("keydown", keys, true);
    el.remove(); open = null;
  };
  document.body.append(el);
  open = { el, close };
  input.value = query;
  render();
  // a computer: type straight away. A phone: the list is there to tap; tap the box to type (no keyboard popping up)
  if (!touchUI()) input.focus();
  else input.classList.add("ready");
}
