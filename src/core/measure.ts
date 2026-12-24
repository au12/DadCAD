// What Measure says. One thing picked: what it is, in plain words, its sizes, and how thick the part is there. Two: how far
// apart they are, their centers when both are round, the angle between them, and which way the distance runs. Pure words and
// geometry on what the kernel reports (kernel/about.ts), so all of it can be tested without a view.
import { fmt, fmtBare, trimNum, type Units } from "./expr";
import type { Vec3 } from "./types";

/** one face or edge, as the kernel knows it (mm, mm², degrees) */
export interface About {
  what: "flat" | "hole" | "post" | "hollow" | "rounded" | "ball" | "cone" | "curved" | "line" | "circle" | "arc" | "curve";
  /** a rectangle's sides, the longer first */
  w?: number; h?: number;
  dia?: number; radius?: number;
  /** a cone's small end, and the angle right across it */
  small?: number; angle?: number;
  /** how long a hole or a post is along its middle; a hole: does it go right through? */
  deep?: number; through?: boolean;
  area?: number; length?: number;
  /** straight in from where it was tapped, to where the part ends */
  wall?: { d: number; from: Vec3; to: Vec3 };
}
export interface Said { big: string; what: string; rows: [string, string][]; more: [string, string][] }

/** an area in the part's units */
export const areaText = (mm2: number, u: Units) => (u === "in" ? `${trimNum(mm2 / 645.16, 3)} in²` : mm2 >= 1000 ? `${trimNum(mm2 / 100, 2)} cm²` : `${trimNum(mm2, 1)} mm²`);
export const volumeText = (mm3: number, u: Units) => (u === "in" ? `${trimNum(mm3 / 16387.064, 3)} in³` : `${trimNum(mm3 / 1000, 2)} cm³`);

/** a length to the digits it's shown with, its unit left off */
const bare = (mm: number, u: Units) => fmtBare(mm, u, u === "in" ? 3 : 2);
/** across, front to back, and tall */
export const sizeText = (lo: Vec3, hi: Vec3, u: Units) => `${[0, 1, 2].map((k) => bare(hi[k] - lo[k], u)).join(" × ")} ${u}`;

/** one thing picked, in plain words */
export function sayOne(a: About, u: Units): Said {
  const L = (x: number) => fmt(x, u), D = (x: number) => `Ø${fmt(x, u)}`, rows: [string, string][] = [], more: [string, string][] = [];
  let big = "", what = "";
  switch (a.what) {
    case "flat": what = a.dia ? "Round flat face" : "Flat face"; big = a.dia ? D(a.dia) : a.w && a.h ? `${bare(a.w, u)} × ${L(a.h)}` : areaText(a.area ?? 0, u); break;
    case "hole": what = a.through ? "Hole, right through" : "Hole"; big = D(a.dia!); rows.push([a.through ? "Length" : "Depth", L(a.deep!)]); break;
    case "post": what = "Round post"; big = D(a.dia!); rows.push(["Length", L(a.deep!)]); break;
    case "hollow": what = "Rounded inside corner"; big = `R${L(a.radius!)}`; break;
    case "rounded": what = "Rounded corner"; big = `R${L(a.radius!)}`; break;
    case "ball": what = "Ball"; big = D(a.dia!); break;
    case "cone": what = "Cone"; big = a.dia ? D(a.dia) : `${trimNum(a.angle ?? 0, 1)}°`; if (a.small) rows.push(["Narrow end", D(a.small)]); if (a.dia && a.angle) rows.push(["Angle across", `${trimNum(a.angle, 1)}°`]); break;
    case "line": what = "Straight edge"; big = L(a.length!); break;
    case "circle": what = "Round edge"; big = D(a.dia!); more.push(["Once round", L(a.length!)]); break;
    case "arc": what = "Curved edge"; big = `R${L(a.radius!)}`; rows.push(["Length", L(a.length!)]); break;
    case "curve": what = "Curved edge"; big = L(a.length!); break;
    default: what = "Curved face"; big = areaText(a.area ?? 0, u);
  }
  // (a post or a ball is as thick as it's wide: said once)
  if (a.wall && !(a.dia && Math.abs(a.wall.d - a.dia) < 1e-3)) rows.push([a.what === "hole" || a.what === "hollow" ? "Wall here" : "Thick here", L(a.wall.d)]);
  if (a.area !== undefined && !big.endsWith("²")) more.push(["Area", areaText(a.area, u)]);
  return { big, what, rows, more };
}

/** the parts of the kernel's face and edge reports this uses */
export interface MeasFace { type: string; normal: Vec3 | null; origin: Vec3 | null; radius: number | null; axis: Vec3 | null }
export interface MeasEdge { type: string; start: Vec3; end: Vec3; radius: number | null; center: Vec3 | null }
export interface MeasItem { f?: MeasFace | null; e?: MeasEdge | null }

