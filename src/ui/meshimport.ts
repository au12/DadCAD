// Importing a mesh (STL / 3MF / OBJ): it's rebuilt into a real solid on the way in, with its fillets, chamfers, holes
// and threads as steps you can change or delete. Progress, then a look at what came of it before it goes in: the mesh
// shaded by what each part came back as, how closely to follow the mesh, and whether to bring it in with its steps, as
// one plain solid, or as the mesh itself.
import type { Feature, ImportFeature } from "../core/types";
import { uid } from "../core/types";
import { convertMesh, BODY_PLACEHOLDER } from "../mesh2solid/client";
import type { ConvertResult } from "../mesh2solid/pipeline";
import { readTriangles } from "../mesh2solid/mesh";
import { h, icon } from "./dom";
import { meshPreview, type Preview } from "./meshpreview";

export interface MeshPart { name: string; bytes: Uint8Array }

/** what the app gives the dialog to work with */
export interface MeshImportHost {
  units: "mm" | "in";
  toast(msg: string, kind?: "info" | "warn" | "error"): void;
  /** put features into the timeline (at the rollback point) as one undoable step; returns false if it couldn't */
  insert(features: Feature[], label: string): void;
  /** take back the last insert (for "keep as mesh") and put these in instead */
  replaceLast(features: Feature[], label: string): void;
  fit(): void;
  /** open a new part first (importing from the parts screen) */
  newPart?(name: string): Promise<void>;
}

const b64 = (u8: Uint8Array) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };

/** the triangles as a binary STL (OBJ files are kept as meshes this way too) */
function asSTL(p: MeshPart): Uint8Array {
  if (!/\.obj$/i.test(p.name)) return p.bytes;
  const soup = readTriangles(p.bytes, p.name), n = soup.length / 9;
  const buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + 50 * t + 12 + 4 * k, soup[9 * t + k], true);
  return new Uint8Array(buf);
}
const stem = (n: string) => n.replace(/\.[^.]+$/, "");
const meshImport = (p: MeshPart): ImportFeature => ({ id: uid("f"), name: `Import ${stem(p.name)}`, type: "import", format: "stl", fileName: p.name, data: b64(asSTL(p)) });

/** the features a conversion result becomes: the rebuilt solid, then its steps on it */
function featuresFor(p: MeshPart, r: ConvertResult): Feature[] {
  if (r.kind === "mesh") return [meshImport(p)];
  const id = uid("f");
  const imp: ImportFeature = {
    id, name: `${stem(p.name)}`, type: "import", format: "step", fileName: p.name, data: b64(r.step),
    rebuilt: { triangles: r.report.triangles, faces: r.report.faces, recognised: r.report.recognised, steps: r.steps.length, kept: r.report.kept },
  };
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
  // the base as the sketches and extrusions that make it, when it could be worked out; else the rebuilt solid
  return [...(tree.length ? tree.map(fresh) : [imp]), ...steps];
}

type Choice = "steps" | "solid" | "mesh";
interface PartState { part: MeshPart; res: ConvertResult | null; error?: string; solid?: ConvertResult | null; choice: Choice; tol?: number }

/** the tolerance slider runs on a log scale: 0.001 mm (the finest Auto picks) to 0.2 mm */
const TOL_MIN = 0.001, TOL_MAX = 0.2;
const toSlider = (t: number) => Math.round(1000 * Math.log(t / TOL_MIN) / Math.log(TOL_MAX / TOL_MIN));
const fromSlider = (x: number) => TOL_MIN * Math.pow(TOL_MAX / TOL_MIN, x / 1000);
const fmtTol = (t: number) => `${t < 0.01 ? t.toFixed(4) : t.toFixed(3)} mm`;

