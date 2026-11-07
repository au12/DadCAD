// The display shortcut the OpenCascade backend has (geom/occt/display.ts), for occt-wasm: a big untrimmed B-spline
// face (a thread's flank) takes the general mesher seconds, so the view samples it on a grid instead; exports keep
// the mesher's watertight result. occt-wasm hands over the face's exact NURBS (surfaceData), so the grid is evaluated
// here in JS — one call per face rather than one per sample.
import type { TriMesh } from "../api";
import { R, f64Of, idsOf, scratch, withU32 } from "./core";

interface Nurbs { pu: number; pv: number; nu: number; nv: number; ku: Float64Array; kv: Float64Array; Pw: Float64Array }

const flatKnots = (k: Float64Array, m: Int32Array | Float64Array) => {
  const out: number[] = [];
  k.forEach((x, i) => { for (let j = 0; j < m[i]; j++) out.push(x); });
  return Float64Array.from(out);
};

/** the face's B-spline (poles weighted, x·w y·w z·w w), if it's a non-periodic one with at least `minPoles` poles */
function nurbsOf(face: number, minPoles: number): Nurbs | null {
  const sd = R.surfaceData(face) as any;
  try {
    if (sd.kind !== "bspline" || !sd.hasBSpline) return null;
    const b = sd.bspline;
    try {
      const nu = b.nbPolesU as number, nv = b.nbPolesV as number;
      if (nu * nv < minPoles || b.periodicU || b.periodicV) return null;
      const P = f64Of(b.poles), W = f64Of(b.weights);
      const Pw = new Float64Array(nu * nv * 4);
      for (let i = 0; i < nu * nv; i++) {
        const w = W.length ? W[i] : 1;
        Pw[4 * i] = P[3 * i] * w; Pw[4 * i + 1] = P[3 * i + 1] * w; Pw[4 * i + 2] = P[3 * i + 2] * w; Pw[4 * i + 3] = w;
      }
      const mu = intsOf(b.multiplicitiesU), mv = intsOf(b.multiplicitiesV);
      return { pu: b.degreeU, pv: b.degreeV, nu, nv, ku: flatKnots(f64Of(b.knotsU), mu), kv: flatKnots(f64Of(b.knotsV), mv), Pw };
    } finally { b.delete(); }
  } finally { sd.delete(); }
}
function intsOf(v: any): Int32Array { const n = v.size(), out = new Int32Array(n); for (let i = 0; i < n; i++) out[i] = v.get(i); v.delete(); return out; }

/** knot span and the p+1 basis functions at t (The NURBS Book, A2.1 and A2.2) */
function basis(t: number, p: number, n: number, U: Float64Array, N: Float64Array): number {
  let s: number;
  if (t >= U[n]) s = n - 1;
  else if (t <= U[p]) s = p;
  else { let lo = p, hi = n; s = (lo + hi) >> 1; while (t < U[s] || t >= U[s + 1]) { if (t < U[s]) hi = s; else lo = s; s = (lo + hi) >> 1; } }
  const left = new Float64Array(p + 1), right = new Float64Array(p + 1);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = t - U[s + 1 - j]; right[j] = U[s + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) { const tmp = N[r] / (right[r + 1] + left[j - r]); N[r] = saved + right[r + 1] * tmp; saved = left[j - r] * tmp; }
    N[j] = saved;
  }
  return s;
}

/** one face's grid: (nu+1)·(nv+1) points over its UV bounds */
function sampleGrid(S: Nurbs, u0: number, u1: number, v0: number, v1: number, nu: number, nv: number): Float64Array {
  const { pu, pv } = S;
  const spanV = new Int32Array(nv + 1), Nv = new Float64Array((nv + 1) * (pv + 1)), tmp = new Float64Array(Math.max(pu, pv) + 1);
  for (let c = 0; c <= nv; c++) { spanV[c] = basis(v0 + ((v1 - v0) * c) / nv, pv, S.nv, S.kv, tmp); Nv.set(tmp.subarray(0, pv + 1), c * (pv + 1)); }
  const out = new Float64Array((nu + 1) * (nv + 1) * 3), Nu = new Float64Array(pu + 1);
  for (let a = 0; a <= nu; a++) {
    const su = basis(u0 + ((u1 - u0) * a) / nu, pu, S.nu, S.ku, tmp);
    Nu.set(tmp.subarray(0, pu + 1));
    for (let c = 0; c <= nv; c++) {
      const sv = spanV[c], nb = c * (pv + 1);
      let x = 0, y = 0, z = 0, w = 0;
      for (let k = 0; k <= pu; k++) {
        const row = (su - pu + k) * S.nv;
        for (let l = 0; l <= pv; l++) {
          const f = Nu[k] * Nv[nb + l], q = 4 * (row + sv - pv + l);
          x += f * S.Pw[q]; y += f * S.Pw[q + 1]; z += f * S.Pw[q + 2]; w += f * S.Pw[q + 3];
        }
      }
      const o = (a * (nv + 1) + c) * 3;
      out[o] = x / w; out[o + 1] = y / w; out[o + 2] = z / w;
    }
  }
  return out;
}

