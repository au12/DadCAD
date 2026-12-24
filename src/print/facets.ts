// A part kept as a mesh (an STL brought in as it is): its faces are facets, so what hangs in the air is found by
// gathering the facets that lean out too far, not by reading faces.
import type { BodyMesh } from "../kernel/engine";
import type { Vec3 } from "../core/types";

/** most of its faces are single flat facets, hundreds of them */
export function isFaceted(m: BodyMesh): boolean {
  const n = m.faceTypes.length; if (n < 200) return false;
  let small = 0; for (let f = 0; f < n; f++) if (m.faceTypes[f] === "PLANE" && m.faceGroups[2 * f + 1] <= 2) small++;
  return small > 0.6 * n;
}

export interface Hang { tris: number[]; area: number; at: Vec3; /** its longer way across the ground */ across: number; /** flat, not just steep */ flat: boolean }
/** patches of facets facing down past the limit, clear of the bed, the biggest first (under 12 mm² they print by themselves) */
export function hangs(m: BodyMesh, floor: number, steep: number): Hang[] {
  const v = m.vertices, t = m.triangles, n = t.length / 3, lim = Math.sin((steep * Math.PI) / 180) + 0.006, down = new Uint8Array(n), area = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [t[3 * i] * 3, t[3 * i + 1] * 3, t[3 * i + 2] * 3];
    const x = (v[b + 1] - v[a + 1]) * (v[c + 2] - v[a + 2]) - (v[b + 2] - v[a + 2]) * (v[c + 1] - v[a + 1]), y = (v[b + 2] - v[a + 2]) * (v[c] - v[a]) - (v[b] - v[a]) * (v[c + 2] - v[a + 2]), z = (v[b] - v[a]) * (v[c + 1] - v[a + 1]) - (v[b + 1] - v[a + 1]) * (v[c] - v[a]);
    const l = Math.hypot(x, y, z); area[i] = l / 2;
    if (l > 1e-12 && -z / l > lim && Math.max(v[a + 2], v[b + 2], v[c + 2]) > floor + 0.2) down[i] = -z / l > 0.97 ? 2 : 1;
  }
  // (joined where they share a corner)
  const up = Int32Array.from({ length: n }, (_, i) => i), root = (i: number) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; }, at = new Map<string, number>();
  for (let i = 0; i < n; i++) if (down[i]) for (let j = 0; j < 3; j++) {
    const o = t[3 * i + j] * 3, k = `${Math.round(v[o] * 1e3)},${Math.round(v[o + 1] * 1e3)},${Math.round(v[o + 2] * 1e3)}`, w = at.get(k);
    if (w === undefined) at.set(k, i); else { const x = root(i), y = root(w); if (x !== y) up[x] = y; }
  }
  const groups = new Map<number, number[]>(); for (let i = 0; i < n; i++) if (down[i]) { const g = root(i), l = groups.get(g); if (l) l.push(i); else groups.set(g, [i]); }
  const out: Hang[] = [];
  for (const tris of groups.values()) {
    let sum = 0, level = 0, big = tris[0]; const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
    for (const i of tris) {
      sum += area[i]; if (down[i] === 2) level += area[i]; if (area[i] > area[big]) big = i;
      for (let j = 0; j < 3; j++) for (let k = 0; k < 2; k++) { const x = v[t[3 * i + j] * 3 + k]; lo[k] = Math.min(lo[k], x); hi[k] = Math.max(hi[k], x); }
    }
    if (sum < 12) continue;
    out.push({ tris, area: sum, across: Math.max(hi[0] - lo[0], hi[1] - lo[1]), flat: level > 0.5 * sum, at: [0, 1, 2].map((k) => (v[t[3 * big] * 3 + k] + v[t[3 * big + 1] * 3 + k] + v[t[3 * big + 2] * 3 + k]) / 3) as Vec3 });
  }
  return out.sort((a, b) => b.area - a.area);
}
