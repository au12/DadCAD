// Which way up to print a part. Every candidate (the six sides, the biggest flat faces, and the ways that lay a load
// along the layers) is judged by the same check the part itself gets, so "clears 1 and 3" is what the check will say
// once it's turned. Nothing here draws or asks the kernel.
import type { BodyMesh } from "../kernel/engine";
import type { Vec3 } from "../core/types";
import { rotationTo } from "../view/print";
import { turnAbout } from "../core/vec";
import type { Finding } from "./check";

/** a body's triangles as they'd be with `down` on the bed (turned about the origin: only shapes and heights count) */
export function turnMesh(m: BodyMesh, down: Vec3): BodyMesh {
  const { axis, angle } = rotationTo(down), a = (angle * Math.PI) / 180;
  if (angle < 1e-9) return m;
  const cols = ([[1, 0, 0], [0, 1, 0], [0, 0, 1]] as Vec3[]).map((e) => turnAbout(e, axis, a));
  const turn = (src: Float32Array) => {
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i += 3) for (let k = 0; k < 3; k++) out[i + k] = cols[0][k] * src[i] + cols[1][k] * src[i + 1] + cols[2][k] * src[i + 2];
    return out;
  };
  const vertices = turn(m.vertices), lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], vertices[i + k]); hi[k] = Math.max(hi[k], vertices[i + k]); }
  return { ...m, vertices, normals: turn(m.normals), bbox: [lo, hi] };
}

/** what a way up is called: `turn` on a button ("Lay it on its back"), `now` in a list ("On its back") */
export function wayName(down: Vec3, many = false): { turn: string; now: string } {
  const it = many ? "it all" : "it", near = (d: Vec3) => d[0] * down[0] + d[1] * down[1] + d[2] * down[2] > 0.9994;
  const side = near([0, 1, 0]) ? "its back" : near([0, -1, 0]) ? "its front" : near([1, 0, 0]) ? "its right side" : near([-1, 0, 0]) ? "its left side" : "";
  if (side) return { turn: `Lay ${it} on ${side}`, now: `On ${side}` };
  if (near([0, 0, 1])) return { turn: `Turn ${it} upside down`, now: "Upside down" };
  if (near([0, 0, -1])) return { turn: "Leave it as it is", now: "As it is now" };
  const flat = Math.abs(down[2]) < 0.03;
  return flat ? { turn: `Lay ${it} on another side`, now: "On another side" } : { turn: `Set ${it} on its sloping side`, now: "On its sloping side" };
}

/** the same thing, found with the part another way up (places don't compare: the part has been turned) */
const same = (a: Finding, b: Finding) => a.kind === b.kind && a.body === b.body && Math.abs(a.size - b.size) <= 0.05 + 0.1 * Math.max(a.size, b.size);
/** which of these are gone in the others */
export const cleared = (was: Finding[], now: Finding[]): Finding[] => was.filter((f) => !now.some((g) => g.kind === f.kind && g.body === f.body));
/** findings left alone before stay left alone, whichever way up */
export const stillOpen = (now: Finding[], left: Finding[]): Finding[] => now.filter((f) => !left.some((l) => same(l, f)));

/** "1", "1 and 3", "1, 3 and 4" */
export const listOf = (n: (number | string)[]): string => (n.length < 2 ? String(n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`);
