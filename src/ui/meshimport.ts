// Importing a mesh (STL / 3MF / OBJ): it's rebuilt into a real solid on the way in, with its fillets, chamfers, holes
// and threads as steps you can change or delete. No settings — just progress, then what came of it.
import type { Feature, ImportFeature } from "../core/types";
import { uid } from "../core/types";
import { convertMesh, BODY_PLACEHOLDER } from "../mesh2solid/client";
import type { ConvertResult } from "../mesh2solid/pipeline";
import { readTriangles } from "../mesh2solid/mesh";
import { h, icon } from "./dom";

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

export async function importMeshes(host: MeshImportHost, parts: MeshPart[], opts: { newPart?: string } = {}) {
  let cancelled = false;
  let job: ReturnType<typeof convertMesh> | null = null;
  const stage = h("div", { class: "m2s-stage" }, "Getting ready…");
  const bar = h("i", null);
  const which = h("div", { class: "m2s-file" });
  const cancel = h("button", { class: "btn ghost", onclick: () => { cancelled = true; job?.cancel(); close(); } }, "Cancel");
  const body = h("div", { class: "m2s-body" },
    which,
    h("div", { class: "m2s-bar", role: "progressbar" }, bar),
    stage,
    h("p", { class: "note" }, "Turning the triangles back into real faces, and finding the fillets, chamfers, holes and threads, so you can change them."),
    h("div", { class: "row-actions end" }, cancel));
  const card = h("div", { class: "modal-card m2s" },
    h("header", { class: "panel-head" }, h("h2", null, "Import mesh")),
    body);
  const modal = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "Import mesh" }, card);
  const close = () => modal.remove();
  document.body.append(modal);

  const results: { part: MeshPart; res: ConvertResult | null; error?: string }[] = [];
  for (let i = 0; i < parts.length && !cancelled; i++) {
    const p = parts[i];
    which.textContent = parts.length > 1 ? `${p.name} — ${i + 1} of ${parts.length}` : p.name;
    try {
      job = convertMesh(p.bytes, p.name, host.units, (s, f) => {
        stage.textContent = `${s}…`;
        bar.style.width = `${Math.round(Math.max(0.03, Math.min(1, f)) * 100)}%`;
      });
      results.push({ part: p, res: await job.promise });
    } catch (e: any) {
      if (cancelled) return;
      results.push({ part: p, res: null, error: e.message });
    }
  }
  if (cancelled) return;
  // into the part
  if (opts.newPart && host.newPart) await host.newPart(opts.newPart);
  const feats: Feature[] = [];
  for (const r of results) feats.push(...(r.res ? featuresFor(r.part, r.res) : [meshImport(r.part)]));
  host.insert(feats, "Import");
  host.fit();

  // what came of it
  body.replaceChildren();
  for (const r of results) body.append(summary(r));
  const anySolid = results.some((r) => r.res?.kind === "solid");
  const done = h("button", { class: "btn primary", onclick: close }, "Done");
  const asMesh = anySolid ? h("button", { class: "btn ghost", onclick: () => { host.replaceLast(results.map((r) => meshImport(r.part)), "Import as mesh"); close(); host.toast("Kept as a mesh"); } }, "Keep as mesh instead") : null;
  body.append(h("div", { class: "row-actions end" }, asMesh, done));
  (card.querySelector("h2") as HTMLElement).textContent = anySolid ? "Imported as an editable solid" : "Imported as a mesh";
  done.focus();
}

function summary(r: { part: MeshPart; res: ConvertResult | null; error?: string }): HTMLElement {
  const title = h("div", { class: "m2s-file" }, r.part.name);
  if (!r.res || r.res.kind === "mesh") {
    const why = !r.res ? `It couldn't be rebuilt (${r.error}), so it came in as a mesh.`
      : r.res.reason === "organic" ? "It looks like a sculpted or scanned shape — no flat or round faces to find — so it stays a mesh."
      : r.res.reason === "detailed" ? "Most of it is fine freeform detail, which would make a very heavy solid, so it stays a mesh."
      : "It couldn't be rebuilt into a clean solid, so it came in as a mesh.";
    return h("div", { class: "m2s-result" }, title, h("p", { class: "note" }, why + " You can still move, combine and cut it, and print it as it is."));
  }
  const s = r.res.report;
  const chip = (ic: string, n: number, one: string, many: string) => (n ? h("span", { class: "m2s-chip" }, icon(ic, 16), `${n} ${n === 1 ? one : many}`) : null);
  const chips = h("div", { class: "m2s-chips" },
    s.tree ? chip("sketch", s.tree.sketches, "sketch", "sketches") : chip("box", s.faces, "face", "faces"),
    chip("fillet", s.steps.fillets, "fillet", "fillets"),
    chip("chamfer", s.steps.chamfers, "chamfer", "chamfers"),
    chip("hole", s.steps.holes, "hole", "holes"),
    chip("thread", s.steps.threads, "thread", "threads"),
    chip("extrude", s.steps.pockets ?? 0, "pocket or slot", "pockets and slots"));
  const steps = s.steps.fillets + s.steps.chamfers + s.steps.holes + s.steps.threads + (s.steps.pockets ?? 0);
  const notes: string[] = [];
  if (s.tree) notes.push(s.tree.kind === "revolve"
    ? "It's rebuilt the way it was made: a profile sketch spun round its axis. Change the sketch and the part follows."
    : `It's rebuilt the way it was made: ${s.tree.sketches - (s.tree.cuts ?? 0) === 1 ? "a sketch pushed up into a solid" : `${s.tree.sketches - (s.tree.cuts ?? 0)} sketches pushed up in layers`}${s.tree.cuts ? `, ${s.tree.cuts === 1 ? "a pocket" : `${s.tree.cuts} pockets`} cut into it` : ""}. Change a sketch or a distance and the part follows.`);
  notes.push(steps
    ? `Each ${steps === 1 ? "is a step" : "one is a step"} on the timeline: tap it to change its size, or delete it to take it off. Flat faces can be pushed, pulled and sketched on.`
    : "Tap any flat face to push or pull it, sketch on it, or drill it.");
  if (s.recognised < 0.98) notes.push(`${Math.round((1 - s.recognised) * 100)}% of the surface is freeform and stays as small flat facets.`);
  if (s.kept) notes.push(`${s.kept} rounded or drilled spot${s.kept > 1 ? "s" : ""} couldn't come back cleanly as a step, so ${s.kept > 1 ? "they're" : "it's"} part of the solid.`);
  for (const w of s.warnings) notes.push(w + ".");
  return h("div", { class: "m2s-result" }, title, chips, ...notes.map((n) => h("p", { class: "note" }, n)));
}
