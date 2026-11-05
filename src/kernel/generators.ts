// Parametric part generators: knurls, gears, print-in-place hinges and snap-fit hooks.
// Everything is built in a local frame (Z up, sitting on Z = 0) and placed by the engine.
import * as R from "replicad";

type Shape = R.Shape3D;
type P3 = [number, number, number];
type P2 = [number, number];

function polyDrawing(pts: P2[]): R.Drawing {
  let d: any = R.draw(pts[0]);
  for (const p of pts.slice(1)) d = d.lineTo(p);
  return d.close() as R.Drawing;
}

// ---------------------------------------------------------------- knurling
export interface KnurlOpts { r: number; length: number; pitch: number; depth: number; angle: number; pattern: "diamond" | "straight" }

/**
 * The knurled band as a solid ring from `rin` out to the crests (radius r), Z from 0 to length.
 * Diamond knurls are built facet by facet (pyramids on a rhombus lattice) — exact and robust in the kernel,
 * where intersecting twisted sweeps is not. Straight knurls are a plain extruded saw-tooth.
 */
/** the knurl ring's inner boundary is this polygon (same vertices), so a band cut with it glues exactly */
export function knurlInner(o: KnurlOpts, rin: number): R.Drawing {
  const nA = Math.max(8, Math.round((2 * Math.PI * o.r) / o.pitch));
  const pts: P2[] = [];
  for (let k = 0; k < 2 * nA; k++) { const a = (k * Math.PI) / nA; pts.push([rin * Math.cos(a), rin * Math.sin(a)]); }
  return polyDrawing(pts);
}

export function knurlRing(o: KnurlOpts, rin: number): Shape {
  const { r, length: L, depth } = o;
  const nA = Math.max(8, Math.round((2 * Math.PI * r) / o.pitch));
  const pA = (2 * Math.PI) / nA;
  if (o.pattern === "straight") {
    const pts: P2[] = [];
    for (let k = 0; k < 2 * nA; k++) { const a = (k * pA) / 2; const rr = k % 2 ? r - depth : r; pts.push([rr * Math.cos(a), rr * Math.sin(a)]); }
    return polyDrawing(pts).cut(knurlInner(o, rin)).sketchOnPlane("XY").extrude(L) as Shape;
  }
  const alpha = (Math.max(10, Math.min(60, o.angle)) * Math.PI) / 180;
  const nZ = Math.max(1, Math.round(L / ((pA * r) / Math.tan(alpha))));
  const q = L / nZ;
  const at = (i: number, j: number, rr: number): P3 => { const th = (i * pA) / 2; return [rr * Math.cos(th), rr * Math.sin(th), (j * q) / 2]; };
  const rad = (i: number, j: number) => ((i + j) % 2 === 0 ? r : r - depth); // apex / valley lattice
  const polys: P3[][] = [];
  const I = 2 * nA, J = 2 * nZ;
  for (let i = 0; i < I; i++) for (let j = 0; j < J; j++) {
    const p00 = at(i, j, rad(i, j)), p10 = at(i + 1, j, rad(i + 1, j)), p01 = at(i, j + 1, rad(i, j + 1)), p11 = at(i + 1, j + 1, rad(i + 1, j + 1));
    // every lattice cell holds two pyramid facets, split along the diagonal that joins its two valley points
    if ((i + j) % 2 === 0) polys.push([p00, p10, p01], [p10, p11, p01]);
    else polys.push([p00, p10, p11], [p00, p11, p01]);
  }
  for (const j of [0, J]) for (let i = 0; i < I; i++) {
    const k = i + 1;
    polys.push([at(i, j, rad(i, j)), at(k, j, rad(k, j)), at(k, j, rin), at(i, j, rin)]);
  }
  for (let i = 0; i < I; i++) { const k = i + 1; polys.push([at(i, 0, rin), at(i, J, rin), at(k, J, rin), at(k, 0, rin)]); }
  // which way is out: down / up at the ends, in at the bore, away from the axis on the facets
  const out = (p: P3[]): P3 => {
    if (p.every((q) => Math.abs(q[2] - p[0][2]) < 1e-9)) return [0, 0, p[0][2] < L / 2 ? -1 : 1];
    const cx = p.reduce((a, q) => a + q[0], 0) / p.length, cy = p.reduce((a, q) => a + q[1], 0) / p.length;
    return p.every((q) => Math.abs(Math.hypot(q[0], q[1]) - rin) < 1e-6) ? [-cx, -cy, 0] : [cx, cy, 0];
  };
  try { return polyhedron(polys, out); } catch { return R.makeSolid(polys.map((p) => R.makePolygon(p))) as Shape; }
}

