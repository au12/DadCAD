// Recognised features → DadCAD timeline steps (fillets, chamfers, holes and threads on the rebuilt body).
import type { Feature, HoleFeature, PlaneDef, SketchFeature, ThreadFeature, ThreadSpec, Vec3 } from "../core/types";
import type { Units } from "../core/expr";
import { matchThread } from "../core/threads";
import { type V3, cross, dot, sub, unit } from "./la";
import { type PocketRec, type Recognised, blendLevels, niceSize } from "./features";
import { holeIntent } from "./intent";
import { type FoundPattern, findPattern } from "../core/holepattern";

let seq = 0;
const fid = () => `m2s${Date.now().toString(36)}${(++seq).toString(36)}`;

/** a length as the part's units expect it */
export function lenExpr(mm: number, units: Units): string {
  if (units === "in") return `${+(mm / 25.4).toFixed(4)}`;
  return `${+mm.toFixed(3)}`;
}
const fmt = (mm: number, units: Units) => (units === "in" ? `${+(mm / 25.4).toFixed(3)} in` : `${+mm.toFixed(2)} mm`);

export interface StepInfo { feature: Feature; /** the recognised blends (region ids), holes (indices), threads (region ids) and pockets (floor ids) this step stands for */ blends: number[]; holes: number[]; threads: number[]; pockets?: number[] }

/** which way a nut trap's flats face round its axis, in degrees (0–60: a hexagon is the same every 60°) */
function flatTurn(n: V3, f: V3): number {
  const t: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = unit(sub(t, [n[0] * dot(t, n), n[1] * dot(t, n), n[2] * dot(t, n)])), v = cross(n, u);
  const a = (Math.atan2(dot(f, v), dot(f, u)) * 180) / Math.PI;
  return ((a % 60) + 60) % 60;
}

/** `solo`: blends (region ids) that get a step each — one of their group's step failed, and this finds which */
/** `early`: blends (region ids) whose steps go first among their level — a round that failed where it came in the
 *  order goes on before the others it meets */