export async function importMeshes(host: MeshImportHost, parts: MeshPart[], opts: { newPart?: string } = {}) {
  let cancelled = false;
  let job: ReturnType<typeof convertMesh> | null = null;
  const stage = h("div", { class: "m2s-stage" }, "Getting ready…");
  const bar = h("i", null);
  const which = h("div", { class: "m2s-file" });
  const close = () => { preview?.dispose(); modal.remove(); };
  const cancel = h("button", { class: "btn ghost", onclick: () => { cancelled = true; job?.cancel(); close(); } }, "Cancel");
  const progressEls = [which, h("div", { class: "m2s-bar", role: "progressbar" }, bar), stage];
  const body = h("div", { class: "m2s-body" },
    ...progressEls,
    h("p", { class: "note" }, "Turning the triangles back into real faces, and finding the fillets, chamfers, holes and threads, so you can change them."),
    h("div", { class: "row-actions end" }, cancel));
  const card = h("div", { class: "modal-card m2s" },
    h("header", { class: "panel-head" }, h("h2", null, "Import mesh")),
    body);
  const modal = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "Import mesh" }, card);
  let preview: Preview | null = null;
  document.body.append(modal);

  /** one conversion, with the progress bar; null if it failed (`err` says why) */
  const run = async (p: MeshPart, o: { tolerance?: number; features?: boolean }, err: (m: string) => void): Promise<ConvertResult | null> => {
    try {
      job = convertMesh(p.bytes, p.name, host.units, (st, f) => {
        stage.textContent = `${st}…`;
        bar.style.width = `${Math.round(Math.max(0.03, Math.min(1, f)) * 100)}%`;
      }, o);
      return await job.promise;
    } catch (e: any) { err(e.message); return null; } finally { job = null; }
  };

  const states: PartState[] = [];
  for (let i = 0; i < parts.length && !cancelled; i++) {
    const p = parts[i];
    which.textContent = parts.length > 1 ? `${p.name} — ${i + 1} of ${parts.length}` : p.name;
    const st: PartState = { part: p, res: null, choice: "steps" };
    st.res = await run(p, {}, (m) => { st.error = m; });
    if (cancelled) return;
    st.choice = st.res?.kind === "solid" ? (st.res.steps.length || st.res.tree ? "steps" : "solid") : "mesh";
    if (st.res?.kind === "solid" && st.choice === "solid") st.solid = st.res;
    states.push(st);
  }
  if (cancelled) return;

  // ---- the review: what came back, before any of it goes into the part
  let cur = 0;
  preview = meshPreview();
  const title = h("div", { class: "m2s-file" });
  const tabs = h("div", { class: "m2s-tabs" });
  const legend = h("div", { class: "m2s-legend" });
  const info = h("div", { class: "m2s-info" });
  const choiceRow = h("div", { class: "segmented m2s-choice", role: "radiogroup", "aria-label": "Bring it in as" });
  const choiceNote = h("p", { class: "note" });
  const tolVal = h("span", { class: "m2s-tolval" });
  const slider = h("input", { type: "range", min: "0", max: "1000", step: "1", "aria-label": "Tolerance" }) as HTMLInputElement;
  const auto = h("button", { class: "btn ghost small" }, "Auto");
  const rebuild = h("button", { class: "btn small" }, "Rebuild");
  const busy = h("div", { class: "m2s-busy" }, ...progressEls);
  const importBtn = h("button", { class: "btn primary" }, "Import");
  const cancel2 = h("button", { class: "btn ghost", onclick: () => { cancelled = true; job?.cancel(); close(); } }, "Cancel");
  const tolRow = h("div", { class: "m2s-tol" },
    h("label", null, "Tolerance ", tolVal), slider, h("div", { class: "row-actions" }, auto, rebuild),
    h("p", { class: "note" }, "How closely the faces must follow the mesh. Looser finds more flat and round faces in a rough mesh; tighter keeps fine detail. Rebuild to try it."));

  const result = (st: PartState) => (st.choice === "solid" ? st.solid ?? st.res : st.res);
  const setBusy = (on: boolean) => { busy.hidden = !on; for (const b of [importBtn, rebuild, auto, slider]) (b as any).disabled = on; choiceRow.querySelectorAll("button").forEach((b) => ((b as HTMLButtonElement).disabled = on)); };
  const render = () => {
    const st = states[cur];
    title.textContent = st.part.name;
    tabs.replaceChildren(...(states.length > 1 ? states.map((s, i) => h("button", { class: `chip${i === cur ? " on" : ""}`, onclick: () => { cur = i; render(); } }, stem(s.part.name))) : []));
    const r = result(st);
    const v = st.choice === "mesh" ? null : r?.report.view ?? null;
    preview!.show(v ?? (st.res?.report.view ? { ...st.res.report.view, role: new Uint8Array(st.res.report.view.role.length).fill(2), off: new Uint32Array() } : null));
    const count = (k: number) => (v ? v.role.reduce((n: number, x: number) => n + (x === k ? 1 : 0), 0) : 0);
    legend.replaceChildren(
      ...(v ? [["step", "Steps", count(1)], ["face", "Faces", count(0)], ["facet", "Facets", count(2)]] as const : [["facet", "Mesh", 1]] as const)
        .filter(([, , n]) => n).map(([k, label]) => h("span", { class: `m2s-key k-${k}` }, h("i", null), label)),
      ...(v && v.off.length ? [h("span", { class: "m2s-key k-off" }, h("i", null), `${v.off.length} spot${v.off.length > 1 ? "s" : ""} off the mesh`)] : []));
    info.replaceChildren(st.choice === "mesh" || !r ? meshNote(st) : summary({ part: st.part, res: r, error: st.error }, st.choice === "solid"));
    const canSteps = st.res?.kind === "solid" && (st.res.steps.length > 0 || !!st.res.tree);
    const opt = (c: Choice, label: string, ok: boolean) => h("button", { class: `seg${st.choice === c ? " on" : ""}`, role: "radio", "aria-checked": String(st.choice === c), disabled: !ok, onclick: () => choose(c) }, label);
    choiceRow.replaceChildren(opt("steps", "Steps", canSteps), opt("solid", "Solid", st.res?.kind === "solid"), opt("mesh", "Mesh", true));
    choiceNote.textContent = st.choice === "steps" ? "A solid with its fillets, chamfers, holes and pockets as steps you can change."
      : st.choice === "solid" ? "One solid, its rounds and holes part of it: lighter, nothing to edit but its faces."
      : "The triangles as they are: move, cut, combine and print it, but no faces or edges to work on.";
    const t = st.tol ?? st.res?.report.tol ?? st.res?.report.autoTol ?? 0.01;
    slider.value = String(toSlider(t));
    const autoTol = st.res?.report.autoTol;
    tolVal.textContent = fmtTol(t) + (autoTol != null && Math.abs(t - autoTol) < 1e-9 ? " (auto)" : "");
    rebuild.disabled = !(Math.abs(t - (st.res?.report.tol ?? t)) > 1e-9);
    tolRow.hidden = st.choice === "mesh" && st.res?.kind !== "mesh";
  };
  const choose = async (c: Choice) => {
    const st = states[cur];
    st.choice = c;
    if (c === "solid" && !st.solid) {
      setBusy(true); render();
      st.solid = await run(st.part, { features: false, tolerance: st.res?.report.tol }, (m) => host.toast(m, "error"));
      if (cancelled) return;
      setBusy(false);
      if (!st.solid || st.solid.kind !== "solid") { st.solid = null; st.choice = "steps"; host.toast("It wouldn't come back as a plain solid", "warn"); }
    }
    render();
  };
  slider.oninput = () => { states[cur].tol = fromSlider(+slider.value); render(); };
  auto.onclick = () => { const st = states[cur]; st.tol = st.res?.report.autoTol; render(); if (st.tol != null && Math.abs(st.tol - (st.res?.report.tol ?? 0)) > 1e-9) rebuild.click(); };
  rebuild.onclick = async () => {
    const st = states[cur];
    setBusy(true);
    const r = await run(st.part, { tolerance: st.tol }, (m) => host.toast(m, "error"));
    if (cancelled) return;
    setBusy(false);
    if (r) { st.res = r; st.solid = undefined; st.error = undefined; if (st.choice !== "mesh") st.choice = r.kind === "solid" ? (r.steps.length || r.tree ? "steps" : "solid") : "mesh"; if (st.choice === "solid") st.solid = r; }
    render();
  };
  importBtn.onclick = async () => {
    if (opts.newPart && host.newPart) await host.newPart(opts.newPart);
    const feats: Feature[] = [];
    for (const st of states) {
      const r = result(st);
      if (st.choice === "mesh" || !r || r.kind === "mesh") feats.push(meshImport(st.part));
      else if (st.choice === "solid") feats.push(featuresFor(st.part, { ...r, steps: [], tree: undefined })[0]);
      else feats.push(...featuresFor(st.part, r));
    }
    host.insert(feats, "Import");
    host.fit();
    close();
    const solid = states.filter((s) => s.choice !== "mesh").length;
    host.toast(solid ? `Imported as ${states.some((s) => s.choice === "steps") ? "an editable solid" : "a solid"}` : "Imported as a mesh");
  };
  setBusy(false);
  body.replaceChildren(tabs, title, preview.el, legend, h("div", { class: "m2s-section" }, h("div", { class: "m2s-label" }, "Bring it in as"), choiceRow, choiceNote), info, tolRow, busy, h("div", { class: "row-actions end" }, cancel2, importBtn));
  (card.querySelector("h2") as HTMLElement).textContent = "Check the import";
  render();
  if (!("ontouchstart" in window)) importBtn.focus();
}

