// Importing a mesh (STL / 3MF / OBJ), in the main view rather than a window: the mesh is on screen at once, its faces
// colour in as they're found, and its steps appear as they check out. Confirm at any moment brings in the best result
// checked so far — the mesh, then the plain solid, then the steps — and the work carries on: when something better is
// ready, a quiet chip offers to swap it in, as one undoable step, as long as nothing has been built on the import.
//
// The review is something to question, not just read: tap a step and its faces light up; leave it in the solid if it
// isn't wanted as a step; flip between the mesh and the part it became; tap a spot that's off the mesh to fly to it.
import { hold, release } from "./wakelock";
import * as THREE from "three";
import type { Feature, ImportFeature } from "../core/types";
import { uid } from "../core/types";
import { convertMesh, fingerprint, rememberedResult, rememberResult, BODY_PLACEHOLDER, type MeshJob } from "../mesh2solid/client";
import type { ConvertResult, MeshView, StepKey } from "../mesh2solid/pipeline";
import { optionsKey } from "../mesh2solid/keys";
import { MESH_MOST, readTriangles } from "../mesh2solid/mesh";
import { clear, h, icon } from "./dom";
import type { Viewport } from "../view/viewport";
import type { UnitChoice } from "./units";

export interface MeshPart { name: string; bytes: Uint8Array }

/** what the app gives the import to work with */
export interface MeshImportHost {
  units: "mm" | "in";
  vp: Viewport;
  /** the side panel (right on a desktop, along the bottom on a phone): the review goes in it */
  panel: HTMLElement;
  /** where the background chip goes (over the view) */
  stage: HTMLElement;
  toast(msg: string, kind?: "info" | "warn" | "error"): void;
  /** the import takes over the top bar (✕, its name, Confirm), as a tool does; `leave` gives it back */
  enter(view: ImportView): void;
  leave(): void;
  /** put features into the timeline (at the rollback point) as one undoable step */
  insert(features: Feature[], label: string): void;
  /** take these features out and put new ones where they were, as one undoable step — only if they're still there,
   *  unchanged, and nothing after them uses their body; false if not */
  swap(old: Feature[], features: Feature[], label: string): boolean;
  /** the panel changed size: the view makes room */
  updateInsets(): void;
  /** open a new part first (importing from the parts screen) */
  newPart?(name: string): Promise<void>;
  /** the result as a part of its own (when it can't be swapped in) */
  openAsNewPart?(name: string, features: Feature[]): Promise<void>;
}

/** an STL or OBJ doesn't say what units it's in: the size each reading gives, the one picked, and the file read again */
export interface UnitsQuestion { dims: number[]; choices: UnitChoice[]; pick: number; reread(scale: number): MeshPart }

export interface ImportView { title: string; confirm(): void; cancel(): void; help: string }

const b64 = (u8: Uint8Array) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const stem = (n: string) => n.replace(/\.[^.]+$/, "");

/** the triangles as a binary STL (OBJ files are kept as meshes this way too) */
/** the part as a binary STL (an OBJ read into one), turned square if it was stood square */
function asSTL(p: MeshPart, R?: number[]): Uint8Array {
  if (!/\.obj$/i.test(p.name) && !R) return p.bytes;
  const soup = readTriangles(p.bytes, p.name), n = soup.length / 9;
  if (R) for (let i = 0; i < soup.length; i += 3) {
    const x = soup[i], y = soup[i + 1], z = soup[i + 2];
    soup[i] = R[0] * x + R[1] * y + R[2] * z; soup[i + 1] = R[3] * x + R[4] * y + R[5] * z; soup[i + 2] = R[6] * x + R[7] * y + R[8] * z;
  }
  const buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + 50 * t + 12 + 4 * k, soup[9 * t + k], true);
  return new Uint8Array(buf);
}
const meshImport = (p: MeshPart, R?: number[]): ImportFeature => ({ id: uid("f"), name: `Import ${stem(p.name)}`, type: "import", format: "stl", fileName: p.name, data: b64(asSTL(p, R)) });

/** steps worked out on an imported solid, put onto the body `id` (fresh ids; a hole's cut aimed at it) — Make this a step */
export function stepsOnto(id: string, steps: Feature[]): Feature[] {
  const ids = new Map(steps.map((s) => [s.id, uid("f")]));
  const swap = (o: any): any => {
    if (Array.isArray(o)) return o.map(swap);
    if (o && typeof o === "object") { const c: any = {}; for (const k of Object.keys(o)) c[k] = swap(o[k]); return c; }
    return o === BODY_PLACEHOLDER ? id : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  };
  const out = steps.map((s) => ({ ...swap(s), id: ids.get(s.id)! }) as Feature);
  for (const s of out) if (s.type === "hole") s.targets = [id];
  return out;
}

/** the features a conversion result becomes: the rebuilt solid (or the sketches that make it), then its steps on it */
export function featuresFor(p: MeshPart, r: ConvertResult, plain = false): Feature[] {
  if (r.kind === "mesh") return [meshImport(p)];
  const id = uid("f");
  const imp: ImportFeature = {
    id, name: `${stem(p.name)}`, type: "import", format: "step", fileName: p.name, data: b64(r.step), ...(r.stepTol ? { tol: r.stepTol } : {}),
    rebuilt: { triangles: r.report.triangles, faces: r.report.faces, recognised: r.report.recognised, steps: plain ? 0 : r.steps.length, kept: r.report.kept },
  };
  if (plain) return [imp];
  // fresh ids, and anything that points at another step (a pocket's cut at its sketch) follows
  const tree = r.tree ?? [];
  const ids = new Map([...tree, ...r.steps].filter((s) => s.id !== BODY_PLACEHOLDER).map((s) => [s.id, uid("f")]));
  const swap = (o: any): any => {
    if (Array.isArray(o)) return o.map(swap);
    if (o && typeof o === "object") { const c: any = {}; for (const k of Object.keys(o)) c[k] = k === "body" && o[k] === BODY_PLACEHOLDER ? id : swap(o[k]); return c; }
    return o === BODY_PLACEHOLDER ? id : typeof o === "string" && ids.has(o) ? ids.get(o) : o;
  };
  const fresh = (s: Feature) => ({ ...swap(s), id: s.id === BODY_PLACEHOLDER ? id : ids.get(s.id)! }) as Feature;
  const steps = r.steps.map(fresh);
  for (const s of steps) if (s.type === "hole") s.targets = [id];
  return [...(tree.length ? tree.map(fresh) : [imp]), ...steps];
}

