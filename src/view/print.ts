// 3D-printing analysis on the display meshes: overhangs, bed contact, height — and orientation suggestions.
// Everything runs on the UI thread from the triangulated bodies the viewport already has.
import type { BodyMesh } from "../kernel/engine";
import type { Vec3 } from "../core/types";

export interface PrintStats {
  overhangArea: number;   // mm² of surface steeper than the printable angle, facing down
  totalArea: number;
  contactArea: number;    // mm² sitting flat on the bed
  height: number;         // mm along the build direction
  footprint: [number, number];
}
export interface Suggestion { down: Vec3; stats: PrintStats; label: string }

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: Vec3): Vec3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** per-triangle classification for a given "down" direction (the side that faces the bed) */
function classify(meshes: BodyMesh[], down: Vec3, maxAngleDeg: number, each?: (m: BodyMesh, tri: number, kind: 0 | 1 | 2, severity: number) => void): PrintStats {
  const d = norm(down);
  const sinMax = Math.sin((maxAngleDeg * Math.PI) / 180);
  // build-direction frame: up = -d, and two in-plane axes for the footprint
  const ref: Vec3 = Math.abs(d[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = norm(cross(ref, d)), uy = cross(d, ux);
  let minH = Infinity, maxH = -Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const m of meshes) {
    const v = m.vertices;
    for (let i = 0; i < v.length; i += 3) {
      const p: Vec3 = [v[i], v[i + 1], v[i + 2]];
      const hh = -dot(p, d);
      if (hh < minH) minH = hh; if (hh > maxH) maxH = hh;
      const x = dot(p, ux), y = dot(p, uy);
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (!isFinite(minH)) return { overhangArea: 0, totalArea: 0, contactArea: 0, height: 0, footprint: [0, 0] };
  const eps = Math.max(0.02, (maxH - minH) * 1e-3);
  let over = 0, total = 0, contact = 0;
  for (const m of meshes) {
    const v = m.vertices, n = m.normals, t = m.triangles;
    for (let k = 0; k < t.length; k += 3) {
      const a = t[k] * 3, b = t[k + 1] * 3, c = t[k + 2] * 3;
      const e1: Vec3 = [v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], e2: Vec3 = [v[c] - v[a], v[c + 1] - v[a + 1], v[c + 2] - v[a + 2]];
      const cr = cross(e1, e2); const area = Math.hypot(cr[0], cr[1], cr[2]) / 2;
      if (!(area > 0)) continue;
      total += area;
      const nn = norm([n[a] + n[b] + n[c], n[a + 1] + n[b + 1] + n[c + 1], n[a + 2] + n[b + 2] + n[c + 2]]);
      const nz = -dot(nn, d); // vertical component in the build frame (+ = up)
      const h0 = -(v[a] * d[0] + v[a + 1] * d[1] + v[a + 2] * d[2]), h1 = -(v[b] * d[0] + v[b + 1] * d[1] + v[b + 2] * d[2]), h2 = -(v[c] * d[0] + v[c + 1] * d[1] + v[c + 2] * d[2]);
      let kind: 0 | 1 | 2 = 0, sev = 0;
      if (nz < -0.985 && Math.max(h0, h1, h2) - minH < eps) { kind = 2; contact += area; }
      else if (-nz > sinMax + 1e-6) { kind = 1; over += area; sev = Math.min(1, (-nz - sinMax) / Math.max(1e-6, 1 - sinMax)); }
      each?.(m, k / 3, kind, sev);
    }
  }
  return { overhangArea: over, totalArea: total, contactArea: contact, height: maxH - minH, footprint: [maxX - minX, maxY - minY] };
}

export function analyze(meshes: BodyMesh[], down: Vec3, maxAngleDeg: number): PrintStats {
  return classify(meshes, down, maxAngleDeg);
}

/** per-vertex RGB for overhang shading (meshes are split per face, so vertices aren't shared across faces) */
export function overhangColors(mesh: BodyMesh, all: BodyMesh[], base: [number, number, number], maxAngleDeg: number): Float32Array {
  const col = new Float32Array(mesh.vertices.length);
  for (let i = 0; i < col.length; i += 3) { col[i] = base[0]; col[i + 1] = base[1]; col[i + 2] = base[2]; }
  const lin = (c: Vec3): Vec3 => [c[0] ** 2.2, c[1] ** 2.2, c[2] ** 2.2]; // tints are sRGB; vertex colours are linear
  const red = lin([0.89, 0.26, 0.22]), amber = lin([0.98, 0.62, 0.18]), teal = lin([0.18, 0.55, 0.53]);
  // the bed is the lowest point of everything that's shown, not just this body
  classify(all, [0, 0, -1], maxAngleDeg, (m, tri, kind, sev) => {
    if (m !== mesh || kind === 0) return;
    const c = kind === 2 ? teal : ([amber[0] + (red[0] - amber[0]) * sev, amber[1] + (red[1] - amber[1]) * sev, amber[2] + (red[2] - amber[2]) * sev] as Vec3);
    const mix = kind === 2 ? 0.55 : 0.85;
    for (let j = 0; j < 3; j++) {
      const vi = mesh.triangles[tri * 3 + j] * 3;
      for (let q = 0; q < 3; q++) col[vi + q] = base[q] * (1 - mix) + c[q] * mix;
    }
  });
  return col;
}

/** candidate "down" directions: the six axes plus the normals of the biggest flat faces */
function candidates(meshes: BodyMesh[]): { d: Vec3; label: string }[] {
  const out: { d: Vec3; label: string }[] = [
    { d: [0, 0, -1], label: "As modelled" }, { d: [0, 0, 1], label: "Upside down" },
    { d: [1, 0, 0], label: "On its +X side" }, { d: [-1, 0, 0], label: "On its −X side" },
    { d: [0, 1, 0], label: "On its +Y side" }, { d: [0, -1, 0], label: "On its −Y side" },
  ];
  const faces: { n: Vec3; area: number }[] = [];
  for (const m of meshes) {
    for (let g = 0; g < m.faceGroups.length / 2; g++) {
      if (m.faceTypes[g] !== "PLANE") continue;
      const s = m.faceGroups[g * 2], c = m.faceGroups[g * 2 + 1];
      let area = 0; const nsum: Vec3 = [0, 0, 0];
      for (let k = s; k < s + c; k++) {
        const a = m.triangles[k * 3] * 3, b = m.triangles[k * 3 + 1] * 3, cc = m.triangles[k * 3 + 2] * 3, v = m.vertices;
        const cr = cross([v[b] - v[a], v[b + 1] - v[a + 1], v[b + 2] - v[a + 2]], [v[cc] - v[a], v[cc + 1] - v[a + 1], v[cc + 2] - v[a + 2]]);
        area += Math.hypot(cr[0], cr[1], cr[2]) / 2;
        nsum[0] += m.normals[a]; nsum[1] += m.normals[a + 1]; nsum[2] += m.normals[a + 2];
      }
      if (area > 0) faces.push({ n: norm(nsum), area });
    }
  }
  faces.sort((a, b) => b.area - a.area);
  for (const f of faces.slice(0, 12)) out.push({ d: f.n, label: "On a flat face" });
  // drop near-duplicates (within ~2°)
  const uniq: { d: Vec3; label: string }[] = [];
  for (const c of out) if (!uniq.some((u) => dot(u.d, c.d) > 0.9994)) uniq.push(c);
  return uniq;
}

/** best few orientations: least overhang, then most bed contact, then lowest height */
export function suggest(meshes: BodyMesh[], maxAngleDeg: number, n = 3): Suggestion[] {
  const scored = candidates(meshes).map((c) => ({ down: c.d, label: c.label, stats: analyze(meshes, c.d, maxAngleDeg) }));
  const total = scored[0]?.stats.totalArea || 1;
  const bucket = (x: number) => Math.round((x / total) * 100); // 1 % of the surface is "the same"
  scored.sort((a, b) => bucket(a.stats.overhangArea) - bucket(b.stats.overhangArea) || b.stats.contactArea - a.stats.contactArea || a.stats.height - b.stats.height);
  return scored.slice(0, n);
}

/** axis + angle (degrees) that turns `down` to face −Z */
export function rotationTo(down: Vec3): { axis: Vec3; angle: number } {
  const d = norm(down), target: Vec3 = [0, 0, -1];
  const c = Math.max(-1, Math.min(1, dot(d, target)));
  if (c > 1 - 1e-9) return { axis: [0, 0, 1], angle: 0 };
  if (c < -1 + 1e-9) return { axis: [1, 0, 0], angle: 180 };
  return { axis: norm(cross(d, target)), angle: (Math.acos(c) * 180) / Math.PI };
}
