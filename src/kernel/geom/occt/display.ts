// Display meshing shortcuts for OpenCascade: big untrimmed spline faces (a thread's flank) and long many-poled spline
// edges take the general mesher seconds, so the view samples those on a grid / evenly instead. Exports keep the
// mesher's watertight result. Both return null when there's nothing to gain (the caller then uses the general one).
import * as R from "replicad";
import type { EdgeMesh, TriMesh } from "../api";
import { getOC } from "./index";

/** this face covers its whole spline surface (bounded only by lines of constant u or v), and is big enough to bother */
function gridable(face: any, oc: any): { ad: any; u0: number; u1: number; v0: number; v1: number; nu: number; nv: number } | null {
  if (face.geomType !== "BSPLINE_SURFACE") return null;
  const ad = new oc.BRepAdaptor_Surface(face.wrapped, true);
  try {
    const nU = ad.NbUPoles(), nV = ad.NbVPoles();
    if (nU * nV < 3000) { ad.delete(); return null; }
    const { uMin: u0, uMax: u1, vMin: v0, vMax: v1 } = face.UVBounds as { uMin: number; uMax: number; vMin: number; vMax: number };
    const tu = Math.max(1e-7, (u1 - u0) * 1e-6), tv = Math.max(1e-7, (v1 - v0) * 1e-6);
    // one boundary, and every edge of it runs along u or along v
    if (face.wires?.length !== 1) { ad.delete(); return null; }
    for (const e of face.edges) {
      const c = new oc.BRepAdaptor_Curve2d(e.wrapped, face.wrapped);
      try {
        const a = c.FirstParameter(), z = c.LastParameter();
        const ps = [0, 0.31, 0.67, 1].map((t) => c.Value(a + (z - a) * t));
        const sameU = ps.every((q: any) => Math.abs(q.X() - ps[0].X()) < tu), sameV = ps.every((q: any) => Math.abs(q.Y() - ps[0].Y()) < tv);
        if (!sameU && !sameV) { ad.delete(); return null; }
      } finally { c.delete(); }
    }
    const nu = Math.min(600, Math.max(16, ad.UDegree() === 1 ? nU : nU * 2));
    const nv = Math.min(1200, Math.max(16, nV * 2));
    return { ad, u0, u1, v0, v1, nu, nv };
  } catch { try { ad.delete(); } catch { /* */ } return null; }
}

/** mesh a shape with the general mesher, except big untrimmed spline faces, which are sampled on a grid */
export function gridMesh(shape: any, tol: number, ang: number): TriMesh | null {
  const oc = getOC();
  let faces: any[];
  try { faces = shape.faces; } catch { return null; }
  const grids = new Map<number, NonNullable<ReturnType<typeof gridable>>>();
  faces.forEach((f, i) => { if (faces.length < 2000) { const g = gridable(f, oc); if (g) grids.set(i, g); } });
  if (!grids.size) return null;
  const rest = faces.filter((_, i) => !grids.has(i));
  const base = rest.length ? (R.makeCompound(rest.map((f) => f.clone()) as any) as any).mesh({ tolerance: tol, angularTolerance: ang }) : { vertices: [], normals: [], triangles: [], faceGroups: [] };
  const vertices: number[] = Array.from(base.vertices), normals: number[] = Array.from(base.normals), triangles: number[] = [];
  const faceGroups: { start: number; count: number }[] = [];
  let k = 0; // which of the general mesher's faces is next
  const pt = new oc.gp_Pnt();
  faces.forEach((f, i) => {
    const g = grids.get(i);
    const start = triangles.length;
    if (!g) {
      const fg = base.faceGroups[k++];
      if (fg) for (let t = fg.start; t < fg.start + fg.count; t++) triangles.push(base.triangles[t]);
      faceGroups.push({ start, count: triangles.length - start });
      return;
    }
    const { ad, u0, u1, v0, v1, nu, nv } = g;
    const off = vertices.length / 3;
    const P: number[] = new Array((nu + 1) * (nv + 1) * 3);
    for (let a = 0; a <= nu; a++) for (let c = 0; c <= nv; c++) {
      ad.D0(u0 + ((u1 - u0) * a) / nu, v0 + ((v1 - v0) * c) / nv, pt);
      const o = (a * (nv + 1) + c) * 3;
      P[o] = pt.X(); P[o + 1] = pt.Y(); P[o + 2] = pt.Z();
    }
    ad.delete();
    const rev = f.orientation === "backward" || f.wrapped.Orientation?.() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const at = (a: number, c: number) => (a * (nv + 1) + c) * 3;
    for (let a = 0; a <= nu; a++) for (let c = 0; c <= nv; c++) {
      // normal from the neighbouring samples (one-sided at the edges)
      const ap = at(Math.min(nu, a + 1), c), am = at(Math.max(0, a - 1), c), cp = at(a, Math.min(nv, c + 1)), cm = at(a, Math.max(0, c - 1));
      const du = [P[ap] - P[am], P[ap + 1] - P[am + 1], P[ap + 2] - P[am + 2]], dv = [P[cp] - P[cm], P[cp + 1] - P[cm + 1], P[cp + 2] - P[cm + 2]];
      let nx = du[1] * dv[2] - du[2] * dv[1], ny = du[2] * dv[0] - du[0] * dv[2], nz = du[0] * dv[1] - du[1] * dv[0];
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      if (rev) { nx = -nx; ny = -ny; nz = -nz; }
      const o = at(a, c);
      vertices.push(P[o], P[o + 1], P[o + 2]); normals.push(nx, ny, nz);
    }
    const id = (a: number, c: number) => off + a * (nv + 1) + c;
    for (let a = 0; a < nu; a++) for (let c = 0; c < nv; c++) {
      const p00 = id(a, c), p10 = id(a + 1, c), p01 = id(a, c + 1), p11 = id(a + 1, c + 1);
      if (rev) triangles.push(p00, p01, p10, p10, p01, p11); else triangles.push(p00, p10, p01, p10, p11, p01);
    }
    faceGroups.push({ start, count: triangles.length - start });
  });
  pt.delete?.();
  return { vertices, normals, triangles, faceGroups };
}

