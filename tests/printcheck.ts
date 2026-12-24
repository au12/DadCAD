// The Print check as the panel runs it (src/ui/printcheck.ts `look`), without the panel: what the kernel and the
// triangles say about a part, put through the one set of rules.
import { check } from "./lib";
import { apartFor, checkPrint, type Finding, type Facts, type Passed, type Rules } from "../src/print/check";
import { isFaceted } from "../src/print/facets";
import { measureThin, thinSpots } from "../src/view/thin";
import { turnMesh } from "../src/print/ways";
import type { Vec3 } from "../src/core/types";

export const RULES: Rules = { nozzle: 0.4, layer: 0.2, steep: 45, bridge: 10, bed: [256, 256, 256], apart: apartFor(0.4), units: "mm" };

export interface Looked { found: Finding[]; passed: Passed[]; facts: Facts; of(kind: string): Finding[]; line: string }
/** everything the check finds on a built part (`down`: as it would be turned that way up) */
export function look(t: any, over: Partial<Rules> = {}, more: Partial<Facts> = {}, down?: Vec3): Looked {
  const r = { ...RULES, ...over }, eng = t.eng, all = t.r.bodies as any[], ids = all.map((b) => b.id), many = ids.length > 1;
  const meshes = down ? all.map((m) => turnMesh(m, down)) : all, measured = measureThin(all, r.nozzle, r.layer);
  const facts: Facts = {
    meshes, name: (id) => id, solid: eng.solidCheck(ids), overlaps: many ? eng.interference(ids) : [], close: many ? eng.clearance(ids, r.apart) : [],
    spots: eng.printIssues(all.filter((m) => !isFaceted(m)).map((m) => m.id), r.steep, { line: +(r.nozzle * 1.125).toFixed(3), bridge: r.bridge, ...(down ? { down } : {}) }),
    thin: thinSpots(meshes, measured, r.nozzle, r.layer), texts: [], loads: [], rounds: () => false, ...more,
  };
  const { findings, passed } = checkPrint(facts, r);
  return { found: findings, passed, facts, of: (k) => findings.filter((f) => f.kind === k), line: findings.map((f) => `${f.level} ${f.kind} ${+f.size.toFixed(3)} “${f.title}: ${f.line}”`).join("; ") || "nothing" };
}
/** exactly these, as "level kind size", worst first; `nice` ones only when asked for (a square bottom edge is on nearly every part) */
export function finds(name: string, got: Looked, want: string[], tol = 0.02) {
  const list = got.found.filter((f) => f.level !== "nice" || want.some((w) => w.startsWith(`nice ${f.kind}`)));
  const ok = list.length === want.length && want.every((w) => { const [level, kind, size] = w.split(" "); return list.some((f) => f.level === level && f.kind === kind && (size === undefined || Math.abs(f.size - +size) <= tol * Math.max(1, +size))); });
  check(name, ok, `wanted ${want.join("; ") || "nothing"}, got ${got.line}`);
}
