import { check, near } from "./lib";
import { read3MF, parseXml } from "../src/io/export";
import { zipSync, strToU8 } from "fflate";

const stlBox = (stl: Uint8Array) => {
  const dv = new DataView(stl.buffer, stl.byteOffset), n = dv.getUint32(80, true);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let t = 0; t < n; t++) for (let v = 0; v < 3; v++) for (let a = 0; a < 3; a++) { const x = dv.getFloat32(84 + 50 * t + 12 + 12 * v + 4 * a, true); lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x); }
  return { lo, hi, n };
};
// a unit cube mesh (0..1)
const cubeMesh = () => {
  const v = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const t = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
  return `<mesh><vertices>${v.map(([x, y, z]) => `<vertex x="${x * 10}" y="${y * 10}" z="${z * 10}"/>`).join("")}</vertices><triangles>${t.map(([a, b, c]) => `<triangle v1="${a}" v2="${b}" v3="${c}"/>`).join("")}</triangles></mesh>`;
};
const pkg = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));

// plain 3MF: two objects placed on a 256 mm plate
{
  const model = `<?xml version="1.0"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
    <object id="1" name="A" type="model">${cubeMesh()}</object><object id="2" name="B" type="model">${cubeMesh()}</object></resources>
    <build><item objectid="1" transform="1 0 0 0 1 0 0 0 1 100 120 5"/><item objectid="2" transform="1 0 0 0 1 0 0 0 1 140 120 5"/></build></model>`;
  const parts = read3MF(pkg({ "3D/3dmodel.model": model }));
  const a = stlBox(parts[0].stl), b = stlBox(parts[1].stl);
  check("3MF: both objects read", parts.length === 2 && parts[0].name === "A" && parts[1].name === "B");
  check("3MF: plate layout kept, centred, on the ground", near(b.lo[0] - a.lo[0], 40) && near(a.lo[0], -25) && near(b.hi[0], 25) && near(a.lo[2], 0) && near(a.lo[1], -5), JSON.stringify([a.lo, b.hi]));
}
// Bambu / Orca style: objects in their own files, pulled in by components with p:path; inch units on the root model
{
  const root = `<?xml version="1.0"?><model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06"><resources>
    <object id="5" name="Bracket" type="model"><components><component p:path="/3D/Objects/object_1.model" objectid="1" transform="2 0 0 0 2 0 0 0 2 0 0 0"/></components></object></resources>
    <build><item objectid="5" transform="1 0 0 0 1 0 0 0 1 3 3 0" printable="1"/></build></model>`;
  const obj = `<?xml version="1.0"?><model unit="inch" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model">${cubeMesh()}</object></resources><build/></model>`;
  const parts = read3MF(pkg({ "3D/3dmodel.model": root, "3D/Objects/object_1.model": obj }));
  const b = stlBox(parts[0].stl);
  check("3MF: components in other files (p:path)", parts.length === 1 && parts[0].name === "Bracket" && b.n === 12);
  check("3MF: inch units scaled to mm", near(b.hi[0] - b.lo[0], 20 * 25.4), String(b.hi[0] - b.lo[0]));
}
check("XML reader: attributes, entities, nesting", (() => {
  const x = parseXml(`<?xml version="1.0"?><!-- c --><a k="1&amp;2"><b/><c x='y'><d/></c></a>`);
  const a = x.kids[0]; return a.tag === "a" && a.attrs.k === "1&2" && a.kids.length === 2 && a.kids[1].kids[0].tag === "d";
})());