/** a point of the surface */
function pointAt(S: Nurbs, u: number, v: number, Nu: Float64Array, Nv: Float64Array): [number, number, number] {
  const su = basis(u, S.pu, S.nu, S.ku, Nu), sv = basis(v, S.pv, S.nv, S.kv, Nv);
  let x = 0, y = 0, z = 0, w = 0;
  for (let k = 0; k <= S.pu; k++) {
    const row = (su - S.pu + k) * S.nv;
    for (let l = 0; l <= S.pv; l++) { const f = Nu[k] * Nv[l], q = 4 * (row + sv - S.pv + l); x += f * S.Pw[q]; y += f * S.Pw[q + 1]; z += f * S.Pw[q + 2]; w += f * S.Pw[q + 3]; }
  }
  return [x / w, y / w, z / w];
}
/**
 * (u, v) of the surface point nearest p: the nearest grid sample, then Gauss-Newton (in JS: occt-wasm's uvFromPoint
 * takes ~20 ms a call on a thread's flank)
 */
function project(S: Nurbs, G: Float64Array, g: { u0: number; u1: number; v0: number; v1: number; nu: number; nv: number }, p: Float64Array): [number, number] {
  let best = 0, bd = Infinity;
  for (let i = 0; i < G.length; i += 3) { const d = (G[i] - p[0]) ** 2 + (G[i + 1] - p[1]) ** 2 + (G[i + 2] - p[2]) ** 2; if (d < bd) { bd = d; best = i / 3; } }
  const a = Math.floor(best / (g.nv + 1)), c = best % (g.nv + 1);
  let u = g.u0 + ((g.u1 - g.u0) * a) / g.nu, v = g.v0 + ((g.v1 - g.v0) * c) / g.nv;
  const Nu = new Float64Array(S.pu + 1), Nv = new Float64Array(S.pv + 1);
  const hu = (g.u1 - g.u0) * 1e-7, hv = (g.v1 - g.v0) * 1e-7;
  const clampU = (x: number) => Math.min(g.u1, Math.max(g.u0, x)), clampV = (x: number) => Math.min(g.v1, Math.max(g.v0, x));
  for (let it = 0; it < 30; it++) {
    const q = pointAt(S, u, v, Nu, Nv);
    const ua = clampU(u - hu), ub = clampU(u + hu), va = clampV(v - hv), vb = clampV(v + hv);
    const qa = pointAt(S, ua, v, Nu, Nv), qb = pointAt(S, ub, v, Nu, Nv), ra = pointAt(S, u, va, Nu, Nv), rb = pointAt(S, u, vb, Nu, Nv);
    const Su = [0, 1, 2].map((k) => (qb[k] - qa[k]) / (ub - ua)), Sv = [0, 1, 2].map((k) => (rb[k] - ra[k]) / (vb - va));
    const E = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const A = Su[0] ** 2 + Su[1] ** 2 + Su[2] ** 2, B = Su[0] * Sv[0] + Su[1] * Sv[1] + Su[2] * Sv[2], C = Sv[0] ** 2 + Sv[1] ** 2 + Sv[2] ** 2;
    const bu = -(Su[0] * E[0] + Su[1] * E[1] + Su[2] * E[2]), bv = -(Sv[0] * E[0] + Sv[1] * E[1] + Sv[2] * E[2]);
    const det = A * C - B * B;
    if (!(Math.abs(det) > 1e-300)) break;
    const du = (bu * C - bv * B) / det, dv = (A * bv - B * bu) / det;
    const nu = clampU(u + du), nv = clampV(v + dv);
    const moved = Math.abs(nu - u) / (g.u1 - g.u0 || 1) + Math.abs(nv - v) / (g.v1 - g.v0 || 1);
    u = nu; v = nv;
    if (moved < 1e-13) break;
  }
  return [u, v];
}

type Grid = { S: Nurbs; P: Float64Array; u0: number; u1: number; v0: number; v1: number; nu: number; nv: number; rev: boolean };
/** this face covers its whole spline surface (bounded only by lines of constant u or v), and is big enough to bother */
function gridable(face: number): Grid | null {
  if (R.surfaceType(face) !== "bspline") return null;
  const S = nurbsOf(face, 3000);
  if (!S) return null;
  if (R.subShapeCount(face, "wire") !== 1) return null;
  const [u0, u1, v0, v1] = f64Of(R.uvBounds(face));
  const nu = Math.min(600, Math.max(16, S.pu === 1 ? S.nu : S.nu * 2)), nv = Math.min(1200, Math.max(16, S.nv * 2));
  const g = { u0, u1, v0, v1, nu, nv }, P = sampleGrid(S, u0, u1, v0, v1, nu, nv);
  const tu = Math.max(1e-7, (u1 - u0) * 1e-6), tv = Math.max(1e-7, (v1 - v0) * 1e-6);
  // every edge runs along u or along v (checked at four points, as the OpenCascade backend checks its pcurves)
  const iso = scratch(() => {
    for (const e of idsOf(R.getSubShapes(face, "edge"))) {
      const r = f64Of(R.curveParameters(e));
      const uv = [0, 0.31, 0.67, 1].map((t) => project(S, P, g, f64Of(R.curvePointAtParam(e, r[0] + (r[1] - r[0]) * t))));
      // (a point on a closed surface's seam can come back at either end of the range: fold the far end onto the near)
      const fu = (x: number) => (Math.abs(x - u1) < tu ? u0 : x), fv = (x: number) => (Math.abs(x - v1) < tv ? v0 : x);
      const sameU = uv.every((q) => Math.abs(fu(q[0]) - fu(uv[0][0])) < tu), sameV = uv.every((q) => Math.abs(fv(q[1]) - fv(uv[0][1])) < tv);
      if (!sameU && !sameV) return false;
    }
    return true;
  });
  if (!iso) return null;
  return { S, P, ...g, rev: R.shapeOrientation(face) === "reversed" };
}

