// The on-screen keypad for every number in DadCAD — sizes on the model, positions, sketch dimensions, a feature's
// parameters. One keypad, the same everywhere: tap a number and it opens beside it (docked along the bottom on a
// phone), never the phone's own keyboard. It takes sums, units and variables ("40/2", "3/8in", "wall*2"), shows
// right away whether it can read what you typed, and the ⌨ key swaps to the device keyboard for anything else.
// With a real keyboard you can just type while it's open.
import { hold, release } from "./wakelock";
import { h, icon, touchUI, uiZoom, zpx } from "./dom";

export interface KeypadField { label?: string; value: string; /** this one's units, if not the keypad's */ kind?: "len" | "angle" | "count" }
export interface KeypadOpts {
  /** the values being edited (several for a sketch shape's W and H, say) */
  fields: KeypadField[];
  /** which one to start on */
  index?: number;
  /** which units to offer */
  kind: "len" | "angle" | "count";
  units: "mm" | "in";
  /** variable names to offer as keys */
  vars?: string[];
  /** what was tapped (the keypad opens beside it on a big screen) */
  anchor?: DOMRect | null;
  /** can this be read as a value? (the ✓ waits until it can) */
  valid?: (s: string, i: number) => boolean;
  /** as you type */
  onLive?: (i: number, s: string) => void;
  /** ✓ (or Enter, or tapping away after a change): the values to use */
  onDone: (values: string[]) => void;
  /** closed without using them (✕ or Esc) */
  onCancel?: () => void;
  /** what's being edited (a feature field's key, say), for anyone who needs to know */
  key?: string;
  /**
   * The Next (⇥) key, past this keypad's own values: keep what was typed and move on to the next value elsewhere
   * (the next size on the model, the next sketch dimension…) — -1 for the one before (Shift+Tab).
   */
  next?: (dir: 1 | -1) => void;
  /** which of this keypad's values is being typed (to highlight it where it shows) */
  onIndex?: (i: number) => void;
}

interface Open { o: KeypadOpts; el: HTMLElement; vals: string[]; i: number; fresh: boolean[]; input: HTMLInputElement; tabs: HTMLElement; ok: HTMLButtonElement; typed: boolean; keyboard: boolean; units: HTMLElement; which: HTMLElement }
let cur: Open | null = null;

export const keypadOpen = () => !!cur;
/** the key of what the open keypad is editing, when it said */
export const keypadKey = () => cur?.o.key;

/** apply (if it can be read) or drop what the open keypad holds, and put it away */
export function closeKeypad(apply = true) {
  const k = cur; if (!k) return;
  cur = null;
  k.el.remove();
  release("keypad");
  window.dispatchEvent(new Event("keypad"));
  document.removeEventListener("pointerdown", outside, true);
  document.removeEventListener("keydown", keys, true);
  if (apply && k.typed && k.vals.every((v, i) => isValid(k, v, i))) k.o.onDone([...k.vals]);
  else k.o.onCancel?.();
}

const isValid = (k: Open, s: string, i: number) => s.trim() !== "" && (k.o.valid ? k.o.valid(s, i) : true);

function outside(e: PointerEvent) {
  const k = cur; if (!k) return;
  if (k.el.contains(e.target as Node)) return;
  // tapping away keeps what you typed (like leaving a box); the tap still does whatever it does
  closeKeypad(true);
}
function keys(e: KeyboardEvent) {
  const k = cur; if (!k) return;
  if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeKeypad(false); return; }
  if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); done(); return; }
  if (e.key === "Tab" && (k.vals.length > 1 || k.o.next)) { e.preventDefault(); e.stopPropagation(); goNext(e.shiftKey ? -1 : 1); return; }
  // typing while the box isn't focused (a phone with a keyboard attached, say): feed it in
  if (document.activeElement !== k.input && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); e.stopPropagation(); press(e.key); return; }
  if (document.activeElement !== k.input && e.key === "Backspace") { e.preventDefault(); e.stopPropagation(); back(); }
  e.stopPropagation(); // never reaches the app's own shortcuts while typing a number
}