function meshNote(st: PartState): HTMLElement {
  const r = st.res;
  const why = !r ? `It couldn't be rebuilt (${st.error}), so it comes in as a mesh.`
    : r.kind === "solid" ? "Kept as the mesh's own triangles."
    : r.reason === "organic" ? "It looks like a sculpted or scanned shape — no flat or round faces to find — so it stays a mesh."
    : r.reason === "detailed" ? "Most of it is fine freeform detail, which would make a very heavy solid, so it stays a mesh."
    : "It couldn't be rebuilt into a clean solid, so it comes in as a mesh.";
  return h("div", { class: "m2s-result" }, h("p", { class: "note" }, why + " You can still move, combine and cut it, and print it as it is."));
}

function summary(r: { part: MeshPart; res: ConvertResult | null; error?: string }, plain = false): HTMLElement {
  if (!r.res || r.res.kind === "mesh") return h("div", { class: "m2s-result" }, h("p", { class: "note" }, "It couldn't be rebuilt into a clean solid."));
  const s = r.res.report;
  const chip = (ic: string, n: number, one: string, many: string) => (n ? h("span", { class: "m2s-chip" }, icon(ic, 16), `${n} ${n === 1 ? one : many}`) : null);
  const tree = plain ? undefined : s.tree;
  const chips = h("div", { class: "m2s-chips" },
    tree ? chip("sketch", tree.sketches, "sketch", "sketches") : chip("box", s.faces, "face", "faces"),
    ...(plain ? [] : [
      chip("fillet", s.steps.fillets, "fillet", "fillets"),
      chip("chamfer", s.steps.chamfers, "chamfer", "chamfers"),
      chip("hole", s.steps.holes, "hole", "holes"),
      chip("thread", s.steps.threads, "thread", "threads"),
      chip("extrude", s.steps.pockets ?? 0, "pocket or slot", "pockets and slots")]));
  const steps = plain ? 0 : s.steps.fillets + s.steps.chamfers + s.steps.holes + s.steps.threads + (s.steps.pockets ?? 0);
  const notes: string[] = [];
  if (tree) notes.push(tree.kind === "revolve"
    ? "Rebuilt the way it was made: a profile sketch spun round its axis. Change the sketch and the part follows."
    : `Rebuilt the way it was made: ${tree.sketches - (tree.cuts ?? 0) === 1 ? "a sketch pushed up into a solid" : `${tree.sketches - (tree.cuts ?? 0)} sketches pushed up in layers`}${tree.cuts ? `, ${tree.cuts === 1 ? "a pocket" : `${tree.cuts} pockets`} cut into it` : ""}. Change a sketch or a distance and the part follows.`);
  if (steps) notes.push(`Each ${steps === 1 ? "is a step" : "one is a step"} on the timeline: change its size, or delete it to take it off.`);
  const v = s.view;
  if (v) {
    const facets = v.role.reduce((n: number, x: number) => n + (x === 2 ? 1 : 0), 0) / Math.max(1, v.role.length);
    if (facets > 0.005) notes.push(`${Math.max(1, Math.round(facets * 100))}% of the surface came back as flat facets (teal): freeform, or where a face wouldn't fit the mesh closely.`);
    if (v.off.length) notes.push(`The red spots differ from the mesh by more than ${fmtTol(Math.max(0.05, 6 * s.tol))}.`);
  }
  if (!plain && s.kept) notes.push(`${s.kept} rounded or drilled spot${s.kept > 1 ? "s" : ""} couldn't come back cleanly as a step, so ${s.kept > 1 ? "they're" : "it's"} part of the solid.`);
  for (const w of s.warnings) notes.push(w + ".");
  return h("div", { class: "m2s-result" }, chips, ...notes.map((n) => h("p", { class: "note" }, n)));
}