/**
 * A closed solid from flat polygons that meet edge to edge: vertices and edges are shared from the start and every
 * face is turned to face `outward`, so it goes straight into one shell — no sewing, which takes seconds when there
 * are thousands of facets (a diamond knurl).
 */
export function polyhedron(polys: P3[][], outward: (p: P3[]) => P3): Shape {
  const oc: any = R.getOC();
  const key = (p: P3) => `${Math.round(p[0] * 1e6) + 0},${Math.round(p[1] * 1e6) + 0},${Math.round(p[2] * 1e6) + 0}`;
  const verts = new Map<string, any>();
  const V = (p: P3) => { const k = key(p); let v = verts.get(k); if (!v) { const g = new oc.gp_Pnt(p[0], p[1], p[2]); const mv = new oc.BRepBuilderAPI_MakeVertex(g); v = mv.Vertex(); mv.delete(); g.delete(); verts.set(k, v); } return v; };
  const edges = new Map<string, { e: any; from: string }>();
  const E = (a: P3, b: P3) => {
    const ka = key(a), kb = key(b), k = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    let e = edges.get(k);
    if (!e) { const me = new oc.BRepBuilderAPI_MakeEdge(V(a), V(b)); e = { e: me.Edge(), from: ka }; me.delete(); edges.set(k, e); }
    return e.from === ka ? e.e : oc.TopoDS.Edge(e.e.Reversed());
  };
  const builder = new oc.TopoDS_Builder();
  const shell = new oc.TopoDS_Shell();
  builder.MakeShell(shell);
  for (const p0 of polys) {
    // wind it so its normal (right hand) points outward
    const u = [p0[1][0] - p0[0][0], p0[1][1] - p0[0][1], p0[1][2] - p0[0][2]], v = [p0[2][0] - p0[0][0], p0[2][1] - p0[0][1], p0[2][2] - p0[0][2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const o = outward(p0);
    const p = n[0] * o[0] + n[1] * o[1] + n[2] * o[2] < 0 ? [...p0].reverse() : p0;
    const mw = new oc.BRepBuilderAPI_MakeWire();
    for (let i = 0; i < p.length; i++) mw.Add(E(p[i], p[(i + 1) % p.length]));
    const mf = new oc.BRepBuilderAPI_MakeFace(mw.Wire(), true);
    let f = mf.Face();
    mw.delete(); mf.delete();
    // the plane found for the wire may face either way: turn the face to match the winding
    const ad = new oc.BRepAdaptor_Surface(f, true);
    const ax = ad.Plane().Axis().Direction();
    let d = ax.X() * o[0] + ax.Y() * o[1] + ax.Z() * o[2];
    ad.delete();
    if (f.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED) d = -d;
    if (d < 0) f = oc.TopoDS.Face(f.Reversed());
    builder.Add(shell, f);
  }
  const solid = new oc.TopoDS_Solid();
  builder.MakeSolid(solid);
  builder.Add(solid, shell);
  const out = R.cast(solid) as Shape;
  if (!(R.measureVolume(out) > 0)) throw new Error("polyhedron came out inside out");
  return out;
}

// ---------------------------------------------------------------- gears
export interface GearOpts { module: number; teeth: number; pressure: number; thickness: number; bore: number; backlash: number; helix: number; herringbone: boolean }

const inv = (a: number) => Math.tan(a) - a;

/** involute spur-gear outline (closed polygon, CCW) */
export function gearOutline(o: GearOpts): P2[] {
  const m = o.module, z = Math.round(o.teeth), alpha = (o.pressure * Math.PI) / 180;
  const rp = (m * z) / 2, rb = rp * Math.cos(alpha), ra = rp + m, rf = Math.max(0.1, rp - 1.25 * m);
  const s = (Math.PI * m) / 2 - o.backlash;               // tooth thickness on the pitch circle
  const halfP = s / (2 * rp) + inv(alpha);                 // half tooth angle measured at the base circle
  const flank = (r: number) => halfP - inv(Math.acos(Math.min(1, rb / r))); // half-angle of the tooth at radius r
  const r0 = Math.max(rb, rf);
  const N = 7;
  const pts: P2[] = [];
  const pol = (r: number, a: number): P2 => [r * Math.cos(a), r * Math.sin(a)];
  for (let k = 0; k < z; k++) {
    const c = (2 * Math.PI * k) / z;
    // root, right flank up, tip, left flank down
    if (rf < rb) pts.push(pol(rf, c - flank(rb)));
    for (let i = 0; i <= N; i++) { const r = r0 + ((ra - r0) * i) / N; pts.push(pol(r, c - Math.max(0, flank(r)))); }
    const tipHalf = Math.max(0, flank(ra));
    for (let i = 1; i < 4; i++) pts.push(pol(ra, c - tipHalf + (2 * tipHalf * i) / 4));
    for (let i = N; i >= 0; i--) { const r = r0 + ((ra - r0) * i) / N; pts.push(pol(r, c + Math.max(0, flank(r)))); }
    if (rf < rb) pts.push(pol(rf, c + flank(rb)));
    // root arc to the next tooth
    const a0 = c + flank(r0), a1 = (2 * Math.PI * (k + 1)) / z - flank(r0);
    for (let i = 1; i < 4; i++) pts.push(pol(rf, a0 + ((a1 - a0) * i) / 4));
  }
  // drop accidental duplicates
  return pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
}

export function gearSolid(o: GearOpts): Shape {
  const z = Math.round(o.teeth);
  if (!(z >= 6) || z > 400) throw new Error("Gears need 6–400 teeth");
  if (!(o.module > 0)) throw new Error("Module has to be more than zero");
  if (!(o.thickness > 0)) throw new Error("Thickness has to be more than zero");
  if (!(o.pressure >= 10 && o.pressure <= 35)) throw new Error("The pressure angle is usually 20° — it has to be between 10° and 35°");
  if (!(o.backlash >= 0) || o.backlash > o.module * 0.4) throw new Error(`The print clearance has to be between 0 and ${+(o.module * 0.4).toFixed(2)} mm for this tooth size`);
  if (Math.abs(o.helix) > 45) throw new Error("The helix angle has to be between −45° and 45°");
  const rp = (o.module * z) / 2, rf = rp - 1.25 * o.module;
  if (o.bore > 0 && o.bore / 2 >= rf - o.module * 0.5) throw new Error("The bore is too big for this gear");
  let prof: R.Drawing = polyDrawing(gearOutline(o));
  if (o.bore > 0) prof = prof.cut(R.drawCircle(o.bore / 2));
  const beta = (o.helix * Math.PI) / 180;
  const twist = (len: number) => ((len * Math.tan(beta)) / rp) * (180 / Math.PI);
  if (Math.abs(o.helix) < 1e-6) return prof.sketchOnPlane("XY").extrude(o.thickness) as Shape;
  if (!o.herringbone) return prof.sketchOnPlane("XY").extrude(o.thickness, { twistAngle: twist(o.thickness) }) as Shape;
  // herringbone: one ruled loft through bottom → twisted middle → bottom-aligned top (no slow boolean between halves)
  const half = o.thickness / 2, tw = (twist(half) * Math.PI) / 180;
  const outline = gearOutline(o);
  const wireAt = (ang: number, z: number) => (polyDrawing(outline.map(([x, y]) => [x * Math.cos(ang) - y * Math.sin(ang), x * Math.sin(ang) + y * Math.cos(ang)] as P2)).sketchOnPlane("XY", z) as any).wire as R.Wire;
  let g = R.loft([wireAt(0, 0), wireAt(tw, half), wireAt(0, o.thickness)], { ruled: true }) as Shape;
  if (o.bore > 0) g = g.cut(R.makeCylinder(o.bore / 2, o.thickness + 2, [0, 0, -1]) as Shape) as Shape;
  return g;
}

// ---------------------------------------------------------------- hinge
export interface HingeOpts { length: number; width: number; thickness: number; diameter: number; knuckles: number; clearance: number; holes: boolean; holeD: number }

/**
 * Print-in-place hinge lying flat: pin axis along X at height d/2, leaf A towards −Y, leaf B towards +Y.
 * Leaf A carries the odd knuckles and the pin; leaf B's knuckles ride on the pin with `clearance` all round.
 */
export function hingeLeaves(o: HingeOpts): [Shape, Shape] {
  const { length: L, width: W, thickness: t, diameter: D, clearance: c } = o;
  if (!(L > 0)) throw new Error("The length has to be more than zero");
  if (!(t > 0)) throw new Error("The leaf thickness has to be more than zero");
  const n = Math.max(3, Math.round(o.knuckles) | 1); // odd, so leaf A owns both ends
  if (n > 31) throw new Error("Too many knuckles — 31 at most");
  if (!(D > t)) throw new Error("The knuckle diameter has to be bigger than the leaf thickness");
  if (!(c > 0) || c > D / 4) throw new Error("Clearance should be between 0 and a quarter of the knuckle Ø");
  const seg = (L - (n - 1) * c) / n;
  if (seg < Math.max(2 * c + 1, D * 0.35)) throw new Error("Too many knuckles for that length");
  if (W < D / 2 + 2) throw new Error("Leaves need to be wider than half the knuckle");
  const R0 = D / 2, rPin = Math.max(0.8, D * 0.27);
  if (rPin + c > R0 - 0.8) throw new Error("Knuckle too small for a pin — make it bigger or reduce clearance");
  const cyl = (r: number, x0: number, len: number) => R.makeCylinder(r, len, [x0, 0, R0], [1, 0, 0]) as Shape;
  const box = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => R.makeBox([x0, y0, z0], [x1, y1, z1]) as Shape;
  const segX = (k: number) => k * (seg + c);
  let A = box(0, L, -W, 0, 0, t), B = box(0, L, 0, W, 0, t);
  for (let k = 0; k < n; k++) {
    const x0 = segX(k);
    if (k % 2 === 0) {
      A = A.fuse(cyl(R0, x0, seg)) as Shape;
      // leaf B must clear A's knuckle (and the gaps either side)
      B = B.cut(cyl(R0 + c, x0 - c, seg + 2 * c)) as Shape;
    } else {
      B = B.fuse(cyl(R0, x0, seg)) as Shape;
      A = A.cut(cyl(R0 + c, x0 - c, seg + 2 * c)) as Shape;
    }
  }
  // the pin belongs to A and runs the full length; B's knuckles are bored out round it
  A = A.fuse(cyl(rPin, 0, L)) as Shape;
  for (let k = 1; k < n; k += 2) B = B.cut(cyl(rPin + c, segX(k) - 0.01, seg + 0.02)) as Shape;
  if (o.holes) {
    const hr = o.holeD / 2;
    if (hr > 0 && W - R0 - c > 2 * hr + 2) {
      const yMid = (R0 + c + W) / 2;
      const xs = L > 40 ? [L * 0.2, L * 0.5, L * 0.8] : [L * 0.25, L * 0.75];
      for (const x of xs) {
        // countersunk from the top (the side facing up while printing is the side the screw goes in)
        // one revolved profile: straight shank + 90° countersink opening at the top face
        const hole = (y: number) => (polyDrawing([[0, -1], [hr, -1], [hr, t - hr], [2 * hr, t], [2 * hr, t + 1], [0, t + 1]]).sketchOnPlane("XZ").revolve([0, 0, 1]) as Shape).translate(x, y, 0) as Shape;
        A = A.cut(hole(-yMid)) as Shape;
        B = B.cut(hole(yMid)) as Shape;
      }
    }
  }
  return [A, B];
}

// ---------------------------------------------------------------- snap-fit
export interface SnapOpts { length: number; thickness: number; width: number; overhang: number; insertion: number; retention: number; rootR: number }

/** cantilever hook: beam rises from Z = 0, hook lip sticks out towards +X at the top; width along Y (centred) */
export function snapHook(o: SnapOpts): Shape {
  const { length: L, thickness: t, width: w, overhang: y } = o;
  if (!(L > 0 && t > 0 && w > 0 && y > 0)) throw new Error("Sizes must be more than zero");
  if (y > t * 1.5) throw new Error("The hook overhang is too big for that beam — make the beam thicker");
  const ins = (Math.max(15, Math.min(75, o.insertion)) * Math.PI) / 180;
  const ret = (Math.max(30, Math.min(90, o.retention)) * Math.PI) / 180;
  const land = Math.max(0.3, y * 0.25);
  const zr = L;                                         // retention face height
  const dRet = ret >= Math.PI / 2 - 1e-6 ? 0 : y / Math.tan(ret);
  const zTop = zr + dRet + land + y / Math.tan(ins);
  const rr = Math.max(0, Math.min(o.rootR, L / 3));
  const pts: P2[] = [];
  const arc = (cx: number, cz: number, r: number, a0: number, a1: number) => { for (let i = 0; i <= 8; i++) { const a = a0 + ((a1 - a0) * i) / 8; pts.push([cx + r * Math.cos(a), cz + r * Math.sin(a)]); } };
  if (rr > 0) arc(-rr, rr, rr, -Math.PI / 2, 0); else pts.push([0, 0]);        // concave root fillet, back side
  pts.push([0, zTop], [t, zTop]);                                               // top of the hook
  pts.push([t + y, zr + dRet + land], [t + y, zr + dRet], [t, zr]);             // insertion ramp, land, retention face
  if (rr > 0) arc(t + rr, rr, rr, Math.PI, (3 * Math.PI) / 2); else pts.push([t, 0]); // concave root fillet, front side
  const clean = pts.filter((p, i) => { const q = pts[(i + 1) % pts.length]; return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6; });
  return polyDrawing(clean).sketchOnPlane("XZ").extrude(-w).translate(0, -w / 2, 0) as Shape;
}

/** peak bending strain of a constant-section cantilever deflected by the hook overhang (Bayer snap-fit guide) */
export const snapStrain = (o: { length: number; thickness: number; overhang: number }) => (1.5 * o.thickness * o.overhang) / (o.length * o.length);
export const ALLOWED_STRAIN: Record<string, number> = { PLA: 0.02, PETG: 0.04, ABS: 0.05, ASA: 0.05, TPU: 0.25, Nylon: 0.08, PC: 0.04, Resin: 0.015 };