function setVal(k: Open, s: string) {
  k.vals[k.i] = s; k.typed = true;
  if (k.input.value !== s) k.input.value = s;
  render(k);
  k.o.onLive?.(k.i, s);
}
function press(t: string) {
  const k = cur; if (!k) return;
  const inp = k.input;
  if (document.activeElement === inp && !inp.readOnly) {
    // typing at the caret, as in any text box
    const a = inp.selectionStart ?? inp.value.length, b = inp.selectionEnd ?? a;
    inp.setRangeText(t, a, b, "end");
    k.fresh[k.i] = false;
    setVal(k, inp.value);
    return;
  }
  // the first key replaces the value you started with; after that it adds on
  const s = k.fresh[k.i] ? t : k.vals[k.i] + t;
  k.fresh[k.i] = false;
  setVal(k, s);
}
function back() {
  const k = cur; if (!k) return;
  const inp = k.input;
  if (document.activeElement === inp && !inp.readOnly) {
    const a = inp.selectionStart ?? inp.value.length, b = inp.selectionEnd ?? a;
    if (a !== b) inp.setRangeText("", a, b, "end"); else if (a > 0) inp.setRangeText("", a - 1, a, "end");
    k.fresh[k.i] = false; setVal(k, inp.value); return;
  }
  k.fresh[k.i] = false;
  setVal(k, k.vals[k.i].slice(0, -1));
}
function negate() {
  const k = cur; if (!k) return;
  const s = k.vals[k.i].trim();
  k.fresh[k.i] = false;
  if (!s) { setVal(k, "-"); return; }
  if (/^-\s*[\d.]+[a-z"°]*$/i.test(s)) setVal(k, s.replace(/^-\s*/, ""));
  else if (/^[\d.]+[a-z"°]*$/i.test(s)) setVal(k, "-" + s);
  else if (/^-\(.*\)$/.test(s)) setVal(k, s.slice(2, -1));
  else setVal(k, `-(${s})`);
}
function done() {
  const k = cur; if (!k) return;
  if (!k.vals.every((v, i) => isValid(k, v, i))) {
    // jump to the first one that can't be read
    const bad = k.vals.findIndex((v, i) => !isValid(k, v, i));
    if (bad >= 0 && bad !== k.i) select(k, bad);
    k.el.classList.remove("shake"); void k.el.offsetWidth; k.el.classList.add("shake");
    return;
  }
  k.typed = true;
  closeKeypad(true);
}
/**
 * Next (⇥): the next of this keypad's values; past the last of them, keep what was typed and go on to the next
 * value elsewhere (when there is one), else round to the first.
 */
function goNext(dir: 1 | -1) {
  const k = cur; if (!k) return;
  const n = k.vals.length, j = k.i + dir;
  if (j >= 0 && j < n) { select(k, j); return; }
  if (k.o.next) {
    if (!k.vals.every((v, i) => isValid(k, v, i))) { done(); return; } // shows which one can't be read
    const nx = k.o.next;
    closeKeypad(true);
    nx(dir);
    return;
  }
  if (n > 1) select(k, (j + n) % n);
}
function select(k: Open, i: number) {
  k.i = i; k.input.value = k.vals[i];
  k.o.onIndex?.(i);
  k.units.replaceWith(k.units = unitsRow(k.o.fields[i]?.kind ?? k.o.kind));
  render(k);
  if (k.keyboard || !touchUI()) { k.input.focus({ preventScroll: true }); k.input.select(); }
}
function render(k: Open) {
  k.tabs.querySelectorAll<HTMLElement>(".kp-tab").forEach((t, j) => {
    t.classList.toggle("on", j === k.i);
    t.classList.toggle("bad", !isValid(k, k.vals[j], j));
    const v = t.querySelector(".kp-tab-v"); if (v) v.textContent = k.vals[j] || "—";
  });
  k.which.textContent = k.o.fields[k.i]?.label ?? "";
  const ok = isValid(k, k.vals[k.i], k.i);
  k.input.classList.toggle("bad", !ok);
  k.input.classList.toggle("fresh", k.fresh[k.i]);
  k.ok.classList.toggle("dim", !k.vals.every((v, i) => isValid(k, v, i)));
}

/** open the keypad (closing, and keeping, any other one first) */
export function openKeypad(o: KeypadOpts) {
  closeKeypad(true);
  // (you're likely measuring the real thing: the screen stays on while the keypad's open)
  hold("keypad");
  const touch = touchUI();
  const fields = o.fields.length ? o.fields : [{ value: "" }];
  const input = h("input", {
    class: "kp-input", value: fields[o.index ?? 0].value, autocomplete: "off", spellcheck: "false", "aria-label": "Value",
    // on a phone the box never brings up the device keyboard (⌨ does that, if you want it)
    inputmode: touch ? "none" : "decimal", readonly: touch,
  }) as HTMLInputElement;
  const tabs = h("div", { class: "kp-tabs" });
  const ok = h("button", { class: "kp-key kp-ok", "aria-label": "Done", onclick: () => done() }, icon("check", 26)) as HTMLButtonElement;
  const key = (label: string | Node, run: () => void, cls = "", aria?: string) =>
    h("button", { class: "kp-key " + cls, "aria-label": aria ?? (typeof label === "string" ? label : undefined), onclick: run }, label);
  const ins = (t: string) => () => press(t);
  // Next (⇥), above ✓: on to the next value — of this keypad's own (W → H), then the next one on the model, in the
  // sketch or in the panel. Greyed out when there's nothing to go on to (the keys stay where your thumb knows them).
  const canNext = fields.length > 1 || !!o.next;
  const nextKey = h("button", { class: "kp-key kp-op kp-nextkey", title: "Next value (Tab)", "aria-label": "Next value", disabled: !canNext, onclick: () => goNext(1) },
    h("span", { class: "kp-next-arrow" }, "⇥"), h("span", { class: "kp-next-l" }, "Next"));
  const row1 = unitsRow(fields[o.index ?? 0].kind ?? o.kind);
  const vars = (o.vars ?? []).filter(Boolean);
  const varRow = vars.length ? h("div", { class: "kp-vars", "aria-label": "Variables" }, ...vars.map((v) => h("button", { class: "kp-var", onclick: () => press(v) }, v))) : null;
  const grid = h("div", { class: "kp-grid" },
    key("7", ins("7")), key("8", ins("8")), key("9", ins("9")), key("÷", ins("/"), "kp-op", "divide"), key(icon("backspace", 22), () => back(), "kp-op", "Delete"),
    key("4", ins("4")), key("5", ins("5")), key("6", ins("6")), key("×", ins("*"), "kp-op", "times"), nextKey, ok,
    key("1", ins("1")), key("2", ins("2")), key("3", ins("3")), key("−", ins("-"), "kp-op", "minus"),
    key("±", () => negate(), "kp-op", "Change sign"), key("0", ins("0")), key(".", ins("."), "", "point"), key("+", ins("+"), "kp-op", "plus"));
  const kbBtn = h("button", { class: "kp-mini", title: "Use the device keyboard", "aria-label": "Use the device keyboard", onclick: () => {
    const k = cur; if (!k) return;
    k.keyboard = true; k.input.readOnly = false; k.input.inputMode = "text";
    k.el.classList.add("kb");
    k.input.focus(); k.input.select();
  } }, icon("keyboard", 20));
  const close = h("button", { class: "kp-mini", "aria-label": "Close without changing", title: "Close without changing (Esc)", onclick: () => closeKeypad(false) }, icon("close", 18));
  const docked = dockedNow(touch);
  // with a mouse and a keyboard: just the box (type, Enter, Esc, Tab) — the keys fold away, a tap brings them back
  const compact = !touch;
  const keysBtn = compact ? h("button", { class: "kp-mini kp-keys-btn", title: "Show the number keys", "aria-label": "Show the number keys", onclick: () => { const k = cur; if (!k) return; k.el.classList.toggle("compact"); place(k.el, k.o.anchor ?? null); k.input.focus({ preventScroll: true }); } }, icon("grid", 18)) : null;
  // no row of W / H boxes above the value (the sketch's size tag shows them all): the value box says which it is
  const which = h("span", { class: "kp-which" });
  const el = h("div", { class: "keypad" + (docked ? " docked" : "") + (compact ? " compact" : ""), role: "dialog", "aria-label": "Number keypad", "data-key": o.key ?? null },
    h("div", { class: "kp-head" }, tabs, h("div", { class: "kp-display" }, fields.length > 1 ? which : null, input, compact ? keysBtn : kbBtn, close)),
    row1, varRow, grid,
    compact ? h("div", { class: "kp-hint" }, "Enter ✓ · Esc ✕", o.next ? " · Tab next" : "") : null);
  if (fields.length > 1) fields.forEach((f, j) => tabs.append(h("button", { class: "kp-tab", onclick: () => { const k = cur; if (k) select(k, j); } }, h("span", { class: "kp-tab-l" }, f.label ?? ""), h("span", { class: "kp-tab-v" }, f.value))));
  else if (fields[0].label) tabs.append(h("span", { class: "kp-label" }, fields[0].label));
  // keep focus where it is on a phone (no keyboard), and keep taps inside from reaching the 3D view
  el.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (touch && (e.target as HTMLElement).closest(".kp-key, .kp-var, .kp-tab")) e.preventDefault(); });
  input.addEventListener("input", () => { const k = cur; if (!k) return; k.fresh[k.i] = false; setVal(k, input.value); });
  document.body.append(el);
  cur = { o, el, vals: fields.map((f) => f.value), i: o.index ?? 0, fresh: fields.map(() => true), input, tabs, ok, typed: false, keyboard: false, units: row1, which };
  render(cur);
  o.onIndex?.(cur.i);
  place(el, o.anchor ?? null);
  window.dispatchEvent(new Event("keypad"));
  if (!touch) { input.focus({ preventScroll: true }); input.select(); }
  // listen from the next tick, so the tap that opened it doesn't count as tapping away
  setTimeout(() => { if (cur?.el === el) { document.addEventListener("pointerdown", outside, true); } }, 0);
  document.addEventListener("keydown", keys, true);
}

/** brackets, and the units that suit the value */
function unitsRow(kind: "len" | "angle" | "count") {
  const key = (label: string, t: string, cls = "") => h("button", { class: "kp-key " + cls, "aria-label": label, onclick: () => press(t) }, label);
  const unitKeys = kind === "len" ? ["mm", "cm", "in"] : kind === "angle" ? ["deg"] : [];
  return h("div", { class: "kp-row kp-units" }, key("(", "("), key(")", ")"), ...unitKeys.map((u) => key(u, u, "kp-unit")));
}

/** along the bottom on a phone held upright; floating beside what was tapped otherwise */
const dockedNow = (touch: boolean) => touch && window.innerWidth < 600;
// turning the phone while it's open: docked ↔ floating to suit
window.addEventListener("resize", () => {
  const k = cur; if (!k) return;
  const d = dockedNow(touchUI());
  k.el.classList.toggle("docked", d);
  if (d) { k.el.style.left = ""; k.el.style.top = ""; } else place(k.el, null);
  window.dispatchEvent(new Event("keypad"));
});
/** beside what was tapped on a big screen; along the bottom on a phone */
function place(el: HTMLElement, a: DOMRect | null) {
  if (el.classList.contains("docked")) return;
  const W = window.innerWidth, H = window.innerHeight, w = el.offsetWidth * uiZoom(), hh = el.offsetHeight * uiZoom(), m = 8;
  let x: number, y: number;
  if (a) {
    // to the right of it if there's room, else to the left, else below
    if (a.right + 12 + w <= W - m) { x = a.right + 12; y = a.top + a.height / 2 - hh / 2; }
    else if (a.left - 12 - w >= m) { x = a.left - 12 - w; y = a.top + a.height / 2 - hh / 2; }
    else { x = a.left + a.width / 2 - w / 2; y = a.bottom + 10; }
  } else { x = (W - w) / 2; y = H - hh - 80; }
  // (below the top bar when there's room; on a short screen — a phone on its side — as high as it needs)
  x = Math.max(m, Math.min(W - w - m, x)); y = Math.max(hh + m + 56 <= H ? m + 56 : m, Math.min(H - hh - m, y));
  el.style.left = zpx(Math.round(x)); el.style.top = zpx(Math.round(y));
}

/**
 * A number you tap to change (in a panel or a dialog): looks like a box, opens the keypad beside it. Shows what's
 * being typed as you type; puts the old value back if the keypad is closed without using it.
 */
export function numBox(o: {
  value: string; label: string; kind: "len" | "angle" | "count"; units: "mm" | "in"; vars?: string[];
  key?: string; cls?: string; valid?: (s: string) => boolean;
  onLive?: (s: string) => void; onDone: (s: string) => void; onCancel?: () => void;
}): HTMLButtonElement & { set(v: string): void } {
  let val = o.value;
  const b = h("button", { class: "input num numbox " + (o.cls ?? ""), type: "button", "data-key": o.key ?? null, "aria-label": o.label }, val) as HTMLButtonElement & { set(v: string): void };
  b.set = (v: string) => { val = v; b.textContent = v; };
  b.addEventListener("click", () => {
    const was = val;
    b.classList.add("editing");
    // Next: the next number box in the same panel (looked up again after this one's value is in — the panel may
    // have been redrawn round it)
    const box = b.closest<HTMLElement>(".params, .panel, .sheet, .modal, .card, form") ?? document.body;
    const boxSel = box === document.body ? null : "." + box.classList[0];
    const root = () => (box.isConnected ? box : (boxSel && document.querySelector<HTMLElement>(boxSel)) || document.body);
    const boxes = () => [...root().querySelectorAll<HTMLButtonElement>("button.numbox")].filter((x) => x.isConnected && x.offsetParent !== null && !x.disabled);
    const at = boxes().indexOf(b);
    const next = boxes().length > 1 ? (dir: 1 | -1) => {
      const all = boxes();
      let i = all.indexOf(b);
      if (i < 0 && o.key) i = all.findIndex((x) => x.dataset.key === o.key);
      if (i < 0) i = at;
      const t = all[(i + dir + all.length) % all.length];
      if (!t || t === b && all.length < 2) return;
      t.scrollIntoView({ block: "nearest" });
      t.click();
    } : undefined;
    openKeypad({
      fields: [{ label: o.label, value: val }], kind: o.kind, units: o.units, vars: o.vars, anchor: b.getBoundingClientRect(), key: o.key,
      valid: o.valid ? (s) => o.valid!(s) : undefined, next,
      onLive: (_i, s) => { b.textContent = s || "—"; b.classList.toggle("bad", !!o.valid && !o.valid(s)); o.onLive?.(s); },
      onDone: ([s]) => { b.classList.remove("editing", "bad"); b.set(s.trim()); o.onDone(s.trim()); },
      onCancel: () => { b.classList.remove("editing", "bad"); b.set(was); o.onCancel?.(); },
    });
  });
  return b;
}