type Choice = "steps" | "solid" | "mesh";
interface PartState {
  part: MeshPart; key: string; units?: UnitsQuestion; unitPick: number;
  /** the mesh as worked on (from the worker), else as read here for the first picture */
  mesh: { V: Float32Array; F: Uint32Array | null } | null;
  roles: Uint8Array | null;
  stage: string; f: number;
  /** the plain solid, checked, while the steps are worked out */
  solid: ConvertResult | null;
  /** the finished result for the choices in hand */
  res: ConvertResult | null;
  /** a plain solid asked for (the Solid choice, when the steps' result isn't one) */
  plain: ConvertResult | null;
  remembered: boolean;
  error?: string;
  choice: Choice;
  exclude: StepKey;
  tol?: number;
  /** stood square (Stand it square): the turn, and how far it turned it */
  square?: { R: number[]; degrees: number };
  /** frame the picture again when the next mesh comes (it's been turned) */
  reframe?: boolean;
  job: MeshJob | null; plainJob: MeshJob | null;
  steps: { type: string; name: string }[];
  sel: number | null;
  show: "mesh" | "part";
  more: boolean;
  /** brought in already (Confirm before the end): what went in, and what it was */
  placed: { feats: Feature[]; was: "mesh" | "solid" | "steps" } | null;
}

/** the tolerance slider runs on a log scale: 0.001 mm (the finest Auto picks) to 0.2 mm */
const TOL_MIN = 0.001, TOL_MAX = 0.2;
const toSlider = (t: number) => Math.round(1000 * Math.log(t / TOL_MIN) / Math.log(TOL_MAX / TOL_MIN));
const fromSlider = (x: number) => TOL_MIN * Math.pow(TOL_MAX / TOL_MIN, x / 1000);
const fmtTol = (t: number) => `${t < 0.01 ? t.toFixed(4) : t.toFixed(3)} mm`;
const fmtDeg = (d: number) => `${d >= 10 ? Math.round(d) : +d.toFixed(1)}°`;
const fmtDist = (d: number) => (d >= 1 ? d.toFixed(1) : d >= 0.1 ? d.toFixed(2) : d.toFixed(3)) + " mm";

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