export function toSteps(body: string, rec: Recognised, units: Units, tol: number, solo?: Set<number>, early?: Set<number>): StepInfo[] {
  const out: StepInfo[] = [];
  // ---- chamfers and fillets, one step per size. A blend that leans on another (a round along a wall's top running
  // on round the fillet down its corner) goes on after it: the steps go by how deep their blends sit, then chamfers
  // before fillets, biggest first
  const level = blendLevels(rec.blends);
  const groups: { kind: "chamfer" | "fillet"; size: number; size2?: number; idx: number[]; level: number }[] = [];
  for (const kind of ["chamfer", "fillet"] as const) {
    // (a variable fillet is a step of its own; two-distance chamfers group by both sizes and the way the first faces)
    const byKey = new Map<string, (typeof groups)[number]>();
    rec.blends.forEach((b, i) => {
      if (b.kind !== kind) return;
      const s = niceSize(b.size, tol), s2 = b.size2 != null ? niceSize(b.size2, tol) : undefined;
      const k = b.from || solo?.has(b.rid) ? `v${i}` : s2 != null ? `${s}|${s2}|${b.along?.n.map((x) => x.toFixed(3)).join(",")}` : `${s}`;
      let g = byKey.get(k);
      if (!g) { g = { kind, size: s, size2: s2, idx: [], level: 0 }; byKey.set(k, g); groups.push(g); }
      g.idx.push(i); g.level = Math.max(g.level, level.get(b.rid) ?? 0);
    });
  }
  // (rounds of one size split up edge by edge go on longest first: a long edge rounded first leaves the short ones
  // at its ends to meet it, which the kernel copes with far more often than the other way round)
  const extent = (g: (typeof groups)[number]) => Math.max(...g.idx.map((i) => rec.blends[i].length ?? 0));
  const first = (g: (typeof groups)[number]) => (early && g.idx.some((i) => early.has(rec.blends[i].rid)) ? 0 : 1);
  groups.sort((a, b) => a.level - b.level || first(a) - first(b) || (a.kind === b.kind ? 0 : a.kind === "chamfer" ? -1 : 1) || b.size - a.size || extent(b) - extent(a));
  for (const { kind, size, size2, idx } of groups) {
    // (a round come in as several faces, a patch or a facet apart, is one edge to pick, once)
    const edges = idx.map((i) => rec.blends[i].edgePoint as Vec3).filter((p, i, l) => l.findIndex((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) < 1e-6) === i).map((p) => ({ body, p }));
    const b0 = rec.blends[idx[0]];
    const name = `${kind === "fillet" ? "Fillet" : "Chamfer"} ${fmt(size, units)}${size2 != null ? ` – ${fmt(size2, units)}` : ""}`;
    const f = kind === "fillet"
      ? { id: fid(), name, type: "fillet", edges, faces: [], bodies: [], pickMode: "edges", radius: lenExpr(size, units),
          ...(size2 != null && b0.from ? { variable: true, radius2: lenExpr(size2, units), from: b0.from as Vec3 } : {}) }
      : { id: fid(), name, type: "chamfer", edges, faces: [], bodies: [], pickMode: "edges", distance: lenExpr(size, units),
          ...(size2 != null && b0.along ? { unequal: true, distance2: lenExpr(size2, units), face: { body, p: b0.along.p as Vec3, n: b0.along.n as Vec3 } } : {}) };
    out.push({ feature: f as Feature, blends: idx.map((i) => rec.blends[i].rid), holes: [], threads: [] });
  }
  // ---- holes: one step per kind of hole on one face
  const tapSpec = (h: Recognised["holes"][number]): ThreadSpec | null => {
    if (!h.tapped) return null;
    const th = h.tapped, m = matchThread(th, units);
    return m
      ? { standard: m.standard, label: m.thread.label, major: `${m.thread.major}`, pitch: `${m.thread.pitch}`, clearance: `${m.clearance}`, leftHand: th.leftHand }
      : { standard: "custom", label: "", major: `${+th.major.toFixed(2)}`, pitch: `${+th.pitch.toFixed(3)}`, clearance: "0", leftHand: th.leftHand };
  };
  const key = (h: Recognised["holes"][number]) => [JSON.stringify(tapSpec(h)), h.kind, h.through, h.blocked, h.flat, niceSize(h.diameter, tol), h.through && !h.blocked ? 0 : niceSize(h.depth, tol),
    h.cbDiameter && niceSize(h.cbDiameter, tol), h.cbDepth && niceSize(h.cbDepth, tol), h.csDiameter && niceSize(h.csDiameter, tol), h.csAngle && Math.round(h.csAngle),
    h.nutAF && niceSize(h.nutAF, tol), h.nutDepth && niceSize(h.nutDepth, tol), h.flatDir && flatTurn(h.normal, h.flatDir).toFixed(1),
    h.normal.map((x) => x.toFixed(4)).join(","), dot(h.origin, h.normal).toFixed(3), h.teardrop ? "td" : ""].join("|");
  const hg = new Map<string, number[]>();
  rec.holes.forEach((h, i) => { const k = key(h); (hg.get(k) ?? hg.set(k, []).get(k)!).push(i); });
  for (const idx of hg.values()) {
    const h0 = rec.holes[idx[0]];
    const n = unit(h0.normal);
    const t: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    let xDir = unit(sub(t, [n[0] * dot(t, n), n[1] * dot(t, n), n[2] * dot(t, n)]));
    if (Math.abs(n[2]) > 0.9) xDir = unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]);
    // (a nut trap's flats face along the plane's x, as the Hole tool draws them)
    if (h0.flatDir) xDir = unit(sub(h0.flatDir, [n[0] * dot(h0.flatDir, n), n[1] * dot(h0.flatDir, n), n[2] * dot(h0.flatDir, n)]));
    // (several the same: a row, a grid or a ring is one hole repeated — the plane's x turned along the holes' own
    // spacing when that's what makes them square to it, unless a nut trap's flats fix it)
    const loc = (xd: V3) => { const yd = cross(n, xd); return idx.map((i) => { const d = sub(rec.holes[i].origin, h0.origin); return [dot(d, xd), dot(d, yd)] as [number, number]; }); };
    let pat: FoundPattern | null = null;
    if (idx.length > 1) {
      const tries: V3[] = [xDir];
      if (!h0.flatDir) for (const i of idx.slice(1)) { const d = sub(rec.holes[i].origin, h0.origin), dn = sub(d, [n[0] * dot(d, n), n[1] * dot(d, n), n[2] * dot(d, n)]); if (Math.hypot(...dn) > 1e-6) tries.push(unit(dn)); }
      for (const xd of tries) if ((pat = findPattern(loc(xd), Math.max(tol, 0.02)))) { xDir = xd; break; }
    }
    const yDir = cross(n, xDir);
    const plane: PlaneDef = { origin: h0.origin as Vec3, xDir: xDir as Vec3, normal: n as Vec3 };
    const points = pat ? [[lenExpr(pat.first[0], units), lenExpr(pat.first[1], units)] as [string, string]]
      : idx.map((i) => { const d = sub(rec.holes[i].origin, h0.origin); return [lenExpr(dot(d, xDir), units), lenExpr(dot(d, yDir), units)] as [string, string]; });
    const d = niceSize(h0.diameter, tol);
    const tap = tapSpec(h0);
    // what it's for (an M3 clearance hole, a heat-set insert…), matched to the Hole tool's presets
    const it = tap ? null : holeIntent({ ...h0, through: h0.through && !h0.blocked, tapped: false }, Math.min(0.08, Math.max(0.03, 2 * tol)));
    const label = tap ? `Tapped hole ${tap.label ? tap.label.replace(/ fine$/, "") : `Ø${tap.major} × ${tap.pitch}`}` : h0.kind === "counterbore" ? "Counterbored hole" : h0.kind === "countersink" ? "Countersunk hole" : h0.kind === "nutTrap" ? "Nut trap" : "Hole";
    const many = idx.length > 1 ? ` ×${idx.length}` : "";
    const name = it ? `${idx.length > 1 ? it.many : it.one}${many}` : tap ? `${label}${many}` : `${label}${idx.length > 1 ? "s" : ""} Ø${fmt(d, units)}${many}`;
    const f: HoleFeature = {
      id: fid(), name, type: "hole", plane, points, kind: it?.kind ?? h0.kind, fit: it?.fit ?? "exact",
      diameter: lenExpr(it?.diameter ?? d, units), depth: lenExpr(it?.depth ?? niceSize(h0.depth, tol), units), through: h0.through && !h0.blocked, flat: h0.blocked || (!h0.through && h0.flat),
      cbDiameter: lenExpr(h0.cbDiameter ? niceSize(h0.cbDiameter, tol) : d * 1.8, units), cbDepth: lenExpr(h0.cbDepth ? niceSize(h0.cbDepth, tol) : 3, units),
      csDiameter: lenExpr(h0.csDiameter ? niceSize(h0.csDiameter, tol) : d * 2, units), csAngle: `${h0.csAngle ? Math.round(h0.csAngle) : 90}`,
      tapped: !!tap, thread: tap ?? { standard: units === "in" ? "UNC" : "ISO", label: units === "in" ? "1/4-20 UNC" : "M6x1", major: "6", pitch: "1", clearance: "0.15", leftHand: false }, targets: [body],
    };
    if (it?.cbDiameter != null) f.cbDiameter = lenExpr(it.cbDiameter, units);
    if (it?.cbDepth != null) f.cbDepth = lenExpr(it.cbDepth, units);
    if (h0.kind === "nutTrap") { f.nutAF = lenExpr(it?.nutAF ?? niceSize(h0.nutAF!, tol), units); f.nutDepth = lenExpr(it?.nutDepth ?? niceSize(h0.nutDepth!, tol), units); }
    for (const k of ["insertSize", "nutSize", "magnetSize", "bearingSize", "screwSize"] as const) if (it?.[k]) f[k] = it[k];
    if (pat) {
      f.pattern = pat.pattern; f.patCount = `${pat.count}`;
      if (pat.count2 != null) f.patCount2 = `${pat.count2}`;
      if (pat.dx != null) { f.patDx = lenExpr(pat.dx, units); f.patDy = lenExpr(pat.dy ?? 0, units); }
      if (pat.cx != null) { f.patCx = lenExpr(pat.cx, units); f.patCy = lenExpr(pat.cy ?? 0, units); f.patAngle = `${pat.angle ?? 360}`; }
    }
    out.push({ feature: f, blends: [], holes: idx, threads: [] });
  }
  // ---- chamfered far rims of through holes: a chamfer on the hole's edge, after the hole, one step per size
  const rims = new Map<string, number[]>();
  rec.holes.forEach((h, i) => {
    if (!h.rimChamfer) return;
    const k = `${niceSize(h.rimChamfer.size, tol)}|${h.rimChamfer.size2 != null ? niceSize(h.rimChamfer.size2, tol) : ""}`;
    (rims.get(k) ?? rims.set(k, []).get(k)!).push(i);
  });
  for (const idx of rims.values()) {
    const c0 = rec.holes[idx[0]].rimChamfer!;
    const size = niceSize(c0.size, tol), size2 = c0.size2 != null ? niceSize(c0.size2, tol) : undefined;
    const f = {
      id: fid(), name: `Chamfer ${fmt(size, units)}${size2 != null ? ` – ${fmt(size2, units)}` : ""}`, type: "chamfer", faces: [], bodies: [], pickMode: "edges",
      edges: idx.map((i) => ({ body, p: rec.holes[i].rimChamfer!.edgePoint as Vec3 })), distance: lenExpr(size, units),
      ...(size2 != null ? { unequal: true, distance2: lenExpr(size2, units), face: { body, p: c0.along.p as Vec3, n: c0.along.n as Vec3 } } : {}),
    };
    out.push({ feature: f as Feature, blends: [], holes: idx, threads: [] });
  }
  // ---- teardrop roofs over holes on their side: a Teardrop step after the holes, one per way up and slope
  const drops = new Map<string, number[]>();
  const slope = (deg: number) => (Math.abs(deg - Math.round(deg / 5) * 5) < 1 ? Math.round(deg / 5) * 5 : +deg.toFixed(1));
  rec.holes.forEach((h, i) => {
    if (!h.teardrop) return;
    const k = `${h.teardrop.up.map((x) => (Math.round(x * 500) / 500 || 0).toFixed(3)).join(",")}|${slope(h.teardrop.angle)}|${h.teardrop.flat}`;
    (drops.get(k) ?? drops.set(k, []).get(k)!).push(i);
  });
  for (const idx of drops.values()) {
    const t0 = rec.holes[idx[0]].teardrop!;
    const f = {
      id: fid(), name: `Teardrop${idx.length > 1 ? `s ×${idx.length}` : ""}`, type: "teardrop",
      faces: idx.map((i) => ({ body, p: rec.holes[i].teardrop!.point as Vec3 })), up: t0.up.map((x) => +x.toFixed(6)) as Vec3, angle: `${slope(t0.angle)}`, flat: t0.flat,
    };
    out.push({ feature: f as Feature, blends: [], holes: idx, threads: [] });
  }
  // ---- pockets and slots: a sketch of the outlines on the face, cut down into the part — one sketch and one cut for
  // every pocket on the same face and as deep (a row of label recesses, say)
  const pocketGroups: PocketRec[][] = [];
  for (const pk of rec.pockets) {
    const g = solo?.has(pk.floor) ? undefined : pocketGroups.find((q) => {
      const a = q[0];
      return !solo?.has(a.floor) && a.slot === pk.slot && dot(a.normal, pk.normal) > 1 - 1e-6 && Math.abs(dot(sub(pk.origin, a.origin), a.normal)) < Math.max(tol * 5, 1e-3) &&
        niceSize(a.depth, tol) === niceSize(pk.depth, tol);
    });
    if (g) g.push(pk); else pocketGroups.push([pk]);
  }
  for (const g of pocketGroups) {
    const pk0 = g[0];
    const into = unit([-pk0.normal[0], -pk0.normal[1], -pk0.normal[2]]) as V3;
    const t: V3 = Math.abs(into[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
    const xDir = unit(sub(t, [into[0] * dot(t, into), into[1] * dot(t, into), into[2] * dot(t, into)]));
    const yDir = cross(into, xDir);
    const loc = (p: V3): [number, number] => { const d = sub(p, pk0.origin); return [+dot(d, xDir).toFixed(5), +dot(d, yDir).toFixed(5)]; };
    const sk: SketchFeature = { id: fid(), name: pk0.slot ? "Slot sketch" : "Pocket sketch", type: "sketch", plane: { origin: pk0.origin as Vec3, xDir: xDir as Vec3, normal: into as Vec3 }, points: [], entities: [], constraints: [] } as SketchFeature;
    const pts = new Map<string, string>();
    const P = (p: V3) => { const l = loc(p), k = `${l[0].toFixed(3)},${l[1].toFixed(3)}`; let id = pts.get(k); if (!id) { id = `${sk.id}p${pts.size}`; pts.set(k, id); sk.points.push({ id, x: l[0], y: l[1] }); } return id; };
    let e = 0;
    for (const pk of g) for (const o of pk.outline) {
      if (o.k === "line") { sk.entities.push({ id: `${sk.id}e${e++}`, kind: "line", p1: P(o.a), p2: P(o.b) }); continue; }
      // anticlockwise in the sketch, from whichever end the middle point says
      const c = loc(o.c), a = loc(o.a), b = loc(o.b), m = loc(o.m);
      const ang = (q: [number, number]) => { const x = Math.atan2(q[1] - c[1], q[0] - c[0]); return x < 0 ? x + 2 * Math.PI : x; };
      const ccw = ((ang(m) - ang(a) + 4 * Math.PI) % (2 * Math.PI)) < ((ang(b) - ang(a) + 4 * Math.PI) % (2 * Math.PI));
      // (its middle where the arc runs through both its ends: read off the mesh the three are a thousandth of a millimetre at odds, and an outline whose
      // arcs miss their corners by that isn't closed. A round of 1 mm in the corner of a pocket kept the whole pocket in the solid)
      const half = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2, r = Math.max(o.r, half), up = Math.sqrt(Math.max(0, r * r - half * half)), n = half > 1e-9 ? [-(b[1] - a[1]) / (2 * half), (b[0] - a[0]) / (2 * half)] : [0, 0];
      const [c1, c2] = [up, -up].map((h) => [(a[0] + b[0]) / 2 + h * n[0], (a[1] + b[1]) / 2 + h * n[1]]), mid = Math.hypot(c1[0] - c[0], c1[1] - c[1]) <= Math.hypot(c2[0] - c[0], c2[1] - c[1]) ? c1 : c2;
      const own = half > 1e-9 && Math.hypot(mid[0] - c[0], mid[1] - c[1]) > 1e-6; let id: string; if (own) { id = `${sk.id}c${e}`; sk.points.push({ id, x: mid[0], y: mid[1] }); } else id = P(o.c as V3);
      sk.entities.push({ id: `${sk.id}e${e++}`, kind: "arc", c: id, s: ccw ? P(o.a) : P(o.b), e: ccw ? P(o.b) : P(o.a), r: own ? r : o.r });
    }
    const label = pk0.slot ? "Slot" : "Pocket";
    const many = g.length > 1 ? `s ×${g.length}` : "";
    out.push({ feature: sk, blends: [], holes: [], threads: [] });
    out.push({
      feature: { id: fid(), name: `${label}${many} ${fmt(niceSize(pk0.depth, tol), units)} deep`, type: "extrude", profile: { sketch: sk.id, seeds: g.map((pk) => loc(pk.inside)) }, mode: "one",
        distance: lenExpr(niceSize(pk0.depth, tol), units), distance2: "0", taper: "0", op: "cut", targets: [body] } as unknown as Feature,
      blends: [], holes: [], threads: [], pockets: g.map((pk) => pk.floor),
    });
  }
  // ---- threads
  for (const th of rec.threads) {
    // as if made with the Thread tool: the standard size it is, with the clearance it was printed with
    const m = matchThread(th, units);
    const spec: ThreadSpec = m
      ? { standard: m.standard, label: m.thread.label, major: `${m.thread.major}`, pitch: `${m.thread.pitch}`, clearance: `${m.clearance}`, leftHand: th.leftHand }
      : { standard: "custom", label: "", major: `${+th.major.toFixed(2)}`, pitch: `${+th.pitch.toFixed(3)}`, clearance: "0", leftHand: th.leftHand };
    const label = m ? m.thread.label.replace(/ fine$/, "") : `Ø${+th.major.toFixed(2)} × ${+th.pitch.toFixed(2)}`;
    const f: ThreadFeature = {
      id: fid(), name: `${th.internal ? "Internal thread" : "Thread"} ${label}${th.leftHand ? " LH" : ""}`, type: "thread", face: { body, p: th.point as Vec3, n: th.normal as Vec3 },
      spec, full: true, length: "10", offset: "0", chamfer: false,
    };
    out.push({ feature: f, blends: [], holes: [], threads: [th.rid] });
  }
  return out;
}
