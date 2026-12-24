import { ICONS3D, ICON_DEFS } from "./icons";
// Minimal DOM helpers — no framework, just fast.
export type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, any>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs | null = null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === "html") el.innerHTML = v;
      else if (k in el && typeof v !== "string") (el as any)[k] = v;
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  append(el, children);
  return el;
}
export function append(el: Element, children: Child[]) {
  for (const c of children.flat(Infinity as 1)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}
/**
 * Empty an element. A box being typed in is let go of first: Chrome tells a focused box it lost focus as it's taken out
 * of the page, a box's blur commits its value, and committing can redraw this very element — the removal then failed
 * half-way ("the node to be removed is no longer a child"), leaving a tool half-opened. Blurring first lets that redraw
 * finish before anything is removed, and makes Safari and Firefox (which don't blur on removal) commit the same way.
 */
export function clear(el: Element) {
  const a = document.activeElement;
  if (a instanceof HTMLElement && a !== el && el.contains(a)) a.blur();
  el.replaceChildren();
  return el;
}
/**
 * The UI size from Settings: the app's buttons, menus and panels are drawn this much bigger (CSS zoom, set as --ui);
 * the 3D view itself is not. Things placed from screen positions (menus beside a button, the keypad) divide by it,
 * since a zoomed element's left/top are in its own, zoomed pixels.
 */
let UI = 1;
export const uiZoom = () => UI;
export function setUiZoom(z: number) { UI = z; document.documentElement.style.setProperty("--ui", String(z)); }
/** a screen-pixel position or size as a length for a zoomed element */
export const zpx = (v: number) => `${v / UI}px`;

/**
 * A phone or tablet: anything whose keyboard is on the screen, so that focusing a text box pops it up over the app.
 * Judged generously (a touch-first pointer, no hover, or a mobile browser — a stylus or a "desktop site" request
 * doesn't change that the keyboard is on the glass). Desktops and laptops, touchscreen or not, keep auto-focus.
 */
export const touchUI = () => {
  const mm = (q: string) => window.matchMedia(q).matches;
  if (mm("(pointer: coarse)") || mm("(hover: none)")) return true;
  const ua = navigator.userAgent;
  if (/Android|iPhone|iPad|iPod|Mobi|Silk|Kindle/i.test(ua)) return true;
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1; // an iPad asking for the desktop site
};
/** an iPhone or iPad (an iPad asking for the desktop site says it's a Mac, but has a touch screen) */
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
/**
 * Open the device's file picker; `onPick` gets the file chosen. Two things phones need:
 *  - the picker's box sits in the page while it's open, and goes when it's done (or cancelled): iOS can let go of a
 *    box that isn't in the page while the picker is up, and the file chosen never arrives (WebKit bug 201289);
 *  - no list of extensions on an iPhone or iPad: iOS greys out every file whose type it doesn't know (.stl, .3mf,
 *    .step, .scad, .dxf…), so nothing could be picked. There any file can be chosen, and the app says if it can't
 *    read it. Types iOS does know (`image/*`) are still asked for.
 */
export function pickFile(accept: string, onPick: (f: File) => void) {
  document.querySelectorAll("input.file-pick").forEach((x) => x.remove()); // (one left from a pick that was cancelled)
  const inp = document.createElement("input");
  inp.type = "file"; inp.className = "file-pick";
  if (!(isIOS() && /(^|,)\s*\./.test(accept))) inp.accept = accept;
  inp.setAttribute("aria-hidden", "true"); inp.tabIndex = -1;
  // (out of sight, but not display:none — some browsers won't open the picker for a box that isn't rendered)
  Object.assign(inp.style, { position: "fixed", left: "-1000px", top: "0", width: "1px", height: "1px", opacity: "0" });
  inp.addEventListener("change", () => { const f = inp.files?.[0]; inp.remove(); if (f) onPick(f); });
  inp.addEventListener("cancel", () => inp.remove());
  document.body.append(inp);
  inp.click();
}
/**
 * Get a box ready for typing. The only way the app puts the cursor in a text box by itself: never on a phone or
 * tablet (focusing a text box there always brings the on-screen keyboard up) — there the box is just highlighted,
 * and your own tap on it brings the keyboard. With a keyboard and mouse: focus it with its value selected, so
 * typing replaces it straight away. On a touch screen: only highlight it — focusing would throw the on-screen keyboard
 * up over the view and whatever tool is open; one tap on the box brings the keyboard, with the value selected.
 */
export function readyInput(inp: HTMLInputElement | HTMLTextAreaElement | null | undefined) {
  if (!inp) return;
  if (!touchUI()) { inp.focus({ preventScroll: true }); inp.select(); return; }
  inp.classList.add("ready");
  const go = () => { inp.classList.remove("ready"); setTimeout(() => inp.select(), 0); };
  inp.addEventListener("focus", go, { once: true });
}
export const $ = <T extends Element = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T | null;

/** Every Word Capitalised, for menu items ("Reference (don't print)" → "Reference (Don't Print)") */
export const titleCase = (s: string) => s.replace(/(^|[\s(\/"“])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase());
/** the icons' shared gradients, put in the page once (not display:none — gradients in a hidden svg don't paint) */
let defsIn = false;
export function ensureIconDefs() {
  if (defsIn || !document.body) return;
  defsIn = true;
  const d = document.createElement("div");
  d.innerHTML = `<svg aria-hidden="true" focusable="false" width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none"><defs>${ICON_DEFS}</defs></svg>`;
  document.body.prepend(d.firstChild as Node);
}
export function icon(name: string, size = 22, flat = false): SVGSVGElement {
  ensureIconDefs();
  const wrap = document.createElement("div");
  const solid = !flat ? ICONS3D[name] : undefined;
  wrap.innerHTML = solid
    ? `<svg class="i3" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">${solid}</svg>`
    : `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] ?? ICONS.dot}</svg>`;
  return wrap.firstChild as SVGSVGElement;
}

export const ICONS: Record<string, string> = {
  dot: `<circle cx="12" cy="12" r="2"/>`,
  sketch: `<path d="M4 20l4-1 11-11-3-3L5 16z"/><path d="M14 6l3 3"/>`,
  create: `<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5"/>`,
  modify: `<path d="M4 20h7a9 9 0 0 0 9-9V4"/><path d="M4 16h5a7 7 0 0 0 7-7V4"/>`,
  inspect: `<path d="M3 17l14-14 4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>`,
  file: `<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>`,
  printRound: `<path d="M3.5 16.5V10a4.5 4.5 0 0 1 4.5-4.5h8a4.5 4.5 0 0 1 4.5 4.5v6.5L18 19H6z"/><path d="M2 21.5h20" opacity=".55"/>`,
  // thin walls: a wall section, thin, between calipers
  thin: `<path d="M10.5 4v16M13.5 4v16"/><path d="M3 12h4.5M16.5 12H21"/><path d="M5.5 10 7.5 12l-2 2M18.5 10l-2 2 2 2"/>`,
  libScrew: `<path d="M7 4h10v4H7z"/><path d="M10.5 5.5h3"/><path d="M10 8v12.5h4V8"/><path d="M10 11.5l4 1M10 14.5l4 1M10 17.5l4 1"/>`,
  libNut: `<path d="M12 3.5l7.4 4.25v8.5L12 20.5l-7.4-4.25v-8.5z"/><circle cx="12" cy="12" r="3.2"/>`,
  libWasher: `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/>`,
  libInsert: `<path d="M7.5 4h9v16h-9z"/><path d="M7.5 8h9M7.5 12h9M7.5 16h9" opacity=".6"/><circle cx="12" cy="4" r="1.6"/>`,
  libMagnet: `<path d="M6 4h4v8a2 2 0 0 0 4 0V4h4v8a6 6 0 0 1-12 0z"/><path d="M6 8h4M14 8h4"/>`,
  libBearing: `<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><circle cx="12" cy="5.5" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/><circle cx="12" cy="18.5" r="1.3"/><circle cx="5.5" cy="12" r="1.3"/>`,
  libBoard: `<rect x="3" y="5" width="18" height="14" rx="1.5"/><circle cx="5.8" cy="7.8" r="1"/><circle cx="18.2" cy="7.8" r="1"/><circle cx="5.8" cy="16.2" r="1"/><circle cx="18.2" cy="16.2" r="1"/><path d="M9 9.5h6v5H9z"/>`,
  dofDone: `<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><path d="M9.5 15.5l1.8 1.8 3.4-3.6"/>`,
  dofFree: `<path d="M12 4v16M4 12h16"/><path d="M9.5 6.5L12 4l2.5 2.5M9.5 17.5L12 20l2.5-2.5M6.5 9.5L4 12l2.5 2.5M17.5 9.5L20 12l-2.5 2.5"/>`,
  stamp: `<path d="M9.5 3.5h5v4a2 2 0 0 1-1 1.7V12h4.5a1.5 1.5 0 0 1 1.5 1.5V16H4.5v-2.5A1.5 1.5 0 0 1 6 12h4.5V9.2a2 2 0 0 1-1-1.7z"/><path d="M5 20h14"/>`,
  // a reference body: a box drawn dashed (there for designing around, not printed)
  reference: `<path d="M4 8l8-4 8 4v8l-8 4-8-4z" stroke-dasharray="2.6 2.2"/><path d="M4 8l8 4 8-4M12 12v8" stroke-dasharray="2.6 2.2"/>`,
  // the timeline (the part's history): a clock face with the hand of time turning back round it
  timeline: `<path d="M3.6 12a8.4 8.4 0 1 0 2.5-6"/><path d="M3.5 3.6v3.6h3.6"/><path d="M12 7.6V12l3 1.9"/>`,
  // construction geometry: planes are parallelograms, axes dashed lines, points filled dots
  construct: `<path d="M2.5 16.5 7 11h14.5L17 16.5z"/><path d="M12 2.5v19" stroke-dasharray="2.4 2.2"/><circle cx="12" cy="6" r="1.9" fill="currentColor" stroke="none"/>`,
  cPlaneOffset: `<path d="M2.5 19 6.5 15h15l-4 4z"/><path d="M2.5 9.5 6.5 5.5h15l-4 4z" stroke-dasharray="2.4 2"/><path d="M12 15.5v-4.5M10 13l2-2 2 2"/>`,
  cPlaneAngle: `<path d="M2.5 19.5 6.5 15.5h15l-4 4z"/><path d="M2.5 19.5 7.5 5.5h12l-2 14" stroke-dasharray="2.4 2"/>`,
  cPlaneMid: `<path d="M2.5 21 6 17.5h15.5L18 21z"/><path d="M2.5 6.5 6 3h15.5L18 6.5z"/><path d="M2.5 13.8 6 10.3h15.5L18 13.8z" stroke-dasharray="2.4 2"/>`,
  cPlane3: `<path d="M3 18 8 8h13l-5 10z" stroke-dasharray="2.4 2"/><circle cx="3.5" cy="17.5" r="2" fill="currentColor" stroke="none"/><circle cx="8.3" cy="8" r="2" fill="currentColor" stroke="none"/><circle cx="20.5" cy="8" r="2" fill="currentColor" stroke="none"/>`,
  cPlaneTangent: `<circle cx="9" cy="13" r="6"/><path d="M15 5.5l5-3v16l-5 3z" stroke-dasharray="2.4 2"/>`,
  cAxis: `<ellipse cx="12" cy="12" rx="6.5" ry="3"/><path d="M12 2v20" stroke-dasharray="2.6 2"/>`,
  cAxis2: `<path d="M3 21 21 3" stroke-dasharray="2.6 2"/><circle cx="7.5" cy="16.5" r="2.1" fill="currentColor" stroke="none"/><circle cx="16.5" cy="7.5" r="2.1" fill="currentColor" stroke="none"/>`,
  cAxisNormal: `<path d="M2.5 20 6.5 16h15l-4 4z"/><path d="M12 18V3" stroke-dasharray="2.6 2"/><path d="M9.5 5.5 12 3l2.5 2.5"/>`,
  cAxisPlanes: `<path d="M3 5l18 14M3 19 21 5"/><circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none"/>`,
  cPoint: `<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/><path d="M12 2.5v4.5M12 17v4.5M2.5 12H7M17 12h4.5"/>`,
  cPointMid: `<path d="M3.5 17 20.5 7"/><circle cx="3.5" cy="17" r="1.6"/><circle cx="20.5" cy="7" r="1.6"/><circle cx="12" cy="12" r="2.6" fill="currentColor" stroke="none"/>`,
  extrude: `<path d="M4 15l8 4 8-4-8-4z"/><path d="M12 11V3M9 6l3-3 3 3"/>`,
  revolve: `<path d="M12 3v18"/><path d="M17 7a7 3 0 1 1-10 0"/><path d="M16 4l1 3-3 1"/>`,
  box: `<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>`,
  cylinder: `<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>`,
  sphere: `<circle cx="12" cy="12" r="8"/><path d="M4 12c0 2 3.6 3.5 8 3.5s8-1.5 8-3.5"/>`,
  cone: `<path d="M12 3L5 18c0 1.7 3.1 3 7 3s7-1.3 7-3z"/>`,
  torus: `<ellipse cx="12" cy="12" rx="9" ry="5"/><ellipse cx="12" cy="11.5" rx="3.5" ry="1.6"/>`,
  tube: `<ellipse cx="12" cy="6" rx="7" ry="3"/><ellipse cx="12" cy="6" rx="3" ry="1.2"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>`,
  // a hexagonal prism standing upright: hexagon top, the four front edges and the front half of the base
  prism: `<path d="M19.4 6.2 L15.7 8.8 L8.3 8.8 L4.6 6.2 L8.3 3.6 L15.7 3.6Z"/><path d="M19.4 6.2v11.6M15.7 8.8v11.6M8.3 8.8v11.6M4.6 6.2v11.6M19.4 17.8 L15.7 20.4 L8.3 20.4 L4.6 17.8"/>`,
  wedge: `<path d="M4 18h16L4 6z"/><path d="M4 18l3 2h16l-3-2"/>`,
  fillet: `<path d="M4 20V10a6 6 0 0 1 6-6h10"/><path d="M4 4h3M4 4v3" opacity=".5"/>`,
  chamfer: `<path d="M4 20V10l6-6h10"/><path d="M4 4h3M4 4v3" opacity=".5"/>`,
  shell: `<path d="M3 8l9-4 9 4v9l-9 4-9-4z"/><path d="M7 9.5l5-2.2 5 2.2v5.5l-5 2.2-5-2.2z"/>`,
  hole: `<ellipse cx="12" cy="7" rx="8" ry="3"/><ellipse cx="12" cy="7" rx="3" ry="1.2"/><path d="M9 7v9c0 .7 1.3 1.2 3 1.2s3-.5 3-1.2V7"/>`,
  // a short piece of threaded rod: round end on top, notched (threaded) sides, helical crests across the front
  thread: `<ellipse cx="12" cy="4" rx="4.6" ry="1.5"/><path d="M7.4 20a4.6 1.5 0 0 0 9.2 0"/><path d="M7.4 4 L7.4 6.4 L6.5 8 L7.4 9.6 L6.5 11.2 L7.4 12.8 L6.5 14.4 L7.4 16 L6.5 17.6 L7.4 19.2 L7.4 20M16.6 4 L16.6 4.8 L17.5 6.4 L16.6 8 L17.5 9.6 L16.6 11.2 L17.5 12.8 L16.6 14.4 L17.5 16 L16.6 17.6 L16.6 20"/><path d="M6.5 8Q12 8.7 17.5 6.4M6.5 11.2Q12 11.9 17.5 9.6M6.5 14.4Q12 15.1 17.5 12.8M6.5 17.6Q12 18.3 17.5 16"/>`,
  move: `<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>`,
  pattern: `<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="3" width="6" height="6" rx="1" opacity=".6"/><rect x="3" y="15" width="6" height="6" rx="1" opacity=".6"/><rect x="15" y="15" width="6" height="6" rx="1" opacity=".4"/>`,
  mirror: `<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 7L4 17h5zM15 7l5 10h-5z"/>`,
  combine: `<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>`,
  // Split Body: a body in two halves either side of a dashed cut
  split: `<path d="M9.5 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3.5M14.5 4H18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3.5"/><path d="M12 2.5v19" stroke-dasharray="2.2 2.2"/>`,
  // Split Face: one face divided by a line
  splitFace: `<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M4 14.5c3.5 0 5-4.5 8.5-4.5S17 12 20 12"/>`,
  text: `<path d="M5 6V4h14v2M12 4v16M9 20h6"/>`,
  import: `<path d="M12 3v12M8 11l4 4 4-4"/><path d="M4 17v3h16v-3"/>`,
  export: `<path d="M12 15V3M8 7l4-4 4 4"/><path d="M4 17v3h16v-3"/>`,
  measure: `<path d="M3 17l14-14 4 4L7 21z"/><path d="M7 13l2 2M10 10l2 2M13 7l2 2"/>`,
  section: `<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 12l8 4 8-4" /><path d="M12 4v16" opacity=".4"/>`,
  props: `<path d="M5 4h14v16H5z"/><path d="M8 8h8M8 12h8M8 16h5"/>`,
  interfere: `<rect x="3" y="7" width="11" height="11" rx="1"/><rect x="10" y="3" width="11" height="11" rx="1"/><path d="M10 7h4v7h-4z" fill="currentColor" opacity=".35"/>`,
  line: `<path d="M5 19L19 5"/><circle cx="5" cy="19" r="1.6"/><circle cx="19" cy="5" r="1.6"/>`,
  rect: `<rect x="4" y="6" width="16" height="12" rx="0.5"/>`,
  rectCenter: `<rect x="4" y="6" width="16" height="12" rx="0.5"/><path d="M11 12h2M12 11v2"/>`,
  circle: `<circle cx="12" cy="12" r="8"/><path d="M11 12h2M12 11v2"/>`,
  arc: `<path d="M4 18A9 9 0 0 1 20 12"/><circle cx="4" cy="18" r="1.4"/><circle cx="20" cy="12" r="1.4"/>`,
  polygon: `<path d="M12 3l8 6-3 10H7L4 9z"/>`,
  slot: `<rect x="3" y="8" width="18" height="8" rx="4"/>`,
  point: `<circle cx="12" cy="12" r="2.5" fill="currentColor"/>`,
  construction: `<path d="M5 19L19 5" stroke-dasharray="3 3"/>`,
  dimension: `<path d="M4 8v8M20 8v8M4 12h16M7 10l-3 2 3 2M17 10l3 2-3 2"/>`,
  trash: `<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>`,
  stepBack: `<path d="M3.5 12 20 4.2 14.6 12 20 19.8z" fill="currentColor" stroke-width="1.5"/>`,
  stepFwd: `<path d="M20.5 12 4 4.2 9.4 12 4 19.8z" fill="currentColor" stroke-width="1.5"/>`,
  undo: `<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>`,
  redo: `<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>`,
  check: `<path d="M5 12l5 5 9-10"/>`,
  close: `<path d="M6 6l12 12M18 6L6 18"/>`,
  menu: `<path d="M4 7h16M4 12h16M4 17h16"/>`,
  layers: `<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/>`,
  eye: `<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>`,
  eyeOff: `<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3 3.8M6.6 6.6C3.8 8.5 2 12 2 12s3.5 7 10 7c1.7 0 3.2-.4 4.5-1.1"/>`,
  home: `<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>`,
  fit: `<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/><rect x="8" y="8" width="8" height="8" rx="1"/>`,
  ortho: `<path d="M4 8l8-4 8 4v8l-8 4-8-4z"/><path d="M4 8l8 4 8-4M12 12v8"/>`,
  persp: `<path d="M6 7l6-3 6 3 2 10-8 4-8-4z"/><path d="M6 7l6 4 6-4M12 11v10"/>`,
  cloud: `<path d="M7 18a5 5 0 0 1-.5-10A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z"/>`,
  cloudOff: `<path d="M3 3l18 18"/><path d="M7 18a5 5 0 0 1-1.6-9.7M9.5 5.6A6 6 0 0 1 18 9a4.5 4.5 0 0 1 2.7 7.7M16 18H7"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  folder: `<path d="M3 6h7l2 2h9v11H3z"/>`,
  spline: `<path d="M4 18c3-9 6-11 8-6s5 3 8-6"/><circle cx="4" cy="18" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="20" cy="6" r="1.6"/>`,
  photo: `<rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m21 15.5-4.6-4.6L8 19.3"/>`,
  settings: `<path d="M19.07 9.81 21.8 10v4l-2.73.19-.52 1.26 1.78 2.08-2.8 2.8-2.08-1.78-1.26.52L14 21.8h-4l-.19-2.73-1.26-.52-2.08 1.78-2.8-2.8 1.78-2.08-.52-1.26L2.2 14v-4l2.73-.19.52-1.26-1.78-2.08 2.8-2.8 2.08 1.78 1.26-.52L10 2.2h4l.19 2.73 1.26.52 2.08-1.78 2.8 2.8-1.78 2.08z"/><circle cx="12" cy="12" r="3.2"/>`,
  copy: `<rect x="8" y="8" width="12" height="12" rx="1"/><path d="M16 8V4H4v12h4"/>`,
  rollback: `<path d="M12 4v16"/><path d="M8 8l4-4 4 4"/>`,
  toEnd: `<path d="M5 6l5.5 6L5 18"/><path d="M11.5 6l5.5 6-5.5 6"/><path d="M19.5 5v14"/>`,
  edit: `<path d="M4 20l4-1 11-11-3-3L5 16z"/>`,
  suppress: `<circle cx="12" cy="12" r="8"/><path d="M6.5 6.5l11 11"/>`,
  help: `<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5v.01"/>`,
  horizontal: `<path d="M4 12h16"/><path d="M8 9h8" opacity=".4"/>`,
  vertical: `<path d="M12 4v16"/>`,
  coincident: `<circle cx="12" cy="12" r="3"/><path d="M4 20l5-5M20 4l-5 5"/>`,
  parallel: `<path d="M6 18L14 4M10 20L18 6"/>`,
  perpendicular: `<path d="M5 19h14M12 19V5"/><path d="M12 15h4v4" opacity=".5"/>`,
  collinear: `<path d="M3 17L10 12.5M14 9.5L21 5"/><path d="M10 12.5L14 9.5" opacity=".4" stroke-dasharray="1.5 2"/>`,
  equal: `<path d="M5 9h14M5 15h14"/>`,
  tangent: `<circle cx="12" cy="14" r="5"/><path d="M3 9h18"/>`,
  fix: `<path d="M12 3v7M8 10h8l-1 5H9z"/><path d="M12 15v6"/>`,
  lock: `<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`,
  unjoin: `<path d="M3 17l6-5M21 17l-6-5"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><path d="M12 4v3M12 17v3" opacity=".5"/>`,
  cons: `<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><path d="M8 16h8M12 16V8"/>`,
  midpoint: `<path d="M4 18L20 6"/><path d="M10 9l4 6"/>`,
  concentric: `<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.5"/>`,
  onEntity: `<path d="M4 18a10 10 0 0 1 16-10"/><circle cx="9.5" cy="10.5" r="2" fill="currentColor"/>`,
  symmetric: `<path d="M12 3v18" stroke-dasharray="2 2"/><circle cx="6" cy="12" r="2"/><circle cx="18" cy="12" r="2"/>`,
  trim: `<path d="M4 12h6M14 12h6" /><path d="M9 6l6 12" stroke-dasharray="2 2"/>`,
  look: `<path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2"/>`,
  grid: `<path d="M4 4h16v16H4zM4 10h16M4 15h16M10 4v16M15 4v16"/>`,
  snap: `<path d="M7 4v7a5 5 0 0 0 10 0V4"/><path d="M5 4h4M15 4h4"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>`,
  params: `<path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2" fill="var(--bg)"/><circle cx="15" cy="12" r="2" fill="var(--bg)"/><circle cx="8" cy="18" r="2" fill="var(--bg)"/>`,
  component: `<rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/><path d="M11 7h4v6"/>`,
  sliders: `<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>`,
  chevron: `<path d="M9 6l6 6-6 6"/>`,
  chevronDown: `<path d="M6 9l6 6 6-6"/>`,
  more: `<circle cx="5" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="19" cy="12" r="1.3" fill="currentColor"/>`,
  warning: `<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.01"/>`,
  download: `<path d="M12 4v11M7 10l5 5 5-5"/><path d="M4 20h16"/>`,
  upload: `<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 20h16"/>`,
  bolt: `<path d="M8 3h8l1 4H7z"/><path d="M10 7v14M14 7v14M10 10l4 1M10 13l4 1M10 16l4 1"/>`,
  offset: `<rect x="7" y="7" width="10" height="10" rx="1"/><rect x="3" y="3" width="18" height="18" rx="3" stroke-dasharray="3 2.5"/>`,
  project: `<path d="M4 14l8 4 8-4"/><path d="M12 3l6 3-6 3-6-3z" opacity=".6"/><path d="M12 9v6M9.5 12.5L12 15l2.5-2.5"/>`,
  flip: `<path d="M7 7h12l-3-3M17 17H5l3 3"/>`,
  back: `<path d="M15 5l-7 7 7 7"/>`,
  list: `<path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01"/>`,
  pressPull: `<path d="M4 16l8 4 8-4-8-4z"/><path d="M12 12V3M9 6l3-3 3 3"/>`,
  draft: `<path d="M6 20l3-16h6l3 16z"/><path d="M12 4v16" stroke-dasharray="2 2" opacity=".5"/>`,
  sweep: `<circle cx="6" cy="17" r="3"/><path d="M9 17c5 0 4-11 11-11"/><circle cx="20" cy="6" r="1.5"/>`,
  loft: `<rect x="4" y="15" width="16" height="5" rx="1"/><circle cx="12" cy="6" r="3"/><path d="M4 15l5-7M20 15l-5-7"/>`,
  overhang: `<path d="M3 20h18"/><path d="M6 20V9h12l-4 6"/><path d="M14 15l-1.5-1M16 12l-1.6-1" opacity=".6"/>`,
  "load-pull": `<path d="M4 20h10"/><path d="M6 20v-6h6v6"/><path d="M9 14V3M5.5 6.5L9 3l3.5 3.5"/><path d="M15 15h5M15 11h5"/>`,
  "load-bend": `<path d="M4 21h8"/><path d="M8 21v-9c0-4 2-7 5-8"/><path d="M21 11h-7M17 8l-3 3 3 3"/>`,
  "load-twist": `<path d="M9 21V11h6v10"/><path d="M5 8a7 3 0 0 1 14 0"/><path d="M19 8l-3-1M19 8l1-3"/>`,
  paint: `<path d="M5 3h11a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M17 5.5h2a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1h-8.5v3"/><path d="M9.5 14h2v6.5a1 1 0 0 1-1 1h0a1 1 0 0 1-1-1z"/>`,
  orient: `<path d="M3 20h18"/><path d="M8 20l-2-8 9-4 3 8z"/><path d="M17 4a6 6 0 0 1 3 5M20 9l-1.8-.5M20 9l.4-1.9"/>`,
  knurl: `<ellipse cx="12" cy="5" rx="6" ry="2"/><path d="M6 5v14c0 1.1 2.7 2 6 2s6-.9 6-2V5"/><path d="M7 8l4 4-4 4M11 8l4 4-4 4M15 8l2 2M17 14l-2 2" opacity=".75"/>`,
  // a 10-tooth spur gear: every tooth the same tapered shape, evenly spaced (one straight up)
  gear: `<path d="M10.53 4.54 L11.06 2.04 L12.94 2.04 L13.47 4.54 L15.19 5.1 L17.09 3.39 L18.61 4.5 L17.57 6.83 L18.64 8.3 L21.18 8.03 L21.76 9.82 L19.55 11.09 L19.55 12.91 L21.76 14.18 L21.18 15.97 L18.64 15.7 L17.57 17.17 L18.61 19.5 L17.09 20.61 L15.19 18.9 L13.47 19.46 L12.94 21.96 L11.06 21.96 L10.53 19.46 L8.81 18.9 L6.91 20.61 L5.39 19.5 L6.43 17.17 L5.36 15.7 L2.82 15.97 L2.24 14.18 L4.45 12.91 L4.45 11.09 L2.24 9.82 L2.82 8.03 L5.36 8.3 L6.43 6.83 L5.39 4.5 L6.91 3.39 L8.81 5.1Z"/><circle cx="12" cy="12" r="3"/>`,
  hinge: `<rect x="3" y="5" width="7" height="14" rx="1"/><rect x="14" y="5" width="7" height="14" rx="1"/><path d="M10 8h4M10 12h4M10 16h4"/>`,
  snapfit: `<path d="M5 21V5h3v11l4-3v-3h3v5l-5 6z"/><path d="M15 9h4v12" opacity=".5"/>`,
  share: `<circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6"/>`,
  link: `<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>`,
  backspace: `<path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1z"/><path d="M12.5 9.5l5 5M17.5 9.5l-5 5"/>`,
  keyboard: `<rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M6 13.5h.01M18 13.5h.01M8.5 14h7"/>`,
  rotate3: `<path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 3.5v4h-4"/>`,
  picks: `<path d="M4 7l2 2 4-4"/><path d="M13 7h7M4 14l2 2 4-4M13 14h7M13 20h7"/>`,
  tune: `<path d="M5 4v4M5 12v8M12 4v10M12 18v2M19 4v2M19 10v10"/><circle cx="5" cy="10" r="2"/><circle cx="12" cy="16" r="2"/><circle cx="19" cy="8" r="2"/>`,
  learn: `<path d="M2.5 9.5 12 5l9.5 4.5L12 14z"/><path d="M6.5 11.5v4.2c0 1.4 2.5 2.8 5.5 2.8s5.5-1.4 5.5-2.8v-4.2"/><path d="M21.5 9.5v5"/>`,
  play: `<path d="M8 5.8v12.4a.6.6 0 0 0 .9.5l9.6-6.2a.6.6 0 0 0 0-1L8.9 5.3a.6.6 0 0 0-.9.5z"/>`,
  magic: `<path d="m4 20 11-11"/><path d="m13.5 7.5 3 3"/><path d="M18 3v3M16.5 4.5h3M20 10v2M19 11h2M9.5 3.5v2M8.5 4.5h2"/>`,
  info: `<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5"/><path d="M12 7.6v.2"/>`,
  printer: `<path d="M6 9V3h12v6"/><rect x="3" y="9" width="18" height="8" rx="2"/><path d="M7 14h10v7H7z"/>`,
  search: `<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>`,
  xray: `<rect x="3.5" y="5" width="11" height="11" rx="1.5"/><rect x="9.5" y="8" width="11" height="11" rx="1.5" stroke-dasharray="2.2 2"/>`,
  insert: `<path d="M8 4h8v16H8z"/><path d="M8 7.5h8M8 11h8M8 14.5h8"/><path d="M5 20h14"/>`,
  nut: `<path d="M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z"/><circle cx="12" cy="12" r="3.2"/>`,
  teardrop: `<path d="M12 3 6.3 8.7a8 8 0 1 0 11.4 0z"/>`,
  clearance: `<path d="M4 4v16M20 4v16"/><path d="M7.5 12h9"/><path d="m10 9.5-2.5 2.5 2.5 2.5M14 9.5l2.5 2.5-2.5 2.5"/>`,
  supports: `<path d="M3 20h18"/><path d="M5 8h14"/><path d="M8 8l-3 12M16 8l3 12"/><path d="M12 4v4"/>`,
  size: `<path d="M4 18 9 6l5 12M5.7 14h6.6"/><path d="M15 18l3-7 3 7M15.9 16h4.2"/>`,
};

/**
 * Keep a pointer's moves coming to `el` until it lifts. A pointer that has already gone (a tap so quick it lifted
 * before this ran, a touch the system took back) makes the browser throw — which must never leave a press half
 * handled, so it's swallowed: the press just isn't captured.
 */
export function capture(el: Element | null | undefined, pointerId: number): void {
  try { el?.setPointerCapture?.(pointerId); } catch { /* the pointer is no longer down */ }
}

/**
 * The wide layout: a rail down the left and panels down the right. A tablet or a desktop, and a phone on its side, where there's no height for
 * anything along the bottom. (The same words as in styles.css.)
 */
/** a phone on its side */
export const LYING = "(min-width: 600px) and (max-height: 480px)";
export const WIDE = `(min-width: 820px), ${LYING}`;
export const wide = () => window.matchMedia(WIDE).matches;
export const lying = () => window.matchMedia(LYING).matches;