export interface Between {
  /** centre to centre: between two circular edges' middles, or between the centre lines of round faces */
  centers?: { distance: number; delta: Vec3; /** the first one's center, and the way its center line runs when it's known */ from: Vec3; axis: Vec3 | null };
  /** the angle between two flat faces, two straight edges, or a straight edge and a flat face (0–90°) */
  angle?: { of: "faces" | "edges" | "edge and face"; deg: number };
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 | null => { const l = len(a); return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : null; };
/** no "-0", and nothing smaller than a nanometre */
const tidy = (v: Vec3): Vec3 => v.map((x) => (Math.abs(x) < 1e-9 ? 0 : x)) as Vec3;

/** something round: a point on its centre line, and the line's direction when it's known (a round face's axis) */
function round(it: MeasItem): { at: Vec3; axis: Vec3 | null } | null {
  const f = it.f, e = it.e;
  if (f && f.type === "CYLINDRE" && f.radius && f.origin) return { at: f.origin, axis: f.axis ? unit(f.axis) : null };
  if (e && e.type === "CIRCLE" && e.center) return { at: e.center, axis: null };
  return null;
}
/** a straight edge's direction */
const line = (it: MeasItem): Vec3 | null => (it.e && it.e.type === "LINE" ? unit(sub(it.e.end, it.e.start)) : null);
/** a flat face's normal */
const flat = (it: MeasItem): Vec3 | null => (it.f && it.f.type === "PLANE" && it.f.normal ? unit(it.f.normal) : null);
const deg = (c: number) => (Math.acos(Math.min(1, Math.abs(c))) * 180) / Math.PI;

export function between(a: MeasItem, b: MeasItem): Between {
  const out: Between = {};
  const ra = round(a), rb = round(b);
  if (ra && rb) {
    let d: Vec3 | null = sub(rb.at, ra.at);
    // measured square to the centre line: two holes drilled the same way are as far apart as their axes, wherever
    // along them the kernel put each one's origin
    const ax = ra.axis ?? rb.axis;
    if (ra.axis && rb.axis && Math.abs(dot(ra.axis, rb.axis)) < 0.99985) d = null; // (not parallel, within a degree: no one answer)
    else if (ax) { const k = dot(d, ax); d = [d[0] - ax[0] * k, d[1] - ax[1] * k, d[2] - ax[2] * k]; }
    if (d) out.centers = { distance: len(d) < 1e-9 ? 0 : len(d), delta: tidy(d), from: ra.at, axis: ax };
  }
  const na = flat(a), nb = flat(b), la = line(a), lb = line(b);
  if (na && nb) out.angle = { of: "faces", deg: deg(dot(na, nb)) };
  else if (la && lb) out.angle = { of: "edges", deg: deg(dot(la, lb)) };
  else if ((la && nb) || (na && lb)) out.angle = { of: "edge and face", deg: 90 - deg(dot((la ?? lb)!, (nb ?? na)!)) };
  return out;
}

/** which way a distance runs, along X, Y and Z (from the first thing to the second) */
export const deltaOf = (from: Vec3, to: Vec3): Vec3 => tidy(sub(to, from));

/** what to call a picked thing in a sentence */
export const thing = (a: About | null | undefined): string => {
  switch (a?.what) {
    case undefined: return "body";
    case "flat": return "flat face"; case "hole": return "hole"; case "post": return "post"; case "ball": return "ball"; case "cone": return "cone";
    case "hollow": case "rounded": return "rounded face"; case "circle": return "round edge"; case "arc": case "curve": case "line": return "edge";
    default: return "face";
  }
};
/** two things picked: the number wanted most first (center to center for two round things, else the shortest way across) */
export function sayTwo(a: About | null, b: About | null, r: { distance: number; pa?: Vec3; pb?: Vec3 } | null, bt: Between, u: Units): Said & { /** the line to draw, when it's the shortest way across */ span: boolean } {
  const rows: [string, string][] = [], more: [string, string][] = [], same = thing(a) === thing(b);
  const pair = same ? `the two ${/^(body)$/.test(thing(a)) ? "bodies" : `${thing(a)}s`}` : `the ${thing(a)} and the ${thing(b)}`;
  let big = r ? fmt(r.distance, u) : "–", what = r && r.distance < 1e-6 ? `${pair[0].toUpperCase()}${pair.slice(1)} touch` : `Between ${pair}, the shortest way`;
  const c = bt.centers;
  if (c) { big = fmt(c.distance, u); what = c.distance < 1e-6 ? `${pair[0].toUpperCase()}${pair.slice(1)} share one center` : `Center to center of ${pair}`; if (r) rows.push(["Shortest way across", fmt(r.distance, u)]); }
  if (bt.angle) rows.push(["Angle", bt.angle.deg < 0.005 ? "Parallel" : Math.abs(bt.angle.deg - 90) < 0.005 ? "90°, square" : `${trimNum(bt.angle.deg, 2)}°`]);
  const d = c ? c.delta : r?.pa && r.pb ? deltaOf(r.pa, r.pb) : null;
  if (d && d.some((x) => Math.abs(x) > 1e-6)) rows.push(["Along X, Y, Z", `${d.map((x) => bare(x, u)).join(", ")} ${u}`]);
  return { big, what, rows, more, span: !c };
}
