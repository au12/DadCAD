// Fast mesh-based cross sections (exact B-rep splitting of threads can take tens of seconds).
import * as THREE from "three";
import type { BodyMesh } from "../kernel/engine";
import type { Vec3 } from "../core/types";

export interface SectionCap { id: string; geometry: THREE.BufferGeometry; area: number }

/** Slice a body mesh with the plane n·p = d; keeps the side n·p <= d (or >= with flip, same caps). */
export function sliceMesh(m: BodyMesh, n: Vec3, d: number): SectionCap | null {
  const N = new THREE.Vector3(...n).normalize();
  const u = new THREE.Vector3(Math.abs(N.z) < 0.9 ? 0 : 1, 0, Math.abs(N.z) < 0.9 ? 1 : 0).cross(N).normalize();
  const v = new THREE.Vector3().crossVectors(N, u);
  const P = m.vertices, T = m.triangles;
  const dist = new Float64Array(P.length / 3);
  for (let i = 0; i < dist.length; i++) {
    let s = P[i * 3] * N.x + P[i * 3 + 1] * N.y + P[i * 3 + 2] * N.z - d;
    if (Math.abs(s) < 1e-9) s = 1e-9;
    dist[i] = s;
  }
  // collect segments in plane coordinates
  const q = 1e4; // quantize to 0.1 µm
  const key = (x: number, y: number) => `${Math.round(x * q)},${Math.round(y * q)}`;
  const pts = new Map<string, [number, number]>();
  const adj = new Map<string, string[]>();
  const tmp = new THREE.Vector3();
  const cut = (a: number, b: number): [number, number] => {
    const t = dist[a] / (dist[a] - dist[b]);
    tmp.set(P[a * 3] + (P[b * 3] - P[a * 3]) * t, P[a * 3 + 1] + (P[b * 3 + 1] - P[a * 3 + 1]) * t, P[a * 3 + 2] + (P[b * 3 + 2] - P[a * 3 + 2]) * t);
    return [tmp.dot(u), tmp.dot(v)];
  };
  let segs = 0;
  for (let i = 0; i < T.length; i += 3) {
    const a = T[i], b = T[i + 1], c = T[i + 2];
    const sa = dist[a] > 0, sb = dist[b] > 0, sc = dist[c] > 0;
    if (sa === sb && sb === sc) continue;
    const ps: [number, number][] = [];
    if (sa !== sb) ps.push(cut(a, b));
    if (sb !== sc) ps.push(cut(b, c));
    if (sc !== sa) ps.push(cut(c, a));
    if (ps.length !== 2) continue;
    const k1 = key(...ps[0]), k2 = key(...ps[1]);
    if (k1 === k2) continue;
    pts.set(k1, ps[0]); pts.set(k2, ps[1]);
    (adj.get(k1) ?? adj.set(k1, []).get(k1)!).push(k2);
    (adj.get(k2) ?? adj.set(k2, []).get(k2)!).push(k1);
    segs++;
  }
  if (!segs) return null;
  // chain into loops
  const loops: [number, number][][] = [];
  const used = new Set<string>();
  const ek = (a: string, b: string) => (a < b ? a + "|" + b : b + "|" + a);
  for (const [start, nbrs] of adj) {
    for (const first of nbrs) {
      if (used.has(ek(start, first))) continue;
      const loop: [number, number][] = [pts.get(start)!];
      let prev = start, cur = first;
      used.add(ek(start, first));
      let guard = 0;
      while (cur !== start && guard++ < 1e6) {
        loop.push(pts.get(cur)!);
        const next = (adj.get(cur) ?? []).find((x) => x !== prev && !used.has(ek(cur, x)));
        if (!next) break;
        used.add(ek(cur, next));
        prev = cur; cur = next;
      }
      if (loop.length >= 3) loops.push(loop);
    }
  }
  if (!loops.length) return null;
  // nest by containment (even-odd)
  const area = (l: [number, number][]) => { let s = 0; for (let i = 0; i < l.length; i++) { const [x1, y1] = l[i], [x2, y2] = l[(i + 1) % l.length]; s += x1 * y2 - x2 * y1; } return s / 2; };
  const inside = (p: [number, number], poly: [number, number][]) => {
    let r = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) r = !r;
    }
    return r;
  };
  const info = loops.map((l) => ({ l, a: Math.abs(area(l)) })).sort((x, y) => y.a - x.a);
  const depth = info.map((it, i) => info.slice(0, i).filter((o) => inside(it.l[0], o.l)).length);
  const shapes: THREE.Shape[] = [];
  let total = 0;
  info.forEach((it, i) => {
    if (depth[i] % 2) return;
    const sh = new THREE.Shape(it.l.map(([x, y]) => new THREE.Vector2(x, y)));
    total += it.a;
    info.forEach((h, j) => {
      if (j <= i || depth[j] !== depth[i] + 1 || !inside(h.l[0], it.l)) return;
      sh.holes.push(new THREE.Path(h.l.map(([x, y]) => new THREE.Vector2(x, y))));
      total -= h.a;
    });
    shapes.push(sh);
  });
  const g = new THREE.ShapeGeometry(shapes);
  const basis = new THREE.Matrix4().makeBasis(u, v, N).setPosition(N.clone().multiplyScalar(d));
  g.applyMatrix4(basis);
  return { id: m.id, geometry: g, area: total };
}
