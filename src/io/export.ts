// Mesh exporters (binary STL, 3MF) and download helper.
import { zipSync, strToU8 } from "fflate";
import type { BodyMesh } from "../kernel/engine";

export function downloadBlob(data: BlobPart, name: string, type = "application/octet-stream") {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function toSTL(meshes: BodyMesh[]): ArrayBuffer {
  let tris = 0;
  for (const m of meshes) tris += m.triangles.length / 3;
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  const header = "DadCAD binary STL";
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris, true);
  let o = 84;
  for (const m of meshes) {
    const v = m.vertices, t = m.triangles;
    for (let i = 0; i < t.length; i += 3) {
      const a = t[i] * 3, b = t[i + 1] * 3, c = t[i + 2] * 3;
      const ux = v[b] - v[a], uy = v[b + 1] - v[a + 1], uz = v[b + 2] - v[a + 2];
      const wx = v[c] - v[a], wy = v[c + 1] - v[a + 1], wz = v[c + 2] - v[a + 2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true); o += 12;
      for (const k of [a, b, c]) { dv.setFloat32(o, v[k], true); dv.setFloat32(o + 4, v[k + 1], true); dv.setFloat32(o + 8, v[k + 2], true); o += 12; }
      dv.setUint16(o, 0, true); o += 2;
    }
  }
  return buf;
}

/** 3MF with one object per body (slicers keep them as separate, arrangeable parts). */
export function to3MF(meshes: BodyMesh[], names: string[], colors: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);
  let objects = "", items = "";
  const mats = colors.map((c, i) => `<base name="${esc(names[i] ?? "Body")}" displaycolor="${c.toUpperCase()}FF"/>`).join("");
  meshes.forEach((m, i) => {
    const id = i + 2;
    const vs: string[] = [];
    const weld = new Map<string, number>();
    const remap = new Uint32Array(m.vertices.length / 3);
    for (let k = 0; k < m.vertices.length / 3; k++) {
      const x = m.vertices[k * 3], y = m.vertices[k * 3 + 1], z = m.vertices[k * 3 + 2];
      const key = `${x.toFixed(5)},${y.toFixed(5)},${z.toFixed(5)}`;
      let idx = weld.get(key);
      if (idx == null) { idx = vs.length; weld.set(key, idx); vs.push(`<vertex x="${+x.toFixed(5)}" y="${+y.toFixed(5)}" z="${+z.toFixed(5)}"/>`); }
      remap[k] = idx;
    }
    const ts: string[] = [];
    for (let k = 0; k < m.triangles.length; k += 3) {
      const a = remap[m.triangles[k]], b = remap[m.triangles[k + 1]], c = remap[m.triangles[k + 2]];
      if (a === b || b === c || a === c) continue;
      ts.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    }
    objects += `<object id="${id}" name="${esc(names[i] ?? "Body")}" type="model" pid="1" pindex="${i}"><mesh><vertices>${vs.join("")}</vertices><triangles>${ts.join("")}</triangles></mesh></object>`;
    items += `<item objectid="${id}"/>`;
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><metadata name="Application">DadCAD</metadata><resources><basematerials id="1">${mats}</basematerials>${objects}</resources><build>${items}</build></model>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  return zipSync({ "[Content_Types].xml": strToU8(types), "_rels/.rels": strToU8(rels), "3D/3dmodel.model": strToU8(model) }, { level: 6 });
}

export function safeName(s: string) { return s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "part"; }
