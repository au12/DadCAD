// Make this a step: a round, hole or pocket still part of an imported solid, tapped, tried on its own. The solid is
// meshed finely (its own true faces, so every face is found again exactly), the feature under the tap taken out and
// put back as a step, and the two checked against the solid's mesh the way every import is. What comes back is the
// solid without it and the step that makes it again.
import { K } from "../kernel/geom";
import type { Units } from "../core/expr";
import { prepareMesh } from "./convert";
import { weld } from "./mesh";
import type { Analytic, Model } from "./fit";
import { type ConvertResult, type Progress, builtShapes, convertPrepared } from "./pipeline";
import { fingerprint } from "./keys";
import type { Shape } from "../kernel/geom";

/** the solids the last few tries made, by their STEP's fingerprint: the next tap on the same import needn't read it */
const made = new Map<string, Shape>();

/** how finely the solid is meshed: a share of its size, and the angle (radians) a facet may turn through */
export let MESH_TOL = 1e-4, MESH_ANG = 0.2;
export function setStepMesh(tol: number, ang: number) { MESH_TOL = tol; MESH_ANG = ang; }

export async function stepAt(step: Uint8Array, name: string, units: Units, at: [number, number, number], progress?: Progress): Promise<ConvertResult> {
  progress?.("Reading the solid", 0.05);
  const T0 = Date.now(), dbg = (globalThis as any).PIPEDBG ? (m: string) => console.log(`[m2s] make a step: ${m} at ${Date.now() - T0}ms`) : () => {};
  const shape = made.get(fingerprint(step)) ?? await K.importStep(step);
  dbg("read");
  const [lo, hi] = shape.bbox();
  const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  // (fine enough that a small hole's wall is many facets round: its faces are fitted again from these)
  const tm = shape.mesh({ tolerance: Math.max(0.001, size * MESH_TOL), angularTolerance: MESH_ANG });
  dbg("meshed");
  const V = tm.vertices, F = tm.triangles, soup = new Float64Array(F.length * 3);
  for (let t = 0; t < F.length; t++) for (let k = 0; k < 3; k++) soup[3 * t + k] = V[3 * F[t] + k];
  // (its faces are known: each triangle's face, and what kind of surface each is — nothing to look for)
  const faceOf = new Int32Array(F.length / 3).fill(-1);
  // (groups run in the triangle list's indices: three to a triangle)
  tm.faceGroups.forEach((g, i) => { for (let t = g.start / 3; t < (g.start + g.count) / 3; t++) faceOf[t] = i; });
  const KIND: Record<string, Analytic> = { PLANE: "plane", CYLINDRE: "cylinder", CONE: "cone", SPHERE: "sphere", TORE: "torus" };
  const kinds = shape.faces.map((f) => KIND[f.geomType] ?? null);
  // (and the exact surfaces the kernel knows: a long thin round's few facets fit it less well than its own numbers)
  const models = shape.faces.map((f): Model | null => {
    try {
      const s = f.surface();
      if (s.type === "PLANE") return { type: "plane", origin: s.origin, normal: s.axis };
      if (s.type === "CYLINDRE") return { type: "cylinder", origin: s.origin, axis: s.axis, radius: s.radius };
      if (s.type === "SPHERE") return { type: "sphere", center: s.center, radius: s.radius };
      if (s.type === "CONE" && Math.abs(Math.tan(s.semiAngle)) > 1e-9) {
        const t = s.refRadius / Math.tan(s.semiAngle);
        const apex = s.origin.map((x, k) => x - s.axis[k] * t) as [number, number, number];
        const sg = t >= 0 ? 1 : -1;
        return { type: "cone", apex, axis: s.axis.map((x) => x * sg) as [number, number, number], angle: Math.abs(s.semiAngle) };
      }
    } catch { /* worked out from its triangles instead */ }
    return null;
  });
  const kept: number[] = [];
  const raw = weld(soup, kept);
  progress?.("Finding its faces", 0.2);
  const p = prepareMesh(raw, progress, undefined, {}, { face: Int32Array.from(kept, (t) => faceOf[t]), kinds, sag: Math.max(0.001, size * MESH_TOL), models });
  dbg(`faces found: ${F.length / 3} triangles from the solid`);
  const r = await convertPrepared(p, name, { units, only: at }, progress);
  // (what it made is the import from now on: kept, so a tap on it next starts here)
  const built = r.kind === "solid" ? builtShapes.get(r.step) : undefined;
  if (built && r.kind === "solid") { made.set(fingerprint(r.step), built); if (made.size > 3) made.delete(made.keys().next().value!); }
  return r;
}
