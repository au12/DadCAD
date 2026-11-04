// Mesh exporters (binary STL, 3MF) and download helper.
import { zipSync, unzipSync, strToU8, strFromU8 } from "fflate";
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
/**
 * `pauses`: pause the print before the layer whose top is at each height (mm) — written the way PrusaSlicer keeps
 * them in a project 3MF (Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml, type 1 = pause), with the message the
 * printer shows. It takes effect when the 3MF is opened as a project; the pause command itself comes from the
 * printer profile.
 */
export function to3MF(meshes: BodyMesh[], names: string[], colors: string[], thumbnailPng?: Uint8Array, pauses: { z: number; note: string }[] = []): Uint8Array {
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
  // package thumbnail: slicers and file browsers show it
  const thumbRel = thumbnailPng ? `<Relationship Target="/Metadata/thumbnail.png" Id="rel1" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail"/>` : "";
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>${thumbRel}</Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>${thumbnailPng ? `<Default Extension="png" ContentType="image/png"/>` : ""}</Types>`;
  const files: Record<string, Uint8Array> = { "[Content_Types].xml": strToU8(types), "_rels/.rels": strToU8(rels), "3D/3dmodel.model": strToU8(model) };
  if (thumbnailPng) files["Metadata/thumbnail.png"] = thumbnailPng;
  if (pauses.length) {
    const codes = [...pauses].sort((a, b) => a.z - b.z).map((p) => `<code print_z="${+p.z.toFixed(3)}" type="1" extruder="1" color="" extra="${esc(p.note)}" gcode="M601"/>`).join("\n");
    files["Metadata/Prusa_Slicer_custom_gcode_per_print_z.xml"] = strToU8(`<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_print_z bed_idx="0">\n${codes}\n<mode value="SingleExtruder"/>\n</custom_gcodes_per_print_z>\n`);
  }
  return zipSync(files, { level: 6 });
}

export function safeName(s: string) { return s.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "_") || "part"; }

/** data: URL → bytes */
export function dataUrlBytes(url: string): Uint8Array {
  const b64 = url.slice(url.indexOf(",") + 1);
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * Read a 3MF package into binary STL buffers, one per build item (object × its build transform).
 * Components are flattened. Units are converted to millimetres.
 */
export function read3MF(data: Uint8Array): { name: string; stl: Uint8Array }[] {
  const files = unzipSync(data);
  const modelPath = Object.keys(files).find((k) => /^3D\/.*\.model$/i.test(k));
  if (!modelPath) throw new Error("No 3D model inside that 3MF");
  const xml = new DOMParser().parseFromString(strFromU8(files[modelPath]), "application/xml");
  if (xml.getElementsByTagName("parsererror").length) throw new Error("The 3MF model couldn't be read");
  const model = xml.documentElement;
  const unit = model.getAttribute("unit") || "millimeter";
  const scale = ({ micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 } as Record<string, number>)[unit] ?? 1;
  const byTag = (el: Element, tag: string) => [...el.getElementsByTagName("*")].filter((e) => e.localName === tag);
  type M = number[]; // 3x4 affine, row-major (3MF order: m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32)
  const ident: M = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
  const parseT = (s: string | null): M => { if (!s) return ident; const v = s.trim().split(/\s+/).map(Number); return v.length === 12 && v.every(Number.isFinite) ? v : ident; };
  const mul = (a: M, b: M): M => { // apply a then b (row-vector convention used by 3MF)
    const r: M = new Array(12).fill(0);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 3; j++) {
      let s = i === 3 ? b[9 + j] : 0;
      for (let k = 0; k < 3; k++) s += a[i * 3 + k] * b[k * 3 + j];
      r[i * 3 + j] = s;
    }
    return r;
  };
  const apply = (m: M, x: number, y: number, z: number): [number, number, number] => [x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]];
  const objects = new Map<string, Element>();
  for (const o of byTag(model, "object")) objects.set(o.getAttribute("id") || "", o);
  const collect = (id: string, m: M, tris: number[], depth = 0) => {
    const o = objects.get(id); if (!o || depth > 16) return;
    const mesh = byTag(o, "mesh")[0];
    if (mesh) {
      const vs = byTag(mesh, "vertex").map((v) => apply(m, +v.getAttribute("x")!, +v.getAttribute("y")!, +v.getAttribute("z")!));
      for (const t of byTag(mesh, "triangle")) {
        const a = vs[+t.getAttribute("v1")!], b = vs[+t.getAttribute("v2")!], c = vs[+t.getAttribute("v3")!];
        if (a && b && c) tris.push(...a, ...b, ...c);
      }
    }
    for (const c of byTag(o, "component")) collect(c.getAttribute("objectid") || "", mul(parseT(c.getAttribute("transform")), m), tris, depth + 1);
  };
  const items = byTag(model, "item");
  const out: { name: string; stl: Uint8Array }[] = [];
  const list = items.length ? items.map((it) => ({ id: it.getAttribute("objectid") || "", t: parseT(it.getAttribute("transform")) })) : [...objects.keys()].map((id) => ({ id, t: ident }));
  for (const it of list) {
    const tris: number[] = [];
    collect(it.id, it.t, tris);
    if (!tris.length) continue;
    const n = tris.length / 9;
    const buf = new ArrayBuffer(84 + n * 50); const dv = new DataView(buf);
    dv.setUint32(80, n, true);
    let o = 84;
    for (let k = 0; k < tris.length; k += 9) {
      const ux = tris[k + 3] - tris[k], uy = tris[k + 4] - tris[k + 1], uz = tris[k + 5] - tris[k + 2];
      const wx = tris[k + 6] - tris[k], wy = tris[k + 7] - tris[k + 1], wz = tris[k + 8] - tris[k + 2];
      let nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx; const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true); o += 12;
      for (let q = 0; q < 9; q++) { dv.setFloat32(o, tris[k + q] * scale, true); o += 4; }
      o += 2;
    }
    out.push({ name: objects.get(it.id)?.getAttribute("name") || `Object ${out.length + 1}`, stl: new Uint8Array(buf) });
  }
  if (!out.length) throw new Error("That 3MF has no meshes");
  return out;
}