export async function importMeshes(host: MeshImportHost, parts0: MeshPart[], opts: { newPart?: string; units?: UnitsQuestion } = {}) {
  const states: PartState[] = parts0.map((part) => ({
    part, key: fingerprint(part.bytes), units: parts0.length === 1 ? opts.units : undefined, unitPick: opts.units?.pick ?? 0,
    mesh: null, roles: null, stage: "Reading the mesh", f: 0, solid: null, res: null, plain: null, remembered: false,
    choice: "steps", exclude: {}, job: null, plainJob: null, steps: [], sel: null, show: "mesh", more: false, placed: null,
  }));
  let cur = 0, open = true;
  const preview = new ImportPreview(host.vp);
  const panel = host.panel;
  const view: ImportView = {
    title: parts0.length > 1 ? `Import ${parts0.length} parts` : `Import ${stem(parts0[0].name)}`,
    help: "Turning the triangles back into real faces, and finding the fillets, chamfers, holes and threads so you can change them. Confirm whenever you like: what's worked out after that can be swapped in.",
    confirm: () => void confirm(),
    cancel: () => cancel(),
  };
  host.enter(view);

  // ---- the first picture: straight from the file, before the worker has even started
  states.forEach((st, i) => {
    try { const soup = readTriangles(st.part.bytes, st.part.name); st.mesh = { V: Float32Array.from(soup), F: null }; preview.setMesh(i, st.mesh.V, null); } catch { /* the worker will say what's wrong */ }
  });
  preview.frame();

  // ---- the work
  const optsOf = (st: PartState, features = true) => ({ units: host.units, features, tolerance: st.tol, exclude: features ? st.exclude : undefined, ...(st.square ? { square: st.square.R } : {}) });
  const start = async (i: number) => {
    const st = states[i];
    st.res = null; st.error = undefined; st.steps = []; st.sel = null; st.remembered = false;
    const o = optsOf(st);
    // the same file, the same choices, worked out before on this device: back at once
    const known = await rememberedResult(st.key, optionsKey(o));
    if (known && open) {
      st.res = known; st.remembered = true; st.stage = ""; st.f = 1;
      showResult(i);
      render();
      return;
    }
    st.job?.cancel();
    const job = convertMesh(st.part.bytes, st.part.name, host.units, (stage, f) => { st.stage = stage; st.f = f; if (st.placed) chip.render(); else if (i === cur) renderProgress(); }, o, {
      onMesh: (V, F) => { st.mesh = { V, F }; st.roles = null; preview.setMesh(i, V, F); if (st.reframe) { st.reframe = false; preview.frame(); } },
      onRoles: (role) => { st.roles = role; if (st.show === "mesh" || !st.res) preview.setRoles(i, role); },
      onSolid: (r) => { st.solid = r; if (i === cur && !st.placed) render(); else chip.render(); },
      onSteps: (s) => { st.steps = s; if (i === cur && !st.placed) render(); },
    });
    st.job = job;
    hold(`import${i}`);
    void job.promise.catch(() => {}).finally(() => { if (st.job === job || st.job === null) release(`import${i}`); });
    try {
      const r = await job.promise;
      if (st.job !== job) return;
      st.job = null;
      st.res = r; st.stage = ""; st.f = 1;
      void rememberResult(st.key, optionsKey(o), r);
      if (st.placed) { chip.ready(); return; }
      showResult(i);
    } catch (e: any) {
      if (st.job !== job || e?.message === "cancelled") return;
      st.job = null;
      st.error = e.message; st.stage = "";
      if (st.placed) { chip.ready(); return; }
    }
    if (open && i === cur) render();
  };
  /** the plain solid (the Solid choice), when the steps' result isn't one and none came along the way */
  const startPlain = async (i: number) => {
    const st = states[i];
    if (st.plainJob) return;
    const o = optsOf(st, false);
    const known = await rememberedResult(st.key, optionsKey(o));
    if (known) { st.plain = known; render(); return; }
    st.plainJob = convertMesh(st.part.bytes, st.part.name, host.units, (stage, f) => { if (i === cur && !st.res) { st.stage = stage; st.f = f; renderProgress(); } }, o, {}, st.key);
    try { st.plain = await st.plainJob.promise; st.plainJob = null; void rememberResult(st.key, optionsKey(o), st.plain); }
    catch (e: any) { st.plainJob = null; if (e?.message !== "cancelled") host.toast("It wouldn't come back as a plain solid", "warn"); if (st.choice === "solid") st.choice = "steps"; }
    if (st.placed) chip.ready();
    else if (open) render();
  };
  const showResult = (i: number) => {
    const st = states[i], r = st.res;
    if (!r) return;
    if (r.kind === "mesh") st.choice = st.choice === "steps" ? "mesh" : st.choice;
    else if (!r.steps.length && !r.tree && st.choice === "steps") st.choice = "solid";
    if (r.report.view) { preview.setMesh(i, r.report.view.V, r.report.view.F); st.mesh = { V: r.report.view.V, F: r.report.view.F }; }
    if (st.reframe) { st.reframe = false; preview.frame(); }
    paint(i);
  };
  /** what the picture shows for a part: its roles (or its rebuilt part), its selected step lit, its spots */
  const paint = (i: number) => {
    const st = states[i];
    const v = currentView(st);
    if (st.show === "part" && v?.part) { preview.showPart(i, v.part); preview.setSpots(i, null); return; }
    preview.showPart(i, null);
    if (st.choice === "mesh") { preview.setRoles(i, null); preview.setSpots(i, null); return; }
    const res = resultOf(st), lit = st.sel != null && res?.kind === "solid" ? res.stepLight?.[st.sel] ?? st.sel : null;
    if (v) { preview.setRoles(i, v.role, lit != null && v.step ? { step: v.step, sel: lit } : null); preview.setSpots(i, v); }
    else if (st.roles) preview.setRoles(i, st.roles);
  };
  /** the result the picture and summary are of, for the choice in hand */
  const resultOf = (st: PartState): ConvertResult | null => (st.choice === "solid" ? st.plain ?? (st.res && st.res.kind === "solid" && !st.res.steps.length && !st.res.tree ? st.res : st.solid) : st.res ?? st.solid);
  /** what the review's line describes: for Solid, what Confirm brings in; for Steps, the finished result only (till then
   *  the line says the solid's ready and how many steps so far — Confirm brings that solid in and offers the steps later) */
  const said = (st: PartState): ConvertResult | null => (st.choice === "solid" ? resultOf(st) : st.res);
  const currentView = (st: PartState): MeshView | null => (st.choice === "mesh" ? null : resultOf(st)?.report.view ?? null);

  // ---- confirm, cancel
  /** the best checked so far, for the choice in hand, and whether something better is still to come */
  const best = (st: PartState): { feats: Feature[]; was: "mesh" | "solid" | "steps"; pending: boolean } => {
    const working = !!st.job;
    if (st.choice === "mesh") return { feats: [meshImport(st.part, st.square?.R)], was: "mesh", pending: false };
    if (st.choice === "solid") {
      const s = resultOf(st);
      if (s && s.kind === "solid") return { feats: featuresFor(st.part, s, true), was: "solid", pending: false };
      return { feats: [meshImport(st.part, st.square?.R)], was: "mesh", pending: working || !!st.plainJob };
    }
    if (st.res) return st.res.kind === "solid" ? { feats: featuresFor(st.part, st.res), was: "steps", pending: false } : { feats: [meshImport(st.part, st.square?.R)], was: "mesh", pending: false };
    if (st.solid) return { feats: featuresFor(st.part, st.solid, true), was: "solid", pending: working };
    return { feats: [meshImport(st.part, st.square?.R)], was: "mesh", pending: working };
  };
  const confirm = async () => {
    if (!open) return;
    if (opts.newPart && host.newPart) await host.newPart(opts.newPart);
    const feats: Feature[] = [];
    let pending = 0;
    for (const st of states) {
      const b = best(st);
      feats.push(...b.feats);
      // (a copy of what went in, as it went in: a swap later checks the timeline still has exactly this)
      if (b.pending) { st.placed = { feats: JSON.parse(JSON.stringify(b.feats)), was: b.was }; pending++; }
      else { st.job?.cancel(); st.plainJob?.cancel(); }
    }
    host.insert(feats, "Import");
    close();
    const kinds = states.map((s) => best(s).was);
    host.toast(pending ? "Brought in — still working out the rest; it'll offer to swap it in"
      : kinds.includes("steps") ? "Imported as an editable solid" : kinds.includes("solid") ? "Imported as a solid" : "Imported as a mesh");
    if (pending) chip.show();
  };
  const cancel = () => {
    for (const st of states) { st.job?.cancel(); st.plainJob?.cancel(); }
    close();
  };
  const close = () => {
    if (!open) return;
    open = false;
    preview.dispose();
    clear(panel); panel.classList.remove("open", "imp-panel");
    host.leave();
  };

  // ---- the background chip: Confirm came before the end; when the rest is ready, swap it in
  const chip = (() => {
    const el = h("div", { class: "imp-chip", role: "status" });
    let shown = false;
    const placedStates = () => states.filter((s) => s.placed);
    const better = (st: PartState): Feature[] | null => {
      if (!st.placed) return null;
      const r = st.res;
      if (st.placed.was === "mesh") {
        if (st.choice === "solid" && st.plain?.kind === "solid") return featuresFor(st.part, st.plain, true);
        if (r?.kind === "solid") return featuresFor(st.part, r, st.choice === "solid");
        if (st.solid) return featuresFor(st.part, st.solid, true);
        return null;
      }
      if (st.placed.was === "solid" && r?.kind === "solid" && (r.steps.length || r.tree)) return featuresFor(st.part, r);
      return null;
    };
    const render = () => {
      if (!shown) return;
      const ps = placedStates();
      const working = ps.filter((s) => s.job || s.plainJob);
      clear(el);
      if (working.length) {
        const s = working[0];
        el.append(h("span", { class: "busy" }), h("span", { class: "imp-chip-text" }, `${s.stage || "Working out the steps"}… ${Math.round(Math.max(0, Math.min(1, s.f)) * 100)}%`),
          h("button", { class: "icon-btn", "aria-label": "Stop", title: "Stop working it out", onclick: () => { for (const x of ps) { x.job?.cancel(); x.plainJob?.cancel(); x.placed = null; } hide(); } }, icon("close", 18)));
        return;
      }
      const ready = ps.map((s) => [s, better(s)] as const).filter(([, f]) => f);
      if (!ready.length) { hide(); return; }
      const what = ready.some(([s]) => s.res?.kind === "solid" && (s.res.steps.length || s.res.tree)) ? "Steps ready" : "Solid ready";
      el.append(icon("magic", 20), h("span", { class: "imp-chip-text" }, what),
        h("button", { class: "btn primary small", onclick: () => swapIn(ready) }, "Swap in"),
        h("button", { class: "icon-btn", "aria-label": "Keep what's in", title: "Keep what's in", onclick: () => { for (const s of ps) s.placed = null; hide(); } }, icon("close", 18)));
    };
    const swapIn = (ready: (readonly [PartState, Feature[] | null])[]) => {
      let ok = 0;
      const stuck: [PartState, Feature[]][] = [];
      for (const [s, f] of ready) {
        if (!s.placed || !f) continue;
        if (host.swap(s.placed.feats, f, "Swap in steps")) ok++;
        else stuck.push([s, f]);
        s.placed = null;
      }
      hide();
      if (ok) host.toast(ok === 1 ? "Swapped in — one undo puts it back" : `Swapped in ${ok} parts — one undo each puts them back`);
      if (stuck.length) {
        const [s, f] = stuck[0];
        if (host.openAsNewPart) {
          const b = h("div", { class: "imp-chip", role: "status" }, h("span", { class: "imp-chip-text" }, "You've built on the import since, so it wasn't swapped"),
            h("button", { class: "btn small", onclick: () => { b.remove(); void host.openAsNewPart!(stem(s.part.name), f); } }, "Open as a new part"),
            h("button", { class: "icon-btn", "aria-label": "Dismiss", onclick: () => b.remove() }, icon("close", 18)));
          host.stage.append(b);
          setTimeout(() => b.remove(), 15000);
        } else host.toast("You've built on the import since, so it wasn't swapped in", "warn");
      }
    };
    const hide = () => { shown = false; el.remove(); };
    return {
      show: () => { shown = true; host.stage.append(el); render(); },
      render, ready: () => render(),
    };
  })();

  // ---- the panel
  const progressBar = h("i", null);
  const progressText = h("span", { class: "imp-stage" });
  const progressEl = h("div", { class: "imp-progress" }, h("div", { class: "m2s-bar", role: "progressbar" }, progressBar), progressText);
  const renderProgress = () => {
    const st = states[cur];
    // (working from the moment it opens: before the worker's job starts there's a look for a remembered result)
    const busy = !!st.job || (st.choice === "solid" && !!st.plainJob) || (!st.res && !st.error);
    progressEl.hidden = !busy;
    progressBar.style.width = `${Math.round(Math.max(0.03, Math.min(1, st.f)) * 100)}%`;
    progressText.textContent = st.stage ? `${st.stage}…` : "";
    if (!busy) return;
    // (the plain line, while it works)
    const line = panel.querySelector(".imp-line");
    if (line && !st.res) line.textContent = lineFor(st, said(st));
  };

  const render = () => {
    if (!open) return;
    const st = states[cur];
    panel.classList.add("open", "imp-panel");
    clear(panel);
    const r = resultOf(st);
    // tabs (several parts)
    const tabs = states.length > 1 ? h("div", { class: "m2s-tabs" }, ...states.map((s, i) => h("button", { class: `chip${i === cur ? " on" : ""}`, onclick: () => { cur = i; preview.focus(i); render(); } }, stem(s.part.name), s.job ? h("span", { class: "busy" }) : null))) : null;
    const head = h("header", { class: "panel-head" }, icon("import", 20), h("h2", null, stem(st.part.name)), st.remembered ? h("span", { class: "imp-tag", title: "Worked out the last time this file came in" }, "Remembered") : null);
    const line = h("p", { class: "imp-line" }, lineFor(st, said(st)));
    // saved tilted (turned to print, or exported at an angle): stand it square, its main faces on the axes
    const tilt = (st.res ?? st.solid)?.report.square;
    const squareRow = st.square
      ? h("div", { class: "imp-square on" }, h("span", null, `Stood square — turned ${fmtDeg(st.square.degrees)}`),
        h("button", { class: "btn ghost small", onclick: () => setSquare(st, undefined) }, "Put back"))
      : tilt ? h("div", { class: "imp-square" }, h("span", null, `It's sitting ${fmtDeg(tilt.degrees)} off square`),
        h("button", { class: "btn small", title: "Turn it so its main faces lie on the axes", onclick: () => setSquare(st, tilt) }, "Stand it square")) : null;
    // steps, as chips: tap one and its faces light up
    const chips = h("div", { class: "imp-chips" });
    const res = st.choice === "steps" ? st.res : null;
    if (res?.kind === "solid") {
      if (res.tree) {
        const tr = res.report.tree, pc = tr?.pieces ?? 0;
        chips.append(h("span", { class: "imp-chip-step base", title: pc ? "Sketches for most of it; the odd piece that isn't a sketch pushed up comes in as a solid, joined on" : "" }, icon(tr?.kind === "revolve" ? "revolve" : "sketch", 16),
          tr?.kind === "revolve" ? "Profile, spun round" : `${tr?.sketches ?? 0} sketch${tr?.sketches === 1 ? "" : "es"}${pc ? ` + ${pc} solid piece${pc === 1 ? "" : "s"}` : ""}`));
      }
      res.steps.forEach((s, i) => {
        if (s.type === "sketch") return;
        chips.append(h("button", { class: `imp-chip-step${st.sel === i ? " on" : ""}`, "aria-pressed": String(st.sel === i), onclick: () => { st.sel = st.sel === i ? null : i; paint(cur); render(); } }, icon(stepIcon(s), 16), s.name));
      });
      // turned off by you: back on with a tap
      const off = offSteps(st);
      if (off) chips.append(h("button", { class: "imp-chip-step off", title: "Steps you left in the solid", onclick: () => { st.exclude = {}; void start(cur); render(); } }, icon("undo", 16), `${off} left in the solid · put back`));
    } else if (st.choice === "steps" && st.job && st.steps.length) {
      for (const s of st.steps) if (s.type !== "sketch") chips.append(h("span", { class: "imp-chip-step pending" }, icon(stepIcon(s as any), 16), s.name));
    }
    // the selected step: leave it in the solid
    let selRow: HTMLElement | null = null;
    if (res?.kind === "solid" && st.sel != null) {
      const key = res.stepKeys?.[st.sel];
      selRow = h("div", { class: "imp-sel" },
        h("span", null, key ? "Don't want this as a step?" : res.tree && res.report.tree?.kind === "revolve" ? "This one's cut into the profile." : "This one goes with the step it's lit up with."),
        key ? h("button", { class: "btn small", disabled: !!st.job, onclick: () => { st.exclude = mergeKeys(st.exclude, key); st.sel = null; void start(cur); render(); } }, "Leave it in the solid") : null);
    }
    // bring it in as
    const canSteps = !(st.res && (st.res.kind === "mesh" || (!st.res.steps.length && !st.res.tree)));
    const canSolid = !(st.res?.kind === "mesh") || !!st.plain;
    const opt = (c: Choice, label: string, ok: boolean) => h("button", { class: `seg${st.choice === c ? " on" : ""}`, role: "radio", "aria-checked": String(st.choice === c), disabled: !ok, onclick: () => choose(c) }, label);
    const choiceRow = h("div", { class: "segmented m2s-choice", role: "radiogroup", "aria-label": "Bring it in as" }, opt("steps", "Steps", canSteps), opt("solid", "Solid", canSolid), opt("mesh", "Mesh", true));
    const choiceNote = h("p", { class: "note" }, st.choice === "steps" ? "A solid with its rounds, holes and pockets as steps you can change."
      : st.choice === "solid" ? "One solid, its rounds and holes part of it: lighter, nothing to edit but its faces."
      : `The mesh itself, its flat areas as faces to sketch on: move it, cut it, combine it and print it.${trianglesIn(st) > MESH_MOST ? ` It has ${trianglesIn(st).toLocaleString("en-US")} triangles, so it's thinned to about ${MESH_MOST.toLocaleString("en-US")}, by as little as that takes.` : ""}`);
    // mesh / part
    const v = currentView(st);
    const flip = v?.part ? h("div", { class: "segmented small imp-flip", role: "radiogroup", "aria-label": "Show" },
      ...(["mesh", "part"] as const).map((k) => h("button", { class: `seg${st.show === k ? " on" : ""}`, role: "radio", "aria-checked": String(st.show === k), onclick: () => { st.show = k; paint(cur); render(); } }, k === "mesh" ? "The mesh" : "What it became"))) : null;
    // spots off the mesh: a short list to fly to
    const spots = v && st.show === "mesh" ? spotsOf(v) : [];
    const spotList = spots.length ? h("div", { class: "imp-spots" },
      h("div", { class: "m2s-label" }, `${spots.length === 1 ? "A spot" : `${spots.length} spots`} off the mesh`),
      ...spots.slice(0, 6).map((sp, k) => h("button", { class: "imp-spot", onclick: () => preview.flyTo(sp.box) }, h("i", null), `${k + 1}`, h("span", null, `${fmtDist(sp.d)} off`), h("small", null, sp.n > 1 ? `${sp.n} corners` : "1 corner")))) : null;
    // the legend
    const legend = h("div", { class: "m2s-legend" });
    if (st.show === "mesh" && st.choice !== "mesh") {
      const roles = v?.role ?? st.roles;
      const count = (k: number) => (roles ? roles.reduce((n: number, x: number) => n + (x === k ? 1 : 0), 0) : 0);
      for (const [k, label, n] of [["step", "Steps", count(1)], ["face", "Faces", count(0)], ["facet", "Facets", count(2)]] as const) if (n) legend.append(h("span", { class: `m2s-key k-${k}` }, h("i", null), label));
    }
    // more: tolerance, units, notes
    const more = h("details", { class: "imp-more", open: st.more, ontoggle: (e: Event) => { st.more = (e.target as HTMLDetailsElement).open; host.updateInsets(); } }, h("summary", null, "More"), ...moreBody(st));
    panel.append(...[tabs, head, line, squareRow, progressEl, chips.childNodes.length ? chips : null, selRow, legend.childNodes.length ? legend : null, flip,
      h("div", { class: "m2s-section" }, h("div", { class: "m2s-label" }, "Bring it in as"), choiceRow, choiceNote),
      spotList, more].filter(Boolean) as HTMLElement[]);
    renderProgress();
    paint(cur);
    host.updateInsets();
  };

  const moreBody = (st: PartState): HTMLElement[] => {
    const out: HTMLElement[] = [];
    // units (an STL doesn't say)
    if (st.units) {
      const u = st.units;
      const fmt = (x: number) => (x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)).replace(/\.?0+$/, "");
      const sel = h("select", { class: "imp-units", "aria-label": "Units the file is in", onchange: (e: Event) => setUnits(st, +(e.target as HTMLSelectElement).value) },
        ...u.choices.map((c, i) => h("option", { value: String(i), selected: i === st.unitPick }, `${c.label} — ${u.dims.map((d) => fmt(d * c.scale)).join(" × ")} mm`)));
      out.push(h("label", { class: "field" }, h("div", { class: "field-label" }, "The file is in"), sel));
    }
    // tolerance
    const r = st.res ?? st.solid;
    const t = st.tol ?? r?.report.tol ?? r?.report.autoTol ?? 0.01;
    const autoTol = r?.report.autoTol;
    const tolVal = h("span", { class: "m2s-tolval" }, fmtTol(t) + (autoTol != null && Math.abs(t - autoTol) < 1e-9 ? " (auto)" : ""));
    const slider = h("input", { type: "range", min: "0", max: "1000", step: "1", value: String(toSlider(t)), "aria-label": "Tolerance", disabled: !!st.job }) as HTMLInputElement;
    const rebuild = h("button", { class: "btn small", disabled: true, onclick: () => { void start(cur); render(); } }, "Rebuild");
    const auto = h("button", { class: "btn ghost small", disabled: !!st.job, onclick: () => { st.tol = undefined; void start(cur); render(); } }, "Auto");
    slider.oninput = () => { st.tol = fromSlider(+slider.value); tolVal.textContent = fmtTol(st.tol); rebuild.disabled = !(Math.abs(st.tol - (st.res?.report.tol ?? st.tol)) > 1e-9); };
    out.push(h("div", { class: "m2s-tol" }, h("label", null, "Tolerance ", tolVal), slider, h("div", { class: "row-actions" }, auto, rebuild),
      h("p", { class: "note" }, "How closely the faces must follow the mesh. Auto is right nearly every time; looser finds more flat and round faces in a rough mesh, tighter keeps fine detail.")));
    // notes
    const res = resultOf(st);
    for (const n of notesFor(st, res)) out.push(h("p", { class: "note" }, n));
    return out;
  };
  const setUnits = (st: PartState, k: number) => {
    if (!st.units || k === st.unitPick) return;
    st.unitPick = k;
    st.job?.cancel(); st.plainJob?.cancel();
    st.part = st.units.reread(st.units.choices[k].scale);
    st.key = fingerprint(st.part.bytes);
    st.res = null; st.solid = null; st.plain = null; st.exclude = {};
    try { const soup = readTriangles(st.part.bytes, st.part.name); st.mesh = { V: Float32Array.from(soup), F: null }; preview.setMesh(cur, st.mesh.V, null); preview.frame(); } catch { /* */ }
    void start(cur);
    render();
  };
  /** stand it square (or put it back as it was): the same file, turned, worked out again */
  const setSquare = (st: PartState, sq: { R: number[]; degrees: number } | undefined) => {
    st.job?.cancel(); st.plainJob?.cancel(); st.job = null; st.plainJob = null;
    st.square = sq; st.reframe = true;
    st.res = null; st.solid = null; st.plain = null; st.exclude = {}; st.sel = null; st.show = "mesh";
    void start(cur);
    render();
  };
  const choose = (c: Choice) => {
    const st = states[cur];
    st.choice = c; st.sel = null;
    if (c === "solid" && !resultOf(st)) void startPlain(cur);
    render();
  };

  // go
  render();
  for (let i = 0; i < states.length; i++) void start(i);
}