/**
 * The shape's triangles with big untrimmed spline faces sampled on a grid and the rest from the general mesher,
 * in face order; null when no face is worth it (the caller then meshes it all the usual way).
 */
export function gridMesh(id: number, tol: number, ang: number, mesh: (id: number, tol: number, ang: number) => TriMesh): TriMesh | null {
  const mark = R.checkpoint();
  try {
    const faces = idsOf(R.getSubShapes(id, "face"));
    if (faces.length >= 2000) return null;
    const grids = new Map<number, Grid>();
    faces.forEach((f, i) => { try { const g = gridable(f); if (g) grids.set(i, g); } catch { /* the usual way */ } });
    if (!grids.size) return null;
    const rest = faces.filter((_, i) => !grids.has(i));
    const base = rest.length ? mesh(withU32(rest, (v) => R.makeCompound(v)), tol, ang) : { vertices: [], normals: [], triangles: [], faceGroups: [] } as TriMesh;
    // sizes first, then fill
    let nV = base.vertices.length / 3, nT = 0;
    for (const g of grids.values()) nV += (g.nu + 1) * (g.nv + 1);
    for (const fg of base.faceGroups) nT += fg.count;
    for (const g of grids.values()) nT += g.nu * g.nv * 6;
    const vertices = new Float32Array(nV * 3), normals = new Float32Array(nV * 3), triangles = new Uint32Array(nT);
    vertices.set(base.vertices as ArrayLike<number>); normals.set(base.normals as ArrayLike<number>);
    let vo = base.vertices.length / 3, to = 0, k = 0;
    const faceGroups: { start: number; count: number }[] = [];
    faces.forEach((_, i) => {
      const g = grids.get(i), start = to;
      if (!g) {
        const fg = base.faceGroups[k++];
        if (fg) for (let t = fg.start; t < fg.start + fg.count; t++) triangles[to++] = base.triangles[t];
        faceGroups.push({ start, count: to - start });
        return;
      }
      const { nu, nv, rev, P } = g;
      const at = (a: number, c: number) => (a * (nv + 1) + c) * 3;
      for (let a = 0; a <= nu; a++) for (let c = 0; c <= nv; c++) {
        // normal from the neighbouring samples (one-sided at the edges)
        const ap = at(Math.min(nu, a + 1), c), am = at(Math.max(0, a - 1), c), cp = at(a, Math.min(nv, c + 1)), cm = at(a, Math.max(0, c - 1));
        const du0 = P[ap] - P[am], du1 = P[ap + 1] - P[am + 1], du2 = P[ap + 2] - P[am + 2];
        const dv0 = P[cp] - P[cm], dv1 = P[cp + 1] - P[cm + 1], dv2 = P[cp + 2] - P[cm + 2];
        let nx = du1 * dv2 - du2 * dv1, ny = du2 * dv0 - du0 * dv2, nz = du0 * dv1 - du1 * dv0;
        const l = (rev ? -1 : 1) / (Math.hypot(nx, ny, nz) || 1); nx *= l; ny *= l; nz *= l;
        const o = at(a, c), q = (vo + a * (nv + 1) + c) * 3;
        vertices[q] = P[o]; vertices[q + 1] = P[o + 1]; vertices[q + 2] = P[o + 2];
        normals[q] = nx; normals[q + 1] = ny; normals[q + 2] = nz;
      }
      const id0 = (a: number, c: number) => vo + a * (nv + 1) + c;
      for (let a = 0; a < nu; a++) for (let c = 0; c < nv; c++) {
        const p00 = id0(a, c), p10 = id0(a + 1, c), p01 = id0(a, c + 1), p11 = id0(a + 1, c + 1);
        if (rev) { triangles[to++] = p00; triangles[to++] = p01; triangles[to++] = p10; triangles[to++] = p10; triangles[to++] = p01; triangles[to++] = p11; }
        else { triangles[to++] = p00; triangles[to++] = p10; triangles[to++] = p01; triangles[to++] = p10; triangles[to++] = p11; triangles[to++] = p01; }
      }
      vo += (nu + 1) * (nv + 1);
      faceGroups.push({ start, count: to - start });
    });
    return { vertices, normals, triangles: triangles.subarray(0, to), faceGroups };
  } finally { R.releaseSince(mark); }
}
