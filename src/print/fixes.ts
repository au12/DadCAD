// What a Print check's fix does to the part: the steps it puts on the timeline, or the change it makes to one that's
// there. Plain data, so each fix can be built and measured in Node. The panel (src/ui/printcheck.ts) puts them in, and
// takes them out again if the kernel can't make them.
import { uid, type Feature, type Vec3 } from "../core/types";
import type { PrintIssue } from "../kernel/printspots";
import type { Fix } from "./check";

export interface FixOn {
  /** every step on the timeline, for a name that isn't taken */
  features: Feature[];
  bodyName(id: string): string;
  /** the fillet steps that shaped a body */
  filletsOn(body: string): Feature[];
  /** which way is down when it's printed, as a step in the middle of the timeline sees it */
  downAt(f: Feature): Vec3;
}
export interface FixSteps {
  add: Feature[];
  /** steps already there that change (whole, as they'll be) */
  change: Feature[];
  /** what undo calls it */
  label: string;
  /** what's said once it's in */
  said: string;
}

/** null: nothing to put on the timeline (the panel opens a tool instead) */
export function stepsFor(fix: Fix, on: FixOn): FixSteps | null {
  const n = (t: string) => { const k = on.features.filter((f) => f.name.startsWith(t)).length; return k ? `${t} ${k + 1}` : t; };
  const one = (f: Feature, said = `Added ${f.name} to the timeline`): FixSteps => ({ add: [f], change: [], label: f.name, said });
  switch (fix.do) {
    case "spot": return forSpots([fix.issue], on, n);
    case "spots": return forSpots(fix.issues, on, n);
    case "thicken": return one({ id: uid("f"), name: n("Thicken wall"), type: "pressPull", faces: [{ body: fix.spot.body, p: fix.spot.at, n: fix.spot.normal }], distance: `${fix.by}mm` } as Feature);
    case "join": return one({ id: uid("f"), name: `Join ${on.bodyName(fix.b)}`, type: "combine", target: fix.a, tools: [fix.b], op: "join", keepTools: false } as Feature, `${on.bodyName(fix.a)} and ${on.bodyName(fix.b)} are one body now`);
    case "drop": return one({ id: uid("f"), name: `Set down ${on.bodyName(fix.body)}`, type: "orient", bodies: [fix.body], axis: [0, 0, 1], angle: "0", drop: true, center: false } as Feature, `${on.bodyName(fix.body)} is on the bed now`);
    case "inches": return one({ id: uid("f"), name: "Scale to mm", type: "scale", bodies: fix.bodies, factor: "25.4", about: "base" } as Feature, "Made 25.4 times bigger");
    case "text": {
      const f = on.features.find((x) => x.id === fix.feature); if (!f) return null;
      return { add: [], change: [{ ...f, depth: `${fix.depth}mm` } as Feature], label: `Deepen ${f.name}`, said: `${f.name} is ${fix.depth} mm ${(f as { op?: string }).op === "cut" ? "deep" : "high"} now` };
    }
    default: return null;
  }
}

function forSpots(list: PrintIssue[], on: FixOn, n: (t: string) => string): FixSteps | null {
  const add: Feature[] = [], change: Feature[] = [];
  const roofs = list.flatMap((it) => (it.fix?.kind === "teardrop" ? [it.fix.face] : []));
  // (several holes are one step)
  if (roofs.length) add.push({ id: uid("f"), name: n("Teardrop"), type: "teardrop", faces: roofs, up: [0, 0, 1], angle: "45" } as Feature);
  for (const it of list) {
    const x = it.fix; if (!x) continue;
    if (x.kind === "fill") add.push({ id: uid("f"), name: n("Fill underneath"), type: "chamfer", edges: x.edges, faces: [], bodies: [], pickMode: "edges", distance: `${x.distance}mm` } as Feature);
    else if (x.kind === "foot") add.push({ id: uid("f"), name: n("Bottom bevel"), type: "chamfer", edges: [], faces: [x.face], bodies: [], pickMode: "faces", distance: `${x.distance}mm` } as Feature);
    else if (x.kind === "pillar") add.push({ id: uid("f"), name: n(x.at.length > 1 ? "Pillars" : "Pillar"), type: "printAid", kind: "pillar", face: x.face, size: `${x.size}mm`, at: x.at } as Feature);
    else if (x.kind === "rib") add.push({ id: uid("f"), name: n(x.at.length > 1 ? "Snap-off walls" : "Snap-off wall"), type: "printAid", kind: "rib", face: x.face, size: `${x.size}mm`, at: x.at, along: x.along } as Feature);
    else if (x.kind === "slope") add.push({ id: uid("f"), name: n("Slope"), type: "printAid", kind: "slope", face: x.face, size: "4mm" } as Feature);
    // rounds that face down: the fillet steps that made them bevel those edges instead, the same size
    else if (x.kind === "chamferRounds") for (const f of on.filletsOn(it.body)) {
      if ((f as { chamferBelow?: Vec3 }).chamferBelow || change.some((c) => c.id === f.id)) continue;
      change.push({ ...JSON.parse(JSON.stringify(f)), chamferBelow: on.downAt(f) } as Feature);
    }
  }
  const count = add.length + change.length; if (!count) return null;
  return {
    add, change, label: count > 1 ? `${count} print fixes` : add[0]?.name ?? "Bevel rounds underneath",
    said: count > 1 ? `${count} fixes made. Undo takes them all back` : add[0] ? `Added ${add[0].name} to the timeline` : `${change[0].name} bevels its edges underneath now`,
  };
}
