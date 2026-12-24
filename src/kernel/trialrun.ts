// A test print worked out for the part as it stands (trial.ts has the shapes): what was tapped, and the pieces to print. A
// thread needs the part built again without it, to find the plain hole or shaft it's on, and once for every size of it.
import { activeFeatures } from "../core/types";
import type { CadDoc, Feature, HoleFeature, ThreadFeature, Vec3 } from "../core/types";
import type { Shape } from "./geom/api";
import { K } from "./geom";
import { Engine, meshBody, threadDims, widenHoles, type BodyMesh } from "./engine";
import { roundOf, type Round } from "./round";
import { inARow, pieceOf, sizeLabel, sized, spotOf, spotRound, type Spot } from "./trial";

export interface TrialSpot extends Spot { /** the step whose thread it is */ thread?: string; threadName?: string }
/** what the export makes up for on this printer: on upright holes, on holes lying on their side, on threads per side (mm) */
export interface Adjust { holes: number; side: number; threads: number }
export interface TrialPrint { mesh: BodyMesh; labels: string[]; /** mm³ of plastic in it */ volume: number }

const threaded = (f: Feature): f is ThreadFeature | HoleFeature => !f.suppressed && (f.type === "thread" || (f.type === "hole" && !!f.tapped));
const len3 = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
/** how far a point is from a round thing's axis, and how far along it */
const fromAxis = (w: Round, p: Vec3): [number, number] => { const d = p.map((x, i) => x - w.base[i]) as Vec3, k = d[0] * w.axis[0] + d[1] * w.axis[1] + d[2] * w.axis[2]; return [len3(d.map((x, i) => x - k * w.axis[i]) as Vec3), k]; };

/** (its own engine: the one behind the view stays as it is) */
let other: Engine | null = null;
const helper = () => { if (!other) { other = new Engine("full"); other.meshes = false; } return other; };
export const forgetTrials = () => { other = null; };
export const trialEngine = () => other;

export async function trialSpot(eng: Engine, body: string, index: number, p: Vec3, room = 0): Promise<TrialSpot> {
  const b = eng.state.get(body); if (!b) throw new Error("That body isn't there any more");
  const doc = eng.doc!, f = b.shape.faces[index]; if (!f) throw new Error("Tap the part");
  if ((b.threaded || b.cosmetic?.length) && activeFeatures(doc).some(threaded)) {
    const t = await threadUnder(eng, doc, body, p, roundOf(b.shape, f));
    if (t) return { ...spotRound(b.shape, t.round, p, room, "thread"), thread: t.id, threadName: t.name };
  }
  return spotOf(b.shape, f, p, { mesh: meshBody(body, b, "draft", true), index, room });
}

/** the thread that's where the part was tapped (`mine`: the round face there, if it's one: a hole beside a thread, or a thread
 *  drawn as its plain bore): the step that cut it, and the plain hole or shaft it's on */