/** how many triangles the part's mesh has */
const trianglesIn = (st: PartState) => (st.mesh?.F ? st.mesh.F.length / 3 : (st.mesh?.V.length ?? 0) / 9);

// ------------------------------------------------------------------ words
/**
 * What the review says it has (`r`: `said`). With the Solid choice the line used to pick its own result and described
 * the steps' solid ("A solid of 29 faces") while the plain solid was still being worked out — Confirm brought the mesh.
 */
function lineFor(st: PartState, r: ConvertResult | null): string {
  if (st.error && !r) return `It couldn't be rebuilt (${st.error}): it can come in as a mesh.`;
  if (st.choice === "mesh") return "The mesh, as it is.";
  if (!r && st.choice === "solid") return "Working out the plain solid. Confirm whenever you like — it can follow.";
  if (!r) {
    if (st.solid) return `The solid's ready — ${st.steps.length ? `${st.steps.filter((s) => s.type !== "sketch").length} steps so far` : "working out its steps"}. Confirm whenever you like.`;
    return "Working out how it was made. Confirm whenever you like — the rest can follow.";
  }
  if (r.kind === "mesh") return r.reason === "organic" ? "A sculpted or scanned shape: it stays a mesh." : r.reason === "detailed" ? "Mostly fine freeform detail: it stays a mesh." : "It couldn't be rebuilt cleanly: it comes in as a mesh.";
  const v = r.report.view;
  const facets = v ? v.role.reduce((n: number, x: number) => n + (x === 2 ? 1 : 0), 0) / Math.max(1, v.role.length) : 0;
  const bits: string[] = [];
  const pc = r.report.tree?.pieces ?? 0;
  if (st.choice === "steps" && r.tree) bits.push(r.report.tree?.kind === "revolve" ? "a profile spun round" : `${r.report.tree?.sketches} sketch${r.report.tree?.sketches === 1 ? "" : "es"}${pc ? ` and ${pc === 1 ? "a solid piece" : `${pc} solid pieces`}` : ""}`);
  else bits.push(`a solid of ${r.report.faces} face${r.report.faces === 1 ? "" : "s"}`);
  const n = st.choice === "steps" ? r.steps.filter((s) => s.type !== "sketch").length : 0;
  if (n) bits.push(`${n} step${n === 1 ? "" : "s"}`);
  const pct = Math.round(facets * 100);
  return `${cap(bits.join(", "))}${facets > 0.005 ? `, ${Math.max(1, pct)}% left as facets` : ""}.`;
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function notesFor(st: PartState, r: ConvertResult | null): string[] {
  if (!r || r.kind === "mesh") return [];
  const out: string[] = [];
  const s = r.report;
  if (st.choice === "steps" && s.tree) out.push(s.tree.kind === "revolve" ? "Rebuilt the way it was made: a profile sketch spun round its axis. Change the sketch and the part follows."
    : `Rebuilt the way it was made: ${s.tree.sketches - (s.tree.cuts ?? 0) === 1 ? "a sketch pushed up into a solid" : `${s.tree.sketches - (s.tree.cuts ?? 0)} sketches pushed up in layers`}${s.tree.cuts ? `, ${s.tree.cuts === 1 ? "a pocket" : `${s.tree.cuts} pockets`} cut into it` : ""}.`
      + (s.tree.pieces ? ` ${s.tree.pieces === 1 ? "One piece isn't" : `${s.tree.pieces} pieces aren't`} a sketch pushed up, so ${s.tree.pieces === 1 ? "it comes" : "they come"} in as a solid joined on — the sketches still change the rest.` : ""));
  if (st.choice === "steps" && s.kept) out.push(`${s.kept} rounded or drilled spot${s.kept > 1 ? "s" : ""} couldn't come back cleanly as a step, so ${s.kept > 1 ? "they're" : "it's"} part of the solid.`);
  const v = s.view;
  if (v?.off.length) out.push(`The red spots are where it differs from the mesh by more than ${fmtTol(Math.max(0.05, 6 * s.tol))}.`);
  for (const w of s.warnings) out.push(w + ".");
  return out;
}
function stepIcon(s: { type: string; kind?: string }): string {
  return s.type === "fillet" ? "fillet" : s.type === "chamfer" ? "chamfer" : s.type === "hole" ? "hole" : s.type === "thread" ? "thread" : s.type === "extrude" ? "extrude" : s.type === "revolve" ? "revolve" : "magic";
}
function offSteps(st: PartState): number { const e = st.exclude; return (e.blends?.length ?? 0) + (e.holes?.length ?? 0) + (e.threads?.length ?? 0) + (e.pockets?.length ?? 0); }
function mergeKeys(a: StepKey, b: StepKey): StepKey {
  const m = (x?: number[], y?: number[]) => [...new Set([...(x ?? []), ...(y ?? [])])];
  return { blends: m(a.blends, b.blends), holes: m(a.holes, b.holes), threads: m(a.threads, b.threads), pockets: m(a.pockets, b.pockets) };
}

/** the corners off the mesh gathered into spots (corners near one another are one spot), the worst first */
export function spotsOf(v: MeshView): { d: number; n: number; box: THREE.Box3 }[] {
  if (!v.off.length) return [];
  const P = (i: number) => new THREE.Vector3(v.V[3 * v.off[i]], v.V[3 * v.off[i] + 1], v.V[3 * v.off[i] + 2]);
  const all = new THREE.Box3(); for (let i = 0; i < v.V.length; i += 3) all.expandByPoint(new THREE.Vector3(v.V[i], v.V[i + 1], v.V[i + 2]));
  const r = Math.max(1, all.getSize(new THREE.Vector3()).length() * 0.04);
  const parent = v.off.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  // (a grid of cells r across: only neighbouring cells can hold corners within r)
  const cells = new Map<string, number[]>();
  const key = (p: THREE.Vector3) => `${Math.floor(p.x / r)},${Math.floor(p.y / r)},${Math.floor(p.z / r)}`;
  const pts = Array.from(v.off, (_, i) => P(i));
  pts.forEach((p, i) => { const k = key(p); (cells.get(k) ?? cells.set(k, []).get(k)!).push(i); });
  pts.forEach((p, i) => {
    const c = [Math.floor(p.x / r), Math.floor(p.y / r), Math.floor(p.z / r)];
    for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++)
      for (const j of cells.get(`${c[0] + x},${c[1] + y},${c[2] + z}`) ?? []) if (j > i && p.distanceTo(pts[j]) < r) { const a = find(i), b = find(j); if (a !== b) parent[b] = a; }
  });
  const groups = new Map<number, number[]>();
  pts.forEach((_, i) => { const g = find(i); (groups.get(g) ?? groups.set(g, []).get(g)!).push(i); });
  return [...groups.values()].map((g) => {
    const box = new THREE.Box3(); let d = 0;
    for (const i of g) { box.expandByPoint(pts[i]); d = Math.max(d, v.offDist?.[i] ?? 0); }
    box.expandByScalar(r * 0.75);
    return { d, n: g.length, box };
  }).sort((a, b) => b.d - a.d);
}

// ------------------------------------------------------------------ the picture, in the main view
/**
 * The meshes being imported, drawn in the main view where they'll go: each triangle shaded by what it is so far —
 * a face found (light), a step (marigold), facets (teal), or not yet known (grey) — the spots that are off the mesh in
 * red, or the part it became. A selected step lights up and the rest dims.
 */
class ImportPreview {
  private group = new THREE.Group();
  private parts: { mesh: THREE.Mesh | null; part: THREE.Mesh | null; spots: THREE.Points | null; F: Uint32Array | null; n: number }[] = [];
  private mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, metalness: 0, flatShading: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  private partMat = new THREE.MeshStandardMaterial({ color: 0xd9dee2, roughness: 0.6, metalness: 0, side: THREE.DoubleSide });
  constructor(private vp: Viewport) {
    this.group.userData.noFit = true;
    vp.overlayGroup.add(this.group);
  }
  private colours() {
    const surf = new THREE.Color(css("--surface", "#ffffff")).lerp(new THREE.Color(css("--line", "#d3d9d6")), 0.6);
    return [surf, new THREE.Color(css("--marigold", "#f2b33d")), new THREE.Color(css("--teal", "#2e8c86")), new THREE.Color("#a7b0b7")];
  }
  /** a part's triangles: indexed (the worker's welded mesh) or a plain list of corners (as read here) */
  setMesh(i: number, V: Float32Array, F: Uint32Array | null) {
    const e = (this.parts[i] ??= { mesh: null, part: null, spots: null, F: null, n: 0 });
    if (e.mesh) { this.group.remove(e.mesh); e.mesh.geometry.dispose(); }
    const nt = F ? F.length / 3 : V.length / 9;
    const pos = new Float32Array(nt * 9);
    if (F) for (let t = 0; t < nt; t++) for (let j = 0; j < 3; j++) { const v = F[3 * t + j]; pos[9 * t + 3 * j] = V[3 * v]; pos[9 * t + 3 * j + 1] = V[3 * v + 1]; pos[9 * t + 3 * j + 2] = V[3 * v + 2]; }
    else pos.set(V.subarray(0, nt * 9));
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const col = new Float32Array(nt * 9);
    const grey = this.colours()[3];
    for (let k = 0; k < nt * 3; k++) col.set([grey.r, grey.g, grey.b], 3 * k);
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere();
    e.mesh = new THREE.Mesh(g, this.mat);
    e.F = F; e.n = nt;
    this.group.add(e.mesh);
    this.vp.requestRender();
  }
  /** shade each triangle by its role (null: the plain mesh); with a step selected, light it and dim the rest */
  setRoles(i: number, role: Uint8Array | null, sel: { step: Int16Array; sel: number } | null = null) {
    const e = this.parts[i];
    if (!e?.mesh || (role && role.length !== e.n)) return;
    const C = this.colours(), col = e.mesh.geometry.getAttribute("color") as THREE.BufferAttribute;
    const arr = col.array as Float32Array, dim = new THREE.Color(css("--paper", "#f6f7f5"));
    const tmp = new THREE.Color();
    for (let t = 0; t < e.n; t++) {
      let c = !role ? C[3] : C[role[t] === 255 ? 3 : role[t]] ?? C[3];
      if (sel) {
        if (sel.step[t] === sel.sel) c = C[1];
        else { tmp.copy(c === C[1] ? C[0] : c).lerp(dim, 0.55); c = tmp; }
      }
      for (let k = 0; k < 3; k++) { arr[9 * t + 3 * k] = c.r; arr[9 * t + 3 * k + 1] = c.g; arr[9 * t + 3 * k + 2] = c.b; }
    }
    col.needsUpdate = true;
    this.vp.requestRender();
  }
  /** the red spots (the corners off the mesh) */
  setSpots(i: number, v: MeshView | null) {
    const e = this.parts[i]; if (!e) return;
    if (e.spots) { this.group.remove(e.spots); e.spots.geometry.dispose(); (e.spots.material as THREE.Material).dispose(); e.spots = null; }
    if (!v?.off.length) { this.vp.requestRender(); return; }
    const op = new Float32Array(v.off.length * 3);
    v.off.forEach((k, j) => op.set([v.V[3 * k], v.V[3 * k + 1], v.V[3 * k + 2]], 3 * j));
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(op, 3));
    e.spots = new THREE.Points(g, new THREE.PointsMaterial({ color: new THREE.Color(css("--red", "#c8473f")), size: 7, sizeAttenuation: false, depthTest: false }));
    e.spots.renderOrder = 3;
    this.group.add(e.spots);
    this.vp.requestRender();
  }
  /** the part it became, in place of the mesh (null: back to the mesh) */
  showPart(i: number, part: { V: Float32Array; F: Uint32Array } | null) {
    const e = this.parts[i]; if (!e) return;
    if (e.part) { this.group.remove(e.part); e.part.geometry.dispose(); e.part = null; }
    if (part) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(part.V, 3));
      g.setIndex(new THREE.BufferAttribute(part.F, 1));
      g.computeVertexNormals();
      e.part = new THREE.Mesh(g, this.partMat);
      this.group.add(e.part);
    }
    if (e.mesh) e.mesh.visible = !part;
    this.vp.requestRender();
  }
  private box(i?: number): THREE.Box3 {
    const b = new THREE.Box3();
    this.parts.forEach((e, k) => { if ((i == null || i === k) && e?.mesh?.geometry.boundingBox) b.union(e.mesh.geometry.boundingBox); });
    return b;
  }
  /** frame what's coming in (less is more: only when it isn't already all in view at a workable size) */
  frame() {
    const b = this.box(); if (b.isEmpty()) return;
    requestAnimationFrame(() => this.vp.frameBox(b, { fill: 0.7 }));
  }
  focus(i: number) { const b = this.box(i); if (!b.isEmpty()) this.vp.frameBox(b, { fill: 0.7 }); }
  flyTo(b: THREE.Box3) { this.vp.frameBox(b, { fill: 0.35 }); }
  dispose() {
    for (const e of this.parts) for (const o of [e?.mesh, e?.part, e?.spots]) if (o) { o.geometry.dispose(); if (o instanceof THREE.Points) (o.material as THREE.Material).dispose(); }
    this.mat.dispose(); this.partMat.dispose();
    this.vp.overlayGroup.remove(this.group);
    this.vp.requestRender();
  }
}
