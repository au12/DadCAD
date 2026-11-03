// replicad's shape.faces and shape.edges drop repeats by comparing every new sub-shape with every one found so far
// (IsSame, pairwise): quadratic, and many seconds on a knurl or a thread with thousands of faces and edges. These
// return exactly the same list, in the same order (first time each is met), but find repeats through a hash.
import * as R from "replicad";

function* fastTopo(shape: any, kind: "face" | "edge"): Generator<any> {
  const oc: any = R.getOC();
  const en = oc.TopAbs_ShapeEnum;
  const ex = new oc.TopExp_Explorer(shape, kind === "face" ? en.TopAbs_FACE : en.TopAbs_EDGE, en.TopAbs_SHAPE);
  const buckets = new Map<number, any[]>();
  try {
    while (ex.More()) {
      const item = ex.Current();
      const h = oc.ReplicadShapeHasher.HashCode(item, R.HASH_CODE_MAX) as number;
      let b = buckets.get(h);
      if (!b) buckets.set(h, (b = []));
      if (!b.some((s) => s.IsSame(item))) {
        b.push(item);
        yield kind === "face" ? oc.TopoDS.Face(item) : oc.TopoDS.Edge(item);
      }
      ex.Next();
    }
  } finally {
    ex.delete();
  }
}

let installed = false;
export function installFastTopology(): void {
  if (installed) return;
  installed = true;
  const proto = (R as any).Shape.prototype;
  Object.defineProperty(proto, "faces", { configurable: true, get() { return Array.from(fastTopo(this.wrapped, "face"), (f) => new R.Face(f)); } });
  Object.defineProperty(proto, "edges", { configurable: true, get() { return Array.from(fastTopo(this.wrapped, "edge"), (e) => new R.Edge(e)); } });
}