/**
 * Edges as line segments, like shape.meshEdges — except long, many-poled spline edges (a thread's seam and end
 * profiles), which the general discretiser takes seconds over: those are sampled evenly instead. Also says which
 * of them are seams (closed on a face), which aren't lines you'd see on the part.
 */
export function fastEdges(shape: any, tol: number, ang: number): EdgeMesh | null {
  const oc = getOC();
  let edges: any[];
  try { edges = shape.edges; } catch { return null; }
  if (edges.length > 3000) return null;
  const heavy = new Map<number, any>();
  edges.forEach((e, i) => {
    const t = e.geomType;
    if (t !== "BSPLINE_CURVE" && t !== "BEZIER_CURVE" && t !== "OTHER_CURVE") return;
    const c = new oc.BRepAdaptor_Curve(e.wrapped);
    let n = 0;
    try { n = t === "OTHER_CURVE" ? 400 : c.NbPoles(); } catch { n = 400; }
    if (n >= 60) heavy.set(i, c); else c.delete();
  });
  if (!heavy.size) return null;
  const rest = edges.filter((_, i) => !heavy.has(i));
  // (makeCompound takes its inputs over: give it copies, the edges are still needed here)
  const base = rest.length ? (R.makeCompound(rest.map((e) => e.clone()) as any) as any).meshEdges({ tolerance: tol, angularTolerance: ang }) : { lines: [], edgeGroups: [] };
  // seams: an edge that bounds the same face on both sides
  const faces = shape.faces.filter((f: any) => f.geomType !== "PLANE");
  const lines: number[] = [], edgeGroups: { start: number; count: number }[] = [], seams: boolean[] = [];
  const pt = new oc.gp_Pnt();
  let k = 0;
  edges.forEach((e, i) => {
    const c = heavy.get(i);
    const start = lines.length / 3;
    if (!c) {
      const g = base.edgeGroups[k++];
      if (g) for (let j = g.start * 3; j < (g.start + g.count) * 3; j++) lines.push(base.lines[j]);
      edgeGroups.push({ start, count: lines.length / 3 - start });
      // the seam of a round face (a plain cylinder beside a thread) isn't a line on the part either
      let seam = false;
      if (edges.length * faces.length < 200000) for (const f of faces) { try { if (oc.BRep_Tool.IsClosed(e.wrapped, f.wrapped)) { seam = true; break; } } catch { /* */ } }
      seams.push(seam);
      return;
    }
    const a = c.FirstParameter(), z = c.LastParameter();
    let np = 200; try { np = c.NbPoles(); } catch { /* OTHER_CURVE */ }
    const n = Math.min(4000, Math.max(24, np * 3));
    let prev: number[] | null = null;
    for (let s = 0; s <= n; s++) {
      c.D0(a + ((z - a) * s) / n, pt);
      const p = [pt.X(), pt.Y(), pt.Z()];
      if (prev) lines.push(prev[0], prev[1], prev[2], p[0], p[1], p[2]);
      prev = p;
    }
    c.delete();
    edgeGroups.push({ start, count: lines.length / 3 - start });
    let seam = false;
    for (const f of faces) { try { if (oc.BRep_Tool.IsClosed(e.wrapped, f.wrapped)) { seam = true; break; } } catch { /* */ } }
    seams.push(seam);
  });
  pt.delete?.();
  return { lines, edgeGroups, seams };
}