async function threadUnder(eng: Engine, doc: CadDoc, body: string, p: Vec3, mine: Round | null): Promise<{ id: string; name: string; round: Round } | null> {
  const on = activeFeatures(doc).filter(threaded), dims = new Map(on.map((f) => [f.id, threadDims(f.type === "thread" ? f.spec : f.thread, eng.ctx)] as const));
  // the same part with nothing threaded: a tapped hole as wide as its thread, a threaded shaft as it was before
  await helper().evaluate({ ...doc, features: doc.features.flatMap((f) => (!dims.has(f.id) ? [f] : f.type === "hole" ? [{ ...f, tapped: false, kind: "simple", fit: "exact", diameter: `${dims.get(f.id)!.major}mm` } as Feature] : [])) });
  const s = other!.state.get(body)?.shape; if (!s) return null;
  const v = K.vertex(p), deep = Math.max(...[...dims.values()].map((d) => d.pitch));
  let near: { f: Shape["faces"][number]; d: number } | null = null;
  for (const f of s.faces) if (f.geomType === "CYLINDRE") { let d = Infinity; try { d = K.distance(v, f); } catch { continue; } if (d < deep && (!near || d < near.d)) near = { f, d }; }
  const w = near && roundOf(s, near.f); if (!w) return null;
  // whose it is: the right size, in the right place — or, once a later step may have moved it, a round face that isn't plain
  const all = activeFeatures(doc), moved = (f: Feature) => all.slice(all.indexOf(f) + 1).some((g) => ["orient", "move", "scale", "mirror", "pattern", "combine", "split"].includes(g.type)), plain = !!mine && Math.abs(mine.r - w.r) < 1e-3;
  const score = (f: ThreadFeature | HoleFeature): number => {
    const d = dims.get(f.id)!, at: Vec3[] = f.type === "thread" ? [f.face.p] : [], full = f.type === "hole" || !w.internal ? d.major / 2 : d.minor / 2;
    if (Math.abs(w.r - full) > 0.5 + 0.1 * d.major || (f.type === "hole" && !w.internal)) return Infinity;
    const onIt = at.some((q) => { const [r, k] = fromAxis(w, q); return Math.abs(r - w.r) < 0.05 && k > -0.05 && k < w.length + 0.05; }) || (f.type === "hole" && f.plane && holePoints(f, eng).some((q) => fromAxis(w, q)[0] < 0.05));
    return onIt ? Math.abs(w.r - full) : moved(f) && !plain ? 1 + Math.abs(w.r - full) : Infinity;
  };
  const best = on.map((f) => ({ f, s: score(f) })).sort((a, b) => a.s - b.s)[0]; if (!best || !Number.isFinite(best.s)) return null;
  const spec = best.f.type === "thread" ? best.f.spec : best.f.thread;
  return { id: best.f.id, name: spec.standard === "custom" ? `Ø${spec.major} × ${spec.pitch}` : spec.label.replace("x", " × "), round: { ...w, r: Math.max(w.r, dims.get(best.f.id)!.major / 2) } };
}
function holePoints(f: HoleFeature, eng: Engine): Vec3[] {
  const { origin: o, xDir: x, normal: n } = f.plane, y: Vec3 = [n[1] * x[2] - n[2] * x[1], n[2] * x[0] - n[0] * x[2], n[0] * x[1] - n[1] * x[0]];
  return f.points.map(([a, b]) => { const u = eng.number(a), v = eng.number(b); return o.map((q, i) => q + u * x[i] + v * y[i]) as Vec3; });
}
/** a doc with one thread's room opened up by `extra` mm a side, on top of what the export gives them all */
export function threadRoom(doc: CadDoc, id: string, extra: number): CadDoc {
  const more = (e: string) => `(${e || "0"}) + ${+extra.toFixed(4)}`;
  return { ...doc, features: doc.features.map((f) => (f.id !== id ? f : f.type === "thread" ? { ...f, spec: { ...f.spec, clearance: more(f.spec.clearance) } } : f.type === "hole" ? { ...f, thread: { ...f.thread, clearance: more(f.thread.clearance) } } : f)) };
}

/** the spot as it'll be printed: in each of these sizes (mm across, on top of its own), as the export would make it */
export async function trialPrint(eng: Engine, body: string, spot: TrialSpot, steps: number[], adj: Adjust): Promise<TrialPrint> {
  const b = eng.state.get(body); if (!b) throw new Error("That body isn't there any more");
  const pieces: Shape[] = [], wide = (s: Shape) => (adj.holes > 0 || adj.side > 0 ? widenHoles(s, adj.holes, adj.side).shape : s);
  if (spot.thread) {
    const other = helper();
    for (const d of steps) {
      await other.evaluate(threadRoom(eng.doc!, spot.thread, d / 2 + adj.threads));
      const s = other.state.get(body)?.shape, bad = other.chain.find((c) => c.status.id === spot.thread)?.status.error; if (!s || bad) throw new Error(bad ?? "That thread couldn't be made in this size");
      pieces.push(wide(pieceOf(s, spot)));
    }
  } else for (const d of steps) pieces.push(wide(sized(b.shape, spot, d)));
  const labels = steps.map((d) => sizeLabel(spot, d)), shape = inARow(pieces, labels, !!spot.round && !spot.round.internal);
  const mesh = meshBody("trial", { shape, threaded: !!spot.thread } as any, "normal", true);
  // (as big as its triangles are: a thread's quick box is bigger)
  const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.vertices.length; i++) { const k = i % 3, x = mesh.vertices[i]; if (x < lo[k]) lo[k] = x; if (x > hi[k]) hi[k] = x; }
  return { mesh: { ...mesh, bbox: [lo, hi] }, labels: steps.length > 1 ? labels : [], volume: shape.volume() };
}
